"""Obras diferentes traduzindo ao mesmo tempo, cada uma na sua fila."""
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from baixador.traducao import executor
from baixador.traducao.gerenciador import GerenciadorTraducao


def esperar(cond, s=5.0):
    fim = time.monotonic() + s
    while time.monotonic() < fim:
        if cond():
            return True
        time.sleep(0.01)
    return False


class Base(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.raiz = Path(t.name)
        for obra in ("Obra A", "Obra B", "Obra C"):
            for c in (1, 2, 3):
                (self.raiz / obra / f"Capitulo {c}").mkdir(parents=True)
        self.soltar = threading.Event()
        self.rodando, self.maximo, self.ordem, self.comecou = set(), 0, [], {}
        self.lock = threading.Lock()
        for p in (mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}),
                  mock.patch.object(executor, "ambiente_do_node", return_value={"TRANSLATION_ENGINE": "local"}),
                  mock.patch.object(executor.TarefaTraducao, "_capitulo", lambda tarefa, indice, pasta, env: self._falso(tarefa, indice, pasta, env)),
                  mock.patch.object(executor.TarefaTraducao, "_liberar", lambda t, pasta: setattr(t, "prontos", t.prontos + 1)),
                  mock.patch.object(executor.historico, "anotar_capitulo", lambda *a, **k: None)):
            p.start()
            self.addCleanup(p.stop)

    def _falso(self, tarefa, indice, pasta, env):
        rel = f"{pasta.parent.name}/{pasta.name}"
        with self.lock:
            self.rodando.add(rel)
            self.maximo = max(self.maximo, len(self.rodando))
            self.ordem.append(rel)
            self.comecou.setdefault(rel, threading.Event()).set()
        try:
            self.soltar.wait(5)
        finally:
            with self.lock:
                self.rodando.discard(rel)
        if tarefa._parar.is_set() or tarefa._parar_item.is_set():
            return "cancelado", {}
        return "pronto", {"falas": 1}

    def caps(self, obra, *nums):
        return [self.raiz / obra / f"Capitulo {n}" for n in nums]

    def evento(self, rel):
        with self.lock:
            return self.comecou.setdefault(rel, threading.Event())


class Simultaneas(Base):
    def test_obra_nova_entra_com_outra_rodando_e_as_duas_andam_juntas(self):
        g = GerenciadorTraducao(simultaneas=2)
        g.adicionar(self.caps("Obra A", 1, 2), cfg={"motor": "local"})
        self.assertTrue(self.evento("Obra A/Capitulo 1").wait(5))
        g.adicionar(self.caps("Obra B", 1), cfg={"motor": "local"})                 # antes: "Já existe uma tradução em andamento"
        self.assertTrue(self.evento("Obra B/Capitulo 1").wait(5))                   # começou sem esperar a obra A terminar
        self.assertEqual({"Obra A/Capitulo 1", "Obra B/Capitulo 1"}, self.rodando)
        self.soltar.set()
        self.assertTrue(esperar(lambda: g.instantaneo()["estado"] != "executando"))
        f = g.instantaneo()
        self.assertEqual({o["obra"]: o["prontos"] for o in f["obras"]}, {"Obra A": 2, "Obra B": 1})

    def test_itens_ficam_separados_por_obra(self):
        g = GerenciadorTraducao(simultaneas=2)
        g.adicionar(self.caps("Obra A", 1, 2) + self.caps("Obra B", 1), cfg={"motor": "local"})
        self.assertTrue(esperar(lambda: len(g.instantaneo()["obras"]) == 2))
        self.soltar.set()
        self.assertTrue(esperar(lambda: g.instantaneo()["estado"] != "executando"))
        f = g.instantaneo()
        for i in f["itens"]:
            self.assertEqual(i["rel"].split("/")[0], i["obra"])                     # nenhum capítulo na obra errada
        self.assertEqual(sorted(i["rel"] for i in f["itens"]), ["Obra A/Capitulo 1", "Obra A/Capitulo 2", "Obra B/Capitulo 1"])
        self.assertEqual(f["prontos"], 3)

    def test_limite_de_vagas_vale_para_todas_as_obras_juntas(self):
        g = GerenciadorTraducao(simultaneas=2)
        for obra in ("Obra A", "Obra B", "Obra C"):
            g.adicionar(self.caps(obra, 1, 2), cfg={"motor": "local"})
        self.assertTrue(esperar(lambda: len(self.rodando) == 2))
        time.sleep(0.3)
        self.assertEqual(len(self.rodando), 2)                                       # a terceira espera a vez
        esperando = [i for i in g.instantaneo()["itens"] if i["estado"] == "fila" and "vaga" in i["etapa"]]
        self.assertTrue(esperando)
        self.soltar.set()
        self.assertTrue(esperar(lambda: g.instantaneo()["estado"] != "executando"))
        self.assertLessEqual(self.maximo, 2)
        self.assertEqual(g.instantaneo()["prontos"], 6)

    def test_ordem_dentro_da_obra_e_cancelar_uma_nao_para_a_outra(self):
        g = GerenciadorTraducao(simultaneas=2)
        g.adicionar(self.caps("Obra A", 1, 2, 3), cfg={"motor": "local"})
        g.adicionar(self.caps("Obra B", 1, 2), cfg={"motor": "local"})
        self.assertTrue(esperar(lambda: len(self.rodando) == 2))
        g.parar("Obra A")
        self.soltar.set()
        self.assertTrue(esperar(lambda: g.instantaneo()["estado"] != "executando"))
        por = {o["obra"]: o for o in g.instantaneo()["obras"]}
        self.assertEqual(por["Obra B"]["prontos"], 2)                                # B terminou normalmente
        self.assertEqual(por["Obra A"]["prontos"], 0)
        a = [i["estado"] for i in g.instantaneo()["itens"] if i["obra"] == "Obra A"]
        self.assertTrue(all(e == "cancelado" for e in a), a)
        self.assertEqual([r for r in self.ordem if r.startswith("Obra B")], ["Obra B/Capitulo 1", "Obra B/Capitulo 2"])

    def test_cancelar_item_vai_para_a_obra_certa(self):
        g = GerenciadorTraducao(simultaneas=1)
        g.adicionar(self.caps("Obra A", 1), cfg={"motor": "local"})
        g.adicionar(self.caps("Obra B", 1, 2), cfg={"motor": "local"})
        self.assertTrue(esperar(lambda: self.rodando))
        self.assertEqual(g.cancelar_item("Obra B/Capitulo 2"), "fila")
        self.assertEqual(g.cancelar_item("Obra Z/Capitulo 1"), "")
        self.soltar.set()
        self.assertTrue(esperar(lambda: g.instantaneo()["estado"] != "executando"))
        self.assertNotIn("Obra B/Capitulo 2", self.ordem)

    def test_rels_e_tentar_de_novo_e_limpar(self):
        g = GerenciadorTraducao(simultaneas=2)
        g.adicionar(self.caps("Obra A", 1) + self.caps("Obra B", 1), cfg={"motor": "local"})
        self.assertTrue(esperar(lambda: len(self.rodando) == 2))
        self.assertEqual(g.rels_ativos(), {"Obra A/Capitulo 1", "Obra B/Capitulo 1"})
        self.soltar.set()
        self.assertTrue(esperar(lambda: g.instantaneo()["estado"] != "executando"))
        self.assertEqual(g.limpar_registros(["pronto"]), 2)
        self.assertEqual(g.instantaneo()["obras"], [])                               # obras sem nada para mostrar somem do painel
        with self.assertRaises(executor.ErroTraducao):
            g.limpar_registros([])
        with self.assertRaises(executor.ErroTraducao):
            g.tentar_novamente("")


