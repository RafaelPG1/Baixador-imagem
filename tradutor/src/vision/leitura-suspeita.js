// Etapa 2: o texto lido pelo OCR é seguro para decidir apagar a imagem original? Funções puras sobre o texto (não olham pixels).
//
// O léxico sozinho não protege: ele é tolerante demais (no capítulo real "T'M" aparece 733 mil vezes e "PIT NIL VT LA" são todas
// "palavras"), então aqui entram sinais de leitura CORROMPIDA OU TRUNCADA que o léxico não vê:
//  - leitura-suja:        símbolo que não existe em fala (" / | ~ ...), aspas sem par, letra e dígito misturados, ou minúscula/caixa mista
//                         dentro de um texto em caixa alta (contorno e rabinho lidos como letra: `"AS ... al`, `oucHr`, `SHE/`);
//  - texto-sem-sentido:   duas ou mais palavras curtíssimas e raras seguidas ("PIT NIL VT LA");
//  - palavra-incompleta:  letra solta que não é A nem I ("HOW D YOU") ou, na borda do texto, começo cortado de uma palavra ("SNE");
//  - emenda-incerta:      só para fala costurada entre duas imagens: qualquer palavra desconhecida, rara ou contração impossível ("T'M").
// Tudo aqui só serve para NÃO apagar: quem recebe um sinal recusa a limpeza e a fala continua disponível para tradução e revisão.
import { ehInterjeicao, ehPrefixoDePalavra, isWord, wordFreq } from '../ocr/lexicon.js';

export const CONFIANCA_MIN_EMENDA = 60; // fala costurada exige mais que a confiança mínima comum (50): são dois recortes colados
export const FREQ_RARA = 20;           // palavra conhecida, mas com menos ocorrências que isto, não vale como evidência numa emenda
export const FREQ_CURTA_COMUM = 5000;  // palavra de até 3 letras abaixo disto é "curta e rara" (a lista inclui PIT, NIL, VT, LA)
export const MOTIVOS_DE_LEITURA = new Set(['leitura-suja', 'texto-sem-sentido', 'palavra-incompleta', 'emenda-incerta', 'texto-ilegivel', 'confianca-baixa']);

const SEM_NOMES = new Set();
const PRIORIDADE = ['leitura-suja', 'texto-sem-sentido', 'palavra-incompleta', 'emenda-incerta'];
const nucleo = (tok) => tok.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ''); // tira pontuação das pontas; o apóstrofo interno (I'M) fica

// Contração com 'm só existe depois de I ("T'M" é um "I'M" mal lido).
const contracaoImpossivel = (w) => /^.+'m$/i.test(w) && w.toLowerCase() !== "i'm";

// texto: fala lida. { costurada }: a fala atravessa uma emenda entre páginas. Devolve [{ codigo, detalhe }], do mais grave ao menos.
export function analisarLeitura(texto, { costurada = false, nomes = SEM_NOMES, estrita = false } = {}) {
  const t = String(texto ?? '').replace(/[’‘´`]/g, "'");
  const sinais = [];
  const add = (codigo, detalhe) => { if (!sinais.some((s) => s.codigo === codigo && s.detalhe === detalhe)) sinais.push({ codigo, detalhe }); };

  // uma aspa só, no começo ou no fim: a citação continua no balão vizinho (convenção do quadrinho), não é lixo
  const aspas = (t.match(/"/g) ?? []).length, aparado = t.trim();
  if (aspas % 2 === 1 && !(!estrita && aspas === 1 && (aparado.startsWith('"') || aparado.endsWith('"')))) add('leitura-suja', 'aspas sem par');
  const simbolo = t.match(/[\\/|~_^<>{}[\]=*#@]/);
  if (simbolo) add('leitura-suja', `símbolo "${simbolo[0]}"`);

  const tokens = t.split(/\s+/).map(nucleo).filter(Boolean);
  const letras = t.match(/\p{L}/gu) ?? [];
  const maiusculas = letras.filter((l) => l !== l.toLowerCase()).length;
  const caixaAlta = letras.length >= 4 && maiusculas / letras.length >= 0.7;
  const dados = tokens.map((w) => ({ w, lw: w.toLowerCase(), freq: wordFreq(w.toLowerCase()), interj: ehInterjeicao(w) }));

  for (const { w } of dados) {
    if (/\p{L}\d|\d\p{L}/u.test(w)) add('leitura-suja', `letra e dígito misturados em "${w}"`);
    // "You", "Us", "sO": palavra curta e comum com a caixa lida errada; as letras estão certas. Toda minúscula ("al") continua sendo sobra lida como letra.
    if (caixaAlta && /\p{Ll}/u.test(w) && !(!estrita && /\p{Lu}/u.test(w) && w.length <= 4 && wordFreq(w.toLowerCase()) >= FREQ_CURTA_COMUM)) add('leitura-suja', `minúscula em texto de caixa alta: "${w}"`);
  }

  const curtasRaras = dados.filter((d) => d.w.length >= 2 && d.w.length <= 3 && !d.interj && d.freq < FREQ_CURTA_COMUM && !nomes.has(d.lw));
  if (curtasRaras.length >= 2) add('texto-sem-sentido', curtasRaras.map((d) => d.w).join(' '));

  dados.forEach((d, i) => {
    if (d.w.length === 1 && /\p{L}/u.test(d.w) && !/^[aAiI]$/.test(d.w)) add('palavra-incompleta', `letra solta "${d.w}"`);
    const borda = i === 0 || i === dados.length - 1;
    if (borda && d.w.length >= 3 && d.freq === 0 && !d.interj && !nomes.has(d.lw) && ehPrefixoDePalavra(d.lw)) add('palavra-incompleta', `"${d.w}" parece começo de palavra cortada`);
  });

  if (costurada) {
    for (const d of dados) {
      if (d.w.length < 2 || d.interj) continue;
      if (d.freq === 0 || !isWord(d.lw)) add('emenda-incerta', `palavra desconhecida "${d.w}" numa fala costurada`);
      else if (d.freq < FREQ_RARA) add('emenda-incerta', `palavra rara "${d.w}" numa fala costurada`);
      else if (contracaoImpossivel(d.w)) add('emenda-incerta', `contração impossível "${d.w}" numa fala costurada`);
    }
  }
  return sinais.sort((a, b) => PRIORIDADE.indexOf(a.codigo) - PRIORIDADE.indexOf(b.codigo));
}
