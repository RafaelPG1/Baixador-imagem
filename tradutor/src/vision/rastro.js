// Rastro persistente: para cada texto, o caminho completo da detecção até a tradução, com o motivo de cada descarte. As pastas das etapas são
// apagadas quando o capítulo é publicado; este arquivo (rastro.json) fica junto do resultado e responde "por que ESTA fala não foi traduzida?".
// Os 6 destinos que importam: 1 balão não detectado, 2 balão sem texto, 3 texto não reconhecido, 4 descartado antes da tradução,
// 5 enviado ao modelo sem tradução válida, 6 traduzido mas não chegou ao leitor.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const lerJson = (f) => (f ? readFile(f, 'utf8').then(JSON.parse, () => null) : Promise.resolve(null));
const contar = (lista, chave) => lista.reduce((m, x) => { const k = chave(x); if (k != null) m[k] = (m[k] ?? 0) + 1; return m; }, {});
const somar = (a, b) => { for (const [k, v] of Object.entries(b)) a[k] = (a[k] ?? 0) + v; return a; };
export const LIMITE_REGISTRO = 400; // linhas do log guardadas

// Onde cada fala parou. Texto lido que não aparece na tradução = descartado antes dela; status 'vazio' = a leitura não reconheceu texto.
function destinoDaFala(o, t, noLeitor) {
  if (o.duplicadaDe) return { destino: 'duplicada', caso: 7, motivo: 'mesma-fala-lida-duas-vezes' }; // o mesmo texto já está na fala `duplicadaDe`
  if (o.status === 'vazio') return { destino: 'perdida-ocr-nao-reconheceu', caso: 3, motivo: o.motivoVazio ?? 'sem-palavra-valida' };
  if (!t) return { destino: 'perdida-nao-entrou-na-traducao', caso: 4, motivo: 'fala-lida-fora-da-traducao' };
  if (t.status === 'erro') return { destino: 'sem-traducao-valida', caso: 5, motivo: t.error ?? 'erro-sem-mensagem' };
  if (t.status === 'copiado') return { destino: 'copiada-sem-letras', caso: 4, motivo: 'sem-letras-no-idioma' };
  if (noLeitor === false) return { destino: 'traduzida-fora-do-leitor', caso: 6, motivo: 'a fala não está no leitor.json' };
  return { destino: 'traduzida', caso: null, motivo: null };
}

