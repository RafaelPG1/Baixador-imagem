import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fixWord, isWord } from './lexicon.js';

const require = createRequire(import.meta.url);
const letters = (s) => s.replace(/[^A-Za-z]/g, '');

// Worker próprio, reaproveitado por todas as regiões da execução (subir um por região custaria ~0,3 s cada).
// Dados e núcleo WebAssembly vêm de node_modules, dentro do projeto.
async function loadWorker() {
  const { createWorker } = require('tesseract.js');
  const langPath = join(dirname(require.resolve('@tesseract.js-data/eng')), '4.0.0_best_int');
  const corePath = dirname(require.resolve('tesseract.js-core/package.json'));
  const worker = await createWorker('eng', 1, { langPath, corePath, cacheMethod: 'none', errorHandler: () => {} });
  await worker.setParameters({ tessedit_pageseg_mode: '6', user_defined_dpi: '300' }); // bloco único de texto
  return worker;
}

// TSV → palavras { text, conf } na ordem de leitura, sem os fragmentos de contorno e arte que o Tesseract lê como "texto".
export function readWords(tsv) {
  const words = [];
  for (const row of tsv.split('\n')) {
    const c = row.replace(/\r$/, '').split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const text = c.slice(11).join('\t').trim();
    const conf = Number(c[10]);
    if (!text) continue;
    const n = text.replace(/[^A-Za-z0-9|]/g, '').length;
    const keep = /^[.?!…]+$/.test(text) || n >= 2 || (/^[IAa|][,.;:!?]*$/.test(text) && conf >= 50);
    if (keep) words.push({ text, conf, box: [Number(c[6]), Number(c[7]), Number(c[8]), Number(c[9])] }); // caixa na imagem lida (px)
  }
  return words;
}

// Tem texto de verdade? Fragmentos de contorno e arte viram palavrinhas soltas ("ye", "BN", "LLLINTI"). Texto real
// tem uma palavra de 3+ letras que existe em inglês e a maioria das palavras de 2+ letras existe.
export function hasText(words) {
  const ws = words.map((w) => letters(w.text)).filter((w) => w.length >= 2);
  const good = ws.filter(isWord);
  return (good.some((w) => w.length >= 3) && good.length >= ws.length / 2) || falaCurta(words);
}

// Fala curta de verdade ("NO!", "OK?", "OH NO!", "IT IS ME", "UH...", "NOOOO!"): nenhuma palavra de 3+ letras, então a regra acima a tomava por
// ruído e a fala sumia da tradução. Aqui vale quando TODAS as palavras de 2+ letras existem em inglês (ou são grito esticado: vogal repetida),
// a confiança média é alta (80+) e há mais de uma palavra ou pontuação de fala. Fragmento de arte ("ye", "BN", "LLLINTI") tem palavra
// desconhecida, confiança baixa ou nenhuma pontuação, e continua sendo ruído.
const GRITO = /^[A-Z]{3,}$/i; // com vogal repetida 3+ vezes (KYAAAH, NOOOO, GYAAH)
const esticado = (w, grito) => GRITO.test(w) && (grito ? /([AEIOU])\1/i : /([AEIOU])\1{2,}/i).test(w); // com "!" basta a vogal dobrada (KYAAH!)
export const CONF_FALA_CURTA = 80;
// O léxico geral é tolerante (ele aceita "bn" e "pe" como palavras), então para palavras de 2 letras vale só esta lista curada de inglês de verdade.
const CURTAS = new Set('am an as at be by do go he hi if in is it me my no of oh ok on or so to uh um up us we ah eh hm ha er aw'.split(' '));
const palavraCurta = (w, grito) => (w.length === 2 ? CURTAS.has(w.toLowerCase()) : isWord(w) || esticado(w, grito));
export function falaCurta(words) {
  const toks = words.map((w) => ({ t: letters(w.text), conf: w.conf })).filter((w) => w.t.length >= 2);
  const todo = words.map((w) => w.text).join(' ');
  if (!toks.length || !toks.every((w) => palavraCurta(w.t, todo.includes('!')))) return false;
  const conf = toks.reduce((s, w) => s + w.conf, 0) / toks.length;
  const pontuacao = /[!?.…]/.test(todo);
  return conf >= CONF_FALA_CURTA && (toks.length >= 2 || pontuacao || toks.some((w) => esticado(w.t, false))); // grito esticado (3+ vogais) vale mesmo sem a pontuação
}

// Palavras → { text, status, confidence }. status: "ok" | "revisar" (palavra desconhecida ou incerta) | "vazio" (sem texto).
// `raw`: o que foi lido antes de qualquer filtro; em "vazio" o texto sai '' e antes ninguém sabia o que o Tesseract tinha lido nem por que foi recusado.
export function toResult(words) {
  const raw = words.map((w) => w.text).join(' ');
  if (!hasText(words)) return { text: '', status: 'vazio', confidence: 0, raw, motivoVazio: words.length ? 'sem-palavra-valida' : 'nada-lido' };
  const fixed = words.map((w) => ({ ...w, text: fixWord(w.text, w.conf) }));
  const palavras = fixed.map(({ text, conf, box }) => ({ text, conf, box })); // palavra a palavra, com a caixa: a Etapa 4a separa daí os blocos de texto do balão
  const text = fixed.map((w) => w.text).join(' ');
  const checked = fixed.filter((w) => letters(w.text).length >= 2);
  const shaky = checked.filter((w) => !isWord(letters(w.text)) || w.conf < 50 || /\d|\|/.test(w.text));
  const confidence = Math.round(fixed.reduce((s, w) => s + w.conf, 0) / fixed.length);
  return { text, status: shaky.length ? 'revisar' : 'ok', confidence, doubtful: shaky.map((w) => w.text), raw, palavras };
}

export function createMangaReader() {
  let worker;
  return {
    async read(png, psm = '6') {
      worker ??= await loadWorker();
      await worker.setParameters({ tessedit_pageseg_mode: psm });
      const { data } = await worker.recognize(png, {}, { tsv: true });
      const r = toResult(readWords(data.tsv ?? ''));
      r.bruto = String(data.text ?? '').replace(/\s+/g, ' ').trim(); // texto do Tesseract antes de descartar fragmentos de contorno (readWords)
      return r;
    },
    async close() {
      await worker?.terminate().catch(() => {});
      worker = undefined;
    },
  };
}
