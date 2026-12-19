"""Etapa 1: correções simples e SEGURAS. Cada correção só ocorre quando o ORIGINAL a confirma e toda alteração é registrada.
Nada de substituição genérica por expressão ou contexto. Nunca mexe no id da fala."""

from __future__ import annotations

import re
import unicodedata
from typing import Any, Dict, List, Tuple

from baixador.traducao.qualidade.modelos import Alteracao, Fala


def sem_acento(s: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")


def _adaptar_caixa(trecho: str, novo: str) -> str:
    letras = [c for c in trecho if c.isalpha()]
    if letras and all(c.isupper() for c in letras):
        return novo.upper()
    if letras and all(c.islower() for c in letras):
        return novo.lower()
    if trecho[:1].isupper() and trecho[1:].islower():
        return novo[:1].upper() + novo[1:].lower()
    return novo


def _pat(texto: str) -> "re.Pattern[str]":
    """Palavra/frase inteira, espaços flexíveis, sem diferenciar caixa."""
    corpo = r"\s+".join(re.escape(p) for p in texto.split())
    return re.compile(r"(?<!\w)" + corpo + r"(?!\w)", re.IGNORECASE)


def _trocar(texto: str, pat: "re.Pattern[str]", novo: str, limite: int = None) -> Tuple[str, List[Tuple[str, str]]]:  # type: ignore[assignment]
    achados = list(pat.finditer(texto))
    if limite is not None:
        achados = achados[:max(0, limite)]
    feitos = []
    for m in reversed(achados):
        n = _adaptar_caixa(m.group(0), novo)
        texto = texto[:m.start()] + n + texto[m.end():]
        feitos.append((m.group(0), n))
    return texto, list(reversed(feitos))


def _contar(pat_texto: str, normalizado: str) -> int:
    return len(re.findall(r"(?<!\w)" + pat_texto + r"(?!\w)", normalizado))


def corrigir_texto(origem: str, traducao: str, obra: Dict[str, Any]) -> Tuple[str, List[Tuple[str, str, str]]]:
    """Devolve (nova tradução, [(regra, trecho, motivo)])."""
    resto = traducao
    on = sem_acento(origem).upper()
    mud: List[Tuple[str, str, str]] = []

    # 1) nomes: só restaura se o ORIGINAL tem o nome e a tradução perdeu a mesma quantidade de vezes
    for nome, variantes in obra.get("variantes_erradas", {}).items():
        nn = re.escape(sem_acento(nome).upper())
        faltam = _contar(nn, on) - _contar(nn, sem_acento(resto).upper())
        for v in variantes:
            if faltam <= 0:
                break
            resto, feitos = _trocar(resto, _pat(v), nome, faltam)
            faltam -= len(feitos)
            for a, d in feitos:
                mud.append(("nome_protegido", f"{a} -> {d}", f"O original tem o nome {nome}; a tradução o trocou por '{a}'."))

    # 2) termos fixos (ex.: crown prince): exige a expressão de origem
    for t in obra.get("termos", []):
        if not _contar(r"\s+".join(re.escape(p) for p in sem_acento(t["origem"]).upper().split()), on):
            continue
        for errado in t["errado"]:
            resto, feitos = _trocar(resto, _pat(errado), t["correto"])
            for a, d in feitos:
                mud.append((f"termo:{t['id']}", f"{a} -> {d}", t["motivo"]))

    # 3) títulos antes de nomes (ex.: LADY/SENHORA): normaliza para a forma preferida
    nomes = [sem_acento(n).upper() for n in obra.get("nomes", [])]
    for ti in obra.get("titulos", []):
        orig = re.escape(sem_acento(ti["origem"]).upper())
        for nome in nomes:
            k = _contar(orig + r"\s+" + re.escape(nome), on)
            for alt in ti.get("alternativas", []):
                if k <= 0:
                    break
                pat = re.compile(r"(?<!\w)" + re.escape(alt) + r"(?=\s+" + re.escape(nome) + r"(?!\w))", re.IGNORECASE)
                resto, feitos = _trocar(resto, pat, ti["preferido"], k)
                k -= len(feitos)
                for a, d in feitos:
                    mud.append((f"titulo:{ti['origem']}", f"{a} {nome} -> {d} {nome}", f"Tratamento padronizado em '{ti['preferido']}' (forma dominante nesta obra)."))

    # 4) ortografia objetiva (palavra que nunca é correta)
    for o in obra.get("ortografia", []):
        resto, feitos = _trocar(resto, _pat(o["errado"]), o["correto"])
        for a, d in feitos:
            mud.append(("ortografia", f"{a} -> {d}", o["motivo"]))

    return resto, mud


def corrigir(falas: List[Fala], obra: Dict[str, Any]) -> List[Alteracao]:
    """Aplica as correções em `fala.traducao` (só o texto, nunca o id) e devolve o registro de cada troca."""
    alts: List[Alteracao] = []
    if not any(obra.get(k) for k in ("variantes_erradas", "termos", "titulos", "ortografia")):
        return alts                                                       # obra sem regras: nada a fazer
    for f in falas:
        if not f.traducao:
            continue
        novo, ms = corrigir_texto(f.origem, f.traducao, obra)
        if ms:
            for regra, trecho, motivo in ms:
                alts.append(Alteracao(f.id, regra, trecho, f.traducao, novo, motivo))
            f.traducao = novo
    return alts
