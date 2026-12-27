import test from 'node:test';
import assert from 'node:assert/strict';
import { medirLetras, classificarEstilo, tarjaDoOriginal, corDaLetra } from '../src/vision/estilo.js';

const W = 400, H = 120, bbox = [40, 30, 320, 60];
// "letras": hastes com travessa, numa linha de 40 px de altura; `inclina` desloca o alto para a direita
function cena({ largura = 26, traco = 6, inclina = 0, fundo = () => 255 } = {}) {
  const rgb = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgb.fill(fundo(x, y), (y * W + x) * 3, (y * W + x) * 3 + 3);
  const pinta = (x, y) => rgb.fill(0, (y * W + x) * 3, (y * W + x) * 3 + 3);
  for (let n = 0; n < 7; n++) for (let y = 0; y < 40; y++) for (let x = 0; x < largura; x++) {
    if (x < traco || x >= largura - traco || (y >= 17 && y < 17 + traco)) pinta(50 + n * (largura + 10) + x + Math.round(inclina * (40 - y)), 40 + y);
  }
  return Object.assign(medirLetras({ rgb, W, H, bbox, texto: 'ABCDEFG' }), { pagina: { rgb, W, H } });
}

test('estilo: quadrinhos, condensada, itálico e manuscrita saem da forma das letras', () => {
  assert.equal(classificarEstilo(cena(), 'ABCDEFG'), 'quadrinhos');
  assert.equal(classificarEstilo(cena({ largura: 18, traco: 5 }), 'ABCDEFG'), 'condensada');
  assert.equal(classificarEstilo(cena({ inclina: 0.24 }), 'ABCDEFG'), 'quadrinhos-italico');
  assert.equal(classificarEstilo(cena({ traco: 3 }), 'abcdefg'), 'manuscrita');
  assert.equal(classificarEstilo(null, 'A'), 'quadrinhos');
});

test('tarja: cobre a linha do original na cor do fundo; sobre desenho não há tarja', () => {
  const t = tarjaDoOriginal(cena());
  assert.equal(t.cor, '#ffffff');
  assert.equal(t.linhas.length, 1);
  assert.deepEqual(t.linhas[0].slice(1), [40, t.linhas[0][2], 40]);
  assert.equal(tarjaDoOriginal(cena({ fundo: (x, y) => ((x >> 4) + (y >> 4)) % 3 * 90 })), null);
});

test('tarja: fundo em degradê vira uma cor por linha; linha sobre desenho recusa a tarja inteira', () => {
  const liso = cena({ fundo: (x, y) => 250 - y });
  const t = tarjaDoOriginal({ ...liso, uniforme: 0.2 }, liso.pagina);
  assert.equal(t.linhas[0].length, 5);
  const arte = cena({ fundo: (x, y) => ((x >> 4) + (y >> 4)) % 3 * 90 });
  assert.equal(tarjaDoOriginal({ ...arte, uniforme: 0.2 }, arte.pagina), null);
});

test('cor da letra: colorida e escura é mantida; cinza, clara ou sem contorno branco não muda', () => {
  assert.equal(corDaLetra({ cor: [111, 40, 140] }, '#ffffff'), '#6f288c');
  assert.equal(corDaLetra({ cor: [90, 90, 95] }, '#ffffff'), null);
  assert.equal(corDaLetra({ cor: [250, 170, 180] }, '#ffffff'), null);
  assert.equal(corDaLetra({ cor: [111, 40, 140] }, '#000000'), null);
});
