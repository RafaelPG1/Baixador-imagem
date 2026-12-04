// Confronta os balões do método clássico (Etapa 3: polígono preciso, mas sem saber o que é balão) com as detecções do modelo (sabe o que é
// balão, mas só devolve caixas). Balão VALIDADO = o modelo concorda que ali há um balão. Rosto, parede, calha branca e título não viram balão
// validado, por mais "claros com tinta" que pareçam. Funções puras: não leem imagem nem modelo.
//
// Limiares NÃO calibrados com páginas reais (o modelo não pôde ser executado onde isto foi escrito): ajuste depois de olhar o diagnóstico.
export const LIMIARES = {
  scoreBalao: 0.35,       // confiança mínima de uma caixa "bubble"
  scoreTexto: 0.35,       // confiança mínima de uma caixa "text_bubble"
  iouMin: 0.5,            // sobreposição mínima entre a caixa do polígono e a caixa do modelo
  iouFrouxo: 0.35,        // vale se o polígono está quase todo dentro da caixa do modelo (contidoMin)
  contidoMin: 0.85,
  textoNarracao: 0.15,    // narração (caixa retangular) pode não ter caixa "bubble": vale com texto do modelo cobrindo isto da caixa
};

const area = (b) => b[2] * b[3];
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
const iou = (a, b) => { const i = inter(a, b); return i / (area(a) + area(b) - i || 1); };

// Devolve Map(id do balão → { validado, via, motivo, iou, score, caixa, textos }).
//  via 'bubble': caixa do modelo concorda com a do polígono; `caixa` é essa caixa (a limpeza fica dentro dela).
//  via 'texto' : só narração, com texto do modelo cobrindo parte relevante da caixa.
export function validarBaloes(balloons, deteccoes, lim = LIMIARES) {
  const baloes = deteccoes.filter((d) => d.classe === 'bubble' && d.score >= lim.scoreBalao);
  const textos = deteccoes.filter((d) => d.classe === 'text_bubble' && d.score >= lim.scoreTexto);
  const out = new Map();
  for (const b of balloons) {
    let melhor = null;
    for (const d of baloes) {
      const i = iou(b.bbox, d.bbox), contido = inter(b.bbox, d.bbox) / (area(b.bbox) || 1);
      if (i > 0 && (!melhor || i > melhor.iou)) melhor = { iou: i, contido, score: d.score, caixa: d.bbox };
    }
    const doBalao = textos.filter((t) => inter(t.bbox, b.bbox) / (area(t.bbox) || 1) >= 0.5);
    const base = { iou: melhor ? Math.round(melhor.iou * 100) / 100 : 0, score: melhor?.score ?? null, textos: doBalao.length };
    if (melhor && (melhor.iou >= lim.iouMin || (melhor.contido >= lim.contidoMin && melhor.iou >= lim.iouFrouxo))) { out.set(b.id, { ...base, validado: true, via: 'bubble', caixa: melhor.caixa }); continue; }
    const coberto = doBalao.reduce((s, t) => s + area(t.bbox), 0) / (area(b.bbox) || 1);
    if (b.kind === 'narration' && coberto >= lim.textoNarracao) { out.set(b.id, { ...base, validado: true, via: 'texto', caixa: null }); continue; }
    out.set(b.id, { ...base, validado: false, via: null, motivo: melhor ? 'caixa-do-modelo-nao-concorda' : 'sem-caixa-do-modelo', caixa: null });
  }
  return out;
}

// Para comparar os dois detectores: balões do modelo que o método clássico não achou (falsos negativos do clássico, ou erro do modelo).
export function baloesSemPoligono(balloons, deteccoes, lim = LIMIARES) {
  return deteccoes.filter((d) => d.classe === 'bubble' && d.score >= lim.scoreBalao && !balloons.some((b) => iou(b.bbox, d.bbox) > 0.3));
}
