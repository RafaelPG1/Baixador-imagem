// Etapa 3: tradução VISÍVEL sem limpeza ("sobreposição"). Para o texto que o modelo achou e a detecção clássica não tem como balão (`model_text`)
// e para as falas separadas de balões que se tocam: a imagem original fica exatamente como está (nenhum pixel é apagado nem entra no patch de
// limpeza) e a tradução é desenhada por cima, com contorno para continuar legível sobre o que já está ali. Funções puras.
//
// Isto NÃO é uma autorização de limpeza: `autorizarLimpeza` continua recusando estas falas ("fora-de-balao"). Aqui só se decide ONDE e COM QUE COR
// escrever, e quando NÃO escrever (efeito sonoro, leitura suspeita, região absurda).
import { ehInterjeicao, isWord, wordFreq } from '../ocr/lexicon.js';
import { analisarLeitura } from './leitura-suspeita.js';
import { SCORE_BALAO_CONFIRMADO } from './balao-do-modelo.js';
import { LIMIARES } from './validar-baloes.js';

const MAX_FRACAO_PAGINA = 0.35;   // região de texto maior que isso da página não é fala
const FREQ_PALAVRA_COMUM = 2000;  // uma palavra só e menos comum que isto é onomatopeia (WHACK 455, THWACK 2, SWOOSH 12; GOOD 133 mil)
// Interjeições que são FALA (grito, dor, espanto) e não efeito sonoro, mesmo sendo raras no vocabulário: o léxico só reconhece parte delas.
const INTERJEICAO_DE_FALA = /^(ouch|ow|ah+|aah+|ahh+|oh+|hey|huh|wow|argh+|agh+|ugh|hmm+|hm+|eh|yikes|whoa|oops|phew|haha+|hehe+|hah+)$/i;
const hex = ([r, g, b]) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const mediana = (a) => { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; };
const luma = (r, g, b) => (299 * r + 587 * g + 114 * b) / 1000;

