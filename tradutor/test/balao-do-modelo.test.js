// Etapa 3: aproveitar as detecções do RT-DETR. As fixtures em test/fixtures/modelo-real/ são a saída REAL da Etapa 8 do capítulo de 46 páginas
// (páginas 20 a 23 e 31 a 33, com as detecções do modelo); pixels reais só da faixa do balão da p23.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { anotarBaloesDoModelo, baloesDoModelo, juntarEmendasDoModelo, separarPeloModelo } from '../src/vision/balao-do-modelo.js';
import { eEfeitoSonoro, planejarSobreposicao } from '../src/vision/sobreposicao.js';
import { buildUnits } from '../src/vision/ocr.js';
import { autorizarLimpeza } from '../src/vision/autorizacao.js';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'modelo-real');
const doc = JSON.parse(await readFile(path.join(DIR, 'paginas.json'), 'utf8'));
const pagina = (n) => structuredClone(doc.paginas.find((p) => p.number === n));
const anotada = (n) => anotarBaloesDoModelo(pagina(n));

test('baloesDoModelo: só `bubble` com score mínimo; as outras classes não viram balão', () => {
  assert.deepEqual(baloesDoModelo(pagina(23)).map((b) => [b.id, b.score.toFixed(2)]), [[1, '0.94']]);
  assert.equal(baloesDoModelo(pagina(31)).length, 2);
  assert.equal(baloesDoModelo(pagina(33)).length, 1, 'bubble 0.38 passa do corte de 0.35; text_bubble e text_free nunca');
  assert.equal(baloesDoModelo({ ...pagina(23), modelo: undefined }).length, 0, 'capítulo sem modelo: nada muda');
});

test('anotarBaloesDoModelo (p23): o balão que a detecção clássica não achou aparece sem balão clássico e NÃO vira balão limpável', () => {
  const original = pagina(23);
  const p = anotarBaloesDoModelo(original);
  assert.equal(p.baloesModelo.length, 1);
  assert.equal(p.baloesModelo[0].classico, null, 'a detecção clássica não viu este balão');
  assert.deepEqual(p.baloesModelo[0].textIds, [1]);
  assert.equal(p.texts[0].baloesModeloId, 1);
  assert.deepEqual(p.balloons, original.balloons, 'o modelo só localiza: `balloons` (o que a limpeza usa) não muda');
  assert.equal(p.balloons.length, 0);
});

test('anotarBaloesDoModelo (p31): cada texto cai no balão do modelo certo, e os dois balões que se tocam ficam distintos', () => {
  const p = anotada(31);
  const por = Object.fromEntries(p.texts.map((t) => [t.id, t.baloesModeloId]));
  assert.notEqual(por[1], por[2], 'OUCH!! ... e HOW DARE ... são balões diferentes');
  assert.equal(por[2], por[5], 'as duas linhas de HOW DARE ... KNIFE LIKE A são do mesmo balão');
});

test('separarPeloModelo (p31): os textos do balão clássico viram duas falas; só decide com o modelo; senão devolve null', () => {
  const p = anotada(31);
  const doBalao = p.texts.filter((t) => t.balloonId === 1);
  const grupos = separarPeloModelo(doBalao, p.baloesModelo);
  assert.equal(grupos.length, 2);
  assert.deepEqual(grupos.map((g) => g.map((t) => t.id).sort()), [[1], [2, 5]]);
  assert.equal(separarPeloModelo(doBalao.map((t) => ({ ...t, baloesModeloId: undefined })), p.baloesModelo), null, 'sem balão do modelo: vale a regra geométrica da Etapa 1');
  assert.equal(separarPeloModelo(doBalao.map((t) => ({ ...t, baloesModeloId: 1 })), p.baloesModelo), null, 'todos no mesmo balão do modelo: não separa');
  const aninhados = [{ id: 1, bbox: [0, 0, 400, 300], score: 0.9 }, { id: 2, bbox: [20, 20, 300, 200], score: 0.9 }];
  assert.equal(separarPeloModelo([{ bbox: [50, 50, 100, 30], baloesModeloId: 1 }, { bbox: [60, 120, 100, 30], baloesModeloId: 2 }], aninhados), null, 'um balão do modelo dentro do outro é o mesmo balão');
});

