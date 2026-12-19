"""Qualidade: correções por obra, detector (regras JSON), revisão com IA (Ollama falso) e orquestração."""
import json
import tempfile
import unittest
from pathlib import Path

from baixador.traducao.qualidade import obra as obra_mod, correcoes, detector, processar, revisao_ia
from baixador.traducao.qualidade.modelos import Fala
from baixador.tests.ollama_falso import MARCA, Servidor

REGRAS = json.loads((Path(detector.__file__).parent / "dados" / "regras_detector.json").read_text(encoding="utf-8"))["regras"]


class Regras(unittest.TestCase):
    def test_cada_regra_pega_o_exemplo_e_deixa_passar_o_contraexemplo(self):
        d = detector.Detector({}, usar_dicionario=False)
        for r in REGRAS:
            ex, cx = r.get("exemplo"), r.get("contraexemplo")
            if ex:
                self.assertIn(r["id"], [s.codigo for s in d.analisar(ex["origem"], ex["traducao"])], r["id"])
            if cx:
                self.assertNotIn(r["id"], [s.codigo for s in d.analisar(cx["origem"], cx["traducao"])], r["id"])

    def test_regras_em_ingles_nao_valem_para_outros_idiomas(self):
        d = detector.Detector({}, usar_dicionario=False, idioma="ja")
        self.assertEqual([s for s in d.analisar("HE IS ALIVE AND KICKING", "ELE ESTÁ VIVO E CHUTANDO") if s.codigo == "alive_kicking"], [])


class Correcoes(unittest.TestCase):
    def _obra(self, dados):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        (Path(t.name) / "qualidade.json").write_text(json.dumps(dados), encoding="utf-8")
        return obra_mod.carregar(Path(t.name))

    def test_sem_regras_nada_muda(self):
        f = [Fala("a", "Hello", "Olá Cael")]
        self.assertEqual(correcoes.corrigir(f, obra_mod.carregar(Path(tempfile.gettempdir()) / "nao-existe-xyz")), [])
        self.assertEqual(f[0].traducao, "Olá Cael")

    def test_nome_so_e_restaurado_se_o_original_tem_o_nome(self):
        obra = self._obra({"nomes": ["Kael"], "variantes_erradas": {"Kael": ["Cael"]}, "ortografia": "malformado", "termos": [{"origem": 1}]})
        fs = [Fala("a", "Kael, run!", "Cael, corra!"), Fala("b", "Run!", "Cael corra!")]
        alt = correcoes.corrigir(fs, obra)
        self.assertEqual(fs[0].traducao, "Kael, corra!")
        self.assertEqual(fs[1].traducao, "Cael corra!")
        self.assertEqual([a.id for a in alt], ["a"])

    def test_termo_fixo_exige_a_expressao_na_origem(self):
        obra = self._obra({"termos": [{"origem": "crown prince", "correto": "príncipe herdeiro", "errado": ["príncipe da coroa"]}]})
        fs = [Fala("a", "The crown prince", "O príncipe da coroa"), Fala("b", "The prince", "O príncipe da coroa")]
        correcoes.corrigir(fs, obra)
        self.assertEqual([f.traducao for f in fs], ["O príncipe herdeiro", "O príncipe da coroa"])


def responder_ultima(novo):
    """Devolve as linhas de contexto como vieram e troca só a última (como um modelo obediente)."""
    def f(prompt, n):
        linhas = [l for l in prompt.split(MARCA, 1)[1].split("\n") if l.strip()]
        return "\n".join(linhas[:-1] + [novo])
    return f


def _falas():
    return [Fala("p1", "HELLO FRIEND", "OLÁ AMIGO"), Fala("p2", "HE IS ALIVE AND KICKING", "ELE ESTÁ VIVO E CHUTANDO"), Fala("p3", "WAIT!", "ESPERE!")]


class Processar(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.addCleanup(self._t.cleanup)
        self.pasta = Path(self._t.name)

    def test_sem_ia_ids_ordem_texto_intactos_e_sinal_na_suspeita(self):
        f = _falas()
        antes = [(x.id, x.traducao) for x in f]
        r = processar.processar(f, self.pasta, "en", usar_dicionario=False)
        self.assertEqual([(x.id, x.traducao) for x in f], antes)
        self.assertEqual(list(r.falas_para_revisar()), ["p2"])

    def test_ia_so_nas_suspeitas_altas_e_aceita_correcao(self):
        f = _falas()
        with Servidor(responder_ultima("ELE ESTÁ VIVO E BEM")) as srv:
            r = processar.processar(f, self.pasta, "en", revisar_ia=True, cliente=revisao_ia.ClienteOllama(srv.url), usar_dicionario=False)
            self.assertEqual(srv.chamadas, 1)
            self.assertTrue(srv.descarregou)
        self.assertEqual([x.traducao for x in f], ["OLÁ AMIGO", "ELE ESTÁ VIVO E BEM", "ESPERE!"])
        self.assertEqual(r.revisao.aceitas, 1)
        self.assertEqual(r.falas_para_revisar(), {})

    def test_ia_resposta_ruim_e_rejeitada(self):
        for ruim in ("Claro! Aqui está a tradução: ELE ESTÁ VIVO", "", "A\nB", "x" * 400):
            f = _falas()
            with Servidor(lambda prompt, n, ruim=ruim: ruim) as srv:
                r = processar.processar(f, self.pasta, "en", revisar_ia=True, cliente=revisao_ia.ClienteOllama(srv.url), usar_dicionario=False)
            self.assertEqual(f[1].traducao, "ELE ESTÁ VIVO E CHUTANDO", ruim)
            self.assertEqual(r.revisao.aceitas, 0)

    def test_ollama_fora_do_ar_pula_com_aviso_e_nao_levanta(self):
        f = _falas()
        r = processar.processar(f, self.pasta, "en", revisar_ia=True, cliente=revisao_ia.ClienteOllama("http://127.0.0.1:9"), usar_dicionario=False)
        self.assertFalse(r.revisao.disponivel)
        self.assertTrue(any("pulada" in a for a in r.avisos))
        self.assertEqual(f[1].traducao, "ELE ESTÁ VIVO E CHUTANDO")

    def test_modelo_ausente_nao_levanta(self):
        with Servidor(modelos=("outro:1b",)) as srv:
            r = processar.processar(_falas(), self.pasta, "en", revisar_ia=True, cliente=revisao_ia.ClienteOllama(srv.url), usar_dicionario=False)
        self.assertFalse(r.revisao.disponivel)

    def test_ocr_ilegivel_nao_vai_para_ia(self):
        f = [Fala("a", "X#@ 7%%", "Olá")]
        with Servidor(lambda p, n: "Oi") as srv:
            processar.processar(f, self.pasta, "en", revisar_ia=True, cliente=revisao_ia.ClienteOllama(srv.url), usar_dicionario=False)
            self.assertEqual(srv.chamadas, 0)

    def test_falha_interna_nunca_derruba(self):
        class Quebrado(revisao_ia.ClienteOllama):
            def resolver_modelo(self):
                raise ValueError("boom")
        f = _falas()
        r = processar.processar(f, self.pasta, "en", revisar_ia=True, cliente=Quebrado(), usar_dicionario=False)
        self.assertTrue(any("falhou" in a for a in r.avisos))
        self.assertEqual(len(f), 3)


if __name__ == "__main__":
    unittest.main()
