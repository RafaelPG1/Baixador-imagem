from base import *
import shutil
from baixador.biblioteca import acervo, obra as dados_obra
for n in (1, 2, 3): cap("Obra X", n, 'ok')
for n in (1, 2): cap("Obra Sumida", n, 'ok')
for n in (1, 2): cap("Obra Acabou", n, 'ok')
dados_obra.gravar(raiz/"Obra Acabou", "Obra Acabou", "https://site.com/title/obra-acabou/")
with sync_playwright() as p:
    b, ctx = novo_contexto(p); pg = ctx.new_page(); erros = []; nativos = []
    pg.on("pageerror", lambda e: erros.append(str(e))); pg.on("dialog", lambda dl: (nativos.append(dl.message), dl.dismiss()))
    mod = lambda: pg.locator("dialog.dlg[open]")
    corpo = lambda: pg.locator("body").inner_text()
    def baixar(obra, n):
        pg.evaluate(f"location.hash = '#/online/{obra.replace(' ', '%20')}'"); aguardar(pg, f"Baixar traduzidos ({n})")
        pg.get_by_text(f"Baixar traduzidos ({n})").click(); pg.get_by_role("button", name=re.compile("Baixar para ler offline")).click(); aguardar(pg, "Concluído", 40000)
        pg.get_by_role("button", name="Fechar", exact=True).first.click()
    def locais(): return pg.evaluate("new Promise(r => { const q = indexedDB.open('baixador-leitor'); q.onsuccess = () => { const g = q.result.transaction('caps').objectStore('caps').getAllKeys(); g.onsuccess = () => r(g.result.sort()); }; })")
    pg.goto("https://app.test/index.html#/online"); aguardar(pg, "Obra X")
    baixar("Obra X", 3); baixar("Obra Sumida", 2); baixar("Obra Acabou", 2)
    pg.evaluate("location.hash = '#/baixadas'"); pg.wait_for_timeout(1500)
    ok("tudo igual ao notebook: sem aviso", "não está mais no notebook" not in corpo() and "não estão mais no notebook" not in corpo())
    # notebook: apaga os capítulos 2 e 3 da Obra X, todos da Obra Acabou (fica só o obra.json) e a Obra Sumida inteira
    for pasta in ("Obra X/Capitulo 2", "Obra X/Capitulo 3", "Obra Acabou/Capitulo 1", "Obra Acabou/Capitulo 2"): shutil.rmtree(raiz/pasta)
    shutil.rmtree(raiz/"Obra Sumida"); acervo.esquecer_versao()
    pg.evaluate("sessionStorage.clear(); location.hash = '#/ajustes'"); pg.wait_for_timeout(300); pg.evaluate("location.hash = '#/baixadas'"); pg.wait_for_timeout(1800)
    ok("aviso: 4 capítulos extras (Obra X 2+3, Obra Acabou 2); Obra Sumida (não listada) é ignorada", "4 capítulos baixados no celular não estão mais no notebook" in corpo(), corpo()[:200])
    pg.get_by_role("button", name="Manter por enquanto").click(); pg.wait_for_timeout(300)
    ok("manter some o aviso e não apaga nada", "não estão mais no notebook" not in corpo() and len(locais()) == 7, str(len(locais())))
    pg.evaluate("location.hash = '#/ajustes'"); pg.wait_for_timeout(300); pg.evaluate("location.hash = '#/baixadas'"); pg.wait_for_timeout(1500)
    ok("manter vale enquanto o app está aberto", "não estão mais no notebook" not in corpo())
    pg.evaluate("sessionStorage.clear(); location.hash = '#/ajustes'"); pg.wait_for_timeout(300); pg.evaluate("location.hash = '#/baixadas'"); pg.wait_for_timeout(1800)
    pg.get_by_role("button", name="Apagar do celular").click(); pg.wait_for_timeout(400)
    t = mod().inner_text(); ok("pede confirmação e lista os capítulos", mod().count() == 1 and "Obra X" in t and "Apagar 4 capítulos" in t, t[:160])
    mod().get_by_role("button", name="Cancelar").click(); pg.wait_for_timeout(300)
    ok("cancelar não apaga", len(locais()) == 7)
    pg.get_by_role("button", name="Apagar do celular").click(); pg.wait_for_timeout(300); mod().get_by_role("button", name="Apagar", exact=True).click(); pg.wait_for_timeout(1500)
    l = locais(); ok("apagou só os 4 extras; ficam Obra X 1 e as 2 da Obra Sumida", len(l) == 3 and any("Obra X" in k and "1" in k for k in l) and sum("Obra Sumida" in k for k in l) == 2, str(l))
    ok("Obra Acabou saiu da lista de baixadas (ficou sem capítulos)", "Obra Acabou" not in corpo() and "Obra X" in corpo() and "Obra Sumida" in corpo())
    # sem rede: nenhum aviso nem erro
    estado["sem_rede"] = True; pg.evaluate("sessionStorage.clear(); location.hash = '#/ajustes'"); pg.wait_for_timeout(300); pg.evaluate("location.hash = '#/baixadas'"); pg.wait_for_timeout(1500)
    ok("sem rede: sem aviso e a tela funciona", "Obra X" in corpo() and "notebook" not in corpo().split("Leitura sem internet.")[0])
    ok("sem alert nativo e sem erros de JS", not nativos and not erros, str((nativos, erros))); b.close()
fim()
