// Recorte do OCR: o modelo de balões completa o texto que a detecção clássica entregou incompleto, sempre dentro do balão.
// Páginas SINTÉTICAS: provam o encaixe e os limites; a frequência desses recortes curtos em capítulos reais é uma hipótese a medir.
process.env.BALOES_MODELO = 'nenhum';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { caixaPertenceAoPoligono, ganhoMaterial, incorporarTextosDoModelo } from '../src/vision/texto-modelo.js';
import { detectText } from '../src/vision/textstage.js';
import { ocrChapter } from '../src/vision/ocr.js';

const poly = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const bal = (id, x, y, w, h, kind = 'balloon', textIds = [1]) => ({ id, kind, bbox: [x, y, w, h], polygon: poly(x, y, w, h), textIds });
const txt = (id, bbox, balloonId = 1, extra = {}) => ({ id, kind: 'balloon_text', certainty: 'alta', orientation: 'horizontal', bbox, balloonId, ...extra });
const tb = (x, y, w, h, score = 0.9) => ({ classe: 'text_bubble', score, bbox: [x, y, w, h] });
const pagina = (balloons, texts) => ({ width: 800, height: 1000, balloons, texts });

test('recorte curto: o bloco do modelo cobre a linha achada e as que faltavam, dentro do balão → o texto é estendido', () => {
  const p = pagina([bal(1, 100, 100, 400, 200)], [txt(1, [150, 120, 300, 40])]);
  const r = incorporarTextosDoModelo(p, [tb(145, 115, 310, 130)]);
  assert.deepEqual(r.texts[0].bbox, [145, 115, 310, 130]);
  assert.equal(r.texts[0].detector, 'modelo'); assert.equal(r.stats.estendidos, 1); assert.equal(r.stats.recusados, 0);
  assert.deepEqual(p.texts[0].bbox, [150, 120, 300, 40], 'a página original não foi alterada');
});

test('extensão que sai do balão, ou cresce mais de 8× o texto atual, é recusada (o recorte fica como estava) e o motivo é registrado', () => {
  const p = pagina([bal(1, 100, 100, 400, 200)], [txt(1, [150, 120, 300, 80])]);
  const fora = incorporarTextosDoModelo(p, [tb(150, 120, 300, 200)]); // desce até y 320, balão acaba em 300 (2,5× o texto atual: só o balão barra)
  assert.deepEqual(fora.texts[0].bbox, [150, 120, 300, 80]); assert.equal(fora.stats.recusados, 1);
  assert.equal(fora.descartes[0].motivo, 'extensao-do-modelo-sai-do-balao');
  const grande = incorporarTextosDoModelo(pagina([bal(1, 100, 100, 400, 400)], [txt(1, [150, 120, 100, 30])]), [tb(150, 120, 300, 300)]);
  assert.deepEqual(grande.texts[0].bbox, [150, 120, 100, 30]); assert.equal(grande.descartes[0].motivo, 'extensao-do-modelo-grande-demais');
});

test('bloco do modelo dentro do balão sem nenhum texto ali vira texto novo do balão (balloon_text, ou narration em narração); fora do balão NÃO some: vira model_text (lido e traduzido, sem balão)', () => {
  const p = pagina([bal(1, 100, 100, 400, 200, 'balloon', []), bal(2, 100, 400, 400, 100, 'narration', [])], []);
  const r = incorporarTextosDoModelo(p, [tb(150, 140, 200, 60), tb(150, 420, 200, 50), tb(450, 250, 100, 60)]);
  assert.deepEqual(r.texts.map((t) => [t.id, t.kind, t.balloonId ?? null, t.detector]), [[1, 'balloon_text', 1, 'modelo'], [2, 'narration', 2, 'modelo'], [3, 'model_text', null, 'modelo']]);
  assert.deepEqual(r.balloons.map((b) => b.textIds), [[1], [2]], 'o model_text não é do balão: a limpeza nunca o apaga');
  assert.deepEqual(p.balloons[0].textIds, [], 'a página original não foi alterada');
  assert.equal(r.stats.adicionados, 2); assert.equal(r.stats.recuperados, 1); assert.equal(r.stats.novos, 1); assert.equal(r.stats.recusados, 0);
  assert.equal(r.descartes[0].motivo, 'texto-do-modelo-sai-do-balao'); assert.equal(r.descartes[0].recuperado, 'model_text');
});

