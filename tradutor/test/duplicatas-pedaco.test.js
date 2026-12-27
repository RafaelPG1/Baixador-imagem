import test from 'node:test';
import assert from 'node:assert/strict';
import { mesmaFala } from '../src/vision/duplicatas.js';

test('duplicatas: pedaço cortado de outra fala, com a caixa inflada pelo desenho, é a mesma fala', () => {
  const cheia = { bbox: [265, 30, 367, 119], text: "WHAT'S HAPPENING? WHY IS THE SPELL FORMATION SUDDENLY..." };
  assert.deepEqual(mesmaFala({ bbox: [560, 36, 202, 408], text: 'HY IS ATION' }, cheia), { ab: 1, ba: 0 });
  assert.equal(mesmaFala({ bbox: [560, 36, 202, 408], text: 'WHY IS THE' }, cheia), null);       // palavras inteiras: pode ser outra fala
  assert.equal(mesmaFala({ bbox: [700, 36, 100, 408], text: 'HY IS ATION' }, cheia), null);     // caixas separadas
});
