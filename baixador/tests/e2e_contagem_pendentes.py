import threading,tempfile,sys
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo
from baixador.tests.test_web_ia_lotes import criar
from baixador.servidor.notebook import criar_servidor
from baixador.traducao import config
from playwright.sync_api import sync_playwright
d=Path(tempfile.mkdtemp()); raiz=d/"lib"
for n in (1,2,3): criar(raiz,"Obra A",n,f"aaaaaaa{n}",preparado=True)    # textos preparados, ainda sem tradução
for n in (4,5,6,7): criar(raiz,"Obra A",n,f"aaaaaaa{n}",preparado=False)
for a,n in ((historico,"h.json"),(lidos,"l.json"),(busca,"b.db")): mock.patch.object(a,"ARQUIVO",d/n).start()
mock.patch.object(config,"ARQUIVO",d/"traducao.json").start()
acervo.esquecer_versao()
s=criar_servidor("tok",0,raiz=raiz); n=s.server_address[1]; threading.Thread(target=s.serve_forever,daemon=True).start()
res=[]
def ok(nome,c,extra=""): res.append(c); print("OK  " if c else "FALHOU",nome,extra)
bt=lambda pg: pg.locator('.obra-hero-acoes button', has_text='Traduzir').first.inner_text().replace("\n"," ")
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context().new_page(); erros=[]; pg.on("pageerror",lambda e:erros.append(str(e)))
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    pg.evaluate("Motor.escolher('web')"); pg.wait_for_timeout(1000)
    pg.evaluate("abrirObra('Obra A')"); pg.wait_for_timeout(4500)
    ok("motor web: botão conta só os 4 sem preparo", bt(pg)=="Traduzir 4 pendentes", bt(pg))
    linhas=pg.locator('.bib-lista li').all_inner_texts()
    ok("3 capítulos aparecem como preparados", sum("Textos preparados" in t for t in linhas)==3, str(linhas))
    pg.click('#bib-tr-btn'); ok("painel também diz 4", "4 de 4" in pg.locator('#trad-resumo').inner_text(), pg.locator('#trad-resumo').inner_text())
    pg.keyboard.press("Escape")
    pg.evaluate("Motor.escolher('local')"); pg.wait_for_timeout(4500)
    ok("motor local: preparados voltam a contar (7)", bt(pg)=="Traduzir 7 pendentes", bt(pg))
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(1 for x in res if x),"/",len(res)); import os; os._exit(0 if all(res) else 1)
