// Implementação 3: a mesma fala lida duas vezes. O detector clássico às vezes devolve DOIS candidatos para o mesmo balão (um aninhado ou parcial dentro
// do outro; um deles, muitas vezes, uma região larga que o modelo não validou) e cada candidato vira uma fala com o seu OCR. Resultado antes desta
// etapa: duas falas, duas traduções, dois textos desenhados um sobre o outro. Função pura: recebe as falas já lidas de UMA página.
//
// Duas falas são a mesma quando (1) as caixas se sobrepõem de verdade (a menor está ≥ 60% dentro da outra) E (2) o texto de uma está no da outra
// (as palavras de 3+ letras da menor aparecem, na ordem, na maior; palavra cortada no fim conta). Sobrepor sem repetir texto NÃO basta: "IS THERE A
// PROPHECY ABOUT" dentro da caixa de "LEARN MAGIC WITHIN A WEEK...?" são falas diferentes do mesmo balão e ficam as duas.
// A que fica é a de melhor leitura; a outra NÃO some: continua no rastro, marcada `duplicadaDe`, sem tradução (nada é traduzido duas vezes).

const area = (b) => b[2] * b[3];
const inter = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));

export const CONTIDO_MIN = 0.6;   // fração da caixa menor que precisa estar dentro da maior
export const COBERTURA_MIN = 0.7; // fração das letras (palavras de 3+) da menor que precisa aparecer na maior
const LETRAS_MIN = 3;
export const CONTIDO_FROUXO = 0.85; // a partir daqui a comparação de palavras é mais tolerante (leitura parcial do mesmo trecho)

