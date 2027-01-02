"""Traduções prontas passam à frente: a preparação em andamento é pausada e continua depois."""
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from baixador.traducao import executor


class FilaWeb(unittest.TestCase):
    def test_importado_pausa_a_preparacao_e_ela_continua_depois(self):
        ordem, comecou = [], threading.Event()
        t = executor.TarefaTraducao()

        def capitulo(indice, pasta, env):
            ordem.append(pasta.name)
            if pasta.name == "c3" and not comecou.is_set():         # primeiro capítulo do lote ainda em preparação
                comecou.set()
                self.assertTrue(t._ceder.wait(5))
                return ("cedeu", {})
            return ("aguardando", {"textos": 1}) if pasta.name.startswith("c") else ("pronto", {})

        pastas = [Path("/x/obra") / n for n in ("c3", "c4", "c5", "c6")]
        with mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), \
                mock.patch.object(executor, "ambiente_do_node", return_value={"TRANSLATION_ENGINE": "web"}), \
                mock.patch.object(t, "_capitulo", side_effect=capitulo), mock.patch.object(t, "_liberar"):
            t.iniciar_lote(pastas, cfg={"motor": "web"})
            self.assertTrue(comecou.wait(5))
            # c1 e c2 já estavam preparados; a tradução deles chega com c3 ainda rodando e c4..c6 na fila
            self.assertEqual(t.iniciar_ou_enfileirar_web([Path("/x/obra/p1"), Path("/x/obra/p2")]), 2)
            t._thread.join(10)
        self.assertEqual(ordem, ["c3", "p1", "p2", "c3", "c4", "c5", "c6"])
        self.assertEqual([i["rel"] for i in t.itens].count("obra/c3"), 1, "sem registro duplicado")

    def test_traducao_pronta_de_outra_obra_pausa_a_preparacao_e_pega_a_vaga(self):
        from baixador.traducao.gerenciador import GerenciadorTraducao
        ordem, comecou = [], threading.Event()
        g = GerenciadorTraducao(simultaneas=1)

        def capitulo(tarefa, indice, pasta, env):
            ordem.append(pasta.name)
            if pasta.name == "a1" and not comecou.is_set():
                comecou.set()
                self.assertTrue(tarefa._ceder.wait(5))
                return ("cedeu", {})
            return ("aguardando", {"textos": 1}) if pasta.name.startswith("a") else ("pronto", {})

        with mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), \
                mock.patch.object(executor, "ambiente_do_node", return_value={"TRANSLATION_ENGINE": "web"}), \
                mock.patch.object(executor.TarefaTraducao, "_capitulo", autospec=True, side_effect=capitulo), \
                mock.patch.object(executor.TarefaTraducao, "_liberar"), mock.patch.object(executor.historico, "anotar_capitulo"):
            g.preparar_web([Path("/x/A/a1"), Path("/x/A/a2")])
            self.assertTrue(comecou.wait(5))
            g.iniciar_ou_enfileirar_web([Path("/x/B/pronto1")])
            for t in g._todas():
                t._thread.join(10)
        self.assertEqual(ordem, ["a1", "pronto1", "a1", "a2"])

    def test_limpeza_periodica_tira_so_os_traduzidos(self):
        from baixador.traducao.gerenciador import GerenciadorTraducao
        g = GerenciadorTraducao()
        t = g._faixa(Path("/x/A/1"))
        t.itens = [{"rel": f"A/{e}", "estado": e} for e in ("pronto", "fila", "falhou", "aguardando")]
        t._pastas, t.estado = [Path("/x/A")] * 4, "executando"
        g.limpar_prontos_periodico(0.05)
        time.sleep(0.4)
        self.assertEqual([i["estado"] for i in t.itens if not i.get("oculto")], ["fila", "falhou", "aguardando"])


if __name__ == "__main__":
    unittest.main()