// ---- Contenção tolerante (Implementação 1): o polígono clássico torto não pode esconder fala que o modelo achou ----------------------------------
const elipse = (cx, cy, rx, ry, n = 40) => Array.from({ length: n }, (_, i) => [cx + rx * Math.cos((2 * Math.PI * i) / n), cy + ry * Math.sin((2 * Math.PI * i) / n)]);
test('balão oval: os 4 cantos do bloco (4 linhas centradas) caem fora do polígono mas o texto está dentro → a extensão é aceita por amostragem', () => {
  const oval = { id: 1, kind: 'balloon', bbox: [100, 100, 400, 200], polygon: elipse(300, 200, 200, 100), textIds: [1] };
  const bloco = [160, 135, 280, 130]; // cantos a ~(0,0,…): (160,135) está fora da elipse; o conteúdo cabe
  assert.equal(caixaPertenceAoPoligono(oval.polygon, bloco), true);
  const p = pagina([oval], [txt(1, [200, 165, 200, 30])]);
  const r = incorporarTextosDoModelo(p, [tb(...bloco)]);
  assert.deepEqual(r.texts[0].bbox, [160, 135, 280, 130]); assert.equal(r.stats.estendidos, 1); assert.equal(r.stats.recusados, 0);
});
test('bloco que de fato sai do balão continua recusado pela amostragem (metade fora)', () => {
  assert.equal(caixaPertenceAoPoligono(poly(100, 100, 400, 200), [150, 120, 300, 200]), false);
  assert.equal(caixaPertenceAoPoligono(poly(100, 100, 400, 200), [100, 100, 400, 200]), true, 'a caixa igual ao polígono (cantos na borda) pertence');
  assert.equal(caixaPertenceAoPoligono(poly(100, 100, 400, 200), [101, 99, 398, 202]), true, 'a 2 px do contorno: tolerância');
});
test('polígono clássico torto (faixa fina) com balão do modelo (bubble) por cima: a segunda prova aceita a extensão, sem bubble recusa e registra', () => {
  const faixa = { id: 1, kind: 'balloon', bbox: [100, 100, 400, 200], polygon: [[290, 100], [310, 100], [310, 300], [290, 300]], textIds: [1] };
  const bloco = tb(150, 120, 300, 130);
  const p = pagina([faixa], [txt(1, [200, 160, 200, 40])]);
  const sem = incorporarTextosDoModelo(p, [bloco]);
  assert.deepEqual(sem.texts[0].bbox, [200, 160, 200, 40]); assert.equal(sem.stats.recusados, 1); assert.equal(sem.descartes[0].motivo, 'extensao-do-modelo-sai-do-balao');
  const com = incorporarTextosDoModelo(p, [{ classe: 'bubble', score: 0.9, bbox: [90, 90, 420, 220] }, bloco]);
  assert.deepEqual(com.texts[0].bbox, [150, 120, 300, 130]); assert.equal(com.stats.estendidos, 1); assert.equal(com.stats.recusados, 0);
  const longe = incorporarTextosDoModelo(p, [{ classe: 'bubble', score: 0.9, bbox: [600, 600, 100, 100] }, bloco]);
  assert.equal(longe.stats.recusados, 1, 'bubble que não é o balão clássico não vale como prova');
});
test('bloco do modelo que só tem a folga em volta do texto (sem linha nova) não desloca o recorte do OCR, mesmo com os cantos fora do polígono; é registrado como "sem ganho"', () => {
  const ovalApertado = { id: 1, kind: 'balloon', bbox: [100, 130, 400, 140], polygon: elipse(300, 200, 200, 70), textIds: [1] };
  const p = pagina([ovalApertado], [txt(1, [170, 150, 260, 100])]);
  const r = incorporarTextosDoModelo(p, [tb(158, 138, 284, 124)]); // 12 px de folga por lado: cantos fora da elipse
  assert.deepEqual(r.texts[0].bbox, [170, 150, 260, 100]); assert.equal(r.stats.estendidos, 0); assert.equal(r.stats.recusados, 0);
  assert.equal(r.descartes[0].motivo, 'extensao-do-modelo-sem-ganho');
  assert.equal(ganhoMaterial([170, 150, 260, 100], [170, 120, 260, 130]), true, 'uma linha a mais em cima (30 px) é ganho');
  assert.equal(ganhoMaterial([170, 150, 260, 100], [158, 138, 284, 124]), false);
  assert.equal(ganhoMaterial([170, 150, 260, 100], [170, 150, 260, 120], 0.5), true, 'o limite escala com a largura da página');
});
test('o centro do bloco cai fora do polígono torto mas um texto do balão o cobre: o dono é o balão desse texto (não "já coberto" em silêncio)', () => {
  const faixa = { id: 1, kind: 'balloon', bbox: [100, 100, 400, 200], polygon: [[100, 100], [140, 100], [140, 300], [100, 300]], textIds: [1] };
  const p = pagina([faixa], [txt(1, [280, 190, 140, 60])]);
  const r = incorporarTextosDoModelo(p, [{ classe: 'bubble', score: 0.9, bbox: [90, 90, 420, 220] }, tb(250, 150, 220, 130)]);
  assert.deepEqual(r.texts[0].bbox, [250, 150, 220, 130]); assert.equal(r.stats.estendidos, 1);
});
test('sem duplicar: duas detecções do mesmo bloco fora do balão geram UM model_text; texto já achado ali não gera outro', () => {
  const p = pagina([bal(1, 100, 100, 100, 50, 'balloon', [])], []);
  const r = incorporarTextosDoModelo(p, [tb(600, 600, 100, 40), tb(605, 602, 100, 40)]);
  assert.equal(r.texts.filter((t) => t.kind === 'model_text').length, 1);
});

