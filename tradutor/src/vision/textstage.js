// Etapa 8 como estágio do capítulo: lê a saída da Etapa 3, roda o detector de texto em cada página e grava, em pasta própria,
// um results.json com o mesmo formato (mais os textos que faltavam). As etapas seguintes leem este arquivo. A Etapa 3 e o
// original ficam intactos. Sem o modelo instalado, o arquivo sai igual ao da Etapa 3 (detector: null).
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { progresso } from '../progresso.js';
import sharp from 'sharp';
import { createTextDetector } from './textdet.js';
import { mergeDetections } from './textmerge.js';
import { createDetectorDeBaloes } from './baloes-modelo.js';
import { incorporarTextosDoModelo } from './texto-modelo.js';
import { resgatarBaloesLargos } from './resgate-largo.js';
import { anotarBaloesDoModelo, juntarEmendasDoModelo } from './balao-do-modelo.js';
import { writeFileDurable } from '../duravel.js';

// Cache por página da saída BRUTA dos dois detectores (a parte cara da etapa: ~85% do tempo é o modelo de balões). A chave junta o conteúdo da imagem,
// o modelo e esta versão; a mesclagem e tudo que vem depois roda sempre, então o resultado é o mesmo com ou sem cache. Serve para retomar um capítulo
// interrompido no meio da etapa (antes se perdia a etapa inteira) e para refazer o capítulo sem repetir a inferência. Mude CACHE_VERSAO se mudar o
// plano de janelas, o pré-processamento ou o pós-processamento dentro dos detectores.
const CACHE_VERSAO = 1;
const chaveDaPagina = (bytes, detector, baloes) => createHash('sha256').update(bytes).update(JSON.stringify([CACHE_VERSAO, detector?.name ?? null, baloes ? [baloes.id, baloes.sha256 ?? null, baloes.bytes ?? null] : null])).digest('hex');
async function comCache(dir, chave, calcular) {
  const arq = path.join(dir, `${chave}.json`);
  try { return JSON.parse(await readFile(arq, 'utf8')); } catch { /* sem cache, ou gravação cortada por queda de energia: calcula de novo */ }
  const valor = await calcular();
  try { await mkdir(dir, { recursive: true }); await writeFileDurable(arq, JSON.stringify(valor)); } catch { /* cache é só aceleração */ }
  return valor;
}

