import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { eEfeitoSonoro } from '../src/vision/sobreposicao.js';
import { segundaLeituraMelhor, sobraAcima } from '../src/vision/ocr.js';
import { motivoSemConteudo } from '../src/vision/clean.js';

test('gagueira de palavra real é fala; onomatopeia continua efeito', () => {
  for (const t of ['..R-REALLY?', "TH-THAt'S...", 'W-WAIT!']) assert.equal(eEfeitoSonoro(t), false, t);
  for (const t of ['K-KRAK!', 'THWACK', 'SWOOSH']) assert.equal(eEfeitoSonoro(t), true, t);
});

test('segunda leitura só substitui quando é segura e claramente melhor', () => {
  const ruim = { text: 'AARC CRE INCE! [rs SAAS', confidence: 32 };
  assert.ok(segundaLeituraMelhor(ruim, { text: "AHA, SO SINCE IT'S SAFE", confidence: 91 }));
  assert.ok(!segundaLeituraMelhor(ruim, { text: 'XQZ VRRT PLK', confidence: 91 }));
  assert.ok(!segundaLeituraMelhor(ruim, { text: "AHA, SO SINCE IT'S SAFE", confidence: 60 }));
});

test('tradução vazia, igual ao lido ou aviso de scan não é escrita', () => {
  assert.equal(motivoSemConteudo('AARC CRE INCE', '...'), 'sem-conteudo');
  assert.equal(motivoSemConteudo('Wb gin ow wd', 'Wb gin ow wd.'), 'sem-conteudo');
  assert.equal(motivoSemConteudo('I fO) READ THIS SERIES ONLY AT:', 'LEIA ESTA SÉRIE'), 'anuncio');
  assert.equal(motivoSemConteudo('WAIT!', 'ESPERE!'), null);
  assert.equal(motivoSemConteudo('Only at night.', 'Só à noite.'), null);
});

test('sobraAcima: topo de letra na imagem anterior é recuperado; desenho alto e base branca não', async () => {
  const faz = async (altura) => sharp({ create: { width: 100, height: 200, channels: 3, background: '#fff' } })
    .composite(altura ? [{ input: { create: { width: 20, height: altura, channels: 3, background: '#000' } }, top: 200 - altura, left: 10 }] : []).png().toBuffer();
  const c = { left: 0, top: 0, width: 100, height: 60 };
  assert.equal((await sobraAcima(sharp(await faz(7)), c))?.linhas, 7);
  assert.equal(await sobraAcima(sharp(await faz(90)), c), null);
  assert.equal(await sobraAcima(sharp(await faz(0)), c), null);
});
