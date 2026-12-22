// Resumo em TEXTO do rastro.json de um capítulo publicado: o que foi detectado, lido, traduzido e o que se perdeu, com o motivo.
// Uso: node src/vision/rastro-resumo.js <pasta do capítulo | caminho do rastro.json> [--max 60]
// Dá para colar a saída numa conversa: não contém imagens e mostra só trechos curtos do texto lido.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const curto = (s, n = 60) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '–');

export function resumirRastro(r, { max = 60 } = {}) {
  if (!r?.resumo) return `Rastro sem dados${r?.erro ? ` (erro ao montar: ${r.erro})` : ''}.`;
  const s = r.resumo, c = r.casos, L = [];
  L.push(`Capítulo: pipeline ${r.pipeline ?? '?'}, idioma ${r.idioma}, motor ${r.motor ?? '?'}, ${s.paginas} página(s).`);
  L.push(`Detectores: clássico; texto ${r.detectores?.detectorDeTexto ?? 'NÃO instalado'}; balões ${r.detectores?.baloes?.nome ?? 'NÃO instalado'}; limpeza em modo "${r.detectores?.modoDaLimpeza ?? '?'}".`);
  L.push(`Balões candidatos: ${s.baloesCandidatos}${s.baloesValidados != null ? ` (${s.baloesValidados} validados pelo modelo, ${s.baloesCandidatos - s.baloesValidados} recusados)` : ''}. Textos: ${s.textosEtapa3} clássicos, ${s.textosDoDetectorDeTexto} do detector de texto, ${s.textosDoModelo} do modelo de balões.`);
  const vazias = s.ocr.vazio ?? 0;
  L.push(`Falas lidas pelo OCR: ${s.falasLidas} ${JSON.stringify(s.ocr)}; sem leitura: ${vazias} (${pct(vazias, s.falasLidas)}). Tradução: ${JSON.stringify(s.traducao)}.`);
  L.push('', 'Onde os textos se perderam:');
  L.push(`  1 balão não detectado: ${c[1].modeloSemPoligono} balão(ões) que o modelo viu e o clássico não; candidatos rejeitados pelo clássico ${JSON.stringify(c[1].candidatosRejeitadosNaDeteccao)}`);
  L.push(`  2 balão sem texto localizado: ${c[2].baloesSemTexto}`);
  L.push(`  3 texto localizado, OCR não reconheceu: ${JSON.stringify(c[3].porMotivo)}`);
  L.push(`  4 descartado antes da tradução: ${JSON.stringify(c[4].porMotivo)}`);
  L.push(`  5 sem tradução válida: ${JSON.stringify(c[5].porMotivo)}`);
  L.push(`  6 traduzida mas fora do leitor: ${c[6].ids.length}${c[6].ids.length ? ` (${c[6].ids.slice(0, 10).join(', ')})` : ''}`);
  if (c[7]) L.push(`  7 duplicada (a mesma fala lida duas vezes; fica a melhor leitura): ${JSON.stringify(c[7].porMotivo)}`);
  if (s.avisos?.length) L.push('', 'Avisos:', ...s.avisos.map((a) => `  - ${curto(a, 200)}`));
  const perdidas = r.paginas.flatMap((p) => p.falas.filter((f) => f.caso).map((f) => ({ pagina: p.numero, ...f })));
  if (perdidas.length) {
    L.push('', `Falas com problema (${perdidas.length}${perdidas.length > max ? `, mostrando ${max}` : ''}):`);
    for (const f of perdidas.slice(0, max)) L.push(`  p${f.pagina} ${f.id} [${f.destino}] ${f.motivo ?? ''} · lido: "${curto(f.ocr.bruto ?? f.ocr.texto)}" · ${f.ocr.motor ?? ''} ${f.ocr.confianca ?? ''}`);
  }
  const rec = r.paginas.flatMap((p) => p.baloes.filter((b) => b.validado === false).map((b) => `p${p.numero} balão ${b.id} (${b.tipo}): ${b.motivoRecusa}`));
  if (rec.length) L.push('', `Balões recusados pelo modelo (${rec.length}):`, ...rec.slice(0, max).map((x) => `  ${x}`));
  const semTexto = r.paginas.filter((p) => p.baloesSemTexto.length).map((p) => `p${p.numero}: ${p.baloesSemTexto.join(',')}`);
  if (semTexto.length) L.push('', `Balões sem texto: ${semTexto.join(' | ')}`);
  return L.join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [alvo, ...args] = process.argv.slice(2);
  if (!alvo) { console.error('Uso: node src/vision/rastro-resumo.js <pasta do capítulo | rastro.json> [--max 60]'); process.exit(1); }
  const arq = (await stat(alvo)).isDirectory() ? [path.join(alvo, 'traducao', 'rastro.json'), path.join(alvo, 'rastro.json')] : [alvo];
  let doc = null;
  for (const a of arq) { try { doc = JSON.parse(await readFile(a, 'utf8')); break; } catch {} }
  if (!doc) { console.error(`Não achei o rastro em ${arq.join(' nem ')}. Ele só existe em capítulos processados com esta versão.`); process.exit(1); }
  const i = args.indexOf('--max');
  console.log(resumirRastro(doc, { max: i >= 0 ? Number(args[i + 1]) : 60 }));
}
