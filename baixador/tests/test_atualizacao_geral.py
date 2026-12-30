import threading
import time
import unittest

from baixador.servidor.atualizacao_geral import AtualizacaoGeral


class ManualFalso:
    """Imita só o que a fila olha: o automático ocupa o navegador por um tempo e some."""

    def __init__(self, duracao=0.15):
        self.automatico_ativo = False
        self.salvando = False
        self.estado = "ocioso"
        self.log = []
        self.fechou = 0
        self.duracao = duracao
        self.simultaneas = 0
        self.max_simultaneas = 0
        self.fim = threading.Event()

    def fechar_navegador(self):
        self.fechou += 1
        self.fim.set()


def montar(obras, duracao=0.15, falha=None):
    manual = ManualFalso(duracao)
    chamadas = []
    contagem = {o["nome"]: o["capitulos"] for o in obras}

    def iniciar(dados):
        if falha and dados["obra"] in falha:
            return falha[dados["obra"]]
        chamadas.append(dict(dados))
        manual.automatico_ativo = True
        manual.estado = "aguardando"
        manual.simultaneas += 1
        manual.max_simultaneas = max(manual.max_simultaneas, manual.simultaneas)
        manual.fim.clear()

        def corre():
            manual.fim.wait(manual.duracao)
            manual.log.append(f"Terminei {dados['obra']}")
            contagem[dados["obra"]] += 2
            manual.simultaneas -= 1
            manual.automatico_ativo = False
            manual.estado = "ocioso"
        threading.Thread(target=corre, daemon=True).start()
        return None

    def listar(todas=False):
        return [{**o, "capitulos": contagem[o["nome"]]} for o in obras if todas or o.get("ligada", True)]

    return AtualizacaoGeral(manual, listar, iniciar, passo_s=0.01), manual, chamadas


def esperar(g, limite=10):
    fim = time.monotonic() + limite
    while g.rodando() and time.monotonic() < fim:
        time.sleep(0.02)
    assert not g.rodando()


OBRAS = [
    {"nome": "A", "ultima_url": "https://s.x/a/chapter-3", "capitulos": 3},
    {"nome": "B", "ultima_url": "https://s.x/b/chapter-9", "capitulos": 9},
    {"nome": "C", "ultima_url": "", "capitulos": 1},
]


