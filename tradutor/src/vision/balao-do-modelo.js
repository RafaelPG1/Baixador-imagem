// Etapa 3: o que o modelo de balões (RT-DETR, classe `bubble`) sabe e a detecção clássica não. Funções puras (não leem imagem nem modelo).
//
// O modelo NUNCA autoriza limpeza: nada aqui cria balão em `page.balloons` (só ele tem polígono e é o que a Etapa 6 limpa). Os balões do
// modelo ficam em `page.baloesModelo`, só como LOCALIZAÇÃO: dizem a qual balão cada texto pertence, onde há espaço para a tradução, quais
// falas são de balões diferentes que se tocam e quais pedaços de texto nas duas pontas de uma emenda são o mesmo balão.
//
// Casos reais do capítulo de 46 páginas:
//  - p23: o balão de diálogo "YOUR LAST-MINUTE STRUGGLE..." não existe para a detecção clássica; o modelo o achou (bubble 0.94);
//  - p31: dois balões que se tocam, com o polígono de um vazando para o outro; o modelo dá dois `bubble` e cada texto cai em um só;
//  - p21→p22: um balão cortado pela emenda ("GOOD!!") que a detecção clássica não viu; o modelo o achou nas duas páginas.

export const SCORE_BALAO_MODELO = 0.35;      // mesmo corte da validação de balões (validar-baloes.js)
export const SCORE_BALAO_CONFIRMADO = 0.6;   // balão do modelo com confiança para decidir o espaço da tradução
const MAX_FRACAO_PAGINA = 0.9;
const MIN_LADO = 20;

const area = (b) => b[2] * b[3];
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
export const overlapX = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
const iou = (a, b) => { const i = inter(a, b); return i / (area(a) + area(b) - i || 1); };

// Balões que o modelo viu na página: [{ id, bbox, score }]. `id` é a posição na lista (1, 2, ...), estável para as mesmas detecções.
export function baloesDoModelo(page, { scoreMin = SCORE_BALAO_MODELO } = {}) {
  const W = page.width ?? Infinity, H = page.height ?? Infinity;
  return (page.modelo?.deteccoes ?? [])
    .filter((d) => d.classe === 'bubble' && d.score >= scoreMin && d.bbox[2] >= MIN_LADO && d.bbox[3] >= MIN_LADO && (!Number.isFinite(W) || area(d.bbox) <= MAX_FRACAO_PAGINA * W * H))
    .map((d, i) => ({ id: i + 1, bbox: d.bbox, score: d.score }));
}

// O menor balão do modelo que contém o texto (centro dentro e pelo menos 60% da caixa do texto dentro). null se nenhum.
export function baloeDoModeloDoTexto(baloes, bbox) {
  const c = [bbox[0] + bbox[2] / 2, bbox[1] + bbox[3] / 2];
  return baloes
    .filter((b) => c[0] >= b.bbox[0] && c[0] <= b.bbox[0] + b.bbox[2] && c[1] >= b.bbox[1] && c[1] <= b.bbox[1] + b.bbox[3] && inter(b.bbox, bbox) >= 0.6 * area(bbox))
    .sort((a, b) => area(a.bbox) - area(b.bbox))[0] ?? null;
}

// Anota a página (sem mexer em `balloons`): `baloesModelo` = [{ id, bbox, score, classico, textIds }] e `baloesModeloId` em cada texto.
// `classico`: id do balão clássico que está (quase todo) dentro do balão do modelo, ou null quando a detecção clássica não o achou.
export function anotarBaloesDoModelo(page) {
  const baloes = baloesDoModelo(page);
  if (!baloes.length) return page;
  const texts = page.texts.map((t) => {
    const b = baloeDoModeloDoTexto(baloes, t.bbox);
    return b ? { ...t, baloesModeloId: b.id } : { ...t };
  });
  const anotados = baloes.map((b) => {
    const dentro = (page.balloons ?? []).filter((c) => inter(b.bbox, c.bbox) >= 0.5 * area(c.bbox)).sort((p, q) => iou(b.bbox, q.bbox) - iou(b.bbox, p.bbox))[0];
    return { ...b, classico: dentro?.id ?? null, textIds: texts.filter((t) => t.baloesModeloId === b.id).map((t) => t.id) };
  });
  return { ...page, texts, baloesModelo: anotados };
}

