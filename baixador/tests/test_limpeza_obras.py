"""Limpar capítulos de várias obras (Lixeira) e parar de acompanhar várias obras: só as escolhidas, sem perder o que evita baixar de novo."""
import json
import unittest

from baixador.biblioteca import acervo, historico, lidos, lixeira, verificacao
from baixador.nucleo.erros import ErroBaixador
from baixador.tests.test_verificacao import Base, Rotas, arvore, pagina


def caps(raiz, nome):
    o = next((x for x in acervo.listar(raiz)["obras"] if x["nome"] == nome), None)
    return [c["numero"] for c in o["capitulos"]] if o else []


class LimpezaDeCapitulos(Base):
    def test_previa_conta_e_nao_altera(self):
        self.obra("Obra A"); self.obra("Obra B", caps=(1, 2))
        antes = arvore(self.raiz)
        p = acervo.previa_limpeza(self.raiz, ["Obra A", "Obra B"])
        self.assertEqual([(o["obra"], o["capitulos"]) for o in p["obras"]], [("Obra A", 3), ("Obra B", 2)])
        self.assertEqual(p["capitulos"], 5)
        self.assertGreater(p["arquivos"], 5)                                        # imagens + dados de cada capítulo
        self.assertEqual(arvore(self.raiz), antes)
        with self.assertRaises(ErroBaixador):
            acervo.previa_limpeza(self.raiz, ["Obra A", "Não existe"])

    def test_so_as_obras_escolhidas_e_o_resto_fica(self):
        self.obra("Obra A"); self.obra("Obra B")
        r = acervo.limpar_capitulos(self.raiz, ["Obra A"])
        self.assertEqual((r["capitulos"], [o["obra"] for o in r["obras"]]), (3, ["Obra A"]))
        self.assertEqual(caps(self.raiz, "Obra A"), [])
        self.assertEqual(caps(self.raiz, "Obra B"), ["1", "2", "3"])
        self.assertTrue((self.raiz / "Obra A" / "obra.json").is_file())             # a obra continua (vazia), com o obra.json
        (item,) = lixeira.listar(self.raiz)
        self.assertEqual(len(item["capitulos"]), 3)                                  # restaurável

    def test_so_lidos(self):
        self.obra("Obra A")
        rel = next(c["rel"] for c in acervo.listar(self.raiz)["obras"][0]["capitulos"] if c["numero"] == "2")
        lidos.marcar(rel, True)
        acervo.esquecer_versao()
        p = acervo.previa_limpeza(self.raiz, ["Obra A"], so_lidos=True)
        self.assertEqual(p["obras"][0]["rels"], [rel])
        acervo.limpar_capitulos(self.raiz, ["Obra A"], so_lidos=True)
        self.assertEqual(caps(self.raiz, "Obra A"), ["1", "3"])

    def test_verificacao_nao_oferece_de_novo_o_que_ja_foi_baixado(self):
        url = self.obra("Obra A")
        self.site.paginas[url] = pagina("site.com", 3)
        self.rodar()                                                                 # base: 1-3 conhecidos
        acervo.limpar_capitulos(self.raiz, ["Obra A"])
        self.assertEqual(caps(self.raiz, "Obra A"), [])
        self.site.paginas[url] = pagina("site.com", 5)
        self.rodar(forcar=True)
        self.assertEqual([c["numero"] for c in self.da_obra()["novos"]], ["4", "5"])
        ultimo = verificacao.ultimo_conhecido(self.raiz, "Obra A")[0]
        self.assertEqual(ultimo, "3")                                                 # sabe até onde a pessoa já foi


class PararDeAcompanhar(Base):
    def test_lote_nao_apaga_nada_e_para_as_verificacoes(self):
        for n in ("Obra A", "Obra B", "Obra C"):
            self.site.paginas[self.obra(n)] = pagina("site.com", 3, slug=n.lower().replace(" ", "-"))
        self.rodar()
        antes = arvore(self.raiz)
        r = verificacao.parar_de_acompanhar(self.raiz, ["Obra A", "Obra B", "Obra A"], concluida=True, limpar_historico=True)
        self.assertEqual((r["removidas"], r["ja_fora"]), (["Obra A", "Obra B"], []))
        self.assertEqual(arvore(self.raiz), antes)                                   # nenhum capítulo mexido
        p = verificacao.painel(self.raiz)
        self.assertEqual(([o["nome"] for o in p["obras"]], sorted(p["removidas"])), (["Obra C"], ["Obra A", "Obra B"]))
        self.assertEqual(historico.ficha("Obra A")["situacao"], "concluida")
        self.assertEqual(historico.ficha("Obra C")["situacao"], "andamento")
        for h in verificacao.ler()["historico"]:
            self.assertFalse({o["nome"] for o in h["obras"]} & {"Obra A", "Obra B"})
        pedidos = len(self.site.pedidos)
        self.rodar(forcar=True)
        self.assertEqual(len(self.site.pedidos), pedidos + 1)                         # só a Obra C foi ao site
        self.assertEqual(verificacao.parar_de_acompanhar(self.raiz, ["Obra A"])["ja_fora"], ["Obra A"])

    def test_obra_sem_capitulos_tambem_sai_e_nao_volta(self):
        url = self.obra("Obra A")
        self.site.paginas[url] = pagina("site.com", 3)
        self.rodar()
        acervo.limpar_capitulos(self.raiz, ["Obra A"])
        verificacao.parar_de_acompanhar(self.raiz, ["Obra A"])
        n = len(self.site.pedidos)
        self.rodar(forcar=True)
        self.assertEqual(len(self.site.pedidos), n)
        self.assertEqual(verificacao.painel(self.raiz)["obras"], [])
        self.assertNotIn("Obra A", verificacao.ler()["obras"])


class RotasLimpeza(Rotas):
    def test_rotas_novas(self):
        self.obra("Obra A"); self.obra("Obra B", caps=(1, 2))
        self.assertEqual(self.chamar("/api/biblioteca/limpeza/previa", {"obras": ["Obra A"]}, token="errado")[0], 403)
        self.assertEqual(self.chamar("/api/biblioteca/limpeza/previa", {"obras": []})[0], 400)
        s, p = self.chamar("/api/biblioteca/limpeza/previa", {"obras": ["Obra A", "Obra B"]})
        self.assertEqual((s, p["capitulos"]), (200, 5))
        self.assertNotIn("rels", p["obras"][0])
        self.assertEqual(self.chamar("/api/biblioteca/limpeza/executar", {"obras": ["Nada"]})[0], 422)
        s, r = self.chamar("/api/biblioteca/limpeza/executar", {"obras": ["Obra A"]})
        self.assertEqual((s, r["capitulos"]), (200, 3))
        self.assertEqual((caps(self.raiz, "Obra A"), caps(self.raiz, "Obra B")), ([], ["1", "2"]))
        self.assertEqual(self.chamar("/api/verificacao/parar", {"obras": "x"})[0], 400)
        s, r = self.chamar("/api/verificacao/parar", {"obras": ["Obra A", "Obra B"], "concluida": True, "limpar_historico": True})
        self.assertEqual((s, r["removidas"]), (200, ["Obra A", "Obra B"]))
        self.assertEqual(self.chamar("/api/verificacao/parar", {"obras": ["Obra A"], "remover": False})[1]["voltaram"], ["Obra A"])


if __name__ == "__main__":
    unittest.main()
