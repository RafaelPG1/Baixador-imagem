"""Histórico compacto: o que sai do arquivo, o que continua, e a migração do formato antigo (backup, conferência, idempotência)."""
import json
import random
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from baixador.biblioteca import historico, lidos

AGORA = int(time.time() * 1000)


def gerar_antigo(obras=12, caps=120, lidos_n=100, abertas=8, terminadas=40):
    """Arquivos como o programa ANTIGO gravava: lidos duplicados no histórico, posição de capítulo terminado, todos os endereços em `conhecidos`."""
    rng = random.Random(7)
    pos, marc, lista, fichas = {}, {}, [], {}
    for o in range(obras):
        nome = f"Obra {o}"
        c = {str(n): f"https://site.com/{o}/capitulo-{n}" for n in range(1, caps + 1)} | {"12.5": f"https://site.com/{o}/capitulo-12-5"}
        fichas[f"obra{o}"] = {"id": f"obra{o}", "nome": nome, "nome_auto": False, "url": f"https://site.com/{o}/", "site": "site.com", "situacao": "andamento",
                              "conhecidos": c, "encontrado": str(caps), "baixado": str(caps - 5), "traduzido": str(caps - 5), "lido": "30", "t_lido": AGORA - 5000,
                              "pos": {"n": "30", "p": 3, "t": 9, "f": 0.5}, "t_descoberta": AGORA, "t_atualizado": AGORA}
    for i in range(lidos_n):
        rel = f"Obra {i % obras}/Cap {i:03d}"
        lista.append(rel)
        marc[rel] = {"v": True, "t": AGORA - 10_000_000 + i * 1000}
    for i in range(terminadas):                                  # terminou o capítulo: o antigo guardava p == n
        rel = f"Obra {i % obras}/Cap {i:03d}"
        pos[rel] = {"p": 167, "n": 167, "f": 1.0, "t": AGORA - 20_000_000 + i}
    for i in range(abertas):                                     # em andamento de verdade
        pos[f"Obra {i}/Cap 500"] = {"p": rng.randint(2, 100), "n": 167, "f": 0.4, "t": AGORA - i * 1000}
    marc["Obra 0/Cap 900"] = {"v": False, "t": AGORA - 777}      # desmarcado
    marc["Obra 1/Cap 901"] = {"v": True, "t": AGORA - 888}       # entrada v:true de capítulo que NÃO está mais em lidos.json
    return {"posicoes": pos, "lidos": marc, "obras": fichas}, lista


