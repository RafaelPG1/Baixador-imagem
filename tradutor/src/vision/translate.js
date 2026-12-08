import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { progresso } from '../progresso.js';
import { writeFileDurable } from '../duravel.js';
import { TranslationError } from '../errors.js';
import { getEngines, translate as translateWith, getDefaultEngine } from '../translator.js';
import { RETRY_LEVELS } from '../services/local.js';
import { degenerate, squeezeRuns } from '../repeticao.js';
import { PADRAO, direitaParaEsquerda, normalizar, temLetras } from '../idioma.js';
import { filtrarPorAncora, lerAnteriores } from './ancoras.js';

const BATCH = 8; // falas por lote
const CONTEXT = 3; // falas anteriores mostradas como contexto
const MAX_CHARS = 1500; // teto de texto novo por lote (cabe no num_ctx 4096 do modelo local)
const ROW = 80; // px: balões na mesma faixa vertical leem-se da esquerda para a direita
// Modos de tradução. "normal" é o comportamento de sempre (lotes de BATCH, CONTEXT falas de contexto, nada reaproveitado). "velocidade" gasta menos:
// cada fala de contexto é traduzida de novo só para validar a resposta (tokens gerados à toa), então menos contexto e lotes maiores geram menos texto por
// fala nova; e fala repetida no capítulo (onomatopeia, "...", "NO!") vai uma vez só ao modelo. Não muda o prompt, o modelo nem as tentativas/recuperação.
export const PERFIS = {
  normal: { size: BATCH, context: CONTEXT, dedupe: false },
  velocidade: { size: 10, context: 1, dedupe: true },
};
export const MODO_PADRAO = 'normal';
export const modoDe = (v) => (typeof v === 'string' && Object.hasOwn(PERFIS, v.trim().toLowerCase()) ? v.trim().toLowerCase() : MODO_PADRAO);

// Falas com o mesmo texto (espaços ignorados): só a primeira vai ao modelo. `copia`: id da repetida → id da primeira.
export function unicas(units) {
  const vistas = new Map();
  const copia = new Map();
  const reps = [];
  for (const u of units) {
    const k = String(u.source).replace(/\s+/g, ' ').trim();
    if (vistas.has(k)) copia.set(u.id, vistas.get(k));
    else { vistas.set(k, u.id); reps.push(u); }
  }
  return { reps, copia };
}

const CACHE_VERSION = 2; // mude ao trocar o formato do prompt: invalida o cache (2: repetições longas da origem são reduzidas antes de ir ao modelo)
// Só estes erros justificam tentar de outro jeito (fala por fala, amostragem alternativa). Resposta ruim, repetição e resposta
// cortada são problemas DESTE texto; Ollama fora do ar, modelo ausente, limite ou timeout aborta a execução (o cache permite retomar).
const RECOVERABLE = new Set(['BAD_BATCH', 'EMPTY_RESPONSE', 'REPETITION', 'TRUNCATED']);


// Falas a traduzir, na ordem de leitura (páginas em ordem; dentro da página, de cima para baixo e da esquerda para a direita).
// Texto de correcoes.json vence o da 4a; correção vazia descarta a fala. Região "vazia" não entra.
// Idioma original: ocr.idioma (ausente = inglês). Mangá japonês lê-se da direita para a esquerda: na mesma faixa vertical a fala mais à direita vem primeiro.
export function collectUnits(ocr, fixes = {}) {
  const out = [];
  const rtl = direitaParaEsquerda(normalizar(ocr.idioma));
  for (const page of ocr.pages) {
    const units = page.units
      .map((u) => ({ ...u, source: (fixes[u.id] ?? u.text ?? '').trim() }))
      .filter((u) => u.source && (u.status !== 'vazio' || u.id in fixes));
    units.sort((a, b) => Math.round(a.bbox[1] / ROW) - Math.round(b.bbox[1] / ROW) || (rtl ? b.bbox[0] - a.bbox[0] : a.bbox[0] - b.bbox[0]));
    out.push(...units);
  }
  return out;
}

// Lotes de até BATCH falas (e MAX_CHARS caracteres), cada um com as CONTEXT falas anteriores.
// Só falas com letras vão ao motor; "139", "?!" e "..." são copiadas como estão.
export function makeBatches(units, { size = BATCH, context = CONTEXT, maxChars = MAX_CHARS, lang = PADRAO } = {}) {
  const todo = units.filter((u) => temLetras(u.source, lang));
  const batches = [];
  for (let i = 0; i < todo.length; ) {
    let n = 0;
    let chars = 0;
    while (i + n < todo.length && n < size && (n === 0 || chars + todo[i + n].source.length <= maxChars)) chars += todo[i + n++].source.length;
    batches.push({ context: todo.slice(Math.max(0, i - context), i), units: todo.slice(i, i + n) });
    i += n;
  }
  return batches;
}

