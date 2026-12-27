"""Fila "Baixar depois" da aba Baixar (usa a fila de comandos): espera, pausa, lista manual, ajustes e reabertura."""
import unittest
from unittest import mock

from baixador.tests.test_comandos import Base as _Base

AJUSTES = {"navegador": "brave", "pasta": "/tmp/destino", "traduzir": True}


class FilaDownload(_Base):
    def novo(self, *a, **k):
        g = super().novo(*a, **k)
        g._ligar_relogio = lambda: None                      # o teste dá os passos na mão
        g._iniciar_auto = lambda d: self.auto.append(d)
        return g

    def por(self, ident="fila0001", obra="Nova", ajustes=AJUSTES):
        return self.g.enviar({"id": ident, "tipo": "adicionar_obra", "quando": "fila",
                              "params": {"url": "https://ex.com/c-1", "obra": obra, "limite": 3}}, False, ajustes)

    def test_espera_o_atual_e_usa_os_ajustes_da_tela(self):
        self.manual.automatico_ativo = True
        self.assertEqual(self.por()[0], 200)
        self.g._passo_do_relogio()
        self.assertEqual(self.auto, [])
        self.manual.automatico_ativo = False
        self.g._passo_do_relogio()
        d = self.auto[0]
        self.assertEqual((d["navegador"], d["pasta"], d["traduzir"], d["limite"], d["continuar"]), ("brave", "/tmp/destino", True, 3, True))

    def test_pausa_so_segura_pedidos_do_notebook(self):
        self.manual.automatico_ativo = True
        self.por()
        self.g.pausar()
        self.manual.automatico_ativo = False
        self.g._passo_do_relogio()
        self.assertEqual(self.auto, [])
        self.assertTrue(self.g.fila_downloads()["pausada"])
        self.g.retomar(); self.g._passo_do_relogio()
        self.assertEqual(len(self.auto), 1)

    def test_nao_apaga_lista_manual_por_baixar(self):
        self.manual.lista_manual = True
        self.manual.colecao = mock.Mock(para_tela=lambda: [{"salva": False}])
        self.por()
        self.g._passo_do_relogio()
        self.assertEqual(self.auto, [])
        self.assertTrue(self.g.fila_downloads()["segurada_pela_lista"])

    def test_obra_privada_fechada_nao_entra(self):
        self.assertEqual(self.por(obra="Secreta")[0], 404)

    def test_reabrir_o_programa_comeca_pausada(self):
        arq = self.dir / "c.json"
        self.g = self.novo(arq)
        self.manual.automatico_ativo = True
        self.por()
        self.assertTrue(self.novo(arq).pausada)


if __name__ == "__main__":
    unittest.main()
