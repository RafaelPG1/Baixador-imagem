// Detector de balões por modelo (visão computacional, ONNX na CPU). É a evidência INDEPENDENTE de que uma região é balão: o método clássico
// da Etapa 3 só acha "região clara com tinta" e não distingue balão de rosto, parede ou título.
//
// Modelo padrão: ogkalu/comic-text-and-bubble-detector (RT-DETR-v2 r50vd, Apache-2.0), treinado em ~11 mil imagens de mangá, webtoon,
// manhua e HQ (webtoons altos foram cortados na vertical no treino). Classes: 0 bubble (balão), 1 text_bubble (texto dentro de balão),
// 2 text_free (texto fora de balão). Entrada `images` float32 [N,3,640,640] RGB/255 (esticada), `orig_target_sizes` int64 [N,2] = [largura, altura];
// saídas `labels` [N,300], `boxes` [N,300,4] em x0,y0,x1,y1 na escala de orig_target_sizes, `scores` [N,300].
// Os pesos NÃO vêm no projeto: scripts/baixar-modelo-baloes.js baixa e confere o SHA-256. Sem o modelo, createDetectorDeBaloes() devolve null
// e a autorização de limpeza usa outras evidências (veja autorizacao.js). O onnxruntime-node já é dependência opcional do projeto (Etapa 8).
import { createRequire } from 'node:module';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { planoDeFatias } from './tiles.js';

const require = createRequire(import.meta.url);
const REVISAO = '16e8a622f91fabc6b5b65c96d32d1183f8843546'; // revisão fixa do repositório (a branch main pode mudar)
const BASE = `https://huggingface.co/ogkalu/comic-text-and-bubble-detector/resolve/${REVISAO}`;
export const MODELOS = {
  rtdetr: { nome: 'ogkalu/comic-text-and-bubble-detector (RT-DETR-v2 r50vd, fp32)', arquivo: 'detector.onnx', bytes: 168481531, sha256: '065744e91c0594ad8663aa8b870ce3fb27222942eded5a3cc388ce23421bd195', url: `${BASE}/detector.onnx`, licenca: 'Apache-2.0' },
  // menor e mais rápido (RT-DETRv4-S, int8); o SHA-256 vem de um espelho de terceiros: o script de download recusa o arquivo se não bater
  'v4s-int8': { nome: 'ogkalu/comic-text-and-bubble-detector (RT-DETRv4-S, int8)', arquivo: 'detector-v4-s_int8.onnx', bytes: 11120765, sha256: '5fe9e4f576e49d4e7e8b0e029d6d3cdc252abd4694113e1cae120e62c931ea79', url: `${BASE}/detector-v4-s_int8.onnx`, licenca: 'Apache-2.0' },
};
export const CLASSES = ['bubble', 'text_bubble', 'text_free'];
const TAMANHO = 640;
const SCORE_MIN = 0.3; // abaixo disso a detecção nem é guardada
const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const pastaDeModelos = () => process.env.BALOES_MODELOS_DIR || path.join(raiz, 'modelos');
export const idDoModelo = () => process.env.BALOES_MODELO || 'rtdetr'; // BALOES_MODELO=nenhum desliga o detector por modelo
export const caminhoDoModelo = (id = idDoModelo()) => (MODELOS[id] ? path.join(pastaDeModelos(), MODELOS[id].arquivo) : null);

const area = (b) => b[2] * b[3];
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
const iou = (a, b) => { const i = inter(a, b); return i / (area(a) + area(b) - i || 1); };

// Detecções vindas de janelas que se sobrepõem: a mesma caixa aparece mais de uma vez. NMS por classe; uma caixa encostada na borda
// INTERNA da janela (cortada por ela) perde a vez para a versão inteira.
export function mesclarDeteccoes(dets, { iouMin = 0.5 } = {}) {
  const out = [];
  for (const classe of CLASSES) {
    const mesmos = dets.filter((d) => d.classe === classe).sort((a, b) => (b.score * (b.cortada ? 0.5 : 1)) - (a.score * (a.cortada ? 0.5 : 1)));
    const ficam = [];
    for (const d of mesmos) if (!ficam.some((k) => iou(k.bbox, d.bbox) > iouMin || inter(k.bbox, d.bbox) / Math.min(area(k.bbox), area(d.bbox) || 1) > 0.8)) ficam.push(d);
    out.push(...ficam);
  }
  return out.map(({ cortada, ...d }) => d).sort((a, b) => a.bbox[1] - b.bbox[1] || a.bbox[0] - b.bbox[0]);
}

// Lê as saídas do modelo sem depender da ordem: labels = inteiros, boxes = [..., 4], scores = o que sobra.
function lerSaidas(out) {
  let labels, boxes, scores;
  for (const [nome, t] of Object.entries(out)) {
    const dims = t.dims ?? [];
    if (/label|class/i.test(nome) || t.type === 'int64' || t.type === 'int32') labels = t.data;
    else if (/box/i.test(nome) || dims[dims.length - 1] === 4) boxes = t.data;
    else scores = t.data;
  }
  if (!labels || !boxes || !scores) throw new Error('saídas inesperadas do modelo de balões (esperado labels, boxes, scores)');
  return { labels, boxes, scores };
}

