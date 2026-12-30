import os, tempfile, time, unittest
from pathlib import Path
from baixador.nucleo.cache_arquivos import CachePorData


class CacheEmDisco(unittest.TestCase):
    def test_reaberto_nao_rele_e_mudanca_rele(self):
        with tempfile.TemporaryDirectory() as d:
            pasta, arq, lidas = Path(d) / "img", Path(d) / "cache.json", []
            pasta.mkdir()
            os.utime(pasta, (time.time() - 60,) * 2)
            ler = lambda: lidas.append(1) or ["001.jpg"]
            a = CachePorData(); a.usar_arquivo(arq); a.obter(pasta, ler); a.salvar()
            b = CachePorData(); b.usar_arquivo(arq)
            self.assertEqual(list(b.obter(pasta, ler)), ["001.jpg"])
            self.assertEqual(len(lidas), 1)
            os.utime(pasta, (time.time() - 30,) * 2)                 # pasta mudou
            b.obter(pasta, ler)
            self.assertEqual(len(lidas), 2)

    def test_arquivo_estragado_e_ignorado(self):
        with tempfile.TemporaryDirectory() as d:
            arq = Path(d) / "cache.json"
            for lixo in ("{", "[1]", '{"a": 1}'):
                arq.write_text(lixo, encoding="utf-8")
                CachePorData().usar_arquivo(arq)


if __name__ == "__main__":
    unittest.main()
