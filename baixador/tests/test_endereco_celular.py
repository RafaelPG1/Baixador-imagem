import http.client
import json
import socket
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from baixador.servidor import celular


def porta_livre() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def get(porta: int, host: str, caminho: str):
    c = http.client.HTTPConnection("127.0.0.1", porta, timeout=5)
    c.request("GET", caminho, headers={"Host": host})
    r = c.getresponse()
    corpo = r.read(); c.close()
    return r.status, corpo


class EnderecoEstavel(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory(); self.addCleanup(self._t.cleanup)
        self.porta = porta_livre()
        p = mock.patch.object(celular, "PORTA_PADRAO", self.porta); p.start(); self.addCleanup(p.stop)
        self.arq = Path(self._t.name) / "celular.json"

    def controle(self):
        c = celular.ControleCelular(Path(self._t.name), self.arq)
        self.addCleanup(c.desligar)
        return c

    def test_endereco_com_nome_estavel_e_acessivel_pelo_nome(self):
        try:
            import zeroconf  # noqa: F401
        except ImportError:
            self.skipTest("zeroconf não instalado")
        if not celular.ip_local():
            self.skipTest("sem rede")
        c = self.controle(); c.ligar()
        fim = time.monotonic() + 15
        while not (c.anunciador.nome or c.anunciador.erro) and time.monotonic() < fim:     # o anúncio mDNS roda em segundo plano
            time.sleep(0.05)
        e = c.estado()
        self.assertEqual(e["nome_rede"], "baixador.local")
        self.assertEqual(e["url"], f"http://baixador.local:{self.porta}/?k={c.chave}")      # o QR leva o nome, não o IP
        self.assertEqual(e["url_ip"], f"http://{celular.ip_local()}:{self.porta}/?k={c.chave}")   # e o IP fica de reserva
        cod, corpo = get(self.porta, f"baixador.local:{self.porta}", f"/?k={c.chave}")        # o Host com o nome é aceito
        self.assertEqual(cod, 200)
        self.assertEqual(get(self.porta, "baixador.local", "/")[0], 401)                      # sem chave continua negado
        self.assertNotEqual(get(self.porta, "evil.example.com", f"/?k={c.chave}")[0], 200)    # outro nome: barrado (DNS rebinding)
        from zeroconf import IPVersion, ServiceInfo, Zeroconf                                  # e o nome resolve de verdade na rede
        z = Zeroconf(ip_version=IPVersion.V4Only, interfaces=[celular.ip_local()]); self.addCleanup(z.close)
        info = ServiceInfo("_http._tcp.local.", "Baixador Leitura baixador._http._tcp.local.")
        self.assertTrue(info.request(z, 4000))
        self.assertEqual((info.server, info.port, info.parsed_addresses()), ("baixador.local.", self.porta, [celular.ip_local()]))
        c.desligar()
        self.assertEqual(c.estado()["nome_rede"], "")

    def test_sem_zeroconf_cai_para_o_ip_com_aviso(self):
        if not celular.ip_local():
            self.skipTest("sem rede")
        import builtins
        real = builtins.__import__
        def sem(nome, *a, **k):
            if nome == "zeroconf":
                raise ImportError(nome)
            return real(nome, *a, **k)
        with mock.patch("builtins.__import__", sem):
            c = self.controle(); c.ligar(); e = c.estado()
        self.assertEqual((e["nome_rede"], e["url"], e["ligado"]), ("", e["url_ip"], True))
        self.assertIn("zeroconf", e["nome_erro"])

    def test_porta_ocupada_usa_outra_so_por_enquanto_e_nao_grava(self):
        ocupante = socket.socket(); ocupante.bind(("0.0.0.0", self.porta)); ocupante.listen(1); self.addCleanup(ocupante.close)
        c = self.controle(); c.ligar()
        self.assertNotEqual(c.estado()["porta"], self.porta)                                   # funcionou em outra porta
        self.assertEqual(json.loads(self.arq.read_text())["porta"], self.porta)               # o arquivo guarda a preferida, não a do conflito
        c.desligar(); ocupante.close()
        c2 = celular.ControleCelular(Path(self._t.name), self.arq); self.addCleanup(c2.desligar); c2.ligar()
        self.assertEqual(c2.estado()["porta"], self.porta)                                     # voltou à porta de sempre

    def test_porta_antiga_gravada_no_arquivo_e_ignorada(self):
        self.arq.write_text('{"chave": "abc", "porta": 54628}')
        self.assertEqual(celular.ControleCelular(Path(self._t.name), self.arq).porta, self.porta)


if __name__ == "__main__":
    unittest.main()


H = "rafael.tail5002dd.ts.net"


def serve_json(proxy: str) -> dict:
    return {"TCP": {"443": {"HTTPS": True}}, "Web": {f"{H}:443": {"Handlers": {"/": {"Proxy": proxy}}}}}


class AlinharServe(unittest.TestCase):
    def test_decisao(self):
        self.assertEqual(celular.decidir_serve(serve_json("http://127.0.0.1:8765"), H, 8765), "ok")
        self.assertEqual(celular.decidir_serve(serve_json("http://127.0.0.1:54628"), H, 8765), "ajustar")
        self.assertEqual(celular.decidir_serve({}, H, 8765), "ajustar")
        self.assertEqual(celular.decidir_serve(serve_json("http://10.0.0.5:3000"), H, 8765), "outro")      # proxy para outra máquina: não mexe
        dois = serve_json("http://127.0.0.1:54628"); dois["Web"][f"{H}:443"]["Handlers"]["/api"] = {"Proxy": "http://127.0.0.1:9"}
        self.assertEqual(celular.decidir_serve(dois, H, 8765), "outro")
        self.assertEqual(celular.decidir_serve({"Web": {"outro.ts.net:443": {}}}, H, 8765), "outro")

    def test_troca_so_quando_precisa(self):
        chamadas = []
        def roda(cmd, **k):
            chamadas.append(cmd[1:])
            saida = json.dumps(serve_json("http://127.0.0.1:54628")) if cmd[1:3] == ["serve", "status"] else ""
            return mock.Mock(stdout=saida, returncode=0)
        with mock.patch.object(celular, "_exe_tailscale", return_value="ts"), mock.patch.object(celular.subprocess, "run", side_effect=roda):
            self.assertEqual(celular.alinhar_serve(H, 8765), "ajustado")
        self.assertIn(["serve", "--bg", "8765"], chamadas)
        chamadas.clear()
        with mock.patch.object(celular, "_exe_tailscale", return_value="ts"), mock.patch.object(celular.subprocess, "run", side_effect=roda):
            self.assertEqual(celular.alinhar_serve(H, 54628), "ok")
        self.assertEqual(chamadas, [["serve", "status", "--json"]])

    def test_sem_tailscale(self):
        with mock.patch.object(celular, "_exe_tailscale", return_value=None):
            self.assertEqual(celular.alinhar_serve(H, 8765), "")


class DetectarTailscale(unittest.TestCase):
    def roda(self, respostas):
        def f(cmd, **k):
            return mock.Mock(stdout=respostas.get(tuple(cmd[1:]), ""), returncode=0)
        return mock.patch.object(celular.subprocess, "run", side_effect=f)

    def test_dns_name_com_ponto_final(self):
        self.assertEqual(celular.nome_do_status({"Self": {"DNSName": "Rafael.tail5002dd.ts.net."}}), "rafael.tail5002dd.ts.net")

    def test_sem_dns_name_monta_com_host_e_dominio_da_rede(self):
        st = {"Self": {"HostName": "Rafael"}, "CurrentTailnet": {"MagicDNSSuffix": "tail5002dd.ts.net"}}
        self.assertEqual(celular.nome_do_status(st), "rafael.tail5002dd.ts.net")
        self.assertEqual(celular.nome_do_status({"Self": {"HostName": "x"}}), "")

    def test_aviso_antes_do_json_nao_atrapalha(self):
        saida = 'aviso qualquer\n{"Self": {"DNSName": "rafael.tail5002dd.ts.net."}}'
        with mock.patch.object(celular, "_exe_tailscale", return_value="ts"), self.roda({("status", "--json"): saida}):
            self.assertEqual(celular.detectar_tailscale(), "rafael.tail5002dd.ts.net")

    def test_sem_nome_no_status_usa_o_do_serve(self):
        serve = json.dumps(serve_json("http://127.0.0.1:1"))
        with mock.patch.object(celular, "_exe_tailscale", return_value="ts"), self.roda({("status", "--json"): "{}", ("serve", "status", "--json"): serve}):
            self.assertEqual(celular.detectar_tailscale(), H)

    def test_sem_nada_devolve_vazio(self):
        with mock.patch.object(celular, "_exe_tailscale", return_value="ts"), self.roda({}):
            self.assertEqual(celular.detectar_tailscale(), "")


class AnuncioEmSegundoPlano(unittest.TestCase):
    def test_ligar_nao_espera_o_anuncio_e_desligar_durante_ele_nao_deixa_nome(self):
        import threading
        solta, chamou = threading.Event(), threading.Event()
        with tempfile.TemporaryDirectory() as t, mock.patch.object(celular, "PORTA_PADRAO", porta_livre()), \
                mock.patch.object(celular, "ip_local", return_value="127.0.0.2"):
            c = celular.ControleCelular(Path(t), Path(t) / "c.json")

            def lento(ip, porta):
                chamou.set(); solta.wait(5); c.anunciador.nome = "baixador.local"
            c.anunciador.iniciar = lento
            t0 = time.monotonic()
            c.ligar()
            self.assertLess(time.monotonic() - t0, 1)                 # ligar volta sem esperar o anúncio
            self.assertTrue(chamou.wait(5))
            c.desligar()                                              # desligado no meio do anúncio
            solta.set()
            fim = time.monotonic() + 5
            while c.anunciador.nome and time.monotonic() < fim:
                time.sleep(0.02)
            self.assertEqual(c.anunciador.nome, "")
