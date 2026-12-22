// Textos do modelo de balões (text_bubble) que a detecção clássica não entregou: chegam ao OCR e à tradução, e NUNCA à limpeza.
// Páginas SINTÉTICAS: provam o encaixe das etapas, não a qualidade do modelo em páginas reais.
process.env.BALOES_MODELO = 'nenhum'; // o detector de balões entra por parâmetro; nenhum modelo real é carregado aqui
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { incorporarTextosDoModelo } from '../src/vision/texto-modelo.js';
import { detectText } from '../src/vision/textstage.js';
import { ocrChapter, buildUnits } from '../src/vision/ocr.js';
import { translateChapter } from '../src/vision/translate.js';
import { cleanChapter } from '../src/vision/clean.js';

const bal = (id, x, y, w, h, kind = 'balloon') => ({ id, kind, bbox: [x, y, w, h], polygon: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
const tb = (x, y, w, h, score = 0.9) => ({ classe: 'text_bubble', score, bbox: [x, y, w, h] });
const txt = (id, bbox, extra = {}) => ({ id, kind: 'free_text', certainty: 'alta', orientation: 'horizontal', bbox, balloonId: null, ...extra });

test('text_bubble fora de qualquer balão e sem texto ali vira model_text (sem balão); com balão clássico não é tratado aqui', () => {
  const page = { width: 800, height: 1000, balloons: [bal(1, 100, 100, 300, 150)], texts: [txt(1, [120, 130, 200, 40], { kind: 'balloon_text', balloonId: 1 })] };
  const r = incorporarTextosDoModelo(page, [tb(500, 600, 200, 60), tb(130, 140, 180, 50), tb(120, 130, 190, 45)]);
  assert.deepEqual(r.texts.filter((t) => t.kind === 'model_text').map((t) => [t.id, t.bbox, t.balloonId ?? null, t.detector]), [[2, [500, 600, 200, 60], null, 'modelo']]);
  assert.equal(r.stats.novos, 1); assert.equal(r.stats.emBalao, 2);
  assert.equal(page.texts.length, 1, 'a página original não foi alterada');
});

test('texto solto da detecção que o modelo confirma é promovido a model_text (para ser lido); caixa pequena, enorme ou de baixa confiança é ignorada', () => {
  const page = { width: 800, height: 1000, balloons: [], texts: [txt(1, [500, 600, 190, 55])] };
  const r = incorporarTextosDoModelo(page, [tb(498, 598, 200, 60), tb(10, 10, 8, 8), tb(0, 0, 790, 990), tb(300, 300, 100, 40, 0.3)]);
  assert.deepEqual(r.texts.map((t) => [t.id, t.kind, t.detector]), [[1, 'model_text', 'modelo']]);
  assert.equal(r.stats.promovidos, 1); assert.equal(r.stats.descartados, 2);
  assert.deepEqual(r.descartes.map((d) => d.motivo), ['caixa-do-modelo-pequena-ou-enorme', 'caixa-do-modelo-pequena-ou-enorme']);
});

test('buildUnits: model_text vira unidade de leitura própria (kind model_text, sem balão), ao contrário do texto solto comum, que é descartado', () => {
  const pages = [{ number: 1, file: '1.png', width: 800, height: 1000, balloons: [], texts: [txt(1, [500, 600, 190, 55], { kind: 'model_text', detector: 'modelo' }), txt(2, [100, 100, 80, 30])] }];
  const stats = {};
  const units = buildUnits(pages, stats);
  assert.deepEqual(units.map((u) => [u.id, u.kind, u.balloonId ?? null]), [['p001-t1', 'model_text', null]]);
  assert.equal(stats.fora, 1);
});

async function paginaSemBalao(dir) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#ffffff"/>` +
    ['I CAN\'T BELIEVE', 'YOU DID THAT!'].map((l, i) => `<text x="400" y="${300 + i * 38}" font-family="DejaVu Sans, Arial" font-weight="bold" font-size="32" text-anchor="middle" fill="#111">${l}</text>`).join('') + '</svg>';
  await mkdir(path.join(dir, 'etapa3'), { recursive: true }); await mkdir(path.join(dir, 'img'), { recursive: true });
  await sharp(Buffer.from(svg)).png().toFile(path.join(dir, 'img', '001.png'));
  // `original` é relativo à pasta da etapa (etapa3 e etapa8 são irmãs de img/), como no pipeline de verdade
  const results = { pages: [{ number: 1, file: '001.png', base: '001', width: 800, height: 600, original: '../img/001.png', balloons: [], texts: [] }] };
  await writeFile(path.join(dir, 'etapa3', 'results.json'), JSON.stringify(results));
}

test('ponta a ponta: texto que o clássico não achou, em balão do modelo de confiança média, chega ao OCR e à tradução e NÃO é limpo (tooltip, nenhum pixel pintado)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tm-'));
  await paginaSemBalao(dir);
  const falso = { id: 'falso', nome: 'detector falso', sha256: null, async detectar() { return { deteccoes: [{ classe: 'bubble', score: 0.7, bbox: [150, 240, 500, 130] }, tb(190, 265, 420, 90)], janelas: 1, ms: 1 }; }, async close() {} };
  const s8 = await detectText(path.join(dir, 'etapa3', 'results.json'), path.join(dir, 'etapa8'), { detector: null, baloes: falso, log() {} });
  const pg = s8.pages[0];
  assert.deepEqual(pg.texts.map((t) => [t.kind, t.balloonId ?? null]), [['model_text', null]]);
  assert.equal(pg.modelo.deteccoes.length, 2); assert.equal(s8.baloes.id, 'falso'); assert.equal(s8.stats.modelo.novos, 1);
  const ocr = await ocrChapter(path.join(dir, 'etapa8', 'results.json'), path.join(dir, 'etapa4a'), { log() {} });
  const u = ocr.pages[0].units[0];
  assert.equal(u.kind, 'model_text'); assert.match(u.text, /BELIEVE/); assert.notEqual(u.status, 'vazio');
  const tr = await translateChapter(path.join(dir, 'etapa4a', 'ocr.json'), path.join(dir, 'etapa4b'), { engine: 'local', translateFn: async (t) => ({ translation: t.replace(/\] /g, '] PT: ') }), log() {} });
  assert.equal(tr.units.length, 1); assert.match(tr.units[0].translation, /^PT:/);
  const doc = await cleanChapter({ validador: null, results3: path.join(dir, 'etapa8', 'results.json'), ocrFile: path.join(dir, 'etapa4a', 'ocr.json'), translationFile: path.join(dir, 'etapa4b', 'traducao.json'), outDir: path.join(dir, 'etapa6'), log() {} });
  const r = doc.pages[0].units[0];
  // Etapa 3: a tradução aparece na imagem (por cima do original), mas isso NÃO é limpeza: nenhum pixel é pintado (asserções abaixo) e a autorização diz que não há limpeza
  assert.deepEqual([r.mode, r.reason, r.sobreposto], ['texto', 'fora-de-balao', true]);
  assert.equal(r.exibicao.forma, 'sobreposta');
  assert.match(r.limpeza.mensagem, /não há balão detectado/);
  assert.equal(r.autorizacao.limpeza, false);
  assert.ok(r.box[2] > 0 && r.box[3] > 0);
  assert.equal(doc.modo, 'modelo', 'as detecções gravadas pela Etapa 8 bastam: o modelo não é carregado de novo');
  assert.equal(doc.pages[0].patch ?? null, null);
  await assert.rejects(stat(path.join(dir, 'etapa6', 'limpeza', '001.png')), 'nada foi pintado');
  const val = JSON.parse(await readFile(path.join(dir, 'etapa6', 'validacao.json'), 'utf8'));
  assert.equal(val.pages[0].deteccoes.length, 2);
});

