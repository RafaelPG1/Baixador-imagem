import { readFileSync, writeFileSync } from 'node:fs';
import { lerPalavras, resultadoCjk } from '../../src/ocr/cjk.js';
const jobs = JSON.parse(readFileSync('./jobs.json', 'utf8'));
for (const j of jobs) {
  const ws = lerPalavras(readFileSync('./' + j.tsv, 'utf8'));
  j.bruto = ws.map((w) => w.text).join(' ');
  j.res = j.lang === 'en' ? { text: ws.map((w) => w.text).join(' '), status: 'n/a', confidence: Math.round(ws.reduce((s, w) => s + w.conf, 0) / (ws.length || 1)), doubtful: [] } : resultadoCjk(ws, j.lang, { vertical: j.tipo === 'vertical' });
}
writeFileSync('./jobs2.json', JSON.stringify(jobs));
