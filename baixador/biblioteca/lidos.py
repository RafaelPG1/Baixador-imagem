"""Capítulos já lidos no notebook: `dados/lidos.json`, {caminho relativo (`Obra/Cap 001`): instante em que foi marcado (ms)}.

É a fonte oficial de "lido": a presença da chave diz que está lido; o valor só serve à sincronia com o celular (o mais novo vence, ver `historico`).
Formato antigo (lista de caminhos, sem datas) continua sendo lido: vale data 0 até alguém marcar de novo.

Fica em arquivo, não no navegador: a página do notebook usa uma porta nova a cada abertura, então o LocalStorage dela
seria perdido ao fechar o programa. O celular tem porta fixa e guarda o seu próprio histórico no LocalStorage.
"""

from __future__ import annotations

import json
import os
import threading
import time
from typing import Dict, Iterable, Optional

from baixador import configuracao

ARQUIVO = configuracao.DADOS / "lidos.json"
_trava = threading.Lock()
_cache = {"assinatura": None, "lidos": frozenset(), "datas": {}}


def _assinatura() -> object:
    try:
        st = os.stat(ARQUIVO)
        return (st.st_mtime_ns, st.st_size)
    except OSError:
        return None


def _agora() -> int:
    return int(time.time() * 1000)


def _ler() -> Dict[str, int]:
    try:
        dados = json.loads(ARQUIVO.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}                                                # ausente ou corrompido = nada lido (nunca derruba a biblioteca)
    if isinstance(dados, list):                                  # formato antigo: só os caminhos
        return {r: 0 for r in dados if isinstance(r, str)}
    if isinstance(dados, dict):
        return {r: (t if isinstance(t, int) and not isinstance(t, bool) and t > 0 else 0) for r, t in dados.items()}
    return {}


def _carregar() -> None:
    ass = _assinatura()
    if ass != _cache["assinatura"] or len(_cache["lidos"]) != len(_cache["datas"]):     # (o 2º teste: quem zera só o conjunto, como os testes, força a releitura)
        datas = _ler()
        _cache.update(assinatura=ass, lidos=frozenset(datas), datas=datas)


def todos() -> frozenset:
    """Conjunto atual; só relê o arquivo quando ele muda (a biblioteca consulta isto a cada atualização da lista)."""
    with _trava:
        _carregar()
        return _cache["lidos"]  # type: ignore[return-value]


def datas() -> Dict[str, int]:
    """{caminho: instante da marcação em ms; 0 = lido antes de a data ser guardada} (cópia)."""
    with _trava:
        _carregar()
        return dict(_cache["datas"])  # type: ignore[arg-type]


def _gravar(lidos: Dict[str, int]) -> None:
    ARQUIVO.parent.mkdir(parents=True, exist_ok=True)
    tmp = ARQUIVO.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(sorted(lidos.items())), ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, ARQUIVO)                                     # troca atômica: queda no meio da gravação não perde o histórico


def atualizar(marcar: Optional[Dict[str, int]] = None, desmarcar: Iterable[str] = ()) -> None:
    """Marca `{caminho: instante}` e desmarca `desmarcar` numa gravação só. Não grava se nada mudou."""
    with _trava:
        atual = _ler()
        novo = dict(atual)
        for r in desmarcar:
            novo.pop(r, None)
        novo.update(marcar or {})
        if novo != atual:
            _gravar(novo)
            _cache["assinatura"] = None


def marcar(rel: str, lido: bool, t: Optional[int] = None) -> None:
    if lido:
        atualizar({rel: int(t or _agora())})
    else:
        atualizar(None, [rel])


def esquecer(rels: list) -> None:
    """Capítulos apagados do disco saem do histórico."""
    atualizar(None, rels)


def mover(antigo: str, novo: str) -> None:
    """Capítulo (ou obra inteira) renomeado: o histórico acompanha o novo caminho (com a data que já tinha)."""
    if antigo == novo:
        return
    with _trava:
        atual = _ler()
        mudou = {novo + r[len(antigo):]: t for r, t in atual.items() if r == antigo or r.startswith(antigo + "/")}
        if not mudou:
            return
        _gravar({r: t for r, t in atual.items() if not (r == antigo or r.startswith(antigo + "/"))} | mudou)
        _cache["assinatura"] = None
