// Etapa 4a: lê o texto de cada região detectada na Etapa 3. Não traduz e não altera as páginas.
import { refineBlock } from './refine.js';
import { blocosDaLeitura } from './blocos.js';
import { lowerHalf } from './seam.js';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { createMangaReader } from '../ocr/manga.js';
import { isWord } from '../ocr/lexicon.js';
import { createPaddle } from '../ocr/paddle.js';
import { createCjkReader } from '../ocr/cjk.js';
import { avisosDoOcr } from './avisos-ocr.js';
import { components, loadCv } from './detect.js';
import { erode, fillPolygon } from './clean.js';
import { progresso } from '../progresso.js';
import { balaoDoTexto } from './regiao.js';
import { classificarSoltos } from './proximos.js';
import { filtrarPorAncora } from './ancoras.js';
import { separarPeloModelo } from './balao-do-modelo.js';
import { acharDuplicatas } from './duplicatas.js';
import { recusaDeTextoLivre } from './texto-livre.js';
import { jaLido } from './texto-modelo.js';
import { corrigirLeitura } from './leitura-contexto.js';
import { validarBaloes } from './validar-baloes.js';
import { FRACAO_MINIMA_NA_EMENDA, continuidadeNaEmenda, manterSoTexto, mesmaRegiao, repararAfunilamento, separarFalas } from './emenda-recorte.js';

const PAD = 3; // margem em volta do texto: mais que isso traz contorno do balão e piora a leitura (CER 11% → 6%)
const MAX_WIDTH = 2400;

const union = (boxes) => {
  const x = Math.min(...boxes.map((b) => b[0]));
  const y = Math.min(...boxes.map((b) => b[1]));
  return [x, y, Math.max(...boxes.map((b) => b[0] + b[2])) - x, Math.max(...boxes.map((b) => b[1] + b[3])) - y];
};
const overlapX = (a, b) => Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);

const BALLOON_TEXT = ['balloon_text', 'narration'];

// Balão cortado entre duas imagens: o de baixo de uma página encosta na borda inferior e o de cima da seguinte na
// borda superior, na mesma faixa horizontal. Devolve Map "índice:id do balão" → { index, balloon } (par da página seguinte).
// Só pareia balão que tenha texto na página de cima. Uma ligação por balão, a de maior sobreposição.
export function balloonPairs(pages) {
  const pairs = new Map();
  for (let i = 0; i + 1 < pages.length; i++) {
    const A = pages[i], B = pages[i + 1];
    if (!A.balloons?.length || !B.balloons?.length || A.width !== B.width) continue;
    const cand = [];
    for (const a of A.balloons) {
      if (a.bbox[1] + a.bbox[3] < A.height - 3 || !A.texts.some((t) => t.balloonId === a.id && BALLOON_TEXT.includes(t.kind))) continue;
      for (const b of B.balloons) {
        const o = overlapX(a.bbox, b.bbox);
        if (!(b.bbox[1] <= 2 && o >= 0.5 * Math.min(a.bbox[2], b.bbox[2]))) continue;
        // As caixas se sobrepõem, mas é o POLÍGONO que toca a emenda: se onde um termina e o outro começa eles quase não se encontram,
        // são balões diferentes (um rabinho de A que desce até a borda não é a metade de cima do balão de B).
        const c = continuidadeNaEmenda(a.polygon, A.height, b.polygon);
        if (c && c.fracao < FRACAO_MINIMA_NA_EMENDA) continue;
        cand.push({ a, b, o: c ? c.px : o });
      }
    }
    const usedA = new Set(), usedB = new Set();
    for (const { a, b } of cand.sort((x, y) => y.o - x.o)) {
      if (usedA.has(a.id) || usedB.has(b.id)) continue;
      usedA.add(a.id); usedB.add(b.id);
      pairs.set(`${i}:${a.id}`, { index: i + 1, balloon: b });
    }
  }
  return pairs;
}

// Balão que termina na base da página, com fala, sem par na seguinte: tenta achar a metade de baixo na emenda e a
// acrescenta (em memória, com virtual: true) às balões da página seguinte, para o pareamento normal tratar.
export async function completePairs(pages, load) {
  const paired = balloonPairs(pages);
  const gray = async (i) => { const r = await (await load(i)).clone().greyscale().raw().toBuffer({ resolveWithObject: true }); return r; };
  for (let i = 0; i + 1 < pages.length; i++) {
    const A = pages[i], B = pages[i + 1];
    if (A.width !== B.width) continue;
    for (const a of A.balloons) {
      if (paired.has(`${i}:${a.id}`) || a.bbox[1] + a.bbox[3] < A.height - 3 || !A.texts.some((t) => t.balloonId === a.id && BALLOON_TEXT.includes(t.kind))) continue;
      if (B.balloons.some((b) => b.bbox[1] <= 2 && overlapX(a.bbox, b.bbox) > 0)) continue; // a seguinte já tem um balão ali
      const ga = await gray(i), gb = await gray(i + 1);
      const half = lowerHalf(ga.data, gb.data, ga.info.width, ga.info.height, gb.info.height, a);
      if (half) B.balloons.push({ id: 9000 + a.id, kind: 'balloon', certainty: 'baixa', virtual: true, ...half });
    }
  }
}

// Blocos de texto solto cuja caixa cresceu até se sobrepor (pedaços do mesmo texto) viram um só.
export function mergeOverlapping(units) {
  const out = [];
  for (const u of units) {
    const a = u.bbox;
    const twin = u.kind === 'free_text' && !u.join && out.find((o) => o.kind === 'free_text' && !o.join && o.pageIndex === u.pageIndex && Math.max(0, overlapX(o.bbox, a)) * Math.max(0, Math.min(o.bbox[1] + o.bbox[3], a[1] + a[3]) - Math.max(o.bbox[1], a[1])) > 0.4 * Math.min(o.bbox[2] * o.bbox[3], a[2] * a[3]));
    if (!twin) { out.push(u); continue; }
    twin.textIds = [...twin.textIds, ...u.textIds];
    twin.bbox = union([twin.bbox, a]);
  }
  return out;
}

