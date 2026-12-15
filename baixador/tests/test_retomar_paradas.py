import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from baixador.tests.test_web_ia_lotes import criar
from baixador.traducao import executor


class RetomarParadas(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.addCleanup(self._t.cleanup)
        self.raiz = Path(self._t.name) / "obras"
        self.arq = Path(self._t.name) / "dados" / "fila.json"
        self.rels = [criar(self.raiz, "Obra A", n, f"{n:08x}", preparado=False) for n in (1, 2, 3)]
        self.t = executor.TarefaTraducao()
        self.t.usar_arquivo_fila(self.arq, self.raiz)
        for p in (mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), mock.patch.object(executor, "ambiente_do_node", return_value={}),
                  mock.patch.object(executor.config, "ler", return_value={"motor": "local", "modelo": "translategemma:4b"}), mock.patch.object(self.t, "_liberar")):
            p.start(); self.addCleanup(p.stop)
        self.chamadas = []

    def _com(self, ret):
        def capitulo(indice, pasta, env):
            self.chamadas.append(pasta.name)
            return ret(pasta)
        return mock.patch.object(self.t, "_capitulo", side_effect=capitulo)

    def _estados(self):
        return {i["rel"]: i["estado"] for i in self.t.instantaneo()["itens"]}

    def test_erro_que_aborta_a_fila_sobrevive_ao_reiniciar_e_retoma_so_o_que_faltou(self):
        def ret(pasta):
            return ("pronto", {"falas": 1, "contagens": {}}) if pasta.name == "Capitulo 1" else ("falhou", {"mensagem": "motor caiu", "abortar": True})
        with self._com(ret):
            self.t.adicionar([self.raiz / r for r in self.rels])
            self.t._thread.join(5)
        est = self._estados()
        self.assertEqual((est[self.rels[0]], est[self.rels[1]], est[self.rels[2]]), ("pronto", "falhou", "cancelado"))
        salvo = {i["rel"] for i in json.loads(self.arq.read_text())["itens"]}
        self.assertEqual(salvo, {self.rels[1], self.rels[2]}, "o pronto não volta; o cancelado por erro fica guardado")
        novo = executor.TarefaTraducao()                                   # programa fechado e reaberto
        novo.usar_arquivo_fila(self.arq, self.raiz)
        self.assertEqual({i["rel"]: i["estado"] for i in novo.itens}, {self.rels[1]: "falhou", self.rels[2]: "interrompido"})
        self.t = novo
        self.chamadas.clear()
        with mock.patch.object(novo, "_liberar"), self._com(lambda p: ("pronto", {"falas": 1, "contagens": {}})):
            res = novo.retomar_paradas()
            novo._thread.join(5)
        self.assertEqual((res["retomados"], res["refeitos"]), (1, 1))
        self.assertEqual(sorted(self.chamadas), ["Capitulo 2", "Capitulo 3"], "Capitulo 1 não é refeito")
        vivos = [i for i in novo.instantaneo()["itens"] if i["estado"] != "refeito"]
        self.assertEqual(sorted(i["rel"] for i in vivos), sorted(self.rels[1:]), "sem duplicar")
        self.assertTrue(all(i["estado"] == "pronto" for i in vivos))

    def test_cancelar_tradicional_nao_persiste_e_retomar_filtra_por_rels(self):
        gate = threading.Event()
        with self._com(lambda p: (gate.wait(5), ("pronto", {"falas": 1, "contagens": {}}))[1]):
            self.t.adicionar([self.raiz / r for r in self.rels])
            time.sleep(0.2)
            self.t.parar()
            gate.set()
            self.t._thread.join(5)
        self.assertFalse(self.arq.exists(), "Cancelar tradução continua limpando o arquivo")
        self.chamadas.clear()
        with self._com(lambda p: ("pronto", {"falas": 1, "contagens": {}})):
            res = self.t.retomar_paradas([self.rels[1]])
            self.t._thread.join(5)
        self.assertEqual(res["refeitos"], 1)
        self.assertEqual(self.chamadas, ["Capitulo 2"], "fora de `rels`: nada roda")

    def test_recomecar_descarta_so_traducao_nova_e_nunca_a_pronta(self):
        pasta = self.raiz / self.rels[0]
        (pasta / "traducao.nova").mkdir(); (pasta / "traducao.nova" / "x").write_text("parcial")
        (pasta / "traducao.json").write_text('{"formato": 2}')
        self.arq.parent.mkdir(parents=True, exist_ok=True)
        self.arq.write_text(json.dumps({"versao": 2, "motor": "local", "itens": [{"rel": self.rels[0]}]}))
        self.t.usar_arquivo_fila(self.arq, self.raiz)
        with mock.patch.object(executor, "_ja_traduzido", return_value=False), self._com(lambda p: ("pronto", {"falas": 1, "contagens": {}})):
            self.t.retomar_paradas(recomecar=True)
            self.t._thread.join(5)
        self.assertFalse((pasta / "traducao.nova").exists())
        self.assertTrue((pasta / "traducao.json").exists())

    def test_retomar_duas_vezes_nao_duplica_e_sem_nada_parado_devolve_zero(self):
        gate = threading.Event()
        self.arq.parent.mkdir(parents=True, exist_ok=True)
        self.arq.write_text(json.dumps({"versao": 2, "motor": "local", "itens": [{"rel": self.rels[0]}]}))
        self.t.usar_arquivo_fila(self.arq, self.raiz)
        with mock.patch.object(executor, "_ja_traduzido", return_value=False), self._com(lambda p: (gate.wait(5), ("pronto", {"falas": 1, "contagens": {}}))[1]):
            self.t.retomar_paradas()
            self.assertEqual(sum(self.t.retomar_paradas().values()), 0)
            gate.set()
            self.t._thread.join(5)
        self.assertEqual(self.chamadas, ["Capitulo 1"])
        self.assertEqual(len(self.t.itens), 1)

    def test_travada_so_aparece_depois_do_limite_e_reenfileira_o_capitulo(self):
        gate = threading.Event()
        def lento(pasta):
            gate.wait(5)
            return ("cancelado", {}) if len(self.chamadas) == 1 else ("pronto", {"falas": 1, "contagens": {}})
        with self._com(lento):
            self.t.adicionar([self.raiz / self.rels[0]])
            time.sleep(0.2)
            self.assertIsNone(self.t.instantaneo()["sem_andamento"])
            self.t._atividade -= executor.TRAVADA_S + 5
            self.assertGreaterEqual(self.t.instantaneo()["sem_andamento"], executor.TRAVADA_S)
            self.assertEqual(self.t.retomar_paradas()["travados"], 1)
            gate.set()
            self.t._thread.join(5)
        self.assertEqual(self.chamadas, ["Capitulo 1", "Capitulo 1"])
        self.assertEqual([i["estado"] for i in self.t.itens if i["estado"] != "refeito"], ["pronto"])


