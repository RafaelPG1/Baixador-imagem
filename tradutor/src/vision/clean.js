// Etapa 6: apaga o texto original dentro dos balões e diz onde a tradução cabe. NÃO altera as imagens originais:
// gera, por página, um PNG transparente do mesmo tamanho que só tem pintados os pixels do texto (na cor real do
// fundo do balão). O leitor põe esse PNG por cima do original e escreve a tradução na caixa calculada aqui.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { progresso } from '../progresso.js';
import sharp from 'sharp';
import { cleanForce, inpaint } from './clean-free.js';
import { apagar, tracos } from './apagar.js';
import { isWord } from '../ocr/lexicon.js';
import { fracaoNaEscrita, normalizar } from '../idioma.js';
import { MARGEM } from './regiao.js';
import { MOTIVOS_DE_LEITURA } from './leitura-suspeita.js';
import { cobrirTextoLivre, cobrirFundoLiso, pintarCobertura, perfilDaCaixa } from './cobertura.js';
import { planejarSobreposicao } from './sobreposicao.js';
import { validarLimpeza } from './validar-limpeza.js';
import { medirLetras, classificarEstilo, tarjaDoOriginal, corDaLetra } from './estilo.js';
import { SEM_EXIBICAO, mensagemDaExibicao, mensagemDaLimpeza } from './motivos.js';
import { nomesDaObra } from './leitura-contexto.js';
import { deOutroBalao } from './ocr.js';
import { TETO_APAGADO, autorizarLimpeza, autorizarLimpezaTextoModelo, autorizarMetadeSeguinte, caixaNoBalao, exigirAutorizacao, modoDeAutorizacao } from './autorizacao.js';
import { createDetectorDeBaloes } from './baloes-modelo.js';
import { baloesSemPoligono, validarBaloes } from './validar-baloes.js';

const LIMITE_TOCANDO_CONTORNO = 100; // px de máscara colados no contorno protegido; medido em 12 capítulos reais: 95% das limpezas tocam <40; mutiladas ou com letra pela metade tocam >=140
// Implementação 3: leitura que só passou pelas tolerâncias novas (`autorizacao.rigorosa`) só apaga em condição ideal. Medido nas 88 limpezas que
// as tolerâncias abriram em 17 capítulos: as boas ficam em ≤0,006 de fundo não liso (p075 p23) e ≤0,031 de tinta que sobraria; apagadas pela metade
// sobrava 0,28–0,43; balão translúcido ou degradê (mancha visível) tinha 0,013–0,68 de fundo não liso.
const RESTO_MAX = 0.05;       // fração da tinta da caixa lida que ficaria na imagem
const NAO_LISO_MAX = 0.01;    // fração do fundo da caixa lida que foge da cor do balão
const LIMITE_APAGADO = 0.5; // fração do miolo do balão; acima disso a limpeza é recusada (não calibrado com páginas reais)
// recusas de validar-limpeza.js: a fala já estava aprovada para apagar, então a tradução tem de continuar na imagem (mesmo uma palavra só)
const MOTIVOS_DA_CONFERENCIA = new Set(['fundo-nao-liso', 'sobrou-texto', 'contorno-afetado', 'emenda-visivel']);
const median = (a) => { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; };
const lumaOf = (c) => (299 * c[0] + 587 * c[1] + 114 * c[2]) / 1000;
const hex = ([r, g, b]) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

// Preenche o polígono (regra par-ímpar, linha a linha) numa máscara w×h.
export function fillPolygon(poly, w, h) {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const xs = [];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [x1, y1] = poly[j], [x2, y2] = poly[i];
      if ((y1 <= y + 0.5) !== (y2 <= y + 0.5)) xs.push(x1 + ((y + 0.5 - y1) * (x2 - x1)) / (y2 - y1));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x < Math.min(w, Math.ceil(xs[k + 1] - 0.5)); x++) m[y * w + x] = 1;
    }
  }
  return m;
}

// Dilatação/erosão com quadrado de lado 2r+1, em duas passadas (horizontal e vertical). Soma de prefixos: custo por pixel não depende de r.
// Fora da imagem conta como vazio (a erosão perde a borda; a dilatação não ganha nada de fora).
function morph(mask, w, h, r, grow) {
  const pass = (src, horizontal) => {
    const out = new Uint8Array(w * h);
    const n = horizontal ? w : h, lines = horizontal ? h : w, passo = horizontal ? 1 : w, salto = horizontal ? w : 1;
    const soma = new Int32Array(n + 1);
    for (let l = 0; l < lines; l++) {
      const base = l * salto;
      for (let i = 0; i < n; i++) soma[i + 1] = soma[i] + (src[base + i * passo] ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - r), b = Math.min(n - 1, i + r), dentro = soma[b + 1] - soma[a];
        out[base + i * passo] = grow ? (dentro > 0 ? 1 : 0) : (i - r >= 0 && i + r < n && dentro === 2 * r + 1 ? 1 : 0);
      }
    }
    return out;
  };
  return pass(pass(mask, true), false);
}
export const dilate = (m, w, h, r) => morph(m, w, h, r, true);
export const erode = (m, w, h, r) => morph(m, w, h, r, false);

