import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { balaoProximo, distanciaDaCaixa, margemProxima, continuaFala, margemLegenda, classificarSoltos } from '../src/vision/proximos.js';
import { buildUnits } from '../src/vision/ocr.js';

// páginas reais do capítulo 017 (balões e textos da Etapa 8): p69/p70 têm balão com gradiente cujo polígono corta a fala no meio; p41 tem espinhos de grito
const pg = JSON.parse(readFileSync(new URL('./fixtures/proximos-real/paginas-017.json', import.meta.url), 'utf8'));
const solto = (p, bbox) => p.texts.find((t) => !t.balloonId && t.kind === 'free_text' && t.bbox.every((v, i) => v === bbox[i]));

test('distanciaDaCaixa: 0 quando toca ou entra, distância da borda quando está fora', () => {
  const quadrado = [[0, 0], [100, 0], [100, 100], [0, 100]];
  assert.equal(distanciaDaCaixa([40, 40, 10, 10], quadrado), 0);
  assert.equal(distanciaDaCaixa([90, 90, 30, 30], quadrado), 0); // cruza o contorno
  assert.equal(distanciaDaCaixa([110, 10, 20, 20], quadrado), 10);
  assert.equal(distanciaDaCaixa([30, 130, 20, 20], quadrado), 30);
});

test('página 69 real: a linha de baixo da fala (centro fora do polígono) é ligada ao balão da fala', () => {
  const p = pg.p69, t = solto(p, [391, 1041, 242, 119]);
  assert.ok(t, 'fixture: texto solto da p69');
  const r = balaoProximo(p, t);
  assert.equal(r.balloon?.id, 2);
  assert.equal(r.distancia, 0);
});

test('página 70 real: idem', () => {
  const p = pg.p70, t = solto(p, [147, 1092, 312, 131]);
  assert.equal(balaoProximo(p, t).balloon?.id, 2);
});

test('espinhos do contorno e pontos soltos da p41 real NÃO viram fala (mesmo a 0–4 px do contorno)', () => {
  for (const t of pg.p41.texts.filter((x) => !x.balloonId && x.kind === 'free_text')) assert.equal(balaoProximo(pg.p41, t).balloon, undefined, `caixa ${t.bbox}`);
});

test('efeito sonoro nunca é ligado ao balão, por mais perto que esteja', () => {
  const p = pg.p69, t = { ...solto(p, [391, 1041, 242, 119]), kind: 'sfx' };
  assert.deepEqual(balaoProximo(p, t), { motivo: 'efeito-sonoro' });
});

test('perto do contorno mas sem continuar uma fala do balão: fica de fora', () => {
  const p = pg.p69;
  const longe = { id: 999, kind: 'free_text', bbox: [391, 1041 + 700, 242, 119] }; // mesmo tamanho, 700 px abaixo
  assert.equal(balaoProximo(p, longe).balloon, undefined);
  const ladoALado = { id: 998, kind: 'free_text', bbox: [20, 960, 200, 60] }; // fora do balão
  assert.equal(balaoProximo(p, ladoALado).balloon, undefined);
});

test('margem automática acompanha o texto do balão e fica entre 5 e 40 px', () => {
  const b = { id: 1 };
  const com = (h) => [{ balloonId: 1, kind: 'balloon_text', bbox: [0, 0, 100, h] }];
  assert.equal(margemProxima([], b), 5);
  assert.equal(margemProxima(com(6), b), 5);
  assert.equal(margemProxima(com(50), b), 25);
  assert.equal(margemProxima(com(400), b), 40);
});

test('continuaFala exige sobreposição horizontal e proximidade vertical', () => {
  const b = { id: 1 }, fala = [{ balloonId: 1, kind: 'balloon_text', bbox: [100, 100, 200, 50] }];
  assert.equal(continuaFala(fala, b, [120, 160, 180, 50]), true);
  assert.equal(continuaFala(fala, b, [120, 400, 180, 50]), false); // longe na vertical
  assert.equal(continuaFala(fala, b, [400, 160, 180, 50]), false); // sem sobreposição horizontal
});

