"""Comix sem contador de páginas e com comentários que carregam sem parar: a busca termina no fim do capítulo, com todas as páginas."""
import io, os, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from PIL import Image
from playwright.sync_api import sync_playwright
from baixador.navegador.manual import SessaoManual

def img(cor, w, h):
    b = io.BytesIO(); Image.new("RGB", (w, h), cor).save(b, "PNG"); return b.getvalue()
N, LOTES = 12, 25
ARQ = {f"/p{k}.png": img((k * 20, 90, 90), 400, 1500) for k in range(N)}
ARQ.update({f"/c{k}.png": img((200, k, 10), 500, 600) for k in range(LOTES * 4)})
paginas = "".join(f"<div class=rpage-item><img src='/p{k}.png' style='display:block;width:400px'></div>" for k in range(N))
HTML = f"""<body style='margin:0'><div class=rpage-pages>{paginas}</div>
<div class=rpage-chap-ending style='padding:40px'><button>Next chapter</button></div>
<section class=cm-widget><div>100 comments</div><div id=l></div><div id=s style='height:20px'></div></section>
<script>let n=0,ocupado=false;const l=document.getElementById('l');
new IntersectionObserver(es=>{{ if(!es[0].isIntersecting||ocupado||n>={LOTES * 4}) return; ocupado=true;
 setTimeout(()=>{{ for(let j=0;j<4;j++,n++) l.insertAdjacentHTML('beforeend',"<div class=cm-item><img class=rich-img style='display:block' src='/c"+n+".png'></div>"); ocupado=false; }},900); }},{{rootMargin:'400px'}}).observe(document.getElementById('s'));</script></body>"""

class H(BaseHTTPRequestHandler):
    def do_GET(self):
        corpo, tipo = (ARQ[self.path], "image/png") if self.path in ARQ else (HTML.encode(), "text/html")
        self.send_response(200); self.send_header("Content-Type", tipo); self.send_header("Content-Length", str(len(corpo))); self.end_headers(); self.wfile.write(corpo)
    def log_message(self, *a): pass
srv = ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()

class Cap:
    def checar(self): pass
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 500, "height": 800}); pg = ctx.new_page()
    pg.goto(f"http://127.0.0.1:{srv.server_address[1]}/comix/cap"); pg.wait_for_timeout(600)
    s = SessaoManual(); logs = []
    t = time.monotonic()
    with mock.patch.object(SessaoManual, "_registrar", lambda self, m: logs.append(m)):
        s._procurar(Cap(), ctx, {}, {"em_voo": set()}, True, 30, "rapido")
    t = time.monotonic() - t
    n = sum(1 for i in s.colecao.para_tela() if not i.get("erro"))
    coment = pg.evaluate("document.querySelectorAll('.cm-item').length")
    print(f"{t:.1f} s, {n} imagens, {coment} comentários carregados")
    bom = s._resultado_busca == "ok" and n == N and coment == 0
    print("OK" if bom else "FALHOU"); b.close()
os._exit(0 if bom else 1)
