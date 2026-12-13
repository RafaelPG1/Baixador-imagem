"""No modo automático o navegador não pode puxar a janela para a frente (bring_to_front rouba o foco do usuário)."""
import unittest
from unittest import mock

from baixador.navegador.manual import SessaoManual


class FocoNoSite(unittest.TestCase):
    def test_automatico_nao_traz_a_janela_para_a_frente(self):
        s, pagina = SessaoManual(), mock.Mock()
        s.automatico_ativo = True
        s._foco_no_site(pagina)
        pagina.bring_to_front.assert_not_called()

    def test_manual_continua_trazendo(self):
        s, pagina = SessaoManual(), mock.Mock()
        s._foco_no_site(pagina)
        pagina.bring_to_front.assert_called_once()


if __name__ == "__main__":
    unittest.main()
