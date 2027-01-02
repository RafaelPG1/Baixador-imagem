"""Botão "Baixar todas as traduções": resposta no primeiro toque e uma só execução."""
from base import *
for n in (1, 2, 3): cap("Obra T", n, 'ok')
LENTO = """
const __g = window.fetch.bind(window); window.__listas = 0;
window.fetch = async (u, o) => { if (String(u).includes('/api/biblioteca')) { window.__listas++; await new Promise(r => setTimeout(r, +localStorage.getItem('__lenta') || 0)); } return __g(u, o); };
"""
with sync_playwright() as p:
    b, ctx = novo_contexto(p); ctx.add_init_script(LENTO); pg = ctx.new_page(); erros = []
    pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto("https://app.test/index.html#/nada"); pg.evaluate("localStorage.setItem('__lenta', 2500); sessionStorage.clear()"); pg.reload()
    pg.evaluate("location.hash = '#/online'")
    bt = pg.locator(".acao-hero.todas"); bt.wait_for(timeout=2000)
    ok("botão aparece antes da lista chegar", "Conectando ao notebook" in pg.locator("body").inner_text())
    toques = "() => { const b = document.querySelector('.acao-hero.todas'); for (let i = 0; i < 5; i++) b.click(); return [b.disabled, b.getAttribute('aria-busy'), b.innerText]; }"
    r = pg.evaluate(toques)
    ok("responde no mesmo instante do toque", r[0] and r[1] == 'true' and 'Preparando' in r[2], r)
    aguardar(pg, "A baixar agora"); pg.wait_for_timeout(500)
    ok("5 toques: uma folha só e uma carga da lista", pg.locator(".folha-fundo").count() == 1 and pg.evaluate("__listas") == 1, (pg.locator(".folha-fundo").count(), pg.evaluate("__listas")))
    ok("botão liberado depois, também no que foi redesenhado", bt.is_enabled() and bt.get_attribute("aria-busy") == 'false')
    pg.get_by_role("button", name="Cancelar", exact=True).click()
    # erro: avisa e permite tentar de novo
    estado["sem_rede"] = True; pg.evaluate("localStorage.setItem('__lenta', 0)"); bt.click()
    pg.wait_for_function("() => !document.querySelector('.acao-hero.todas') || !document.querySelector('.acao-hero.todas').disabled", timeout=90000)
    ok("falha: sem folha", pg.locator(".folha-fundo").count() == 0)
    estado["sem_rede"] = False
    pg.evaluate("location.hash = '#/ajustes'"); pg.evaluate("location.hash = '#/online'"); bt.wait_for(); bt.click(); aguardar(pg, "A baixar agora")
    ok("nova tentativa funciona", pg.locator(".folha-fundo").count() == 1)
    antes = pg.evaluate("__listas"); reqs.clear()
    r = pg.evaluate("() => { const g = [...document.querySelectorAll('.folha button')].find(x => x.textContent.startsWith('Baixar 3')); g.click(); g.click(); g.click(); return document.querySelector('#barra-lote').innerText; }")
    ok("o lote começa no mesmo instante", "Baixando" in r, r)
    aguardar(pg, "Concluído", 40000)
    ok("uma só execução: cada capítulo pedido uma vez", sorted(reqs) == sorted(set(reqs)) and len(reqs) == 3 and pg.evaluate("__log.filter(x => x === 'iniciar').length") == 1, (reqs, pg.evaluate("__log.filter(x => x === 'iniciar').length")))
    erros = [e for e in erros if "registerPlugin" not in e]
    ok("sem erros de JS", not erros, erros); b.close()
fim()