test('ponta a ponta: o mesmo texto em balão do modelo com confiança alta, fundo liso, é limpo só dentro da caixa do texto (texto-do-modelo)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tm-'));
  await paginaSemBalao(dir);
  const falso = { id: 'falso', nome: 'detector falso', sha256: null, async detectar() { return { deteccoes: [{ classe: 'bubble', score: 0.9, bbox: [150, 240, 500, 130] }, tb(190, 265, 420, 90)], janelas: 1, ms: 1 }; }, async close() {} };
  await detectText(path.join(dir, 'etapa3', 'results.json'), path.join(dir, 'etapa8'), { detector: null, baloes: falso, log() {} });
  await ocrChapter(path.join(dir, 'etapa8', 'results.json'), path.join(dir, 'etapa4a'), { log() {} });
  await translateChapter(path.join(dir, 'etapa4a', 'ocr.json'), path.join(dir, 'etapa4b'), { engine: 'local', translateFn: async (t) => ({ translation: t.replace(/\] /g, '] PT: ') }), log() {} });
  const doc = await cleanChapter({ validador: null, results3: path.join(dir, 'etapa8', 'results.json'), ocrFile: path.join(dir, 'etapa4a', 'ocr.json'), translationFile: path.join(dir, 'etapa4b', 'traducao.json'), outDir: path.join(dir, 'etapa6'), log() {} });
  const r = doc.pages[0].units[0];
  assert.deepEqual([r.mode, r.reason, r.limpeza.feita, r.exibicao.forma], ['texto', 'texto-do-modelo', true, 'limpa-e-reescrita']);
  const { data, info } = await sharp(path.join(dir, 'etapa6', 'limpeza', '001.png')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let pintados = 0, fora = 0;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * 4 + 3] > 0) { pintados++; if (x < 150 || x > 650 || y < 240 || y > 370) fora++; }
  assert.ok(pintados > 500, 'o texto foi apagado'); assert.equal(fora, 0, 'nenhum pixel pintado fora do balão do modelo');
});

test('sem detector de balões: a Etapa 8 deixa a página como estava (nada de model_text, sem campo modelo)', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tm-'));
  await paginaSemBalao(dir);
  const s8 = await detectText(path.join(dir, 'etapa3', 'results.json'), path.join(dir, 'etapa8'), { detector: null, baloes: null, log() {} });
  assert.deepEqual(s8.pages[0].texts, []); assert.equal(s8.pages[0].modelo, undefined); assert.equal(s8.baloes, null);
});
