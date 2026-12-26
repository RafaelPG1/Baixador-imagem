const { test } = require('node:test');
const assert = require('node:assert');
const { naPagina, coberto, ponte } = require('../www/tela.js');

test('bloco lido na tela vai para a página certa, em pixels da imagem', () => {
  const trechos = [{ topo: 0, base: 300, esq: 0, cima: -500, escala: 2 }, { topo: 300, base: 800, esq: 0, cima: 300, escala: 2 }];
  const p = naPagina({ x: 10, y: 400, w: 100, h: 50 }, trechos);
  assert.strictEqual(p.t, trechos[1]);
  assert.deepStrictEqual([p.x, p.y, p.w, p.h], [20, 200, 200, 100]);
  assert.strictEqual(naPagina({ x: 0, y: 900, w: 10, h: 10 }, trechos), null);
});

test('bloco já traduzido pelo projeto é ignorado; vizinho não', () => {
  const caixas = [{ x: 100, y: 100, width: 200, height: 80 }];
  assert.ok(coberto({ x: 110, y: 110, w: 100, h: 40 }, caixas));
  assert.ok(!coberto({ x: 100, y: 300, w: 200, h: 80 }, caixas));
});

test('no quadro do app a ponte da página de fora vence a do quadro (o Android ignora a do quadro)', () => {
  const com = (p) => ({ Capacitor: { Plugins: { TradutorTela: p } } });
  const fora = {}, dentro = {};
  assert.strictEqual(ponte({ parent: com(fora), ...com(dentro) }, 'TradutorTela'), fora);
  assert.strictEqual(ponte({ parent: {}, ...com(dentro) }, 'TradutorTela'), dentro);
});
