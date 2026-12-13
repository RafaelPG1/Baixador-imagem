// Etapa 5, prioridade máxima: TODA fala de diálogo que foi traduzida aparece em PT-BR na imagem, mesmo com a limpeza recusada ou sem polígono clássico.
// Se não é seguro apagar, a imagem é preservada (nenhum pixel pintado) e a tradução é desenhada por cima. ATENÇÃO: páginas SINTÉTICAS desenhadas no teste;
// o que acontece nas páginas reais está no relatório e foi conferido no capítulo de 46 páginas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { cleanChapter } from '../src/vision/clean.js';

const W = 600, H = 400;
const paint = (rgb, x, y, w, h, c) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) rgb.set(c, (j * W + i) * 3); };
const glyphs = (rgb, x, y, w, h) => { for (let i = 0; i < w; i += 8) paint(rgb, x + i, y, 4, h, [10, 10, 10]); };

async function capitulo(opts = {}, excluir = []) {
  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) rgb.set([110, 130, 170], i * 3); // arte azulada
  // três balões brancos com "letras"
  const balao = (id, x, y) => { paint(rgb, x, y, 170, 100, [255, 255, 255]); glyphs(rgb, x + 20, y + 30, 120, 12); glyphs(rgb, x + 30, y + 55, 100, 12); return { id, kind: 'balloon', polygon: [[x, y], [x + 170, y], [x + 170, y + 100], [x, y + 100]], bbox: [x, y, 170, 100] }; };
  const baloes = [balao(1, 10, 10), balao(2, 210, 10), balao(3, 410, 10)];
  glyphs(rgb, 40, 250, 130, 14); glyphs(rgb, 240, 250, 130, 14); glyphs(rgb, 440, 250, 100, 14); glyphs(rgb, 40, 320, 130, 14); glyphs(rgb, 240, 320, 130, 14);
  const u = (id, kind, balloonId, bbox, text, extra = {}) => ({ id, kind, balloonId, bbox, text, status: 'ok', confidence: 95, ...extra });
  const todas = [
    u('u1', 'balloon', 1, [30, 40, 120, 37], "I CAN'T BELIEVE YOU DID THAT!"),                                  // limpa e reescrita
    u('u2', 'balloon', 2, [230, 40, 120, 37], 'I CANT BELIEVE YOU DID THAT', { status: 'revisar', confidence: 30 }), // confiança baixa: limpeza recusada
    u('u3', 'balloon', 3, [430, 40, 120, 37], 'OUCH!! YOU SHE/ COWARD'),                                          // leitura suja: limpeza recusada
    u('u4', 'model_text', null, [40, 245, 130, 25], 'WATCH OUT BEHIND YOU'),                                       // achado só pelo modelo: sem polígono clássico
    u('u5', 'model_text', null, [240, 245, 130, 25], 'THWACK'),                                                    // efeito sonoro
    u('u6', 'free_text', null, [440, 245, 100, 25], 'FLOUR'),                                                      // letreiro: uma palavra solta
    u('u7', 'free_text', null, [40, 315, 130, 25], 'WATCH OUT NOW'),                                               // frase solta sobre a arte
    u('u8', 'balloon', 1, [240, 315, 130, 25], 'LOOK OUT BEHIND YOU'),                                             // sem tradução (erro)
    u('u9', 'balloon', 99, [30, 130, 120, 25], 'LOOK OUT BEHIND YOU NOW'),                                         // o balão não foi achado
  ];
  const units = todas.filter((x) => !excluir.includes(x.id));
  const tr = (id, extra = {}) => ({ id, file: '001.png', source: 'X', translation: 'TEXTO TRADUZIDO EM PORTUGUÊS', status: 'ok', ...extra });
  const traducoes = units.map((x) => (x.id === 'u8' ? tr(x.id, { translation: '', status: 'erro', error: 'o modelo repetiu a instrução' }) : tr(x.id)));
  const dir = await mkdtemp(path.join(tmpdir(), 'exib-'));
  await sharp(Buffer.from(rgb), { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(dir, '001.png'));
  const files = { r: path.join(dir, 'results.json'), o: path.join(dir, 'ocr.json'), t: path.join(dir, 'traducao.json') };
  await writeFile(files.r, JSON.stringify({ pages: [{ number: 1, file: '001.png', base: '001', width: W, height: H, original: '001.png', balloons: baloes, texts: [] }] }));
  await writeFile(files.o, JSON.stringify({ pages: [{ units }] }));
  await writeFile(files.t, JSON.stringify({ units: traducoes }));
  const outDir = path.join(dir, 'etapa6');
  const doc = await cleanChapter({ validador: null, results3: files.r, ocrFile: files.o, translationFile: files.t, outDir, log() {}, ...opts });
  return { doc, outDir, by: Object.fromEntries(doc.pages[0].units.map((x) => [x.id, x])), stats: doc.stats };
}

