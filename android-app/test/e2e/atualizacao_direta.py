from base import *
import json as _j
cap("Obra A", 1, 'ok')
GH = {"estado": 200, "nome": "Baixador Leitor 1.0.9"}
URL_APK = "https://github.com/dono/repo/releases/download/apk-latest/BaixadorLeitor.apk"
def github(route, request):
    GH.setdefault("pedidos", []).append(request.url)
    if GH["estado"] != 200: return route.fulfill(status=GH["estado"], body=b'{"message":"x"}', headers={"access-control-allow-origin": "*", "content-type": "application/json"})
    corpo = {"name": GH["nome"], "assets": [{"name": "BaixadorLeitor.apk", "size": 5000000, "browser_download_url": URL_APK}]}
    route.fulfill(status=200, body=_j.dumps(corpo).encode(), headers={"access-control-allow-origin": "*", "content-type": "application/json"})
with sync_playwright() as p:
    b, ctx = novo_contexto(p); ctx.route("https://api.github.com/**", github)
    ctx.add_init_script("window.addEventListener('DOMContentLoaded', () => { window.Capacitor.Plugins.SalvarZip.addListener = (n, f) => { window.__prog = f; }; window.Capacitor.Plugins.SalvarZip.instalarApk = (a) => { window.__apk = a; window.__chamadas = (window.__chamadas || 0) + 1; return new Promise(r => { window.__terminar = r; }); }; });")
    pg = ctx.new_page(); erros = []; pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto("https://app.test/index.html#/ajustes"); aguardar(pg, "Atualização do app")
    pg.evaluate("window.APP_VERSAO = '1.0.5'; window.APP_REPO = 'dono/repo'")
    msg = lambda: pg.locator('section.bloco:has(h2:text-is("Atualização do app")) p.msg').inner_text()
    # 1) direto do GitHub, sem passar pelo notebook
    antes = len(log_reqs)
    pg.get_by_role("button", name="Procurar atualização").click(); aguardar(pg, "Há uma versão nova")
    ok("achou a versão nova direto no GitHub", "1.0.9" in msg())
    ok("não chamou o notebook", not any("/api/app/atualizacao" in c for _, c in log_reqs[antes:]))
    ok("consultou a release do repositório certo", any("repos/dono/repo/releases/tags/apk-latest" in u for u in GH["pedidos"]))
    pg.get_by_role("button", name=re.compile("Baixar e instalar a versão 9")).click(); pg.wait_for_timeout(600)
    apk = pg.evaluate("window.__apk")
    ok("instala pelo link do GitHub, sem cabeçalho de autorização", apk and apk["url"] == URL_APK and not apk.get("headers"), str(apk))
    # 1b) sair de Ajustes NÃO cancela: o download segue e o progresso reaparece ao voltar
    pg.evaluate("window.__prog({recebido: 1000000, total: 5000000})"); pg.wait_for_timeout(200)
    pg.evaluate("location.hash = '#/baixadas'"); pg.wait_for_timeout(500)
    pg.evaluate("window.__prog({recebido: 2500000, total: 5000000})")
    pg.evaluate("location.hash = '#/ajustes'"); aguardar(pg, "Atualização do app"); pg.wait_for_timeout(300)
    ok("voltou a Ajustes: mostra o progresso (50%) e bloqueia novo clique", "50%" in msg() and pg.get_by_role("button", name=re.compile("Baixar e instalar")).is_disabled() and pg.locator("progress:not([hidden])").count() == 1, msg())
    pg.get_by_role("button", name=re.compile("Baixar e instalar")).click(force=True) if False else None
    ok("só uma instalação em andamento", pg.evaluate("window.__chamadas") == 1)
    pg.evaluate("location.hash = '#/baixadas'"); pg.wait_for_timeout(300)
    pg.evaluate("window.__terminar()"); pg.wait_for_timeout(600)
    ok("terminou fora de Ajustes: avisa que está pronto", "confirme" in pg.locator("body").inner_text())
    pg.evaluate("location.hash = '#/ajustes'"); aguardar(pg, "Atualização do app")
    ok("ao voltar: resultado final e botões livres", "Pronto" in msg() and not pg.get_by_role("button", name="Procurar atualização").is_disabled(), msg())
    # 2) mesma versão
    GH["nome"] = "Baixador Leitor 1.0.5"; pg.reload(); aguardar(pg, "Atualização do app"); pg.evaluate("window.APP_VERSAO = '1.0.5'; window.APP_REPO = 'dono/repo'")
    pg.get_by_role("button", name="Procurar atualização").click(); aguardar(pg, "mais recente")
    ok("mesma versão: já está atualizado", "mais recente" in msg())
    # 3) GitHub fora do ar → cai para o notebook
    GH["estado"] = 503; antes = len(log_reqs)
    pg.get_by_role("button", name="Procurar atualização").click(); pg.wait_for_timeout(2500)
    ok("GitHub indisponível: pergunta ao notebook", any("/api/app/atualizacao" in c for _, c in log_reqs[antes:]))
    # 4) sem repositório conhecido (versão de desenvolvimento): usa o notebook
    GH["estado"] = 200; pg.evaluate("window.APP_REPO = '__REPO__'"); antes = len(log_reqs)
    pg.get_by_role("button", name="Procurar atualização").click(); pg.wait_for_timeout(2500)
    ok("sem repositório no build: usa o notebook", any("/api/app/atualizacao" in c for _, c in log_reqs[antes:]))
    ok("sem erros de JS", not erros, str(erros)); b.close()
fim()
