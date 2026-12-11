"""Descida com sites LENTOS de verdade (Chromium + servidor local com atrasos): a descida não pode terminar antes de todas as imagens aparecerem.

Diferente do e2e_parada_antecipada.py, aqui `_esperar_pagina` NÃO é simulado: o que se testa é justamente a decisão de parar.
Modelos de site (inspirados no Comix: imagens que só aparecem ao rolar e demoram):
  placeholder  espaços vazios (div) que viram <img> bem depois de entrarem na tela (o <img> nem existe antes)
  anexa        o site acrescenta lotes de imagens ao chegar perto do fim, com atraso entre os lotes
  lazy-lento   <img data-src> trocados ao rolar, com o servidor de imagens lento
  tudo         tudo já na página (a parada antecipada ainda deve valer)
  duplicadas   a mesma imagem aparece várias vezes (não pode ser baixada duas vezes)
Uso: python baixador/tests/e2e_carregamento_lento.py   (da pasta do projeto)
"""
import io, os, sys, threading, time
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from PIL import Image
from playwright.sync_api import sync_playwright
from baixador.navegador.manual import SessaoManual

buf = io.BytesIO(); Image.new("RGB", (400, 1500), (200, 80, 80)).save(buf, "PNG"); PNG = buf.getvalue()


def pagina_placeholder(n=10, atraso_ms=4000):
    return f"""<body style='margin:0'><div id=c></div><footer style='height:300px'>Comentários</footer><script>
  const c=document.getElementById('c');
  for(let k=0;k<{n};k++){{const d=document.createElement('div');d.style.cssText='height:1500px;width:400px;background:#eee';d.dataset.k=k;c.append(d);}}
  const io=new IntersectionObserver(es=>es.forEach(e=>{{ if(e.isIntersecting&&!e.target.dataset.v){{ e.target.dataset.v=1; const d=e.target;
     setTimeout(()=>{{const i=document.createElement('img');i.src='/p'+d.dataset.k+'.png';i.style.cssText='display:block;width:400px';d.replaceChildren(i);}},{atraso_ms}); }} }}),{{rootMargin:'200px'}});
  c.querySelectorAll('div').forEach(d=>io.observe(d));</script></body>"""


def pagina_anexa(lotes=4, atraso_ms=3500):
    return f"""<body style='margin:0'><div id=c></div><div id=s style='height:10px'></div><footer style='height:200px'>Próximo capítulo</footer><script>
  let n=0,l=0,esp=false;const c=document.getElementById('c');
  function mais(){{ if(l>={lotes}||esp) return; esp=true; setTimeout(()=>{{ for(let k=0;k<3;k++){{const i=document.createElement('img');i.src='/a'+(n++)+'.png';i.style.cssText='display:block;width:400px';c.append(i);}} l++; esp=false; }},{atraso_ms}); }}
  new IntersectionObserver(es=>{{ if(es[0].isIntersecting) mais(); }},{{rootMargin:'300px'}}).observe(document.getElementById('s')); mais();</script></body>"""


def pagina_lazy_lento(n=8):
    return f"""<body style='margin:0'><div id=c></div><script>
  const c=document.getElementById('c');
  for(let k=0;k<{n};k++){{const i=document.createElement('img');i.style.cssText='display:block;width:400px;height:1500px';i.dataset.src='/l'+k+'.png';c.append(i);}}
  const io=new IntersectionObserver(es=>es.forEach(e=>{{if(e.isIntersecting&&!e.target.src){{e.target.src=e.target.dataset.src;}}}}),{{rootMargin:'300px'}});
  document.querySelectorAll('img').forEach(i=>io.observe(i));</script></body>"""


def pagina_tudo(n=12):
    return "<body style='margin:0'>" + "".join(f'<img src="/t{k}.png" style="display:block;width:400px">' for k in range(n)) + "<footer style='height:200px'>Próximo capítulo</footer></body>"


def pagina_duplicadas():
    return "<body style='margin:0'>" + "".join(f'<img src="/d{k % 3}.png" style="display:block;width:400px">' for k in range(9)) + "</body>"


def pagina_placeholder_nunca(n=6):
    """Site quebrado: os espaços nunca viram imagem. A descida precisa terminar, sem travar e sem dizer que chegou ao fim."""
    return f"""<body style='margin:0'><div id=c></div><footer style='height:300px'>Comentários</footer><script>
  const c=document.getElementById('c'); for(let k=0;k<{n};k++){{const d=document.createElement('div');d.style.cssText='height:1500px;width:400px;background:#eee';c.append(d);}}</script></body>"""


