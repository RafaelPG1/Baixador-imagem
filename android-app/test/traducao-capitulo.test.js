'use strict';
const test = require('node:test'), assert = require('node:assert');
const T = require('../www/traducao-capitulo.js');

test('tira: páginas de larguras diferentes entram na mesma escala, sem buraco', () => {
  const t = T.tira([{ w: 690, h: 1335 }, { w: 1080, h: 2000 }]);
  assert.equal(t.paginas[1].topo, t.paginas[0].h);
  assert.equal(t.total, Math.round(1335 * 1080 / 690) + 2000);
});

test('cada bloco cai em uma janela só, mesmo em cima da emenda, e a janela o contém inteiro', () => {
  const total = 6000;
  for (let cy = 60; cy < total - 60; cy += 7) {
    const b = { x: 0, y: cy - 50, w: 300, h: 100 };
    const donas = [0, 1, 2, 3, 4, 5].filter((i) => T.doNucleo(b, i));
    assert.ok(donas.length >= 1);
    for (const i of donas) { const j = T.janela(i, total); assert.ok(b.y >= j.y0 && b.y + b.h <= j.y1); }
  }
});

test('página pede todas as janelas que podem ter bloco encostando nela', () => {
  const t = T.tira([{ w: 1080, h: 1100 }, { w: 1080, h: 1100 }, { w: 1080, h: 400 }]);
  assert.deepEqual(T.janelasDaPagina(t.paginas[0], t.total), [0, 1]);
  assert.deepEqual(T.janelasDaPagina(t.paginas[1], t.total), [0, 1, 2]);
  assert.deepEqual(T.janelasDaPagina(t.paginas[2], t.total), [1, 2]);
});

test('o mesmo balão lido por duas janelas entra uma vez', () => {
  const a = { x: 10, y: 1080, w: 200, h: 60 }, b = { x: 12, y: 1083, w: 198, h: 58 }, c = { x: 600, y: 1080, w: 100, h: 60 };
  assert.deepEqual(T.semRepetidos([a, b, c]), [a, c]);
});
