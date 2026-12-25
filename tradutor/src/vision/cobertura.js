// Texto sem balão: tira o original da frente da tradução, mexendo só onde há texto. Duas saídas, nunca um retângulo grande à toa:
//  - 'reconstruido': o fundo é previsível (o anel em volta das letras, refeito a partir do que está mais longe, bate com a imagem real):
//    só as letras e o contorno/brilho delas são refeitos.
//  - 'placa': não dá para refazer com segurança: uma placa translúcida, de borda suave, na cor do entorno, só sobre as linhas do texto.
// Nada é escrito na imagem original: o resultado vai para o patch da página. Logotipo e letreiro (não são frase) não recebem nada.
import { dilate } from './clean.js';
import { inpaint } from './clean-free.js';
import { filtro } from './apagar.js';
import { ANUNCIO } from './texto-livre.js';

const RAIOS = [5, 9, 13, 19, 26, 34];   // folga em volta do traço para engolir contorno e brilho
const ANEL = 9;
const ERRO_PIXEL = 22;          // diferença (0-255) a partir da qual o pixel do anel "não era previsível"
const MAX_ERRO_ANEL = 0.05;
const MAX_SOBRA = 0.03;         // traço que pode sobrar dentro da caixa (senão fica inglês misturado)
const MAX_MASCARA = 0.75;
const ALFA_PLACA = 1, BORDA_PLACA = 8;       // máscara maior que isso da zona não é letra, é arte
// Só frase (pontuação final ou 4+ palavras): logotipo e letreiro (arte) não são apagados.
const FRASE = /[.!?…\]]["'”’)]*$/;

// Fala de balão ou caixa cuja limpeza foi recusada: cobre o original SÓ se o fundo em volta das letras for liso (uma cor).
// Não reconstrói nada: degradê, textura, ou arte dentro da caixa = recusa, e a fala continua só sobreposta.
const EMENDA = 40;              // px até a borda da imagem em que a fala pode continuar na imagem vizinha
const TOL = 24;                 // diferença (0-255) até a qual o pixel é "fundo"
const HALO = 6;                 // contorno suave e brilho em volta da letra
const MIN_LISO = 0.985;         // fração do que não é letra nem arte que precisa ser da cor do fundo
const MAX_ARTE_DENTRO = 0.004;  // tinta de arte tolerada dentro da caixa lida (letra grudada no contorno cai aqui)
// antes/depois: imagem vizinha ({ rgb, W, H }) para saber se a fala continua nela; null = não há; undefined = não se sabe (recusa na emenda).
export function cobrirFundoLiso({ rgb, W, H, bbox, texto, confianca = 0, antes, depois }) {
  const t = String(texto ?? '');
  if (ANUNCIO.test(t) || confianca < 55 || (t.match(/\p{L}/gu) ?? []).length < 2) return { ok: false, motivo: 'leitura' };
  const [bx, by, bw, bh] = bbox, pad = 8, margem = 24;
  const x0 = Math.max(0, bx - margem), y0 = Math.max(0, by - margem);
  const rw = Math.min(W, bx + bw + margem) - x0, rh = Math.min(H, by + bh + margem) - y0, n = rw * rh;
  const px = (i) => ((y0 + ((i / rw) | 0)) * W + x0 + (i % rw)) * 3;
  const dentro = (i, p) => { const x = x0 + (i % rw), y = y0 + ((i / rw) | 0); return x >= bx - p && x < bx + bw + p && y >= by - p && y < by + bh + p; };
  // cor do fundo: a mais frequente dentro da caixa lida
  const hist = new Map();
  for (let i = 0; i < n; i++) if (dentro(i, 0)) {
    const j = px(i), k = ((rgb[j] >> 4) << 8) | ((rgb[j + 1] >> 4) << 4) | (rgb[j + 2] >> 4);
    const h = hist.get(k) ?? hist.set(k, [0, 0, 0, 0]).get(k);
    h[0]++; h[1] += rgb[j]; h[2] += rgb[j + 1]; h[3] += rgb[j + 2];
  }
  if (!hist.size) return { ok: false, motivo: 'leitura' };
  const moda = [...hist.values()].reduce((a, b) => (b[0] > a[0] ? b : a));
  // o valor exato mais frequente, não a média: o contorno suave das letras puxaria a cor e o remendo apareceria
  const media = [1, 2, 3].map((c) => moda[c] / moda[0]), exato = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let i = 0; i < n; i++) if (dentro(i, 0)) { const j = px(i); if (media.every((m, c) => Math.abs(rgb[j + c] - m) <= 16)) for (let c = 0; c < 3; c++) exato[c][rgb[j + c]]++; }
  const cor = exato.map((h) => h.indexOf(h.reduce((a, v) => Math.max(a, v), 0)));
  const tinta = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const j = px(i); if (Math.max(Math.abs(rgb[j] - cor[0]), Math.abs(rgb[j + 1] - cor[1]), Math.abs(rgb[j + 2] - cor[2])) > TOL) tinta[i] = 1; }
  // peça de tinta que toca a borda da região ou sai da caixa é contorno/arte; o resto é letra
  const letra = new Uint8Array(n), arte = new Uint8Array(n), visto = new Uint8Array(n), pilha = [];
  const glifos = [], pecas = [];          // altura das letras; caixa de cada peça de arte
  for (let s = 0; s < n; s++) {
    if (!tinta[s] || visto[s]) continue;
    const comp = []; let saiu = 0, borda = false, ex = rw, ey = rh, dx1 = 0, dy1 = 0;
    visto[s] = 1; pilha.push(s);
    while (pilha.length) {
      const i = pilha.pop(), x = i % rw, y = (i / rw) | 0;
      comp.push(i); if (!dentro(i, pad)) saiu++;
      ex = Math.min(ex, x); ey = Math.min(ey, y); dx1 = Math.max(dx1, x); dy1 = Math.max(dy1, y);
      // borda da região, não da imagem: texto cortado na emenda entre duas páginas continua sendo letra
      if ((x === 0 && x0 > 0) || (y === 0 && y0 > 0) || (x === rw - 1 && x0 + rw < W) || (y === rh - 1 && y0 + rh < H)) borda = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const u = x + dx, v = y + dy, j = v * rw + u;
        if (u >= 0 && v >= 0 && u < rw && v < rh && tinta[j] && !visto[j]) { visto[j] = 1; pilha.push(j); }
      }
    }
    const destino = borda || saiu > 0.1 * comp.length ? arte : letra;
    for (const i of comp) destino[i] = 1;
    if (destino === letra) { if (dy1 - ey >= 5) glifos.push([ex, ey, dx1, dy1]); }
    else if (!borda) pecas.push([ex, ey, dx1, dy1, comp.length]);   // o que sai da região é contorno do balão, não letra solta
  }
  if (!letra.includes(1)) return { ok: false, motivo: 'sem-letra' };
  // Letra grudada no contorno vira "arte" e sobraria na tela: recusa se há arte no meio da caixa ou dentro de uma linha de texto.
  // Contorno de balão passando só pelos cantos da caixa lida não conta.
  const conta = (ax, ay, bx2, by2) => { let c = 0; for (let y = Math.max(0, ay); y < Math.min(rh, by2); y++) for (let x = Math.max(0, ax); x < Math.min(rw, bx2); x++) c += arte[y * rw + x]; return c; };
  const cx = bx - x0, cy = by - y0;
  if (conta(cx + (0.2 * bw) | 0, cy + (0.15 * bh) | 0, cx + (0.8 * bw) | 0, cy + (0.85 * bh) | 0) > MAX_ARTE_DENTRO * 0.42 * bw * bh) return { ok: false, motivo: 'arte-na-caixa' };
  // altura de uma letra (não da linha: linhas podem se emendar numa faixa só)
  const hg = glifos.map((g) => g[3] - g[1] + 1).sort((a, b) => a - b)[glifos.length >> 1] ?? 12;
  const folga = Math.max(4, Math.round(0.35 * hg));
  // pedaço de "arte" com tamanho de letra ao lado do texto: palavra cortada pela caixa lida ou linha que ficou fora dela
  if (glifos.length) {
    const tx0 = Math.min(...glifos.map((g) => g[0])), ty0 = Math.min(...glifos.map((g) => g[1])), tx1 = Math.max(...glifos.map((g) => g[2])), ty1 = Math.max(...glifos.map((g) => g[3]));
    if (pecas.some(([a, b, c2, d2, area]) => d2 - b + 1 <= 1.4 * hg && d2 - b + 1 >= 0.5 * hg && c2 - a + 1 <= 3 * hg && area >= 0.08 * hg * hg
      && a <= tx1 + hg && c2 >= tx0 - hg && b <= ty1 + hg && d2 >= ty0 - hg)) return { ok: false, motivo: 'arte-na-caixa' };
  }
  const alturas = [];
  for (let y = 0, ini = -1, e = rw, d = -1; y <= rh; y++) {
    let tem = false;
    if (y < rh) for (let x = 0; x < rw; x++) if (letra[y * rw + x]) { tem = true; e = Math.min(e, x); d = Math.max(d, x); }
    if (tem) { if (ini < 0) ini = y; continue; }
    if (ini >= 0) { const alt = y - ini; if (alt >= 8) alturas.push(alt);
      if (alt >= 8 && conta(e - folga, ini, d + 1 + folga, y) > MAX_ARTE_DENTRO * alt * (d - e)) return { ok: false, motivo: 'arte-na-caixa' }; }
    ini = -1; e = rw; d = -1;
  }
  // texto que continua na imagem vizinha (balão cortado na emenda): apagar só a metade de cá deixaria meia frase em inglês
  const perto = 2 * Math.min(60, bh);
  if ((H - (by + bh) < perto && conta(cx + (0.2 * bw) | 0, cy + bh + pad, cx + (0.8 * bw) | 0, H - y0)) || (by < perto && conta(cx + (0.2 * bw) | 0, -y0, cx + (0.8 * bw) | 0, cy - pad))) return { ok: false, motivo: 'texto-cortado' };
  // o mesmo quando o texto lido encosta na emenda e o fundo do balão segue até a última (ou primeira) linha da imagem
  const segue = (y) => { let ok = 0, t2 = 0; for (let x = Math.ceil(bx + 0.2 * bw); x < bx + 0.8 * bw && x < W; x++, t2++) { const j = (y * W + x) * 3; if (Math.max(Math.abs(rgb[j] - cor[0]), Math.abs(rgb[j + 1] - cor[1]), Math.abs(rgb[j + 2] - cor[2])) <= TOL) ok++; } return ok > 0.6 * t2; };
  // Só é corte se o balão segue para a imagem vizinha E há tinta lá, a menos de uma linha do texto daqui (letra fatiada conta como tinta).
  const continua = (vizinha, vao, emCima) => {
    if (vizinha === null) return false;
    if (!vizinha || vizinha.W !== W) return true;
    const alcance = Math.min(vizinha.H, Math.max(8, Math.round(1.6 * hg) - vao));
    let tintas = 0, total = 0;
    for (let k = 0; k < alcance; k++) { const y = emCima ? vizinha.H - 1 - k : k; for (let x = Math.ceil(bx + 0.2 * bw); x < bx + 0.8 * bw && x < W; x++, total++) { const j = (y * W + x) * 3; if (Math.max(Math.abs(vizinha.rgb[j] - cor[0]), Math.abs(vizinha.rgb[j + 1] - cor[1]), Math.abs(vizinha.rgb[j + 2] - cor[2])) > TOL) tintas++; } }
    return tintas > 0.01 * total;
  };
  const fatiada = (y) => { for (let x = Math.max(0, bx - x0); x < Math.min(rw, bx + bw - x0); x++) if (letra[(y - y0) * rw + x]) return true; return false; };
  const corte = (vao, y, viz, emCima) => vao < EMENDA && ((y >= y0 && y < y0 + rh && fatiada(y)) || (segue(y) && continua(viz, vao, emCima)));
  if (corte(H - (by + bh), H - 1, depois, false) || corte(by, 0, antes, true)) return { ok: false, motivo: 'texto-cortado' };
  const protegido = dilate(arte, rw, rh, 2);
  const mask = dilate(letra, rw, rh, HALO).map((v, i) => (v && !protegido[i] ? 1 : 0));
  let resto = 0, liso = 0;
  for (let i = 0; i < n; i++) if (dentro(i, pad) && !mask[i] && !protegido[i]) { resto++; if (!tinta[i]) liso++; }
  // fundo medido também rente às letras, onde um degradê apareceria
  if (!resto || liso < MIN_LISO * resto) return { ok: false, motivo: 'fundo-nao-liso' };
  let anel = 0, igual = 0;
  const fora = dilate(mask, rw, rh, 3);
  for (let i = 0; i < n; i++) if (fora[i] && !mask[i] && !protegido[i]) { const j = px(i); anel++; if (Math.max(Math.abs(rgb[j] - cor[0]), Math.abs(rgb[j + 1] - cor[1]), Math.abs(rgb[j + 2] - cor[2])) <= 8) igual++; }
  if (anel && igual < 0.97 * anel) return { ok: false, motivo: 'fundo-nao-liso' };
  const fill = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) fill.set(cor, i * 3);
  const letraAlta = alturas.sort((a, b) => a - b)[alturas.length >> 1] ?? 0;
  return { ok: true, x0, y0, rw, rh, letra: letraAlta, alfa: Uint8Array.from(mask, (v) => v * 255), fill, cor };
}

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
