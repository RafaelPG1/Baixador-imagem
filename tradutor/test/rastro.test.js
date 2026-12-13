// Rastro persistente: cada texto com o seu destino e o motivo de cada descarte. Entradas montadas à mão (as etapas reais já são cobertas pelo
// teste do capítulo publicado em processar-capitulo.test.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gerarRastro, montarRastro } from '../src/vision/rastro.js';
import { toResult } from '../src/ocr/manga.js';
import { resultadoCjk } from '../src/ocr/cjk.js';
import { mergeDetections } from '../src/vision/textmerge.js';

const poly = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const results = { detector: 'PP-OCRv4', baloes: { id: 'rtdetr', nome: 'RT-DETR' }, pages: [{
  number: 1, file: '001.png', width: 800, height: 1000,
  balloons: [{ id: 1, kind: 'balloon', certainty: 'alta', bbox: [10, 10, 100, 50], polygon: poly(10, 10, 100, 50), textIds: [1] }, { id: 2, kind: 'balloon', certainty: 'média', bbox: [10, 100, 100, 50], polygon: poly(10, 100, 100, 50), textIds: [2] },
    { id: 3, kind: 'balloon', certainty: 'média', bbox: [10, 200, 100, 50], polygon: poly(10, 200, 100, 50), textIds: [3] }, { id: 4, kind: 'balloon', certainty: 'baixa', bbox: [10, 300, 100, 50], polygon: poly(10, 300, 100, 50), textIds: [4] },
    { id: 5, kind: 'balloon', certainty: 'baixa', bbox: [10, 400, 100, 50], polygon: poly(10, 400, 100, 50), textIds: [] }],
  texts: [{ id: 1, kind: 'balloon_text', balloonId: 1 }, { id: 2, kind: 'balloon_text', balloonId: 2, detector: 'det' }, { id: 3, kind: 'balloon_text', balloonId: 3 }, { id: 4, kind: 'balloon_text', balloonId: 4 }, { id: 5, kind: 'model_text', detector: 'modelo' }],
  descartes: { baloes: [{ motivo: 'solidez-baixa', bbox: [300, 300, 90, 90] }, { motivo: 'pouca-tinta', bbox: [500, 300, 90, 90] }], abaixoDaAreaMinima: 7, acimaDaAreaMaxima: 0 },
  detection: { descartes: [{ motivo: 'fora-de-balao', bbox: [600, 600, 50, 20], score: 0.9 }] },
  modelo: { id: 'rtdetr', janelas: 1, ms: 5, deteccoes: [], descartes: [] },
}] };
const unit = (id, balloonId, o) => ({ id, page: 1, file: '001.png', kind: 'balloon', balloonId, textIds: [balloonId], bbox: [10, balloonId * 100, 100, 50], source: 'etapa3', engine: 'Tesseract', confidence: 90, text: 'X', status: 'ok', doubtful: [], ...o });
const ocr = { pages: [{ units: [
  unit('p001-b1', 1, { text: 'HELLO THERE' }),
  unit('p001-b2', 2, { text: '', status: 'vazio', bruto: 'KYAAH', motivoVazio: 'sem-palavra-valida' }),
  unit('p001-b3', 3, { text: '123', status: 'ok' }),
  unit('p001-b4', 4, { text: 'GOODBYE' }),
  unit('p001-t5', null, { kind: 'model_text', text: 'WAIT' }),
] }], descartes: [{ pagina: 1, arquivo: '001.png', textoId: 9, tipo: 'free_text', bbox: [1, 1, 5, 5], motivo: 'texto-solto-fora-de-balao' }] };
const translation = { units: [
  { id: 'p001-b1', status: 'ok', translation: 'OLÁ' },
  { id: 'p001-b3', status: 'copiado', translation: '123' },
  { id: 'p001-b4', status: 'erro', error: 'o modelo não respondeu', translation: null },
  { id: 'p001-t5', status: 'revisar', mode: 'individual', translation: 'ESPERE' },
] };
const render = { modo: 'modelo', pages: [{ file: '001.png', units: [{ id: 'p001-b1', mode: 'balao', autorizacao: { modo: 'modelo', nivel: 'forte' } }, { id: 'p001-t5', mode: 'tooltip', reason: 'fora-de-balao' }] }] };
const validacao = { pages: [{ file: '001.png', baloes: [{ id: 1, validado: true, via: 'bubble', iou: 0.9 }, { id: 2, validado: false, motivo: 'sem-caixa-do-modelo' }], modeloSemPoligono: [{ classe: 'bubble', score: 0.9, bbox: [700, 700, 80, 80] }] }] };
const leitor = { warnings: ['aviso do leitor'], pages: [{ units: [{ id: 'p001-b1' }, { id: 'p001-b3' }, { id: 'p001-t5' }] }] }; // p001-b4 (erro) não está