// Texto solto (sem balão detectado: balão tracejado de pensamento, legenda sobre a arte) vem da Etapa 3 uma caixa por linha.
// Linhas empilhadas ou lado a lado, de mesma altura, formam um bloco só: uma fala lida e traduzida inteira.
export function groupLines(items) {
  const parent = items.map((_, i) => i);
  const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
  const near = ([ax, ay, aw, ah], [bx, by, bw, bh]) => {
    const h = Math.min(ah, bh);
    if (Math.max(ah, bh) > 2 * h || h < 6) return false;
    const gapY = Math.max(ay, by) - Math.min(ay + ah, by + bh);
    const gapX = Math.max(ax, bx) - Math.min(ax + aw, bx + bw);
    const ox = overlapX([ax, ay, aw, ah], [bx, by, bw, bh]);
    if (gapY <= 0.9 * h && gapY >= -0.5 * h && (ox >= 0.25 * Math.min(aw, bw) || Math.abs(ax + aw / 2 - bx - bw / 2) <= 0.35 * Math.max(aw, bw))) return true; // linha de baixo
    return gapY < -0.5 * h && gapX <= 1.5 * h; // mesma linha, pedaços separados
  };
  for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (near(items[i].bbox, items[j].bbox)) parent[root(i)] = root(j);
  const groups = new Map();
  items.forEach((it, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), it]));
  return [...groups.values()].map((g) => g.sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]));
}

// Caixa "texto solto" que na verdade é a franja do contorno de um balão já lido (espinhos de grito): descarta.
const insideReadBalloon = (p, t) => {
  if (!p.balloons) return false;
  const cx = t.bbox[0] + t.bbox[2] / 2, cy = t.bbox[1] + t.bbox[3] / 2;
  return p.balloons.some((b) => cx >= b.bbox[0] && cx <= b.bbox[0] + b.bbox[2] && cy >= b.bbox[1] && cy <= b.bbox[1] + b.bbox[3] && p.texts.some((o) => o.balloonId === b.id && BALLOON_TEXT.includes(o.kind)));
};

// Balão do modelo (RT-DETR) a que a fala pertence, quando todos os textos dela caem no mesmo: { id, bbox, score }. Só localização, nunca autoriza limpeza.
const modeloDoTexto = (p, ts) => {
  const ids = new Set(ts.map((t) => t.baloesModeloId));
  if (ids.size !== 1 || ids.has(undefined) || ids.has(null)) return null;
  const b = p.baloesModelo?.find((x) => x.id === [...ids][0]);
  return b ? { id: b.id, bbox: b.bbox, score: b.score } : null;
};

// Unidades de leitura de uma página: uma por balão (todas as falas dentro dele, juntas) e uma por texto solto/efeito.
// Região que também é o texto de OUTRO balão do modelo (o detector solto pega a fala vizinha e a atribui ao balão grande): não é linha desta fala.
export const deOutroBalao = (texts, q) => texts.some((o) => o !== q && o.baloesModeloId != null && o.baloesModeloId !== q.baloesModeloId && mesmaRegiao(q.bbox, o.bbox));

