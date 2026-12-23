// Texto sem balão: tira o original da frente da tradução, mexendo só onde há texto. Duas saídas, nunca um retângulo grande à toa:
//  - 'reconstruido': o fundo é previsível (o anel em volta das letras, refeito a partir do que está mais longe, bate com a imagem real):
//    só as letras e o contorno/brilho delas são refeitos.
//  - 'placa': não dá para refazer com segurança: uma placa translúcida, de borda suave, na cor do entorno, só sobre as linhas do texto.
// Nada é escrito na imagem original: o resultado vai para o patch da página. Logotipo e letreiro (não são frase) não recebem nada.
import { dilate } from './clean.js';
import { inpaint } from './clean-free.js';
import { filtro } from './apagar.js';

const RAIOS = [5, 9, 13, 19, 26, 34];   // folga em volta do traço para engolir contorno e brilho
const ANEL = 9;
const ERRO_PIXEL = 22;          // diferença (0-255) a partir da qual o pixel do anel "não era previsível"
const MAX_ERRO_ANEL = 0.05;
const MAX_SOBRA = 0.03;         // traço que pode sobrar dentro da caixa (senão fica inglês misturado)
const MAX_MASCARA = 0.75;
const ALFA_PLACA = 1, BORDA_PLACA = 8;       // máscara maior que isso da zona não é letra, é arte
// Só frase (pontuação final ou 4+ palavras): logotipo e letreiro (arte) não são apagados.
const FRASE = /[.!?…\]]["'”’)]*$/;

export function cobrirTextoLivre({ rgb, W, H, bbox, texto }) {
  const t = String(texto ?? '').trim();
  if (!FRASE.test(t) && (t.match(/\p{L}{2,}/gu) ?? []).length < 4) return { ok: false, motivo: 'nao-e-frase' };
  const [bx, by, bw, bh] = bbox;
  const pad = 40;
  const x0 = Math.max(0, bx - pad), y0 = Math.max(0, by - pad);
  const rw = Math.min(W, bx + bw + pad) - x0, rh = Math.min(H, by + bh + pad) - y0, n = rw * rh;
  const reg = new Uint8Array(n * 3);
  for (let y = 0; y < rh; y++) reg.set(rgb.subarray(((y0 + y) * W + x0) * 3, ((y0 + y) * W + x0 + rw) * 3), y * rw * 3);
  const luma = new Float64Array(n);
  for (let i = 0; i < n; i++) luma[i] = (299 * reg[i * 3] + 587 * reg[i * 3 + 1] + 114 * reg[i * 3 + 2]) / 1000;
  // traço escuro e traço claro separados: juntos, o branco entre as letras liga o texto à arte vizinha numa peça só
  const escuro = new Uint8Array(n), claro = new Uint8Array(n);
  for (const k of [11, 25, 41]) {
    const fechado = filtro(filtro(luma, rw, rh, k, Math.max), rw, rh, k, Math.min);
    const aberto = filtro(filtro(luma, rw, rh, k, Math.min), rw, rh, k, Math.max);
    for (let i = 0; i < n; i++) { if (fechado[i] - luma[i] > 45) escuro[i] = 1; if (luma[i] - aberto[i] > 45) claro[i] = 1; }
  }
  const tr = escuro.map((v, i) => v | claro[i]);

  // letra = componente dentro da caixa lida; traço que sai dela (mais de 12 px) é arte e fica
  const seed = new Uint8Array(n), arte = new Uint8Array(n), pilha = [], glifos = [];
  const fora = (x, y) => x + x0 < bx - 12 || x + x0 > bx + bw + 12 || y + y0 < by - 12 || y + y0 > by + bh + 12;
  for (const tr of [escuro, claro]) for (let s = 0, visto = new Uint8Array(n); s < n; s++) {
    if (!tr[s] || visto[s]) continue;
    const comp = []; let saiu = 0;
    visto[s] = 1; pilha.push(s);
    while (pilha.length) {
      const i = pilha.pop(), x = i % rw, y = (i / rw) | 0;
      comp.push(i); if (fora(x, y)) saiu++;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const u = x + dx, v = y + dy, j = v * rw + u;
        if (u >= 0 && v >= 0 && u < rw && v < rh && tr[j] && !visto[j]) { visto[j] = 1; pilha.push(j); }
      }
    }
    // mais de 15% fora da caixa = arte; o resto entra só na parte de dentro
    if (saiu <= 0.15 * comp.length && comp.length >= 30) {
      let a = rh, b = 0;
      for (const i of comp) { const y = (i / rw) | 0; a = Math.min(a, y); b = Math.max(b, y); }
      if (b - a >= 10 && b - a <= 0.8 * bh) glifos.push(b - a);
    }
    if (saiu <= 0.15 * comp.length && comp.length >= 6) for (const i of comp) { if (!fora(i % rw, (i / rw) | 0)) seed[i] = 1; }
    else if (saiu > 0.15 * comp.length) for (const i of comp) arte[i] = 1;
  }
  // altura da letra e linhas, pela projeção das letras nas linhas de pixel
  const faixas = [];
  for (let y = 0, ini = -1; y <= rh; y++) {
    let c = 0, e = rw, d = -1;
    if (y < rh) for (let x = 0; x < rw; x++) if (seed[y * rw + x]) { c++; e = Math.min(e, x); d = Math.max(d, x); }
    if (c > 2) { if (ini < 0) { ini = y; faixas.push([rw, y, -1, y]); } const f = faixas.at(-1); f[0] = Math.min(f[0], e); f[2] = Math.max(f[2], d); f[3] = y; }
    else ini = -1;
  }
  const linhas = faixas.filter((f) => f[3] - f[1] >= 10);
  // altura de uma letra: das peças soltas, não das linhas (texto inclinado junta as linhas numa faixa só)
  const letra = glifos.length ? glifos.sort((a, b) => a - b)[Math.floor(glifos.length * 0.75)] : 0;
  const base = { x0, y0, rw, rh, letra };

  let melhor = 1;
  // só vale fora da caixa lida: dentro dela, o que sobra é pedaço de letra
  const protegido = dilate(arte, rw, rh, 2).map((v, i) => { const x = (i % rw) + x0, y = ((i / rw) | 0) + y0; return v && (x < bx - 4 || x > bx + bw + 4 || y < by - 4 || y > by + bh + 4) ? 1 : 0; }), junto = dilate(seed, rw, rh, 3); // traço de arte que sai da caixa não é pintado
  if (seed.includes(1)) for (const r of RAIOS) {
    const mask = dilate(seed, rw, rh, r).map((v, i) => (v && (!protegido[i] || junto[i]) ? 1 : 0));
    if (mask.reduce((a, v) => a + v, 0) > MAX_MASCARA * n) break;
    const maior = dilate(mask, rw, rh, ANEL);
    const previsto = inpaint(reg, rw, rh, maior), fill = inpaint(reg, rw, rh, mask);
    let ruim = 0, total = 0;
    for (let i = 0; i < n; i++) {
      if (!maior[i] || mask[i] || protegido[i]) continue;
      total++;
      if (Math.max(Math.abs(previsto[i * 3] - reg[i * 3]), Math.abs(previsto[i * 3 + 1] - reg[i * 3 + 1]), Math.abs(previsto[i * 3 + 2] - reg[i * 3 + 2])) > ERRO_PIXEL) ruim++;
    }
    const erro = total ? ruim / total : 1;
    melhor = Math.min(melhor, erro);
    if (erro > MAX_ERRO_ANEL) continue;
    let antes = 0, sobra = 0;
    for (let i = 0; i < n; i++) if (tr[i] && !fora(i % rw, (i / rw) | 0)) { antes++; if (!mask[i] && Math.abs(luma[i] - (299 * fill[i * 3] + 587 * fill[i * 3 + 1] + 114 * fill[i * 3 + 2]) / 1000) > ERRO_PIXEL) sobra++; } // vão entre letras igual ao fundo não é sobra
    if (sobra <= MAX_SOBRA * antes) return { ok: true, modo: 'reconstruido', ...base, alfa: Uint8Array.from(mask, (v) => v * 255), fill, erro, raio: r };
  }

  // placa: uma por linha quando as linhas explicam a caixa lida; senão a própria caixa lida
  const cobre = linhas.reduce((a, f) => a + f[3] - f[1], 0) >= 0.5 * bh;
  const rets = cobre ? linhas.map((f) => [f[0] - 6, f[1] - 6, f[2] + 6, f[3] + 6]) : [[bx - x0, by - y0, bx - x0 + bw, by - y0 + bh]];
  const nucleo = new Uint8Array(n);
  for (const [a, b, c, d] of rets) for (let y = Math.max(0, b); y < Math.min(rh, d); y++) for (let x = Math.max(0, a); x < Math.min(rw, c); x++) nucleo[y * rw + x] = 1;
  const alfa = new Uint8Array(n);
  let anterior = nucleo;
  for (let i = 0; i < n; i++) if (nucleo[i]) alfa[i] = Math.round(255 * ALFA_PLACA);
  for (let k = 1; k <= BORDA_PLACA; k++) { // borda suave: nada de contorno artificial
    const prox = dilate(anterior, rw, rh, 1), a = Math.round(255 * ALFA_PLACA * (1 - k / (BORDA_PLACA + 1)));
    for (let i = 0; i < n; i++) if (prox[i] && !anterior[i]) alfa[i] = a;
    anterior = prox;
  }
  // cor do entorno bem borrada: a difusão pura deixa riscos quando a área é grande
  return { ok: true, modo: 'placa', ...base, alfa, fill: borrar(borrar(inpaint(reg, rw, rh, anterior), rw, rh, 30), rw, rh, 30), erro: melhor };
}

