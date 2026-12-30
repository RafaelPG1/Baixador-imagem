"""Verificação de capítulos novos: só DESCOBRE e mostra. Nunca baixa, traduz, apaga nem altera nada da biblioteca.

Para cada obra lê a página da obra (HTTP direto, sem navegador, com pausa entre pedidos ao mesmo site), tira dela a lista de capítulos
com as mesmas regras do download manual (`capitulos_site`) e compara com o histórico das obras (`historico`):
- "novos"  = capítulos que o site publica e que NÃO estavam no histórico (nem na biblioteca) na verificação anterior. Ficam na lista
             até a pessoa baixá-los ou dispensá-los. Capítulo apagado da biblioteca de propósito já está no histórico: não volta como novo.
- "fora da biblioteca" = tudo que o site publica e a biblioteca não tem agora (inclui os novos).
A primeira verificação de uma obra só cria a base (o que o site já tinha não vira "novidade").

Dados em `dados/verificacao.json`: configuração (periódica, intervalo, obras desligadas), último resultado por obra e histórico das verificações.
Limitação: só funciona em site que entrega a lista de capítulos no HTML da página da obra e aceita acesso sem navegador.
"""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from typing import Any, Callable, Dict, List, Optional, Tuple

from baixador import configuracao
from baixador.biblioteca import acervo, capa, historico, obra as dados_obra, organizacao
from baixador.navegador import capitulos_site as cs
from baixador.nucleo.erros import ErroBaixador

ARQUIVO = configuracao.DADOS / "verificacao.json"
INTERVALOS_H = (1, 3, 6, 12, 24)
ESPERA_MESMO_SITE_S = 3.0            # pausa entre dois pedidos ao mesmo site
RECENTE_S = 300                      # obra verificada há menos que isso (sem erro) não é pedida de novo, a menos que se force
MAX_HISTORICO = 50
MAX_LISTA = 300                      # capítulos listados por obra (o total real vai no contador)
_TRAVA = threading.RLock()
_EXECUCAO = threading.Lock()         # uma verificação por vez
_andamento: Dict[str, Any] = {"rodando": False}
_CANCELAR = threading.Event()                              # "Cancelar verificação": para antes da próxima obra


def cancelar() -> bool:
    """Pede para parar a verificação em andamento (as obras já verificadas ficam gravadas). Nada é baixado nem apagado."""
    if _andamento.get("rodando"):
        _CANCELAR.set()
        return True
    return False


def _vazio() -> Dict[str, Any]:
    return {"config": {"periodica": False, "intervalo_h": 6, "desligadas": [], "removidas": []}, "ultima": 0, "obras": {}, "historico": []}


def ler() -> Dict[str, Any]:
    base = _vazio()
    try:
        d = json.loads(ARQUIVO.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return base
    if isinstance(d, dict):
        for k in base:
            if isinstance(d.get(k), type(base[k])):
                base[k] = d[k]
        base["config"] = {**_vazio()["config"], **base["config"]}
    return base


def _gravar(d: Dict[str, Any]) -> None:
    ARQUIVO.parent.mkdir(parents=True, exist_ok=True)
    tmp = ARQUIVO.with_suffix(".tmp")
    tmp.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, ARQUIVO)                                  # troca atômica: queda no meio não corrompe


def definir_config(periodica: Any = None, intervalo_h: Any = None, desligadas: Any = None) -> Dict[str, Any]:
    with _TRAVA:
        d = ler()
        c = d["config"]
        if isinstance(periodica, bool):
            c["periodica"] = periodica
        if intervalo_h in INTERVALOS_H:
            c["intervalo_h"] = intervalo_h
        if isinstance(desligadas, list):
            c["desligadas"] = sorted({str(n)[:120] for n in desligadas if isinstance(n, str)})[:1000]
        _gravar(d)
        return c


