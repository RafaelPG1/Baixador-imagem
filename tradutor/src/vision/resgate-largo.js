// Resgate de balões largos (Etapa 8, depois do modelo). O método clássico (detect.js) rejeita por proporção qualquer região clara cujo bloco de texto
// passa de 1,35× o lado equivalente (√área), isto é, toda região com proporção acima de ~2,2: caixa de chat, narração, balão oval largo. Em 13 capítulos
// reais as 49 regiões assim rejeitadas e conferidas à mão eram balões legítimos. Ele não tem o modelo na mão, então guarda esses candidatos
// (`descartes.largos`, com polígono) e é aqui, com as detecções do RT-DETR, que se decide.
//
// Só vira balão a região em que o modelo concorda de duas formas independentes do polígono: uma caixa `bubble` que coincide com ela (mesma regra
// de validar-baloes.js, com confiança mínima mais alta) E um `text_bubble` com a maior parte dentro dela. Região sem texto do modelo, banner, ilustração e
// região que já é (ou cobre) um balão aceito ficam de fora. Resgatar NÃO autoriza limpar: o balão resgatado passa pela mesma validação e pelas mesmas
// barreiras de limpeza de qualquer outro; se alguma recusar, o original fica e a tradução aparece sobreposta.
import { LIMIARES, validarBaloes } from './validar-baloes.js';

export const LIMIARES_RESGATE = { ...LIMIARES, scoreBalao: 0.5, scoreTexto: 0.5, sobreposicaoMax: 0.3, textoDentro: 0.5 };
const BORDA = 3; // px: o mesmo critério da emenda em ocr.js (a.bbox[1] + a.bbox[3] >= altura - 3)
const area = (b) => b[2] * b[3];
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));

export function resgatarBaloesLargos(page, deteccoes, lim = LIMIARES_RESGATE) {
  const cands = (page.descartes?.largos ?? []).filter((c) => c.poligono?.length >= 3);
  if (!cands.length || !deteccoes?.length) return { page, resgatados: [] };
  const balloons = page.balloons.map((b) => ({ ...b, textIds: [...b.textIds] }));
  const texts = page.texts.map((t) => ({ ...t }));
  let proxBalao = balloons.reduce((m, b) => Math.max(m, b.id), 0) + 1;
  const resgatados = [];
  for (const c of [...cands].sort((a, b) => area(b.bbox) - area(a.bbox))) {
    if (balloons.some((b) => inter(b.bbox, c.bbox) / Math.min(area(b.bbox), area(c.bbox)) > lim.sobreposicaoMax)) continue; // já é (ou cobre) um balão aceito
    // Região que encosta no topo ou no pé da página é balão cortado na emenda: quem trata é a junção de páginas (ocr.js), que parte dos balões e textos
    // cortados. Resgatar aqui a deixava sem o par e a frase inteira virava duas metades, a de cima ilegível (Cap 71, p28/p29 e p74/p75).
    if (c.bbox[1] <= BORDA || c.bbox[1] + c.bbox[3] >= (page.height ?? Infinity) - BORDA) continue;
    const falso = { id: 0, bbox: c.bbox, kind: c.retangular ? 'narration' : 'balloon' };
    const v = validarBaloes([falso], deteccoes, lim).get(0);
    if (!v?.validado || v.via !== 'bubble') continue; // só a caixa bubble do modelo vale; "narração com texto" sozinho, não
    const dentro = deteccoes.filter((d) => d.classe === 'text_bubble' && d.score >= lim.scoreTexto && inter(d.bbox, c.bbox) / area(d.bbox) >= lim.textoDentro);
    if (!dentro.length) continue;
    const id = proxBalao++;
    const balao = { id, kind: falso.kind, certainty: 'média', bbox: c.bbox, polygon: c.poligono, textIds: [], resgatadoPeloModelo: true };
    // texto solto já achado dentro da região (detector de texto) passa a ser do balão, em vez de ficar duplicado com o que o modelo trouxer
    for (const t of texts) {
      if (t.balloonId != null || t.kind !== 'free_text') continue;
      if (inter(t.bbox, c.bbox) / area(t.bbox) < 0.6) continue;
      t.balloonId = id; t.kind = falso.kind === 'narration' ? 'narration' : 'balloon_text'; balao.textIds.push(t.id);
      // Antes do resgate esse texto era lido com a caixa do modelo (model_text). O recorte justo do detector de texto pode cortar a linha (Cap 75, p8:
      // 16 px de altura contra 31 do modelo) e a leitura piora; então o recorte volta a ser o do modelo que o cobre, como antes.
      const m = dentro.find((d) => inter(d.bbox, t.bbox) / area(t.bbox) >= 0.9 && area(d.bbox) <= 3 * area(t.bbox));
      if (m) { t.bbox = m.bbox; t.detector = 'modelo'; t.estendidoPeloModelo = true; }
    }
    balloons.push(balao);
    resgatados.push({ balaoId: id, bbox: c.bbox, retangular: c.retangular, scoreBubble: v.score, textosDoModelo: dentro.length });
  }
  if (!resgatados.length) return { page, resgatados };
  return { page: { ...page, balloons, texts }, resgatados };
}