// Uma fala por linha, numerada: "[1] TEXTO". As de contexto vêm primeiro e também voltam traduzidas (validam a resposta inteira).
export const buildBatchText = ({ context, units }) =>
  [...context, ...units].map((u, i) => `[${i + 1}] ${squeezeRuns(u.source.replace(/\s*\n\s*/g, ' '))}`).join('\n');

// Lê a resposta e exige exatamente os números 1..n, cada um uma vez, todos com texto. Senão lança BAD_BATCH.
export function parseBatch(output, n) {
  const found = new Map();
  let last = null;
  for (const line of output.split('\n')) {
    const m = line.match(/^\s*\[(\d+)\]\s*(.*)$/);
    if (m) {
      last = Number(m[1]);
      if (found.has(last)) throw new TranslationError('BAD_BATCH', `A fala [${last}] veio duplicada na resposta.`, 502);
      found.set(last, m[2].trim());
    } else if (last && line.trim()) found.set(last, `${found.get(last)} ${line.trim()}`.trim()); // frase quebrada em duas linhas
  }
  const missing = Array.from({ length: n }, (_, i) => i + 1).filter((k) => !found.get(k));
  const extra = [...found.keys()].filter((k) => k < 1 || k > n);
  if (missing.length || extra.length) {
    throw new TranslationError('BAD_BATCH', `Resposta incompleta ou com números errados (faltam: ${missing.join(', ') || 'nenhum'}; sobram: ${extra.join(', ') || 'nenhum'}).`, 502);
  }
  return Array.from({ length: n }, (_, i) => found.get(i + 1));
}

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 24);
// O idioma só entra na chave quando não é inglês: o cache das traduções em inglês já feitas continua valendo.
export const batchKey = (batch, provider, glossary, lang = PADRAO) => hash(JSON.stringify([CACHE_VERSION, provider, buildBatchText(batch), batch.context.length, glossary, ...(lang === PADRAO ? [] : [lang])]));

// Cache de lote: a chave só depende do TEXTO do lote, então o mesmo lote pode voltar com outros ids de fala (capítulo refeito depois de uma queda,
// com balões a mais ou a menos). O resultado em cache vale por POSIÇÃO e só se as falas guardadas são exatamente as de agora; os ids são sempre
// os atuais. Cache sem as falas guardadas (formato antigo), com tamanho diferente ou com texto diferente não vale: o lote é traduzido de novo.
const igual = (a, b) => String(a).replace(/\s+/g, ' ').trim() === String(b).replace(/\s+/g, ' ').trim();
export function cacheValido(entry, batch) {
  return Boolean(entry) && Array.isArray(entry.results) && Array.isArray(entry.fontes)
    && entry.results.length === batch.units.length && entry.fontes.length === batch.units.length
    && entry.fontes.every((f, i) => igual(f, batch.units[i].source))
    && entry.results.every((r) => r && (r.translation || r.error));
}
export const comIdsAtuais = (entry, batch) => ({ ...entry, results: batch.units.map((u, i) => ({ ...entry.results[i], id: u.id })) });

const snip = (s, n = 70) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const friendly = (e) => (e.code === 'REPETITION' ? 'o modelo entrou em repetição e não saiu dela nas tentativas' : e.code === 'TRUNCATED' ? 'a resposta do Ollama veio cortada nas tentativas' : e.message);

// Frases de um texto (para o último recurso de uma fala que não sai inteira).
export function splitSentences(text) {
  const raw = String(text).split(/(?<=[.!?…])\s+/).map((x) => x.trim()).filter(Boolean);
  const out = [];
  for (const piece of raw) (out.length && (piece.length < 12 || out[out.length - 1].length < 12) ? (out[out.length - 1] += ` ${piece}`) : out.push(piece));
  return out;
}

// Uma fala sozinha, com tentativas. Falha recuperável (repetição, resposta cortada, vazia ou defeituosa) tenta de novo com
// amostragem alternativa; se ainda falhar e a fala tiver mais de uma frase, traduz frase por frase. Nunca devolve resposta
// incompleta: ou vem a tradução inteira, ou lança o último erro.
export async function translateOne(source, engine, translateFn, { log, label = '', split = true } = {}) {
  const levels = engine === 'local' ? RETRY_LEVELS : 1; // só o motor local muda de amostragem
  let last;
  for (let retry = 0; retry < levels; retry++) {
    try {
      const t = (await translateFn(squeezeRuns(source), engine, { retry })).translation.trim();
      if (!t) throw new TranslationError('EMPTY_RESPONSE', 'O modelo não devolveu tradução.', 502);
      if (degenerate(source, t)) throw new TranslationError('REPETITION', 'A tradução saiu repetitiva.', 502);
      if (retry) log?.(`  ${label}recuperada na tentativa ${retry + 1}/${levels} (amostragem alternativa)`);
      return t;
    } catch (e) {
      if (!RECOVERABLE.has(e.code)) throw e;
      last = e;
      log?.(`  ${label}tentativa ${retry + 1}/${levels} falhou: ${e.message}${e.partial ? ` | fim da resposta: «${e.partial.slice(-60).replace(/\s+/g, ' ')}»` : ''}`);
    }
  }
  const parts = split ? splitSentences(source) : [];
  if (parts.length > 1) {
    try {
      const out = [];
      for (const [i, part] of parts.entries()) out.push(await translateOne(part, engine, translateFn, { log, label: `${label}frase ${i + 1}/${parts.length} `, split: false }));
      log?.(`  ${label}recuperada traduzindo frase por frase`);
      return out.join(' ');
    } catch (e) {
      if (!RECOVERABLE.has(e.code)) throw e;
      last = e;
    }
  }
  throw last;
}

