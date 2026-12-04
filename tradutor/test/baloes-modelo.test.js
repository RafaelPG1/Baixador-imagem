// Detector de balões por modelo: janelas, mapeamento de coordenadas, mescla e validação. A sessão do ONNX é SIMULADA (o onnxruntime e os
// pesos reais não estavam disponíveis onde isto foi escrito): ela "enxerga" os pixels de verdade (acha manchas escuras) e responde no
// formato documentado do modelo (labels/boxes/scores em pixels de orig_target_sizes). Prova a mecânica; NÃO prova que o modelo real acerta.
// O teste com o modelo real fica em test/baloes-modelo-real.test.js e só roda se o modelo estiver instalado.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLASSES, MODELOS, createDetectorDeBaloes, mesclarDeteccoes } from '../src/vision/baloes-modelo.js';
import { LIMIARES, baloesSemPoligono, validarBaloes } from '../src/vision/validar-baloes.js';

class Tensor { constructor(type, data, dims) { Object.assign(this, { type, data, dims }); } }
const ort = { Tensor };

// Sessão falsa: acha componentes conexos de pixels escuros (< 0.2) na imagem 640×640 de entrada e devolve cada um como "bubble"
// (ou "text_bubble" se for bem pequeno), em pixels da imagem ORIGINAL (orig_target_sizes), como o modelo faz.
function sessaoFalsa() {
  const chamadas = [];
  return {
    chamadas, inputNames: ['images', 'orig_target_sizes'], outputNames: ['labels', 'boxes', 'scores'],
    async run(feeds) {
      const N = 640, img = feeds.images.data, [W, H] = Array.from(feeds.orig_target_sizes.data, Number);
      chamadas.push({ W, H, dims: feeds.images.dims, tipoTam: feeds.orig_target_sizes.type });
      const visto = new Uint8Array(N * N), caixas = [];
      for (let s = 0; s < N * N; s++) {
        if (visto[s] || img[s] >= 0.2) continue;
        let x0 = N, y0 = N, x1 = 0, y1 = 0; const pilha = [s]; visto[s] = 1;
        while (pilha.length) {
          const p = pilha.pop(), x = p % N, y = (p - x) / N;
          x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1);
          for (const q of [p - 1, p + 1, p - N, p + N]) if (q >= 0 && q < N * N && !visto[q] && img[q] < 0.2 && !(q % N === 0 && p % N === N - 1) && !(p % N === 0 && q % N === N - 1)) { visto[q] = 1; pilha.push(q); }
        }
        if ((x1 - x0) * (y1 - y0) > 100) caixas.push([x0 * W / N, y0 * H / N, x1 * W / N, y1 * H / N]);
      }
      const labels = new BigInt64Array(300), boxes = new Float32Array(1200), scores = new Float32Array(300);
      caixas.slice(0, 300).forEach((b, i) => { labels[i] = 0n; scores[i] = 0.9; boxes.set(b, i * 4); });
      return { labels: new Tensor('int64', labels, [1, 300]), boxes: new Tensor('float32', boxes, [1, 300, 4]), scores: new Tensor('float32', scores, [1, 300]) };
    },
  };
}

// imagem RGB com retângulos escuros nas posições absolutas dadas
function pagina(W, H, retangulos) {
  const rgb = Buffer.alloc(W * H * 3, 255);
  for (const [x, y, w, h] of retangulos) for (let j = y; j < y + h; j++) rgb.fill(0, (j * W + x) * 3, (j * W + x + w) * 3);
  return rgb;
}

