"""Excluir lidos usa o reconhecimento automático: 90%, ou 60% com leitura posterior."""
from base import *
for n in range(1, 7): cap("Obra L", n, 'ok')
with sync_playwright() as p:
    b, ctx = novo_contexto(p); pg = ctx.new_page(); erros = []
    pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto("https://app.test/index.html#/online"); aguardar(pg, "Obra L")
    pg.evaluate("location.hash = '#/online/Obra%20L'"); aguardar(pg, "Baixar traduzidos (6)")
    pg.get_by_text("Baixar traduzidos (6)").click(); pg.get_by_role("button", name=re.compile("Baixar para ler offline")).click(); aguardar(pg, "Concluído", 40000)
    # cap1 60% (há posterior lido), cap2 50%, cap3 92%, cap4 70% (só o 6, aberto sem ler, vem depois de 5), cap5 70% sem leitura posterior
    pg.evaluate("""() => { const pos = (f) => ({ p: 1, n: 1, f, t: 10 });
      localStorage.setItem('baixador.hist', JSON.stringify({ posicoes: { 'Obra L/Capitulo 1': pos(0.6), 'Obra L/Capitulo 2': pos(0.5), 'Obra L/Capitulo 3': pos(0.92),
        'Obra L/Capitulo 5': pos(0.7), 'Obra L/Capitulo 6': pos(0.05) }, lidos: {} })); }""")
    pg.evaluate("location.hash = '#/obra/Obra%20L'"); aguardar(pg, "Excluir lidos (2)")
    ok("reconhece 60% com posterior e 92%", True)
    marcas = pg.evaluate("JSON.parse(localStorage.getItem('baixador.hist')).lidos")
    ok("marca registrada no histórico", sorted(marcas) == ['Obra L/Capitulo 1', 'Obra L/Capitulo 3'], str(sorted(marcas)))
    pg.get_by_role("button", name="Excluir lidos (2)").click(); pg.locator("dialog.dlg[open]").get_by_role("button", name="Excluir").click(); pg.wait_for_timeout(1500)
    ids = [c.split('|')[0][-1] for c in caps_locais(pg)]
    ok("apaga só os reconhecidos", ids == ['2', '4', '5', '6'], str(ids))
    h = pg.evaluate("JSON.parse(localStorage.getItem('baixador.hist'))")
    ok("histórico e progresso preservados", len(h['posicoes']) == 5 and len(h['lidos']) >= 2)
    erros = [e for e in erros if "registerPlugin" not in e]   # o Capacitor falso não tem registerPlugin
    ok("sem erros de JS", not erros, str(erros)); b.close()
fim()
