"""Menu "Mais ações" da obra: continua aberto quando a biblioteca é redesenhada (sincronia a cada 3 s) e só fecha por clique fora, no botão ou Esc."""
import os, sys, tempfile, threading
from pathlib import Path
from unittest import mock

from playwright.sync_api import sync_playwright

from baixador.biblioteca import acervo, busca, historico, lidos
from baixador.servidor.notebook import criar_servidor
from baixador.tests.test_web_ia_lotes import criar

d = Path(tempfile.mkdtemp()); raiz = d / "lib"
criar(raiz, "Obra A", 1, "aaaaaaa1", n=3)
for a, n in ((historico, "h.json"), (lidos, "l.json"), (busca, "b.db")):
    mock.patch.object(a, "ARQUIVO", d / n).start()
acervo.esquecer_versao()
s = criar_servidor("tok", 0, raiz=raiz); porta = s.server_address[1]
threading.Thread(target=s.serve_forever, daemon=True).start()
res = []
def ok(nome, c, extra=""):
    res.append(c); print("OK  " if c else "FALHOU", nome, extra)

with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_context(viewport={"width": 1000, "height": 800}).new_page(); erros = []
    pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto(f"http://127.0.0.1:{porta}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    pg.evaluate("abrirObra('Obra A')"); pg.wait_for_timeout(800)
    aberto = lambda: pg.locator("#bib-obra-mais").is_visible() and pg.locator('[aria-controls="bib-obra-mais"]').get_attribute("aria-expanded") == "true"
    pg.click('[aria-controls="bib-obra-mais"]'); pg.wait_for_timeout(300)
    ok("abre ao clicar", aberto())
    pg.wait_for_timeout(7000)                                                    # passa por duas sincronias sem mudança
    ok("continua aberto depois de 7 s parado", aberto())
    pg.evaluate("document.getElementById('bib-obra-mais').dataset.velho = '1'")
    criar(raiz, "Obra A", 4, "aaaaaaa4", n=1); acervo.esquecer_versao()          # a biblioteca muda: a sincronia (3 s) redesenha a tela
    pg.wait_for_timeout(5500)
    ok("a tela foi redesenhada de verdade (menu novo no DOM)", pg.evaluate("document.getElementById('bib-obra-mais').dataset.velho") is None)
    pg.evaluate("desenhar()"); pg.wait_for_timeout(200)                          # e de novo, à força
    ok("continua aberto depois do redesenho", aberto())
    pg.mouse.click(20, 700); pg.wait_for_timeout(300)
    ok("clicar fora fecha", not aberto())
    pg.click('[aria-controls="bib-obra-mais"]'); pg.wait_for_timeout(300)
    ok("reabre", aberto())
    pg.click('[aria-controls="bib-obra-mais"]'); pg.wait_for_timeout(300)
    ok("clicar no botão de novo fecha", not aberto())
    pg.click('[aria-controls="bib-obra-mais"]'); pg.wait_for_timeout(300)
    pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
    ok("Esc fecha", not aberto())
    pg.click('[aria-controls="bib-obra-mais"]'); pg.wait_for_timeout(300)
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO", sum(1 for x in res if x), "/", len(res)); os._exit(0 if all(res) else 1)
