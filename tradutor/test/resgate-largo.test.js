import test from 'node:test';
import assert from 'node:assert/strict';
import { resgatarBaloesLargos } from '../src/vision/resgate-largo.js';

const retang = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const largo = (x, y, w, h, extra = {}) => ({ bbox: [x, y, w, h], poligono: retang(x, y, w, h), retangular: true, solidez: 1, area: w * h, ...extra });
const pagina = (largos, balloons = [], texts = []) => ({ balloons, texts, descartes: { baloes: [], largos } });
const det = (classe, score, bbox) => ({ classe, score, bbox });
const caixa = [100, 100, 550, 100];

test('região larga rejeitada por proporção, com bubble e text_bubble do modelo, vira balão (retangular = narration) e guarda o polígono', () => {
  const p = pagina([largo(...caixa)]);
  const r = resgatarBaloesLargos(p, [det('bubble', 0.9, caixa), det('text_bubble', 0.9, [120, 120, 500, 60])]);
  assert.equal(r.resgatados.length, 1);
  const b = r.page.balloons[0];
  assert.deepEqual([b.id, b.kind, b.resgatadoPeloModelo], [1, 'narration', true]);
  assert.deepEqual(b.polygon, retang(...caixa)); assert.deepEqual(p.balloons, [], 'a página original não é alterada');
});
test('sem texto do modelo, sem bubble, com bubble fraco ou só com texto: nada é resgatado (ilustração, banner, mancha)', () => {
  const t = det('text_bubble', 0.9, [120, 120, 500, 60]);
  assert.equal(resgatarBaloesLargos(pagina([largo(...caixa)]), [det('bubble', 0.9, caixa)]).resgatados.length, 0, 'sem text_bubble');
  assert.equal(resgatarBaloesLargos(pagina([largo(...caixa)]), [t]).resgatados.length, 0, 'só texto, sem bubble');
  assert.equal(resgatarBaloesLargos(pagina([largo(...caixa)]), [det('bubble', 0.45, caixa), t]).resgatados.length, 0, 'bubble abaixo de 0,5');
  assert.equal(resgatarBaloesLargos(pagina([largo(...caixa)]), [det('bubble', 0.9, [400, 600, 100, 100]), t]).resgatados.length, 0, 'bubble em outro lugar');
  assert.equal(resgatarBaloesLargos(pagina([largo(...caixa)]), [det('bubble', 0.9, caixa), det('text_bubble', 0.4, [120, 120, 500, 60])]).resgatados.length, 0, 'text_bubble fraco');
});
test('região que coincide com balão já aceito não é duplicada', () => {
  const ja = { id: 1, kind: 'balloon', bbox: caixa, polygon: retang(...caixa), textIds: [] };
  const r = resgatarBaloesLargos(pagina([largo(...caixa)], [ja]), [det('bubble', 0.9, caixa), det('text_bubble', 0.9, [120, 120, 500, 60])]);
  assert.equal(r.resgatados.length, 0); assert.equal(r.page.balloons.length, 1);
});
test('texto solto já achado dentro da região passa a ser do balão (sem duplicar); id novo vem depois dos existentes', () => {
  const ja = { id: 7, kind: 'balloon', bbox: [0, 400, 50, 50], polygon: retang(0, 400, 50, 50), textIds: [] };
  const livre = { id: 3, kind: 'free_text', bbox: [130, 125, 480, 50], balloonId: null };
  const sfx = { id: 4, kind: 'sfx', bbox: [130, 125, 480, 50], balloonId: null };
  const r = resgatarBaloesLargos(pagina([largo(...caixa, { retangular: false })], [ja], [livre, sfx]), [det('bubble', 0.9, caixa), det('text_bubble', 0.9, [120, 120, 500, 60])]);
  const b = r.page.balloons[1];
  assert.deepEqual([b.id, b.kind, b.textIds], [8, 'balloon', [3]]);
  assert.deepEqual([r.page.texts[0].balloonId, r.page.texts[0].kind], [8, 'balloon_text']); assert.equal(r.page.texts[1].balloonId, null, 'sfx fica como estava');
});
test('recorte justo do texto solto volta a ser o do modelo que o cobre; modelo muito maior que o texto não troca o recorte', () => {
  const justo = { id: 3, kind: 'free_text', bbox: [150, 140, 440, 16], balloonId: null };
  const r = resgatarBaloesLargos(pagina([largo(...caixa)], [], [justo]), [det('bubble', 0.9, caixa), det('text_bubble', 0.9, [120, 130, 500, 36])]);
  assert.deepEqual(r.page.texts[0].bbox, [120, 130, 500, 36]);
  const pequeno = { id: 3, kind: 'free_text', bbox: [150, 140, 100, 12], balloonId: null };
  const r2 = resgatarBaloesLargos(pagina([largo(...caixa)], [], [pequeno]), [det('bubble', 0.9, caixa), det('text_bubble', 0.9, [120, 130, 500, 36])]);
  assert.deepEqual(r2.page.texts[0].bbox, [150, 140, 100, 12]);
});
test('sem candidatos largos a página volta igual', () => {
  const p = pagina([]); assert.equal(resgatarBaloesLargos(p, [det('bubble', 0.9, caixa)]).page, p);
});
test('região que encosta no topo ou no pé da página (balão cortado na emenda) não é resgatada: a junção de páginas cuida dela', () => {
  const dets = (b) => [det('bubble', 0.9, b), det('text_bubble', 0.9, [b[0] + 20, b[1] + 20, 500, 60])];
  const topo = [100, 0, 550, 100], pe = [100, 900, 550, 100];
  assert.equal(resgatarBaloesLargos({ ...pagina([largo(...topo)]), height: 1000 }, dets(topo)).resgatados.length, 0);
  assert.equal(resgatarBaloesLargos({ ...pagina([largo(...pe)]), height: 1000 }, dets(pe)).resgatados.length, 0);
  assert.equal(resgatarBaloesLargos({ ...pagina([largo(...pe)]), height: 1200 }, dets(pe)).resgatados.length, 1);
});
