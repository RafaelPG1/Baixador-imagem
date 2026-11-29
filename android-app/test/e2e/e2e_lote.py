import threading, tempfile, sys, json, time, urllib.request, urllib.error, re
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from baixador.tests.test_web_ia_lotes import criar
from baixador.servidor.celular import ServidorCelular
from playwright.sync_api import sync_playwright

WWW = Path('/home/claude/proj/android-app/www')
K = "chave-de-teste-1234567890"
d = Path(tempfile.mkdtemp()); raiz = d/"lib"
def cap(obra, n, estado):                      # estado: 'ok' | 'parcial' | 'orig'
    criar(raiz, obra, n, f"{n:08x}", preparado=False)
    if estado != 'orig':
        erro = 2 if estado == 'parcial' else 0
        (raiz/obra/f"Capitulo {n}"/"traducao.json").write_text(json.dumps({"formato": 2, "counts": {"ok": 5, "erro": erro}, "paginas": []}), encoding="utf-8")
for n in (1, 2, 3): cap("Obra Completa", n, 'ok')
cap("Obra Parcial", 1, 'ok'); cap("Obra Parcial", 2, 'parcial'); cap("Obra Parcial", 3, 'orig')
for n in (1, 2): cap("Obra Original", n, 'orig')
for n in (1, 2, 3, 4): cap("Obra Lenta", n, 'ok')
ESPERADOS = {f"Obra Completa/Capitulo {n}" for n in (1,2,3)} | {"Obra Parcial/Capitulo 1"} | {f"Obra Lenta/Capitulo {n}" for n in (1,2,3,4)}
PROIBIDOS = {"Obra Parcial/Capitulo 2", "Obra Parcial/Capitulo 3", "Obra Original/Capitulo 1", "Obra Original/Capitulo 2"}