// Texto solto só é escrito por cima se foi lido como inglês de verdade: 2+ palavras e 80% delas no léxico.
// Japonês/coreano (`lang` ≠ 'en'): não há léxico; vale texto quase todo na escrita certa, com 2+ letras e confiança do OCR de 70 ou mais.
export function legivel(text = '', lang = 'en', confidence = 0) {
  if (lang !== 'en') return (String(text).match(/\p{L}/gu) ?? []).length >= 2 && fracaoNaEscrita(text, lang) >= 0.8 && confidence >= 70;
  const w = text.match(/[A-Za-z']{2,}/g) ?? [];
  return w.length >= 2 && w.filter((x) => isWord(x.toLowerCase())).length >= 0.8 * w.length;
}

// Maior caixa, centrada, de w0×h0 até kw×kh vezes isso, para a qual fits(w, h) é verdade (passo de 0,1).
export function bestBox(fits, w0, h0, maxKw, maxKh) {
  let best = { w: w0, h: h0 };
  for (let kw = 1; kw <= maxKw + 0.0001; kw += 0.1) for (let kh = 1; kh <= maxKh + 0.0001; kh += 0.1) {
    if (kw * w0 * kh * h0 > best.w * best.h && fits(kw * w0, kh * h0)) best = { w: kw * w0, h: kh * h0 };
  }
  return best;
}

// rgb: pixels da página (3 bytes cada, W×H). polygon e bbox em coordenadas da página. patch: RGBA W×H×4, recebe o apagado.
// Devolve { bg, ink, box, lines, fontMax, covered } ou { empty: true } se não achou texto no balão.
// `polygons` (opcional) = vários polígonos que formam um balão só (balão cortado entre duas imagens, com as páginas
// empilhadas em rgb); sem ele vale `polygon`.
export function cleanUnit({ rgb, W, H, polygon, polygons = [polygon], bbox, patch, autorizacao }) {
  exigirAutorizacao(autorizacao); // só roda com o recibo de autorizarLimpeza (autorizacao.js)
  const touchesEdge = bbox[1] <= 2 || bbox[1] + bbox[3] >= H - 2;
  const m0 = Math.max(6, Math.round(0.18 * Math.min(bbox[2], bbox[3])));
  const pts = [...polygons.flat(), [bbox[0] - m0 - 5, bbox[1] - m0 - 5], [bbox[0] + bbox[2] + m0 + 5, bbox[1] + bbox[3] + m0 + 5]]; // a região cobre o texto mesmo fora do polígono (texto que passa do balão, texto na borda)
  const rx = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[0]))));
  const ry = Math.max(0, Math.floor(Math.min(...pts.map((p) => p[1]))));
  const rw = Math.min(W, Math.ceil(Math.max(...pts.map((p) => p[0])))) - rx;
  const rh = Math.min(H, Math.ceil(Math.max(...pts.map((p) => p[1])))) - ry;
  if (rw < 4 || rh < 4) return { empty: true };
  const filled = new Uint8Array(rw * rh);
  for (const poly of polygons) fillPolygon(poly.map(([x, y]) => [x - rx, y - ry]), rw, rh).forEach((v, i) => { if (v) filled[i] = 1; });
  // balão cortado na borda da imagem: o texto que encosta nela às vezes fica fora do polígono (virou "contorno"); o retângulo do texto é do balão
  let edgeRect = null;
  if (touchesEdge) {
    edgeRect = [Math.max(0, Math.floor(bbox[0] - rx) - 2), Math.max(0, Math.floor(bbox[1] - ry)), Math.min(rw, Math.ceil(bbox[0] + bbox[2] - rx) + 2), Math.min(rh, Math.ceil(bbox[1] + bbox[3] - ry))];
    for (let y = edgeRect[1]; y < edgeRect[3]; y++) for (let x = edgeRect[0]; x < edgeRect[2]; x++) filled[y * rw + x] = 1;
  }
  const interior = erode(filled, rw, rh, 3); // o contorno do balão fica de fora
  // a borda da imagem não é contorno: no retângulo do texto o erode não vale
  if (edgeRect) for (let y = edgeRect[1]; y < edgeRect[3]; y++) for (let x = edgeRect[0]; x < edgeRect[2]; x++) interior[y * rw + x] = 1;
  const luma = new Float64Array(rw * rh);
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const o = ((ry + y) * W + rx + x) * 3;
    luma[y * rw + x] = (299 * rgb[o] + 587 * rgb[o + 1] + 114 * rgb[o + 2]) / 1000;
  }
  const inside = [];
  for (let i = 0; i < interior.length; i++) if (interior[i]) inside.push(luma[i]);
  if (inside.length < 30) return { empty: true };
  const med = median(inside);
  const darkInk = med >= 110; // texto escuro em fundo claro; o contrário em balão escuro
  // Balão de grito: os espinhos do contorno entram no polígono e parecem tinta. Tira do interior a tinta ligada ao
  // contorno (só até 12% do menor lado, para não comer texto que encosta na borda).
  {
    const isInk = (i) => (darkInk ? luma[i] < med - 70 : luma[i] > med + 70);
    const maxD = Math.round(0.12 * Math.min(rw, rh));
    const dist = new Int32Array(rw * rh).fill(-1);
    let q = [];
    // borda da imagem não é contorno: balão cortado tem texto encostado nela (a emenda), e ele não é espinho
    const seam = (i) => { const y = ry + Math.floor(i / rw); return y < 4 || y >= H - 4; };
    for (let i = 0; i < filled.length; i++) if (filled[i] && !interior[i] && !seam(i) && isInk(i)) { dist[i] = 0; q.push(i); }
    for (let d = 0; q.length && d < maxD; d++) {
      const nq = [];
      for (const i of q) for (const j of [i - 1, i + 1, i - rw, i + rw]) {
        if (j < 0 || j >= dist.length || dist[j] >= 0 || !interior[j] || !isInk(j)) continue;
        if ((j === i - 1 && i % rw === 0) || (j === i + 1 && j % rw === 0)) continue;
        dist[j] = d + 1; nq.push(j);
      }
      q = nq;
    }
    for (let i = 0; i < interior.length; i++) if (dist[i] > 0) interior[i] = 0;
  }
  // retângulo do texto (com folga), em coordenadas da região
  const tx0 = Math.max(0, Math.floor(bbox[0] - rx - 5)), ty0 = Math.max(0, Math.floor(bbox[1] - ry - 5));
  const tx1 = Math.min(rw, Math.ceil(bbox[0] + bbox[2] - rx + 5)), ty1 = Math.min(rh, Math.ceil(bbox[1] + bbox[3] - ry + 5));
  const ink = new Uint8Array(rw * rh);
  let nInk = 0, ix0 = rw, iy0 = rh, ix1 = 0, iy1 = 0;
  for (let y = ty0; y < ty1; y++) for (let x = tx0; x < tx1; x++) {
    const i = y * rw + x;
    if (interior[i] && (darkInk ? luma[i] < med - 70 : luma[i] > med + 70)) {
      ink[i] = 1; nInk++;
      if (x < ix0) ix0 = x; if (x >= ix1) ix1 = x + 1; if (y < iy0) iy0 = y; if (y >= iy1) iy1 = y + 1;
    }
  }
  if (nInk < 8) return { empty: true };

  // cor do fundo: mediana dos pixels do balão perto do texto que não são tinta
  const near = dilate(ink, rw, rh, 3);
  const rgbAt = (i) => { const o = ((ry + Math.floor(i / rw)) * W + rx + (i % rw)) * 3; return [rgb[o], rgb[o + 1], rgb[o + 2]]; };
  const pick = (filter) => { const ch = [[], [], []]; for (let y = ty0; y < ty1; y++) for (let x = tx0; x < tx1; x++) { const i = y * rw + x; if (filter(i)) rgbAt(i).forEach((v, c) => ch[c].push(v)); } return ch; };
  let ch = pick((i) => interior[i] && !near[i]);
  if (ch[0].length < 20) ch = pick((i) => interior[i] && !ink[i]);
  const bg = ch[0].length ? ch.map(median) : darkInk ? [255, 255, 255] : [0, 0, 0];
  // cor da tinta: mediana dos 40% de pixels mais extremos do texto
  const inkPx = []; for (let i = 0; i < ink.length; i++) if (ink[i]) inkPx.push(i);
  inkPx.sort((a, b) => (darkInk ? luma[a] - luma[b] : luma[b] - luma[a]));
  const core = inkPx.slice(0, Math.max(1, Math.floor(inkPx.length * 0.4)));
  const inkRgb = [0, 1, 2].map((c) => median(core.map((i) => rgbAt(i)[c])));

  // Cobertura: parte da tinta achada e deixa `apagar` reconstruir o fundo e cobrir o que ainda destoa (letra fraca, ponta que o OCR
  // não pegou, texto que passou do balão). O contorno do balão fica protegido; o fundo vem da difusão das cores vizinhas, então
  // balão com degradê ou textura não ganha "mancha" de cor chapada.
  // Contorno protegido = faixa junto da borda do polígono QUE TEM A COR DO CONTORNO (o resto da faixa — fundo do balão, ponta de letra —
  // é pintável). A cor do contorno é a dos pixels da faixa que mais se afastam do fundo do balão.
  const faixa = new Uint8Array(rw * rh);
  for (let i = 0; i < faixa.length; i++) if (filled[i] && !interior[i]) faixa[i] = 1;
  if (edgeRect) for (let y = edgeRect[1]; y < edgeRect[3]; y++) for (let x = edgeRect[0]; x < edgeRect[2]; x++) faixa[y * rw + x] = 0;
  const idxFaixa = []; for (let i = 0; i < faixa.length; i++) if (faixa[i]) idxFaixa.push(i);
  idxFaixa.sort((a, b) => Math.abs(luma[b] - med) - Math.abs(luma[a] - med));
  const corCont = idxFaixa.length >= 12 ? [0, 1, 2].map((c) => median(idxFaixa.slice(0, Math.max(6, Math.floor(idxFaixa.length * 0.35))).map((i) => rgb[((ry + Math.floor(i / rw)) * W + rx + (i % rw)) * 3 + c]))) : null;
  const rgbR = (i) => { const o = ((ry + Math.floor(i / rw)) * W + rx + (i % rw)) * 3; return [rgb[o], rgb[o + 1], rgb[o + 2]]; };
  const protegido = new Uint8Array(rw * rh);
  if (!corCont) { for (const i of idxFaixa) protegido[i] = 1; }
  else if (Math.abs(lumaOf(corCont) - med) > 40) { for (const i of idxFaixa) if (Math.max(...rgbR(i).map((v, c) => Math.abs(v - corCont[c]))) < 45) protegido[i] = 1; }
  // Polígono que entra no balão (o do modelo costuma ficar alguns px por dentro) deixa o traço do contorno FORA dele: sem isto o contorno ficava
  // sem proteção e a limpeza o roía (fio cinza com falhas). Fora do polígono, até MARGEM px e fora da caixa do texto, o que tem cor de contorno
  // (a cor da faixa, ou a dos pixels escuros do anel de fora) também é protegido; nada que o OCR leu fica ali.
  {
    const foraTexto = (i) => { const x = i % rw, y = Math.floor(i / rw); return x < tx0 || x >= tx1 || y < ty0 || y >= ty1; };
    const dil = dilate(filled, rw, rh, MARGEM), ring = [];
    for (let i = 0; i < dil.length; i++) if (dil[i] && !filled[i] && foraTexto(i)) ring.push(i);
    if (ring.length >= 12) {
      let cor = corCont && Math.abs(lumaOf(corCont) - med) > 40 ? corCont : null;
      if (!cor) {
        const ord = ring.slice().sort((a, b) => Math.abs(luma[b] - med) - Math.abs(luma[a] - med)).slice(0, Math.max(6, Math.floor(ring.length * 0.35)));
        const c = [0, 1, 2].map((k) => median(ord.map((i) => rgbR(i)[k])));
        if (Math.abs(lumaOf(c) - med) > 40) cor = c;
      }
      if (cor) {
        const cora = (i) => Math.max(...rgbR(i).map((v, k) => Math.abs(v - cor[k]))) < 45;
        const fila = [];
        for (const i of ring) if (cora(i)) { protegido[i] = 1; fila.push(i); }
        // o contorno segue por dentro da caixa do texto (onde a letra que passou do polígono também seria "traço"): só o que liga ao contorno de fora
        while (fila.length) {
          const i = fila.pop(), x = i % rw, y = Math.floor(i / rw);
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy, j = ny * rw + nx;
            if (nx < 0 || ny < 0 || nx >= rw || ny >= rh || protegido[j] || filled[j] || !dil[j] || !cora(j)) continue;
            protegido[j] = 1; fila.push(j);
          }
        }
      }
    }
  }
  // texto que passou do polígono: tinta fora do balão, junto da caixa lida, também é do texto
  const seed = Uint8Array.from(ink);
  const regiaoOk = dilate(filled, rw, rh, MARGEM);
  const fora = tracos(luma, rw, rh);
  for (let y = ty0; y < ty1; y++) for (let x = tx0; x < tx1; x++) {
    const i = y * rw + x;
    if (!filled[i] && fora[i] && regiaoOk[i]) seed[i] = 1; // texto que passou do polígono: só até MARGEM px
    else if (faixa[i] && !protegido[i] && (darkInk ? luma[i] < med - 70 : luma[i] > med + 70)) seed[i] = 1; // ponta de letra na faixa do contorno que não tem a cor dele
  }
  const zone = new Uint8Array(rw * rh), margem = Math.max(6, Math.round(0.18 * Math.min(bbox[2], bbox[3])));
  for (let y = Math.max(0, ty0 - margem); y < Math.min(rh, ty1 + margem); y++) for (let x = Math.max(0, tx0 - margem); x < Math.min(rw, tx1 + margem); x++) zone[y * rw + x] = 1;
  // Junto do contorno (5 px de cada lado) só vale cobrir o que tem cor de TINTA e não de contorno: o contorno inteiro (com antialias)
  // é traço também, e crescer por ele o roeria até virar fio.
  const miolo5 = erode(filled, rw, rh, 5);
  const anel = dilate(filled, rw, rh, 5).map((v, i) => (v && !miolo5[i] ? 1 : 0));
  // Região permitida = dentro do balão + MARGEM px do contorno. Fora dela nada é apagado, mesmo que pareça traço de letra (arte).
  const permitido = Uint8Array.from(dilate(filled, rw, rh, MARGEM));
  if (edgeRect) for (let y = edgeRect[1]; y < edgeRect[3]; y++) for (let x = edgeRect[0]; x < edgeRect[2]; x++) permitido[y * rw + x] = 1;
  // O antialias do contorno (cinza entre o traço e o fundo) não tem a cor do contorno nem é protegido, e era pintado: o contorno do balão virava um fio
  // cinza com falhas (visível em quase todo balão oval limpo). Pixel colado (2 px) no contorno protegido fica como está.
  const colado = dilate(protegido, rw, rh, 2);
  {
    const sp = [...seed.keys()].filter((i) => seed[i] && interior[i]);
    const corT = sp.length ? [0, 1, 2].map((c) => median(sp.map((i) => rgbR(i)[c]))) : null;
    const dc = (i, cor) => Math.max(...rgbR(i).map((v, k) => Math.abs(v - cor[k])));
    for (let i = 0; i < anel.length; i++) {
      if (!anel[i]) continue;
      if (edgeRect && (i % rw) >= edgeRect[0] && (i % rw) < edgeRect[2] && Math.floor(i / rw) >= edgeRect[1] && Math.floor(i / rw) < edgeRect[3]) continue;
      permitido[i] = corT && dc(i, corT) < 110 && (!corCont || dc(i, corCont) >= 45) && !colado[i] ? 1 : 0;
    }
  }
  const reg = new Uint8Array(rw * rh * 3);
  for (let y = 0; y < rh; y++) reg.set(rgb.subarray(((ry + y) * W + rx) * 3, ((ry + y) * W + rx + rw) * 3), y * rw * 3);
  const ap = apagar({ reg, rw, rh, seed, zone, permitido, protegido, fonteRuim: anel, lado: filled });
  // A limpeza nunca passa de 10 px da caixa lida (semente = caixa ±5, mais o halo de ≤5): além disso o que a máscara alcançou foi contorno, cauda ou arte ligados ao texto.
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const X = rx + x, Y = ry + y;
    if (ap.mask[y * rw + x] && (X < bbox[0] - 10 || X >= bbox[0] + bbox[2] + 10 || Y < bbox[1] - 10 || Y >= bbox[1] + bbox[3] + 10)) ap.mask[y * rw + x] = 0;
  }
  // Mancha da máscara que não encosta na caixa lida (±3 px) não é texto: é contorno/arte que a zona de limpeza alcançou (ex.: quina do contorno junto da cauda). Não pinta.
  {
    const bx0 = bbox[0] - rx - 3, by0 = bbox[1] - ry - 3, bx1 = bbox[0] + bbox[2] - rx + 3, by1 = bbox[1] + bbox[3] - ry + 3, vis = new Uint8Array(rw * rh);
    for (let s0 = 0; s0 < vis.length; s0++) {
      if (!ap.mask[s0] || vis[s0]) continue;
      const comp = [s0], pilha = [s0]; vis[s0] = 1; let toca = false;
      while (pilha.length) {
        const i = pilha.pop(), x = i % rw, y = (i - x) / rw;
        if (x >= bx0 && x < bx1 && y >= by0 && y < by1) toca = true;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy, j = ny * rw + nx;
          if (nx < 0 || ny < 0 || nx >= rw || ny >= rh || vis[j] || !ap.mask[j]) continue;
          vis[j] = 1; comp.push(j); pilha.push(j);
        }
      }
      if (!toca) for (const i of comp) ap.mask[i] = 0;
    }
  }
  // Letra que atravessa o contorno: o vão que ela abriu no contorno (fecho morfológico) é refeito só com as cores do contorno.
  const fecho = erode(dilate(protegido, rw, rh, 4), rw, rh, 4), vao = new Uint8Array(rw * rh);
  let nVao = 0;
  for (let i = 0; i < vao.length; i++) if (fecho[i] && !protegido[i] && ap.mask[i]) { vao[i] = 1; nVao++; }
  const contorno = nVao ? inpaint(reg, rw, rh, Uint8Array.from(protegido, (v) => (v ? 0 : 1))) : null;
  // A máscara encostada no contorno protegido (letra que o atravessa, ponta de espinho que entrou na caixa do texto) não se separa com segurança do traço do
  // contorno pela cor: apagar mutila o contorno ou deixa letra pela metade. Dúvida: o original fica e a tradução vai por cima.
  {
    const perto = dilate(protegido, rw, rh, 1); let nTocando = 0;
    for (let i = 0; i < perto.length; i++) if (ap.mask[i] && perto[i]) nTocando++;
    if (nTocando >= LIMITE_TOCANDO_CONTORNO) return { empty: true, duvida: true, motivo: 'encosta-no-contorno' };
  }
  // Dúvida (fora de balão cortado na borda, cujo miolo é pequeno): se o apagado passa de metade do miolo do balão, não é só texto (arte, fundo todo "traço"): nada é pintado e o original fica.
  let nInterior = 0, nApagado = 0;
  for (let i = 0; i < interior.length; i++) { if (interior[i]) nInterior++; if (ap.mask[i]) nApagado++; }
  if (autorizacao.rigorosa) {
    if (touchesEdge || polygons.flat().some(([, y]) => y <= 3 || y >= H - 4)) return { empty: true, duvida: true, motivo: 'condicao-nao-ideal' }; // fala ou balão cortado na emenda: apagar metade
    const pintado = dilate(ap.mask, rw, rh, 2);
    let tinta = 0, resto = 0, fundo = 0, naoLiso = 0;
    for (let y = Math.max(0, ty0 + 5); y < Math.min(rh, ty1 - 5); y++) for (let x = Math.max(0, tx0 + 5); x < Math.min(rw, tx1 - 5); x++) { // a caixa lida, sem a folga de 5 px
      const i = y * rw + x;
      if (darkInk ? luma[i] < med - 70 : luma[i] > med + 70) { tinta++; if (!pintado[i] && !protegido[i]) resto++; }
      else if (!pintado[i] && !near[i]) { fundo++; if (Math.max(...rgbR(i).map((v, c) => Math.abs(v - bg[c]))) > 10) naoLiso++; }
    }
    if (resto > RESTO_MAX * tinta || naoLiso > NAO_LISO_MAX * fundo) return { empty: true, duvida: true, motivo: 'condicao-nao-ideal' };
  }
  // Teto de área (vale inclusive na borda da imagem): a limpeza nunca pinta mais que TETO_APAGADO vezes a caixa do texto lido. Crescer por traços
  // vizinhos é para pegar letra que o OCR não pegou, não para engolir arte ligada ao texto.
  if (nApagado > TETO_APAGADO * bbox[2] * bbox[3]) return { empty: true, duvida: true, motivo: 'apagado-maior-que-o-texto' };
  if (!edgeRect && nApagado > LIMITE_APAGADO * nInterior) return { empty: true, duvida: true, motivo: 'apagado-maior-que-o-balao' };
  const conferida = validarLimpeza({ reg, mask: ap.mask, vao, contorno, rw, rh, texto: [bbox[0] - rx, bbox[1] - ry, bbox[0] + bbox[2] - rx, bbox[1] + bbox[3] - ry] });
  if (conferida.motivo) return { empty: true, duvida: true, motivo: conferida.motivo };
  let covered = 0;
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const i = y * rw + x;
    if (!ap.mask[i]) continue;
    const o = ((ry + y) * W + rx + x) * 4, f = conferida.fill;
    patch[o] = Math.round(f[i * 3]); patch[o + 1] = Math.round(f[i * 3 + 1]); patch[o + 2] = Math.round(f[i * 3 + 2]); patch[o + 3] = 255;
    covered++;
  }

  // linhas de texto: faixas de linhas de pixels com tinta, juntando vãos pequenos (pingo do "i", acentos)
  const rows = []; for (let y = iy0; y < iy1; y++) { let any = false; for (let x = ix0; x < ix1 && !any; x++) any = ink[y * rw + x] === 1; rows.push(any); }
  const runs = []; rows.forEach((v, k) => { if (v) (runs.length && runs[runs.length - 1][1] === k ? (runs[runs.length - 1][1] = k + 1) : runs.push([k, k + 1])); });
  const tall = Math.max(...runs.map(([a, b]) => b - a));
  const lineRuns = runs.reduce((acc, r) => (acc.length && r[0] - acc[acc.length - 1][1] < 0.25 * tall ? (acc[acc.length - 1][1] = r[1], acc) : [...acc, [...r]]), []);
  const lines = lineRuns.length;
  const inkH = iy1 - iy0;
  const fontMax = Math.round(Math.min(80, Math.max(10, lines > 1 ? (inkH / lines) * 0.95 : inkH * 1.35)));

  const { box, perfil } = caixaEPerfil({ interior, rw, rh, rx, ry, ix0, ix1, iy0, iy1 });
  return { bg: hex(bg), ink: hex(inkRgb), lines, fontMax, covered, perfil, box };
}

