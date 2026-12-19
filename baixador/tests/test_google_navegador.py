"""Navegador do Google contra uma página local que imita o DOM do Google Tradutor (não acessa a internet).

Valida a mecânica (campo, espera de estabilização, fim de resultado antigo, cancelamento, limites). Os seletores REAIS do site
só podem ser conferidos no Windows, com a internet.
"""
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from baixador.traducao.google import navegador as nav

PAGINA = """<!doctype html><meta charset=utf-8><body>
<textarea aria-label="Texto de origem" id=t></textarea><div aria-live=polite id=r></div>
<script>
let tm;
t.addEventListener('input',()=>{clearTimeout(tm);tm=setTimeout(()=>{
  const v=t.value; r.innerHTML='';
  if(!v.trim()) return;
  v.split('\\n').forEach(l=>{const s=document.createElement('span');s.setAttribute('jsname','W297wb');s.lang='pt';s.textContent=l.replace('Hello','Olá');r.appendChild(s);});
},%d);});
</script>"""


def _pw():
    try:
        import playwright.sync_api  # noqa: F401
        return True
    except ImportError:
        return False


@unittest.skipUnless(_pw(), "Playwright ausente")
class Navegador(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._t = tempfile.TemporaryDirectory()
        cls.pagina = Path(cls._t.name) / "g.html"
        cls.pagina.write_text(PAGINA % 400, encoding="utf-8")
        cls._p = mock.patch("baixador.navegador.navegadores.pasta_perfis", return_value=Path(cls._t.name) / "perfis")
        cls._p.start()
        cls.cancelar = False
        cls.bot = nav.GoogleTradutor("en", "pt", url=cls.pagina.as_uri(), cancelado=lambda: cls.cancelar, mostrar=False)
        try:
            cls.bot.iniciar()
        except nav.ErroGoogle as e:
            cls._p.stop()
            cls._t.cleanup()
            raise unittest.SkipTest(f"sem navegador utilizável aqui: {e}")

    @classmethod
    def tearDownClass(cls):
        cls.bot.fechar()
        cls._p.stop()
        cls._t.cleanup()

    def setUp(self):
        type(self).cancelar = False

    def test_traduz_varias_linhas_na_ordem(self):
        self.assertEqual(self.bot.traduzir("[c:1] Hello a\n[c:2] Hello b\n[c:3] Bye"), "[c:1] Olá a\n[c:2] Olá b\n[c:3] Bye")

    def test_segunda_traducao_nao_devolve_a_primeira(self):
        self.bot.traduzir("Hello one")
        self.assertEqual(self.bot.traduzir("Hello two"), "Olá two")

    def test_texto_vazio_e_grande_demais_sao_recusados(self):
        with self.assertRaises(nav.ErroGoogle):
            self.bot.traduzir("   ")
        with self.assertRaises(nav.ErroGoogle):
            self.bot.traduzir("x" * (nav.LIMITE_CARACTERES + 1))

    def test_cancelar_interrompe_a_espera(self):
        type(self).cancelar = True
        with self.assertRaises(nav.Cancelado):
            self.bot.traduzir("Hello")

    def test_janela_fechada_vira_erro_claro(self):
        outro = nav.GoogleTradutor("en", "pt", url=self.pagina.as_uri(), mostrar=False)
        with self.assertRaises(nav.ErroGoogle):
            outro.traduzir("Hello")          # nunca iniciado
        outro.fechar()


if __name__ == "__main__":
    unittest.main()
