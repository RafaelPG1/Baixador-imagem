// Texto sem balão: leituras reais dos capítulos 016, 017, 021–023 e 044.
import test from 'node:test';
import assert from 'node:assert/strict';
import { recusaDeTextoLivre } from '../src/vision/texto-livre.js';
import { incorporarTextosDoModelo } from '../src/vision/texto-modelo.js';
import { buildUnits } from '../src/vision/ocr.js';
import { autorizarLimpezaTextoModelo } from '../src/vision/autorizacao.js';

test('narração e fala sobre a arte passam', () => {
  for (const [t, c] of [['NO... THAT WASN\'T EVEN LOVE.', 93], ['WEAKNESSES: TERRIBLE LIAR,FIERCELY PROUD.', 95], ['WHY ME~~2ll', 71],
    ['OBTAINED SKILL [FLAME SLASHER]!', 75], ['[SKILL] HOWLING.', 82], ['WHAT A CRUEL REQUEST THIS IS.', 84]]) assert.equal(recusaDeTextoLivre(t, c), null, t);
});

test('anúncio, créditos, ruído e onomatopeia ficam de fora', () => {
  for (const [t, c] of [['READ THIS SERIES ONLY AT:', 96], ['We are Hiring!', 89], ['Why Violet Scans? Curated webtoons', 92], ['Original Novel Harnenn Comic Seobo', 93],
    ['che: FOE] 714;', 53], ['Po Sen', 66], ['Th Antagonists', 89], ['BOOM BOOM', 95], ['HOWLING', 90], ['A A A', 90]]) assert.notEqual(recusaDeTextoLivre(t, c), null, t);
});

const pagina = (texts = [], balloons = []) => ({ number: 1, file: 'p.png', width: 800, height: 1600, texts, balloons });
const livre = { classe: 'text_free', score: 0.9, bbox: [100, 500, 400, 120] };

test('text_free vira candidato só sem texto de balão no lugar e com confiança no modelo', () => {
  assert.equal(incorporarTextosDoModelo(pagina(), [livre]).texts.filter((t) => t.livre).length, 1);
  assert.equal(incorporarTextosDoModelo(pagina(), [{ ...livre, score: 0.6 }]).texts.length, 0);
  const comBalao = pagina([{ id: 1, kind: 'balloon_text', balloonId: 7, bbox: [110, 510, 300, 80] }], [{ id: 7, bbox: [80, 480, 460, 180], polygon: [[80, 480], [540, 480], [540, 660], [80, 660]] }]);
  assert.equal(incorporarTextosDoModelo(comBalao, [livre]).texts.filter((t) => t.livre).length, 0);
});

test('buildUnits: o texto sem balão entra na altura dele e não muda ids nem a ordem das outras falas', () => {
  const t = (id, y, extra = {}) => ({ id, kind: 'model_text', bbox: [100, y, 200, 60], orientation: 'horizontal', ...extra });
  const u = buildUnits([pagina([t(1, 100), t(2, 900), t(3, 500, { livre: true })])]);
  assert.deepEqual(u.map((x) => x.id), ['p001-t1', 'p001-t3', 'p001-t2']);
  assert.equal(u[1].livre, true);
});

test('texto sem balão nunca é apagado, mesmo dentro de um bubble do modelo', () => {
  const r = autorizarLimpezaTextoModelo({ unidade: { kind: 'model_text', livre: true, balloonId: null, bbox: [100, 100, 120, 40], text: 'HELLO THERE FRIEND', status: 'ok', confidence: 90, balaoModelo: { id: 1, score: 0.95, bbox: [60, 60, 200, 120] } }, modo: 'modelo' });
  assert.equal(r.ok, false);
});

test('letras tomadas por balões minúsculos não escondem a narração (Cap 23, p93)', () => {
  const textos = [0, 1, 2].map((i) => ({ id: i + 1, kind: 'balloon_text', balloonId: 7 + i, bbox: [120 + 60 * i, 520, 20, 30] }));
  assert.equal(incorporarTextosDoModelo(pagina(textos), [livre]).texts.filter((t) => t.livre).length, 1);
});