test('texto que o recorte atual já cobre inteiro não muda nada (nem conta como extensão)', () => {
  const p = pagina([bal(1, 100, 100, 400, 200)], [txt(1, [150, 120, 300, 100])]);
  const r = incorporarTextosDoModelo(p, [tb(160, 130, 200, 60)]);
  assert.deepEqual(r.texts[0].bbox, [150, 120, 300, 100]); assert.equal(r.stats.estendidos, 0); assert.equal(r.stats.cobertos, 1);
});

// ---- Ponta a ponta: o OCR recebe todas as linhas ------------------------------------------------------------------------------------------
const LINHAS = ["I CAN'T BELIEVE", 'YOU DID THAT,', 'AFTER ALL THIS TIME!'];
async function paginaComBalao(dir) {
  const cx = 400, cy = 300, rx = 270, ry = 140;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#9aa7bd"/><ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#fff" stroke="#111" stroke-width="5"/>` +
    LINHAS.map((l, i) => `<text x="${cx}" y="${cy - 40 + i * 44}" font-family="DejaVu Sans, Arial" font-weight="bold" font-size="32" text-anchor="middle" fill="#111">${l}</text>`).join('') + '</svg>';
  await mkdir(path.join(dir, 'etapa3'), { recursive: true }); await mkdir(path.join(dir, 'img'), { recursive: true });
  const arq = path.join(dir, 'img', '001.png'); await sharp(Buffer.from(svg)).png().toFile(arq);
  const { data, info } = await sharp(arq).greyscale().raw().toBuffer({ resolveWithObject: true });
  // linhas de texto = faixas de linhas com tinta escura dentro do miolo do balão (fora do contorno)
  const faixas = []; let ini = null;
  for (let y = cy - 70; y < cy + 70; y++) { // faixa central do balão, onde a largura de ±220 px cabe dentro do contorno
    let tinta = 0; for (let x = cx - 220; x < cx + 220; x++) if (data[y * info.width + x] < 100) tinta++;
    if (tinta && ini == null) ini = y; if (!tinta && ini != null) { faixas.push([ini, y]); ini = null; }
  }
  for (let i = faixas.length - 1; i > 0; i--) if (faixas[i][0] - faixas[i - 1][1] <= 6) faixas.splice(i - 1, 2, [faixas[i - 1][0], faixas[i][1]]); // vírgula/apóstrofo separados da linha
  assert.equal(faixas.length, 3, 'o desenho tem 3 linhas de texto');
  const caixa = ([a, b]) => { let x0 = 9999, x1 = 0; for (let y = a; y < b; y++) for (let x = cx - 220; x < cx + 220; x++) if (data[y * info.width + x] < 100) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); } return [x0, a, x1 - x0, b - a]; };
  const linhas = faixas.map(caixa);
  const n = 48, polygon = Array.from({ length: n }, (_, i) => [Math.round(cx + (rx - 4) * Math.cos((2 * Math.PI * i) / n)), Math.round(cy + (ry - 4) * Math.sin((2 * Math.PI * i) / n))]);
  const results = { pages: [{ number: 1, file: '001.png', base: '001', width: 800, height: 600, original: '../img/001.png',
    balloons: [{ id: 1, kind: 'balloon', certainty: 'alta', bbox: [cx - rx, cy - ry, 2 * rx, 2 * ry], polygon, textIds: [1] }],
    texts: [{ id: 1, kind: 'balloon_text', certainty: 'alta', orientation: 'horizontal', bbox: linhas[0], balloonId: 1 }] }] }; // a detecção clássica só achou a 1ª linha
  await writeFile(path.join(dir, 'etapa3', 'results.json'), JSON.stringify(results));
  const todas = linhas.reduce((u, b) => [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.max(u[0] + u[2], b[0] + b[2]) - Math.min(u[0], b[0]), Math.max(u[1] + u[3], b[1] + b[3]) - Math.min(u[1], b[1])]);
  return { bloco: [todas[0] - 6, todas[1] - 6, todas[2] + 12, todas[3] + 12], primeira: linhas[0] };
}

