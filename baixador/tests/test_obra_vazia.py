"""Obra só com obra.json (capítulos apagados porque acabaram): continua na lista e a verificação lembra até onde a pessoa foi."""
import json
import unittest

from baixador.biblioteca import acervo, privado
from baixador.tests.test_verificacao import Base


class ObraVazia(Base):
    def sequencia(self, numeros):
        return [[f"https://site.com/title/obra-a/chapter-{n}/", ""] for n in numeros]

    def apagar_tudo(self):
        rels = [c["rel"] for c in acervo.listar_tudo(self.raiz)["obras"][0]["capitulos"]]
        acervo.excluir_capitulos(self.raiz, "Obra A", rels)

    def test_continua_na_lista_sem_capitulos(self):
        self.obra()
        self.apagar_tudo()
        o = acervo.listar(self.raiz)["obras"]
        self.assertEqual([(x["nome"], x["capitulos"], x.get("vazia")) for x in o], [("Obra A", [], True)])
        self.assertTrue((self.raiz / "Obra A" / "obra.json").is_file())

    def test_pasta_sem_obra_json_nao_aparece(self):
        (self.raiz / "Qualquer").mkdir()
        self.assertEqual(acervo.listar(self.raiz)["obras"], [])

    def test_lembra_o_ultimo_e_so_oferece_o_que_veio_depois(self):
        self.obra()                                             # tinha 1..3
        self.apagar_tudo()                                      # acabou e apagou
        reg = json.loads((self.raiz / "registros.json").read_text(encoding="utf-8"))["Obra A"]
        self.assertEqual(reg["ultimo"]["numero"], "3")
        chamadas = []
        def navegador(u, modelo, ultimo="", sequencia=False):
            chamadas.append(ultimo)
            return self.sequencia([4, 5]), "", True
        self.rodar(navegador=navegador)
        self.assertEqual(chamadas, ["https://site.com/title/obra-a/chapter-3/"])
        self.assertEqual([c["numero"] for c in self.da_obra()["novos"]], ["4", "5"])

    def test_sonda_nao_oferece_de_volta_o_que_ja_teve(self):
        self.obra()
        self.apagar_tudo()
        self.rodar(navegador=lambda u, m, **k: (self.sequencia([1, 2, 3, 4]), "", True))      # site devolveu tudo
        self.assertEqual([c["numero"] for c in self.da_obra()["novos"]], ["4"])

    def test_registro_nao_se_perde_ao_verificar_obra_vazia(self):
        self.obra()
        self.apagar_tudo()
        self.rodar(navegador=lambda u, m, **k: ([], "", True), forcar=True)
        reg = json.loads((self.raiz / "registros.json").read_text(encoding="utf-8"))["Obra A"]
        self.assertEqual(reg["ultimo"]["numero"], "3")

    def test_baixar_de_novo_volta_ao_normal(self):
        self.obra()
        self.apagar_tudo()
        self.cap("Obra A", 4)
        o = acervo.listar(self.raiz)["obras"]
        self.assertEqual([(x["nome"], len(x["capitulos"]), x.get("vazia")) for x in o], [("Obra A", 1, None)])

    def test_excluir_obra_vazia_vai_para_a_lixeira(self):
        self.obra()
        self.apagar_tudo()
        r = acervo.excluir_obra(self.raiz, "Obra A")
        self.assertTrue(r["lixeira"])
        self.assertEqual(acervo.listar(self.raiz)["obras"], [])
        self.assertFalse((self.raiz / "Obra A").exists())

    def test_privada_continua_oculta(self):
        self.obra()
        self.apagar_tudo()
        privado.marcar(self.raiz, "Obra A", True)
        self.assertEqual(acervo.listar(self.raiz, liberado=False)["obras"], [])
        self.assertEqual(len(acervo.listar(self.raiz, liberado=True)["obras"]), 1)


if __name__ == "__main__":
    unittest.main()
