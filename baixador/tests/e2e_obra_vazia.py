import threading,tempfile,sys,os
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo, obra as dados_obra
from baixador.tests.test_web_ia_lotes import criar
from baixador.servidor.notebook import criar_servidor
from playwright.sync_api import sync_playwright
d=Path(tempfile.mkdtemp()); raiz=d/"lib"
criar(raiz,"Obra Normal",1,"aaaaaaa1"); criar(raiz,"Obra Vazia",1,"bbbbbbb1")
dados_obra.gravar(raiz/"Obra Vazia","Obra Vazia","https://site.com/title/obra-vazia/")
for a,n in ((historico,"h.json"),(lidos,"l.json"),(busca,"b.db")): mock.patch.object(a,"ARQUIVO",d/n).start()
acervo.esquecer_versao()
acervo.excluir_capitulos(raiz,"Obra Vazia",[c["rel"] for o in acervo.listar_tudo(raiz)["obras"] if o["nome"]=="Obra Vazia" for c in o["capitulos"]])
s=criar_servidor("tok",0,raiz=raiz); n=s.server_address[1]; threading.Thread(target=s.serve_forever,daemon=True).start()
res=[]
def ok(nome,c,extra=""): res.append(c); print("OK  " if c else "FALHOU",nome,extra)
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={'width':1000,'height':800}).new_page(); erros=[]; pg.on("pageerror",lambda e:erros.append(str(e)))
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    txt=lambda: pg.locator("#bib-linhas").inner_text()
    ok("obra sem capítulos aparece na lista", "Obra Vazia" in txt() and "0 capítulo" in txt(), txt()[:200])
    pg.evaluate("abrirObra('Obra Vazia')"); pg.wait_for_timeout(800)
    ok("abre a página da obra vazia", "Obra Vazia" in pg.locator("body").inner_text())
    pg.click('[aria-controls="bib-obra-mais"]'); pg.wait_for_timeout(300)
    menu=pg.locator("#bib-obra-mais").inner_text(); ok("menu sem ações de capítulo", "Excluir capítulos" not in menu and "Exportar" not in menu, menu)
    pg.screenshot(path="/tmp/claude-0/obra-vazia.png")
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(1 for x in res if x),"/",len(res)); os._exit(0 if all(res) else 1)
