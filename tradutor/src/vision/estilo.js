// Etapa 2: o estilo das letras originais, medido nos próprios pixels da caixa lida (não muda detecção nem OCR; só lê a imagem).
// Devolve as linhas do texto (para a tarja do leitor), a cor do fundo à volta e as medidas que escolhem a fonte.

const luma = (rgb, i) => (rgb[i * 3] * 299 + rgb[i * 3 + 1] * 587 + rgb[i * 3 + 2] * 114) / 1000;
const mediana = (a) => { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; };
const FORTE = 70;

export function medirLetras({ rgb, W, H, bbox, texto }) {
  const [bx, by, bw, bh] = bbox.map(Math.round);
  const x0 = Math.max(0, bx - 6), y0 = Math.max(0, by - 6), x1 = Math.min(W, bx + bw + 6), y1 = Math.min(H, by + bh + 6);
  const w = x1 - x0, h = y1 - y0;
  if (w < 12 || h < 12) return null;
  const canais = [[], [], []];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (x >= bx && x < bx + bw && y >= by && y < by + bh) continue;
    for (let c = 0; c < 3; c++) canais[c].push(rgb[(y * W + x) * 3 + c]);
  }
  if (!canais[0].length) return null;
  const fundo = canais.map(mediana), lf = (fundo[0] * 299 + fundo[1] * 587 + fundo[2] * 114) / 1000;
  const uniforme = canais[0].filter((v, i) => Math.abs((v * 299 + canais[1][i] * 587 + canais[2][i] * 114) / 1000 - lf) <= 30).length / canais[0].length;

  const tinta = new Uint8Array(w * h), porLinha = new Uint32Array(h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x + x0 >= bx - 3 && x + x0 < bx + bw + 3 && y + y0 >= by - 3 && y + y0 < by + bh + 3 && Math.abs(luma(rgb, (y + y0) * W + x + x0) - lf) > FORTE) { tinta[y * w + x] = 1; porLinha[y]++; }
  // linhas do texto: faixas seguidas de linhas de pixels com tinta
  const faixas = [];
  for (let y = 0, ini = -1; y <= h; y++) {
    const tem = y < h && porLinha[y] > 1;
    if (tem && ini < 0) ini = y;
    else if (!tem && ini >= 0) { if (y - ini >= 7) faixas.push([ini, y]); ini = -1; }
  }
  const linhas = [];
  for (const [a, b] of faixas) {
    let e = w, d = -1;
    for (let y = a; y < b; y++) for (let x = 0; x < w; x++) if (tinta[y * w + x]) { if (x < e) e = x; if (x > d) d = x; }
    if (d - e >= 6) linhas.push([x0 + e, y0 + a, d - e + 1, b - a]);
  }
  if (!linhas.length) return { fundo, uniforme, linhas: [] };
  const altura = mediana(linhas.map((l) => l[3]));

  // espessura do traço: o menor comprimento (horizontal ou vertical) da corrida de tinta que passa por cada pixel
  const corrida = new Uint16Array(w * h).fill(65535);
  for (const [passo, n, m, salto] of [[1, h, w, w], [w, w, h, 1]]) for (let k = 0; k < n; k++) for (let j = 0, ini = 0; j <= m; j++) {
    if (j < m && tinta[k * salto + j * passo]) continue;
    for (let q = ini; q < j; q++) { const i = k * salto + q * passo; corrida[i] = Math.min(corrida[i], j - ini); }
    ini = j + 1;
  }
  const tracos = [];
  for (let i = 0; i < w * h; i++) if (tinta[i]) tracos.push(corrida[i]);
  const traco = mediana(tracos) / altura;

  // inclinação: o cisalhamento que mais concentra as colunas de tinta (hastes em pé)
  let melhor = 0, nota = 0, reta = 0;
  for (let s = -0.09; s <= 0.33; s += 0.03) {
    let soma = 0;
    for (const [, ly, , lh] of linhas) {
      const col = new Uint32Array(w + 2 * h);
      for (let y = ly - y0; y < ly - y0 + lh; y++) for (let x = 0; x < w; x++) if (tinta[y * w + x]) col[Math.round(x + s * (y - (ly - y0 + lh))) + h]++;
      for (const v of col) soma += v * v;
    }
    if (Math.abs(s) < 0.001) reta = soma;
    if (soma > nota) { nota = soma; melhor = s; }
  }
  // proporção das letras (largura/altura de cada peça de tinta com altura de letra): não depende de o texto estar inteiro na imagem
  const visto = new Uint8Array(w * h), proporcoes = [];
  for (let i = 0; i < w * h; i++) {
    if (!tinta[i] || visto[i]) continue;
    const fila = [i]; visto[i] = 1;
    let a = w, b = 0, c = h, d = 0;
    for (let k = 0; k < fila.length; k++) {
      const x = fila[k] % w, y = (fila[k] - x) / w;
      a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); d = Math.max(d, y);
      for (const j of [x > 0 ? fila[k] - 1 : -1, x + 1 < w ? fila[k] + 1 : -1, fila[k] - w, fila[k] + w]) if (j >= 0 && j < w * h && tinta[j] && !visto[j]) { visto[j] = 1; fila.push(j); }
    }
    const lw = b - a + 1, lh = d - c + 1;
    if (lh >= 0.65 * altura && lh <= 1.15 * altura && lw >= 0.15 * lh && lw <= 1.3 * lh) proporcoes.push(lw / lh);
  }
  const proporcao = proporcoes.length >= 5 ? mediana(proporcoes) : 0;
  const letras = String(texto ?? '').replace(/\s+/g, '').length;
  const largura = letras ? linhas.reduce((t, l) => t + l[2], 0) / (letras * altura) : 0;
  // cor da letra original: mediana dos 40% de pixels de tinta mais distantes do fundo (a serrilha puxa para o fundo)
  const pixels = [];
  for (let i = 0; i < w * h; i++) if (tinta[i]) pixels.push((((i / w) | 0) + y0) * W + (i % w) + x0);
  const dist = (p) => Math.abs(luma(rgb, p) - lf);
  const miolo = pixels.sort((a, b) => dist(b) - dist(a)).slice(0, Math.max(1, (pixels.length * 0.4) | 0));
  const cor = [0, 1, 2].map((c) => mediana(miolo.map((p) => rgb[p * 3 + c])));
  return { fundo, uniforme, linhas, cor, altura, traco, inclinacao: +melhor.toFixed(2), ganho: reta ? nota / reta : 1, largura, proporcao };
}