test('toda fala de diálogo traduzida tem tradução visível: limpa e reescrita, ou por cima do original quando a limpeza é recusada ou não há polígono', async () => {
  const { by } = await capitulo();
  assert.equal(by.u1.mode, 'balao');
  assert.deepEqual([by.u1.limpeza.feita, by.u1.exibicao.forma], [true, 'limpa-e-reescrita']);
  for (const id of ['u2', 'u3', 'u4', 'u7', 'u9']) {
    assert.equal(by[id].mode, 'texto', `${id} aparece na imagem`);
    assert.equal(by[id].sobreposto, true, id);
    assert.equal(by[id].exibicao.visivel, true, id);
    assert.equal(by[id].exibicao.forma, 'sobreposta', id);
    assert.equal(by[id].limpeza.feita, false, `${id}: nada foi apagado`);
    assert.ok(by[id].box[2] > 20 && by[id].box[3] > 10, `${id}: tem onde escrever`);
    assert.ok(['#111111', '#ffffff'].includes(by[id].ink), id);
  }
});

test('cada recusa mostra o seu motivo REAL (e a categoria continua a de sempre)', async () => {
  const { by } = await capitulo();
  assert.deepEqual([by.u2.reason, by.u2.motivo], ['duvida', 'confianca-baixa']);
  assert.match(by.u2.limpeza.mensagem, /confiança baixa/);
  assert.doesNotMatch(by.u2.limpeza.mensagem, /apagaria demais/);
  assert.deepEqual([by.u3.reason, by.u3.motivo], ['duvida', 'leitura-suja']);
  assert.match(by.u3.limpeza.mensagem, /lixo.*Visto: símbolo "\/"/);
  assert.equal(by.u3.flag, 'revisar', 'o OCR deu ok, mas a leitura é suspeita: vai para revisão mesmo com a tradução na imagem');
  assert.equal(by.u4.reason, 'fora-de-balao');
  assert.match(by.u4.limpeza.mensagem, /não há balão detectado/);
  assert.equal(by.u9.reason, 'sem-balao');
  assert.match(by.u9.limpeza.mensagem, /balão desta fala não foi encontrado/);
});

test('só fica sem tradução na imagem o que não é diálogo, não tem tradução ou não tem onde escrever, e o motivo diz qual', async () => {
  const { by } = await capitulo();
  assert.deepEqual([by.u5.mode, by.u5.exibicao.visivel, by.u5.exibicao.motivo], ['tooltip', false, 'efeito-sonoro']);
  assert.match(by.u5.exibicao.mensagem, /efeito sonoro/);
  assert.deepEqual([by.u6.mode, by.u6.exibicao.visivel, by.u6.exibicao.motivo], ['tooltip', false, 'texto-da-arte']);
  assert.deepEqual([by.u8.mode, by.u8.reason, by.u8.exibicao.visivel, by.u8.exibicao.motivo], ['tooltip', 'erro', false, 'sem-traducao']);
  // frase solta sobre a arte: aparece, mas marcada para conferir se é fala
  assert.equal(by.u7.mode, 'texto');
  assert.equal(by.u7.flag, 'revisar');
  assert.match(by.u7.exibicao.aviso, /fora de balão/);
});

test('com a opção de efeitos na imagem, o efeito sonoro também ganha tradução por cima', async () => {
  const { by } = await capitulo({ efeitosNaImagem: true });
  assert.equal(by.u5.mode, 'texto');
  assert.equal(by.u5.sobreposto, true);
  assert.equal(by.u6.mode, 'tooltip', 'letreiro de uma palavra continua só no tooltip');
});

test('preservar a imagem: nenhum pixel é pintado onde a limpeza foi recusada; só a fala limpa (u1) entra no patch', async () => {
  const { outDir, by } = await capitulo();
  const png = await sharp(path.join(outDir, 'limpeza', '001.png')).raw().toBuffer();
  const alpha = (x, y) => png[(y * W + x) * 4 + 3];
  let pintados = 0; for (let i = 3; i < png.length; i += 4) if (png[i]) pintados++;
  assert.ok(pintados > 0, 'u1 foi limpa');
  const dentro = (id) => { const [x, y, w, h] = by[id].box; let n = 0; for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (alpha(i, j)) n++; return n; };
  for (const id of ['u2', 'u3', 'u4', 'u7', 'u9']) assert.equal(dentro(id), 0, `${id}: a região da tradução por cima não foi pintada (o original está intacto)`);
  assert.ok(dentro('u1') > 0);
});

test('sem NENHUMA fala limpa não existe arquivo de limpeza: a imagem original é a que aparece, com as traduções por cima', async () => {
  const { outDir, by, stats } = await capitulo({}, ['u1']);
  await assert.rejects(stat(path.join(outDir, 'limpeza', '001.png')), 'nenhum pixel pintado: nenhum PNG de limpeza');
  assert.equal(stats.cleaned, 0);
  for (const id of ['u2', 'u3', 'u4', 'u7', 'u9']) assert.equal(by[id].exibicao.visivel, true, `${id} continua aparecendo`);
  assert.equal(stats.sobrepostas, 5);
  assert.equal(stats.tooltip, 3, 'efeito sonoro, letreiro e a fala sem tradução');
});