// ort/session só são passados em teste. Em uso normal o modelo é procurado em pastaDeModelos(); sem ele (ou sem onnxruntime-node) devolve null.
export async function createDetectorDeBaloes({ id = idDoModelo(), caminho, ort, session, log = () => {}, tamanho = TAMANHO } = {}) {
  const info = MODELOS[id] ?? { nome: id, arquivo: path.basename(caminho ?? ''), bytes: null, sha256: null };
  if (!session) {
    if (id === 'nenhum') return null;
    caminho ??= caminhoDoModelo(id);
    if (!caminho || !existsSync(caminho)) return null;
    if (info.bytes && statSync(caminho).size !== info.bytes) { log(`Modelo de balões ignorado: ${caminho} tem tamanho diferente do esperado (${info.bytes} bytes). Baixe de novo com scripts/baixar-modelo-baloes.js.`); return null; }
    try {
      ort = require('onnxruntime-node');
      session = await ort.InferenceSession.create(caminho, { executionProviders: ['cpu'], graphOptimizationLevel: 'all' });
    } catch (err) { log(`Modelo de balões não pôde ser carregado (${String(err.message ?? err).split('\n')[0]}): seguindo sem ele.`); return null; }
  }
  const entradas = session.inputNames;
  const nomeImg = entradas.find((n) => /image|pixel/i.test(n)) ?? entradas[0];
  const nomeTam = entradas.find((n) => /size/i.test(n)) ?? entradas[1];
  // Uma janela (recorte W×h do RGB) → detecções nas coordenadas da janela.
  async function janela(rgb, W, h) {
    const { data } = await sharp(rgb, { raw: { width: W, height: h, channels: 3 } }).resize({ width: tamanho, height: tamanho, fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true });
    const n = tamanho * tamanho, input = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) input[c * n + i] = data[i * 3 + c] / 255;
    const feeds = { [nomeImg]: new ort.Tensor('float32', input, [1, 3, tamanho, tamanho]) };
    if (nomeTam) feeds[nomeTam] = new ort.Tensor('int64', BigInt64Array.from([BigInt(W), BigInt(h)]), [1, 2]);
    const { labels, boxes, scores } = lerSaidas(await session.run(feeds));
    const lista = [];
    const normalizado = Math.max(...Array.from(boxes.slice(0, 4 * 300), Math.abs)) <= 1.5; // algumas exportações devolvem 0..1
    for (let i = 0; i < scores.length; i++) {
      const score = Number(scores[i]), classe = CLASSES[Number(labels[i])];
      if (!(score >= SCORE_MIN) || !classe) continue;
      const k = normalizado ? [W, h, W, h] : [1, 1, 1, 1];
      const x0 = Math.max(0, boxes[i * 4] * k[0]), y0 = Math.max(0, boxes[i * 4 + 1] * k[1]), x1 = Math.min(W, boxes[i * 4 + 2] * k[2]), y1 = Math.min(h, boxes[i * 4 + 3] * k[3]);
      if (x1 - x0 < 2 || y1 - y0 < 2) continue;
      lista.push({ classe, score: Math.round(score * 1000) / 1000, bbox: [Math.round(x0), Math.round(y0), Math.round(x1 - x0), Math.round(y1 - y0)] });
    }
    return lista;
  }
  return {
    id, nome: info.nome, sha256: info.sha256, bytes: info.bytes,
    // rgb: W×H×3 (Buffer). Páginas comuns: uma janela. Muito altas: janelas QUADRADAS (o modelo foi treinado assim) com sobreposição de 50%.
    // Devolve { deteccoes: [{ classe, score, bbox: [x, y, w, h] }] } em coordenadas absolutas da página, mais janelas e tempo.
    async detectar(rgb, W, H, { onJanela } = {}) {
      const t0 = Date.now();
      const { plano } = H / W > 1.6 ? planoDeFatias(W, H, { maxPixels: Infinity, fatorAltura: 1, fatorSobreposicao: 0.5 }) : { plano: [[0, H]] };
      const todas = [];
      for (const [i, [y0, y1]] of plano.entries()) {
        const hb = y1 - y0;
        for (const d of await janela(rgb.subarray(y0 * W * 3, y1 * W * 3), W, hb)) {
          todas.push({ ...d, bbox: [d.bbox[0], d.bbox[1] + y0, d.bbox[2], d.bbox[3]], cortada: (y0 > 0 && d.bbox[1] <= 2) || (y1 < H && d.bbox[1] + d.bbox[3] >= hb - 2) });
        }
        onJanela?.(i + 1, plano.length);
      }
      return { deteccoes: mesclarDeteccoes(todas), janelas: plano.length, ms: Date.now() - t0 };
    },
    async close() { await session.release?.(); },
  };
}
