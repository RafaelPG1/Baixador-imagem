// Etapa 4: o contexto da obra que acompanha cada pedido de tradução ao modelo local, e as verificações do que volta. Funções puras (sem rede).
//
// Por que existe (capítulo real de 46 páginas, traduzido com translategemma:4b):
//  - "SINCE MY MANA'S RUNNING LOW," virou "Como o combustível do meu veículo está acabando,": a fala foi traduzida SOZINHA, sem nada da obra;
//  - o glossario.json só servia para marcar "revisar" DEPOIS; o modelo nunca o via;
//  - quando um lote caía, as falas iam uma a uma com o prompt cru: a queda custava o contexto.
// Aqui: o glossário e a nota da obra viram parte do prompt (só os termos que a fala tem), as falas anteriores da mesma cena acompanham a
// tradução individual, e a resposta é conferida (vazamento de instrução, fala não traduzida, termo do glossário ausente).
import { PADRAO } from '../idioma.js';

export const MAX_PREVIAS = 3;          // falas anteriores (com a tradução já feita) mostradas como contexto
export const MAX_NOTA = 600;           // caracteres da nota da obra que vão ao prompt
export const MAX_TERMOS = 12;          // termos do glossário por pedido (o glossário todo não cabe no num_ctx 4096 do modelo local)

// glossario.json: { "TERMO": "tradução" }. Chaves entre sublinhados duplos são METADADOS da obra, não termos: "__contexto__" é uma nota livre
// (gênero, ambientação, tom, quem fala com quem). O formato continua { "chave": "texto" }, então arquivos antigos valem sem mudar nada.
export function lerGlossario(raw) {
  const termos = [];
  let nota = '';
  for (const [k, v] of Object.entries(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {})) {
    if (typeof v !== 'string' || !v.trim()) continue;
    if (/^__.+__$/.test(k)) { if (k === '__contexto__') nota = v.trim().slice(0, MAX_NOTA); continue; }
    termos.push([k.trim(), v.trim()]);
  }
  return { termos, nota };
}

const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Termos do glossário que a fala tem. Inglês: palavra inteira ("MANA" casa em "MANA'S"). Japonês/coreano não têm espaço: vale se o texto contém o termo.
export function termosDaFala(source, termos, lang = PADRAO) {
  const s = String(source ?? '');
  const tem = (term) => (lang === PADRAO || /^[\x00-\x7F]+$/.test(term) ? new RegExp(`(?<![\\p{L}\\p{N}])${esc(term)}(?![\\p{L}\\p{N}])`, 'iu').test(s) : s.includes(term));
  return termos.filter(([t]) => t && tem(t)).slice(0, MAX_TERMOS);
}

// O que acompanha o pedido ao modelo: { termos, nota, previas } ou null se não há nada a acrescentar.
//  fontes: as falas do pedido (uma no modo individual, várias num lote); previas: [{ en, pt }] das falas anteriores já traduzidas.
//  nivel: 0 = tudo; 1 = só termos e nota (sem as falas anteriores); 2+ = nada (o prompt cru de sempre).
export function extrasDoPedido({ fontes, glossario, previas = [], lang = PADRAO, nivel = 0 }) {
  if (nivel >= 2 || !glossario) return null;
  const vistos = new Map();
  for (const f of fontes) for (const [t, pt] of termosDaFala(f, glossario.termos, lang)) vistos.set(t.toLowerCase(), [t, pt]);
  const extras = {
    termos: [...vistos.values()].slice(0, MAX_TERMOS),
    nota: glossario.nota || '',
    previas: nivel === 0 ? previas.slice(-MAX_PREVIAS) : [],
  };
  return extras.termos.length || extras.nota || extras.previas.length ? extras : null;
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// A resposta repetiu partes do pedido (instrução ou fala de contexto) em vez de só traduzir? Devolve o motivo ou null.
export function vazamento(saida, extras) {
  const s = String(saida ?? '');
  if (/\b(fixed terms of this work|about this work|only for context|the previous lines of the same scene)\b/i.test(s)) return 'a resposta repetiu a instrução do pedido';
  if (/^\s*(EN|PT)\s*:/m.test(s)) return 'a resposta trouxe as marcas EN:/PT: das falas de contexto';
  const n = norm(s);
  for (const p of extras?.previas ?? []) if (norm(p.pt).length >= 14 && n.includes(norm(p.pt))) return 'a resposta repetiu uma fala de contexto';
  return null;
}

// Conferência de uma tradução pronta. Devolve [{ codigo, detalhe }]; vazio = nada a apontar.
//  - nao-traduzida: a "tradução" é o próprio texto de origem (3+ palavras);
//  - glossario: um termo do glossário está na fala e a tradução não o usa.
export function problemasDaTraducao(source, traducao, glossario, lang = PADRAO) {
  const out = [];
  const s = norm(source), t = norm(traducao);
  if (s && s === t && s.split(' ').length >= 3) out.push({ codigo: 'nao-traduzida', detalhe: 'a tradução é igual ao texto de origem' });
  if (glossario) {
    for (const [termo, pt] of termosDaFala(source, glossario.termos, lang)) if (!String(traducao).toLowerCase().includes(pt.toLowerCase())) out.push({ codigo: 'glossario', detalhe: `"${termo}" deveria sair como "${pt}"` });
  }
  return out;
}

// Registro de uma queda (para o traducao.json e o rastro): o que falhou, em que escopo e o que o modelo devolveu no fim.
export function registroDeQueda(err, { escopo, ids = [], tentativa } = {}) {
  return {
    escopo, ids, ...(tentativa != null ? { tentativa } : {}),
    codigo: err?.code ?? 'ERRO', mensagem: String(err?.message ?? err).slice(0, 300),
    ...(err?.partial ? { fimDaResposta: String(err.partial).replace(/\s+/g, ' ').slice(-120) } : {}),
  };
}
