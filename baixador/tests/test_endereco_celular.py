import http.client
import json
import socket
import tempfile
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
