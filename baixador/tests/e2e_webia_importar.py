import threading,tempfile,sys
sys.path.insert(0,str(__import__('pathlib').Path(__file__).resolve().parents[2]))
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo
from baixador.tests.test_web_ia_lotes import criar, linhas
from baixador.servidor.notebook import criar_servidor
from playwright.sync_api import sync_playwright
d=Path(tempfile.mkdtemp()); raiz=d/"lib"
for n in (1,2): criar(raiz,"Obra A",n,f"aaaaaaa{n}",preparado=True)
for n in (3,4): criar(raiz,"Obra A",n,f"aaaaaaa{n}",preparado=False)
for a,n in ((historico,"h.json"),(lidos,"l.json"),(busca,"b.db")): mock.patch.object(a,"ARQUIVO",d/n).start()
acervo.esquecer_versao()
s=criar_servidor("tok",0,raiz=raiz); n=s.server_address[1]; threading.Thread(target=s.serve_forever,daemon=True).start()
res=[]
def ok(nome,c,extra=""): res.append(c); print("OK  " if c else "FALHOU",nome,extra)
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context().new_page(); erros=[]; pg.on("pageerror",lambda e:erros.append(str(e)))
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    pg.evaluate("WebIA.abrir(bib.obras[0], new Set(), 1)"); pg.wait_for_timeout(1000)
    area=pg.locator('dialog textarea[aria-label="Texto traduzido"]')
    imp=pg.locator('dialog button', has_text="Importar").last
    ver=pg.locator('dialog button', has_text="Verificar (não grava)").first
    rel=pg.locator('dialog .webia-relatorio')
    gravado=lambda: list(raiz.rglob("importadas*"))
    area.fill(linhas("aaaaaaa1",1,range(1,19))); ver.click(); pg.wait_for_timeout(800)
    pend=pg.locator('dialog textarea[aria-label="Textos pendentes"]').input_value()
    ok("mostra só o que falta, texto exato", pend=="[aaaaaaa1:p019-b1] Hello 1-19\n[aaaaaaa1:p020-b1] Hello 1-20", repr(pend))
    ok("sem aviso de iguais ao original", "igua" not in rel.inner_text().lower(), rel.inner_text())
    ok("Importar bloqueado", imp.is_disabled()); ok("nada gravado", not gravado(), str(gravado()))
    area.fill(area.input_value()+"\n"+linhas("aaaaaaa1",1,[19,20])); ok("colar libera o botão", imp.is_enabled())
    ver.click(); pg.wait_for_timeout(800)
    ok("aprovado: uma linha só", rel.inner_text().strip()=="Tudo certo. Pode importar.", rel.inner_text())
    imp.click(); pg.wait_for_timeout(1500)
    ok("importa", rel.inner_text().strip()=="Importado." and area.input_value()=="", rel.inner_text())
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(1 for x in res if x),"/",len(res)); import os; os._exit(0 if all(res) else 1)
