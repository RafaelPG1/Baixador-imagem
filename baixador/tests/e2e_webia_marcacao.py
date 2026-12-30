import threading,tempfile,sys
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo
from baixador.tests.test_web_ia_lotes import criar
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
def marc(pg): return {pg.locator('dialog .webia-cap').nth(i).inner_text().split("\n")[0].strip(): pg.locator('dialog .webia-cap').nth(i).locator('input').is_checked() for i in range(pg.locator('dialog .webia-cap').count())}
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context().new_page(); erros=[]; pg.on("pageerror",lambda e:erros.append(str(e)))
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    pg.evaluate("WebIA.abrir(bib.obras[0])"); pg.wait_for_timeout(1500)
    m=marc(pg); print(m)
    ok("já preparados (1,2) vêm marcados; 3,4 não", sum(m.values())==2, str(m))
    ok("não preparados (3,4) não aparecem", len(m)==2, str(m))
    criar(raiz,"Obra A",3,"aaaaaaa3",preparado=True); acervo.esquecer_versao()   # o 3 termina de ser preparado com a janela aberta
    pg.wait_for_timeout(6000); m2=marc(pg); print(m2)
    estados=[pg.locator('dialog .webia-cap').nth(i).inner_text().replace("\n"," ") for i in range(pg.locator('dialog .webia-cap').count())]
    ok("3 ficou preparado", any("3" in e and "preparado" in e and "não preparados" not in e for e in estados), str(estados))
    ok("3 NÃO foi marcado sozinho", sum(m2.values())==2, str(m2))
    ok("1 e 2 continuam marcados", sum(m2.values())==2)
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(1 for x in res if x),"/",len(res)); import os; os._exit(0 if all(res) else 1)
