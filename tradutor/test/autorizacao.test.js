// Portão de autorização da limpeza (Etapa 6). ATENÇÃO: estas são páginas SINTÉTICAS desenhadas no teste. Provam que a regra faz o que diz,
// não que ela acerta nas páginas reais do projeto (isso precisa das páginas reais; veja o relatório).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { caixaNoBalao, textoAutorizado } from '../src/vision/autorizacao.js';
import { cleanChapter, cleanUnit } from '../src/vision/clean.js';
import { reciboParaTeste } from '../src/vision/autorizacao.js';

const W = 400, H = 300;
const paint = (rgb, x, y, w, h, c) => { for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) rgb.set(c, (j * W + i) * 3); };
const glyphs = (rgb, x, y, w, h, c) => { for (let i = 0; i < w; i += 8) paint(rgb, x + i, y, 4, h, c); }; // "letras": barras finas
const page = (bg) => { const rgb = new Uint8Array(W * H * 3); for (let i = 0; i < W * H; i++) rgb.set(bg, i * 3); return rgb; };
const alpha = (patch, x, y) => patch[(y * W + x) * 4 + 3];
const count = (patch) => { let n = 0; for (let i = 3; i < patch.length; i += 4) if (patch[i]) n++; return n; };

const LIXO = 'DOO HZ SEs CAL Sores Ba TA A A pe Ze Leaves en: VC'; // leitura real de um print do projeto: Tesseract 26%, revisar

// Etapa 5: recusar a limpeza NÃO tira a tradução da imagem: o original fica (nenhum pixel pintado, verificado abaixo) e a tradução é desenhada por cima.
const sobreposta = (r, mensagem) => {
  assert.equal(r.mode, 'texto');
  assert.equal(r.sobreposto, true);
  assert.equal(r.limpeza.feita, false);
  assert.equal(r.exibicao.visivel, true);
  assert.equal(r.exibicao.forma, 'sobreposta');
  assert.ok(r.box[2] > 0 && r.box[3] > 0);
  if (mensagem) assert.match(r.limpeza.mensagem, mensagem);
};

test('textoAutorizado: leitura de lixo com confiança baixa é recusada; o léxico sozinho não basta (75% do lixo conta como palavra)', () => {
  assert.deepEqual(textoAutorizado({ text: LIXO, status: 'revisar', confidence: 26 }), { ok: false, motivo: 'texto-ilegivel' }); // 9/12 = 75% < 80%
  assert.equal(textoAutorizado({ text: LIXO, status: 'revisar', confidence: 70 }).ok, false, 'confiança alta com lixo também não passa');
  assert.deepEqual(textoAutorizado({ text: 'I CANT BELIEVE YOU DID THAT', status: 'revisar', confidence: 40 }), { ok: false, motivo: 'confianca-baixa' });
  assert.deepEqual(textoAutorizado({ text: '', status: 'vazio', confidence: 0 }), { ok: false, motivo: 'sem-texto' });
  assert.deepEqual(textoAutorizado(undefined), { ok: false, motivo: 'sem-leitura' });
});

test('textoAutorizado: fala lida com segurança, ou corrigida/editada à mão, continua autorizada', () => {
  assert.equal(textoAutorizado({ text: "I CAN'T BELIEVE YOU DID THAT!", status: 'ok', confidence: 96 }).ok, true);
  assert.equal(textoAutorizado({ text: "I CAN'T BELIEVE YOU DID THAT!", status: 'revisar', confidence: 55 }).ok, true);
  assert.equal(textoAutorizado({ text: 'NO!', status: 'ok', confidence: 90 }).ok, true, 'fala curta lida com segurança (status ok)');
  assert.equal(textoAutorizado({ text: 'BN', status: 'revisar', confidence: 80 }).ok, false, 'leitura curta e duvidosa é o perfil do ruído ("ye", "BN")');
  assert.equal(textoAutorizado({ text: LIXO, status: 'editado', confidence: 0 }).ok, true, 'correção do OCR feita pela pessoa');
  assert.equal(textoAutorizado({ text: LIXO, status: 'revisar', confidence: 26 }, { editada: true }).ok, true, 'tradução editada pela pessoa');
});

