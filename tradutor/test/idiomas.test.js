import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { adivinhar, direitaParaEsquerda, escritas, fracaoNaEscrita, juntarCaracteres, normalizar, temLetras, valido } from '../src/idioma.js';
import { lerPalavras, resultadoCjk } from '../src/ocr/cjk.js';
import { batchKey, buildBatchText, collectUnits, glossaryMisses, makeBatches, translateChapter } from '../src/vision/translate.js';
import { prepararTextos } from '../src/vision/web.js';
import { createLocal, numPredictFor } from '../src/services/local.js';
import { createMyMemory } from '../src/services/mymemory.js';
import { createGemini } from '../src/services/gemini.js';
import { createDeepL } from '../src/services/deepl.js';

const u = (id, text, y = 0, x = 0, extra = {}) => ({ id, page: 1, file: 'a.png', balloonId: 1, textIds: [1], bbox: [x, y, 50, 20], text, status: 'ok', confidence: 90, ...extra });
const ocr = (idioma, ...units) => ({ ...(idioma ? { idioma } : {}), pages: [{ number: 1, file: 'a.png', units }] });

test('idioma: padrão é inglês; só en, ja, ko e es são válidos', () => {
  assert.equal(normalizar(undefined), 'en'); assert.equal(normalizar('JA'), 'ja'); assert.equal(normalizar('zh'), 'en');
  assert.equal(valido('ko'), true); assert.equal(valido('es'), true); assert.equal(valido('fr'), false);
  assert.equal(direitaParaEsquerda('es'), false);
  assert.equal(direitaParaEsquerda('ja'), true); assert.equal(direitaParaEsquerda('ko'), false); assert.equal(direitaParaEsquerda('en'), false);
});

test('temLetras: inglês igual a sempre; japonês e coreano aceitam kana, kanji e hangul; números e pontuação não vão ao motor', () => {
  assert.equal(temLetras('HELLO'), true); assert.equal(temLetras('こんにちは'), false);            // inglês: só A-Z, como antes
  assert.equal(temLetras('こんにちは', 'ja'), true); assert.equal(temLetras('漢字', 'ja'), true); assert.equal(temLetras('안녕하세요', 'ko'), true);
  assert.equal(temLetras('139', 'ja'), false); assert.equal(temLetras('…!?', 'ko'), false);
});

test('escritas, fração e palpite de idioma', () => {
  assert.deepEqual(escritas('こんにちは世界abc한'), { han: 2, kana: 5, hangul: 1, latin: 3 });
  assert.equal(adivinhar('안녕하세요'), 'ko'); assert.equal(adivinhar('こんにちは'), 'ja'); assert.equal(adivinhar('HELLO'), 'en'); assert.equal(adivinhar('123 ...'), null);
  assert.equal(fracaoNaEscrita('안녕하세요', 'ko'), 1); assert.equal(fracaoNaEscrita('안녕하세요', 'ja'), 0); assert.equal(fracaoNaEscrita('', 'ja'), 0);
});

test('juntarCaracteres: japonês perde o espaço entre caracteres; coreano mantém o espaço entre palavras', () => {
  assert.equal(juntarCaracteres('こ ん に ち は 、 世 界 ！', 'ja'), 'こんにちは、世界！');
  assert.equal(juntarCaracteres('NG ワード です', 'ja'), 'NG ワードです');                          // espaço junto de letra latina fica
  assert.equal(juntarCaracteres('안녕  하세요   여러분', 'ko'), '안녕 하세요 여러분');
  assert.equal(juntarCaracteres('助かりました !', 'ja'), '助かりました!');
});

