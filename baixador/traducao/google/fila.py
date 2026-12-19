"""Fila de envios ao Google Tradutor: blocos de registros `[codigo:id] texto` inteiros, conferidos um a um.

Um registro só é aceito se voltou com o MESMO id, na mesma posição. O id devolvido pelo Google nunca é usado: vale sempre o original.
O que não voltar certo é reenviado, depois o bloco é dividido ao meio para isolar o problema; no fim, sobra como pendente (nunca some).
Nenhum texto é gravado em disco aqui.
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional

from baixador.traducao.google.navegador import Cancelado, LIMITE_CARACTERES

PADRAO_ID = re.compile(r"^\[([^\]\r\n]+)\]")
TENTATIVAS_EXTRAS = 1             # novos envios se um bloco falhar (tempo esgotado etc.)
ESPERA_ENTRE_TENTATIVAS = 2.0     # segundos
REVERIFICAR_IGUAIS = True
MIN_PALAVRAS_SUSPEITO = 4         # registro com ao menos N palavras que volta IGUAL ao original é reenviado sozinho


class ErroFila(Exception):
    pass


class RegistroGrande(ErroFila):
    """Um único registro maior que o limite por envio (nada é enviado; registros não são cortados)."""

    def __init__(self, grandes, limite):
        self.grandes, self.limite = grandes, limite
        super().__init__(f"{len(grandes)} registro(s) maior(es) que {limite} caracteres: " + ", ".join(f"{_rotulo(r)} ({n})" for r, n in grandes[:5]))


def extrair_id(registro: str) -> Optional[str]:
    m = PADRAO_ID.match(registro)
    return m.group(1) if m else None


def _rotulo(registro: str) -> str:
    return extrair_id(registro) or (registro[:40] + ("..." if len(registro) > 40 else ""))


def montar_registros(unidades: List[Dict[str, str]], codigo: str) -> List[str]:
    """Uma linha `[codigo:id] fonte` por unidade (espaços/linhas colapsados), na ordem do capítulo."""
    return [f"[{codigo}:{u['id']}] " + " ".join(u["fonte"].split()) for u in unidades]


def montar_blocos(registros: List[str], limite: Optional[int] = None) -> List[List[str]]:
    limite = limite or LIMITE_CARACTERES
    grandes = [(r, len(r)) for r in registros if len(r) > limite]
    if grandes:
        raise RegistroGrande(grandes, limite)
    blocos, atual, tam = [], [], 0
    for r in registros:
        extra = len(r) + (1 if atual else 0)
        if atual and tam + extra > limite:
            blocos.append(atual)
            atual, tam, extra = [], 0, len(r)
        atual.append(r)
        tam += extra
    if atual:
        blocos.append(atual)
    return blocos


# ------------------------------------------------------------------ conferência
class Desalinhado(Exception):
    """A resposta não corresponde, registro a registro, ao que foi enviado."""


def _norm(s: str) -> str:
    return re.sub(r"\s+", "", s)


def _tem_texto(s: str) -> bool:
    return re.search(r"\w", s) is not None


def _corpo(registro: str) -> str:
    m = PADRAO_ID.match(registro.strip())
    return (registro.strip()[m.end():] if m else registro).strip()


def _agrupar(trad: str):
    grupos, antes = [], []
    for linha in trad.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        s = linha.strip()
        if not s:
            continue
        m = PADRAO_ID.match(s)
        if m:
            grupos.append({"id": _norm(m.group(1)), "resto": s[m.end():]})
        elif grupos:
            grupos[-1]["resto"] += "\n" + s
        else:
            antes.append(s)
    return grupos, antes


def _limpar(registro: str, resto: str) -> str:
    """Corpo em uma linha só e sem ':' ou '-' solto depois do id (artefato do Google)."""
    corpo = re.sub(r"\s*\n\s*", " ", resto).strip()
    if not _corpo(registro).startswith((":", "-", "–", "—")):
        corpo = re.sub(r"^[:\-–—]\s*", "", corpo)
    return corpo


def alinhar(bloco: List[str], trad: str):
    """Associa cada registro enviado à sua tradução. Devolve (textos `[id] corpo`, avisos) ou levanta Desalinhado."""
    if not trad.strip():
        raise Desalinhado("resposta vazia")
    toks = [PADRAO_ID.match(r).group(0) for r in bloco]
    ids = [extrair_id(r) for r in bloco]
    avisos: List[str] = []
    if len(bloco) == 1:
        r, tok, txt = bloco[0], toks[0], trad.strip()
        m = PADRAO_ID.match(txt)
        if m:
            if _norm(m.group(1)) != _norm(ids[0]):
                avisos.append(f"id devolvido como '{_norm(m.group(1))}'; restaurado o original {ids[0]}")
            resto = txt[m.end():]
        else:
            avisos.append(f"id {ids[0]} não voltou na tradução; restaurado")
            resto = " " + txt
        if _tem_texto(_corpo(r)) and not _tem_texto(resto):
            raise Desalinhado(f"{_rotulo(r)} veio vazio na tradução")
        corpo = _limpar(r, resto)
        return [f"{tok} {corpo}" if corpo else tok], avisos
    grupos, antes = _agrupar(trad)
    if antes:
        raise Desalinhado("veio texto antes do primeiro identificador")
    if len(grupos) != len(bloco):
        raise Desalinhado(f"{len(grupos)} registro(s) recebido(s) para {len(bloco)} enviado(s)")
    out = []
    for r, tok, i, g in zip(bloco, toks, ids, grupos):
        if g["id"] != _norm(i):
            raise Desalinhado(f"esperava o id {i} e veio {g['id']}")
        if any(o in g["resto"] for o in toks if o != tok):
            raise Desalinhado(f"dois registros na mesma linha perto de {i}")
        if _tem_texto(_corpo(r)) and not _tem_texto(g["resto"]):
            raise Desalinhado(f"{_rotulo(r)} veio vazio na tradução")
        corpo = _limpar(r, g["resto"])
        out.append(f"{tok} {corpo}" if corpo else tok)
    return out, avisos


def _suspeito(origem: str, traducao: str) -> bool:
    """Registro com várias palavras que voltou igual ao original (provável não-tradução)."""
    a, b = _corpo(origem), _corpo(traducao)
    if len(a.split()) < MIN_PALAVRAS_SUSPEITO:
        return False
    limpa = lambda t: re.sub(r"\W+", "", t.casefold())  # noqa: E731
    return limpa(a) == limpa(b)


# ------------------------------------------------------------------ fila
@dataclass
class ResultadoFila:
    registros: List[str]
    traduzidos: List[Optional[str]]
    total_blocos: int = 0
    avisos: List[str] = field(default_factory=list)
    falhas: Dict[int, str] = field(default_factory=dict)
    erro: Optional[str] = None
    interrompido: bool = False
    envios: int = 0

    @property
    def concluidos(self) -> int:
        return sum(1 for t in self.traduzidos if t is not None)

    @property
    def completo(self) -> bool:
        return self.erro is None and not self.interrompido and self.concluidos == len(self.registros)


def _enviar(bot, envio: str, progresso, res: ResultadoFila, espera: float) -> str:
    tentativas = 1 + max(0, TENTATIVAS_EXTRAS)
    for t in range(1, tentativas + 1):
        res.envios += 1
        try:
            return bot.traduzir(envio)
        except Cancelado:
            raise
        except Exception as e:
            if t == tentativas:
                raise
            progresso(f"  falhou ({(str(e).splitlines() or [type(e).__name__])[0][:120]}); tentativa {t + 1}/{tentativas}...")
            time.sleep(espera)
    raise AssertionError("inalcançável")


def _traduzir_bloco(bot, bloco, res, progresso, espera, tentativas=None):
    """[(traducao | None, motivo | None)] alinhado ao bloco."""
    tentativas = (1 + max(0, TENTATIVAS_EXTRAS)) if tentativas is None else tentativas
    envio, motivo = "\n".join(bloco), ""
    for t in range(1, tentativas + 1):
        trad = _enviar(bot, envio, progresso, res, espera)
        try:
            out, avisos = alinhar(bloco, trad)
            res.avisos.extend(avisos)
            return [(o, None) for o in out]
        except Desalinhado as d:
            motivo = str(d)
            if t < tentativas:
                progresso(f"  resposta incompleta ({motivo}); reenviando o bloco...")
    if len(bloco) > 1:
        meio = (len(bloco) + 1) // 2
        progresso(f"  ainda incompleta ({motivo}); dividindo {len(bloco)} registros em {meio} + {len(bloco) - meio}...")
        res.avisos.append(f"bloco de {len(bloco)} registro(s) precisou ser dividido ({motivo})")
        return _traduzir_bloco(bot, bloco[:meio], res, progresso, espera, 1) + _traduzir_bloco(bot, bloco[meio:], res, progresso, espera, 1)
    return [(None, motivo)]


def _reverificar_iguais(bot, bloco, resultados, res, progresso, espera):
    if not REVERIFICAR_IGUAIS:
        return resultados
    elegiveis = [i for i, r in enumerate(bloco) if resultados[i][0] is not None and len(_corpo(r).split()) >= MIN_PALAVRAS_SUSPEITO]
    cand = [i for i in elegiveis if _suspeito(bloco[i], resultados[i][0])]
    if not cand:
        return resultados
    if len(cand) >= 2 and len(cand) >= 0.5 * len(elegiveis):
        res.avisos.append(f"{len(cand)} de {len(elegiveis)} registros ficaram iguais ao original: o Google pode não ter traduzido o bloco, ou o texto já está em português")
        return resultados
    resultados = list(resultados)
    for i in cand:
        r = bloco[i]
        if len(bloco) > 1:
            novo, _ = _traduzir_bloco(bot, [r], res, progresso, espera, 1)[0]
            if novo is not None and not _suspeito(r, novo):
                resultados[i] = (novo, None)
                continue
        res.avisos.append(f"{_rotulo(r)}: possivelmente não traduzido (igual ao original)")
    return resultados


def traduzir_registros(bot, registros: List[str], progresso: Callable[[str], None] = lambda _m: None, limite: Optional[int] = None,
                       espera: float = ESPERA_ENTRE_TENTATIVAS, depois_do_bloco: Callable[[List[str], List[Optional[str]]], None] = lambda _r, _t: None) -> ResultadoFila:
    """Traduz todos os registros, em ordem. `depois_do_bloco(registros_do_bloco, traducoes)` roda a cada bloco (para gravar o progresso)."""
    blocos = montar_blocos(registros, limite)                   # valida tudo ANTES de enviar qualquer coisa
    res = ResultadoFila(registros=list(registros), traduzidos=[None] * len(registros), total_blocos=len(blocos))
    cursor = 0
    for n, bloco in enumerate(blocos, 1):
        idx = list(range(cursor, cursor + len(bloco)))
        cursor += len(bloco)
        progresso(f"Google: bloco {n}/{len(blocos)} ({len(bloco)} falas)")
        try:
            resultados = _reverificar_iguais(bot, bloco, _traduzir_bloco(bot, bloco, res, progresso, espera), res, progresso, espera)
        except Cancelado:
            res.interrompido = True
            break
        except Exception as e:
            res.erro = f"bloco {n}/{len(blocos)}: {(str(e).splitlines() or [type(e).__name__])[0][:200]}"
            break
        for i, (t, motivo) in zip(idx, resultados):
            if t is None:
                res.falhas[i] = motivo or "sem tradução"
            else:
                res.traduzidos[i] = t
        depois_do_bloco(bloco, [t for t, _ in resultados])
    return res