test('ponta a ponta: sem o modelo o OCR lê só a 1ª linha; com o bloco do modelo recebe as 3 linhas', async () => {
  const sem = await mkdtemp(path.join(tmpdir(), 'rec-')), com = await mkdtemp(path.join(tmpdir(), 'rec-'));
  const { bloco } = await paginaComBalao(sem); await paginaComBalao(com);
  const modelo = { id: 'falso', nome: 'detector falso', sha256: null, async detectar() { return { deteccoes: [{ classe: 'bubble', score: 0.9, bbox: [130, 160, 540, 280] }, tb(...bloco)], janelas: 1, ms: 1 }; }, async close() {} };
  for (const [dir, baloes] of [[sem, null], [com, modelo]]) {
    await detectText(path.join(dir, 'etapa3', 'results.json'), path.join(dir, 'etapa8'), { detector: null, baloes, log() {} });
  }
  const lido = async (dir) => (await ocrChapter(path.join(dir, 'etapa8', 'results.json'), path.join(dir, 'etapa4a'), { log() {} })).pages[0].units[0];
  const a = await lido(sem), b = await lido(com);
  assert.match(a.text, /BELIEVE/); assert.doesNotMatch(a.text, /AFTER|TIME/, 'antes: só a primeira linha chegava ao OCR');
  assert.match(b.text, /BELIEVE/); assert.match(b.text, /THAT/); assert.match(b.text, /AFTER/); assert.match(b.text, /TIME/);
  assert.ok(b.bbox[3] > 2 * a.bbox[3], 'o recorte cresceu para cobrir as três linhas');
});
