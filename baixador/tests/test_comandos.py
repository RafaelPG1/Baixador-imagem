"""Comandos do celular: notebook livre/ocupado, fila, duplicados, cancelamento, obra privada, persistência, rotas HTTP e TXT."""
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from baixador.biblioteca import acervo, busca, historico, lidos, privado
from baixador.nucleo.erros import ErroBaixador
from baixador.servidor.celular import ServidorCelular
from baixador.servidor.comandos import GerenteComandos
from baixador.tests.test_web_ia_lotes import criar
from baixador.traducao.txt import txt_do_capitulo


class FakeManual:
    def __init__(self):
        self.automatico_ativo, self.estado, self.salvando = False, "ocioso", False
        self.log, self.pagina_info, self.fechou = [], {"titulo": "", "url": ""}, 0

    def fechar_navegador(self):
        self.fechou += 1                                    # o "fechar" da tela; o automático só para depois (liberar() no teste)


class FakeGeral:
    def __init__(self):
        self.ativo, self.cancelou, self.chamadas = False, 0, []
        self.estado = {"rodando": False, "total": 0, "feitas": 0, "obra": "", "resultados": [], "cancelada": False}

    def instantaneo(self):
        return {**self.estado, "rodando": self.ativo}

    def rodando(self):
        return self.ativo

    def iniciar(self, params, nomes=None):
        self.chamadas.append(nomes)
        if self.ativo:
            return "Já há uma atualização geral em andamento."
        self.ativo = True
        self.estado.update(total=1, feitas=0, obra=(nomes or ["?"])[0], resultados=[])
        return None

    def cancelar(self):
        self.cancelou += 1
        return True


class FakeTraducao:
    def __init__(self):
        self.itens, self.rodando, self.adicionadas, self.parou, self.cancelados = [], False, [], 0, []

    def instantaneo(self, desde=0):
        return {"estado": "executando" if self.rodando else "ocioso", "itens": [dict(i) for i in self.itens]}

    def rels_ativos(self):
        return {i["rel"] for i in self.itens if self.rodando and i["estado"] in ("fila", "traduzindo")}

    def adicionar(self, pastas):
        self.adicionadas.append(list(pastas))
        self.rodando = True
        for p in pastas:
            self.itens.append({"nome": p.name, "rel": f"{p.parent.name}/{p.name}", "estado": "fila", "etapa": "", "feitas": 0, "total": 100})

    def parar(self):
        self.parou += 1

    def cancelar_item(self, rel):
        self.cancelados.append(rel)
        return "fila"

    def terminar(self, estado="pronto"):
        self.rodando = False
        for i in self.itens:
            i["estado"] = estado


