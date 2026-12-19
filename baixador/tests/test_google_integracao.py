"""Motor "google": configuração, executor (roda como "web" + marca google, sem misturar com o web manual) e rotas."""
import json
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from baixador.traducao import config, executor


class Config(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.addCleanup(self._t.cleanup)
        p = mock.patch.object(config, "ARQUIVO", Path(self._t.name) / "traducao.json")
        p.start()
        self.addCleanup(p.stop)

    def test_google_e_motor_valido_e_revisao_ia_comeca_desligada(self):
        self.assertIn("google", config.MOTORES)
        self.assertFalse(config.ler()["google_revisao_ia"])
        config.salvar("google", None, None, None, True)
        c = config.ler()
        self.assertEqual((c["motor"], c["google_revisao_ia"]), ("google", True))
        with self.assertRaises(ValueError):
            config.salvar(google_revisao_ia="sim")

    def test_para_execucao(self):
        self.assertEqual(config.para_execucao({"motor": "google", "modelo": "m"}), {"motor": "web", "google": True, "modelo": "m"})
        self.assertEqual(config.para_execucao({"motor": "local"}), {"motor": "local"})

    def test_motores_antigos_continuam(self):
        for m in ("local", "mymemory", "web"):
            self.assertIn(m, config.MOTORES)


class Executor(unittest.TestCase):
    def _rodar(self, t, pastas, cfg):
        with mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), mock.patch.object(executor, "ambiente_do_node", return_value={"TRANSLATION_ENGINE": "web"}), \
                mock.patch.object(t, "_capitulo", return_value=("aguardando", {"textos": 1})), mock.patch.object(t, "_liberar"):
            t.iniciar_lote(pastas, cfg=cfg)
            t._thread.join(10)

    def test_google_chama_ao_aguardar_e_so_ele(self):
        avisados = []
        t = executor.TarefaTraducao()
        t.ao_aguardar = lambda pasta: avisados.append(pasta.name)
        self._rodar(t, [Path("/x/o/c1"), Path("/x/o/c2")], {"motor": "google", "modelo": "m"})
        self.assertEqual(avisados, ["c1", "c2"])
        self.assertEqual(t.modo, "google")
        self.assertIn("Google Tradutor", t.instantaneo()["log"][-1] if isinstance(t.instantaneo()["log"][-1], str) else json.dumps(t.instantaneo()["log"][-3:], ensure_ascii=False))

    def test_web_manual_nao_dispara_google(self):
        avisados = []
        t = executor.TarefaTraducao()
        t.ao_aguardar = lambda pasta: avisados.append(pasta.name)
        self._rodar(t, [Path("/x/o/c1")], {"motor": "web"})
        self.assertEqual(avisados, [])

    def test_falha_no_callback_nao_derruba_a_fila(self):
        t = executor.TarefaTraducao()
        t.ao_aguardar = mock.Mock(side_effect=RuntimeError("x"))
        self._rodar(t, [Path("/x/o/c1"), Path("/x/o/c2")], {"motor": "google"})
        self.assertEqual(t.ao_aguardar.call_count, 2)
        self.assertEqual(t.estado, "concluido")

    def test_assinatura_separa_google_de_web_manual(self):
        solta, comecou = threading.Event(), threading.Event()
        t = executor.TarefaTraducao()

        def capitulo(indice, pasta, env):
            comecou.set()
            solta.wait(5)
            return ("aguardando", {"textos": 1})
        with mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), mock.patch.object(executor, "ambiente_do_node", return_value={"TRANSLATION_ENGINE": "web"}), \
                mock.patch.object(t, "_capitulo", side_effect=capitulo), mock.patch.object(t, "_liberar"):
            t.iniciar_lote([Path("/x/o/c1")], cfg={"motor": "google"})
            self.assertTrue(comecou.wait(5))
            with self.assertRaises(RuntimeError):
                t.iniciar_ou_enfileirar_web([Path("/x/o/p1")])                    # web manual no meio de uma rodada Google
            self.assertEqual(t.iniciar_ou_enfileirar_web([Path("/x/o/p1")], google=True), 1)
            solta.set()
            t._thread.join(10)

    def test_anotar_etapa_so_em_item_aguardando(self):
        t = executor.TarefaTraducao()
        self._rodar(t, [Path("/x/o/c1")], {"motor": "google"})
        t.anotar_etapa("o/c1", "Google: 3/9 falas")
        self.assertEqual([i["etapa"] for i in t.instantaneo()["itens"] if i["rel"] == "o/c1"], ["Google: 3/9 falas"])

    def test_verificar_google_nao_exige_node(self):
        with mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), mock.patch("baixador.traducao.google.navegador.disponivel", return_value="falta playwright"):
            r = executor.verificar("google")
        self.assertEqual((r["pronto"], r["motor"], r["mensagem"]), (False, "google", "falta playwright"))


class FilaPersistenteGoogle(unittest.TestCase):
    def test_motor_google_sobrevive_ao_reinicio(self):
        from baixador.tests.test_web_ia_lotes import criar
        with tempfile.TemporaryDirectory() as d:
            raiz, arq = Path(d) / "obras", Path(d) / "dados" / "fila.json"
            rel = criar(raiz, "Obra A", 1, "00000001", preparado=False)
            arq.parent.mkdir(parents=True)
            arq.write_text(json.dumps({"versao": 1, "motor": "google", "itens": [{"rel": rel}]}))
            t = executor.TarefaTraducao()
            self.assertEqual(t.usar_arquivo_fila(arq, raiz), 1)
            self.assertEqual((t._cfg.get("motor"), t._cfg.get("google"), t.modo), ("web", True, "google"))
            avisados = []
            t.ao_aguardar = lambda pasta: avisados.append(pasta.name)
            with mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), mock.patch.object(executor, "ambiente_do_node", return_value={}), \
                    mock.patch.object(executor.config, "ler", return_value={"motor": "local", "modelo": "m"}), mock.patch.object(t, "_liberar"), \
                    mock.patch.object(t, "_capitulo", return_value=("aguardando", {"textos": 1})):
                self.assertEqual(t.retomar(), 1)
                t._thread.join(5)
            self.assertEqual(avisados, ["Capitulo 1"])

    def test_gravacao_marca_google(self):
        from baixador.tests.test_web_ia_lotes import criar
        with tempfile.TemporaryDirectory() as d:
            raiz, arq = Path(d) / "obras", Path(d) / "dados" / "fila.json"
            rel = criar(raiz, "Obra A", 1, "00000001", preparado=False)
            t = executor.TarefaTraducao()
            t.usar_arquivo_fila(arq, raiz)
            solta = threading.Event()
            with mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), mock.patch.object(executor, "ambiente_do_node", return_value={}), \
                    mock.patch.object(t, "_liberar"), mock.patch.object(t, "_capitulo", side_effect=lambda *a: (solta.wait(5), ("pronto", {"falas": 1, "contagens": {}}))[1]):
                t.adicionar([raiz / rel], cfg={"motor": "google", "modelo": "m"})
                import time
                time.sleep(0.3)
                self.assertEqual(json.loads(arq.read_text())["motor"], "google")
                solta.set()
                t._thread.join(5)


if __name__ == "__main__":
    unittest.main()
