// Os algoritmos rápidos da limpeza (erode/dilate, filtro min/max, inpaint) têm de dar EXATAMENTE o mesmo resultado dos ingênuos que
// substituíram. As versões antigas ficam aqui como referência; entradas aleatórias, inclusive janelas maiores que a imagem.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dilate, erode } from '../src/vision/clean.js';
import { filtro, tracos } from '../src/vision/apagar.js';
import { inpaint } from '../src/vision/clean-free.js';

let seed = 12345;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

function morphRef(mask, w, h, r, grow) {
  const pass = (src, horizontal) => {
    const out = new Uint8Array(w * h);
    const n = horizontal ? w : h, lines = horizontal ? h : w;
    for (let l = 0; l < lines; l++) for (let i = 0; i < n; i++) {
      let hit = grow ? 0 : 1;
      for (let d = -r; d <= r; d++) {
        const k = i + d;
        const v = k < 0 || k >= n ? 0 : src[horizontal ? l * w + k : k * w + l];
        if (grow ? v : !v) { hit = grow ? 1 : 0; break; }
      }
      out[horizontal ? l * w + i : i * w + l] = hit;
    }
    return out;
  };
  return pass(pass(mask, true), false);
}
function filtroRef(src, w, h, k, pick) {
  const r = k >> 1, tmp = new Float64Array(w * h), out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = src[y * w + x]; for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) v = pick(v, src[y * w + i]); tmp[y * w + x] = v; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = tmp[y * w + x]; for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r); j++) v = pick(v, tmp[j * w + x]); out[y * w + x] = v; }
  return out;
}
function inpaintRef(rgb, w, h, mask) {
  const out = Float64Array.from(rgb);
  const known = Uint8Array.from(mask, (v) => (v ? 0 : 1));
  let todo = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) todo.push(i);
  const nb = (i) => [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i >= w ? i - w : -1, i < w * (h - 1) ? i + w : -1];
  while (todo.length) {
    const layer = [], rest = [];
    for (const i of todo) {
      let n = 0; const s = [0, 0, 0];
      for (const j of nb(i)) if (j >= 0 && known[j]) { n++; for (let c = 0; c < 3; c++) s[c] += out[j * 3 + c]; }
      if (n) layer.push([i, s.map((v) => v / n)]); else rest.push(i);
    }
    if (!layer.length) break;
    for (const [i, c] of layer) { known[i] = 1; for (let k = 0; k < 3; k++) out[i * 3 + k] = c[k]; }
    todo = rest;
  }
  for (let pass = 0; pass < 4; pass++) {
    const prev = Float64Array.from(out);
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue;
      let n = 1; const s = [prev[i * 3], prev[i * 3 + 1], prev[i * 3 + 2]];
      for (const j of nb(i)) if (j >= 0) { n++; for (let c = 0; c < 3; c++) s[c] += prev[j * 3 + c]; }
      for (let c = 0; c < 3; c++) out[i * 3 + c] = s[c] / n;
    }
  }
  return out;
}

const dims = [[1, 1], [3, 2], [7, 5], [20, 13], [41, 30], [64, 9]];
const bits = (n, dens) => Uint8Array.from({ length: n }, () => (rnd() < dens ? 1 : 0));

test('dilate/erode rápidos = versão ingênua (raios 0..12, janela maior que a imagem, máscaras ralas e cheias)', () => {
  for (const [w, h] of dims) for (const r of [0, 1, 2, 3, 5, 10, 12]) for (const dens of [0.02, 0.5, 0.97, 1]) {
    const m = bits(w * h, dens);
    assert.deepEqual(dilate(m, w, h, r), morphRef(m, w, h, r, true), `dilate ${w}x${h} r${r} d${dens}`);
    assert.deepEqual(erode(m, w, h, r), morphRef(m, w, h, r, false), `erode ${w}x${h} r${r} d${dens}`);
  }
});

test('filtro min/max rápido = versão ingênua (k 11/17/25 e ímpares pequenos, imagem menor que a janela)', () => {
  for (const [w, h] of dims) for (const k of [1, 3, 11, 17, 25]) for (const pick of [Math.max, Math.min]) {
    const src = Float64Array.from({ length: w * h }, () => Math.floor(rnd() * 256) / 3);
    assert.deepEqual(filtro(src, w, h, k, pick), filtroRef(src, w, h, k, pick), `${w}x${h} k${k}`);
  }
});

test('tracos: mesma máscara usando o filtro de referência', () => {
  const [w, h] = [40, 30];
  const luma = Float64Array.from({ length: w * h }, (_, i) => ((i % w) % 7 === 0 ? 20 : 235) + Math.floor(rnd() * 10));
  const ref = new Uint8Array(w * h);
  for (const k of [11, 17, 25]) {
    const fechado = filtroRef(filtroRef(luma, w, h, k, Math.max), w, h, k, Math.min), aberto = filtroRef(filtroRef(luma, w, h, k, Math.min), w, h, k, Math.max);
    for (let i = 0; i < ref.length; i++) if (Math.max(fechado[i] - luma[i], luma[i] - aberto[i]) > 38) ref[i] = 1;
  }
  assert.deepEqual(tracos(luma, w, h, 38), ref);
});

test('inpaint rápido = versão antiga, bit a bit (máscara ralada, cheia, sem nenhum pixel conhecido, ilhas)', () => {
  for (const [w, h] of dims) for (const dens of [0.05, 0.4, 0.9, 1]) {
    const rgb = Uint8Array.from({ length: w * h * 3 }, () => Math.floor(rnd() * 256));
    const m = bits(w * h, dens);
    assert.deepEqual(inpaint(rgb, w, h, m), inpaintRef(rgb, w, h, m), `${w}x${h} d${dens}`);
  }
});
