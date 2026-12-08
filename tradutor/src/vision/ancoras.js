// Edições e correções são guardadas por ID da fala ("p001-b3"). Ao refazer um capítulo a detecção pode mudar e o mesmo ID passar a apontar para
// OUTRA fala (um balão novo na frente desloca os ids seguintes). Então a edição (ou correção de OCR) feita para a fala antiga cairia na errada.
// A âncora é a posição que a fala tinha no resultado publicado ANTERIOR (arquivo da página + caixa): só vale se a fala atual com aquele ID
// está no mesmo lugar. Sem resultado anterior não há como conferir e a entrada vale como sempre valeu.
import { readFile } from 'node:fs/promises';

const IOU_MIN = 0.3; // as caixas mudam um pouco entre detecções; fala diferente não sobrepõe isto
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
export const iou = (a, b) => { const i = inter(a, b); return i / (a[2] * a[3] + b[2] * b[3] - i || 1); };

// { id: { file, bbox } } do traducao.json publicado (formato do leitor: pages[].units[]). Arquivo ausente ou ilegível = {}.
export async function lerAnteriores(traducaoJson) {
  try {
    const d = JSON.parse(await readFile(traducaoJson, 'utf8'));
    const out = {};
    for (const p of d.pages ?? []) for (const u of p.units ?? []) if (u.id && Array.isArray(u.bbox)) out[u.id] = { file: p.file, bbox: u.bbox };
    return out;
  } catch { return {}; }
}

// itens: { id: texto }. atuais: Map id → { file, bbox } da fala de agora. Devolve { validos, ignorados: [{ id, motivo }] }.
export function filtrarPorAncora(itens, atuais, anteriores) {
  const validos = {}, ignorados = [];
  for (const [id, texto] of Object.entries(itens ?? {})) {
    const ant = anteriores?.[id], atual = atuais.get(id);
    if (!ant) { validos[id] = texto; continue; }                                         // sem âncora: não há como conferir
    if (!atual) { ignorados.push({ id, motivo: 'a fala com este id não existe mais' }); continue; }
    if (atual.file !== ant.file || iou(atual.bbox, ant.bbox) < IOU_MIN) { ignorados.push({ id, motivo: 'o id agora aponta para outra fala (mudou de lugar na página)' }); continue; }
    validos[id] = texto;
  }
  return { validos, ignorados };
}
