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
const piso = (fontMax, larguraImagem) => L.pisoDaFonte(fontMax, larguraImagem);   // o piso é calculado pelo sistema, não é configuração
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

test('fitBalao: o piso é calculado (60% do original, e não menos que ~1,2% da largura da imagem) e nunca passa do original', () => {
  assert.equal(piso(50), 30);
  assert.equal(piso(14, 940), 11);                 // fala pequena: o legível da página pesa mais que 60%
  assert.equal(piso(8, 940), 8);                   // o piso nunca passa do tamanho original
  assert.equal(piso(40, 1000), 24);
});

test('fitBalao: sem caber, nunca desce do piso, a caixa não cresce e nenhuma palavra some', () => {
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
    assert.ok(r.size >= piso(fontMax), `${nome}, fonte ${fontMax}: ${r.size} abaixo do piso ${piso(fontMax)}`);
    assert.ok(r.size <= fontMax, `${nome}: passou do tamanho original`);
    assert.deepEqual(palavras(r), longo.split(' '), `${nome}: palavras perdidas ou trocadas`);
    assert.equal(r.caixa[2], caixa[2], `${nome}: a caixa não pode ser alargada`);
  }
});

test('fitBalao: quando o texto passa a não caber nem no piso, fica no piso e a primeira ultrapassagem é pequena', () => {
  const caixa = [100, 60, 100, 80], perfil = retangulo(100, 60, 200, 140), fontMax = 24;
  const base = 'NÃO ACREDITO QUE VOCÊS TENHAM FEITO ISSO COMIGO DEPOIS DE TUDO O QUE EU FIZ POR TODOS VOCÊS'.split(' ');
  let primeira = null, anterior = null;
  for (let n = 1; n <= base.length && !primeira; n++) {
    const r = L.fitBalao(medir, base.slice(0, n).join(' '), caixa, { fontMax, perfil });
    if (r.overflow) primeira = r; else anterior = r;
  }
  assert.ok(primeira && anterior, 'o texto cresce até deixar de caber');
  assert.equal(primeira.size, piso(fontMax), 'a ultrapassagem só acontece no piso');
  assert.ok(anterior.size >= piso(fontMax) && anterior.overflow === false);
  const fala = primeira.lines.join(' ');
  const maisLarga = Math.max(...primeira.lines.map((l) => medir(l, primeira.size)));
  assert.ok(maisLarga <= caixa[2] * 1.15, `ultrapassagem horizontal grande: ${maisLarga}`);        // até 6% de cada lado, mais o respiro
  assert.ok(primeira.lines.length * primeira.size * primeira.lineHeight <= caixa[3] * 1.2, 'ultrapassagem vertical grande');
  assert.ok(fala.length > 0 && primeira.caixa[2] === caixa[2], 'a caixa não cresce');
});

test('fitBalao: cabendo com folga de sobra não ultrapassa nada e mantém o tamanho original', () => {
  const r = L.fitBalao(medir, 'ISSO É TUDO', [100, 60, 100, 80], { fontMax: 20, perfil: retangulo(100, 60, 200, 140) });
  assert.ok(!r.overflow && r.size === 20);
});

test('fitBalao: texto absurdo para o espaço continua no piso, inteiro e centrado (nunca some nem encolhe além do piso)', () => {
  const longo = 'NÃO ACREDITO QUE VOCÊS TENHAM FEITO ISSO COMIGO DEPOIS DE TUDO O QUE EU FIZ POR TODOS VOCÊS';
  const r = L.fitBalao(medir, longo, [100, 60, 100, 80], { fontMax: 40, perfil: retangulo(100, 60, 200, 140) });
  assert.equal(r.size, piso(40));
  assert.ok(r.overflow);
  assert.deepEqual(palavras(r), longo.split(' '));
  assert.ok(Math.abs(r.caixa[1] + r.caixa[3] / 2 - 100) < 1, 'centrado na vertical');
});

