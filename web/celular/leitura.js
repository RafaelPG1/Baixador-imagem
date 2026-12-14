/* Leitura pelo celular: somente leitura. Lista as obras (linhas) e abre o capítulo; sincroniza sozinha. */
let dados = {obras: [], versao: ''}, obraAberta = new URLSearchParams(location.search).get('obra');
const $ = (id) => document.getElementById(id);
const urlCap = (rel) => '/leitor?c=' + encodeURIComponent(rel);
function guardar(chave, valor) { try { localStorage.setItem(chave, valor); } catch (_) {} }
function lido(chave) { try { return localStorage.getItem(chave); } catch (_) { return null; } }
function el(tag, classe, texto) { const e = document.createElement(tag); if (classe) e.className = classe; if (texto != null) e.textContent = texto; return e; }
let _t = null;
function aviso(t) { const x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(_t); _t = setTimeout(() => { x.hidden = true; }, 3000); }

const H = Sincronia.criar(localStorage);                       // histórico local (posição e lido), sincronizado com o notebook
const enviarSync = (corpo) => fetch('/api/app/sincronia', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(corpo)}).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))));
const sincronizar = H.automatico(enviarSync, () => { if (dados.versao) desenhar(); });   // sem botões: ao abrir, ao voltar à página, ao reconectar e a cada 20 s
H.aoMudarEstado((e) => { const x = $('sync-hist'); if (x) x.textContent = Sincronia.TEXTO_ESTADO[e]; });
const urlCapa = (o) => `/api/capa?p=${encodeURIComponent(o.pasta)}&v=${o.capa_v}`;
function urlDaObra(nome) { return nome ? '/?obra=' + encodeURIComponent(nome) : '/'; }
function abrirObra(nome) { obraAberta = nome; filtroCap = ''; history.pushState(null, '', urlDaObra(nome)); desenhar(); window.scrollTo(0, 0); }
window.addEventListener('popstate', () => { obraAberta = new URLSearchParams(location.search).get('obra'); filtroCap = ''; desenhar(); });
const jaLido = (rel) => lido('lido:' + rel) === '1';
function blocoContinuar() {
  const u = H.ultima(); if (!u) return null;
  const o = dados.obras.find((x) => x.capitulos.some((c) => c.rel === u.rel)), c = o && o.capitulos.find((x) => x.rel === u.rel);
  if (!c) return null;
  const b = el('div', 'bib-continuar'); b.append(el('span', '', `Continuar lendo: ${o.nome} — ${c.rotulo} (página ${u.p} de ${u.n})`));
  const bt = el('button', 'btn principal pequeno', 'Continuar'); bt.type = 'button'; bt.addEventListener('click', () => abrir(o, c)); b.append(bt);
  return b;
}
function abrir(o, c) { guardar('ultimo:' + o.nome, c.rel); location.href = urlCap(c.rel); }
function continuar(o) {
  const rel = lido('ultimo:' + o.nome);
  const atual = o.capitulos.find((c) => c.rel === rel);
  if (!atual) return o.capitulos[0];
  const i = o.capitulos.indexOf(atual);
  return jaLido(atual.rel) && o.capitulos[i + 1] ? o.capitulos[i + 1] : atual;     // terminou o último que abriu: segue para o próximo da lista (pula números que faltam)
}

