"""Balão com vários blocos de texto (balões ligados, inclusive cruzando a emenda entre páginas): cada pedaço da tradução vai na página
e na caixa do seu bloco; qualquer dado inválido faz a fala voltar a ser desenhada inteira, como antes."""
import copy
import unittest

from baixador.biblioteca import capitulo


def traducao():
    def pagina(n):
        return {"number": n, "file": f"{n:03d}.webp", "width": 800, "height": 1500, "units": []}
    p20, p21 = pagina(20), pagina(21)
    p20["units"].append({
        "id": "p020-b3", "translation": "Você poderia me dizer, por que está tentando me sequestrar",
        "render": {"mode": "texto", "box": [54, 1106, 666, 395], "fontMax": 120, "ink": "#111111", "perfil": [],
                   "blocos": [{"page": 20, "box": [107, 1256, 376, 163], "texto": "Você poderia me dizer,", "fonteMax": 39},
                              {"page": 21, "box": [336, 0, 330, 138], "texto": "por que está tentando me sequestrar", "fonteMax": 39}]},
    })
    return {"pages": [p20, p21]}


def falas(t, numero):
    medidas = capitulo._medidas_das_paginas(t)
    pg = next(p for p in t["pages"] if p["number"] == numero)
    return capitulo._falas_usuario(pg, 800, 1500, capitulo._blocos_por_pagina(t), medidas)


class BlocosDaFala(unittest.TestCase):
    def test_cada_bloco_vai_na_sua_pagina(self):
        t = traducao()
        a, b = falas(t, 20), falas(t, 21)
        self.assertEqual([f["texto"] for f in a], ["Você poderia me dizer,"])
        self.assertEqual([f["texto"] for f in b], ["por que está tentando me sequestrar"])
        self.assertEqual(b[0]["caixa"], [336.0, 0.0, 330.0, 138.0])
        self.assertEqual((a[0]["fonteMax"], a[0]["perfil"]), (39.0, []))

    def test_bloco_invalido_volta_para_a_fala_inteira(self):
        for estraga in (lambda b: b[1].update(page=99), lambda b: b[0].update(box=[1, 2, -3, 4]), lambda b: b[1].update(texto="  ")):
            t = traducao()
            estraga(t["pages"][0]["units"][0]["render"]["blocos"])
            a, b = falas(t, 20), falas(t, 21)
            self.assertEqual([f["texto"] for f in a], ["Você poderia me dizer, por que está tentando me sequestrar"])
            self.assertEqual(b, [])

    def test_sem_blocos_nada_muda(self):
        t = traducao()
        del t["pages"][0]["units"][0]["render"]["blocos"]
        self.assertEqual(len(falas(t, 20)), 1)
        self.assertEqual(falas(t, 21), [])


if __name__ == "__main__":
    unittest.main()
