import test from 'node:test';
import assert from 'node:assert/strict';
import { cobrirFundoLiso } from '../src/vision/cobertura.js';
import { formatoDoFundo } from '../src/vision/clean.js';

const W = 300, H = 220, bbox = [90, 80, 120, 50], TEXTO = 'LOOK OUT BEHIND YOU';
function balao(fundo = () => 255) {
  const rgb = new Uint8Array(W * H * 3);
  const pintar = (x0, y0, w, h, v) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) rgb.fill(v, (y * W + x) * 3, (y * W + x) * 3 + 3); };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgb.fill(fundo(x, y), (y * W + x) * 3, (y * W + x) * 3 + 3);
  pintar(40, 40, 220, 4, 0); pintar(40, 176, 220, 4, 0); pintar(40, 40, 4, 140, 0); pintar(256, 40, 4, 140, 0); // contorno
  for (let x = 95; x < 200; x += 14) { pintar(x, 85, 6, 14, 0); pintar(x, 110, 6, 14, 0); }                      // duas linhas de "letras"
  return { rgb, pintar };
}
const cobrir = (rgb) => cobrirFundoLiso({ rgb, W, H, bbox, texto: TEXTO, confianca: 90 });
const alfa = (c, x, y) => c.alfa[(y - c.y0) * c.rw + x - c.x0];

test('fundo liso: cobre as letras, não toca o contorno, e a caixa da tradução fica centrada no balão', () => {
  const { rgb } = balao();
  const c = cobrir(rgb);
  assert.ok(c.ok, c.motivo);
  assert.deepEqual(c.cor, [255, 255, 255]);
  assert.equal(alfa(c, 98, 90), 255);
  for (let y = c.y0; y < c.y0 + c.rh; y++) for (let x = c.x0; x < c.x0 + c.rw; x++) if (!rgb[(y * W + x) * 3] && (y < 44 || x < 44)) assert.equal(alfa(c, x, y), 0);
  const { box: [x, y, w, h], perfil } = formatoDoFundo({ rgb, W, H, bbox, cobertura: c });
  assert.ok(Math.abs(x + w / 2 - 150) <= 3 && Math.abs(y + h / 2 - 105) <= 3, `centro ${x + w / 2},${y + h / 2}`);
  assert.ok(x >= 44 && y >= 44 && x + w <= 256 && y + h <= 176 && perfil.length > 5);
});

test('fundo liso: recusa degradê, arte dentro da caixa, anúncio e leitura fraca', () => {
  assert.equal(cobrir(balao((x) => 140 + (x >> 2)).rgb).ok, false);
  const { rgb, pintar } = balao();
  pintar(40, 100, 130, 6, 0); // traço que sai do contorno e atravessa o texto
  assert.equal(cobrir(rgb).motivo, 'arte-na-caixa');
  assert.equal(cobrirFundoLiso({ rgb: balao().rgb, W, H, bbox, texto: 'READ ON OUR WEBSITE', confianca: 90 }).ok, false);
  assert.equal(cobrirFundoLiso({ rgb: balao().rgb, W, H, bbox, texto: TEXTO, confianca: 20 }).ok, false);
});

test('fundo liso: fala cortada na emenda entre duas imagens não é coberta pela metade', () => {
  const { rgb } = balao();
  const corte = 140; // a imagem termina logo abaixo do texto, ainda dentro do balão
  assert.equal(cobrirFundoLiso({ rgb: rgb.subarray(0, W * corte * 3), W, H: corte, bbox, texto: TEXTO, confianca: 90 }).motivo, 'texto-cortado');
});

for (const n of [2, 3]) test(`fundo liso: ${n} balões conectados dão uma caixa por fala, dentro do próprio balão e sem sobreposição`, () => {
  const W2 = 800, H2 = 420, R = 120, rgb = new Uint8Array(W2 * H2 * 3).fill(128);
  const centros = [[150, 140], [360, 210], [570, 280]].slice(0, n);
  const dentro = (x, y, r) => centros.some(([a, b]) => (x - a) ** 2 + (y - b) ** 2 <= r * r);
  for (let y = 0; y < H2; y++) for (let x = 0; x < W2; x++) if (dentro(x, y, R + 4)) rgb.fill(dentro(x, y, R) ? 255 : 0, (y * W2 + x) * 3, (y * W2 + x) * 3 + 3);
  const falas = centros.map(([a, b]) => {
    for (let x = a - 55; x < a + 50; x += 14) for (const top of [b - 20, b + 5]) for (let y = top; y < top + 14; y++) rgb.fill(0, (y * W2 + x) * 3, (y * W2 + x + 6) * 3);
    return { centro: [a, b], bbox: [a - 60, b - 25, 120, 50] };
  });
  const caixas = falas.map(({ centro: [a, b], bbox: bb }) => {
    const c = cobrirFundoLiso({ rgb, W: W2, H: H2, bbox: bb, texto: TEXTO, confianca: 90 });
    assert.ok(c.ok, c.motivo);
    const { box } = formatoDoFundo({ rgb, W: W2, H: H2, bbox: bb, cobertura: c });
    const [x, y, w, h] = box;
    for (const [px, py] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) assert.ok((px - a) ** 2 + (py - b) ** 2 <= R * R, `canto ${px},${py} fora do balão ${a},${b}`);
    return box;
  });
  caixas.forEach((p, i) => caixas.slice(i + 1).forEach((q) => assert.ok(p[0] + p[2] <= q[0] || q[0] + q[2] <= p[0] || p[1] + p[3] <= q[1] || q[1] + q[3] <= p[1], `sobrepõe ${p} ${q}`)));
});
