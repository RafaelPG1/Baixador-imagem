"""Idioma original da obra: padrão inglês intacto; japonês/coreano chegam ao Node, à exportação e à introdução da IA; nada se mistura."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from baixador.biblioteca import acervo
from baixador.nucleo.erros import ErroBaixador
from baixador.servidor.notebook import Manipulador
from baixador.tests.test_web_ia_lotes import criar
from baixador.traducao import executor, idioma, web_ia


def _marcar(raiz: Path, rel: str, lingua: str) -> None:
    arq = raiz / rel / "traducao.nova" / "web" / "textos.json"
    d = json.loads(arq.read_text(encoding="utf-8"))
    d["idioma"] = lingua
    arq.write_text(json.dumps(d), encoding="utf-8")
    acervo.esquecer_versao()


class IdiomaDaObra(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory(); self.addCleanup(self._t.cleanup)
        self.raiz = Path(self._t.name)
        criar(self.raiz, "Obra A", 1, "aaaaaaa1", preparado=False)

    def test_sem_arquivo_e_ingles_e_ingles_nao_deixa_arquivo(self):
        self.assertEqual(idioma.ler(self.raiz, "Obra A"), "en")
        idioma.gravar(self.raiz, "Obra A", "ja")
        self.assertEqual(idioma.ler(self.raiz, "Obra A"), "ja")
        self.assertTrue((self.raiz / "Obra A" / "idioma.json").is_file())
        idioma.gravar(self.raiz, "Obra A", "en")
        self.assertFalse((self.raiz / "Obra A" / "idioma.json").exists())

    def test_idioma_desconhecido_obra_inexistente_e_arquivo_quebrado(self):
        with self.assertRaises(ErroBaixador):
            idioma.gravar(self.raiz, "Obra A", "zh")
        with self.assertRaises(ErroBaixador):
            idioma.gravar(self.raiz, "../fora", "ja")
        (self.raiz / "Obra A" / "idioma.json").write_text("{lixo", encoding="utf-8")
        self.assertEqual(idioma.ler(self.raiz, "Obra A"), "en")                      # arquivo corrompido nunca derruba: volta ao padrão
        (self.raiz / "Obra A" / "idioma.json").write_text('{"origem": "fr"}', encoding="utf-8")
        self.assertEqual(idioma.ler(self.raiz, "Obra A"), "en")

    def test_executor_so_passa_origem_quando_nao_e_ingles(self):
        pasta = self.raiz / "Obra A" / "Capitulo 1"
        vistos = []

        real = executor.subprocess.Popen

        def captura(comando, *a, **k):
            if "--capitulo" not in comando:                                          # a checagem de versão do Node roda de verdade
                return real(comando, *a, **k)
            vistos.append(comando); raise RuntimeError("capturado")

        t = executor.TarefaTraducao()
        for lingua in ("en", "ja", "ko"):
            idioma.gravar(self.raiz, "Obra A", lingua)
            with mock.patch.object(executor.subprocess, "Popen", side_effect=captura), self.assertRaises(RuntimeError):
                t._capitulo(0, pasta, {"TRANSLATION_ENGINE": "local"})
        self.assertNotIn("--origem", vistos[0])                                      # inglês: linha de comando de sempre
        self.assertEqual(vistos[1][vistos[1].index("--origem") + 1], "ja")
        self.assertEqual(vistos[2][vistos[2].index("--origem") + 1], "ko")


class ExportacaoPorIdioma(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory(); self.addCleanup(self._t.cleanup)
        self.raiz = Path(self._t.name)
        self.r1 = criar(self.raiz, "Obra A", 1, "aaaaaaa1", n=3)
        self.r2 = criar(self.raiz, "Obra A", 2, "aaaaaaa2", n=3)

    def test_ingles_mantem_a_introducao_de_sempre(self):
        a = web_ia.exportar(self.raiz, "Obra A", [self.r1])[0]["conteudo"]
        self.assertEqual(web_ia.texto_introducao("en"), web_ia.INTRODUCAO)
        self.assertIn("do inglês para o português", a); self.assertNotIn("OCR", a)

    def test_japones_troca_o_idioma_avisa_do_ocr_e_mantem_ids(self):
        _marcar(self.raiz, self.r1, "ja")
        a = web_ia.exportar(self.raiz, "Obra A", [self.r1])[0]["conteudo"]
        self.assertIn("do japonês para o português", a); self.assertNotIn("do inglês", a)
        self.assertIn("OCR", a); self.assertIn("[aaaaaaa1:p001-b1]", a)

    def test_nao_mistura_idiomas_no_mesmo_pedido(self):
        _marcar(self.raiz, self.r1, "ko")
        with self.assertRaisesRegex(ValueError, "idiomas diferentes"):
            web_ia.exportar(self.raiz, "Obra A", [self.r1, self.r2])

    def test_introducao_de_qualquer_idioma_colada_de_volta_e_reconhecida(self):
        for k in idioma.IDIOMAS:
            for linha in web_ia.texto_introducao(k).splitlines():
                if linha.strip():
                    self.assertTrue(web_ia._e_introducao(linha), (k, linha))

    def test_importacao_de_japones_usa_os_mesmos_ids(self):
        _marcar(self.raiz, self.r1, "ja")
        r = web_ia.analisar(self.raiz, [web_ia.exportar(self.raiz, "Obra A", [self.r1])[0]["conteudo"].replace("Hello", "Olá")])
        self.assertFalse(r["codigos_desconhecidos"])


class RotaIdioma(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory(); self.addCleanup(self._t.cleanup)
        self.raiz = Path(self._t.name)
        self.rel = criar(self.raiz, "Obra A", 1, "aaaaaaa1", n=3)                      # preparado e esperando a IA
        criar(self.raiz, "Obra B", 1, "bbbbbbb1", preparado=False)
        self.resp = []
        self.m = SimpleNamespace(server=SimpleNamespace(raiz=self.raiz, traducao=executor.TarefaTraducao()),
                                 _json=lambda c, d: self.resp.append((c, d)), _negar=lambda c, m: self.resp.append((c, m)))

    def chamar(self, rota, dados):
        self.resp.clear(); Manipulador._web_ia(self.m, rota, dados); return self.resp[-1]

    def test_ler_e_salvar_e_bloqueio_com_preparo_pendente(self):
        self.assertEqual(self.chamar("idioma", {"obra": "Obra B"})[1]["idioma"], "en")
        self.assertEqual(self.chamar("idioma/salvar", {"obra": "Obra B", "idioma": "ko"}), (200, {"ok": True, "idioma": "ko"}))
        self.assertEqual(idioma.ler(self.raiz, "Obra B"), "ko")
        c, msg = self.chamar("idioma/salvar", {"obra": "Obra A", "idioma": "ja"})
        self.assertEqual(c, 409); self.assertEqual(idioma.ler(self.raiz, "Obra A"), "en")   # textos já preparados em inglês: não troca no meio
        self.assertEqual(self.chamar("idioma/salvar", {"obra": "Obra B", "idioma": "xx"})[0], 400)
        self.assertEqual(self.chamar("idioma", {"obra": "Nao existe"})[0], 404)


if __name__ == "__main__":
    unittest.main()
