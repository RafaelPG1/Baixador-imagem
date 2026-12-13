import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const L = createRequire(import.meta.url)('../../web/leitor/layout.js');
const medir = (t, s) => t.length * s * 0.62; // largura fixa por letra: basta para testar o encaixe
const elipse = (cx, cy, rx, ry, tira = 6) => { const p = []; for (let y = Math.ceil(cy - ry + tira); y <= cy + ry - tira; y += 3) { const k = Math.sqrt(Math.max(0, 1 - ((y - cy) / ry) ** 2)); p.push([y, cx - (rx - tira) * k, cx + (rx - tira) * k]); } return p; };

const retangulo = (x0, y0, x1, y1) => { const p = []; for (let y = y0; y <= y1; y += 3) p.push([y, x0, x1]); return p; };
// balão de fala com cauda: elipse + faixa estreita que desce a partir do centro (o perfil do leitor segue o miolo em volta do centro)
const comCauda = (cx, cy, rx, ry) => { const p = elipse(cx, cy, rx, ry); for (let y = cy + ry - 6; y <= cy + ry + 40; y += 3) p.push([y, cx - 8, cx + 8]); return p; };
// irregular (balão de grito): a largura oscila de faixa em faixa
const irregular = (cx, cy, rx, ry) => elipse(cx, cy, rx, ry).map(([y, a, b], i) => { const d = (i % 2 ? 12 : -4); return [y, a + d, b - d]; });
const piso = (fontMax) => Math.ceil(fontMax * 0.75);
const palavras = (r) => r.lines.join(' ').split(/\s+/).filter(Boolean);
const larguraNaLinha = (perfil, cx, y0, y1) => perfil.filter((f) => f[0] >= y0 - 1 && f[0] <= y1 + 1).reduce((m, f) => Math.min(m, 2 * Math.min(cx - f[1], f[2] - cx)), 1e9);

test('fitBalao: cada linha cabe na largura do balão redondo na sua altura', () => {
  const perfil = elipse(150, 100, 100, 90);
  const r = L.fitBalao(medir, 'DUQUE, COMO ESTÁ SE SENTINDO?', [90, 50, 120, 100], { fontMax: 30, perfil });
  const lh = r.size * r.lineHeight, top = r.caixa[1] + r.caixa[3] / 2 - (lh * r.lines.length) / 2;
  r.lines.forEach((l, i) => assert.ok(medir(l, r.size) <= larguraNaLinha(perfil, 150, top + i * lh, top + (i + 1) * lh) + 0.5, `linha ${i} passa do balão`));
  assert.ok(!r.overflow && r.size >= piso(30));
});

test('fitBalao: cabendo no tamanho original, a fonte não é reduzida', () => {
  const r = L.fitBalao(medir, 'OI!', [90, 50, 120, 100], { fontMax: 30, perfil: elipse(150, 100, 100, 90) });
  assert.equal(r.size, 30);
});

test('fitBalao: reduz aos poucos e centraliza dentro do balão', () => {
  const perfil = elipse(150, 100, 100, 90);
  const r = L.fitBalao(medir, 'VOCÊS TAMBÉM NÃO SE MACHUCARAM EM LUGAR NENHUM', [90, 50, 120, 100], { fontMax: 30, perfil });
  assert.ok(r.size < 30 && r.size >= piso(30) && !r.overflow);
  assert.ok(Math.abs(r.caixa[0] + r.caixa[2] / 2 - 150) < 1 && Math.abs(r.caixa[1] + r.caixa[3] / 2 - 100) < 1, 'texto centrado no balão');
});

