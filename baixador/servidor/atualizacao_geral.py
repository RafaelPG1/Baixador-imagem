"""Atualizar TODAS as obras: uma fila que repete, obra por obra, exatamente o que o botão "Atualizar" da Biblioteca faz.

Não há mecanismo próprio de download aqui: cada obra entra pelo mesmo `iniciar` (a função que atende `/api/manual/automatico`),
com os mesmos parâmetros (`atualizar`, `continuar`, navegador, pasta…) que a tela manda no botão individual. A fila só decide a ordem
e espera cada obra terminar (e o navegador ficar livre) antes de começar a próxima.
"""
from __future__ import annotations

import threading
import time
import unicodedata
from typing import Any, Callable, Dict, List, Optional

from baixador.navegador.manual import ESTADOS_ATIVOS


def _ordem(obra: Dict[str, Any]) -> str:
    """Alfabética sem acento: a mesma ordem da lista da aba Atualizações (a da biblioteca é por data e muda a cada download)."""
    return "".join(c for c in unicodedata.normalize("NFKD", obra["nome"]) if not unicodedata.combining(c)).casefold()


class AtualizacaoGeral:
    def __init__(self, manual: Any, listar_obras: Callable[..., List[Dict[str, Any]]], iniciar: Callable[[Dict[str, Any]], Optional[str]],
                 ao_terminar_obra: Optional[Callable[[str, str, str, int], None]] = None, passo_s: float = 0.5, espera_livre_s: float = 900.0):
        self.manual = manual
        self._listar_obras = listar_obras            # [{nome, ultima_url, capitulos}] já sem as obras ocultas/desligadas
        self._iniciar = iniciar                      # dados do "automatico" -> mensagem de erro ou None (levanta em erro de validação)
        self._ao_terminar = ao_terminar_obra         # (nome, status, mensagem, novos): guarda o resultado onde a aba Atualizações lê
        self._passo = passo_s
        self._espera_livre = espera_livre_s
        self._lock = threading.Lock()
        self._cancelar = threading.Event()
        self._estado: Dict[str, Any] = {"rodando": False, "total": 0, "feitas": 0, "obra": "", "resultados": [], "cancelada": False, "fila": []}

    def instantaneo(self) -> Dict[str, Any]:
        with self._lock:
            return {**self._estado, "resultados": list(self._estado["resultados"])}

    def rodando(self) -> bool:
        return bool(self._estado["rodando"])

    def cancelar(self) -> bool:
        if not self.rodando():
            return False
        self._cancelar.set()
        if self.manual.automatico_ativo:
            self.manual.fechar_navegador()           # o mesmo "fechar" da tela: o automático para e o que já baixou fica salvo
        return True

    def limpar(self) -> bool:
        """Tira da tela o resultado da última atualização geral. Nada baixado é apagado; rodando, não mexe."""
        with self._lock:
            if self._estado["rodando"]:
                return False
            self._estado.update({"total": 0, "feitas": 0, "resultados": [], "sem_endereco": [], "cancelada": False, "fila": []})
        return True

    def iniciar(self, params: Dict[str, Any], nomes: Optional[List[str]] = None) -> Optional[str]:
        """Começa a fila. `params`: o que o botão individual manda (menos url/obra). Devolve mensagem de erro ou None."""
        with self._lock:
            if self._estado["rodando"]:
                return "Já há uma atualização geral em andamento."
            all_ = sorted(self._listar_obras(), key=_ordem)
            obras = [o for o in all_ if o.get("ultima_url") and (nomes is None or o["nome"] in nomes)]
            sem_endereco = [o["nome"] for o in all_ if not o.get("ultima_url") and (nomes is None or o["nome"] in nomes)]
            if not obras:
                return "Nenhuma obra com endereço do último capítulo para atualizar."
            if not self._ocioso():
                return "O navegador da aba “Baixar imagens” está em uso. Termine ou feche-o e tente de novo."
            self._cancelar.clear()
            self._estado = {"rodando": True, "total": len(obras), "feitas": 0, "obra": "", "resultados": [], "cancelada": False,
                            "sem_endereco": sem_endereco, "fila": [o["nome"] for o in obras]}
        threading.Thread(target=self._rodar, args=(obras, dict(params)), daemon=True, name="atualizacao-geral").start()
        return None

    def _ocioso(self) -> bool:
        m = self.manual
        return not m.automatico_ativo and not m.salvando and m.estado not in ESTADOS_ATIVOS

    def _esperar(self, condicao: Callable[[], bool], limite_s: float) -> bool:
        fim = time.monotonic() + limite_s
        while time.monotonic() < fim:
            if condicao():
                return True
            if self._cancelar.is_set():
                return False
            time.sleep(self._passo)
        return condicao()

    def _guardar(self, nome: str, status: str, msg: str, antes: int, depois: int) -> None:
        novos = max(0, depois - antes)
        with self._lock:
            self._estado["resultados"].append({"obra": nome, "status": status, "mensagem": msg, "novos": novos})
            self._estado["feitas"] += 1
        if self._ao_terminar:
            try:
                self._ao_terminar(nome, status, msg, novos)
            except Exception:
                pass

    def _contar(self, nome: str) -> int:
        try:
            return next((o["capitulos"] for o in self._listar_obras(True) if o["nome"] == nome), 0)  # type: ignore[call-arg]
        except Exception:
            return 0

    def _rodar(self, obras: List[Dict[str, Any]], params: Dict[str, Any]) -> None:
        try:
            for o in obras:
                if self._cancelar.is_set():
                    break
                nome = o["nome"]
                with self._lock:
                    self._estado["obra"] = nome
                if not self._esperar(self._ocioso, self._espera_livre):
                    if not self._cancelar.is_set():
                        self._guardar(nome, "erro", "O navegador ficou em uso; esta obra fica para a próxima atualização.", 0, 0)
                    continue
                antes = int(o.get("capitulos") or 0)
                inicio_log = len(self.manual.log)
                try:
                    # mesmos dados do botão individual; `atualizar` faz o programa partir do último capítulo salvo sem baixá-lo de novo
                    erro = self._iniciar({**params, "url": o["ultima_url"], "obra": nome, "numero": "", "titulo": "", "continuar": True, "atualizar": True})
                except Exception as e:
                    erro = str(e) or e.__class__.__name__
                if erro:
                    self._guardar(nome, "erro", erro, antes, antes)
                    continue
                self._esperar(lambda: not self.manual.automatico_ativo, 24 * 3600.0)
                if self.manual.estado in ESTADOS_ATIVOS and not self.manual.automatico_ativo:
                    self.manual.fechar_navegador()       # o automático fecha o navegador sozinho; se ficou aberto, fecha antes da próxima obra
                self._esperar(self._ocioso, 60.0)
                depois = self._contar(nome)
                linhas = [l for l in self.manual.log[inicio_log:] if l.strip()]
                msg = linhas[-1][:200] if linhas else ""
                if self._cancelar.is_set():
                    self._guardar(nome, "cancelada", "Cancelada.", antes, depois)
                    break
                status = "erro" if any(l.startswith(("Erro", "Não consegui", "Não achei")) for l in linhas[-3:]) and depois <= antes else "ok"
                self._guardar(nome, status, msg, antes, depois)
        finally:
            with self._lock:
                self._estado.update({"rodando": False, "obra": "", "cancelada": self._cancelar.is_set()})
