// Imagens muito verticais (webtoon numa imagem só, ex.: 720 × 27.755 px) não cabem no método da Etapa 3, que mede tudo em relação a
// sqrt(largura × altura) e reduz a imagem antes de detectar. Aqui a imagem é fatiada em blocos na RESOLUÇÃO ORIGINAL, com sobreposição,
// cada bloco é detectado como uma página comum e os resultados voltam para coordenadas ABSOLUTAS da imagem (só soma inteira no eixo y:
// nenhuma escala, nenhum arredondamento). Imagens convencionais não passam por aqui.
export const ASPECTO_FATIAR = 2.5; // altura/largura a partir da qual a imagem é fatiada
const BORDA = 2; // px: encostar nisso na borda INTERNA de um bloco = cortado pelo bloco
const LINHA = 80; // px: faixa de "mesma linha" para numerar em ordem de leitura (como a tradução faz)

export const deveFatiar = (w, h) => w > 0 && h / w >= ASPECTO_FATIAR;

// Plano de blocos [[y0, y1], ...] cobrindo 0..h. Altura do bloco ~1,8× a largura (parecido com as páginas que o detector já trata),
// limitada pela memória (`maxPixels`); sobreposição de 0,9× a largura: um balão de até essa altura aparece INTEIRO em algum bloco.
export function planoDeFatias(w, h, { maxPixels = 3.5e6, fatorAltura = 1.8, fatorSobreposicao = 0.9 } = {}) {
  const altura = Math.min(h, Math.max(Math.min(Math.round(fatorAltura * w), Math.floor(maxPixels / w)), 64));
  const sobreposicao = Math.min(Math.round(fatorSobreposicao * w), Math.floor(altura / 2));
  const passo = Math.max(1, altura - sobreposicao);
  const plano = [];
  for (let y0 = 0; ; y0 += passo) {
    const y1 = Math.min(h, y0 + altura);
    plano.push([Math.max(0, y1 - altura), y1]); // o último bloco encosta no fim da imagem
    if (y1 >= h) break;
  }
  return { altura, sobreposicao, plano };
}

const area = (b) => b[2] * b[3];
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
const iou = (a, b) => { const i = inter(a, b); return i / (area(a) + area(b) - i || 1); };
const mesmo = (a, b) => iou(a, b) > 0.3 || inter(a, b) / Math.min(area(a), area(b) || 1) > 0.6; // a mesma coisa vista em dois blocos
const ordem = (a, b) => Math.round(a.bbox[1] / LINHA) - Math.round(b.bbox[1] / LINHA) || a.bbox[0] - b.bbox[0];

// fatias: [{ y0, y1, page: { balloons, texts } }] (cada page nas coordenadas do próprio bloco, como detectPage devolve).
// Devolve { balloons, texts } em coordenadas absolutas, sem duplicar o que aparece em dois blocos, preferindo a versão que NÃO foi cortada pela
// borda interna de um bloco. Ids refeitos (balões e textos) e textIds/balloonId coerentes.
export function juntarFatias(fatias) {
  const ultimo = fatias.length - 1;
  const bal = [], livres = [];
  fatias.forEach(({ y0, y1, page }, i) => {
    const hb = y1 - y0;
    const cortado = (bbox) => (i > 0 && bbox[1] <= BORDA) || (i < ultimo && bbox[1] + bbox[3] >= hb - BORDA);
    for (const b of page.balloons) bal.push({ ...b, fatia: i, localId: b.id, cut: cortado(b.bbox), bbox: [b.bbox[0], b.bbox[1] + y0, b.bbox[2], b.bbox[3]], polygon: b.polygon.map(([x, y]) => [x, y + y0]) });
    for (const t of page.texts) if (t.balloonId == null) livres.push({ ...t, fatia: i, cut: cortado(t.bbox), bbox: [t.bbox[0], t.bbox[1] + y0, t.bbox[2], t.bbox[3]] });
  });
  const preferencia = (a, b) => Number(a.cut) - Number(b.cut) || area(b.bbox) - area(a.bbox);
  const mantidos = [];
  for (const b of [...bal].sort(preferencia)) if (!mantidos.some((k) => mesmo(k.bbox, b.bbox))) mantidos.push(b);
  mantidos.sort(ordem);
  const balloons = mantidos.map((b, k) => ({ ...b, id: k + 1 }));
  // descartes da detecção: sobe para coordenadas absolutas, tira os que coincidem com um balão mantido (rejeitado num bloco, aceito em outro) e os repetidos
  const descartes = { baloes: [], largos: [], abaixoDaAreaMinima: 0, acimaDaAreaMaxima: 0 };
  const rej = [], rejLargos = [];
  fatias.forEach(({ y0, page }) => {
    descartes.abaixoDaAreaMinima += page.descartes?.abaixoDaAreaMinima ?? 0; descartes.acimaDaAreaMaxima += page.descartes?.acimaDaAreaMaxima ?? 0;
    for (const d of page.descartes?.baloes ?? []) rej.push({ ...d, bbox: [d.bbox[0], d.bbox[1] + y0, d.bbox[2], d.bbox[3]] });
    for (const d of page.descartes?.largos ?? []) rejLargos.push({ ...d, bbox: [d.bbox[0], d.bbox[1] + y0, d.bbox[2], d.bbox[3]], poligono: d.poligono.map(([x, y]) => [x, y + y0]) });
  });
  for (const d of rejLargos.sort((a, b) => area(b.bbox) - area(a.bbox))) if (descartes.largos.length < 30 && !mantidos.some((k) => mesmo(k.bbox, d.bbox)) && !descartes.largos.some((k) => mesmo(k.bbox, d.bbox))) descartes.largos.push(d);
  for (const d of rej.sort((a, b) => area(b.bbox) - area(a.bbox))) if (descartes.baloes.length < 300 && !mantidos.some((k) => mesmo(k.bbox, d.bbox)) && !descartes.baloes.some((k) => mesmo(k.bbox, d.bbox))) descartes.baloes.push(d);
  const texts = [];
  for (const b of balloons) {
    const donos = fatias[b.fatia].page.texts.filter((t) => t.balloonId === b.localId)
      .map((t) => ({ ...t, bbox: [t.bbox[0], t.bbox[1] + fatias[b.fatia].y0, t.bbox[2], t.bbox[3]] })).sort(ordem);
    b.textIds = [];
    for (const t of donos) { const id = texts.length + 1; texts.push({ ...t, id, balloonId: b.id }); b.textIds.push(id); }
  }
  const presos = texts.map((t) => t.bbox);
  const soltos = [];
  for (const t of livres.sort(preferencia)) if (![...presos, ...soltos.map((s) => s.bbox)].some((k) => mesmo(k, t.bbox))) soltos.push(t);
  for (const t of soltos.sort(ordem)) texts.push({ ...t, id: texts.length + 1, balloonId: null });
  for (const b of balloons) { delete b.fatia; delete b.localId; delete b.cut; }
  for (const t of texts) { delete t.fatia; delete t.cut; }
  return { balloons, texts, descartes };
}