// `baloes`: detector de balões por modelo (baloes-modelo.js). Não informado = usa o modelo instalado, se houver; null = sem modelo. Ele aparece aqui
// para dar ao OCR os textos (text_bubble) que a detecção clássica não entregou; as detecções ficam gravadas em cada página (`modelo`) para a Etapa 6.
export async function detectText(results3, outDir, { detector, baloes, log = console.log } = {}) {
  const results = JSON.parse(await readFile(results3, 'utf8'));
  const base = path.dirname(results3);
  detector = detector === undefined ? await createTextDetector() : detector;
  baloes = baloes === undefined ? await createDetectorDeBaloes({ log }) : baloes;
  if (!detector) log('Detector de texto (PP-OCRv4) não instalado: a Etapa 8 repete a detecção da Etapa 3.');
  if (!baloes) log('Detector de balões por modelo não instalado: o OCR só recebe os textos da detecção clássica (node scripts/baixar-modelo-baloes.js).');
  const t0 = Date.now();
  const total = { detected: 0, covered: 0, extended: 0, added: 0, inBalloon: 0, discarded: 0, attached: 0 };
  const totalModelo = { modeloTextos: 0, novos: 0, promovidos: 0, emBalao: 0, cobertos: 0, descartados: 0, estendidos: 0, adicionados: 0, recusados: 0, recuperados: 0, livres: 0 };
  const pages = [];
  let totalResgatados = 0;
  try {
    for (const [i, p] of results.pages.entries()) {
      progresso({ etapa: 'etapa8', feitas: i, total: results.pages.length });
      if ((!detector && !baloes) || p.error || !p.original) { pages.push(p); continue; }
      const arquivo = path.resolve(base, p.original);
      const chave = chaveDaPagina(await readFile(arquivo), detector, baloes), pastaCache = path.join(outDir, 'cache');
      const { data, info } = await sharp(arquivo).flatten({ background: '#fff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      if (info.width !== p.width || info.height !== p.height) { log(`AVISO: ${p.file}: a imagem tem ${info.width}×${info.height} e a detecção ${p.width}×${p.height}; os detectores da Etapa 8 foram pulados nesta página.`); pages.push(p); continue; }
      let page = p;
      if (detector) {
        const { texts, stats, descartes } = mergeDetections(p, await comCache(pastaCache, `${chave}-texto`, () => detector.detect(data, info.width, info.height)));
        for (const k of Object.keys(total)) total[k] += stats[k];
        page = { ...p, texts, detection: { ...stats, descartes } };
      }
      if (baloes) {
        const r = await comCache(pastaCache, `${chave}-baloes`, () => baloes.detectar(data, info.width, info.height));
        const g = resgatarBaloesLargos(page, r.deteccoes); // balões largos que o detector clássico rejeitou por proporção e o modelo confirma
        page = g.page; totalResgatados += g.resgatados.length;
        const m = incorporarTextosDoModelo(page, r.deteccoes);
        for (const k of Object.keys(totalModelo)) totalModelo[k] += m.stats[k] ?? 0;
        page = { ...page, texts: m.texts, balloons: m.balloons, modelo: { nome: baloes.nome ?? baloes.id, id: baloes.id, sha256: baloes.sha256 ?? null, janelas: r.janelas, ms: r.ms, deteccoes: r.deteccoes, textos: m.stats, descartes: m.descartes, resgatados: g.resgatados } };
        page = anotarBaloesDoModelo(page); // Etapa 3: a que balão do modelo cada texto pertence (só localização; `balloons` não muda)
      }
      pages.push(page);
    }
  } finally {
    await detector?.close?.();
    await baloes?.close?.();
  }
  // Etapa 3: pedaços de texto do modelo nas duas pontas de uma emenda que são o mesmo balão passam a ser lidos juntos (continues next/prev)
  const emendas = juntarEmendasDoModelo(pages);
  pages.splice(0, pages.length, ...emendas.pages);
  await mkdir(outDir, { recursive: true });
  const doc = { ...results, generatedAt: new Date().toISOString(), source: path.relative(outDir, results3).split(path.sep).join('/'), detector: detector?.name ?? null, baloes: baloes ? { id: baloes.id, nome: baloes.nome ?? baloes.id, sha256: baloes.sha256 ?? null } : null, stats: { ...total, ...(baloes ? { modelo: totalModelo } : {}), ms: Date.now() - t0 }, pages };
  await writeFile(path.join(outDir, 'results.json'), JSON.stringify(doc, null, 2));
  if (detector) log(`${total.detected} regiões do detector de texto: ${total.covered} já achadas, ${total.attached} soltos religados a um balão, ${total.extended} completaram texto existente, ${total.added} novas (${total.inBalloon} em balão), ${total.discarded} descartadas — ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  if (baloes) log(`Detector de balões: ${totalModelo.modeloTextos} textos de balão; ${totalModelo.novos} novos sem balão clássico (vão para OCR e tradução, sem limpeza), ${totalModelo.promovidos} textos soltos promovidos, ${totalModelo.emBalao} dentro de balões clássicos (${totalModelo.estendidos} recortes estendidos, ${totalModelo.adicionados} blocos acrescentados, ${totalModelo.recusados} recusados por saírem do balão ou crescerem demais; ${totalModelo.recuperados} blocos que saíam do polígono seguiram como texto sem balão), ${totalModelo.cobertos} já cobertos, ${totalModelo.descartados} descartados; ${totalModelo.livres} candidatos a texto sem balão; ${totalResgatados} balões largos resgatados da rejeição por proporção.`);
  if (baloes && emendas.juntados) log(`${emendas.juntados} texto(s) do modelo cortado(s) na emenda entre páginas foram ligados (o OCR lê as duas metades juntas).`);
  if (!detector && !baloes) log('Etapa 8 sem detectores.');
  return doc;
}
