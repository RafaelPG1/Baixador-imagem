import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PERFIS, makeBatches, modoDe, translateChapter, unicas } from '../src/vision/translate.js';
import { createLocal } from '../src/services/local.js';

const u = (id, text, y) => ({ id, page: 1, file: 'a.png', balloonId: 1, textIds: [1], bbox: [0, y, 50, 20], text, status: 'ok' });
const ocr = (...units) => ({ pages: [{ number: 1, file: 'a.png', units }] });
const fake = (calls = []) => async (text) => { calls.push(text); return { translation: text.split('\n').map((l) => l.replace(/^(\[\d+\] )?/, '$1PT:')).join('\n') }; };
const LINHAS = ['HELLO', 'WHO ARE YOU?', 'NO!', 'RUN!', 'NO!', 'WAIT', '...', 'NO!', 'WHY?', 'GO NOW', 'HELP ME', 'RUN!', 'OK', 'NO!', 'LOOK', 'SEE?', 'STOP', 'COME ON', 'NO!', 'BYE', 'SO LONG', 'EAT', 'SLEEP', 'DRINK'];
async function preparar() {
  const dir = await mkdtemp(path.join(tmpdir(), 'modos-'));
  const file = path.join(dir, 'ocr.json');
  await writeFile(file, JSON.stringify(ocr(...LINHAS.map((t, i) => u(`u${i}`, t, i * 100)))));
  return { dir, file, out: path.join(dir, 'out') };
}

test('modoDe: só normal e velocidade; qualquer outra coisa (ou vazio) é normal', () => {
  assert.deepEqual(['normal', 'velocidade', ' Velocidade ', 'turbo', '', undefined, null, 'constructor', '__proto__'].map(modoDe), ['normal', 'velocidade', 'velocidade', 'normal', 'normal', 'normal', 'normal', 'normal', 'normal']);
});

test('modo normal é o comportamento de sempre: lotes de 8, 3 falas de contexto, nada reaproveitado (com e sem o modo informado)', async () => {
  assert.deepEqual(PERFIS.normal, { size: 8, context: 3, dedupe: false });
  const { file, out, dir } = await preparar();
  const a = [], b = [];
  const d1 = await translateChapter(file, out, { engine: 'local', log() {}, translateFn: fake(a) });
  const d2 = await translateChapter(file, path.join(dir, 'out2'), { engine: 'local', log() {}, translateFn: fake(b), mode: 'normal' });
  assert.deepEqual(a, b);
  assert.equal(d1.stats.batches, 3);                                   // 24 falas / 8
  assert.equal(d1.stats.repetidas, undefined);
  assert.equal(a.filter((t) => t === 'x').length, 0);
  assert.equal(a[1].split('\n').length, 3 + 8);                         // 3 de contexto + 8 novas
  assert.deepEqual(d1.units.map((x) => x.translation), d2.units.map((x) => x.translation));
  assert.ok(d1.units.every((x) => (x.source === '...' ? x.status === 'copiado' : x.translation === `PT:${x.source}` && x.status === 'ok')));   // "..." não tem letras: não vai ao modelo
});

test('modo velocidade: lotes de 10, 1 de contexto, repetidas vão uma vez só; todas as falas ficam com tradução, id e posição', async () => {
  const { file, out } = await preparar();
  const calls = [];
  const doc = await translateChapter(file, out, { engine: 'local', log() {}, translateFn: fake(calls), mode: 'velocidade' });
  const unicasN = new Set(LINHAS).size;
  assert.equal(doc.units.length, LINHAS.length);
  assert.equal(doc.stats.repetidas, LINHAS.length - unicasN);
  assert.equal(doc.stats.batches, Math.ceil(unicasN / 10));
  assert.ok(calls.length < 3);                                          // menos chamadas que no normal (3)
  assert.equal(calls.join('\n').split('\n').filter((l) => /\] PT?:?NO!|\] NO!/.test(l)).length <= 2, true);   // "NO!" não vai 4 vezes
  assert.deepEqual(doc.units.map((x) => x.id), LINHAS.map((_, i) => `u${i}`));
  assert.ok(doc.units.every((x) => (x.source === '...' ? x.status === 'copiado' : x.translation === `PT:${x.source}` && x.status === 'ok') && x.bbox));
  assert.equal(new Set(doc.units.map((x) => x.id)).size, LINHAS.length);   // nada duplicado
});

test('o modo vem da variável TRANSLATION_MODE quando não é passado; inválida cai no normal', async () => {
  const { file, out, dir } = await preparar();
  const antes = process.env.TRANSLATION_MODE;
  try {
    process.env.TRANSLATION_MODE = 'velocidade';
    assert.ok((await translateChapter(file, out, { engine: 'local', log() {}, translateFn: fake() })).stats.repetidas > 0);
    process.env.TRANSLATION_MODE = 'lixo';
    assert.equal((await translateChapter(file, path.join(dir, 'o2'), { engine: 'local', log() {}, translateFn: fake() })).stats.repetidas, undefined);
  } finally { if (antes === undefined) delete process.env.TRANSLATION_MODE; else process.env.TRANSLATION_MODE = antes; }
});

