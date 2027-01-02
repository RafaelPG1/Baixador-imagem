"""Comandos vindos do celular: o app pede, o notebook decide se pode e executa. Nada aqui processa por conta própria: cada comando chama os
mesmos pontos de entrada que a interface do notebook já usa (download automático, atualização geral, fila de tradução) e cancela pelos mesmos
caminhos ("fechar" o navegador, `cancelar` da atualização geral, `parar`/`cancelar_item` da tradução).

Tipos:  adicionar_obra (baixa a partir de um capítulo e segue os próximos), buscar_novos (baixa os capítulos novos de uma obra, ou de todas),
        traduzir (capítulos escolhidos, ou os pendentes de uma obra).
Quando: "agora" (se o notebook estiver ocupado com algo que conflita, recusa com 409 e diz o que está rodando) ou "fila" (guarda; o relógio abaixo
        inicia quando o notebook ficar livre). Cada comando tem um `id` escolhido pelo app: repetir o mesmo id nunca duplica a tarefa.
Estados: pendente → executando → concluido | erro | cancelado (cancelando enquanto os recursos são liberados).
Os comandos ficam em `dados/comandos.json` (gravação durável): pendentes sobrevivem a fechar o programa; o que estava rodando vira "erro".
O navegador do download usa os padrões do programa (Edge/Chrome, perfil próprio, 30 s de espera): os ajustes digitados na aba Baixar imagens não são lidos.
"""

from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from baixador.biblioteca import acervo, privado, verificacao
from baixador.biblioteca import organizacao as org
from baixador.navegador.manual import ESTADOS_ATIVOS
from baixador.nucleo import duravel, seguranca
from baixador.nucleo.erros import ErroBaixador
from baixador.traducao import web_ia

TIPOS = ("adicionar_obra", "buscar_novos", "traduzir")
ATIVOS = ("pendente", "executando", "cancelando")
FINAIS = ("concluido", "erro", "cancelado")
_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
MAX_FILA = 50                  # pendentes + em andamento
MAX_REGISTROS = 60             # histórico guardado (os ativos nunca saem)
MAX_RELS = 300
PADROES_NAVEGADOR = {"navegador": "auto", "caminho": "", "perfil": "proprio", "bloquear_abas": True, "espera": 30,
                     "ignorar_comentarios": True, "modo_busca": "rapido", "traduzir": False}


