import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from baixador.biblioteca import acervo
from baixador.servidor.notebook import Manipulador
from baixador.tests.test_web_ia_lotes import criar
from baixador.traducao import executor, web_ia


def _traduzido(pasta):
    (pasta / "traducao.json").write_text(json.dumps({"formato": 2, "counts": {"ok": 3, "erro": 0}, "paginas": []}), encoding="utf-8")


class Base(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.raiz = Path(self._t.name) / "obras"
        self.arq = Path(self._t.name) / "dados" / "fila.json"
        self.addCleanup(self._t.cleanup)
        self.rels = {n: criar(self.raiz, "Obra A", n, f"{n:08x}", preparado=False) for n in range(1, 7)}
        _traduzido(self.raiz / self.rels[6])                       # o 6 já está traduzido: nunca pode ser tocado
        self.t = executor.TarefaTraducao()
        self.t.usar_arquivo_fila(self.arq, self.raiz)
        self.chamadas, self.solta = [], threading.Event()
        for p in (mock.patch.object(executor, "disponibilidade", return_value={"pronto": True}), mock.patch.object(executor, "ambiente_do_node", return_value={}),
                  mock.patch.object(executor.config, "ler", return_value={"motor": "local", "modelo": "m"}), mock.patch.object(self.t, "_liberar"),
                  mock.patch.object(self.t, "_capitulo", side_effect=self._capitulo)):
            p.start(); self.addCleanup(p.stop)
        self.stub = SimpleNamespace(server=SimpleNamespace(raiz=self.raiz, traducao=self.t), respostas=[])
        self.stub._negar = lambda c, m: self.stub.respostas.append((c, m))
        self.stub._json = lambda c, d: self.stub.respostas.append((c, d))

    def _capitulo(self, indice, pasta, env):
        self.chamadas.append(pasta.name)
        self.t._item(indice, etapa="OCR (3/10)")
        self.solta.wait(5)
        _traduzido(pasta)
        return ("pronto", {"falas": 1, "contagens": {}})

    def rodada(self, limite=None):
        self.stub.respostas.clear()
        corpo = {"lote": "pendentes", "obra": "Obra A"}
        if limite is not None:
            corpo["limite"] = limite
        Manipulador._traduzir(self.stub, corpo)
        return self.stub.respostas[-1]

    def fila(self):
        return [i["rel"].split("/")[-1] for i in self.t.itens]


class Rodadas(Base):
    def test_limite_traduz_so_os_proximos_e_continua_na_rodada_seguinte(self):
        cod, r = self.rodada(2)
        self.assertEqual((cod, r["conjuntos"], r["restantes"]), (200, 2, 3))
        self.assertEqual(self.fila(), ["Capitulo 1", "Capitulo 2"])               # os mais antigos
        cod, r = self.rodada(2)                                                  # 1 e 2 ainda na fila: a rodada seguinte pega 3 e 4, sem repetir
        self.assertEqual((cod, r["conjuntos"], r["restantes"]), (200, 2, 1))
        self.assertEqual(self.fila(), ["Capitulo 1", "Capitulo 2", "Capitulo 3", "Capitulo 4"])
        self.solta.set(); self.t._thread.join(10)
        acervo.esquecer_versao()                                                 # o _liberar real faz isto ao terminar cada capítulo
        cod, r = self.rodada(2)                                                  # 1–4 concluídos: sobra o 5
        self.assertEqual((cod, r["conjuntos"], r["restantes"]), (200, 1, 0))
        self.t._thread.join(10)
        self.assertEqual(sorted(set(self.chamadas)), [f"Capitulo {n}" for n in range(1, 6)])
        self.assertNotIn("Capitulo 6", self.chamadas, "traduzido não é refeito")
        acervo.esquecer_versao()
        self.assertEqual(self.rodada(2)[0], 404)                                 # nada mais a fazer
        self.assertEqual(self.chamadas.count("Capitulo 1"), 1)

    def test_sem_limite_continua_pegando_tudo(self):
        self.solta.set()
        cod, r = self.rodada()
        self.t._thread.join(10)
        self.assertEqual((cod, r["conjuntos"]), (200, 5))

    def test_limite_invalido_e_recusado(self):
        for v in (0.5, -1, "a", True, 99999):
            self.assertEqual(self.rodada(v)[0], 400, v)
        self.assertEqual(self.t.itens, [])


class Retomada(Base):
    def _fecha_de_repente(self):
        """Fila.json como ficou no disco quando o programa caiu (a thread antiga é só abandonada)."""
        return json.loads(self.arq.read_text(encoding="utf-8"))

    def test_queda_no_meio_guarda_fila_e_etapa_e_retoma_sem_repetir(self):
        self.rodada(3)
        t0 = time.time()
        while "Capitulo 1" not in self.chamadas and time.time() - t0 < 5:
            time.sleep(0.02)
        time.sleep(2.2)                                                           # a etapa só é regravada a cada 2 s
        self.t._item(0, etapa="Traduzindo (4/9)")
        salvo = self._fecha_de_repente()
        self.assertEqual(salvo["versao"], 2)
        self.assertEqual([i["rel"] for i in salvo["itens"]], [self.rels[n] for n in (1, 2, 3)])
        self.assertEqual(salvo["itens"][0]["etapa"], "Traduzindo")
        # "notebook desligou": processo novo, mesmo arquivo
        novo = executor.TarefaTraducao()
        self.assertEqual(novo.usar_arquivo_fila(self.arq, self.raiz), 3)
        info = novo.instantaneo()["itens"]
        self.assertEqual({i["estado"] for i in info}, {"interrompido"})
        self.assertIn("parou em: Traduzindo", info[0]["etapa"])
        _traduzido(self.raiz / self.rels[1])                                      # o 1 terminou antes da queda e já está no disco
        chamadas = []
        with mock.patch.object(novo, "_capitulo", side_effect=lambda i, p, e: (chamadas.append(p.name), _traduzido(p), ("pronto", {"falas": 1, "contagens": {}}))[2]), \
                mock.patch.object(novo, "_liberar"):
            novo.retomar()
            novo._thread.join(10)
        self.solta.set()                                                          # só agora a thread "morta" do processo antigo é liberada
        self.assertEqual(sorted(chamadas), ["Capitulo 2", "Capitulo 3"])              # o 1 já estava pronto no disco: não é refeito
        self.assertEqual(len(chamadas), len(set(chamadas)), "nenhum capítulo duas vezes")
        self.assertFalse(self.arq.exists(), "fila vazia some do disco")

    def test_falha_fica_guardada_e_da_para_tentar_de_novo_depois_de_reiniciar(self):
        with mock.patch.object(self.t, "_capitulo", return_value=("falhou", {"mensagem": "motor caiu"})):
            self.t.adicionar([self.raiz / self.rels[1]])
            self.t._thread.join(10)
        self.assertEqual(self._fecha_de_repente()["itens"][0]["estado"], "falhou")
        novo = executor.TarefaTraducao(); novo.usar_arquivo_fila(self.arq, self.raiz)
        it = novo.instantaneo()["itens"][0]
        self.assertEqual((it["estado"], "motor caiu" in it.get("motivo", "motor caiu")), ("falhou", True))
        chamadas = []
        with mock.patch.object(novo, "_capitulo", side_effect=lambda i, p, e: (chamadas.append(p.name), ("pronto", {"falas": 1, "contagens": {}}))[1]), mock.patch.object(novo, "_liberar"):
            self.assertEqual(novo.tentar_novamente(), 1)
            novo._thread.join(10)
        self.assertEqual(chamadas, ["Capitulo 1"])

    def test_gravacao_forca_disco(self):
        with mock.patch("baixador.nucleo.duravel.os.fsync") as f:
            self.rodada(1)
        self.assertTrue(f.called)
        self.solta.set(); self.t._thread.join(10)


class IaWebImportados(unittest.TestCase):
    def test_servidor_nao_prepara_de_novo_o_que_ja_tem_textos(self):
        with tempfile.TemporaryDirectory() as d:
            raiz = Path(d)
            rel = criar(raiz, "Obra A", 1, "aaaaaaa1", preparado=True)
            stub = SimpleNamespace(server=SimpleNamespace(raiz=raiz, traducao=executor.TarefaTraducao()), respostas=[])
            stub._negar = lambda c, m: stub.respostas.append((c, m)); stub._json = lambda c, x: stub.respostas.append((c, x))
            Manipulador._traduzir(stub, {"motor": "web", "rels": [rel]})
            self.assertEqual(stub.respostas[-1][0], 409)
            self.assertEqual(stub.server.traducao.itens, [])


if __name__ == "__main__":
    unittest.main()
