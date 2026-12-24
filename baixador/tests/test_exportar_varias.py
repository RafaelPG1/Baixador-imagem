"""Exportação de várias obras num pedido só: identificação por obra/capítulo e ida e volta pela importação."""
import tempfile
import unittest
from pathlib import Path

from baixador.tests.test_web_ia_lotes import criar, linhas
from baixador.traducao import web_ia


class ExportarVarias(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.raiz = Path(t.name)
        self.a1 = criar(self.raiz, "Obra A", 1, "aaaaaaa1", n=3)
        self.a2 = criar(self.raiz, "Obra A", 2, "aaaaaaa2", n=3)
        self.b1 = criar(self.raiz, "Obra B", 1, "bbbbbbb1", n=3)
        criar(self.raiz, "Obra C", 1, "ccccccc1", preparado=False)         # sem textos: não aparece

    def test_lista_so_obras_com_textos_preparados(self):
        r = web_ia.obras_preparadas(self.raiz)
        self.assertEqual([(o["obra"], [c["rel"] for c in o["capitulos"]]) for o in r], [("Obra A", [self.a1, self.a2]), ("Obra B", [self.b1])])

    def test_um_arquivo_com_cabecalho_por_capitulo_e_falas_intactas(self):
        (arq,) = web_ia.exportar_varias(self.raiz, [self.b1, self.a2, self.a1])
        self.assertEqual((arq["obras"], arq["capitulos"], arq["textos"]), (2, 3, 9))
        corpo = arq["conteudo"].split("Textos a traduzir (começam na próxima linha):\n", 1)[1].splitlines()
        cab = [l for l in corpo if l.startswith("=== OBRA:")]
        self.assertEqual(len(cab), 3)
        self.assertTrue(cab[0].startswith("=== OBRA: Obra A |") and cab[2].startswith("=== OBRA: Obra B |"))
        self.assertIn("[aaaaaaa1:p001-b1] Hello 1-1", corpo)
        self.assertIn("[bbbbbbb1:p003-b1] Hello 1-3", corpo)
        self.assertIn("VÁRIAS obras", arq["conteudo"])
        for l in corpo:                                                       # cada fala vem logo depois do cabeçalho da sua obra
            if l.startswith("[bbbbbbb1"):
                self.assertGreater(corpo.index(l), corpo.index(cab[2]))

    def test_ida_e_volta_cada_traducao_vai_para_o_seu_capitulo(self):
        (arq,) = web_ia.exportar_varias(self.raiz, [self.a1, self.a2, self.b1])
        resposta = "\n".join(linhas("bbbbbbb1", 1, range(3, 0, -1)).splitlines() + [""]
                             + [l for l in arq["conteudo"].splitlines() if l.startswith("=== OBRA: Obra A")][:1]
                             + linhas("aaaaaaa1", 1, range(1, 4)).splitlines() + linhas("aaaaaaa2", 2, range(1, 4)).splitlines())
        # a IA devolveu a introdução, cabeçalhos e falas: tudo reconhecido, nada vira "fora da estrutura" nem "quebrada"
        a = web_ia.analisar(self.raiz, [arq["conteudo"].replace("[", "[").split("Textos a traduzir (começam na próxima linha):\n")[0] + resposta])
        self.assertEqual(a["total_fora"], 0)
        self.assertEqual({c["rel"] for c in a["capitulos"].values() if c["completo"]}, {self.a1, self.a2, self.b1})
        self.assertTrue(all(not c["quebrados"] for c in a["capitulos"].values()))
        web_ia.gravar(a)
        for rel, num in ((self.a1, 1), (self.a2, 2), (self.b1, 1)):
            pasta = self.raiz / rel
            imp = web_ia.ler_importadas(pasta, web_ia.ler_textos(pasta))
            self.assertTrue(imp and all(v["t"].startswith(f"PT {num}-") for v in imp.values()))

    def test_cabecalho_logo_apos_uma_fala_nao_a_marca_como_quebrada(self):
        txt = linhas("aaaaaaa1", 1, [1]) + "\n=== OBRA: Obra B | CAPÍTULO: Cap. 1 ===\n" + linhas("bbbbbbb1", 1, [1])
        a = web_ia.analisar(self.raiz, [txt])
        self.assertEqual((a["capitulos"][self.a1]["quebrados"], a["capitulos"][self.b1]["quebrados"], a["total_fora"]), ([], [], 0))

    def test_dividir_repete_o_cabecalho_na_parte_nova_e_respeita_o_limite(self):
        d = criar(self.raiz, "Obra D", 1, "ddddddd1", n=200)
        arqs = web_ia.exportar_varias(self.raiz, [self.a1, self.b1, d], introducao=False, dividir=True, limite=web_ia.LIMITE_MINIMO)
        self.assertGreater(len(arqs), 1)
        todas = [l for a in arqs for l in a["conteudo"].splitlines()]
        self.assertEqual(sum(1 for l in todas if l.startswith("[")), 206)       # nenhuma fala perdida nem repetida
        for a in arqs:
            self.assertTrue(a["conteudo"].startswith("=== OBRA:"))
            self.assertLessEqual(a["caracteres"], web_ia.LIMITE_MINIMO + 200)

    def test_somente_pendentes_e_erros(self):
        web_ia.gravar(web_ia.analisar(self.raiz, [linhas("aaaaaaa1", 1, range(1, 4))]))
        (arq,) = web_ia.exportar_varias(self.raiz, [self.a1, self.b1], introducao=False, somente_pendentes=True)
        self.assertNotIn("aaaaaaa1", arq["conteudo"])
        self.assertIn("bbbbbbb1", arq["conteudo"])
        with self.assertRaises(ValueError):
            web_ia.exportar_varias(self.raiz, ["Obra C/Capitulo 1"])

    def test_exportar_uma_obra_continua_igual(self):
        (arq,) = web_ia.exportar(self.raiz, "Obra A", [self.a1, self.a2])
        self.assertNotIn("=== OBRA:", arq["conteudo"])
        self.assertEqual(arq["nome"], "obra-a.txt")


if __name__ == "__main__":
    unittest.main()