// Pedaços de texto do modelo (`model_text`) nas duas pontas de uma emenda que são o mesmo balão: um toca a base da página de cima, o outro
// o topo da de baixo, se sobrepõem na horizontal E os balões do modelo deles também se encontram ali. Marca `continues` ("next"/"prev"),
// que é o que o OCR já usa para ler as duas metades costuradas. Devolve { pages, juntados } sem alterar a entrada.
export function juntarEmendasDoModelo(pages) {
  const out = pages.map((p) => ({ ...p, texts: (p.texts ?? []).map((t) => ({ ...t })) }));
  let juntados = 0;
  for (let i = 0; i + 1 < out.length; i++) {
    const A = out[i], B = out[i + 1];
    if (A.error || B.error || !A.baloesModelo || !B.baloesModelo || Math.abs(A.width - B.width) > 2) continue;
    for (const ta of A.texts) {
      if (ta.kind !== 'model_text' || ta.continues || ta.baloesModeloId == null || ta.bbox[1] + ta.bbox[3] < A.height - 6) continue;
      const ba = A.baloesModelo.find((b) => b.id === ta.baloesModeloId);
      if (!ba || ba.bbox[1] + ba.bbox[3] < A.height - 8) continue;
      const tb = B.texts
        .filter((q) => q.kind === 'model_text' && !q.continues && q.baloesModeloId != null && q.bbox[1] <= 6 && overlapX(q.bbox, ta.bbox) >= 0.6 * Math.min(q.bbox[2], ta.bbox[2]))
        .sort((p, q) => overlapX(q.bbox, ta.bbox) - overlapX(p.bbox, ta.bbox))[0];
      if (!tb) continue;
      const bb = B.baloesModelo.find((b) => b.id === tb.baloesModeloId);
      if (!bb || bb.bbox[1] > 8 || overlapX(ba.bbox, bb.bbox) < 0.5 * Math.min(ba.bbox[2], bb.bbox[2])) continue;
      ta.continues = 'next'; tb.continues = 'prev';
      juntados++;
    }
  }
  return { pages: out, juntados };
}

// Falas de balões que se tocam: separa os textos de um balão clássico pelos balões do modelo a que cada um pertence. Só separa quando TODOS
// os textos têm balão do modelo e eles são pelo menos dois balões DIFERENTES (caixas que não são quase a mesma). Devolve grupos de textos
// (do mais alto para o mais baixo) ou null quando o modelo não tem o que dizer (aí vale a regra geométrica da Etapa 1).
export function separarPeloModelo(textos, baloesModelo) {
  if (!baloesModelo?.length || textos.length < 2 || textos.some((t) => t.baloesModeloId == null)) return null;
  const ids = [...new Set(textos.map((t) => t.baloesModeloId))];
  if (ids.length < 2) return null;
  const caixa = (id) => baloesModelo.find((b) => b.id === id)?.bbox;
  if (ids.some((id) => !caixa(id))) return null;
  const pai = new Map(ids.map((id) => [id, id]));
  const raiz = (id) => (pai.get(id) === id ? id : (pai.set(id, raiz(pai.get(id))), pai.get(id)));
  for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
    const A = caixa(ids[a]), B = caixa(ids[b]);
    const mesmo = iou(A, B) >= 0.5 || inter(A, B) >= 0.8 * Math.min(area(A), area(B)); // um balão do modelo dentro do outro: o mesmo balão
    if (mesmo) pai.set(raiz(ids[a]), raiz(ids[b]));
  }
  const grupos = new Map();
  for (const t of textos) { const r = raiz(t.baloesModeloId); grupos.set(r, [...(grupos.get(r) ?? []), t]); }
  if (grupos.size < 2) return null;
  return [...grupos.values()].map((g) => g.sort((p, q) => p.bbox[1] - q.bbox[1])).sort((p, q) => p[0].bbox[1] - q[0].bbox[1]);
}
