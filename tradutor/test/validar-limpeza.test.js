import test from 'node:test';
import assert from 'node:assert/strict';
import { validarLimpeza } from '../src/vision/validar-limpeza.js';

const rw = 100, rh = 60, texto = [30, 20, 70, 40];
// região branca com um bloco de texto preto; a máscara cobre o texto com 3 px de folga
function cena({ fundo = () => 255, mascara = [27, 17, 73, 43] } = {}) {
  const reg = new Uint8Array(rw * rh * 3), mask = new Uint8Array(rw * rh), vao = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const i = y * rw + x, letra = x >= 35 && x < 65 && y >= 25 && y < 35;
    reg.fill(letra ? 0 : fundo(x, y), i * 3, i * 3 + 3);
    const [a, b, c, d] = mascara;
    if (x >= a && x < c && y >= b && y < d) mask[i] = 1;
  }
  return { reg, mask, vao, contorno: null, rw, rh, texto };
}

test('validarLimpeza: fundo de uma cor é aprovado e pintado com essa cor', () => {
  const r = validarLimpeza(cena({ fundo: () => 250 }));
  assert.equal(r.motivo, undefined);
  assert.equal(r.fill[0], 250);
});

test('validarLimpeza: fundo listrado é recusado', () => {
  assert.equal(validarLimpeza(cena({ fundo: (x) => (x % 6 < 3 ? 255 : 225) })).motivo, 'fundo-nao-liso');
});

test('validarLimpeza: máscara que deixa metade das letras é recusada', () => {
  assert.equal(validarLimpeza(cena({ mascara: [27, 17, 50, 43] })).motivo, 'sobrou-texto');
});

test('validarLimpeza: máscara que apaga traço que vem de fora do texto é recusada', () => {
  const c = cena();
  for (let x = 0; x < rw; x++) for (let y = 18; y < 21; y++) c.reg.fill(0, (y * rw + x) * 3, (y * rw + x) * 3 + 3);
  assert.equal(validarLimpeza(c).motivo, 'contorno-afetado');
});
