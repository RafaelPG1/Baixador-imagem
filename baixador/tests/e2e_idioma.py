import threading,tempfile,sys,os
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo
from baixador.tests.test_web_ia_lotes import criar
from baixador.servidor.notebook import criar_servidor
from baixador.traducao import idioma
from playwright.sync_api import sync_playwright
d=Path(tempfile.mkdtemp()); raiz=d/"lib"
criar(raiz,"Obra B",1,"bbbbbbb1",preparado=False); criar(raiz,"Obra A",1,"aaaaaaa1",n=3)
for a,n in ((historico,"h.json"),(lidos,"l.json"),(busca,"b.db")): mock.patch.object(a,"ARQUIVO",d/n).start()
acervo.esquecer_versao()
s=criar_servidor("tok",0,raiz=raiz); n=s.server_address[1]; threading.Thread(target=s.serve_forever,daemon=True).start()
res=[]
def ok(nome,c,extra=""): res.append(c); print("OK  " if c else "FALHOU",nome,extra)
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={'width':1000,'height':800}).new_page(); erros=[]; pg.on("pageerror",lambda e:erros.append(str(e)))
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    pg.evaluate("abrirObra('Obra B')"); pg.wait_for_timeout(800)
    pg.click('[aria-controls="bib-obra-mais"]'); pg.wait_for_timeout(300)
    ok("item no menu Mais ações", pg.get_by_text("Idioma original…").count()>=1)
    pg.locator("#bib-obra-mais").get_by_text("Idioma original…").click(); pg.wait_for_timeout(800)
    ok("3 opções, inglês marcado", pg.locator('dialog[open] input[name="idioma-obra"]').count()==3 and pg.locator('dialog[open] input[value="en"]').is_checked())
    pg.locator('dialog[open] label', has_text='Japonês').click(); pg.wait_for_timeout(800)
    ok("japonês salvo no disco", idioma.ler(raiz,"Obra B")=="ja")
    pg.screenshot(path="/tmp/claude-0/idioma.png")
    pg.locator('dialog[open] label', has_text='padrão').click(); pg.wait_for_timeout(800)
    ok("volta ao padrão remove o arquivo", not (raiz/"Obra B"/"idioma.json").exists())
    pg.keyboard.press("Escape")
    pg.evaluate("IdiomaObra.abrir(bib.obras.find(o=>o.nome==='Obra A'))"); pg.wait_for_timeout(800)
    pg.locator('dialog[open] label', has_text='Coreano').click(); pg.wait_for_timeout(800)
    ok("obra com preparo pendente: recusa e mostra o motivo", "em preparação" in pg.locator('dialog[open]').inner_text() and idioma.ler(raiz,"Obra A")=="en")
    ok("inglês continua marcado após a recusa", pg.locator('dialog[open] input[value="en"]').is_checked())
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(1 for x in res if x),"/",len(res)); os._exit(0 if all(res) else 1)