test('retomada e troca de modo: cache de cada modo é guardado à parte, nada some, e o resultado final tem cada fala uma vez', async () => {
  const { file, out } = await preparar();
  const motor = { engine: 'local', log() {}, translateFn: fake() };
  const n1 = await translateChapter(file, out, { ...motor, mode: 'normal' });
  const cacheNormal = (await readdir(path.join(out, 'cache'))).sort();
  assert.equal(cacheNormal.length, 3);
  const v1 = await translateChapter(file, out, { ...motor, mode: 'velocidade' });                  // trocou de modo com o capítulo já feito em cache
  const cacheDepois = (await readdir(path.join(out, 'cache'))).sort();
  assert.ok(cacheNormal.every((f) => cacheDepois.includes(f)), 'o cache do modo normal continua lá');
  assert.deepEqual(v1.units.map((x) => [x.id, x.translation]), n1.units.map((x) => [x.id, x.translation]));
  const sem = await translateChapter(file, out, { engine: 'local', log() {}, translateFn: async () => { throw new Error('não deveria chamar'); }, mode: 'velocidade' });
  assert.equal(sem.stats.cached, sem.stats.batches);                                                   // retoma 100% pelo cache, no mesmo modo
  const semN = await translateChapter(file, out, { engine: 'local', log() {}, translateFn: async () => { throw new Error('não deveria chamar'); }, mode: 'normal' });
  assert.equal(semN.stats.cached, semN.stats.batches);                                                 // e de volta ao normal também
});

test('retomada após queda no meio do capítulo (modo velocidade): o que já estava em cache não é traduzido de novo', async () => {
  const { file, out } = await preparar();
  let n = 0;
  const cai = async (t, e, o) => { if (++n === 2) { const err = new Error('Ollama caiu'); err.code = 'UPSTREAM_UNREACHABLE'; throw err; } return fake()(t, e, o); };
  await assert.rejects(translateChapter(file, out, { engine: 'local', log() {}, translateFn: cai, mode: 'velocidade' }), /Ollama caiu/);
  assert.equal((await readdir(path.join(out, 'cache'))).length, 1);                                    // o 1º lote ficou guardado
  const calls = [];
  const doc = await translateChapter(file, out, { engine: 'local', log() {}, translateFn: fake(calls), mode: 'velocidade' });
  assert.equal(doc.stats.cached, 1);
  assert.equal(doc.units.filter((x) => x.translation).length, LINHAS.length);
});

test('edição manual de uma fala repetida vale só para ela; as outras ficam com a tradução do modelo', async () => {
  const { file, out, dir } = await preparar();
  await writeFile(path.join(dir, 'edicoes.json'), JSON.stringify({ u4: 'NÃO!!' }));                    // o 2º "NO!"
  const doc = await translateChapter(file, out, { engine: 'local', log() {}, translateFn: fake(), mode: 'velocidade' });
  const nos = doc.units.filter((x) => x.source === 'NO!');
  assert.deepEqual(nos.map((x) => x.translation), ['PT:NO!', 'NÃO!!', 'PT:NO!', 'PT:NO!', 'PT:NO!']);
});

test('unicas: ignora espaços extras e mantém a ordem; makeBatches do velocidade usa menos lotes que o normal', () => {
  const us = [{ id: 'a', source: 'NO!' }, { id: 'b', source: 'NO!  ' }, { id: 'c', source: 'YES' }];
  const { reps, copia } = unicas(us);
  assert.deepEqual(reps.map((x) => x.id), ['a', 'c']);
  assert.deepEqual([...copia], [['b', 'a']]);
  const todas = Array.from({ length: 40 }, (_, i) => ({ id: `u${i}`, source: `LINE ${i}` }));
  assert.ok(makeBatches(todas, PERFIS.velocidade).length < makeBatches(todas, PERFIS.normal).length);
});

test('createLocal.onMetrics recebe tokens e tempos do Ollama; sem o gancho nada muda', async () => {
  const enc = new TextEncoder();
  const fetchFn = async () => ({ ok: true, status: 200, body: (async function* () {
    yield enc.encode(`${JSON.stringify({ message: { content: 'OI' } })}\n`);
    yield enc.encode(`${JSON.stringify({ message: { content: '' }, done: true, done_reason: 'stop', eval_count: 12, eval_duration: 2e9, prompt_eval_count: 80, prompt_eval_duration: 1e9, load_duration: 5, total_duration: 4e9 })}\n`);
  })() });
  const vistas = [];
  assert.equal(await createLocal({ fetchFn, onMetrics: (m) => vistas.push(m) }).translate('HI'), 'OI');
  assert.deepEqual(vistas, [{ eval_count: 12, eval_duration: 2e9, prompt_eval_count: 80, prompt_eval_duration: 1e9, load_duration: 5, total_duration: 4e9 }]);
  assert.equal(await createLocal({ fetchFn }).translate('HI'), 'OI');
});
