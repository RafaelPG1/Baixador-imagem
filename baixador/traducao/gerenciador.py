"""Várias obras sendo traduzidas ao mesmo tempo, cada uma na sua fila.

`TarefaTraducao` (executor.py) continua sendo UMA fila sequencial de capítulos; aqui há uma dessas por obra. Assim capítulos de obras
diferentes nunca se misturam (itens, andamento, cancelar, retomar e tentar de novo são de cada obra) e o motor de tradução não foi alterado.

O que é compartilhado:
- as vagas: no máximo `SIMULTANEAS` capítulos rodam o tradutor (Node/Ollama/OCR) ao mesmo tempo, somando todas as obras. As outras esperam a vez
  (o item aparece como "Aguardando vaga"). Dentro de uma obra a ordem é a de sempre;
- o arquivo `dados/fila.json` (mesmo formato de antes, com `motor`/`modelo` também em cada item);
- o log geral (cada linha leva o nome da obra) e o instantâneo que a interface lê (mesmas chaves de antes, mais `obras`).

A interface deste objeto é a mesma de `TarefaTraducao`: quem só chamava `servidor.traducao.X` continua funcionando.
"""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from baixador.biblioteca import organizacao as org
from baixador.nucleo import duravel
from baixador.nucleo.erros import ErroBaixador
from baixador.traducao import config
from baixador.traducao.executor import ESCALA, ErroTraducao, TarefaTraducao, disponibilidade

SIMULTANEAS = 2                              # capítulos no tradutor ao mesmo tempo (todas as obras). `BAIXADOR_TRADUCAO_SIMULTANEAS` muda (1 a 4)
_MAX_LOG = 4000
_ATRASO_GRAVAR_S = 0.25


def _simultaneas() -> int:
    try:
        return max(1, min(4, int(os.environ.get("BAIXADOR_TRADUCAO_SIMULTANEAS", SIMULTANEAS))))
    except ValueError:
        return SIMULTANEAS


def _chave_da_pasta(pasta: Path) -> str:
    return org._chave(Path(pasta).parent.name)


def _chave_do_rel(rel: str) -> str:
    return org._chave(str(rel).split("/", 1)[0])


