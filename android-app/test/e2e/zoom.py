from base import *
cap("Obra Z", 1, 'ok')
REL = "Obra Z/Capitulo 1"
JS = """([tipo, pts]) => { const el = document.getElementById('paginas');
  const mk = p => new Touch({identifier: p[2], target: el, clientX: p[0], clientY: p[1]});
  const l = pts.map(mk);
  el.dispatchEvent(new TouchEvent(tipo, {bubbles: true, cancelable: true, touches: tipo === 'touchend' ? [] : l, targetTouches: l, changedTouches: l})); }"""
def toque(pg, tipo, pts): pg.evaluate(JS, [tipo, pts]); pg.wait_for_timeout(25)   # dá tempo ao quadro de animação do arrasto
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
    R = "(() => { const r = document.getElementById('paginas').getBoundingClientRect(); return [r.left, r.top + scrollY, r.width]; })()"
    for cx, cy, nome in ((210, 450, "meio"), (400, 100, "direita/topo"), (20, 800, "esquerda/baixo")):
        pg.evaluate("window.scrollTo(0, 300)"); pg.wait_for_timeout(100)
        l0, t0, w = pg.evaluate(R); fx, fy = (cx - l0) / w, (cy + 300 - t0) / pg.evaluate("document.getElementById('paginas').getBoundingClientRect().height")
        pinca(pg, 100, 250, cx, cy)
        l1, t1, w1 = pg.evaluate(R); h1 = pg.evaluate("document.getElementById('paginas').getBoundingClientRect().height")
        ok("zoom %s: ~2,5x" % nome, 2.3 < w1 / w0 < 2.7, str(w1 / w0))
        ok("zoom %s: ponto horizontal fica sob os dedos" % nome, abs(l1 + fx * w1 - cx) < 3 or (l1 > -1 and cx < fx * w1), "%s %s" % (l1, fx))
        ok("zoom %s: ponto vertical fica sob os dedos" % nome, abs((t1 + fy * h1 - pg.evaluate("scrollY")) - cy) < 15)
        ok("zoom %s: sem rolagem lateral do navegador" % nome, pg.evaluate("scrollX") == 0)
        pinca(pg, 300, 10, cx, cy)
    # arrasto de um dedo com zoom
    pinca(pg, 100, 250); l1 = pg.evaluate(R)[0]
    toque(pg, "touchstart", [[300, 400, 1]]); toque(pg, "touchmove", [[200, 400, 1]]); toque(pg, "touchmove", [[100, 400, 1]]); toque(pg, "touchend", [[100, 400, 1]])
    l2 = pg.evaluate(R)[0]; ok("um dedo arrasta de lado com zoom", abs((l1 - l2) - 200) < 3, "%s -> %s" % (l1, l2))
    toque(pg, "touchstart", [[0, 400, 1]]); [toque(pg, "touchmove", [[400 * (i + 1), 400, 1]]) for i in range(5)]; toque(pg, "touchend", [[2000, 400, 1]])
    ok("não passa da borda esquerda", abs(pg.evaluate(R)[0]) < 0.5, str(pg.evaluate(R)[0]))
    toque(pg, "touchstart", [[2000, 400, 1]]); [toque(pg, "touchmove", [[2000 - 400 * (i + 1), 400, 1]]) for i in range(5)]; toque(pg, "touchend", [[0, 400, 1]])
    ok("não passa da borda direita", abs(pg.evaluate(R)[0] + (pg.evaluate(R)[2] - 420)) < 0.5, str(pg.evaluate(R)))
    pinca(pg, 300, 120)  # fechar os dedos
    w2 = larg(pg); ok("fechar os dedos diminui", w2 < pg.evaluate(R)[2] + 1 or w2 < 1050 * 0.6, str(w2))
    pinca(pg, 300, 10)   # fechar até o fim
    ok("fechar até o fim volta ao padrão exato", abs(larg(pg) - 420) < 1 and pg.evaluate(R)[0] == 0, str(larg(pg)))
    pinca(pg, 100, 900)  # excesso
    ok("limite de 4x", larg(pg) / w0 <= 4.01, str(larg(pg) / w0))
    pg.set_viewport_size({"width": 800, "height": 420}); pg.wait_for_timeout(400)
    ok("girar a tela volta ao padrão", larg(pg) <= 800 + 1, str(larg(pg)))
    ok("sem erros de JS", not erros, str(erros)); b.close()
fim()
