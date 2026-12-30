"""A fila pega primeiro quem já tem tradução (mesmo sem a marca "prio") e, depois, o capítulo de menor número."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from baixador.traducao import executor


class OrdemDaFila(unittest.TestCase):
    def test_traducao_pronta_primeiro_depois_numero(self):
        ordem = []
        t = executor.TarefaTraducao()

        def capitulo(indice, pasta, env):
            ordem.append(pasta.name)
            return ("aguardando", {"textos": 1})

        with tempfile.TemporaryDirectory() as d:
            pastas = [Path(d) / "Obra" / f"Cap {n}" for n in (123, 9, 122, 121)]
            for p in pastas:
                p.mkdir(parents=True)
            web = pastas[-1] / "traducao.nova" / "web"
            web.mkdir(parents=True)
            (web / "textos.json").write_text(json.dumps({"codigo": "abcdef12", "unidades": [{"id": "p001-b1", "fonte": "HI", "hash": "h"}]}), encoding="utf-8")
            from baixador.traducao import web_ia

            codigo = web_ia.ler_textos(pastas[-1])
            self.assertIsNotNone(codigo, "textos de teste fora do formato")
            (web / "importadas.json").write_text(json.dumps({"codigo": "abcdef12", "traducoes": {"p001-b1": {"t": "OI", "h": "h"}}}), encoding="utf-8")
            with mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), \
                    mock.patch.object(executor, "ambiente_do_node", return_value={}), \
                    mock.patch.object(t, "_capitulo", side_effect=capitulo), mock.patch.object(t, "_liberar"):
                t.iniciar_lote(pastas, cfg={"motor": "web"})
                t._thread.join(10)
        self.assertEqual(ordem, ["Cap 121", "Cap 9", "Cap 122", "Cap 123"])


if __name__ == "__main__":
    unittest.main()
