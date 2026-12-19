"""TarefaGoogle de ponta a ponta com navegador falso: importação validada, qualidade, retomada, cancelamento e sinais para o tradutor."""
import json
import tempfile
import time
import unittest
from pathlib import Path

from baixador.traducao import web_ia
from baixador.traducao.google import fila
from baixador.traducao.google.navegador import Cancelado
from baixador.traducao.google.tarefa import TarefaGoogle
from baixador.tests.test_web_ia_lotes import criar

COD = "ab000001"


def preparar(raiz: Path, n=6) -> Path:
    rel = criar(raiz, "Obra G", 1, COD, preparado=False)
    pasta = raiz / rel
    web = pasta / "traducao.nova" / "web"
    web.mkdir(parents=True, exist_ok=True)
    un = [{"id": f"p{i:03d}-b1", "fonte": "HE IS ALIVE AND KICKING" if i == 2 else f"WE WILL MEET AGAIN SOON {i}", "hash": f"h{i}"} for i in range(1, n + 1)]
    (web / "textos.json").write_text(json.dumps({"codigo": COD, "unidades": un}), encoding="utf-8")
    return pasta


class Bot:
    def __init__(self, falhar_no_envio=None, devolver_original=False, cancelar_no_envio=None):
        self.envios, self.falhar, self.original, self.cancelar = [], falhar_no_envio, devolver_original, cancelar_no_envio
        self.fechado = False
        self.origem = "en"

    def traduzir(self, texto):
        self.envios.append(texto)
        if self.falhar == len(self.envios):
            raise RuntimeError("tempo esgotado")
        if self.cancelar == len(self.envios):
            raise Cancelado("x")
        if self.original:
            return texto
        return texto.replace("HE IS ALIVE AND KICKING", "ELE ESTÁ VIVO E CHUTANDO").replace("WE WILL MEET AGAIN SOON", "NOS VEREMOS EM BREVE")

    def aberto(self):
        return True

    def fechar(self):
        self.fechado = True