// Onde escrever a tradução dentro de um miolo (máscara rw×rh em rx,ry) em volta do texto lido (ix0..iy1): caixa centrada e perfil do formato.
function caixaEPerfil({ interior, rw, rh, rx, ry, ix0, ix1, iy0, iy1 }) {
  // caixa da tradução: a maior caixa, centrada no texto, que cabe inteira no balão (largura até 1,6×, altura até 2,2×)
  const cx = (ix0 + ix1) / 2, cy = (iy0 + iy1) / 2, w0 = ix1 - ix0, h0 = iy1 - iy0;
  const fits = (w, h) => {
    const x0 = Math.round(cx - w / 2), x1 = Math.round(cx + w / 2), y0 = Math.round(cy - h / 2), y1 = Math.round(cy + h / 2);
    if (x0 < 0 || y0 < 0 || x1 > rw || y1 > rh) return false;
    for (let x = x0; x < x1; x += 3) if (!interior[y0 * rw + x] || !interior[(y1 - 1) * rw + x]) return false;
    for (let y = y0; y < y1; y += 3) if (!interior[y * rw + x0] || !interior[y * rw + x1 - 1]) return false;
    return interior[y0 * rw + x0] && interior[y0 * rw + x1 - 1] && interior[(y1 - 1) * rw + x0] && interior[(y1 - 1) * rw + x1 - 1] === 1;
  };
  const best = bestBox(fits, w0, h0, 1.6, 2.2);
  const bw = best.w * 0.96, bh = best.h * 0.96;
  // perfil do balão: para cada faixa de linhas, de onde a onde vai o miolo (sem contorno) em volta do centro. O encaixe do texto usa isto
  // para respeitar balão redondo, que não é retângulo.
  const perfil = [], passo = Math.max(2, Math.ceil(rh / 70)), cxi = Math.round(cx);
  const corre = (y) => {
    let x = cxi;
    for (let d = 0; d < 10 && !interior[y * rw + x]; d++) x = cxi + (d % 2 ? -((d + 1) >> 1) : (d >> 1) + 1);
    if (x < 0 || x >= rw || !interior[y * rw + x]) return null;
    let l = x, r = x;
    while (l > 0 && interior[y * rw + l - 1]) l--;
    while (r < rw - 1 && interior[y * rw + r + 1]) r++;
    return r - l >= 8 ? [l + 2, r - 2] : null;
  };
  for (const dir of [-1, 1]) for (let y = Math.round(cy); y >= 0 && y < rh; y += dir * passo) { const r = corre(y); if (!r) break; perfil.push([ry + y, rx + r[0], rx + r[1]]); }
  perfil.sort((a, b) => a[0] - b[0]);
  return { perfil, box: [Math.round(rx + cx - bw / 2), Math.round(ry + cy - bh / 2), Math.round(bw), Math.round(bh)] };
}

