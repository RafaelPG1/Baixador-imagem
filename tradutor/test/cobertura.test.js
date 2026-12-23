import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cobrirTextoLivre, pintarCobertura } from '../src/vision/cobertura.js';

const L = createRequire(import.meta.url)('../../web/leitor/layout.js');
const W = 400, H = 300, bbox = [110, 110, 180, 60];

// "letras" pretas (barras) dentro da caixa, sobre o fundo dado; `arte` é um traço que sai da caixa
function pagina(fundo, { arte = false } = {}) {
  const rgb = new Uint8Array(W * H * 3);
  const pintar = (x, y, v) => rgb.set([v, v, v], (y * W + x) * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) pintar(x, y, fundo(x, y));
  for (let k = 0; k < 8; k++) for (let y = 120; y < 160; y++) for (let x = 120 + k * 20; x < 128 + k * 20; x++) pintar(x, y, 10);
  if (arte) for (let y = 90; y < 260; y++) for (let x = 84; x < 92; x++) pintar(x, y, 40);
  return rgb;
}
const aplicar = (rgb, c) => {
  const patch = new Uint8Array(W * H * 4);
  pintarCobertura(patch, W, c);
  return { patch, em: (x, y) => { const i = y * W + x, a = patch[i * 4 + 3] / 255; return Math.round(a * patch[i * 4] + (1 - a) * rgb[i * 3]); } };
};

test('cobertura: fundo liso é reconstruído só nas letras; a arte vizinha e a imagem original ficam como estão', () => {
  const rgb = pagina(() => 240, { arte: true }), copia = Uint8Array.from(rgb);
  const c = cobrirTextoLivre({ rgb, W, H, bbox, texto: 'ISSO NÃO ERA AMOR.' });
  assert.equal(c.modo, 'reconstruido');
  const { patch, em } = aplicar(rgb, c);
  assert.ok(em(124, 140) > 230, 'a letra some');
  assert.equal(patch[(180 * W + 87) * 4 + 3], 0, 'o traço de arte fora da caixa não é pintado');
  assert.equal(patch[(20 * W + 20) * 4 + 3], 0, 'longe do texto nada é pintado');
  assert.deepEqual(rgb, copia, 'a imagem original não muda');
});

test('cobertura: fundo complexo vira placa sobre o texto, não reconstrução', () => {
  const rgb = pagina((x, y) => ((x * 7919 + y * 104729) % 97 < 48 ? 90 : 210));
  const c = cobrirTextoLivre({ rgb, W, H, bbox, texto: 'ISSO NÃO ERA AMOR.' });
  assert.equal(c.modo, 'placa');
  const { patch } = aplicar(rgb, c);
  assert.equal(patch[(140 * W + 124) * 4 + 3], 255, 'o texto original fica coberto');
  assert.equal(patch[(60 * W + 200) * 4 + 3], 0, 'longe do texto nada é pintado');
});

test('cobertura: letreiro/logotipo (não é frase) não recebe nada', () => {
  assert.equal(cobrirTextoLivre({ rgb: pagina(() => 240), W, H, bbox, texto: "The Antagonist's" }).ok, false);
});

test('encaixe: com sobra de espaço a fonte cresce, limitada a 30% e à letra do capítulo; sem referência fica igual', () => {
  const medir = (t, s) => t.length * s * 0.5;
  const perfil = Array.from({ length: 41 }, (_, i) => [100 + i * 5, 100, 500]);
  const falas = [{ texto: 'E OS MINEIROS?', caixa: [100, 100, 400, 200], fonteMax: 30, perfil }];
  const tam = (referencia) => L.fitPagina(medir, falas, [800, 2000], { referencia })[0].size;
  assert.equal(tam(36), 39);
  assert.equal(tam(20), 30);
  assert.equal(tam(null), 30);
});