class Base(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory(); self.addCleanup(self._t.cleanup)
        d = Path(self._t.name); self.dir, self.raiz = d, d / "lib"
        for a, n in ((historico, "h.json"), (lidos, "l.json"), (busca, "b.db")):
            p = mock.patch.object(a, "ARQUIVO", d / n); p.start(); self.addCleanup(p.stop)
        p = mock.patch("baixador.nucleo.ambiente.ler_env", return_value={"SENHA_PRIVADO": "segredo"}); p.start(); self.addCleanup(p.stop)
        criar(self.raiz, "Publica", 1, "pppppppp"); criar(self.raiz, "Publica", 2, "pppppppq"); criar(self.raiz, "Secreta", 1, "ssssssss")
        p = mock.patch("baixador.servidor.comandos.seguranca.validar_url", side_effect=self._url); p.start(); self.addCleanup(p.stop)   # sem DNS nos testes
        privado.marcar(self.raiz, "Secreta", True)
        privado.fechar(); privado._tokens.clear(); privado._estado.update(bloqueado_ate=0.0, erros=0.0)
        acervo.esquecer_versao()
        self.manual, self.geral, self.trad = FakeManual(), FakeGeral(), FakeTraducao()
        self.auto = []
        self.g = self.novo()

    @staticmethod
    def _url(url):
        if not url.startswith(("http://", "https://")):
            raise ErroBaixador("Só são aceitas URLs http:// ou https://.")
        return url

    def novo(self, arquivo=None):
        g = GerenteComandos(self.raiz, self.manual, self.trad, self.geral, self.iniciar_auto, arquivo, passo_s=0.05)
        self.addCleanup(g.encerrar)
        return g

    def iniciar_auto(self, dados):
        self.auto.append(dados)
        self.manual.automatico_ativo, self.manual.estado = True, "procurando"
        self.manual.pagina_info = {"titulo": "Chapter 4", "url": dados["url"]}
        self.manual.log.append("Abrindo o site…")
        return None

    def liberar_navegador(self, linha="Concluído: 3 capítulos salvos."):
        self.manual.automatico_ativo, self.manual.estado = False, "fechado"
        self.manual.log.append(linha)

    ID = "cmd-%08d"

    def cmd(self, n, tipo, params, quando="agora", liberado=False, g=None):
        return (g or self.g).enviar({"id": self.ID % n, "tipo": tipo, "params": params, "quando": quando}, liberado)


class Execucao(Base):
    def test_livre_inicia_e_duplicado_nao_repete(self):
        st, r = self.cmd(1, "adicionar_obra", {"url": "https://site.com/obra/chapter-1/", "obra": "Nova", "limite": 5})
        self.assertEqual((st, r["comando"]["estado"]), (200, "executando"))
        self.assertEqual(len(self.auto), 1)
        self.assertEqual((self.auto[0]["pasta"], self.auto[0]["obra"], self.auto[0]["continuar"], self.auto[0]["limite"]), (str(self.raiz), "Nova", True, 5))
        st, r = self.cmd(1, "adicionar_obra", {"url": "https://site.com/obra/chapter-1/", "obra": "Nova", "limite": 5})   # o app reenviou (rede caiu)
        self.assertEqual((st, r["duplicado"]), (200, True)); self.assertEqual(len(self.auto), 1)
        self.liberar_navegador(); self.g._passo_do_relogio()
        e = self.g.estado()["comandos"][0]
        self.assertEqual((e["estado"], e["mensagem"]), ("concluido", "Concluído: 3 capítulos salvos."))

    def test_erro_no_log_vira_erro(self):
        self.cmd(1, "adicionar_obra", {"url": "https://site.com/o/1", "obra": "Nova"})
        self.liberar_navegador("Não consegui achar o botão de próximo."); self.g._passo_do_relogio()
        self.assertEqual(self.g.estado()["comandos"][0]["estado"], "erro")

    def test_ocupado_recusa_e_diz_o_que_roda(self):
        self.cmd(1, "adicionar_obra", {"url": "https://site.com/o/1", "obra": "Nova"})
        st, r = self.cmd(2, "buscar_novos", {"obra": "Publica"})
        self.assertEqual(st, 409)
        t = r["ocupacao"]["tarefas"][0]
        self.assertEqual((r["ocupacao"]["livre"], t["tipo"], t["obra"], t["capitulo"], t["origem"]), (False, "adicionar_obra", "Nova", "Chapter 4", "celular"))
        self.assertEqual(self.geral.chamadas, [])                                      # não começou nada
        self.assertEqual([c["id"] for c in self.g.estado()["comandos"]], [self.ID % 1])   # e o recusado não ficou registrado

    def test_navegador_do_notebook_ocupado_aparece_como_notebook(self):
        self.manual.estado = "aguardando"; self.manual.pagina_info = {"titulo": "Cap 9", "url": "x"}
        st, r = self.cmd(1, "buscar_novos", {})
        self.assertEqual((st, r["ocupacao"]["tarefas"][0]["tipo"], r["ocupacao"]["tarefas"][0]["origem"]), (409, "navegador", "notebook"))

    def test_traduzir_e_navegador_nao_se_bloqueiam(self):
        self.cmd(1, "adicionar_obra", {"url": "https://site.com/o/1", "obra": "Nova"})
        st, r = self.cmd(2, "traduzir", {"rels": ["Publica/Capitulo 1"]})
        self.assertEqual(st, 200)
        self.assertEqual(self.trad.adicionadas, [[self.raiz / "Publica/Capitulo 1"]])
        tipos = sorted(t["tipo"] for t in self.g.ocupacao()["tarefas"])
        self.assertEqual(tipos, ["adicionar_obra", "traduzir"])

    def test_traduzir_obra_toda_pega_so_os_pendentes_e_outra_obra_entra_junto(self):
        st, r = self.cmd(1, "traduzir", {"obra": "publica"})                           # ignora maiúsculas
        self.assertEqual(st, 200); self.assertEqual(len(self.trad.adicionadas[0]), 2)
        t = self.g.ocupacao()["tarefas"][0]
        self.assertEqual((t["tipo"], t["obra"], t["origem"]), ("traduzir", "Publica", "celular"))
        self.assertEqual(self.cmd(2, "traduzir", {"obra": "Outra"})[0], 422)             # obra que não existe
        criar(self.raiz, "Outra", 1, "oooooooo"); acervo.esquecer_versao()
        st, r = self.cmd(3, "traduzir", {"obra": "Outra"})
        self.assertEqual(st, 200)                                                       # outra obra não espera: cada obra tem a sua fila de tradução
        self.assertEqual(len(self.trad.adicionadas), 2)

    def test_traduzir_termina(self):
        self.cmd(1, "traduzir", {"rels": ["Publica/Capitulo 1"]})
        self.g._passo_do_relogio(); self.assertEqual(self.g.estado()["comandos"][0]["estado"], "executando")
        self.trad.terminar("pronto"); self.g._passo_do_relogio()
        e = self.g.estado()["comandos"][0]
        self.assertEqual((e["estado"], e["mensagem"]), ("concluido", "1 de 1 capítulo(s) traduzido(s)."))

    def test_validacao(self):
        self.assertEqual(self.g.enviar({"id": "curto", "tipo": "traduzir", "params": {"obra": "x"}})[0], 400)
        self.assertEqual(self.g.enviar({"id": self.ID % 1, "tipo": "apagar", "params": {}})[0], 400)
        self.assertEqual(self.cmd(2, "adicionar_obra", {"url": "ftp://x/y", "obra": "N"})[0], 400)
        self.assertEqual(self.cmd(3, "adicionar_obra", {"url": "https://x.com/1", "obra": "N", "limite": 9999})[0], 400)
        self.assertEqual(self.cmd(4, "adicionar_obra", {"url": "https://x.com/1"})[0], 400)
        self.assertEqual(self.cmd(5, "traduzir", {"rels": []})[0], 400)
        self.assertEqual(self.g.enviar({"id": self.ID % 6, "tipo": "traduzir", "params": {"obra": "x"}, "quando": "depois"})[0], 400)
        self.assertEqual(self.auto, [])


class FilaECancelamento(Base):
    def test_fila_espera_o_navegador_livre_e_nao_duplica(self):
        self.cmd(1, "adicionar_obra", {"url": "https://site.com/o/1", "obra": "A"})
        st, r = self.cmd(2, "buscar_novos", {"obra": "Publica"}, quando="fila")
        self.assertEqual((st, r["comando"]["estado"]), (200, "pendente"))
        st, r = self.cmd(3, "buscar_novos", {"obra": "Publica"}, quando="fila")           # mesma tarefa já pendente, outro id
        self.assertEqual((st, r["comando"]["id"]), (409, self.ID % 2))
        self.g._passo_do_relogio(); self.assertEqual(self.geral.chamadas, [])             # ainda ocupado
        self.liberar_navegador(); self.g._passo_do_relogio()                               # libera: o passo termina o 1º e inicia o 2º
        self.assertEqual(self.geral.chamadas, [["Publica"]])
        estados = {c["id"]: c["estado"] for c in self.g.estado()["comandos"]}
        self.assertEqual(estados, {self.ID % 1: "concluido", self.ID % 2: "executando"})
        self.geral.ativo = False; self.geral.estado["resultados"] = [{"obra": "Publica", "status": "ok", "mensagem": "", "novos": 2}]
        self.g._passo_do_relogio()
        e = {c["id"]: c for c in self.g.estado()["comandos"]}[self.ID % 2]
        self.assertEqual((e["estado"], e["mensagem"]), ("concluido", "2 capítulo(s) novo(s) em 1 obra(s)."))

    def test_cancelar_pendente_nunca_inicia(self):
        self.cmd(1, "adicionar_obra", {"url": "https://site.com/o/1", "obra": "A"})
        self.cmd(2, "buscar_novos", {}, quando="fila")
        st, r = self.g.cancelar(self.ID % 2)
        self.assertEqual((st, r["comando"]["estado"]), (200, "cancelado"))
        self.liberar_navegador(); self.g._passo_do_relogio(); self.g._passo_do_relogio()
        self.assertEqual(self.geral.chamadas, [])
        self.assertEqual(self.g.cancelar(self.ID % 2)[0], 409)                             # já terminou
        self.assertEqual(self.g.cancelar("nao-existe-00")[0], 404)

    def test_cancelar_download_fecha_navegador_e_so_conclui_quando_libera(self):
        self.cmd(1, "adicionar_obra", {"url": "https://site.com/o/1", "obra": "A"})
        st, r = self.g.cancelar(self.ID % 1)
        self.assertEqual((st, r["comando"]["estado"], self.manual.fechou), (200, "cancelando", 1))
        self.g._passo_do_relogio(); self.assertEqual(self.g.estado()["comandos"][0]["estado"], "cancelando")   # recurso ainda preso
        self.liberar_navegador(); self.g._passo_do_relogio()
        self.assertEqual(self.g.estado()["comandos"][0]["estado"], "cancelado")
        self.assertTrue(self.g.ocupacao()["livre"])
        self.assertEqual(self.cmd(2, "buscar_novos", {})[0], 200)                          # e dá para começar outra tarefa em seguida

    def test_cancelar_busca_chama_cancelar_da_atualizacao_geral(self):
        self.cmd(1, "buscar_novos", {"obra": "Publica"})
        self.g.cancelar(self.ID % 1); self.assertEqual(self.geral.cancelou, 1)
        self.geral.ativo = False; self.g._passo_do_relogio()
        self.assertEqual(self.g.estado()["comandos"][0]["estado"], "cancelado")

    def test_cancelar_traducao_para_o_tradutor_so_se_for_so_dele(self):
        self.cmd(1, "traduzir", {"rels": ["Publica/Capitulo 1"]})
        self.g.cancelar(self.ID % 1)
        self.assertEqual((self.trad.parou, self.trad.cancelados), (1, []))
        self.trad.terminar("cancelado"); self.g._passo_do_relogio()
        self.assertEqual(self.g.estado()["comandos"][0]["estado"], "cancelado")
        # fila com capítulo de outro pedido (do notebook): cancela só o item
        t2 = FakeTraducao(); self.trad.__dict__.update(t2.__dict__)
        self.trad.rodando = True; self.trad.itens = [{"nome": "x", "rel": "Publica/Capitulo 2", "estado": "traduzindo", "etapa": "", "feitas": 0, "total": 100}]
        self.cmd(5, "traduzir", {"rels": ["Publica/Capitulo 1"]})
        self.g.cancelar(self.ID % 5)
        self.assertEqual((self.trad.parou, self.trad.cancelados), (0, ["Publica/Capitulo 1"]))

    def test_pendentes_sobrevivem_a_reinicio_e_o_que_rodava_vira_erro(self):
        arq = self.dir / "comandos.json"
        g = self.novo(arq)
        self.cmd(1, "adicionar_obra", {"url": "https://site.com/o/1", "obra": "A"}, g=g)
        self.cmd(2, "buscar_novos", {}, quando="fila", g=g)
        g2 = self.novo(arq)                                                               # o programa reabriu
        e = {c["id"]: c for c in g2.estado()["comandos"]}
        self.assertEqual((e[self.ID % 1]["estado"], e[self.ID % 2]["estado"]), ("erro", "pendente"))
        self.liberar_navegador()
        g2._passo_do_relogio()
        self.assertEqual(self.geral.chamadas, [None])                                      # a fila continua sozinha


class Privadas(Base):
    def test_obra_privada_exige_aparelho_autorizado_e_nao_vaza_nome(self):
        self.assertEqual(self.cmd(1, "traduzir", {"obra": "Secreta"})[0], 404)
        self.assertEqual(self.cmd(2, "traduzir", {"rels": ["Secreta/Capitulo 1"]})[0], 404)
        self.assertEqual(self.cmd(3, "buscar_novos", {"obra": "Secreta"})[0], 404)
        self.assertEqual(self.trad.adicionadas, [])
        st, r = self.cmd(4, "traduzir", {"rels": ["Secreta/Capitulo 1"]}, liberado=True)
        self.assertEqual(st, 200)
        antes = json.dumps(self.g.estado(False))                                           # aparelho sem a área aberta
        self.assertNotIn("Secreta", antes)
        t = self.g.ocupacao(False)["tarefas"][0]
        self.assertEqual((t["tipo"], t["obra"]), ("traduzir", "Obra privada"))
        self.assertEqual(self.g.ocupacao(True)["tarefas"][0]["obra"], "Secreta")
        self.assertEqual(self.g.estado(False)["comandos"], [])                              # o comando privado nem é listado
        self.assertEqual(self.g.cancelar(self.ID % 4, False)[0], 404)                        # nem cancelado por quem não vê
        self.assertEqual(self.g.cancelar(self.ID % 4, True)[0], 200)
        self.assertEqual(self.cmd(4, "traduzir", {"rels": ["Secreta/Capitulo 1"]}, liberado=False)[0], 404)   # reenvio do mesmo id sem acesso


def escrever_traducao(raiz, rel, unidades, incompleta=False):
    contagens = {}
    for u in unidades:
        contagens[u["status"]] = contagens.get(u["status"], 0) + 1
    (Path(raiz) / rel / "traducao.json").write_text(json.dumps({"formato": 2, "counts": contagens, "pages": [{"number": 1, "file": "001.png", "width": 10, "height": 10, "units": unidades[:2]},
                                                                                          {"number": 2, "file": "002.png", "width": 10, "height": 10, "units": unidades[2:]}]}), encoding="utf-8")
    acervo.esquecer_versao()


class Txt(Base):
    def test_txt_mantem_ids_e_ordem(self):
        escrever_traducao(self.raiz, "Publica/Capitulo 1", [
            {"id": "p001-b1", "source": "Hello", "translation": "Olá", "status": "ok"},
            {"id": "p001-b2", "source": "Run!", "translation": "Corra!\nrápido", "status": "ok"},
            {"id": "p002-b1", "source": "Why?", "translation": "Por quê?", "status": "ok"}])
        r = txt_do_capitulo(self.raiz, "Publica/Capitulo 1")
        self.assertIsNotNone(r)
        corpo = [l for l in r[1].splitlines() if l and not l.startswith("#")]
        self.assertEqual([l.split("] ", 1)[0].split(":")[1] for l in corpo], ["p001-b1", "p001-b2", "p002-b1"])
        self.assertEqual([l.split("] ", 1)[1] for l in corpo], ["Olá", "Corra! rápido", "Por quê?"])
        self.assertTrue(all(l.startswith("[") and ":" in l.split("]")[0] for l in corpo))
        orig = txt_do_capitulo(self.raiz, "Publica/Capitulo 1", True)[1]
        self.assertIn("Run! ::: Corra! rápido", orig)
        self.assertIsNone(txt_do_capitulo(self.raiz, "Publica/Capitulo 2"))                  # sem tradução
        self.assertIsNone(txt_do_capitulo(self.raiz, "Publica/Nao existe"))

    def test_txt_nao_sai_de_traducao_incompleta(self):
        escrever_traducao(self.raiz, "Publica/Capitulo 1", [{"id": "a", "source": "x", "translation": "", "status": "erro"}])
        self.assertIsNone(txt_do_capitulo(self.raiz, "Publica/Capitulo 1"))


class Rotas(Base):
    def setUp(self):
        super().setUp()
        self.cel = ServidorCelular(self.raiz, "chavechavechave", 0, "127.0.0.1")
        self.cel.comandos = self.g
        threading.Thread(target=self.cel.serve_forever, daemon=True).start()
        self.addCleanup(self.cel.server_close); self.addCleanup(self.cel.shutdown)

    def ler(self, caminho, corpo=None, extra=None, chave="chavechavechave"):
        cab = {"Content-Type": "application/json", **({"Authorization": f"Bearer {chave}"} if chave else {}), **(extra or {})}
        r = urllib.request.Request(f"http://127.0.0.1:{self.cel.porta}{caminho}", data=None if corpo is None else json.dumps(corpo).encode(), headers=cab)
        try:
            with urllib.request.urlopen(r) as x:
                return x.status, x.read(), x.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read(), e.headers

    def test_exige_chave(self):
        for caminho, corpo in (("/api/app/comandos", None), ("/api/app/comandos", {"id": self.ID % 1, "tipo": "buscar_novos"}), ("/api/app/comandos/cancelar", {"id": "x"}), ("/api/app/txt?rel=Publica/Capitulo%201", None)):
            self.assertIn(self.ler(caminho, corpo, chave="errada")[0], (401, 403), caminho)
            self.assertIn(self.ler(caminho, corpo, chave=None)[0], (401, 403), caminho)
        self.assertEqual(self.manual.fechou + len(self.auto) + len(self.geral.chamadas), 0)

    def test_fluxo_completo_pela_rede(self):
        st, corpo, _ = self.ler("/api/app/comandos", {"id": self.ID % 1, "tipo": "adicionar_obra", "params": {"url": "https://site.com/o/1", "obra": "Nova"}})
        self.assertEqual((st, json.loads(corpo)["comando"]["estado"]), (200, "executando"))
        st, corpo, _ = self.ler("/api/app/comandos")
        e = json.loads(corpo)
        self.assertEqual((e["ocupacao"]["livre"], e["ocupacao"]["tarefas"][0]["obra"], e["ocupacao"]["tarefas"][0]["capitulo"]), (False, "Nova", "Chapter 4"))
        st, corpo, _ = self.ler("/api/app/comandos", {"id": self.ID % 2, "tipo": "buscar_novos", "params": {}})
        self.assertEqual((st, json.loads(corpo)["ocupacao"]["tarefas"][0]["tipo"]), (409, "adicionar_obra"))
        st, corpo, _ = self.ler("/api/app/comandos/cancelar", {"id": self.ID % 1})
        self.assertEqual((st, json.loads(corpo)["comando"]["estado"]), (200, "cancelando"))
        self.assertEqual(self.ler("/api/app/ping")[0], 200)
        self.assertTrue(json.loads(self.ler("/api/app/ping")[1])["comandos"])

    def test_txt_pela_rede_e_privado(self):
        escrever_traducao(self.raiz, "Publica/Capitulo 1", [{"id": "a", "source": "Hi", "translation": "Oi", "status": "ok"}, {"id": "b", "source": "Yo", "translation": "E aí", "status": "ok"}, {"id": "c", "source": "Ok", "translation": "Tá", "status": "ok"}])
        escrever_traducao(self.raiz, "Secreta/Capitulo 1", [{"id": "a", "source": "Hi", "translation": "segredo", "status": "ok"}])
        st, corpo, cab = self.ler("/api/app/txt?rel=Publica/Capitulo%201")
        self.assertEqual(st, 200); self.assertIn("text/plain", cab["Content-Type"]); self.assertIn("Oi", corpo.decode()); self.assertIn("attachment", cab["Content-Disposition"])
        self.assertEqual(self.ler("/api/app/txt?rel=Secreta/Capitulo%201")[0], 404)         # sem o token do aparelho
        st, corpo, _ = self.ler("/api/app/privado/abrir", {"senha": "segredo"}); tok = json.loads(corpo)["token"]
        self.assertIn("segredo", self.ler("/api/app/txt?rel=Secreta/Capitulo%201", extra={"X-Privado": tok})[1].decode())
        self.assertEqual(self.ler("/api/app/txt?rel=Publica/Capitulo%202")[0], 404)

    def test_sem_gerente_responde_503(self):
        self.cel.comandos = None
        self.assertEqual(self.ler("/api/app/comandos")[0], 503)
        self.assertEqual(self.ler("/api/app/comandos", {"id": self.ID % 1, "tipo": "buscar_novos"})[0], 503)


if __name__ == "__main__":
    unittest.main()