// Caixa e perfil de uma fala coberta por cobrirFundoLiso: o miolo é o que tem a cor do fundo ligado ao texto. A janela limitada impede que
// balões ligados (dois ou três) virem um só: cada fala fica perto do próprio texto.
export function formatoDoFundo({ rgb, W, H, bbox, cobertura, limite = null }) {
  const [bx, by, bw, bh] = bbox, mx = Math.round(0.35 * bw) + 20, my = Math.round(0.6 * bh) + 20;
  const rx = Math.max(0, bx - mx), ry = Math.max(0, by - my);
  const rw = Math.min(W, bx + bw + mx) - rx, rh = Math.min(H, by + bh + my) - ry, c = cobertura;
  const liso = new Uint8Array(rw * rh), interior = new Uint8Array(rw * rh), pilha = [];
  // balão detectado que não contém o texto é o de outra fala: não serve de limite
  if (limite) {
    const dx = Math.min(bx + bw, limite[0] + limite[2]) - Math.max(bx, limite[0]), dy = Math.min(by + bh, limite[1] + limite[3]) - Math.max(by, limite[1]);
    if (Math.max(0, dx) * Math.max(0, dy) < 0.8 * bw * bh) limite = null;
  }
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const j = ((ry + y) * W + rx + x) * 3, u = rx + x - c.x0, v = ry + y - c.y0;
    const coberto = u >= 0 && v >= 0 && u < c.rw && v < c.rh && c.alfa[v * c.rw + u];
    // contorno aberto: sem o limite do balão detectado, o miolo vazaria para a página branca
    if (limite && !coberto && (rx + x < limite[0] || ry + y < limite[1] || rx + x >= limite[0] + limite[2] || ry + y >= limite[1] + limite[3])) continue;
    if (coberto || (Math.abs(rgb[j] - c.cor[0]) <= 24 && Math.abs(rgb[j + 1] - c.cor[1]) <= 24 && Math.abs(rgb[j + 2] - c.cor[2]) <= 24)) liso[y * rw + x] = 1;
    if (coberto && liso[y * rw + x]) { interior[y * rw + x] = 1; pilha.push(y * rw + x); }
  }
  while (pilha.length) {
    const i = pilha.pop(), x = i % rw;
    for (const j of [x > 0 ? i - 1 : -1, x < rw - 1 ? i + 1 : -1, i - rw, i + rw]) if (j >= 0 && j < rw * rh && liso[j] && !interior[j]) { interior[j] = 1; pilha.push(j); }
  }
  // sem limite confiável, miolo que alcança a beira da janela vazou (contorno aberto): fica na área do próprio texto
  if (!limite) {
    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x += y === 0 || y === rh - 1 ? 1 : Math.max(1, rw - 1)) {
      if (interior[y * rw + x] && ((x === 0 && rx > 0) || (y === 0 && ry > 0) || (x === rw - 1 && rx + rw < W) || (y === rh - 1 && ry + rh < H))) return { box: [bx, by, bw, bh], perfil: [] };
    }
  }
  return caixaEPerfil({ interior, rw, rh, rx, ry, ix0: bx - rx, ix1: bx + bw - rx, iy0: by - ry, iy1: by + bh - ry });
}

// Algum pixel pintado? O patch só ganha pixel com alfa 255 e cor juntos, então basta achar um grupo de 4 bytes não nulo.
const temPixel = (patch) => { const u = new Uint32Array(patch.buffer, patch.byteOffset, patch.length >> 2); for (let i = 0; i < u.length; i++) if (u[i]) return true; return false; };