// Traduz um lote. Primeiro tudo junto; se a resposta não passar na validação (ou o modelo repetir/cortar), cada fala vai sozinha
// (modo "individual", com tentativas). Uma fala que ainda falhar fica com status "erro" e sem tradução, nunca com a tradução de
// outra nem com uma tradução pela metade. O capítulo segue: só erro de infraestrutura (Ollama fora do ar...) aborta.
export async function translateBatch(batch, engine, translateFn, log) {
  try {
    const items = [...batch.context, ...batch.units];
    const all = parseBatch((await translateFn(buildBatchText(batch), engine)).translation, items.length);
    items.forEach((u, i) => {
      if (degenerate(u.source, all[i])) throw new TranslationError('REPETITION', `A fala [${i + 1}] saiu repetitiva na resposta do lote.`, 502);
    });
    return { mode: 'lote', results: batch.units.map((u, i) => ({ id: u.id, translation: all[batch.context.length + i] })) };
  } catch (err) {
    if (!RECOVERABLE.has(err.code)) throw err;
    log?.(`lote: ${err.message}${err.partial ? ` | fim da resposta: «${err.partial.slice(-60).replace(/\s+/g, ' ')}»` : ''} → traduzindo as ${batch.units.length} falas uma a uma`);
    const results = [];
    for (const u of batch.units) {
      try {
        results.push({ id: u.id, translation: await translateOne(u.source, engine, translateFn, { log, label: `fala ${u.id} «${snip(u.source, 50)}» ` }) });
      } catch (e) {
        if (!RECOVERABLE.has(e.code)) throw e;
        log?.(`  fala ${u.id} «${snip(u.source, 50)}» ficou SEM tradução: ${friendly(e)}`);
        results.push({ id: u.id, error: friendly(e) });
      }
    }
    return { mode: 'individual', reason: err.message, results };
  }
}

// Termos do glossário (glossario.json: { "TERMO": "tradução" }) que a fala tem e a tradução não usou → marcar para revisão.
export function glossaryMisses(source, translation, glossary, lang = PADRAO) {
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // inglês: palavra inteira (como sempre). Japonês/coreano não têm espaço entre palavras: o termo vale se aparece no texto.
  const tem = (term) => (lang === PADRAO || /^[\x00-\x7F]+$/.test(term) ? new RegExp(`\\b${esc(term)}\\b`, 'i').test(source) : source.includes(term));
  return Object.entries(glossary).filter(([term, pt]) => tem(term) && !translation.toLowerCase().includes(pt.toLowerCase())).map(([t]) => t);
}

// Edições feitas à mão (edicoes.json: { "id da fala": "texto" }) valem sobre qualquer tradução, inclusive ao refazer o capítulo.
export function applyEdits(units, edits) {
  return units.map((u) => {
    const t = typeof edits?.[u.id] === 'string' ? edits[u.id].trim() : '';
    return t ? { ...u, translation: t, status: 'ok', error: undefined, glossary: [], editada: true } : u;
  });
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw new Error(`Não consegui ler ${file}: ${err.message}`);
  }
}

