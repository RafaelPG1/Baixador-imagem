"""Fila "Baixar depois" da aba Baixar (usa a fila de comandos): espera, pausa, lista manual, ajustes e reabertura."""
import unittest
from unittest import mock

from baixador.tests.test_comandos import Base as _Base

AJUSTES = {"navegador": "brave", "pasta": "/tmp/destino", "traduzir": True}


class FilaDownload(_Base):
    def novo(self, *a, **k):
        g = super().novo(*a, **k)
        g._ligar_relogio = lambda: None                      # o teste dá os passos na mão
        g._iniciar_auto = lambda d: self.auto.append(d)
        return g

    def principal_concluido(self):
        self.manual.automatico_ativo = False
        self.manual.concluidos = getattr(self.manual, "concluidos", 0) + 1

    def por(self, ident="fila0001", obra="Nova", ajustes=AJUSTES):
        return self.g.enviar({"id": ident, "tipo": "adicionar_obra", "quando": "fila",
                              "params": {"url": "https://ex.com/c-1", "obra": obra, "limite": 3}}, False, ajustes)

    def test_espera_o_atual_e_usa_os_ajustes_da_tela(self):
        self.manual.automatico_ativo = True
        self.assertEqual(self.por()[0], 200)
        self.g._passo_do_relogio()
        self.assertEqual(self.auto, [])
        self.principal_concluido()
        self.g._passo_do_relogio()
        d = self.auto[0]
        self.assertEqual((d["navegador"], d["pasta"], d["traduzir"], d["limite"], d["continuar"]), ("brave", "/tmp/destino", True, 3, True))

    def test_pausa_so_segura_pedidos_do_notebook(self):
        self.manual.automatico_ativo = True
        self.por()
        self.principal_concluido()
        self.g._marca = self.manual.concluidos; self.g.liberada = True
        self.g.pausar()
        self.g._passo_do_relogio()
        self.assertEqual(self.auto, [])
        self.assertTrue(self.g.fila_downloads()["pausada"])
        self.g.retomar(); self.g._passo_do_relogio()
        self.assertEqual(len(self.auto), 1)

    def test_nao_apaga_lista_manual_por_baixar(self):
        self.manual.lista_manual = True
        self.manual.colecao = mock.Mock(para_tela=lambda: [{"salva": False}])
        self.por()
        self.principal_concluido()
        self.g._passo_do_relogio()
        self.assertEqual(self.auto, [])
        self.assertTrue(self.g.fila_downloads()["segurada_pela_lista"])

    def test_obra_privada_fechada_nao_entra(self):
        self.assertEqual(self.por(obra="Secreta")[0], 404)

    def test_reabrir_o_programa_comeca_pausada(self):
        arq = self.dir / "c.json"
        self.g = self.novo(arq)
        self.manual.automatico_ativo = True
        self.por()
        self.assertTrue(self.novo(arq).pausada)

    def test_adicionar_com_o_notebook_livre_nao_inicia(self):
        self.manual.concluidos = 3                            # downloads antigos não contam
        self.por()
        for _ in range(3):
            self.g._passo_do_relogio()
        self.assertEqual(self.auto, [])
        self.assertTrue(self.g.fila_downloads()["aguardando_principal"])
        self.g.retomar(); self.g._passo_do_relogio()
        self.assertEqual(self.auto, [], "continuar não dispensa o download principal")
        self.principal_concluido(); self.g._passo_do_relogio()
        self.assertEqual(len(self.auto), 1)

    def test_segue_na_ordem_e_fecha_o_navegador_que_o_automatico_deixou(self):
        self.por("fila0001", "A"); self.por("fila0002", "B")
        self.principal_concluido()
        self.manual.estado, self.manual.sobra_do_auto = "aguardando", True
        self.g._passo_do_relogio()
        self.assertEqual((self.manual.fechou, self.auto), (1, []))
        self.manual.estado, self.manual.sobra_do_auto = "fechado", False
        self.g._iniciar_auto = lambda d: (self.auto.append(d), setattr(self.manual, "automatico_ativo", True))
        self.g._passo_do_relogio(); self.g._passo_do_relogio()
        self.assertEqual([d["obra"] for d in self.auto], ["A"])
        self.principal_concluido(); self.g._passo_do_relogio(); self.g._passo_do_relogio()
        self.assertEqual([d["obra"] for d in self.auto], ["A", "B"])

    def test_navegador_aberto_pela_pessoa_nao_e_fechado(self):
        self.por()
        self.principal_concluido()
        self.manual.estado = "aguardando"
        self.g._passo_do_relogio()
        self.assertEqual((self.manual.fechou, self.auto), (0, []))

    def test_limpar_fila_e_historico_sem_parar_o_que_baixa(self):
        self.por("fila0001", "A"); self.por("fila0002", "B")
        a = next(c for c in self.g._cmds if c["id"] == "fila0001")
        a["estado"] = "executando"
        self.assertEqual(self.g.limpar("fila"), 1)
        self.assertEqual([c["id"] for c in self.g.fila_downloads()["itens"]], ["fila0001"])
        self.assertEqual((a["estado"], self.manual.fechou), ("executando", 0))
        a["estado"] = "concluido"; a["fim"] = 2e12
        self.assertEqual(self.g.limpar("historico"), 1)
        self.assertEqual(self.g.fila_downloads()["itens"], [])


if __name__ == "__main__":
    unittest.main()
