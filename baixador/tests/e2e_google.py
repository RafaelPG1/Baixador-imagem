"""Google Tradutor ponta a ponta: escolher o motor na tela, ligar a revisão, traduzir pelo botão; navegador e Node simulados."""
import json, os, sys, tempfile, threading, time, urllib.request
sys.path.insert(0, '/home/claude/proj')
from pathlib import Path
from unittest import mock
from baixador.biblioteca import historico, lidos, busca, acervo
from baixador.tests.test_web_ia_lotes import criar, _textos
from baixador.servidor.notebook import criar_servidor
from baixador.traducao import executor, config, web_ia
from baixador.traducao.google import tarefa as gt, navegador as nav
from playwright.sync_api import sync_playwright

d = Path(tempfile.mkdtemp()); raiz = d / "lib"
for n in (1, 2, 3): criar(raiz, "Obra A", n, f"aaaaaaa{n}", preparado=False)
for a, n in ((historico, "h.json"), (lidos, "l.json"), (busca, "b.db")): mock.patch.object(a, "ARQUIVO", d / n).start()
mock.patch.object(config, "ARQUIVO", d / "traducao.json").start()
acervo.esquecer_versao()
gt.USAR_DICIONARIO = False
s = criar_servidor("tok", 0, raiz=raiz); n = s.server_address[1]; threading.Thread(target=s.serve_forever, daemon=True).start()
tar = s.traducao; tar.usar_arquivo_fila(d / "fila.json", raiz)
envios = []

class Bot:
    origem = "en"
    def traduzir(self, t): envios.append(t); return t.replace("Hello", "Olá")
    def aberto(self): return True
    def fechar(self): pass

def capitulo(i, pasta, env):
    num = pasta.name.split()[-1]
    if web_ia.ler_textos(pasta) is None: _textos(pasta, int(num), f"aaaaaaa{num}", 4)
    t = web_ia.ler_textos(pasta)
    return ("pronto", {"falas": 4}) if len(web_ia.ler_importadas(pasta, t)) == len(t["unidades"]) else ("aguardando", {"textos": 4})

for p in (mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), mock.patch.object(executor, "ambiente_do_node", return_value={}),
          mock.patch.object(tar, "_capitulo", side_effect=capitulo), mock.patch.object(tar, "_liberar"),
          mock.patch.object(nav, "disponivel", return_value=None)): p.start()
s.google._criar_bot = lambda o, dst, c: Bot()
res = []
def ok(nome, c, extra=""): res.append(c); print("OK  " if c else "FALHOU", nome, extra)
def api(caminho, corpo=None):
    r = urllib.request.Request(f"http://127.0.0.1:{n}{caminho}{'&' if '?' in caminho else '?'}t=tok", data=json.dumps(corpo).encode() if corpo is not None else None, headers={"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(r, timeout=10))
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_context(viewport={'width': 1100, 'height': 900}).new_page(); erros = []
    pg.on("pageerror", lambda e: erros.append(str(e)))
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    pg.click('#bib-tr-btn'); pg.wait_for_timeout(500)
    ok("4 cartões de motor", pg.locator('.trad-motor').count() == 4)
    pg.locator('.trad-motor', has_text='Google Tradutor').click(); pg.wait_for_timeout(1500)
    ok("motor google salvo", config.ler()["motor"] == "google")
    ok("botão diz Google", "com o Google" in pg.locator('#trad-pendentes').inner_text(), pg.locator('#trad-pendentes').inner_text())
    pg.keyboard.press("Escape")
    # (o checkbox de revisão fica no painel de Traduções)
    pg.goto(f"http://127.0.0.1:{n}/?t=tok"); pg.wait_for_timeout(1500); pg.click("#aba-traducoes"); pg.click("#tr-motor summary"); pg.wait_for_timeout(800)
    ok("opção de revisão visível com google", pg.locator('#tr-google-ia').is_visible())
    pg.locator('#tr-google-ia').check(); pg.wait_for_timeout(500)
    ok("revisão IA persistida", config.ler()["google_revisao_ia"] is True)
    pg.locator('#tr-google-ia').uncheck(); pg.wait_for_timeout(500)
    ok("revisão IA desligável", config.ler()["google_revisao_ia"] is False)
    pg.goto(f"http://127.0.0.1:{n}/?t=tok#biblioteca"); pg.wait_for_timeout(1500)
    pg.click('#bib-tr-btn'); pg.wait_for_timeout(300); pg.click('#trad-pendentes'); pg.wait_for_timeout(500)
    fim = time.time() + 30
    while time.time() < fim and not (all(len(web_ia.ler_importadas(raiz / f"Obra A/Capitulo {k}", web_ia.ler_textos(raiz / f"Obra A/Capitulo {k}") or {"codigo": "x", "unidades": []})) == 4 for k in (1, 2, 3)) and not tar.preparando()):
        time.sleep(0.2)
    time.sleep(1)
    ok("3 capítulos importados pelo Google", all(len(web_ia.ler_importadas(raiz / f"Obra A/Capitulo {k}", web_ia.ler_textos(raiz / f"Obra A/Capitulo {k}"))) == 4 for k in (1, 2, 3)))
    ok("textos enviados ao Google no formato [codigo:id]", envios and all(l.startswith("[aaaaaaa") for e in envios for l in e.split("\n")), str(envios[:1]))
    e = api("/api/traducao/estado")
    ok("estado traz google", "google" in e and e["google"]["estado"] in ("concluido", "executando"), str(e.get("google", {}).get("estado")))
    ok("capítulos terminam como pronto no executor", {i["estado"] for i in e["itens"]} == {"pronto"}, str([i["estado"] for i in e["itens"]]))
    ok("rota google/estado", api("/api/google/estado")["estado"] in ("concluido", "ocioso"))
    ok("sem erros de JS", not erros, str(erros)); b.close()
print("RESUMO", sum(1 for x in res if x), "/", len(res)); os._exit(0 if all(res) else 1)
