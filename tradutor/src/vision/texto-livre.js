// Texto sem balão (classe text_free do modelo): o que da leitura vira fala. Sem balão como prova, só passa frase legível; na dúvida fica
// de fora (o original continua intacto na imagem e o descarte é registrado). Efeito sonoro e letreiro de uma palavra ficam de fora.
import { isWord, wordFreq } from '../ocr/lexicon.js';
import { FREQ_CURTA_COMUM } from './leitura-suspeita.js';

export const CONFIANCA_MIN_LIVRE = 70;
// shortcut: anúncios de scan e créditos reconhecidos por frases em inglês; um anúncio novo com outro texto passa (e recebe só tradução sobreposta)
export const ANUNCIO = /scans?\b|hiring|read (this series|the latest|only|on our)|only at|support (us|our)|web ?site|our links|discord|patreon|\.(com|io|org|net|gg)\b|authorized|publishing|translator|editor:|original (novel|story)|story by|art by|brought to you/i;

// null = é fala; senão o motivo da recusa
export function recusaDeTextoLivre(texto, confianca = 0) {
  if (ANUNCIO.test(texto)) return 'anuncio-ou-creditos';
  if (confianca < CONFIANCA_MIN_LIVRE) return 'confianca-baixa';
  const palavras = String(texto).split(/[\s~,:…-]+|\.{2,}/).filter((t) => !/\d/.test(t)).map((t) => t.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '')).filter((t) => t.length >= 2);
  // palavra curta e rara não conta: o léxico aceita "po", "sen", "th" (letreiro e ruído viravam frase)
  const reais = palavras.map((w) => w.toLowerCase().replace(/’/g, "'")).filter((w) => isWord(w) && (w.length > 3 || wordFreq(w) >= FREQ_CURTA_COMUM));
  if (new Set(reais).size < 2 || reais.length < 0.8 * palavras.length) return 'sem-frase-legivel';
  return null;
}
