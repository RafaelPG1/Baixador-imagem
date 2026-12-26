import threading,tempfile,sys,os
sys.path.insert(0,'/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo, privado
from baixador.tests.test_web_ia_lotes import criar
from baixador.servidor.notebook import criar_servidor
from playwright.sync_api import sync_playwright
d=Path(tempfile.mkdtemp()); raiz=d/"lib"
criar(raiz,"Obra Aberta",1,"aaaaaaa1"); criar(raiz,"Obra Secreta",1,"bbbbbbb1")
for a,n in ((historico,"h.json"),(lidos,"l.json"),(busca,"b.db")): mock.patch.object(a,"ARQUIVO",d/n).start()
mock.patch("baixador.nucleo.ambiente.ler_env",return_value={"SENHA_PRIVADO":"abc123"}).start()
acervo.esquecer_versao()
s=criar_servidor("tok",0,raiz=raiz); n=s.server_address[1]; threading.Thread(target=s.serve_forever,daemon=True).start()
res=[]
def ok(nome,c,extra=""): res.append(c); print("OK  " if c else "FALHOU",nome,extra)
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_context(viewport={'width':1000,'height':800}).new_page(); erros=[]; pg.on("pageerror",lambda e:erros.append(str(e)))
    pg.on("dialog",lambda dl:(_ for _ in ()).throw(AssertionError(dl.message)))
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    txt=lambda: pg.locator("#bib-linhas").inner_text()
    ok("as duas obras aparecem", "Obra Aberta" in txt() and "Obra Secreta" in txt())
    pg.evaluate("abrirObra('Obra Secreta')"); pg.wait_for_timeout(700)
    pg.click('[aria-controls="bib-obra-mais"]'); pg.locator("#bib-obra-mais").get_by_text("Tornar privada").click(); pg.wait_for_timeout(400); pg.locator("dialog.dlg").get_by_role("button", name="Tornar privada").click(); pg.wait_for_timeout(1200)
    ok("marca no disco", (raiz/"Obra Secreta"/".privado").exists())
    ok("obra some da biblioteca", "Obra Secreta" not in pg.locator("body").inner_text() and "Obra Aberta" in txt())
    pg.click("#bib-mais-btn"); ok("botão do modo privado", pg.locator("#privado-btn").inner_text().startswith("Abrir modo privado"))
    pg.click("#privado-btn"); pg.wait_for_timeout(300)
    pg.fill("dialog.dlg input","errada"); pg.keyboard.press("Enter"); pg.wait_for_timeout(600)
    ok("senha errada: mensagem e continua oculta", "incorreta" in pg.locator("dialog.dlg[open]").inner_text() and "Obra Secreta" not in txt())
    pg.fill("dialog.dlg input","abc123"); pg.keyboard.press("Enter"); pg.wait_for_timeout(1200)
    ok("senha certa: obra volta marcada como privada", "Obra Secreta" in txt() and "privada" in txt())
    pg.screenshot(path="/tmp/claude-0/privado.png")
    pg.click("#bib-mais-btn"); ok("rótulo vira Fechar", pg.locator("#privado-btn").inner_text().startswith("Fechar modo privado"))
    pg.click("#privado-btn"); pg.wait_for_timeout(1200)
    ok("fechar esconde de novo", "Obra Secreta" not in txt())
    pg.click("#bib-mais-btn"); pg.click("#privado-btn"); pg.wait_for_timeout(400); pg.fill("dialog.dlg input","abc123"); pg.keyboard.press("Enter"); pg.wait_for_timeout(1200)
    pg.evaluate("abrirObra('Obra Secreta')"); pg.wait_for_timeout(700)
    pg.click('[aria-controls="bib-obra-mais"]'); pg.locator("#bib-obra-mais").get_by_text("Tornar pública").click(); pg.wait_for_timeout(1200)
    ok("tornar pública remove a marca", not (raiz/"Obra Secreta"/".privado").exists())
    pg.evaluate("history.back()"); pg.wait_for_timeout(700); pg.click("#bib-mais-btn"); pg.click("#privado-btn"); pg.wait_for_timeout(1200)
    ok("pública continua visível com o modo fechado", "Obra Secreta" in txt())
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO",sum(1 for x in res if x),"/",len(res)); os._exit(0 if all(res) else 1)