// Todas as entradas são opcionais (etapa que não rodou = null): o rastro mostra o que existe e nunca derruba o capítulo.
export function montarRastro({ idioma = 'en', motor = null, pipeline = null, results, ocr, translation, render, validacao, leitor, registro = [] } = {}) {
  const trad = new Map((translation?.units ?? []).map((t) => [t.id, t]));
  const rend = new Map((render?.pages ?? []).flatMap((p) => p.units ?? []).map((r) => [r.id, r]));
  const ocrPorArquivo = new Map();
  for (const p of ocr?.pages ?? []) for (const u of p.units ?? []) ocrPorArquivo.set(u.file, [...(ocrPorArquivo.get(u.file) ?? []), u]);
  const noLeitor = leitor ? new Set((leitor.pages ?? []).flatMap((p) => (p.units ?? []).map((u) => u.id))) : null;
  const casos = { 1: { modeloSemPoligono: 0, candidatosRejeitadosNaDeteccao: {} }, 2: { baloesSemTexto: 0 }, 3: { porMotivo: {} }, 4: { porMotivo: {} }, 5: { porMotivo: {} }, 6: { ids: [] }, 7: { porMotivo: {} } };
  const resumo = { paginas: 0, baloesCandidatos: 0, baloesValidados: null, textosEtapa3: 0, textosDoDetectorDeTexto: 0, textosDoModelo: 0, falasLidas: 0, ocr: {}, traducao: {}, limpeza: {} };
  // Etapa 4: por que lotes de tradução caíram (código e mensagem de cada falha, fim da resposta do modelo): vem de traducao.json → stats
  if (translation?.stats?.quedas) resumo.quedasDeLote = { ...translation.stats.quedas, lotes: (translation.stats.lotes ?? []).filter((l) => l.quedas?.length).map((l) => ({ n: l.n, falas: l.falas, modo: l.modo, quedas: l.quedas })) };
  const paginas = [];
  for (const rp of results?.pages ?? []) {
    resumo.paginas++;
    const unidades = ocrPorArquivo.get(rp.file) ?? [];
    const val = validacao?.pages?.find((p) => p.file === rp.file) ?? null;
    const valPorId = new Map((val?.baloes ?? []).map((b) => [b.id, b]));
    const baloes = (rp.balloons ?? []).map((b) => {
      const v = valPorId.get(b.id);
      return { id: b.id, tipo: b.kind, certeza: b.certainty, bbox: b.bbox, polygon: b.polygon, textos: (b.textIds ?? []).length,
        ...(v ? { validado: v.validado, via: v.via ?? null, motivoRecusa: v.motivo ?? null, iou: v.iou, scoreModelo: v.score } : {}) };
    });
    resumo.baloesCandidatos += baloes.length;
    if (val) resumo.baloesValidados = (resumo.baloesValidados ?? 0) + baloes.filter((b) => b.validado).length;
    for (const t of rp.texts ?? []) { if (t.kind === 'model_text') resumo.textosDoModelo++; else if (t.detector === 'det' || t.detector === 'attach') resumo.textosDoDetectorDeTexto++; else resumo.textosEtapa3++; }
    const semTexto = baloes.filter((b) => !b.textos && !unidades.some((u) => u.balloonId === b.id));
    casos[2].baloesSemTexto += semTexto.length;
    const semPoligono = val?.modeloSemPoligono ?? [];
    casos[1].modeloSemPoligono += semPoligono.length;
    const rejeitados = rp.descartes?.baloes ?? [];
    somar(casos[1].candidatosRejeitadosNaDeteccao, contar(rejeitados, (d) => d.motivo));
    const falas = unidades.map((o) => {
      const t = trad.get(o.id), r = rend.get(o.id);
      const d = destinoDaFala(o, t, noLeitor ? noLeitor.has(o.id) : null);
      if (d.caso) somar(casos[d.caso].porMotivo ??= {}, { [d.motivo]: 1 });
      if (d.caso === 6) casos[6].ids.push(o.id);
      resumo.falasLidas++; resumo.ocr[o.status] = (resumo.ocr[o.status] ?? 0) + 1;
      if (t) resumo.traducao[t.status] = (resumo.traducao[t.status] ?? 0) + 1;
      if (t?.mode) (resumo.traducaoModos ??= {})[t.mode] = (resumo.traducaoModos[t.mode] ?? 0) + 1; // lote / lote-dividido / individual
      const chaveLimpeza = r && (r.sobreposto ? `sobreposta:${r.reason}` : r.mode === 'tooltip' ? `tooltip:${r.reason}` : r.mode); // sobreposta = original mantido, tradução por cima (Etapa 5)
      if (r) resumo.limpeza[chaveLimpeza] = (resumo.limpeza[chaveLimpeza] ?? 0) + 1;
      // Exibição: a tradução aparece na imagem? Uma fala traduzida de diálogo que não aparece é o defeito que a Etapa 5 existe para impedir.
      if (r) {
        const forma = r.exibicao?.forma ?? (r.mode === 'tooltip' ? 'nenhuma' : r.mode === 'nenhum' ? 'copiada' : 'limpa-e-reescrita');
        (resumo.exibicao ??= {})[forma] = (resumo.exibicao[forma] ?? 0) + 1;
        if (forma === 'nenhuma' && t?.translation) {
          const motivo = r.exibicao?.motivo ?? 'sem-motivo-registrado';
          resumo.traduzidasSemExibicao ??= { total: 0, porMotivo: {}, ids: [] };
          resumo.traduzidasSemExibicao.total++; resumo.traduzidasSemExibicao.ids.push(o.id);
          resumo.traduzidasSemExibicao.porMotivo[motivo] = (resumo.traduzidasSemExibicao.porMotivo[motivo] ?? 0) + 1;
        }
      }
      return {
        id: o.id, tipo: o.kind, origem: o.source, balaoId: o.balloonId ?? null, bbox: o.bbox,
        ocr: { status: o.status, motor: o.engine, confianca: o.confidence, texto: o.text, ...(o.bruto ? { bruto: o.bruto } : {}), ...(o.motivoVazio ? { motivoVazio: o.motivoVazio } : {}), ...(o.doubtful?.length ? { duvidosas: o.doubtful } : {}), ...(o.edited ? { editado: true } : {}), ...(o.correcoes?.length ? { correcoes: o.correcoes, lido: o.ocrText } : {}), ...(o.duplicadaDe ? { duplicadaDe: o.duplicadaDe, ...(o.duplicata ? { duplicata: o.duplicata } : {}) } : {}) },
        traducao: t ? { status: t.status, ...(t.mode ? { modo: t.mode } : {}), ...(t.error ? { erro: t.error } : {}), ...(t.editada ? { editada: true } : {}), texto: t.translation } : null,
        // `categoria` = onde a decisão parou (r.reason); `motivo` = o código específico da recusa (r.motivo); `detalhe` = o que foi visto. (Antes `motivo` era a
        // categoria e `detalhe` era o código específico: o nome errado levava a ler "duvida" como se fosse a causa.)
        limpeza: r ? { modo: r.mode, ...(r.limpeza?.feita != null ? { feita: r.limpeza.feita } : {}), ...(r.reason ? { categoria: r.reason } : {}), ...(r.motivo ? { motivo: r.motivo } : {}), ...(r.detalhe ? { detalhe: r.detalhe } : {}), ...(r.limpeza?.mensagem ? { mensagem: r.limpeza.mensagem } : {}), ...(r.autorizacao ? { autorizacao: r.autorizacao } : {}) } : null,
        exibicao: r ? (r.exibicao ?? { forma: r.mode === 'tooltip' ? 'nenhuma' : r.mode === 'nenhum' ? 'copiada' : 'limpa-e-reescrita' }) : null,
        ...d,
      };
    });
    const descartesOcr = (ocr?.descartes ?? []).filter((d) => d.arquivo === rp.file);
    somar(casos[4].porMotivo, contar(descartesOcr, (d) => d.motivo));
    paginas.push({
      numero: rp.number, arquivo: rp.file, tamanho: [rp.width, rp.height], ...(rp.fatias ? { fatias: rp.fatias } : {}), ...(rp.error ? { erro: rp.error } : {}),
      baloes, falas,
      baloesSemTexto: semTexto.map((b) => b.id),
      modeloSemPoligono: semPoligono,
      descartes: {
        deteccaoClassica: { baloes: rejeitados, abaixoDaAreaMinima: rp.descartes?.abaixoDaAreaMinima ?? 0, acimaDaAreaMaxima: rp.descartes?.acimaDaAreaMaxima ?? 0 },
        detectorDeTexto: rp.detection?.descartes ?? [],
        modelo: rp.modelo?.descartes ?? [],
        baloesLargosResgatados: rp.modelo?.resgatados ?? [],
        textosSoltos: descartesOcr,
      },
      ...(rp.modelo ? { modelo: { id: rp.modelo.id, janelas: rp.modelo.janelas, ms: rp.modelo.ms, deteccoes: rp.modelo.deteccoes } } : {}),
    });
  }
  const erros = Object.values(resumo.traducao).length ? (resumo.traducao.erro ?? 0) : 0;
  for (const w of [...(ocr?.avisos ?? (ocr?.aviso ? [ocr.aviso] : [])), ...(leitor?.warnings ?? [])]) if (!(resumo.avisos ??= []).includes(w)) resumo.avisos.push(w); // o leitor repete os avisos do OCR
  return {
    formato: 1, gerado: new Date().toISOString(), pipeline, idioma, motor,
    detectores: { classico: true, detectorDeTexto: results?.detector ?? null, baloes: results?.baloes ?? null, modoDaLimpeza: render?.modo ?? null },
    ...(ocr?.idiomaSugerido ? { idiomaSugerido: ocr.idiomaSugerido } : {}),
    resumo: { ...resumo, erros },
    casos,
    paginas,
    registro: registro.slice(-LIMITE_REGISTRO),
  };
}

