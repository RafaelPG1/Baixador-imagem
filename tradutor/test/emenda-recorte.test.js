// Etapa 1: emendas entre páginas e recortes do OCR. As fixtures em test/fixtures/emenda-real/ são do capítulo real de 46 páginas
// (geometria completa das páginas 9, 10, 18, 19, 31 e 32; pixels reais só da faixa do balão cortado).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { balloonPairs, buildUnits, cropUnit, prepare } from '../src/vision/ocr.js';
import { createMangaReader } from '../src/ocr/manga.js';
import { continuidadeNaEmenda, manterSoTexto, repararAfunilamento, separarFalas, mesmaRegiao } from '../src/vision/emenda-recorte.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'emenda-real');
const doc = JSON.parse(await readFile(path.join(DIR, 'paginas.json'), 'utf8'));
const pagina = (n) => structuredClone(doc.paginas.find((p) => p.number === n));
const load = (pages) => async (i) => sharp(path.join(DIR, pages[i].file)).flatten({ background: '#fff' });

test('continuidadeNaEmenda: polígonos que se encontram na emenda sim; rabinho que só encosta na borda não', () => {
  const A = { polygon: [[100, 800], [700, 800], [700, 1000], [100, 1000]] };
  const B = { polygon: [[120, 0], [680, 0], [680, 200], [120, 200]] };
  assert.ok(continuidadeNaEmenda(A.polygon, 1000, B.polygon).fracao > 0.9);
  const rabinho = [[225, 900], [400, 900], [400, 1000], [225, 1000]];
  const outro = [[396, 0], [694, 0], [694, 175], [396, 175]];
  assert.ok(continuidadeNaEmenda(rabinho, 1000, outro).fracao < 0.1);
  assert.equal(continuidadeNaEmenda(undefined, 1000, outro), null); // sem polígono não decide
});

test('repararAfunilamento: o polígono que estreita perto da emenda volta à largura do balão', () => {
  const w = 300, h = 200, emenda = 100;
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const largura = y >= emenda ? 200 : y < 70 ? 200 : 40 + Math.round(((99 - y) * 160) / 29); // 200 → 40 nas 30 últimas linhas de cima
    const x0 = 50 + Math.round((200 - largura) / 2);
    for (let x = x0; x < x0 + largura; x++) m[y * w + x] = 1;
  }
  const antes = (y) => m.slice(y * w, y * w + w).reduce((s, v) => s + v, 0);
  assert.ok(antes(99) < 60);
  const refeitas = repararAfunilamento(m, w, h, emenda);
  assert.ok(refeitas > 0);
  for (const y of [75, 90, 99, 100]) assert.equal(antes(y), 200, `linha ${y}`);
});

test('repararAfunilamento: balão que realmente é mais estreito em cima, ou já largo na emenda, não é alterado', () => {
  const w = 300, h = 200, emenda = 100;
  const faz = (larguraDe) => {
    const m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) { const l = larguraDe(y), x0 = 50 + Math.round((200 - l) / 2); for (let x = x0; x < x0 + l; x++) m[y * w + x] = 1; }
    return m;
  };
  const estreitoEmCima = faz((y) => (y < emenda ? Math.max(60, 200 - (100 - y) * 2) : 200)); // alarga em direção à emenda
  const copia = Uint8Array.from(estreitoEmCima);
  assert.equal(repararAfunilamento(estreitoEmCima, w, h, emenda), 0);
  assert.deepEqual(estreitoEmCima, copia);
  const largo = faz(() => 200);
  assert.equal(repararAfunilamento(largo, w, h, emenda), 0);
});

test('separarFalas: falas de balões que se tocam separam; parágrafo alinhado e sinais soltos não', () => {
  const p31 = pagina(31).texts.filter((t) => t.balloonId === 1);
  const g = separarFalas(p31);
  assert.equal(g.length, 2, 'OUCH!! ... BRAT!! é uma fala; HOW DARE YOU ... KNIFE LIKE A é outra');
  assert.deepEqual(g[0].map((t) => t.id), [1]);
  assert.deepEqual(g[1].map((t) => t.id).sort(), [2, 5]);
  const linhas = [{ bbox: [100, 100, 400, 50] }, { bbox: [120, 160, 360, 50] }, { bbox: [140, 220, 320, 50] }];
  assert.equal(separarFalas(linhas).length, 1);
  const sinais = [{ bbox: [275, 425, 22, 27] }, { bbox: [291, 579, 24, 28] }]; // p3 do capítulo real: dois sinais num balão esparso
  assert.equal(separarFalas(sinais).length, 1);
  assert.ok(mesmaRegiao([575, 797, 171, 106], [348, 795, 393, 107]));
  assert.ok(!mesmaRegiao([0, 0, 100, 100], [200, 0, 100, 100]));
});

test('manterSoTexto: contorno fora das caixas sai; letra na caixa e letra cortada na emenda ficam; arco alto na emenda sai', () => {
  const w = 120, h = 100, g = new Uint8Array(w * h).fill(255);
  const ret = (x, y, a, b) => { for (let j = y; j < y + b; j++) for (let i = x; i < x + a; i++) g[j * w + i] = 0; };
  ret(10, 10, 8, 12);   // letra dentro da caixa
  ret(80, 10, 3, 60);   // arco alto longe da caixa
  ret(40, 46, 8, 14);   // letra cortada na emenda (sem caixa), do tamanho de uma letra
  ret(100, 30, 3, 70);  // arco alto que cruza a faixa da emenda
  const tirados = manterSoTexto(g, w, h, [[5, 5, 30, 25]], [40, 60], { altMaxFaixa: 20 });
  assert.equal(tirados, 2);
  assert.equal(g[15 * w + 12], 0, 'letra da caixa');
  assert.equal(g[50 * w + 44], 0, 'letra da emenda');
  assert.equal(g[30 * w + 81], 255, 'arco removido');
  assert.equal(g[50 * w + 101], 255, 'arco que cruza a emenda removido');
});