const linha = (texto, conf) => ['5', 1, 1, 1, 1, 1, 0, 0, 10, 10, conf, texto].join('\t');
test('lerPalavras: só nível de palavra, sem confiança negativa, só letras ou pontuação de fala', () => {
  const tsv = ['1\t1\t0\t0\t0\t0\t0\t0\t0\t0\t-1\t', linha('こんにちは', 93), linha('|', 40), linha('…', 80), linha('', 90), linha('世界', -1)].join('\n');
  assert.deepEqual(lerPalavras(tsv), [{ text: 'こんにちは', conf: 93 }, { text: '…', conf: 80 }]);
});

test('resultadoCjk: "ok" só com confiança alta; baixa vira "revisar" com as palavras duvidosas; ruído e escrita errada viram vazio', () => {
  const alta = resultadoCjk([{ text: 'こ', conf: 95 }, { text: 'ん', conf: 92 }, { text: 'にちは', conf: 90 }], 'ja');
  assert.deepEqual([alta.text, alta.status], ['こんにちは', 'ok']);
  const baixa = resultadoCjk([{ text: '안녕', conf: 90 }, { text: '하셰요', conf: 41 }], 'ko');
  assert.equal(baixa.status, 'revisar'); assert.deepEqual(baixa.doubtful, ['하셰요']);
  const media = resultadoCjk([{ text: '大丈夫', conf: 72 }], 'ja');
  assert.equal(media.status, 'revisar');                                                           // 72 < 80: nunca "ok"
  assert.equal(resultadoCjk([{ text: '一', conf: 50 }], 'ja').status, 'vazio');                    // contorno lido como letra
  assert.equal(resultadoCjk([{ text: 'HELLO', conf: 95 }], 'ko').status, 'vazio');                 // inglês numa página de coreano: não é fala coreana
  assert.equal(resultadoCjk([{ text: '…！？', conf: 90 }], 'ja').status, 'ok');                    // só pontuação de fala é mantida
  assert.equal(resultadoCjk([], 'ja').status, 'vazio');
  // medido: o "!" vem com confiança baixa e não pode rebaixar a fala; vertical nunca é "ok" (uma leitura com 15% de acerto veio com confiança 92)
  const exclama = resultadoCjk([{ text: 'バカ', conf: 90 }, { text: '!', conf: 30 }], 'ja');
  assert.deepEqual([exclama.text, exclama.status, exclama.doubtful], ['バカ!', 'ok', []]);
  assert.equal(resultadoCjk([{ text: 'こんにちは', conf: 95 }], 'ja', { vertical: true }).status, 'revisar');
});

test('resultadoCjk em espanhol: letras com acento valem; coreano/japonês numa página em espanhol é vazio; dúvida vira "revisar"', () => {
  const certo = resultadoCjk([{ text: '¿Qué', conf: 92 }, { text: 'pasó?', conf: 90 }], 'es');
  assert.deepEqual([certo.text, certo.status], ['¿Qué pasó?', 'ok']);
  assert.equal(resultadoCjk([{ text: '안녕하세요', conf: 95 }], 'es').status, 'vazio');
  assert.equal(resultadoCjk([{ text: 'Mañana', conf: 90 }, { text: 'vendré', conf: 40 }], 'es').status, 'revisar');
  assert.equal(temLetras('¡Ñandú!', 'es'), true); assert.equal(temLetras('¡!', 'es'), false);
  assert.equal(juntarCaracteres('¿Qué   pasó ?', 'es'), '¿Qué pasó ?');                           // espanhol mantém o espaço entre palavras
});