def registrar_resultado(nome: str, status: str, mensagem: str = "", novos: int = 0) -> None:
    """Resultado de uma obra na atualização geral (a que baixa): passa a ser o último resultado dela, para a aba Atualizações mostrar o estado de agora
    e não o de uma verificação antiga. O resto do registro (lista de capítulos novos etc.) fica como está."""
    if status not in ("ok", "erro", "cancelada") or _removida(nome):
        return
    with _TRAVA:
        d = ler()
        d["obras"][nome] = {**d["obras"].get(nome, {}), "nome": nome, "t": int(time.time() * 1000), "status": status,
                            "erro": "" if status == "ok" else str(mensagem)[:200], "novos_agora": int(novos) if status == "ok" else 0}
        _gravar(d)


def limpar_historico() -> int:
    """Esvazia só a lista "Histórico de verificações". Configuração, resultado atual de cada obra, capítulos novos e a data da última
    verificação (que dá o ritmo da periódica) ficam como estão. Devolve quantos registros saíram."""
    with _TRAVA:
        d = ler()
        n = len(d["historico"])
        if n:
            d["historico"] = []
            _gravar(d)
        return n


def _removida(nome: str) -> bool:
    return nome in ler()["config"]["removidas"]


def remover_obra(raiz: Path, nome: str, remover: bool = True) -> bool:
    """Tira a obra SÓ do acompanhamento de atualizações (resultado, registro e verificações futuras); `remover=False` volta a acompanhá-la.
    Não mexe em arquivos, capítulos, traduções, histórico das obras nem progresso de leitura."""
    nome = str(nome)[:120]
    with _TRAVA:
        d = ler()
        c = d["config"]
        if remover:
            if nome in c["removidas"]:
                return False
            c["removidas"] = sorted({*c["removidas"], nome})[:1000]
            d["obras"].pop(nome, None)
            _apagar_registro(raiz, nome)
        else:
            if nome not in c["removidas"]:
                return False
            c["removidas"] = [n for n in c["removidas"] if n != nome]
        _gravar(d)
        return True


def parar_de_acompanhar(raiz: Path, nomes: List[str], concluida: bool = False, limpar_historico: bool = False) -> Dict[str, Any]:
    """Tira VÁRIAS obras do acompanhamento de uma vez (`remover_obra`: deixam de entrar em verificação manual, periódica e atualização geral, e saem da lista).
    `concluida`: também marca a obra como "concluída" na ficha do histórico (se ela existir). `limpar_historico`: tira o nome delas da lista "Histórico de
    verificações". Nunca apaga capítulos, a ficha da obra, o progresso de leitura nem o que impede baixar de novo. Devolve {"removidas": [...], "ja_fora": [...]}."""
    removidas: List[str] = []
    ja_fora: List[str] = []
    for nome in dict.fromkeys(str(n)[:120] for n in nomes if isinstance(n, str) and n):
        (removidas if remover_obra(raiz, nome) else ja_fora).append(nome)
        if concluida:
            try:
                historico.definir_situacao(nome, "concluida")
            except (OSError, ValueError):
                pass                                          # a ficha é um extra: nunca impede de parar de acompanhar
    if limpar_historico and (removidas or ja_fora):
        fora = set(removidas) | set(ja_fora)
        with _TRAVA:
            d = ler()
            for h in d["historico"]:
                h["obras"] = [o for o in h.get("obras", []) if o.get("nome") not in fora]
            _gravar(d)
    return {"removidas": removidas, "ja_fora": ja_fora}


def dispensar(nome: str, numeros: Any = None) -> bool:
    """A pessoa viu os novos e não quer mais o aviso (todos ou só os `numeros`). Não baixa nem apaga nada."""
    with _TRAVA:
        d = ler()
        r = d["obras"].get(nome)
        if not r:
            return False
        quais = {str(n) for n in numeros} if isinstance(numeros, list) else None
        r["novos"] = [c for c in r.get("novos", []) if quais is not None and c["numero"] not in quais]
        _gravar(d)
        return True


def _numeros_da_biblioteca(o: Dict[str, Any]) -> set:
    return {c["numero"] for c in o["capitulos"] if c["numero"] is not None}