if __name__ == "__main__":
    unittest.main()


class PrioridadeDoTradutor(unittest.TestCase):
    def test_windows_roda_o_node_com_prioridade_abaixo_do_normal(self):
        with mock.patch.object(executor.os, "name", "nt"), mock.patch.object(executor.subprocess, "CREATE_NO_WINDOW", 0x08000000, create=True), \
                mock.patch.object(executor.subprocess, "CREATE_NEW_PROCESS_GROUP", 0x200, create=True):
            flags = executor._opcoes_processo()["creationflags"]
        self.assertTrue(flags & 0x00004000, "BELOW_NORMAL_PRIORITY_CLASS")
        self.assertTrue(flags & 0x08000000, "continua sem janela")


class CacheDoAguardando(unittest.TestCase):
    def test_a_varredura_da_biblioteca_roda_uma_vez_por_janela_de_5_s(self):
        from baixador.servidor import notebook
        srv = type("S", (), {"raiz": Path(".")})()
        with mock.patch.object(notebook.web_ia, "aguardando_da_biblioteca", return_value=[{"rel": "a/b"}]) as f:
            for _ in range(20):
                self.assertEqual(notebook._aguardando_em_cache(srv), [{"rel": "a/b"}])
            self.assertEqual(f.call_count, 1)
            with mock.patch.object(notebook.time, "monotonic", return_value=time.monotonic() + 6):
                notebook._aguardando_em_cache(srv)
            self.assertEqual(f.call_count, 2)