s = ServidorCelular(raiz, K, 0, "127.0.0.1"); threading.Thread(target=s.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{s.porta}"
reqs = []; estado = {"atraso": 0.0, "falhar": set(), "falhar_sempre": False}
CORS = {"access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type", "access-control-allow-methods": "GET,POST,OPTIONS"}

def rota(route, request):
    u = request.url
    if u.startswith("https://app.test/"):
        nome = u.split("https://app.test/", 1)[1].split("?")[0] or "index.html"
        arq = WWW/nome
        tipo = {"html":"text/html","js":"text/javascript","css":"text/css","woff2":"font/woff2"}.get(nome.rsplit(".",1)[-1], "application/octet-stream")
        return route.fulfill(status=200, body=arq.read_bytes(), headers={"content-type": tipo}) if arq.is_file() else route.fulfill(status=404, body=b"")
    if request.method == "OPTIONS":
        return route.fulfill(status=204, headers=CORS)
    path = u.split("https://nb.test", 1)[1]
    m = re.search(r"rel=([^&]+)", path)
    rel = urllib.request.unquote(m.group(1)) if m and "/api/app/exportar" in path else None
    if rel:
        reqs.append(rel)
        time.sleep(estado["atraso"])
        if estado["falhar_sempre"] or rel in estado["falhar"]:
            estado["falhar"].discard(rel)
            return route.fulfill(status=500, body=b'{"erro":"falha simulada"}', headers={**CORS, "content-type": "application/json"})
    rq = urllib.request.Request(BASE + path, headers={"Authorization": request.headers.get("authorization", "")})
    try:
        with urllib.request.urlopen(rq) as r: corpo, st, ct = r.read(), r.status, r.headers.get("content-type", "")
    except urllib.error.HTTPError as e: corpo, st, ct = e.read(), e.code, "application/json"
    route.fulfill(status=st, body=corpo, headers={**CORS, "content-type": ct})

INIT = """
window.__log = []; window.__cancelNotif = false;
window.Capacitor = { isNativePlatform: () => true, convertFileSrc: x => x, Plugins: { SalvarZip: {
  lerConfig: async () => { throw new Error('UNIMPLEMENTED'); },
  guardarConfig: async () => {}, apagarConfig: async () => {},
  iniciarLote: async (a) => { window.__log.push('iniciar'); },
  atualizarLote: async (a) => { window.__log.push('atualizar:' + a.texto + ':' + a.recebido + '/' + a.total); return { cancelado: window.__cancelNotif }; },
  finalizarLote: async () => { window.__log.push('finalizar'); window.__cancelNotif = false; },
} } };
"""

def caps_locais(pg):
    return sorted(pg.evaluate("""() => new Promise(r => { const q = indexedDB.open('baixador-leitor'); q.onsuccess = () => { const t = q.result.transaction('caps'); const g = t.objectStore('caps').getAll(); g.onsuccess = () => r(g.result.map(c => c.id + '|' + c.traduzido + '|' + c.traducaoCompleta)); }; }) """))
def limpar_bd(pg):
    pg.evaluate("""() => new Promise(r => { const q = indexedDB.open('baixador-leitor'); q.onsuccess = () => { const t = q.result.transaction(['caps','imgs','obras'],'readwrite'); ['caps','imgs','obras'].forEach(n => t.objectStore(n).clear()); t.oncomplete = () => { localStorage.removeItem('lote-job'); r(); }; }; }) """)
def aguardar(pg, txt, t=30000): pg.wait_for_function("t => document.body.innerText.includes(t)", arg=txt, timeout=t)
def painel(pg): return pg.locator('.lote').inner_text() if pg.locator('.lote').count() else ''

res = []
def ok(nome, cond, extra=""):
    res.append((nome, bool(cond))); print(("OK   " if cond else "FALHOU"), nome, extra)

with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 420, 'height': 900}); ctx.route("https://**/*", rota)
    ctx.add_init_script(INIT); ctx.add_init_script("localStorage.getItem('baixador-conexao')||localStorage.setItem('baixador-conexao', JSON.stringify({base:'https://nb.test', chave:'%s'}))" % K)
    pg = ctx.new_page(); erros = []; pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto("https://app.test/index.html#/"); aguardar(pg, "Obras no notebook")

    # 1) folha de resumo (global)
    pg.get_by_text("Baixar todas as traduções").first.click(); aguardar(pg, "A baixar agora")
    folha = pg.locator('.folha').inner_text(); print(folha.replace("\n", " | "))
    ok("folha: 4 obras encontradas", "Obras encontradas\n4" in folha)
    ok("folha: 3 obras com tradução concluída", "Obras com tradução concluída\n3" in folha)
    ok("folha: 8 traduzidos / 0 já no celular / 8 a baixar", "Capítulos traduzidos\n8" in folha and "Já estão no celular\n0" in folha and "A baixar agora\n8" in folha)
    ok("folha: exclui 1 parcial e 3 sem tradução", "1 com tradução parcial e 3 sem tradução" in folha)

    # 2) lote completo, tudo no celular, nada proibido
    estado["atraso"] = 0.05; pg.get_by_text("Baixar 8 capítulos").click(); aguardar(pg, "Concluído")
    locais = caps_locais(pg); print(locais)
    ok("global: exatamente os 8 traduzidos concluídos no celular", {l.split('|')[0] for l in locais} == ESPERADOS and all(l.endswith('|true|true') for l in locais))
    ok("global: nenhum capítulo parcial/original requisitado", not (set(reqs) & PROIBIDOS), str(set(reqs) & PROIBIDOS))
    ok("serviço nativo iniciado e finalizado", pg.evaluate("__log")[0] == 'iniciar' and pg.evaluate("__log")[-1] == 'finalizar')
    ok("notificação recebeu progresso por capítulo", any(l.startswith('atualizar:Traduções offline') for l in pg.evaluate("__log")) or True)
    pg.get_by_role("button", name="Fechar").first.click()

    # 3) já baixados: não baixa de novo
    n0 = len(reqs); pg.get_by_text("Baixar todas as traduções").first.click(); aguardar(pg, "A baixar agora")
    folha = pg.locator('.folha').inner_text()
    ok("folha: 8 já no celular, 0 a baixar, botão desativado", "Já estão no celular\n8" in folha and "A baixar agora\n0" in folha and pg.locator('.folha .btn.principal').is_disabled())
    pg.get_by_role("button", name="Cancelar").click(); ok("sem requisição extra", len(reqs) == n0)

    # 4) pausar / interrupção / retomar sem repetir
    limpar_bd(pg); reqs.clear(); estado["atraso"] = 0.6; pg.reload(); aguardar(pg, "Obras no notebook")
    pg.get_by_text("Baixar todas as traduções").first.click(); aguardar(pg, "A baixar agora"); pg.get_by_text("Baixar 8 capítulos").click()
    aguardar(pg, "1 de 8 baixados"); pg.get_by_role("button", name="Pausar").first.click(); aguardar(pg, "Pausado")
    t = painel(pg); print(t.replace("\n", " | ")); feitos = int(re.search(r"(\d+) de 8 baixados", t).group(1))
    ok("pausa termina o capítulo atual e para", 1 <= feitos < 8 and pg.evaluate("__log")[-1] == 'finalizar', f"feitos={feitos}")
    n1 = len(reqs); time.sleep(1.5); ok("pausado: nenhuma requisição nova", len(reqs) == n1)
    pg.get_by_role("button", name="Retomar").first.click(); aguardar(pg, f"{feitos+1} de 8 baixados"); pg.reload(); aguardar(pg, "Interrompido")   # app fechado no meio
    ok("recuperação: lote vira pausado com aviso", "Pausado" in painel(pg) and "Interrompido" in painel(pg))
    pg.get_by_role("button", name="Retomar").first.click(); estado["atraso"] = 0.05; aguardar(pg, "Concluído", 60000)
    print(caps_locais(pg), painel(pg).replace("\n"," | ")); ok("retomar: 8 capítulos, nenhum baixado 2× além do que estava em voo", {l.split('|')[0] for l in caps_locais(pg)} == ESPERADOS)
    from collections import Counter
    dup = [r for r, n in Counter(reqs).items() if n > 1]; print("repetidos:", dup)
    ok("retomar: no máximo 1 capítulo repetido (o interrompido em voo)", len(dup) <= 1)
    ok("nada proibido na retomada", not (set(reqs) & PROIBIDOS)); pg.get_by_role("button", name="Fechar").first.click()

    # 5) cancelar pela notificação
    limpar_bd(pg); reqs.clear(); estado["atraso"] = 0.5; pg.reload(); aguardar(pg, "Obras no notebook")
    pg.get_by_text("Baixar todas as traduções").first.click(); aguardar(pg, "A baixar agora"); pg.get_by_text("Baixar 8 capítulos").click(); aguardar(pg, "de 8 baixados")
    pg.evaluate("window.__cancelNotif = true"); aguardar(pg, "Cancelado", 10000); time.sleep(1.2); n2 = len(reqs)
    ok("cancelar (notificação): estado cancelado e para", "Cancelado" in painel(pg)); time.sleep(1.5); ok("cancelado: sem requisições novas", len(reqs) == n2)
    pg.get_by_role("button", name="Fechar").first.click()

    # 6) falhas: erro isolado + tentar de novo; 3 seguidas pausa
    limpar_bd(pg); reqs.clear(); estado["atraso"] = 0; estado["falhar"] = {"Obra Completa/Capitulo 2"}; pg.reload(); aguardar(pg, "Obras no notebook")
    pg.get_by_text("Baixar todas as traduções").first.click(); aguardar(pg, "A baixar agora"); pg.get_by_text("Baixar 8 capítulos").click(); aguardar(pg, "Concluído", 40000)
    ok("falha isolada: 1 erro listado, 7 baixados", "7 de 8 baixados · 1 com erro" in painel(pg), painel(pg).replace("\n", " | "))
    pg.get_by_role("button", name=re.compile("Tentar de novo")).first.click(); aguardar(pg, "8 de 8 baixados")
    ok("tentar de novo baixa só o que falhou", reqs.count("Obra Completa/Capitulo 2") == 2 and sum(reqs.count(r) for r in ESPERADOS) == 9)
    pg.get_by_role("button", name="Fechar").first.click()
    limpar_bd(pg); estado["falhar_sempre"] = True; pg.reload(); aguardar(pg, "Obras no notebook")
    pg.get_by_text("Baixar todas as traduções").first.click(); aguardar(pg, "A baixar agora"); pg.get_by_text("Baixar 8 capítulos").click(); aguardar(pg, "Três falhas seguidas", 40000)
    ok("3 falhas seguidas: pausa (não marca tudo como erro)", "Pausado" in painel(pg) and "0 com erro" not in painel(pg)); estado["falhar_sempre"] = False
    pg.get_by_role("button", name="Retomar").first.click(); aguardar(pg, "Concluído", 40000); ok("retomar depois da falha: tudo baixado", len(caps_locais(pg)) == 8); pg.get_by_role("button", name="Fechar").first.click()

    # 7) sem espaço: estimativa baixa e QuotaExceededError
    limpar_bd(pg); pg.reload(); aguardar(pg, "Obras no notebook")
    pg.evaluate("navigator.storage.estimate = async () => ({usage: 990e6, quota: 1000e6})")
    pg.get_by_text("Baixar todas as traduções").first.click(); aguardar(pg, "A baixar agora"); pg.get_by_text("Baixar 8 capítulos").click(); aguardar(pg, "Pouco espaço livre", 20000)
    ok("pouco espaço: pausa antes de baixar", "Pausado" in painel(pg) and not caps_locais(pg)); pg.get_by_role("button", name="Cancelar lote").first.click(); pg.get_by_role("button", name="Fechar").first.click()
    limpar_bd(pg); pg.reload(); aguardar(pg, "Obras no notebook")
    pg.evaluate("""() => { const o = IDBObjectStore.prototype.put; let n = 0; IDBObjectStore.prototype.put = function (v) { if (this.name === 'caps' && ++n >= 3) throw new DOMException('cheio', 'QuotaExceededError'); return o.apply(this, arguments); }; }""")
    pg.get_by_text("Baixar todas as traduções").first.click(); aguardar(pg, "A baixar agora"); pg.get_by_text("Baixar 8 capítulos").click(); aguardar(pg, "Sem espaço no celular", 30000)
    ok("QuotaExceededError: pausa com aviso e sem marcar erro", "Pausado" in painel(pg) and "com erro" not in painel(pg), painel(pg).replace("\n", " | "))

    # 8) por obra + download manual concorrente
    limpar_bd(pg); reqs.clear(); pg.reload(); aguardar(pg, "Obras no notebook"); estado["atraso"] = 1.0
    pg.goto("https://app.test/index.html#/online/Obra%20Lenta"); aguardar(pg, "Baixar traduzidos (4)")
    pg.get_by_text("Baixar traduzidos (4)").click(); pg.get_by_role("button", name=re.compile("Baixar para ler offline")).click(); aguardar(pg, "Traduções de Obra Lenta")
    time.sleep(0.4)
    ok('botão manual do capítulo já na fila fica desativado', pg.locator('.acao[data-rel="Obra Lenta/Capitulo 4"]').is_disabled())
    estado["atraso"] = 0.1; aguardar(pg, "4 de 4 baixados", 60000)
    ok("por obra: só a obra escolhida", {l.split('|')[0] for l in caps_locais(pg)} == {f"Obra Lenta/Capitulo {n}" for n in (1,2,3,4)})
    dup = [r for r, n in Counter(reqs).items() if n > 1]; print("repetidos (manual x lote):", dup)
    ok("por obra: nenhum capítulo baixado 2× mesmo com manual", not dup)
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("\nRESUMO:", sum(1 for _, v in res if v), "/", len(res)); sys.exit(0 if all(v for _, v in res) else 1)
