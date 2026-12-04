// Regra: texto só é lido e apagado dentro de um balão detectado, ou a até 5 px do contorno dele. Cenas sintéticas (não são páginas reais).
import test from 'node:test';
import assert from 'node:assert/strict';
import { MARGEM, balaoDoTexto } from '../src/vision/regiao.js';
import { mergeDetections } from '../src/vision/textmerge.js';
import { buildUnits } from '../src/vision/ocr.js';
import { cleanUnit, erode, fillPolygon } from '../src/vision/clean.js';
import { reciboParaTeste } from '../src/vision/autorizacao.js';

const quad = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const balao = (id, x, y, w, h, extra = {}) => ({ id, kind: 'balloon', polygon: quad(x, y, w, h), bbox: [x, y, w, h], ...extra });

test('balaoDoTexto: dentro vale; até 5 px do contorno vale; 8 px não; fora da imagem não', () => {
  const b = [balao(1, 100, 100, 100, 100)];
  assert.equal(MARGEM, 5);
  assert.equal(balaoDoTexto(b, [140, 140, 20, 20])?.id, 1);
  assert.equal(balaoDoTexto(b, [96, 140, 8, 20], { W: 400, H: 400 })?.id, 1, 'centro a 0 px do contorno');
  assert.equal(balaoDoTexto(b, [92, 140, 8, 20], { W: 400, H: 400 })?.id, 1, 'centro a 4 px do contorno');
  assert.equal(balaoDoTexto(b, [88, 140, 8, 20], { W: 400, H: 400 }), null, 'centro a 8 px do contorno');
  assert.equal(balaoDoTexto(b, [10, 10, 20, 20]), null);
  assert.equal(balaoDoTexto([balao(2, -50, 100, 100, 100)], [-30, 140, 20, 20], { W: 400, H: 400 }), null, 'centro fora da imagem');
});

test('mergeDetections: caixa do detector sobre a arte (roupa, cabelo) é descartada; dentro do balão ou colada nele vale', () => {
  const page = { width: 600, height: 600, balloons: [balao(1, 100, 100, 200, 120)], texts: [{ id: 1, kind: 'balloon_text', balloonId: 1, bbox: [120, 110, 100, 20] }] };
  const dets = [
    { bbox: [120, 150, 100, 20], score: 0.9 },   // dentro do balão: nova linha da fala
    { bbox: [400, 300, 80, 30], score: 0.95 },   // sobre a arte, longe de qualquer balão
    { bbox: [305, 150, 40, 20], score: 0.9 },    // centro a 25 px do balão: arte
    { bbox: [296, 150, 12, 14], score: 0.9 },    // centro a 2 px do contorno: colada
    { bbox: [150, 180, 7, 8], score: 0.9 },      // minúscula (".") dentro do polígono: vale
    { bbox: [450, 400, 7, 8], score: 0.9 },      // minúscula na arte: não
  ];
  const { texts, stats } = mergeDetections(page, dets);
  assert.equal(stats.outside, 2);
  assert.equal(stats.discarded, 3, 'duas fora da arte + a minúscula na arte');
  assert.deepEqual(texts.filter((t) => t.id > 1).map((t) => [t.kind, t.balloonId, t.bbox[0]]), [['balloon_text', 1, 120], ['balloon_text', 1, 296], ['balloon_text', 1, 150]]);
  assert.ok(!texts.some((t) => ['free_text', 'sfx'].includes(t.kind) && t.detector === 'det'));
});

