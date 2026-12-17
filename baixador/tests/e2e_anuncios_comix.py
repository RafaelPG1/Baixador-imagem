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
ESTADO = {}


OVERLAYS = {
    # cobre a tela toda e abre anúncio ao clique; nunca sai sozinha
    "veu_fixo": "const o=document.createElement('div');o.className='ad-overlay';o.style.cssText='position:fixed;inset:0;z-index:2147483647';o.onclick=()=>{POP};document.body.append(o);",
    # banner + botão fechar que remove, mas ela volta 2 vezes
    "veu_volta": "let v=0;function por(){const o=document.createElement('div');o.className='popup-ad';o.style.cssText='position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.6)';o.innerHTML=\"<div style='margin:80px auto;width:300px;background:#fff'><button class=close>&times;</button><img width=300 height=250 src='data:image/gif;base64,R0lGODlhAQABAAAAACw='></div>\";o.onclick=()=>{POP};o.querySelector('.close').onclick=e=>{e.stopPropagation();o.remove()};document.body.append(o);}por();setInterval(()=>{if(!document.querySelector('.popup-ad')&&v++<2)por()},700);",
    "veu_iframe": "const o=document.createElement('div');o.id='interstitial';o.style.cssText='position:fixed;inset:0;z-index:5000;background:#fff';o.innerHTML=\"<iframe src='about:blank' style='width:100%;height:100%;border:0'></iframe>\";document.body.append(o);",
}
# NÃO podem ser tocados: banner fixo que não bloqueia, e leitor de tela cheia com imagens e o botão dentro
LEGITIMOS = {"banner_fixo", "leitor_legit"}


SVG = "data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22600%22 height=%22800%22><rect width=%22600%22 height=%22800%22 fill=%22%23555%22/></svg>"
BARRA = {   # onde fica o contêiner do botão flutuante (a faixa larga embaixo é a que a rotina de limpeza antiga escondia)
    "tira": "position:fixed;right:8px;top:0;bottom:0;width:64px;display:flex;flex-direction:column;justify-content:center;z-index:200",
    "barra": "position:fixed;left:0;right:0;bottom:0;height:100px;display:flex;justify-content:center;align-items:center;z-index:200",
}


def comix_real(tipo, n, prox):
    """Leitor no formato do Comix: páginas, bloco do fim do capítulo (.rpage-chap-ending__nav-btn) e controle flutuante (.rpage-floatctl__btn)."""
    _, variante, faixa = tipo.split("_", 2) if tipo.count("_") >= 2 else ("cx", tipo.split("_", 1)[1], "barra")
    flut = (f"<div class=rpage-floatctl style='{BARRA[faixa]}'><button type=button class=rpage-floatctl__btn aria-label='Previous chapter' title='Previous chapter'>&lsaquo;</button>"
            "<button type=button class=rpage-floatctl__btn aria-label='Next chapter' title='Next chapter'>&rsaquo;</button></div>")
    fim = ("<div class=rpage-chap-ending style='text-align:center;padding:40px;color:#ccc'><p>Fim do capitulo</p>"
           "<button type=button class=rpage-chap-ending__nav-btn>Previous</button> <button type=button class=rpage-chap-ending__nav-btn>Next chapter</button></div>")
    if variante == "sofim":
        flut = ""
    elif variante == "soflut":
        fim = "<div class=rpage-chap-ending style='padding:40px'><p>Fim</p></div>"
    cobertura = ""
    if variante == "coberto":      # anúncio de tela cheia por cima de tudo (o clique no próximo é barrado até ele sair)
        cobertura = f"const o=document.createElement('div');o.className='popup-ad';o.style.cssText='position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.4)';o.innerHTML='<iframe src=about:blank style=width:100%;height:100%;border:0></iframe>';o.onclick=()=>window.open('{ADS}/anuncio');document.body.append(o);"
    imgs = "".join(f"<img src='{SVG}' style='display:block;margin:0 auto'>" for _ in range(3))
    liga = "document.querySelectorAll('.rpage-floatctl__btn[aria-label=\"Next chapter\"],.rpage-chap-ending__nav-btn:last-of-type').forEach(b=>b.onclick=()=>location.href='" + prox + "');"
    return f"<body style='margin:0;background:#111'><h1 style='color:#ccc'>Chapter {n}</h1><div class=rpage-pages>{imgs}</div>{fim}{flut}<script>{liga}{cobertura}</script></body>"


