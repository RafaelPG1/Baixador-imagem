// Textos que o modelo de balões (classe text_bubble = "texto dentro de balão") encontra e a detecção clássica não entregou ao OCR.
// Entram na página como texto de tipo 'model_text'. IMPORTANTE: model_text NÃO tem balão (balloonId nulo), então a limpeza o recusa
// ("fora-de-balao": tooltip, original intacto). Ele só alimenta OCR e tradução; nunca autoriza apagar nada.
// Funções puras (não leem imagem nem modelo).
import { balaoDoTexto, distanciaAoContorno, inPolygon, menorBalaoQueContem } from './regiao.js';

export const SCORE_TEXTO_MODELO = 0.5; // mais exigente que a validação de balão (0,35): aqui a caixa vira uma região a ser lida
const SCORE_TEXTO_LIVRE = 0.7;       // texto sem balão (text_free): não há balão como segunda prova, então a caixa exige mais
const MIN_LADO = 12;                   // caixas menores que isso são pontos soltos, não fala
const MAX_FRACAO_PAGINA = 0.25;        // caixa de "texto" maior que isso da página não é fala
const area = (b) => b[2] * b[3];
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
export const uniao = (a, b) => { const x0 = Math.min(a[0], b[0]), y0 = Math.min(a[1], b[1]), x1 = Math.max(a[0] + a[2], b[0] + b[2]), y1 = Math.max(a[1] + a[3], b[1] + b[3]); return [x0, y0, x1 - x0, y1 - y0]; };
// o texto já está coberto por outro (um contém boa parte do outro)?
export const cobre = (a, b) => inter(a, b) / Math.min(area(a), area(b) || 1) >= 0.5;

// texto sem balão: o que já está lido cobre a MAIOR PARTE da caixa? Fração da caixa nova, não da menor: letras tomadas por "balões" minúsculos
// dentro de uma narração não podem escondê-la (Cap 23, p93).
export const jaLido = (bbox, outros) => outros.reduce((s, o) => s + inter(bbox, o.bbox), 0) >= 0.5 * area(bbox);

