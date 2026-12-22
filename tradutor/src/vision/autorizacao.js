// Etapa 6, portão de autorização: o que PODE ser encaminhado para limpeza. Tudo aqui só ajuda a NÃO apagar; nada daqui lê texto
// nem muda a detecção. Na dúvida, o original fica como está e a tradução aparece só no tooltip.
//
//  1. Texto reconhecido: só se limpa onde há texto lido com segurança. Balão detectado sem leitura confiável (arte que pareceu balão,
//     leitura de lixo) não é limpo. O léxico sozinho NÃO basta: ele é tolerante (no lixo "DOO HZ SEs CAL Sores Ba TA A A pe Ze Leaves en: VC"
//     9 de 12 tokens contam como palavra), então a confiança do OCR entra junto.
//  2. Caixa dentro do balão: a limpeza "à força" não tem limite próprio além da caixa lida; ela só vale se a caixa inteira está dentro
//     do balão (ou a até MARGEM px do contorno) e não é enorme.
//  3. Teto de área: o que a limpeza pinta não pode passar de TETO_APAGADO vezes a área da caixa do texto lido.
//  4. Balão validado por evidência independente do OCR (autorizarLimpeza, abaixo): o modelo de balões (modo "modelo"), a confirmação do
//     detector de texto da Etapa 8 (modo "detector-texto") ou, sem nenhum dos dois, só a leitura (modo "ocr-apenas", o mais fraco).
//     Este é o ÚNICO lugar que decide se uma região pode ser limpa: cleanUnit, cleanForce e cleanFree recusam rodar sem o recibo que
//     autorizarLimpeza devolve (exigirAutorizacao).
//
// Limiares NÃO calibrados com páginas reais do projeto (só com páginas de teste e um recorte de uma página real): veja o relatório.
import { isWord } from '../ocr/lexicon.js';
import { fracaoNaEscrita } from '../idioma.js';
import { MARGEM, distanciaAoContorno, inPolygon } from './regiao.js';
import { CONFIANCA_MIN_EMENDA, analisarLeitura } from './leitura-suspeita.js';
import { eGritoOuRisada } from './leitura-contexto.js';

export const CONFIANCA_MIN = 50; // o OCR já chama de "duvidosa" a palavra com confiança < 50 (ocr/manga.js)
export const CONFIANCA_MIN_CJK = 60; // mesmo valor que ocr.js usa para acreditar numa leitura 'revisar' de japonês/coreano
export const PALAVRAS_REAIS_MIN = 0.8; // mesma exigência de `legivel` (clean.js)
export const TETO_APAGADO = 2; // medido: em balões de referência a limpeza pinta de 0,85× a 1,00× a área da caixa do texto
export const FRACAO_MAX_PAGINA = 0.25; // caixa de texto maior que isso da página não é fala