test('modelos registrados: licença, tamanho e SHA-256 conhecidos; classes na ordem do modelo', () => {
  assert.deepEqual(CLASSES, ['bubble', 'text_bubble', 'text_free']);
  for (const m of Object.values(MODELOS)) { assert.equal(m.licenca, 'Apache-2.0'); assert.match(m.sha256, /^[0-9a-f]{64}$/); assert.ok(m.bytes > 1e6); assert.match(m.url, /resolve\/16e8a622f91fabc6b5b65c96d32d1183f8843546\//); }
});

test('sem modelo instalado (ou desligado) createDetectorDeBaloes devolve null e nada quebra', async () => {
  assert.equal(await createDetectorDeBaloes({ id: 'nenhum' }), null);
  assert.equal(await createDetectorDeBaloes({ id: 'rtdetr', caminho: '/nao/existe/detector.onnx' }), null);
});

test('página comum: uma janela, entrada float32 [1,3,640,640], tamanho int64 [largura, altura] e caixa devolvida em pixels da página', async () => {
  const s = sessaoFalsa(), d = await createDetectorDeBaloes({ ort, session: s });
  const r = await d.detectar(pagina(800, 1100, [[100, 200, 300, 150]]), 800, 1100);
  assert.equal(r.janelas, 1);
  assert.deepEqual(s.chamadas[0], { W: 800, H: 1100, dims: [1, 3, 640, 640], tipoTam: 'int64' });
  assert.equal(r.deteccoes.length, 1);
  const [x, y, w, h] = r.deteccoes[0].bbox;
  assert.ok(Math.abs(x - 100) <= 3 && Math.abs(y - 200) <= 3 && Math.abs(w - 300) <= 4 && Math.abs(h - 150) <= 4, `caixa ${r.deteccoes[0].bbox}`);
});

test('página 720 × 9.000: janelas quadradas com sobreposição; caixas em coordenadas absolutas, sem duplicar nas emendas', async () => {
  const alvos = [[60, 300, 200, 120], [300, 1500, 250, 140], [100, 2500, 300, 90], [400, 5000, 200, 200], [50, 8700, 600, 150]];
  // um retângulo exatamente sobre a emenda de duas janelas (início da janela 3 = 3 × 360 = 1080; este vai de y 1000 a 1160)
  alvos.push([200, 1000, 150, 160]);
  const d = await createDetectorDeBaloes({ ort, session: sessaoFalsa() });
  const r = await d.detectar(pagina(720, 9000, alvos), 720, 9000);
  assert.ok(r.janelas > 20);
  assert.equal(r.deteccoes.length, alvos.length, `esperado ${alvos.length}, achou ${r.deteccoes.length}: ${JSON.stringify(r.deteccoes.map((x) => x.bbox))}`);
  const ordenados = [...alvos].sort((a, b) => a[1] - b[1]);
  r.deteccoes.forEach((det, i) => det.bbox.forEach((v, k) => assert.ok(Math.abs(v - ordenados[i][k]) <= 5, `alvo ${i} coord ${k}: ${v} vs ${ordenados[i][k]}`)));
});

test('mesclarDeteccoes: a caixa cortada pela borda da janela perde para a inteira; classes não se misturam', () => {
  const m = mesclarDeteccoes([
    { classe: 'bubble', score: 0.95, bbox: [100, 1000, 200, 80], cortada: true },
    { classe: 'bubble', score: 0.80, bbox: [100, 1000, 200, 150], cortada: false },
    { classe: 'text_bubble', score: 0.7, bbox: [120, 1020, 150, 40], cortada: false },
  ]);
  assert.equal(m.length, 2);
  assert.deepEqual(m.find((d) => d.classe === 'bubble').bbox, [100, 1000, 200, 150]);
  assert.ok(m.every((d) => !('cortada' in d)));
});

const balao = (id, bbox, kind = 'balloon') => ({ id, kind, bbox, polygon: [[bbox[0], bbox[1]], [bbox[0] + bbox[2], bbox[1]], [bbox[0] + bbox[2], bbox[1] + bbox[3]], [bbox[0], bbox[1] + bbox[3]]] });

test('validarBaloes: balão que o modelo confirma é validado; rosto/parede (sem caixa do modelo) não', () => {
  const baloes = [balao(1, [100, 100, 200, 120]), balao(2, [50, 500, 400, 300]), balao(3, [600, 100, 100, 80])];
  const deteccoes = [{ classe: 'bubble', score: 0.9, bbox: [98, 96, 206, 128] }, { classe: 'bubble', score: 0.2, bbox: [600, 100, 100, 80] }];
  const v = validarBaloes(baloes, deteccoes);
  assert.equal(v.get(1).validado, true); assert.equal(v.get(1).via, 'bubble'); assert.deepEqual(v.get(1).caixa, [98, 96, 206, 128]);
  assert.deepEqual([v.get(2).validado, v.get(2).motivo], [false, 'sem-caixa-do-modelo']);
  assert.equal(v.get(3).validado, false, 'caixa com confiança abaixo do limiar não vale');
});

test('validarBaloes: região grande que só CONTÉM um balão pequeno não é validada (IoU baixo)', () => {
  const v = validarBaloes([balao(1, [0, 0, 600, 600])], [{ classe: 'bubble', score: 0.95, bbox: [200, 200, 150, 100] }]);
  assert.equal(v.get(1).validado, false);
  assert.equal(v.get(1).motivo, 'caixa-do-modelo-nao-concorda');
});

test('validarBaloes: narração sem caixa "bubble" vale com texto do modelo cobrindo a caixa; balão comum não', () => {
  const dets = [{ classe: 'text_bubble', score: 0.8, bbox: [110, 110, 180, 60] }];
  assert.equal(validarBaloes([balao(1, [100, 100, 200, 80], 'narration')], dets).get(1).via, 'texto');
  assert.equal(validarBaloes([balao(1, [100, 100, 200, 80], 'balloon')], dets).get(1).validado, false);
  assert.equal(LIMIARES.iouMin, 0.5);
});

test('baloesSemPoligono: balão do modelo que o método clássico não achou aparece na comparação', () => {
  const r = baloesSemPoligono([balao(1, [100, 100, 200, 120])], [{ classe: 'bubble', score: 0.9, bbox: [100, 100, 200, 120] }, { classe: 'bubble', score: 0.9, bbox: [500, 700, 150, 90] }]);
  assert.deepEqual(r.map((d) => d.bbox), [[500, 700, 150, 90]]);
});