// Devolve { texts, stats }. Não altera `page`.
//  novos: text_bubble fora de qualquer balão e sem texto já achado ali → vira model_text
//  promovidos: texto solto da Etapa 3/8 (free_text/sfx) que o modelo confirma como texto de balão → vira model_text (para ser lido)
//  emBalao: text_bubble dentro de balão clássico: completa o texto dele (completarNoBalao): estende o recorte que ficou curto ou acrescenta o bloco perdido
export function incorporarTextosDoModelo(page, deteccoes, { scoreMin = SCORE_TEXTO_MODELO } = {}) {
  const stats = { modeloTextos: 0, novos: 0, promovidos: 0, emBalao: 0, cobertos: 0, descartados: 0, estendidos: 0, adicionados: 0, recusados: 0, recuperados: 0 };
  const descartes = [];
  const texts = page.texts.map((t) => ({ ...t }));
  const balloons = page.balloons.map((b) => ({ ...b, textIds: [...(b.textIds ?? [])] }));
  let nextId = Math.max(0, ...texts.map((t) => t.id)) + 1;
  const W = page.width ?? Infinity, H = page.height ?? Infinity;
  const bolhas = (deteccoes ?? []).filter((d) => d.classe === 'bubble' && d.score >= scoreMin); // o modelo também achou o balão: segunda prova de que o texto é dele
  for (const d of deteccoes ?? []) {
    if (d.classe !== 'text_bubble' || d.score < scoreMin) continue;
    stats.modeloTextos++;
    const [x, y, w, h] = d.bbox;
    if (w < MIN_LADO || h < MIN_LADO || (Number.isFinite(W) && w * h > MAX_FRACAO_PAGINA * W * H)) { stats.descartados++; descartes.push({ motivo: 'caixa-do-modelo-pequena-ou-enorme', bbox: d.bbox, score: d.score }); continue; }
    const c = [x + w / 2, y + h / 2];
    // Pedaço de balão falso: um polígono clássico pequeno que está DENTRO do bloco de texto do modelo (a borda de uma caixa quadrada, por exemplo) não é
    // o dono do texto. Sem isto ele "adotava" o bloco, a extensão era recusada por ser grande demais e a fala inteira se perdia (Cap 71, p40).
    const pequeno = (t) => cobre(d.bbox, t.bbox) && area(t.bbox) < 0.5 * area(d.bbox); // texto do pedaço: um trecho do bloco, não o bloco
    const pedacos = balloons.filter((b) => area(b.bbox) < 0.5 * area(d.bbox) && inter(b.bbox, d.bbox) / (area(b.bbox) || 1) >= 0.5
      && texts.filter((t) => t.balloonId === b.id).every(pequeno));
    if (pedacos.length) {
      const ids = new Set(pedacos.map((b) => b.id));
      for (let i = texts.length - 1; i >= 0; i--) if (ids.has(texts[i].balloonId) && cobre(d.bbox, texts[i].bbox)) texts.splice(i, 1);
      for (const b of pedacos) b.textIds = b.textIds.filter((id) => texts.some((t) => t.id === id));
    }
    const candidatos = balloons.filter((b) => !pedacos.includes(b));
    // Dono por posição; se o polígono clássico não pega o centro (polígono torto) mas um texto já achado cobre o bloco, o dono é o balão desse texto.
    const doTexto = candidatos.find((b) => b.id === texts.find((t) => t.balloonId != null && cobre(d.bbox, t.bbox))?.balloonId);
    const dono = menorBalaoQueContem(candidatos, c) ?? balaoDoTexto(candidatos, d.bbox, { W, H }) ?? doTexto;
    if (dono) {
      stats.emBalao++;
      if (completarNoBalao({ balao: dono, d, texts, stats, descartes, bolhas, escala: Number.isFinite(W) ? W / 800 : 1, novoId: () => nextId++ })) continue;
      stats.emBalao--; // recusado e sem nenhum texto ali: segue como bloco do modelo sem balão (abaixo), em vez de sumir
    }
    const coberto = texts.filter((t) => cobre(d.bbox, t.bbox));
    if (coberto.some((t) => t.balloonId || t.kind === 'model_text')) { stats.cobertos++; continue; }
    const solto = coberto.find((t) => ['free_text', 'sfx'].includes(t.kind) && !t.continues);
    if (solto) {
      const u = uniao(solto.bbox, d.bbox);
      Object.assign(solto, { kind: 'model_text', detector: 'modelo', score: d.score, bbox: area(u) <= 3 * area(d.bbox) ? u : d.bbox });
      stats.promovidos++; continue;
    }
    // Texto cortado na emenda (grito de bordas pontudas que o clássico não fecha): o modelo confirma que é texto de balão, então vira model_text
    // (diálogo) mantendo o vínculo `continues`; antes ficava free_text, de OCR "revisar" caía em "texto da arte" e a tradução não aparecia.
    const emenda = coberto.find((t) => ['free_text', 'sfx'].includes(t.kind) && t.continues && !t.balloonId);
    if (emenda) { Object.assign(emenda, { kind: 'model_text', detector: emenda.detector ?? 'modelo', score: d.score }); stats.promovidos++; continue; }
    if (coberto.length) { stats.cobertos++; continue; } // coberto por texto cortado na emenda: não duplica
    texts.push({ id: nextId++, kind: 'model_text', certainty: 'média', orientation: 'horizontal', bbox: d.bbox, detector: 'modelo', score: d.score });
    stats.novos++;
  }
  // Narração ou fala escrita direto sobre a arte (classe text_free). Só vira candidata: quem decide é a leitura (texto-livre.js, no OCR),
  // e ela nunca é apagada. Texto solto da Etapa 3 no mesmo lugar não impede: buildUnits fica com ele quando o mantém como legenda.
  for (const d of deteccoes ?? []) {
    if (d.classe !== 'text_free' || d.score < SCORE_TEXTO_LIVRE) continue;
    const [, , w, h] = d.bbox;
    if (w < 3 * MIN_LADO || h < MIN_LADO || (Number.isFinite(W) && w * h > MAX_FRACAO_PAGINA * W * H)) continue;
    if (jaLido(d.bbox, texts.filter((t) => t.balloonId != null || t.kind === 'model_text'))) continue;
    texts.push({ id: nextId++, kind: 'model_text', livre: true, certainty: 'média', orientation: 'horizontal', bbox: d.bbox, detector: 'modelo', score: d.score });
    stats.livres = (stats.livres ?? 0) + 1;
  }
  return { texts, balloons, stats, descartes };
}

