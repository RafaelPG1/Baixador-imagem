import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const L = createRequire(import.meta.url)('../www/lote.js');
const cap = (rel, traduzido, incompleta = 0, imagens = 10) => ({ rel, rotulo: rel, traduzido, incompleta, imagens });
const obras = [
  { nome: 'Completa', capitulos: [cap('c1', true), cap('c2', true), cap('c3', true)] },
  { nome: 'Parcial', capitulos: [cap('p1', true), cap('p2', true, 2), cap('p3', false)] },
  { nome: 'Original', capitulos: [cap('o1', false), cap('o2', false)] },
];
const pronto = (rel) => ({ traduzido: true, traducaoCompleta: true });

test('lote global: só concluídos entram; parcial e original nunca', () => {
  const j = L.criar(obras, {});
  assert.deepEqual(j.itens.map((i) => i.rel), ['c1', 'c2', 'c3', 'p1']);
  assert.deepEqual(j.res, { obras: 3, comTraducao: 2, traduzidos: 4, jaNoCelular: 0, parciais: 1, semTraducao: 3 });
  assert.ok(!j.itens.some((i) => ['p2', 'p3', 'o1', 'o2'].includes(i.rel)));
});

test('já no celular completo não entra; cópia antiga/só original entra', () => {
  const j = L.criar(obras, { c1: pronto(), c2: { traduzido: true }, c3: { traduzido: false } });
  assert.deepEqual(j.itens.map((i) => i.rel), ['c2', 'c3', 'p1']);
  assert.equal(j.res.jaNoCelular, 1);
});

test('lote de uma obra só olha essa obra', () => {
  const j = L.criar(obras, {}, 'Parcial');
  assert.deepEqual(j.itens.map((i) => i.rel), ['p1']);
  assert.equal(j.res.obras, 1);
  assert.equal(L.criar(obras, {}, 'Inexistente').itens.length, 0);
});

test('resumo, próximo, marcar e retentar', () => {
  const j = L.criar(obras, {});
  L.marcar(j, 'c1', 'ok'); L.marcar(j, 'c2', 'erro', 'falhou');
  const r = L.resumo(j);
  assert.deepEqual([r.total, r.ok, r.erro, r.pendente], [4, 1, 1, 2]);
  assert.deepEqual(r.obras.map((o) => [o.nome, o.ok, o.erro, o.pendente]), [['Completa', 1, 1, 1], ['Parcial', 0, 0, 1]]);
  assert.equal(L.proximo(j).rel, 'c3');
  assert.equal(L.proximo(j, new Set(['c3'])).rel, 'p1');            // adiado (baixando por outro caminho)
  assert.equal(L.retentar(j), 1); assert.equal(j.itens[1].st, 'pendente');
});

test('retomar: o que já está completo no celular vira ok; o que deixou de ser concluído sai', () => {
  const j = L.criar(obras, {}); L.marcar(j, 'c1', 'ok');
  const novas = [{ nome: 'Completa', capitulos: [cap('c1', true), cap('c2', true), cap('c3', true, 4)] }, { nome: 'Parcial', capitulos: [cap('p1', true)] }];
  L.reconciliar(j, novas, { c2: pronto(), c1: pronto() });
  assert.deepEqual(j.itens.map((i) => [i.rel, i.st]), [['c1', 'ok'], ['c2', 'ok'], ['p1', 'pendente']]);   // c3 virou parcial: fora
});

test('estimativa de espaço: sem base não inventa número', () => {
  const j = L.criar(obras, {});
  assert.deepEqual(L.estimar(j, 0, 0), { paginas: 40, bytes: null });
  assert.deepEqual(L.estimar(j, 100, 5e6), { paginas: 40, bytes: 2e6 });
});

test('detecta falta de espaço', () => {
  assert.ok(L.semEspaco({ name: 'QuotaExceededError' }));
  assert.ok(L.semEspaco(new Error('No space left on device')));
  assert.ok(!L.semEspaco(new Error('sem conexão')));
});

test('pedido manual: itensDe pula o que já está íntegro no celular; original só precisa existir', () => {
  const caps = [cap('c1', true), cap('c2', true), cap('o1', false), cap('p1', true, 2)];
  const r = L.itensDe('Obra', caps, { c1: pronto(), o1: { traduzido: false } }, 'offline');
  assert.deepEqual(r.itens.map((i) => i.rel), ['c2', 'p1']);                 // c1 e o1 já estão; parcial pedido à mão entra (escolha do usuário), marcado como não concluído
  assert.equal(r.puladas, 2);
  assert.equal(r.itens.find((i) => i.rel === 'p1').concl, false);
  assert.equal(L.itensDe('Obra', caps, { c1: pronto() }, 'zip').itens.length, 4);   // ZIP: sempre baixa
});

