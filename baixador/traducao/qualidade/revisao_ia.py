"""Etapa 3 (OPCIONAL): revisão seletiva com o TranslateGemma local (Ollama).

Garantias:
- só as falas sinalizadas pelo detector (severidade alta; média só se pedido) são enviadas, até um teto por capítulo;
- os ids NUNCA vão ao modelo: o texto vai sem id e o id original fica aqui;
- toda resposta passa por validação rígida; qualquer falha ou invalidez mantém a tradução do Google;
- quantidade, ordem e ids das falas são conferidos ao final (se algo divergir, desfaz tudo);
- sem Ollama/modelo, a revisão é pulada e o capítulo segue com a tradução do Google (nunca trava o fluxo).
"""

from __future__ import annotations

import json
import re
import socket
import time
import urllib.error
import urllib.request
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence

from baixador.traducao.qualidade import correcoes
from baixador.traducao.qualidade.detector import Detector
from baixador.traducao.qualidade.modelos import Decisao, Fala, Sinal

URL_PADRAO = "http://localhost:11434"
MODELO_PADRAO = "translategemma:4b"
TIMEOUT = 180            # segundos por fala
CONTEXTO = 1             # falas ANTERIORES do mesmo capítulo enviadas como contexto; 0 = sem
MAX_FALAS = 120          # teto de falas revisadas por capítulo (controla o tempo)
FALHAS_SEGUIDAS = 2      # para a revisão após N falhas de conexão/timeout seguidas
TEMPERATURA = 0.2
KEEP_ALIVE = "2m"
NUM_CTX = 2048

_COMENTARIO = ("traducao", "tradução", "translation", "claro", "aqui", "nota", "note", "observa", "certo,", "sure")
_RECUSA = re.compile(r"\b(desculp\w*|sinto muito|lamento|n[aã]o posso|n[aã]o consigo|sorry|cannot|can't|as an ai|"
                     r"assistente|modelo de linguagem|tradu(zir|[cç][aã]o|zido)|translat\w*)\b", re.IGNORECASE)
_PROMPT = (
    "You are a professional {lingua} ({codigo}) to Brazilian Portuguese (pt-BR) translator. "
    "Your goal is to accurately convey the meaning and nuances of the original {lingua} text while adhering to "
    "Brazilian Portuguese grammar, vocabulary, and cultural sensitivities. "
    "The text is dialogue from a manga/webtoon: write natural, fluent pt-BR as the character would say it, "
    "translate idioms by their meaning instead of word by word, and keep the register of each speaker. {estilo}"
    "Keep proper names exactly as written{nomes}.{glossario} Keep the same number of lines: one translated line per source line. "
    "Produce only the pt-BR translation, without any additional explanations or commentary. "
    "Please translate the following {lingua} text into pt-BR:\n\n\n{texto}"
)
LINGUAS = {"en": "English", "ja": "Japanese", "ko": "Korean", "es": "Spanish"}


class OllamaErro(Exception):
    pass


@dataclass
class Resposta:
    texto: str
    segundos: float
    tokens_prompt: int = 0
    tokens_saida: int = 0


