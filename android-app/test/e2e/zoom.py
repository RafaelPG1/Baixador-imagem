from base import *
cap("Obra Z", 1, 'ok')
REL = "Obra Z/Capitulo 1"
JS = """([tipo, pts]) => { const el = document.getElementById('paginas');
  const mk = p => new Touch({identifier: p[2], target: el, clientX: p[0], clientY: p[1]});
  const l = pts.map(mk);
  el.dispatchEvent(new TouchEvent(tipo, {bubbles: true, cancelable: true, touches: tipo === 'touchend' ? [] : l, targetTouches: l, changedTouches: l})); }"""
def toque(pg, tipo, pts): pg.evaluate(JS, [tipo, pts])
def pinca(pg, d0, d1, cx=210, cy=450, passos=8):
    toque(pg, "touchstart", [[cx - d0/2, cy, 1], [cx + d0/2, cy, 2]])
    for i in range(1, passos + 1):
        d = d0 + (d1 - d0) * i / passos; toque(pg, "touchmove", [[cx - d/2, cy, 1], [cx + d/2, cy, 2]])
    toque(pg, "touchend", [[cx - d1/2, cy, 1], [cx + d1/2, cy, 2]])
def larg(pg): return pg.evaluate("document.getElementById('paginas').getBoundingClientRect().width")
with sync_playwright() as p:
    b, ctx = novo_contexto(p); pg = ctx.new_page(); erros = []; pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto("https://app.test/index.html#/online/Obra%20Z"); aguardar(pg, "Baixar traduzidos (1)")
    pg.get_by_text("Baixar traduzidos (1)").click(); pg.get_by_role("button", name=re.compile("Baixar para ler offline")).click(); aguardar(pg, "Concluído")
    pg.goto("https://app.test/leitor.html?c=" + REL.replace(" ", "%20").replace("/", "%2F")); pg.wait_for_timeout(2500)
    w0 = larg(pg); ok("começa no tamanho padrão", abs(w0 - 420) < 2, str(w0))
    pg.evaluate("window.scrollTo(0, 300)"); pg.wait_for_timeout(200)
    pinca(pg, 100, 250)  # abrir os dedos 2,5x
    w1 = larg(pg); ok("abrir os dedos aumenta (~2,5x)", 2.3 < w1 / w0 < 2.7, str(w1 / w0))
    ok("aparece rolagem para os lados", pg.evaluate("document.documentElement.scrollWidth") > 420 + 100)
    # ponto sob os dedos (210, 450): conteúdo y = 300+450 = 750 antes; depois ~ 750*2,5
    sy = pg.evaluate("window.scrollY"); ok("foco mantido sob os dedos", abs((sy + 450) - 750 * w1 / w0) < 15, str(sy))
    pg.evaluate("window.scrollTo(200, window.scrollY)"); pg.wait_for_timeout(100); ok("arrasta para os lados com zoom", pg.evaluate("window.scrollX") > 100)
    pinca(pg, 300, 120)  # fechar os dedos
    w2 = larg(pg); ok("fechar os dedos diminui", w2 < w1 * 0.6, str(w2))
    pinca(pg, 300, 10)   # fechar até o fim
    ok("fechar até o fim volta ao padrão exato", abs(larg(pg) - 420) < 1 and pg.evaluate("document.documentElement.scrollWidth") <= 420, str(larg(pg)))
    pinca(pg, 100, 900)  # excesso
    ok("limite de 4x", larg(pg) / w0 <= 4.01, str(larg(pg) / w0))
    pg.set_viewport_size({"width": 800, "height": 420}); pg.wait_for_timeout(400)
    ok("girar a tela volta ao padrão", larg(pg) <= 800 + 1, str(larg(pg)))
    ok("sem erros de JS", not erros, str(erros)); b.close()
fim()