test('adicionar ao lote: sem duplicar; falha antiga volta a pendente', () => {
  const j = L.criar(obras, {}, 'Completa'); L.marcar(j, 'c1', 'erro', 'x'); L.marcar(j, 'c2', 'ok');
  const novos = L.itensDe('Completa', [cap('c1', true), cap('c3', true), cap('c4', true)], {}, 'offline').itens;
  assert.equal(L.adicionar(j, novos), 2);                                    // c1 (reaberto) e c4; c3 já pendente não duplica
  assert.deepEqual(j.itens.map((i) => [i.rel, i.st]), [['c1', 'pendente'], ['c2', 'ok'], ['c3', 'pendente'], ['c4', 'pendente']]);
  assert.equal(L.adicionar(j, novos), 0);
});

test('reconciliar mantém pedido manual de capítulo sem tradução e não marca ZIP como feito pela cópia local', () => {
  const j = { itens: [
    { rel: 'o1', st: 'pendente', man: true, concl: false, modo: 'offline' },
    { rel: 'c1', st: 'pendente', man: true, concl: true, modo: 'zip' },
    { rel: 'x9', st: 'pendente', man: true, concl: true, modo: 'offline' },
  ] };
  L.reconciliar(j, [{ nome: 'Obra', capitulos: [cap('o1', false), cap('c1', true)] }], { o1: { traduzido: false }, c1: pronto() });
  assert.deepEqual(j.itens.map((i) => [i.rel, i.st]), [['o1', 'ok'], ['c1', 'pendente']]);   // x9 sumiu do notebook: sai
});

test('lote global com "pular": capítulos já lidos ficam de fora e são contados', () => {
  const lidos = new Set(['c1', 'c2', 'p1']);
  const j = L.criar(obras, {}, null, (c) => lidos.has(c.rel));
  assert.deepEqual(j.itens.map((i) => i.rel), ['c3']);
  assert.equal(j.res.lidos, 3);
  assert.equal(j.res.traduzidos, 4);            // continuam contando como traduzidos
  assert.equal(j.res.comTraducao, 2);
});

test('sem "pular" nada muda (sem campo lidos)', () => {
  const j = L.criar(obras, {});
  assert.equal(j.res.lidos, undefined);
  assert.equal(j.itens.length, 4);
});

test('"pular" não afeta o que já foi escolhido à mão (itensDe)', () => {
  const r = L.itensDe('Completa', obras[0].capitulos, {}, 'offline');
  assert.deepEqual(r.itens.map((i) => i.rel), ['c1', 'c2', 'c3']);
});

test('lidos automáticos: 90% basta; 60% só com capítulo posterior lido de fato; "não lido" vence', () => {
  const caps = [1, 2, 3, 4, 5, 6].map((n) => ({ id: 'c' + n, numero: n }));
  const em = (f, t = 10) => ({ p: 1, n: 1, f, t });
  const h = (posicoes, lidos = {}) => ({ posicoes, lidos });
  assert.deepEqual(L.lidosAuto(caps, h({ c1: em(0.9), c2: em(0.89) })), ['c1']);
  assert.deepEqual(L.lidosAuto(caps, h({ c1: em(0.6), c2: em(0.59), c3: em(0.65), c5: em(0.95) })), ['c1', 'c3', 'c5']);
  assert.deepEqual(L.lidosAuto(caps, h({ c1: em(0.7) }, { c4: { v: true, t: 1 } })), ['c1']);            // lido manual posterior é evidência
  assert.deepEqual(L.lidosAuto(caps, h({ c1: em(0.7), c2: em(0.1) })), []);                             // só abrir/avançar pouco não é evidência
  assert.deepEqual(L.lidosAuto(caps, h({ c5: em(0.7) }, { c1: { v: true, t: 1 } })), []);                // capítulo anterior lido não vale
  assert.deepEqual(L.lidosAuto(caps, h({ c1: em(1, 10), c5: em(1, 10) }, { c1: { v: false, t: 20 } })), ['c5']);
  assert.deepEqual(L.lidosAuto(caps, h({ c1: em(1, 30) }, { c1: { v: false, t: 20 } })), ['c1']);        // leu de novo depois
  assert.deepEqual(L.lidosAuto([{ id: 'x', numero: undefined }, { id: 'c9', numero: '9' }], h({ x: em(0.7), c9: em(0.7) })), []);
});
