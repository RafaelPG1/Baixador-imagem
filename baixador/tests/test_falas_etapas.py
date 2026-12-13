"""Etapa 5: o leitor recebe a tradução por cima do original quando a limpeza é recusada, e o diagnóstico traz as 5 etapas com o motivo REAL.
A fixture é o leitor.json real do capítulo de 46 páginas (páginas 4, 9, 20 e 23)."""
import json
import unittest
from pathlib import Path

from baixador.biblioteca import capitulo

FIXTURE = Path(__file__).parent / "fixtures" / "leitor_etapa5.json"


def paginas():
    return {p["number"]: p for p in json.loads(FIXTURE.read_text(encoding="utf-8"))["pages"]}


def admin(numero):
    p = paginas()[numero]
    return {f["id"]: f for f in capitulo._falas_admin(p, p.get("width", 940), p.get("height", 1000))}


def usuario(numero):
    p = paginas()[numero]
    return capitulo._falas_usuario(p, p.get("width", 940), p.get("height", 1000))


class FalasEtapas(unittest.TestCase):
    def test_fala_com_limpeza_recusada_e_desenhada_por_cima_no_leitor(self):
        # p9: a limpeza foi recusada (emenda-incerta), mas a tradução tem de estar entre as falas que o leitor desenha
        self.assertTrue(usuario(9), "a página 9 tem fala para o leitor desenhar")
        self.assertTrue(usuario(23), "a fala achada só pelo modelo (p23) também é desenhada")

    def test_efeito_sonoro_nao_e_desenhado_e_diz_por_que(self):
        self.assertEqual(usuario(20), [])
        f = admin(20)["p020-t1"]
        self.assertEqual(f["modo"], "tooltip")
        self.assertFalse(f["exibicao"]["visivel"])
        self.assertEqual(f["exibicao"]["motivo"], "efeito-sonoro")
        self.assertIn("efeito sonoro", f["exibicao"]["mensagem"])

    def test_diagnostico_traz_o_motivo_real_da_recusa_e_nao_so_a_categoria(self):
        f = admin(9)["p009-b1"]
        self.assertTrue(f["sobreposto"])
        self.assertIs(f["limpeza"]["feita"], False)
        self.assertEqual(f["limpeza"]["motivo"], "emenda-incerta")
        self.assertIn("T'M", f["limpeza"]["detalhe"])
        self.assertTrue(f["limpeza"]["mensagem"].startswith("Original mantido:"))
        self.assertNotIn("apagaria demais", f["limpeza"]["mensagem"])
        self.assertEqual(f["exibicao"]["forma"], "sobreposta")
        self.assertTrue(f["exibicao"]["visivel"])

    def test_deteccao_diz_de_onde_veio_a_fala(self):
        d = admin(9)["p009-b1"]["deteccao"]
        self.assertEqual((d["tipo"], d["origem"]), ("balloon", "etapa3"))
        self.assertTrue(d["modelo"])
        m = admin(23)["p023-t1"]["deteccao"]
        self.assertEqual(m["tipo"], "model_text")
        self.assertIsNone(m["balaoId"])
        self.assertTrue(m["modelo"], "o balão que o clássico não achou foi confirmado pelo modelo")

    def test_fala_limpa_e_reescrita_nao_tem_recusa(self):
        f = admin(4)["p004-b1"]
        self.assertIs(f["limpeza"]["feita"], True)
        self.assertEqual(f["exibicao"]["forma"], "limpa-e-reescrita")
        self.assertFalse(f["sobreposto"])

    def test_capitulo_antigo_sem_as_novas_chaves_continua_abrindo(self):
        p = paginas()[9]
        for u in p["units"]:  # como um capítulo processado antes da Etapa 5
            for k in ("limpeza", "exibicao", "sobreposto"):
                u.get("render", {}).pop(k, None)
            u["ocr"].pop("kind", None)
            u["ocr"].pop("origem", None)
        f = {x["id"]: x for x in capitulo._falas_admin(p, 940, 1000)}["p009-b1"]
        self.assertIsNone(f["limpeza"])
        self.assertIsNone(f["exibicao"])
        self.assertFalse(f["sobreposto"])
        self.assertEqual(f["modo"], "texto")


if __name__ == "__main__":
    unittest.main()
