from base import *
import urllib.request as U
for n in (1, 2): cap("Obra L", n, 'ok')
REL = "Obra L/Capitulo 1"
def post(corpo):
    r = U.Request(BASE + "/api/app/sincronia", data=json.dumps(corpo).encode(), headers={"Authorization": "Bearer " + K, "Content-Type": "application/json"}, method="POST")
    return json.loads(U.urlopen(r).read())
def hist(pg): return pg.evaluate("JSON.parse(localStorage.getItem('baixador.hist')||'{}')")
with sync_playwright() as p:
    b, ctx = novo_contexto(p); pg = ctx.new_page(); erros = []; pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto("https://app.test/index.html#/online/Obra%20L"); aguardar(pg, "Baixar traduzidos (2)")
    pg.get_by_text("Baixar traduzidos (2)").click(); pg.get_by_role("button", name=re.compile("Baixar para ler offline")).click(); aguardar(pg, "Concluído")
    pg.goto("https://app.test/leitor.html?c=" + REL.replace(" ", "%20").replace("/", "%2F")); pg.wait_for_timeout(2500)
    H = pg.evaluate("document.documentElement.scrollHeight"); VH = 900; print("altura", H)
    # 1) quase no fim, mas a última página ainda não terminou: NÃO é lido
    pg.evaluate("window.scrollTo(0, document.documentElement.scrollHeight - 900 - 400)"); pg.wait_for_timeout(500)
    ok("última página aberta mas não terminada: não marca lido", pg.evaluate("localStorage.getItem('lido:%s')" % REL) is None)
    pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); pg.evaluate("Object.defineProperty(document,'hidden',{value:true,configurable:true}); document.dispatchEvent(new Event('visibilitychange'))")
    pg.wait_for_timeout(600); pos = hist(pg)["posicoes"].get(REL)
    ok("saída antes do fim preserva a página (p=3, f<1)", pos and pos["p"] == 3 and pos["f"] < 1, str(pos))
    pg.evaluate("Object.defineProperty(document,'hidden',{value:false,configurable:true})")
    ok("notebook recebeu a posição parcial, sem lido", lidos.todos() == set() or REL not in lidos.todos(), str(lidos.todos()))
    # 2) fim de verdade
    pg.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)"); pg.wait_for_timeout(1500)
    ok("fim do capítulo: marcado lido no aparelho", pg.evaluate("localStorage.getItem('lido:%s')" % REL) == "1")
    ok("lido chega ao notebook em ~1,5 s (sem esperar os 3 s)", REL in lidos.todos(), str(lidos.todos()))
    pos = json.load(open(d/'h.json'))['posicoes'].get(REL) or {}
    # 3) reler e sair no meio: lido permanece, posição acompanha
    pg.evaluate("window.scrollTo(0, 1000)"); pg.wait_for_timeout(3500)
    ok("sair no meio de um capítulo já lido não desmarca", pg.evaluate("localStorage.getItem('lido:%s')" % REL) == "1" and REL in lidos.todos())
    ok("posição nova (releitura) gravada", hist(pg)["posicoes"][REL]["p"] < 3)
    # 4) sincronização: mais novo vence nos dois sentidos
    t_lido = hist(pg)["lidos"][REL]["t"]
    post({"lidos": {REL: {"v": False, "t": t_lido - 5000}}})                    # decisão mais VELHA do notebook
    pg.goto("https://app.test/index.html#/"); pg.wait_for_timeout(2500)
    ok("dado velho do notebook não apaga o lido mais novo do celular", pg.evaluate("localStorage.getItem('lido:%s')" % REL) == "1" and REL in lidos.todos())
    r = post({"lidos": {REL: {"v": False, "t": int(time.time()*1000) + 60000}}})  # desmarcado no notebook, mais NOVO
    pg.reload(); pg.wait_for_timeout(2500)
    ok("decisão mais nova do notebook (desmarcar) chega ao celular", pg.evaluate("localStorage.getItem('lido:%s')" % REL) is None, str(hist(pg)["lidos"].get(REL)))
    # 5) capítulo curto que cabe na tela não vira lido só por abrir
    pg.goto("https://app.test/leitor.html?c=Obra%20L%2FCapitulo%202"); pg.wait_for_timeout(2000)
    pg.set_viewport_size({"width": 420, "height": 5000}); pg.wait_for_timeout(500); pg.evaluate("window.dispatchEvent(new Event('resize'))"); pg.wait_for_timeout(500)
    ok("capítulo que cabe na tela e sem rolagem: não marca lido", pg.evaluate("localStorage.getItem('lido:Obra L/Capitulo 2')") is None)
    ok("sem erros de JS", not erros, str(erros)); b.close()
fim()
