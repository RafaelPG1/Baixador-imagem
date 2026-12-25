// Conferência da limpeza fina antes de gravar o patch: só se pinta sobre fundo de uma cor, e o resultado não pode deixar letra nem roer contorno.
// Na dúvida a limpeza é recusada: o original fica inteiro e a tradução vai por cima.
import { dilate } from './clean.js';

const FORTE = 60;               // diferença de luminância para o fundo que conta como tinta
const MIN_LISO = 0.9;           // parte do fundo original à volta do pintado que tem de ser da mesma cor (degradê, textura e placa translúcida ficam abaixo)
const MAX_RESTO = 0.04;         // tinta que sobra no lugar do texto, em relação à tinta das letras (e pelo menos MIN_RESTO_PX)
const MIN_RESTO_PX = 30;
const MAX_ROIDO = 40;           // pixels de contorno/arte que a pintura mudaria
const MAX_EMENDA = 0.08;        // parte da beira do remendo que ficaria visível

const lumaDe = (b, i) => (b[i * 3] * 299 + b[i * 3 + 1] * 587 + b[i * 3 + 2] * 114) / 1000;
const moda = (hist) => { let m = 0; for (let v = 1; v < hist.length; v++) if (hist[v] > hist[m]) m = v; return m; };

// reg: RGB rw×rh original; mask: pixels que serão pintados; vao: os que refazem o contorno (cor própria, fill);
// texto: [x0, y0, x1, y1] do texto lido, nas coordenadas da região. Devolve { motivo } para recusar, ou { fill } para pintar.
export function validarLimpeza({ reg, mask, vao, contorno, rw, rh, texto: [x0, y0, x1, y1] }) {
  const n = rw * rh, a = new Float32Array(n), hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) a[i] = lumaDe(reg, i);
  // cor do fundo tirada do anel à volta do que vai ser pintado (dentro da caixa do texto as letras grossas podem ser maioria)
  const perto = dilate(mask, rw, rh, 8), junto = dilate(mask, rw, rh, 3);
  for (let i = 0; i < n; i++) if (perto[i] && !junto[i]) hist[a[i] | 0]++;
  const fundo = moda(hist);
  const tinta = Uint8Array.from(a, (v) => (Math.abs(v - fundo) > FORTE ? 1 : 0));

  // o fundo original ali tem de ser liso, e a cor dele é a que se pinta (reconstruir coluna a coluna deixava listras)
  const anel = [], h = new Uint32Array(256);
  for (let i = 0; i < n; i++) if (perto[i] && !junto[i] && !tinta[i]) { anel.push(i); h[a[i] | 0]++; }
  const m = moda(h), iguais = anel.filter((i) => Math.abs(a[i] - m) <= 4);
  if (!iguais.length || iguais.length < MIN_LISO * anel.length) return { motivo: 'fundo-nao-liso' };
  const cor = [0, 1, 2].map((c) => { const hc = new Uint32Array(256); for (const i of iguais) hc[reg[i * 3 + c]]++; return moda(hc); });
  const fill = new Uint8Array(n * 3), depois = Uint8Array.from(reg);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) fill[i * 3 + c] = vao[i] ? Math.round(contorno[i * 3 + c]) : cor[c];
    if (mask[i]) for (let c = 0; c < 3; c++) depois[i * 3 + c] = fill[i * 3 + c];
  }
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = lumaDe(depois, i);

  // peça de tinta que se estende além do texto é contorno ou arte; o resto é letra
  const arte = new Uint8Array(n), visto = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (!tinta[s] || visto[s]) continue;
    const comp = [s]; let fora = false; visto[s] = 1;
    for (let k = 0; k < comp.length; k++) {
      const i = comp[k], x = i % rw, y = (i - x) / rw;
      if (x < x0 - 12 || x >= x1 + 12 || y < y0 - 12 || y >= y1 + 12) fora = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const u = x + dx, v = y + dy, j = v * rw + u;
        if (u >= 0 && v >= 0 && u < rw && v < rh && tinta[j] && !visto[j]) { visto[j] = 1; comp.push(j); }
      }
    }
    if (fora) for (const i of comp) arte[i] = 1;
  }
  let letras = 0, resto = 0, roido = 0, beira = 0, emenda = 0;
  for (let i = 0; i < n; i++) {
    const x = i % rw, y = (i - x) / rw;
    if (x >= x0 - 3 && x < x1 + 3 && y >= y0 - 3 && y < y1 + 3 && !arte[i]) {
      if (tinta[i]) letras++;
      if (Math.abs(d[i] - fundo) > FORTE) resto++;
    }
    if (mask[i] && arte[i] && !vao[i] && Math.abs(d[i] - a[i]) > FORTE) roido++;
    for (const j of [x + 1 < rw ? i + 1 : -1, i + rw < n ? i + rw : -1]) {
      if (j < 0 || mask[i] === mask[j] || tinta[mask[i] ? j : i]) continue;
      beira++; if (Math.abs(d[i] - d[j]) > 10) emenda++;
    }
  }
  if (resto >= MIN_RESTO_PX && resto > MAX_RESTO * letras) return { motivo: 'sobrou-texto' };
  if (roido > MAX_ROIDO) return { motivo: 'contorno-afetado' };
  if (emenda > MAX_EMENDA * beira) return { motivo: 'emenda-visivel' };
  return { fill };
}