// Texto cortado pela emenda (continues "next"/"prev") vira uma unidade só, lida numa imagem costurada.
// `stats.fora` conta os textos soltos/efeitos descartados por estarem fora de qualquer balão (+5 px): arte, não fala.
export function buildUnits(pages, stats = {}, opcoesProximo = {}) {
  pages = pages.map((p) => {
    const soltos = p.texts.filter((t) => !t.balloonId && !t.continues && ['free_text', 'sfx'].includes(t.kind));
    const longe = soltos.filter((t) => !balaoDoTexto(p.balloons, t.bbox, { W: p.width, H: p.height })); // centro fora do polígono (+5 px): só estes passam por proximos.js
    const cls = classificarSoltos(p, longe, opcoesProximo);
    const texts = p.texts.flatMap((t) => {
      if (!soltos.includes(t)) return [t];
      const b = balaoDoTexto(p.balloons, t.bbox, { W: p.width, H: p.height });
      if (b) return [{ ...t, kind: b.kind === 'narration' ? 'narration' : 'balloon_text', balloonId: b.id, detector: t.detector ?? 'margem' }];
      const c = cls.get(t.id);
      if (c?.via === 'fala') { (stats.proximosLista ??= []).push({ pagina: p.number, arquivo: p.file, textoId: t.id, bbox: t.bbox, via: 'fala', balaoId: c.balloon.id, distancia: c.distancia, margem: c.margem }); stats.proximos = (stats.proximos ?? 0) + 1; return [{ ...t, kind: c.balloon.kind === 'narration' ? 'narration' : 'balloon_text', balloonId: c.balloon.id, detector: t.detector ?? 'proximo' }]; }
      if (c?.via) { (stats.proximosLista ??= []).push({ pagina: p.number, arquivo: p.file, textoId: t.id, bbox: t.bbox, via: c.via, balaoId: c.balloon.id, distancia: c.distancia, margem: c.margem }); stats.legendas = (stats.legendas ?? 0) + 1; return [{ ...t, detector: t.detector ?? 'proximo', proximoDoBalao: { balaoId: c.balloon.id, distancia: c.distancia, via: c.via } }]; }
      stats.fora = (stats.fora ?? 0) + 1; (stats.foraLista ??= []).push({ pagina: p.number, arquivo: p.file, textoId: t.id, tipo: t.kind, origem: t.detector ?? 'etapa3', bbox: t.bbox, motivo: c?.motivo && c.motivo !== 'longe-do-balao' ? `texto-solto-fora-de-balao:${c.motivo}` : 'texto-solto-fora-de-balao' }); return [];
    });
    return { ...p, texts };
  });
  const units = [];
  const pairs = balloonPairs(pages);
  const inPair = new Set([...pairs].flatMap(([k, v]) => [k, `${v.index}:${v.balloon.id}`])); // balões que são metade de um balão cortado
  const shared = new Set(); // "página:textId" da metade que continua da página anterior (não vira unidade própria)
  for (const [i, p] of pages.entries()) {
    for (const t of p.texts) {
      if (t.continues !== 'next' || inPair.has(`${i}:${t.balloonId}`)) continue; // balão cortado já se junta pelo balão inteiro
      const next = pages[i + 1];
      const partner = next?.texts.filter((q) => q.continues === 'prev' && !inPair.has(`${i + 1}:${q.balloonId}`)).sort((a, b) => overlapX(b.bbox, t.bbox) - overlapX(a.bbox, t.bbox))[0];
      if (partner && overlapX(partner.bbox, t.bbox) > 0) {
        // As outras linhas do MESMO balão do modelo na página de baixo ("COWARD?!" depois de "...KNIFE LIKE A") fazem parte da mesma fala.
        const irmaos = partner.baloesModeloId == null ? [] : next.texts.filter((q) => q.id !== partner.id && q.baloesModeloId === partner.baloesModeloId && !q.continues && !deOutroBalao(next.texts, q) && !shared.has(`${i + 1}:${q.id}`) && !inPair.has(`${i + 1}:${q.balloonId}`));
        t.partner = { index: i + 1, text: partner, irmaos };
        shared.add(`${i + 1}:${partner.id}`);
        for (const q of irmaos) shared.add(`${i + 1}:${q.id}`);
      }
    }
  }
  for (const [i, p] of pages.entries()) {
    const num = String(p.number).padStart(3, '0');
    const byBalloon = new Map();
    const loose = [];
    for (const t of p.texts) {
      if (shared.has(`${i}:${t.id}`)) continue;
      if ((p.balloons ?? []).some((b) => b.virtual && t.bbox[0] + t.bbox[2] / 2 >= b.bbox[0] && t.bbox[0] + t.bbox[2] / 2 <= b.bbox[0] + b.bbox[2] && t.bbox[1] + t.bbox[3] / 2 <= b.bbox[3])) continue; // pedaço do texto na metade de baixo achada na emenda
      if (t.kind === 'free_text' && !t.balloonId && !t.continues) { if (t.proximoDoBalao || !insideReadBalloon(p, t)) loose.push(t); else (stats.foraLista ??= []).push({ pagina: p.number, arquivo: p.file, textoId: t.id, tipo: t.kind, origem: t.detector ?? 'etapa3', bbox: t.bbox, motivo: 'franja-do-contorno-de-balao-ja-lido' }); continue; }
      if (BALLOON_TEXT.includes(t.kind) && t.balloonId && [...pairs].some(([k, v]) => v.index === i && v.balloon.id === t.balloonId)) continue; // metade de baixo: vai na unidade da página de cima
      const solo = !t.balloonId || !['balloon_text', 'narration'].includes(t.kind);
      const key = solo ? `t${t.id}` : `b${t.balloonId}`;
      if (!byBalloon.has(key)) byBalloon.set(key, []);
      byBalloon.get(key).push(t);
    }
    for (const g of groupLines(loose.map((t) => ({ bbox: t.bbox, t })))) byBalloon.set(`t${Math.min(...g.map((x) => x.t.id))}`, g.map((x) => x.t));
    // Balões que se tocam: o detector clássico às vezes deixa o polígono de um vazar para o outro e as falas dos dois caem no mesmo balão.
    // Blocos longe um do outro e desalinhados não são uma fala só: o grupo que fica é o que toca a base da página (se o balão é a metade
    // de cima de um par) ou o de cima; os outros viram unidades próprias, sem balão (sem limpeza), e absorvem o texto repetido que o
    // detector tenha dado a outro balão.
    const separadas = new Map();
    for (const [key, ts] of [...byBalloon]) {
      if (!key.startsWith('b') || ts.length < 2) continue;
      const grupos = separarPeloModelo(ts, p.baloesModelo) ?? separarFalas(ts);
      if (grupos.length < 2) continue;
      const bid = ts[0].balloonId;
      const base = (g) => Math.max(...g.map((t) => t.bbox[1] + t.bbox[3]));
      const fica = pairs.has(`${i}:${bid}`) ? grupos.reduce((m, g) => (base(g) > base(m) ? g : m)) : grupos[0];
      byBalloon.set(key, fica);
      for (const g of grupos) {
        if (g === fica) continue;
        const k2 = `t${Math.min(...g.map((t) => t.id))}`;
        for (const [k3, ts3] of [...byBalloon]) {
          if (k3 === key || k3 === k2) continue;
          const dup = ts3.filter((t) => g.some((q) => mesmaRegiao(t.bbox, q.bbox)));
          if (!dup.length) continue;
          g.push(...dup);
          const resto = ts3.filter((t) => !dup.includes(t));
          if (resto.length) byBalloon.set(k3, resto); else byBalloon.delete(k3);
        }
        byBalloon.set(k2, g);
        separadas.set(k2, bid);
      }
    }
    const antes = units.length;
    for (const [key, ts] of byBalloon) {
      const first = ts[0];
      const link = ts.find((t) => t.partner);
      const pair = key.startsWith('b') ? pairs.get(`${i}:${first.balloonId}`) : null;
      const lowerText = pair ? pages[pair.index].texts.find((t) => t.balloonId === pair.balloon.id && BALLOON_TEXT.includes(t.kind)) : null;
      units.push({
        id: `p${num}-${key}`,
        pageIndex: i,
        page: p.number,
        file: p.file,
        kind: separadas.has(key) ? 'free_text' : key.startsWith('b') ? (first.kind === 'narration' ? 'narration' : 'balloon') : first.kind,
        balloonId: separadas.has(key) ? null : first.balloonId ?? null,
        ...(separadas.has(key) ? { separadaDoBalao: separadas.get(key) } : {}),
        ...(first.livre ? { livre: true } : {}),
        ...(ts.find((t) => t.proximoDoBalao) ? { proximoDoBalao: ts.find((t) => t.proximoDoBalao).proximoDoBalao } : {}), // legenda solta ao lado do balão (proximos.js)
        textIds: ts.map((t) => t.id),
        detOnly: ts.every((t) => t.detector === 'det' && t.kind !== 'balloon_text' && t.kind !== 'narration'), // achado só pelo detector da Etapa 8
        bbox: union(ts.map((t) => t.bbox)),
        orientation: first.orientation,
        regionCertainty: first.certainty,
        ...(modeloDoTexto(p, ts) ? { balaoModelo: modeloDoTexto(p, ts) } : {}),
        join: pair
          ? { page: pages[pair.index].number, textId: lowerText?.id ?? null, balloonId: pair.balloon.id, bbox: pair.balloon.bbox, balloon: true, ...(pair.balloon.virtual ? { virtual: true, polygon: pair.balloon.polygon } : {}) }
          : link ? { page: pages[link.partner.index].number, textId: link.partner.text.id, bbox: union([link.partner.text.bbox, ...link.partner.irmaos.map((q) => q.bbox)]), ...(link.partner.irmaos.length ? { textIds: [link.partner.text.id, ...link.partner.irmaos.map((q) => q.id)] } : {}) } : null,
        joinIndex: pair ? pair.index : link ? link.partner.index : null,
      });
    }
    // texto sem balão: sai se outra unidade já cobre o mesmo lugar; o que fica entra na altura dele, sem mexer na ordem das demais
    for (const u of units.slice(antes).filter((x) => x.livre)) {
      units.splice(units.indexOf(u), 1);
      if (jaLido(u.bbox, units.slice(antes).filter((o) => !o.livre))) continue;
      const k = units.findIndex((o, n) => n >= antes && o.bbox[1] > u.bbox[1]);
      units.splice(k < 0 ? units.length : k, 0, u);
    }
    // legendas ligadas ao balão entram na ordem de leitura da página (de cima para baixo, esquerda para direita), não no fim
    if (units.slice(antes).some((u) => u.proximoDoBalao)) units.splice(antes, units.length - antes, ...units.slice(antes).sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]));
  }
  // texto que continua da página anterior mas sem par na etapa de unidades mantém a unidade própria (ver "shared")
  return units;
}