// Texto de balão que o modelo vê maior do que a detecção clássica entregou ao OCR (linha perdida, última linha curta, "?!" solto). Dois casos:
//  - o bloco do modelo cobre um texto do balão: estende o recorte até a união, SE a união pertence ao balão (pertence(), abaixo) e não passa de
//    8× a área do texto atual;
//  - nenhum texto do balão está ali: vira um texto novo do balão (o OCR lê; a limpeza continua dependendo do balão validado).
// Se o bloco não pertence ao balão: com texto já achado ali, o recorte fica como estava e o motivo vai para os descartes; sem nenhum texto ali, o
// bloco NÃO some: devolve false e o chamador o trata como bloco do modelo sem balão (lido e traduzido, nunca limpo).
// Estender nunca autoriza limpar: a limpeza tem as próprias barreiras (caixaNoBalao, apagado-maior-que-o-texto) e, se recusar, a tradução aparece sobreposta.
const MAX_CRESCIMENTO = 8; // de 1 linha para um balão de ~6 linhas
const GRADE = 9;           // pontos por lado na amostragem da caixa
const FRACAO_DENTRO = 0.95;// fração mínima dos pontos dentro do polígono (ou a ≤ tolerância dele)
// Contenção por amostragem: o polígono clássico é torto em balões ovais, de grito e com rabicho, e os 4 cantos de um bloco de várias linhas bem
// centrado caem fora dele sem que o texto saia do balão. Vale a grade de pontos da caixa, cada um dentro do polígono ou a ≤ 4% do lado menor (mín. 4 px).
export function caixaPertenceAoPoligono(poly, bbox) {
  if (!poly?.length) return false;
  const [x, y, w, h] = bbox, tol = Math.max(4, 0.04 * Math.min(w, h));
  let ok = 0;
  for (let i = 0; i < GRADE; i++) for (let j = 0; j < GRADE; j++) {
    const p = [x + (w * i) / (GRADE - 1), y + (h * j) / (GRADE - 1)];
    if (inPolygon(p, poly) || distanciaAoContorno(p, poly) <= tol) ok++;
  }
  return ok / (GRADE * GRADE) >= FRACAO_DENTRO;
}
// Os 4 cantos da caixa dentro do polígono (a regra original, sem tolerância).
const cantosNoPoligono = (poly, [x, y, w, h]) => Boolean(poly?.length) && [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].every((p) => inPolygon(p, poly));
// O bloco do modelo traz mais que folga? Medido em 438 recusas reais (páginas de 800 px): a folga do bloco sobra ≤ 17 px por lado na vertical (90%) e ≤ 24 px
// na horizontal; uma linha que o OCR perdeu sobra ≥ 22 px em cima/embaixo, e um trecho de linha perdido, ≥ 30 px dos lados. Escala com a largura da página.
const FOLGA_VERT = 22, FOLGA_HORIZ = 30;
export const ganhoMaterial = (atual, final, escala = 1) => atual[1] - final[1] >= FOLGA_VERT * escala || (final[1] + final[3]) - (atual[1] + atual[3]) >= FOLGA_VERT * escala
  || atual[0] - final[0] >= FOLGA_HORIZ * escala || (final[0] + final[2]) - (atual[0] + atual[2]) >= FOLGA_HORIZ * escala;
