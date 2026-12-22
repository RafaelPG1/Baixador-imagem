import test from 'node:test';
import assert from 'node:assert/strict';
import { acharDuplicatas, cobertura, mesmaFala } from '../src/vision/duplicatas.js';
import { montarRastro } from '../src/vision/rastro.js';

const f = (id, bbox, text, extra = {}) => ({ id, kind: 'balloon', bbox, text, status: 'ok', confidence: 90, balloonId: Number(id.slice(-1)), ...extra });

test('candidato parcial dentro do balão inteiro: sai o parcial, fica o completo', () => {
  const m = acharDuplicatas([f('p1-b1', [517, 115, 288, 31], "MAYBE I'M AN IDIOT."), f('p1-b4', [444, 102, 431, 170], "MAYBE I'M AN IDIOT. I MARKED IT REALLY CLEARLY.")]);
  assert.deepEqual([...m.keys()], ['p1-b1']);
  assert.equal(m.get('p1-b1').de, 'p1-b4');
});

test('mesmo texto em dois candidatos: fica o de melhor leitura (ou o validado se empatar)', () => {
  const a = f('p1-b2', [171, 847, 419, 279], 'FIRST, NEED TO FINALIZE THE GUILD...', { confidence: 82 });
  const b = f('p1-b3', [261, 940, 231, 87], 'FIRST, I NEED TO FINALIZE THE GUILD...', { confidence: 82 });
  assert.equal([...acharDuplicatas([a, b], { qualidade: (x) => (x === b ? 100 : 0) })][0][0], 'p1-b2');
  const c = f('p2-b1', [10, 10, 300, 100], 'HELLO THERE FRIEND'), d = f('p2-b2', [12, 12, 296, 96], 'HELLO THERE FRIEND');
  assert.equal([...acharDuplicatas([c, d], { validados: new Set([2]) }).keys()][0], 'p2-b1');
});

test('sobrepor sem repetir o texto não é duplicata (outra linha do mesmo balão)', () => {
  const m = acharDuplicatas([f('p8-b1', [369, 528, 420, 276], 'LEARN MAGIC WITHIN A WEEK...?'), f('p8-t3', [427, 544, 310, 82], 'IS THERE A PROPHECY ABOUT', { kind: 'free_text' })]);
  assert.equal(m.size, 0);
});

test('mesma palavra em balões vizinhos que não se sobrepõem não é duplicata', () => {
  assert.equal(acharDuplicatas([f('p3-b1', [0, 0, 100, 40], 'NO WAY, HELLO'), f('p3-b2', [300, 0, 100, 40], 'NO WAY, HELLO')]).size, 0);
});

test('fala vazia, editada à mão ou costurada entre páginas nunca é marcada', () => {
  const grande = f('p4-b1', [0, 0, 300, 100], 'HELLO THERE FRIEND');
  for (const extra of [{ status: 'vazio' }, { edited: true }, { joinedWith: { page: 5 } }]) {
    assert.equal(acharDuplicatas([grande, f('p4-b2', [10, 10, 100, 30], 'HELLO THERE', extra)]).size, 0);
  }
});

test('leitura cortada: começo de palavra e uma letra errada contam; texto diferente não', () => {
  assert.ok(cobertura('THE MAGIC REPRESENTA', 'AS THE MAGIC REPRESENTATIVE OF') >= 0.7);
  assert.ok(cobertura('NOT A LACE I AM LIVING IN FOR A MOMENT', 'NOT A PLACE I AM LIVING IN FOR A MOMENT') >= 0.7);
  assert.ok(cobertura('WHAT A DAY', 'COME HERE NOW') < 0.3);
  assert.equal(mesmaFala({ bbox: [0, 0, 100, 30], text: 'HELLO THERE' }, { bbox: [0, 100, 100, 30], text: 'HELLO THERE' }), null);
});

test('cadeia: a que "ficava" perdeu para uma terceira; a duplicada aponta para a final', () => {
  const m = acharDuplicatas([f('p6-b1', [0, 0, 100, 30], 'HELLO THERE'), f('p6-b2', [0, 0, 200, 60], 'HELLO THERE MY FRIEND'), f('p6-b3', [0, 0, 400, 120], 'HELLO THERE MY FRIEND HOW ARE YOU')]);
  assert.equal(m.size, 2);
  assert.equal(m.get('p6-b1').de, 'p6-b3');
  assert.equal(m.get('p6-b2').de, 'p6-b3');
});

test('rastro: a duplicada aparece como destino "duplicada" (caso 7), com o texto lido e a fala que ficou', () => {
  const results = { pages: [{ number: 1, file: 'a.webp', width: 100, height: 100, balloons: [], texts: [] }] };
  const ocr = { pages: [{ number: 1, file: 'a.webp', units: [
    { id: 'p001-b1', page: 1, file: 'a.webp', kind: 'balloon', bbox: [0, 0, 10, 10], text: '', status: 'vazio', bruto: 'HELLO', motivoVazio: 'duplicada-de-outra-fala', duplicadaDe: 'p001-b2', duplicata: { motivo: 'mesma-fala-lida-duas-vezes', cobertura: 1 } },
    { id: 'p001-b2', page: 1, file: 'a.webp', kind: 'balloon', bbox: [0, 0, 20, 20], text: 'HELLO THERE', status: 'ok', confidence: 90 }] }] };
  const r = montarRastro({ results, ocr });
  const [d, k] = r.paginas[0].falas;
  assert.equal(d.destino, 'duplicada'); assert.equal(d.caso, 7); assert.equal(d.ocr.duplicadaDe, 'p001-b2'); assert.equal(d.ocr.bruto, 'HELLO');
  assert.equal(k.destino, 'perdida-nao-entrou-na-traducao');
  assert.equal(r.casos[7].porMotivo['mesma-fala-lida-duas-vezes'], 1);
});

test('balão validado fica mesmo com uma palavra pior: só ele pode ser limpo (Cap 21, p51)', () => {
  const falas = [
    { id: 'b1', balloonId: 1, bbox: [341, 1287, 321, 127], status: 'revisar', confidence: 80, text: "AND IT'S NOT A PLACE I'M LIVING IN FOR HONENT TO SELL TO" },
    { id: 'b2', balloonId: 2, bbox: [369, 1300, 287, 99], status: 'ok', confidence: 89, text: "AND IT'S NOT A LACE I'M LIVING IN FOR A MOMENT TO SELL TO" },
  ];
  const qualidade = (f) => (f.status === 'ok' ? 1000 : 0) + (f.id === 'b1' ? 570 : 626);
  assert.equal(acharDuplicatas(falas, { validados: new Set([1]), qualidade }).get('b2')?.de, 'b1');
});
