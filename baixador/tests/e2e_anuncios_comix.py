"""Chromium de verdade + sites locais: anúncios no "próximo capítulo" e fim de capítulo no leitor tipo Comix.

O site fica em 127.0.0.1 e os anúncios em localhost (para o programa, são sites diferentes).
"""
import io, os, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from PIL import Image

from baixador.navegador import captura
from baixador.navegador.captura import Capturador
from baixador.navegador.manual import SessaoManual
from baixador.nucleo import seguranca


def png(k):
    b = io.BytesIO(); Image.new("RGB", (400, 1200), (k * 9 % 255, 80, 120)).save(b, "PNG"); return b.getvalue()


ADS = ""


def botao(tipo, n):
    prox = f"/{tipo}/chapter-{n + 1}"
    pop = f"window.open('{ADS}/anuncio')"
    js = {
        # popunder: os 2 primeiros cliques só abrem anúncio
        "popunder": f"let c=0;b.onclick=()=>{{ if(c++<2) {pop}; else location.href='{prox}'; }}",
        "sempre": f"b.onclick=()=>{pop}",
        "mesmo_site": f"let c=0;b.onclick=()=>{{ if(c++<1) window.open('/promo'); else location.href='{prox}'; }}",
        "outra_aba": f"b.onclick=()=>window.open('{prox}')",
        "redireciona": f"let c=0;b.onclick=()=>{{ if(c++<1) location.href='{ADS}/anuncio'; else location.href='{prox}'; }}",
        "sobreposto": f"const o=document.createElement('div');o.style.cssText='position:fixed;inset:0;z-index:9';o.onclick=()=>{{{pop};o.remove()}};document.body.append(o);b.onclick=()=>location.href='{prox}'",
    }[tipo]
    return f"<body><h1>Chapter {n}</h1><button id=b>Next chapter</button><script>const b=document.getElementById('b');{js}</script></body>"


def leitor(img_host, total, atraso_ms, desmonta, comentario_trava, contador=True):
    """Leitor com um bloco por página, imagens só ao chegar perto; um pixel de anúncio que nunca termina."""
    return f"""<body style='margin:0'><div style='position:fixed;top:0'>{f'<span>1 / {total}</span>' if contador else ''}</div><div id=r></div>
{'' if atraso_ms == 666 else f"<img src='{img_host}/nunca.png' width=2 height=2>"}<div style='height:900px'>rodapé sem sinal</div><script>
const r=document.getElementById('r');
for(let k=0;k<{total};k++){{const d=document.createElement('div');d.className='p';d.style.cssText='height:1200px;width:400px';d.dataset.k=k;r.append(d);}}
const o=new IntersectionObserver(es=>es.forEach(e=>{{const d=e.target,k=+d.dataset.k;
 if(e.isIntersecting){{ if(!d.firstChild){{const i=new Image();i.style.cssText='display:block;width:400px';d.append(i);
   setTimeout(()=>i.src=({atraso_ms}==666&&k==5)?'{img_host}/nao-existe':'{img_host}/i'+k+'.png', k=={total - 1}?{atraso_ms}:100);}} }}
 else if({'true' if desmonta else 'false'} && d.firstChild && d.firstChild.complete && d.firstChild.naturalWidth) d.textContent='';
}}),{{rootMargin:'200px'}});
document.querySelectorAll('.p').forEach(d=>o.observe(d));
</script></body>"""


class H(BaseHTTPRequestHandler):
    def do_GET(self):
        caminho = self.path
        porta = self.server.server_address[1]
        tipo = "text/html"
        if caminho == "/nunca.png":
            time.sleep(60); return
        if caminho.startswith("/i") and caminho.endswith(".png"):
            corpo, tipo = png(int(caminho[2:-4])), "image/png"
        elif caminho.startswith("/comix/") or caminho.startswith("/semcontador/"):
            _, base, total, atraso, desmonta = caminho.split("/")
            corpo = leitor(f"http://localhost:{porta}", int(total), int(atraso), desmonta == "1", False, base == "comix").encode()
        elif "/chapter-" in caminho:
            _, nome, cap = caminho.split("/")
            corpo = botao(nome, int(cap.split("-")[1])).encode()
        else:
            corpo = b"<body>propaganda</body>"
        self.send_response(200); self.send_header("Content-Type", tipo); self.send_header("Content-Length", str(len(corpo))); self.end_headers(); self.wfile.write(corpo)

    def log_message(self, *a): pass


