// Imagens muito verticais: fatiamento com sobreposição, coordenadas absolutas, sem duplicar nem perder balões nas emendas.
// As imagens são SINTÉTICAS: provam a mecânica (plano, soma de offsets, mescla), não a qualidade da detecção em páginas reais.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { ASPECTO_FATIAR, deveFatiar, juntarFatias, planoDeFatias } from '../src/vision/tiles.js';
import { loadCv } from '../src/vision/detect.js';
import { analyze } from '../src/vision/run.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('deveFatiar: só imagem muito vertical; páginas comuns seguem o caminho de sempre', () => {
  assert.equal(ASPECTO_FATIAR, 2.5);
  assert.equal(deveFatiar(940, 991), false);
  assert.equal(deveFatiar(800, 1100), false);
  assert.equal(deveFatiar(720, 1800), true);
  assert.equal(deveFatiar(720, 27755), true);
  assert.equal(deveFatiar(4000, 3000), false);
});

test('planoDeFatias: cobre 0..h sem buraco, com sobreposição, último bloco encostado no fim', () => {
  for (const [w, h] of [[720, 27755], [720, 1800], [1000, 5000], [2000, 9000], [720, 3000]]) {
    const { altura, sobreposicao, plano } = planoDeFatias(w, h);
    assert.equal(plano[0][0], 0);
    assert.equal(plano.at(-1)[1], h);
    assert.ok(plano.every(([a, b]) => b - a <= altura && b - a > 0));
    for (let i = 1; i < plano.length; i++) assert.ok(plano[i - 1][1] - plano[i][0] >= sobreposicao, `sobreposição entre os blocos ${i - 1} e ${i}`);
    assert.ok(altura * w <= 3.5e6 + w, 'bloco cabe no limite de pixels');
  }
  const g = planoDeFatias(720, 27755); // altura 1296, passo 648
  assert.equal(g.plano.length, Math.ceil((27755 - g.altura) / (g.altura - g.sobreposicao)) + 1);
});

const bloco = (balloons, texts = []) => ({ balloons, texts });
const bal = (id, bbox) => ({ id, kind: 'balloon', certainty: 'alta', bbox, polygon: [[bbox[0], bbox[1]], [bbox[0] + bbox[2], bbox[1]], [bbox[0] + bbox[2], bbox[1] + bbox[3]], [bbox[0], bbox[1] + bbox[3]]], textIds: [] });
const txt = (id, bbox, balloonId) => ({ id, kind: balloonId ? 'balloon_text' : 'free_text', certainty: 'alta', orientation: 'horizontal', bbox, balloonId: balloonId ?? null });

test('juntarFatias: soma o início do bloco no y, não duplica o que aparece em dois blocos e prefere a versão não cortada', () => {
  // bloco 0 = y 0..1000; bloco 1 = y 600..1600 (sobreposição 400). O balão A (y 700..900) aparece nos dois; o balão B (y 950..1100) está cortado no fim do bloco 0
  const b0 = bloco([bal(1, [100, 700, 200, 200]), bal(2, [100, 950, 200, 50])], [txt(1, [120, 750, 150, 40], 1), txt(2, [120, 960, 150, 30], 2), txt(3, [400, 800, 80, 30], null)]);
  const b1 = bloco([bal(1, [100, 100, 200, 200]), bal(2, [100, 350, 200, 150])], [txt(1, [120, 150, 150, 40], 1), txt(2, [120, 360, 150, 100], 2), txt(3, [400, 200, 80, 30], null)]);
  const r = juntarFatias([{ y0: 0, y1: 1000, page: b0 }, { y0: 600, y1: 1600, page: b1 }]);
  assert.equal(r.balloons.length, 2, 'A uma vez só; B só a versão inteira (do bloco 1)');
  assert.deepEqual(r.balloons.map((b) => b.bbox), [[100, 700, 200, 200], [100, 950, 200, 150]]);
  assert.deepEqual(r.balloons.map((b) => b.id), [1, 2]);
  assert.deepEqual(r.balloons.map((b) => b.textIds), [[1], [2]]);
  assert.equal(r.texts.length, 3, 'um texto por balão e o texto livre uma vez só');
  assert.deepEqual(r.texts.map((t) => [t.id, t.balloonId, t.bbox]), [[1, 1, [120, 750, 150, 40]], [2, 2, [120, 960, 150, 100]], [3, null, [400, 800, 80, 30]]]);
  assert.ok(r.balloons.every((b) => !('fatia' in b) && !('cut' in b)));
});

