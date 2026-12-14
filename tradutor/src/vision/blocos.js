// Balão com mais de um bloco de texto (balões ligados, fala em partes): separa os blocos do original, reparte a tradução entre eles
// e diz onde cada pedaço deve ser escrito. Tudo é conservador: qualquer dúvida devolve null e a fala fica como sempre foi (uma tradução só).
//
//   blocosDaLeitura(palavras, mapa)       Etapa 4a: palavras do Tesseract (com caixa) → blocos { page, bbox, linha, text } na ordem de leitura
//   alinharTraducao(blocos, traducao)     Etapa leitor: tradução inteira → um pedaço por bloco, cortando só onde o original corta
//   blocosDeRender(fala, render, paginas) monta render.blocos (página, caixa, texto, fonte) ou devolve null

import { isWord } from '../ocr/lexicon.js';

const MAX_BLOCOS = 4;
const letras = (s) => (String(s).match(/[A-Za-zÀ-ÿ]/g) ?? []).length;
const mediana = (v) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
const uniao = (caixas) => {
  const x0 = Math.min(...caixas.map((b) => b[0])), y0 = Math.min(...caixas.map((b) => b[1]));
  return [x0, y0, Math.max(...caixas.map((b) => b[0] + b[2])) - x0, Math.max(...caixas.map((b) => b[1] + b[3])) - y0];
};
const valida = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[2] > 0 && b[3] > 0;