test('buildUnits: a linha ligada entra na unidade do balão (sem duplicar) e o descarte antigo some; efeito sonoro continua fora', () => {
  const p = JSON.parse(JSON.stringify(pg.p69));
  p.texts.push({ id: 900, kind: 'sfx', bbox: [400, 1170, 120, 60] });
  const stats = {};
  const units = buildUnits([p], stats);
  const doBalao = units.find((u) => u.balloonId === 2);
  assert.ok(doBalao.textIds.length >= 2 && doBalao.bbox[1] + doBalao.bbox[3] >= 1041 + 119 - 2, 'a unidade cobre a linha de baixo');
  assert.equal(new Set(units.flatMap((u) => u.textIds)).size, units.flatMap((u) => u.textIds).length, 'nenhum texto em duas unidades');
  assert.equal(stats.proximos, 1);
  assert.equal(stats.proximosLista[0].distancia, 0);
  assert.ok(!units.some((u) => u.textIds.includes(900)), 'sfx fora');
  assert.ok(stats.foraLista.some((f) => f.textoId === 900 && f.tipo === 'sfx'));
});

// ---- legendas soltas ao lado do balão (capítulo 016, página 5): “What a pair of lungs.”, “Piercing my ears like a trumpet”, “Blaring right across the table”
const p016 = JSON.parse(readFileSync(new URL('./fixtures/proximos-real/paginas-016.json', import.meta.url), 'utf8')).p5;
const soltos016 = () => p016.texts.filter((t) => !t.balloonId && t.kind === 'free_text');

test('margemLegenda: 15% da largura da página, nunca menos que a margem das falas', () => {
  assert.equal(margemLegenda({ width: 800 }), 120);
  assert.equal(margemLegenda({ width: 1000 }), 150);
  assert.equal(margemLegenda({ width: 20 }), 5);
});

test('p5 do cap. 016: a legenda que toca o balão e a do mesmo bloco são ligadas; as linhas de uma legenda andam juntas', () => {
  const c = classificarSoltos(p016, soltos016());
  const por = (x, y) => c.get(soltos016().find((t) => t.bbox[0] === x && t.bbox[1] === y).id);
  assert.equal(soltos016().length, 6);
  assert.ok([...c.values()].every((v) => v.via), 'nenhuma linha das 3 legendas ficou de fora');
  assert.deepEqual([...new Set([...c.values()].map((v) => v.via))].sort(), ['legenda', 'legenda-vizinha']);
  assert.ok([...c.values()].some((v) => v.via === 'legenda-vizinha' && v.distancia > 200), '“Blaring…” entra por estar colada à legenda aceita, não por distância');
});

test('legenda: com só 5 px, 2 das 3 legendas ficam de fora; efeito sonoro e letra grande nunca entram', () => {
  const so5 = classificarSoltos(p016, soltos016(), { margemLegenda: 5 });
  assert.equal([...so5.values()].filter((v) => v.via).length, 2, '5 px: só as 2 linhas de “What a pair of lungs.” (2 de 6 caixas)');
  const t = soltos016()[0];
  assert.equal(classificarSoltos(p016, [{ ...t, kind: 'sfx' }]).get(t.id).motivo, 'efeito-sonoro');
  assert.equal(classificarSoltos(p016, [{ ...t, bbox: [t.bbox[0], t.bbox[1], 300, 90] }]).get(t.id).motivo, 'letra-grande-demais-para-legenda');
});

test('buildUnits: legendas viram unidades próprias com o balão anotado e entram na ordem de leitura da página', () => {
  const stats = {};
  const units = buildUnits([JSON.parse(JSON.stringify(p016))], stats);
  const legendas = units.filter((u) => u.proximoDoBalao);
  assert.equal(legendas.length, 3);
  assert.ok(legendas.every((u) => u.kind === 'free_text' && !u.balloonId));
  const ys = units.map((u) => u.bbox[1]);
  assert.deepEqual(ys, [...ys].sort((a, b) => a - b), 'ordem de cima para baixo');
  assert.equal(stats.legendas, 6);
  assert.equal(new Set(units.flatMap((u) => u.textIds)).size, units.flatMap((u) => u.textIds).length);
});
