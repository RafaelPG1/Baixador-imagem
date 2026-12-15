// Onde o tempo vai: lê o rastro (traducao/rastro.json) de cada capítulo traduzido e soma o tempo por etapa.
// Uso: node scripts/perfil-capitulos.mjs <pasta com os capítulos ou as obras> [mais pastas...]
// Só lê arquivos; não altera nada. Capítulos refeitos/retomados só mostram o tempo da última rodada (etapa "pulada" não conta).
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const NOMES = { etapa3: 'detecção clássica (3)', etapa8: 'detectores por modelo (8)', etapa4a: 'OCR (4a)', etapa4b: 'tradução (4b)', etapa4c: 'visão (4c)', etapa6: 'limpeza (6)', leitor: 'leitor', rastro: 'rastro' };
async function rastros(dir, prof = 0, achados = []) {
  if (prof > 3) return achados;
  let itens; try { itens = await readdir(dir, { withFileTypes: true }); } catch { return achados; }
  for (const i of itens) {
    if (!i.isDirectory()) continue;
    const sub = path.join(dir, i.name);
    if (i.name === 'traducao') { achados.push(path.join(sub, 'rastro.json')); continue; }
    if (!['img', 'node_modules'].includes(i.name)) await rastros(sub, prof + 1, achados);
  }
  return achados;
}

const etapas = {}, lotes = { n: 0, s: 0, individuais: 0, sIndividuais: 0 };
let caps = 0, total = 0;
for (const raiz of process.argv.slice(2)) {
  for (const arq of await rastros(raiz)) {
    let r; try { r = JSON.parse(await readFile(arq, 'utf8')); } catch { continue; }
    const reg = r.registro ?? []; let ant = 0, usado = false;
    for (const l of reg) {
      let m = /(etapa3|etapa8|etapa4a|etapa4b|etapa4c|etapa6|leitor|rastro): concluída em ([\d.]+) s/.exec(l);
      if (m) { etapas[m[1]] = (etapas[m[1]] ?? 0) + Number(m[2]); total += Number(m[2]); usado = true; }
      m = /^lote \d+\/\d+: (\d+) falas \((\w[\w-]*)\) — (\d+) s/.exec(l);
      if (m) { const t = Number(m[3]); const dt = t - ant; ant = t; lotes.n++; lotes.s += dt; if (m[2] === 'individual') { lotes.individuais++; lotes.sIndividuais += dt; } }
    }
    if (usado) caps++;
  }
}
if (!caps) { console.log('Nenhum rastro com tempos encontrado.'); process.exit(0); }
const fmt = (s) => `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`;
console.log(`${caps} capítulo(s), ${fmt(total)} no total (média ${fmt(total / caps)} por capítulo)\n`);
for (const [k, s] of Object.entries(etapas).sort((a, b) => b[1] - a[1])) console.log(`${(NOMES[k] ?? k).padEnd(28)} ${fmt(s).padStart(10)}  ${((100 * s) / total).toFixed(1).padStart(5)} %   média ${fmt(s / caps)}`);
if (lotes.n) console.log(`\nlotes de tradução: ${lotes.n}, ${(lotes.s / lotes.n).toFixed(0)} s em média; ${lotes.individuais} caíram para fala por fala e gastaram ${fmt(lotes.sIndividuais)} (${((100 * lotes.sIndividuais) / lotes.s).toFixed(0)} % do tempo de tradução)`);
