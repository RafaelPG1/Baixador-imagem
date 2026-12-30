import threading,tempfile,sys,json,time,os
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo
from baixador.tests.test_web_ia_lotes import criar
from baixador.servidor.notebook import criar_servidor
from baixador.traducao import executor, config
from playwright.sync_api import sync_playwright
d=Path(tempfile.mkdtemp()); raiz=d/"lib"
for n in range(1,7): criar(raiz,"Obra A",n,f"aaaaaaa{n}",preparado=False)
for n in (1,2,3): criar(raiz,"Obra B",n,f"bbbbbbb{n}",preparado=False)
for a,n in ((historico,"h.json"),(lidos,"l.json"),(busca,"b.db")): mock.patch.object(a,"ARQUIVO",d/n).start()
mock.patch.object(config,"ARQUIVO",d/"traducao.json").start()
acervo.esquecer_versao()
s=criar_servidor("tok",0,raiz=raiz); n=s.server_address[1]; threading.Thread(target=s.serve_forever,daemon=True).start()
tar=s.traducao; tar.usar_arquivo_fila(d/"fila.json",raiz)
for p in (mock.patch.object(executor,"disponibilidade",return_value={"pronto":True}),mock.patch.object(executor,"ambiente_do_node",return_value={}),
          mock.patch.object(tar,"_capitulo",side_effect=lambda i,p,e:(time.sleep(30),("pronto",{}))[1])): p.start()
res=[]
def ok(nome,c,extra=""): res.append(c); print("OK  " if c else "FALHOU",nome,extra)
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={'width':1100,'height':900}).new_page(); erros=[]; corpos=[]
    pg.on("pageerror",lambda e:erros.append(str(e)))
    pg.on("request",lambda r: corpos.append(r.post_data) if "/api/traduzir" in r.url else None)
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    pg.click('#bib-tr-btn'); pg.wait_for_timeout(500)
    ok("4 cartões de motor", pg.locator(".trad-motor").count()==4)
    ok("motor aberto fora da obra", pg.locator('#bib-motor').is_visible())
    ok("fora da obra: Toda a biblioteca", pg.locator('#trad-todas').is_visible())
    ok("sem limite: resume tudo", "9 de 9" in pg.locator('#trad-resumo').inner_text(), pg.locator('#trad-resumo').inner_text())
    pg.click('#trad-atalhos button[data-v="5"]')
    ok("atalho 5 vira número", pg.input_value('#bib-limite')=="5" and "5 de 9" in pg.locator('#trad-resumo').inner_text())
    ok("botão diz 5", pg.locator('#trad-pendentes').inner_text()=="Traduzir 5 capítulos", pg.locator('#trad-pendentes').inner_text())
    pg.click('#bib-limite-mais'); ok("+ soma 1", pg.input_value('#bib-limite')=="6")
    pg.click('#bib-limite-menos'); pg.click('#bib-limite-menos'); ok("− subtrai", pg.input_value('#bib-limite')=="4")
    pg.fill('#bib-limite','3'); ok("digitar atualiza resumo", "3 de 9" in pg.locator('#trad-resumo').inner_text())
    pg.click('#trad-atalhos button[data-v=""]'); ok("Todos limpa", pg.input_value('#bib-limite')=="" and pg.evaluate("localStorage.getItem('bib-limite')")is None)
    pg.locator('.trad-motor', has_text='IA na web').click(); pg.wait_for_timeout(1500)
    ok("motor web: botão diz Preparar", pg.locator('#trad-pendentes').inner_text().startswith("Preparar 9"), pg.locator('#trad-pendentes').inner_text())
    ok("motor persistido", config.ler()["motor"]=="web")
    pg.locator('.trad-motor', has_text='TranslateGemma').click(); pg.wait_for_timeout(1000)
    pg.keyboard.press("Escape")
    pg.evaluate("abrirObra('Obra A')"); pg.wait_for_timeout(500); pg.click('#bib-tr-btn')
    ok("na obra sem Toda a biblioteca", pg.locator('#trad-todas').is_hidden())
    ok("na obra o motor vem recolhido", pg.locator('#bib-motor').is_hidden() and pg.locator('#trad-motor-nome').inner_text()=="TranslateGemma")
    ok("escopo obra: 6 de 6", "6 de 6" in pg.locator('#trad-resumo').inner_text(), pg.locator('#trad-resumo').inner_text())
    pg.fill('#bib-limite','2')
    t=pg.locator('#trad-resumo').inner_text(); ok("faixa 1 até 2", "Cap. 1 até Cap. 2" in t and "sobram 4" in t, t)
    pg.screenshot(path="/tmp/claude-0/painel.png")
    pg.click('#trad-pendentes'); pg.wait_for_timeout(1500)
    c=json.loads(corpos[-1]) if corpos else {}
    ok("request: limite 2 + obra", c.get("limite")==2 and c.get("obra")=="Obra A", str(c))
    ok("painel fecha ao iniciar", pg.locator('#bib-tr-painel').is_hidden())
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(1 for x in res if x),"/",len(res)); os._exit(0 if all(res) else 1)
