import unittest

from baixador.navegador import anuncios

try:
    from playwright.sync_api import sync_playwright
except ImportError:                                                     # pragma: no cover
    sync_playwright = None

SVG = "data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%22600%22 height=%22800%22><rect width=%22600%22 height=%22800%22 fill=%22%23555%22/></svg>"
FAIXAS = {
    "tira": "position:fixed;right:8px;top:0;bottom:0;width:64px;display:flex;flex-direction:column;justify-content:center;z-index:200",
    "barra": "position:fixed;left:0;right:0;bottom:0;height:100px;display:flex;justify-content:center;align-items:center;z-index:200",
    "meio": "position:fixed;left:0;right:0;top:35%;height:30%;display:flex;justify-content:space-between;align-items:center;z-index:200",
    "tela_toda": "position:fixed;inset:0;display:flex;flex-direction:column;justify-content:flex-end;z-index:200",   # contêiner grande, quase vazio, só com os botões
}
ANUNCIO = ("<div class=popup-ad style='position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.4)'><iframe src=about:blank style='width:100%;height:100%;border:0'></iframe></div>")


def leitor(faixa, extra=""):
    imgs = "".join(f"<img src='{SVG}' style='display:block;margin:0 auto'>" for _ in range(3))
    return (f"<body style='margin:0;background:#111'><div class=rpage-pages>{imgs}</div><div class=rpage-chap-ending><button class=rpage-chap-ending__nav-btn>Previous</button>"
            f"<button class=rpage-chap-ending__nav-btn>Next chapter</button></div><div class=rpage-floatctl style='{FAIXAS[faixa]}'>"
            "<button type=button class=rpage-floatctl__btn aria-label='Previous chapter' title='Previous chapter'>&lsaquo;</button>"
            f"<button type=button class=rpage-floatctl__btn aria-label='Next chapter' title='Next chapter'>&rsaquo;</button></div>{extra}</body>")


@unittest.skipIf(sync_playwright is None, "playwright não instalado")
class LimpezaNaoTocaNaInterface(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pw = sync_playwright().start(); cls.nav = cls.pw.chromium.launch()

    @classmethod
    def tearDownClass(cls):
        cls.nav.close(); cls.pw.stop()

    def pagina(self, html):
        p = self.nav.new_page(viewport={"width": 1200, "height": 800}); self.addCleanup(p.close); p.set_content(html); p.wait_for_timeout(150)
        return p

    def test_o_script_roda_sem_erro(self):
        self.assertEqual(self.pagina("<body>oi</body>").evaluate(anuncios.JS_DESBLOQUEAR), [])     # (um erro de sintaxe no JS era engolido e passava despercebido)

    def test_interface_do_leitor_fica_intacta_em_qualquer_layout(self):
        for faixa in FAIXAS:
            with self.subTest(faixa=faixa):
                p = self.pagina(leitor(faixa))
                antes = p.evaluate("document.body.innerHTML")
                self.assertEqual(anuncios.desbloquear(p), [])
                self.assertEqual(p.evaluate("document.body.innerHTML"), antes)                      # nenhum atributo/estilo mudou
                self.assertTrue(p.is_visible(".rpage-floatctl__btn[aria-label='Next chapter']"))

    def test_so_o_anuncio_sai_e_a_interface_continua(self):
        for faixa in FAIXAS:
            with self.subTest(faixa=faixa):
                p = self.pagina(leitor(faixa, ANUNCIO))
                feitos = anuncios.desbloquear(p)
                self.assertEqual([f["alvo"] for f in feitos], ["div.popup-ad"])
                self.assertEqual(p.evaluate("document.querySelectorAll('[data-baixador-oculto]').length"), 1)
                self.assertTrue(p.is_visible(".rpage-floatctl__btn[aria-label='Next chapter']"))
                self.assertEqual(anuncios.desbloquear(p), [])                                       # e repetir não faz mais nada

    def test_veu_transparente_vazio_sai_mas_faixa_pequena_de_site_nao(self):
        p = self.pagina("<body><button id=b>Next chapter</button><div style='position:fixed;inset:0;z-index:9999'></div></body>")
        self.assertEqual(len(anuncios.desbloquear(p)), 1)
        p = self.pagina("<body><button id=b>Next chapter</button><div class=barra-do-site style='position:fixed;left:0;right:0;bottom:0;height:60px;z-index:50'>Sua conta</div></body>")
        self.assertEqual(anuncios.desbloquear(p), [])


if __name__ == "__main__":
    unittest.main()