// Segunda prova, independente do polígono: o modelo achou um balão (bubble) que contém o bloco e coincide com o balão clássico.
const caixaPertenceAoBalaoDoModelo = (balao, bbox, bolhas) => bolhas.some((b) => inter(b.bbox, bbox) / area(bbox) >= 0.9
  && inter(b.bbox, balao.bbox) / Math.min(area(b.bbox), area(balao.bbox)) >= 0.5);
const pertence = (balao, bbox, bolhas) => caixaPertenceAoPoligono(balao.polygon, bbox) || caixaPertenceAoBalaoDoModelo(balao, bbox, bolhas ?? []);
function completarNoBalao({ balao, d, texts, stats, descartes, bolhas, escala, novoId }) {
  const doBalao = texts.filter((t) => t.balloonId === balao.id);
  const cobertos = doBalao.filter((t) => cobre(d.bbox, t.bbox));
  const recusa = (motivo) => { stats.recusados++; descartes.push({ motivo, bbox: d.bbox, score: d.score, balaoId: balao.id }); };
  if (cobertos.length) {
    const host = cobertos.reduce((m, t) => (inter(d.bbox, t.bbox) > inter(d.bbox, m.bbox) ? t : m));
    const un = cobertos.reduce((acc, t) => uniao(acc, t.bbox), d.bbox); // tudo que o bloco do modelo cobre, mais o próprio bloco
    const atual = doBalao.reduce((acc, t) => uniao(acc, t.bbox), doBalao[0].bbox);
    if (un.every((v, i) => v === atual[i]) || (un[0] >= atual[0] && un[1] >= atual[1] && un[0] + un[2] <= atual[0] + atual[2] && un[1] + un[3] <= atual[1] + atual[3])) { stats.cobertos++; return true; } // o recorte atual já tem tudo
    const final = uniao(atual, un);
    if (area(final) > MAX_CRESCIMENTO * area(atual)) { recusa('extensao-do-modelo-grande-demais'); return true; }
    // Critério antigo (4 cantos no polígono): continua valendo, sem exigir ganho. Só o que ele recusava passa pela prova nova, e só se o bloco do
    // modelo trouxer algo além da folga que ele sempre tem em volta do texto: estender por folga só desloca o recorte do OCR (ruído: a leitura piora
    // e a limpeza é recusada), sem acrescentar palavra.
    const antigo = cantosNoPoligono(balao.polygon, final);
    if (!antigo) {
      if (!ganhoMaterial(atual, final, escala)) { descartes.push({ motivo: 'extensao-do-modelo-sem-ganho', bbox: d.bbox, score: d.score, balaoId: balao.id }); stats.cobertos++; return true; }
      if (!pertence(balao, final, bolhas)) { recusa('extensao-do-modelo-sai-do-balao'); return true; }
    }
    host.bbox = uniao(host.bbox, un); host.detector ??= 'modelo'; host.estendidoPeloModelo = true;
    stats.estendidos++; return true;
  }
  if (!pertence(balao, d.bbox, bolhas)) { descartes.push({ motivo: 'texto-do-modelo-sai-do-balao', bbox: d.bbox, score: d.score, balaoId: balao.id, recuperado: 'model_text' }); stats.recuperados++; return false; }
  const id = novoId();
  texts.push({ id, kind: balao.kind === 'narration' ? 'narration' : 'balloon_text', certainty: 'média', orientation: 'horizontal', bbox: d.bbox, balloonId: balao.id, detector: 'modelo', score: d.score });
  balao.textIds.push(id);
  stats.adicionados++;
  return true;
}