test('juntarEmendasDoModelo (p21→p22): o balão "GOOD!!" cortado pela emenda, que a detecção clássica não viu, é ligado; nada mais é', () => {
  const pages = [21, 22, 23, 31, 32].map(anotada);
  const { pages: out, juntados } = juntarEmendasDoModelo(pages);
  assert.equal(juntados, 1);
  assert.equal(out[0].texts.find((t) => t.kind === 'model_text').continues, 'next');
  const b = out[1].texts.find((t) => t.id === 1);
  assert.equal(b.continues, 'prev');
  assert.ok(out.slice(2).every((p) => p.texts.every((t) => t.continues === undefined || t.continues === 'next' || t.continues === 'prev') ), 'sanidade');
  assert.equal(pages[0].texts.every((t) => !t.continues), true, 'a entrada não é alterada');
});

test('juntarEmendasDoModelo: sem balões do modelo que se encontrem na emenda, ou com texto longe da borda, não liga', () => {
  const [a, b] = [21, 22].map(anotada);
  const longe = structuredClone(b); longe.baloesModelo[0].bbox = [700, 0, 200, 140]; // não alinha com o balão da p21
  assert.equal(juntarEmendasDoModelo([a, longe]).juntados, 0);
  const meio = structuredClone(a); meio.texts.forEach((t) => { t.bbox = [t.bbox[0], 500, t.bbox[2], t.bbox[3]]; }); // texto longe da base da página
  assert.equal(juntarEmendasDoModelo([meio, b]).juntados, 0);
  assert.equal(juntarEmendasDoModelo([pagina(21), pagina(22)]).juntados, 0, 'sem anotação do modelo não há como saber');
});

test('buildUnits (p31→p32 com o modelo): duas falas; a segunda leva a linha irmã "COWARD?!" da página de baixo e a p32 não repete essa fala', () => {
  const pages = [31, 32].map(anotada);
  const u = buildUnits(pages);
  assert.deepEqual(u.filter((x) => x.page === 31).map((x) => x.id).sort(), ['p031-b1', 'p031-t2']);
  const b = u.find((x) => x.id === 'p031-t2');
  assert.deepEqual(b.join.textIds, [2, 1], 'o texto parceiro (continues prev) e a linha irmã do mesmo balão do modelo');
  assert.equal(b.join.bbox[1], 0);
  assert.ok(b.join.bbox[3] >= 83, 'o recorte de baixo cobre as duas linhas');
  assert.equal(b.balaoModelo.id, 2);
  assert.ok(!u.some((x) => x.id === 'p032-b1'), 'a linha COWARD?! não vira uma fala solta');
  assert.equal(u.find((x) => x.id === 'p031-b1').balaoModelo.id, 1);
});

test('buildUnits: sem anotação do modelo continua valendo a separação geométrica da Etapa 1 (capítulos antigos)', () => {
  const u = buildUnits([pagina(31), pagina(32)]);
  assert.deepEqual(u.filter((x) => x.page === 31).map((x) => x.id).sort(), ['p031-b1', 'p031-t2']);
  assert.ok(u.find((x) => x.id === 'p031-t2').join.textIds === undefined);
});

test('eEfeitoSonoro: uma palavra rara é onomatopeia; frase, palavra comum e interjeição são fala', () => {
  for (const t of ['THWACK', 'WHACK', 'SWOOSH', 'BOOM']) assert.equal(eEfeitoSonoro(t), true, t);
  for (const t of ['GOOD!!', 'YOUR LAST-MINUTE STRUGGLE IS REALLY SPICING THINGS UP!', 'UGH...!', 'NO!', 'OUCH!!']) assert.equal(eEfeitoSonoro(t), false, t);
});

