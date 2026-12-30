"""Capítulos da biblioteca: varredura das pastas e os dados que o leitor global precisa para mostrar um capítulo.

O programa NÃO gera mais um `leitor.html` por capítulo. Existe um único leitor (`web/leitor/`) que pede ao servidor
os dados do capítulo escolhido (`dados_do_capitulo`) e monta a página no navegador.
"""

from __future__ import annotations

import json
import math
import os
import re
import stat
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from baixador.biblioteca import organizacao as org
from baixador.nucleo.cache_arquivos import CachePorData
from baixador.nucleo.imagens import detectar_formato
from baixador.traducao import legado

NOME_TRADUCAO = "traducao.json"
PASTA_LIMPEZA = "traducao/limpeza/"                   # PNG (por página) com o texto original apagado, dentro do capítulo
NOME_IMG = "img"                                     # as imagens do capítulo ficam em Capítulo/img/; os .json ficam na raiz do capítulo
EXTENSOES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp"}
MAX_IMAGENS = 5000
MAX_FALAS_POR_IMAGEM = 200
MAX_BALOES_POR_IMAGEM = 200


def _natural(nome: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", nome)]


def pasta_imagens(pasta: Path) -> Path:
    """Onde estão as imagens do capítulo: `pasta/img` (padrão) ou, em pastas antigas ainda não migradas, a própria pasta."""
    pasta = Path(pasta)
    sub = pasta / NOME_IMG
    try:
        return sub if stat.S_ISDIR(os.lstat(sub).st_mode) else pasta     # lstat: link simbólico não conta como pasta
    except OSError:
        return pasta


_CACHE_IMAGENS = CachePorData(maximo=20000)


def lembrar_imagens(arquivo: Path) -> None:
    """Chamado pelo programa ao abrir: a lista de imagens de cada capítulo fica em disco (só nomes; a conferência por data continua)."""
    _CACHE_IMAGENS.usar_arquivo(arquivo)


def listar_imagens(pasta: Path) -> List[str]:
    """Nomes das imagens do capítulo (em `img/`, ou na própria pasta no formato antigo), em ordem natural (001, 002, ..., 010).
    Confere o conteúdo, não só a extensão. Os arquivos estão em `pasta_imagens(pasta) / nome`.

    Abrir cada imagem para conferir o formato é o que mais pesa quando a biblioteca é consultada (centenas de milhares de arquivos),
    então o resultado fica guardado por capítulo e só é refeito quando a pasta de imagens muda (arquivo novo, apagado ou renomeado).
    """
    destino = pasta_imagens(pasta)
    return list(_CACHE_IMAGENS.obter(destino, lambda: tuple(_ler_imagens(destino))))


def _ler_imagens(destino: Path) -> List[str]:
    nomes: List[str] = []
    try:
        with os.scandir(destino) as it:
            entradas = list(it)
    except OSError:
        return []
    for entrada in entradas:
        if os.path.splitext(entrada.name)[1].lower() not in EXTENSOES:
            continue
        try:
            if not entrada.is_file(follow_symlinks=False):          # também recusa link simbólico
                continue
            with open(entrada.path, "rb") as arquivo:
                cabecalho = arquivo.read(32)
            detectar_formato(cabecalho)
        except Exception:
            continue
        nomes.append(entrada.name)
    nomes.sort(key=_natural)
    return nomes[:MAX_IMAGENS]


def _subpastas(pasta: Path) -> List[Path]:
    try:
        with os.scandir(pasta) as it:
            return sorted(Path(e.path) for e in it if e.is_dir(follow_symlinks=False) and not e.name.startswith(".") and e.name != NOME_IMG)
    except OSError:
        return []


_CONTAGENS = re.compile(rb'"counts"\s*:\s*(\{[^{}]*\})')


_CACHE_CONTAGENS = CachePorData(maximo=20000)


def _contagens_do_disco(arquivo: Path) -> Dict[str, int]:
    try:
        with arquivo.open("rb") as f:
            achado = _CONTAGENS.search(f.read(8192))
        bruto = json.loads(achado.group(1)) if achado else {}
        return {str(k): int(v) for k, v in bruto.items() if isinstance(v, (int, float))}
    except (OSError, ValueError, TypeError):
        return {}


def _contagens(pasta: Path) -> Dict[str, int]:
    """{"ok": n, "revisar": n, "erro": n, ...} do traducao.json novo, lendo só o começo do arquivo (o campo vem antes das páginas)."""
    arquivo = pasta / NOME_TRADUCAO
    return dict(_CACHE_CONTAGENS.obter(arquivo, lambda: _contagens_do_disco(arquivo)))


def _varrer(raiz: Path) -> List[Dict[str, Any]]:
    """Capítulos da biblioteca: pastas com imagens direto na raiz (formato antigo) e dentro de obras (raiz/Obra/Cap)."""
    raiz = Path(raiz)
    achados: List[Dict[str, Any]] = []
    for sub in _subpastas(raiz):
        nomes = [n for n in listar_imagens(sub) if Path(n).stem.lower() != "capa"]   # `capa.*` é a capa da obra, não uma página
        if nomes:                                            # conjunto no formato antigo (um capítulo por pasta)
            d = org.descrever_capitulo(sub)
            achados.append({"pasta": sub, "rel": sub.name, "nomes": nomes, "antigo": True, **d})
            continue
        for cap in _subpastas(sub):
            nomes = listar_imagens(cap)
            if nomes:
                d = org.descrever_capitulo(cap, sub.name)
                d["obra"] = d["obra"] or sub.name
                achados.append({"pasta": cap, "rel": f"{sub.name}/{cap.name}", "nomes": nomes, "antigo": False, **d})
    for a in achados:
        a["traduzido"] = legado.traducao_nova(a["pasta"] / NOME_TRADUCAO)       # só o formato novo conta como traduzido
        c = _contagens(a["pasta"]) if a["traduzido"] else {}
        a["incompleta"] = c.get("erro", 0)                    # falas que o motor não conseguiu traduzir
        a["revisar"] = c.get("revisar", 0)                    # falas que a tradução ou o OCR marcaram para revisão
        a["baixa_incompleta"] = bool(org.ler_meta(a["pasta"], copiar=False).get("download_incompleto"))   # download cancelado ou com falhas
        try:
            a["quando"] = a["pasta"].stat().st_mtime
        except OSError:
            a["quando"] = 0.0
    _CACHE_IMAGENS.salvar()
    return achados


# --------------------------------------------------------------------------- dados para o leitor global

_COR = re.compile(r"^#[0-9a-fA-F]{6}$")
_PNG = re.compile(r"^[A-Za-z0-9_.-]{1,80}\.png$")
MODOS_ESCRITOS = ("balao", "narracao", "texto")              # falas que o sistema reescreveu na imagem (as demais só têm tooltip)


def _ler_traducao(pasta: Path) -> Optional[Dict[str, Any]]:
    """Lê traducao.json (gerado pelo tradutor em Node). Arquivo ausente, antigo ou quebrado = sem tradução."""
    arquivo = pasta / NOME_TRADUCAO
    try:
        if not legado.traducao_nova(arquivo):
            return None
        dados = json.loads(arquivo.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return dados if isinstance(dados, dict) and isinstance(dados.get("pages"), list) else None


def _num(v: Any, minimo: float, maximo: float, padrao: float = 0.0) -> float:
    try:
        n = float(v)
    except (TypeError, ValueError):
        return padrao
    return n if n == n and minimo <= n <= maximo else padrao        # n == n: descarta NaN


def _cor(v: Any, padrao: Optional[str]) -> Optional[str]:
    return v if isinstance(v, str) and _COR.match(v) else padrao


ESTILOS_DE_LETRA = ("quadrinhos", "quadrinhos-italico", "condensada", "condensada-italico", "manuscrita")


def _estilo(r: Dict[str, Any], largura: float, altura: float) -> Dict[str, Any]:
    """Estilo da letra original e, nas falas por cima do original, a tarja que o cobre (validados: o JSON em disco é dado, não confiável)."""
    saida: Dict[str, Any] = {"sobreposto": r.get("sobreposto") is True}
    if r.get("estilo") in ESTILOS_DE_LETRA:
        saida["estilo"] = r["estilo"]
    t = r.get("tarja")
    if isinstance(t, dict) and _cor(t.get("cor"), None) and isinstance(t.get("linhas"), list):
        linhas = [c for c in (_linha_da_tarja(v, largura, altura) for v in t["linhas"][:30]) if c]
        if linhas:
            saida["tarja"] = {"cor": t["cor"], "linhas": linhas}
    return saida


def _caixa(v: Any, largura: float, altura: float) -> Optional[List[float]]:
    """[x, y, w, h] em px da imagem, validado (o JSON em disco é dado, não confiável)."""
    if not isinstance(v, (list, tuple)) or len(v) != 4:
        return None
    try:
        x, y, w, h = (float(n) for n in v)
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(n) for n in (x, y, w, h)) or w <= 0 or h <= 0 or w > 4 * largura or h > 4 * altura:
        return None
    return [round(x, 1), round(y, 1), round(w, 1), round(h, 1)]


def _linha_da_tarja(v: Any, largura: float, altura: float) -> Optional[List[Any]]:
    """[x, y, w, h] e, sobre fundo em degradê, a cor da própria linha."""
    if not isinstance(v, (list, tuple)) or len(v) not in (4, 5):
        return None
    caixa = _caixa(v[:4], largura, altura)
    if caixa and len(v) == 5 and _cor(v[4], None):
        caixa.append(v[4])
    return caixa


def _perfil(v: Any, largura: float, altura: float) -> List[List[float]]:
    """Faixas [y, x0, x1] do miolo do balão (encaixe do texto em balão redondo); lixo vira lista vazia."""
    if not isinstance(v, list):
        return []
    saida: List[List[float]] = []
    for f in v[:120]:
        if isinstance(f, list) and len(f) == 3 and all(isinstance(n, (int, float)) and not isinstance(n, bool) for n in f):
            y, a, b = (float(n) for n in f)
            if 0 <= y <= altura and 0 <= a < b <= largura:
                saida.append([round(y, 1), round(a, 1), round(b, 1)])
    return saida


def _medidas_das_paginas(traducao: Optional[Dict[str, Any]]) -> Dict[int, Tuple[float, float]]:
    """número da página → (largura, altura), das páginas do traducao.json."""
    saida: Dict[int, Tuple[float, float]] = {}
    for p in (traducao or {}).get("pages", []):
        if isinstance(p, dict) and isinstance(p.get("number"), int) and not isinstance(p.get("number"), bool):
            saida[p["number"]] = (_num(p.get("width"), 0, 100000), _num(p.get("height"), 0, 100000))
    return saida


def _tarja_do_bloco(t: Any, caixa: List[float]) -> Optional[Dict[str, Any]]:
    """Só as linhas do original cujo centro cai na caixa deste bloco."""
    if not isinstance(t, dict) or not isinstance(t.get("linhas"), list):
        return None
    x, y, w, h = caixa
    linhas = [v for v in t["linhas"] if isinstance(v, list) and len(v) in (4, 5) and all(isinstance(n, (int, float)) for n in v[:4])
              and x <= v[0] + v[2] / 2 <= x + w and y <= v[1] + v[3] / 2 <= y + h]
    return {**t, "linhas": linhas} if linhas else None


def _blocos_da_fala(u: Dict[str, Any], medidas: Dict[int, Tuple[float, float]], pagina_da_fala: Any = None) -> Optional[Dict[int, List[Dict[str, Any]]]]:
    """Balão com mais de um bloco de texto: uma fala por bloco, na página onde o bloco está (página → falas).
    Tudo ou nada: qualquer bloco inválido (página desconhecida, caixa ruim, texto vazio) devolve None e a fala inteira é desenhada como sempre."""
    r, blocos = u.get("render"), (u.get("render") or {}).get("blocos")
    if not isinstance(r, dict) or r.get("mode") not in MODOS_ESCRITOS or not isinstance(blocos, list) or not 2 <= len(blocos) <= 4:
        return None
    saida: Dict[int, List[Dict[str, Any]]] = {}
    for b in blocos:
        if not isinstance(b, dict) or b.get("page") not in medidas or not isinstance(b.get("texto"), str) or not b["texto"].strip():
            return None
        largura, altura = medidas[b["page"]]
        caixa = _caixa(b.get("box"), largura, altura)
        if caixa is None:
            return None
        saida.setdefault(b["page"], []).append({
            "modo": r["mode"], "caixa": caixa, "tinta": _cor(r.get("ink"), "#111111"), "contorno": _cor(r.get("stroke"), None), "fundo": _cor(r.get("bg"), None),
            "fonteMax": round(_num(b.get("fonteMax"), 4, 600, _num(r.get("fontMax"), 4, 600, 40.0)), 1), "maiuscula": bool(r.get("upper")), "texto": b["texto"][:1200],
            "perfil": [],
            # bloco separado: a tarja da fala é repartida pelas linhas que caem na caixa de cada bloco
            **_estilo({**r, "tarja": _tarja_do_bloco(r.get("tarja"), caixa) if b["page"] == pagina_da_fala else None}, largura, altura),
        })
    return saida


def _blocos_por_pagina(traducao: Optional[Dict[str, Any]]) -> Dict[int, List[Dict[str, Any]]]:
    """Falas de todos os blocos do capítulo, agrupadas pela página onde cada bloco deve ser escrito."""
    medidas = _medidas_das_paginas(traducao)
    saida: Dict[int, List[Dict[str, Any]]] = {}
    for p in (traducao or {}).get("pages", []):
        for u in ((p.get("units") if isinstance(p, dict) else None) or [])[:MAX_FALAS_POR_IMAGEM]:
            partes = _blocos_da_fala(u, medidas, p.get("number")) if isinstance(u, dict) else None
            for pg, falas in (partes or {}).items():
                saida.setdefault(pg, []).extend(falas)
    return saida


def _falas_usuario(pagina: Dict[str, Any], largura: float, altura: float, blocos: Optional[Dict[int, List[Dict[str, Any]]]] = None,
                   medidas: Optional[Dict[int, Tuple[float, float]]] = None) -> List[Dict[str, Any]]:
    """Leitura do USUÁRIO: só o necessário para desenhar a tradução (caixa, cor, fonte, texto). Nada de original, status ou alerta.

    Fala de balão com vários blocos de texto (`render.blocos` válido) não é desenhada inteira: cada pedaço vai na região do seu bloco original,
    inclusive na outra página quando o balão cruza a emenda (`blocos`: página → falas, vindo de `_blocos_por_pagina`)."""
    saida: List[Dict[str, Any]] = []
    for u in (pagina.get("units") or [])[:MAX_FALAS_POR_IMAGEM]:
        if not isinstance(u, dict) or not isinstance(u.get("render"), dict):
            continue
        if medidas and blocos is not None and _blocos_da_fala(u, medidas) is not None:
            continue
        r, texto = u["render"], u.get("translation")
        caixa = _caixa(r.get("box"), largura, altura)
        if r.get("mode") not in MODOS_ESCRITOS or not isinstance(texto, str) or not texto.strip() or caixa is None:
            continue
        saida.append({
            "modo": r["mode"], "caixa": caixa, "tinta": _cor(r.get("ink"), "#111111"), "contorno": _cor(r.get("stroke"), None), "fundo": _cor(r.get("bg"), None),
            "fonteMax": round(_num(r.get("fontMax"), 4, 600, 40.0), 1), "maiuscula": bool(r.get("upper")), "texto": texto[:1200],
            "perfil": _perfil(r.get("perfil"), largura, altura),
            **_estilo(r, largura, altura),
        })
    if medidas and blocos and isinstance(pagina.get("number"), int):
        saida.extend(blocos.get(pagina["number"], []))
    return saida


def _txt(valor: Any, limite: int) -> str:
    return str(valor if valor is not None else "")[:limite]


def _limpeza_admin(r: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Por que a limpeza foi (ou não) feita: o motivo ESPECÍFICO e a mensagem pronta do processamento, não só a categoria (`reason`)."""
    l = r.get("limpeza")
    if not isinstance(l, dict):
        return None
    return {
        "feita": l.get("feita") if isinstance(l.get("feita"), bool) else None, "forcada": bool(l.get("forcada")),
        "categoria": _txt(l.get("categoria"), 24), "motivo": _txt(l.get("motivo"), 60), "detalhe": _txt(l.get("detalhe"), 200), "mensagem": _txt(l.get("mensagem"), 420),
    }


def _exibicao_admin(r: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Se a tradução aparece na imagem e de que forma (limpa e reescrita, por cima do original, ou não aparece e por quê)."""
    x = r.get("exibicao")
    if not isinstance(x, dict):
        return None
    return {
        "visivel": bool(x.get("visivel")), "forma": _txt(x.get("forma"), 24), "motivo": _txt(x.get("motivo"), 40),
        "mensagem": _txt(x.get("mensagem"), 320), **({"aviso": _txt(x.get("aviso"), 300)} if x.get("aviso") else {}),
    }


def _deteccao_admin(ocr: Dict[str, Any], balao_id: Any) -> Dict[str, Any]:
    """De onde veio a fala: tipo de detecção, origem e se há balão (clássico ou confirmado pelo modelo)."""
    return {
        "tipo": _txt(ocr.get("kind"), 16), "origem": _txt(ocr.get("origem"), 12), "balaoId": balao_id,
        "modelo": isinstance(ocr.get("balaoModelo"), dict), "separada": ocr.get("separadaDoBalao") is not None,
    }


def _falas_admin(pagina: Dict[str, Any], largura: float, altura: float) -> List[Dict[str, Any]]:
    """Leitura da BIBLIOTECA (verificação): tudo que serve para conferir cada fala (original, status, OCR, região, motivo)."""
    saida: List[Dict[str, Any]] = []
    for u in (pagina.get("units") or [])[:MAX_FALAS_POR_IMAGEM]:
        if not isinstance(u, dict):
            continue
        r = u["render"] if isinstance(u.get("render"), dict) else {}
        ocr = u["ocr"] if isinstance(u.get("ocr"), dict) else {}
        saida.append({
            "id": str(u.get("id", ""))[:40], "ordem": int(_num(u.get("order"), 0, 100000)),
            "estado": r.get("flag") if r.get("flag") in ("ok", "revisar", "erro") else "ok",
            "status": str(u.get("status", ""))[:20], "erro": str(u.get("error") or "")[:300],
            "original": str(u.get("source") or "")[:1200], "texto": str(u.get("translation") or "")[:1200],
            "regiao": _caixa(u.get("bbox"), largura, altura), "balaoId": u.get("balloonId") if isinstance(u.get("balloonId"), int) else None,
            "modo": str(r.get("mode") or "nenhum")[:12], "motivo": str(r.get("reason") or "")[:30],
            "tradModo": str(u.get("mode") or "")[:12], "glossario": [str(g)[:60] for g in (u.get("glossary") or [])[:10]],
            "ocr": {
                "status": str(ocr.get("status", ""))[:12], "motor": str(ocr.get("engine", ""))[:20],
                "confianca": round(_num(ocr.get("confidence"), 0, 100, 0.0), 1), "editado": bool(ocr.get("edited")),
            } if ocr else None,
            "junta": bool(r.get("join")),
            # cinco etapas separadas (detecção, OCR, tradução, limpeza, exibição): o leitor mostra cada uma com o seu motivo real
            "deteccao": _deteccao_admin(ocr, u.get("balloonId") if isinstance(u.get("balloonId"), int) else None) if ocr else None,
            "limpeza": _limpeza_admin(r), "exibicao": _exibicao_admin(r), "sobreposto": bool(r.get("sobreposto")),
        })
    return saida


def _baloes_admin(pagina: Dict[str, Any]) -> List[Dict[str, Any]]:
    saida: List[Dict[str, Any]] = []
    for b in (pagina.get("balloons") or [])[:MAX_BALOES_POR_IMAGEM]:
        try:
            poligono = [[round(float(x), 1), round(float(y), 1)] for x, y in b["polygon"][:300]]
            saida.append({
                "id": int(b["id"]), "tipo": str(b.get("kind", ""))[:20], "certeza": str(b.get("certainty", ""))[:12], "poligono": poligono,
            })
        except (KeyError, TypeError, ValueError):
            continue
    return saida


def pasta_do_capitulo(raiz: Path, rel: str) -> Optional[Path]:
    """`Obra/Cap 001` → pasta real, só se for um capítulo (pasta com imagens) dentro da biblioteca."""
    if not rel or len(rel) > 400 or "\x00" in rel:
        return None
    try:
        raiz = Path(raiz).resolve(strict=True)
        pasta = (raiz / rel.strip("/\\")).resolve(strict=True)
    except (OSError, ValueError, RuntimeError):
        return None
    if pasta == raiz or not pasta.is_relative_to(raiz) or not pasta.is_dir() or pasta.name.startswith("."):
        return None
    return pasta


def dados_do_capitulo(raiz: Path, rel: str, admin: bool = False) -> Optional[Dict[str, Any]]:
    """Tudo que o leitor global precisa de um capítulo.

    `admin=False` (leitura do usuário: celular, app e exportação): para cada imagem só a tradução já pronta para desenhar.
    `admin=True` (leitura da biblioteca, no notebook): além disso, regiões, balões, texto original, status e informações
    do processamento. Os dois modos nunca se misturam: o modo do usuário não carrega nenhum dado de verificação.
    """
    pasta = pasta_do_capitulo(raiz, rel)
    if pasta is None:
        return None
    nomes = listar_imagens(pasta)
    if not nomes:
        return None
    raiz_r = Path(raiz).resolve()
    partes = pasta.relative_to(raiz_r).parts
    obra = partes[0] if len(partes) == 2 else None
    d = org.descrever_capitulo(pasta, obra)
    rotulo = org.rotulo_capitulo(d["numero"], d["titulo"])
    nome_obra = d["obra"] or obra or ""
    traducao = _ler_traducao(pasta)
    por_arquivo = {p["file"]: p for p in (traducao or {}).get("pages", []) if isinstance(p, dict) and isinstance(p.get("file"), str)}
    medidas = _medidas_das_paginas(traducao)
    blocos = _blocos_por_pagina(traducao)
    imagens = []
    for n, nome in enumerate(nomes, 1):
        pagina = por_arquivo.get(nome)
        largura, altura = (_num(pagina.get("width"), 1, 100000), _num(pagina.get("height"), 1, 100000)) if pagina else (0.0, 0.0)
        item: Dict[str, Any] = {"n": n, "arq": nome, "medidas": None, "patch": None, "falas": []}
        if pagina and largura and altura:
            item["medidas"] = [round(largura), round(altura)]
            if isinstance(pagina.get("patch"), str) and _PNG.match(pagina["patch"]):
                item["patch"] = pagina["patch"]
            item["falas"] = _falas_usuario(pagina, largura, altura, blocos, medidas)      # o que é desenhado: idêntico nos dois modos
            if admin:
                item["conferencia"] = _falas_admin(pagina, largura, altura)
                item["baloes"] = _baloes_admin(pagina)
                item["erro"] = str(pagina.get("error") or "")[:300]
        imagens.append(item)
    dados: Dict[str, Any] = {
        "rel": "/".join(partes), "obra": nome_obra, "rotulo": rotulo,
        "titulo": f"{nome_obra} — {rotulo}" if nome_obra else rotulo or pasta.name,
        "imagens": imagens, "admin": bool(admin), "traduzido": traducao is not None,
        "sub": NOME_IMG + "/" if pasta_imagens(pasta) != pasta else "",     # prefixo das imagens dentro de `base`
        "subLimpeza": PASTA_LIMPEZA,                                          # prefixo dos PNG de limpeza dentro de `base`
    }
    if admin and traducao is not None:
        dados["verificacao"] = {
            "motor": str(traducao.get("engine") or "")[:20], "provedor": str(traducao.get("provider") or "")[:60],
            "gerado": str(traducao.get("generatedAt") or "")[:30],
            "contagens": {str(k)[:12]: int(v) for k, v in (traducao.get("counts") or {}).items() if isinstance(v, (int, float))},
            "avisos": [str(a)[:200] for a in (traducao.get("warnings") or [])[:20]],
        }
    return dados
