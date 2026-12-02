"""Idioma original de cada obra. O padrão é o inglês (fluxo principal); japonês, coreano e espanhol são o suporte secundário.

Fica em `<obra>/idioma.json` ({"origem": "ja"}). Sem o arquivo, a obra é em inglês, e tudo funciona como sempre funcionou.
Uma obra tem um idioma só: as falas de idiomas diferentes nunca se misturam numa preparação.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Dict

from baixador.nucleo.erros import ErroBaixador
from baixador.traducao import edicoes

PADRAO = "en"
IDIOMAS: Dict[str, str] = {"en": "inglês", "ja": "japonês", "ko": "coreano", "es": "espanhol"}


def valido(codigo: object) -> bool:
    return isinstance(codigo, str) and codigo in IDIOMAS


def da_pasta_da_obra(pasta_obra: Path) -> str:
    """Idioma de uma pasta de obra. Arquivo ausente ou fora do formato = inglês."""
    try:
        d = json.loads((Path(pasta_obra) / "idioma.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return PADRAO
    codigo = d.get("origem") if isinstance(d, dict) else None
    return codigo if valido(codigo) else PADRAO


def ler(raiz: Path, obra: str) -> str:
    return da_pasta_da_obra(edicoes._pasta_obra(raiz, obra))


def do_capitulo(pasta: Path) -> str:
    """Idioma da obra a que o capítulo (`<obra>/<capítulo>`) pertence."""
    return da_pasta_da_obra(Path(pasta).parent)


def gravar(raiz: Path, obra: str, codigo: str) -> str:
    if not valido(codigo):
        raise ErroBaixador("Idioma desconhecido. Use inglês, japonês ou coreano.")
    arquivo = edicoes._pasta_obra(raiz, obra) / "idioma.json"
    if codigo == PADRAO:                              # o padrão não deixa arquivo
        if arquivo.is_file():
            arquivo.unlink()
        return codigo
    tmp = arquivo.with_name(arquivo.name + ".tmp")
    tmp.write_text(json.dumps({"origem": codigo}), encoding="utf-8")
    os.replace(tmp, arquivo)
    return codigo