class AtualizacaoGeralTeste(unittest.TestCase):
    def test_uma_obra_por_vez_com_os_mesmos_dados_do_botao_individual(self):
        g, manual, chamadas = montar(OBRAS)
        self.assertIsNone(g.iniciar({"pasta": "/p", "navegador": "auto", "espera": 30}))
        esperar(g)
        self.assertEqual([c["obra"] for c in chamadas], ["A", "B"])
        self.assertEqual(manual.max_simultaneas, 1)
        for c, o in zip(chamadas, OBRAS):
            self.assertEqual((c["url"], c["continuar"], c["atualizar"], c["pasta"], c["numero"]), (o["ultima_url"], True, True, "/p", ""))
        e = g.instantaneo()
        self.assertEqual((e["total"], e["feitas"], e["sem_endereco"]), (2, 2, ["C"]))
        self.assertEqual([(r["obra"], r["status"], r["novos"]) for r in e["resultados"]], [("A", "ok", 2), ("B", "ok", 2)])

    def test_limpar_tira_o_resultado_so_com_a_fila_parada(self):
        g, manual, _ = montar(OBRAS)
        g.iniciar({"pasta": "/p"})
        self.assertFalse(g.limpar(), "rodando: não limpa")
        esperar(g)
        self.assertTrue(g.limpar())
        e = g.instantaneo()
        self.assertEqual((e["resultados"], e["sem_endereco"]), ([], []))

    def test_fila_segue_ordem_alfabetica_sem_depender_da_biblioteca(self):
        obras = [{"nome": n, "ultima_url": f"https://s.x/{n}/chapter-1", "capitulos": 1} for n in ("Zeta", "Órbita", "alfa")]
        g, _, chamadas = montar(obras, duracao=0.01)
        g.iniciar({"pasta": "/p"})
        esperar(g)
        self.assertEqual([c["obra"] for c in chamadas], ["alfa", "Órbita", "Zeta"])

    def test_erro_de_uma_obra_nao_para_as_outras(self):
        g, manual, chamadas = montar(OBRAS, falha={"A": "Informe a pasta de destino."})
        g.iniciar({"pasta": "/p"})
        esperar(g)
        e = g.instantaneo()
        self.assertEqual([c["obra"] for c in chamadas], ["B"])
        self.assertEqual([(r["obra"], r["status"]) for r in e["resultados"]], [("A", "erro"), ("B", "ok")])

    def test_obra_desligada_fica_de_fora_e_nao_ha_duas_filas(self):
        obras = [{**OBRAS[0], "ligada": False}, OBRAS[1]]
        g, manual, chamadas = montar(obras, duracao=0.3)
        self.assertIsNone(g.iniciar({"pasta": "/p"}))
        self.assertIn("andamento", g.iniciar({"pasta": "/p"}))
        esperar(g)
        self.assertEqual([c["obra"] for c in chamadas], ["B"])

    def test_nao_comeca_com_navegador_em_uso(self):
        g, manual, _ = montar(OBRAS)
        manual.estado = "aguardando"
        self.assertIn("em uso", g.iniciar({"pasta": "/p"}))
        self.assertFalse(g.rodando())

    def test_cancelar_fecha_o_automatico_e_nao_comeca_a_proxima(self):
        g, manual, chamadas = montar(OBRAS, duracao=30)
        g.iniciar({"pasta": "/p"})
        time.sleep(0.2)
        self.assertTrue(g.cancelar())
        esperar(g)
        e = g.instantaneo()
        self.assertEqual([c["obra"] for c in chamadas], ["A"])
        self.assertTrue(e["cancelada"])
        self.assertEqual(manual.fechou >= 1, True)
        self.assertEqual(e["resultados"][0]["status"], "cancelada")

    def test_sem_nenhuma_obra_com_endereco(self):
        g, _, _ = montar([OBRAS[2]])
        self.assertIn("Nenhuma obra", g.iniciar({"pasta": "/p"}))


    def test_resultado_de_cada_obra_vai_ao_callback_e_a_fila_aparece_no_estado(self):
        g, manual, _ = montar(OBRAS)
        recebidos, filas = [], []
        g._ao_terminar = lambda *a: (recebidos.append(a), filas.append(list(g.instantaneo()["fila"])))
        g.iniciar({"pasta": "/p"})
        esperar(g)
        self.assertEqual(recebidos, [("A", "ok", "Terminei A", 2), ("B", "ok", "Terminei B", 2)])
        self.assertEqual(filas[0], ["A", "B"])
        self.assertEqual(g.instantaneo()["fila"], ["A", "B"])


if __name__ == "__main__":
    unittest.main()


# ---------------------------------------------------------------- rota real (servidor + biblioteca + modo privado)
import json
import tempfile
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from baixador.biblioteca import acervo, busca, historico, lidos, organizacao, privado
from baixador.servidor.notebook import criar_servidor
from baixador.tests.test_web_ia_lotes import criar


class ManualRegistra(ManualFalso):
    """Em vez de abrir navegador, guarda o que `manual.automatico` recebeu (é a chamada que o botão individual também faz)."""

    def __init__(self):
        super().__init__(0.05)
        self.recebidos = []

    def automatico(self, url, pasta, navegador, caminho, perfil, **kw):
        self.recebidos.append({"url": url, "pasta": pasta, "perfil": perfil, **kw})
        self.automatico_ativo = True
        threading.Timer(0.1, lambda: setattr(self, "automatico_ativo", False)).start()