test('montarRastro: cada fala recebe o destino certo e os 6 casos são contados com motivo', () => {
  const r = montarRastro({ idioma: 'en', motor: 'local', pipeline: 7, results, ocr, translation, render, validacao, leitor, registro: ['linha 1'] });
  const f = Object.fromEntries(r.paginas[0].falas.map((x) => [x.id, x]));
  assert.deepEqual([f['p001-b1'].destino, f['p001-b1'].caso], ['traduzida', null]);
  assert.deepEqual([f['p001-b2'].destino, f['p001-b2'].caso, f['p001-b2'].motivo], ['perdida-ocr-nao-reconheceu', 3, 'sem-palavra-valida']);
  assert.equal(f['p001-b2'].ocr.bruto, 'KYAAH', 'o que o Tesseract leu fica registrado mesmo com a leitura recusada');
  assert.deepEqual([f['p001-b3'].destino, f['p001-b3'].caso], ['copiada-sem-letras', 4]);
  assert.deepEqual([f['p001-b4'].destino, f['p001-b4'].caso, f['p001-b4'].motivo], ['sem-traducao-valida', 5, 'o modelo não respondeu']);
  assert.equal(f['p001-t5'].origem, 'etapa3'); assert.deepEqual(f['p001-t5'].limpeza, { modo: 'tooltip', categoria: 'fora-de-balao' }); assert.deepEqual(f['p001-t5'].exibicao, { forma: 'nenhuma' });
  assert.deepEqual(r.casos[1].candidatosRejeitadosNaDeteccao, { 'solidez-baixa': 1, 'pouca-tinta': 1 });
  assert.equal(r.casos[1].modeloSemPoligono, 1);
  assert.equal(r.casos[2].baloesSemTexto, 1); assert.deepEqual(r.paginas[0].baloesSemTexto, [5]);
  assert.deepEqual(r.casos[3].porMotivo, { 'sem-palavra-valida': 1 });
  assert.deepEqual(r.casos[4].porMotivo, { 'sem-letras-no-idioma': 1, 'texto-solto-fora-de-balao': 1 });
  assert.deepEqual(r.casos[5].porMotivo, { 'o modelo não respondeu': 1 });
  assert.equal(r.resumo.falasLidas, 5); assert.equal(r.resumo.baloesCandidatos, 5); assert.equal(r.resumo.baloesValidados, 1);
  assert.deepEqual(r.resumo.ocr, { ok: 4, vazio: 1 }); assert.equal(r.resumo.textosDoModelo, 1); assert.equal(r.resumo.textosDoDetectorDeTexto, 1);
  assert.deepEqual(r.paginas[0].descartes.detectorDeTexto.map((d) => d.motivo), ['fora-de-balao']);
  assert.equal(r.paginas[0].descartes.deteccaoClassica.abaixoDaAreaMinima, 7);
  assert.deepEqual(r.resumo.avisos, ['aviso do leitor']); assert.deepEqual(r.registro, ['linha 1']);
  assert.equal(r.detectores.modoDaLimpeza, 'modelo');
});