const palavras = (t, min = LETRAS_MIN) => (String(t ?? '').toUpperCase().replace(/[’‘´`]/g, "'").match(/[A-Z']+/g) ?? []).map((w) => w.replace(/^'+|'+$/g, '')).filter((w) => w.length >= min);

// Duas leituras da mesma palavra: igual, uma com 1 letra a mais/menos/trocada (3-5 letras: 0 erros; 6+: até 1), ou uma é começo cortado da outra (≥4 letras).
function mesmaPalavra(a, b, frouxo = false) {
  if (a === b) return true;
  const [p, g] = a.length <= b.length ? [a, b] : [b, a];
  if (p.length >= (frouxo ? 3 : 4) && g.startsWith(p)) return true;
  if (p.length < (frouxo ? 5 : 6) || g.length - p.length > 1) return false;
  let i = 0, j = 0, erros = 0;
  while (i < p.length && j < g.length) {
    if (p[i] === g[j]) { i++; j++; continue; }
    if (++erros > 1) return false;
    if (p.length === g.length) { i++; j++; } else j++;
  }
  return erros + (g.length - j) + (p.length - i) <= 1;
}

// Fração das letras de `a` que aparecem, na ordem, em `b`.
// `frouxo` (fala menor quase toda dentro da caixa da maior): palavras de 2 letras contam, começo cortado de 3 letras e 1 letra errada em palavra de 5 valem.
export function cobertura(a, b, frouxo = false) {
  const A = palavras(a, frouxo ? 2 : LETRAS_MIN), B = palavras(b, frouxo ? 2 : LETRAS_MIN);
  if (!A.length) return 0;
  let k = 0, ok = 0, total = 0;
  for (const w of A) {
    total += w.length;
    for (let j = k; j < B.length; j++) if (mesmaPalavra(w, B[j], frouxo)) { ok += w.length; k = j + 1; break; }
  }
  return ok / total;
}

const letras = (t) => (String(t ?? '').match(/[A-Za-z]/g) ?? []).length;

// Pedaço cortado de outra fala: a caixa pegou desenho junto (fica grande demais para a regra de contenção) e a leitura é só a ponta das palavras
// ("HY IS ATION" ao lado de "WHY IS THE ... FORMATION"). Exige caixas que se cruzam, 2+ palavras todas dentro das da outra e ao menos uma cortada.
function pedaco(a, b) {
  const A = palavras(a.text, 2), B = palavras(b.text, 2);
  return A.length >= 2 && A.join('').length >= 7 && letras(a.text) < 0.6 * letras(b.text) && inter(a.bbox, b.bbox) > 0
    && A.every((w) => B.some((v) => v.includes(w))) && A.some((w) => !B.includes(w));
}

export function mesmaFala(a, b) {
  if (pedaco(a, b)) return { ab: 1, ba: 0 };
  if (pedaco(b, a)) return { ab: 0, ba: 1 };
  const menor = area(a.bbox) <= area(b.bbox) ? a : b, maior = menor === a ? b : a;
  if (!area(menor.bbox) || inter(menor.bbox, maior.bbox) / area(menor.bbox) < CONTIDO_MIN) return null;
  const frouxo = inter(menor.bbox, maior.bbox) / area(menor.bbox) >= CONTIDO_FROUXO;
  const f = (x, y) => Math.max(cobertura(x, y), frouxo ? cobertura(x, y, true) : 0);
  const ab = f(a.text, b.text), ba = f(b.text, a.text);
  if (Math.max(ab, ba) < COBERTURA_MIN) return null;
  return { ab, ba };
}

// falas: entradas do OCR de uma página ({ id, kind, bbox, text, status, edited, joinedWith, balloonId, confidence }).
// validados: Set com os balloonId que o modelo confirmou (desempate). qualidade(fala): nota da leitura (ocr.js `quality`).
// Devolve Map(id da duplicada → { de, motivo, cobertura }). Nunca marca fala editada à mão, costurada entre páginas ou sem texto.
export function acharDuplicatas(falas, { validados = new Set(), qualidade = () => 0 } = {}) {
  const cand = falas.filter((f) => f.status !== 'vazio' && !f.edited && !f.joinedWith && letras(f.text) >= LETRAS_MIN && f.bbox?.length === 4);
  const dup = new Map();
  const ordem = (f) => falas.indexOf(f);
  // quem fica: o que contém o texto do outro; depois o balão validado (só ele pode ser limpo: sem isso o original fica sob a tradução), salvo leitura
  // bem pior que a do outro (100 pontos de `qualidade` ≈ 1 palavra em 6 errada, ou leitura rebaixada para revisar pesa 1000 e não conta aqui)
  const semStatus = (f) => qualidade({ ...f, status: 'revisar' });
  const vence = (a, b, c) => {
    if (c.ab >= COBERTURA_MIN && c.ba < COBERTURA_MIN) return b; // todo o texto de `a` está em `b`, mas não o contrário
    if (c.ba >= COBERTURA_MIN && c.ab < COBERTURA_MIN) return a;
    const va = validados.has(a.balloonId), vb = validados.has(b.balloonId);
    if (va !== vb) { const v = va ? a : b, o = va ? b : a; if (semStatus(o) - semStatus(v) < 100) return v; }
    const dq = qualidade(a) - qualidade(b);
    if (Math.abs(dq) >= 15) return dq > 0 ? a : b;
    if ((a.confidence ?? 0) !== (b.confidence ?? 0)) return (a.confidence ?? 0) > (b.confidence ?? 0) ? a : b;
    return ordem(a) <= ordem(b) ? a : b;
  };
  for (let i = 0; i < cand.length; i++) {
    for (let j = i + 1; j < cand.length; j++) {
      const a = cand[i], b = cand[j];
      if (dup.has(a.id) || dup.has(b.id)) continue;
      const c = mesmaFala(a, b);
      if (!c) continue;
      const fica = vence(a, b, c), sai = fica === a ? b : a;
      dup.set(sai.id, { de: fica.id, motivo: 'mesma-fala-lida-duas-vezes', cobertura: Math.round(Math.max(c.ab, c.ba) * 100) / 100 });
    }
  }
  for (const v of dup.values()) for (let n = 0; dup.has(v.de) && n < 10; n++) v.de = dup.get(v.de).de; // a que "ficava" perdeu para outra: aponta para a final
  return dup;
}