const clampBox = ([x, y, w, h], W, H) => {
  const left = Math.max(0, x - PAD);
  const top = Math.max(0, y - PAD);
  return { left, top, width: Math.max(1, Math.min(W, x + w + PAD) - left), height: Math.max(1, Math.min(H, y + h + PAD) - top) };
};

// Balão cortado entre duas imagens: junta as duas metades (a de baixo logo depois da de cima) e apaga de branco tudo o que
// está fora do interior dos balões (contorno, rabinho, arte), então o recorte só tem texto, inclusive a linha que
// cai bem na emenda e que nenhuma das duas páginas detecta sozinha.
async function cropBalloonPair(unit, pages, load, info = {}) {
  const A = pages[unit.pageIndex], B = pages[unit.joinIndex];
  const bA = A.balloons.find((b) => b.id === unit.balloonId);
  const bB = B.balloons.find((b) => b.id === unit.join.balloonId);
  const x0 = Math.max(0, Math.floor(Math.min(bA.bbox[0], bB.bbox[0])));
  const w = Math.min(A.width, Math.ceil(Math.max(bA.bbox[0] + bA.bbox[2], bB.bbox[0] + bB.bbox[2]))) - x0;
  const topA = Math.max(0, Math.floor(bA.bbox[1]));
  const grab = async (idx, top, bottom) => (await (await load(idx)).clone().extract({ left: x0, top, width: w, height: bottom - top }).greyscale().raw().toBuffer());
  const upH = A.height - topA, lowH = Math.min(B.height, Math.ceil(bB.bbox[1] + bB.bbox[3]));
  const data = Buffer.concat([await grab(unit.pageIndex, topA, A.height), await grab(unit.joinIndex, 0, lowH)]);
  const h = upH + lowH;
  // máscara do interior feita com as duas metades já empilhadas (1 px de sobreposição), senão a erosão abre uma faixa branca na emenda
  const polyA = bA.polygon.map(([x, y]) => [x - x0, (y >= A.height - 2 ? A.height + 1 : y) - topA]);
  const polyB = bB.polygon.map(([x, y]) => [x - x0, upH + (y <= 2 ? -1 : y)]);
  const filled = fillPolygon(polyA, w, h);
  fillPolygon(polyB, w, h).forEach((v, i) => { if (v) filled[i] = 1; });
  repararAfunilamento(filled, w, h, upH); // o polígono estreita perto da emenda e apagava metade das letras da linha cortada
  const inside = erode(filled, w, h, 3);
  // caixas das falas: a letra que o detector de texto achou nunca é apagada pela máscara do polígono (ela cortava "HOW D", "SNEA")
  const doBalaoB = (t) => t.balloonId === bB.id || (t.balloonId == null && t.bbox[0] + t.bbox[2] / 2 >= bB.bbox[0] && t.bbox[0] + t.bbox[2] / 2 <= bB.bbox[0] + bB.bbox[2] && t.bbox[1] + t.bbox[3] / 2 >= bB.bbox[1] && t.bbox[1] + t.bbox[3] / 2 <= bB.bbox[1] + bB.bbox[3]);
  const caixas = [
    ...A.texts.filter((t) => unit.textIds.includes(t.id)).map((t) => [t.bbox[0] - x0, t.bbox[1] - topA, t.bbox[2], t.bbox[3]]),
    ...B.texts.filter(doBalaoB).map((t) => [t.bbox[0] - x0, upH + t.bbox[1], t.bbox[2], t.bbox[3]]),
  ].map(([bx, by, bw, bh]) => [Math.max(0, Math.floor(bx - PAD - 3)), Math.max(0, Math.floor(by - PAD - 3)), Math.ceil(bw + 2 * (PAD + 3)), Math.ceil(bh + 2 * (PAD + 3))]);
  for (const [bx, by, bw, bh] of caixas) for (let y = by; y < Math.min(h, by + bh); y++) for (let x = bx; x < Math.min(w, bx + bw); x++) inside[y * w + x] = 1;
  for (let i = 0; i < data.length; i++) if (!inside[i]) data[i] = 255;
  const meio = Math.max(24, Math.round(0.04 * w)); // letra cortada pela emenda pode não ter caixa em nenhum dos dois lados
  manterSoTexto(data, w, h, caixas, [upH - meio, upH + meio], { altMaxFaixa: Math.max(80, 3.5 * meio) }); // contorno, rabinho e hachuras que sobraram dentro da máscara
  let x1 = w, y1 = h, x2 = -1, y2 = -1;
  for (let i = 0; i < data.length; i++) if (data[i] < 140) { const x = i % w, y = (i / w) | 0; if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  const raw = sharp(data, { raw: { width: w, height: h, channels: 1 } });
  if (x2 < 0) return raw.png().toBuffer(); // sem tinta: devolve o recorte todo (a leitura sai vazia)
  const left = Math.max(0, x1 - PAD), top = Math.max(0, y1 - PAD);
  // ponto do recorte → página (a de cima até upH, a de baixo depois): serve à separação dos blocos de texto
  info.mapa = (cx, cy) => (top + cy < upH ? { page: A.number, x: x0 + left + cx, y: topA + top + cy } : { page: B.number, x: x0 + left + cx, y: top + cy - upH });
  info.emenda = upH - top;
  return raw.extract({ left, top, width: Math.min(w, x2 + PAD + 1) - left, height: Math.min(h, y2 + PAD + 1) - top }).png().toBuffer();
}

// Linhas escuras coladas na base da imagem anterior, na faixa do recorte: continuação de letra. null se não há, ou se passa de 40 px (é desenho).
export async function sobraAcima(anterior, c, max = 40) {
  const m = await anterior.metadata();
  if (c.left + c.width > m.width || m.height <= max) return null;
  const faixa = { left: c.left, top: m.height - max - 1, width: c.width, height: max + 1 };
  const g = await anterior.clone().extract(faixa).greyscale().raw().toBuffer();
  let linhas = 0;
  while (linhas <= max && g.subarray((max - linhas) * c.width, (max - linhas + 1) * c.width).some((v) => v < 100)) linhas++;
  if (!linhas || linhas > max) return null;
  const topo = m.height - linhas;
  return { linhas, topo, png: await anterior.clone().extract({ left: c.left, top: topo, width: c.width, height: linhas }).png().toBuffer() };
}

// Recorte da unidade em tons originais (uma região ou duas costuradas pela emenda).
export async function cropUnit(unit, pages, load, info = {}) {
  const img = await load(unit.pageIndex);
  const meta = await img.metadata();
  if (!unit.join) {
    const c = clampBox(unit.bbox, meta.width, meta.height);
    info.mapa = (cx, cy) => ({ page: unit.page, x: c.left + cx, y: c.top + cy });
    const corte = await img.clone().extract(c).png().toBuffer();
    // Letras com o topo na imagem anterior (poucos pixels, sem texto detectado lá): junta essas linhas para o OCR ler a letra inteira.
    const sobra = unit.bbox[1] <= 1 && unit.pageIndex > 0 ? await sobraAcima(await load(unit.pageIndex - 1), c) : null;
    if (!sobra) return corte;
    info.mapa = (cx, cy) => (cy < sobra.linhas ? { page: pages[unit.pageIndex - 1].number, x: c.left + cx, y: sobra.topo + cy } : { page: unit.page, x: c.left + cx, y: c.top + cy - sobra.linhas });
    return sharp({ create: { width: c.width, height: sobra.linhas + c.height, channels: 3, background: '#fff' } })
      .composite([{ input: sobra.png, top: 0, left: 0 }, { input: corte, top: sobra.linhas, left: 0 }]).png().toBuffer();
  }
  if (unit.join.balloon) return cropBalloonPair(unit, pages, load, info);
  const other = await load(unit.joinIndex);
  const om = await other.metadata();
  const x0 = Math.min(unit.bbox[0], unit.join.bbox[0]);
  const x1 = Math.max(unit.bbox[0] + unit.bbox[2], unit.join.bbox[0] + unit.join.bbox[2]);
  const left = Math.max(0, x0 - PAD);
  const width = Math.min(meta.width, om.width, x1 + PAD) - left;
  const top = Math.max(0, unit.bbox[1] - PAD);
  const upper = await img.clone().extract({ left, top, width, height: meta.height - top }).png().toBuffer();
  const lowerH = Math.min(om.height, unit.join.bbox[1] + unit.join.bbox[3] + PAD);
  const lower = await other.clone().extract({ left, top: 0, width, height: lowerH }).png().toBuffer();
  const heights = [meta.height - top, lowerH];
  info.mapa = (cx, cy) => (cy < heights[0] ? { page: unit.page, x: left + cx, y: top + cy } : { page: unit.join.page, x: left + cx, y: cy - heights[0] });
  info.emenda = heights[0];
  const costurado = await sharp({ create: { width, height: heights[0] + heights[1], channels: 3, background: '#fff' } })
    .composite([{ input: upper, top: 0, left: 0 }, { input: lower, top: heights[0], left: 0 }])
    .png().toBuffer();
  // só o texto das duas metades fica: o contorno e o rabinho de balões vizinhos que entraram na faixa viram letras falsas no OCR
  const idsBaixo = unit.join.textIds ?? [unit.join.textId];
  const caixas = [
    ...pages[unit.pageIndex].texts.filter((t) => unit.textIds.includes(t.id)).map((t) => [t.bbox[0] - left, t.bbox[1] - top, t.bbox[2], t.bbox[3]]),
    ...pages[unit.joinIndex].texts.filter((t) => idsBaixo.includes(t.id)).map((t) => [t.bbox[0] - left, heights[0] + t.bbox[1], t.bbox[2], t.bbox[3]]),
  ].map(([bx, by, bw, bh]) => [Math.max(0, Math.floor(bx - PAD - 3)), Math.max(0, Math.floor(by - PAD - 3)), Math.ceil(bw + 2 * (PAD + 3)), Math.ceil(bh + 2 * (PAD + 3))]);
  if (!caixas.length) return costurado;
  const g = await sharp(costurado).greyscale().raw().toBuffer({ resolveWithObject: true });
  const meio = Math.max(24, Math.round(0.04 * width));
  manterSoTexto(g.data, g.info.width, g.info.height, caixas, [heights[0] - meio, heights[0] + meio], { altMaxFaixa: Math.max(80, 3.5 * meio) });
  return sharp(g.data, { raw: { width: g.info.width, height: g.info.height, channels: 1 } }).png().toBuffer();
}

// Palavras do Tesseract (na imagem preparada: ampliada e com margem de 24 px) → blocos de texto em coordenadas da página.
async function blocosDoRecorteLido({ palavras, crop, preparado, mapa }) {
  if (!palavras?.length || !mapa) return null;
  const [c, p] = await Promise.all([sharp(crop).metadata(), sharp(preparado).metadata()]);
  const escala = (p.width - 48) / c.width;
  if (!(escala > 0)) return null;
  const deVolta = palavras.map((w) => ({ ...w, box: w.box.map((v, i) => (i < 2 ? (v - 24) / escala : v / escala)) }));
  return blocosDaLeitura(deVolta, (x, y) => mapa(x, y));
}

// Ajustes para o Tesseract: cinza, contraste, ampliação (letra pequena lê pior) e margem branca.
export async function prepare(png, boost = 0) {
  const meta = await sharp(png).metadata();
  const scale = Math.min(boost || (meta.height < 45 ? 3 : 2), MAX_WIDTH / meta.width);
  const { data, info } = await sharp(png).flatten({ background: '#fff' }).greyscale()
    .resize({ width: Math.max(1, Math.round(meta.width * scale)), kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true });
  // Esticar o contraste à mão (percentis 1–99, como o normalise do sharp): o .normalise() quebra no libvips do Windows
  // ("colourspace: parameter space not set").
  const hist = new Array(256).fill(0);
  for (const v of data) hist[v]++;
  const cut = (frac) => { let acc = 0; for (let i = 0; i < 256; i++) if ((acc += hist[i]) >= frac * data.length) return i; return 255; };
  const lo = cut(0.01), hi = Math.max(cut(0.99), lo + 1);
  const out = Buffer.from(data.map((v) => Math.max(0, Math.min(255, Math.round(((v - lo) * 255) / (hi - lo))))));
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 1 } })
    .extend({ top: 24, bottom: 24, left: 24, right: 24, background: '#fff' }).png().toBuffer();
}