def ultimo_conhecido(raiz: Path, nome: str, url_obra: str = "") -> Tuple[str, str]:
    """(número, endereço) do último capítulo que a obra JÁ TEVE: o maior entre o que o histórico guarda como baixado (`baixado` + `conhecidos`, que só sobem)
    e o que o registros.json guarda. Não depende da biblioteca: apagar o capítulo do disco não o faz voltar a ser novidade. Leitura NÃO conta.
    "" se não há número com endereço."""
    candidatos: List[Tuple[float, str, str]] = []
    try:
        f = historico.ficha(nome, url_obra) or {}
        n = historico._num(f.get("baixado"))
        if n is not None and (f.get("conhecidos") or {}).get(n):
            candidatos.append((float(n), n, str(f["conhecidos"][n])))
    except (OSError, ValueError, TypeError):
        pass
    reg = _ler_registros(raiz).get(nome) or {}
    try:
        u = reg.get("ultimo") or {}
        if reg.get("site") and u.get("numero") and u.get("url"):
            candidatos.append((float(u["numero"]), str(u["numero"]), str(reg["site"]) + str(u["url"])))
    except (OSError, ValueError, TypeError):
        pass
    if not candidatos:
        return "", ""
    _, numero, url = max(candidatos, key=lambda c: c[0])
    return numero, url


def _mais_novo(a: Tuple[str, str], b: Tuple[str, str]) -> Tuple[str, str]:
    """O (número, endereço) de maior número; sem número, o que tiver endereço."""
    try:
        return a if float(a[0]) >= float(b[0]) else b
    except (TypeError, ValueError):
        return a if a[1] else b


def _topo(raiz: Path, o: Dict[str, Any]) -> float:
    """Maior número que a pessoa já teve: o da biblioteca ou o último que a obra já teve (histórico/registros.json), se for maior (capítulos apagados)."""
    topo = max((float(n) for n in _numeros_da_biblioteca(o)), default=-1.0)
    try:
        topo = max(topo, float(ultimo_conhecido(raiz, o["nome"])[0]))
    except (TypeError, ValueError):
        pass
    return topo


def _url_de_amostra(raiz: Path, o: Dict[str, Any], ficha: Optional[Dict[str, Any]]) -> str:
    """Endereço de UM capítulo desta obra: é dele que se descobre como o site escreve os endereços dos capítulos."""
    for u in (ficha or {}).get("conhecidos", {}).values():
        if u and cs.modelo_url(u):
            return u
    for c in o["capitulos"]:
        u = str(organizacao.ler_meta(Path(raiz) / c["rel"], copiar=False).get("url") or "")
        if u and cs.modelo_url(u):
            return u
    return _ultimo_da_biblioteca(raiz, o, ficha)[1] if not o["capitulos"] else ""   # sem capítulos: o endereço do último que a pessoa teve (registros.json)


def _ultimo_da_biblioteca(raiz: Path, o: Dict[str, Any], ficha: Optional[Dict[str, Any]]) -> Tuple[str, str]:
    """(número, endereço) do capítulo de MAIOR número que a biblioteca tem: ponto de partida para ver o que veio depois."""
    conhecidos = (ficha or {}).get("conhecidos", {})
    caps = sorted((c for c in o["capitulos"] if c["numero"] is not None), key=lambda c: float(c["numero"]), reverse=True)
    reg = _ler_registros(raiz).get(o["nome"]) or {}
    guardado = ultimo_conhecido(raiz, o["nome"], (ficha or {}).get("url", ""))        # o último que a obra já teve (mesmo apagado do disco): nunca se volta atrás dele
    if caps and isinstance(reg.get("ultimo"), dict) and reg["ultimo"].get("numero") == caps[0]["numero"] and reg.get("site"):
        return _mais_novo((caps[0]["numero"], str(reg["site"]) + str(reg["ultimo"].get("url") or "")), guardado)   # registro confere com a biblioteca: não abre as pastas
    for c in caps:
        u = str(organizacao.ler_meta(Path(raiz) / c["rel"], copiar=False).get("url") or conhecidos.get(c["numero"]) or "")
        if u and cs.modelo_url(u):
            return _mais_novo((c["numero"], u), guardado)
    return guardado


def _url_do_ultimo(raiz: Path, o: Dict[str, Any], ficha: Optional[Dict[str, Any]]) -> str:
    return _ultimo_da_biblioteca(raiz, o, ficha)[1]


