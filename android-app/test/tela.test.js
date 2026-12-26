const { test } = require('node:test');
const assert = require('node:assert');
const { naPagina, coberto, ponte, apagarLetras } = require('../www/tela.js');

test('bloco lido na tela vai para a página certa, em pixels da imagem', () => {
  const trechos = [{ topo: 0, base: 300, esq: 0, cima: -500, escala: 2 }, { topo: 300, base: 800, esq: 0, cima: 300, escala: 2 }];
  const p = naPagina({ x: 10, y: 400, w: 100, h: 50 }, trechos);
  assert.strictEqual(p.t, trechos[1]);
  assert.deepStrictEqual([p.x, p.y, p.w, p.h], [20, 200, 200, 100]);
  assert.strictEqual(naPagina({ x: 0, y: 900, w: 10, h: 10 }, trechos), null);
});

test('bloco já traduzido pelo projeto é ignorado; vizinho não', () => {
  const caixas = [{ x: 100, y: 100, width: 200, height: 80 }];
  assert.ok(coberto({ x: 110, y: 110, w: 100, h: 40 }, caixas));
  assert.ok(!coberto({ x: 100, y: 300, w: 200, h: 80 }, caixas));
});

test('no quadro do app a ponte da página de fora vence a do quadro (o Android ignora a do quadro)', () => {
  const com = (p) => ({ Capacitor: { Plugins: { TradutorTela: p } } });
  const fora = {}, dentro = {};
  assert.strictEqual(ponte({ parent: com(fora), ...com(dentro) }, 'TradutorTela'), fora);
  assert.strictEqual(ponte({ parent: {}, ...com(dentro) }, 'TradutorTela'), dentro);
});

/* página de mentira: fundo branco, contorno de balão (linha preta) e "letras" (traços) numa linha de texto */
function pagina(extra) {
  const W = 200, H = 100, d = new Uint8ClampedArray(W * H * 4).fill(255);
  const preto = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) d.set([0, 0, 0, 255], (y * W + x) * 4); };
  preto(0, 10, 200, 13);                                              // contorno, atravessa a região
  for (let x = 45; x < 150; x += 12) preto(x, 40, x + 4, 62);          // letras
  if (extra) extra(preto);
  return { d, W, H };
}
const linha = [{ x: 40, y: 38, w: 115, h: 26 }];

test('apaga só as letras: o contorno do balão fica intacto', () => {
  const p = pagina(), r = apagarLetras(p.d, p.W, p.H, linha);
  assert.ok(r.patch, r.motivo);
  const alfa = (x, y) => r.patch[(y * p.W + x) * 4 + 3];
  assert.strictEqual(alfa(46, 50), 255);
  for (let x = 0; x < p.W; x++) assert.strictEqual(alfa(x, 11), 0);
  assert.strictEqual(alfa(10, 80), 0);
});

test('letra encostada no desenho ou fundo com textura: recusa em vez de estragar', () => {
  const encostada = pagina((preto) => preto(47, 10, 49, 50));          // risco liga a letra ao contorno
  assert.match(apagarLetras(encostada.d, encostada.W, encostada.H, linha).motivo, /encostada/);
  const textura = pagina();
  for (let i = 0; i < textura.W * textura.H; i++) if (i % 3 === 0 && textura.d[i * 4] === 255) textura.d.set([225, 225, 225, 255], i * 4);
  assert.match(apagarLetras(textura.d, textura.W, textura.H, linha).motivo, /textura/);
});
