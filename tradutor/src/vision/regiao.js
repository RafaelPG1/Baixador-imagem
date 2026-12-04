// Regiões onde é permitido ler e apagar texto: dentro de um balão detectado, ou colado nele (até MARGEM px do contorno).
// Fora disso (roupa, cabelo, cenário, círculos da arte) o texto não é procurado nem apagado.
export const MARGEM = 5;

export function inPolygon([px, py], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Menor distância do ponto ao contorno do polígono.
export function distanciaAoContorno([px, py], poly) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [x1, y1] = poly[j], [x2, y2] = poly[i];
    const dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy)));
  }
  return best;
}

// O balão a que um texto (caixa [x, y, w, h]) pertence, ou null. Vale o centro da caixa dentro do polígono, ou a até `margem` px do contorno
// (texto pequeno colado no balão). O centro precisa estar dentro da imagem (W×H, quando informados). A margem NÃO é uma área de busca:
// é só a tolerância para o contorno do balão.
export function balaoDoTexto(balloons, bbox, { W = Infinity, H = Infinity, margem = MARGEM } = {}) {
  const c = [bbox[0] + bbox[2] / 2, bbox[1] + bbox[3] / 2];
  if (c[0] < 0 || c[1] < 0 || c[0] > W || c[1] > H) return null;
  // Se o centro cai dentro de mais de um polígono (um dentro do outro: balão desenhado sobre um rosto, sobre uma região clara grande),
  // o dono é o MENOR: o maior só "contém" o texto por acaso. Antes valia o primeiro da lista.
  const dentro = (balloons ?? []).filter((b) => b.polygon?.length && inPolygon(c, b.polygon));
  if (dentro.length) return dentro.reduce((m, b) => (areaPoligono(b.polygon) < areaPoligono(m.polygon) ? b : m));
  let melhor = null, dMelhor = Infinity;
  for (const b of balloons ?? []) {
    if (!b.polygon?.length) continue;
    const d = distanciaAoContorno(c, b.polygon);
    if (d <= margem && d < dMelhor) { melhor = b; dMelhor = d; }
  }
  return melhor;
}

export function areaPoligono(poly) {
  return Math.abs(poly.reduce((s, p, i) => { const q = poly[(i + 1) % poly.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
}

// Entre os balões cujo polígono contém o ponto, o menor (null se nenhum). Usado onde só vale "dentro", sem a margem.
export function menorBalaoQueContem(balloons, ponto) {
  const dentro = (balloons ?? []).filter((b) => b.polygon?.length && inPolygon(ponto, b.polygon));
  return dentro.length ? dentro.reduce((m, b) => (areaPoligono(b.polygon) < areaPoligono(m.polygon) ? b : m)) : null;
}