// Média móvel separável (RGB em Float64).
function borrar(src, w, h, r) {
  const passar = (de, n, linhas, passo, salto) => {
    const out = new Float64Array(de.length), soma = new Float64Array(n + 1);
    for (let l = 0; l < linhas; l++) for (let c = 0; c < 3; c++) {
      for (let i = 0; i < n; i++) soma[i + 1] = soma[i] + de[(l * salto + i * passo) * 3 + c];
      for (let i = 0; i < n; i++) { const a = Math.max(0, i - r), b = Math.min(n, i + r + 1); out[(l * salto + i * passo) * 3 + c] = (soma[b] - soma[a]) / (b - a); }
    }
    return out;
  };
  return passar(passar(src, w, h, 1, w), h, w, w, 1);
}

// Escreve a cobertura no patch RGBA da página (W×H×4).
export function pintarCobertura(patch, W, c) {
  for (let y = 0; y < c.rh; y++) for (let x = 0; x < c.rw; x++) {
    const i = y * c.rw + x;
    if (!c.alfa[i]) continue;
    const j = ((c.y0 + y) * W + c.x0 + x) * 4;
    patch[j] = c.fill[i * 3]; patch[j + 1] = c.fill[i * 3 + 1]; patch[j + 2] = c.fill[i * 3 + 2]; patch[j + 3] = c.alfa[i];
  }
}

// Caixa em faixas [y, x0, x1] (o formato que o leitor entende).
export function perfilDaCaixa([x, y, w, h]) {
  return Array.from({ length: 41 }, (_, i) => [Math.round(y + (h * i) / 40), x, x + w]);
}
