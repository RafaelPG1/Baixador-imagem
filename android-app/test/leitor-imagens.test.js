/* Fila de imagens do leitor (www/leitor-app.js), com um navegador de mentira. */
const { test } = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const CODIGO = fs.readFileSync(path.join(__dirname, '..', 'www', 'leitor-app.js'), 'utf8');
const passar = async (n = 60) => { for (let i = 0; i < n; i++) await new Promise((ok) => setTimeout(ok, 0)); };

/* monta o leitor com `paginas` figuras (página + limpeza em cada uma); devolve o que foi pedido, na ordem */
function leitor({ paginas = 20, falta = [], notebook = false, comMedidas = true } = {}) {
  const pedidos = [];
  class Img {
    constructor(figura, classe) { this.parentNode = figura; this.className = classe; this.alt = ''; this.dataset = {}; this.loading = 'lazy'; this.ouvintes = {}; }
    addEventListener(tipo, f) { (this.ouvintes[tipo] = this.ouvintes[tipo] || []).push(f); }
  }
  Object.defineProperty(Img.prototype, 'src', { configurable: true, get() { return this.arquivo || ''; }, set(v) { this.arquivo = v; setTimeout(() => (this.ouvintes.load || []).forEach((f) => f()), 0); } });
  const principal = { children: [] };
  let observador = null;
  class Observador { constructor(aviso) { this.aviso = aviso; observador = this; this.alvos = []; } observe(f) { this.alvos.push(f); } }
  const depois = (valor) => { const r = {}; setTimeout(() => { r.result = valor; r.onsuccess(); }, 0); return r; };
  const banco = { transaction: () => ({ objectStore: () => ({ get: (chave) => { const nome = chave.split('|').slice(1).join('|'); pedidos.push(nome); return depois(falta.includes(nome) ? undefined : { blob: nome }); } }) }) };
  const ambiente = {
    console, setTimeout, clearTimeout, Promise, Set, Math, Array, Object, decodeURIComponent, encodeURIComponent, Date, AbortController, Response,
    URL: Object.assign(function (a, b) { return new URL(a, b); }, { createObjectURL: (b) => 'blob:' + b }),
    URLSearchParams, location: { origin: 'https://localhost', search: '', href: 'https://localhost/leitor.html' },
    localStorage: { getItem: (k) => (notebook && k === 'baixador-conexao' ? JSON.stringify({ base: 'https://nb', chave: 'k' }) : null), setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {} }, navigator: {},
    fetch: async (u) => { pedidos.push(u.split('/c/')[1]); return { ok: true, blob: async () => u.split('/c/')[1] }; },
    indexedDB: { open: () => depois(banco) },
    HTMLImageElement: Img, IntersectionObserver: Observador,
    document: {
      querySelector: () => null, querySelectorAll: () => principal.children, getElementById: () => null, addEventListener() {},
      createElement: () => ({ setAttribute() {} }), head: { appendChild() {} },
    },
    addEventListener() {},
  };
  ambiente.window = ambiente; ambiente.parent = ambiente;
  vm.runInNewContext(CODIGO, ambiente);
  const base = '/__ler/' + (notebook ? 'o/ler/o/c/' : 'l/o%2Fc/');
  for (let k = 0; k < paginas; k++) {
    const figura = { parentNode: principal, classList: { contains: () => comMedidas } };
    const pagina = new Img(figura, ''), limpeza = new Img(figura, 'patch');
    figura.imagens = [pagina, limpeza]; figura.querySelectorAll = () => figura.imagens;
    pagina.src = base + 'p' + k; limpeza.src = base + 'limpeza%2Fl' + k;
    principal.children.push(figura);
  }
  const ver = (...indices) => observador.aviso(observador.alvos.map((f) => ({ target: f, isIntersecting: indices.includes(f.__i) })));
  return { pedidos, ambiente, figuras: principal.children, ver };
}
const paginasPedidas = (pedidos) => pedidos.filter((p) => /^p\d+$/.test(p)).map((p) => +p.slice(1));

test('capítulo baixado: todas as páginas e limpezas são carregadas sem rolar, sem "lazy", começando pela tela', async () => {
  const l = leitor({ paginas: 30 });
  await passar(200);
  assert.strictEqual(l.pedidos.length, 60);
  assert.deepStrictEqual(l.pedidos.slice(0, 4), ['p0', 'limpeza/l0', 'p1', 'limpeza/l1']);
  assert.ok(l.figuras.every((f) => f.imagens.every((i) => i.src.startsWith('blob:') && i.loading === 'eager')));
});

test('imagens ausentes não travam a fila: tentam duas vezes e as outras carregam', async () => {
  const falta = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
  const l = leitor({ paginas: 20, falta });
  await passar(200);
  assert.strictEqual(l.figuras.filter((f) => f.imagens[0].src).length, 14);
  assert.strictEqual(l.pedidos.filter((p) => p === 'p3').length, 2);
  assert.strictEqual(l.figuras[3].imagens[0].dataset.erro, '1');
});

test('retomar a leitura carrega primeiro a página de destino (e não as primeiras imagens do documento)', async () => {
  const l = leitor({ paginas: 60 });
  let pronta = false;
  l.ambiente.__carregarImagensAte(40).then(() => { pronta = true; });
  await passar(8);
  assert.deepStrictEqual(paginasPedidas(l.pedidos).slice(0, 2), [40, 41]);
  assert.ok(pronta, 'a página de destino já devia estar pronta');
  await passar(300);
  assert.strictEqual(l.pedidos.length, 120);
});

test('retomar sem medidas espera todas as páginas até o destino', async () => {
  const l = leitor({ paginas: 30, comMedidas: false });
  await l.ambiente.__carregarImagensAte(20);
  assert.ok(l.figuras.slice(0, 21).every((f) => f.imagens[0].src));
});

test('a fila acompanha a tela: depois de um salto, carrega em volta do novo lugar e no sentido da rolagem', async () => {
  const l = leitor({ paginas: 100 });
  await passar(3);
  const antes = l.pedidos.length;
  l.ver(70, 71);
  await passar(12);
  const depois = paginasPedidas(l.pedidos.slice(antes + 4));
  // em volta do novo lugar, à frente primeiro e em maior número que atrás (atrás conta em dobro)
  assert.strictEqual(depois[0], 72, 'pediu ' + depois.join());
  assert.ok(depois.every((k) => Math.abs(k - 70) <= 15), 'pediu ' + depois.join());
  assert.ok(depois.filter((k) => k > 70).length > depois.filter((k) => k < 70).length, 'pediu ' + depois.join());
});

test('capítulo lido do notebook: só uma janela em volta da página à vista', async () => {
  const l = leitor({ paginas: 60, notebook: true });
  await passar(100);
  assert.deepStrictEqual(paginasPedidas(l.pedidos).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  l.ver(20);
  await passar(100);
  assert.deepStrictEqual(paginasPedidas(l.pedidos).filter((k) => k > 8).sort((a, b) => a - b), [18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28]);
});