// Palavras → linhas (sobreposição vertical) → trechos (uma linha partida em dois quando há um vão largo) → blocos (trechos empilhados e próximos).
// `mapa(x, y)` leva um ponto da imagem lida para { page, x, y } da página; devolve null se o ponto não pode ser localizado.
export function blocosDaLeitura(palavras, mapa) {
  const todas = (palavras ?? []).filter((w) => valida(w.box));
  if (todas.length < 2 || todas.length !== (palavras ?? []).length) return null;
  const alturaTipica = mediana(todas.filter((w) => letras(w.text) >= 2).map((w) => w.box[3]));
  if (!alturaTipica) return null;
  // arte e contorno que o Tesseract leu como letra ("FORE", "ALL" nas nuvens, "I" minúsculo): corpo muito diferente do texto da fala
  const ws = todas.filter((w) => w.box[3] >= 0.5 * alturaTipica && w.box[3] <= 1.7 * alturaTipica && (w.conf ?? 100) >= 25);
  const reais = ws.filter((w) => letras(w.text) >= 2);
  if (reais.length < 2) return null;
  // linhas
  const linhas = [];
  for (const w of [...ws].sort((a, b) => a.box[1] + a.box[3] / 2 - (b.box[1] + b.box[3] / 2))) {
    const cy = w.box[1] + w.box[3] / 2;
    const l = linhas.find((q) => cy >= q.y0 && cy <= q.y1);
    if (l) { l.ws.push(w); l.y0 = Math.min(l.y0, w.box[1]); l.y1 = Math.max(l.y1, w.box[1] + w.box[3]); } else linhas.push({ ws: [w], y0: w.box[1], y1: w.box[1] + w.box[3] });
  }
  // trechos: dentro da linha, um vão maior que 2,5 alturas separa dois blocos lado a lado
  const trechos = [];
  for (const l of linhas) {
    const o = l.ws.sort((a, b) => a.box[0] - b.box[0]);
    let atual = [o[0]];
    for (const w of o.slice(1)) {
      const fim = Math.max(...atual.map((q) => q.box[0] + q.box[2]));
      if (w.box[0] - fim > 2.5 * alturaTipica) { trechos.push(atual); atual = [w]; } else atual.push(w);
    }
    trechos.push(atual);
  }
  const info = trechos.map((ws2) => ({ ws: ws2, box: uniao(ws2.map((w) => w.box)) }));
  info.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  // blocos: trecho que continua o de cima (vão curto e sobreposição horizontal) entra no mesmo bloco
  const blocos = [];
  for (const t of info) {
    const h = Math.min(t.box[3], alturaTipica * 1.6);
    const dono = blocos.find((b) => {
      const u = b.box;
      const vao = t.box[1] - (u[1] + u[3]);
      const ox = Math.min(t.box[0] + t.box[2], u[0] + u[2]) - Math.max(t.box[0], u[0]);
      return vao <= 1.0 * h && vao >= -0.6 * h && ox > 0.15 * Math.min(t.box[2], u[2]);
    });
    if (dono) { dono.ts.push(t); dono.box = uniao([dono.box, t.box]); } else blocos.push({ ts: [t], box: t.box });
  }
  if (blocos.length < 2 || blocos.length > MAX_BLOCOS) return null;
  // bloco sem palavra de verdade (resto de contorno, "|") não é bloco: as palavras dele ficam no texto do vizinho mais próximo, sem entrar na caixa
  // bloco de verdade: pelo menos 2 palavras e 6 letras, e a maioria das palavras existe em inglês (senão é arte/ruído lido como letra)
  const real = (b) => {
    const pal = b.ts.flatMap((t) => t.ws).filter((w) => letras(w.text) >= 2);
    const boas = pal.filter((w) => isWord(w.text.replace(/[^A-Za-z']/g, '').toLowerCase()));
    return pal.length >= 2 && pal.reduce((n, w) => n + letras(w.text), 0) >= 6 && boas.length >= 0.7 * pal.length;
  };
  if (blocos.filter(real).length < 2) return null;
  const distancia = (a, b) => Math.abs(a.box[1] + a.box[3] / 2 - (b.box[1] + b.box[3] / 2));
  const finais = blocos.filter(real).map((b) => ({ ...b, extras: [] }));
  const pareceFala = (b) => b.ts.some((t) => t.ws.some((w) => letras(w.text) >= 3 && isWord(w.text.replace(/[^A-Za-z']/g, '').toLowerCase())));
  if (blocos.some((b) => !real(b) && pareceFala(b))) return null; // pedaço curto que parece fala ("WAIT"): não dá para decidir se é bloco, melhor não separar
  for (const b of blocos.filter((x) => !real(x))) {
    const perto = finais.reduce((m, f) => (distancia(f, b) < distancia(m, b) ? f : m));
    perto.extras.push(b);
  }
  // cada bloco: texto na ordem de leitura (linha a linha, esquerda → direita) e caixa na página
  const out = [];
  for (const b of finais) {
    const todas = [...b.ts, ...b.extras.flatMap((e) => e.ts)];
    const ordem = todas.sort((x, y) => x.box[1] - y.box[1] || x.box[0] - y.box[0]);
    const texto = ordem.flatMap((t) => t.ws).map((w) => w.text).join(' ');
    const [x, y, w, h] = b.box;
    const a = mapa(x, y), c = mapa(x + w, y + h);
    if (!a || !c || a.page !== c.page) return null; // bloco que atravessa a emenda entre páginas: não dá para localizar com segurança
    const ls = b.ts.flatMap((t) => t.ws).map((q) => q.box[3]);
    const escala = (c.y - a.y) / h; // px da página por px da imagem lida
    out.push({ page: a.page, bbox: [a.x, a.y, c.x - a.x, c.y - a.y].map((v) => Math.round(v)), linha: Math.round(mediana(ls) * Math.abs(escala)), text: texto });
  }
  if (out.some((b) => !valida(b.bbox) || !b.text)) return null;
  return out;
}

// ---- tradução por bloco ----
// Cada conectivo inglês que abre um bloco e o que o português costuma escrever no lugar dele.
const ABRE = {
  and: ['e'], but: ['mas'], or: ['ou'], so: ['então', 'assim', 'por'], then: ['então', 'depois', 'e'], because: ['porque', 'pois'], if: ['se'],
  why: ['por', 'porquê', 'porque'], where: ['onde', 'para', 'aonde'], what: ['o', 'que', 'qual', 'quais'], who: ['quem'], how: ['como'], when: ['quando'],
  that: ['que'], which: ['qual', 'que', 'o'], while: ['enquanto'], until: ['até'], before: ['antes'], after: ['depois'], with: ['com'], without: ['sem'], for: ['para', 'por'],
  to: ['para', 'a'], in: ['em', 'no', 'na'], on: ['em', 'no', 'na'], of: ['de', 'do', 'da'], yet: ['mas', 'ainda'], even: ['até', 'mesmo'], just: ['só', 'apenas'],
};
const PONTO = /[,;:.!?…—–-]["”')\]]*$/;
const palavraLimpa = (s) => String(s).toLowerCase().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');

// Divide a tradução em blocos.length pedaços, só em pontos onde o original também corta (pontuação que fecha o bloco ou conectivo que abre o
// seguinte) e perto da proporção do tamanho de cada bloco no original. Sem ponto de corte claro (ou mais de um igualmente bom): null.
export function alinharTraducao(blocos, traducao) {
  if (!Array.isArray(blocos) || blocos.length < 2 || blocos.length > MAX_BLOCOS || typeof traducao !== 'string') return null;
  const tokens = traducao.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < blocos.length * 1) return null;
  const tam = blocos.map((b) => Math.max(1, letras(b.text)));
  const totalFonte = tam.reduce((a, b) => a + b, 0);
  const acumPt = []; // fração do texto (em caracteres) antes de cada token
  let soma = 0;
  for (const t of tokens) { acumPt.push(soma); soma += t.length + 1; }
  const frac = (k) => acumPt[k] / soma;
  let minimo = 1; // primeiro token possível do próximo pedaço
  const cortes = [];
  let acumFonte = 0;
  for (let i = 0; i < blocos.length - 1; i++) {
    acumFonte += tam[i];
    const alvo = acumFonte / totalFonte;
    const fechaPonto = PONTO.test(blocos[i].text.trim());
    const abre = ABRE[palavraLimpa(blocos[i + 1].text.split(/\s+/)[0])] ?? null;
    const cand = [];
    for (let k = minimo; k <= tokens.length - (blocos.length - 1 - i); k++) {
      const pontuado = PONTO.test(tokens[k - 1]);
      const conectivo = abre ? abre.includes(palavraLimpa(tokens[k])) : false;
      if (!((fechaPonto && pontuado) || conectivo)) continue;
      const desvio = Math.abs(frac(k) - alvo);
      if (desvio > 0.2) continue;
      cand.push({ k, desvio, duplo: fechaPonto && pontuado && conectivo });
    }
    if (!cand.length) return null;
    const duplos = cand.filter((c) => c.duplo); // pontuação E conectivo batendo com o original é prova bem mais forte que só a proporção
    if (duplos.length) cand.splice(0, cand.length, ...duplos);
    cand.sort((a, b) => a.desvio - b.desvio);
    if (cand[1] && Math.abs(cand[1].desvio - cand[0].desvio) < 0.02 && Math.abs(cand[1].k - cand[0].k) > 2) return null; // dois cortes igualmente bons: não adivinha
    cortes.push(cand[0].k);
    minimo = cand[0].k + 1;
  }
  const partes = [];
  let ini = 0;
  for (const c of [...cortes, tokens.length]) { partes.push(tokens.slice(ini, c).join(' ')); ini = c; }
  // cada pedaço tem de ter um tamanho compatível com o do bloco que ele traduz (o português cresce, mas não 3 vezes)
  const totalPt = partes.reduce((s, p) => s + p.length, 0);
  for (const [i, p] of partes.entries()) {
    const r = (p.length / totalPt) / (tam[i] / totalFonte);
    if (!p || r < 0.4 || r > 2.5) return null;
  }
  return partes;
}

// Caixa de escrita de cada bloco: o bloco original aumentado (o português é mais longo), sem invadir o vizinho nem sair da imagem ou do balão.
// `fala.page`: página da fala; `paginas`: { [numero]: { largura, altura } }. O limite horizontal do balão (render.box) só vale na página da fala.
export function blocosDeRender(fala, render, paginas = {}) {
  const blocos = fala?.blocos;
  if (!render || !Array.isArray(blocos) || blocos.length < 2) return null;
  const partes = alinharTraducao(blocos, fala.translation);
  if (!partes) return null;
  if (blocos.some((b) => !paginas[b.page] || !valida(b.bbox))) return null;
  const lim = valida(render.box) ? [render.box[0], render.box[0] + render.box[2]] : null;
  const out = blocos.map((b, i) => ({ page: b.page, orig: b.bbox, linha: b.linha, texto: partes[i] }));
  for (const [i, o] of out.entries()) {
    const { largura, altura } = paginas[o.page];
    const [x, y, w, h] = o.orig;
    const vizinhos = out.filter((q, j) => j !== i && q.page === o.page);
    let top = Math.max(0, y - 0.3 * h), bottom = Math.min(altura, y + h + 0.3 * h);
    for (const q of vizinhos) {
      const [, qy, , qh] = q.orig;
      if (qy >= y + h) bottom = Math.min(bottom, (y + h + qy) / 2); // meio do vão até o bloco de baixo
      else if (qy + qh <= y) top = Math.max(top, (qy + qh + y) / 2);
    }
    let left = x - 0.2 * w, right = x + w + 0.2 * w;
    if (lim && o.page === fala.page) { left = Math.max(left, lim[0]); right = Math.min(right, lim[1]); }
    left = Math.max(0, left); right = Math.min(largura, right);
    o.box = [left, top, right - left, bottom - top].map((v) => Math.round(v));
    if (!valida(o.box)) return null;
    const px = o.linha > 0 ? o.linha / 0.7 : 0; // altura da letra ≈ 70 % do corpo
    o.fonteMax = Math.round(Math.min(render.fontMax ?? 120, Math.max(16, px || 16)));
  }
  return out.map(({ page, box, texto, fonteMax }) => ({ page, box, texto, fonteMax }));
}