test('fitBalao: nunca passa de 25% de redução, mesmo sem caber, e nenhuma palavra some', () => {
  const longo = 'NÃO ACREDITO QUE VOCÊS TENHAM FEITO ISSO COMIGO DEPOIS DE TUDO O QUE EU FIZ POR TODOS VOCÊS ESTE TEMPO INTEIRO';
  const formas = {
    redondo: [elipse(150, 100, 70, 60), [90, 50, 120, 100]],
    oval: [elipse(150, 100, 90, 45), [90, 70, 120, 60]],
    retangular: [retangulo(100, 60, 200, 140), [100, 60, 100, 80]],
    cauda: [comCauda(150, 100, 60, 50), [110, 60, 80, 80]],
    irregular: [irregular(150, 100, 70, 60), [90, 50, 120, 100]],
    'sem perfil (só a caixa)': [null, [100, 60, 100, 80]],
  };
  for (const [nome, [perfil, caixa]] of Object.entries(formas)) for (const fontMax of [14, 22, 34, 48]) {
    const r = L.fitBalao(medir, longo, caixa, { fontMax, perfil });
    assert.ok(r.size >= piso(fontMax), `${nome}, fonte ${fontMax}: ${r.size} < 75%`);
    assert.ok(r.size <= fontMax, `${nome}: passou do tamanho original`);
    assert.deepEqual(palavras(r), longo.split(' '), `${nome}: palavras perdidas ou trocadas`);
  }
});

test('fitBalao: texto que não cabe fica exatamente no piso de 75%', () => {
  const longo = 'NÃO ACREDITO QUE VOCÊS TENHAM FEITO ISSO COMIGO DEPOIS DE TUDO O QUE EU FIZ POR TODOS VOCÊS';
  const r = L.fitBalao(medir, longo, [100, 60, 100, 80], { fontMax: 40, perfil: retangulo(100, 60, 200, 140) });
  assert.equal(r.size, piso(40));
});

test('fitBalao: formas diferentes mantêm as linhas dentro do balão quando cabe', () => {
  const casos = [
    ['oval', elipse(150, 100, 100, 55), [90, 70, 120, 60]],
    ['retangular', retangulo(60, 60, 240, 150), [60, 60, 180, 90]],
    ['cauda', comCauda(150, 100, 100, 70), [90, 60, 120, 80]],
    ['irregular', irregular(150, 100, 100, 85), [90, 50, 120, 100]],
  ];
  for (const [nome, perfil, caixa] of casos) {
    const r = L.fitBalao(medir, 'NÃO ESTOU ACREDITANDO NISSO', caixa, { fontMax: 26, perfil });
    assert.ok(!r.overflow && r.size >= piso(26), nome);
    const lh = r.size * r.lineHeight, cx = caixa[0] + caixa[2] / 2, top = r.caixa[1] + r.caixa[3] / 2 - (lh * r.lines.length) / 2;
    r.lines.forEach((l, i) => assert.ok(medir(l, r.size) <= larguraNaLinha(perfil, cx, top + i * lh, top + (i + 1) * lh) + 0.5, `${nome}: linha ${i} passa do balão`));
  }
});

test('fitPagina: duas falas coladas não se sobrepõem', () => {
  const res = L.fitPagina(medir, [
    { texto: 'VOCÊS TAMBÉM NÃO SE MACHUCARAM EM LUGAR NENHUM', caixa: [20, 40, 260, 70], fonteMax: 30 },
    { texto: 'MAS IMAGINEI QUE ESTIVESSEM TERRIVELMENTE ASSUSTADOS', caixa: [20, 100, 260, 70], fonteMax: 30 },
  ], [300, 300]);
  assert.equal(L.colisoes(res.map((x) => L.retangulos(medir, x, 0))).length, 0);
});

test('fitPagina: ao evitar colisão a fonte também respeita o piso de 75%', () => {
  const falas = [
    { texto: 'VOCÊS TAMBÉM NÃO SE MACHUCARAM EM LUGAR NENHUM AGORA', caixa: [10, 30, 160, 60], fonteMax: 30 },
    { texto: 'MAS IMAGINEI QUE ESTIVESSEM TERRIVELMENTE ASSUSTADOS', caixa: [10, 70, 160, 60], fonteMax: 30 },
    { texto: 'E ENTÃO ELES SIMPLESMENTE FUGIRAM DE LÁ SEM OLHAR', caixa: [10, 110, 160, 60], fonteMax: 30 },
  ];
  const res = L.fitPagina(medir, falas, [180, 200]);
  res.forEach((r, i) => { assert.ok(r.size >= piso(30), `fala ${i}: ${r.size}`); assert.deepEqual(palavras(r), falas[i].texto.split(' ')); });
});