def botao(tipo, n):
    prox = f"/{tipo}/chapter-{n + 1}"
    if tipo.startswith("cx_"):
        return comix_real(tipo, n, prox)
    if tipo in OVERLAYS or tipo in LEGITIMOS:
        pop = f"window.open('{ADS}/anuncio')"
        corpo = {
            "banner_fixo": "<div class=ad-banner style='position:fixed;bottom:0;left:0;right:0;height:60px;background:#ccc'>publicidade</div>",
            "leitor_legit": "<div id=leitor style='position:fixed;inset:0;overflow:auto;z-index:5;background:#111'>" + "".join(f"<img src='/i{k}.png' style='display:block;width:400px'>" for k in range(3)) + "<button id=b>Next chapter</button></div>",
        }
        if tipo in LEGITIMOS:
            return f"<body><h1>Chapter {n}</h1>{corpo[tipo] if tipo == 'leitor_legit' else '<button id=b>Next chapter</button>' + corpo[tipo]}<script>const b=document.getElementById('b');b.onclick=()=>location.href='{prox}'</script></body>"
        return f"<body><h1>Chapter {n}</h1><button id=b>Next chapter</button><script>const b=document.getElementById('b');b.onclick=()=>location.href='{prox}';{OVERLAYS[tipo].replace('POP', pop)}</script></body>"
    if tipo.startswith("plano"):                      # sem anúncio; do capítulo 3 em diante não há "próximo" (fim da obra)
        prox = f"/{tipo.split(':', 1)[1]}/chapter-{n + 1}"
        return f"<body><h1>Chapter {n}</h1>" + ("" if n >= 3 else "<button id=b>Next chapter</button>") + f"<script>const b=document.getElementById('b');if(b)b.onclick=()=>location.href='{prox}'</script></body>"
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
        elif caminho.startswith("/redir_slug/"):                     # o site reescreve o endereço (outro "slug")
            self.send_response(302); self.send_header("Location", caminho.replace("/redir_slug/", "/redir_slug2/")); self.send_header("Content-Length", "0"); self.end_headers(); return
        elif caminho.startswith("/errada/") and caminho.endswith("chapter-2"):                         # abre uma página que não é capítulo
            self.send_response(302); self.send_header("Location", "/errada/home"); self.send_header("Content-Length", "0"); self.end_headers(); return
        elif caminho.startswith("/outro/") and caminho.endswith("chapter-2"):                          # abre OUTRO capítulo
            self.send_response(302); self.send_header("Location", "/outro/chapter-7"); self.send_header("Content-Length", "0"); self.end_headers(); return
        elif caminho.startswith("/adredir/") and not ESTADO.get("adredir"):   # 1ª abertura cai em anúncio de outro site
            ESTADO["adredir"] = 1
            self.send_response(302); self.send_header("Location", f"{ADS}/anuncio"); self.send_header("Content-Length", "0"); self.end_headers(); return
        elif caminho.startswith("/spa/") and "/ler/" not in caminho:  # página única: o endereço muda 1,5 s depois de carregar
            n = int(caminho.rsplit("-", 1)[1])
            corpo = (f"<body><h1>Chapter {n}</h1><button id=b>Next chapter</button><script>const b=document.getElementById('b');b.onclick=()=>location.href='/spa/ler/chapter-{n + 1}';"
                     f"setTimeout(()=>history.replaceState(null,'','/spa/ler/chapter-{n}'),1500)</script></body>").encode()
        elif "/chapter-" in caminho:
            partes = caminho.split("/")
            nome, cap = partes[1], partes[-1]
            if nome in ("spa", "redir_slug2", "adredir", "outro"):
                nome = "plano:" + "/".join(partes[1:-1])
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

    if PARTE in ("", "anuncios", "sobrepostos"):
        # sobreposições: as bloqueadoras somem sem clique manual; as legítimas ficam
        for tipo, avanca, deve_limpar in (("veu_fixo", True, True), ("veu_volta", True, True), ("veu_iframe", True, True), ("banner_fixo", True, False), ("leitor_legit", True, False)):
            s = abrir(f"/{tipo}/chapter-1")
            t = time.monotonic(); s.proximo_capitulo(); esperar(s, ("procurando",)); time.sleep(1.5)
            certo, msg = s._resultado_proximo or (False, "sem resposta")
            url = s.pagina_info.get("url", "")
            limpou = any("Sobreposição de anúncio removida" in l for l in s.log)
            ok(f"sobreposição [{tipo}]", certo and url.endswith("chapter-2") and limpou == deve_limpar and len(s._contexto.pages) <= 2 if hasattr(s, "_contexto") else certo and url.endswith("chapter-2") and limpou == deve_limpar,
               f"{time.monotonic() - t:.0f}s limpou={limpou} url={url[-24:]} | {msg[:60]}")
            s.fechar_navegador(); s._thread.join(20)

    if PARTE in ("", "anuncios", "comixreal"):
        # Comix de verdade: botão flutuante + botão do fim do capítulo; a interface do site não pode ser tocada
        for nome, tipo, origem, limpa in (
            ("Comix: os dois botões, faixa larga embaixo → usa o flutuante", "cx_ambos_barra", "flutuante", False),
            ("Comix: os dois botões, faixa lateral → usa o flutuante", "cx_ambos_tira", "flutuante", False),
            ("Comix: só o botão flutuante", "cx_soflut_barra", "flutuante", False),
            ("Comix: só o botão do fim do capítulo", "cx_sofim_barra", "fim-do-capitulo", False),
            ("Comix: anúncio de tela cheia por cima → avança e limpa só o anúncio", "cx_coberto_barra", None, True),
        ):
            s = abrir(f"/{tipo}/chapter-1")
            t = time.monotonic(); capitulos = []
            for _ in range(3):                                      # três capítulos seguidos: 1 → 2 → 3 → 4
                s.proximo_capitulo(); esperar(s, ("procurando",)); time.sleep(1.0)
                capitulos.append(s.pagina_info.get("url", "")[-10:])
            url = s.pagina_info.get("url", "")
            usou = origem is None or any(f"[{origem}]" in l for l in s.log)
            tocou = any("Sobreposição de anúncio removida" in l for l in s.log)
            if not (url.endswith("chapter-4") and usou and tocou == limpa):
                print("   LOG:", [l[:110] for l in s.log[-10:]])
            ok(nome, url.endswith("chapter-4") and usou and tocou == limpa, f"{time.monotonic() - t:.0f}s {capitulos} usou={origem} tocou_na_pagina={tocou}")
            s.fechar_navegador(); s._thread.join(20)

    if PARTE in ("", "anuncios", "partida"):
        # ponto de partida do "Verificar atualizações" (ler_lista sequencial)
        from baixador.navegador import capitulos_site as cs
        for nome, caminho, espera_ok, trecho in (
            ("partida: site reescreve o endereço (302 para outro slug)", "/redir_slug/chapter-2", True, ""),
            ("partida: página única troca a URL depois de carregar", "/spa/chapter-2", True, ""),
            ("partida: 1ª abertura cai em anúncio de outro site", "/adredir/chapter-2", True, ""),
            ("partida: abre página que não é capítulo → erro claro", "/errada/chapter-2", False, "outra página"),
            ("partida: abre outro capítulo (7, esperava 2) → erro claro", "/outro/chapter-2", False, "capítulo 7"),
        ):
            s = SessaoManual(fabrica=lambda t, **k: Capturador(t, **{**k, "mostrar": False}))
            url_ult = f"http://127.0.0.1:{porta}{caminho}"
            t = time.monotonic()
            pares, motivo, sonda = s.ler_lista(f"http://127.0.0.1:{porta}/obra", cs.modelo_url(url_ult), ultimo=url_ult, sequencia=True, espera_s=120)
            s.liberar_lista()
            if espera_ok:
                bom = bool(pares) and sonda and all(len(p) > 2 for p in pares) and pares[0][2] == "3"
            else:
                bom = pares is None and trecho in motivo
            ok(nome, bom, f"{time.monotonic() - t:.0f}s pares={pares} | {motivo[:90]}")
            try:
                s.fechar_navegador(); s._thread.join(20)
            except Exception:
                pass

print("RESUMO", sum(res), "/", len(res)); os._exit(0 if all(res) else 1)