class RotaGeral(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory(); self.addCleanup(self._t.cleanup)
        d = Path(self._t.name); self.raiz = d / "lib"
        for a, n in ((historico, "h.json"), (lidos, "l.json"), (busca, "b.db")):
            p = mock.patch.object(a, "ARQUIVO", d / n); p.start(); self.addCleanup(p.stop)
        p = mock.patch("baixador.nucleo.ambiente.ler_env", return_value={"SENHA_PRIVADO": "segredo"}); p.start(); self.addCleanup(p.stop)
        for obra in ("Publica", "Secreta", "SemUrl"):
            criar(self.raiz, obra, 1, obra[:1].lower() * 8)
            if obra != "SemUrl":
                organizacao.gravar_meta(self.raiz / obra / "Capitulo 1", obra, "1", "", f"https://site.x/{obra}/chapter-1")
        acervo.esquecer_versao()
        privado.fechar(); privado._estado.update(bloqueado_ate=0.0, erros=0.0)
        self.addCleanup(privado.fechar)
        self.manual = ManualRegistra()
        self.srv = criar_servidor("tok", 0, manual=self.manual, raiz=self.raiz); self.porta = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start(); self.addCleanup(self.srv.server_close); self.addCleanup(self.srv.shutdown)

    def req(self, caminho, corpo=None):
        r = urllib.request.Request(f"http://127.0.0.1:{self.porta}{caminho}?t=tok", data=None if corpo is None else json.dumps(corpo).encode(), headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(r) as x:
                return x.status, json.loads(x.read() or b"{}")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def esperar(self):
        fim = time.monotonic() + 15
        while time.monotonic() < fim:
            e = self.req("/api/atualizacao-geral")[1]
            if not e["rodando"] and e["resultados"]:
                return e
            time.sleep(0.1)
        self.fail("não terminou")

    def test_obras_ocultas_ficam_de_fora_e_cada_uma_entra_como_no_botao_individual(self):
        self.assertEqual(self.req("/api/privado/marcar", {"pasta": "Secreta", "privado": True})[0], 200)
        self.assertEqual(self.req("/api/atualizacao-geral/iniciar", {"pasta": ""})[0], 400)
        c, _ = self.req("/api/atualizacao-geral/iniciar", {"pasta": str(self.raiz), "espera": 30, "navegador": "auto"})
        self.assertEqual(c, 200)
        e = self.esperar()
        self.assertEqual([r["obra"] for r in e["resultados"]], ["Publica"])           # Secreta (oculta) nunca é tocada; SemUrl não tem endereço
        self.assertEqual(e["sem_endereco"], ["SemUrl"])
        recebido = self.manual.recebidos[0]
        self.assertEqual((recebido["url"], recebido["pular_primeiro"], recebido["continuar"], recebido["organizar"]["obra"]),
                         ("https://site.x/Publica/chapter-1", True, True, "Publica"))

    def test_obra_desligada_na_aba_fica_de_fora(self):
        self.req("/api/verificacao/config", {"desligadas": ["Publica"]})
        self.addCleanup(self.req, "/api/verificacao/config", {"desligadas": []})
        self.assertEqual(self.req("/api/atualizacao-geral/iniciar", {"pasta": str(self.raiz)})[0], 200)
        self.assertEqual([r["obra"] for r in self.esperar()["resultados"]], ["Secreta"])    # Publica desligada; Secreta está visível (não foi marcada)


# ---------------------------------------------------------------- endereço do leitor no celular (compartilhável por chave)
from baixador.servidor.celular import ServidorCelular


class EnderecoDoLeitor(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory(); self.addCleanup(self._t.cleanup)
        self.cel = ServidorCelular(Path(self._t.name), "chavechavechave", 0, "127.0.0.1")
        threading.Thread(target=self.cel.serve_forever, daemon=True).start()
        self.addCleanup(self.cel.server_close); self.addCleanup(self.cel.shutdown)

    def get(self, caminho, cab=None):
        class SemRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k):
                return None
        r = urllib.request.Request(f"http://127.0.0.1:{self.cel.porta}{caminho}", headers=cab or {})
        try:
            with urllib.request.build_opener(SemRedirect).open(r) as x:
                return x.status, x.read(), x.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers

    def test_sem_chave_negado_com_chave_na_url_abre_direto_e_poe_a_chave_na_pagina(self):
        self.assertEqual(self.get("/leitor?c=Obra/Cap")[0], 401)
        self.assertEqual(self.get("/leitor?c=Obra/Cap&k=errada")[0], 401)
        cod, corpo, cab = self.get("/leitor?c=Obra/Cap&k=chavechavechave")
        self.assertEqual(cod, 200)                                   # sem redirecionar: a chave fica no endereço copiável
        self.assertIn(b'name="baixador-chave" content="chavechavechave"', corpo)
        self.assertIn("bk=chavechavechave", cab["Set-Cookie"])
        self.assertEqual(self.get("/leitor?c=Obra/Cap", {"Cookie": "bk=chavechavechave"})[0], 200)
        self.assertNotIn(b"baixador-token", corpo)                    # nunca o token do administrador

    def test_outras_paginas_continuam_tirando_a_chave_do_endereco(self):
        cod, _, cab = self.get("/estatico/layout.js?k=chavechavechave")
        self.assertEqual(cod, 303)