const ITALICO = { inclinacao: 0.15, ganho: 1.06 };  // abaixo disto a inclinação medida é ruído
const CONDENSADA = 0.56;                            // largura/altura das letras: condensadas ficam em 0,42–0,56, as de quadrinhos acima de 0,62
const TRACO_CANETA = 0.13;                          // manuscrita: traço fino E minúsculas
const UNIFORME = 0.6;                               // parte do entorno na cor do fundo para a tarja não tapar desenho

// Na dúvida (poucas letras, medida fora do padrão) fica a letra de quadrinhos normal.
export function classificarEstilo(m, texto) {
  if (!m?.linhas.length) return 'quadrinhos';
  const l = String(texto ?? '').replace(/[^\p{L}]/gu, '');
  const italico = m.inclinacao >= ITALICO.inclinacao && m.ganho >= ITALICO.ganho ? '-italico' : '';
  const minusculas = l.length >= 4 && [...l].filter((c) => c !== c.toUpperCase()).length > l.length / 2;
  if (minusculas && m.traco <= TRACO_CANETA) return 'manuscrita';
  if (m.proporcao && m.proporcao <= CONDENSADA) return 'condensada' + italico;
  return 'quadrinhos' + italico;
}

const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

// Entorno da caixa inteira misturado (degradê, balão sobre arte): cada linha é julgada pelo próprio entorno e leva a própria cor ([x, y, w, h, cor]).
// Todas têm de passar: tarjar só parte das linhas deixaria metade do original à mostra, e uma linha sobre desenho taparia o desenho.
const LINHA_LISA = 0.8;
function tarjaPorLinha(linhas, { rgb, W, H }) {
  const saida = [];
  for (const [x, y, w, h] of linhas) {
    const anel = [];
    for (let j = Math.max(0, y - 6); j < Math.min(H, y + h + 6); j++) for (let i = Math.max(0, x - 6); i < Math.min(W, x + w + 6); i++) {
      if (i >= x - 2 && i < x + w + 2 && j >= y - 2 && j < y + h + 2) continue;
      anel.push((j * W + i) * 3);
    }
    if (anel.length < 40) return null;
    const cor = [0, 1, 2].map((c) => mediana(anel.map((k) => rgb[k + c])));
    if (anel.filter((k) => Math.max(...cor.map((v, c) => Math.abs(rgb[k + c] - v))) <= 30).length < LINHA_LISA * anel.length) return null;
    saida.push([x, y, w, h, hex(cor)]);
  }
  return saida.length && saida.length <= 30 ? { cor: saida[saida.length >> 1][4], linhas: saida } : null;
}

// Tarja: as linhas do texto ORIGINAL, na cor do fundo delas. Só quando o original continua na imagem, a leitura é confiável e o entorno é liso.
export function tarjaDoOriginal(m, pagina) {
  if (!m?.linhas.length) return null;
  if (m.uniforme < UNIFORME) return pagina ? tarjaPorLinha(m.linhas, pagina) : null;
  // caixa de leitura que pegou desenho junto: a "linha" muito mais alta que as outras não é texto
  const menor = Math.min(...m.linhas.map((l) => l[3]));
  const linhas = m.linhas.filter((l) => l[3] <= Math.max(100, 4 * menor)).slice(0, 30);
  return linhas.length ? { cor: hex(m.fundo), linhas } : null;
}

// Letra colorida sobre a arte: mantém a cor original quando ela se destaca do contorno branco (contraste 3:1). Cinza e preto seguem como estavam.
export function corDaLetra(m, contorno) {
  if (!m?.cor || contorno !== '#ffffff' || Math.max(...m.cor) - Math.min(...m.cor) < 40) return null;
  const [r, g, b] = m.cor.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 3 ? hex(m.cor) : null;
}