// Letra com contorno grosso sobre arte (preta com borda branca, ou branca com borda preta) confunde o Tesseract. Isola uma das
// cores: "dark" deixa só o escuro (letra preta), "light" só o claro (letra branca); o resto vira fundo branco.
export async function isolate(png, mode) {
  const { data, info } = await sharp(png).flatten({ background: '#fff' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const [lo, hi] = mode === 'dark' ? [60, 140] : [120, 200];
  const out = Buffer.from(data.map((l) => { const t = Math.max(0, Math.min(1, (l - lo) / (hi - lo))); return Math.round((mode === 'dark' ? t : 1 - t) * 255); }));
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 1 } }).png().toBuffer();
}
// Fração de palavras (2+ letras) que existem em inglês: separa leitura de verdade de lixo com confiança alta.
const realWords = (text = '') => { const w = text.match(/[A-Za-z']{2,}/g) ?? []; return w.length ? w.filter((x) => isWord(x.toLowerCase())).length / w.length : 0; };
const believable = (r) => r.status === 'ok' || (realWords(r.text) >= 0.6 && (r.text.match(/[A-Za-z]/g) ?? []).length >= 3);
export const quality = (r) => (r.status === 'ok' ? 1000 : 0) + 600 * realWords(r.text) + 0.3 * (r.confidence ?? 0) - 20 * (r.doubtful?.length ?? 0);

export const segundaLeituraMelhor = (r, alt) => {
  const letras = (t) => (String(t).match(/[A-Za-z]/g) ?? []).length;
  return (alt.confidence ?? 0) >= 85 && realWords(alt.text) >= 0.8 && letras(alt.text) >= 4 && letras(alt.text) >= 0.6 * letras(r.text) && (alt.confidence ?? 0) > (r.confidence ?? 0) + 15;
};

// Balão só de reticências ("......"): o Tesseract não lê pontos. Vários pontos redondos do mesmo tamanho = "." repetido.
export async function readDots(cv, png) {
  const { data, info } = await sharp(png).flatten({ background: '#fff' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const gray = cv.matFromArray(info.height, info.width, cv.CV_8UC1, [...data]);
  const ink = new cv.Mat();
  cv.threshold(gray, ink, 128, 255, cv.THRESH_BINARY_INV);
  const { list } = components(cv, ink, 6);
  gray.delete();
  ink.delete();
  const round = list.every((c) => c.w / c.h > 0.7 && c.w / c.h < 1.4 && c.area / (c.w * c.h) > 0.55);
  const sizes = list.map((c) => Math.max(c.w, c.h));
  return list.length >= 2 && round && Math.max(...sizes) <= 1.8 * Math.min(...sizes) ? '.'.repeat(list.length) : '';
}

// Japonês e coreano: sem léxico para conferir palavras, vale a confiança do OCR e a escrita certa (veja ocr/cjk.js).
const crerCjk = (r) => r.status === 'ok' || (r.status === 'revisar' && (r.confidence ?? 0) >= 60);
const qualCjk = (r) => (r.status === 'ok' ? 1000 : 0) + 0.5 * (r.confidence ?? 0) - 20 * (r.doubtful?.length ?? 0);

// `lang`: idioma original ('en' é o padrão e roda exatamente como sempre; 'ja' e 'ko' usam o leitor de ocr/cjk.js, sem o PaddleOCR).
export async function ocrChapter(resultsFile, outDir, { lang = 'en', reader = lang === 'en' ? createMangaReader() : createCjkReader(lang), paddle, proximos = {}, log = console.log } = {}) {
  const crer = lang === 'en' ? believable : crerCjk, qual = lang === 'en' ? quality : qualCjk;
  const results = JSON.parse(await readFile(resultsFile, 'utf8'));
  const base = path.dirname(resultsFile);
  const pages = results.pages.filter((p) => !p.error);
  await mkdir(outDir, { recursive: true });
  let fixes = {};
  try {
    fixes = JSON.parse(await readFile(path.join(outDir, 'correcoes.json'), 'utf8'));
  } catch {} // sem correções ainda
  let anteriores = {};
  try { anteriores = JSON.parse(await readFile(path.join(outDir, 'anteriores.json'), 'utf8')); } catch {} // posição das falas no resultado publicado anterior
  const cache = new Map();
  const load = async (i) => {
    if (!cache.has(i)) {
      cache.size > 3 && cache.delete(cache.keys().next().value); // só as últimas páginas ficam na memória
      cache.set(i, sharp(path.resolve(base, pages[i].original)).flatten({ background: '#fff' }));
    }
    return cache.get(i);
  };
  await completePairs(pages, load);
  const gate = {};
  let units = buildUnits(pages, gate, proximos);
  if (gate.fora) log(`${gate.fora} texto(s) solto(s) fora dos balões ignorado(s) (só se lê dentro do balão, ou a até 5 px dele)`);
  if (lang !== 'en') paddle = null;
  else {
    paddle ??= await createPaddle();
    if (!paddle) log('Segundo OCR (PaddleOCR) não instalado: leitura só com Tesseract.');
  }
  const cv = await loadCv();
  const t0 = Date.now();
  let peak = 0;
  const out = [];
  try {
    // texto solto: completa a caixa se a Etapa 3 só achou pedaços, e junta blocos que passaram a ser o mesmo texto
    let gray = { index: -1 };
    for (const u of units) {
      if (u.kind !== 'free_text' || u.join) continue;
      if (gray.index !== u.pageIndex) { const r = await (await load(u.pageIndex)).clone().greyscale().raw().toBuffer({ resolveWithObject: true }); gray = { index: u.pageIndex, data: r.data, W: r.info.width, H: r.info.height }; }
      const refinada = refineBlock(gray.data, gray.W, gray.H, u.bbox);
      // legenda ao lado do balão: a caixa não cresce para o texto do balão vizinho (a tinta de "BIT." colada em "What a" virava "DNEY IT.")
      u.bbox = u.proximoDoBalao ? [Math.max(refinada[0], u.bbox[0] - 6), Math.max(refinada[1], u.bbox[1] - 6), 0, 0].map((v, i, a) => (i < 2 ? v : [Math.min(refinada[0] + refinada[2], u.bbox[0] + u.bbox[2] + 6) - a[0], Math.min(refinada[1] + refinada[3], u.bbox[1] + u.bbox[3] + 6) - a[1]][i - 2])) : refinada;
    }
    units = mergeOverlapping(units);
    for (const u of units) {
      const t1 = Date.now();
      const cropInfo = {};
      const crop = await cropUnit(u, pages, load, cropInfo);
      const vertical = u.orientation === 'vertical';
      const preparado = await prepare(crop);
      let r = await reader.read(preparado, undefined, { vertical });
      r.engine = 'Tesseract';
      const palavras = r.palavras; // só a primeira leitura (recorte inteiro, sem variantes) serve para localizar os blocos
      const textoInicial = r.text;
      const bruto = r.bruto ?? r.raw ?? r.text; // o que o Tesseract leu, antes de qualquer filtro ou resgate
      let motivoVazio = r.motivoVazio;
      let triedPaddle = false;
      if ((u.kind === 'free_text' || u.livre) && r.status !== 'ok') { // texto solto duvidoso: variantes que isolam a cor da letra + Paddle; fica a leitura com mais palavras reais
        for (const mode of ['dark', 'light']) {
          const alt = await reader.read(await prepare(await isolate(crop, mode)), undefined, { vertical });
          alt.engine = 'Tesseract';
          if (crer(alt) && qual(alt) > qual(r)) r = alt;
        }
        const alt = await paddle?.read(crop);
        triedPaddle = true;
        if (alt?.text) { const p = { text: alt.text, status: 'revisar', confidence: alt.confidence, doubtful: [], engine: paddle.name }; if (crer(p) && qual(p) > qual(r)) r = p; }
      }
      if (r.status === 'vazio') {
        const dots = await readDots(cv, crop);
        const alt = dots || triedPaddle ? null : await paddle?.read(crop);
        if (dots) Object.assign(r, { text: dots, status: 'revisar', confidence: 0, doubtful: [dots], engine: 'pontos' });
        else if (alt?.text) Object.assign(r, { text: alt.text, status: 'revisar', confidence: alt.confidence, doubtful: [], engine: paddle.name });
      }
      // Fala de balão que o Tesseract leu mal (letra colorida, fonte condensada): o segundo OCR costuma ler certo. Só troca quando ele é seguro e
      // quase todo de palavras reais; continua "revisar", então a limpeza segue exigindo as condições rigorosas.
      if (lang === 'en' && !triedPaddle && r.status === 'revisar' && ((r.confidence ?? 0) < 75 || realWords(r.text) < 0.7)) {
        const alt = await paddle?.read(crop);
        if (alt?.text && segundaLeituraMelhor(r, alt)) { r = { text: alt.text, status: 'revisar', confidence: alt.confidence, doubtful: [], engine: paddle.name }; triedPaddle = true; }
      }
      const poucas = lang === 'en' ? (r.text.match(/[A-Za-z]/g) ?? []).length <= 3 && realWords(r.text) < 0.6 : (r.text.match(/\p{L}/gu) ?? []).length <= 1;
      if (u.kind === 'free_text' && r.status !== 'ok' && poucas) { r = { text: '', status: 'vazio', confidence: 0, doubtful: [], engine: r.engine }; motivoVazio = 'texto-solto-com-poucas-letras'; } // 'roo', 'ANE': ruído, não texto
      if (u.detOnly && r.status !== 'ok' && !(crer(r) && (r.confidence ?? 0) >= 55)) { r = { text: '', status: 'vazio', confidence: 0, doubtful: [], engine: r.engine }; motivoVazio = 'regiao-so-do-detector-sem-texto-legivel'; } // região do detector sem texto legível: arte, não fala
      // Mais de um bloco de texto no mesmo balão (balões ligados): guarda onde cada bloco está. Só vale se a leitura final é a da primeira passada.
      const blocosDoRecorte = lang === 'en' && !vertical && r.engine === 'Tesseract' && r.text === textoInicial && r.status !== 'vazio' ? await blocosDoRecorteLido({ palavras, crop, preparado, mapa: cropInfo.mapa }) : null;
      peak = Math.max(peak, process.memoryUsage().rss);
      const entry = {
        id: u.id, page: u.page, file: u.file, kind: u.kind, balloonId: u.balloonId, textIds: u.textIds, bbox: u.bbox, source: u.detOnly ? 'etapa8' : 'etapa3',
        ...(u.separadaDoBalao != null ? { separadaDoBalao: u.separadaDoBalao } : {}), ...(u.proximoDoBalao ? { proximoDoBalao: u.proximoDoBalao } : {}), ...(u.balaoModelo ? { balaoModelo: u.balaoModelo } : {}), // Etapa 1/3: fala separada de balão que se toca; balão do modelo (só localização)
        ...(u.livre ? { livre: true } : {}),
        orientation: u.orientation, joinedWith: u.join ? { page: u.join.page, textId: u.join.textId, ...(u.join.balloon ? { balloonId: u.join.balloonId } : {}), ...(u.join.virtual ? { polygon: u.join.polygon, bbox: u.join.bbox } : {}) } : null,
        ...(blocosDoRecorte ? { blocos: blocosDoRecorte } : {}),
        text: r.text, ocrText: r.text, status: r.status, engine: r.engine, confidence: r.confidence, doubtful: r.doubtful ?? [], edited: false,
        // rastreabilidade: o que o Tesseract leu e, se a região saiu vazia, por quê (antes o texto lido sumia junto com o status)
        ...(bruto && bruto !== r.text ? { bruto } : {}), ...(r.status === 'vazio' ? { motivoVazio: motivoVazio ?? 'sem-palavra-valida' } : {}),
        ms: Date.now() - t1,
      };
      if (lang === 'en' && entry.status !== 'vazio') { // troca de letra com evidência (U lido "LI", "T'M"); `ocrText` guarda o original
        const cor = corrigirLeitura(entry.text);
        if (cor.correcoes.length) {
          Object.assign(entry, { text: cor.texto, correcoes: cor.correcoes });
          for (const b of entry.blocos ?? []) if (b.text) b.text = corrigirLeitura(b.text).texto;
        }
      }
      if (fixes[u.id] !== undefined) {
        // a correção é da fala que tinha este id ANTES; se o id agora aponta para outra fala (capítulo refeito com detecção diferente), não vale
        const { ignorados } = filtrarPorAncora({ [u.id]: fixes[u.id] }, new Map([[u.id, { file: u.file, bbox: u.bbox }]]), anteriores);
        if (ignorados.length) log(`AVISO: correção de OCR da fala ${u.id} ignorada: ${ignorados[0].motivo}.`);
        else Object.assign(entry, { text: fixes[u.id], status: 'editado', edited: true });
      }
      if (entry.edited) delete entry.blocos; // texto corrigido à mão: os blocos lidos não correspondem mais a ele
      if (entry.livre && !entry.edited) { // texto sem balão: só segue o que é leitura de frase; o resto fica registrado, sem o texto
        const motivo = entry.status === 'vazio' ? 'sem-leitura' : recusaDeTextoLivre(entry.text, entry.confidence);
        if (motivo) {
          (gate.foraLista ??= []).push({ pagina: u.page, arquivo: u.file, textoId: u.textIds[0], tipo: 'texto-livre', origem: 'modelo', bbox: u.bbox, motivo: `texto-livre:${motivo}`, confianca: entry.confidence });
          progresso({ etapa: 'etapa4a', feitas: out.length, total: units.length });
          continue;
        }
      }
      out.push(entry);
      progresso({ etapa: 'etapa4a', feitas: out.length, total: units.length });
    }
  } finally {
    await reader.close();
  }
  // página de anúncio ou créditos (2+ blocos promocionais): nenhum texto sem balão dela é fala ("REACH OUT!")
  for (const d of [...out]) {
    if (!d.livre || d.edited || (gate.foraLista ?? []).filter((q) => q.arquivo === d.file && q.motivo === 'texto-livre:anuncio-ou-creditos').length < 2) continue;
    out.splice(out.indexOf(d), 1);
    gate.foraLista.push({ pagina: d.page, arquivo: d.file, textoId: d.textIds[0], tipo: 'texto-livre', origem: 'modelo', bbox: d.bbox, motivo: 'texto-livre:pagina-de-anuncio', confianca: d.confidence });
  }
  // leitura duvidosa sobre o texto que já foi lido junto com a imagem anterior ("ANY RIFT HAS I" por cima de uma manchete cortada): é a mesma fala
  const costuradas = units.filter((u) => u.join && u.join.bbox);
  for (const o of out) {
    if (o.status === 'ok' || o.status === 'vazio') continue;
    if (!costuradas.some((u) => u.id !== o.id && pages[u.joinIndex]?.file === o.file && mesmaRegiao(o.bbox, u.join.bbox))) continue;
    Object.assign(o, { bruto: o.text, text: '', ocrText: '', status: 'vazio', doubtful: [], motivoVazio: 'repetida-da-emenda' });
    delete o.blocos;
  }
  // a mesma fala lida duas vezes (dois candidatos de balão para o mesmo balão): fica a melhor leitura; a outra segue no rastro, sem tradução
  let duplicadas = 0;
  for (const p of pages) {
    const daPagina = out.filter((o) => o.page === p.number && o.file === p.file);
    if (daPagina.length < 2) continue;
    const validados = new Set([...validarBaloes(p.balloons ?? [], p.modelo?.deteccoes ?? [])].filter(([, v]) => v.validado).map(([id]) => id));
    for (const [id, d] of acharDuplicatas(daPagina, { validados, qualidade: quality })) {
      const o = daPagina.find((x) => x.id === id);
      Object.assign(o, { duplicadaDe: d.de, duplicata: { motivo: d.motivo, cobertura: d.cobertura }, bruto: o.text, text: '', ocrText: '', status: 'vazio', doubtful: [], motivoVazio: 'duplicada-de-outra-fala' });
      delete o.blocos;
      duplicadas++;
    }
  }
  if (duplicadas) log(`${duplicadas} fala(s) lida(s) duas vezes no mesmo balão: ficou a melhor leitura, a outra não é traduzida (continua no rastro).`);
  const byPage = results.pages.map((p) => ({ number: p.number, file: p.file, units: out.filter((o) => o.page === p.number && o.file === p.file) }));
  const stats = { units: out.length, ...(duplicadas ? { duplicadas } : {}), ...(gate.fora ? { foraDoBalao: gate.fora } : {}), ...(gate.proximos ? { textosProximosDoBalao: gate.proximos } : {}), ...(gate.legendas ? { legendasProximasDoBalao: gate.legendas } : {}), ms: Date.now() - t0, peakRssMB: Math.round(peak / 1048576), byStatus: out.reduce((m, o) => ({ ...m, [o.status]: (m[o.status] ?? 0) + 1 }), {}) };
  const doc = { generatedAt: new Date().toISOString(), source: path.relative(outDir, resultsFile).split(path.sep).join('/'), ...(lang !== 'en' ? { idioma: lang } : {}), stats, ...(gate.foraLista?.length ? { descartes: gate.foraLista } : {}), ...(gate.proximosLista?.length ? { proximos: gate.proximosLista } : {}), pages: byPage };
  if (lang !== 'en') doc.stats.semTexto = out.length - out.filter((o) => o.status !== 'vazio' && o.text).length;
  const avisos = avisosDoOcr({ out, lang });
  if (avisos.length) {
    doc.avisos = avisos.map((a) => a.texto); doc.aviso = doc.avisos[0]; // `aviso` (o primeiro) é o campo antigo
    const sugerido = avisos.find((a) => a.idiomaSugerido)?.idiomaSugerido;
    if (sugerido) doc.idiomaSugerido = sugerido;
    for (const a of avisos) log(`AVISO: ${a.texto}`);
  }
  await writeFile(path.join(outDir, 'ocr.json'), JSON.stringify(doc, null, 2));
  log(`${out.length} regiões lidas em ${(stats.ms / 1000).toFixed(1)} s; pico de memória ${stats.peakRssMB} MB; ${JSON.stringify(stats.byStatus)}`);
  return doc;
}