const upperRatio = (s) => { const l = s.replace(/[^\p{L}]/gu, ''); return l ? [...l].filter((c) => c === c.toUpperCase() && c !== c.toLowerCase()).length / l.length : 0; };

const AVISO_DE_SCAN = /read this (series|chapter)|only at:|read (it )?only (at|on)\b/i;
export function motivoSemConteudo(source, translation) {
  const chave = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (AVISO_DE_SCAN.test(source ?? '')) return 'anuncio';
  return !chave(translation) || chave(translation) === chave(source) ? 'sem-conteudo' : null;
}

// menos da metade das palavras existe: "Wb gin ow wd", não uma fala real lida com pouca confiança
const semPalavras = (t) => { const w = String(t ?? '').match(/[A-Za-z']{2,}/g) ?? []; return w.filter((x) => isWord(x.toLowerCase())).length < 0.5 * w.length; };

async function readJson(file) { return JSON.parse(await readFile(file, 'utf8')); }

// Balão cortado entre duas imagens: empilha as duas páginas (a de baixo logo depois da de cima, como no leitor), limpa
// o balão inteiro de uma vez e devolve cada metade para o patch da sua página. A caixa da tradução sai em coordenadas
// da página de cima e pode passar da borda dela (o leitor deixa o texto atravessar a emenda).
function cleanJoint({ A, B, bA, bB, textos, patches, autorizacao }) {
  const rgb = Buffer.concat([A.rgb, B.rgb]);
  const stacked = new Uint8Array(A.W * (A.H + B.H) * 4);
  // 1 px de sobreposição na emenda para os dois polígonos formarem uma região só
  const polyA = bA.polygon.map(([x, y]) => [x, y >= A.H - 2 ? A.H + 1 : y]);
  const polyB = bB.polygon.map(([x, y]) => [x, A.H + (y <= 2 ? -1 : y)]);
  // caixa do TEXTO nas duas imagens (não a do balão): é ela que limita o que pode ser apagado e protege o contorno
  const x0 = Math.min(...textos.map((b) => b[0])), x1 = Math.max(...textos.map((b) => b[0] + b[2]));
  const y0 = Math.min(...textos.map((b) => b[1])), y1 = Math.max(...textos.map((b) => b[1] + b[3]));
  const c = cleanUnit({ rgb, W: A.W, H: A.H + B.H, polygons: [polyA, polyB], bbox: [x0, y0, x1 - x0, y1 - y0], patch: stacked, autorizacao }); // todo o texto do balão, inclusive a linha da emenda
  if (c.empty) return c;
  const row = A.W * 4;
  const pa = (patches.get(A.file) ?? patches.set(A.file, new Uint8Array(A.H * row)).get(A.file));
  const pb = (patches.get(B.file) ?? patches.set(B.file, new Uint8Array(B.H * row)).get(B.file));
  for (let y = 0; y < A.H + B.H; y++) {
    const dst = y < A.H ? pa : pb, base = (y < A.H ? y : y - A.H) * row;
    for (let i = 0; i < row; i += 4) if (stacked[y * row + i + 3]) for (let k = 0; k < 4; k++) dst[base + i + k] = stacked[y * row + i + k];
  }
  return c;
}

// Lê 3 (balões), 4a (tipo da região) e 4b (tradução). Não refaz OCR nem tradução. Grava em outDir:
// render.json (o que fazer em cada fala) e limpeza/<página>.png (pixels apagados).
// `validador`: detector de balões por modelo (createDetectorDeBaloes). Não informado = usa o modelo instalado, se houver; null = sem modelo.
// `efeitosNaImagem` (ou a variável de ambiente EFEITOS_NA_IMAGEM=1): também desenha a tradução dos efeitos sonoros (THWACK, SWOOSH) por cima da arte. Padrão
// desligado: efeito sonoro não é fala e fica só no tooltip, com o motivo escrito.
export async function cleanChapter({ results3, ocrFile, translationFile, outDir, log = console.log, validador, efeitosNaImagem = process.env.EFEITOS_NA_IMAGEM === '1' }) {
  const results = await readJson(results3);
  const ocr = await readJson(ocrFile);
  const lang = normalizar(ocr.idioma);
  const translation = await readJson(translationFile);
  const base = path.dirname(results3);
  const ocrById = new Map(ocr.pages.flatMap((p) => p.units).map((u) => [u.id, u]));
  // nomes da obra (repetidos no capítulo ou no glossário): valem como palavra de verdade na autorização da limpeza
  const nomes = nomesDaObra([...ocrById.values()], await readJson(path.join(path.dirname(ocrFile), 'glossario.json')).catch(() => null));
  const trByFile = new Map();
  for (const u of translation.units) trByFile.set(u.file, [...(trByFile.get(u.file) ?? []), u]);
  await mkdir(path.join(outDir, 'limpeza'), { recursive: true });
  const stats = { units: 0, cleaned: 0, joined: 0, tooltip: 0, flagged: 0, forced: 0, duvida: 0, sobrepostas: 0, recusadas: {} };
  // As detecções do modelo normalmente já vêm gravadas na página pela Etapa 8 (`page.modelo`): reaproveita, sem carregar o modelo de novo.
  const gravado = results.pages.some((p) => p.modelo?.deteccoes);
  const detector = validador === undefined ? (gravado ? null : await createDetectorDeBaloes({ log })) : validador;
  const modo = modoDeAutorizacao({ modelo: Boolean(detector) || gravado, detectorDeTexto: results.pages.some((p) => p.texts?.some((t) => t.detector === 'det')) });
  if (modo === 'modelo') log(`Autorização da limpeza: balões validados pelo modelo ${detector?.nome ?? detector?.id ?? results.pages.find((p) => p.modelo)?.modelo?.nome}.`);
  else log(`AVISO: detector de balões por modelo não instalado; limpeza com evidência mais fraca (modo "${modo}"). Para instalar: node scripts/baixar-modelo-baloes.js`);

  const loaded = new Map(); // só as últimas páginas ficam na memória
  const load = async (page) => {
    if (!loaded.has(page.file)) {
      loaded.size > 2 && loaded.delete(loaded.keys().next().value);
      let r = null;
      if (!page.error && page.original) {
        const x = await sharp(path.resolve(base, page.original)).flatten({ background: '#fff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        if (x.info.width === page.width && x.info.height === page.height) r = { file: page.file, rgb: x.data, W: x.info.width, H: x.info.height };
      }
      loaded.set(page.file, r);
    }
    return loaded.get(page.file);
  };
  // Validação dos balões pelo modelo, uma vez por página (a página de baixo de um balão cortado também é consultada).
  const validacoes = new Map();
  const validacaoDe = async (pg) => {
    if (!pg || (!detector && !pg.modelo?.deteccoes)) return null;
    if (!validacoes.has(pg.file) && pg.modelo?.deteccoes) {
      const r = { deteccoes: pg.modelo.deteccoes, janelas: pg.modelo.janelas ?? 0, ms: pg.modelo.ms ?? 0 };
      validacoes.set(pg.file, { mapa: validarBaloes(pg.balloons, r.deteccoes), semPoligono: baloesSemPoligono(pg.balloons, r.deteccoes), ...r });
    }
    if (!validacoes.has(pg.file)) {
      const X = await load(pg);
      const r = X ? await detector.detectar(X.rgb, X.W, X.H, { onJanela: (i, n) => n > 1 && (i % 10 === 0 || i === n) && log(`${pg.file}: detector de balões, janela ${i}/${n}`) }) : { deteccoes: [], janelas: 0, ms: 0 };
      validacoes.set(pg.file, { mapa: validarBaloes(pg.balloons, r.deteccoes), semPoligono: baloesSemPoligono(pg.balloons, r.deteccoes), ...r });
    }
    return validacoes.get(pg.file);
  };
  // Fala cortada entre duas imagens e que NÃO será apagada: a sobreposição precisa das duas metades empilhadas. Só com a caixa da imagem de cima
  // a tradução era medida num resto de poucos pixels (ficava invisível) ou posta longe do texto. Coordenadas da imagem de cima; o leitor atravessa a emenda.
  const costurar = async (o, page, pi) => {
    const next = results.pages[pi + 1], j = o?.joinedWith;
    if (!j || !o.bbox || next?.number !== j.page) return null;
    const A = await load(page), B = A && await load(next);
    if (!B || B.W !== A.W) return null;
    const alvo = (next.texts ?? []).find((x) => x.id === j.textId);
    const meio = ([x, y, w, h], [bx, by, bw, bh]) => x + w / 2 >= bx && x + w / 2 <= bx + bw && y + h / 2 >= by && y + h / 2 <= by + bh;
    const baixo = (next.texts ?? []).filter((x) => x.bbox && (x === alvo || (j.balloonId != null && x.balloonId === j.balloonId)
      || (alvo?.baloesModeloId != null && x.baloesModeloId === alvo.baloesModeloId && !x.continues && !deOutroBalao(next.texts, x)) || (j.polygon && meio(x.bbox, j.bbox))));
    if (!baixo.length) return null;
    const caixas = [o.bbox, ...baixo.map(({ bbox: [x, y, w, h] }) => [x, A.H + y, w, h])];
    const x0 = Math.min(...caixas.map((b) => b[0])), y0 = Math.min(...caixas.map((b) => b[1]));
    const bbox = [x0, y0, Math.max(...caixas.map((b) => b[0] + b[2])) - x0, Math.max(...caixas.map((b) => b[1] + b[3])) - y0];
    return { rgb: Buffer.concat([A.rgb, B.rgb]), W: A.W, H: A.H + B.H, bbox };
  };
  const patches = new Map(); // arquivo da página → RGBA; a página de baixo de um balão cortado recebe pixels antes da sua vez
  const pages = [];
  for (const [pi, page] of results.pages.entries()) {
    const out = { number: page.number, file: page.file, patch: null, units: [] };
    pages.push(out);
    const falas = trByFile.get(page.file) ?? [], tPagina = Date.now();
    let feitasPag = 0;
    const andamento = () => progresso({ etapa: 'etapa6', feitas: pi, total: results.pages.length, pagina: pi + 1, falas: [Math.min(feitasPag + 1, falas.length), falas.length] });
    for (const t of falas) {
      // diz qual fala está sendo limpa ANTES de limpar: se parar aqui, o log mostra onde (lento ≠ travado)
      andamento();
      const tFala = Date.now(), area = (ocrById.get(t.id)?.bbox ?? []).slice(2).reduce((a, b) => a * b, 1);
      if (area > 2e6) log(`página ${pi + 1}/${results.pages.length}: fala ${feitasPag + 1}/${falas.length} com região grande (${Math.round(area / 1e3)} mil px), pode demorar`);
      stats.units++;
      try {
      const o = ocrById.get(t.id);
      const flag = t.status === 'erro' ? 'erro' : t.status === 'revisar' || o?.status === 'revisar' ? 'revisar' : 'ok';
      if (flag !== 'ok') stats.flagged++;
      // Etapa 5: a LIMPEZA e a EXIBIÇÃO são decisões separadas. `limpeza` diz se o original foi apagado e, se não, o motivo REAL; `exibicao` diz se a
      // tradução aparece na imagem. Recusar a limpeza nunca esconde a tradução: fala de diálogo traduzida é desenhada por cima do original
      // (modo 'texto', `sobreposto: true`, nenhum pixel alterado). Só fica sem tradução na imagem o que não é diálogo, é efeito sonoro, não tem tradução
      // ou não tem onde escrever, e então `exibicao.motivo` diz por quê. `reason` (categoria) e `motivo`/`detalhe` (específicos) continuam como o leitor conhecia.
      // Diálogo: balão, narração, texto do modelo e fala separada de balão que se toca. Texto solto (`free_text`) só conta se for uma FRASE lida com segurança
      // (2+ palavras, OCR ok): uma palavra solta sobre a arte é letreiro ou efeito, não fala, e fica no tooltip (exibicao.motivo 'texto-da-arte').
      const soltoFrase = Boolean(o && o.kind === 'free_text' && o.separadaDoBalao == null && (o.status === 'ok' || (o.joinedWith && o.confidence >= 90)) && (String(o.text ?? '').match(/\p{L}{2,}/gu) ?? []).length >= 2);
      const ehDialogo = Boolean(o && (['balloon', 'narration', 'model_text'].includes(o.kind) || o.separadaDoBalao != null || soltoFrase));
      const recusar = async (reason, motivo, detalhe, balloon = null) => {
        let f = flag;
        if (!detalhe && reason === 'fora-de-balao' && o?.separadaDoBalao != null) detalhe = 'fala separada de um balão que se toca: o polígono clássico não é só dela';
        if (reason === 'duvida') {
          stats.duvida++; stats.recusadas[motivo ?? '?'] = (stats.recusadas[motivo ?? '?'] ?? 0) + 1;
          if (f === 'ok' && MOTIVOS_DE_LEITURA.has(motivo)) { f = 'revisar'; stats.flagged++; }
        }
        const limpeza = { feita: false, categoria: reason, ...(motivo ? { motivo } : {}), ...(detalhe ? { detalhe } : {}), mensagem: mensagemDaLimpeza({ categoria: reason, motivo, detalhe }) };
        const base = { id: t.id, reason, ...(motivo ? { motivo } : {}), ...(detalhe ? { detalhe } : {}), limpeza };
        let semExibicao = ehDialogo ? null : 'texto-da-arte';
        if (ehDialogo) {
          const par = await costurar(o, page, pi);
          const A = par ?? await load(page);
          // Fala costurada enche o recipiente: se o polígono clássico junta balões ligados e há outra fala dentro dele, vale só o balão do modelo desta.
          const dividido = Boolean(balloon && o.joinedWith && falas.some((q) => {
            const b = q.id !== t.id && ocrById.get(q.id)?.bbox, [bx, by, bw, bh] = balloon.bbox;
            return b && b[0] + b[2] / 2 >= bx && b[0] + b[2] / 2 <= bx + bw && b[1] + b[3] / 2 >= by && b[1] + b[3] / 2 <= by + bh;
          }));
          const plano = A ? planejarSobreposicao({ unidade: par ? { ...o, bbox: par.bbox, balaoModelo: null } : o, pagina: page, rgb: A.rgb, W: A.W, H: A.H, recipiente: balloon && !dividido && !par ? { bbox: balloon.bbox, score: 1 } : null, incluirEfeitos: efeitosNaImagem || MOTIVOS_DA_CONFERENCIA.has(motivo) }) : { ok: false, motivo: 'regiao-invalida' };
          if (plano.ok) {
            if ((plano.suspeita || soltoFrase) && f === 'ok') { f = 'revisar'; stats.flagged++; } // frase solta sobre a arte: confira se é fala
            // texto sem balão: tira o original da frente (cobertura.js, só no patch; o botão "original" do leitor mostra de volta) e escreve no tamanho da letra
            const cob = !par && o.livre && o.bbox ? cobrirTextoLivre({ rgb: A.rgb, W: A.W, H: A.H, bbox: o.bbox, texto: o.text }) : { ok: false };
            // balão ou caixa de fundo liso: cobre o original e centraliza pelo formato do fundo
            // só quando a recusa é de COMO apagar (contorno, área, balões ligados); dúvida sobre a leitura ou sobre ser fala mantém o original
            // texto lido nas duas imagens fica de fora: a cobertura só alcança esta metade e o resto do inglês continuaria na outra
            const soMecanica = !par && new Set((o.blocos ?? []).map((b) => b.page)).size < 2 && !o.livre && o.bbox && f === 'ok' && o.status === 'ok' && !plano.suspeita && !MOTIVOS_DE_LEITURA.has(motivo) && motivo !== 'fundo-nao-liso' && motivo !== 'emenda-visivel' // fundo que não é liso: cor chapada deixaria um bloco visível
              && ((reason === 'duvida' && ['balloon', 'narration'].includes(o.kind)) || o.separadaDoBalao != null);
            // imagem vizinha só interessa se o texto está perto da emenda
            const perto = soMecanica && (o.bbox[1] < 60 || A.H - o.bbox[1] - o.bbox[3] < 60);
            const antes = perto ? (results.pages[pi - 1] ? await load(results.pages[pi - 1]) ?? undefined : null) : undefined;
            const depois = perto ? (results.pages[pi + 1] ? await load(results.pages[pi + 1]) ?? undefined : null) : undefined;
            const liso = soMecanica ? cobrirFundoLiso({ rgb: A.rgb, W: A.W, H: A.H, bbox: o.bbox, texto: o.text, confianca: o.confidence, antes, depois }) : { ok: false };
            let { box, fontMax } = plano, perfil = [], exibicaoLivre = null;
            { // a letra não passa muito do tamanho da original: maior, ela invade a fala vizinha e o inglês ao lado
              const alturas = medirLetras({ rgb: A.rgb, W: A.W, H: A.H, bbox: par?.bbox ?? o.bbox, texto: o.text })?.linhas.map((l) => l[3]).sort((x, y) => x - y);
              if (alturas?.length) fontMax = Math.min(fontMax, Math.round(Math.max(16, 1.3 * alturas[alturas.length >> 1])));
            }
            if (liso.ok) {
              pintarCobertura(patches.get(page.file) ?? patches.set(page.file, new Uint8Array(A.W * A.H * 4)).get(page.file), A.W, liso);
              ({ box, perfil } = formatoDoFundo({ rgb: A.rgb, W: A.W, H: A.H, bbox: o.bbox, cobertura: liso, limite: balloon?.bbox }));
              if (liso.letra) fontMax = Math.round(Math.min(80, Math.max(12, liso.letra * 1.3)));
              exibicaoLivre = { limpeza: { feita: true, categoria: 'fundo-liso', mensagem: 'O original foi coberto com a cor lisa do fundo (só no patch) e a tradução escrita no lugar.' }, sobreposto: false, forma: 'limpa-e-reescrita' };
            }
            if (cob.ok) {
              pintarCobertura(patches.get(page.file) ?? patches.set(page.file, new Uint8Array(A.W * A.H * 4)).get(page.file), A.W, cob);
              if (cob.letra) fontMax = Math.round(Math.min(120, Math.max(16, cob.letra * 1.3)));
              // a tradução fica na área que foi coberta (a do texto original, com pouca folga), não na caixa alargada da sobreposição
              const [bx, by, bw, bh] = o.bbox, bx0 = Math.max(0, Math.round(bx - 0.08 * bw)), by0 = Math.max(0, Math.round(by - 0.05 * bh));
              box = [bx0, by0, Math.min(A.W, Math.round(bx + 1.08 * bw)) - bx0, Math.min(A.H, Math.round(by + 1.05 * bh)) - by0];
              perfil = perfilDaCaixa(box); // com formato, o leitor não limita a letra pelo tamanho das falas de balão
              if (cob.modo === 'reconstruido') exibicaoLivre = { limpeza: { feita: true, categoria: 'fundo-reconstruido', mensagem: 'As letras originais foram cobertas com o fundo reconstruído (só no patch) e a tradução escrita no lugar.' }, sobreposto: false, forma: 'limpa-e-reescrita' };
            }
            if (exibicaoLivre) stats.cleaned++; else stats.sobrepostas++;
            if (cob.modo === 'placa') base.limpeza = { ...base.limpeza, mensagem: 'O fundo atrás deste texto é complexo demais para reconstruir: as linhas originais foram cobertas por uma placa suave (só no patch; o botão "original" mostra de volta).' };
            out.units.push({ ...base, ...(exibicaoLivre ? { limpeza: exibicaoLivre.limpeza } : {}), mode: 'texto', flag: f, join: null, sobreposto: !exibicaoLivre, autorizacao: { modo: exibicaoLivre ? exibicaoLivre.limpeza.categoria : 'sobreposicao', nivel: 'nenhum', limpeza: Boolean(exibicaoLivre) }, box, bg: null, ink: plano.ink, stroke: plano.stroke, fontMax, upper: upperRatio(t.source) >= 0.8, perfil,
              exibicao: { visivel: true, forma: exibicaoLivre?.forma ?? 'sobreposta', mensagem: mensagemDaExibicao(exibicaoLivre?.forma ?? 'sobreposta'), ...(plano.suspeita ? { aviso: `leitura suspeita (${plano.suspeita.motivo}: ${plano.suspeita.detalhe}): a tradução pode estar errada, revise` } : soltoFrase ? { aviso: 'texto fora de balão traduzido por cima: confira se é fala' } : {}) } });
            return;
          }
          semExibicao = plano.motivo;
        }
        stats.tooltip++;
        out.units.push({ ...base, mode: 'tooltip', flag: f, exibicao: { visivel: false, forma: 'nenhuma', motivo: semExibicao, mensagem: mensagemDaExibicao('nenhuma', SEM_EXIBICAO[semExibicao] ?? semExibicao) } });
      };
      if (t.status === 'copiado') { out.units.push({ id: t.id, mode: 'nenhum', flag, limpeza: { feita: false, categoria: 'copiado', mensagem: 'Sem letras no idioma de origem: nada para apagar.' }, exibicao: { visivel: true, forma: 'copiada', mensagem: mensagemDaExibicao('copiada') } }); continue; }
      if (t.status === 'erro' || !t.translation) {
        stats.tooltip++;
        out.units.push({ id: t.id, mode: 'tooltip', flag, reason: 'erro', limpeza: { feita: false, categoria: 'erro', mensagem: 'Sem tradução: não há o que escrever, e o original foi mantido.' }, exibicao: { visivel: false, forma: 'nenhuma', motivo: 'sem-traducao', mensagem: mensagemDaExibicao('nenhuma', SEM_EXIBICAO['sem-traducao']) } });
        continue;
      }
      // Nada a dizer (tradução sem letras ou igual ao que foi lido, normalmente lixo do OCR) ou aviso do site de scan: não se escreve por cima, o original fica.
      const semConteudo = motivoSemConteudo(t.source, t.translation) ?? (o && o.status !== 'ok' && o.engine !== 'pontos' && !o.edited && o.confidence < 40 && semPalavras(o.text) ? 'leitura-ilegivel' : null);
      if (semConteudo) {
        stats.tooltip++; if (flag === 'ok') stats.flagged++;
        out.units.push({ id: t.id, mode: 'tooltip', flag: 'revisar', reason: semConteudo, limpeza: { feita: false, categoria: semConteudo, mensagem: 'Original mantido.' }, exibicao: { visivel: false, forma: 'nenhuma', motivo: semConteudo, mensagem: mensagemDaExibicao('nenhuma', SEM_EXIBICAO[semConteudo]) } });
        continue;
      }
      // Só se apaga dentro de balão (+ margem): a região lida tem de pertencer a um balão detectado e validado. Fora disso, ou na dúvida, o original fica
      // como está (nenhum pixel é pintado) e a tradução é desenhada por cima. A limpeza "à força" (cleanForce) vale só para fala de balão cuja limpeza
      // fina falhou, e nunca sai da caixa do texto lido.
      let aut = null; // recibo de autorizarLimpeza (definido adiante, antes de qualquer limpeza)
      const resumoAut = () => ({ modo: aut.modo, nivel: aut.nivel, evidencias: aut.evidencias });
      const force = async (reason, balloon) => {
        if (aut?.rigorosa) return recusar('duvida', 'condicao-nao-ideal', undefined, balloon);
        const A = balloon && o?.bbox && await load(page);
        if (!A) return recusar(reason, undefined, undefined, balloon);
        if (!caixaNoBalao(balloon, o.bbox, { W: A.W, H: A.H })) return recusar(reason, 'caixa-fora-do-balao', undefined, balloon); // a caixa inteira tem de estar no balão (+MARGEM px), não só o centro
        const patch = patches.get(page.file) ?? patches.set(page.file, new Uint8Array(A.W * A.H * 4)).get(page.file);
        const c = cleanForce({ rgb: A.rgb, W: A.W, H: A.H, bbox: o.bbox, patch, lineHint: String(o.text ?? '').split('\n').filter(Boolean).length || 1, autorizacao: aut });
        if (c.empty) return recusar(reason, undefined, undefined, balloon);
        stats.cleaned++; stats.forced++;
        out.units.push({ id: t.id, mode: 'texto', flag, join: null, reason, limpeza: { feita: true, forcada: true, categoria: reason, mensagem: 'O original foi apagado só dentro da caixa do texto lido (limpeza forçada) e a tradução escrita no lugar.' }, exibicao: { visivel: true, forma: 'limpa-e-reescrita', mensagem: mensagemDaExibicao('limpa-e-reescrita') }, autorizacao: resumoAut(), box: c.box, bg: c.bg, ink: c.ink, stroke: c.stroke, fontMax: c.fontMax, lines: c.lines, upper: upperRatio(t.source) >= 0.8 });
      };
      if (o?.kind === 'model_text' && o.balloonId == null) { // texto do modelo: limpeza só no fundo liso, dentro da caixa lida (ver autorizarLimpezaTextoModelo)
        const A = await load(page);
        aut = A ? autorizarLimpezaTextoModelo({ nomes, unidade: o, traducao: t, modo, lang, W: A.W, H: A.H }) : { ok: false };
        if (!aut.ok) { if (aut.motivo && aut.motivo !== 'fora-de-balao') await recusar('duvida', aut.motivo, aut.detalhe); else await recusar('fora-de-balao', undefined, aut.detalhe); continue; }
        const patch = patches.get(page.file) ?? patches.set(page.file, new Uint8Array(A.W * A.H * 4)).get(page.file);
        const c = cleanForce({ rgb: A.rgb, W: A.W, H: A.H, bbox: o.bbox, patch, lineHint: String(o.text ?? '').split('\n').filter(Boolean).length || 1, autorizacao: aut, soPlano: true });
        if (c.empty) { await recusar('fora-de-balao', undefined, `limpeza do texto do modelo recusada: ${c.reason}`); continue; }
        stats.cleaned++; stats.forced++;
        out.units.push({ id: t.id, mode: 'texto', flag, join: null, reason: 'texto-do-modelo', limpeza: { feita: true, forcada: true, categoria: 'texto-do-modelo', mensagem: 'O original foi apagado só dentro da caixa do texto lido, sobre fundo liso dentro do balão do modelo, e a tradução escrita no lugar.' }, exibicao: { visivel: true, forma: 'limpa-e-reescrita', mensagem: mensagemDaExibicao('limpa-e-reescrita') }, autorizacao: resumoAut(), box: c.box, bg: c.bg, ink: c.ink, stroke: c.stroke, fontMax: c.fontMax, lines: c.lines, upper: upperRatio(t.source) >= 0.8 });
        continue;
      }
      if (!o || !['balloon', 'narration'].includes(o.kind) || o.balloonId == null) { await recusar('fora-de-balao'); continue; } // sem balão clássico: o modelo e as falas separadas também caem aqui
      const balloon = page.balloons.find((b) => b.id === o.balloonId);
      const A = await load(page);
      if (!balloon || !A) { await recusar('sem-balao'); continue; }
      // Portão único (autorizacao.js): balão validado por evidência independente do OCR + texto legível. Sem isso nada é apagado: o original
      // fica e a tradução vai para o tooltip. A limpeza só enxerga `balaoAut`, o polígono já recortado pelo que foi autorizado.
      aut = autorizarLimpeza({ unidade: o, traducao: t, balao: balloon, validacao: (await validacaoDe(page))?.mapa, modo, lang, textosDaPagina: page.texts ?? [], nomes });
      if (!aut.ok) { await recusar('duvida', aut.motivo, aut.detalhe, balloon); continue; }
      const balaoAut = { ...balloon, polygon: aut.regiao.polygon };
      let c, join = null;
      if (o.joinedWith && aut.rigorosa) { await recusar('duvida', 'condicao-nao-ideal', undefined, balloon); continue; } // emenda roía o contorno
      if (o.joinedWith) {
        // balão cortado: a outra metade tem de ser o balão da página seguinte, com a mesma largura
        const next = results.pages[pi + 1];
        const bId = o.joinedWith.balloonId ?? next?.texts?.find((x) => x.id === o.joinedWith.textId)?.balloonId;
        const bB = next?.number === o.joinedWith.page && (o.joinedWith.polygon ? { id: bId, polygon: o.joinedWith.polygon, bbox: o.joinedWith.bbox } : next.balloons.find((b) => b.id === bId));
        const B = bB && (await load(next));
        if (!B || B.W !== A.W) { await force('emenda', balaoAut); continue; }
        const metade = autorizarMetadeSeguinte({ balao: bB, virtual: Boolean(o.joinedWith.polygon), validacao: (await validacaoDe(next))?.mapa, modo });
        if (!metade.ok) { await recusar('duvida', metade.motivo, undefined, balloon); continue; }
        const textosB = (next.texts ?? []).filter((x) => x.bbox && (x.id === o.joinedWith.textId || x.balloonId === bB.id)).map(({ bbox: [x, y, w, h] }) => [x, A.H + y, w, h]);
        if (!textosB.length) { await recusar('duvida', 'condicao-nao-ideal', undefined, balloon); continue; }
        c = cleanJoint({ A, B, bA: balaoAut, bB: { ...bB, polygon: metade.polygon }, textos: [o.bbox, ...textosB], patches, autorizacao: aut });
        join = { file: next.file, balloonId: bB.id };
      } else {
        const patch = patches.get(page.file) ?? patches.set(page.file, new Uint8Array(A.W * A.H * 4)).get(page.file);
        c = cleanUnit({ rgb: A.rgb, W: A.W, H: A.H, polygon: balaoAut.polygon, bbox: o.bbox, patch, autorizacao: aut });
      }
      if (c.empty) { if (c.duvida) await recusar('duvida', c.motivo, undefined, balloon); else await force('sem-tinta', balaoAut); continue; }
      stats.cleaned++;
      if (join) stats.joined++;
      out.units.push({ id: t.id, mode: o.kind === 'narration' ? 'narracao' : 'balao', flag, join, limpeza: { feita: true, mensagem: 'O original foi apagado e a tradução escrita no lugar.' }, exibicao: { visivel: true, forma: 'limpa-e-reescrita', mensagem: mensagemDaExibicao('limpa-e-reescrita') }, autorizacao: resumoAut(), box: c.box, perfil: c.perfil, bg: c.bg, ink: c.ink, fontMax: c.fontMax, lines: c.lines, upper: upperRatio(t.source) >= 0.8 });
      } finally { // todo `continue` acima passa por aqui
        feitasPag++;
        if (Date.now() - tFala > 5000) log(`página ${pi + 1}/${results.pages.length}: fala ${feitasPag}/${falas.length} levou ${((Date.now() - tFala) / 1000).toFixed(1)} s`);
      }
    }
    // Etapa 2: estilo das letras originais (escolhe a fonte no leitor) e, onde o original continua na imagem, a tarja que o cobre na leitura
    for (const u of out.units) {
      const o = ocrById.get(u.id), A = o?.bbox && ['balao', 'narracao', 'texto'].includes(u.mode) && (await load(page));
      if (!A) continue;
      const par = await costurar(o, page, pi), M = par ?? A;
      const m = medirLetras({ rgb: M.rgb, W: M.W, H: M.H, bbox: par ? par.bbox : o.bbox, texto: o.text });
      u.estilo = classificarEstilo(m, o.text);
      if (u.mode === 'texto') u.ink = corDaLetra(m, u.stroke) ?? u.ink;
      // original mantido na imagem (limpeza recusada ou duvidosa): a tarja cobre as linhas dele; o botão de idioma mostra o original
      if (u.sobreposto) u.tarja = tarjaDoOriginal(m, M);
    }
    // a página só recebe pixels de si mesma e da anterior; ao terminar esta, o patch dela está completo
    const patch = patches.get(page.file);
    if (patch && temPixel(patch)) {
      const A = await load(page);
      out.patch = `${page.base}.png`;
      await sharp(Buffer.from(patch.buffer), { raw: { width: A.W, height: A.H, channels: 4 } }).png({ compressionLevel: 9 }).toFile(path.join(outDir, 'limpeza', out.patch));
    }
    patches.delete(page.file);
    progresso({ etapa: 'etapa6', feitas: pi + 1, total: results.pages.length });
    if (Date.now() - tPagina > 10000) log(`página ${pi + 1}/${results.pages.length}: ${falas.length} fala(s) em ${((Date.now() - tPagina) / 1000).toFixed(1)} s`);
  }
  const doc = { generatedAt: new Date().toISOString(), modo, detector: detector ? { id: detector.id, nome: detector.nome, sha256: detector.sha256 } : (gravado ? results.pages.find((p) => p.modelo)?.modelo && { id: results.pages.find((p) => p.modelo).modelo.id, nome: results.pages.find((p) => p.modelo).modelo.nome, sha256: results.pages.find((p) => p.modelo).modelo.sha256 } : null), stats, pages };
  if (detector || gravado) {
    for (const pg of results.pages) if (pg.modelo?.deteccoes) await validacaoDe(pg); // detecções já gravadas: entram no resumo mesmo sem fala nenhuma na página
    const resumo = results.pages.filter((pg) => validacoes.has(pg.file)).map((pg) => { const v = validacoes.get(pg.file); return { file: pg.file, janelas: v.janelas, ms: v.ms, deteccoes: v.deteccoes, baloes: pg.balloons.map((b) => ({ id: b.id, kind: b.kind, ...v.mapa.get(b.id) })), modeloSemPoligono: v.semPoligono }; });
    await writeFile(path.join(outDir, 'validacao.json'), JSON.stringify({ generatedAt: doc.generatedAt, detector: doc.detector, pages: resumo }));
    await detector?.close?.();
  }
  await writeFile(path.join(outDir, 'render.json'), JSON.stringify(doc, null, 2));
  log(`${stats.units} falas: ${stats.cleaned} escritas (${stats.joined} balões cortados entre imagens, ${stats.free ?? 0} textos soltos, ${stats.forced} escritas à força), ${stats.sobrepostas} traduzidas por cima do original sem limpeza (${stats.duvida} limpezas recusadas por dúvida na leitura), ${stats.tooltip} sem tradução na imagem (só tooltip: efeito sonoro, sem tradução ou sem localização), ${stats.flagged} marcadas (revisar/erro) → ${path.join(outDir, 'render.json')}`);
  return doc;
}
