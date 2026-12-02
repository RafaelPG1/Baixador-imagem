// Idioma original da obra. O padrão (e o fluxo principal) é o inglês; japonês e coreano são o suporte secundário.
// Tudo aqui é puro: sem imagem, sem rede. O que for específico de um idioma passa por este arquivo.
export const PADRAO = 'en';
export const IDIOMAS = {
  en: { nome: 'inglês', ingles: 'English', tesseract: 'eng', deepl: 'EN' },
  ja: { nome: 'japonês', ingles: 'Japanese', tesseract: 'jpn', deepl: 'JA' },
  ko: { nome: 'coreano', ingles: 'Korean', tesseract: 'kor', deepl: 'KO' },
  es: { nome: 'espanhol', ingles: 'Spanish', tesseract: 'spa', deepl: 'ES' },
};

export const normalizar = (v) => { const k = String(v ?? '').trim().toLowerCase(); return Object.hasOwn(IDIOMAS, k) ? k : PADRAO; };
export const valido = (v) => Object.hasOwn(IDIOMAS, String(v ?? '').trim().toLowerCase());

// Mangá japonês lê-se da direita para a esquerda; manhwa coreano e quadrinho ocidental, da esquerda para a direita.
export const direitaParaEsquerda = (lang) => lang === 'ja';

const HAN = /\p{Script=Han}/u, KANA = /[\p{Script=Hiragana}\p{Script=Katakana}ー]/u, HANGUL = /\p{Script=Hangul}/u, LATIN = /[A-Za-z]/;
const eCjk = (c) => HAN.test(c) || KANA.test(c) || HANGUL.test(c);

// A fala tem "letras" que valem tradução? Inglês: exatamente a regra de sempre (A-Z). Japonês/coreano: qualquer letra Unicode
// (kana, kanji, hangul, ou latinas misturadas); "139", "?!" e "..." continuam sendo copiados como estão.
export const temLetras = (s, lang = PADRAO) => (lang === PADRAO ? /[A-Za-z]/.test(s) : /\p{L}/u.test(s));

export function escritas(text) {
  const n = { han: 0, kana: 0, hangul: 0, latin: 0 };
  for (const c of String(text ?? '')) { if (HANGUL.test(c)) n.hangul++; else if (KANA.test(c)) n.kana++; else if (HAN.test(c)) n.han++; else if (LATIN.test(c)) n.latin++; }
  return n;
}

// Fração das letras do texto que estão na escrita esperada do idioma (0 a 1). Texto sem letras: 0.
export function fracaoNaEscrita(text, lang) {
  const n = escritas(text), total = n.han + n.kana + n.hangul + n.latin;
  if (!total) return 0;
  const certo = lang === 'ko' ? n.hangul + n.han : lang === 'ja' ? n.kana + n.han : n.latin;
  return certo / total;
}

// Palpite do idioma pelo texto lido: hangul → coreano; kana → japonês; só ideogramas → japonês (pode ser chinês: o app não traduz chinês);
// só letras latinas → inglês. Sem letras: null. É um palpite, nunca uma certeza.
export function adivinhar(text) {
  const n = escritas(text);
  if (n.hangul && n.hangul >= n.kana) return 'ko';
  if (n.kana) return 'ja';
  if (n.han) return 'ja';
  if (n.latin) return 'en';
  return null;
}

// O Tesseract põe espaço entre caracteres japoneses ("こ ん に ち は"). Em japonês não há espaço entre palavras: remove os que
// ficam entre dois caracteres da língua. Em coreano o espaço separa palavras de verdade: só limpa espaços duplicados.
export function juntarCaracteres(text, lang) {
  const t = String(text ?? '').replace(/[ \t]+/g, ' ').trim();
  if (lang !== 'ja') return t;
  const jp = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー、。！？…「」『』（）・〜～';
  // também o espaço antes de ! ou ? ASCII (o Tesseract lê "！" como " !")
  return t.replace(new RegExp(`(?<=[${jp}]) (?=[${jp}!?])`, 'gu'), '');
}

export const eCaractereCjk = eCjk;
