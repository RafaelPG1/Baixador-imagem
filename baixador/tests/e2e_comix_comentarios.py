"""Comix: imagens de comentários (memes, GIFs, PNG, avatares, carregadas na rolagem) nunca entram; as páginas do capítulo, todas, na ordem.

Página local com a estrutura real do Comix (contador "n / N", um bloco por página, widget .cm-widget com .cm-item / .rich-img / .uavatar).
"""
import io, os, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from PIL import Image
from playwright.sync_api import sync_playwright
from baixador.navegador import comix, manual

def img(fmt, cor, w=400, h=900):
    b = io.BytesIO(); Image.new("RGB", (w, h), cor).save(b, fmt); return b.getvalue()
N = 6
ARQ = {f"/p{k}.webp": ("image/webp", img("WEBP", (k * 30, 90, 90))) for k in range(N)}
ARQ["/p2.webp"] = ("image/png", img("PNG", (60, 90, 90)))               # página legítima em PNG
ARQ["/p3.webp"] = ("image/gif", img("GIF", (90, 90, 90)))               # página legítima em GIF
for k in range(30):
    ARQ[f"/c{k}.webp"] = ("image/webp", img("WEBP", (200, k * 5, 10), 500, 600))
    ARQ[f"/c{k}.gif"] = ("image/gif", img("GIF", (200, k * 5, 10), 300, 300))
ARQ["/av.webp"] = ("image/webp", img("WEBP", (5, 5, 5), 32, 32))
paginas = "".join(f"<div class=rpage-item><img src='/p{k}.webp' style='display:block;margin:0 auto;width:400px'><span class=pg>{k + 1} / {N}</span></div>" for k in range(N))
def comentario(k):
    return (f"<div class=cm-item><span class=cm-item__avatar><img src='/av.webp' width=32 height=32></span><div class=cm-item__detail>"
            f"<img class=rich-img src='/c{k}.{'gif' if k % 2 else 'webp'}' style='display:block;width:500px'></div></div>")
HTML = f"""<body style='margin:0;background:#111'><div class=rpage-pages>{paginas}</div>
<div class=rpage-chap-ending style='padding:40px'><button class=rpage-chap-ending__nav-btn>Next chapter</button></div>
<section class='cm-widget mpage__sec'><div class=cm-widget__title>30 comments</div><div id=lista>{''.join(comentario(k) for k in range(4))}</div></section>
<script>let n=4;const l=document.getElementById('lista');
addEventListener('scroll',()=>{{ if(n<30&&innerHeight+scrollY>document.documentElement.scrollHeight-50){{ for(let j=0;j<4&&n<30;j++,n++) l.insertAdjacentHTML('beforeend',`{comentario(0).replace('/c0.webp', "/c'+n+'.webp").replace('`','')}`.replace("/c'+n+'.webp","/c"+n+".webp")); }} }});</script></body>"""

class H(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path in ARQ: tipo, corpo = ARQ[self.path]
        else: tipo, corpo = "text/html", HTML.encode()
        self.send_response(200); self.send_header("Content-Type", tipo); self.send_header("Content-Length", str(len(corpo))); self.end_headers(); self.wfile.write(corpo)
    def log_message(self, *a): pass
srv = ThreadingHTTPServer(("127.0.0.1", 0), H); porta = srv.server_address[1]; threading.Thread(target=srv.serve_forever, daemon=True).start()
res = []
def ok(n, c, e=""): res.append(c); print("OK  " if c else "FALHOU", n, e)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 500, "height": 800})
    pg.goto(f"http://127.0.0.1:{porta}/"); pg.wait_for_timeout(800)
    # rola até o fim várias vezes: comentários novos (memes/GIF) chegam durante a rolagem
    for _ in range(12):
        pg.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)"); pg.wait_for_timeout(250)
    pg.wait_for_timeout(600)
    total_img = pg.evaluate("document.images.length"); coment = pg.evaluate("document.querySelectorAll('.cm-item img').length")
    ok("cenário: muitos comentários com imagem (mais que as páginas)", coment > N * 2, f"{coment} de comentário, {total_img} no total")
    leitura = pg.evaluate(manual._JS_COLETAR, {"ignorar": True})
    urls = [i["url"].rsplit("/", 1)[1] for i in leitura["lista"]]
    ok("coleta: só as 6 páginas, na ordem, inclusive PNG e GIF legítimos", urls == [f"p{k}.webp" for k in range(N)], str(urls))
    ok("coleta: comentários contados como ignorados", leitura["ignoradas"] == coment, str(leitura["ignoradas"]))
    sem = pg.evaluate(manual._JS_COLETAR, {"ignorar": False})
    ok("com 'ignorar' desligado a coleta continua devolvendo tudo (opção do usuário respeitada)", len(sem["lista"]) == total_img, str(len(sem["lista"])))
    leitor = pg.evaluate(comix.JS_LEITOR)
    ok("leitor Comix: 6 blocos, só imagens das páginas", leitor and leitor["total"] == N and [u[0].rsplit("/", 1)[1] for u in leitor["paginas"]] == [f"p{k}.webp" for k in range(N)], str(leitor))
    lay = pg.evaluate(manual._JS_LAYOUT)
    ok("mapa da página: o fundo do capítulo é o da última PÁGINA, não o de memes dos comentários", lay["n"] == N and lay["fundo"] < 6 * 900 + 100, f"n={lay['n']} fundo={lay['fundo']:.0f}")
    ok("mapa: sem buraco entre o fim do capítulo e os comentários contado como página faltando", lay["lacunas"] < 450, f"{lay['lacunas']}")
    ok("tudo pronto: ignora as imagens de comentários", pg.evaluate(manual._JS_TUDO_PRONTO) == N)
    # imagem de comentário quebrada/pendente não pode segurar a espera
    pg.evaluate("document.querySelector('#lista').insertAdjacentHTML('beforeend', \"<div class=cm-item><img class=rich-img src='/lento.webp'></div>\")")
    ok("pendentes/estado ignoram comentários", pg.evaluate(manual._JS_PENDENTES) == 0 and pg.evaluate(manual._JS_ESTADO)[0] == 0)
    # página sem comentários e site que não é o Comix: nada muda
    pg.set_content(f"<body>{''.join(f'<img src=http://127.0.0.1:{porta}/p{k}.webp style=display:block;width:400px>' for k in range(N))}</body>"); pg.wait_for_timeout(500)
    l2 = pg.evaluate(manual._JS_COLETAR, {"ignorar": True})
    ok("outro site (sem comentários): as 6 imagens continuam", len(l2["lista"]) == N and l2["ignoradas"] == 0, str(len(l2["lista"])))
    pg.set_content(f"<body><div class=comment-list><img src=http://127.0.0.1:{porta}/c1.webp></div>{''.join(f'<img src=http://127.0.0.1:{porta}/p{k}.webp>' for k in range(N))}</body>"); pg.wait_for_timeout(500)
    l3 = pg.evaluate(manual._JS_COLETAR, {"ignorar": True})
    ok("filtro genérico antigo (class=comment) segue valendo", len(l3["lista"]) == N and l3["ignoradas"] == 1, f"{len(l3['lista'])}/{l3['ignoradas']}")
    b.close()
print("RESUMO", sum(res), "/", len(res)); os._exit(0 if all(res) else 1)
