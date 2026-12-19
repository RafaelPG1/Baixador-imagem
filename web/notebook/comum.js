/* Funções comuns do app do notebook: token, chamadas à API, abas, avisos. */
const T = new URLSearchParams(location.search).get('t') || (document.cookie.match(/(?:^|; )bt=([^;]*)/) || [])[1] || '';
const $ = (id) => document.getElementById(id);
const rota = (caminho, extra = '') => `${caminho}?t=${encodeURIComponent(T)}${extra}`;

async function chamar(caminho, corpo) {
  const r = await fetch(rota(caminho), {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(corpo || {})});
  let j = {};
  try { j = await r.json(); } catch (_) {}
  if (!r.ok) throw new Error(j.erro || `Erro ${r.status}`);
  return j;
}
async function ler(caminho, extra) {
  const r = await fetch(rota(caminho, extra), {cache: 'no-store'});
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

let _toast = null;
function aviso(texto) {
  const t = $('toast');
  t.textContent = texto; t.hidden = false;
  clearTimeout(_toast); _toast = setTimeout(() => { t.hidden = true; }, 3500);
}

function anexarLog(pre, linhas) {
  const noFim = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
  linhas.forEach((l) => pre.append(l + '\n'));
  if (noFim) pre.scrollTop = pre.scrollHeight;
}

function ampliar(src, alt) {
  const grande = document.createElement('img');
  grande.alt = alt; grande.src = src;
  $('ampliada').replaceChildren(grande); $('ampliada').hidden = false;
}
$('ampliada').addEventListener('click', () => { $('ampliada').hidden = true; $('ampliada').replaceChildren(); });
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') $('ampliada').click(); });

/* abas: #baixar | #biblioteca | #atualizacoes | #traducoes | #celular */
const PAGINAS = ['baixar', 'biblioteca', 'atualizacoes', 'traducoes', 'celular'];
function irPara(pagina, foco) {
  if (!PAGINAS.includes(pagina)) pagina = 'baixar';
  PAGINAS.forEach((p) => {
    $('pg-' + p).hidden = p !== pagina;
    $('aba-' + p).setAttribute('aria-selected', String(p === pagina));
    $('aba-' + p).tabIndex = p === pagina ? 0 : -1;
  });
  if (location.hash !== '#' + pagina) history.replaceState(null, '', location.pathname + location.search + '#' + pagina);
  if (foco) $('aba-' + pagina).focus();
  document.dispatchEvent(new CustomEvent('pagina', {detail: pagina}));
}
PAGINAS.forEach((p, i) => {
  $('aba-' + p).addEventListener('click', () => irPara(p));
  $('aba-' + p).addEventListener('keydown', (ev) => {
    const d = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
    if (d) { ev.preventDefault(); irPara(PAGINAS[(i + d + PAGINAS.length) % PAGINAS.length], true); }
  });
});
window.addEventListener('hashchange', () => irPara(location.hash.slice(1)));


/* Motor de tradução: uma só configuração (guardada no computador), vista na Biblioteca e na aba Traduções. */
const Motor = (() => {
  let cfg = {motor: 'local', motores: {}};
  const mudou = () => { for (const k of ['deepl', 'gemini']) delete (cfg.motores || {})[k]; document.dispatchEvent(new CustomEvent('motor-mudou', {detail: cfg})); };   // motores removidos: some mesmo se o servidor ainda os listar
  async function carregar() { try { cfg = await ler('/api/traducao/config'); mudou(); } catch (_) {} return cfg; }
  async function escolher(valor) {
    try { cfg = await chamar('/api/traducao/config', {motor: valor}); aviso('Motor de tradução salvo.'); }
    catch (e) { aviso(e.message); }
    mudou();
    return cfg;
  }
  async function escolherModo(valor) {
    try { cfg = await chamar('/api/traducao/config', {modo: valor}); aviso('Modo de tradução salvo.'); }
    catch (e) { aviso(e.message); }
    mudou();
    return cfg;
  }
  async function escolherModelo(valor) {
    try { cfg = await chamar('/api/traducao/config', {modelo: valor}); aviso('Modelo local salvo.'); }
    catch (e) { aviso(e.message); }
    mudou();
    return cfg;
  }
  async function escolherFundoTexto(valor) {
    try { cfg = await chamar('/api/traducao/config', {fundo_texto: valor}); aviso(valor ? 'Fundo atrás do texto traduzido: ligado.' : 'Fundo atrás do texto traduzido: desligado.'); }
    catch (e) { aviso(e.message); }
    mudou();
    return cfg;
  }
  async function escolherGoogleIA(valor) {
    try { cfg = await chamar('/api/traducao/config', {google_revisao_ia: valor}); aviso(valor ? 'Revisão com IA local das falas suspeitas do Google: ligada.' : 'Revisão com IA local: desligada.'); }
    catch (e) { aviso(e.message); }
    mudou();
    return cfg;
  }
  /* Confere o que o motor escolhido precisa (Ollama + modelo; motores de nuvem). Quem responde é o próprio sistema de tradução. */
  async function verificar(valor) {
    try { return await chamar('/api/traducao/verificar', {motor: valor}); }
    catch (e) { return {pronto: false, mensagem: e.message}; }
  }
  return {carregar, escolher, escolherModelo, escolherModo, escolherFundoTexto, escolherGoogleIA, verificar, get atual() { return cfg; }};
})();
