"""Modo da tradução local (normal/velocidade): configuração, validação, ambiente do Node e persistência."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from baixador.traducao import config, executor


class ModoTraducao(unittest.TestCase):
    def setUp(self):
        self.pasta = Path(tempfile.mkdtemp())
        mock.patch.object(config, "ARQUIVO", self.pasta / "traducao.json").start()
        self.addCleanup(mock.patch.stopall)

    def test_fundo_do_texto_liga_desliga_e_sobrevive(self):
        self.assertIs(config.salvar(fundo_texto=False)["fundo_texto"], False)
        self.assertIs(config.ler()["fundo_texto"], False)
        self.assertIs(config.salvar(motor_novo="web")["fundo_texto"], False)        # outra configuração não mexe nele
        self.assertIs(config.salvar(fundo_texto=True)["fundo_texto"], True)
        with self.assertRaises(ValueError):
            config.salvar(fundo_texto="não")

    def test_padrao_e_normal_mesmo_com_arquivo_antigo_sem_modo(self):
        self.assertEqual(config.ler()["modo"], "normal")
        (self.pasta / "traducao.json").write_text(json.dumps({"motor": "local", "modelo": "translategemma:4b"}), encoding="utf-8")
        self.assertEqual(config.ler(), {"motor": "local", "modelo": "translategemma:4b", "modo": "normal", "fundo_texto": True, "google_revisao_ia": False})

    def test_salvar_e_ler(self):
        self.assertEqual(config.salvar(modo="velocidade")["modo"], "velocidade")
        self.assertEqual(config.ler()["modo"], "velocidade")
        self.assertEqual(config.ler()["motor"], "local")                       # não mexeu no resto
        self.assertEqual(config.salvar(motor_novo="web")["modo"], "velocidade")  # trocar de motor mantém o modo
        self.assertEqual(config.salvar(modo="normal")["modo"], "normal")

    def test_modo_invalido_e_recusado_e_nada_e_gravado(self):
        config.salvar(modo="velocidade")
        for ruim in ("turbo", "", "NORMAL", 3):
            with self.assertRaises(ValueError):
                config.salvar(modo=ruim)
        self.assertEqual(config.ler()["modo"], "velocidade")

    def test_arquivo_com_modo_invalido_vira_normal(self):
        (self.pasta / "traducao.json").write_text(json.dumps({"modo": "turbo"}), encoding="utf-8")
        self.assertEqual(config.ler()["modo"], "normal")

    def test_node_recebe_o_modo_da_tarefa(self):
        with mock.patch.object(executor.ambiente, "ler_env", return_value={}):
            self.assertEqual(executor.ambiente_do_node({"motor": "local", "modelo": "translategemma:4b", "modo": "velocidade"})["TRANSLATION_MODE"], "velocidade")
            self.assertEqual(executor.ambiente_do_node({"motor": "local", "modelo": "translategemma:4b"})["TRANSLATION_MODE"], "normal")   # tarefa antiga, sem modo

    def test_modos_oferecidos(self):
        self.assertEqual(list(config.MODOS), ["normal", "velocidade"])
        self.assertEqual(config.MODO_PADRAO, "normal")


if __name__ == "__main__":
    unittest.main()


class ProgressoLimpeza(unittest.TestCase):
    def test_rotulo_mostra_pagina_e_fala(self):
        from baixador.traducao import executor
        ex = executor.TarefaTraducao.__new__(executor.TarefaTraducao)
        itens = []
        ex._item = lambda i, **kw: itens.append(kw)
        ex._atualizar_global = lambda *a: None
        fr = {}
        ex._evento(0, {"etapa": "etapa6", "feitas": 2, "total": 13, "pagina": 3, "falas": [4, 8]}, fr)
        self.assertIn("página 3/13, fala 4/8", itens[0]["etapa"])
        self.assertAlmostEqual(fr["etapa6"], (2 + 3 / 8) / 13)
        ex._evento(0, {"etapa": "etapa6", "feitas": 5, "total": 13}, fr)  # evento antigo continua igual
        self.assertTrue(itens[2]["etapa"].endswith("(5/13)"))
