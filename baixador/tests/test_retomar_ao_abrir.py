"""Capítulo preparado e esperando o Google sobrevive ao fechar o programa e volta para a fila."""
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from baixador.traducao import executor


class EsperandoOGoogle(unittest.TestCase):
    def test_persiste_e_retoma(self):
        with tempfile.TemporaryDirectory() as d:
            raiz, arq = Path(d) / "lib", Path(d) / "fila.json"
            pasta = raiz / "Obra" / "Cap 1"
            pasta.mkdir(parents=True)
            with mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), \
                    mock.patch.object(executor, "ambiente_do_node", return_value={}), \
                    mock.patch.object(executor.TarefaTraducao, "_capitulo", return_value=("aguardando", {"textos": 1})):
                t = executor.TarefaTraducao()
                t.usar_arquivo_fila(arq, raiz)
                t.iniciar_ou_enfileirar_web([pasta], importado=False, google=True)
                t._thread.join(10)
                novo = executor.TarefaTraducao()
                self.assertEqual(novo.usar_arquivo_fila(arq, raiz), 1)
                self.assertEqual(novo.retomar(), 1)
                novo._thread.join(10)
            self.assertTrue(novo._cfg.get("google"))


if __name__ == "__main__":
    unittest.main()
