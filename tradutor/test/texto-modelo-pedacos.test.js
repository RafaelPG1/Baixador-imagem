// Cap 71 (detecções reais gravadas do modelo): dois jeitos de uma fala de balão sumir da imagem traduzida.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { incorporarTextosDoModelo } from '../src/vision/texto-modelo.js';

const poly = ([x, y, w, h]) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const bal = (id, bbox) => ({ id, kind: 'balloon', bbox, polygon: poly(bbox), textIds: [] });

test('p40: pedaço de balão falso dentro da caixa quadrada não adota o texto do modelo', () => {
  const b = bal(1, [539, 1034, 84, 103]);
  const ter = { id: 9, kind: 'balloon_text', balloonId: 1, bbox: [539, 1052, 47, 60], certainty: 'média' };
  b.textIds = [9];
  const page = { width: 760, height: 1361, balloons: [b], texts: [ter] };
  const r = incorporarTextosDoModelo(page, [{ classe: 'text_bubble', score: 0.966, bbox: [85, 1041, 513, 144] }]);
  const novo = r.texts.find((t) => t.kind === 'model_text');
  assert.ok(novo, 'a fala inteira vira model_text');
  assert.deepEqual(novo.bbox, [85, 1041, 513, 144]);
  assert.equal(r.texts.some((t) => t.id === 9), false, 'o trecho "TER" do pedaço sai');
});

test('texto que ocupa quase todo o bloco do modelo não faz o balão pequeno virar "pedaço"', () => {
  const b = bal(1, [-1, 1064, 189, 215]);
  const t = { id: 1, kind: 'balloon_text', balloonId: 1, bbox: [61, 1158, 627, 120], certainty: 'média' };
  const page = { width: 760, height: 1500, balloons: [b], texts: [t] };
  const r = incorporarTextosDoModelo(page, [{ classe: 'text_bubble', score: 0.809, bbox: [41, 1129, 684, 149] }]);
  assert.ok(r.texts.some((x) => x.id === 1), 'comportamento antigo preservado');
});

test('p35/p36: texto cortado na emenda que o modelo confirma vira model_text e mantém o vínculo', () => {
  const t = { id: 1, kind: 'free_text', bbox: [193, 1481, 212, 19], continues: 'next', balloonId: null, certainty: 'média' };
  const r = incorporarTextosDoModelo({ width: 760, height: 1500, balloons: [], texts: [t] }, [{ classe: 'text_bubble', score: 0.553, bbox: [178, 1469, 242, 31] }]);
  assert.equal(r.texts.length, 1);
  assert.equal(r.texts[0].kind, 'model_text');
  assert.equal(r.texts[0].continues, 'next');
  assert.deepEqual(r.texts[0].bbox, [193, 1481, 212, 19]);
});