test('juntarFatias: balão maior que a sobreposição, visto só cortado nos dois blocos, não some', () => {
  const b0 = bloco([bal(1, [50, 300, 300, 700])]), b1 = bloco([bal(1, [50, 0, 300, 400])]); // bloco 0: y 0..1000; bloco 1: y 700..1700
  const r = juntarFatias([{ y0: 0, y1: 1000, page: b0 }, { y0: 700, y1: 1700, page: b1 }]);
  assert.ok(r.balloons.length >= 1);
  assert.ok(r.balloons.some((b) => b.bbox[1] <= 300 && b.bbox[1] + b.bbox[3] >= 1000));
});

async function imagemAlta(H, centros) {
  const b = (cx, cy) => `<ellipse cx="${cx}" cy="${cy}" rx="200" ry="110" fill="#fff" stroke="#111" stroke-width="4"/>` +
    [0, 1].map((i) => `<text x="${cx}" y="${cy - 14 + i * 30 + 8}" font-family="DejaVu Sans, Arial, sans-serif" font-weight="bold" font-size="26" text-anchor="middle" fill="#111">${i ? 'YOU DID THAT!' : "I CAN'T BELIEVE"}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${H}"><rect width="720" height="${H}" fill="#b9c4d6"/>${centros.map((c) => b(360, c)).join('')}</svg>`;
  const dir = await mkdtemp(path.join(tmpdir(), 'alta-'));
  const file = path.join(dir, '001.png');
  await sharp(Buffer.from(svg)).png().toFile(file);
  return file;
}

test('analyze em página 720 × 9.000: balões nas emendas dos blocos ficam todos, sem duplicata, com y exato', async () => {
  const H = 9000, { plano } = planoDeFatias(720, H);
  // um balão em cada borda interna de bloco (início e fim) e alguns no meio
  const centros = [...new Set([...plano.slice(1).flatMap(([a]) => [a + 5, a + 120]), ...plano.slice(0, -1).map(([, b]) => b - 5), 700, 4400])].sort((a, b) => a - b)
    .filter((c, i, v) => i === 0 || c - v[i - 1] > 300 /* balões não se encostam */).filter((c) => c > 130 && c < H - 130);
  const file = await imagemAlta(H, centros);
  const r = await analyze(await loadCv(), file);
  assert.equal(r.width, 720); assert.equal(r.height, H);
  assert.ok(r.fatias.n > 1);
  assert.equal(r.balloons.length, centros.length, `esperado ${centros.length} balões, achou ${r.balloons.length}`);
  const ys = r.balloons.map((b) => b.bbox[1] + b.bbox[3] / 2);
  centros.forEach((c, i) => assert.ok(Math.abs(ys[i] - c) <= 3, `balão ${i}: y ${ys[i]} vs verdadeiro ${c}`));
  assert.deepEqual(r.balloons.map((b) => b.id), centros.map((_, i) => i + 1));
  assert.equal(r.texts.filter((t) => t.balloonId != null).length, centros.length);
  for (const b of r.balloons) assert.equal(b.textIds.length, r.texts.filter((t) => t.balloonId === b.id).length);
});

test('analyze: página comum (800 × 1100) não é fatiada e devolve o mesmo formato de sempre', async () => {
  const file = await imagemAlta(1100, [300, 800]);
  await sharp(file).resize(800, 1100, { fit: 'fill' }).toFile(file.replace('.png', '_b.png'));
  const r = await analyze(await loadCv(), file.replace('.png', '_b.png'));
  assert.equal(r.fatias, undefined);
  assert.equal(r.height, 1100);
  assert.ok(r.balloons.length >= 1);
});