class ClienteOllama:
    def __init__(self, url: Optional[str] = None, modelo: Optional[str] = None, timeout: Optional[float] = None):
        self.url = (url or URL_PADRAO).rstrip("/")
        self.modelo = modelo or MODELO_PADRAO
        self.timeout = timeout or TIMEOUT

    def _req(self, caminho: str, dados: Any = None, timeout: Optional[float] = None) -> Dict[str, Any]:
        corpo = json.dumps(dados).encode("utf-8") if dados is not None else None
        req = urllib.request.Request(self.url + caminho, data=corpo, method="POST" if dados is not None else "GET", headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise OllamaErro(f"Ollama respondeu HTTP {e.code}") from None
        except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, OSError) as e:
            raise OllamaErro(f"sem conexão/timeout com o Ollama em {self.url}: {getattr(e, 'reason', e)}") from None
        except ValueError:
            raise OllamaErro("resposta do Ollama não é JSON válido") from None

    def resolver_modelo(self) -> str:
        """Nome exato de um modelo instalado (o configurado, ou qualquer 'translategemma')."""
        nomes = [m.get("name", "") for m in self._req("/api/tags", timeout=10).get("models", [])]
        if self.modelo in nomes:
            return self.modelo
        for n in nomes:
            if n.split(":")[0] == self.modelo.split(":")[0]:
                return n
        for n in nomes:
            if "translategemma" in n.lower():
                return n
        raise OllamaErro(f"modelo '{self.modelo}' não encontrado no Ollama (instalados: {', '.join(nomes) or 'nenhum'}). Rode `ollama pull {self.modelo}`.")

    def gerar(self, modelo: str, prompt: str) -> Resposta:
        t = time.perf_counter()
        d = self._req("/api/chat", {
            "model": modelo, "stream": False, "keep_alive": KEEP_ALIVE,
            "messages": [{"role": "user", "content": prompt}],
            "options": {"temperature": TEMPERATURA, "num_ctx": NUM_CTX, "num_predict": 256},
        })
        msg = (d.get("message") or {}).get("content")
        if not isinstance(msg, str):
            raise OllamaErro("resposta do Ollama sem texto")
        return Resposta(msg, time.perf_counter() - t, int(d.get("prompt_eval_count") or 0), int(d.get("eval_count") or 0))

    def descarregar(self, modelo: str) -> None:
        try:
            self._req("/api/generate", {"model": modelo, "keep_alive": 0}, timeout=15)
        except OllamaErro:
            pass


@dataclass
class RelatorioRevisao:
    disponivel: bool = False
    motivo_indisponivel: str = ""
    modelo: str = ""
    selecionadas: int = 0
    chamadas: int = 0
    aceitas: int = 0
    sem_mudanca: int = 0
    rejeitadas: int = 0
    falhas: int = 0
    interrompida: bool = False
    desfeita_por_integridade: bool = False
    segundos_total: float = 0.0
    rejeicoes: Counter = field(default_factory=Counter)
    decisoes: List[Decisao] = field(default_factory=list)


# ------------------------------------------------------------------ seleção e prompt
def selecionar(sinais: Dict[str, List[Sinal]], ordem: Sequence[str], incluir_media: bool = False, limite: int = MAX_FALAS) -> List[str]:
    """Ids a revisar, na ordem do capítulo: severidade alta (+ média se pedido); nunca origem ilegível (OCR) nem legenda."""
    niveis = {"alta"} | ({"media"} if incluir_media else set())
    cand = []
    for pos, i in enumerate(ordem):
        lst = sinais.get(i)
        if not lst or any(s.tipo == "ocr" for s in lst):
            continue
        if sum(1 for s in lst if s.severidade in niveis and s.tipo != "legenda"):
            cand.append((-sum(1 for s in lst if s.severidade == "alta"), pos, i))
    cand.sort()
    escolhidos = {i for _, _, i in cand[:limite]}
    return [i for i in ordem if i in escolhidos]


def montar_prompt(origem: str, contexto: List[str], obra: Dict[str, Any], idioma: str = "en") -> str:
    estilo = (obra.get("estilo") or "").strip()
    nomes = obra.get("nomes") or []
    gl = obra.get("glossario") or {}
    termos = "; ".join(f"{k} = {v}" for k, v in list(gl.items())[:12])
    return _PROMPT.format(lingua=LINGUAS.get(idioma, "English"), codigo=idioma if idioma in LINGUAS else "en",
                          estilo=(estilo + " ") if estilo else "", nomes=(" (" + ", ".join(nomes) + ")") if nomes else "",
                          glossario=(" Fixed terms of this work (always use them): " + termos + ".") if termos else "",
                          texto="\n".join(list(contexto) + [origem]))


# ------------------------------------------------------------------ validação
def _ajustar_caixa(google: str, novo: str) -> str:
    letras = [c for c in google if c.isalpha()]
    if letras and sum(c.isupper() for c in letras) / len(letras) >= 0.8:
        return novo.upper()
    return novo


