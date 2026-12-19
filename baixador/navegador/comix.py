"""Leitor do Comix: prova de que o capítulo está completo, sem depender de tempo parado.

O leitor tem um contador "3 / 24" e um contêiner com um bloco por página (24 blocos de mesmo formato). Com isso dá para saber
QUAIS páginas faltam. Se o leitor não for reconhecido (o site mudou, modo de página única, sem contador), nada aqui age e o
baixador segue o método padrão.
"""

from __future__ import annotations

# Devolve null (leitor não reconhecido) ou {total, paginas: [[endereços já carregados do bloco 0], [do bloco 1], ...], perto: [blocos na tela]}.
JS_LEITOR = r"""
() => {
  // comentários nunca são o leitor: nem como contêiner das páginas nem como fonte de imagens
  const emComentario = (e) => !!e.closest('.cm-widget,.cm-item,[class*="comment" i],[id*="comment" i]');
  const totais = new Set();
  for (const e of document.body.querySelectorAll('*')) {
    if (e.firstElementChild) continue;
    const m = /^\s*\d+\s*\/\s*(\d+)\s*$/.exec(e.textContent || '');
    if (m && +m[1] >= 2) totais.add(+m[1]);
  }
  if (!totais.size) return null;
  const formato = (e) => e.tagName + '.' + (e.getAttribute('class') || '');
  const minL = Math.min(200, innerWidth * 0.3);
  const pronta = (i) => i.complete && i.naturalWidth >= 200 && i.naturalHeight >= 100 && /^https?:/.test(i.currentSrc || i.src);
  let melhor = null;
  for (const pai of document.body.querySelectorAll('*')) {
    if (pai.children.length < 2 || emComentario(pai)) continue;
    const grupos = new Map();
    for (const f of pai.children) { const k = formato(f); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(f); }
    for (const blocos of grupos.values()) {
      if (!totais.has(blocos.length)) continue;
      const caixas = blocos.map(b => b.getBoundingClientRect());
      // uma coluna só, um bloco abaixo do outro (descarta grades de capas/recomendações)
      if (!caixas.every((r, k) => k === 0 || r.top >= caixas[k - 1].bottom - 2)) continue;
      // contam as imagens grandes e as que ainda não carregaram (ícones pequenos prontos ficam de fora)
      const imagens = blocos.map(b => [...b.querySelectorAll('img')].filter(i => !emComentario(i) && i.getBoundingClientRect().width >= minL || !i.complete || !i.naturalWidth));
      if (!imagens.some(l => l.some(pronta))) continue;
      const altura = pai.getBoundingClientRect().height;
      if (!melhor || altura > melhor.altura) melhor = {altura, blocos, imagens, pronta};
    }
  }
  if (!melhor) return null;
  document.querySelectorAll('[data-baixador-pag]').forEach(e => e.removeAttribute('data-baixador-pag'));
  melhor.blocos.forEach((b, k) => b.setAttribute('data-baixador-pag', k));
  // um bloco só vale quando TODAS as imagens dele estão prontas
  const perto = [];
  melhor.blocos.forEach((b, k) => { const r = b.getBoundingClientRect(); if (r.bottom > 0 && r.top < innerHeight) perto.push(k); });
  return {total: melhor.blocos.length, perto, paginas: melhor.imagens.map(l => l.length && l.every(melhor.pronta) ? l.map(i => i.currentSrc || i.src) : [])};
}
"""


def eh_comix(url: str) -> bool:
    return "comix" in (url or "").lower()


class EstadoLeitor:
    """Lembra o que já apareceu em cada bloco (o leitor pode descarregar as páginas que saíram da tela)."""

    def __init__(self) -> None:
        self.total = 0
        self.paginas: dict = {}
        self.perto: list = []

    def ler(self, pagina) -> bool:
        lido = pagina.evaluate(JS_LEITOR)
        if not lido:
            self.perto = []
            return False
        if lido["total"] != self.total:            # primeira leitura, ou o leitor cresceu: recomeça a conta
            self.total, self.paginas = lido["total"], {}
        self.perto = lido["perto"]
        for indice, urls in enumerate(lido["paginas"]):
            if urls:
                self.paginas[indice] = [u.split("#")[0] for u in urls]
        return True

    def faltando(self, obtidas: set) -> list:
        """Índices dos blocos cujas imagens ainda não foram todas GUARDADAS."""
        return [i for i in range(self.total) if not self.paginas.get(i) or any(u not in obtidas for u in self.paginas[i])]

    def completo(self, obtidas: set) -> bool:
        return self.total > 0 and not self.faltando(obtidas)

    def em_ordem(self) -> list:
        return [u for i in sorted(self.paginas) for u in self.paginas[i]]
