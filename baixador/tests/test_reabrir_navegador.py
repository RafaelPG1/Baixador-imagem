"""Fechar o navegador deixava `_parar_auto` ligado; ao abrir de novo no modo manual, todo salvamento saía "interrompido: o salvamento foi cancelado"."""
import unittest
from unittest import mock

from baixador.navegador.manual import SessaoManual


class Reabrir(unittest.TestCase):
    def test_abrir_depois_de_fechar_nao_herda_o_cancelamento(self):
        s = SessaoManual()
        with mock.patch.object(SessaoManual, "_trabalhar", lambda *a, **k: None), mock.patch("baixador.navegador.navegadores.tentativas"), mock.patch("baixador.navegador.manual.seguranca.validar_url", lambda u: u):
            s.abrir("https://exemplo.com/obra/")
            s.fechar_navegador()                      # "Fechar navegador" (ou encerrar)
            self.assertTrue(s._cancelado())
            s._thread.join(2)
            s.abrir("https://exemplo.com/obra/")      # abre de novo no modo manual
        self.assertFalse(s._cancelado())
        self.assertFalse(s._cancelar.is_set())


if __name__ == "__main__":
    unittest.main()
