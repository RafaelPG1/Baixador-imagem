"""TXT e Arquivos salvos no app: botão TXT só em capítulo concluído, chamada nativa com tipo/privada corretos, tela de arquivos
(abrir/copiar/compartilhar), privados fora da lista com a área fechada. Plugin nativo simulado; servidor real."""
from base import *
from baixador.biblioteca import privado
mock.patch("baixador.nucleo.ambiente.ler_env", return_value={"SENHA_PRIVADO": "abc123"}).start()
cap("Obra Pub", 1, 'orig'); cap("Obra Pub", 3, 'ok'); cap("Obra Priv", 1, 'ok')
privado.marcar(raiz, "Obra Priv", True)
JS = """
window.__n = {salvar: [], listar: [], acoes: [], prep: 0};
const SZ = window.Capacitor.Plugins.SalvarZip;
SZ.salvar = async a => { __n.salvar.push(a); return {nome: a.nome}; };
SZ.prepararPasta = async () => { __n.prep++; return {pasta: 'Download/Baixador', criada: true}; };
SZ.listar = async a => { __n.listar.push(!!a.privada); return {arquivos: a.privada ? [{nome:'seg.txt',obra:'Obra Priv',tipo:'txt',bytes:2048,data:5,privada:true,caminho:'/p/seg.txt'}] :
  [{nome:'Obra Pub - Cap 3.txt',obra:'Obra Pub',tipo:'txt',bytes:3000,data:9,privada:false,uri:'content://media/external/downloads/7'},
   {nome:'Obra Pub - Cap 3.zip',obra:'Obra Pub',tipo:'zip',bytes:90000,data:8,privada:false,uri:'content://media/external/downloads/8'}]}; };
for (const m of ['abrir','copiarTexto','compartilhar','abrirPasta']) SZ[m] = async a => { __n.acoes.push([m, a && a.uri]); };
0;
"""
with sync_playwright() as p:
    b, ctx = novo_contexto(p); pg = ctx.new_page(); erros = []
    pg.on("pageerror", lambda e: erros.append(str(e)))
    corpo = lambda: pg.locator("body").inner_text()
    pg.goto("https://app.test/index.html#/online/Obra%20Pub"); aguardar(pg, "Obra Pub"); pg.evaluate(JS); pg.wait_for_timeout(500)
    ok("1) TXT só no capítulo concluído (1 botão)", pg.get_by_role("button", name=re.compile("Salvar TXT")).count() == 1, str(pg.get_by_role("button", name=re.compile("Salvar TXT")).count()))
    pg.get_by_role("button", name=re.compile("Salvar TXT")).click(); pg.wait_for_function("() => window.__n.salvar.length === 1", timeout=8000)
    a = pg.evaluate("__n.salvar[0]")
    ok("2) salvar nativo: tipo txt, pública, obra, rota /api/app/txt, chave", a["tipo"] == "txt" and a["privada"] is False and a["pasta"] == "Obra Pub" and "/api/app/txt?rel=" in a["url"] and a["headers"].get("Authorization", "").startswith("Bearer ") and a["nome"].endswith(".txt"), str(a))
    aguardar(pg, "TXT salvo em Download/Baixador/TXT")
    pg.evaluate("location.hash = '#/ajustes'"); pg.get_by_role("link", name="Ver arquivos salvos").wait_for(); pg.wait_for_timeout(800)
    ok("2b) Ajustes tem o link para Arquivos salvos", True); pg.evaluate("location.hash = '#/arquivos'")
    aguardar(pg, "Obra Pub - Cap 3.txt")
    ok("3) tela lista TXT e ZIP públicos e chamou prepararPasta", "Obra Pub - Cap 3.zip" in corpo() and pg.evaluate("__n.prep") >= 1)
    ok("4) área privada fechada: só listou o público, nada privado na tela", pg.evaluate("__n.listar") == [False] and "seg.txt" not in corpo(), str(pg.evaluate("__n.listar")))
    li = pg.locator("li.item").filter(has_text="Cap 3.txt")
    for r in ("Abrir", "Copiar", "Compartilhar"): li.get_by_role("button", name=r, exact=True).click()
    pg.get_by_role("button", name="Abrir app Arquivos").click(); pg.wait_for_timeout(500)
    ac = pg.evaluate("__n.acoes")
    ok("5) abrir/copiar/compartilhar usam o arquivo salvo (uri), pasta abre o app Arquivos", ac == [["abrir","content://media/external/downloads/7"],["copiarTexto","content://media/external/downloads/7"],["compartilhar","content://media/external/downloads/7"],["abrirPasta",None]], str(ac))
    ok("6) ZIP não tem botão Copiar", pg.locator("li.item").filter(has_text="Cap 3.zip").get_by_role("button", name="Copiar", exact=True).count() == 0)
    ok("7) sem erros de JS", not erros, str(erros))
    b.close()
fim()
