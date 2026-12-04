// Baixa o modelo de detecção de balões para <projeto>/modelos/ e confere o SHA-256. Só Node (sem dependências novas).
// Uso: node scripts/baixar-modelo-baloes.js [rtdetr | v4s-int8]    (padrão: rtdetr, 168 MB; v4s-int8 tem 11 MB e é bem mais rápido)
// Licença dos pesos: Apache-2.0 (ogkalu/comic-text-and-bubble-detector). Arquivo com tamanho ou hash diferente do esperado é apagado.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MODELOS, pastaDeModelos } from '../src/vision/baloes-modelo.js';

const id = process.argv[2] ?? 'rtdetr';
const m = MODELOS[id];
if (!m) { console.error(`Modelo desconhecido "${id}". Opções: ${Object.keys(MODELOS).join(', ')}`); process.exit(1); }
const sha = (f) => new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(f).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no); });
const destino = path.join(pastaDeModelos(), m.arquivo), parcial = `${destino}.parcial`;
await mkdir(pastaDeModelos(), { recursive: true });
if (existsSync(destino) && (await sha(destino)) === m.sha256) { console.log(`Já instalado e conferido: ${destino}`); process.exit(0); }
console.log(`Baixando ${m.nome}\n  ${m.url}\n  ${(m.bytes / 1e6).toFixed(1)} MB, licença ${m.licenca}`);
const r = await fetch(m.url, { redirect: 'follow' });
if (!r.ok || !r.body) { console.error(`Falha no download: HTTP ${r.status}`); process.exit(1); }
await pipeline(Readable.fromWeb(r.body), createWriteStream(parcial));
const tam = (await stat(parcial)).size, hash = await sha(parcial);
if (tam !== m.bytes || hash !== m.sha256) {
  await rm(parcial, { force: true });
  console.error(`Arquivo recusado (tamanho ${tam}, esperado ${m.bytes}; SHA-256 ${hash}, esperado ${m.sha256}). Nada foi instalado.`);
  process.exit(1);
}
await rename(parcial, destino);
console.log(`Instalado e conferido: ${destino}${id === 'rtdetr' ? '' : `\nPara usar: defina a variável BALOES_MODELO=${id}`}`);
