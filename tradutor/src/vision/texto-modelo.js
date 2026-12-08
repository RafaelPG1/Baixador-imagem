// Textos que o modelo de balões (classe text_bubble = "texto dentro de balão") encontra e a detecção clássica não entregou ao OCR.
// Entram na página como texto de tipo 'model_text'. IMPORTANTE: model_text NÃO tem balão (balloonId nulo), então a limpeza o recusa
// ("fora-de-balao": tooltip, original intacto). Ele só alimenta OCR e tradução; nunca autoriza apagar nada.
// Funções puras (não leem imagem nem modelo).
import { balaoDoTexto, inPolygon, menorBalaoQueContem } from './regiao.js';

export const SCORE_TEXTO_MODELO = 0.5; // mais exigente que a validação de balão (0,35): aqui a caixa vira uma região a ser lida
const MIN_LADO = 12;                   // caixas menores que isso são pontos soltos, não fala
const MAX_FRACAO_PAGINA = 0.25;        // caixa de "texto" maior que isso da página não é fala
const area = (b) => b[2] * b[3];
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
export const uniao = (a, b) => { const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]), x1 = Math.max(a[0] + a[2], b[0] + b[2]), y1 = Math.max(a[1] + a[3], b[1] + b[3]); return [x0, y0, x1 - x0, y1 - y0]; };
// o texto já está coberto por outro (um contém boa parte do outro)?
export const cobre = (a, b) => inter(a, b) / Math.min(area(a), area(b) || 1) >= 0.5;

// Devolve { texts, stats }. Não altera `page`.
//  novos: text_bubble fora de qualquer balão e sem texto já achado ali → vira model_text
//  promovidos: texto solto da Etapa 3/8 (free_text/sfx) que o modelo confirma como texto de balão → vira model_text (para ser lido)
//  emBalao: text_bubble dentro de balão clássico: completa o texto dele (completarNoBalao): estende o recorte que ficou curto ou acrescenta o bloco perdido
export function incorporarTextosDoModelo(page, deteccoes, { scoreMin = SCORE_TEXTO_MODELO } = {}) {
  const stats = { modeloTextos: 0, novos: 0, promovidos: 0, emBalao: 0, cobertos: 0, descartados: 0, estendidos: 0, adicionados: 0, recusados: 0 };
  const descartes = [];
  const texts = page.texts.map((t) => ({ ...t }));
  const balloons = page.balloons.map((b) => ({ ...b, textIds: [...(b.textIds ?? [])] }));
  let nextId = Math.max(0, ...texts.map((t) => t.id)) + 1;
  const W = page.width ?? Infinity, H = page.height ?? Infinity;
  for (const d of deteccoes ?? []) {
    if (d.classe !== 'text_bubble' || d.score < scoreMin) continue;
    stats.modeloTextos++;
    const [x, y, w, h] = d.bbox;
    if (w < MIN_LADO || h < MIN_LADO || (Number.isFinite(W) && w * h > MAX_FRACAO_PAGINA * W * H)) { stats.descartados++; descartes.push({ motivo: 'caixa-do-modelo-pequena-ou-enorme', bbox: d.bbox, score: d.score }); continue; }
    const c = [x + w / 2, y + h / 2];
    const dono = menorBalaoQueContem(balloons, c) ?? balaoDoTexto(balloons, d.bbox, { W, H });
    if (dono) { stats.emBalao++; completarNoBalao({ balao: dono, d, texts, stats, descartes, W, H, novoId: () => nextId++ }); continue; }
    const coberto = texts.filter((t) => cobre(d.bbox, t.bbox));
    if (coberto.some((t) => t.balloonId || t.kind === 'model_text')) { stats.cobertos++; continue; }
    const solto = coberto.find((t) => ['free_text', 'sfx'].includes(t.kind) && !t.continues);
    if (solto) {
      const u = uniao(solto.bbox, d.bbox);
      Object.assign(solto, { kind: 'model_text', detector: 'modelo', score: d.score, bbox: area(u) <= 3 * area(d.bbox) ? u : d.bbox });
      stats.promovidos++; continue;
    }
    if (coberto.length) { stats.cobertos++; continue; } // coberto por texto cortado na emenda: não duplica
    texts.push({ id: nextId++, kind: 'model_text', certainty: 'média', orientation: 'horizontal', bbox: d.bbox, detector: 'modelo', score: d.score });
    stats.novos++;
  }
  return { texts, balloons, stats, descartes };
}

// Texto de balão que o modelo vê maior do que a detecção clássica entregou ao OCR (linha perdida, última linha curta, "?!" solto). Dois casos:
//  - o bloco do modelo cobre um texto do balão: estende o recorte até a união, SE a união cabe dentro do polígono do balão (cantos dentro, sem a margem
//    de 5 px: aqui é o interior do balão, não o contorno) e não passa de 8× a área do texto atual;
//  - nenhum texto do balão está ali: vira um texto novo do balão (o OCR lê; a limpeza continua dependendo do balão validado).
// Recusar é sempre seguro: o recorte fica como estava e o motivo vai para os descartes.
const MAX_CRESCIMENTO = 8; // de 1 linha para um balão de ~6 linhas (a contenção no polígono já barra o resto)
const dentroDoBalao = (balao, bbox) => [[bbox[0], bbox[1]], [bbox[0] + bbox[2], bbox[1]], [bbox[0], bbox[1] + bbox[3]], [bbox[0] + bbox[2], bbox[1] + bbox[3]]].every((p) => inPolygon(p, balao.polygon));
function completarNoBalao({ balao, d, texts, stats, descartes, novoId }) {
  const doBalao = texts.filter((t) => t.balloonId === balao.id);
  const cobertos = doBalao.filter((t) => cobre(d.bbox, t.bbox));
  const recusa = (motivo) => { stats.recusados++; descartes.push({ motivo, bbox: d.bbox, score: d.score, balaoId: balao.id }); };
  if (cobertos.length) {
    const host = cobertos.reduce((m, t) => (inter(d.bbox, t.bbox) > inter(d.bbox, m.bbox) ? t : m));
    const un = cobertos.reduce((acc, t) => uniao(acc, t.bbox), d.bbox); // tudo que o bloco do modelo cobre, mais o próprio bloco
    const atual = doBalao.reduce((acc, t) => uniao(acc, t.bbox), doBalao[0].bbox);
    if (un.every((v, i) => v === atual[i]) || (un[0] >= atual[0] && un[1] >= atual[1] && un[0] + un[2] <= atual[0] + atual[2] && un[1] + un[3] <= atual[1] + atual[3])) { stats.cobertos++; return; } // o recorte atual já tem tudo
    const final = uniao(atual, un);
    if (area(final) > MAX_CRESCIMENTO * area(atual)) return recusa('extensao-do-modelo-grande-demais');
    if (!dentroDoBalao(balao, final)) return recusa('extensao-do-modelo-sai-do-balao');
    host.bbox = uniao(host.bbox, un); host.detector ??= 'modelo'; host.estendidoPeloModelo = true;
    stats.estendidos++; return;
  }
  if (!dentroDoBalao(balao, d.bbox)) return recusa('texto-do-modelo-sai-do-balao');
  const id = novoId();
  texts.push({ id, kind: balao.kind === 'narration' ? 'narration' : 'balloon_text', certainty: 'média', orientation: 'horizontal', bbox: d.bbox, balloonId: balao.id, detector: 'modelo', score: d.score });
  balao.textIds.push(id);
  stats.adicionados++;
}
