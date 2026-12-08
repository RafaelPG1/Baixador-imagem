import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IDIOMAS, fracaoNaEscrita, juntarCaracteres, temLetras } from '../idioma.js';

// Leitor de japonês, coreano e espanhol: Tesseract com os dados "best" do idioma (pacotes @tesseract.js-data/jpn, jpn_vert, kor e spa, instalados
// com o resto do projeto; nada global). Sem o pacote, o erro diz qual instalar: nunca troca de idioma em silêncio.
// Os limiares abaixo NÃO foram calibrados com páginas reais (veja o LEIA-ME): na dúvida a fala vai para "revisar".
const require = createRequire(import.meta.url);
export const LIMIARES = { okMedia: 80, okMinima: 55, duvida: 60, ruido: 70 };

// Tesseract → palavras { text, conf } na ordem de leitura. Só descarta o que não é letra nem pontuação de fala.
export function lerPalavras(tsv) {
  const out = [];
  for (const row of String(tsv ?? '').split('\n')) {
    const c = row.replace(/\r$/, '').split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const text = c.slice(11).join('\t').trim(), conf = Number(c[10]);
    if (!text || conf < 0) continue;
    if (/\p{L}/u.test(text) || /^[.?!…！？。、ー〜~]+$/u.test(text)) out.push({ text, conf });
  }
  return out;
}

// Palavras → { text, status, confidence, doubtful }. "ok" só com confiança alta; qualquer dúvida vira "revisar"; sem texto da escrita certa, "vazio".
// `vertical`: texto vertical (várias colunas, ordem difícil) nunca fica "ok": na medição, uma leitura com 15% de acerto veio com confiança 92.
export function resultadoCjk(words, lang, { vertical = false } = {}) {
  const text = juntarCaracteres(words.map((w) => w.text).join(' '), lang);
  const letras = (text.match(/\p{L}/gu) ?? []).length;
  const com = words.filter((w) => /\p{L}/u.test(w.text)), base = com.length ? com : words;                     // a média só olha as letras: "!" vem com confiança baixa
  const media = base.length ? Math.round(base.reduce((s, w) => s + w.conf * Math.max(1, w.text.length), 0) / base.reduce((s, w) => s + Math.max(1, w.text.length), 0)) : 0;
  const escrita = fracaoNaEscrita(text, lang);
  const vazio = (motivoVazio) => ({ text: '', status: 'vazio', confidence: 0, doubtful: [], raw: text, motivoVazio });
  if (!temLetras(text, lang) && !/^[.?!…！？。、ー〜~]+$/u.test(text)) return vazio(words.length ? 'sem-letras-do-idioma' : 'nada-lido');
  if (letras <= 1 && media < LIMIARES.ruido) return vazio('letra-unica-sem-confianca'); // "一", "|": contorno e arte lidos como letra
  if (letras && escrita < 0.5) return vazio('escrita-de-outro-idioma');                  // lixo em outra escrita (inglês lido numa página de coreano)
  const duvidosas = words.filter((w) => w.conf < LIMIARES.duvida && /\p{L}/u.test(w.text)).map((w) => w.text);
  const minima = Math.min(...words.filter((w) => /\p{L}/u.test(w.text)).map((w) => w.conf), 100);   // pontuação ("!") costuma vir com confiança baixa e não conta
  const ok = !vertical && media >= LIMIARES.okMedia && minima >= LIMIARES.okMinima && (escrita >= 0.8 || !letras);
  return { text, status: ok ? 'ok' : 'revisar', confidence: media, doubtful: duvidosas, raw: text };
}

function pacote(nome) {
  try { return dirname(require.resolve(`@tesseract.js-data/${nome}`)); }                // mesmo jeito que o leitor de inglês acha o eng
  catch { return null; }
}

// O japonês vertical (jpn_vert) não tem pacote npm: quem quiser coloca jpn_vert.traineddata (do repositório tessdata_best) em tradutor/dados-ocr/.
const DADOS_LOCAIS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dados-ocr');
const temVertical = () => existsSync(join(DADOS_LOCAIS, 'jpn_vert.traineddata'));

async function criarWorker(codigo, pacoteNome) {
  if (codigo === 'jpn_vert') {
    const { createWorker } = require('tesseract.js');
    const corePath = dirname(require.resolve('tesseract.js-core/package.json'));
    const w = await createWorker('jpn_vert', 1, { langPath: DADOS_LOCAIS, gzip: false, corePath, cacheMethod: 'none', errorHandler: () => {} });
    await w.setParameters({ user_defined_dpi: '300' });
    return w;
  }
  const dir = pacote(pacoteNome);
  if (!dir) throw Object.assign(new Error(`O OCR de ${{ kor: 'coreano', spa: 'espanhol' }[codigo] ?? 'japonês'} não está instalado. Na pasta do tradutor rode: npm install @tesseract.js-data/${pacoteNome}`), { abortar: true });
  const { createWorker } = require('tesseract.js');
  const corePath = dirname(require.resolve('tesseract.js-core/package.json'));
  const worker = await createWorker(codigo, 1, { langPath: join(dir, '4.0.0_best_int'), corePath, cacheMethod: 'none', errorHandler: () => {} });
  await worker.setParameters({ user_defined_dpi: '300' });
  return worker;
}

// `read(png, psm, { vertical })`: mesma assinatura do leitor de inglês. Japonês vertical usa o modelo jpn_vert (psm 5) quando existe em dados-ocr/;
// sem ele lê com o jpn comum (pior). Coreano é lido na horizontal (manhwa).
export function createCjkReader(lang) {
  const workers = {};
  const worker = async (chave, codigo, pacoteNome) => (workers[chave] ??= await criarWorker(codigo, pacoteNome));
  return {
    idioma: lang,
    async read(png, psm = '6', { vertical = false } = {}) {
      let w, modo = psm;
      if (lang === 'ko') w = await worker('kor', 'kor', 'kor');
      else if (lang === 'es') w = await worker('spa', 'spa', 'spa');   // espanhol: letras latinas com acento; mesmo leitor, outro modelo
      else if (vertical && temVertical()) { w = await worker('jpn_vert', 'jpn_vert', 'jpn_vert'); modo = '5'; }
      else w = await worker('jpn', 'jpn', 'jpn');                   // sem jpn_vert o vertical sai pior (medido: jpn com bloco vertical, psm 5, não leu nada)
      await w.setParameters({ tessedit_pageseg_mode: modo });
      const { data } = await w.recognize(png, {}, { tsv: true });
      const r = resultadoCjk(lerPalavras(data.tsv ?? ''), lang, { vertical });
      r.bruto = String(data.text ?? '').replace(/\s+/g, ' ').trim();
      return r;
    },
    async close() {
      await Promise.all(Object.values(workers).map((w) => w.terminate().catch(() => {})));
      for (const k of Object.keys(workers)) delete workers[k];
    },
  };
}
export { IDIOMAS };