test('fitBalao: palavra maior que o balão nunca é cortada', () => {
  const r = L.fitBalao(medir, 'INCOMPREENSIVELMENTE ASSIM', [100, 60, 60, 60], { fontMax: 30, perfil: retangulo(100, 60, 160, 120) });
  assert.deepEqual(palavras(r), ['INCOMPREENSIVELMENTE', 'ASSIM']);
  assert.ok(r.lines.every((l) => !/-$/.test(l)), 'sem hífen nem corte');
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

test('fitPagina: ao evitar colisão a fonte também respeita o piso calculado', () => {
  const falas = [
    { texto: 'VOCÊS TAMBÉM NÃO SE MACHUCARAM EM LUGAR NENHUM AGORA', caixa: [10, 30, 160, 60], fonteMax: 30 },
    { texto: 'MAS IMAGINEI QUE ESTIVESSEM TERRIVELMENTE ASSUSTADOS', caixa: [10, 70, 160, 60], fonteMax: 30 },
    { texto: 'E ENTÃO ELES SIMPLESMENTE FUGIRAM DE LÁ SEM OLHAR', caixa: [10, 110, 160, 60], fonteMax: 30 },
  ];
  const res = L.fitPagina(medir, falas, [180, 200]);
  res.forEach((r, i) => { assert.ok(r.size >= piso(30, 180), `fala ${i}: ${r.size}`); assert.deepEqual(palavras(r), falas[i].texto.split(' ')); });
});

test('fonteDeReferencia: mediana da letra das falas COM formato de balão; sem nenhuma, não há referência', () => {
  const perfil = retangulo(0, 0, 100, 100);
  assert.equal(L.fonteDeReferencia([{ fonteMax: 30, perfil }, { fonteMax: 40, perfil }, { fonteMax: 36, perfil }, { fonteMax: 120, perfil: [] }]), 36);
  assert.equal(L.fonteDeReferencia([{ fonteMax: 120, perfil: [] }]), null);
});

test('fitPagina: fala sem formato com fonteMax inflado (palpite da altura da caixa) usa a letra típica do capítulo, e cabe na caixa', () => {
  const texto = 'VOCÊ PODERIA ME AJUDAR A MOVER OS INGREDIENTES DA DESPENSA E PREPARÁ-LOS?';
  const fala = { texto, caixa: [67, 100, 391, 227], fonteMax: 95, perfil: [] };
  const sem = L.fitPagina(medir, [fala], [800, 1500])[0];
  const com = L.fitPagina(medir, [fala], [800, 1500], { referencia: 36 })[0];
  assert.ok(com.size <= Math.round(36 * 1.4) && com.size >= L.pisoDaFonte(50, 800), `tamanho ${com.size}`);
  assert.ok(!com.overflow, 'cabe na caixa');
  assert.ok(com.lines.length * com.size * com.lineHeight <= 227 + 1);
  assert.ok(sem.size > com.size, 'sem referência o palpite inflado manda (comportamento antigo)');
  const comFormato = L.fitPagina(medir, [{ ...fala, perfil: retangulo(67, 100, 458, 327) }], [800, 1500], { referencia: 20 })[0];
  assert.ok(comFormato.size > 28, 'fala com formato de balão não é limitada pela referência');
});

test('fitPagina: colisão se resolve primeiro encolhendo (texto fica no próprio balão) e só depois afastando', () => {
  const caixa = [100, 100, 300, 160], texto = 'NÃO POSSO ACREDITAR QUE VOCÊ FEZ ISSO COMIGO DE NOVO';
  const falas = [{ texto, caixa, fonteMax: 40 }, { texto, caixa: [100, 190, 300, 160], fonteMax: 40 }];
  const r = L.fitPagina(medir, falas, [800, 1500]);
  assert.equal(L.colisoes(r.map((x) => L.retangulos(medir, x, 1))).length, 0, 'sem sobreposição');
  r.forEach((x, i) => assert.ok(Math.abs((x.caixa[1] + x.caixa[3] / 2) - (falas[i].caixa[1] + 80)) <= 45, 'continua perto do lugar original'));
});

test('fitPagina: fonteMax superestimado num balão com formato não vira piso alto: a fonte desce e o texto cabe', () => {
  const texto = 'VOCÊ PODERIA ME AJUDAR A MOVER OS INGREDIENTES DA DESPENSA E PREPARÁ-LOS PARA O JANTAR DE HOJE À NOITE?';
  const fala = { texto, caixa: [105, 235, 315, 139], fonteMax: 80, perfil: retangulo(105, 235, 315, 139) };
  const r = L.fitPagina(medir, [fala], [800, 1400], { referencia: 26 })[0];
  assert.ok(!r.overflow && r.lines.length * r.size * r.lineHeight <= 140, `tamanho ${r.size}`);
  assert.deepEqual(palavras(r), texto.split(' '));
});