// o: fala lida (ocr.json). { editada }: o usuário editou a tradução. Devolve { ok: true } ou { ok: false, motivo }.
export function textoAutorizado(o, { lang = 'en', editada = false, nomes = new Set(), estrita = false } = {}) {
  if (!o) return { ok: false, motivo: 'sem-leitura' };
  // correção ou edição feita à mão: a pessoa decidiu que é fala
  if (editada || o.edited || o.status === 'editado') return { ok: true };
  const text = String(o.text ?? '').trim();
  if (!text) return { ok: false, motivo: 'sem-texto' };
  const conf = Number(o.confidence ?? 0);
  // Etapa 2: leitura corrompida ou truncada não autoriza limpeza, nem com status 'ok' (o léxico é tolerante demais para ver o lixo).
  // As regras antigas rodam primeiro e mantêm seus motivos; `maisRigor` só ACRESCENTA recusas. A fala segue disponível para tradução e
  // revisão: só a limpeza da imagem original é recusada.
  const costurada = Boolean(o.joinedWith); // fala que atravessa a emenda entre duas imagens: dois recortes colados, risco maior
  const maisRigor = () => {
    if (lang === 'en') {
      const sinais = analisarLeitura(text, { costurada, nomes, estrita });
      if (sinais.length) return { ok: false, motivo: sinais[0].codigo, detalhe: sinais[0].detalhe, sinais: sinais.map((x) => x.codigo) };
    }
    if (costurada && Number.isFinite(o.confidence) && conf < CONFIANCA_MIN_EMENDA) return { ok: false, motivo: 'emenda-incerta', detalhe: `confiança ${Math.round(conf)} abaixo de ${CONFIANCA_MIN_EMENDA} numa fala costurada` };
    return { ok: true };
  };
  if (o.status === 'ok') return maisRigor(); // sem palavra duvidosa e todas com confiança 50+
  if (lang !== 'en') {
    const letras = (text.match(/\p{L}/gu) ?? []).length;
    if (letras < 2 || fracaoNaEscrita(text, lang) < 0.8) return { ok: false, motivo: 'texto-ilegivel' };
    return conf >= CONFIANCA_MIN_CJK ? { ok: true } : { ok: false, motivo: 'confianca-baixa' };
  }
  const palavras = text.match(/[A-Za-z']{2,}/g) ?? [];
  const desconhecidas = palavras.filter((w) => !isWord(w.toLowerCase()));
  // nome da obra ou grito só contam quando TODAS as palavras desconhecidas são assim: com lixo junto ("FRUM IAE ... AERTSEN"), vale a regra de sempre
  const explicadas = !estrita && desconhecidas.every((w) => nomes.has(w.toLowerCase().replace(/'s$/, '')) || eGritoOuRisada(w));
  const reais = palavras.length - (explicadas ? 0 : desconhecidas.length);
  if (!palavras.length || (text.match(/[A-Za-z]/g) ?? []).length < 3 || reais < PALAVRAS_REAIS_MIN * palavras.length) return { ok: false, motivo: 'texto-ilegivel' };
  if (conf < CONFIANCA_MIN) return { ok: false, motivo: 'confianca-baixa' };
  return maisRigor();
}

// A caixa [x, y, w, h] inteira (os quatro cantos) está dentro do polígono do balão ou a até `margem` px do contorno, dentro da imagem
// (W×H) e sem ser enorme? É a condição da limpeza "à força", que só pinta onde a caixa lida está.
export function caixaNoBalao(balloon, bbox, { W = Infinity, H = Infinity, margem = MARGEM } = {}) {
  const poly = balloon?.polygon;
  if (!poly?.length || !Array.isArray(bbox)) return false;
  const [x, y, w, h] = bbox;
  if (!(w > 0 && h > 0)) return false;
  if (x < -2 || y < -2 || x + w > W + 2 || y + h > H + 2) return false;
  if (Number.isFinite(W) && Number.isFinite(H) && w * h > FRACAO_MAX_PAGINA * W * H) return false;
  return [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].every((c) => inPolygon(c, poly) || distanciaAoContorno(c, poly) <= margem);
}

// ---- Autorização central ------------------------------------------------------------------------------------------------------------
const RECIBO = Symbol('limpeza-autorizada');
export const exigirAutorizacao = (a) => { if (a?.[RECIBO] !== true) throw new Error('Limpeza sem autorização válida: use autorizarLimpeza().'); };
export const reciboParaTeste = () => ({ [RECIBO]: true, ok: true, modo: 'teste' }); // só para testes das funções de limpeza isoladas

// Qual evidência de balão existe neste capítulo: o modelo (melhor), o detector de texto da Etapa 8, ou só o OCR (mais fraco).
export const modoDeAutorizacao = ({ modelo = false, detectorDeTexto = false } = {}) => (modelo ? 'modelo' : detectorDeTexto ? 'detector-texto' : 'ocr-apenas');

// Recorta o polígono pela caixa [x, y, w, h] (Sutherland-Hodgman). Devolve os vértices que sobram (pode ser vazio).
export function recortarPoligono(poly, [x, y, w, h]) {
  const lados = [(p) => p[0] - x, (p) => x + w - p[0], (p) => p[1] - y, (p) => y + h - p[1]];
  let saida = poly;
  for (const d of lados) {
    const entrada = saida; saida = [];
    for (let i = 0; i < entrada.length; i++) {
      const a = entrada[i], b = entrada[(i + 1) % entrada.length], da = d(a), db = d(b);
      if (da >= 0) saida.push(a);
      if ((da >= 0) !== (db >= 0)) { const t = da / (da - db); saida.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]); }
    }
    if (!saida.length) break;
  }
  return saida.map(([px, py]) => [Math.round(px), Math.round(py)]);
}
const areaPoligono = (poly) => Math.abs(poly.reduce((s, p, i) => { const q = poly[(i + 1) % poly.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;

// unidade: fala lida (ocr.json); traducao: fala traduzida; balao: balão do clássico; validacao: Map de validarBaloes (modo "modelo");
// textosDaPagina: textos da página (Etapa 8) para o modo "detector-texto". O OCR entra como EVIDÊNCIA (texto legível), nunca decide sozinho:
// além dele é exigida a evidência de balão do modo. Devolve { ok:false, motivo } ou { ok:true, modo, nivel, evidencias, regiao:{ polygon }, [recibo] }.
// `regiao.polygon` é o único que a limpeza pode usar: no modo "modelo" já vem recortado pela caixa do modelo (+6 px).
// Implementação 3: a leitura só passou por causa das tolerâncias novas (correção "LI"→U, aspas na ponta, "You", nome da obra, grito)?
// Se sim, o recibo sai `rigorosa` e a limpeza (clean.js) só apaga em condição ideal.
const soPelaTolerancia = (u, traducao, lang) => !textoAutorizado(u.correcoes ? { ...u, text: u.ocrText } : u, { lang, editada: Boolean(traducao?.editada), estrita: true }).ok;

export function autorizarLimpeza({ unidade, traducao, balao, validacao, modo, lang = 'en', textosDaPagina = [], nomes }) {
  const recusa = (motivo, extra = {}) => ({ ok: false, motivo, modo, ...extra });
  if (!unidade || !['balloon', 'narration'].includes(unidade.kind) || unidade.balloonId == null) return recusa('fora-de-balao');
  if (!balao?.polygon?.length) return recusa('sem-balao');
  const texto = textoAutorizado(unidade, { lang, editada: Boolean(traducao?.editada), nomes });
  if (!texto.ok) return recusa(texto.motivo, texto.detalhe ? { detalhe: texto.detalhe } : {});
  const evidencias = ['texto-legivel'];
  let polygon = balao.polygon, nivel = 'fraca';
  if (modo === 'modelo') {
    const v = validacao?.get(balao.id);
    if (!v?.validado) return recusa('balao-nao-validado', { detalhe: v?.motivo ?? 'sem-validacao' });
    evidencias.push(`modelo:${v.via}`);
    nivel = 'forte';
    if (v.caixa) {
      const [x, y, w, h] = v.caixa, m = 6;
      const recorte = recortarPoligono(balao.polygon, [x - m, y - m, w + 2 * m, h + 2 * m]);
      if (recorte.length < 3 || areaPoligono(recorte) < 0.3 * areaPoligono(balao.polygon)) return recusa('recorte-invalido');
      polygon = recorte;
    }
  } else if (modo === 'detector-texto') {
    const ids = new Set(unidade.textIds ?? []);
    if (!textosDaPagina.some((t) => ids.has(t.id) && t.detector === 'det')) return recusa('sem-confirmacao-do-detector-de-texto');
    evidencias.push('detector-de-texto');
    nivel = 'media';
  }
  return { ok: true, [RECIBO]: true, modo, nivel, evidencias, regiao: { polygon }, rigorosa: soPelaTolerancia(unidade, traducao, lang) };
}

// Texto do modelo (`model_text`: sem polígono de balão clássico). Só o modo "modelo" autoriza, e só com o `bubble` do modelo confirmado com
// folga contendo a caixa lida. A limpeza resultante é a mais estreita que existe (cleanForce com `soPlano`: só dentro da caixa lida e só sobre
// fundo liso). Fala costurada entre imagens, colada no topo/pé da imagem (balão cortado) ou fora do bubble não passa.
export const SCORE_BUBBLE_TEXTO_MODELO = 0.8;
export function autorizarLimpezaTextoModelo({ unidade, traducao, modo, lang = 'en', W = Infinity, H = Infinity, nomes }) {
  const recusa = (motivo, extra = {}) => ({ ok: false, motivo, modo, ...extra });
  if (!unidade || unidade.kind !== 'model_text' || unidade.balloonId != null) return recusa('fora-de-balao');
  if (modo !== 'modelo') return recusa('fora-de-balao');
  if (unidade.joinedWith) return recusa('fora-de-balao', { detalhe: 'fala costurada entre imagens' });
  if (unidade.livre) return recusa('fora-de-balao', { detalhe: 'texto sem balão, sobre a arte: o original fica' });
  const b = unidade.balaoModelo, bb = unidade.bbox;
  if (!b?.bbox || !(b.score >= SCORE_BUBBLE_TEXTO_MODELO) || !Array.isArray(bb)) return recusa('fora-de-balao', { detalhe: 'sem bubble do modelo confirmado' });
  const [x, y, w, h] = bb, [bx, by, bw, bh] = b.bbox;
  if (!(w > 0 && h > 0) || w * h > FRACAO_MAX_PAGINA * W * H) return recusa('fora-de-balao');
  if (y <= 3 || y + h >= H - 3) return recusa('fora-de-balao', { detalhe: 'texto na emenda da imagem' });
  const iw = Math.min(x + w, bx + bw) - Math.max(x, bx), ih = Math.min(y + h, by + bh) - Math.max(y, by);
  if (iw <= 0 || ih <= 0 || (iw * ih) / (w * h) < 0.95) return recusa('fora-de-balao', { detalhe: 'caixa fora do bubble do modelo' });
  const texto = textoAutorizado(unidade, { lang, editada: Boolean(traducao?.editada), nomes });
  if (!texto.ok) return recusa(texto.motivo, texto.detalhe ? { detalhe: texto.detalhe } : {});
  return { ok: true, [RECIBO]: true, modo, nivel: 'media', evidencias: ['texto-legivel', 'modelo:bubble-do-texto'], regiao: null };
}

// Metade de baixo de um balão cortado entre duas imagens (cleanJoint). Modo "modelo": se for um balão real da página seguinte, também
// precisa estar validado; a metade "virtual" (derivada do balão de cima) vale porque o balão de cima já foi autorizado.
export function autorizarMetadeSeguinte({ balao, virtual = false, validacao, modo }) {
  if (virtual || modo !== 'modelo') return { ok: true, polygon: balao.polygon };
  const v = validacao?.get(balao.id);
  if (!v?.validado) return { ok: false, motivo: 'balao-nao-validado', detalhe: v?.motivo ?? 'sem-validacao' };
  if (!v.caixa) return { ok: true, polygon: balao.polygon };
  const [x, y, w, h] = v.caixa, m = 6;
  const recorte = recortarPoligono(balao.polygon, [x - m, y - m, w + 2 * m, h + 2 * m]);
  return recorte.length < 3 || areaPoligono(recorte) < 0.3 * areaPoligono(balao.polygon) ? { ok: false, motivo: 'recorte-invalido' } : { ok: true, polygon: recorte };
}