class GerenciadorTraducao:
    def __init__(self, simultaneas: Optional[int] = None) -> None:
        self._lock = threading.RLock()                    # só protege o dicionário de faixas e o log; nunca é mantida enquanto se pede a trava de uma faixa
        self._faixas: Dict[str, TarefaTraducao] = {}      # chave da obra → fila da obra
        self._nomes: Dict[str, str] = {}                  # chave da obra → nome da pasta (para mostrar)
        self.vagas = max(1, int(simultaneas or _simultaneas()))
        self._vaga = threading.Semaphore(self.vagas)
        self._urgentes: set = set()                       # filas com tradução pronta esperando vaga
        self.log: List[str] = []
        self.ao_aguardar: Optional[Callable[[Path], Any]] = None
        self._arquivo_fila: Optional[Path] = None
        self._fila_salva: Optional[str] = None
        self._duracoes: Dict[str, List[float]] = {}
        self._gravar_evt = threading.Event()
        self._gravador: Optional[threading.Thread] = None
        self._ultima: Optional[str] = None                # chave da última obra mexida (para `pasta`)
        self._inicio_sessao = 0.0                         # quando a rodada atual começou (nada rodava antes): a interface zera o log ao ver isto mudar

    # -- faixas
    def _faixa(self, pasta: Path) -> TarefaTraducao:
        chave = _chave_da_pasta(pasta)
        with self._lock:
            t = self._faixas.get(chave)
            if t is None:
                nome = Path(pasta).parent.name
                t = TarefaTraducao()
                t.vaga = self._vaga
                t.urgentes = self._urgentes
                t.pedir_vaga = self._liberar_vaga
                t._duracoes = self._duracoes              # o histórico de tempos é um só (a estimativa vale para todas as obras)
                t._arquivo_fila = self._arquivo_fila
                t.ao_aguardar = lambda p: self.ao_aguardar(p) if self.ao_aguardar else None
                t.ao_salvar = self._pedir_gravar
                t.ao_registrar = lambda m, n=nome: self._registrar_geral(n, m)
                self._faixas[chave], self._nomes[chave] = t, nome
            self._ultima = chave
            return t

    def _todas(self) -> List[TarefaTraducao]:
        with self._lock:
            return list(self._faixas.values())

    def _liberar_vaga(self) -> None:
        """Pausa preparações de outras obras até haver uma vaga a caminho para cada tradução pronta esperando."""
        faixas = self._todas()
        faltam = len(self._urgentes) - sum(t._ceder.is_set() for t in faixas)
        for t in faixas:
            if faltam <= 0:
                return
            if t.pausar_preparacao():
                faltam -= 1

    def limpar_prontos_periodico(self, intervalo: float = 60.0) -> None:
        """A cada `intervalo` tira da LISTA os capítulos já traduzidos (nenhum arquivo é apagado)."""
        def laco() -> None:
            while True:
                time.sleep(intervalo)
                try:
                    self.limpar_registros(["pronto"])
                except Exception:  # noqa: BLE001 — a limpeza nunca derruba o programa
                    pass

        threading.Thread(target=laco, name="limpar-traduzidos", daemon=True).start()

    def _por_obra(self, pastas: List[Path]) -> Dict[str, List[Path]]:
        grupos: Dict[str, List[Path]] = {}
        for p in pastas:
            grupos.setdefault(_chave_da_pasta(Path(p)), []).append(Path(p))
        return grupos

    def _distribuir(self, pastas: List[Path], aplicar: Callable[[TarefaTraducao, List[Path]], int]) -> int:
        """Cada obra recebe só os seus capítulos. Uma obra que recusa (ex.: outro motor já rodando NELA) não impede as outras; o erro só sobe se nenhuma aceitou."""
        if not pastas:
            raise ErroTraducao("Nenhum conjunto para traduzir.")
        feitos, erro = 0, None
        with self._lock:
            if not any(t.estado == "executando" for t in self._faixas.values()):      # nada rodava: começa uma rodada nova (log e início zerados)
                self.log.clear()
                self._inicio_sessao = time.time()
        for grupo in self._por_obra(list(pastas)).values():
            try:
                feitos += aplicar(self._faixa(grupo[0]), grupo) or 0
            except (RuntimeError, ErroBaixador) as e:
                erro = erro or e
        if not feitos and erro is not None:
            raise erro
        return feitos or len(pastas)

    # -- início (mesmos nomes de TarefaTraducao)
    def iniciar(self, pasta: Path, cfg: Optional[Dict[str, Any]] = None) -> None:
        self.iniciar_lote([pasta], cfg=cfg)

    def iniciar_lote(self, pastas: List[Path], *_ignorados: Any, cfg: Optional[Dict[str, Any]] = None, **__ignorados: Any) -> None:
        self._distribuir(list(pastas), lambda t, g: (t.iniciar_lote(g, cfg=cfg), len(g))[1])

    def adicionar(self, pastas: List[Path], cfg: Optional[Dict[str, Any]] = None) -> int:
        return self._distribuir(list(pastas), lambda t, g: t.adicionar(g, cfg=cfg))

    def iniciar_ou_enfileirar_web(self, pastas: List[Path], importado: bool = True, google: bool = False) -> int:
        return self._distribuir(list(pastas), lambda t, g: t.iniciar_ou_enfileirar_web(g, importado=importado, google=google))

    def preparar_web(self, pastas: List[Path]) -> int:
        return self.iniciar_ou_enfileirar_web(pastas, importado=False)

    # -- consultas
    def rels_ativos(self) -> set:
        return set().union(*(t.rels_ativos() for t in self._todas())) if self._faixas else set()

    def rels_em_preparacao(self) -> set:
        return set().union(*(t.rels_em_preparacao() for t in self._todas())) if self._faixas else set()

    def preparando(self) -> bool:
        return any(t.preparando() for t in self._todas())

    def anotar_etapa(self, rel: str, etapa: str) -> None:
        t = self._faixas.get(_chave_do_rel(rel))
        if t is not None:
            t.anotar_etapa(rel, etapa)

    @property
    def pasta(self) -> Optional[Path]:
        with self._lock:
            ordem = ([self._faixas[self._ultima]] if self._ultima in self._faixas else []) + list(self._faixas.values())
        return next((t.pasta for t in ordem if t.pasta is not None), None)

    # -- controle (cada um age só na obra do capítulo)
    def parar(self, obra: Optional[str] = None) -> None:
        """Cancela tudo, ou só a fila de uma obra."""
        if obra:
            t = self._faixas.get(org._chave(obra))
            if t is not None:
                t.parar()
            return
        for t in self._todas():
            t.parar()

    def cancelar_item(self, rel: str) -> str:
        t = self._faixas.get(_chave_do_rel(rel))
        return t.cancelar_item(rel) if t is not None else ""

    def _por_rels(self, rels: Any) -> List[TarefaTraducao]:
        if not rels:
            return self._todas()
        chaves = {_chave_do_rel(r) for r in ([rels] if isinstance(rels, str) else rels)}
        return [t for c, t in self._faixas.items() if c in chaves]

    def retomar(self, rels: Any = None) -> int:
        n, erro = 0, None
        for t in self._por_rels(rels):
            try:
                n += t.retomar(rels)
            except RuntimeError as e:
                erro = erro or e
        if not n and erro is not None:
            raise erro
        return n

    def remover_interrompido(self, rel: str) -> bool:
        t = self._faixas.get(_chave_do_rel(rel))
        return t.remover_interrompido(rel) if t is not None else False

    def tentar_novamente(self, rel: Any = "") -> int:
        alvo = [rel] if isinstance(rel, str) and rel else list(rel or [])
        n, erro = 0, None
        for t in self._por_rels(alvo):
            try:
                n += t.tentar_novamente(alvo if alvo else "")
            except ErroTraducao as e:
                erro = erro or e
            except RuntimeError as e:
                erro = erro or e
        if not n:
            raise erro or ErroTraducao("Não há capítulo cancelado ou com erro para tentar de novo.")
        return n

    def limpar_registros(self, estados: Any) -> int:
        if not ({"cancelado", "pronto"} & set(estados or [])):
            raise ErroTraducao("Escolha o que limpar: cancelados ou traduzidos.")
        n = sum(t.limpar_registros(estados) for t in self._todas())
        with self._lock:                                  # obra sem nada para mostrar: some do painel
            for c in [c for c, t in self._faixas.items() if not t.itens and t.estado != "executando"]:
                del self._faixas[c], self._nomes[c]
        return n

    def retomar_paradas(self, rels: Any = None, recomecar: bool = False) -> Dict[str, int]:
        saida = {"retomados": 0, "refeitos": 0, "travados": 0}
        for t in self._por_rels(rels):
            for k, v in t.retomar_paradas(rels, recomecar).items():
                saida[k] = saida.get(k, 0) + v
        return saida

    def registrar(self, mensagem: str) -> None:
        self._registrar_geral("Google", mensagem)

    # -- log geral
    def _registrar_geral(self, obra: str, mensagem: str) -> None:
        with self._lock:                                  # lock folha: nada é pedido de dentro dela
            if len(self.log) < _MAX_LOG:
                self.log.append(f"[{obra}] {mensagem}")

    # -- andamento
    def instantaneo(self, desde_log: int = 0) -> Dict[str, Any]:
        with self._lock:
            faixas = list(self._faixas.items())
            nomes = dict(self._nomes)
            log, log_total = self.log[desde_log:], len(self.log)
        fotos = [(c, nomes.get(c, c), t.instantaneo(0)) for c, t in faixas]
        ativas = [f for _, _, f in fotos if f["estado"] == "executando"]
        itens: List[Dict[str, Any]] = []
        obras: List[Dict[str, Any]] = []
        for c, nome, f in fotos:
            itens += [{**i, "obra": nome, "faixa": c} for i in f["itens"]]
            obras.append({
                "obra": nome, "faixa": c, "estado": f["estado"], "erro": f["erro"], "feitas": f["feitas"], "total": f["total"] or ESCALA,
                "prontos": f["prontos"], "capitulos": f["capitulos"], "aguardando": f["aguardando"], "modo": f["modo"], "cancelando": f["cancelando"],
                "eta": f["eta"], "sem_andamento": f["sem_andamento"], "itens": len(f["itens"]),
                "interrompidos": sum(i["estado"] == "interrompido" for i in f["itens"]),
                "com_problema": sum(i["estado"] in ("cancelado", "falhou") for i in f["itens"]), "resumo": f["resumo"],
            })
        estado = "executando" if ativas else "erro" if any(f["estado"] == "erro" for _, _, f in fotos) else "concluido" if any(f["estado"] == "concluido" for _, _, f in fotos) else "ocioso"
        em_conta = ativas or [f for _, _, f in fotos]
        etas = [f["eta"] for f in ativas if f["eta"] is not None]
        paradas = [f["sem_andamento"] for f in ativas if f["sem_andamento"] is not None]
        resumos = [f["resumo"] for _, _, f in fotos if f["resumo"]]
        resumo = None
        if resumos and not ativas:
            resumo = {"capitulos": sum(r.get("capitulos", 0) for r in resumos), "falas": sum(r.get("falas", 0) for r in resumos), "revisar": sum(r.get("revisar", 0) for r in resumos),
                      "erros": sum(r.get("erros", 0) for r in resumos), "falhas": [x for r in resumos for x in r.get("falhas", [])], "aguardando": sum(r.get("aguardando", 0) for r in resumos)}
        erros = [f"{nome}: {f['erro']}" for _, nome, f in fotos if f["estado"] == "erro" and f["erro"]]
        modos = sorted({f["modo"] for f in em_conta if f["modo"]})
        return {
            "estado": estado, "erro": "; ".join(erros) if erros and not ativas else None,
            "feitas": int(sum(f["feitas"] for f in em_conta) / len(em_conta)) if em_conta else 0, "total": ESCALA if em_conta else 0,
            "log": log, "log_total": log_total, "resumo": resumo,
            "prontos": sum(f["prontos"] for _, _, f in fotos), "capitulos": sum(f["capitulos"] for _, _, f in fotos), "aguardando": sum(f["aguardando"] for _, _, f in fotos),
            "modo": "+".join(modos), "cancelando": any(f["cancelando"] for f in ativas), "avisos": [a for _, _, f in fotos for a in f["avisos"]],
            "eta": max(etas) if etas else None, "sem_andamento": max(paradas) if paradas else None, "itens": itens,
            "inicio": self._inicio_sessao, "fim": 0.0 if ativas else max([f["fim"] for _, _, f in fotos] or [0.0]), "agora": time.time(),
            "dependencias": disponibilidade(), "obras": obras, "vagas": self.vagas,
        }

    # -- fila persistente (`dados/fila.json`): o arquivo de sempre, agora com as filas de todas as obras
    def usar_arquivo_fila(self, arquivo: Path, raiz: Path) -> int:
        self._arquivo_fila = Path(arquivo)
        try:
            self._duracoes.update({k: [float(x) for x in v][-30:] for k, v in json.loads(self._arquivo_fila.with_name("historico_traducao.json").read_text(encoding="utf-8")).items()})
        except (OSError, ValueError, TypeError, AttributeError):
            pass
        for t in self._todas():
            t._arquivo_fila = self._arquivo_fila
        try:
            dados = json.loads(self._arquivo_fila.read_text(encoding="utf-8"))
            itens = dados["itens"]
            motor_base = dados["motor"] if dados.get("motor") in config.MOTORES else config.MOTOR_PADRAO
            modelo_base = dados["modelo"] if dados.get("modelo") in config.MODELOS else config.MODELO_PADRAO
        except (OSError, ValueError, KeyError, TypeError):
            return 0
        grupos: Dict[str, List[Dict[str, Any]]] = {}
        for r in itens if isinstance(itens, list) else []:
            if isinstance(r, dict) and r.get("rel"):
                grupos.setdefault(_chave_do_rel(r["rel"]), []).append(r)
        n = 0
        for grupo in grupos.values():
            primeiro = grupo[0]
            motor = primeiro["motor"] if primeiro.get("motor") in config.MOTORES else motor_base
            modelo = primeiro["modelo"] if primeiro.get("modelo") in config.MODELOS else modelo_base
            pasta = Path(raiz) / str(primeiro["rel"])
            t = self._faixa(pasta)
            feitos = t.restaurar(grupo, motor, modelo, raiz)
            n += feitos
            if not feitos and not t.itens:
                with self._lock:
                    c = _chave_da_pasta(pasta)
                    self._faixas.pop(c, None), self._nomes.pop(c, None)
        self._fila_salva = self._juntar_fila()
        return n

    def _juntar_fila(self) -> str:
        itens, motor, modelo = [], "", ""
        for t in self._todas():
            try:
                parcial = json.loads(t._instantaneo_da_fila())
            except ValueError:
                continue
            if not parcial.get("itens"):
                continue
            motor, modelo = motor or parcial.get("motor", ""), modelo or parcial.get("modelo", "")
            itens += [{**i, "motor": parcial.get("motor"), "modelo": parcial.get("modelo")} for i in parcial["itens"]]
        return json.dumps({"versao": 2, "motor": motor or config.MOTOR_PADRAO, "modelo": modelo or config.MODELO_PADRAO, "itens": itens}, ensure_ascii=False, indent=1) if itens else "{}"

    def _pedir_gravar(self) -> None:
        """Chamado pelas faixas (com a trava delas): só avisa. Quem junta e grava é uma thread à parte, para não haver trava cruzada."""
        if self._arquivo_fila is None:
            return
        with self._lock:
            if self._gravador is None or not self._gravador.is_alive():
                self._gravador = threading.Thread(target=self._laco_gravar, name="fila-traducao", daemon=True)
                self._gravador.start()
        self._gravar_evt.set()

    def _laco_gravar(self) -> None:
        while self._gravar_evt.wait(30):
            time.sleep(_ATRASO_GRAVAR_S)                  # junta vários avisos seguidos numa gravação só
            self._gravar_evt.clear()
            self.gravar_agora()

    def gravar_agora(self) -> None:
        """Grava `fila.json` se mudou. Falha ao gravar nunca derruba a tradução."""
        if self._arquivo_fila is None:
            return
        conteudo = self._juntar_fila()
        with self._lock:
            if conteudo == self._fila_salva:
                return
            try:
                if conteudo == "{}":
                    self._arquivo_fila.unlink(missing_ok=True)
                else:
                    duravel.gravar_texto(self._arquivo_fila, conteudo)
                self._fila_salva = conteudo
            except OSError:
                pass