test('caso 6: fala traduzida que não chegou ao leitor.json é apontada; sem leitor não se afirma nada', () => {
  const t2 = { units: [{ id: 'p001-b1', status: 'ok', translation: 'OLÁ' }] };
  const o2 = { pages: [{ units: [unit('p001-b1', 1, {})] }] };
  const sem = montarRastro({ results, ocr: o2, translation: t2, leitor: { pages: [{ units: [] }] } });
  assert.deepEqual([sem.paginas[0].falas[0].destino, sem.casos[6].ids], ['traduzida-fora-do-leitor', ['p001-b1']]);
  const nada = montarRastro({ results, ocr: o2, translation: t2, leitor: null });
  assert.equal(nada.paginas[0].falas[0].destino, 'traduzida'); assert.deepEqual(nada.casos[6].ids, []);
});

test('montarRastro e gerarRastro aguentam etapas que não rodaram, arquivos vazios ou corrompidos, sem derrubar o capítulo', async () => {
  assert.doesNotThrow(() => montarRastro({}));
  assert.doesNotThrow(() => montarRastro({ results: {}, ocr: {}, translation: {}, render: {}, validacao: {}, leitor: {} }));
  const dir = await mkdtemp(path.join(tmpdir(), 'rastro-'));
  await writeFile(path.join(dir, 'a.json'), '{'); // corrompido
  await writeFile(path.join(dir, 'b.json'), '{}');
  const linhas = [];
  const doc = await gerarRastro({ results: path.join(dir, 'a.json'), ocrFile: path.join(dir, 'b.json'), translationFile: path.join(dir, 'nao-existe.json'), outDir: path.join(dir, 'rastro'), registro: ['x'], log: (m) => linhas.push(m) });
  assert.equal(doc.formato, 1);
  const lido = JSON.parse(await readFile(path.join(dir, 'rastro', 'rastro.json'), 'utf8'));
  assert.equal(lido.formato, 1); assert.deepEqual(lido.registro, ['x']);
});

test('o registro do log guarda só as últimas linhas', () => {
  const r = montarRastro({ registro: Array.from({ length: 1000 }, (_, i) => `l${i}`) });
  assert.equal(r.registro.length, 400); assert.equal(r.registro.at(-1), 'l999');
});

// ---- Descartes registrados nas etapas de origem -------------------------------------------------------------------------------------------
test('OCR em inglês: região recusada guarda o texto lido e o motivo; leitura aceita guarda o bruto', () => {
  const r = toResult([{ text: 'ZXQ', conf: 90 }, { text: 'WKRP', conf: 90 }]);
  assert.deepEqual([r.status, r.text, r.raw, r.motivoVazio], ['vazio', '', 'ZXQ WKRP', 'sem-palavra-valida']);
  assert.deepEqual(toResult([]).motivoVazio, 'nada-lido');
  assert.equal(toResult([{ text: 'HELLO', conf: 95 }, { text: 'THERE', conf: 95 }]).raw, 'HELLO THERE');
});

test('OCR de espanhol/japonês/coreano: região recusada também guarda texto bruto e motivo', () => {
  assert.equal(resultadoCjk([{ text: 'a', conf: 30 }], 'es').motivoVazio, 'letra-unica-sem-confianca');
  assert.equal(resultadoCjk([{ text: '|', conf: 30 }], 'es').motivoVazio, 'sem-letras-do-idioma');
  assert.equal(resultadoCjk([{ text: 'HELLO', conf: 90 }], 'ko').motivoVazio, 'escrita-de-outro-idioma', 'inglês lido numa página de coreano');
  assert.equal(resultadoCjk([{ text: '¡NO ME DIGAS!', conf: 90 }], 'es').status, 'ok');
});

test('mergeDetections: cada caixa do detector de texto descartada vem com o motivo', () => {
  const page = { width: 800, height: 1000, balloons: [{ id: 1, kind: 'balloon', bbox: [100, 100, 300, 200], polygon: poly(100, 100, 300, 200) }], texts: [] };
  const { descartes, stats } = mergeDetections(page, [
    { bbox: [150, 150, 100, 40], score: 0.3 },               // confiança baixa
    { bbox: [600, 700, 200, 60], score: 0.95 },              // fora de qualquer balão
    { bbox: [650, 100, 8, 8], score: 0.95 },                 // pequena e fora de balão
  ]);
  assert.deepEqual(descartes.map((d) => d.motivo).sort(), ['caixa-pequena-fora-de-balao', 'confianca-baixa', 'fora-de-balao']);
  assert.equal(stats.discarded, 3);
});

