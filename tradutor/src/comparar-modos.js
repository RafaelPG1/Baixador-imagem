// Compara o modo Normal e o modo Velocidade com as MESMAS falas, no seu Ollama. Não grava nada nos seus capítulos: lê um traducao.json
// (as falas de um capítulo já traduzido), traduz na memória e imprime tempos, tokens/s, RAM, CPU e diferenças.
// Uso: node src/comparar-modos.js <traducao.json> [--max 80] [--modelo translategemma:4b] [--relatorio saida.json]
import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { createLocal } from './services/local.js';
import { PERFIS, makeBatches, translateBatch, unicas } from './vision/translate.js';

const args = process.argv.slice(2);
const valor = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const arquivo = args.find((a) => !a.startsWith('--') && a !== valor('--max') && a !== valor('--modelo') && a !== valor('--relatorio'));
if (!arquivo) { console.error('Uso: node src/comparar-modos.js <traducao.json> [--max 80] [--modelo translategemma:4b] [--relatorio saida.json]'); process.exit(1); }
const modelo = valor('--modelo', 'translategemma:4b');
const url = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');

const doc = JSON.parse(await readFile(arquivo, 'utf8'));
const units = (doc.units ?? []).filter((u) => u.source && /[A-Za-zÀ-ÿ]/.test(u.source)).slice(0, Number(valor('--max', 80))).map((u) => ({ id: u.id, source: u.source }));
if (!units.length) { console.error(`Nenhuma fala com texto nesse arquivo. Chaves: ${Object.keys(doc).join(', ')}; units: ${Array.isArray(doc.units) ? doc.units.length : 'ausente'}; exemplo: ${JSON.stringify((doc.units ?? [])[0] ?? null)?.slice(0, 300)}`); process.exit(1); }

const cpu = () => os.cpus().reduce((a, c) => { for (const k of Object.keys(c.times)) a[k === 'idle' ? 'idle' : 'busy'] += c.times[k]; return a; }, { idle: 0, busy: 0 });
const ramUsada = () => os.totalmem() - os.freemem();
async function ollamaRam() { try { const m = (await (await fetch(`${url}/api/ps`)).json()).models?.find((x) => x.name?.startsWith(modelo.split(':')[0])); return m ? m.size : null; } catch { return null; } }

async function rodar(nome) {
  const perfil = PERFIS[nome];
  const metricas = [];
  const local = createLocal({ model: modelo, url, onMetrics: (m) => metricas.push(m) });
  const traduzir = async (t, e, o) => ({ translation: await local.translate(t, o) });
  const { reps, copia } = perfil.dedupe ? unicas(units) : { reps: units, copia: new Map() };
  const lotes = makeBatches(reps, { size: perfil.size, context: perfil.context });
  const tempos = [], traducoes = new Map(); let individuais = 0, erros = 0, picoRam = ramUsada(), usoCpu = [];
  let c0 = cpu();
  const amostra = setInterval(() => { picoRam = Math.max(picoRam, ramUsada()); const c1 = cpu(); const b = c1.busy - c0.busy, i = c1.idle - c0.idle; if (b + i) usoCpu.push((100 * b) / (b + i)); c0 = c1; }, 1000);
  const t0 = Date.now();
  for (const lote of lotes) {
    const t = Date.now();
    const r = await translateBatch(lote, 'local', traduzir, () => {});
    tempos.push((Date.now() - t) / 1000);
    if (r.mode === 'individual') individuais++;
    for (const x of r.results) { if (x.error) erros++; else traducoes.set(x.id, x.translation); }
  }
  clearInterval(amostra);
  for (const [d, r] of copia) if (traducoes.has(r)) traducoes.set(d, traducoes.get(r));
  const seg = (Date.now() - t0) / 1000;
  const tokens = metricas.reduce((a, m) => a + (m.eval_count ?? 0), 0), ns = metricas.reduce((a, m) => a + (m.eval_duration ?? 0), 0);
  const prompt = metricas.reduce((a, m) => a + (m.prompt_eval_count ?? 0), 0), pns = metricas.reduce((a, m) => a + (m.prompt_eval_duration ?? 0), 0);
  return {
    nome, falas: units.length, chamadas_ao_modelo: metricas.length, lotes: lotes.length, repetidas_poupadas: copia.size, lotes_que_cairam_para_individual: individuais, falas_com_erro: erros,
    segundos_total: +seg.toFixed(1), segundos_por_lote: +(tempos.reduce((a, b) => a + b, 0) / (tempos.length || 1)).toFixed(1), segundos_por_fala: +(seg / units.length).toFixed(2),
    tokens_gerados: tokens, tokens_por_segundo_geracao: ns ? +(tokens / (ns / 1e9)).toFixed(2) : null, tokens_de_prompt: prompt, tokens_por_segundo_prompt: pns ? +(prompt / (pns / 1e9)).toFixed(1) : null,
    ram_pico_do_sistema_mb: Math.round(picoRam / 2 ** 20), ram_do_modelo_no_ollama_mb: await ollamaRam().then((v) => (v ? Math.round(v / 2 ** 20) : null)), cpu_media_pct: usoCpu.length ? +(usoCpu.reduce((a, b) => a + b, 0) / usoCpu.length).toFixed(0) : null,
    traducoes,
  };
}

console.log(`Comparando com ${units.length} falas de ${arquivo} (modelo ${modelo}). Aquecendo o modelo...`);
await createLocal({ model: modelo, url }).translate('Hello.').catch((e) => { console.error(`Ollama indisponível: ${e.message}`); process.exit(1); });
const resultados = [];
for (const nome of ['normal', 'velocidade']) { console.log(`Rodando modo ${nome}...`); resultados.push(await rodar(nome)); }
const [n, v] = resultados;
const iguais = units.filter((u) => n.traducoes.get(u.id) === v.traducoes.get(u.id)).length;
const dif = units.filter((u) => n.traducoes.get(u.id) !== v.traducoes.get(u.id));
const limpa = ({ traducoes, ...r }) => r;
console.table(resultados.map(limpa).map((r) => Object.fromEntries(Object.entries(r).map(([k, x]) => [k, x]))));
console.log(`\nGanho de tempo do modo velocidade: ${(100 * (1 - v.segundos_total / n.segundos_total)).toFixed(1)}% (normal ${n.segundos_total}s → velocidade ${v.segundos_total}s)`);
console.log(`Traduções idênticas nos dois modos: ${iguais}/${units.length}. Diferentes: ${dif.length}`);
for (const u of dif.slice(0, 10)) console.log(`\n  EN: ${u.source}\n  normal:     ${n.traducoes.get(u.id) ?? '(sem tradução)'}\n  velocidade: ${v.traducoes.get(u.id) ?? '(sem tradução)'}`);
const rel = valor('--relatorio');
if (rel) await writeFile(rel, JSON.stringify({ arquivo, modelo, resultados: resultados.map(limpa), diferencas: dif.map((u) => ({ id: u.id, source: u.source, normal: n.traducoes.get(u.id) ?? null, velocidade: v.traducoes.get(u.id) ?? null })) }, null, 2));
