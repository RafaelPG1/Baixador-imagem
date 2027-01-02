"""Gancho de conclusão no SessaoManual real (sem navegador)."""
import unittest
from baixador.navegador.manual import SessaoManual


class Concluidos(unittest.TestCase):
    def test_manual_conta_so_depois_de_salvar_e_uma_vez(self):
        m = SessaoManual()
        m._concluir_manual()
        self.assertEqual(m.concluidos, 0)
        m._salvou_manual = True
        m._concluir_manual(); m._concluir_manual()
        self.assertEqual(m.concluidos, 1)


if __name__ == "__main__":
    unittest.main()