export async function translateChapter(ocrFile, outDir, { engine, translateFn = (t, e, o) => translateWith(t, e, getEngines(), o), log = console.log, size, context, mode = process.env.TRANSLATION_MODE } = {}) {
  const ocr = await readJson(ocrFile, null);
  if (!ocr) throw new Error(`Não achei ${ocrFile}. Rode "npm run ocr" antes.`);
  const base = path.dirname(ocrFile);
  const anteriores = await readJson(path.join(base, 'anteriores.json'), {}); // onde cada fala estava no resultado publicado anterior (processar-capitulo.js)
  const atuais = new Map(ocr.pages.flatMap((p) => p.units).map((u) => [u.id, { file: u.file, bbox: u.bbox }]));
  const fixesAll = await readJson(path.join(base, 'correcoes.json'), {});
  const glossary = await readJson(path.join(base, 'glossario.json'), {});
  const editsAll = await readJson(path.join(base, 'edicoes.json'), {});
  const fx = filtrarPorAncora(fixesAll, atuais, anteriores), ed = filtrarPorAncora(editsAll, atuais, anteriores);
  const fixes = fx.validos, edits = ed.validos;
  const avisos = [...fx.ignorados.map((x) => ({ tipo: 'correcao-ignorada', ...x })), ...ed.ignorados.map((x) => ({ tipo: 'edicao-ignorada', ...x }))];
  for (const a of avisos) log(`AVISO: ${a.tipo === 'edicao-ignorada' ? 'edição' : 'correção de OCR'} da fala ${a.id} ignorada: ${a.motivo}.`);
  engine ??= getDefaultEngine();
  const provider = getEngines()[engine]?.name ?? engine;
  const lang = normalizar(ocr.idioma);
  const units = collectUnits(ocr, fixes);
  const perfil = PERFIS[modoDe(mode)];
  const { reps, copia } = perfil.dedupe ? unicas(units) : { reps: units, copia: new Map() };
  const batches = makeBatches(reps, { size: size ?? perfil.size, context: context ?? perfil.context, lang });
  const traduzir = lang === PADRAO ? translateFn : (t, e, o = {}) => translateFn(t, e, { ...o, source: lang }); // o motor sabe de que idioma traduz
  await mkdir(path.join(outDir, 'cache'), { recursive: true });

  const done = new Map(); // id → { translation | error, mode, batch }
  const stats = { units: units.length, batches: batches.length, cached: 0, translated: 0, individual: 0, errors: 0, ...(copia.size ? { repetidas: copia.size } : {}) };
  const t0 = Date.now();
  for (const [i, batch] of batches.entries()) {
    const file = path.join(outDir, 'cache', `${batchKey(batch, provider, glossary, lang)}.json`);
    let entry = await readJson(file, null).catch(() => null); // cache de lote ilegível (queda de energia no meio da gravação): traduz o lote de novo
    if (entry && !cacheValido(entry, batch)) { stats.cacheInvalido = (stats.cacheInvalido ?? 0) + 1; entry = null; log(`lote ${i + 1}/${batches.length}: cache antigo ou de outras falas não foi usado; traduzindo de novo`); }
    if (entry) { stats.cached++; entry = comIdsAtuais(entry, batch); }
    else {
      entry = await translateBatch(batch, engine, traduzir, log);
      if (entry.results.every((r) => !r.error)) await writeFileDurable(file, JSON.stringify({ ...entry, fontes: batch.units.map((u) => u.source) }, null, 2)); // lote com erro não é guardado: roda de novo
      stats.translated++;
      log(`lote ${i + 1}/${batches.length}: ${batch.units.length} falas (${entry.mode}) — ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
    if (entry.mode === 'individual') stats.individual++;
    progresso({ etapa: 'etapa4b', feitas: i + 1, total: batches.length });
    for (const r of entry.results) done.set(r.id, { ...r, mode: entry.mode, batch: i + 1 });
  }

  for (const [dup, rep] of copia) if (done.has(rep)) done.set(dup, done.get(rep)); // fala repetida: a mesma tradução da primeira (e o mesmo status)
  const out = applyEdits(units.map((u) => {
    const r = done.get(u.id);
    const base = { id: u.id, page: u.page, file: u.file, balloonId: u.balloonId, textIds: u.textIds, bbox: u.bbox, source: u.source };
    if (!r) return { ...base, translation: u.source, status: 'copiado', mode: null, batch: null }; // só números/pontuação
    if (r.error) { stats.errors++; return { ...base, translation: null, status: 'erro', error: r.error, mode: r.mode, batch: r.batch }; }
    const misses = glossaryMisses(u.source, r.translation, glossary, lang);
    return { ...base, translation: r.translation, status: misses.length || r.mode === 'individual' ? 'revisar' : 'ok', glossary: misses, mode: r.mode, batch: r.batch };
  }), edits);
  const doc = { generatedAt: new Date().toISOString(), engine, provider, ...(lang !== PADRAO ? { idioma: lang } : {}), ...(avisos.length ? { avisos } : {}), source: path.relative(outDir, ocrFile).split(path.sep).join('/'), stats, units: out };
  await writeFile(path.join(outDir, 'traducao.json'), JSON.stringify(doc, null, 2));
  if (copia.size) log(`modo velocidade: ${copia.size} fala(s) repetida(s) traduzida(s) uma vez só`);
  log(`${out.length} falas em ${batches.length} lotes (${stats.cached} do cache, ${stats.translated} traduzidos, ${stats.individual} caíram para tradução individual, ${stats.errors} com erro) → ${path.join(outDir, 'traducao.json')}`);
  return doc;
}