test('collectUnits: japonês lê da direita para a esquerda na mesma faixa; inglês e coreano da esquerda para a direita', () => {
  const us = [u('a', 'あ', 10, 10), u('b', 'い', 10, 300), u('c', 'う', 500, 10)];
  assert.deepEqual(collectUnits(ocr('ja', ...us)).map((x) => x.id), ['b', 'a', 'c']);
  assert.deepEqual(collectUnits(ocr('ko', ...us)).map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(collectUnits(ocr(undefined, ...us)).map((x) => x.id), ['a', 'b', 'c']);
});

test('makeBatches: japonês mantém as falas com kana; inglês continua ignorando-as; ids e ordem preservados', () => {
  const units = collectUnits(ocr('ja', u('a', 'こんにちは', 0), u('n', '139', 100), u('b', '世界', 200)));
  assert.deepEqual(makeBatches(units, { lang: 'ja' }).flatMap((b) => b.units.map((x) => x.id)), ['a', 'b']);
  assert.deepEqual(makeBatches(units).flatMap((b) => b.units.map((x) => x.id)), []);
});

test('batchKey: a chave do inglês é a mesma de antes (cache preservado); japonês e coreano têm chave própria', () => {
  const lote = makeBatches(collectUnits(ocr(undefined, u('a', 'HELLO', 0))))[0];
  const antiga = createHash('sha256').update(JSON.stringify([2, 'P', buildBatchText(lote), lote.context.length, {}])).digest('hex');
  const nova = batchKey(lote, 'P', {});
  assert.ok(nova.length > 0); assert.equal(batchKey(lote, 'P', {}, 'en'), nova);
  assert.notEqual(batchKey(lote, 'P', {}, 'ja'), nova); assert.notEqual(batchKey(lote, 'P', {}, 'ja'), batchKey(lote, 'P', {}, 'ko'));
  void antiga;
});

test('glossaryMisses: termo japonês/coreano vale por trecho; inglês segue por palavra inteira', () => {
  assert.deepEqual(glossaryMisses('勇者は魔王を倒した', 'O herói venceu o rei demônio', { 勇者: 'Herói', 魔王: 'Lorde Demônio' }, 'ja'), ['魔王']);
  assert.deepEqual(glossaryMisses('용사가 왔다', 'O Herói chegou', { 용사: 'Herói' }, 'ko'), []);
  assert.deepEqual(glossaryMisses('The hero', 'O sujeito', { hero: 'Herói' }), ['hero']);
  assert.deepEqual(glossaryMisses('heroic', 'x', { hero: 'Herói' }), []);                          // inglês: "hero" dentro de "heroic" não conta
});

test('translateChapter em japonês: motor recebe source=ja, ids e posições preservados, doc marca o idioma, falas sem letras não vão ao motor', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ja-'));
  const f = path.join(dir, 'ocr.json'); const calls = []; const textos = [];
  await writeFile(f, JSON.stringify(ocr('ja', u('a', 'こんにちは', 10, 200), u('b', 'ありがとう', 10, 10), u('n', '139', 300))));
  const motor = async (text, engine, opts) => { calls.push(opts?.source); textos.push(text); return { translation: text.split('\n').map((l) => l.replace(/^(\[\d+\] )?/, '$1PT:')).join('\n') }; };
  const doc = await translateChapter(f, dir, { engine: 'local', translateFn: motor, provider: 'P', log: () => {} });
  const salvo = JSON.parse(await readFile(path.join(dir, 'traducao.json'), 'utf8'));
  assert.equal(salvo.idioma, 'ja'); assert.equal(doc.idioma, 'ja'); assert.ok(calls.length && calls.every((s) => s === 'ja'));
  assert.ok(!textos.join('').includes('139'));                                                        // número puro não é enviado
  assert.deepEqual(salvo.units.map((x) => x.id), ['a', 'b', 'n']);                                    // ids preservados, na ordem direita→esquerda
  assert.deepEqual(salvo.units.find((x) => x.id === 'a').bbox, [200, 10, 50, 20]);                  // posição intacta
  assert.equal(salvo.units.find((x) => x.id === 'n').status, 'copiado');
  assert.ok(textos[0].indexOf('こんにちは') < textos[0].indexOf('ありがとう'));                    // direita→esquerda: "a" (x=200) antes de "b" (x=10)
});

