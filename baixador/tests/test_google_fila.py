"""Fila do Google: ids/ordem/quantidade preservados, reenvio, divisão do bloco, "igual ao original", cancelamento."""
import unittest

from baixador.traducao.google import fila
from baixador.traducao.google.navegador import Cancelado


def registros(n, prefixo="Hello there friend number"):
    return [f"[c1:p{i:03d}-b1] {prefixo} {i}" for i in range(1, n + 1)]


class BotFalso:
    """Traduz trocando a fonte por 'PT <resto>'; `defeito(chamada, envio)` pode devolver outro texto ou levantar."""

    def __init__(self, defeito=None):
        self.defeito, self.envios = defeito, []

    def traduzir(self, texto):
        self.envios.append(texto)
        if self.defeito:
            r = self.defeito(len(self.envios), texto)
            if r is not None:
                return r
        return "\n".join(l.replace("Hello there friend number", "Olá amigo número") for l in texto.split("\n"))


class Fila(unittest.TestCase):
    def test_blocos_respeitam_limite_e_ordem(self):
        rs = registros(30)
        blocos = fila.montar_blocos(rs, limite=300)
        self.assertGreater(len(blocos), 1)
        self.assertEqual([r for b in blocos for r in b], rs)
        self.assertTrue(all(len("\n".join(b)) <= 300 for b in blocos))

    def test_registro_maior_que_limite_nao_envia_nada(self):
        bot = BotFalso()
        with self.assertRaises(fila.RegistroGrande):
            fila.traduzir_registros(bot, ["[c1:a] x", "[c1:b] " + "y" * 400], limite=100)
        self.assertEqual(bot.envios, [])

    def test_fluxo_normal_preserva_ids_ordem_quantidade(self):
        rs = registros(25)
        res = fila.traduzir_registros(BotFalso(), rs, limite=400)
        self.assertTrue(res.completo)
        self.assertEqual([fila.extrair_id(t) for t in res.traduzidos], [fila.extrair_id(r) for r in rs])
        self.assertTrue(all("Olá amigo" in t for t in res.traduzidos))

    def test_id_devolvido_alterado_e_restaurado_no_bloco_unico(self):
        bot = BotFalso(lambda n, t: "[ c1:p001-b1 ] Olá")
        res = fila.traduzir_registros(bot, ["[c1:p001-b1] Hello"])
        self.assertEqual(res.traduzidos, ["[c1:p001-b1] Olá"])

    def test_resposta_com_registro_faltando_divide_o_bloco(self):
        def defeito(n, texto):
            ls = texto.split("\n")
            if len(ls) > 2:
                return "\n".join(l.replace("Hello there friend number", "PT") for l in ls[:-1])   # perde o último
        bot = BotFalso(defeito)
        res = fila.traduzir_registros(bot, registros(6), espera=0)
        self.assertTrue(res.completo)
        self.assertEqual([fila.extrair_id(t) for t in res.traduzidos], [fila.extrair_id(r) for r in registros(6)])
        self.assertTrue(any("dividido" in a for a in res.avisos))

    def test_id_trocado_em_bloco_nunca_e_aceito_mas_registro_unico_restaura_o_id(self):
        bot = BotFalso(lambda n, t: "\n".join(l.replace("p002", "p009") for l in t.split("\n")))
        res = fila.traduzir_registros(bot, registros(2), espera=0)
        self.assertEqual([fila.extrair_id(t) for t in res.traduzidos], ["c1:p001-b1", "c1:p002-b1"])   # o id é sempre o original
        self.assertTrue(any("restaurado" in a for a in res.avisos))
        self.assertTrue(any("dividido" in a for a in res.avisos))

    def test_erro_do_bot_tenta_de_novo_e_depois_para_sem_perder_o_feito(self):
        def defeito(n, t):
            if n >= 3:
                raise RuntimeError("tempo esgotado")
        bot = BotFalso(defeito)
        res = fila.traduzir_registros(bot, registros(20), limite=200, espera=0)
        self.assertIsNotNone(res.erro)
        self.assertGreater(res.concluidos, 0)
        self.assertLess(res.concluidos, 20)
        self.assertIsNone(res.traduzidos[-1])

    def test_igual_ao_original_e_reenviado_sozinho(self):
        rs = registros(4)

        def defeito(n, t):
            if n == 1:   # 1º envio: a 2ª fala volta sem traduzir
                ls = t.split("\n")
                return "\n".join([ls[0].replace("Hello there friend number", "PT"), ls[1], *[l.replace("Hello there friend number", "PT") for l in ls[2:]]])
        res = fila.traduzir_registros(BotFalso(defeito), rs, espera=0)
        self.assertIn("Olá amigo", res.traduzidos[1])

    def test_bloco_quase_todo_igual_so_avisa(self):
        bot = BotFalso(lambda n, t: t)
        res = fila.traduzir_registros(bot, registros(4), espera=0)
        self.assertTrue(res.completo)
        self.assertTrue(any("iguais ao original" in a for a in res.avisos))
        self.assertEqual(len(bot.envios), 1)

    def test_cancelar_interrompe_e_mantem_o_que_ja_veio(self):
        def defeito(n, t):
            if n == 2:
                raise Cancelado("x")
        res = fila.traduzir_registros(BotFalso(defeito), registros(20), limite=200, espera=0)
        self.assertTrue(res.interrompido)
        self.assertGreater(res.concluidos, 0)
        self.assertLess(res.concluidos, 20)

    def test_corpo_vazio_traduzido_e_recusado(self):
        bot = BotFalso(lambda n, t: "[c1:p001-b1]")
        res = fila.traduzir_registros(bot, ["[c1:p001-b1] Hello"], espera=0)
        self.assertIsNone(res.traduzidos[0])


if __name__ == "__main__":
    unittest.main()