test('buildUnits: texto solto/efeito fora de balão não vira unidade (não é lido); colado no balão vira fala dele', () => {
  const page = {
    number: 1, file: '001.png', width: 600, height: 600, balloons: [balao(1, 100, 100, 200, 120)],
    texts: [
      { id: 1, kind: 'balloon_text', balloonId: 1, bbox: [120, 110, 100, 20] },
      { id: 2, kind: 'free_text', balloonId: null, bbox: [400, 300, 100, 20] },   // arte
      { id: 3, kind: 'sfx', balloonId: null, bbox: [420, 400, 120, 80] },        // arte
      { id: 4, kind: 'free_text', balloonId: null, bbox: [120, 216, 100, 12] },  // colado embaixo do balão (centro a 2 px)
    ],
  };
  const stats = {};
  const units = buildUnits([page], stats);
  assert.equal(stats.fora, 2);
  assert.equal(units.length, 1);
  assert.deepEqual(units[0].textIds.sort(), [1, 4]);
  assert.equal(units[0].kind, 'balloon');
});

// ---- limpeza: cena com balão elíptico, texto e "arte" (traços escuros) perto
const W = 400, H = 300;
const ellipse = (cx, cy, rx, ry, n = 48) => Array.from({ length: n }, (_, i) => [cx + rx * Math.cos((2 * Math.PI * i) / n), cy + ry * Math.sin((2 * Math.PI * i) / n)]);
const paint = (rgb, x, y, w, h, c) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) rgb.set(c, (j * W + i) * 3); };
function cena() {
  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) rgb.set([150, 120, 90], i * 3); // fundo de "arte"
  const poly = ellipse(200, 150, 100, 70), fill = fillPolygon(poly, W, H), inner = erode(fill, W, H, 4);
  for (let i = 0; i < W * H; i++) { if (inner[i]) rgb.set([255, 255, 255], i * 3); else if (fill[i]) rgb.set([0, 0, 0], i * 3); }
  for (const [y, w] of [[125, 120], [148, 110], [171, 90]]) paint(rgb, 200 - w / 2, y, w, 10, [0, 0, 0]); // 3 linhas de texto
  return { rgb, poly, fill, inner };
}
const alfa = (patch, x, y) => patch[(y * W + x) * 4 + 3];

test('cleanUnit: texto no balão é apagado; traços da arte fora do balão (+5 px) dentro da caixa lida NÃO são apagados', () => {
  const { rgb, poly, fill } = cena();
  // arte fora do balão, mas dentro da caixa do texto lido (que passa do balão): cabelo/linhas escuras
  paint(rgb, 300, 140, 6, 40, [20, 20, 20]);   // a 30 px do contorno do balão
  paint(rgb, 308, 120, 40, 4, [20, 20, 20]);
  const patch = new Uint8Array(W * H * 4);
  const r = cleanUnit({ rgb, W, H, polygon: poly, bbox: [110, 120, 250, 70], patch , autorizacao: reciboParaTeste() });
  assert.ok(!r.empty, JSON.stringify(r));
  assert.equal(alfa(patch, 200, 130), 255, 'texto dentro do balão apagado');
  let fora = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (alfa(patch, x, y) && !fill[y * W + x]) {
    // nada apagado a mais de 5 px do polígono
    const perto = fill[Math.max(0, y - 5) * W + x] || fill[Math.min(H - 1, y + 5) * W + x] || fill[y * W + Math.max(0, x - 5)] || fill[y * W + Math.min(W - 1, x + 5)];
    if (!perto) fora++;
  }
  assert.equal(fora, 0, 'pixels apagados fora do balão + margem');
  assert.equal(alfa(patch, 302, 160), 0, 'traço da arte fora do balão fica');
  assert.equal(alfa(patch, 320, 121), 0, 'traço da arte fora do balão fica');
});

test('cleanUnit: se o "texto" ocupa mais da metade do balão (hachura, arte), nada é apagado', () => {
  const { rgb, poly } = cena();
  for (let x = 110; x < 290; x += 6) paint(rgb, x, 90, 3, 120, [0, 0, 0]); // hachura cobrindo o balão inteiro
  const patch = new Uint8Array(W * H * 4);
  const r = cleanUnit({ rgb, W, H, polygon: poly, bbox: [110, 90, 180, 120], patch , autorizacao: reciboParaTeste() });
  assert.equal(r.empty, true);
  assert.equal(r.duvida, true);
  assert.equal(patch.some((v) => v), false, 'o original fica intacto');
});