class Base(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.d = Path(t.name) / "dados"
        self.d.mkdir()
        self.bk = Path(t.name) / "bk"
        for alvo, nome in ((historico, "historico.json"), (lidos, "lidos.json")):
            p = mock.patch.object(alvo, "ARQUIVO", self.d / nome)
            p.start()
            self.addCleanup(p.stop)
        lidos._cache.update(assinatura=None, lidos=frozenset(), datas={})

    def antigo(self, **kw):
        h, lista = gerar_antigo(**kw)
        (self.d / "historico.json").write_text(json.dumps(h, ensure_ascii=False), encoding="utf-8")        # uma linha, como antes
        (self.d / "lidos.json").write_text(json.dumps(sorted(lista), ensure_ascii=False), encoding="utf-8")
        return h, lista


class Migracao(Base):
    def test_o_que_o_celular_recebe_nao_muda_e_o_arquivo_encolhe(self):
        h, lista = self.antigo()
        esperado_marcas = {rel: {"v": rel in set(lista), "t": h["lidos"].get(rel, {}).get("t", 0)} for rel in set(lista) | set(h["lidos"])}   # a regra do programa antigo
        antes = historico.resumo()
        self.assertEqual(antes["lidos"], esperado_marcas)
        r = historico.migrar(self.bk)
        self.assertTrue(r["migrado"], r)
        self.assertEqual(r["erro"], "")
        depois = historico.resumo()
        self.assertEqual(depois["lidos"], esperado_marcas)                                  # lidos e datas idênticos
        self.assertEqual(depois["obras"], antes["obras"])                                   # fichas na rede idênticas (números em faixas)
        self.assertEqual(depois["ultima"], antes["ultima"])
        self.assertLess(r["depois"], r["antes"] / 3)

    def test_posicoes_saem_so_as_que_o_leitor_ja_ignorava(self):
        h, lista = self.antigo()
        historico.migrar(self.bk)
        pos = historico.ler()["posicoes"]
        abertas = {k: v for k, v in h["posicoes"].items() if v["p"] < v["n"]}
        self.assertEqual(pos, abertas)                                                      # ficaram exatamente as em andamento, sem alteração
        self.assertTrue(all(v["p"] < v["n"] for v in pos.values()))

    def test_lidos_vao_para_lidos_json_com_data_e_o_nao_lido_fica_datado(self):
        h, lista = self.antigo()
        historico.migrar(self.bk)
        datas = json.loads((self.d / "lidos.json").read_text(encoding="utf-8"))
        self.assertEqual(set(datas), set(lista))
        self.assertEqual(datas[lista[3]], h["lidos"][lista[3]]["t"])
        sobra = json.loads((self.d / "historico.json").read_text(encoding="utf-8"))["lidos"]
        self.assertEqual(sobra, {"Obra 0/Cap 900": {"v": False, "t": AGORA - 777}, "Obra 1/Cap 901": {"v": False, "t": AGORA - 888}})   # o 2º: era v:true sem estar lido, a rede já o via como "não lido"

    def test_fichas_so_perdem_enderecos_que_nada_le(self):
        h, _ = self.antigo()
        historico.migrar(self.bk)
        for i, f in historico.ler()["obras"].items():
            velho = h["obras"][i]
            self.assertEqual(set(f["conhecidos"]), set(velho["conhecidos"]))               # todos os números continuam
            self.assertEqual({k: v for k, v in f.items() if k != "conhecidos"}, {k: v for k, v in velho.items() if k != "conhecidos"})   # demais campos iguais
            self.assertEqual({n: u for n, u in f["conhecidos"].items() if u}, {velho["baixado"]: velho["conhecidos"][velho["baixado"]]})   # só o do último baixado
        bruto = json.loads((self.d / "historico.json").read_text(encoding="utf-8"))["obras"]["obra0"]
        self.assertIsInstance(bruto["conhecidos"], str)
        self.assertTrue(bruto["conhecidos"].startswith("1-") and "12.5" in bruto["conhecidos"])

    def test_backup_exato_idempotencia_e_simulacao(self):
        self.antigo()
        originais = {n: (self.d / n).read_bytes() for n in ("historico.json", "lidos.json")}
        s = historico.migrar(self.bk, simular=True)
        self.assertTrue(s["migrado"])
        self.assertEqual({n: (self.d / n).read_bytes() for n in originais}, originais)      # simular não grava
        self.assertFalse(self.bk.exists())
        r = historico.migrar(self.bk)
        for n, b in originais.items():
            self.assertEqual((Path(r["backup"]) / "dados" / n).read_bytes(), b)
        apos = {n: (self.d / n).read_bytes() for n in originais}
        r2 = historico.migrar(self.bk)
        self.assertEqual((r2["migrado"], r2["erro"]), (False, ""))
        self.assertEqual({n: (self.d / n).read_bytes() for n in originais}, apos)           # 2ª vez: nada muda
        self.assertEqual(len(list(self.bk.iterdir())), 0) if False else self.assertEqual(sorted(p.name for p in Path(r["backup"]).iterdir()), ["dados"])

    def test_falha_na_gravacao_restaura_os_dois_arquivos(self):
        self.antigo()
        originais = {n: (self.d / n).read_bytes() for n in ("historico.json", "lidos.json")}
        with mock.patch.object(historico, "_gravar", side_effect=OSError("disco cheio")):
            r = historico.migrar(self.bk)
        self.assertFalse(r["migrado"])
        self.assertIn("restaurados", r["erro"])
        self.assertEqual({n: (self.d / n).read_bytes() for n in originais}, originais)

    def test_arquivo_ilegivel_nao_e_tocado(self):
        (self.d / "historico.json").write_text('{"posicoes": {', encoding="utf-8")
        r = historico.migrar(self.bk)
        self.assertTrue(r["erro"])
        self.assertEqual((self.d / "historico.json").read_text(encoding="utf-8"), '{"posicoes": {')

    def test_lidos_json_no_formato_de_lista_continua_valendo(self):
        (self.d / "lidos.json").write_text('["O/C1", "O/C2"]', encoding="utf-8")
        self.assertEqual(lidos.todos(), frozenset({"O/C1", "O/C2"}))
        lidos.marcar("O/C3", True, 5)
        self.assertEqual(json.loads((self.d / "lidos.json").read_text(encoding="utf-8")), {"O/C1": 0, "O/C2": 0, "O/C3": 5})


class Regras(Base):
    def test_terminar_o_capitulo_nao_guarda_posicao_mas_a_ficha_anota(self):
        self.assertTrue(historico.salvar_posicao("O/C1", 4, 10, 0.3, AGORA - 5000))
        self.assertIn("O/C1", historico.ler()["posicoes"])
        self.assertTrue(historico.salvar_posicao("O/C1", 10, 10, 1, AGORA))                # True: quem chama atualiza a ficha
        self.assertNotIn("O/C1", historico.ler()["posicoes"])
        self.assertIsNone(historico.ultima())

    def test_marcar_lido_apaga_a_posicao_mas_reler_depois_volta_a_guardar(self):
        historico.salvar_posicao("O/C1", 4, 10, 0.3, AGORA - 5000)
        lidos.marcar("O/C1", True, AGORA - 1000)
        historico.marcar_lido("O/C1", True, AGORA - 1000)
        self.assertNotIn("O/C1", historico.ler()["posicoes"])
        self.assertFalse(historico.salvar_posicao("O/C1", 2, 10, 0.1, AGORA - 3000))       # posição velha, de antes do "lido"
        self.assertTrue(historico.salvar_posicao("O/C1", 2, 10, 0.1, AGORA))               # releitura depois do "lido": volta
        self.assertEqual(historico.ler()["posicoes"]["O/C1"]["p"], 2)

    def test_posicao_velha_do_celular_nao_ressuscita_capitulo_lido_nem_terminado(self):
        historico.marcar_lido("O/C1", True, AGORA)
        antes = (self.d / "historico.json").read_bytes() if (self.d / "historico.json").exists() else b""
        r = historico.mesclar({"posicoes": {"O/C1": {"p": 3, "n": 10, "f": 0.2, "t": AGORA - 60000},
                                            "O/C2": {"p": 10, "n": 10, "f": 1, "t": AGORA - 1000}}})
        self.assertNotIn("O/C1", r["posicoes"])
        self.assertNotIn("O/C2", r["posicoes"])
        self.assertEqual((self.d / "historico.json").read_bytes() if (self.d / "historico.json").exists() else b"", antes)   # e nada foi regravado à toa

    def test_leitura_terminada_reenviada_a_cada_sincronia_anota_a_ficha_uma_vez(self):
        historico._vistas.clear()
        chamadas = []
        corpo = {"posicoes": {"O/C2": {"p": 10, "n": 10, "f": 1, "t": AGORA - 1000}}}
        with mock.patch.object(historico, "anotar_capitulo", side_effect=lambda *a, **k: chamadas.append(1)):
            for _ in range(4):
                historico.mesclar(corpo, lambda rel: Path("/x"))
        self.assertEqual(len(chamadas), 1)

    def test_nao_lido_e_datado_e_o_mais_novo_vence(self):
        historico.marcar_lido("O/C1", True, AGORA - 5000)
        historico.marcar_lido("O/C1", False, AGORA - 2000)
        self.assertNotIn("O/C1", lidos.todos())
        self.assertEqual(historico.resumo()["lidos"]["O/C1"], {"v": False, "t": AGORA - 2000})
        historico.mesclar({"lidos": {"O/C1": {"v": True, "t": AGORA - 3000}}})            # o celular marcou ANTES do desmarcar do notebook
        self.assertNotIn("O/C1", lidos.todos())
        historico.mesclar({"lidos": {"O/C1": {"v": True, "t": AGORA}}})
        self.assertEqual(lidos.datas()["O/C1"], AGORA)
        self.assertNotIn("O/C1", historico.ler()["lidos"])                               # voltou a lido: some o registro de "não lido"
        self.assertEqual(historico.resumo()["lidos"]["O/C1"], {"v": True, "t": AGORA})


class Faixas(unittest.TestCase):
    def test_ida_e_volta_sem_perder_numero_nem_endereco_do_baixado(self):
        rng = random.Random(1)
        for _ in range(200):
            nums = {str(n) for n in rng.sample(range(0, 3000), rng.randint(0, 400))} | {f"{n}.{rng.choice(['5', '25', '1'])}" for n in rng.sample(range(0, 50), rng.randint(0, 6))}
            ficha = {"nome": "X", "baixado": rng.choice(sorted(nums)) if nums else None, "conhecidos": {n: f"/c/{n}" for n in nums}}
            g = historico._compactar(ficha)
            gravado = json.loads(json.dumps(g))
            historico._expandir(gravado)
            self.assertEqual(set(gravado["conhecidos"]), nums)
            self.assertEqual({n: u for n, u in gravado["conhecidos"].items() if u}, {ficha["baixado"]: f"/c/{ficha['baixado']}"} if ficha["baixado"] else {})

    def test_capitulo_zero_dentro_de_faixa_nao_some(self):
        self.assertEqual(historico._de_faixas("0-2,5"), ["0", "1", "2", "5"])

    def test_chave_fora_do_padrao_nao_e_compactada(self):
        ficha = {"nome": "X", "conhecidos": {"1": "a", "abc": "b"}}
        self.assertEqual(historico._compactar(ficha), ficha)


if __name__ == "__main__":
    unittest.main()
