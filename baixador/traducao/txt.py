"""TXT de uma tradução concluída, para o celular abrir, copiar e compartilhar.

Uma linha por fala, na ordem original das páginas: `[codigo:id] tradução`. `codigo` é o mesmo da exportação de revisão (`web_ia._codigo_rev`, derivado
do capítulo) e `id` é o id da fala em `traducao.json`; assim o texto volta ao capítulo certo se for editado fora e importado depois.
Só gera de tradução concluída (sem fala com erro): o arquivo é montado na hora a partir do `traducao.json` final, nunca de dados parciais.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from baixador.biblioteca import acervo, capitulo
from baixador.biblioteca import organizacao as org
from baixador.traducao.web_ia import _codigo_rev, _nome_seguro

SEM_TRADUCAO = "[sem tradução]"


def _linha(texto: Any) -> str:
    return " ".join(str(texto or "").split())


def txt_do_capitulo(raiz: Path, rel: str, com_original: bool = False) -> Optional[Tuple[str, str]]:
    """(nome do arquivo, conteúdo) ou None se o capítulo não existe ou a tradução não está concluída."""
    achado = next((c for o in acervo.listar_tudo(Path(raiz))["obras"] for c in o["capitulos"] if c["rel"] == rel), None)
    if achado is None or not achado.get("traduzido") or achado.get("incompleta"):
        return None
    pasta = Path(raiz) / achado["rel"]
    dados = capitulo._ler_traducao(pasta)
    if not dados:
        return None
    obra = achado["rel"].split("/", 1)[0]
    d = org.descrever_capitulo(pasta, obra)
    rotulo = org.rotulo_capitulo(d["numero"], d["titulo"]) or pasta.name
    codigo = _codigo_rev(achado["rel"])
    if any(isinstance(u, dict) and u.get("status") == "erro" for pg in dados.get("pages", []) if isinstance(pg, dict) for u in pg.get("units", [])):
        return None                                                # fala com erro: tradução não concluída
    linhas = []
    for pagina in dados.get("pages", []):
        for u in pagina.get("units", []) if isinstance(pagina, dict) else []:
            if not isinstance(u, dict) or not isinstance(u.get("id"), str) or not re.match(r"^[A-Za-z0-9_.-]{1,40}$", u["id"]) or not u.get("source"):
                continue
            traducao = _linha(u.get("translation")) or SEM_TRADUCAO
            linhas.append(f"[{codigo}:{u['id']}] " + (f"{_linha(u['source'])} ::: {traducao}" if com_original else traducao))
    if not linhas:
        return None
    cabeca = [f"# {d['obra'] or obra} — {rotulo}", f"# {len(linhas)} falas, na ordem do capítulo. Formato: [codigo:id] " + ("original ::: tradução" if com_original else "tradução")]
    return f"{_nome_seguro(d['obra'] or obra)} - {_nome_seguro(rotulo)}.txt", "\n".join(cabeca + [""] + linhas) + "\n"
