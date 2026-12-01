import threading, tempfile, sys, json, time, urllib.request, urllib.error, re, io, struct, zlib
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos
from baixador.tests.test_web_ia_lotes import criar
from baixador.servidor.celular import ServidorCelular
from playwright.sync_api import sync_playwright
from PIL import Image

WWW = Path('/home/claude/proj/android-app/www')
K = "chave-de-teste-1234567890"
d = Path(tempfile.mkdtemp()); raiz = d/"lib"
mock.patch.object(historico,"ARQUIVO",d/"h.json").start(); mock.patch.object(lidos,"ARQUIVO",d/"l.json").start()
def cap(obra, n, estado, paginas=3):
    criar(raiz, obra, n, f"{n:08x}", preparado=False)
    img = raiz/obra/f"Capitulo {n}"/"img"
    for i in range(paginas):
        Image.new("RGB", (800, 1600), (200, 200+i*10, 255)).save(img/f"{i+1:03d}.jpg")
    (img/"001.png").unlink()
    if estado != 'orig':
        (raiz/obra/f"Capitulo {n}"/"traducao.json").write_text(json.dumps({"formato": 2, "counts": {"ok": 5, "erro": 2 if estado=='parcial' else 0}, "paginas": []}), encoding="utf-8")
s = ServidorCelular(raiz, K, 0, "127.0.0.1"); threading.Thread(target=s.serve_forever, daemon=True).start()
BASE = f"http://127.0.0.1:{s.porta}"
reqs = []; log_reqs = []; estado = {"atraso": 0.0, "falhar": set(), "falhar_sempre": False}
CORS = {"access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type,x-privado", "access-control-allow-methods": "GET,POST,OPTIONS"}
def rota(route, request):
    u = request.url
    if u.startswith("https://app.test/"):
        nome = u.split("https://app.test/", 1)[1].split("?")[0] or "index.html"
        arq = WWW/nome
        tipo = {"html":"text/html","js":"text/javascript","css":"text/css","woff2":"font/woff2"}.get(nome.rsplit(".",1)[-1], "application/octet-stream")
        return route.fulfill(status=200, body=arq.read_bytes(), headers={"content-type": tipo}) if arq.is_file() else route.fulfill(status=404, body=b"")
    if request.method == "OPTIONS": return route.fulfill(status=204, headers=CORS)
    path = u.split("https://nb.test", 1)[1]
    log_reqs.append((request.method, path))
    m = re.search(r"rel=([^&]+)", path)
    rel = urllib.request.unquote(m.group(1)) if m and "/api/app/exportar" in path else None
    if rel:
        reqs.append(rel)
        if estado["falhar_sempre"] or rel in estado["falhar"]:
            estado["falhar"].discard(rel)
            return route.fulfill(status=500, body=b'{"erro":"falha simulada"}', headers={**CORS, "content-type": "application/json"})
    if estado.get("sem_rede"): return route.abort("internetdisconnected")                      # notebook inalcançável (celular sem rede)
    h = {"Authorization": request.headers.get("authorization", "")}
    if request.headers.get("x-privado"): h["X-Privado"] = request.headers["x-privado"]
    corpo = request.post_data_buffer
    if corpo is not None: h["Content-Type"] = "application/json"
    rq = urllib.request.Request(BASE + path, data=corpo, method=request.method, headers=h)
    try:
        with urllib.request.urlopen(rq) as r: b, st, ct = r.read(), r.status, r.headers.get("content-type", "")
    except urllib.error.HTTPError as e: b, st, ct = e.read(), e.code, "application/json"
    route.fulfill(status=st, body=b, headers={**CORS, "content-type": ct})

INIT = """
const __f = window.fetch.bind(window); window.fetch = async (u, o) => { if (String(u).includes('/api/app/exportar')) await new Promise(r => setTimeout(r, +localStorage.getItem('__atraso') || 0)); return __f(u, o); };
window.__log = []; window.__cancelNotif = false;
window.Capacitor = { isNativePlatform: () => true, convertFileSrc: x => x, Plugins: { SalvarZip: {
  lerConfig: async () => { throw new Error('UNIMPLEMENTED'); },
  guardarConfig: async () => {}, apagarConfig: async () => {},
  iniciarLote: async (a) => { window.__log.push('iniciar'); },
  atualizarLote: async (a) => { window.__log.push('atualizar:' + a.texto + ':' + a.recebido + '/' + a.total); return { cancelado: window.__cancelNotif }; },
  finalizarLote: async () => { window.__log.push('finalizar'); window.__cancelNotif = false; },
} } };
"""
def novo_contexto(p, largura=420, altura=900):
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': largura, 'height': altura}); ctx.route("https://**/*", rota)
    ctx.add_init_script(INIT); ctx.add_init_script("localStorage.getItem('baixador-conexao')||localStorage.setItem('baixador-conexao', JSON.stringify({base:'https://nb.test', chave:'%s'}))" % K)
    return b, ctx
def caps_locais(pg):
    return sorted(pg.evaluate("""() => new Promise(r => { const q = indexedDB.open('baixador-leitor'); q.onsuccess = () => { const t = q.result.transaction('caps'); const g = t.objectStore('caps').getAll(); g.onsuccess = () => r(g.result.map(c => c.id + '|' + c.traduzido + '|' + c.traducaoCompleta)); }; }) """))
def aguardar(pg, txt, t=30000): pg.wait_for_function("t => document.body.innerText.includes(t)", arg=txt, timeout=t)
res = []
def ok(nome, cond, extra=""):
    res.append((nome, bool(cond))); print(("OK   " if cond else "FALHOU"), nome, extra)
def fim():
    print("\nRESUMO:", sum(1 for _, v in res if v), "/", len(res)); sys.exit(0 if all(v for _, v in res) else 1)

def atraso(pg, s): pg.evaluate('(ms) => localStorage.setItem("__atraso", ms)', int(s*1000))
