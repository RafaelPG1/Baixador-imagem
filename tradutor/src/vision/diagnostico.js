// Diagnóstico visual da detecção e da limpeza. Não altera nada do capítulo: só LÊ os resultados das etapas e grava imagens em
// <capítulo>/diagnostico/. Cada faixa da página vira uma folha com 6 painéis lado a lado:
//   1 original · 2 candidatos a balão (método clássico) · 3 validados pelo modelo (verde) e recusados (vermelho) + caixas do modelo
//   4 caixas do OCR · 5 regiões autorizadas para limpeza (verde) e máscara apagada (vermelho) · 6 resultado final
// Uso: node src/vision/diagnostico.js <pasta do capítulo> [--paginas 1,3] [--altura 1400] [--todas]
// (por padrão só as faixas que têm balão ou texto; em imagem muito alta, a faixa é uma fatia de 1400 px)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const LEITURA = (f) => readFile(f, 'utf8').then(JSON.parse, () => null);
const poly = (p) => p.map(([x, y]) => `${x},${y}`).join(' ');
const esc = (s) => String(s).replace(/[<>&"]/g, '');

// Folha de UMA faixa [y0, y1] da página. Devolve { png, desenhos }.
async function folha({ page, orig, patch, validacao, ocrUnits, render, y0, y1, W }) {
  const h = y1 - y0, k = Math.min(1, 520 / W); // escala só de EXIBIÇÃO (o texto nunca usa esta escala)
  const dentro = (bbox) => bbox[1] + bbox[3] >= y0 && bbox[1] <= y1;
  const g = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}" viewBox="0 ${y0} ${W} ${h}" font-family="sans-serif" font-size="${Math.max(12, Math.round(14 / k))}">${inner}</svg>`;
  const cand = page.balloons.filter((b) => dentro(b.bbox));
  const vmap = new Map((validacao?.baloes ?? []).map((b) => [b.id, b]));
  const sw = Math.max(2, Math.round(2 / k));
  const r = (b, cor, extra = '') => `<rect x="${b[0]}" y="${b[1]}" width="${b[2]}" height="${b[3]}" fill="none" stroke="${cor}" stroke-width="${sw}" ${extra}/>`;
  const p2 = cand.map((b) => `<polygon points="${poly(b.polygon)}" fill="rgba(0,120,255,.18)" stroke="#0078ff" stroke-width="${sw}"/><text x="${b.bbox[0] + 4}" y="${b.bbox[1] + 4 + 14 / k}" fill="#0050b0">${b.id}${b.kind === 'narration' ? 'N' : ''}</text>`).join('');
  const p3 = cand.map((b) => { const v = vmap.get(b.id); const cor = !validacao ? '#999' : v?.validado ? '#10a010' : '#e02020'; return `<polygon points="${poly(b.polygon)}" fill="${cor}33" stroke="${cor}" stroke-width="${sw}"/><text x="${b.bbox[0] + 4}" y="${b.bbox[1] + 4 + 14 / k}" fill="${cor}">${b.id}${v ? (v.validado ? ' ok' : ` ✗ ${esc(v.motivo ?? '')}`) : ''}</text>`; }).join('')
    + (validacao?.deteccoes ?? []).filter((d) => dentro(d.bbox)).map((d) => r(d.bbox, d.classe === 'bubble' ? '#ff8c00' : d.classe === 'text_bubble' ? '#c000c0' : '#808080', 'stroke-dasharray="8 5"')).join('');
  const p4 = ocrUnits.filter((u) => dentro(u.bbox)).map((u) => r(u.bbox, '#c000c0') + `<text x="${u.bbox[0]}" y="${u.bbox[1] - 3}" fill="#c000c0">${esc(u.id)} ${esc(u.status ?? '')}${u.confidence != null ? ' ' + u.confidence : ''}</text>`).join('');
  const aut = render.filter((u) => u.autorizacao);
  const p5 = aut.map((u) => `<g><text x="4" y="0" fill="none">${esc(u.id)}</text></g>`).join('') + cand.filter((b) => render.some((u) => u.autorizacao && u.balloonId === b.id)).map((b) => `<polygon points="${poly(b.polygon)}" fill="rgba(16,160,16,.20)" stroke="#10a010" stroke-width="${sw}"/>`).join('');
  const recusadas = render.filter((u) => (u.mode === 'tooltip' || u.sobreposto) && u.reason === 'duvida'); // recusadas pela autorização (com a tradução por cima ou só tooltip)
  const p5b = recusadas.map((u) => { const o = ocrUnits.find((x) => x.id === u.id); return o && dentro(o.bbox) ? r(o.bbox, '#e02020') + `<text x="${o.bbox[0]}" y="${o.bbox[1] - 3}" fill="#e02020">${esc(u.motivo ?? '')}</text>` : ''; }).join('');
  const png = (svg) => sharp(Buffer.from(svg)).png().toBuffer();
  const cortar = (buf) => sharp(buf).extract({ left: 0, top: y0, width: W, height: h }).toBuffer();
  const base = await cortar(orig);
  const sobre = async (b, svg) => sharp(b).composite([{ input: await png(svg), top: 0, left: 0 }]).png().toBuffer();
  const mascara = patch ? await sharp(await cortar(patch)).ensureAlpha().raw().toBuffer({ resolveWithObject: true }).then(({ data, info }) => { const o = Buffer.alloc(info.width * info.height * 4); for (let i = 0; i < data.length; i += 4) if (data[i + 3]) { o[i] = 230; o[i + 1] = 30; o[i + 2] = 30; o[i + 3] = 150; } return sharp(o, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer(); }) : null;
  const resultado = patch ? await sharp(base).composite([{ input: await cortar(patch), top: 0, left: 0 }]).png().toBuffer() : base;
  const paineis = [base, await sobre(base, g(p2)), await sobre(base, g(p3)), await sobre(base, g(p4)), await sobre(mascara ? await sharp(base).composite([{ input: mascara }]).png().toBuffer() : base, g(p5 + p5b)), resultado];
  const titulos = ['1 original', '2 candidatos (clássico)', '3 validados (verde) / recusados (vermelho) + caixas do modelo', '4 caixas do OCR', '5 autorizado (verde) · apagado (vermelho) · recusado', '6 resultado'];
  const pw = Math.round(W * k), ph = Math.round(h * k), pad = 8, topo = 22;
  const reduzidos = await Promise.all(paineis.map((b) => sharp(b).resize(pw, ph).png().toBuffer()));
  const rotulos = titulos.map((t, i) => `<text x="${i * (pw + pad) + 4}" y="15" font-family="sans-serif" font-size="13" fill="#222">${esc(t).slice(0, Math.floor(pw / 6.5))}</text>`).join('');
  const folhaPng = await sharp({ create: { width: pw * 6 + pad * 5, height: ph + topo, channels: 3, background: '#fff' } })
    .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${pw * 6 + pad * 5}" height="${topo}">${rotulos}</svg>`), top: 0, left: 0 }, ...reduzidos.map((input, i) => ({ input, top: topo, left: i * (pw + pad) }))]).png().toBuffer();
  return folhaPng;
}

export async function diagnosticar(outDir, { paginas = null, altura = 1400, todas = false, log = console.log } = {}) {
  const results = await LEITURA(path.join(outDir, 'etapa8', 'results.json')) ?? await LEITURA(path.join(outDir, 'etapa3', 'results.json'));
  if (!results) throw new Error(`Sem resultados da detecção em ${outDir}. As pastas das etapas são apagadas quando o capítulo é publicado; num capítulo publicado use o resumo do rastro: node src/vision/rastro-resumo.js <pasta do capítulo>. Para as imagens, processe o capítulo sem publicar (processChapter com outDir próprio).`);
  const ocr = await LEITURA(path.join(outDir, 'etapa4a', 'ocr.json'));
  const render = await LEITURA(path.join(outDir, 'etapa6', 'render.json'));
  const validacao = await LEITURA(path.join(outDir, 'etapa6', 'validacao.json'));
  const base = path.dirname(path.join(outDir, 'etapa8', 'results.json'));
  const pasta = path.join(outDir, 'diagnostico'); await mkdir(pasta, { recursive: true });
  const resumo = { gerado: new Date().toISOString(), modo: render?.modo ?? null, detector: render?.detector ?? null, paginas: [] };
  for (const page of results.pages) {
    if (page.error || (paginas && !paginas.includes(page.number))) continue;
    const orig = await sharp(path.resolve(base, page.original)).flatten({ background: '#fff' }).removeAlpha().png().toBuffer();
    const { width: W, height: H } = page;
    const patchFile = render?.pages?.find((p) => p.file === page.file)?.patch;
    const patch = patchFile ? await readFile(path.join(outDir, 'etapa6', 'limpeza', patchFile)) : null;
    const val = validacao?.pages?.find((p) => p.file === page.file) ?? null;
    const ocrUnits = ocr?.pages?.flatMap((p) => p.units).filter((u) => u.file === page.file) ?? [];
    const rend = (render?.pages?.find((p) => p.file === page.file)?.units ?? []).map((u) => ({ ...u, balloonId: ocrUnits.find((o) => o.id === u.id)?.balloonId }));
    const faixas = [];
    for (let y0 = 0; y0 < H; y0 += altura) faixas.push([y0, Math.min(H, y0 + altura)]);
    let feitas = 0;
    for (const [y0, y1] of faixas) {
      const temAlgo = page.balloons.some((b) => b.bbox[1] + b.bbox[3] >= y0 && b.bbox[1] <= y1) || page.texts.some((t) => t.bbox[1] + t.bbox[3] >= y0 && t.bbox[1] <= y1);
      if (!todas && !temAlgo) continue;
      const png = await folha({ page, orig, patch, validacao: val, ocrUnits, render: rend, y0, y1, W });
      const nome = `${String(page.number).padStart(3, '0')}_y${String(y0).padStart(5, '0')}-${y1}.png`;
      await writeFile(path.join(pasta, nome), png); feitas++;
    }
    const validados = val ? val.baloes.filter((b) => b.validado).length : null;
    resumo.paginas.push({ numero: page.number, arquivo: page.file, tamanho: [W, H], fatias: page.fatias ?? null, baloesClassico: page.balloons.length, validadosPeloModelo: validados, recusadosPeloModelo: val ? page.balloons.length - validados : null,
      modeloSemPoligono: val?.modeloSemPoligono?.length ?? null, ms: val?.ms ?? null, folhas: feitas });
    log(`página ${page.number}: ${page.balloons.length} candidatos${val ? `, ${validados} validados, ${page.balloons.length - validados} recusados, ${val.modeloSemPoligono.length} balões do modelo sem polígono` : ' (sem modelo: validação indisponível)'}; ${feitas} folha(s)`);
  }
  await writeFile(path.join(pasta, 'resumo.json'), JSON.stringify(resumo, null, 2));
  return resumo;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [dir, ...args] = process.argv.slice(2);
  if (!dir) { console.error('Uso: node src/vision/diagnostico.js <pasta do capítulo> [--paginas 1,3] [--altura 1400] [--todas]'); process.exit(1); }
  const op = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
  const r = await diagnosticar(path.resolve(dir), { paginas: op('--paginas')?.split(',').map(Number) ?? null, altura: Number(op('--altura') ?? 1400), todas: args.includes('--todas') });
  console.log(`Imagens em ${path.join(path.resolve(dir), 'diagnostico')}`);
  process.exitCode = r ? 0 : 1;
}
