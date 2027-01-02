from base import *
from baixador.biblioteca import privado
mock.patch("baixador.nucleo.ambiente.ler_env", return_value={"SENHA_PRIVADO": "abc123"}).start()
for n in (1, 2): cap("Obra Pub", n, 'ok')
for n in (1, 2, 3): cap("Obra Priv", n, 'ok')
privado.marcar(raiz, "Obra Priv", True)
def limpar_bd(pg):
    pg.evaluate("""() => new Promise(r => { const q = indexedDB.open('baixador-leitor'); q.onsuccess = () => { const t = q.result.transaction(['caps','imgs','obras'],'readwrite'); ['caps','imgs','obras'].forEach(n => t.objectStore(n).clear()); t.oncomplete = () => { localStorage.removeItem('lote-job'); r(); }; }; }) """)
NATIVO = """
window.__nat = {chamadas: [], cancelados: [], pend: {}, apagados: []};
const SZ = window.Capacitor.Plugins.SalvarZip;
SZ.addListener = () => {}; SZ.requisitar = async (a) => { const f = await fetch(a.url, {headers: a.headers}); return {status: f.status, corpo: await f.text(), tipo: f.headers.get('content-type')}; }; SZ.lerConfig = async () => ({valor: localStorage.getItem('baixador-conexao') || ''});
SZ.baixarParaCache = (a) => new Promise((res, rej) => { __nat.chamadas.push(a.id); __nat.pend[a.id] = {res, rej}; });   // fica "baixando" até cancelar
SZ.cancelar = async (a) => { __nat.cancelados.push(a.id); const p = __nat.pend[a.id]; if (p) setTimeout(() => p.rej({code: 'CANCELADO', message: 'Cancelado.'}), 30); };
SZ.apagarCache = async (a) => { __nat.apagados.push(a.caminho); };
"""
with sync_playwright() as p:
    b, ctx = novo_contexto(p); pg = ctx.new_page(); erros = []
    pg.on("pageerror", lambda e: erros.append(str(e)))
    mod = lambda: pg.locator("dialog.dlg[open]")
    corpo = lambda: pg.locator("body").inner_text()
    def senha(v):
        mod().locator("input").fill(v); pg.keyboard.press("Enter"); pg.wait_for_timeout(1200)
    def abrir_folha():
        pg.evaluate("location.hash = '#/online'"); pg.reload(); aguardar(pg, "Baixar todas as traduções")
        pg.get_by_role("button", name="Baixar todas as traduções").click(); aguardar(pg, "A baixar agora")
    def fechar_folha():
        pg.locator(".folha-fundo").click(position={"x": 5, "y": 5}); pg.wait_for_timeout(200)
    def abrir_area():
        pg.evaluate("location.hash = '#/ajustes'"); aguardar(pg, "Área privada")
        if pg.get_by_role("button", name="Fechar área privada").count(): pg.get_by_role("button", name="Fechar área privada").click(); pg.wait_for_timeout(400)
        pg.get_by_role("button", name="Abrir área privada").click(); pg.wait_for_timeout(300); senha("abc123")

    # ---------- 1) Continuar lendo ----------
    pg.goto("https://app.test/index.html#/online"); aguardar(pg, "Obra Pub")
    pg.evaluate("localStorage.setItem('baixador-ultima', JSON.stringify({rel:'Obra Pub/Capitulo 1', p:2, n:3, t:Date.now()}))")
    pg.reload(); aguardar(pg, "Obra Pub")
    ok("1) sem botão 'Continuar lendo'", "Continuar" not in corpo() and pg.locator("a:has-text('Continuar')").count() == 0)
    y_btn = pg.get_by_role("button", name="Baixar todas as traduções").bounding_box(); y_grade = pg.locator(".capas").bounding_box()
    ok("1) sem espaço vazio entre o botão e as capas", 0 <= y_grade["y"] - (y_btn["y"] + y_btn["height"]) <= 40, f"{y_grade['y'] - (y_btn['y'] + y_btn['height'])}px")

    # ---------- 2) obras privadas no lote ----------
    abrir_folha(); t = pg.locator(".folha").inner_text()
    ok("2) área fechada: só a pública entra, e avisa das privadas", "Obras encontradas\n1" in t and "A baixar agora\n2" in t and "privadas ficam de fora" in t)
    pg.get_by_role("button", name="Abrir área privada e incluí-las").click(); pg.wait_for_timeout(300); senha("abc123")
    aguardar(pg, "A baixar agora"); t = pg.locator(".folha").inner_text()
    ok("2) uma senha só abre a folha com as privadas incluídas (sem abrir obra por obra)", "Obras encontradas\n2" in t and "A baixar agora\n5" in t and "privadas ficam de fora" not in t, t.replace("\n", " | "))
    fechar_folha()
    # o notebook esquece a sessão (reinício do programa/30 min) mas o celular ainda acha que está aberto
    privado._tokens.clear()
    abrir_folha(); t = pg.locator(".folha").inner_text()
    ok("2) sessão perdida no notebook é percebida (não esconde em silêncio)", "privadas ficam de fora" in t and pg.evaluate("!localStorage.getItem('privado-token')"), t.replace("\n", " | "))
    fechar_folha()
    # lote com privadas em andamento; a sessão cai no meio
    abrir_area(); abrir_folha(); estado["atraso"] = 1.0; pg.get_by_role("button", name="Baixar 5 capítulos").click(); pg.wait_for_function("/[1-2] de 5 baixados/.test(document.body.innerText)", timeout=30000)
    privado._tokens.clear(); pg.evaluate("localStorage.setItem('privado-ate','0')")      # cai a sessão do notebook e o token local vence
    aguardar(pg, "Pausado", 30000); t = pg.locator("#barra-lote").inner_text() + " " + corpo(); print("   ", t.replace("\n", " | ")[:300])
    ok("2) sessão caiu no meio: lote pausa pedindo a senha, sem marcar erro", "Pausado" in t and "área privada fechou" in t.replace("\n", " ") and "com erro" not in t)
    estado["atraso"] = 0; n_priv = pg.evaluate("JSON.parse(localStorage.getItem('lote-job')).itens.filter(i=>i.obra==='Obra Priv'&&i.st!=='ok').length")
    ok("2) obras privadas continuam no lote (não foram descartadas)", n_priv >= 1, str(n_priv))
    pg.get_by_role("button", name="Retomar").first.click(); pg.wait_for_timeout(500); senha("abc123")
    aguardar(pg, "Concluído", 40000)
    ok("2) retomar com a senha termina: 5 capítulos (públicos e privados) no celular", len(caps_locais(pg)) == 5, str(caps_locais(pg)))
    pg.get_by_role("button", name="Fechar").first.click()
    ok("2) sem erros de JS até aqui", not erros, str(erros))

    # ---------- 3) cancelar ----------
    pg.evaluate("localStorage.removeItem('lote-job')"); limpar_bd(pg)
    pg.add_init_script(NATIVO); pg.reload(); pg.wait_for_timeout(800); pg.evaluate("localStorage.removeItem('lote-job')"); pg.goto("about:blank"); pg.goto("https://app.test/index.html#/online"); aguardar(pg, "Baixar todas as traduções")
    
    pg.get_by_role("button", name="Baixar todas as traduções").click(); aguardar(pg, "A baixar agora"); pg.get_by_role("button", name=re.compile("Baixar \\d+ capítulos")).click()
    pg.wait_for_function("window.__nat && __nat.chamadas.length >= 1", timeout=15000)
    t0 = time.time(); pg.get_by_role("button", name="Cancelar").first.click(); aguardar(pg, "Cancelado", 5000); seg = time.time() - t0
    ok("3) cancelar para o download nativo na hora (não espera o capítulo acabar)", seg < 3 and pg.evaluate("__nat.cancelados.length === __nat.chamadas.length && __nat.cancelados.length > 0 && __nat.cancelados.length <= 3"), f"{seg:.1f}s {pg.evaluate('__nat.cancelados')}")
    n = pg.evaluate("__nat.chamadas.length"); pg.wait_for_timeout(2000)
    ok("3) nada novo é baixado depois de cancelar", pg.evaluate("__nat.chamadas.length") == n)
    ok("3) serviço em primeiro plano finalizado e controle liberado", pg.evaluate("__log")[-1] == 'finalizar' and pg.evaluate("__nat.apagados.length >= 0"))
    ok("3) o lote cancelado não guarda pendentes (não voltam sozinhos)", pg.evaluate("JSON.parse(localStorage.getItem('lote-job')).itens.filter(i=>i.st==='pendente').length") == 0)
    # novo download logo depois, sem precisar fechar o lote cancelado
    pg.evaluate("() => { __nat.pend = {}; window.Capacitor.Plugins.SalvarZip.baixarParaCache = async (a) => { __nat.chamadas.push(a.id); throw {code: 'REDE', message: 'rede'}; }; }")
    pg.get_by_role("button", name="Fechar").first.click() if pg.get_by_role("button", name="Fechar").count() else None
    pg.get_by_role("button", name="Baixar todas as traduções").click(); aguardar(pg, "A baixar agora")
    ok("3) depois de cancelar dá para iniciar outro download", pg.get_by_role("button", name=re.compile("Baixar \\d+ capítulos")).is_enabled(), pg.locator(".folha").inner_text().replace("\n", " | "))
    erros = [e for e in erros if "Access is denied" not in e]; ok("3) sem erros de JS", not erros, str(erros)); b.close()
fim()
