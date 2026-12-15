// Cache por página da saída bruta dos detectores da etapa 8: retomar/refazer não repete a inferência e o resultado é o mesmo.
process.env.BALOES_MODELO = 'nenhum';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { detectText } from '../src/vision/textstage.js';

async function capitulo(dir, n = 2) {
  await mkdir(path.join(dir, 'etapa3'), { recursive: true }); await mkdir(path.join(dir, 'img'), { recursive: true });
  const pages = [];
  for (let i = 1; i <= n; i++) {
    const cor = i * 40;
    await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: cor, g: cor, b: cor } } }).png().toFile(path.join(dir, 'img', `00${i}.png`));
    pages.push({ number: i, file: `00${i}.png`, base: `00${i}`, width: 800, height: 600, original: `../img/00${i}.png`, balloons: [], texts: [] });
  }
  await writeFile(path.join(dir, 'etapa3', 'results.json'), JSON.stringify({ pages }));
}
const falso = (id = 'falso', sha256 = 'a') => {
  const f = { chamadas: 0, id, nome: id, sha256, async detectar() { f.chamadas++; return { deteccoes: [{ classe: 'bubble', score: 0.9, bbox: [150, 240, 500, 130] }], janelas: 1, ms: 5 }; } };
  return f;
};
const semTempos = (doc) => JSON.stringify(doc, (k, v) => (k === 'ms' || k === 'generatedAt' ? undefined : v));
const rodar = (dir, baloes) => detectText(path.join(dir, 'etapa3', 'results.json'), path.join(dir, 'etapa8'), { detector: null, baloes, log() {} });

test('segunda rodada não chama o detector e devolve o mesmo resultado', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cd-')); await capitulo(dir);
  const a = falso(); const r1 = await rodar(dir, a);
  assert.equal(a.chamadas, 2);
  const b = falso(); const r2 = await rodar(dir, b);
  assert.equal(b.chamadas, 0, 'tudo veio do cache');
  assert.equal(semTempos(r2), semTempos(r1));
});

test('só a página nova é calculada; imagem alterada, outro modelo ou cache corrompido invalidam', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cd-')); await capitulo(dir);
  await rodar(dir, falso());
  const outro = falso('outro', 'b'); await rodar(dir, outro);
  assert.equal(outro.chamadas, 2, 'modelo diferente não reaproveita');
  await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toFile(path.join(dir, 'img', '002.png'));
  const c = falso(); await rodar(dir, c);
  assert.equal(c.chamadas, 1, 'só a página 2 mudou');
  const pasta = path.join(dir, 'etapa8', 'cache');
  for (const f of await readdir(pasta)) await writeFile(path.join(pasta, f), '{corta');
  const d = falso(); await rodar(dir, d);
  assert.equal(d.chamadas, 2, 'cache ilegível é recalculado, sem erro');
});