class Recusa(Exception):
    """Pedido recusado: `status` HTTP e mensagem (e, se for o caso, o que está ocupando o notebook)."""

    def __init__(self, status: int, mensagem: str, extra: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(mensagem)
        self.status, self.mensagem, self.extra = status, mensagem, extra or {}


def _texto(valor: Any, limite: int) -> str:
    return valor.strip()[:limite] if isinstance(valor, str) else ""


class GerenteComandos:
    def __init__(self, raiz: Path, manual: Any, traducao: Any, geral: Any, iniciar_auto: Callable[[Dict[str, Any]], Optional[str]],
                 arquivo: Optional[Path] = None, passo_s: float = 1.0) -> None:
        self.raiz = Path(raiz)
        self.manual, self.traducao, self.geral, self._iniciar_auto = manual, traducao, geral, iniciar_auto
        self.arquivo = arquivo
        self._passo = passo_s
        self._lock = threading.RLock()
        self._parar = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._cmds: List[Dict[str, Any]] = []
        self.pausada = False                 # só segura os pedidos da fila do notebook (os que têm "ajustes")
        self.liberada = False                # a fila do notebook só anda depois de um download principal concluído
        self._marca = getattr(manual, "concluidos", 0)
        self._carregar()
        # depois de reabrir o programa, o navegador não abre sozinho: a pessoa manda continuar
        self.pausada = any(c["estado"] == "pendente" and "ajustes" in c for c in self._cmds)

    # ------------------------------------------------------------------ persistência
    def _carregar(self) -> None:
        if self.arquivo is None:
            return
        try:
            dados = json.loads(Path(self.arquivo).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for c in dados.get("comandos", []) if isinstance(dados, dict) else []:
            if not (isinstance(c, dict) and _ID.match(str(c.get("id", ""))) and c.get("tipo") in TIPOS):
                continue
            if c.get("estado") in ("executando", "cancelando"):    # o programa foi fechado no meio: não dá para saber o que ficou
                c.update(estado="cancelado" if c["estado"] == "cancelando" else "erro", fim=time.time(),
                         mensagem="Interrompido: o Baixador foi fechado enquanto isto rodava. O que já foi salvo continua na biblioteca.")
            if c.get("estado") in ATIVOS + FINAIS:
                self._cmds.append(c)
        if any(c["estado"] == "pendente" for c in self._cmds):
            self._ligar_relogio()

    def _gravar(self) -> None:
        if self.arquivo is None:
            return
        ativos = [c for c in self._cmds if c["estado"] in ATIVOS]
        fim = [c for c in self._cmds if c["estado"] in FINAIS][-MAX_REGISTROS:]
        self._cmds = [c for c in self._cmds if c in ativos or c in fim]
        try:
            duravel.gravar_texto(Path(self.arquivo), json.dumps({"v": 1, "comandos": self._cmds}, ensure_ascii=False, indent=1))
        except OSError:
            pass                                                   # sem disco: a fila segue valendo em memória

    # ------------------------------------------------------------------ validação
    def _validar(self, tipo: str, p: Any) -> Dict[str, Any]:
        if not isinstance(p, dict):
            raise Recusa(400, "Parâmetros inválidos.")
        if tipo == "adicionar_obra":
            url, obra = _texto(p.get("url"), 2048), _texto(p.get("obra"), 120)
            if not url or not obra:
                raise Recusa(400, "Informe o nome da obra e o endereço do capítulo.")
            try:
                url = seguranca.validar_url(url if "://" in url else "https://" + url)
            except ErroBaixador as erro:
                raise Recusa(400, str(erro))
            limite = p.get("limite", 0)
            if isinstance(limite, bool) or not isinstance(limite, int) or not 0 <= limite <= 300:
                raise Recusa(400, "Informe de 0 a 300 capítulos (0 = até o último).")
            return {"url": url, "obra": obra, "limite": limite}
        if tipo == "buscar_novos":
            obra = _texto(p.get("obra"), 120)
            return {"obra": obra} if obra else {}
        rels = p.get("rels")                                       # traduzir
        if rels is not None:
            if not isinstance(rels, list) or not rels or len(rels) > MAX_RELS or not all(isinstance(r, str) and 0 < len(r) <= 300 for r in rels):
                raise Recusa(400, "Lista de capítulos inválida.")
            return {"rels": sorted(set(rels))}
        obra = _texto(p.get("obra"), 120)
        if not obra:
            raise Recusa(400, "Escolha os capítulos ou uma obra.")
        return {"obra": obra, "pendentes": True}

    @staticmethod
    def _chave(tipo: str, p: Dict[str, Any]) -> str:
        return tipo + "|" + json.dumps({k: p[k] for k in sorted(p) if k != "limite"}, ensure_ascii=False, sort_keys=True)

    def _valores_obra(self, c: Dict[str, Any]) -> List[str]:
        p = c.get("params") or {}
        return [p.get("obra", "")] + list(p.get("rels", []))

    def _oculto(self, c: Dict[str, Any], liberado: bool) -> bool:
        return privado.menciona(self.raiz, self._valores_obra(c), liberado=bool(liberado))

    # ------------------------------------------------------------------ o que o notebook está fazendo
    def _tarefas(self) -> List[Dict[str, Any]]:
        saida: List[Dict[str, Any]] = []
        comandos = {c["id"]: c for c in self._cmds if c["estado"] in ("executando", "cancelando")}

        def dono(tipo: str, rels: Any = ()) -> str:
            for c in comandos.values():
                if c["tipo"] == tipo and (tipo != "traduzir" or set(c.get("rels", [])) & set(rels)):
                    return c["id"]
            return ""

        t = self.traducao.instantaneo()
        if t.get("estado") == "executando":
            itens = [i for i in t.get("itens", []) if i.get("estado") in ("fila", "traduzindo")]
            for i in [i for i in itens if i["estado"] == "traduzindo"] or itens[:1]:
                total = i.get("total") or 1
                saida.append({"tipo": "traduzir", "recurso": "traducao", "obra": i["rel"].split("/", 1)[0], "capitulo": i.get("nome", ""), "rel": i["rel"],
                              "etapa": i.get("etapa", "") or ("Na fila" if i["estado"] == "fila" else ""), "progresso": round(min(1.0, (i.get("feitas") or 0) / total), 3),
                              "na_fila": sum(1 for x in itens if x["estado"] == "fila"), "origem": "celular" if dono("traduzir", [i["rel"]]) else "notebook",
                              "comando": dono("traduzir", [i["rel"]])})
        g = self.geral.instantaneo()
        if g.get("rodando"):
            saida.append({"tipo": "buscar_novos", "recurso": "navegador", "obra": g.get("obra", ""), "capitulo": _texto(self.manual.pagina_info.get("titulo"), 200),
                          "etapa": f"Obra {min(g.get('feitas', 0) + 1, g.get('total', 0))} de {g.get('total', 0)}", "progresso": round((g.get("feitas", 0) / g["total"]) if g.get("total") else 0, 3),
                          "origem": "celular" if dono("buscar_novos") else "notebook", "comando": dono("buscar_novos")})
        elif self.manual.automatico_ativo or self.manual.estado in ESTADOS_ATIVOS or self.manual.salvando:
            mine = dono("adicionar_obra")
            obra = (comandos[mine]["params"].get("obra", "") if mine else "")
            saida.append({"tipo": "adicionar_obra" if self.manual.automatico_ativo else "navegador", "recurso": "navegador", "obra": obra,
                          "capitulo": _texto(self.manual.pagina_info.get("titulo"), 200), "etapa": (self.manual.log[-1:] or [""])[0][:160], "progresso": None,
                          "origem": "celular" if mine else "notebook", "comando": mine})
        v = dict(verificacao._andamento)
        if v.get("rodando"):
            saida.append({"tipo": "verificar", "recurso": "navegador", "obra": v.get("obra", ""), "capitulo": "", "etapa": f"Obra {min(v.get('feitas', 0) + 1, v.get('total', 0))} de {v.get('total', 0)}",
                          "progresso": round((v.get("feitas", 0) / v["total"]) if v.get("total") else 0, 3), "origem": "notebook", "comando": ""})
        return saida

    def ocupacao(self, liberado: bool = False) -> Dict[str, Any]:
        """Quem está usando o notebook agora. Obra privada só aparece pelo nome para o aparelho que abriu a área privada."""
        tarefas = []
        for t in self._tarefas():
            if privado.menciona(self.raiz, [t.get("obra", ""), t.get("rel", "")], liberado=bool(liberado)):
                t = {**t, "obra": "Obra privada", "capitulo": "", "rel": "", "etapa": ""}
            tarefas.append({k: v for k, v in t.items() if k != "rel"})
        return {"livre": not tarefas, "tarefas": tarefas}

    def _rels_do_comando(self, c: Dict[str, Any]) -> List[str]:
        p = c["params"]
        obras = acervo.listar_tudo(self.raiz)["obras"]
        if "rels" in p:
            pedidos = set(p["rels"])
            return [cap["rel"] for o in obras for cap in o["capitulos"] if cap["rel"] in pedidos]
        chave = org._chave(p["obra"])
        return [cap["rel"] for o in obras if org._chave(o["nome"]) == chave for cap in o["capitulos"] if not cap["traduzido"] or cap.get("incompleta")]

    def _bloqueio(self, c: Dict[str, Any]) -> List[Dict[str, Any]]:
        """Tarefas que impedem este comando de começar agora (vazio = pode)."""
        ativas = self._tarefas()
        if c["tipo"] == "traduzir":
            return []                                              # cada obra tem a sua fila de tradução: traduzir nunca espera outra obra
        return [t for t in ativas if t["recurso"] == "navegador"]

    # ------------------------------------------------------------------ envio
    def enviar(self, dados: Dict[str, Any], liberado: bool = False, ajustes: Optional[Dict[str, Any]] = None) -> Tuple[int, Dict[str, Any]]:
        """`ajustes` (navegador, pasta…) vem só da tela do notebook, nunca do corpo do pedido: o celular não escolhe programa nem pasta."""
        try:
            ident, tipo = _texto(dados.get("id"), 64), _texto(dados.get("tipo"), 30)
            if not _ID.match(ident):
                raise Recusa(400, "Identificador do comando inválido.")
            if tipo not in TIPOS:
                raise Recusa(400, "Tipo de comando desconhecido.")
            quando = dados.get("quando", "agora")
            if quando not in ("agora", "fila"):
                raise Recusa(400, "Valor inválido para quando.")
            params = self._validar(tipo, dados.get("params", {}))
            with self._lock:
                existente = next((c for c in self._cmds if c["id"] == ident), None)
                if existente is not None:                            # o app repetiu o envio (rede caiu depois de chegar): é o mesmo comando
                    if self._oculto(existente, liberado):
                        raise Recusa(404, "Não encontrado.")
                    return 200, {"comando": self._publico(existente), "duplicado": True}
                if privado.menciona(self.raiz, [params.get("obra", "")] + list(params.get("rels", [])), liberado=bool(liberado)):
                    raise Recusa(404, "Não encontrado.")
                chave = self._chave(tipo, params)
                igual = next((c for c in self._cmds if c["estado"] in ATIVOS and c.get("chave") == chave), None)
                if igual is not None:
                    raise Recusa(409, "Esta tarefa já está na fila ou em andamento.", {"comando": self._publico(igual)})
                if sum(1 for c in self._cmds if c["estado"] in ATIVOS) >= MAX_FILA:
                    raise Recusa(429, "Fila cheia: espere alguns comandos terminarem.")
                c = {"id": ident, "tipo": tipo, "params": params, "quando": quando, "estado": "pendente", "chave": chave, "criado": time.time(), "inicio": 0.0, "fim": 0.0, "mensagem": ""}
                if ajustes is not None:
                    c["ajustes"] = ajustes
                    if not self._na_fila() and not any("ajustes" in x and x["estado"] in ("executando", "cancelando") for x in self._cmds):
                        self.pausada = self.liberada = False        # fila nova: espera o próximo download principal terminar
                        self._marca = getattr(self.manual, "concluidos", 0)
                if quando == "agora":
                    bloqueio = self._bloqueio(c)
                    if bloqueio:
                        raise Recusa(409, "O notebook está ocupado.", {"ocupacao": self.ocupacao(liberado)})
                    try:
                        self._iniciar(c)
                    except RuntimeError as erro:
                        raise Recusa(409, str(erro) or "O notebook está ocupado.", {"ocupacao": self.ocupacao(liberado)})
                    except (ValueError, ErroBaixador) as erro:
                        raise Recusa(422, str(erro))
                self._cmds.append(c)
                self._gravar()
                self._ligar_relogio()
                return 200, {"comando": self._publico(c)}
        except Recusa as r:
            return r.status, {"erro": r.mensagem, **r.extra}

    # ------------------------------------------------------------------ fila de downloads da aba Baixar
    def _na_fila(self) -> bool:
        return any(c["estado"] == "pendente" and "ajustes" in c for c in self._cmds)

    def _lista_por_baixar(self) -> bool:
        """Imagens achadas no modo manual e ainda não salvas: abrir outro endereço apagaria a lista."""
        if not getattr(self.manual, "lista_manual", False):
            return False
        itens = [i for i in self.manual.colecao.para_tela() if not i.get("erro")]
        return bool(itens) and not any(i.get("salva") for i in itens)   # salvou parte: o download principal dela já aconteceu

    def pausar(self) -> None:
        with self._lock:
            self.pausada = self._na_fila()

    def retomar(self) -> None:
        with self._lock:
            self.pausada = False
            self._ligar_relogio()

    def fila_downloads(self, liberado: bool = False) -> Dict[str, Any]:
        with self._lock:
            recente = time.time() - 24 * 3600
            itens = [self._publico(c) for c in self._cmds if c["tipo"] == "adicionar_obra" and not self._oculto(c, liberado)
                     and not c.get("oculto_fila") and (c["estado"] in ATIVOS or c["fim"] >= recente)]
            return {"pausada": self.pausada, "aguardando_principal": self._na_fila() and not self.liberada, "segurada_pela_lista": self._na_fila() and self._lista_por_baixar(), "itens": itens[-MAX_FILA:]}

    def limpar(self, o_que: str, liberado: bool = False) -> int:
        """"fila": tira o que ainda não começou (o que está baixando segue). "historico": tira os já terminados da lista.
        Nenhum capítulo baixado é apagado."""
        if o_que not in ("fila", "historico"):
            raise Recusa(400, "Escolha o que limpar: fila ou histórico.")
        with self._lock:
            n = 0
            for c in self._cmds:
                if c["tipo"] != "adicionar_obra" or c.get("oculto_fila") or self._oculto(c, liberado):
                    continue
                if o_que == "fila" and c["estado"] == "pendente":
                    c.update(estado="cancelado", fim=time.time(), mensagem="Tirado da fila.", oculto_fila=True)
                elif o_que == "historico" and c["estado"] in FINAIS:
                    c["oculto_fila"] = True
                else:
                    continue
                n += 1
            if n:
                self._gravar()
            return n

    # ------------------------------------------------------------------ execução
    def _iniciar(self, c: Dict[str, Any]) -> None:
        """Começa o comando pelos mesmos pontos de entrada da interface. Levanta RuntimeError (ocupado), ValueError/ErroBaixador (pedido inválido)."""
        p = c["params"]
        if c["tipo"] == "adicionar_obra":
            erro = self._iniciar_auto({**PADROES_NAVEGADOR, "pasta": str(self.raiz), "traduzir": False, **c.get("ajustes", {}),
                                       "url": p["url"], "obra": p["obra"], "numero": "", "titulo": "", "continuar": True, "limite": p["limite"]})
            if erro:
                raise ValueError(erro)
            c["log0"] = len(self.manual.log)
        elif c["tipo"] == "buscar_novos":
            nomes = [p["obra"]] if p.get("obra") else None
            if nomes:                                               # o nome certo, como a biblioteca guarda (ignora maiúsculas e acentos)
                achada = next((o["nome"] for o in acervo.listar_tudo(self.raiz)["obras"] if org._chave(o["nome"]) == org._chave(nomes[0])), None)
                if achada is None:
                    raise ValueError("Obra não encontrada na biblioteca.")
                nomes = [achada]
            erro = self.geral.iniciar({**PADROES_NAVEGADOR, "pasta": str(self.raiz)}, nomes)
            if erro:                                                # "já em andamento"/"navegador em uso" = ocupado; o resto é pedido que não cabe
                raise (RuntimeError if ("andamento" in erro or "em uso" in erro) else ValueError)(erro)
        else:
            rels = self._rels_do_comando(c)
            if not rels:
                raise ValueError("Nenhum capítulo para traduzir (já traduzidos ou não encontrados).")
            self.traducao.adicionar([self.raiz / r for r in rels])
            c["rels"] = rels
        c.update(estado="executando", inicio=time.time(), mensagem="")

    def _fechar(self, c: Dict[str, Any]) -> None:
        """Olha se o recurso do comando já foi liberado; se sim, dá o estado final."""
        cancelado = c["estado"] == "cancelando"
        if c["tipo"] == "adicionar_obra":
            if self.manual.automatico_ativo:
                return
            linhas = [l for l in self.manual.log[c.get("log0", 0):] if l.strip()]
            c["mensagem"] = (linhas[-1] if linhas else "")[:200]
            c["estado"] = "cancelado" if cancelado else "erro" if any(l.startswith(("Erro", "Não consegui", "Não achei")) for l in linhas[-3:]) else "concluido"
        elif c["tipo"] == "buscar_novos":
            if self.geral.rodando():
                return
            r = self.geral.instantaneo()["resultados"]
            novos = sum(x.get("novos", 0) for x in r)
            c["mensagem"] = f"{novos} capítulo(s) novo(s) em {len(r)} obra(s)." if r else ""
            c["estado"] = "cancelado" if cancelado else "erro" if r and all(x["status"] == "erro" for x in r) else "concluido"
            if c["estado"] == "erro":
                c["mensagem"] = r[-1].get("mensagem", "")[:200]
        else:
            rels = set(c.get("rels", []))
            if rels & self.traducao.rels_ativos():
                return
            itens = {i["rel"]: i for i in self.traducao.instantaneo().get("itens", []) if i["rel"] in rels}   # o último registro de cada capítulo
            estados = [i.get("estado") for i in itens.values()]
            falhou = [i for i in itens.values() if i.get("estado") == "falhou"]
            c["mensagem"] = (falhou[0].get("motivo") or "")[:200] if falhou else f"{sum(1 for e in estados if e in ('pronto', 'aguardando'))} de {len(rels)} capítulo(s) traduzido(s)."
            c["estado"] = "cancelado" if cancelado or not itens or all(e == "cancelado" for e in estados) else "erro" if falhou else "concluido"
        c["fim"] = time.time()

    def _passo_do_relogio(self) -> None:
        with self._lock:
            mudou = False
            for c in self._cmds:
                if c["estado"] in ("executando", "cancelando"):
                    antes = c["estado"]
                    self._fechar(c)
                    mudou = mudou or c["estado"] != antes
            feitos = getattr(self.manual, "concluidos", 0)
            if feitos > self._marca:                                # um download principal terminou: a fila pode andar
                self._marca, self.liberada, self.pausada = feitos, True, False
            for c in [c for c in self._cmds if c["estado"] == "pendente"]:
                if "ajustes" in c:
                    if not self.liberada or self.pausada or self._lista_por_baixar():
                        continue
                    if self._fechar_sobra():                        # fecha agora; começa num próximo passo
                        break
                if self._bloqueio(c):
                    continue
                try:
                    self._iniciar(c)
                except RuntimeError:
                    continue                                        # ficou ocupado de novo: tenta no próximo passo
                except (ValueError, ErroBaixador) as erro:
                    c.update(estado="erro", fim=time.time(), mensagem=str(erro)[:200])
                mudou = True
            if mudou:
                self._gravar()

    def _fechar_sobra(self) -> bool:
        """O automático terminou e deixou o navegador aberto: sem fechar, a fila nunca continuava."""
        m = self.manual
        if not getattr(m, "sobra_do_auto", False) or m.automatico_ativo or m.salvando or self.geral.rodando() or verificacao._andamento.get("rodando"):
            return False
        if m.estado not in ESTADOS_ATIVOS:
            return False
        if m.estado == "aguardando":                            # "procurando" é a pessoa usando: não interrompe
            m.fechar_navegador()
        return True

    def _ligar_relogio(self) -> None:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._parar.clear()
            self._thread = threading.Thread(target=self._laco, daemon=True, name="comandos-celular")
            self._thread.start()

    def _laco(self) -> None:
        while not self._parar.wait(self._passo):
            try:
                self._passo_do_relogio()
            except Exception:                                       # o relógio nunca morre por um comando ruim
                pass
            with self._lock:
                if not any(c["estado"] in ATIVOS for c in self._cmds):
                    self._thread = None
                    return

    def encerrar(self) -> None:
        self._parar.set()

    # ------------------------------------------------------------------ cancelar
    def cancelar(self, ident: str, liberado: bool = False) -> Tuple[int, Dict[str, Any]]:
        with self._lock:
            c = next((x for x in self._cmds if x["id"] == _texto(ident, 64)), None)
            if c is None or self._oculto(c, liberado):
                return 404, {"erro": "Comando não encontrado."}
            if c["estado"] == "pendente":
                c.update(estado="cancelado", fim=time.time(), mensagem="Cancelado antes de começar.")
            elif c["estado"] == "executando":
                c["estado"] = "cancelando"
                c["mensagem"] = "Cancelando…"
                if c["tipo"] == "adicionar_obra":
                    self.manual.fechar_navegador()                  # o mesmo "fechar" da tela: para o automático; o que já baixou fica salvo
                elif c["tipo"] == "buscar_novos":
                    self.geral.cancelar()
                else:
                    meus, ativos = set(c.get("rels", [])), self.traducao.rels_ativos()
                    if ativos and ativos <= meus:
                        self.traducao.parar()                       # só tem capítulos deste comando: encerra o tradutor
                    else:
                        for rel in meus & ativos:
                            self.traducao.cancelar_item(rel)         # há mais coisas na fila: cancela só os deste comando
            elif c["estado"] != "cancelando":
                return 409, {"erro": "Este comando já terminou.", "comando": self._publico(c)}
            self._gravar()
            self._ligar_relogio()
            return 200, {"comando": self._publico(c)}

    # ------------------------------------------------------------------ consulta
    def _progresso(self, c: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if c["estado"] not in ("executando", "cancelando"):
            return None
        mine = c["id"]
        for t in self._tarefas():
            if t.get("comando") == mine:
                return {k: t[k] for k in ("obra", "capitulo", "etapa", "progresso", "na_fila") if k in t}
        return None

    def _publico(self, c: Dict[str, Any]) -> Dict[str, Any]:
        base = {k: c[k] for k in ("id", "tipo", "params", "quando", "estado", "criado", "inicio", "fim", "mensagem")}
        return {**base, "progresso": self._progresso(c)}

    def estado(self, liberado: bool = False) -> Dict[str, Any]:
        with self._lock:
            lista = [self._publico(c) for c in self._cmds if not self._oculto(c, liberado)]
            return {"ocupacao": self.ocupacao(liberado), "comandos": lista[-MAX_REGISTROS:], "agora": time.time()}