def pagina_barra_fixa(lotes=3, atraso_ms=6000):
    """Como `anexa`, mas SEM sinal de fim real e com uma barra FIXA "Próximo capítulo" sempre na tela (não pode valer como sinal de fim)."""
    return f"""<body style='margin:0'><div style='position:fixed;bottom:0;left:0;right:0;height:50px;background:#333;color:#fff'><a href='#'>Próximo capítulo</a></div>
  <div id=c></div><div id=s style='height:10px'></div><script>
  let n=0,l=0,esp=false;const c=document.getElementById('c');
  function mais(){{ if(l>={lotes}||esp) return; esp=true; setTimeout(()=>{{ for(let k=0;k<3;k++){{const i=document.createElement('img');i.src='/f'+(n++)+'.png';i.style.cssText='display:block;width:400px';c.append(i);}} l++; esp=false; }},{atraso_ms}); }}
  new IntersectionObserver(es=>{{ if(es[0].isIntersecting) mais(); }},{{rootMargin:'300px'}}).observe(document.getElementById('s')); mais();</script></body>"""


def pagina_canvas_fixo(n=8):
    """<canvas> permanente na página (como o do Comix): desliga só o ATALHO; a descida normal tem que terminar e capturar tudo."""
    return "<body style='margin:0'><canvas width=400 height=300 style='display:block'></canvas>" + "".join(f'<img src="/c{k}.png" style="display:block;width:400px">' for k in range(n)) + "<footer style='height:200px'>Próximo capítulo</footer></body>"


def pagina_anexa_sem_sinal(atraso_ms=11000):
    """LIMITE CONHECIDO: sem buracos e sem sinal de fim; o 1º lote é imediato e o 2º demora 11 s, mais que a janela de silêncio (8 s)."""
    return f"""<body style='margin:0'><div id=c></div><div id=s style='height:10px'></div><script>
  let n=0,l=0,esp=false;const c=document.getElementById('c');
  function mais(){{ if(l>=2||esp) return; esp=true; setTimeout(()=>{{ for(let k=0;k<3;k++){{const i=document.createElement('img');i.src='/z'+(n++)+'.png';i.style.cssText='display:block;width:400px';c.append(i);}} l++; esp=false; }}, l===0 ? 0 : {atraso_ms}); }}
  new IntersectionObserver(es=>{{ if(es[0].isIntersecting) mais(); }},{{rootMargin:'300px'}}).observe(document.getElementById('s')); mais();</script></body>"""


PAGINAS = {}
ATRASO_IMG = {"/l": 2.5}      # prefixos de imagem com atraso do servidor (s)
PEDIDOS = []


class H(BaseHTTPRequestHandler):
    def do_GET(self):
        PEDIDOS.append(self.path)
        if self.path.endswith(".png"):
            for pref, s in ATRASO_IMG.items():
                if self.path.startswith(pref): time.sleep(s)
            corpo, tipo = PNG, "image/png"
        else:
            corpo, tipo = PAGINAS[self.path].encode(), "text/html; charset=utf-8"
        self.send_response(200); self.send_header("Content-Type", tipo); self.send_header("Content-Length", str(len(corpo))); self.end_headers(); self.wfile.write(corpo)
    def log_message(self, *a): pass


srv = ThreadingHTTPServer(("127.0.0.1", 0), H); porta = srv.server_address[1]; threading.Thread(target=srv.serve_forever, daemon=True).start()


class Cap:
    def checar(self): pass


class Rede(dict):
    def __init__(self): super().__init__(em_voo=set())


res = []
def ok(nome, cond, extra=""): res.append(cond); print("OK    " if cond else "FALHOU", nome, extra, flush=True)