test('manterSoTexto: arco BAIXO mas comprido na faixa da emenda (contorno do balão de baixo) sai; foi o "DAD" lido no p29 do capítulo real', () => {
  const w = 200, h = 100, g = new Uint8Array(w * h).fill(255);
  for (let x = 20; x < 140; x++) for (const y of [56, 57]) g[y * w + x] = 0; // 120 px de largura, 2 de altura, dentro da faixa
  for (let j = 50; j < 64; j++) for (let i = 160; i < 168; i++) g[j * w + i] = 0; // letra do tamanho de uma letra, também na faixa
  manterSoTexto(g, w, h, [], [40, 70], { altMaxFaixa: 30 });
  assert.equal(g[56 * w + 60], 255, 'arco removido');
  assert.equal(g[56 * w + 163], 0, 'letra mantida');
});

test('balloonPairs (capítulo real): o balão de p9 e o de p10 são o mesmo; o rabinho de p31 não é o balão de p32', () => {
  const real = balloonPairs([pagina(9), pagina(10)]);
  assert.equal(real.get('0:1')?.balloon.id, 1, 'p9→p10 continua pareado');
  const errado = balloonPairs([pagina(31), pagina(32)]);
  assert.ok(!errado.has('0:1'), 'o polígono do balão 1 de p31 só encosta na borda perto do balão de p32');
});

test('balloonPairs: sem polígono continua valendo a regra das caixas (compatível com capítulos antigos)', () => {
  const A = { width: 800, height: 1000, balloons: [{ id: 1, bbox: [100, 900, 500, 100] }], texts: [{ balloonId: 1, kind: 'balloon_text' }] };
  const B = { width: 800, height: 1000, balloons: [{ id: 7, bbox: [110, 0, 480, 150] }], texts: [] };
  assert.equal(balloonPairs([A, B]).get('0:1')?.balloon.id, 7);
});

test('buildUnits (capítulo real p31→p32): duas falas viram duas unidades; a segunda continua na p32 e não repete o texto do outro balão', () => {
  const pages = [pagina(31), pagina(32)];
  const unidades = buildUnits(pages);
  const doisBalao = unidades.filter((u) => u.page === 31);
  assert.deepEqual(doisBalao.map((u) => u.id).sort(), ['p031-b1', 'p031-t2']);
  const a = unidades.find((u) => u.id === 'p031-b1');
  assert.deepEqual(a.textIds, [1]);
  assert.equal(a.kind, 'balloon');
  const b = unidades.find((u) => u.id === 'p031-t2');
  assert.equal(b.kind, 'free_text');
  assert.equal(b.balloonId, null);
  assert.equal(b.separadaDoBalao, 1);
  assert.deepEqual(b.textIds.sort(), [2, 3, 5], 'o texto 3 era o mesmo trecho dado a outro balão');
  assert.equal(b.join.page, 32);
  assert.ok(!unidades.some((u) => u.id === 'p031-b2'), 'não sobra balão vazio com texto repetido');
  assert.ok(unidades.some((u) => u.id === 'p032-b1'));
});

test('buildUnits: balão com falas alinhadas continua uma unidade só (sem separação indevida)', () => {
  const unidades = buildUnits([pagina(9), pagina(10), pagina(18), pagina(19)]);
  assert.ok(unidades.every((u) => !u.separadaDoBalao));
  assert.ok(unidades.some((u) => u.id === 'p009-b1' && u.join?.balloon));
  assert.ok(unidades.some((u) => u.id === 'p018-b1' && u.join?.balloon));
});

// Os recortes reais lidos pelo Tesseract. Antes da correção: "PIT NIL VT LA SHREDS!" e "IT I THAT'S THE "DO? THROWING STUFF?!".
test('recorte da emenda (pixels reais): a linha cortada é lida inteira', { timeout: 120000 }, async () => {
  const lerUnidade = async (nums, id) => {
    const pages = nums.map(pagina);
    const unidade = buildUnits(pages).find((u) => u.id === id);
    assert.ok(unidade, id);
    const reader = createMangaReader();
    try {
      const r = await reader.read(await prepare(await cropUnit(unidade, pages, load(pages))), undefined, { vertical: false });
      return r.text.toUpperCase().replace(/\s+/g, ' ');
    } finally { await reader.close(); }
  };
  const p9 = await lerUnidade([9, 10], 'p009-b1');
  assert.match(p9, /TEARING YOU TO/, p9);
  assert.match(p9, /SHREDS/, p9);
  assert.doesNotMatch(p9, /PIT|NIL|VT/, p9);
  const p18 = await lerUnidade([18, 19], 'p018-b1');
  assert.match(p18, /BEST YOU CAN/, p18);
  assert.doesNotMatch(p18, /"|\bIT I\b/, p18);
  const p31 = await lerUnidade([31, 32], 'p031-b1');
  assert.match(p31, /OUCH/, p31);
  assert.doesNotMatch(p31, /HOW|COWARD/, `a fala do outro balão não pode entrar: ${p31}`);
});
