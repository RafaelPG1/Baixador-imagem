"""Script migrar_json.py: preserva os dados, faz backup, valida, é idempotente, e o formato bate com o que o programa grava."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import migrar_json as mj
from baixador.biblioteca import historico, lidos, verificacao
from baixador.navegador import manual


def rodar(raiz, **kw):
    saida = []
    erros = mj.migrar(raiz, raiz / "obras", saida=saida.append, **kw)
    return erros, "\n".join(saida)


class Base(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.raiz = Path(t.name)
        (self.raiz / "dados").mkdir()
        (self.raiz / "obras").mkdir()
        self.d = self.raiz / "dados"

    def compacto(self, caminho, obj):
        p = self.raiz / caminho
        p.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        return p

    def backups(self):
        return sorted((self.raiz / "backup_json").glob("*")) if (self.raiz / "backup_json").exists() else []


class Migracao(Base):
    def test_migra_preserva_dados_e_faz_backup_exato(self):
        orig = {"posicoes": {"Obra/Cap 1": {"p": 3, "n": 40, "f": 0.5123, "t": 1}}, "lidos": {}, "obras": {"x": {"nome": "Ação ç", "n": 1.0, "m": 1, "conhecidos": {"1": "/a"}}}}
        p = self.compacto("dados/historico.json", orig)
        l = self.compacto("dados/lidos.json", ["Obra/Cap 2", "Obra/Cap 1"])
        r = self.compacto("obras/registros.json", {"A": {"site": "https://s.com", "ultimo": {"numero": "3", "url": "/c/3"}}})
        bytes_antes = {x: x.read_bytes() for x in (p, l, r)}
        erros, txt = rodar(self.raiz)
        self.assertEqual(erros, 0, txt)
        for x in (p, l, r):
            self.assertGreater(x.read_text(encoding="utf-8").count("\n"), 2)             # várias linhas
        self.assertEqual(json.loads(p.read_text(encoding="utf-8")), orig)
        self.assertEqual(type(json.loads(p.read_text(encoding="utf-8"))["obras"]["x"]["n"]), float)   # 1.0 continua float
        self.assertEqual(json.loads(l.read_text(encoding="utf-8")), ["Obra/Cap 2", "Obra/Cap 1"])    # ordem preservada
        self.assertIn("Ação ç", p.read_text(encoding="utf-8"))                            # acento continua acento
        bk = self.backups()
        self.assertEqual(len(bk), 1)
        for x, b in bytes_antes.items():
            self.assertEqual((bk[0] / x.relative_to(self.raiz)).read_bytes(), b)          # backup byte a byte

    def test_segunda_execucao_nao_faz_nada_nem_cria_backup(self):
        self.compacto("dados/fila.json", {"versao": 2, "itens": [{"rel": "A/1"}]})
        rodar(self.raiz)
        antes = (self.d / "fila.json").read_bytes()
        erros, txt = rodar(self.raiz)
        self.assertEqual(erros, 0)
        self.assertEqual((self.d / "fila.json").read_bytes(), antes)
        self.assertEqual(len(self.backups()), 1)
        self.assertIn("já no formato", txt)

    def test_invalido_e_chave_repetida_nao_sao_tocados_e_os_outros_migram(self):
        (self.d / "historico.json").write_text('{"posicoes": {', encoding="utf-8")
        (self.d / "verificacao.json").write_text('{"a":1,"a":2}', encoding="utf-8")
        ok = self.compacto("dados/lidos.json", ["x"])
        antes = ((self.d / "historico.json").read_bytes(), (self.d / "verificacao.json").read_bytes())
        erros, txt = rodar(self.raiz)
        self.assertEqual(erros, 2, txt)
        self.assertEqual(((self.d / "historico.json").read_bytes(), (self.d / "verificacao.json").read_bytes()), antes)
        self.assertIn("chave repetida", txt)
        self.assertIn("\n", ok.read_text(encoding="utf-8"))

    def test_simular_nao_grava_nem_faz_backup(self):
        p = self.compacto("dados/lidos.json", ["x", "y"])
        antes = p.read_bytes()
        rodar(self.raiz, simular=True)
        self.assertEqual(p.read_bytes(), antes)
        self.assertEqual(self.backups(), [])

    def test_bom_e_crlf_sao_aceitos(self):
        (self.d / "lidos.json").write_bytes(b"\xef\xbb\xbf[\r\n \"a\"\r\n]")
        erros, txt = rodar(self.raiz)
        self.assertEqual(erros, 0, txt)
        self.assertIn("[migrado]", txt)                                                  # BOM sozinho já pede regravação
        self.assertEqual(json.loads((self.d / "lidos.json").read_text(encoding="utf-8")), ["a"])   # e o programa passa a conseguir ler

    def test_falha_na_verificacao_restaura_o_original(self):
        p = self.compacto("dados/lidos.json", ["a"])
        antes = p.read_bytes()
        with mock.patch.object(mj, "_canon", side_effect=[json.dumps(["a"]), "diferente"]):
            erros, txt = rodar(self.raiz)
        self.assertEqual(erros, 1, txt)
        self.assertEqual(p.read_bytes(), antes)
        self.assertIn("restaurado", txt)

    def test_arquivos_ausentes_sao_so_informados(self):
        erros, txt = rodar(self.raiz)
        self.assertEqual(erros, 0)
        self.assertIn("[ausente]", txt)


class FormatoDoPrograma(Base):
    """O que o programa grava já é o formato final: o script não deve ter o que migrar (senão os dois brigariam)."""

    def test_gravadores_do_programa_batem_com_o_script(self):
        with mock.patch.object(historico, "ARQUIVO", self.d / "historico.json"), mock.patch.object(lidos, "ARQUIVO", self.d / "lidos.json"), \
                mock.patch.object(verificacao, "ARQUIVO", self.d / "verificacao.json"), mock.patch.object(manual, "_arquivo_sem_capa", lambda: self.d / "capas_sem_resultado.json"):
            lidos._cache.update(assinatura=None, lidos=frozenset())
            historico.marcar_lido("Obra/Cap 1", True)
            historico.registrar_obra("Obra Ç", "https://site.com/title/obra/", conhecidos={"1": "/c/1"})
            lidos.marcar("Obra/Cap 1", True)
            verificacao._gravar(verificacao._vazio())
            manual._marcar_capa_sem_resultado("Obra Ç")
        for nome in ("historico.json", "lidos.json", "verificacao.json", "capas_sem_resultado.json"):
            self.assertTrue((self.d / nome).exists(), nome)
            self.assertGreater((self.d / nome).read_text(encoding="utf-8").count("\n"), 1, nome)
        erros, txt = rodar(self.raiz)
        self.assertEqual(erros, 0, txt)
        self.assertNotIn("[migrado]", txt)
        self.assertEqual(self.backups(), [])

    def test_programa_le_arquivo_migrado(self):
        self.compacto("dados/lidos.json", ["Obra/Cap 1"])
        self.compacto("dados/historico.json", {"posicoes": {}, "lidos": {"Obra/Cap 1": {"v": True, "t": 5}}, "obras": {}})
        rodar(self.raiz)
        with mock.patch.object(historico, "ARQUIVO", self.d / "historico.json"), mock.patch.object(lidos, "ARQUIVO", self.d / "lidos.json"):
            lidos._cache.update(assinatura=None, lidos=frozenset())
            self.assertEqual(lidos.todos(), frozenset({"Obra/Cap 1"}))
            self.assertEqual(historico.ler()["lidos"], {"Obra/Cap 1": {"v": True, "t": 5}})


if __name__ == "__main__":
    unittest.main()
