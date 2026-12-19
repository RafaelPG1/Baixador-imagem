// Balão cortado na emenda cuja metade de CIMA a detecção clássica rejeita ("pouca-tinta": só sobra uma faixa de 10 px do texto).
// Páginas reais (Cap 034, páginas 21 e 22, recortadas): sem o resgate o texto da primeira linha ficava sem balão, com o original mantido
// e a tradução minúscula por cima.
import assert from 'node:assert/strict';
import { mkdtemp, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { run } from '../src/vision/run.js';
import { balloonPairs, buildUnits } from '../src/vision/ocr.js';

const FIX = path.join(import.meta.dirname, 'fixtures', 'emenda-cima');
const rodar = async (ordem) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cima-'));
  for (const [i, f] of ordem.entries()) await copyFile(path.join(FIX, f), path.join(dir, `00${i + 1}.jpg`));
  return (await run(dir, await mkdtemp(path.join(tmpdir(), 'cima-out-')))).pages;
};

test('a metade de cima do balão é resgatada, ganha o texto e forma par com a de baixo', async () => {
  const [a, b] = await rodar(['001.jpg', '002.jpg']);
  const bal = a.balloons.find((x) => x.bbox[1] + x.bbox[3] >= a.height - 3);
  assert.ok(bal, 'balão encostado na base da página de cima');
  assert.ok(bal.bbox[2] > 300 && bal.bbox[3] > 100, `caixa do balão inteira, não a faixa do texto: ${bal.bbox}`);
  assert.equal(a.texts.length, 1);
  assert.equal(a.texts[0].kind, 'balloon_text');
  assert.equal(a.texts[0].balloonId, bal.id);
  assert.ok(balloonPairs([a, b]).has(`0:${bal.id}`), 'pareia com o balão do topo da página seguinte');
  const unidades = buildUnits([a, b]);
  assert.equal(unidades.filter((u) => u.join?.balloon).length, 1, 'uma fala só, costurada pelo balão');
});

test('sem balão encostado no topo da página de baixo nada é inventado', async () => {
  const [a] = await rodar(['002.jpg', '001.jpg']); // ordem trocada: o topo da seguinte é céu, não balão
  assert.equal(a.balloons.filter((x) => x.virtual || x.id > 1).length, 0);
});

import { caixaDaSobreposicao } from '../src/vision/sobreposicao.js';
test('fala costurada com faixa fina de texto usa o balão do modelo mesmo com confiança baixa', () => {
  const faixa = [240, 935, 212, 10], balao = { bbox: [147, 829, 388, 116], score: 0.489 };
  const costurada = caixaDaSobreposicao(faixa, balao, 940, 945, { costurada: true });
  assert.ok(costurada[3] >= 80, `altura aproveitável: ${costurada}`);
  assert.ok(caixaDaSobreposicao(faixa, balao, 940, 945)[3] < 20, 'fala inteira numa imagem continua pela caixa do texto');
});
