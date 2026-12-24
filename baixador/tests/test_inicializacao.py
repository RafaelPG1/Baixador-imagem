"""A abertura não espera a varredura da biblioteca depois da primeira vez."""
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from baixador.servidor import notebook


class ArrumarBiblioteca(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.dados = Path(t.name)
        p = mock.patch.object(notebook, "DADOS", self.dados)
        p.start()
        self.addCleanup(p.stop)

    def test_primeira_vez_roda_antes_de_abrir_e_deixa_a_marca(self):
        passos = []
        with mock.patch.object(notebook, "_manutencao_da_biblioteca", lambda: passos.append(threading.current_thread().name)):
            notebook._arrumar_biblioteca()
        self.assertEqual(passos, [threading.current_thread().name])          # na própria thread: a abertura espera
        self.assertTrue((self.dados / "manutencao.json").is_file())

    def test_com_a_marca_roda_em_segundo_plano_e_nao_bloqueia(self):
        (self.dados / "manutencao.json").write_text("{}", encoding="utf-8")
        solta, comecou = threading.Event(), threading.Event()
        nomes = []

        def lenta():
            nomes.append(threading.current_thread().name)
            comecou.set()
            solta.wait(5)
        with mock.patch.object(notebook, "_manutencao_da_biblioteca", lenta):
            notebook._arrumar_biblioteca()                                   # volta mesmo com a varredura presa
            self.assertTrue(comecou.wait(5))
            solta.set()
        self.assertEqual(nomes, ["manutencao-biblioteca"])
