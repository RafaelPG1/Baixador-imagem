import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { alinharTraducao, blocosDaLeitura, blocosDeRender } from '../src/vision/blocos.js';

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/blocos-real/${n}`, import.meta.url), 'utf8'));
const PT20 = 'Você poderia me dizer qual é o seu nome verdadeiro, se tiver um, por que está tentando me sequestrar e para onde você está tentando me levar agora?';
// recorte real: fim da página 20 (0–450) costurado com o começo da 21 (450–870); palavras do Tesseract em px do recorte
const mapa20 = (x, y) => (y < 450 ? { page: 20, x, y: y + 1050 } : { page: 21, x, y: y - 450 });

test('página real 20/21: três blocos do original, cada um na sua página e posição', () => {
  const bl = blocosDaLeitura(fx('p020-emenda-palavras.json'), mapa20);
  assert.equal(bl.length, 3);
  assert.deepEqual(bl.map((b) => b.page), [20, 21, 21]);
  assert.match(bl[0].text, /^COULD YOU TELL ME WHAT YOUR REAL NAME IS, IF YOU HAVE ONE,$/);
  assert.match(bl[1].text, /^WHY YOU'RE TRYING TO KIDNAP ME,$/);
  assert.match(bl[2].text, /^AND WHERE YOU'RE TRYING TO TAKE ME RIGHT/);
  assert.ok(bl[1].bbox[0] > bl[0].bbox[0] + 200, 'o bloco do meio fica à direita'); // posição real, não terços iguais
  assert.ok(bl[0].bbox[1] < 1500 && bl[1].bbox[1] < 150 && bl[2].bbox[1] > 150);
});

test('a tradução é cortada onde o original corta (pontuação + conectivo), mesmo sem vírgula antes de "e para onde"', () => {
  const bl = blocosDaLeitura(fx('p020-emenda-palavras.json'), mapa20);
  assert.deepEqual(alinharTraducao(bl, PT20), ['Você poderia me dizer qual é o seu nome verdadeiro, se tiver um,', 'por que está tentando me sequestrar', 'e para onde você está tentando me levar agora?']);
});

test('balão de um bloco só (leitura real): não separa', () => {
  const { palavras } = fx('balao-simples-palavras.json');
  assert.equal(blocosDaLeitura(palavras, (x, y) => ({ page: 1, x, y })), null);
});

test('sem ponto de corte claro ou com dois igualmente bons: devolve null (fala inteira, como antes)', () => {
  const blocos = [{ text: 'HELLO THERE MY FRIEND,' }, { text: 'HOW ARE YOU TODAY?' }];
  assert.deepEqual(alinharTraducao(blocos, 'Olá, meu amigo, como vai você hoje?'), ['Olá, meu amigo,', 'como vai você hoje?']);
  assert.equal(alinharTraducao([{ text: 'HELLO MY FRIEND,' }, { text: 'LONG TIME NO SEE' }], 'Olá meu amigo faz tempo que não nos vemos'), null); // nada marca o corte
  assert.deepEqual(alinharTraducao([{ text: 'ONE TWO THREE FOUR,' }, { text: 'FIVE SIX SEVEN EIGHT.' }], 'Um, dois, três, quatro, cinco, seis, sete, oito.'), ['Um, dois, três, quatro,', 'cinco, seis, sete, oito.']); // vários cortes possíveis: vale o mais próximo da proporção
  assert.equal(alinharTraducao([{ text: 'WAIT,' }, { text: 'WHAT ARE YOU DOING' }], 'Espere um momento por favor, o que você faz?'), null); // pedaço desproporcional
});

test('bloco curto que parece fala ("WAIT"): não separa, para não perder nem trocar de lugar', () => {
  const p = (text, x, y, w = 80) => ({ text, conf: 90, box: [x, y, w, 26] });
  const ws = [p('WHAT', 100, 100), p('ARE', 190, 100), p('YOU', 270, 100), p('DOING', 100, 135, 90), p('HERE?', 200, 135, 90), p('WAIT', 400, 400)];
  assert.equal(blocosDaLeitura(ws, (x, y) => ({ page: 1, x, y })), null);
});

test('blocosDeRender: caixas dentro da página, sem invadir o vizinho, fonte pelo tamanho da letra do original', () => {
  const blocos = blocosDaLeitura(fx('p020-emenda-palavras.json'), mapa20);
  const r = blocosDeRender({ blocos, translation: PT20, page: 20 }, { mode: 'texto', box: [54, 1106, 666, 395], fontMax: 120 }, { 20: { largura: 800, altura: 1500 }, 21: { largura: 800, altura: 1500 } });
  assert.equal(r.length, 3);
  assert.deepEqual(r.map((b) => b.page), [20, 21, 21]);
  for (const b of r) { assert.ok(b.box[0] >= 0 && b.box[0] + b.box[2] <= 800 && b.box[1] >= 0 && b.box[1] + b.box[3] <= 1500); assert.ok(b.fonteMax >= 16 && b.fonteMax <= 60); }
  const [, b, c] = r;
  assert.ok(b.box[1] + b.box[3] <= c.box[1] + 1, 'caixas da mesma página não se sobrepõem');
  assert.equal(blocosDeRender({ blocos, translation: 'Texto sem pontos de corte nenhum aqui', page: 20 }, { mode: 'texto', box: [54, 1106, 666, 395] }, { 20: { largura: 800, altura: 1500 }, 21: { largura: 800, altura: 1500 } }), null);
  assert.equal(blocosDeRender({ blocos, translation: PT20, page: 20 }, { mode: 'texto' }, { 20: { largura: 800, altura: 1500 } }), null); // página 21 desconhecida
});
