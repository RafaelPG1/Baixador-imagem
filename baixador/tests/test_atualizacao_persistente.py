"""Apagar o último capítulo do disco não o torna novidade: a atualização geral e a verificação partem do último que a obra já teve
(histórico/registros.json); o botão "Atualizar" da obra continua partindo do último que está na biblioteca."""
import json
import shutil
import unittest

from baixador.biblioteca import acervo, historico, verificacao
from baixador.servidor.notebook import _partida_da_atualizacao_geral
from baixador.tests.test_verificacao import Base

CAP = "https://site.com/title/obra-a/chapter-{}/"


class Persistente(Base):
    def obra_a(self):
        return next(o for o in acervo.listar(self.raiz)["obras"] if o["nome"] == "Obra A")

    def baixados(self, n=3):
        """Como o download real deixa: ficha do histórico com `baixado` e o endereço de cada capítulo."""
        historico.registrar_obra("Obra A", "https://site.com/title/obra-a/", baixado=n, conhecidos={str(i): CAP.format(i) for i in range(1, n + 1)})

    def apagar_do_disco(self, n):                                # fora do programa (gerenciador de arquivos): nada passa por `lembrar_ultimo`
        rel = next(c["rel"] for c in self.obra_a()["capitulos"] if c["numero"] == str(n))
        shutil.rmtree(self.raiz / rel)
        acervo.esquecer_versao()

    def test_geral_parte_do_ultimo_que_a_obra_ja_teve(self):
        self.obra(); self.baixados(3)
        self.apagar_do_disco(3)
        o = self.obra_a()
        self.assertEqual(o["ultima_url"], CAP.format(2))                              # o botão da obra: do último que está na biblioteca
        self.assertEqual(_partida_da_atualizacao_geral(self.raiz, o), CAP.format(3))   # a geral: do último que a obra já teve

    def test_sem_apagar_nada_a_geral_parte_do_mesmo_lugar_de_sempre(self):
        self.obra(); self.baixados(3)
        o = self.obra_a()
        self.assertEqual(_partida_da_atualizacao_geral(self.raiz, o), o["ultima_url"])

    def test_leitura_nao_decide_novidade(self):
        self.obra(); self.baixados(3)
        historico.registrar_obra("Obra A", "https://site.com/title/obra-a/", lido=3)  # leu o 3...
        self.apagar_do_disco(3); self.apagar_do_disco(2)                              # ...e apagou o 3 e o 2
        self.assertEqual(_partida_da_atualizacao_geral(self.raiz, self.obra_a()), CAP.format(3))
        self.assertEqual(verificacao.ultimo_conhecido(self.raiz, "Obra A")[0], "3")

    def test_verificacao_nao_oferece_o_apagado_e_nao_rebaixa_o_registro(self):
        self.obra(); self.baixados(3)
        self.apagar_do_disco(3)
        chamadas = []
        def navegador(u, modelo, ultimo="", sequencia=False):
            chamadas.append(ultimo)
            return [[CAP.format(n), ""] for n in (3, 4)], "", True
        self.rodar(navegador=navegador)
        self.assertEqual(chamadas, [CAP.format(3)])
        self.assertEqual([c["numero"] for c in self.da_obra()["novos"]], ["4"])
        reg = json.loads((self.raiz / "registros.json").read_text(encoding="utf-8"))["Obra A"]
        self.assertEqual(reg["ultimo"]["numero"], "3")

    def test_baixar_mais_novo_sobe_o_ponto_de_partida(self):
        self.obra(); self.baixados(3)
        self.apagar_do_disco(3)
        self.cap("Obra A", 4); self.baixados(4)
        o = self.obra_a()
        self.assertEqual(_partida_da_atualizacao_geral(self.raiz, o), CAP.format(4))

    def test_sem_historico_cai_no_comportamento_de_antes(self):
        self.obra()
        o = self.obra_a()
        self.assertEqual(_partida_da_atualizacao_geral(self.raiz, o), o["ultima_url"])


if __name__ == "__main__":
    unittest.main()