test('textoAutorizado: japonês/coreano seguem o mesmo critério do OCR (escrita certa e confiança 60+)', () => {
  assert.equal(textoAutorizado({ text: '日本語のテキスト', status: 'ok', confidence: 90 }, { lang: 'ja' }).ok, true);
  assert.equal(textoAutorizado({ text: '日本語のテキスト', status: 'revisar', confidence: 65 }, { lang: 'ja' }).ok, true);
  assert.equal(textoAutorizado({ text: '日本語のテキスト', status: 'revisar', confidence: 40 }, { lang: 'ja' }).motivo, 'confianca-baixa');
  assert.equal(textoAutorizado({ text: 'DOO HZ SEs', status: 'revisar', confidence: 90 }, { lang: 'ja' }).motivo, 'texto-ilegivel');
});

test('caixaNoBalao: a caixa inteira tem de estar no balão (+5 px), dentro da imagem e sem ser enorme', () => {
  const b = { polygon: [[100, 100], [300, 100], [300, 200], [100, 200]] };
  const dim = { W: 400, H: 300 };
  assert.equal(caixaNoBalao(b, [120, 120, 100, 40], dim), true);
  assert.equal(caixaNoBalao(b, [96, 120, 100, 40], dim), true, 'até 5 px para fora do contorno vale');
  assert.equal(caixaNoBalao(b, [90, 120, 100, 40], dim), false, '10 px para fora não vale');
  assert.equal(caixaNoBalao(b, [120, 120, 100, 200], dim), false, 'um canto longe do balão não vale, mesmo com o centro dentro');
  assert.equal(caixaNoBalao(b, [380, 120, 100, 40], dim), false, 'fora da imagem');
  assert.equal(caixaNoBalao({ polygon: [[0, 0], [400, 0], [400, 300], [0, 300]] }, [0, 0, 400, 300], dim), false, 'caixa enorme não é fala');
  assert.equal(caixaNoBalao({}, [1, 1, 10, 10], dim), false);
});

test('cleanUnit: não pinta mais que 2× a caixa do texto (letra solta ligada a arte de hachura não é engolida)', () => {
  const rgb = page([255, 255, 255]);
  const polygon = [[40, 30], [360, 30], [360, 270], [40, 270]];
  glyphs(rgb, 60, 140, 40, 10, [0, 0, 0]);                       // texto pequeno: caixa 40×10
  for (let x = 110; x < 330; x += 8) paint(rgb, x, 120, 3, 50, [0, 0, 0]); // hachura (arte) a 10 px do texto, em cadeia
  const patch = new Uint8Array(W * H * 4);
  const c = cleanUnit({ rgb, W, H, polygon, bbox: [60, 140, 40, 10], patch , autorizacao: reciboParaTeste() });
  assert.equal(c.empty, true);
  assert.equal(c.duvida, true);
  assert.equal(c.motivo, 'apagado-maior-que-o-texto');
  assert.equal(count(patch), 0, 'recusada por dúvida: nenhum pixel foi pintado');
});

