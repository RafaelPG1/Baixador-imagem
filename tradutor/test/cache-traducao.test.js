// Etapa 4b: o cache de lotes e as edições/correções nunca podem colar o resultado numa fala diferente da que o gerou.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cacheValido, comIdsAtuais, translateChapter } from '../src/vision/translate.js';
import { filtrarPorAncora, lerAnteriores } from '../src/vision/ancoras.js';

const unidade = (id, y, text, file = '001.png') => ({ id, page: 1, file, kind: 'balloon', balloonId: 1, textIds: [1], bbox: [10, y, 100, 20], text, status: 'ok', confidence: 95 });
const fake = async (t) => ({ translation: t.split('\n').map((l) => l.replace(/^\[(\d+)\] (.*)$/, '[$1] PT: $2')).join('\n') });
const chamadas = () => { const c = { n: 0 }; c.fn = async (t, e, o) => { c.n++; return fake(t, e, o); }; return c; };

async function roda(dir, nome, unids, extras = {}) {
  const ocr = path.join(dir, 'etapa4a'); await import('node:fs/promises').then((f) => f.mkdir(ocr, { recursive: true }));
  for (const [arq, dados] of Object.entries(extras)) await writeFile(path.join(ocr, arq), JSON.stringify(dados));
  const arq = path.join(ocr, `ocr_${nome}.json`);
  await writeFile(arq, JSON.stringify({ pages: [{ units: unids }] }));
  const c = chamadas();
  const doc = await translateChapter(arq, path.join(dir, 'etapa4b'), { engine: 'local', translateFn: c.fn, log() {} });
  return { doc, chamadas: c.n, por: Object.fromEntries(doc.units.map((u) => [u.id, u])) };
}

test('mesmas falas com ids deslocados (balão novo na frente): a tradução fica na fala certa, sem "copiado" por engano', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cache-'));
  const a = await roda(dir, 'a', [unidade('p001-b1', 100, 'I WILL FIND HIM'), unidade('p001-b2', 300, 'YOU CANNOT STOP ME')]);
  assert.equal(a.por['p001-b2'].translation, 'PT: YOU CANNOT STOP ME');
  const b = await roda(dir, 'b', [unidade('p001-b2', 100, 'I WILL FIND HIM'), unidade('p001-b3', 300, 'YOU CANNOT STOP ME')]);
  assert.equal(b.por['p001-b2'].translation, 'PT: I WILL FIND HIM', 'antes saía a tradução da OUTRA fala');
  assert.equal(b.por['p001-b3'].translation, 'PT: YOU CANNOT STOP ME');
  assert.equal(b.por['p001-b3'].status, 'ok', 'antes virava "copiado" com o texto original');
  assert.equal(b.doc.stats.cached, 1, 'o cache foi reaproveitado (nada traduzido de novo)');
  assert.equal(b.chamadas, 0);
});

test('mesmo lote, mesmos ids: continua vindo do cache sem chamar o motor', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cache-'));
  const u = [unidade('p001-b1', 100, 'I WILL FIND HIM'), unidade('p001-b2', 300, 'YOU CANNOT STOP ME')];
  await roda(dir, 'a', u);
  const b = await roda(dir, 'b', u);
  assert.equal(b.chamadas, 0); assert.equal(b.doc.stats.cached, 1);
});

test('cache em formato antigo (sem as falas guardadas) não vale: o lote é traduzido de novo', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cache-'));
  const u = [unidade('p001-b1', 100, 'I WILL FIND HIM')];
  await roda(dir, 'a', u);
  const pasta = path.join(dir, 'etapa4b', 'cache'), [arq] = await readdir(pasta);
  const velho = JSON.parse(await readFile(path.join(pasta, arq), 'utf8')); delete velho.fontes;
  await writeFile(path.join(pasta, arq), JSON.stringify(velho));
  const b = await roda(dir, 'b', u);
  assert.equal(b.chamadas, 1); assert.equal(b.doc.stats.cached, 0); assert.equal(b.doc.stats.cacheInvalido, 1);
  assert.equal(b.por['p001-b1'].translation, 'PT: I WILL FIND HIM');
});