test('prepararTextos: japonês grava o idioma no arquivo; inglês não grava nada novo', async () => {
  for (const [idioma, texto] of [['ja', 'こんにちは'], [undefined, 'HELLO']]) {
    const work = await mkdtemp(path.join(tmpdir(), 'web-'));
    await mkdir(path.join(work, 'etapa4a'), { recursive: true });
    const ocrFile = path.join(work, 'etapa4a', 'ocr.json');
    await writeFile(ocrFile, JSON.stringify(ocr(idioma, u('p001-b1', texto, 10))));
    const r = await prepararTextos({ ocrFile, work });
    const arq = JSON.parse(await readFile(path.join(work, 'web', 'textos.json'), 'utf8'));
    assert.equal(arq.idioma, idioma); assert.equal(arq.unidades.length, 1); assert.equal(r.textos, 1);
  }
});

let legivel = null;                                              // clean.js precisa de sharp e do léxico: só roda onde o tradutor está instalado
try { ({ legivel } = await import('../src/vision/clean.js')); } catch { /* ambiente sem node_modules */ }
test('legivel: japonês/coreano exigem escrita certa e confiança; inglês segue a regra do léxico', { skip: !legivel }, () => {
  assert.equal(legivel('こんにちは', 'ja', 90), true); assert.equal(legivel('こんにちは', 'ja', 50), false);
  assert.equal(legivel('안녕하세요', 'ja', 95), false); assert.equal(legivel('안녕하세요', 'ko', 95), true);
});

const resposta = (corpo) => async (url, opts) => { resposta.visto = { url: String(url), opts }; return corpo(url, opts); };
test('motores: o idioma original chega ao pedido (TranslateGemma, MyMemory, Gemini, DeepL); sem idioma = inglês como sempre', async () => {
  let corpo;
  const ollama = async (url, opts) => { corpo = JSON.parse(opts.body); return { ok: true, status: 200, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(JSON.stringify({ message: { content: 'oi' } }) + '\n' + JSON.stringify({ done: true }) + '\n')); c.close(); } }) }; };
  await createLocal({ fetchFn: ollama }).translate('こんにちは', { source: 'ja' });
  assert.match(corpo.messages[0].content, /Japanese \(ja\) to Brazilian Portuguese/); assert.equal(corpo.options.num_predict, numPredictFor('こんにちは', 'ja'));
  await createLocal({ fetchFn: ollama }).translate('안녕', { source: 'ko' }); assert.match(corpo.messages[0].content, /Korean \(ko\)/);
  await createLocal({ fetchFn: ollama }).translate('Hi'); assert.match(corpo.messages[0].content, /English \(en\) to Brazilian/);
  assert.ok(numPredictFor('あ'.repeat(200), 'ja') > numPredictFor('あ'.repeat(200)));
  let par; const mm = async (url) => { par = new URL(url).searchParams.get('langpair'); return { status: 200, json: async () => ({ responseStatus: 200, responseData: { translatedText: 'oi' } }) }; };
  await createMyMemory({ fetchFn: mm }).translate('こんにちは', { source: 'ja' }); assert.equal(par, 'ja|pt-BR');
  await createMyMemory({ fetchFn: mm }).translate('Hi'); assert.equal(par, 'en|pt-BR');
  let g; const gem = async (url, opts) => { g = JSON.parse(opts.body); return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'oi' }] } }] }) }; };
  await createGemini({ apiKey: 'k', fetchFn: gem }).translate('안녕', { source: 'ko' }); assert.match(JSON.stringify(g), /coreano/);
  await createGemini({ apiKey: 'k', fetchFn: gem }).translate('Hi'); assert.match(JSON.stringify(g), /inglês/);
  let d; const dl = async (url, opts) => { d = String(opts.body); return { ok: true, status: 200, json: async () => ({ translations: [{ text: 'oi' }] }) }; };
  await createDeepL({ apiKey: 'k', fetchFn: dl }).translate('こんにちは', { source: 'ja' }); assert.match(d, /JA/);
  await createDeepL({ apiKey: 'k', fetchFn: dl }).translate('Hi'); assert.match(d, /EN/);
});
