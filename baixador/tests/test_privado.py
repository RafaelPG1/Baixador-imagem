"""Obras privadas: somem (lista, busca, rotas por obra/capítulo, celular) até a senha do .env abrir; fecham sozinhas; senha errada é limitada."""
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from baixador.biblioteca import acervo, busca, historico, lidos, privado
from baixador.servidor.celular import ServidorCelular
from baixador.servidor.notebook import criar_servidor
from baixador.tests.test_web_ia_lotes import criar


class Privado(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory(); self.addCleanup(self._t.cleanup)
        d = Path(self._t.name); self.raiz = d / "lib"
        for a, n in ((historico, "h.json"), (lidos, "l.json"), (busca, "b.db")):
            p = mock.patch.object(a, "ARQUIVO", d / n); p.start(); self.addCleanup(p.stop)
        p = mock.patch("baixador.nucleo.ambiente.ler_env", return_value={"SENHA_PRIVADO": "segredo"}); p.start(); self.addCleanup(p.stop)
        criar(self.raiz, "Publica", 1, "pppppppp"); criar(self.raiz, "Secreta", 1, "ssssssss")
        (self.raiz / "Secreta" / "Capitulo 1" / "traducao.json").write_text(
            json.dumps({"formato": 2, "pages": [{"number": 1, "units": [{"id": "a", "translation": "ssssssss palavra", "status": "ok"}]}]}), encoding="utf-8")
        acervo.esquecer_versao()
        privado.fechar(); privado._estado.update(bloqueado_ate=0.0, erros=0.0)
        self.addCleanup(privado.fechar)
        self.srv = criar_servidor("tok", 0, raiz=self.raiz); self.porta = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start(); self.addCleanup(self.srv.server_close); self.addCleanup(self.srv.shutdown)

    def req(self, caminho, corpo=None):
        url = f"http://127.0.0.1:{self.porta}{caminho}{'&' if '?' in caminho else '?'}t=tok"
        r = urllib.request.Request(url, data=None if corpo is None else json.dumps(corpo).encode(), headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(r) as x:
                return x.status, self._json(x.read())
        except urllib.error.HTTPError as e:
            return e.code, self._json(e.read())

    @staticmethod
    def _json(b):
        try:
            return json.loads(b or b"{}")
        except ValueError:
            return {"binario": True}

    def trava(self, caminho, corpo=None):
        """True só se a recusa veio da trava do modo privado (e não de rota inexistente ou obra ausente)."""
        c, j = self.req(caminho, corpo)
        return c == 404 and j.get("erro") == "Não encontrado."

    def nomes(self):
        return [o["nome"] for o in self.req("/api/biblioteca")[1]["obras"]]

    def esconder(self):
        self.assertEqual(self.req("/api/privado/marcar", {"pasta": "Secreta", "privado": True})[0], 200)

    def test_marcar_esconde_e_senha_mostra(self):
        self.assertEqual(sorted(self.nomes()), ["Publica", "Secreta"])
        self.esconder()
        self.assertEqual(self.nomes(), ["Publica"])
        self.assertEqual(self.req("/api/privado/abrir", {"senha": "errada"})[0], 403)
        self.assertEqual(self.nomes(), ["Publica"])
        self.assertEqual(self.req("/api/privado/abrir", {"senha": "segredo"})[0], 200)
        obras = {o["nome"]: o for o in self.req("/api/biblioteca")[1]["obras"]}
        self.assertTrue(obras["Secreta"]["privada"]); self.assertNotIn("privada", obras["Publica"])
        self.req("/api/privado/fechar", {})
        self.assertEqual(self.nomes(), ["Publica"])

    def test_rotas_por_obra_e_capitulo_recusam_enquanto_oculta(self):
        self.esconder()
        chamadas = [("/api/leitura?c=Secreta/Capitulo%201", None), ("/api/capa?p=Secreta", None), ("/api/exportar?obra=Secreta", None),
                    ("/api/exportar?rel=Secreta/Capitulo%201", None), ("/api/traduzir", {"lote": "pendentes", "obra": "Secreta"}),
                    ("/api/web/exportar", {"obra": "Secreta", "rels": ["Secreta/Capitulo 1"]}),
                    ("/api/biblioteca/obra/excluir", {"obra": "SECRETA"}), ("/api/lidos", {"rel": "Secreta/Capitulo 1"})]   # grafia diferente também
        for c, b in chamadas:
            self.assertTrue(self.trava(c, b), c)
        self.assertTrue((self.raiz / "Secreta" / "Capitulo 1").is_dir())
        self.req("/api/privado/abrir", {"senha": "segredo"})
        for c, b in chamadas[:4] + chamadas[7:]:                # controle: aberto, a trava não responde
            self.assertFalse(self.trava(c, b), c)
        self.assertEqual(self.req("/api/leitura?c=Secreta/Capitulo%201")[0], 200)

    def test_busca_e_estado_nao_vazam(self):
        self.esconder()
        self.req("/api/privado/abrir", {"senha": "segredo"})
        antes = self.req("/api/busca?q=ssssssss")[1]["resultados"]       # aberto: a busca acha o texto da obra privada
        self.assertTrue(any(r["rel"].startswith("Secreta/") for r in antes), antes)
        self.req("/api/privado/fechar", {})
        self.assertEqual(self.req("/api/busca?q=ssssssss")[1]["resultados"], [])
        self.assertNotIn("Secreta", json.dumps(self.req("/api/traducao/estado")[1]))
        self.assertNotIn("Secreta", json.dumps(self.req("/api/armazenamento/tamanhos")[1]))

    def test_exige_senha_configurada_e_modo_aberto_para_mostrar(self):
        with mock.patch("baixador.nucleo.ambiente.ler_env", return_value={}):
            self.assertEqual(self.req("/api/privado/marcar", {"pasta": "Secreta", "privado": True})[0], 403)
            self.assertEqual(self.req("/api/privado/abrir", {"senha": ""})[0], 403)
        self.esconder()
        self.assertEqual(self.req("/api/privado/marcar", {"pasta": "Secreta", "privado": False})[0], 403)   # fechado: não desmarca
        self.req("/api/privado/abrir", {"senha": "segredo"})
        self.assertEqual(self.req("/api/privado/marcar", {"pasta": "Secreta", "privado": False})[0], 200)
        self.assertFalse((self.raiz / "Secreta" / ".privado").exists())
        self.assertEqual(self.req("/api/privado/marcar", {"pasta": "../x", "privado": True})[0], 404)

    def test_senha_errada_bloqueia_depois_de_5(self):
        for _ in range(privado.TENTATIVAS):
            self.assertEqual(self.req("/api/privado/abrir", {"senha": "x"})[0], 403)
        código, corpo = self.req("/api/privado/abrir", {"senha": "segredo"})
        self.assertEqual(código, 403); self.assertIn("Muitas", corpo["erro"])

    def test_expira_sozinho(self):
        self.esconder(); self.req("/api/privado/abrir", {"senha": "segredo"})
        self.assertEqual(sorted(self.nomes()), ["Publica", "Secreta"])
        privado._estado["ate"] = 0.0
        self.assertEqual(self.nomes(), ["Publica"])

    def test_celular_tem_sessao_propria_por_aparelho(self):
        self.esconder(); self.req("/api/privado/abrir", {"senha": "segredo"})
        privado._tokens.clear()
        cel = ServidorCelular(self.raiz, "chavechavechave", 0, "127.0.0.1"); threading.Thread(target=cel.serve_forever, daemon=True).start()
        self.addCleanup(cel.server_close); self.addCleanup(cel.shutdown)

        def ler(caminho, corpo=None, extra=None):
            cab = {"Authorization": "Bearer chavechavechave", **(extra or {})}
            r = urllib.request.Request(f"http://127.0.0.1:{cel.porta}{caminho}", data=None if corpo is None else json.dumps(corpo).encode(), headers=cab)
            try:
                with urllib.request.urlopen(r) as x:
                    return x.status, x.read()
            except urllib.error.HTTPError as e:
                return e.code, e.read()
        nomes = lambda tok=None: [o["nome"] for o in json.loads(ler("/api/biblioteca", extra={"X-Privado": tok} if tok else None)[1])["obras"]]
        self.assertEqual(nomes(), ["Publica"])                                  # modo aberto no notebook NÃO abre o celular
        self.assertEqual(ler("/api/leitura?c=Secreta/Capitulo%201")[0], 404)
        self.assertEqual(ler("/api/app/exportar?obra=Secreta")[0], 404)
        self.assertEqual(ler("/ler/Secreta/Capitulo%201/img/001.png")[0], 404)
        self.assertEqual(ler("/ler/Publica/Capitulo%201/img/001.png")[0], 200)
        self.assertFalse(json.loads(ler("/api/app/privado/abrir", {"senha": "errada"})[1])["ok"])
        código, corpo = ler("/api/app/privado/abrir", {"senha": "segredo"})
        self.assertEqual(código, 200); tok = json.loads(corpo)["token"]
        self.assertEqual(sorted(nomes(tok)), ["Publica", "Secreta"])           # com o token do aparelho, aparece
        self.assertEqual(ler("/api/leitura?c=Secreta/Capitulo%201", extra={"X-Privado": tok})[0], 200)
        self.assertEqual(ler("/api/app/exportar?rel=Secreta/Capitulo%201", extra={"X-Privado": tok})[0], 200)   # baixar para o app também
        self.assertEqual(json.loads(ler("/api/app/privado", extra={"X-Privado": tok})[1])["aberto"], True)
        self.assertEqual(nomes("token-falso"), ["Publica"])
        ler("/api/app/privado/fechar", {}, {"X-Privado": tok})
        self.assertEqual(nomes(tok), ["Publica"])                               # fechado: o token morre

    def test_traducao_privada_nao_para_quando_o_modo_fecha(self):
        from baixador.traducao import web_ia
        self.esconder(); self.req("/api/privado/abrir", {"senha": "segredo"})
        t = self.srv.traducao
        for nome, rel in (("Secreta 1", "Secreta/Capitulo 1"), ("Publica 1", "Publica/Capitulo 1")):     # cada obra tem a sua fila (uma tarefa por obra)
            faixa = t._faixa(self.raiz / rel)
            faixa.estado, faixa._pastas = "executando", [self.raiz / rel]
            faixa.itens = [{"nome": nome, "rel": rel, "estado": "fila", "etapa": "", "feitas": 0, "total": 1}]
        e = self.req("/api/traducao/estado")[1]
        self.assertEqual(len(e["itens"]), 2)                                    # aberto: aparece
        privado._estado["ate"] = 0.0                                            # expira com a tradução rodando
        c, e = self.req("/api/traducao/estado")
        self.assertEqual([i["rel"] for i in e["itens"]], ["Publica/Capitulo 1"])    # fechado: nada da privada vaza...
        self.assertNotIn("Secreta", json.dumps(e))
        self.assertTrue(any("privada" in a for a in e["avisos"]))               # ...mas o usuário sabe que segue
        self.assertIn("Secreta/Capitulo 1", t.rels_ativos())                    # a tarefa em si continua
        self.assertIn("Secreta/Capitulo 1", [c["rel"] for c in web_ia._todos(self.raiz)])   # uso interno enxerga (proteção contra limpeza de restos)
        self.assertEqual(self.req("/api/traducao", {"rel": "Secreta/Capitulo 1"})[0], 404)  # e quem não tem autorização continua barrado
        self.assertEqual(self.req("/api/traduzir", {"lote": "todos", "obra": "Secreta"})[0], 404)
        t._faixas.clear(); t._nomes.clear()

    def test_acao_do_usuario_renova_o_modo_aberto_mas_nao_abre_fechado(self):
        privado.estender(); self.assertFalse(privado.aberto())
        self.esconder(); self.req("/api/privado/abrir", {"senha": "segredo"})
        privado._estado["ate"] = privado.time.monotonic() + 60
        self.req("/api/lidos", {"rel": "Publica/Capitulo 1", "lido": True})
        self.assertGreater(privado.restante(), 60 * 20)

    def test_celular_cookie_pesquisa_config_e_leitura_sem_conferencia(self):
        self.esconder(); privado._tokens.clear()
        cel = ServidorCelular(self.raiz, "chavechavechave", 0, "127.0.0.1"); threading.Thread(target=cel.serve_forever, daemon=True).start()
        self.addCleanup(cel.server_close); self.addCleanup(cel.shutdown)

        def ler(caminho, corpo=None, extra=None):
            r = urllib.request.Request(f"http://127.0.0.1:{cel.porta}{caminho}", data=None if corpo is None else json.dumps(corpo).encode(),
                                       headers={"Authorization": "Bearer chavechavechave", **(extra or {})})
            try:
                with urllib.request.urlopen(r) as x:
                    return x.status, x.read(), x.headers
            except urllib.error.HTTPError as e:
                return e.code, e.read(), e.headers
        busca_ = lambda extra=None: json.loads(ler("/api/busca?q=palavra", extra=extra)[1])["resultados"]
        self.assertEqual(busca_(), [])                                          # sem sessão: a obra privada não aparece na pesquisa
        self.assertEqual(ler("/api/traducao/config")[0], 200)
        código, corpo, cab = ler("/api/app/privado/abrir", {"senha": "segredo"})
        self.assertEqual(código, 200)
        cookie = cab["Set-Cookie"]; self.assertIn("HttpOnly", cookie); self.assertIn("SameSite=Strict", cookie)
        bp = cookie.split(";")[0]
        self.assertEqual(ler("/api/leitura?c=Secreta/Capitulo%201", extra={"Cookie": "bp=falso"})[0], 404)
        código, corpo, _ = ler("/api/leitura?c=Secreta/Capitulo%201", extra={"Cookie": bp})   # a página e as imagens só podem usar cookie
        self.assertEqual(código, 200)
        d = json.loads(corpo)                                                  # leitura do usuário: nada de conferência/ferramentas de administrador
        self.assertFalse(d["admin"]); self.assertTrue(all("conferencia" not in i and "baloes" not in i for i in d["imagens"]))
        self.assertEqual(ler("/ler/Secreta/Capitulo%201/img/001.png", extra={"Cookie": bp})[0], 200)
        self.assertTrue(any("Secreta" in r["rel"] for r in busca_({"Cookie": bp})))
        self.assertEqual(ler("/api/falas/editar", {"rel": "Secreta/Capitulo 1"}, {"Cookie": bp})[0] in (404, 405), True)   # sem edição no celular
        _, _, cab = ler("/api/app/privado/fechar", {}, {"Cookie": bp})
        self.assertIn("Max-Age=0", cab["Set-Cookie"])
        self.assertEqual(ler("/api/leitura?c=Secreta/Capitulo%201", extra={"Cookie": bp})[0], 404)

    def test_leitor_do_notebook_nao_serve_imagem_oculta(self):
        self.esconder()
        for rel, esperado in (("Secreta", 404), ("Publica", 200)):
            r = urllib.request.Request(f"http://127.0.0.1:{self.porta}/ler/{self._id()}/{rel}/Capitulo%201/img/001.png?t=tok")
            try:
                with urllib.request.urlopen(r) as x:
                    código = x.status
            except urllib.error.HTTPError as e:
                código = e.code
            self.assertEqual(código, esperado, rel)

    def _id(self):
        from baixador.servidor.notebook import ID_BIBLIOTECA
        return ID_BIBLIOTECA


if __name__ == "__main__":
    unittest.main()
