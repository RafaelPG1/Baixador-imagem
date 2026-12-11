"""Descida da busca com um Chromium de verdade e sites locais: para cedo só quando tudo já carregou; nunca em sites que carregam ao rolar."""
import io, os, sys, threading
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from PIL import Image
from playwright.sync_api import sync_playwright
from baixador.navegador.manual import SessaoManual

buf = io.BytesIO(); Image.new("RGB", (400, 3000), (200, 80, 80)).save(buf, "PNG"); PNG = buf.getvalue()
IMGS = lambda n, extra="": "".join(f'<img src="/i{k}.png" style="display:block;width:400px"{extra}>' for k in range(n))
PAGINAS = {
 "/tudo": f"<body style='margin:0'>{IMGS(13)}</body>",                                   # carrega tudo de uma vez (o site novo)
 "/lazy": """<body style='margin:0'><div id=c></div><script>
   const c=document.getElementById('c');
   for(let k=0;k<13;k++){const i=document.createElement('img');i.style.cssText='display:block;width:400px;height:3000px';i.dataset.src='/i'+k+'.png';c.append(i);}
   const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting&&!e.target.src){e.target.src=e.target.dataset.src;}}),{rootMargin:'300px'});
   document.querySelectorAll('img').forEach(i=>io.observe(i));</script></body>""",            # troca o src só ao chegar perto (lazy clássico)
 "/infinito": """<body style='margin:0'><div id=c></div><div id=s style='height:10px'></div><script>
   let n=0;const c=document.getElementById('c');
   function mais(){ if(n>=12) return; for(let k=0;k<3;k++){const i=document.createElement('img');i.src='/i'+(n++)+'.png';i.style.cssText='display:block;width:400px';c.append(i);} }
   mais(); new IntersectionObserver(es=>{ if(es[0].isIntersecting) setTimeout(mais,200); }).observe(document.getElementById('s'));</script></body>""",   # acrescenta ao chegar no fim
}
class H(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.endswith(".png"): corpo, tipo = PNG, "image/png"
        else: corpo, tipo = PAGINAS[self.path].encode(), "text/html"
        self.send_response(200); self.send_header("Content-Type", tipo); self.send_header("Content-Length", str(len(corpo))); self.end_headers(); self.wfile.write(corpo)
    def log_message(self, *a): pass
srv = ThreadingHTTPServer(("127.0.0.1", 0), H); porta = srv.server_address[1]; threading.Thread(target=srv.serve_forever, daemon=True).start()

class Cap:
    def checar(self): pass
res = []
def ok(n, c, e=""): res.append(c); print("OK  " if c else "FALHOU", n, e)
def descer(pg, caminho, **k):
    s = SessaoManual(); passos = []; logs = []; na_confirmacao = [0]
    pg.goto(f"http://127.0.0.1:{porta}{caminho}"); pg.wait_for_timeout(600)
    original = SessaoManual._confirmar_fundo
    def confirmar(self, *a, **kw):      # a confirmação no fundo também lê a página; só os passos de ROLAGEM contam como "passos"
        na_confirmacao[0] += 1
        try: return original(self, *a, **kw)
        finally: na_confirmacao[0] -= 1
    with mock.patch.object(SessaoManual, "_ingerir", lambda self, *a: (None if na_confirmacao[0] else passos.append(1)) or True), \
         mock.patch.object(SessaoManual, "_confirmar_fundo", confirmar), \
         mock.patch.object(SessaoManual, "_esperar_pagina", lambda self, *a, **kw: True), mock.patch.object(SessaoManual, "_registrar", lambda self, m: logs.append(m)):
        chegou, _ = s._descer(Cap(), pg, None, None, None, {}, True, 5, False, 0.95, rapido=k.get("rapido", True))
    return chegou, len(passos), logs, pg.evaluate("document.images.length")
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 420, "height": 800})
    for rapido in (True, False):
        nome = "C" if rapido else "B"
        chegou, passos, logs, n = descer(pg, "/tudo", rapido=rapido)
        ok(f"[{nome}] site que carrega tudo: para cedo (39000 px = ~50 passos)", chegou and passos < 15 and any("parei de descer" in l for l in logs), f"{passos} passos")
        chegou, passos, logs, n = descer(pg, "/lazy", rapido=rapido)
        carregadas = pg.evaluate("[...document.images].filter(i => i.complete && i.naturalWidth > 0).length")
        ok(f"[{nome}] lazy por rolagem: só termina com as 13 carregadas, depois de percorrer a página", chegou and passos > 25 and carregadas == 13, f"{passos} passos, {carregadas} carregadas, {[l for l in logs if 'parei' in l]}")
        chegou, passos, logs, n = descer(pg, "/infinito", rapido=rapido)
        ok(f"[{nome}] infinito: o fim da página traz mais; chega às 12 imagens", n == 12 and chegou, f"{n} imagens, {passos} passos")
    b.close()
print("RESUMO", sum(res), "/", len(res)); os._exit(0 if all(res) else 1)
