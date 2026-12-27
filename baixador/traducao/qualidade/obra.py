"""Dados de qualidade de UMA obra (`<obra>/qualidade.json`, editável à mão). Arquivo ausente ou inválido = sem regras da obra.

Chaves: nomes, permitidas, variantes_erradas, termos, ortografia, titulos, estilo (veja LEIA-ME.txt). O glossário da obra
(`glossario.json`, o mesmo que o tradutor já usa) entra como termos fixos que a revisão com IA não pode perder.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

from baixador.traducao import edicoes

ARQUIVO = "qualidade.json"
VAZIA: Dict[str, Any] = {"nomes": [], "permitidas": [], "variantes_erradas": {}, "termos": [], "ortografia": [], "titulos": [], "estilo": "", "glossario": {}}


def _lista(v: Any) -> List[Any]:
    return v if isinstance(v, list) else []


def carregar(pasta_obra: Path) -> Dict[str, Any]:
    """Dados da obra, sempre válidos (cada chave com o tipo certo; o que estiver malformado é descartado)."""
    dados = dict(VAZIA)
    try:
        d = json.loads((Path(pasta_obra) / ARQUIVO).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        d = {}
    if isinstance(d, dict):
        dados["nomes"] = [str(x) for x in _lista(d.get("nomes")) if isinstance(x, str) and x.strip()]
        dados["permitidas"] = [str(x) for x in _lista(d.get("permitidas")) if isinstance(x, str) and x.strip()]
        ve = d.get("variantes_erradas")
        dados["variantes_erradas"] = {str(k): [str(x) for x in v if isinstance(x, str)] for k, v in ve.items() if isinstance(v, list)} if isinstance(ve, dict) else {}
        dados["termos"] = [t for t in _lista(d.get("termos")) if isinstance(t, dict) and isinstance(t.get("origem"), str) and isinstance(t.get("correto"), str)
                           and isinstance(t.get("errado"), list) and all(isinstance(x, str) for x in t["errado"])]
        for t in dados["termos"]:
            t.setdefault("id", t["origem"].lower().replace(" ", "_")[:40])
            t.setdefault("motivo", "Termo fixo da obra.")
        dados["ortografia"] = [o for o in _lista(d.get("ortografia")) if isinstance(o, dict) and isinstance(o.get("errado"), str) and isinstance(o.get("correto"), str)]
        for o in dados["ortografia"]:
            o.setdefault("motivo", "Ortografia fixa da obra.")
        dados["titulos"] = [t for t in _lista(d.get("titulos")) if isinstance(t, dict) and isinstance(t.get("origem"), str) and isinstance(t.get("preferido"), str)
                            and isinstance(t.get("alternativas"), list)]
        dados["estilo"] = d["estilo"].strip()[:400] if isinstance(d.get("estilo"), str) else ""
    try:
        dados["glossario"] = edicoes.termos_do_glossario(edicoes.ler_glossario(Path(pasta_obra).parent, Path(pasta_obra).name))
    except Exception:                                                   # sem glossário (ou obra fora da biblioteca): segue sem
        dados["glossario"] = {}
    return dados
