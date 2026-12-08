// Idioma original da obra. O padrão (e o fluxo principal) é o inglês; japonês e coreano são o suporte secundário.
// Tudo aqui é puro: sem imagem, sem rede. O que for específico de um idioma passa por este arquivo.
export const PADRAO = 'en';
export const IDIOMAS = {
  en: { nome: 'inglês', ingles: 'English', tesseract: 'eng', deepl: 'EN' },
  ja: { nome: 'japonês', ingles: 'Japanese', tesseract: 'jpn', deepl: 'JA' },
  ko: { nome: 'coreano', ingles: 'Korean', tesseract: 'kor', deepl: 'KO' },
  es: { nome: 'espanhol', ingles: 'Spanish', tesseract: 'spa', deepl: 'ES' },
};

// O idioma original chega de fora (app, linha de comando, arquivo) escrito de vários jeitos: "es", "es-MX", "ES_419", "Spanish", "espanhol".
// Antes só o código exato valia e QUALQUER outra coisa virava inglês em silêncio (o OCR lia espanhol como inglês). Agora o código com região e os
// nomes comuns valem; o que continuar desconhecido segue caindo no padrão, mas quem chama pode avisar (`reconhecer`).
const APELIDOS = { english: 'en', ingles: 'en', inglês: 'en', eng: 'en', japanese: 'ja', japones: 'ja', japonês: 'ja', jpn: 'ja', korean: 'ko', coreano: 'ko', kor: 'ko',
  spanish: 'es', espanhol: 'es', espanol: 'es', español: 'es', spa: 'es', castellano: 'es' };
const chave = (v) => {
  const k = String(v ?? '').trim().toLowerCase().replace(/_/g, '-'), base = k.split('-')[0];
  if (Object.hasOwn(IDIOMAS, k)) return k;
  if (Object.hasOwn(IDIOMAS, base)) return base;                       // es-MX, ja-JP, ko-KR
  return APELIDOS[k] ?? APELIDOS[base] ?? null;
};
export const normalizar = (v) => chave(v) ?? PADRAO;
export const valido = (v) => chave(v) !== null;
// { idioma, informado, conhecido }: "informado" = veio algum valor; "conhecido" = é um dos suportados. Informado e desconhecido = vale o padrão, com aviso.
export const reconhecer = (v) => { const informado = String(v ?? '').trim() !== ''; const c = chave(v); return { idioma: c ?? PADRAO, informado, conhecido: c !== null }; };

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
  if (n.latin) return palpiteLatino(text) ?? 'en';
  return null;
}

// Inglês ou espanhol? As duas são escritas latinas, então só as palavras e os acentos distinguem. Palavras que existem nas DUAS línguas ficam de fora
// ("no", "me", "a", "he"). Só decide com folga (3+ palavras de um lado e o dobro do outro); senão devolve null e quem chama fica com o inglês.
const SEM_ACENTO = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const PALAVRAS_ES = new Set('el la los las una que de es se lo le por con para mas como pero ya esta estoy estas eres soy aqui ahi porque todo nada muy bien vamos digas hacer tengo tienes donde cuando quien gracias hola senor usted nosotros ella ellos sin tambien siempre nunca ahora entonces'.split(' '));
const PALAVRAS_EN = new Set('the and you that was for are with his they this have from what who not but all can her were will your about there would when why how its im dont cant then than them she one out just like'.split(' '));
export function palpiteLatino(text) {
  const bruto = String(text ?? '');
  let es = (bruto.match(/[¿¡ñÑáéíóúÁÉÍÓÚ]/g) ?? []).length * 2, en = 0; // acento e pontuação invertida só existem no espanhol
  for (const w of SEM_ACENTO(bruto).toLowerCase().match(/[a-z]+/g) ?? []) { if (PALAVRAS_ES.has(w)) es++; if (PALAVRAS_EN.has(w)) en++; }
  if (es >= 3 && es >= 2 * (en + 1)) return 'es';
  if (en >= 3 && en >= 2 * (es + 1)) return 'en';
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
