import test from 'node:test';
import assert from 'node:assert/strict';
import { corrigirLeitura, nomesDaObra, eGritoOuRisada } from '../src/vision/leitura-contexto.js';
import { textoAutorizado } from '../src/vision/autorizacao.js';
import { analisarLeitura } from '../src/vision/leitura-suspeita.js';

test('U lido como "LI" e "T\'M": corrige só palavra que não existe, guardando o que mudou', () => {
  const r = corrigirLeitura("T'M SURE OLIR FRIEND WOLILD'VE COME LINTIL NOW.");
  assert.equal(r.texto, "I'M SURE OUR FRIEND WOULD'VE COME UNTIL NOW.");
  assert.equal(r.correcoes.length, 4);
});

test('palavra que existe e nome próprio ficam como lidos', () => {
  for (const t of ['LISA LIVES IN A LITTLE HOUSE.', 'HE LIKES OLIVES.', 'KALIN!', 'BLIP']) assert.deepEqual(corrigirLeitura(t), { texto: t, correcoes: [] });
});

test('nomes da obra: repetido em 2 falas com uma leitura firme, ou no glossário', () => {
  const nomes = nomesDaObra([{ text: 'HELLO, KALIN.', status: 'revisar', confidence: 92 }, { text: 'KALIN?!', status: 'revisar', confidence: 70 }, { text: 'ZQXV', status: 'revisar', confidence: 99 }], { 'Naska': 'Naska', __contexto__: 'xpto' });
  assert.deepEqual([...nomes].sort(), ['kalin', 'naska']);
});

test('limpeza: nome ou grito explicam a palavra desconhecida; com lixo junto, vale a regra de sempre', () => {
  const nomes = new Set(['kalin', 'aertsen']);
  const ok = (text, extra) => textoAutorizado({ text, status: 'revisar', confidence: 92 }, extra).ok;
  assert.equal(ok('KALIN?!'), false);
  assert.equal(ok('KALIN?!', { nomes }), true);
  assert.equal(ok('STOOOOOOOP!!!'), true);
  const comLixo = 'WHY SOMEONE FRUM IAE QZX AERTSEN'; // o nome sozinho não faz o lixo passar
  assert.equal(ok(comLixo, { nomes }), false);
  assert.ok(eGritoOuRisada('HAHAHA') && !eGritoOuRisada('GHK'));
});

test('leitura suja: caixa errada em palavra curta comum e aspa única na ponta não são sujeira; o resto continua', () => {
  const sujo = (t) => analisarLeitura(t).some((s) => s.codigo === 'leitura-suja');
  assert.equal(sujo('COULD You HELP Us OUT?'), false);
  assert.equal(sujo('"AND WHAT MIGHT THAT BE?'), false);
  for (const t of ['WHAT HAPPENED HERE, DID SOMEONE FIND THE HIDEOUT? messy', 'CAN I pO TO HELP', 'GET HIM//', 'SHE SAID "NO" AND "YES', 'THE VAS5EN ONE']) assert.equal(sujo(t), true, t);
});

test('leitura que só passa pela tolerância nova não apaga a fala pela metade', async () => {
  const { autorizarLimpeza } = await import('../src/vision/autorizacao.js');
  const { cleanUnit } = await import('../src/vision/clean.js');
  const W = 300, H = 300, polygon = [[40, 80], [260, 80], [260, 220], [40, 220]];
  const autorizar = (text) => autorizarLimpeza({ unidade: { kind: 'balloon', balloonId: 1, status: 'ok', confidence: 90, text }, balao: { id: 1, polygon }, modo: 'classico' });
  assert.equal(autorizar('"I WANT TO GO HOME NOW.').rigorosa, true);
  assert.equal(autorizar('I WANT TO GO HOME NOW.').rigorosa, false);
  // balão detectado só na metade direita da fala (Cap 76, p7): apagar deixaria "I WANT T..." na imagem
  const rgb = Buffer.alloc(W * H * 3, 255);
  for (let y = 140; y < 160; y++) for (let x = 60; x < 240; x += 12) for (let k = 0; k < 4; k++) rgb.fill(0, (y * W + x + k) * 3, (y * W + x + k) * 3 + 3);
  const limpar = (aut) => cleanUnit({ rgb, W, H, polygon: [[180, 80], [280, 80], [280, 220], [180, 220]], bbox: [55, 135, 190, 30], patch: new Uint8Array(W * H * 4), autorizacao: aut });
  assert.equal(limpar(autorizar('"I WANT TO GO HOME NOW.')).motivo, 'condicao-nao-ideal');
  assert.notEqual(limpar(autorizar('I WANT TO GO HOME NOW.')).motivo, 'condicao-nao-ideal');
});
