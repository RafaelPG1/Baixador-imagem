// Texto de fala colado no contorno de um balão, mas FORA da área que a detecção clássica entregou (balão com gradiente, polígono cortado
// no meio da fala). Antes o texto solto só era ligado ao balão se o CENTRO da caixa ficasse a até MARGEM (5 px) do contorno; a linha de baixo
// de uma fala (“CHILD IS HIS DAUGHTER.”) tem o centro bem fora do polígono mesmo tocando nele, e era descartada em silêncio.
//
// Não é uma busca nova pela página: só decide o destino de caixas que a Etapa 3/8 já tinha achado e que iam ser descartadas.
// Para virar fala do balão a caixa precisa, ao mesmo tempo:
//   1. ser texto solto (`free_text`): efeito sonoro (`sfx`) nunca é ligado;
//   2. estar a até `margemProxima` px do contorno, medido da BORDA da caixa (não do centro);
//   3. continuar uma fala que o balão já tem: sobrepor na horizontal uma linha dele e ficar a menos de ~1 linha de altura dela;
//   4. ter tamanho de texto (não é espinho do contorno, fio de cabelo, ponto).
// A limpeza continua autorizada só dentro do polígono (+MARGEM): a linha ligada é lida e traduzida, e a tradução vai por cima do original.
//
// Segunda via (legenda): narração/pensamento escrito solto ao lado do balão, em letra fina e sem caixa (“What a pair of lungs.”). Não continua
// nenhuma fala do balão, então vira unidade própria, com o balão mais próximo anotado (`proximoDoBalao`), lida e traduzida no lugar do original.
// Precisa de texto solto (não efeito), em linha (≥ 40 px de largura e mais larga que alta), com altura de letra de texto (≤ 7% da largura da página), a até `margemLegenda` px do contorno, OU colado
// (≤ 5 alturas de linha, mesma faixa horizontal, altura parecida) a outra legenda aceita da mesma página. Quem decide se é mesmo uma frase legível
// é o OCR (2+ palavras lidas com segurança): letreiro coreano e arte que o detector confundiu com texto caem ali, não aqui.
import { MARGEM, distanciaAoContorno, inPolygon } from './regiao.js';

const AMOSTRAS = 8;
const FALA = ['balloon_text', 'narration'];

// Menor distância entre a caixa [x, y, w, h] e o contorno do polígono; 0 se a caixa toca ou entra no balão.
export function distanciaDaCaixa(bbox, poly) {
  const [x, y, w, h] = bbox;
  let melhor = Infinity;
  for (let i = 0; i <= AMOSTRAS; i++) {
    for (const p of [[x + (w * i) / AMOSTRAS, y], [x + (w * i) / AMOSTRAS, y + h], [x, y + (h * i) / AMOSTRAS], [x + w, y + (h * i) / AMOSTRAS]]) {
      if (inPolygon(p, poly)) return 0;
      melhor = Math.min(melhor, distanciaAoContorno(p, poly));
    }
  }
  return melhor;
}

const mediana = (v) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const sobreposicaoX = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));

// Distância máxima (px) aceita entre a caixa e o contorno. Acompanha o tamanho do texto do próprio balão (a resolução da página e a escala
// da fonte entram por aí): meia altura da linha típica, entre MARGEM e 40 px. Sem texto no balão, só a MARGEM.
export function margemProxima(texts, balloon) {
  const hs = texts.filter((t) => t.balloonId === balloon.id && FALA.includes(t.kind)).map((t) => t.bbox[3]);
  return hs.length ? Math.max(MARGEM, Math.min(40, Math.round(0.5 * mediana(hs)))) : MARGEM;
}

// Continuação de uma fala do balão: sobrepõe na horizontal (≥40% da menor largura) e a distância vertical é de até 1,2× a maior altura.
export function continuaFala(texts, balloon, box) {
  return texts.some((t) => t.balloonId === balloon.id && FALA.includes(t.kind)
    && sobreposicaoX(t.bbox, box) >= 0.4 * Math.min(t.bbox[2], box[2])
    && Math.max(t.bbox[1], box[1]) - Math.min(t.bbox[1] + t.bbox[3], box[1] + box[3]) <= 1.2 * Math.max(t.bbox[3], box[3])
    && Math.max(t.bbox[2], box[2]) <= 3 * Math.min(t.bbox[2], box[2]));
}

// { balloon, distancia, margem } se o texto solto `t` é continuação de fala de um balão da página; senão { motivo } (por que ficou de fora).
// `opcoes.margem` fixa a distância (testes de calibragem); sem ele vale margemProxima().
export function balaoProximo(page, t, opcoes = {}) {
  if (t.kind !== 'free_text') return { motivo: 'efeito-sonoro' };
  const [, , w, h] = t.bbox;
  if (w < 16 || h < 12 || w * h < 300 || w < 0.3 * h) return { motivo: 'caixa-pequena-ou-fina' }; // espinho do contorno, fio de cabelo, ponto
  let melhor = null, algumaPerto = false;
  for (const b of page.balloons ?? []) {
    if (!b.polygon?.length || b.virtual) continue;
    const margem = opcoes.margem ?? margemProxima(page.texts, b);
    const d = distanciaDaCaixa(t.bbox, b.polygon);
    if (d > margem) continue;
    algumaPerto = true;
    if (!continuaFala(page.texts, b, t.bbox)) continue;
    if (!melhor || d < melhor.distancia) melhor = { balloon: b, distancia: Math.round(d), margem };
  }
  return melhor ?? { motivo: algumaPerto ? 'nao-continua-fala-do-balao' : 'longe-do-balao' };
}