// Uma palavra só, fora do vocabulário comum e que não é interjeição ("OUCH", "UGH"): efeito sonoro, não fala.
export function eEfeitoSonoro(texto) {
  // gagueira de palavra de verdade ("R-REALLY?", "TH-THAT'S...") é fala; "K-KRAK" continua efeito
  const gago = /^[^\p{L}]*(\p{L})\p{L}?-(\1[\p{L}'’]+)[^\p{L}]*$/iu.exec(String(texto ?? '').trim());
  if (gago && (isWord(gago[2].toLowerCase().replace(/’/g, "'")) || wordFreq(gago[2].toLowerCase().replace(/’/g, "'")) >= FREQ_PALAVRA_COMUM)) return false;
  const palavras = String(texto ?? '').split(/\s+/).map((w) => w.replace(/[^\p{L}']/gu, '')).filter(Boolean);
  if (palavras.length !== 1) return false;
  const w = palavras[0];
  if (w.length < 3 || ehInterjeicao(w) || INTERJEICAO_DE_FALA.test(w)) return false;
  return wordFreq(w.toLowerCase()) < FREQ_PALAVRA_COMUM;
}

// Cor da tinta e do contorno: o mediano do anel ao redor da região (fora do texto) decide se a página ali é clara ou escura.
export function coresDaSobreposicao(rgb, W, H, bbox, margem = 8) {
  const x0 = Math.max(0, Math.floor(bbox[0] - margem)), y0 = Math.max(0, Math.floor(bbox[1] - margem));
  const x1 = Math.min(W, Math.ceil(bbox[0] + bbox[2] + margem)), y1 = Math.min(H, Math.ceil(bbox[1] + bbox[3] + margem));
  const R = [], G = [], B = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const dentro = x >= bbox[0] && x < bbox[0] + bbox[2] && y >= bbox[1] && y < bbox[1] + bbox[3];
    if (dentro) continue;
    const i = (y * W + x) * 3; R.push(rgb[i]); G.push(rgb[i + 1]); B.push(rgb[i + 2]);
  }
  const fundo = R.length ? [mediana(R), mediana(G), mediana(B)] : [255, 255, 255];
  const claro = luma(...fundo) >= 140;
  return { fundo: hex(fundo), ink: claro ? '#111111' : '#ffffff', stroke: claro ? '#ffffff' : '#000000' };
}

// A região onde a tradução vai. Fala inteira numa imagem: a caixa do texto lido, um pouco maior (o português ocupa mais que o inglês) e dentro do
// balão do modelo quando há um com confiança (encolhido 8% para ficar longe do contorno, mas nunca menor que o texto original) e da página.
// Fala costurada entre duas imagens (`costurada`): o texto original está pela metade em cada imagem, então a tradução inteira vai dentro do
// balão do modelo (encolhido 8%), que é a parte do balão que aparece nesta imagem.
export function caixaDaSobreposicao(bbox, balaoModelo, W, H, { costurada = false } = {}) {
  const [x, y, w, h] = bbox;
  // Fala costurada: o texto está pela metade em cada imagem (às vezes só uma faixa de poucos pixels), então a caixa do texto não serve para
  // dimensionar a tradução; o balão do modelo basta com a confiança mínima de detecção (não a de "confirmado").
  const confirmado = balaoModelo && balaoModelo.score >= (costurada ? LIMIARES.scoreBalao : SCORE_BALAO_CONFIRMADO);
  let x0, y0, x1, y1;
  if (costurada && confirmado) {
    const [bx, by, bw, bh] = balaoModelo.bbox;
    [x0, y0, x1, y1] = [bx + 0.08 * bw, by + 0.08 * bh, bx + 0.92 * bw, by + 0.92 * bh];
  } else {
    [x0, y0, x1, y1] = [x - 0.12 * w, y - 0.2 * h, x + w + 0.12 * w, y + h + 0.2 * h];
    if (confirmado) {
      const [bx, by, bw, bh] = balaoModelo.bbox;
      x0 = Math.max(x0, bx + 0.08 * bw); y0 = Math.max(y0, by + 0.08 * bh); x1 = Math.min(x1, bx + 0.92 * bw); y1 = Math.min(y1, by + 0.92 * bh);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h); // nunca menor que o texto original
    }
  }
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W, x1); y1 = Math.min(H, y1);
  return [Math.round(x0), Math.round(y0), Math.round(x1 - x0), Math.round(y1 - y0)];
}

// unidade: unidade do OCR (qualquer fala de diálogo: balão, narração, texto do modelo ou fala separada); pagina: results.json da página; rgb/W/H: pixels
// da página; recipiente: { bbox, score } do balão que contém a fala quando há um (o polígono clássico de um balão com limpeza recusada, por exemplo);
// sem ele vale o balão do modelo da própria unidade. `incluirEfeitos`: também traduz por cima o que parece efeito sonoro (padrão: só fala). Devolve { ok: true, box, ink, stroke, fontMax, perfil, suspeita? } ou { ok: false, motivo, detalhe }.
// Etapa 5: uma leitura suspeita NÃO impede a tradução de aparecer (o inglês sem tradução visível é pior que uma tradução a revisar): `suspeita`
// diz o que foi visto e quem chama marca a fala para revisão.
export function planejarSobreposicao({ unidade, pagina, rgb, W, H, recipiente = null, incluirEfeitos = false }) {
  const texto = String(unidade.text ?? '').trim();
  if (!texto) return { ok: false, motivo: 'sem-texto' };
  if (!incluirEfeitos && eEfeitoSonoro(texto)) return { ok: false, motivo: 'efeito-sonoro', detalhe: 'uma palavra fora do vocabulário comum: efeito sonoro, não fala' };
  const bbox = unidade.bbox;
  if (!bbox || bbox[2] < 8 || bbox[3] < 8 || bbox[2] * bbox[3] > MAX_FRACAO_PAGINA * W * H) return { ok: false, motivo: 'regiao-invalida', detalhe: 'sem localização suficiente para escrever a tradução' };
  const sinais = analisarLeitura(texto, { costurada: Boolean(unidade.joinedWith) });
  const balao = recipiente ?? unidade.balaoModelo ?? null;
  const box = caixaDaSobreposicao(bbox, balao, W, H, { costurada: Boolean(unidade.joinedWith) });
  if (box[2] < 8 || box[3] < 8) return { ok: false, motivo: 'regiao-invalida', detalhe: 'caixa da tradução vazia' };
  const cores = coresDaSobreposicao(rgb, W, H, bbox);
  return {
    ok: true, box, ink: cores.ink, stroke: cores.stroke, fontMax: Math.round(Math.min(120, Math.max(16, 0.42 * box[3]))), perfil: [],
    ...(sinais.length ? { suspeita: { motivo: sinais[0].codigo, detalhe: sinais[0].detalhe } } : {}),
  };
}