def _arquivo_registros(raiz: Path) -> Path:
    return Path(raiz) / "registros.json"


def _ler_registros(raiz: Path) -> Dict[str, Any]:
    try:
        d = json.loads(_arquivo_registros(raiz).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _registrar(raiz: Path, nome: str, url_obra: str, numero: str, url_ultimo: str) -> None:
    """obras/registros.json: para cada obra, o link dela e o do último capítulo que a biblioteca tem (só o caminho, como o site escreve),
    para a próxima verificação não precisar vasculhar as pastas. É só um atalho: se divergir da biblioteca, a biblioteca vence."""
    try:
        if not url_obra or _removida(nome):                 # obra removida do acompanhamento: uma verificação em andamento não recria o registro
            return
        d = _ler_registros(raiz)
        a, u = urlsplit(url_obra), urlsplit(url_ultimo)
        novo = {"site": f"{a.scheme}://{a.netloc}", "obra": a.path, "id": a.path.strip("/").split("/")[-1], "ultimo": {"numero": numero, "url": u.path}}
        antigo = d.get(nome) or {}
        try:
            velho = float((antigo.get("ultimo") or {}).get("numero"))
        except (TypeError, ValueError):
            velho = None
        try:
            novo_n = float(numero)
        except (TypeError, ValueError):
            novo_n = None
        if velho is not None and (novo_n is None or velho > novo_n):                     # só sobe: apagar capítulos do disco não rebaixa o último que a obra já teve
            novo["ultimo"] = antigo["ultimo"]
        if {k: v for k, v in antigo.items() if k != "atualizado"} == novo:
            return                                          # sem mudança: não mexe no arquivo
        d[nome] = {**novo, "atualizado": time.strftime("%Y-%m-%dT%H:%M:%S")}
        arq = _arquivo_registros(raiz)
        tmp = arq.with_suffix(".tmp")
        tmp.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, arq)
    except OSError:
        pass                                                # atalho: não poder gravar nunca atrapalha a verificação


