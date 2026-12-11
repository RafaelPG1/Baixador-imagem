// Correção de emendas e recortes do OCR (Etapa 1). Funções puras: não usam sharp nem OpenCV, só vetores e polígonos,
// para poderem ser testadas com páginas reais e sintéticas. Nada aqui altera coordenadas de página: tudo opera no recorte.
//
// Problemas reais (capítulo de 46 páginas) que estas funções resolvem:
//  - o polígono do balão AFUNILA nas últimas linhas antes da emenda (700 px → 240 px) e a máscara apagava a metade de cima das letras
//    da linha cortada ("TEARING YOU TO" virava "PIT NIL VT LA");
//  - balões DIFERENTES eram costurados porque as caixas (bbox) se sobrepunham, mesmo com o polígono de um tocando a emenda num ponto
//    que não tem nada a ver com o do outro;
//  - falas de balões que se tocam eram lidas como uma só ("OUCH!! YOU BLASTED BRAT!! HOW D YOU SNE COWARD?!");
//  - contorno, rabinho e hachuras do balão sobravam no recorte e viravam letras falsas ("al", "|", "—").

// Intervalos [x1, x2] em que o polígono cobre a linha y (varredura em y + 0,5, igual ao fillPolygon da limpeza).
export function intervalos(polygon, y) {
  const xs = [];
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [x1, y1] = polygon[j], [x2, y2] = polygon[i];
    if ((y1 <= y + 0.5) !== (y2 <= y + 0.5)) xs.push(x1 + ((y + 0.5 - y1) * (x2 - x1)) / (y2 - y1));
  }
  xs.sort((a, b) => a - b);
  const out = [];
  for (let k = 0; k + 1 < xs.length; k += 2) out.push([xs[k], xs[k + 1]]);
  return out;
}
export const larguraTotal = (iv) => iv.reduce((s, [a, b]) => s + (b - a), 0);
export function sobreposicao(a, b) {
  let s = 0;
  for (const [a1, a2] of a) for (const [b1, b2] of b) s += Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));
  return s;
}

// Os dois balões se encontram na emenda? Compara onde cada polígono toca a borda: a última linha da página de cima e a primeira
// da de baixo. Devolve { px, fracao } (px sobrepostos; fração do vão MENOR) ou null se algum polígono não alcança a borda
// (sem polígono não dá para decidir: quem chama usa a regra antiga das caixas).
export function continuidadeNaEmenda(polyA, alturaA, polyB) {
  if (!polyA?.length || !polyB?.length) return null;
  const a = intervalos(polyA, alturaA - 2), b = intervalos(polyB, 1);
  const la = larguraTotal(a), lb = larguraTotal(b);
  if (la < 4 || lb < 4) return null;
  const px = sobreposicao(a, b);
  return { px, fracao: px / Math.min(la, lb) };
}
export const FRACAO_MINIMA_NA_EMENDA = 0.3;

const extensao = (m, w, y) => {
  let a = -1, b = -1;
  for (let x = 0, o = y * w; x < w; x++) if (m[o + x]) { if (a < 0) a = x; b = x; }
  return a < 0 ? null : [a, b];
};

// `m` é a máscara (w×h) dos dois polígonos já empilhados; `emenda` é a primeira linha da página de baixo.
// O polígono de um balão cortado fecha em diagonal perto da borda da página (não há contorno ali) e vai estreitando em direção à
// emenda. Afunilamento = a largura CRESCE ao se afastar da emenda e depois estabiliza (o "platô"). Nessas linhas a máscara passa a
// ocupar a extensão do platô. Se a largura DIMINUI ao se afastar, o balão realmente é mais estreito ali: não mexe.
// Devolve quantas linhas foram refeitas (modifica `m`).
export function repararAfunilamento(m, w, h, emenda, { maxBanda = 160, minimo = 0.8 } = {}) {
  let refeitas = 0;
  for (const dir of [-1, 1]) {
    const y0 = dir < 0 ? emenda - 1 : emenda;
    const e0 = extensao(m, w, y0);
    let anterior = e0 ? e0[1] - e0[0] + 1 : 0, plato = null, plano = 0, k = 1;
    const linhas = [y0];
    for (; k < maxBanda; k++) {
      const y = y0 + dir * k;
      if (y < 0 || y >= h) break;
      const e = extensao(m, w, y);
      const largura = e ? e[1] - e[0] + 1 : 0;
      if (largura < anterior - 2) { plato = null; break; } // estreita ao se afastar: é a forma do balão, não afunilamento
      linhas.push(y);
      plano = k > 3 && largura <= anterior + 2 ? plano + 1 : 0; // platô: 3 linhas seguidas sem crescer (2% por linha não serve: em 700 px são 14)
      anterior = Math.max(anterior, largura);
      if (plano >= 3) { plato = e; break; }
    }
    if (!plato || !e0) continue;
    const larguraPlato = plato[1] - plato[0] + 1;
    if (e0[1] - e0[0] + 1 > minimo * larguraPlato) continue; // a linha da emenda já é larga: nada a refazer
    for (const y of linhas) for (let x = plato[0]; x <= plato[1]; x++) { if (!m[y * w + x]) refeitas++; m[y * w + x] = 1; }
  }
  return refeitas;
}

