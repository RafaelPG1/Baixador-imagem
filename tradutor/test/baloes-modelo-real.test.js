// Teste com o modelo REAL. Só roda se o modelo estiver instalado (node scripts/baixar-modelo-baloes.js) e o onnxruntime-node existir;
// senão é pulado. É a verificação que ainda faltava quando o detector foi escrito: o modelo carrega, aceita a entrada e responde no
// formato esperado, numa página sintética. NÃO mede a qualidade em páginas de mangá/manhwa de verdade (isso é o diagnóstico visual).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import sharp from 'sharp';
import { caminhoDoModelo, createDetectorDeBaloes, idDoModelo } from '../src/vision/baloes-modelo.js';

const caminho = caminhoDoModelo();
const instalado = idDoModelo() !== 'nenhum' && caminho && existsSync(caminho);

test('modelo real: carrega, responde no formato esperado e acha o balão desenhado', { skip: instalado ? false : 'modelo de balões não instalado (node scripts/baixar-modelo-baloes.js)' }, async () => {
  const d = await createDetectorDeBaloes({ log: console.log });
  assert.ok(d, 'createDetectorDeBaloes devolveu null: veja a mensagem acima (onnxruntime-node ausente ou arquivo inválido)');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1100"><rect width="800" height="1100" fill="#9aa7bd"/><ellipse cx="400" cy="300" rx="230" ry="120" fill="#fff" stroke="#111" stroke-width="5"/>` +
    ['I CAN\'T BELIEVE', 'YOU DID THAT!'].map((l, i) => `<text x="400" y="${292 + i * 34}" font-family="DejaVu Sans, Arial" font-weight="bold" font-size="28" text-anchor="middle" fill="#111">${l}</text>`).join('') + '</svg>';
  const { data } = await sharp(Buffer.from(svg)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const r = await d.detectar(data, 800, 1100);
  console.log(`modelo real: ${r.deteccoes.length} detecções em ${r.ms} ms:`, JSON.stringify(r.deteccoes.slice(0, 6)));
  assert.ok(Array.isArray(r.deteccoes));
  assert.ok(r.deteccoes.every((x) => ['bubble', 'text_bubble', 'text_free'].includes(x.classe) && x.score >= 0.3 && x.bbox.every(Number.isFinite)));
  assert.ok(r.deteccoes.some((x) => x.bbox[1] < 450), 'achou alguma coisa na região do balão desenhado (se falhar, confira o desenho/limiares no diagnóstico)');
  await d.close();
});