def descer(pg, caminho, parado_s=20, rapido=True):
    """Roda a descida de verdade; `_ingerir` só registra o que a página mostrou (e quantas vezes cada URL foi oferecida)."""
    s = SessaoManual(); vistas = {}; logs = []
    def ingerir(self, cap, pagina, ctx, resp, itens, c):
        for it in itens:
            u = str(it["url"]).split("#")[0]
            if u in c["tentadas"]: continue
            c["tentadas"].add(u); vistas[u] = vistas.get(u, 0) + 1; c["novas"] += 1
        return True
    c = {"novas": 0, "duplicadas": 0, "falhas": 0, "outros": 0, "prints": 0, "tentadas": set(), "falhou": set(), "sinais_fixos": set(), "travas": {}}
    pg.goto(f"http://127.0.0.1:{porta}{caminho}"); pg.wait_for_timeout(600)
    t = time.monotonic()
    with mock.patch.object(SessaoManual, "_ingerir", ingerir), mock.patch.object(SessaoManual, "_registrar", lambda self, m: logs.append(m)):
        chegou, _ = s._descer(Cap(), pg, None, None, Rede(), c, True, parado_s, True, 0.9 if rapido else 0.6, rapido)
    carregadas = pg.evaluate("[...document.images].filter(i => i.complete && i.naturalWidth > 0).length")
    total = pg.evaluate("document.images.length")
    return {"chegou": chegou, "vistas": vistas, "logs": logs, "carregadas": carregadas, "total": total, "seg": time.monotonic() - t}


EXTRA = len(sys.argv) > 1 and sys.argv[1] == "extra"
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 420, "height": 800})
    if not EXTRA:
        casos = [
            ("placeholder 4 s", "/placeholder4", pagina_placeholder(10, 4000), 10),
            ("placeholder 12 s", "/placeholder12", pagina_placeholder(6, 12000), 6),
            ("anexa 3,5 s por lote", "/anexa", pagina_anexa(4, 3500), 12),
            ("lazy com servidor lento", "/lazy", pagina_lazy_lento(8), 8),
            ("tudo (parada antecipada)", "/tudo", pagina_tudo(12), 12),
        ]
        for nome, caminho, html, esperadas in casos:
            PAGINAS[caminho] = html
            r = descer(pg, caminho)
            cond = len(r["vistas"]) == esperadas and r["carregadas"] == esperadas
            ok(f"[{nome}] captura as {esperadas} imagens", cond, f"vistas={len(r['vistas'])} carregadas={r['carregadas']}/{r['total']} chegou={r['chegou']} em {r['seg']:.0f}s")
            if not cond:
                print("      últimos logs:", r["logs"][-3:])
            if caminho == "/tudo":
                ok(f"[{nome}] ainda para antes de percorrer tudo", any("parei de descer" in l for l in r["logs"]), f"{r['seg']:.0f}s")
        PAGINAS["/dup"] = pagina_duplicadas()
        r = descer(pg, "/dup")
        ok("[duplicadas] cada URL oferecida uma vez só (3 URLs, 9 <img>)", len(r["vistas"]) == 3 and all(v == 1 for v in r["vistas"].values()), str(r["vistas"]))
    else:
        PAGINAS["/nunca"] = pagina_placeholder_nunca()
        r = descer(pg, "/nunca", parado_s=6)
        ok("[site que nunca carrega] termina sem travar e NÃO diz que chegou ao fim", (not r["chegou"]) and r["seg"] < 60 and any("Não consegui confirmar" in l for l in r["logs"]), f"chegou={r['chegou']} em {r['seg']:.0f}s")
        PAGINAS["/barra"] = pagina_barra_fixa()
        r = descer(pg, "/barra")
        ok("[barra fixa 'Próximo' não vale como sinal de fim] captura as 9 imagens (6 s entre lotes)", len(r["vistas"]) == 9 and r["carregadas"] == 9, f"vistas={len(r['vistas'])} em {r['seg']:.0f}s")
        PAGINAS["/p4"] = pagina_placeholder(10, 4000)
        r = descer(pg, "/p4", rapido=False)
        ok("[modo B cuidadoso, placeholder 4 s] captura as 10", len(r["vistas"]) == 10 and r["carregadas"] == 10, f"vistas={len(r['vistas'])} em {r['seg']:.0f}s")
        PAGINAS["/cv"] = pagina_canvas_fixo()
        r = descer(pg, "/cv")
        ok("[canvas permanente] captura as 8 e termina", len(r["vistas"]) == 8 and r["chegou"], f"vistas={len(r['vistas'])} chegou={r['chegou']} em {r['seg']:.0f}s")
        PAGINAS["/lim"] = pagina_anexa_sem_sinal()
        r = descer(pg, "/lim")
        print("INFO  [limite conhecido: sem buracos, sem sinal de fim, 11 s entre lotes] vistas=%d de 6, em %.0fs (esperado: pode perder o 2º lote)" % (len(r["vistas"]), r["seg"]), flush=True)
    b.close()
print("RESUMO", sum(res), "/", len(res))
os._exit(0 if all(res) else 1)