// Blocos de texto de UM balão que na verdade são falas de balões diferentes que se tocam. Dois blocos só se separam quando há folga
// vertical maior que meia linha E os centros estão bem desalinhados; as ligações em cadeia mantêm junto o que é um parágrafo só.
// `textos`: [{ bbox: [x, y, w, h], ... }]. Devolve grupos de textos (um grupo = uma fala), do mais alto para o mais baixo.
export function separarFalas(textos) {
  const pai = textos.map((_, i) => i);
  const raiz = (i) => (pai[i] === i ? i : (pai[i] = raiz(pai[i])));
  const separados = (a, b) => {
    const [ax, ay, aw, ah] = a.bbox, [bx, by, bw, bh] = b.bbox;
    if (Math.max(ah, bh) < 40) return false; // só sinais soltos ('?', '!', reticências) num balão esparso: não há fala para separar
    const gapY = Math.max(ay, by) - Math.min(ay + ah, by + bh);
    const desalinho = Math.abs(ax + aw / 2 - (bx + bw / 2));
    return gapY > 0.5 * Math.min(ah, bh) && desalinho > 0.3 * Math.max(aw, bw);
  };
  for (let i = 0; i < textos.length; i++) for (let j = i + 1; j < textos.length; j++) if (!separados(textos[i], textos[j])) pai[raiz(i)] = raiz(j);
  const grupos = new Map();
  textos.forEach((t, i) => grupos.set(raiz(i), [...(grupos.get(raiz(i)) ?? []), t]));
  return [...grupos.values()].map((g) => g.sort((p, q) => p.bbox[1] - q.bbox[1])).sort((p, q) => p[0].bbox[1] - q[0].bbox[1]);
}

// Dois textos de balões diferentes cobrem a mesma região (um é parte do outro)?
export function mesmaRegiao(a, b, fracao = 0.6) {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 && (w * h) / Math.min(a[2] * a[3], b[2] * b[3]) >= fracao;
}

// Contorno, rabinho e hachuras: componentes de tinta que não tocam nenhuma caixa de texto (nem a faixa da emenda) viram fundo.
// `cinza`: w×h (modificado). `caixas`: [x, y, w, h] já com a margem. `faixa`: [y0, y1] onde uma letra cortada pela emenda pode estar,
// ou null (por ela só passa componente do tamanho de uma letra, nem mais alto nem mais largo que `altMaxFaixa`: o arco do contorno que atravessa ou margeia a emenda é comprido).
// O componente inteiro fica ou sai: nunca corta uma letra ao meio. Devolve quantos componentes saíram.
export function manterSoTexto(cinza, w, h, caixas, faixa = null, { tinta = 140, halo = 225, altMaxFaixa = Infinity } = {}) {
  const rotulo = new Int32Array(w * h);
  const sai = [];
  let n = 0, removidos = 0;
  const naCaixa = (x, y) => caixas.some(([bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh);
  const naFaixa = (y) => faixa && y >= faixa[0] && y < faixa[1];
  const pilha = [];
  for (let i0 = 0; i0 < w * h; i0++) {
    if (cinza[i0] >= tinta || rotulo[i0]) continue;
    n++;
    const pixels = [];
    let tocaCaixa = false, tocaFaixa = false, yMin = h, yMax = -1, xMin = w, xMax = -1;
    rotulo[i0] = n; pilha.push(i0);
    while (pilha.length) {
      const i = pilha.pop(), x = i % w, y = (i - x) / w;
      pixels.push(i);
      if (y < yMin) yMin = y;
      if (y > yMax) yMax = y;
      if (x < xMin) xMin = x;
      if (x > xMax) xMax = x;
      if (!tocaCaixa && naCaixa(x, y)) tocaCaixa = true;
      if (!tocaFaixa && naFaixa(y)) tocaFaixa = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (!rotulo[j] && cinza[j] < tinta) { rotulo[j] = n; pilha.push(j); }
      }
    }
    if (!(tocaCaixa || (tocaFaixa && yMax - yMin + 1 <= altMaxFaixa && xMax - xMin + 1 <= altMaxFaixa))) sai.push(pixels);
  }
  for (const pixels of sai) {
    removidos++;
    for (const i of pixels) {
      cinza[i] = 255;
      const x = i % w, y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { // o halo cinza da borda da letra também sai
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && cinza[ny * w + nx] < halo && cinza[ny * w + nx] >= tinta) cinza[ny * w + nx] = 255;
      }
    }
  }
  return removidos;
}
