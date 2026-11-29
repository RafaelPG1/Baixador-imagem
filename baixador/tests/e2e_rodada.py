import threading,tempfile,sys,json,time
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo
from baixador.tests.test_web_ia_lotes import criar, linhas
from baixador.servidor.notebook import criar_servidor
from baixador.traducao import web_ia, executor
from playwright.sync_api import sync_playwright
d=Path(tempfile.mkdtemp()); raiz=d/"lib"
for n in (1,2): criar(raiz,"Obra A",n,f"aaaaaaa{n}",preparado=True)
for n in (3,4,5,6): criar(raiz,"Obra A",n,f"aaaaaaa{n}",preparado=False)
web_ia.gravar(web_ia.analisar(raiz,[linhas("aaaaaaa2",2,range(1,21))]))
for a,n in ((historico,"h.json"),(lidos,"l.json"),(busca,"b.db")): mock.patch.object(a,"ARQUIVO",d/n).start()
acervo.esquecer_versao()
s=criar_servidor("tok",0,raiz=raiz); n=s.server_address[1]; threading.Thread(target=s.serve_forever,daemon=True).start()
tar=s.traducao; tar.usar_arquivo_fila(d/"fila.json",raiz)
cham=[]
for p in (mock.patch.object(executor,"disponibilidade",return_value={"pronto":True}),mock.patch.object(executor,"ambiente_do_node",return_value={}),mock.patch.object(executor.config,"ler",return_value={"motor":"local","modelo":"m"}),
          mock.patch.object(tar,"_capitulo",side_effect=lambda i,p,e:(cham.append(p.name),time.sleep(30),("pronto",{}))[2])): p.start()
res=[]
def ok(nome,c,extra=""): res.append(c); print("OK  " if c else "FALHOU",nome,extra)
with sync_playwright() as p:
    b=p.chromium.launch(); ctx=b.new_context(viewport={'width':1100,'height':900}); pg=ctx.new_page(); erros=[]; corpos=[]
    pg.on("pageerror",lambda e:erros.append(str(e)))
    pg.on("request",lambda r: corpos.append(r.post_data) if "/api/traduzir" in r.url else None)
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1200)
    # --- IA web: importado por completo não é selecionável
    pg.evaluate("WebIA.abrir(bib.obras[0])"); pg.wait_for_timeout(1500)
    linhasui=pg.locator('dialog .webia-cap')
    print([linhasui.nth(i).inner_text().replace("\n"," | ") for i in range(linhasui.count())])
    cap2=[i for i in range(linhasui.count()) if 'Capitulo 2' in linhasui.nth(i).inner_text() or '2' == linhasui.nth(i).locator('.nome').inner_text().split()[-1]]
    l2=linhasui.nth(4); l1=linhasui.nth(5)
    ok("importado por completo: checkbox desativado e desmarcado", l2.locator('input').is_disabled() and not l2.locator('input').is_checked())
    ok("preparado ainda não importado segue selecionável", not l1.locator('input').is_disabled() and l1.locator('input').is_checked())
    pg.evaluate("document.querySelector('dialog').close()")
    # --- limite por rodada
    pg.locator('#bib-tr-btn').click() if pg.locator('#bib-tr-btn').count() else None
    pg.fill('#bib-limite','2'); pg.dispatch_event('#bib-limite','change')
    ok("botão global mostra o limite", pg.locator('#trad-pendentes').inner_text()=="Traduzir próximos 2", pg.locator('#trad-pendentes').inner_text())
    ok("limite lembrado", pg.evaluate("localStorage.getItem('bib-limite')")=="2")
    pg.evaluate("document.getElementById('trad-pendentes').click()"); pg.wait_for_timeout(1500)
    ok("request levou limite 2", corpos and json.loads(corpos[-1]).get("limite")==2, str(corpos))
    ok("só 2 na fila (mais antigos que faltam traduzir)", [i["rel"].split("/")[-1] for i in tar.itens]==["Capitulo 1","Capitulo 2"], str([i["rel"] for i in tar.itens]))
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(1 for x in res if x),"/",len(res)); import os; os._exit(0 if all(res) else 1)
