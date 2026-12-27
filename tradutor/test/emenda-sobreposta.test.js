process.env.BALOES_MODELO = 'nenhum';
// Fala cortada entre duas imagens sem limpeza: a tradução tem de ser posicionada sobre as duas metades, não só sobre o resto da imagem de cima.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { cleanChapter } from '../src/vision/clean.js';
import { deOutroBalao } from '../src/vision/ocr.js';

test('fala com só 4 px na imagem de cima: a caixa da tradução atravessa a emenda e cobre o texto da imagem de baixo', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'emenda-'));
  const W = 400, H = 300;
  const branca = { create: { width: W, height: H, channels: 3, background: '#fff' } };
  for (const f of ['001.png', '002.png']) await sharp(branca).png().toFile(path.join(dir, f));
  const pg = (n, texts) => ({ number: n, file: `00${n}.png`, base: `00${n}`, width: W, height: H, original: `00${n}.png`, balloons: [], texts });
  const results = { pages: [pg(1, []), pg(2, [{ id: 3, bbox: [110, 0, 180, 60] }])] };
  const ocr = { pages: [{ units: [{ id: 'p001-t1', kind: 'free_text', balloonId: null, bbox: [120, 296, 160, 4], text: 'HE IS TAKING TOO LONG', status: 'ok', joinedWith: { page: 2, textId: 3 } }] }] };
  const tr = { units: [{ id: 'p001-t1', file: '001.png', source: 'HE IS TAKING TOO LONG', translation: 'ELE ESTÁ DEMORANDO', status: 'ok' }] };
  const files = { r: path.join(dir, 'r.json'), o: path.join(dir, 'o.json'), t: path.join(dir, 't.json') };
  await writeFile(files.r, JSON.stringify(results)); await writeFile(files.o, JSON.stringify(ocr)); await writeFile(files.t, JSON.stringify(tr));
  const doc = await cleanChapter({ validador: null, results3: files.r, ocrFile: files.o, translationFile: files.t, outDir: path.join(dir, 'out'), log() {} });
  const u = doc.pages[0].units[0];
  assert.equal(u.exibicao.visivel, true);
  assert.ok(u.box[1] + u.box[3] >= H + 60, JSON.stringify(u.box)); // alcança o fim do texto na imagem de baixo
  assert.equal(doc.pages[0].patch, null); // nada é apagado
});

test('deOutroBalao: região que repete o texto de outro balão não é linha desta fala', () => {
  const solto = { bbox: [352, 135, 220, 138], baloesModeloId: 1 }, outro = { bbox: [334, 201, 251, 83], baloesModeloId: 2 };
  const linha = { bbox: [173, 27, 263, 128], baloesModeloId: 1 };
  assert.ok(deOutroBalao([linha, solto, outro], solto));
  assert.ok(!deOutroBalao([linha, solto, outro], linha));
});
