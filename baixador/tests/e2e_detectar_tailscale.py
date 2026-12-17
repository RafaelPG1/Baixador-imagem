"""Botão "Detectar" (Leitura pelo celular): acha o nome *.ts.net pelo `tailscale status --json` e preenche o campo. Precisa de um `tailscale` falso no PATH."""
import os, tempfile, threading
from pathlib import Path
from unittest import mock

from playwright.sync_api import sync_playwright

from baixador.servidor import celular as cel
from baixador.servidor.notebook import criar_servidor

d = Path(tempfile.mkdtemp()); raiz = d / "lib"; raiz.mkdir()
controle = cel.ControleCelular(d, d / "celular.json")
s = criar_servidor("tok", 0, raiz=raiz, celular=controle); porta = s.server_address[1]
threading.Thread(target=s.serve_forever, daemon=True).start()
res = []
def ok(nome, c, extra=""):
    res.append(c); print("OK  " if c else "FALHOU", nome, extra)
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_context(viewport={"width": 1100, "height": 900}).new_page(); erros = []
    pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto(f"http://127.0.0.1:{porta}/?t=tok#celular"); pg.wait_for_timeout(1500)
    pg.evaluate("document.getElementById('cel-app').open = true")
    pg.click("#cel-ts-detectar"); pg.wait_for_timeout(1500)
    ok("campo preenchido com o nome do Tailscale", pg.input_value("#cel-ts") == "rafael.tail5002dd.ts.net", pg.input_value("#cel-ts"))
    ok("nome guardado no servidor", controle.tailscale == "rafael.tail5002dd.ts.net")
    ok("sem mensagem de erro de detecção", "Não consegui" not in pg.inner_text("#cel-app-msg"), pg.inner_text("#cel-app-msg"))
    ok("sem erros de JS", not erros, str(erros)); b.close()
controle.desligar()
print("RESUMO", sum(1 for x in res if x), "/", len(res)); os._exit(0 if all(res) else 1)