test('planejarSobreposicao (p23, pixels reais): a fala de diálogo que o clássico perdeu ganha caixa dentro do balão do modelo, sem exagero e legível', async () => {
  const p = anotada(23);
  const { data, info } = await sharp(path.join(DIR, '023.png')).flatten({ background: '#fff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const t = p.texts[0];
  const unidade = { kind: 'model_text', balloonId: null, bbox: t.bbox, text: 'YOUR LAST-MINUTE STRUGGLE IS REALLY SPICING THINGS UP!', balaoModelo: { id: 1, bbox: p.baloesModelo[0].bbox, score: p.baloesModelo[0].score } };
  const r = planejarSobreposicao({ unidade, pagina: p, rgb: data, W: info.width, H: info.height });
  assert.equal(r.ok, true);
  const [x, y, w, h] = r.box, [bx, by, bw, bh] = unidade.balaoModelo.bbox;
  assert.ok(x >= bx && y >= by && x + w <= bx + bw && y + h <= by + bh, 'dentro do balão do modelo');
  assert.ok(x <= t.bbox[0] && y <= t.bbox[1] && x + w >= t.bbox[0] + t.bbox[2] && y + h >= t.bbox[1] + t.bbox[3], 'cobre o texto original');
  assert.ok(w <= 1.3 * t.bbox[2] && h <= 1.5 * t.bbox[3], 'um pouco maior que o original, não o balão inteiro');
  assert.equal(r.ink, '#111111', 'balão branco: tinta escura');
  assert.equal(r.stroke, '#ffffff');
  assert.ok(r.fontMax >= 16 && r.fontMax <= 120);
});

test('planejarSobreposicao: efeito sonoro, região absurda e texto vazio NÃO recebem tradução por cima; leitura suja SIM (com `suspeita`, para revisão)', () => {
  const W = 940, H = 1000, rgb = Buffer.alloc(W * H * 3, 255);
  const base = { kind: 'model_text', balloonId: null, bbox: [100, 100, 300, 80] };
  const plano = (o) => planejarSobreposicao({ unidade: { ...base, ...o }, pagina: {}, rgb, W, H });
  assert.deepEqual([plano({ text: 'THWACK' }).ok, plano({ text: 'THWACK' }).motivo], [false, 'efeito-sonoro']);
  assert.equal(plano({ text: '>WOOSH' }).motivo, 'efeito-sonoro', 'efeito sonoro lido com lixo continua efeito sonoro');
  const suja = plano({ text: 'HOW You SHE/ COWARD?!' });
  assert.equal(suja.ok, true, 'o inglês sem tradução visível é pior que uma tradução a revisar');
  assert.equal(suja.suspeita.motivo, 'leitura-suja');
  assert.equal(plano({ text: 'LOOK OUT!', bbox: [0, 0, 900, 900] }).motivo, 'regiao-invalida');
  assert.equal(plano({ text: '' }).ok, false);
  const ok = plano({ text: 'LOOK OUT BEHIND YOU!' });
  assert.equal(ok.ok, true, 'sem balão do modelo, ainda há localização (a caixa do texto)');
  assert.equal(ok.suspeita, undefined);
  assert.ok(ok.box[0] <= 100 && ok.box[0] + ok.box[2] >= 400);
});

test('planejarSobreposicao: o balão clássico de uma limpeza recusada serve de recipiente (`recipiente`)', () => {
  const W = 940, H = 1000, rgb = Buffer.alloc(W * H * 3, 255);
  const r = planejarSobreposicao({ unidade: { kind: 'balloon', balloonId: 1, bbox: [300, 300, 200, 60], text: 'LOOK OUT BEHIND YOU!' }, pagina: {}, rgb, W, H, recipiente: { bbox: [250, 250, 300, 160], score: 1 } });
  assert.equal(r.ok, true);
  const [x, y, w, h] = r.box;
  assert.ok(x >= 250 && y >= 250 && x + w <= 550 && y + h <= 410 && x <= 300 && x + w >= 500, 'dentro do balão e cobrindo o texto');
});

test('planejarSobreposicao: fundo escuro troca a cor da tinta; fala costurada usa o balão do modelo encolhido', () => {
  const W = 400, H = 400, escuro = Buffer.alloc(W * H * 3, 20);
  const r = planejarSobreposicao({ unidade: { kind: 'model_text', bbox: [100, 100, 200, 60], text: 'WATCH OUT NOW' }, pagina: {}, rgb: escuro, W, H });
  assert.deepEqual([r.ink, r.stroke], ['#ffffff', '#000000']);
  const c = planejarSobreposicao({ unidade: { kind: 'model_text', bbox: [100, 372, 200, 28], text: 'GOOD!!', joinedWith: { page: 2 }, balaoModelo: { id: 1, bbox: [50, 230, 300, 170], score: 0.91 } }, pagina: {}, rgb: Buffer.alloc(W * H * 3, 255), W, H });
  assert.equal(c.ok, true);
  assert.deepEqual(c.box, [74, 244, 252, 143], 'o balão do modelo [50,230,300,170] encolhido 8% de cada lado');
});

test('o modelo nunca autoriza limpeza: fala sem balão clássico é recusada pelo portão mesmo com balão do modelo confirmado', () => {
  const r = autorizarLimpeza({ unidade: { kind: 'model_text', balloonId: null, text: 'YOUR LAST-MINUTE STRUGGLE', status: 'ok', confidence: 95, balaoModelo: { id: 1, score: 0.94, bbox: [0, 0, 100, 100] } }, balao: undefined, modo: 'modelo' });
  assert.equal(r.ok, false);
});
