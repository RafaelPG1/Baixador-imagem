// Etapa 4: tradução local com o contexto da obra. A fixture test/fixtures/traducao-real/ocr.json é o OCR REAL do capítulo de 46 páginas (as leituras
// sujas incluídas). O "modelo" dos testes é um roteiro (não há Ollama aqui): os testes provam a MECÂNICA (o que vai no pedido, o que acontece quando
// o lote cai e o que fica registrado), não a qualidade da tradução do translategemma.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { copyFile, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TranslationError } from '../src/errors.js';
import { createLocal, prompt } from '../src/services/local.js';
import { MAX_PREVIAS, extrasDoPedido, lerGlossario, problemasDaTraducao, termosDaFala, vazamento } from '../src/vision/contexto-traducao.js';
import { batchKey, glossaryMisses, makeBatches, translateBatch, translateChapter, translateOne } from '../src/vision/translate.js';
import { montarRastro } from '../src/vision/rastro.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'traducao-real');
const quieto = () => {};

test('lerGlossario: termos e nota; chaves __x__ são metadados; formato antigo { TERMO: tradução } continua valendo', () => {
  const g = lerGlossario({ MANA: 'mana', 'Murim Lord': 'Senhor do Murim', __contexto__: 'Manhwa de artes marciais.', __outra__: 'ignorada', vazio: '  ', numero: 3 });
  assert.deepEqual(g.termos, [['MANA', 'mana'], ['Murim Lord', 'Senhor do Murim']]);
  assert.equal(g.nota, 'Manhwa de artes marciais.');
  assert.deepEqual(lerGlossario(undefined), { termos: [], nota: '' });
  assert.deepEqual(lerGlossario(['x']), { termos: [], nota: '' });
  assert.equal(lerGlossario({ __contexto__: 'x'.repeat(2000) }).nota.length, 600, 'a nota que vai ao prompt tem teto');
});

test('glossaryMisses não trata __contexto__ como termo', () => {
  assert.deepEqual(glossaryMisses('SINCE MY MANA IS LOW', 'Como meu combustível está baixo', { MANA: 'mana', __contexto__: 'mana é energia' }), ['MANA']);
  assert.deepEqual(glossaryMisses('NO MANA', 'sem mana', { __contexto__: 'no mana nada' }), []);
});

test('termosDaFala: palavra inteira, sem diferenciar caixa; "MANA\'S" casa, "MANAGER" não', () => {
  const termos = [['MANA', 'mana'], ['Murim', 'Murim']];
  assert.deepEqual(termosDaFala("SINCE MY MANA'S RUNNING LOW,", termos), [['MANA', 'mana']]);
  assert.deepEqual(termosDaFala('THE MANAGER SAID NO', termos), []);
  assert.deepEqual(termosDaFala('a murim lord', termos), [['Murim', 'Murim']]);
  assert.deepEqual(termosDaFala('魔力が足りない', [['魔力', 'mana']], 'ja'), [['魔力', 'mana']], 'japonês não tem espaço entre palavras');
});

test('extrasDoPedido: nível 0 leva tudo; 1 só termos e nota; 2 nada; sem nada a dizer devolve null', () => {
  const glossario = lerGlossario({ MANA: 'mana', __contexto__: 'Manhwa.' });
  const previas = [1, 2, 3, 4, 5].map((n) => ({ en: `E${n}`, pt: `P${n}` }));
  const a = extrasDoPedido({ fontes: ["MY MANA'S LOW"], glossario, previas });
  assert.deepEqual([a.termos, a.nota, a.previas.length], [[['MANA', 'mana']], 'Manhwa.', MAX_PREVIAS]);
  assert.deepEqual(a.previas.map((p) => p.en), ['E3', 'E4', 'E5'], 'as MAIS recentes');
  assert.equal(extrasDoPedido({ fontes: ["MY MANA'S LOW"], glossario, previas, nivel: 1 }).previas.length, 0);
  assert.equal(extrasDoPedido({ fontes: ["MY MANA'S LOW"], glossario, previas, nivel: 2 }), null);
  assert.equal(extrasDoPedido({ fontes: ['HELLO'], glossario: lerGlossario({}), previas: [] }), null);
  assert.deepEqual(extrasDoPedido({ fontes: ['HELLO'], glossario: lerGlossario({ MANA: 'mana' }), previas: [] }), null, 'glossário sem o termo na fala: nada a acrescentar');
});