async function capitulo(rgb, balloons, units, translations) {
  const dir = await mkdtemp(path.join(tmpdir(), 'aut-'));
  await sharp(Buffer.from(rgb), { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(dir, '001.png'));
  const results = { pages: [{ number: 1, file: '001.png', base: '001', width: W, height: H, original: '001.png', balloons, texts: [] }] };
  const files = { r: path.join(dir, 'results.json'), o: path.join(dir, 'ocr.json'), t: path.join(dir, 'traducao.json') };
  await writeFile(files.r, JSON.stringify(results));
  await writeFile(files.o, JSON.stringify({ pages: [{ units }] }));
  await writeFile(files.t, JSON.stringify({ units: translations }));
  const outDir = path.join(dir, 'etapa6');
  const doc = await cleanChapter({ validador: null, results3: files.r, ocrFile: files.o, translationFile: files.t, outDir, log() {} });
  return { doc, outDir, by: Object.fromEntries(doc.pages[0].units.map((u) => [u.id, u])) };
}

test('cleanChapter (Etapa 2): leitura suja com status ok fica intacta e vai para revisão com o detalhe; a leitura limpa do outro balão continua sendo limpa', async () => {
  const rgb = page([120, 140, 170]);
  paint(rgb, 20, 20, 170, 120, [255, 255, 255]); glyphs(rgb, 40, 60, 120, 12, [10, 10, 10]); glyphs(rgb, 50, 85, 100, 12, [10, 10, 10]);
  paint(rgb, 220, 160, 170, 120, [255, 255, 255]); glyphs(rgb, 240, 200, 120, 12, [10, 10, 10]); glyphs(rgb, 250, 225, 100, 12, [10, 10, 10]);
  const b1 = { id: 1, kind: 'balloon', polygon: [[20, 20], [190, 20], [190, 140], [20, 140]], bbox: [20, 20, 170, 120] };
  const b2 = { id: 2, kind: 'balloon', polygon: [[220, 160], [390, 160], [390, 280], [220, 280]], bbox: [220, 160, 170, 120] };
  const u = (id, balloonId, bbox, text) => ({ id, kind: 'balloon', balloonId, bbox, text, status: 'ok', confidence: 96 });
  const tr = (id) => ({ id, file: '001.png', source: 'X', translation: 'TEXTO TRADUZIDO', status: 'ok' });
  const { by } = await capitulo(rgb, [b1, b2], [u('u1', 1, [40, 55, 120, 37], 'OUCH!! YOU SHE/ COWARD'), u('u2', 2, [240, 200, 120, 37], "I CAN'T BELIEVE YOU DID THAT!")], [tr('u1'), tr('u2')]);
  sobreposta(by.u1, /lixo/);
  assert.equal(by.u1.reason, 'duvida');
  assert.equal(by.u1.motivo, 'leitura-suja');
  assert.equal(by.u1.flag, 'revisar', 'o OCR deu "ok", mas a leitura é suspeita: vai para revisão');
  assert.match(by.u1.detalhe, /\//);
  assert.equal(by.u2.mode, 'balao', 'a leitura limpa do outro balão continua sendo apagada');
});

test('cleanChapter: falso balão com leitura de lixo (u1) fica intacto; balão verdadeiro na mesma página (u2) continua sendo limpo', async () => {
  const rgb = page([120, 140, 170]);                                      // arte
  paint(rgb, 20, 20, 180, 120, [250, 250, 250]);                          // região clara de arte (parede) que a detecção tomou por balão
  paint(rgb, 90, 100, 30, 3, [210, 30, 30]); paint(rgb, 100, 90, 3, 25, [210, 30, 30]); // traços vermelhos de arte
  paint(rgb, 220, 160, 170, 120, [255, 255, 255]);                        // balão verdadeiro (branco)
  glyphs(rgb, 240, 200, 120, 12, [10, 10, 10]); glyphs(rgb, 250, 225, 100, 12, [10, 10, 10]);
  const falso = { id: 1, kind: 'balloon', polygon: [[20, 20], [200, 20], [200, 140], [20, 140]], bbox: [20, 20, 180, 120] };
  const certo = { id: 2, kind: 'balloon', polygon: [[220, 160], [390, 160], [390, 280], [220, 280]], bbox: [220, 160, 170, 120] };
  const u = (id, balloonId, bbox, text, status, confidence) => ({ id, kind: 'balloon', balloonId, bbox, text, status, confidence });
  const tr = (id, bbox) => ({ id, file: '001.png', source: 'X', translation: 'TEXTO TRADUZIDO', status: 'ok', bbox });
  const { doc, outDir, by } = await capitulo(rgb, [falso, certo],
    [u('u1', 1, [90, 90, 40, 25], LIXO, 'revisar', 26), u('u2', 2, [240, 200, 120, 37], "I CAN'T BELIEVE YOU DID THAT!", 'ok', 96)],
    [tr('u1'), tr('u2')]);
  sobreposta(by.u1, /não parece palavras/);
  assert.equal(by.u1.reason, 'duvida');
  assert.equal(by.u1.motivo, 'texto-ilegivel');
  assert.equal(by.u1.flag, 'revisar');
  assert.equal(by.u2.mode, 'balao');
  assert.equal(doc.stats.duvida, 1);
  const png = await sharp(path.join(outDir, 'limpeza', '001.png')).raw().toBuffer();
  const a = (x, y) => png[(y * W + x) * 4 + 3];
  assert.equal(a(95, 91), 0, 'traço vermelho da arte (u1) fica intacto');
  assert.equal(a(60, 60), 0, 'a região clara de arte fica intacta');
  assert.equal(a(250, 205), 255, 'a letra do balão verdadeiro foi apagada');
});

test('cleanChapter: balão sem tinta achada + leitura de lixo não cai na limpeza "à força" (nada é pintado, nem o arquivo de limpeza é criado)', async () => {
  const rgb = page([200, 120, 100]);
  paint(rgb, 20, 20, 150, 100, [255, 255, 255]); // "balão" liso, sem letra nenhuma
  const balao = { id: 1, kind: 'balloon', polygon: [[20, 20], [170, 20], [170, 120], [20, 120]], bbox: [20, 20, 150, 100] };
  const { by, outDir } = await capitulo(rgb, [balao], [{ id: 'u1', kind: 'balloon', balloonId: 1, bbox: [40, 40, 100, 30], text: LIXO, status: 'revisar', confidence: 26 }], [{ id: 'u1', file: '001.png', source: 'X', translation: 'T', status: 'ok' }]);
  sobreposta(by.u1);
  assert.equal(by.u1.reason, 'duvida');
  await assert.rejects(stat(path.join(outDir, 'limpeza', '001.png')), 'sem pixel pintado não há PNG de limpeza');
});

test('cleanChapter: limpeza "à força" só vale com a caixa INTEIRA dentro do balão', async () => {
  const rgb = page([255, 255, 255]);
  paint(rgb, 150, 140, 100, 12, [10, 10, 10]);
  const balao = { id: 1, kind: 'balloon', polygon: [[20, 200], [140, 200], [140, 280], [20, 280]], bbox: [20, 200, 120, 80] };
  // o centro da caixa está dentro do balão, mas a caixa se estende muito para fora dele
  const { by } = await capitulo(rgb, [balao], [{ id: 'u1', kind: 'balloon', balloonId: 1, bbox: [30, 230, 330, 60], text: "I CAN'T BELIEVE YOU DID THAT!", status: 'ok', confidence: 90 }], [{ id: 'u1', file: '001.png', source: 'X', translation: 'T', status: 'ok' }]);
  sobreposta(by.u1, /caixa do texto não está inteira dentro do balão/);
  assert.equal(by.u1.motivo, 'caixa-fora-do-balao');
});

// ---- Autorização central: evidência de balão independente do OCR -----------------------------------------------------------------------
import { autorizarLimpeza, exigirAutorizacao, modoDeAutorizacao, recortarPoligono } from '../src/vision/autorizacao.js';
import { cleanForce, cleanFree } from '../src/vision/clean-free.js';
import { balaoDoTexto, menorBalaoQueContem } from '../src/vision/regiao.js';
import { validarBaloes } from '../src/vision/validar-baloes.js';
import { readFile } from 'node:fs/promises';

test('limpeza sem recibo de autorização não roda: cleanUnit, cleanForce e cleanFree recusam', () => {
  const rgb = page([255, 255, 255]), patch = new Uint8Array(W * H * 4);
  assert.throws(() => cleanUnit({ rgb, W, H, polygon: [[0, 0], [W, 0], [W, H], [0, H]], bbox: [10, 10, 50, 20], patch }), /autorização/);
  assert.throws(() => cleanForce({ rgb, W, H, bbox: [10, 10, 50, 20], patch }), /autorização/);
  assert.throws(() => cleanFree({ rgb, W, H, bbox: [10, 10, 50, 20], patch }), /autorização/);
  assert.throws(() => exigirAutorizacao({ ok: true }), /autorização/, 'um objeto qualquer com ok:true não vale como recibo');
});

const balao = (id, poly, kind = 'balloon') => ({ id, kind, polygon: poly, bbox: [Math.min(...poly.map((p) => p[0])), Math.min(...poly.map((p) => p[1])), Math.max(...poly.map((p) => p[0])) - Math.min(...poly.map((p) => p[0])), Math.max(...poly.map((p) => p[1])) - Math.min(...poly.map((p) => p[1]))] });
const retangulo = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const fala = { kind: 'balloon', balloonId: 1, text: "I CAN'T BELIEVE YOU DID THAT!", status: 'ok', confidence: 96, textIds: [7] };

test('modo "modelo": texto legível NÃO basta; o balão tem de estar validado pelo modelo', () => {
  const b = balao(1, retangulo(100, 100, 200, 120));
  const sem = validarBaloes([b], []);
  const r = autorizarLimpeza({ unidade: fala, traducao: {}, balao: b, validacao: sem, modo: 'modelo' });
  assert.deepEqual([r.ok, r.motivo, r.detalhe], [false, 'balao-nao-validado', 'sem-caixa-do-modelo']);
  const com = validarBaloes([b], [{ classe: 'bubble', score: 0.9, bbox: [98, 98, 206, 126] }]);
  const ok = autorizarLimpeza({ unidade: fala, traducao: {}, balao: b, validacao: com, modo: 'modelo' });
  assert.equal(ok.ok, true); assert.equal(ok.nivel, 'forte'); assert.deepEqual(ok.evidencias, ['texto-legivel', 'modelo:bubble']);
  assert.throws(() => exigirAutorizacao(r), /autorização/, 'recusa não é recibo');
  exigirAutorizacao(ok);
});

test('modo "modelo": a região autorizada é o polígono recortado pela caixa do modelo (+6 px); nada fora dela', () => {
  const b = balao(1, retangulo(100, 100, 400, 120)); // polígono vazou para a direita (fundo branco vizinho)
  const v2 = validarBaloes([b], [{ classe: 'bubble', score: 0.9, bbox: [100, 100, 220, 120] }]); // IoU 0,55: o modelo concorda, mas o polígono é bem maior que o balão dele
  assert.equal(v2.get(1).validado, true);
  const r = autorizarLimpeza({ unidade: fala, traducao: {}, balao: b, validacao: v2, modo: 'modelo' });
  assert.equal(r.ok, true);
  assert.ok(Math.max(...r.regiao.polygon.map((p) => p[0])) <= 100 + 220 + 6, 'nenhum vértice passa da caixa do modelo + 6 px (o polígono ia até 500)');
  assert.deepEqual(recortarPoligono(retangulo(0, 0, 100, 100), [50, 50, 100, 100]).sort().flat().sort((a, c) => a - c), [50, 50, 50, 50, 100, 100, 100, 100]);
});

test('modo "detector-texto" (sem modelo): exige o texto confirmado pelo detector de texto da Etapa 8; modo "ocr-apenas" é o mais fraco', () => {
  const b = balao(1, retangulo(100, 100, 200, 120));
  const sem = autorizarLimpeza({ unidade: fala, traducao: {}, balao: b, modo: 'detector-texto', textosDaPagina: [{ id: 7, detector: null }] });
  assert.deepEqual([sem.ok, sem.motivo], [false, 'sem-confirmacao-do-detector-de-texto']);
  const com = autorizarLimpeza({ unidade: fala, traducao: {}, balao: b, modo: 'detector-texto', textosDaPagina: [{ id: 7, detector: 'det' }] });
  assert.deepEqual([com.ok, com.nivel], [true, 'media']);
  assert.deepEqual(autorizarLimpeza({ unidade: fala, traducao: {}, balao: b, modo: 'ocr-apenas' }).nivel, 'fraca');
  assert.equal(modoDeAutorizacao({ modelo: true, detectorDeTexto: true }), 'modelo');
  assert.equal(modoDeAutorizacao({ detectorDeTexto: true }), 'detector-texto');
  assert.equal(modoDeAutorizacao({}), 'ocr-apenas');
});

test('associação: texto dentro de dois polígonos (um dentro do outro) pertence ao MENOR; a margem só vale fora de qualquer polígono', () => {
  const grande = balao(1, retangulo(0, 0, 500, 500)), pequeno = balao(2, retangulo(100, 100, 150, 100));
  assert.equal(balaoDoTexto([grande, pequeno], [120, 120, 80, 40]).id, 2);
  assert.equal(balaoDoTexto([pequeno, grande], [120, 120, 80, 40]).id, 2, 'a ordem da lista não importa');
  assert.equal(menorBalaoQueContem([grande, pequeno], [150, 150]).id, 2);
  assert.equal(menorBalaoQueContem([grande, pequeno], [400, 400]).id, 1);
  assert.equal(balaoDoTexto([pequeno], [252, 130, 6, 10]).id, 2, 'centro a 5 px do contorno ainda vale');
  assert.equal(balaoDoTexto([pequeno], [262, 130, 6, 10]), null, 'a 8+ px não vale');
});

test('cleanChapter com modelo: título legível sobre região clara (falso balão) fica intacto; balão que o modelo confirma é limpo e registra a autorização', async () => {
  const rgb = page([120, 140, 170]);
  paint(rgb, 20, 20, 180, 100, [250, 250, 250]); glyphs(rgb, 40, 60, 120, 14, [10, 10, 10]);   // região clara com letras legíveis (título), NÃO é balão
  paint(rgb, 220, 160, 170, 120, [255, 255, 255]); glyphs(rgb, 240, 200, 120, 12, [10, 10, 10]); glyphs(rgb, 250, 225, 100, 12, [10, 10, 10]); // balão de verdade
  const falso = { id: 1, kind: 'balloon', polygon: retangulo(20, 20, 180, 100), bbox: [20, 20, 180, 100] };
  const certo = { id: 2, kind: 'balloon', polygon: retangulo(220, 160, 170, 120), bbox: [220, 160, 170, 120] };
  const u = (id, balloonId, bbox) => ({ id, kind: 'balloon', balloonId, bbox, text: "I CAN'T BELIEVE YOU DID THAT!", status: 'ok', confidence: 96 });
  const tr = (id) => ({ id, file: '001.png', source: 'X', translation: 'TEXTO TRADUZIDO', status: 'ok' });
  const validador = { id: 'falso', nome: 'detector falso', sha256: null, async detectar() { return { deteccoes: [{ classe: 'bubble', score: 0.93, bbox: [218, 158, 176, 126] }], janelas: 1, ms: 1 }; }, async close() {} };
  const dir = await mkdtemp(path.join(tmpdir(), 'aut-m-'));
  await sharp(Buffer.from(rgb), { raw: { width: W, height: H, channels: 3 } }).png().toFile(path.join(dir, '001.png'));
  const files = { r: path.join(dir, 'results.json'), o: path.join(dir, 'ocr.json'), t: path.join(dir, 'traducao.json') };
  await writeFile(files.r, JSON.stringify({ pages: [{ number: 1, file: '001.png', base: '001', width: W, height: H, original: '001.png', balloons: [falso, certo], texts: [] }] }));
  await writeFile(files.o, JSON.stringify({ pages: [{ units: [u('u1', 1, [40, 60, 120, 14]), u('u2', 2, [240, 200, 120, 37])] }] }));
  await writeFile(files.t, JSON.stringify({ units: [tr('u1'), tr('u2')] }));
  const outDir = path.join(dir, 'etapa6');
  const doc = await cleanChapter({ validador, results3: files.r, ocrFile: files.o, translationFile: files.t, outDir, log() {} });
  const by = Object.fromEntries(doc.pages[0].units.map((x) => [x.id, x]));
  assert.equal(doc.modo, 'modelo');
  sobreposta(by.u1, /não foi confirmado pelo detector de balões/);
  assert.deepEqual([by.u1.reason, by.u1.motivo], ['duvida', 'balao-nao-validado']);
  assert.equal(by.u2.mode, 'balao');
  assert.deepEqual([by.u2.autorizacao.modo, by.u2.autorizacao.nivel], ['modelo', 'forte']);
  assert.equal(doc.stats.recusadas['balao-nao-validado'], 1);
  const png = await sharp(path.join(outDir, 'limpeza', '001.png')).raw().toBuffer();
  const a = (x, y) => png[(y * W + x) * 4 + 3];
  assert.equal(a(45, 65), 0, 'as letras do título (falso balão) ficam intactas');
  assert.equal(a(250, 205), 255, 'a letra do balão confirmado foi apagada');
  const val = JSON.parse(await readFile(path.join(outDir, 'validacao.json'), 'utf8'));
  assert.deepEqual(val.pages[0].baloes.map((b) => [b.id, b.validado]), [[1, false], [2, true]]);
});

// ---- texto do modelo (sem polígono de balão): a limpeza mais estreita, só sobre fundo liso ----
import { autorizarLimpezaTextoModelo } from '../src/vision/autorizacao.js';

const modeloOk = (extra = {}) => ({ kind: 'model_text', balloonId: null, bbox: [100, 100, 120, 40], text: 'HELLO THERE FRIEND', status: 'ok', confidence: 90, balaoModelo: { id: 1, score: 0.95, bbox: [60, 60, 200, 120] }, ...extra });
test('autorizarLimpezaTextoModelo: só com bubble do modelo confirmado contendo a caixa, modo modelo, fora da emenda e sem costura', () => {
  const ok = (u, extra = {}) => autorizarLimpezaTextoModelo({ unidade: u, traducao: {}, modo: 'modelo', W: 400, H: 300, ...extra });
  assert.equal(ok(modeloOk()).ok, true);
  assert.equal(ok(modeloOk({ balaoModelo: { id: 1, score: 0.6, bbox: [60, 60, 200, 120] } })).ok, false, 'bubble fraco');
  assert.equal(ok(modeloOk({ balaoModelo: undefined })).ok, false, 'sem bubble');
  assert.equal(ok(modeloOk({ bbox: [200, 100, 120, 40] })).ok, false, 'caixa passa do bubble');
  assert.equal(ok(modeloOk({ bbox: [100, 0, 120, 40], balaoModelo: { id: 1, score: 0.95, bbox: [60, 0, 200, 120] } })).ok, false, 'colada no topo');
  assert.equal(ok(modeloOk({ joinedWith: { page: 2 } })).ok, false, 'costurada');
  assert.equal(ok(modeloOk({ kind: 'balloon', balloonId: 3 })).ok, false);
  assert.equal(ok(modeloOk(), { modo: 'ocr-apenas' }).ok, false);
  assert.equal(ok(modeloOk({ text: 'XQZ VBN KLP', confidence: 20, status: 'revisar' })).ok, false, 'texto ilegível');
});

test('cleanForce soPlano: fundo liso é limpo; degradê e brilho em volta da letra são recusados e nada é pintado', () => {
  const W = 300, H = 160, box = [90, 60, 120, 40];
  const cena = (fundo, brilho = false) => {
    const rgb = new Uint8Array(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgb.set(fundo(x, y), (y * W + x) * 3);
    for (const [lx, ly] of [[100, 70], [130, 70], [160, 70], [100, 85], [130, 85]]) for (let y = ly; y < ly + 10; y++) for (let x = lx; x < lx + 24; x++) rgb.set([0, 0, 0], (y * W + x) * 3);
    if (brilho) for (let y = 60; y < 100; y++) for (let x = 90; x < 210; x++) { const i = (y * W + x) * 3; if (rgb[i] === 255) rgb.set([150, 150, 150], i); } // halo em volta das letras
    return rgb;
  };
  const rodar = (rgb) => { const patch = new Uint8Array(W * H * 4); const r = cleanForce({ rgb, W, H, bbox: box, patch, autorizacao: reciboParaTeste(), soPlano: true }); return { r, patch }; };
  const liso = rodar(cena(() => [255, 255, 255]));
  assert.ok(!liso.r.empty); assert.equal(liso.r.bg, '#ffffff'); assert.ok(liso.patch.some((v, i) => i % 4 === 3 && v));
  const degrade = rodar(cena((x) => [Math.min(255, 60 + x * 0.9), 200 + x * 0.1, 220]));
  assert.equal(degrade.r.reason, 'fundo-nao-liso'); assert.ok(degrade.patch.every((v) => v === 0));
  const halo = rodar(cena(() => [255, 255, 255], true));
  assert.equal(halo.r.empty, true); assert.ok(halo.patch.every((v) => v === 0));
});