def _mesmo(a: str, b: str) -> bool:
    def f(s: str) -> str:
        return re.sub(r"\W+", "", correcoes.sem_acento(s).upper())
    return f(a) == f(b)


def _chaves(texto: str) -> set:
    return {t[:5] for t in re.findall(r"[A-Z]+", correcoes.sem_acento(texto).upper())}


def _fidelidade(google: str, novo: str, sinais_antes: List[Sinal]) -> bool:
    """Tira do rascunho o trecho problemático e exige que o RESTO reapareça na revisão (pega frase bem formada, mas de OUTRA fala)."""
    problema: set = set()
    for sn in sinais_antes:
        if sn.trecho:
            problema |= _chaves(sn.trecho)
    resto = _chaves(google) - problema
    if len(resto) < 2:
        return True
    return len(resto & _chaves(novo)) / len(resto) >= 0.4


def validar(origem: str, google: str, novo: str, sinais_antes: List[Sinal], det: Detector, glossario: Optional[Dict[str, str]] = None) -> tuple:
    """(ok, motivo). `novo` é só o texto da fala."""
    o, g, n = origem, google, novo.strip()
    if not n:
        return False, "resposta vazia"
    if "\n" in n:
        return False, "resposta com mais de uma linha"
    if re.search(r"\[[^\]]*\]", n) and not re.search(r"\[[^\]]*\]", o):
        return False, "resposta contém colchetes/identificador"
    if n.lower().startswith(_COMENTARIO):
        return False, "comentário do modelo no lugar da tradução"
    if _RECUSA.search(n):
        return False, "recusa/comentário do modelo no lugar da tradução"
    if len(n) > max(60, 3 * len(o)):
        return False, "resposta longa demais"
    if len(g) >= 10 and not (0.5 <= len(n) / len(g) <= 1.8):
        return False, "tamanho muito diferente do rascunho"
    if "?" in o and "?" not in n:
        return False, "perdeu a interrogação"
    if "!" in o and "!" not in n:
        return False, "perdeu a exclamação"
    if not set(re.findall(r"\d+", o)) <= set(re.findall(r"\d+", n)):
        return False, "número do original ausente"
    on, gn, nn = (correcoes.sem_acento(x).upper() for x in (o, g, n))
    for nome in det.nomes:
        pat = r"(?<!\w)" + re.escape(nome) + r"(?!\w)"
        if re.search(pat, on) and re.search(pat, gn) and not re.search(pat, nn):
            return False, f"nome {nome} perdido ou alterado"
    for termo, pt in (glossario or {}).items():                      # termo fixo da obra que o Google já respeitava não pode se perder
        if pt and pt.lower() in google.lower() and pt.lower() not in n.lower():
            return False, f"termo do glossário perdido: {pt}"
    if _mesmo(n, g):
        return True, "sem_mudanca"
    if not _fidelidade(g, n, sinais_antes):
        return False, "pouca relação com o rascunho do Google (pode ser tradução de outra fala)"
    # portão do detector: o problema original (verificável) precisa ter sumido e nenhum novo pode surgir
    depois = det.analisar(o, n)
    cod_antes = {s.codigo for s in sinais_antes if s.severidade == "alta" and s.verificavel}
    persistem = cod_antes & {s.codigo for s in depois}
    if persistem:
        return False, "problema original persiste: " + ", ".join(sorted(persistem))
    novos = [s for s in depois if s.severidade == "alta" and s.codigo not in {x.codigo for x in sinais_antes}]
    if novos:
        return False, "revisão introduziu novo problema: " + novos[0].codigo
    return True, "ok"