srv = ThreadingHTTPServer(("127.0.0.1", 0), H); srv.daemon_threads = True
porta = srv.server_address[1]; ADS = f"http://localhost:{porta}"
threading.Thread(target=srv.serve_forever, daemon=True).start()
res = []
PARTE = sys.argv[1] if len(sys.argv) > 1 else ""      # "anuncios", "comix" ou "lentos"; vazio = tudo (passa de 5 min)


def ok(nome, cond, extra=""):
    res.append(bool(cond)); print("OK    " if cond else "FALHOU", nome, extra, flush=True)


def esperar(s, fora, limite=120):
    fim = time.monotonic() + limite
    while s.estado in fora and time.monotonic() < fim:
        time.sleep(0.2)


def abrir(caminho):
    s = SessaoManual(fabrica=lambda t, **k: Capturador(t, **{**k, "mostrar": False}))
    s.abrir(f"http://127.0.0.1:{porta}{caminho}", perfil="temporario")
    esperar(s, ("abrindo",)); time.sleep(1.5)
    return s


with mock.patch.object(captura, "_requisicao_permitida", lambda u: True), mock.patch.object(seguranca, "validar_url", lambda u: u):
    for tipo, avanca in (("popunder", True), ("mesmo_site", True), ("outra_aba", True), ("redireciona", True), ("sobreposto", True), ("sempre", False)) if PARTE in ("", "anuncios") else ():
        s = abrir(f"/{tipo}/chapter-1")
        t = time.monotonic(); s.proximo_capitulo(); esperar(s, ("procurando",)); time.sleep(1.5)
        certo, msg = s._resultado_proximo or (False, "sem resposta")
        url = s.pagina_info.get("url", "")
        esperado = url.endswith("chapter-2") if avanca else url.endswith("chapter-1")
        ok(f"anúncio [{tipo}]", certo == avanca and esperado, f"{time.monotonic() - t:.0f}s url={url[-24:]} | {msg[:70]}")
        if not avanca:
            n = sum("Aba de anúncio fechada" in l for l in s.log)
            ok("anúncio infinito: para após 4 tentativas", n == 4, f"{n} abas")
        s.fechar_navegador(); s._thread.join(20)

    for nome, caminho, total, limite in (
        ("Comix, última imagem atrasa 9 s, anúncio pendurado", "/comix/8/9000/0", 8, 45),
        ("Comix, leitor descarrega páginas fora da tela", "/comix/8/100/1", 8, 30),
        ("Comix, uma página quebrada: não declara completo", "/comix/8/666/0", 8, 250),
        ("Comix sem contador: método padrão", "/semcontador/4/100/0", 4, 200),
    ):
        if PARTE not in ("", "lentos" if limite > 100 else "comix"):
            continue
        s = abrir(caminho)
        t = time.monotonic(); s.procurar(True, 30); esperar(s, ("procurando",), 250)
        dur = time.monotonic() - t
        itens = [i for i in s.colecao.para_tela() if not i.get("erro") and i["largura"] == 400]
        ok(nome, len(itens) == total and dur < limite and s._resultado_busca == "ok", f"{len(itens)}/{total} em {dur:.0f}s")
        if "quebrada" in nome:
            ok("página quebrada: sem encerramento antecipado", not any("Encerrando sem esperar" in l for l in s.log))
        for linha in s.log:
            if "Comix" in linha:
                print("        ", linha)
        s.fechar_navegador(); s._thread.join(20)

print("RESUMO", sum(res), "/", len(res)); os._exit(0 if all(res) else 1)