class Persistencia(Base):
    def test_fila_de_varias_obras_volta_como_interrompida_em_cada_obra(self):
        arquivo = self.raiz / "dados" / "fila.json"
        arquivo.parent.mkdir()
        g = GerenciadorTraducao(simultaneas=1)
        g.usar_arquivo_fila(arquivo, self.raiz)
        g.adicionar(self.caps("Obra A", 1, 2), cfg={"motor": "local"})
        g.adicionar(self.caps("Obra B", 1), cfg={"motor": "local"})
        self.assertTrue(esperar(lambda: self.rodando))
        self.assertTrue(esperar(lambda: arquivo.is_file() and len(json.loads(arquivo.read_text(encoding="utf-8"))["itens"]) == 3))
        dados = json.loads(arquivo.read_text(encoding="utf-8"))
        self.assertEqual(dados["versao"], 2)
        self.assertTrue(all(i["motor"] == "local" for i in dados["itens"]))
        g.gravar_agora()
        # "fechou o programa": outro gerenciador lê o arquivo
        g2 = GerenciadorTraducao(simultaneas=1)
        self.assertEqual(g2.usar_arquivo_fila(arquivo, self.raiz), 3)
        f = g2.instantaneo()
        self.assertEqual(f["estado"], "ocioso")
        self.assertEqual({(i["obra"], i["estado"]) for i in f["itens"]}, {("Obra A", "interrompido"), ("Obra B", "interrompido")})
        self.assertEqual(len(f["obras"]), 2)
        self.soltar.set()
        g.parar()
        self.assertTrue(esperar(lambda: g.instantaneo()["estado"] != "executando"))

    def test_arquivo_antigo_sem_motor_por_item_continua_valendo(self):
        arquivo = self.raiz / "fila.json"
        arquivo.write_text(json.dumps({"versao": 2, "motor": "local", "modelo": "x", "itens": [{"rel": "Obra A/Capitulo 1"}, {"rel": "Obra B/Capitulo 2", "etapa": "Etapa 4"}]}), encoding="utf-8")
        g = GerenciadorTraducao()
        self.assertEqual(g.usar_arquivo_fila(arquivo, self.raiz), 2)
        self.assertEqual(g.retomar(), 2)
        self.assertTrue(esperar(lambda: len(self.rodando) == 2))
        self.soltar.set()
        self.assertTrue(esperar(lambda: g.instantaneo()["estado"] != "executando"))
        self.assertEqual(g.instantaneo()["prontos"], 2)


if __name__ == "__main__":
    unittest.main()
