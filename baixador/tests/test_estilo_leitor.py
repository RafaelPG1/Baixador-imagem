import unittest

from biblioteca.capitulo import _estilo, _tarja_do_bloco


class EstiloNoLeitor(unittest.TestCase):
    def test_estilo_e_tarja_validados(self):
        r = {"sobreposto": True, "estilo": "condensada", "tarja": {"cor": "#ffffff", "linhas": [[10, 10, 50, 20], ["x", 1, 2, 3]]}}
        self.assertEqual(_estilo(r, 200, 200), {"sobreposto": True, "estilo": "condensada", "tarja": {"cor": "#ffffff", "linhas": [[10.0, 10.0, 50.0, 20.0]]}})

    def test_lixo_do_disco_e_ignorado(self):
        r = {"sobreposto": "sim", "estilo": "url(x)", "tarja": {"cor": "red;}", "linhas": [[1, 1, 1, 1]]}}
        self.assertEqual(_estilo(r, 200, 200), {"sobreposto": False})

    def test_cor_por_linha_da_tarja(self):
        linhas = [[10, 10, 50, 20, "#fefefe"], [10, 40, 50, 20, "url(x)"], [10, 70, 50, 20, "#000000", 1]]
        t = _estilo({"tarja": {"cor": "#ffffff", "linhas": linhas}}, 200, 200)["tarja"]
        self.assertEqual(t["linhas"], [[10.0, 10.0, 50.0, 20.0, "#fefefe"], [10.0, 40.0, 50.0, 20.0]])
        self.assertEqual(_tarja_do_bloco({"cor": "#ffffff", "linhas": linhas[:1]}, [0, 0, 100, 60])["linhas"], linhas[:1])

    def test_tarja_repartida_por_bloco(self):
        t = {"cor": "#fff", "linhas": [[10, 10, 50, 20], [10, 110, 50, 20]]}
        self.assertEqual(_tarja_do_bloco(t, [0, 100, 100, 60])["linhas"], [[10, 110, 50, 20]])
        self.assertIsNone(_tarja_do_bloco(t, [0, 300, 100, 60]))


if __name__ == "__main__":
    unittest.main()
