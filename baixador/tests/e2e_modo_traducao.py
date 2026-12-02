import threading,tempfile,sys,os
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca
from baixador.traducao import config
from baixador.servidor.notebook import criar_servidor
from playwright.sync_api import sync_playwright
d=Path(tempfile.mkdtemp()); raiz=d/"lib"; raiz.mkdir()
for a,n in ((historico,"h.json"),(lidos,"l.json"),(busca,"b.db")): mock.patch.object(a,"ARQUIVO",d/n).start()
mock.patch.object(config,"ARQUIVO",d/"traducao.json").start()
s=criar_servidor("tok",0,raiz=raiz); n=s.server_address[1]; threading.Thread(target=s.serve_forever,daemon=True).start()
res=[]
def ok(nome,c,extra=""): res.append(c); print("OK  " if c else "FALHOU",nome,extra)
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={'width':1100,'height':900}).new_page(); erros=[]; pg.on("pageerror",lambda e:erros.append(str(e)))
    pg.goto(f"http://127.0.0.1:{n}/?t=tok"); pg.wait_for_timeout(1500); pg.click("#aba-traducoes"); pg.click("#tr-motor summary"); pg.wait_for_timeout(800)
    sel=pg.locator("#tr-modo")
    ok("seletor de modo aparece com o motor local", sel.is_visible())
    ok("padrão é normal e há 2 opções", sel.input_value()=="normal" and sel.locator("option").count()==2, sel.inner_text())
    sel.select_option("velocidade"); pg.wait_for_timeout(600)
    ok("trocar grava no servidor", config.ler()["modo"]=="velocidade", str(config.ler()))
    ok("resumo mostra o modo", "modo velocidade" in pg.locator("#tr-uso").inner_text(), pg.locator("#tr-uso").inner_text())
    pg.reload(); pg.wait_for_timeout(1500); pg.click("#aba-traducoes"); pg.click("#tr-motor summary"); pg.wait_for_timeout(800); ok("continua após recarregar", pg.locator("#tr-modo").input_value()=="velocidade")
    pg.locator("#tr-modo").select_option("normal"); pg.wait_for_timeout(500); ok("volta ao normal", config.ler()["modo"]=="normal")
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(res),"/",len(res)); os._exit(0 if all(res) else 1)
