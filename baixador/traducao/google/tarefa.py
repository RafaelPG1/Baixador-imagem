"""Tarefa do Google Tradutor: traduz, em outra thread, os capítulos que o motor "web" deixou com os textos prontos.

Para cada capítulo: lê `web/textos.json`, envia ao Google só as falas que ainda não têm tradução importada (retomável), aplica a etapa de
qualidade (correções da obra, detector e, se ligada, revisão com IA só das suspeitas) e IMPORTA pelo mesmo caminho do "IA na web"
(`web_ia.analisar/gravar`: confere hash, ids, duplicadas e "original reenviado"). Só capítulos COMPLETOS são entregues ao tradutor para
terminar; os parciais ficam como estão e podem ser tentados de novo. Ids, ordem e quantidade de falas nunca mudam aqui.
Textos das obras não vão para log nem para o relatório de andamento; só `qualidade_google.json` (dentro do capítulo) guarda antes/depois.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from baixador.nucleo import ambiente, duravel
from baixador.traducao import config, idioma as idiomas, web_ia
from baixador.traducao.google import fila
from baixador.traducao.google.navegador import Cancelado, ErroGoogle, GoogleTradutor
from baixador.traducao.qualidade import processar, revisao_ia
from baixador.traducao.qualidade.modelos import Fala

ARQUIVO_RELATORIO = "qualidade_google.json"
ARQUIVO_SINAIS = "sinais.json"                # em traducao.nova/web: lido pelo tradutor (Node) para marcar falas "revisar"
MAX_LOG = 500
USAR_DICIONARIO = True      # dicionário (Hunspell, ~290 MB enquanto carregado) no detector; os testes desligam


def _um_bot(origem: str, destino: str, cancelado: Callable[[], bool]) -> GoogleTradutor:
    bot = GoogleTradutor(origem=origem, destino=destino, cancelado=cancelado)
    bot.iniciar()
    return bot


def _cliente_ollama(cfg: Dict[str, Any]) -> revisao_ia.ClienteOllama:
    return revisao_ia.ClienteOllama(url=ambiente.ler_env().get("OLLAMA_URL") or None, modelo=cfg.get("modelo"))


class ErroCapitulo(ErroGoogle):
    """Problema só deste capítulo (a fila segue com os outros)."""


class TarefaGoogle:
    def __init__(self, raiz: Path, concluir: Callable[[List[Path]], Any], anotar: Callable[[str, str], None] = lambda _r, _e: None,
                 registrar: Callable[[str], None] = lambda _m: None, mais_vem: Callable[[], bool] = lambda: False,
                 criar_bot: Callable[[str, str, Callable[[], bool]], Any] = _um_bot, criar_cliente: Callable[[Dict[str, Any]], Any] = _cliente_ollama,
                 ler_config: Callable[[], Dict[str, Any]] = config.ler, esperar_concluir: float = 10.0) -> None:
        self.raiz = Path(raiz)
        self._concluir, self._anotar, self._registrar_fora, self._mais_vem = concluir, anotar, registrar, mais_vem
        self._criar_bot, self._criar_cliente, self._ler_config, self._esperar_concluir = criar_bot, criar_cliente, ler_config, esperar_concluir
        self._lock = threading.RLock()
        self._thread: Optional[threading.Thread] = None
        self._cancelar = threading.Event()
        self._fila: List[Path] = []
        self.estado = "ocioso"                        # ocioso | executando | concluido | erro
        self.erro: Optional[str] = None
        self.log: List[str] = []
        self.capitulos: Dict[str, Dict[str, Any]] = {}   # rel -> {estado: fila|traduzindo|pronto|parcial|falhou|cancelado, feitas, total, motivo}

    # -- público
    @property
    def rodando(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def enfileirar(self, pastas: List[Path]) -> int:
        """Põe capítulos (com textos preparados) na fila do Google e liga a thread se preciso. Devolve quantos entraram."""
        n = 0
        with self._lock:
            ja = {self._rel(p) for p in self._fila} | {r for r, c in self.capitulos.items() if c["estado"] == "traduzindo"}
            for p in map(Path, pastas):
                rel = self._rel(p)
                if rel in ja:
                    continue
                ja.add(rel)
                self._fila.append(p)
                self.capitulos[rel] = {"estado": "fila", "feitas": 0, "total": 0}
                n += 1
            if n and not self.rodando:
                self._cancelar = threading.Event()
                self.estado, self.erro = "executando", None
                self._thread = threading.Thread(target=self._rodar, daemon=True)
                self._thread.start()
        return n

    def cancelar(self) -> None:
        self._cancelar.set()

    def instantaneo(self) -> Dict[str, Any]:
        with self._lock:
            return {"estado": self.estado, "erro": self.erro, "capitulos": {k: dict(v) for k, v in self.capitulos.items()}, "log": list(self.log[-50:]),
                    "cancelando": self.rodando and self._cancelar.is_set()}

    # -- interno
    @staticmethod
    def _rel(pasta: Path) -> str:
        return f"{Path(pasta).parent.name}/{Path(pasta).name}"

    def _log(self, msg: str) -> None:
        with self._lock:
            if len(self.log) < MAX_LOG:
                self.log.append(msg)
        try:
            self._registrar_fora(msg)
        except Exception:
            pass

    def _situacao(self, rel: str, **campos: Any) -> None:
        with self._lock:
            self.capitulos.setdefault(rel, {"estado": "fila", "feitas": 0, "total": 0}).update(campos)

    def _rodar(self) -> None:
        bot = None
        try:
            while not self._cancelar.is_set():
                with self._lock:
                    pasta = self._fila.pop(0) if self._fila else None
                if pasta is None:
                    if self._mais_vem():                  # o tradutor ainda prepara capítulos: mantém a janela aberta
                        time.sleep(0.5)
                        continue
                    break
                rel = self._rel(pasta)
                try:
                    bot = self._capitulo(pasta, rel, bot)
                except Cancelado:
                    self._situacao(rel, estado="cancelado")
                except ErroGoogle as e:
                    self._situacao(rel, estado="falhou", motivo=str(e)[:300])
                    self._log(f"{pasta.name}: {str(e)[:300]}")
                    if not isinstance(e, ErroCapitulo) and not (bot and bot.aberto()):   # janela fechada/bloqueio: não adianta seguir com os demais
                        raise
                except Exception as e:  # noqa: BLE001 — um capítulo ruim não derruba a fila
                    self._situacao(rel, estado="falhou", motivo=f"{type(e).__name__}: {str(e)[:200]}")
                    self._log(f"{pasta.name}: erro inesperado ({type(e).__name__}).")
            if self._cancelar.is_set():
                with self._lock:
                    for p in self._fila:
                        self._situacao(self._rel(p), estado="cancelado")
                    self._fila.clear()
            with self._lock:
                self.estado = "concluido"
            self._log("Google Tradutor: fila encerrada." if not self._cancelar.is_set() else "Google Tradutor: cancelado.")
        except ErroGoogle as e:
            with self._lock:
                self.estado, self.erro = "erro", str(e)[:300]
                for p in self._fila:
                    self._situacao(self._rel(p), estado="falhou", motivo=self.erro)
                self._fila.clear()
            self._log(self.erro or "")
        except Exception as e:  # noqa: BLE001
            with self._lock:
                self.estado, self.erro = "erro", f"Erro inesperado no Google Tradutor ({type(e).__name__})."
            self._log(self.erro)
        finally:
            if bot is not None:
                try:
                    bot.fechar()
                except Exception:
                    pass

    def _capitulo(self, pasta: Path, rel: str, bot: Any) -> Any:
        textos = web_ia.ler_textos(pasta)
        if not textos:
            raise ErroCapitulo("Os textos deste capítulo não foram preparados (ou o capítulo já foi encerrado).")
        codigo, unidades = textos["codigo"], textos["unidades"]
        lingua = textos.get("idioma") or idiomas.PADRAO
        ja = web_ia.ler_importadas(pasta, textos)
        faltam = [u for u in unidades if u["id"] not in ja]
        self._situacao(rel, estado="traduzindo", feitas=len(unidades) - len(faltam), total=len(unidades), motivo="")
        if faltam:
            if bot is None:
                self._log("Abrindo o Google Tradutor…")
                bot = self._criar_bot(lingua, "pt", self._cancelar.is_set)
            elif getattr(bot, "origem", lingua) != lingua:
                bot.definir_idioma("src", lingua)
            self._traduzir(pasta, rel, codigo, lingua, unidades, faltam, bot)
        else:
            self._log(f"{pasta.name}: todas as falas já estavam traduzidas; terminando o capítulo.")
        self._finalizar(pasta, rel, textos)
        return bot

    def _traduzir(self, pasta: Path, rel: str, codigo: str, lingua: str, unidades: List[Dict[str, str]], faltam: List[Dict[str, str]], bot: Any) -> None:
        cfg = self._ler_config()
        total, base = len(unidades), len(unidades) - len(faltam)
        registros = fila.montar_registros(faltam, codigo)          # valida o tamanho de cada fala antes de enviar qualquer coisa
        fonte = {u["id"]: " ".join(u["fonte"].split()) for u in faltam}

        def progresso(msg: str) -> None:
            if msg.startswith("Google:"):
                self._log(f"{pasta.name}: {msg}")

        feitas = [0]

        def depois(bloco: List[str], trad: List[Optional[str]]) -> None:
            feitas[0] += sum(1 for t in trad if t is not None)
            self._situacao(rel, feitas=base + feitas[0])
            self._anotar(rel, f"Google: {base + feitas[0]}/{total} falas")

        try:
            res = fila.traduzir_registros(bot, registros, progresso, depois_do_bloco=depois)
        except fila.RegistroGrande as e:
            raise ErroCapitulo(str(e)) from None
        for a in res.avisos[:10]:
            self._log(f"{pasta.name}: aviso: {a}")
        falas: List[Fala] = []
        for r, t in zip(res.registros, res.traduzidos):
            if t is None:
                continue
            i = (fila.extrair_id(r) or "").split(":", 1)[-1]
            corpo = fila._corpo(t)
            if i in fonte and corpo:
                falas.append(Fala(id=i, origem=fonte[i], traducao=corpo))
        rel_q = None
        if falas:
            revisar = bool(cfg.get("google_revisao_ia")) and not self._cancelar.is_set()
            cliente = self._criar_cliente(cfg) if revisar else None
            if revisar:
                self._log(f"{pasta.name}: revisão com IA só das falas suspeitas.")
            rel_q = processar.processar(falas, pasta.parent, lingua, revisar_ia=revisar, cliente=cliente,
                                        progresso=lambda m: self._log(f"{pasta.name}: {m}"), cancelado=self._cancelar.is_set, usar_dicionario=USAR_DICIONARIO)
            for av in rel_q.avisos:
                self._log(f"{pasta.name}: {av}")
            self._gravar_qualidade(pasta, codigo, rel_q, [f.id for f in falas])
            self._importar(pasta, codigo, falas)
        if res.erro:
            raise ErroGoogle(f"Parou no {res.erro}")
        if res.interrompido or self._cancelar.is_set():
            raise Cancelado("cancelado")

    def _importar(self, pasta: Path, codigo: str, falas: List[Fala]) -> None:
        """Mesmo caminho da importação manual: toda a validação do "IA na web" vale aqui."""
        texto = "\n".join(f"[{codigo}:{f.id}] {' '.join((f.traducao or '').split())}" for f in falas)
        analise = web_ia.analisar(self.raiz, [texto])
        cap = next((c for c in analise["capitulos"].values() if c["codigo"] == codigo), None)
        if cap is None:
            raise ErroCapitulo("O capítulo não foi reconhecido na importação (código repetido em outro capítulo?).")
        if cap["original_reenviado"]:
            raise ErroCapitulo("O Google devolveu o texto original sem traduzir; nada foi importado. Confira os idiomas na janela do Google Tradutor.")
        web_ia.gravar({**analise, "capitulos": {cap["rel"]: cap}})
        ruins = len(cap["duplicados"]) + len(cap["quebrados"]) + len(cap["vazios"]) + len(cap["desconhecidos"])
        if ruins:
            self._log(f"{pasta.name}: {ruins} fala(s) recusadas pela conferência da importação; ficam pendentes.")

    def _gravar_qualidade(self, pasta: Path, codigo: str, rel_q: Any, ids: List[str]) -> None:
        """Relatório (antes/depois) no capítulo e `sinais.json` para o tradutor marcar as falas ainda suspeitas como "revisar"."""
        web = web_ia._dir_web(pasta)
        try:
            anterior = web_ia._json(Path(pasta) / ARQUIVO_RELATORIO)
            novo = rel_q.para_json()
            if isinstance(anterior, dict) and anterior.get("codigo") == codigo:
                novo["alteracoes"] = (anterior.get("alteracoes") or []) + novo["alteracoes"]
                novo["sinais"] = {**(anterior.get("sinais") or {}), **novo["sinais"]}
            duravel.gravar_texto(Path(pasta) / ARQUIVO_RELATORIO, json.dumps({"versao": 1, "codigo": codigo, **novo}, ensure_ascii=False, indent=1))
            antigos = web_ia._json(web / ARQUIVO_SINAIS)
            sinais = antigos.get("sinais", {}) if isinstance(antigos, dict) and antigos.get("codigo") == codigo else {}
            for i in ids:
                sinais.pop(i, None)                                # reavaliada agora: a marca antiga não vale mais
                marcas = [{"codigo": s.codigo, "detalhe": s.texto()[:300]} for s in rel_q.sinais.get(i, []) if s.severidade in ("alta", "media")]
                if marcas:
                    sinais[i] = marcas
            duravel.gravar_texto(web / ARQUIVO_SINAIS, json.dumps({"versao": 1, "codigo": codigo, "sinais": sinais}, ensure_ascii=False))
        except OSError as e:
            self._log(f"{pasta.name}: não consegui gravar o relatório de qualidade ({e.__class__.__name__}).")

    def _finalizar(self, pasta: Path, rel: str, textos: Dict[str, Any]) -> None:
        ja = web_ia.ler_importadas(pasta, textos)
        faltam = [u["id"] for u in textos["unidades"] if u["id"] not in ja]
        self._situacao(rel, feitas=len(textos["unidades"]) - len(faltam), total=len(textos["unidades"]))
        if faltam:
            self._situacao(rel, estado="parcial", motivo=f"{len(faltam)} fala(s) sem tradução")
            self._log(f"{pasta.name}: {len(faltam)} fala(s) ficaram sem tradução; o capítulo não foi concluído (tente de novo para as que faltam).")
            return
        erro = "cancelado"
        for _ in range(max(1, int(self._esperar_concluir))):       # o tradutor pode estar fechando a fila neste instante
            try:
                self._concluir([pasta])
                self._situacao(rel, estado="pronto", motivo="")
                self._log(f"{pasta.name}: traduzido pelo Google; terminando o capítulo.")
                return
            except RuntimeError as e:
                erro = str(e)
                if self._cancelar.wait(1.0):
                    break
        self._situacao(rel, estado="parcial", motivo="Traduções guardadas; falta aplicar o capítulo.")
        self._log(f"{pasta.name}: traduções guardadas, mas não deu para terminar agora ({erro[:120]}). Aplique pela aba IA na web.")