const ICO = {ler: '<path d="M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/>', voltar: '<path d="m15 18-6-6 6-6"/>'};
const ic = (n) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICO[n]}</svg>`;
const norm = (t) => (t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const corDe = (o) => String(o.cor == null ? 0 : o.cor);
let filtro = '', filtroCap = '', maisNovoPrimeiro = lido('ordem') !== 'antigos';
function numCap(c) { const n = parseFloat(c.numero); return Number.isFinite(n) && String(c.numero).trim() !== '' ? n : null; }
function agrupar(faltando) {
  const r = []; let ini = null, fim = null;
  (faltando || []).slice().sort((x, y) => x - y).forEach((n) => {
    if (ini !== null && n === fim + 1) fim = n; else { if (ini !== null) r.push(ini === fim ? String(ini) : ini + '–' + fim); ini = fim = n; }
  });
  if (ini !== null) r.push(ini === fim ? String(ini) : ini + '–' + fim);
  return r;
}

function cartaoObra(o) {
  const b = Diagrama.cartao(o, urlCapa, (x) => abrirObra(x.nome));
  const n = o.capitulos.length, feitas = o.capitulos.filter((c) => c.traduzido).length;
  const meta = el('span', 'capa-meta');
  const nome = b.querySelector('.capa-nome'); nome.remove();
  const tr = el('span', 'capa-trilho'); const barra = el('i'); barra.style.width = (n ? Math.round(feitas / n * 100) : 0) + '%'; tr.append(barra);
  meta.append(nome, el('span', 'capa-sub', `${n} capítulo${n === 1 ? '' : 's'}${feitas ? ' · ' + feitas + ' traduzido' + (feitas === 1 ? '' : 's') : ''}`), tr);
  b.append(meta);
  return b;
}

function desenharObra(o) {
  const ultimo = lido('ultimo:' + o.nome);
  const raiz = el('div', 'bib-obra obra-pagina');
  const ficha = el('aside', 'bib-ficha'); ficha.dataset.cor = corDe(o);
  const volta = el('button', 'obra-volta'); volta.type = 'button'; volta.innerHTML = ic('voltar') + '<span>Biblioteca</span>'; volta.setAttribute('aria-label', 'Voltar para a biblioteca');
  volta.addEventListener('click', () => abrirObra(null));
  const hero = el('header', 'obra-hero');
  const capa = el('div', 'obra-hero-capa');
  const inicial = () => capa.append(el('span', 'capa-inicial', (o.nome.trim()[0] || '?').toUpperCase()));
  if (o.capa) { const f = el('img'); f.alt = ''; f.decoding = 'async'; f.src = urlCapa(o); f.addEventListener('error', () => { f.remove(); inicial(); }); capa.append(f); } else inicial();
  const nome = el('h2', 'obra-hero-nome', o.nome); const res = el('p', 'obra-hero-resumo', Diagrama.resumo(o));
  const feitas = o.capitulos.filter((c) => c.traduzido).length;
  const prog = el('div', 'bib-progresso'); const tr = el('div', 'capa-trilho'); const barra = el('i'); barra.style.width = (o.capitulos.length ? Math.round(feitas / o.capitulos.length * 100) : 0) + '%'; tr.append(barra); prog.append(tr);
  const ler = el('button', 'btn principal'); ler.type = 'button'; ler.innerHTML = ic('ler');
  ler.append(el('span', '', ultimo && o.capitulos.some((c) => c.rel === ultimo) ? 'Continuar' : 'Ler'));
  ler.addEventListener('click', () => abrir(o, continuar(o)));
  const acoes = el('div', 'obra-hero-acoes'); if (o.capitulos.length) acoes.append(ler);   // sem capítulos (esperando os novos): sem botão de ler
  hero.append(capa, nome, res, prog, acoes);
  ficha.append(volta, hero);

  const lista = el('section', 'bib-lista'); lista.dataset.cor = corDe(o);
  const cab = el('div', 'bib-lista-cab'); cab.append(el('h3', '', 'Capítulos'));
  const ordem = el('button', 'bib-ordem', maisNovoPrimeiro ? 'Mais novos primeiro' : 'Mais antigos primeiro'); ordem.type = 'button';
  ordem.addEventListener('click', () => { maisNovoPrimeiro = !maisNovoPrimeiro; guardar('ordem', maisNovoPrimeiro ? 'novos' : 'antigos'); desenhar(); });
  let ulRef = null;
  cab.append(Diagrama.campoBusca(filtroCap, (v) => { filtroCap = v; if (ulRef) Diagrama.filtrar(ulRef, v); }), ordem);
  const itens = o.capitulos.map((c, i) => ({tipo: 'cap', c, i, n: numCap(c)}));
  agrupar(o.faltando).forEach((g) => itens.push({tipo: 'falta', g, n: parseFloat(g)}));
  itens.sort((x, y) => (((y.n !== null && x.n !== null) ? y.n - x.n : 0) || ((y.i || 0) - (x.i || 0))) * (maisNovoPrimeiro ? 1 : -1));
  const ul = el('ul', 'bib-trilho');
  itens.forEach((it) => {
    const li = el('li', 'bib-est');
    if (it.tipo === 'falta') { li.classList.add('falta'); li.textContent = 'Faltam na biblioteca: ' + it.g; ul.append(li); return; }
    const c = it.c, temNum = c.numero != null && c.numero !== '';
    li._cap = c; if (jaLido(c.rel)) li.classList.add('lido');
    li.classList.add(c.traduzido ? 't-pronto' : 't-pend'); if (ultimo === c.rel) li.classList.add('sel');
    const b = el('button', 'cap-item'); b.type = 'button'; b.dataset.rel = c.rel;
    const l1 = el('span', 'cap-l1'); l1.append(el('span', 'cap-num', temNum ? 'Cap. ' + c.numero : c.rotulo));
    if (c.titulo && temNum) l1.append(el('span', 'cap-sep', '·'), el('span', 'cap-titulo', c.titulo));
    const l2 = el('span', 'cap-l2'); l2.append(`${c.imagens} imagem${c.imagens === 1 ? '' : 's'} · `, el('span', 'cap-estado ' + (c.traduzido ? (c.incompleta ? 'aviso' : 'ok') : ''), c.traduzido ? (c.incompleta ? `Incompleto · ${c.incompleta} sem tradução` : 'Traduzido') : 'Sem tradução'));
    if (jaLido(c.rel)) l2.append(' · ', el('span', 'cap-estado lido', 'Lido'));
    if (ultimo === c.rel && !jaLido(c.rel)) l2.append(' · ', el('span', 'cap-estado ativo', 'Parou aqui'));
    b.append(l1, l2); b.addEventListener('click', () => abrir(o, c));
    li.append(b); ul.append(li);
  });
  ulRef = ul; if (filtroCap.trim()) Diagrama.filtrar(ul, filtroCap);
  lista.append(cab, ul);
  raiz.append(ficha, lista);
  return raiz;
}

/* o redesenho recria o DOM: guarda e devolve a rolagem da ficha e da lista de capítulos */
function rolagens() { return ['.bib-ficha', '.bib-trilho'].map((q) => { const e = document.querySelector(q); return e ? e.scrollTop : 0; }); }
function devolverRolagens(r) { ['.bib-ficha', '.bib-trilho'].forEach((q, i) => { const e = document.querySelector(q); if (e && r[i]) e.scrollTop = r[i]; }); }

function desenhar() {
  const obra = obraAberta && dados.obras.find((o) => o.nome === obraAberta);
  const caixa = $('linhas');
  const rol = rolagens();
  const focoBusca = document.activeElement && document.activeElement.id === 'bib-busca-cap';
  $('bib-conta').textContent = dados.obras.length && !obra ? `${dados.obras.length} obra${dados.obras.length === 1 ? '' : 's'}` : '';
  $('bib-barra').hidden = !!obra || !dados.obras.length;
  if (!dados.obras.length) {
    const v = el('div', 'vazio'); v.append(el('strong', '', 'Nada para ler ainda'), el('span', '', 'Quando o notebook baixar um capítulo, ele aparece aqui sozinho.'));
    caixa.className = 'linhas'; caixa.replaceChildren(v);
  } else if (obra) {
    caixa.className = 'linhas'; caixa.replaceChildren(desenharObra(obra));
  } else {
    const visiveis = dados.obras.filter((o) => !filtro || norm(o.nome).includes(norm(filtro)));
    caixa.className = visiveis.length ? 'capas' : 'linhas';
    const continuar = !filtro && blocoContinuar();
    caixa.replaceChildren(...(continuar ? [continuar] : []), ...(visiveis.length ? visiveis.map(cartaoObra) : [el('p', 'bib-vazio-filtro', `Nenhuma obra com “${filtro}”.`)]));
  }
  devolverRolagens(rol);
  if (focoBusca) { const i = $('bib-busca-cap'); if (i) { i.focus({preventScroll: true}); i.setSelectionRange(i.value.length, i.value.length); } }
}
$('bib-filtro').addEventListener('input', () => { filtro = $('bib-filtro').value.trim(); desenhar(); });

/* ---- modo privado: este aparelho abre com a senha do notebook (SENHA_PRIVADO); o servidor devolve um cookie só deste aparelho. O notebook aberto não abre o celular. */
let priv = {configurado: false, aberto: false, restante: 0, fim: 0};
const rotuloPriv = () => { const b = $('privado-btn'); b.hidden = !priv.configurado; b.setAttribute('aria-pressed', String(priv.aberto)); b.querySelector('span').textContent = priv.aberto ? `Privado aberto · ${Math.max(1, Math.ceil((priv.fim - Date.now()) / 60000))} min` : 'Privado'; b.title = priv.aberto ? 'Fechar o modo privado neste aparelho' : 'Mostrar as obras privadas (pede a senha)'; };
async function lerPrivado() {
  try { const j = await (await fetch('/api/app/privado', {cache: 'no-store'})).json(); priv = {configurado: !!j.configurado, aberto: !!j.aberto, restante: j.restante || 0, fim: Date.now() + (j.restante || 0) * 1000}; } catch (_) { return; }
  rotuloPriv();
}
async function postarPrivado(rota, corpo) { return (await fetch('/api/app/privado/' + rota, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(corpo || {})})).json(); }
async function alternarPrivado() {
  await lerPrivado();
  if (priv.aberto) { await postarPrivado('fechar'); await lerPrivado(); return carregar().catch(() => {}); }
  let erro = '';
  for (;;) {                                                   // senha errada: a janela reabre com o motivo, até acertar ou cancelar
    const senha = await Dialogo.perguntar(erro || 'As obras privadas ficam ocultas até você digitar a senha.', {titulo: 'Abrir modo privado', rotulo: 'Senha', senha: true, ok: 'Abrir'});
    if (senha == null) return;
    let j; try { j = await postarPrivado('abrir', {senha}); } catch (_) { j = {ok: false, erro: 'Sem conexão com o notebook.'}; }
    if (j.ok) { await lerPrivado(); return carregar().catch(() => {}); }
    erro = j.erro || 'Senha incorreta.';
  }
}
$('privado-btn').addEventListener('click', alternarPrivado);

/* ---- pesquisa nas traduções (a mesma da biblioteca do notebook) ---- */
let buscaDlg = null, buscaSeq = 0, buscaT = 0;
function trecho(s) { const p = el('span'); String(s).split(/(\[[^\]]*\])/).forEach((x) => { if (/^\[.*\]$/.test(x)) p.append(Object.assign(el('mark'), {textContent: x.slice(1, -1)})); else p.append(document.createTextNode(x)); }); return p; }
function abrirBusca() {
  if (!buscaDlg) {
    buscaDlg = el('dialog'); buscaDlg.id = 'busca-dlg';
    const corpo = el('div', 'corpo'), cab = el('header'), x = el('button', 'btn', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Fechar'); x.addEventListener('click', () => buscaDlg.close());
    cab.append(el('h3', '', 'Pesquisar nas traduções'), x);
    const caixa = el('input'); caixa.type = 'search'; caixa.placeholder = 'Texto da fala traduzida'; caixa.setAttribute('aria-label', 'Texto a pesquisar'); caixa.autocomplete = 'off';
    const sel = el('select'); sel.setAttribute('aria-label', 'Limitar a uma obra');
    const msg = el('p', 'suave'); msg.setAttribute('role', 'status'); const res = el('div', 'res');
    async function buscar() {
      const q = caixa.value.trim(), eu = ++buscaSeq;
      if (q.length < 2) { res.replaceChildren(); msg.textContent = 'Digite ao menos 2 letras.'; return; }
      msg.textContent = 'Pesquisando…';
      try {
        const r = await fetch('/api/busca?q=' + encodeURIComponent(q) + (sel.value ? '&obra=' + encodeURIComponent(sel.value) : ''), {cache: 'no-store'});
        if (!r.ok) throw new Error('Não foi possível pesquisar agora.');
        const j = await r.json(); if (eu !== buscaSeq) return;
        msg.textContent = j.resultados.length ? `${j.resultados.length} resultado(s)${j.resultados.length >= 50 ? ' (os 50 mais relevantes)' : ''}.` : 'Nada encontrado.';
        res.replaceChildren(...j.resultados.map((x) => {
          const b = el('button'); b.type = 'button';
          const info = el('div'); info.append(el('strong', '', `${x.obra} — ${x.rotulo}`), el('div', 'suave', `página ${x.pagina}`), trecho(x.trecho)); b.append(info);
          b.addEventListener('click', () => { location.href = urlCap(x.rel) + '&pagina=' + x.pagina + '&inicio=1'; });
          return b;
        }));
      } catch (e) { if (eu === buscaSeq) msg.textContent = e.message; }
    }
    caixa.addEventListener('input', () => { clearTimeout(buscaT); buscaT = setTimeout(buscar, 300); }); sel.addEventListener('change', buscar);
    corpo.append(cab, caixa, sel, msg, res); buscaDlg.append(corpo); document.body.append(buscaDlg);
    buscaDlg.addEventListener('click', (e) => { if (e.target === buscaDlg) buscaDlg.close(); });
    buscaDlg._sel = sel;
  }
  buscaDlg._sel.replaceChildren(Object.assign(el('option'), {value: '', textContent: 'Todas as obras'}), ...dados.obras.map((o) => Object.assign(el('option'), {value: o.nome, textContent: o.nome})));
  buscaDlg.showModal(); buscaDlg.querySelector('input').focus();
}
$('busca-btn').addEventListener('click', abrirBusca);

function chip(texto, classe) { $('sync').textContent = texto; $('sync').className = 'chip ' + classe; }

async function carregar() {
  const r = await fetch('/api/biblioteca', {cache: 'no-store'});
  if (r.status === 401 || r.status === 403) { chip('Sem acesso', 'erro'); throw new Error('acesso'); }
  const novo = await r.json();
  const primeira = !dados.versao;
  const antes = dados.obras.reduce((n, o) => n + o.capitulos.length, 0);
  dados = novo;
  if (obraAberta && !dados.obras.some((o) => o.nome === obraAberta)) obraAberta = null;
  desenhar();
  const agora = dados.obras.reduce((n, o) => n + o.capitulos.length, 0);
  if (!primeira && agora > antes) aviso(agora - antes === 1 ? 'Novo capítulo disponível' : `${agora - antes} capítulos novos`);
}

async function vigiar() {
  if (priv.aberto && Date.now() >= priv.fim) { await lerPrivado(); await carregar().catch(() => {}); }   // o modo privado fechou sozinho: as obras privadas somem da lista
  else if (priv.aberto) rotuloPriv();
  if (!document.hidden) {
    try {
      const r = await fetch('/api/versao', {cache: 'no-store'});
      if (!r.ok) throw new Error(String(r.status));
      const v = (await r.json()).versao;
      if (v !== dados.versao) await carregar();
      chip('Atualizado', 'ok');
    } catch (e) { if (e.message !== 'acesso') chip('Sem conexão com o notebook', 'erro'); }
  }
  setTimeout(vigiar, 3000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) vigiar_agora(); });
function vigiar_agora() { fetch('/api/versao', {cache: 'no-store'}).then((r) => r.json()).then((j) => { if (j.versao !== dados.versao) carregar(); chip('Atualizado', 'ok'); }).catch(() => chip('Sem conexão com o notebook', 'erro')); }
window.addEventListener('pageshow', () => { desenhar(); });
lerPrivado().then(() => carregar().catch(() => {})).finally(() => { vigiar(); });
