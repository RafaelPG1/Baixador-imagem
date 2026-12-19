"""Etapa 2: detector de traduções suspeitas. Apenas SINALIZA (nunca altera texto).
Cada sinal traz o motivo; só a severidade "alta" vai, por padrão, para a revisão com IA.

As regras de expressões (`dados/regras_detector.json`) e a checagem de OCR valem para originais em INGLÊS; as demais (palavra que não existe em
português, palavra repetida, frase omitida, número ausente, nome alterado) valem para qualquer idioma de origem.
Dicionários (opcionais): Hunspell pt_BR via `spylls` e `pyspellchecker`; sem eles o detector só perde a checagem de palavras inexistentes.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

from baixador.traducao.qualidade import correcoes
from baixador.traducao.qualidade.modelos import Fala, Sinal

try:
    from spellchecker import SpellChecker
except Exception:  # dependência opcional
    SpellChecker = None

BASE = Path(__file__).resolve().parent
REGRAS_ARQUIVO = BASE / "dados" / "regras_detector.json"

_TOKEN = re.compile(r"[A-Za-zÀ-ÖØ-öø-ÿ]+(?:[-'’][A-Za-zÀ-ÖØ-öø-ÿ]+)*")
_INTERJ = re.compile(r"^[AEIOUHMGRWYZ]{2,}$")          # AHH, UHH, WAAAH, ARGH...
_RARAS_OK_DUPLICADAS = {"MUITO", "BEM", "TCHAU", "NAO", "HAHA", "AHAH", "QUASE", "AQUI", "LA", "JA", "NUNCA"}
_FRONTEIRA = re.compile(r"[.!?]+[\"”’']*\s+(?=[A-ZÀ-Ý¿¡])|(?<=[A-Za-zÀ-ÿ])[.!?](?=[A-Z]{2})")
_EN_FUNC = {"THE", "AND", "YOU", "YOUR", "WITH", "THAT", "THIS", "WHAT", "HAVE", "WILL", "FROM", "THEY"}

_DICTS = {}
_HUN = None


def _hunspell():
    """Dicionario Hunspell pt_BR (morfologia completa). Carregado uma vez (~2 s, ~290 MB)."""
    global _HUN
    if _HUN is None:
        try:
            from spylls.hunspell import Dictionary
            _HUN = Dictionary.from_files(str(BASE / "dados" / "dicionario" / "pt_BR"))
        except Exception:
            _HUN = False
    return _HUN or None


def liberar_dicionarios():
    """Solta os dicionarios da memoria (o proximo uso recarrega)."""
    global _HUN
    _HUN = None
    _DICTS.clear()


def _dic(lang):
    if lang not in _DICTS:
        try:
            _DICTS[lang] = SpellChecker(language=lang) if SpellChecker else None
        except Exception:                                   # idioma sem dicionário instalado
            _DICTS[lang] = None
    return _DICTS[lang]


def _norm(s):
    return correcoes.sem_acento(s).upper()


def _lev(a, b):
    if abs(len(a) - len(b)) > 3:
        return 9
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


class Detector:
    def __init__(self, obra: Optional[Dict[str, Any]] = None, regras: Optional[list] = None, usar_dicionario: bool = True, idioma: str = "en"):
        self.obra = obra or {}
        self.en = idioma == "en"
        self.nomes = {_norm(n) for n in self.obra.get("nomes", [])}
        self.permitidas = {_norm(n) for n in self.obra.get("permitidas", [])}
        self.usar_dic = bool(usar_dicionario)
        if regras is None:
            try:
                regras = json.loads(REGRAS_ARQUIVO.read_text(encoding="utf-8"))["regras"] if self.en else []
            except (OSError, ValueError, KeyError):
                regras = []
        self.regras = []
        for r in regras:
            self.regras.append((r,
                                re.compile(r["origem"]) if r.get("origem") else None,
                                re.compile(r["traducao"]) if r.get("traducao") else None))

    # ---------------------------------------------------------------- dicionarios
    def _pt_ok(self, tok):
        if not self.usar_dic:
            return True
        h, d = _hunspell(), _dic("pt")
        if h is None and d is None:
            return True
        t = tok.lower()
        if (h is not None and h.lookup(t)) or (d is not None and t in d):
            return True
        if "-" in t:   # enclise: trazê-la, dá-lo...
            return all((h is not None and h.lookup(p)) or (d is not None and p in d) or len(p) <= 2
                       for p in t.split("-") if p)
        return False

    def _en_ok(self, tok):
        d = _dic("en") if (self.usar_dic and self.en) else None
        if d is None:
            return True
        t = tok.lower()
        return t in d or "'" in t or "’" in t

    def _ignorar(self, tok):
        n = _norm(tok)
        return n in self.nomes or n in self.permitidas or bool(_INTERJ.match(n))

    # ---------------------------------------------------------------- analise
    def analisar(self, origem, traducao):
        o, t = origem, traducao
        on, tn = _norm(o), _norm(t)
        sinais = []
        sinais += self._regras_json(on, tn)
        sinais += self._palavras(o, t)
        sinais += self._estrutura(o, t, on, tn)
        sinais += self._nomes(o, t, on, tn)
        vistos, unicos = set(), []
        for s in sinais:
            k = (s.codigo, s.trecho)
            if k not in vistos:
                vistos.add(k)
                unicos.append(s)
        return unicos

    def _regras_json(self, on, tn):
        out = []
        for r, ro, rt in self.regras:
            if ro is not None and not ro.search(on):
                continue
            m = rt.search(tn) if rt is not None else None
            if rt is not None and not m:
                continue
            if rt is None and ro is None:
                continue
            trecho = m.group(0) if m else ro.search(on).group(0)
            out.append(Sinal(f"{r['id']}", r["tipo"], r["severidade"], r["motivo"], trecho, bool(r.get("verificavel"))))
        return out

    def _palavras(self, o, t):
        out = []
        tok_o = {_norm(x) for x in _TOKEN.findall(o)}
        ocr = []
        for x in dict.fromkeys(_TOKEN.findall(o)):
            if len(x) >= 4 and not self._ignorar(x) and not self._en_ok(x):
                ocr.append(x)
        if re.search(r"[|\\~^_{}<>]", o):
            ocr.append("símbolos estranhos")
        if ocr:
            out.append(Sinal("ocr_suspeito", "ocr", "baixa",
                             "O original tem palavra(s) que parecem erro de OCR ou nome não cadastrado (se for nome, cadastre em qualidade.json da obra): " + ", ".join(ocr[:5]),
                             ", ".join(ocr[:5])))
        for x in dict.fromkeys(_TOKEN.findall(t)):
            if len(x) < 4 or self._ignorar(x):
                continue
            nx = _norm(x)
            if nx in tok_o:   # veio do original (nome, OCR ou palavra mantida)
                if self.en and not ocr and not self._pt_ok(x) and self._en_ok(x) and nx not in _EN_FUNC | self.permitidas:
                    out.append(Sinal("ingles_mantido", "sentido", "media",
                                     f"'{x}' ficou em inglês na tradução.", x, True))
                continue
            if not self._pt_ok(x):
                out.append(Sinal("nao_palavra", "gramatica", "alta",
                                 f"'{x}' não existe em português (palavra criada pela tradução).", x, True))
            elif nx in _EN_FUNC:
                out.append(Sinal("ingles_na_traducao", "sentido", "alta", f"'{x}' é inglês e apareceu na tradução.", x, True))
        # legenda/efeito de uma palavra
        so = o.strip()
        if self.en and re.fullmatch(r"[A-Za-z]{4,}", so) and not self._ignorar(so) and self._en_ok(so):
            out.append(Sinal("legenda_isolada", "legenda", "baixa",
                             "Palavra solta (provável efeito/legenda): traduzida sem contexto; confira forma (ex.: gerúndio) e sentido.", so))
        return out

    def _estrutura(self, o, t, on, tn):
        out = []
        for m in re.finditer(r"(?<!\w)([A-Z]{3,})\s+\1(?!\w)", tn):
            w = m.group(1)
            if w in _RARAS_OK_DUPLICADAS or re.search(r"(?<!\w)" + w + r"\s+" + w, on):
                continue
            out.append(Sinal("palavra_repetida", "gramatica", "alta", f"'{w}' aparece repetida em seguida.", m.group(0), True))
        wo, wt = len(o.split()), len(t.split())
        fo, ft = len(_FRONTEIRA.findall(o)), len(_FRONTEIRA.findall(t))
        if fo >= 1 and ft < fo and wt < 0.85 * wo:
            out.append(Sinal("frase_omitida", "sentido", "alta",
                             f"O original tem {fo + 1} frases e a tradução {ft + 1}: possível frase perdida.", "", True))
        elif wo >= 12 and wt / wo < 0.45:
            out.append(Sinal("traducao_curta", "sentido", "media",
                             f"A tradução tem {wt} palavras para {wo} do original: pode ter omitido parte.", "", False))
        falt = sorted(set(re.findall(r"(?<![\w])\d+(?![\w])", o)) - set(re.findall(r"(?<![\w])\d+(?![\w])", t)))
        if falt:
            out.append(Sinal("numero_ausente", "sentido", "media", "Número do original ausente na tradução: " + ", ".join(falt), ",".join(falt), True))
        return out

    def _nomes(self, o, t, on, tn):
        out = []
        toks_t = [_norm(x) for x in _TOKEN.findall(t)]
        for nome in sorted(self.nomes):
            if re.search(r"(?<!\w)" + re.escape(nome) + r"(?!\w)", on) and nome not in toks_t:
                perto = [x for x in toks_t if x != nome and len(x) >= 3 and _lev(x, nome) <= 2]
                if perto:
                    out.append(Sinal("nome_alterado", "nome", "alta",
                                     f"O nome {nome} do original aparece como '{perto[0]}' na tradução.", perto[0], True))
        for x in dict.fromkeys(_TOKEN.findall(o)):
            nx = _norm(x)
            if len(nx) >= 4 and nx not in self.nomes and not self._en_ok(x):
                for nome in self.nomes:
                    if _lev(nx, nome) == 1:
                        out.append(Sinal("nome_variante", "nome", "baixa",
                                         f"'{x}' parece variante de OCR do nome {nome}.", x))
                        break
        return out

    def analisar_falas(self, falas: List[Fala]) -> Dict[str, List[Sinal]]:
        """{id: [Sinal]} só para falas com sinais."""
        r: Dict[str, List[Sinal]] = {}
        for f in falas:
            if not f.traducao:
                continue
            s = self.analisar(f.origem, f.traducao)
            if s:
                r[f.id] = s
        return r


def resumo(sinais: Dict[str, List[Sinal]]) -> Dict[str, Any]:
    """Contagens por severidade e por tipo."""
    sev, tipo = {}, {}
    for lst in sinais.values():
        for s in lst:
            sev[s.severidade] = sev.get(s.severidade, 0) + 1
            tipo[s.tipo] = tipo.get(s.tipo, 0) + 1
    return {"falas_sinalizadas": len(sinais),
            "falas_alta": sum(1 for l in sinais.values() if any(s.severidade == "alta" for s in l)),
            "falas_media": sum(1 for l in sinais.values() if any(s.severidade == "media" for s in l)
                               and not any(s.severidade == "alta" for s in l)),
            "por_severidade": sev, "por_tipo": tipo}