test('cacheValido/comIdsAtuais: tamanho, texto ou resultado faltando invalidam; ids sempre os atuais', () => {
  const batch = { context: [], units: [{ id: 'x1', source: 'A  B' }, { id: 'x2', source: 'C' }] };
  const entry = { mode: 'lote', fontes: ['A B', 'C'], results: [{ id: 'old1', translation: 'a' }, { id: 'old2', translation: 'c' }] };
  assert.equal(cacheValido(entry, batch), true);
  assert.deepEqual(comIdsAtuais(entry, batch).results.map((r) => [r.id, r.translation]), [['x1', 'a'], ['x2', 'c']]);
  assert.equal(cacheValido({ ...entry, fontes: ['A B', 'D'] }, batch), false);
  assert.equal(cacheValido({ ...entry, results: [entry.results[0]] }, batch), false);
  assert.equal(cacheValido({ ...entry, results: [entry.results[0], {}] }, batch), false);
  assert.equal(cacheValido(null, batch), false);
});

test('edição manual só vale para a fala que continua no mesmo lugar: id que passou a apontar para outra fala é ignorado, com aviso', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cache-'));
  // resultado publicado anterior: b1 no topo (y 100), b2 embaixo (y 300), b3 no fim (y 500)
  const anterior = { pages: [{ file: '001.png', units: [{ id: 'p001-b1', bbox: [10, 100, 100, 20] }, { id: 'p001-b2', bbox: [10, 300, 100, 20] }, { id: 'p001-b3', bbox: [10, 500, 100, 20] }] }] };
  await writeFile(path.join(dir, 'traducao.json'), JSON.stringify(anterior));
  const ant = await lerAnteriores(path.join(dir, 'traducao.json'));
  assert.deepEqual(Object.keys(ant), ['p001-b1', 'p001-b2', 'p001-b3']);
  // refeito: aparece uma fala nova no meio; b1 e b2 agora são outras falas, b3 continua no mesmo lugar
  const r = await roda(dir, 'a', [unidade('p001-b1', 200, 'A NEW BALLOON'), unidade('p001-b2', 100, 'I WILL FIND HIM'), unidade('p001-b3', 500, 'GOODBYE')],
    { 'edicoes.json': { 'p001-b1': 'EDIÇÃO DA FALA ANTIGA 1', 'p001-b2': 'EDIÇÃO DA FALA ANTIGA 2', 'p001-b3': 'EDIÇÃO QUE VALE' }, 'anteriores.json': ant });
  assert.equal(r.por['p001-b1'].translation, 'PT: A NEW BALLOON');
  assert.equal(r.por['p001-b2'].translation, 'PT: I WILL FIND HIM');
  assert.deepEqual([r.por['p001-b3'].translation, r.por['p001-b3'].editada], ['EDIÇÃO QUE VALE', true]);
  assert.deepEqual(r.doc.avisos.map((a) => [a.tipo, a.id]), [['edicao-ignorada', 'p001-b1'], ['edicao-ignorada', 'p001-b2']]);
});

test('sem resultado anterior (primeira vez) a edição vale como sempre valeu', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cache-'));
  const r = await roda(dir, 'a', [unidade('p001-b1', 200, 'A NEW BALLOON')], { 'edicoes.json': { 'p001-b1': 'EDITADO' } });
  assert.equal(r.por['p001-b1'].translation, 'EDITADO'); assert.equal(r.doc.avisos, undefined);
});

test('filtrarPorAncora: sem âncora vale; âncora diferente (outro arquivo ou outro lugar) ou fala inexistente não vale', () => {
  const atuais = new Map([['a', { file: '1.png', bbox: [0, 100, 50, 20] }], ['b', { file: '2.png', bbox: [0, 100, 50, 20] }], ['c', { file: '1.png', bbox: [0, 500, 50, 20] }]]);
  const ant = { a: { file: '1.png', bbox: [2, 102, 50, 20] }, b: { file: '1.png', bbox: [0, 100, 50, 20] }, c: { file: '1.png', bbox: [0, 100, 50, 20] }, z: { file: '1.png', bbox: [0, 0, 5, 5] } };
  const r = filtrarPorAncora({ a: '1', b: '2', c: '3', d: '4', z: '5' }, atuais, ant);
  assert.deepEqual(Object.keys(r.validos), ['a', 'd']);
  assert.deepEqual(r.ignorados.map((x) => x.id), ['b', 'c', 'z']);
});
