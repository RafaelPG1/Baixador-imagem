import threading,tempfile,sys,os
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo
from baixador.tests.test_web_ia_lotes import criar
from baixador.servidor.notebook import criar_servidor
from playwright.sync_api import sync_playwright
d=Path(tempfile.mkdtemp()); raiz=d/"lib"
criar(raiz,"Obra Aberta",1,"aaaaaaa1"); criar(raiz,"Obra Aberta",2,"aaaaaaa2"); criar(raiz,"Obra Aberta",3,"aaaaaaa3"); criar(raiz,"Obra Secreta",1,"bbbbbbb1")
for a,n in ((historico,"h.json"),(lidos,"l.json"),(busca,"b.db")): mock.patch.object(a,"ARQUIVO",d/n).start()
mock.patch("baixador.nucleo.ambiente.ler_env",return_value={"SENHA_PRIVADO":"abc123"}).start()
acervo.esquecer_versao()
s=criar_servidor("tok",0,raiz=raiz); n=s.server_address[1]; threading.Thread(target=s.serve_forever,daemon=True).start()
res=[]
def ok(nome,c,extra=""): res.append(c); print("OK  " if c else "FALHOU",nome,extra)
caps=lambda: sorted(p.name for p in (raiz/"Obra Aberta").iterdir() if p.is_dir())
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={'width':1000,'height':800}).new_page(); erros=[]; nativos=[]
    pg.on("pageerror",lambda e:erros.append(str(e))); pg.on("dialog",lambda dl:(nativos.append(dl.message),dl.dismiss()))
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    txt=lambda: pg.locator("#bib-linhas").inner_text()
    mod=lambda: pg.locator("dialog.dlg[open]")
    ok("sem seletor de estado na biblioteca", pg.locator("#bib-estado").count()==0 and "Quero ler" not in pg.content())
    pg.evaluate("abrirObra('Obra Aberta')"); pg.wait_for_timeout(700)
    ok("sem seletor de estado na obra", pg.locator(".bib-estado").count()==0 and "Estado:" not in pg.locator("body").inner_text())
    pg.screenshot(path="/tmp/claude-0/modais-obra.png")
    # --- exclusão seletiva de capítulos (já existia na web): modal, cancelar preserva, confirmar remove só os marcados
    antes=caps(); ok("3 capítulos", len(antes)==3, str(antes))
    pg.click('[aria-controls="bib-obra-mais"]'); pg.locator("#bib-obra-mais").get_by_text("Excluir capítulos").click(); pg.wait_for_timeout(500)
    itens=pg.locator(".cap-item"); itens.nth(0).click(); itens.nth(2).click(); pg.wait_for_timeout(300)
    pg.locator(".bib-selecao").get_by_role("button", name="Excluir 2").click(); pg.wait_for_timeout(500)
    ok("modal de confirmação (não nativo)", mod().count()==1 and "Excluir capítulos" in mod().inner_text() and not nativos)
    pg.screenshot(path="/tmp/claude-0/modais-confirmar.png")
    mod().get_by_role("button", name="Cancelar").click(); pg.wait_for_timeout(500)
    ok("cancelar não apaga nada", caps()==antes)
    pg.locator(".bib-selecao").get_by_role("button", name="Excluir 2").click(); pg.wait_for_timeout(400)
    mod().get_by_role("button", name="Excluir").click(); pg.wait_for_timeout(1500)
    resto=caps(); ok("só os 2 marcados saíram; o outro ficou", len(resto)==1 and resto[0] in antes, str(resto))
    # --- renomear: modal com campo
    pg.click('[aria-controls="bib-obra-mais"]'); pg.locator("#bib-obra-mais").get_by_text("Renomear obra").click(); pg.wait_for_timeout(400)
    ok("renomear abre modal com campo", mod().locator("input").count()==1 and mod().locator("input").input_value()=="Obra Aberta")
    mod().locator("input").fill("Obra Nova"); pg.keyboard.press("Enter"); pg.wait_for_timeout(1500)
    ok("renomeou", (raiz/"Obra Nova").is_dir() and not (raiz/"Obra Aberta").exists())
    # --- área privada: modal de senha
    pg.click("#bib-mais-btn"); pg.click("#privado-btn"); pg.wait_for_timeout(400)
    ok("modal de senha com campo de senha", mod().locator('input[type=password]').count()==1)
    pg.screenshot(path="/tmp/claude-0/modais-senha.png")
    mod().locator("input").fill("errada"); pg.keyboard.press("Enter"); pg.wait_for_timeout(700)
    ok("senha errada: reabre com o motivo", "incorreta" in mod().inner_text())
    pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
    ok("Esc fecha o modal", mod().count()==0)
    ok("nenhum alert/confirm/prompt nativo", not nativos, str(nativos)); ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(1 for x in res if x),"/",len(res)); os._exit(0 if all(res) else 1)