import { resumirRastro } from '../src/vision/rastro-resumo.js';
test('resumirRastro: texto legível com os 6 casos, as falas com problema (texto lido e motivo) e os balões recusados', () => {
  const t = resumirRastro(montarRastro({ idioma: 'en', motor: 'local', pipeline: 7, results, ocr, translation, render, validacao, leitor }));
  assert.match(t, /1 balão não detectado: 1 balão/);
  assert.match(t, /3 texto localizado, OCR não reconheceu: \{"sem-palavra-valida":1\}/);
  assert.match(t, /p1 p001-b2 \[perdida-ocr-nao-reconheceu\] sem-palavra-valida · lido: "KYAAH"/);
  assert.match(t, /p1 p001-b4 \[sem-traducao-valida\] o modelo não respondeu/);
  assert.match(t, /balão 2 \(balloon\): sem-caixa-do-modelo/);
  assert.match(t, /Balões sem texto: p1: 5/);
  assert.match(resumirRastro({ erro: 'x' }), /erro ao montar: x/);
});

test('montarRastro (Etapa 5): cada etapa separada, com os nomes certos, e o resumo da exibição aponta fala traduzida que não aparece na imagem', () => {
  const render2 = { modo: 'modelo', pages: [{ file: '001.png', units: [
    { id: 'p001-b1', mode: 'balao', autorizacao: { modo: 'modelo', nivel: 'forte' }, limpeza: { feita: true }, exibicao: { visivel: true, forma: 'limpa-e-reescrita', mensagem: 'ok' } },
    { id: 'p001-b4', mode: 'texto', sobreposto: true, reason: 'duvida', motivo: 'leitura-suja', detalhe: 'símbolo "/"', limpeza: { feita: false, categoria: 'duvida', motivo: 'leitura-suja', detalhe: 'símbolo "/"', mensagem: 'Original mantido: lixo.' }, exibicao: { visivel: true, forma: 'sobreposta', mensagem: 'por cima' } },
    { id: 'p001-t5', mode: 'tooltip', reason: 'fora-de-balao', limpeza: { feita: false, categoria: 'fora-de-balao', mensagem: 'sem balão' }, exibicao: { visivel: false, forma: 'nenhuma', motivo: 'efeito-sonoro', mensagem: 'efeito' } },
  ] }] };
  const translation2 = { units: [{ id: 'p001-b1', status: 'ok', translation: 'OLÁ' }, { id: 'p001-b4', status: 'ok', translation: 'ADEUS' }, { id: 'p001-t5', status: 'revisar', mode: 'individual', translation: 'ESPERE' }] };
  const r = montarRastro({ idioma: 'en', motor: 'local', pipeline: 8, results, ocr, translation: translation2, render: render2, validacao, leitor, registro: [] });
  const f = Object.fromEntries(r.paginas[0].falas.map((x) => [x.id, x]));
  // `categoria` = onde a decisão parou, `motivo` = o código específico, `detalhe` = o que foi visto (antes `motivo` era a categoria e `detalhe` o código)
  assert.deepEqual(f['p001-b4'].limpeza, { modo: 'texto', feita: false, categoria: 'duvida', motivo: 'leitura-suja', detalhe: 'símbolo "/"', mensagem: 'Original mantido: lixo.' });
  assert.equal(f['p001-b4'].exibicao.forma, 'sobreposta');
  assert.equal(f['p001-b1'].limpeza.feita, true);
  assert.deepEqual(r.resumo.exibicao, { 'limpa-e-reescrita': 1, sobreposta: 1, nenhuma: 1 });
  assert.deepEqual(r.resumo.limpeza, { balao: 1, 'sobreposta:duvida': 1, 'tooltip:fora-de-balao': 1 });
  assert.deepEqual(r.resumo.traduzidasSemExibicao, { total: 1, porMotivo: { 'efeito-sonoro': 1 }, ids: ['p001-t5'] });
});