// Distância máxima (px) para a legenda solta: 15% da largura da página (120 px em 800), nunca menos que a margem das falas.
export function margemLegenda(page) {
  return Math.max(MARGEM, Math.round(0.15 * (page.width ?? 800)));
}

const alturaDeTexto = (page, h) => h <= 0.07 * (page.width ?? 800);
const caixaDeTexto = ([, , w, h]) => !(w < 16 || h < 12 || w * h < 300 || w < 0.3 * h);
const caixaDeLegenda = ([, , w, h]) => w >= 40 && w >= 1.2 * h; // legenda é palavra(s) em linha: ponto, ornamento e letra solta ficam de fora

// Classifica os textos soltos (free_text/sfx sem balão) que a regra do centro (balaoDoTexto) não ligou.
// Devolve Map(id → { via: 'fala' | 'legenda' | 'legenda-vizinha', balloon, distancia, margem } | { motivo }).
export function classificarSoltos(page, soltos, opcoes = {}) {
  const out = new Map();
  const aceitos = [];
  const porDistancia = [];
  for (const t of soltos) {
    const fala = balaoProximo(page, t, opcoes);
    if (fala.balloon) { out.set(t.id, { via: 'fala', ...fala }); continue; }
    if (t.kind !== 'free_text' || !caixaDeTexto(t.bbox) || !caixaDeLegenda(t.bbox) || !alturaDeTexto(page, t.bbox[3])) { out.set(t.id, { motivo: fala.motivo === 'efeito-sonoro' ? fala.motivo : t.kind !== 'free_text' || !caixaDeTexto(t.bbox) ? fala.motivo : !caixaDeLegenda(t.bbox) ? 'caixa-nao-parece-legenda' : 'letra-grande-demais-para-legenda' }); continue; }
    let perto = null;
    const margem = opcoes.margemLegenda ?? margemLegenda(page);
    for (const b of page.balloons ?? []) {
      if (!b.polygon?.length || b.virtual) continue;
      const d = distanciaDaCaixa(t.bbox, b.polygon);
      if (d <= margem && (!perto || d < perto.distancia)) perto = { balloon: b, distancia: Math.round(d), margem };
    }
    if (perto) { const r = { via: 'legenda', ...perto }; out.set(t.id, r); aceitos.push([t, r]); } else porDistancia.push(t);
  }
  // Linhas da MESMA legenda (colada, até 1,2 linha de folga, mesma faixa) herdam o balão da linha que passou; depois, uma legenda vizinha do mesmo
  // bloco (≤ 5 linhas, mesma faixa, altura de letra parecida) herda dela, e as linhas desta também. Um salto de bloco só.
  const colada = (a, t) => { const h = Math.max(a.bbox[3], t.bbox[3]); return Math.max(a.bbox[1], t.bbox[1]) - Math.min(a.bbox[1] + a.bbox[3], t.bbox[1] + t.bbox[3]) <= 1.2 * h && sobreposicaoX(a.bbox, t.bbox) >= 0.4 * Math.min(a.bbox[2], t.bbox[2]) && Math.min(a.bbox[3], t.bbox[3]) >= 0.6 * h; };
  const vizinha = (a, t) => { const h = Math.max(a.bbox[3], t.bbox[3]); return Math.max(a.bbox[1], t.bbox[1]) - Math.min(a.bbox[1] + a.bbox[3], t.bbox[1] + t.bbox[3]) <= 5 * h && sobreposicaoX(a.bbox, t.bbox) >= 0.4 * Math.min(a.bbox[2], t.bbox[2]) && Math.min(a.bbox[3], t.bbox[3]) >= 0.6 * h; };
  const herdar = (regra, via) => { // devolve quantas linhas entraram
    let n = 0, mudou = true;
    while (mudou) {
      mudou = false;
      for (const t of porDistancia) {
        if (out.has(t.id)) continue;
        const dono = aceitos.find(([a]) => regra(a, t));
        if (!dono) continue;
        const r = { via, balloon: dono[1].balloon, distancia: Math.round(distanciaDaCaixa(t.bbox, dono[1].balloon.polygon)), margem: dono[1].margem };
        out.set(t.id, r); aceitos.push([t, r]); mudou = true; n++;
      }
    }
    return n;
  };
  herdar(colada, 'legenda');
  const sementes = aceitos.length;
  const novos = [];
  for (const t of porDistancia) { if (out.has(t.id)) continue; const dono = aceitos.slice(0, sementes).find(([a]) => vizinha(a, t)); if (dono) { const r = { via: 'legenda-vizinha', balloon: dono[1].balloon, distancia: Math.round(distanciaDaCaixa(t.bbox, dono[1].balloon.polygon)), margem: dono[1].margem }; out.set(t.id, r); novos.push([t, r]); } }
  aceitos.push(...novos);
  herdar(colada, 'legenda-vizinha');
  for (const t of porDistancia) if (!out.has(t.id)) out.set(t.id, { motivo: 'longe-do-balao' });
  return out;
}