// Etapa 'rastro': lê as pastas das etapas e grava <outDir>/rastro.json. Falha aqui vira aviso: o rastro nunca impede um capítulo de terminar.
export async function gerarRastro({ results, ocrFile, translationFile, renderFile, validacaoFile, leitorFile, outDir, idioma, motor, pipeline, registro = [], log = () => {} }) {
  await mkdir(outDir, { recursive: true });
  let doc;
  try {
    doc = montarRastro({ idioma, motor, pipeline, registro, results: await lerJson(results), ocr: await lerJson(ocrFile), translation: await lerJson(translationFile), render: await lerJson(renderFile), validacao: await lerJson(validacaoFile), leitor: await lerJson(leitorFile) });
  } catch (err) {
    log(`AVISO: não foi possível montar o rastro (${err.message}).`);
    doc = { formato: 1, gerado: new Date().toISOString(), erro: String(err.message ?? err), registro: registro.slice(-LIMITE_REGISTRO) };
  }
  await writeFile(path.join(outDir, 'rastro.json'), JSON.stringify(doc));
  if (doc.resumo) log(`Rastro: ${doc.resumo.falasLidas} falas; OCR ${JSON.stringify(doc.resumo.ocr)}; tradução ${JSON.stringify(doc.resumo.traducao)}${doc.resumo.traducaoModos ? ` (modos ${JSON.stringify(doc.resumo.traducaoModos)})` : ''}${doc.resumo.quedasDeLote ? `; ${doc.resumo.quedasDeLote.lotesComQueda} lote(s) com queda ${JSON.stringify(doc.resumo.quedasDeLote.porCodigo)}` : ''}${doc.resumo.exibicao ? `; exibição ${JSON.stringify(doc.resumo.exibicao)}` : ''}${doc.resumo.traduzidasSemExibicao ? `; ${doc.resumo.traduzidasSemExibicao.total} traduzida(s) SEM aparecer na imagem ${JSON.stringify(doc.resumo.traduzidasSemExibicao.porMotivo)}` : ''}; ${doc.casos[3] ? `${Object.values(doc.casos[3].porMotivo).reduce((a, b) => a + b, 0)} sem leitura` : ''}.`);
  return doc;
}