# ------------------------------------------------------------------ revisão
def _revisar_uma(cliente: ClienteOllama, modelo: str, falas: List[Fala], pos: int, obra: Dict[str, Any], idioma: str, rel: RelatorioRevisao):
    """(texto_novo | None, motivo_falha). Levanta OllamaErro em conexão/timeout/HTTP."""
    motivo = ""
    for n_ctx in ([CONTEXTO, 0] if CONTEXTO > 0 else [0]):
        ctx = [f.origem for f in falas[max(0, pos - n_ctx):pos] if f.origem] if n_ctx else []
        r = cliente.gerar(modelo, montar_prompt(falas[pos].origem, ctx, obra, idioma))
        rel.chamadas += 1
        rel.segundos_total += r.segundos
        linhas = [x.strip() for x in r.texto.strip().split("\n") if x.strip()]
        if len(linhas) == len(ctx) + 1:
            return linhas[-1], ""
        motivo = "resposta vazia" if not linhas else f"modelo devolveu {len(linhas)} linha(s) para {len(ctx) + 1}"
    return None, motivo


def revisar(falas: List[Fala], sinais: Dict[str, List[Sinal]], det: Detector, obra: Dict[str, Any], cliente: ClienteOllama, idioma: str = "en",
            incluir_media: bool = False, progresso: Callable[[str], None] = lambda _m: None, cancelado: Callable[[], bool] = lambda: False) -> RelatorioRevisao:
    """Revisa SÓ as falas selecionadas e troca `fala.traducao` das aceitas. Nunca levanta por causa do Ollama."""
    rel = RelatorioRevisao()
    try:
        modelo = cliente.resolver_modelo()
    except OllamaErro as e:
        rel.motivo_indisponivel = str(e)
        return rel
    rel.disponivel, rel.modelo = True, modelo
    ids = selecionar(sinais, [f.id for f in falas], incluir_media)
    rel.selecionadas = len(ids)
    snapshot = [(f.id, f.traducao) for f in falas]
    pos_de = {f.id: k for k, f in enumerate(falas)}
    seguidas = 0
    try:
        for k, ident in enumerate(ids, 1):
            if cancelado():
                rel.interrompida = True
                break
            pos = pos_de[ident]
            f = falas[pos]
            google = f.traducao or ""
            cods = [s.codigo for s in sinais[ident] if s.severidade in ("alta", "media")]
            progresso(f"revisão IA {k}/{len(ids)}")
            t0 = time.perf_counter()
            try:
                bruto, falha = _revisar_uma(cliente, modelo, falas, pos, obra, idioma, rel)
            except OllamaErro as e:
                seguidas += 1
                rel.falhas += 1
                rel.decisoes.append(Decisao(ident, "falha", str(e), google, sinais=cods))
                if seguidas >= FALHAS_SEGUIDAS:
                    rel.interrompida = True
                    break
                continue
            seguidas = 0
            dt = time.perf_counter() - t0
            if bruto is None:
                rel.rejeitadas += 1
                rel.rejeicoes[falha] += 1
                rel.decisoes.append(Decisao(ident, "rejeitada", falha, google, sinais=cods, segundos=dt))
                continue
            novo = _ajustar_caixa(google, bruto.strip())
            ok, motivo = validar(f.origem, google, novo, sinais[ident], det, obra.get("glossario"))
            if not ok:
                rel.rejeitadas += 1
                rel.rejeicoes[motivo.split(":")[0]] += 1
                rel.decisoes.append(Decisao(ident, "rejeitada", motivo, google, novo, cods, dt))
            elif motivo == "sem_mudanca":
                rel.sem_mudanca += 1
                rel.decisoes.append(Decisao(ident, "sem_mudanca", "o modelo manteve a tradução", google, novo, cods, dt))
            else:
                f.traducao = novo
                rel.aceitas += 1
                rel.decisoes.append(Decisao(ident, "aceita", motivo, google, novo, cods, dt))
    finally:
        cliente.descarregar(modelo)                                   # libera a RAM assim que a revisão termina
    if [f.id for f in falas] != [i for i, _ in snapshot]:               # conferência final: quantidade, ordem e ids intactos
        for f, (_i, t) in zip(falas, snapshot):
            f.traducao = t
        rel.desfeita_por_integridade, rel.aceitas = True, 0
    return rel