def _apagar_registro(raiz: Path, nome: str) -> None:
    try:
        d = _ler_registros(raiz)
        if d.pop(nome, None) is None:
            return
        arq = _arquivo_registros(raiz)
        tmp = arq.with_suffix(".tmp")
        tmp.write_text(json.dumps(d, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, arq)
    except OSError:
        pass


def lembrar_ultimo(raiz: Path, nome: str) -> None:
    """Grava em registros.json o último capítulo que a obra tem AGORA. Chamado antes de apagar capítulos: se todos forem apagados (a obra acabou), a
    próxima verificação sabe até onde a pessoa já foi e não oferece de novo o que ela já baixou."""
    try:
        o = next((x for x in acervo.listar_tudo(Path(raiz))["obras"] if x["nome"] == nome), None)
        if not o or not o["capitulos"] or not o.get("pasta"):
            return
        reg = _ler_registros(raiz).get(nome) or {}
        url = (str(reg["site"]) + str(reg["obra"])) if reg.get("site") and reg.get("obra") else (dados_obra.url_principal(Path(raiz) / o["pasta"]) or dados_obra.url_dos_capitulos(Path(raiz) / o["pasta"]) or "")
        if url:
            _registrar(raiz, nome, url, *_ultimo_da_biblioteca(raiz, o, historico.ficha(nome, url)))
    except Exception:
        pass                                                # atalho: não poder lembrar nunca impede apagar


def _item(i: "cs.Item") -> Dict[str, str]:
    return {"numero": i.numero, "url": i.url, "rotulo": i.rotulo}


def _verificar_obra(raiz: Path, o: Dict[str, Any], buscar: Callable[[str, int], bytes], anterior: Dict[str, Any], agora: float,
                   navegador: Optional[Callable[..., Tuple[Any, ...]]] = None) -> Dict[str, Any]:
    pasta = Path(raiz) / (o.get("pasta") or "")
    reg = _ler_registros(raiz).get(o["nome"]) or {}
    url = (str(reg["site"]) + str(reg["obra"])) if reg.get("site") and reg.get("obra") else ""        # o registro (obras/registros.json) manda; sem ele, obra.json/capítulos
    if not url and o.get("pasta"):
        url = dados_obra.url_principal(pasta) or dados_obra.url_dos_capitulos(pasta) or ""
    base = {"nome": o["nome"], "t": int(agora * 1000), "url": url, "novos": anterior.get("novos", []), "novos_agora": 0}
    if not url:
        return {**base, "status": "sem_url", "erro": "Não sei o endereço da página desta obra (baixe um capítulo dela pelo programa)."}
    ficha = historico.ficha(o["nome"], url)
    _registrar(raiz, o["nome"], url, *_ultimo_da_biblioteca(raiz, o, ficha))        # cria/atualiza o registro SEMPRE, antes de acessar o site (mesmo se a verificação falhar)
    amostra = _url_de_amostra(raiz, o, ficha)
    modelo = cs.modelo_url(amostra) if amostra else None
    if modelo is None:
        return {**base, "status": "sem_lista", "erro": "Não achei um capítulo desta obra com endereço que eu consiga reconhecer."}
    motivo, bruto, sonda = "", b"", False
    ultimo_url = _url_do_ultimo(raiz, o, ficha)
    if navegador and ultimo_url:
        # descoberta sequencial: abre o ÚLTIMO capítulo baixado e segue o "próximo" do próprio site; a lista da obra não entra
        r = navegador(url, modelo, ultimo=ultimo_url, sequencia=True)
        pares, motivo = r[0], r[1]
        if pares is None:
            return {**base, "status": "sem_lista", "erro": motivo or "Não consegui seguir o botão de próximo capítulo a partir do último capítulo baixado."}
        sonda = True
        if not pares:                                       # sem próximo: a obra está em dia
            return {**base, "status": "ok", "erro": "", "primeira": False, "novos": [c for c in base["novos"] if c["numero"] not in _numeros_da_biblioteca(o)], "novos_agora": 0,
                    "total_site": 0, "ultimo_site": None, "fora_total": 0, "fora": []}
        itens = [cs.Item(n, urljoin(url, p[0]), p[1]) for p in pares if len(p) > 2 and (n := organizacao.normalizar_numero(p[2]))]     # número já conferido pelo navegador
        indice = cs.IndiceSite(itens or cs.itens_de_pares(pares, url, modelo), "sonda", url)
    else:
        try:
            bruto = buscar(url, capa.LIMITE_PAGINA)
        except Exception:
            if navegador is None:
                raise                                       # sem navegador: erro como antes (403/Cloudflare, site fora do ar...)
        indice = cs.IndiceSite(cs.itens_do_html(bruto.decode("utf-8", "replace"), url, modelo), "página da obra", url)
        if not indice.confiavel and navegador:              # sem capítulo de partida conhecido: lê a lista no navegador
            r = navegador(url, modelo, ultimo="")
            pares, motivo, sonda = r[0], r[1], bool(len(r) > 2 and r[2])
            if pares:
                itens = [cs.Item(n, urljoin(url, p[0]), p[1]) for p in pares if len(p) > 2 and (n := organizacao.normalizar_numero(p[2]))] or cs.itens_de_pares(pares, url, modelo)
                indice = cs.IndiceSite(itens, "sonda" if sonda else "navegador", url)
    if not indice.confiavel and not (sonda and indice.itens):
        return {**base, "status": "sem_lista", "erro": motivo or "A página da obra não traz a lista de capítulos (site que carrega por script ou exige navegador)."}
    na_biblioteca = _numeros_da_biblioteca(o)
    conhecidos = set((ficha or {}).get("conhecidos", {})) | na_biblioteca
    primeira = not (ficha or {}).get("t_descoberta") and not sonda      # a sonda só vê o que veio DEPOIS do último capítulo: sempre é novo
    if sonda:                                               # lista do navegador: novo = qualquer capítulo acima do último da biblioteca (vale para todos os grupos)
        topo = _topo(raiz, o)
        achados = [i for i in indice.itens if float(i.numero) > topo]
    else:
        achados = [i for i in indice.itens if i.numero not in conhecidos] if not primeira else []
    novos = {c["numero"]: c for c in base["novos"] if c["numero"] not in na_biblioteca}
    for i in achados:
        novos[i.numero] = _item(i)
    fora = [_item(i) for i in indice.itens if i.numero not in na_biblioteca]
    historico.registrar_obra(o["nome"], url, encontrado=indice.maior.numero, descoberta=True, conhecidos={i.numero: i.url for i in indice.itens})
    return {**base, "status": "ok", "erro": "", "primeira": primeira, "novos": sorted(novos.values(), key=lambda c: float(c["numero"]))[:MAX_LISTA],
            "novos_agora": len(achados), "total_site": len(indice), "ultimo_site": indice.maior.numero,
            "fora_total": len(fora), "fora": fora[:MAX_LISTA]}


def _bloqueio(erro: Exception) -> bool:
    return any(f"respondeu {c}" in str(erro) for c in (403, 429, 500, 502, 503, 504))


def verificar(raiz: Path, so: Optional[List[str]] = None, forcar: bool = False, buscar: Optional[Callable[[str, int], bytes]] = None,
              espera: float = ESPERA_MESMO_SITE_S, dormir: Callable[[float], None] = time.sleep,
              navegador: Optional[Callable[..., Tuple[Any, ...]]] = None) -> Dict[str, Any]:
    """Verifica as obras escolhidas (`so`) ou todas as ligadas. Uma por vez; erro de uma obra/site não derruba as outras."""
    if not _EXECUCAO.acquire(blocking=False):
        return {"rodando": True, "mensagem": "Já há uma verificação em andamento."}
    inicio = time.time()
    buscar = buscar or capa.baixar_direto
    try:
        with _TRAVA:
            d = ler()
        desligadas, removidas = set(d["config"]["desligadas"]), set(d["config"]["removidas"])
        obras = [o for o in acervo.listar(Path(raiz))["obras"] if o["nome"] not in removidas and (o["nome"] in so if so is not None else o["nome"] not in desligadas)]
        _andamento.update(rodando=True, feitas=0, total=len(obras), obra="")
        resultados: Dict[str, Dict[str, Any]] = {}
        ultimo_pedido: Dict[str, float] = {}
        bloqueados: set = set()
        for o in obras:
            if _CANCELAR.is_set():
                break
            if _removida(o["nome"]):                            # removida do acompanhamento enquanto a verificação andava
                _andamento["feitas"] += 1
                continue
            _andamento.update(obra=o["nome"])
            anterior = d["obras"].get(o["nome"], {})
            host = (o.get("url") or "").split("/")[2] if (o.get("url") or "").count("/") >= 2 else ""
            if not forcar and anterior.get("status") == "ok" and time.time() - anterior.get("t", 0) / 1000 < RECENTE_S:
                resultados[o["nome"]] = {**anterior, "novos_agora": 0}          # verificada agora há pouco: não insiste no site
            elif host in bloqueados:
                resultados[o["nome"]] = {**anterior, "nome": o["nome"], "status": "adiada", "erro": "O site pediu para esperar (limite de acessos); tente mais tarde.", "novos_agora": 0}
            else:
                falta = espera - (time.time() - ultimo_pedido.get(host, 0))
                if host and falta > 0:
                    dormir(falta)
                try:
                    resultados[o["nome"]] = _verificar_obra(Path(raiz), o, buscar, anterior, time.time(), navegador)
                except Exception as erro:                                       # site fora do ar, bloqueio, página estranha: só esta obra falha
                    if _bloqueio(erro):
                        bloqueados.add(host)
                    resultados[o["nome"]] = {**anterior, "nome": o["nome"], "t": int(time.time() * 1000), "status": "erro", "novos_agora": 0,
                                             "erro": str(erro)[:200] if isinstance(erro, ErroBaixador) else f"Falha ao verificar ({erro.__class__.__name__})."}
                ultimo_pedido[host] = time.time()
            _andamento["feitas"] += 1
        with _TRAVA:
            d = ler()
            for n in d["config"]["removidas"]:                  # removida durante esta verificação: o resultado dela é descartado
                if resultados.pop(n, None) is not None:
                    _apagar_registro(raiz, n)
            d["obras"].update(resultados)
            d["ultima"] = int(time.time() * 1000)
            resumo = {"t": d["ultima"], "verificadas": len(resultados), "com_novos": sum(1 for r in resultados.values() if r.get("novos_agora")),
                      "novos": sum(r.get("novos_agora", 0) for r in resultados.values()), "erros": sum(1 for r in resultados.values() if r["status"] in ("erro", "sem_lista", "sem_url", "adiada")),
                      "segundos": round(time.time() - inicio, 1)}
            resumo["cancelada"] = _CANCELAR.is_set()
            resumo["obras"] = [{"nome": n, "novos": r["novos_agora"]} for n, r in resultados.items() if r.get("novos_agora")]
            d["historico"] = ([resumo] + d["historico"])[:MAX_HISTORICO]
            _gravar(d)
        return {"rodando": False, **resumo}
    finally:
        _CANCELAR.clear()
        _andamento.update(rodando=False, obra="")
        _EXECUCAO.release()


def _url_da_pagina(o: Dict[str, Any], reg: Dict[str, Any]) -> str:
    """Página da obra no site: a do registros.json, a do obra.json ou a deduzida do último capítulo. "" se não há."""
    if reg.get("site") and reg.get("obra"):
        return str(reg["site"]) + str(reg["obra"])
    return o.get("url") or capa.url_da_obra(o.get("ultima_url", "")) or ""


def painel(raiz: Path) -> Dict[str, Any]:
    """O que a tela mostra: obras da biblioteca com o último resultado, filtrado pelo que a biblioteca tem AGORA (baixou? some da lista)."""
    d = ler()
    desligadas, removidas = set(d["config"]["desligadas"]), set(d["config"]["removidas"])
    saida = []
    registros = _ler_registros(raiz)
    for o in acervo.listar(Path(raiz))["obras"]:
        if o["nome"] in removidas:
            continue
        r = d["obras"].get(o["nome"], {})
        tem = _numeros_da_biblioteca(o)
        ultimo = max(tem, key=organizacao.chave_ordem) if tem else ultimo_conhecido(raiz, o["nome"])[0]     # capítulos apagados: o último que a obra já teve
        saida.append({"ultimo_baixado": ultimo, "nome": o["nome"], "url": _url_da_pagina(o, registros.get(o["nome"]) or {}), "ligada": o["nome"] not in desligadas, "status": r.get("status", "nunca"), "t": r.get("t", 0), "erro": r.get("erro", ""),
                      "novos": [c for c in r.get("novos", []) if c["numero"] not in tem], "fora": [c for c in r.get("fora", []) if c["numero"] not in tem],
                      "fora_total": max(0, r.get("fora_total", 0) - len([c for c in r.get("fora", []) if c["numero"] in tem])),
                      "total_site": r.get("total_site", 0), "ultimo_site": r.get("ultimo_site"), "primeira": r.get("primeira", False)})
    saida.sort(key=lambda x: (-len(x["novos"]), x["nome"].lower()))
    ultima = max([d["ultima"]] + [r.get("t", 0) for r in d["obras"].values() if isinstance(r, dict)])     # a mais recente: verificação OU atualização geral
    return {"config": d["config"], "ultima": ultima, "andamento": dict(_andamento), "obras": saida, "historico": d["historico"], "removidas": list(d["config"]["removidas"])}


_periodico: Dict[str, Any] = {"thread": None, "raiz": None}


def iniciar_periodico(raiz: Path, passo_s: float = 60.0) -> None:
    """Liga (uma vez) o relógio da verificação periódica: de `passo_s` em `passo_s` vê se está ligada e vencida. Sem baixar nem traduzir."""
    _periodico["raiz"] = Path(raiz)
    if _periodico["thread"] is not None:
        return

    def laco() -> None:
        while True:
            time.sleep(passo_s)
            try:
                d = ler()
                if d["config"]["periodica"] and time.time() * 1000 - d["ultima"] >= d["config"]["intervalo_h"] * 3600_000:
                    verificar(_periodico["raiz"])
            except Exception:
                pass                                              # o relógio nunca morre por causa de uma falha

    _periodico["thread"] = threading.Thread(target=laco, daemon=True, name="verificacao-periodica")
    _periodico["thread"].start()
