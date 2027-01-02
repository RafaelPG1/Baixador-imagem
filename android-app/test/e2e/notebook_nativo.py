"""Capítulo do notebook (não baixado) abre no leitor nativo: arquivos temporários, navegação e limpeza. Plugins do Android simulados."""
from base import *
for n in (1, 2, 3): cap("Obra Pub", n, 'ok')
NATIVO = """
(() => {
  const C = window.Capacitor, P = C.Plugins, arqs = {}; window.__pastas = {}; window.__abertos = []; window.__apagadas = []; window.__recados = [];
  C.convertFileSrc = x => { const c = x.replace('file://', ''); return c.startsWith('blob:') ? c : arqs[c]; };
  const bytes = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));
  Object.assign(P.SalvarZip, {
    lerConfig: async () => ({}), cancelar: async () => {}, apagarCache: async () => {}, addListener: () => {},
    requisitar: async a => { const r = await fetch(a.url, { headers: a.headers }); let corpo = await r.text(); return { status: r.status, corpo, tipo: r.headers.get('content-type') }; },
    baixarParaCache: async a => { const r = await fetch(a.url, { headers: a.headers }); if (!r.ok) throw Object.assign(new Error('HTTP'), { code: 'HTTP_' + r.status }); return { caminho: URL.createObjectURL(await r.blob()) }; },
  });
  let n = 0;
  P.Biblioteca = {
    info: async () => ({ base: '/mem', usado: 0, livre: 1e10 }), conferir: async () => ({ ok: true }), limparOrfas: async () => {}, confirmar: async () => {},
    nova: async () => { const pasta = 'p' + Date.now() + '-' + (++n); window.__pastas[pasta] = []; return { pasta }; },
    gravar: async a => { arqs['/mem/' + a.pasta + '/' + a.nome] = URL.createObjectURL(new Blob([bytes(a.base64)])); window.__pastas[a.pasta].push(a.nome); },
    apagar: async a => { window.__apagadas.push(a.pasta); delete window.__pastas[a.pasta]; },
  };
  let ouvir = null; window.__emitir = e => ouvir(Object.assign({ sessao: window.__abertos.length }, e));
  P.LeitorNativo = {
    addListener: (_, f) => { ouvir = f; }, fechar: async () => {}, pagina: async () => {}, mensagem: async a => { window.__recados.push(a.texto); },
    abrir: async d => { window.__abertos.push(d); return { sessao: window.__abertos.length, largura: 840, faltam: [] }; },
  };
})();
"""
abertos = lambda pg: pg.evaluate("__abertos")
def esperar(pg, n): pg.wait_for_function("n => __abertos.length >= n", arg=n, timeout=20000)
with sync_playwright() as p:
    b, ctx = novo_contexto(p); ctx.add_init_script(NATIVO); pg = ctx.new_page(); erros = []
    pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto("https://app.test/index.html#/"); aguardar(pg, "Obra Pub")
    pg.evaluate("location.hash = '#/online/Obra%20Pub'"); aguardar(pg, "Traduzido")
    pg.get_by_role("link", name=re.compile("Ler .*2")).click(); esperar(pg, 1)
    a = abertos(pg)[0]; pastas = pg.evaluate("__pastas")
    ok("abriu no leitor nativo, sem o WebView", len(abertos(pg)) == 1 and pg.locator("#leitor-quadro").count() == 0)
    ok("3 páginas em arquivos temporários", len(a["paginas"]) == 3 and all(x["arquivo"] in pastas[a["pasta"]] for x in a["paginas"]))
    ok("anterior e próximo seguem a lista do notebook", str(a["anterior"]).endswith("1") and str(a["proximo"]).endswith("3"), (a["anterior"], a["proximo"]))
    ok("não entrou nas Baixadas", caps_locais(pg) == [])
    pg.evaluate("__emitir({tipo: 'navegar', id: __abertos[0].proximo})"); esperar(pg, 2)
    ok("próximo capítulo abre direto do notebook", str(abertos(pg)[1]["anterior"]).endswith("2") and abertos(pg)[1]["proximo"] is None)
    pg.wait_for_timeout(300)
    ok("temporário anterior apagado", pg.evaluate("__apagadas.includes(__abertos[0].pasta) && !__apagadas.includes(__abertos[1].pasta)"))
    ok("andamento aparece dentro do leitor", any("Abrindo" in t for t in pg.evaluate("__recados")))
    lido = "localStorage.getItem('lido:' + __abertos[1].capitulos.find(c => c.atual).id)"
    pg.evaluate("__emitir({tipo: 'posicao', p: 3, n: 3, f: 0.5, indice: 2, fim: false})")
    ok("83% não marca como lido", pg.evaluate(lido) is None)
    pg.evaluate("__emitir({tipo: 'posicao', p: 3, n: 3, f: 0.75, indice: 2, fim: false})")
    ok("90% ou mais marca como lido, sem chegar ao fim", pg.evaluate(lido) == '1')
    pg.evaluate("__emitir({tipo: 'fechado'})"); pg.wait_for_timeout(600)
    ok("fechar apaga o temporário", pg.evaluate("Object.keys(__pastas).length") == 0 and pg.evaluate("localStorage.getItem('leitor-temp')") == "[]")
    estado["falhar_sempre"] = True
    pg.get_by_role("link", name=re.compile("Ler .*1")).click(); aguardar(pg, "Não consegui abrir")
    ok("falha avisa e não abre o WebView", pg.locator("#leitor-quadro").count() == 0 and len(abertos(pg)) == 2)
    pg.wait_for_timeout(6500)
    ok("o aviso some sozinho", not pg.locator("#toast").is_visible())
    estado["falhar_sempre"] = False
    pg.evaluate("localStorage.setItem('leitor-temp', '[\"sobra\"]')"); pg.reload(); pg.wait_for_timeout(1500)
    ok("sobra de app fechado é apagada ao abrir", pg.evaluate("__apagadas.includes('sobra')"))
    ok("sem erros de JS", not erros, erros)
    b.close()
fim()