class Tarefa(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.addCleanup(self._t.cleanup)
        self.raiz = Path(self._t.name)
        self.pasta = preparar(self.raiz)
        self.concluidos, self.etapas, self.logs = [], [], []
        from baixador.traducao.google import tarefa
        self.addCleanup(setattr, tarefa, "USAR_DICIONARIO", True)
        tarefa.USAR_DICIONARIO = False

    def tarefa(self, bot, cfg=None):
        return TarefaGoogle(self.raiz, concluir=lambda ps: self.concluidos.append([p.name for p in ps]), anotar=lambda r, e: self.etapas.append((r, e)),
                            registrar=self.logs.append, criar_bot=lambda o, d, c: bot, criar_cliente=lambda c: None,
                            ler_config=lambda: cfg or {"google_revisao_ia": False}, esperar_concluir=1)

    def rodar(self, t, pastas=None):
        self.assertEqual(t.enfileirar(pastas or [self.pasta]), len(pastas or [self.pasta]))
        fim = time.time() + 20
        while t.rodando and time.time() < fim:
            time.sleep(0.02)
        self.assertFalse(t.rodando)

    def importadas(self):
        return web_ia.ler_importadas(self.pasta, web_ia.ler_textos(self.pasta))

    def test_capitulo_completo_importa_conclui_e_marca_suspeitas(self):
        bot = Bot()
        t = self.tarefa(bot)
        self.rodar(t)
        self.assertEqual(len(self.importadas()), 6)
        self.assertEqual(self.concluidos, [["Capitulo 1"]])
        self.assertTrue(bot.fechado)
        self.assertEqual(t.capitulos["Obra G/Capitulo 1"]["estado"], "pronto")
        sinais = json.loads((self.pasta / "traducao.nova" / "web" / "sinais.json").read_text(encoding="utf-8"))
        self.assertEqual(sinais["codigo"], COD)
        self.assertEqual(list(sinais["sinais"]), ["p002-b1"])
        rel = json.loads((self.pasta / "qualidade_google.json").read_text(encoding="utf-8"))
        self.assertIn("p002-b1", rel["sinais"])
        self.assertEqual(self.etapas[-1][1], "Google: 6/6 falas")
        self.assertNotIn("KICKING", "\n".join(self.logs))             # texto da obra não vai para o log

    def test_parcial_nao_conclui_e_retomada_envia_so_o_que_falta(self):
        bot = Bot(falhar_no_envio=2)
        old = fila.TENTATIVAS_EXTRAS
        fila.TENTATIVAS_EXTRAS = 0
        self.addCleanup(setattr, fila, "TENTATIVAS_EXTRAS", old)
        import baixador.traducao.google.navegador as nav
        velho = nav.LIMITE_CARACTERES, fila.LIMITE_CARACTERES
        fila.LIMITE_CARACTERES = 130                                   # ~3 falas por bloco
        self.addCleanup(setattr, fila, "LIMITE_CARACTERES", velho[1])
        t = self.tarefa(bot)
        self.rodar(t)
        feitas = self.importadas()
        self.assertTrue(0 < len(feitas) < 6, feitas)
        self.assertEqual(self.concluidos, [])
        self.assertEqual(t.capitulos["Obra G/Capitulo 1"]["estado"], "falhou")
        bot2 = Bot()
        t2 = self.tarefa(bot2)
        self.rodar(t2)
        enviados = "\n".join(bot2.envios)
        for i in feitas:
            self.assertNotIn(f"[{COD}:{i}]", enviados)
        self.assertEqual(len(self.importadas()), 6)
        self.assertEqual(self.concluidos, [["Capitulo 1"]])

    def test_ja_traduzido_so_conclui_sem_abrir_navegador(self):
        self.rodar(self.tarefa(Bot()))
        self.concluidos.clear()
        criado = []
        t = TarefaGoogle(self.raiz, concluir=lambda ps: self.concluidos.append(1), criar_bot=lambda *a: criado.append(1), esperar_concluir=1)
        self.rodar(t)
        self.assertEqual((criado, self.concluidos), ([], [1]))

    def test_google_devolvendo_original_nao_importa_nada(self):
        t = self.tarefa(Bot(devolver_original=True))
        self.rodar(t)
        self.assertEqual(self.importadas(), {})
        self.assertEqual(self.concluidos, [])
        self.assertEqual(t.capitulos["Obra G/Capitulo 1"]["estado"], "falhou")

    def test_cancelamento_nao_conclui(self):
        t = self.tarefa(Bot(cancelar_no_envio=1))
        self.rodar(t)
        self.assertEqual(self.concluidos, [])
        self.assertEqual(t.capitulos["Obra G/Capitulo 1"]["estado"], "cancelado")

    def test_sem_textos_preparados_falha_so_esse_capitulo(self):
        outro = criar(self.raiz, "Obra G", 2, "ab000002", preparado=False)
        bot = Bot()
        t = self.tarefa(bot)
        self.rodar(t, [self.raiz / outro, self.pasta])
        self.assertEqual(t.capitulos[outro]["estado"], "falhou")
        self.assertEqual(self.concluidos, [["Capitulo 1"]])

    def test_dois_enfileiramentos_do_mesmo_capitulo_nao_duplicam(self):
        t = self.tarefa(Bot())
        self.assertEqual(t.enfileirar([self.pasta, self.pasta]), 1)

    def test_idioma_do_capitulo_e_repassado_ao_navegador(self):
        arq = self.pasta / "traducao.nova" / "web" / "textos.json"
        d = json.loads(arq.read_text(encoding="utf-8"))
        d["idioma"] = "ja"
        arq.write_text(json.dumps(d), encoding="utf-8")
        pedidos = []
        t = TarefaGoogle(self.raiz, concluir=lambda ps: None, criar_bot=lambda o, dst, c: pedidos.append((o, dst)) or Bot(), criar_cliente=lambda c: None, esperar_concluir=1)
        self.rodar(t)
        self.assertEqual(pedidos, [("ja", "pt")])


if __name__ == "__main__":
    unittest.main()