test('prompt: sem contexto é BYTE A BYTE o de antes; com contexto traz glossário, nota e falas anteriores antes do texto', () => {
  const antes = 'You are a professional English (en) to Brazilian Portuguese (pt-BR) translator. Your goal is to accurately convey the meaning and nuances of the original English text '
    + 'while adhering to Portuguese grammar, vocabulary, and cultural sensitivities.\nProduce only the Portuguese translation, without any additional explanations or commentary. '
    + 'Please translate the following English text into Portuguese:\n\n\nHELLO THERE';
  assert.equal(prompt('HELLO THERE'), antes);
  assert.equal(prompt('HELLO THERE', 'en', null), antes);
  const p = prompt("SINCE MY MANA'S RUNNING LOW,", 'en', { termos: [['MANA', 'mana']], nota: 'Manhwa de artes marciais.', previas: [{ en: 'I CAN\'T FIGHT.', pt: 'Não posso lutar.' }] });
  assert.match(p, /Fixed terms of this work.*"MANA" = "mana"/);
  assert.match(p, /About this work: Manhwa de artes marciais\./);
  assert.match(p, /EN: I CAN'T FIGHT\.\nPT: Não posso lutar\./);
  assert.ok(p.indexOf('EN: I CAN') < p.indexOf('Please translate'), 'o contexto vem antes do texto');
  assert.ok(p.endsWith("\n\n\nSINCE MY MANA'S RUNNING LOW,"), 'o texto a traduzir continua sendo a última coisa do pedido');
});

test('vazamento: instrução, marcas EN:/PT: e fala de contexto repetida são recusadas; tradução normal passa', () => {
  const extras = { previas: [{ en: 'I CAN\'T FIGHT MUCH LONGER.', pt: 'Não posso lutar por muito mais tempo.' }] };
  assert.ok(vazamento('Fixed terms of this work: "MANA" = "mana". Como...', extras));
  assert.ok(vazamento('PT: Como o mana está acabando', extras));
  assert.ok(vazamento('Não posso lutar por muito mais tempo. Como o mana está acabando', extras));
  assert.equal(vazamento('Como o meu mana está acabando,', extras), null);
});

test('problemasDaTraducao: fala devolvida sem traduzir e termo do glossário ausente', () => {
  const g = lerGlossario({ MANA: 'mana' });
  assert.deepEqual(problemasDaTraducao('YOU CAN DO IT NOW', 'you can do it now!', null).map((p) => p.codigo), ['nao-traduzida']);
  assert.deepEqual(problemasDaTraducao('NO!', 'NO!', null), [], 'fala curta igual (NO!, ...) é legítima');
  assert.deepEqual(problemasDaTraducao("SINCE MY MANA'S LOW", 'Como o combustível está baixo', g).map((p) => p.codigo), ['glossario']);
  assert.deepEqual(problemasDaTraducao("SINCE MY MANA'S LOW", 'Como o meu mana está baixo', g), []);
});

// ---------------- createLocal contra um servidor HTTP no formato do Ollama (/api/chat em NDJSON)
async function ollamaFalso(responder) {
  const pedidos = [];
  const srv = http.createServer((req, res) => {
    let corpo = '';
    req.on('data', (c) => { corpo += c; });
    req.on('end', () => {
      const body = JSON.parse(corpo); pedidos.push(body);
      const texto = responder(body.messages[0].content, body);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(`${JSON.stringify({ message: { content: texto }, done: false })}\n`);
      res.end(`${JSON.stringify({ message: { content: '' }, done: true, done_reason: 'stop' })}\n`);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, pedidos, fechar: () => new Promise((r) => srv.close(r)) };
}

test('createLocal (servidor no formato do Ollama): o pedido leva glossário e falas anteriores; resposta que repete a instrução vira LEAK', async () => {
  const srv = await ollamaFalso((p) => (/LEAKTEST/.test(p) ? 'Fixed terms of this work: ...' : p.includes('MANA') ? 'Como o meu mana está acabando,' : 'ok'));
  try {
    const local = createLocal({ url: srv.url });
    const extras = { termos: [['MANA', 'mana']], nota: 'Manhwa de artes marciais.', previas: [{ en: 'A', pt: 'Não posso lutar por muito mais tempo.' }] };
    assert.equal(await local.translate("SINCE MY MANA'S RUNNING LOW,", { contexto: extras }), 'Como o meu mana está acabando,');
    const enviado = srv.pedidos[0].messages[0].content;
    assert.match(enviado, /"MANA" = "mana"/);
    assert.match(enviado, /Não posso lutar por muito mais tempo\./);
    assert.ok(enviado.endsWith("SINCE MY MANA'S RUNNING LOW,"));
    await assert.rejects(local.translate('LEAKTEST', { contexto: extras }), (e) => e.code === 'LEAK' && /instrução/.test(e.message));
    await local.translate('HELLO'); // sem contexto: o pedido é o de sempre
    assert.ok(!/Fixed terms|About this work/.test(srv.pedidos.at(-1).messages[0].content));
  } finally { await srv.fechar(); }
});

// ---------------- translateOne: a escada de contexto
test('translateOne: se o modelo repetir a instrução, a tentativa seguinte vai com menos contexto (termos; depois o prompt cru)', async () => {
  const glossario = lerGlossario({ MANA: 'mana', __contexto__: 'Manhwa.' });
  const vistos = [];
  const fn = async (t, e, o) => { vistos.push({ previas: o.contexto?.previas?.length ?? null, termos: o.contexto?.termos?.length ?? null }); if (o.contexto) throw Object.assign(new TranslationError('LEAK', 'repetiu', 502), { partial: 'x' }); return { translation: 'PT:CRU' }; };
  const info = {};
  const r = await translateOne("MY MANA'S LOW", 'local', fn, { contexto: { glossario, previas: [{ en: 'a', pt: 'b' }], lang: 'en' }, info, log: quieto });
  assert.equal(r, 'PT:CRU');
  assert.deepEqual(vistos, [{ previas: 1, termos: 1 }, { previas: 0, termos: 1 }, { previas: null, termos: null }]);
  assert.equal(info.nivel, 'nenhum');
});

test('translateOne: motor que não é o local nunca recebe contexto (DeepL, Gemini e MyMemory seguem como eram)', async () => {
  const glossario = lerGlossario({ MANA: 'mana' });
  let opts;
  await translateOne("MY MANA'S LOW", 'deepl', async (t, e, o) => { opts = o; return { translation: 'x' }; }, { contexto: { glossario, previas: [], lang: 'en' } });
  assert.deepEqual(opts, { retry: 0 });
});

// ---------------- translateBatch: o lote cai, e o que se perde
const U = (id, source) => ({ id, source });
const oito = ['A ONE', 'B TWO', 'C THREE', 'D FOUR', 'E FIVE', 'F SIX', 'G SEVEN', 'H EIGHT'].map((s, i) => U(`u${i + 1}`, s));
const modeloQueQuebraComVeneno = (veneno, chamadas = []) => async (text, engine, opts = {}) => {
  const ex = opts.contexto;
  chamadas.push({ lote: /^\[1\]/.test(text), text, ex });
  if (/^\[1\]/.test(text)) {
    const linhas = text.split('\n');
    if (linhas.some((l) => l.includes(veneno))) return { translation: linhas.slice(1).join('\n') }; // perde o [1]
    return { translation: linhas.map((l) => l.replace(/^(\[\d+\] )(.*)$/, (_, n, t) => `${n}PT:${t}`)).join('\n') };
  }
  return { translation: `PT:${text}` };
};

test('translateBatch: uma fala ruim NÃO derruba o lote inteiro: o lote é dividido, só ela vai sozinha, e os motivos ficam registrados', async () => {
  const chamadas = [];
  const batch = { context: [], units: oito };
  const r = await translateBatch(batch, 'local', modeloQueQuebraComVeneno('SIX', chamadas), quieto, { glossario: lerGlossario({}), memoria: [] });
  assert.deepEqual(r.results.map((x) => x.translation), oito.map((u) => `PT:${u.source}`));
  assert.equal(r.mode, 'individual');
  const modos = Object.fromEntries(r.results.map((x, i) => [x.id, r.detalhes[i].via]));
  assert.equal(Object.values(modos).filter((v) => v === 'individual').length, 2, 'só o par que tem a fala ruim, não as 8');
  assert.equal(Object.values(modos).filter((v) => v === 'lote-dividido').length, 6);
  assert.ok(r.quedas.length >= 2 && r.quedas.every((q) => q.codigo === 'BAD_BATCH' && q.mensagem && q.ids.length));
  assert.equal(r.quedas[0].escopo, 'lote');
  assert.ok(r.quedas.some((q) => q.escopo === 'metade'));
  assert.match(r.reason, /Resposta incompleta/);
  assert.ok(chamadas.filter((c) => !c.lote).length <= 2, 'duas chamadas individuais, não oito');
});

test('translateBatch: a tradução individual leva as falas anteriores da cena e o glossário (o contexto não se perde na queda)', async () => {
  const glossario = lerGlossario({ MANA: 'mana', __contexto__: 'Manhwa de artes marciais e magia.' });
  const chamadas = [];
  const unidades = [U('a', 'I CAN\'T FIGHT MUCH LONGER.'), U('b', "SINCE MY MANA'S RUNNING LOW,")];
  const memoria = [{ en: 'THE ENEMY IS TOO STRONG.', pt: 'O inimigo é forte demais.' }];
  const fn = async (t, e, o = {}) => { chamadas.push({ t, ex: o.contexto }); if (/^\[1\]/.test(t)) return { translation: 'lixo sem numeração' }; return { translation: t.includes('MANA') && o.contexto?.termos?.length ? 'Como o meu mana está acabando,' : `PT:${t}` }; };
  const r = await translateBatch({ context: [], units: unidades }, 'local', fn, quieto, { glossario, memoria });
  assert.equal(r.mode, 'individual');
  const individuais = chamadas.filter((c) => !/^\[1\]/.test(c.t));
  assert.equal(individuais.length, 2);
  assert.deepEqual(individuais[0].ex.previas.map((p) => p.en), ['THE ENEMY IS TOO STRONG.'], 'a primeira fala individual vê a fala anterior do capítulo');
  assert.deepEqual(individuais[1].ex.previas.map((p) => p.en), ['THE ENEMY IS TOO STRONG.', "I CAN'T FIGHT MUCH LONGER."], 'a segunda vê também a que acabou de traduzir');
  assert.equal(individuais[1].ex.nota, 'Manhwa de artes marciais e magia.');
  assert.deepEqual(individuais[1].ex.termos, [['MANA', 'mana']]);
  assert.equal(r.results[1].translation, 'Como o meu mana está acabando,');
  assert.equal(r.detalhes[1].nivel, 'completo');
});

test('translateBatch: se o bloco de glossário/contexto é o que quebra o lote, o mesmo lote passa sem ele e continua sendo "lote"', async () => {
  const glossario = lerGlossario({ MANA: 'mana' });
  const fn = async (t, e, o = {}) => (o.contexto ? { translation: 'sem formato' } : { translation: t.split('\n').map((l) => l.replace(/^(\[\d+\] )(.*)$/, '$1PT:$2')).join('\n') });
  const r = await translateBatch({ context: [], units: [U('a', "MY MANA'S LOW"), U('b', 'HELLO')] }, 'local', fn, quieto, { glossario });
  assert.equal(r.mode, 'lote');
  assert.equal(r.quedas.length, 1);
  assert.equal(r.quedas[0].tentativa, 1);
});

test('translateBatch: termo do glossário que ficou de fora é corrigido numa nova tentativa só dessa fala', async () => {
  const glossario = lerGlossario({ MANA: 'mana' });
  const chamadas = [];
  const fn = async (t, e, o = {}) => {
    chamadas.push({ t, ex: o.contexto });
    if (/^\[1\]/.test(t)) return { translation: t.split('\n').map((l) => l.replace(/^(\[\d+\] )(.*)$/, '$1Como o combustível do meu veículo está baixo')).join('\n') };
    return { translation: 'Como o meu mana está baixo' };
  };
  const r = await translateBatch({ context: [], units: [U('a', "SINCE MY MANA'S LOW"), U('b', 'HELLO')] }, 'local', fn, quieto, { glossario });
  assert.equal(r.results[0].translation, 'Como o meu mana está baixo');
  assert.equal(r.detalhes[0].corrigida, true);
  assert.equal(r.results[1].translation, 'Como o combustível do meu veículo está baixo', 'a outra fala não tinha termo: não é mexida');
  assert.equal(chamadas.filter((c) => !/^\[1\]/.test(c.t)).length, 1);
});

test('translateBatch (comportamento de sempre): sem glossário e sem memória, lote de 2 que falha vai fala por fala e o motor não local não recebe nada extra', async () => {
  const vistos = [];
  const fn = async (t, e, o) => { vistos.push(o); return t.includes('[1]') ? { translation: '[1] só uma' } : { translation: `PT:${t}` }; };
  const r = await translateBatch({ context: [], units: [U('a', 'ONE'), U('b', 'TWO')] }, 'deepl', fn, quieto, { glossario: lerGlossario({ MANA: 'mana' }) });
  assert.equal(r.mode, 'individual');
  assert.deepEqual(r.results, [{ id: 'a', translation: 'PT:ONE' }, { id: 'b', translation: 'PT:TWO' }]);
  assert.ok(vistos.every((o) => !o || !o.contexto));
});

test('makeBatches: leitura suja de OCR não serve de contexto para o lote seguinte', () => {
  const unidades = [U('a', 'FIRST LINE'), U('b', 'I\'LL SPREAD IT OUT "AS MUCH AS POSSIBLE al'), U('c', 'THIRD LINE'), U('d', 'FOURTH LINE')];
  const [, segundo] = makeBatches(unidades, { size: 2, context: 2 });
  assert.deepEqual(segundo.context.map((u) => u.id), ['a'], 'a fala suja (b) fica de fora; sobra só a limpa');
  assert.deepEqual(segundo.units.map((u) => u.id), ['c', 'd']);
});

test('batchKey: mudar o glossário ou a nota da obra invalida o cache do lote', () => {
  const b = { context: [], units: [U('a', 'HELLO')] };
  assert.notEqual(batchKey(b, 'Local', { MANA: 'mana' }), batchKey(b, 'Local', { MANA: 'mana', __contexto__: 'Manhwa.' }));
  assert.notEqual(batchKey(b, 'Local', {}), batchKey(b, 'Local', { MANA: 'mana' }));
});

// ---------------- o capítulo real, ponta a ponta no translateChapter
async function capitulo(glossario) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'trad-ctx-'));
  await copyFile(path.join(DIR, 'ocr.json'), path.join(dir, 'ocr.json'));
  if (glossario) await writeFile(path.join(dir, 'glossario.json'), JSON.stringify(glossario));
  return dir;
}
// Modelo roteirizado: em LOTE perde a numeração se alguma linha tem aspas soltas (as leituras sujas do capítulo real têm); "MANA" só sai certo quando o
// pedido traz o termo fixo. NÃO é o translategemma: serve para provar a mecânica de recuperação, não a qualidade da tradução.
const roteiro = (chamadas) => async (text, engine, opts = {}) => {
  const ex = opts.contexto;
  chamadas.push({ lote: /^\[1\]/.test(text), ex });
  const t = (l) => `PT: ${l.replace(/MANA/g, ex?.termos?.some(([k]) => k === 'MANA') ? 'mana' : 'combustível do meu veículo')}`;
  if (/^\[1\]/.test(text)) {
    const linhas = text.split('\n');
    if (linhas.some((l) => l.includes('"'))) return { translation: linhas.map((l, i) => (i === 2 ? t(l.replace(/^\[\d+\]\s*/, '')) : l.replace(/^(\[\d+\] )(.*)$/, (_, n, x) => n + t(x)))).join('\n') };
    return { translation: linhas.map((l) => l.replace(/^(\[\d+\] )(.*)$/, (_, n, x) => n + t(x))).join('\n') };
  }
  return { translation: t(text) };
};

test('capítulo real: com o glossário da obra, "MANA" sai "mana"; o lote que cai fica registrado e só as falas sujas vão sozinhas, com contexto', async () => {
  const dir = await capitulo({ MANA: 'mana', __contexto__: 'Manhwa de artes marciais e magia (murim): mana é a energia mágica.' });
  const chamadas = [];
  const doc = await translateChapter(path.join(dir, 'ocr.json'), path.join(dir, 'saida'), { engine: 'local', translateFn: roteiro(chamadas), log: quieto });
  const por = Object.fromEntries(doc.units.map((u) => [u.id, u]));
  assert.match(por['p014-b1'].translation, /mana/);
  assert.doesNotMatch(por['p014-b1'].translation, /combustível/);
  assert.equal(por['p014-b1'].status, 'ok', 'termo do glossário respeitado e traduzido em lote: nada a revisar');
  // o lote 1 caiu, mas a queda ficou escrita no traducao.json com o motivo de cada falha
  const salvo = JSON.parse(await readFile(path.join(dir, 'saida', 'traducao.json'), 'utf8'));
  assert.ok(salvo.stats.quedas.lotesComQueda >= 1);
  assert.equal(salvo.stats.quedas.porCodigo.BAD_BATCH, salvo.stats.quedas.total);
  const lote1 = salvo.stats.lotes[0];
  assert.ok(lote1.quedas.every((q) => q.codigo === 'BAD_BATCH' && q.mensagem && q.ids.length && q.escopo));
  assert.deepEqual(salvo.stats.glossario, { termos: 1, nota: true });
  // só as falas com aspas soltas foram fala por fala, e levaram as falas anteriores da cena
  const individuais = doc.units.filter((u) => u.mode === 'individual');
  assert.deepEqual(individuais.map((u) => u.id).sort(), ['p015-b1', 'p018-b1']);
  assert.ok(individuais.every((u) => u.contexto === 'completo' && u.status === 'revisar'));
  const sozinhas = chamadas.filter((c) => !c.lote);
  assert.ok(sozinhas.length >= 2 && sozinhas.every((c) => c.ex?.previas?.length > 0), 'toda tradução individual viu as falas anteriores');
  assert.ok(doc.units.filter((u) => u.mode === 'lote-dividido').length >= 5, 'o resto do lote 1 foi salvo pela divisão');
  // o rastro mostra o motivo
  const rastro = montarRastro({ translation: salvo, ocr: JSON.parse(await readFile(path.join(dir, 'ocr.json'), 'utf8')), results: { pages: [] } });
  assert.equal(rastro.resumo.quedasDeLote.porCodigo.BAD_BATCH, salvo.stats.quedas.total);
  assert.ok(rastro.resumo.quedasDeLote.lotes[0].quedas[0].mensagem);
});

test('capítulo real (controle): SEM glossário a mesma fala sai "combustível do meu veículo" (o defeito que o glossário evita) e nada extra vai ao prompt', async () => {
  const dir = await capitulo(null);
  const chamadas = [];
  const doc = await translateChapter(path.join(dir, 'ocr.json'), path.join(dir, 'saida'), { engine: 'local', translateFn: roteiro(chamadas), log: quieto });
  assert.match(doc.units.find((u) => u.id === 'p014-b1').translation, /combustível/);
  assert.ok(chamadas.filter((c) => !c.lote).every((c) => c.ex?.termos?.length === 0 || c.ex?.termos === undefined), 'sem glossário: nenhum termo no prompt');
});

test('capítulo real: segunda execução usa o cache e preserva o modo de cada fala', async () => {
  const dir = await capitulo({ MANA: 'mana' });
  const chamadas = [];
  const a = await translateChapter(path.join(dir, 'ocr.json'), path.join(dir, 'saida'), { engine: 'local', translateFn: roteiro(chamadas), log: quieto });
  const antes = chamadas.length;
  const b = await translateChapter(path.join(dir, 'ocr.json'), path.join(dir, 'saida'), { engine: 'local', translateFn: roteiro(chamadas), log: quieto });
  assert.equal(chamadas.length, antes, 'nenhuma chamada nova ao modelo');
  assert.deepEqual(b.units.map((u) => [u.id, u.mode, u.translation]), a.units.map((u) => [u.id, u.mode, u.translation]));
  assert.ok(b.stats.cached >= 1);
});
