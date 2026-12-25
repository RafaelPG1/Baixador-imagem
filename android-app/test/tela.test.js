const { test } = require('node:test');
const assert = require('node:assert');
const { pedacos, coberto } = require('../www/tela.js');

test('tira alta: só os pedaços visíveis, com folga, sem passar do fim', () => {
  assert.deepStrictEqual(pedacos(1000, 10000, 0, 900).map((p) => [p.i, p.y0, p.y1]), [[0, 0, 1850]]);
  assert.deepStrictEqual(pedacos(1000, 10000, 1500, 2400).map((p) => p.i), [0, 1]);
  assert.strictEqual(pedacos(1000, 3000, 2900, 5000)[0].y1, 3000);
  assert.strictEqual(pedacos(1000, 3000, -500, -10).length, 0);
});

test('bloco já traduzido pelo projeto é ignorado; vizinho não', () => {
  const caixas = [{ x: 100, y: 100, width: 200, height: 80 }];
  assert.ok(coberto({ x: 110, y: 110, w: 100, h: 40 }, caixas));
  assert.ok(!coberto({ x: 100, y: 300, w: 200, h: 80 }, caixas));
});
