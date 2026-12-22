// Implementação 3: correções de leitura com evidência e nomes próprios da obra. Funções puras, só inglês.
import { isWord, wordFreq } from '../ocr/lexicon.js';

export const FREQ_ALVO_CORRECAO = 500; // a palavra corrigida precisa ser de uso real, não qualquer entrada do léxico
export const FALAS_PARA_NOME = 2;      // um nome lido em menos falas que isto continua desconhecido (pode ser lixo)
export const CONFIANCA_DO_NOME = 85;   // ao menos uma das falas com o nome foi lida com firmeza

// O Tesseract lê o "U" desta fonte como "LI" ("OLIR" = OUR, "WOLILD'VE" = WOULD'VE, "LINTIL" = UNTIL) e o "I" de "I'M" como "T" ("T'M").
// Só corrige palavra que NÃO existe, e só quando há UMA candidata comum: nome próprio e palavra que existe ficam como lidos.
export function corrigirLeitura(texto) {
  const correcoes = [];
  const novo = String(texto ?? '').replace(/[A-Za-z]+(?:['’][A-Za-z]+)*/g, (w) => {
    const c = contracao(w) ?? semLI(w);
    if (!c) return w;
    correcoes.push({ de: w, para: c });
    return c;
  });
  return { texto: novo, correcoes };
}

// "T'M" / "T'LL" / "T'VE" / "T'D": nenhuma é palavra inglesa; só o "I" lido como "T" as produz.
const contracao = (w) => (/^T(['’])(M|LL|VE|D)$/.test(w) ? `I${w.slice(1)}` : null);

function semLI(w) {
  if (!/li/i.test(w) || isWord(w.replace(/’/g, "'"))) return null;
  const posicoes = [...w.matchAll(/li/gi)].map((m) => m.index);
  const troca = (s, i) => s.slice(0, i) + (s[i] === s[i].toUpperCase() ? 'U' : 'u') + s.slice(i + 2);
  const candidatas = new Set(posicoes.map((i) => troca(w, i)));
  if (posicoes.length > 1) candidatas.add([...posicoes].reverse().reduce(troca, w));
  const boas = [...candidatas].filter((c) => wordFreq(c.replace(/’/g, "'")) >= FREQ_ALVO_CORRECAO);
  return boas.length === 1 ? boas[0] : null;
}

const semPosse = (w) => w.toLowerCase().replace(/’/g, "'").replace(/'s$/, '');
const tokens = (t) => (String(t ?? '').match(/[A-Za-z]+(?:['’][A-Za-z]+)*/g) ?? []).map(semPosse);

// Nomes da obra: palavra desconhecida do léxico que aparece em 2+ falas do capítulo (ao menos uma lida com firmeza), ou chave do glossário.
export function nomesDaObra(unidades, glossario = null) {
  const vistos = new Map();
  for (const u of unidades ?? []) {
    if (u.status === 'vazio') continue;
    for (const w of new Set(tokens(u.text))) {
      if (w.length < 3 || w.length > 14 || isWord(w)) continue;
      const v = vistos.get(w) ?? { n: 0, firme: false };
      v.n++; v.firme ||= (u.confidence ?? 0) >= CONFIANCA_DO_NOME;
      vistos.set(w, v);
    }
  }
  const nomes = new Set([...vistos].filter(([, v]) => v.n >= FALAS_PARA_NOME && v.firme).map(([w]) => w));
  for (const k of Object.keys(glossario ?? {})) if (!/^__.+__$/.test(k)) for (const w of tokens(k)) if (w.length >= 3) nomes.add(w);
  return nomes;
}

// Grito esticado ou risada ("STOOOOOOOP", "HAHAHAHA"): é fala mesmo não estando no léxico.
export function eGritoOuRisada(w) {
  if (/^(ha|he|hi|ho|hah|heh){2,}h?$/i.test(w)) return true;
  if (!/(.)\1\1/i.test(w)) return false;
  const curta = w.replace(/(.)\1{2,}/gi, '$1');
  return curta.length >= 3 && wordFreq(curta) >= FREQ_ALVO_CORRECAO;
}
