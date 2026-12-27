/* Aba "Biblioteca": obras como linhas, capítulos como estações; ler, traduzir e organizar (só no notebook). */
let hist = {posicoes: {}, ultima: null}, tamanhos = {}, bib = {obras: [], versao: ''}, obraAberta = new URLSearchParams(location.search).get('obra'), escolhido = null, tradLog = 0, tradRodando = false, prontosVistos = 0;
const urlLeitor = (rel) => `/leitor?c=${encodeURIComponent(rel)}&t=${encodeURIComponent(T)}`;
const corDe = (o) => String(o.cor);
const urlCapa = (o) => rota('/api/capa', `&p=${encodeURIComponent(o.pasta)}&v=${o.capa_v}`);
function urlDaObra(nome) { const p = new URLSearchParams(location.search); if (nome) p.set('obra', nome); else p.delete('obra'); return `${location.pathname}?${p}#biblioteca`; }
let modoSel = null;                                  // seleção de capítulos (exportar, retraduzir, excluir): {sel:Set, de, ate}
function abrirObra(nome) { escopoTrad = 'obra'; obraAberta = nome; escolhido = null; modoSel = null; filtroCap = ''; history.pushState(null, '', urlDaObra(nome)); desenhar(); window.scrollTo(0, 0); }
window.addEventListener('popstate', () => { obraAberta = new URLSearchParams(location.search).get('obra'); escolhido = null; modoSel = null; filtroCap = ''; desenhar(); });

function el(tag, classe, texto) { const e = document.createElement(tag); if (classe) e.className = classe; if (texto != null) e.textContent = texto; return e; }
function botao(texto, classe, aoClicar) { const b = el('button', 'btn ' + (classe || ''), texto); b.type = 'button'; b.addEventListener('click', aoClicar); return b; }
function achar(rel) {
  for (const o of bib.obras) for (const c of o.capitulos) if (c.rel === rel) return {obra: o, cap: c};
  return null;
}
function tamanhoLegivel(b) { return b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : b >= 1048576 ? Math.round(b / 1048576) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB'; }
async function acao(caminho, corpo, ok) {
  try { const r = await chamar(caminho, corpo); if (ok) aviso(ok(r)); return r; }
  catch (e) { aviso(e.message); return null; }
}

function lerCapitulo(c) { window.open(urlLeitor(c.rel), '_blank', 'noopener'); }
function carregarHistorico() { return ler('/api/historico').then((h) => { if (JSON.stringify(h.ultima) !== JSON.stringify(hist.ultima)) { hist = h; desenhar(); } else hist = h; }).catch(() => {}); }
function lerObra(o) {
  if (!o.capitulos.length) return;                                              // obra sem capítulos (esperando os novos): nada para ler
  // 1º) o capítulo que você selecionou nesta obra; 2º) o primeiro liberado (traduzido) ainda não lido; 3º) o último liberado; 4º) o último baixado.
  const sel = escolhido && o.capitulos.find((c) => c.rel === escolhido);
  const liberados = o.capitulos.filter((c) => c.traduzido);
  const proximo = liberados.find((c) => !c.lido);                               // 2º) o primeiro liberado que você ainda não leu
  lerCapitulo(sel || proximo || (liberados.length ? liberados : o.capitulos).slice(-1)[0]);
}

/* ---------- ícones (um só traço) e menus ---------- */
const ICO = {
  ler: '<path d="M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2z"/><path d="M4 19V5"/>',
  traduzir: '<path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>',
  mais: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
  seta: '<path d="m6 9 6 6 6-6"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>',
  atualizar: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  imagem: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-4-4-9 9"/>',
  nome: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  pasta: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  lixo: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/>',
  ajuste: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3"/><path d="M1 14h6M9 8h6M17 16h6"/>',
  voltar: '<path d="m15 18-6-6 6-6"/>',
  baixar: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 21h16"/>',
};
const ic = (nome) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICO[nome]}</svg>`;
function comIcone(nome, texto, classe) { const b = botao('', classe); b.innerHTML = ic(nome); b.append(el('span', '', texto)); return b; }
function itemMenu(nome, texto, classe, aoClicar) { const b = el('button', 'bib-item ' + (classe || '')); b.type = 'button'; b.innerHTML = ic(nome); b.append(el('span', '', texto)); b.addEventListener('click', aoClicar); return b; }

/* menus suspensos (botão + painel): fecham com Esc, clique fora ou ao escolher; um por vez */
let menuAberto = null;
function fecharMenu(voltarFoco) {
  if (!menuAberto) return;
  const {btn, painel} = menuAberto; painel.hidden = true; btn.setAttribute('aria-expanded', 'false');
  if (voltarFoco) btn.focus();
  menuAberto = null;
}
/* se o painel não cabe embaixo do botão: abre para cima (quando há espaço) ou rola a página só o necessário para ele aparecer inteiro */
function posicionarPainel(btn, painel) {
  painel.classList.remove('acima');
  if (painel.id === 'bib-tr-painel') {                   // na obra abre sempre para cima (CSS): limita à altura livre entre o topo e o botão
    painel.style.maxHeight = painel.style.bottom = '';
    if (btn.closest('.bib-ficha')) {
      const topo = document.querySelector('.topo'), zoom = btn.getBoundingClientRect().width / btn.offsetWidth || 1;
      const teto = Math.max(0, topo ? topo.getBoundingClientRect().bottom : 0);
      const acima = (btn.getBoundingClientRect().top - teto) / zoom - 16, tela = (window.innerHeight - teto) / zoom - 16;
      painel.style.maxHeight = tela + 'px';
      const sobra = painel.offsetHeight - acima;          // não coube acima do botão: desce por cima dele, sem passar da tela
      if (sobra > 0) painel.style.bottom = `calc(100% + ${8 - sobra}px)`;
      return;
    }
  }
  const r = painel.getBoundingClientRect(); if (r.bottom <= window.innerHeight - 8) return;
  const topo = document.querySelector('.topo'), limite = topo ? topo.getBoundingClientRect().bottom : 0;
  if (btn.getBoundingClientRect().top - 8 - r.height >= limite + 8) { painel.classList.add('acima'); return; }
  painel.scrollIntoView({block: 'nearest', behavior: 'smooth'});
}
function ligarMenu(btn, painel) {
  btn.setAttribute('aria-expanded', 'false');
  btn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const abrir = painel.hidden;
    fecharMenu(false);
    if (abrir) { painel.hidden = false; btn.setAttribute('aria-expanded', 'true'); menuAberto = {btn, painel}; posicionarPainel(btn, painel); const f = painel.querySelector('select, button:not(:disabled), input'); if (f && ev.detail === 0) f.focus(); }
  });
  painel.addEventListener('click', (ev) => { if (ev.target.closest('.bib-item') || ev.target.closest('.bib-pop-acoes button')) fecharMenu(false); });
}
document.addEventListener('click', (ev) => { if (menuAberto && !menuAberto.painel.contains(ev.target)) fecharMenu(false); });
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || $('pg-biblioteca').hidden) return;
  if (menuAberto) { fecharMenu(true); return; }
  if (escolhido) fecharDetalhe();
});
ligarMenu($('bib-tr-btn'), $('bib-tr-painel'));
ligarMenu($('bib-mais-btn'), $('bib-mais-painel'));

/* ---------- capítulo: lista (trilho de estações) e painel lateral ---------- */
/* preferências em cookie: o servidor abre numa porta diferente a cada vez e o localStorage não sobrevive a isso; o cookie vale para 127.0.0.1 em qualquer porta */
const lerPref = (k) => (document.cookie.match(new RegExp('(?:^|; )' + k + '=([^;]*)')) || [])[1] || '';
function gravarPref(k, v) { document.cookie = `${k}=${v}; max-age=${v ? 34560000 : 0}; path=/; SameSite=Strict`; }
let ocultarVazias = lerPref('bib-ocultar-vazias') === '1';
let filtro = '', filtroCap = '', maisNovoPrimeiro = true, fila = {}, ultimoPainel = '';
const norm = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const numCap = (c) => { const n = parseFloat(c.numero); return Number.isFinite(n) && String(c.numero).trim() !== '' ? n : null; };
function agrupar(nums) {
  const r = []; let ini = null, fim = null;
  (nums || []).slice().sort((x, y) => x - y).forEach((n) => {
    if (ini !== null && n === fim + 1) fim = n; else { if (ini !== null) r.push(ini === fim ? String(ini) : ini + '–' + fim); ini = fim = n; }
  });
  if (ini !== null) r.push(ini === fim ? String(ini) : ini + '–' + fim);
  return r;
}
const naFila = (c) => !!fila[c.rel] && (['fila', 'traduzindo', 'interrompido'].includes(fila[c.rel].estado) || (fila[c.rel].estado === 'aguardando' && motorComTextos()));   // tradução em curso/interrompida, ou textos já preparados (só no motor web, como o servidor): não é "pendente"
function estadoDoCapitulo(c) {
  const f = fila[c.rel];
  if (f) {
    if (f.estado === 'traduzindo') return {classe: 'ativo', t: `Traduzindo${f.total ? ' ' + Math.floor((f.feitas || 0) / f.total * 100) + '%' : '…'}`, linha: 'andando'};
    if (f.estado === 'fila') return {classe: 'ativo', t: 'Na fila', linha: 'fila'};
    if (f.estado === 'falhou') return {classe: 'erro', t: 'Falhou', linha: 'pend'};
  }
  if (f && f.estado === 'aguardando') return {classe: 'aviso', t: 'Textos preparados · aguardando a IA', linha: 'pend'};
  if (f && f.estado === 'interrompido') return {classe: 'aviso', t: 'Interrompido · retome na aba Traduções', linha: 'pend'};
  if (c.baixa_incompleta) return {classe: 'erro', t: 'Download incompleto · apague e baixe de novo', linha: 'pend'};
  if (c.traduzido && c.incompleta) return {classe: 'aviso', t: `Incompleto · ${c.incompleta} fala${c.incompleta === 1 ? '' : 's'} sem tradução`, linha: 'pronto'};
  if (c.traduzido && c.revisar) return {classe: 'ok', t: `Traduzido · ${c.revisar} a revisar`, linha: 'pronto'};
  return c.traduzido ? {classe: 'ok', t: 'Traduzido', linha: 'pronto'} : {classe: '', t: 'Sem tradução', linha: 'pend'};
}
function escolherCapitulo(c) { escolhido = c.rel; ultimoPainel = ''; desenhar(); focarPainel(); }
function fecharDetalhe() {
  const rel = escolhido; escolhido = null; ultimoPainel = ''; desenhar();
  const b = rel && document.querySelector(`.cap-item[data-rel="${CSS.escape(rel)}"]`); if (b) b.focus();
}
function focarPainel() { const h = $('bib-detalhe').querySelector('h3'); if (h) h.focus({preventScroll: true}); }

function baixarExportacao(params) {
  const a = document.createElement('a'); a.href = rota('/api/exportar', params); a.download = ''; document.body.append(a); a.click(); a.remove();
  aviso('Preparando o arquivo do app… o download começa em instantes (pode demorar com muitas imagens).');
}
function nomeCap(c) { return c.numero != null && c.numero !== '' ? 'Cap. ' + c.numero : c.rotulo; }
async function excluirCapitulos(o, caps) {
  const lista = caps.map(nomeCap), mostra = lista.length > 40 ? lista.slice(0, 40).join(', ') + ` … e mais ${lista.length - 40}` : lista.join(', ');
  const trad = caps.filter((c) => c.traduzido).length;
  if (!await Dialogo.confirmar(`Excluir ${caps.length === 1 ? 'este capítulo' : caps.length + ' capítulos'} de “${o.nome}”?\n\n${mostra}\n\nEles vão para a Lixeira (Mais ações → Lixeira), com imagens${trad ? ' e traduções' : ''}, e podem ser restaurados por 14 dias. Os outros capítulos e a obra ficam.`, {titulo: 'Excluir capítulos', ok: 'Excluir', perigo: true})) return;
  const r = await acao('/api/biblioteca/capitulos/excluir', {obra: o.nome, rels: caps.map((c) => c.rel)}, (x) => `${x.apagados.length} capítulo(s) movido(s) para a Lixeira.` + (x.erros.length ? ` Falhou: ${x.erros.join('; ')}` : ''));
  if (r) { modoSel = null; escolhido = null; ultimoPainel = ''; carregar(); }
}

function desenharBarraSelecao(o) {
  const barra = el('div', 'bib-selecao');
  const marcados = o.capitulos.filter((c) => modoSel.sel.has(c.rel)), n = marcados.length, trad = marcados.filter((c) => c.traduzido);
  const todos = botao(n === o.capitulos.length ? 'Limpar' : 'Selecionar todos', 'pequeno', () => { modoSel.sel = n === o.capitulos.length ? new Set() : new Set(o.capitulos.map((c) => c.rel)); desenhar(); });
  const cancela = botao('Cancelar', 'pequeno', () => { modoSel = null; desenhar(); });
  const topo = el('div', 'bib-sel-topo'); topo.append(el('strong', 'num', `${n} selecionado${n === 1 ? '' : 's'}`), todos, cancela);
  const acao1 = (texto, classe, vale, aoClicar) => { const b = botao(texto, 'pequeno ' + classe, aoClicar); b.disabled = !vale; return b; };
  const acoes = el('div', 'bib-sel-acoes');
  acoes.append(
    acao1('Exportar para o app', '', n, () => { modoSel = null; baixarExportacao(marcados.map((c) => '&rel=' + encodeURIComponent(c.rel)).join('')); desenhar(); }),
    acao1(`Retraduzir${trad.length ? ' ' + trad.length : ''}`, '', trad.length, async () => {
      if (!await Dialogo.confirmar(`Retraduzir ${trad.length} capítulo(s) de “${o.nome}”?\n\nCada tradução atual só é substituída quando a nova terminar; se a nova falhar ou for cancelada, a atual continua valendo.`, {titulo: 'Retraduzir', ok: 'Retraduzir'})) return;
      modoSel = null;
      await traduzir({rels: trad.map((c) => c.rel)}); desenhar();
    }),
    acao1(`Excluir tradução${trad.length ? ' (' + trad.length + ')' : ''}`, 'perigo', trad.length, async () => {
      if (!await Dialogo.confirmar(`Excluir ${trad.length === 1 ? 'a tradução de 1 capítulo' : 'as traduções de ' + trad.length + ' capítulos'} de “${o.nome}”?\n\nAs imagens originais ficam. Isto não pode ser desfeito.`, {titulo: 'Excluir traduções', ok: 'Excluir', perigo: true})) return;
      let feitas = 0;
      for (const c of trad) { if (!await acao('/api/traducao/excluir', {rel: c.rel})) break; feitas++; }
      if (feitas) aviso(`${feitas} tradução(ões) excluída(s).`);
      modoSel = null; carregar();
    }),
    acao1(`Excluir capítulo${n > 1 ? 's (' + n + ')' : ''}`, 'perigo', n, () => excluirCapitulos(o, marcados)));
  barra.append(topo, acoes);
  {                                                       // marca um intervalo pelo número do capítulo (existentes entre os dois; sem número ficam de fora)
    const campo = (id, rot, chave) => { const i = el('input'); i.type = 'text'; i.id = id; i.inputMode = 'decimal'; i.maxLength = 7; i.value = modoSel[chave] || ''; i.setAttribute('aria-label', rot); i.placeholder = rot;
      i.addEventListener('input', () => { modoSel[chave] = i.value; }); i.addEventListener('keydown', (e) => { if (e.key === 'Enter') marcar(); }); return i; };
    const marcar = () => {
      const v = (t) => parseFloat(String(t || '').replace(',', '.'));
      const de = v(modoSel.de), ate = modoSel.ate ? v(modoSel.ate) : de;                    // só o inicial = um capítulo
      if (!Number.isFinite(de) || !Number.isFinite(ate)) { aviso('Informe o número inicial (e o final, se for um intervalo).'); return; }
      if (de > ate) { aviso('O número inicial é maior que o final.'); return; }
      const achados = o.capitulos.filter((c) => { const x = numCap(c); return x !== null && x >= de && x <= ate; });
      if (!achados.length) { aviso(`Nenhum capítulo entre ${de} e ${ate}.`); return; }
      achados.forEach((c) => modoSel.sel.add(c.rel)); desenhar();
    };
    const faixa = el('div', 'bib-intervalo');
    faixa.append(el('span', 'nota', 'Intervalo: do cap.'), campo('bib-sel-de', 'inicial', 'de'), el('span', 'nota', 'ao'), campo('bib-sel-ate', 'final', 'ate'), botao('Marcar', 'pequeno', marcar));
    barra.append(faixa);
  }
  return barra;
}

function desenharLista(o) {
  const sec = el('section', 'bib-lista'); sec.dataset.cor = corDe(o);
  const cab = el('div', 'bib-lista-cab'); cab.append(el('h3', '', 'Capítulos'));
  const ordem = botao(maisNovoPrimeiro ? 'Mais novos primeiro' : 'Mais antigos primeiro', 'bib-ordem', () => { maisNovoPrimeiro = !maisNovoPrimeiro; desenhar(); });
  ordem.classList.remove('btn');
  let ulRef = null;
  cab.append(Diagrama.campoBusca(filtroCap, (v) => { filtroCap = v; if (ulRef) Diagrama.filtrar(ulRef, v); }), ordem);
  const barraSel = modoSel ? desenharBarraSelecao(o) : null;
  if (!modoSel && o.capitulos.length) cab.append(botao('Selecionar', 'pequeno bib-selecionar', () => { escolhido = null; modoSel = {sel: new Set(), de: '', ate: ''}; desenhar(); }));
  const itens = o.capitulos.map((c, i) => ({tipo: 'cap', c, i, n: numCap(c)}));
  agrupar(o.faltando).forEach((g) => itens.push({tipo: 'falta', g, n: parseFloat(g)}));
  itens.sort((x, y) => (((y.n !== null && x.n !== null) ? y.n - x.n : 0) || ((y.i || 0) - (x.i || 0))) * (maisNovoPrimeiro ? 1 : -1));
  const ul = el('ul', 'bib-trilho');
  itens.forEach((it) => {
    const li = el('li', 'bib-est');
    if (it.tipo === 'falta') { li.classList.add('falta'); li.textContent = 'Faltam na biblioteca: ' + it.g; ul.append(li); return; }
    const c = it.c, est = estadoDoCapitulo(c), temNum = c.numero != null && c.numero !== '';
    li._cap = c; li.classList.add('t-' + est.linha); if (c.lido) li.classList.add('lido'); if (escolhido === c.rel) li.classList.add('sel');
    const b = el('button', 'cap-item' + (escolhido === c.rel ? ' atual' : '')); b.type = 'button'; b.dataset.rel = c.rel;
    b.setAttribute('aria-pressed', String(escolhido === c.rel));
    const l1 = el('span', 'cap-l1'); l1.append(el('span', 'cap-num', temNum ? 'Cap. ' + c.numero : c.rotulo));
    if (c.titulo && temNum) l1.append(el('span', 'cap-sep', '·'), el('span', 'cap-titulo', c.titulo));
    const l2 = el('span', 'cap-l2'); const estado = el('span', 'cap-estado ' + est.classe, est.t);
    l2.append(`${c.imagens} ${c.imagens === 1 ? 'imagem' : 'imagens'} · `, estado);
    if (c.lido) l2.append(' · ', el('span', 'cap-estado lido', 'Lido'));
    if (modoSel) {
      const marcado = modoSel.sel.has(c.rel);
      l1.prepend(el('span', 'cap-check', marcado ? '☑' : '☐'));
      b.setAttribute('aria-pressed', String(marcado)); if (marcado) li.classList.add('sel');
      b.addEventListener('click', () => { if (modoSel.sel.has(c.rel)) modoSel.sel.delete(c.rel); else modoSel.sel.add(c.rel); desenhar(); });
    }
    b.append(l1, l2); if (!modoSel) b.addEventListener('click', () => (escolhido === c.rel ? fecharDetalhe() : escolherCapitulo(c)));
    const acoes = el('div', 'cap-acoes');
    const f = fila[c.rel];
    if (f && (f.estado === 'fila' || (f.estado === 'traduzindo' && Object.keys(fila).length > 1))) {          // cancelar só este capítulo
      const x = comIcone('x', 'Cancelar', 'pequeno'); x.title = f.estado === 'fila' ? 'Tirar da fila' : 'Cancelar só este capítulo (a fila continua)';
      x.addEventListener('click', () => cancelarCapitulo(c.rel)); acoes.append(x); acoes.classList.add('fixo');
    }
    if (!modoSel) { const ler = comIcone('ler', 'Ler', 'pequeno'); ler.title = `Ler ${c.rotulo}`; ler.addEventListener('click', () => lerCapitulo(c)); acoes.append(ler); }
    li.append(b, acoes); ul.append(li);
  });
  ulRef = ul; if (filtroCap.trim()) Diagrama.filtrar(ul, filtroCap);
  sec.append(cab); if (barraSel) sec.append(barraSel); sec.append(ul);
  return sec;
}

function desenharDetalhe() {
  const box = $('bib-detalhe');
  const achado = escolhido && achar(escolhido);
  $('pg-biblioteca').classList.toggle('com-painel', !!achado);
  if (!achado) { box.hidden = true; box.replaceChildren(); ultimoPainel = ''; return; }
  const {obra, cap} = achado;
  const chave = [cap.rel, cap.lido, cap.traduzido, cap.incompleta, cap.baixa_incompleta, cap.revisar, cap.imagens, cap.numero, cap.titulo, obra.nome].join('|');
  if (chave === ultimoPainel && !box.hidden) return;                       // nada mudou: não refaz (não perde o que está sendo digitado)
  ultimoPainel = chave;
  box.hidden = false; box.dataset.cor = corDe(obra);
  const cab = el('div', 'detalhe-cab');
  const t = el('div');
  const h = el('h3', '', `${obra.nome} — ${cap.rotulo}`); h.tabIndex = -1;
  t.append(h, el('p', 'nota num', `${cap.imagens} imagem(ns) · ${cap.traduzido ? (cap.incompleta ? `incompleto (${cap.incompleta} fala${cap.incompleta === 1 ? '' : 's'} sem tradução)` : cap.revisar ? `traduzido (${cap.revisar} a revisar)` : 'traduzido') : 'sem tradução'}${cap.antigo ? ' · formato antigo (salve para organizar)' : ''}`));
  const fechar = botao('', 'pequeno bib-icone', fecharDetalhe); fechar.innerHTML = ic('x'); fechar.setAttribute('aria-label', 'Fechar painel do capítulo'); fechar.title = 'Fechar (Esc)';
  cab.append(t, fechar);

  const principais = el('div', 'bib-linha-acoes');
  const lerB = comIcone('ler', 'Ler', 'principal'); lerB.addEventListener('click', () => lerCapitulo(cap)); principais.append(lerB);
  const trad = comIcone('traduzir', cap.traduzido ? 'Traduzir de novo' : 'Traduzir', '');
  trad.addEventListener('click', async () => {
    if (cap.traduzido && !await Dialogo.confirmar(`Traduzir de novo “${cap.rotulo}”? A tradução atual só é substituída quando a nova terminar; se a nova falhar ou for cancelada, a atual continua valendo.`, {titulo: 'Traduzir de novo', ok: 'Traduzir'})) return;
    traduzir({rel: cap.rel});
  });
  principais.append(trad);
  const lidoB = botao(cap.lido ? 'Marcar como não lido' : 'Marcar como lido', 'largo', async () => { if (await acao('/api/lidos', {rel: cap.rel, lido: !cap.lido})) carregar(); });
  principais.append(lidoB);

  const gTrad = el('div', 'bib-grupo'); gTrad.append(el('h4', '', 'Tradução'));
  const linhaT = el('div', 'bib-linha-acoes');
  if (cap.traduzido) {
    const ex = comIcone('lixo', 'Excluir tradução', 'perigo'); ex.classList.add('largo');
    ex.addEventListener('click', async () => {
      if (!await Dialogo.confirmar(`Excluir a tradução de “${cap.rotulo}”?\n\nSó a tradução é apagada; as imagens originais ficam. Isto não pode ser desfeito.`, {titulo: 'Excluir tradução', ok: 'Excluir', perigo: true})) return;
      const r = await acao('/api/traducao/excluir', {rel: cap.rel}, () => 'Tradução excluída.');
      if (r) carregar();
    });
    linhaT.append(ex);
  } else linhaT.append(el('p', 'nota largo', 'Ainda sem tradução. Use “Traduzir” acima.'));
  const exp = comIcone('baixar', 'Exportar para o app do celular', ''); exp.classList.add('largo');
  exp.title = 'Baixa um ZIP deste capítulo (imagens + tradução) para importar no app do celular e ler sem internet';
  exp.addEventListener('click', () => baixarExportacao('&rel=' + encodeURIComponent(cap.rel)));
  linhaT.append(exp);
  gTrad.append(linhaT, el('p', 'nota', 'Para corrigir o texto traduzido, abra “Ler” e use “Editar tradução” no leitor.'));

  const gOrg = el('div', 'bib-grupo'); gOrg.append(el('h4', '', 'Organização'));
  const form = el('div', 'grade-2');
  const campo = (rot, valor, id, extra) => {
    const l = el('label', 'campo', rot); const i = el('input'); i.type = 'text'; i.id = id; i.value = valor == null ? '' : valor; i.spellcheck = false;
    if (extra) Object.assign(i, extra); l.append(i); form.append(l); return i;
  };
  const iObra = campo('Obra', obra.nome, 'bd-obra', {maxLength: 80});
  const iNum = campo('Capítulo nº', cap.numero, 'bd-num', {maxLength: 7});
  const iTit = campo('Nome do capítulo', cap.titulo, 'bd-tit', {maxLength: 80});
  const salvar = botao('Salvar organização', 'principal', async () => {
    const r = await acao('/api/biblioteca/capitulo', {rel: cap.rel, obra: iObra.value, numero: iNum.value, titulo: iTit.value}, () => 'Capítulo reorganizado.');
    if (r) { escolhido = r.rel; ultimoPainel = ''; carregar(); }
  });
  const renomear = botao('Renomear a obra inteira', '', async () => {
    const novo = iObra.value.trim();
    if (!novo || novo === obra.nome) { aviso('Escreva o novo nome no campo “Obra”.'); return; }
    if (!await Dialogo.confirmar(`Renomear a obra “${obra.nome}” para “${novo}”? Todos os ${obra.capitulos.length} capítulos serão movidos (se “${novo}” já existir, as duas se juntam).`, {titulo: 'Renomear obra', ok: 'Renomear'})) return;
    const r = await acao('/api/biblioteca/obra', {obra: obra.nome, novo}, (x) => `${x.capitulos} capítulo(s) movido(s).`);
    if (r) { escolhido = null; obraAberta = novo; history.replaceState(null, '', urlDaObra(novo)); carregar(); }
  });
  const linhaO = el('div', 'bib-linha-acoes'); linhaO.append(salvar, renomear);
  gOrg.append(form, linhaO);

  const gArq = el('div', 'bib-grupo'); gArq.append(el('h4', '', 'Arquivos'));
  const pasta = comIcone('pasta', 'Abrir pasta do capítulo', ''); pasta.addEventListener('click', () => acao('/api/biblioteca/abrir-pasta', {rel: cap.rel}));
  const exCap = comIcone('lixo', 'Excluir este capítulo', 'perigo'); exCap.addEventListener('click', () => excluirCapitulos(obra, [cap]));
  gArq.append(pasta, exCap);

  box.replaceChildren(cab, principais, gTrad, gOrg, gArq);
  box.scrollTop = 0;
}

/* ---------- obra aberta: ficha à esquerda, capítulos à direita ---------- */
function desenharObra(o) {
  const raiz = el('div', 'bib-obra obra-pagina');
  const ficha = el('aside', 'bib-ficha'); ficha.dataset.cor = corDe(o);
  const volta = el('button', 'obra-volta'); volta.type = 'button'; volta.innerHTML = ic('voltar') + '<span>Biblioteca</span>'; volta.setAttribute('aria-label', 'Voltar para a biblioteca');
  volta.addEventListener('click', () => abrirObra(null));
  const hero = el('header', 'obra-hero');
  const capa = el('div', 'obra-hero-capa');
  const inicial = () => capa.append(el('span', 'capa-inicial', (o.nome.trim()[0] || '?').toUpperCase()));
  if (o.capa) { const f = el('img'); f.alt = ''; f.decoding = 'async'; f.src = urlCapa(o); f.addEventListener('error', () => { f.remove(); inicial(); }); capa.append(f); } else inicial();
  const pend = o.capitulos.filter((c) => !c.traduzido).length;
  const feitas = o.capitulos.length - pend;
  const prog = el('div', 'bib-progresso'); const tr = el('div', 'capa-trilho'); const barra = el('i'); barra.style.width = (o.capitulos.length ? Math.round(feitas / o.capitulos.length * 100) : 0) + '%'; tr.append(barra);
  prog.append(tr);
  const acoes = el('div', 'obra-hero-acoes');
  acoes.append(comIcone('ler', 'Ler', 'principal'));
  acoes.firstChild.addEventListener('click', () => lerObra(o));
  acoes.append($('bib-tr-menu'));                                  // o mesmo botão "Traduzir" do topo, aqui junto de "Ler"
  if (o.pasta) {
    const atual = comIcone('atualizar', 'Atualizar', '');
    atual.title = 'Baixar os capítulos mais novos desta obra';
    atual.addEventListener('click', async () => {
      if (!o.ultima_url) { aviso('Nenhum capítulo desta obra guarda o endereço (capitulo.json). Baixe um capítulo pelo programa para poder atualizar.'); return; }
      const r = await Baixar.atualizarObra(o.ultima_url, o.nome);
      if (r) irPara('baixar');
    });
    acoes.append(atual);
  }
  // mais ações da obra
  const menu = el('div', 'bib-menu'); const mb = comIcone('mais', 'Mais ações', ''); mb.setAttribute('aria-controls', 'bib-obra-mais');
  const pn = el('div', 'bib-popover'); pn.id = 'bib-obra-mais'; pn.hidden = true;
  if (o.pasta) {
    const temCapa = !!o.capa;
    pn.append(itemMenu('imagem', temCapa ? 'Atualizar capa' : 'Baixar capa', '', async () => {
      if (temCapa && !await Dialogo.confirmar(`Trocar a capa de “${o.nome}” pela que está na página da obra?`, {titulo: 'Trocar a capa', ok: 'Trocar'})) return;
      const r = await acao('/api/capa/baixar', {pasta: o.pasta, substituir: temCapa, ...Baixar.configuracaoNavegador()}, (x) => x.mensagem);
      if (r) carregar();
    }));
    pn.append(itemMenu('nome', 'Renomear obra', '', async () => {
      const novo = ((await Dialogo.perguntar(`Se já existir uma obra com esse nome, as duas serão juntadas.`, {titulo: `Renomear “${o.nome}”`, rotulo: 'Novo nome', valor: o.nome, ok: 'Renomear'})) || '').trim();
      if (!novo || novo === o.nome) return;
      const r = await acao('/api/biblioteca/obra', {obra: o.nome, novo}, (x) => `Obra renomeada (${x.capitulos} capítulo(s) atualizados).`);
      if (r) { escolhido = null; obraAberta = novo; history.replaceState(null, '', urlDaObra(novo)); carregar(); }
    }));
  }
  if (o.capitulos.length) pn.append(itemMenu('nome', 'Idioma original…', '', () => IdiomaObra.abrir(o)));
  if (o.capitulos.length) pn.append(itemMenu('traduzir', 'Glossário e revisão…', '', () => WebIA.abrir(o, new Set(), 2)));
  if (o.pasta) pn.append(itemMenu('nome', o.privada ? 'Tornar pública' : 'Tornar privada', '', async () => {
    if (!o.privada && !await Dialogo.confirmar(`Tornar “${o.nome}” privada?\n\nEla some da biblioteca, da busca, da fila e do celular até você abrir o modo privado (senha no .env).`, {titulo: 'Tornar privada', ok: 'Tornar privada'})) return;
    try { await Privado.marcar(o, !o.privada); if (!o.privada) { escolhido = null; obraAberta = null; history.replaceState(null, '', urlDaObra('')); } } catch (e) { aviso(e.message); }
  }));
  if (o.pasta) {
    pn.append(el('hr'));
    pn.append(itemMenu('lixo', 'Excluir obra', 'perigo', async () => {
      if (!await Dialogo.confirmar(`Excluir a obra “${o.nome}”?\n\nOs ${o.capitulos.length} capítulo(s), as traduções e a capa vão para a Lixeira e podem ser restaurados por 14 dias. Outras obras não são afetadas.`, {titulo: 'Excluir obra', ok: 'Excluir', perigo: true})) return;
      const r = await acao('/api/biblioteca/obra/excluir', {obra: o.nome}, (x) => `Obra movida para a Lixeira (${x.capitulos} capítulo(s)).`);
      if (r) { obraAberta = null; escolhido = null; history.replaceState(null, '', urlDaObra(null)); carregar(); }
    }));
  }
  menu.append(mb, pn); ligarMenu(mb, pn); acoes.append(menu);
  hero.append(capa, el('h2', 'obra-hero-nome', o.nome), el('p', 'obra-hero-resumo', Diagrama.resumo(o)), prog, acoes);
  ficha.append(volta, hero);
  raiz.append(ficha, desenharLista(o));
  return raiz;
}

/* ---------- lista de obras ---------- */
function cartaoObra(o) {
  const b = Diagrama.cartao(o, urlCapa, (x) => abrirObra(x.nome));
  const n = o.capitulos.length, feitas = o.capitulos.filter((c) => c.traduzido).length;
  const meta = el('span', 'capa-meta');
  const nome = b.querySelector('.capa-nome'); nome.remove(); b.title = o.nome;
  const tr = el('span', 'capa-trilho'); const barra = el('i'); barra.style.width = (n ? Math.round(feitas / n * 100) : 0) + '%'; tr.append(barra);
  meta.append(nome, el('span', 'capa-sub', `${n} capítulo${n === 1 ? '' : 's'}${feitas ? ' · ' + feitas + ' traduzido' + (feitas === 1 ? '' : 's') : ''}${tamanhos[o.nome] ? ' · ' + tamanhoLegivel(tamanhos[o.nome]) : ''}${o.privada ? ' · privada' : ''}`), tr);
  b.append(meta);
  return b;
}

/* o redesenho recria o DOM: guarda e devolve a rolagem da ficha e da lista de capítulos */
function rolagens() { return ['.bib-ficha', '.bib-trilho'].map((q) => { const e = document.querySelector(q); return e ? e.scrollTop : 0; }); }
function devolverRolagens(r) { ['.bib-ficha', '.bib-trilho'].forEach((q, i) => { const e = document.querySelector(q); if (e && r[i]) e.scrollTop = r[i]; }); }

function desenhar() {
  const obra = obraAberta && bib.obras.find((o) => o.nome === obraAberta);
  const caixa = $('bib-linhas');
  const focoRel = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.rel;
  const rol = rolagens();
  // o menu "Mais ações" da obra mora dentro da área redesenhada (a cada mudança da biblioteca, de 3 em 3 s): lembra que estava aberto e reabre o novo
  const menuReaberto = menuAberto && caixa.contains(menuAberto.painel) ? menuAberto.painel.id : '';
  if (menuReaberto) menuAberto = null;
  const focoId = document.activeElement && /^bib-(busca-cap|sel-)/.test(document.activeElement.id) ? document.activeElement.id : '';
  document.querySelector('.bib-acoes').prepend($('bib-tr-menu'));
  document.querySelector('#pg-biblioteca .bib-barra').hidden = !!obra;          // a página da obra é uma tela própria: sem o cabeçalho e o menu da biblioteca
  $('bib-conta').textContent = bib.obras.length ? (obra ? '' : `${bib.obras.length} obra${bib.obras.length === 1 ? '' : 's'}`) : '';
  $('bib-filtro').closest('.bib-busca').hidden = !!obra || !bib.obras.length;
  const vazias = bib.obras.filter((o) => !o.capitulos.length).length;
  $('bib-vazias-campo').hidden = !!obra || !vazias;                              // só aparece quando existe alguma obra sem capítulos
  $('bib-ocultar-vazias').checked = ocultarVazias; $('bib-vazias-n').textContent = vazias ? `(${vazias})` : '';
  atualizarBotaoTodas();
  if (!bib.obras.length) {
    const v = el('div', 'vazio'); v.append(el('strong', '', 'A biblioteca está vazia'), el('span', '', 'Baixe um capítulo na aba “Baixar imagens”: a obra aparece aqui com a capa e o nome.'));
    v.append(botao('Ir para Baixar imagens', '', () => irPara('baixar')));
    caixa.className = 'linhas'; caixa.replaceChildren(v);
  } else if (obra) {
    caixa.className = 'linhas'; caixa.replaceChildren(desenharObra(obra));
  } else {
    const visiveis = bib.obras.filter((o) => (!filtro || norm(o.nome).includes(norm(filtro))) && !(ocultarVazias && !o.capitulos.length));
    caixa.className = visiveis.length ? 'capas' : 'linhas';
    caixa.replaceChildren(...(visiveis.length ? visiveis.map(cartaoObra) : [el('p', 'bib-vazio-filtro', filtro ? `Nenhuma obra com “${filtro}”${ocultarVazias ? ' entre as que têm capítulos' : ''}.` : 'Todas as obras estão sem capítulos baixados. Desmarque “Ocultar obras sem capítulos” para vê-las.')]));
  }
  devolverRolagens(rol);
  const novoPainel = menuReaberto && document.getElementById(menuReaberto);
  if (novoPainel) { const b = novoPainel.previousElementSibling; novoPainel.hidden = false; b.setAttribute('aria-expanded', 'true'); menuAberto = {btn: b, painel: novoPainel}; posicionarPainel(b, novoPainel); }
  if (focoId) { const i = $(focoId); if (i) { i.focus({preventScroll: true}); i.setSelectionRange(i.value.length, i.value.length); } }
  desenharDetalhe();
  if (focoRel) { const b = document.querySelector(`.cap-item[data-rel="${CSS.escape(focoRel)}"]`); if (b) b.focus({preventScroll: true}); }
}
$('bib-ocultar-vazias').addEventListener('change', () => {
  ocultarVazias = $('bib-ocultar-vazias').checked;
  gravarPref('bib-ocultar-vazias', ocultarVazias ? '1' : '');
  desenhar();
});
$('bib-filtro').addEventListener('input', () => { filtro = $('bib-filtro').value.trim(); desenhar(); });

async function carregar() {
  try {
    bib = await ler('/api/biblioteca');
    if (obraAberta && !bib.obras.some((o) => o.nome === obraAberta)) obraAberta = null;
    if (escolhido && !achar(escolhido)) escolhido = null;
    desenhar(); carregarObras(); carregarHistorico();
    ler('/api/armazenamento/tamanhos').then((t) => { if (JSON.stringify(t.obras) !== JSON.stringify(tamanhos)) { tamanhos = t.obras; desenhar(); } }).catch(() => {});   // o servidor guarda em cache até a biblioteca mudar
  } catch (_) {}
}

/* ---- tradução */
async function cancelarCapitulo(rel) {
  await acao('/api/traducao/cancelar-item', {rel}, (x) => (x.onde === 'fila' ? 'Capítulo tirado da fila.' : 'Cancelando este capítulo…'));
  if (typeof sondarTraducao === 'function') sondarTraducao();
}
/* Capítulos por rodada: um número só, lembrado neste navegador (vazio = todos). O painel "Tradução" mostra ao vivo o que o botão vai fazer. */
const limiteRodada = () => { const n = parseInt(lerPref('bib-limite'), 10); return n > 0 ? n : 0; };
let escopoTrad = 'obra';                                         // com uma obra aberta: só ela ou a biblioteca toda
const escopoObra = () => !!(obraAberta && escopoTrad === 'obra');
function definirLimite(n) {
  n = parseInt(n, 10);
  gravarPref('bib-limite', n > 0 ? String(Math.min(n, 10000)) : '');
  document.dispatchEvent(new CustomEvent('limite-rodada'));
}
function pendentesDoEscopo() { return pendentesDe(bib.obras.filter((o) => !escopoObra() || o.nome === obraAberta)); }
function pendentesDe(obras) {                                    // mesma regra do servidor: sem tradução e fora da fila, do mais antigo ao mais novo
  const web = motorComTextos();
  return obras
    .flatMap((o) => o.capitulos.filter((c) => (!c.traduzido || (web && c.incompleta)) && !naFila(c)).map((c) => ({o, c})))
    .sort((a, b) => a.o.nome.localeCompare(b.o.nome) || (numCap(a.c) ?? Infinity) - (numCap(b.c) ?? Infinity));
}
function atualizarBotaoTodas() {                                 // o número no botão "Traduzir": pendentes da obra aberta ou, na lista, da biblioteca toda
  const b = $('bib-tr-btn'), n = $('bib-tr-n'), total = pendentesDe(bib.obras.filter((o) => !obraAberta || o.nome === obraAberta)).length;
  $('bib-tr-menu').hidden = !bib.obras.length;
  n.hidden = !total; n.textContent = total;
  b.title = total ? `${total} capítulo${total === 1 ? '' : 's'} sem tradução ${obraAberta ? 'nesta obra' : 'na biblioteca'}. Nada começa antes de você confirmar.` : 'Nada pendente. Aqui também se escolhe o motor de tradução.';
}
// o texto do painel muda depois de aberto (e a altura junto): reposiciona na obra, sem perder a rolagem
function reposicionarTrad() {
  const p = $('bib-tr-painel'); if (p.hidden || !p.closest('.bib-ficha')) return;
  const rol = p.scrollTop; posicionarPainel($('bib-tr-btn'), p); p.scrollTop = rol;
}
function atualizarPainelTrad() {
  atualizarBotaoTodas();
  const web = motorComTextos(), google = (Motor.atual || {}).motor === 'google', lim = limiteRodada(), lista = pendentesDoEscopo(), n = lista.length, vai = lim ? Math.min(lim, n) : n;
  $('trad-escopo-grupo').hidden = !obraAberta;
  document.querySelectorAll('#trad-escopo button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === (escopoObra() ? 'obra' : 'tudo'))));
  const c = $('bib-limite'); if (document.activeElement !== c) c.value = lim || '';
  document.querySelectorAll('#trad-atalhos button').forEach((b) => b.setAttribute('aria-pressed', String(String(lim || '') === b.dataset.v)));
  $('bib-limite-menos').disabled = lim <= 1;
  const r = $('trad-resumo'); r.textContent = '';
  if (!n) { r.className = 'trad-resumo vazio'; r.textContent = 'Nenhum capítulo pendente aqui. O que já está traduzido não é tocado.'; }
  else {
    const sel = lista.slice(0, vai), obras = new Set(sel.map((x) => x.o.nome));
    const faixa = sel.length === 1 ? nomeCap(sel[0].c) : obras.size === 1 ? `${nomeCap(sel[0].c)} até ${nomeCap(sel[sel.length - 1].c)}` : `${sel.length} capítulos de ${obras.size} obras`;
    r.className = 'trad-resumo';
    const t1 = el('strong', '', `${vai} de ${n} pendente${n === 1 ? '' : 's'}`); r.append(t1, el('span', '', faixa));
    r.append(el('span', 'suave', n > vai ? `Depois sobram ${n - vai}: clique de novo para a próxima rodada.` : 'É tudo o que falta.'));
  }
  const b = $('trad-pendentes');
  b.textContent = !n ? 'Nada para traduzir' : google ? `Traduzir ${vai} capítulo${vai === 1 ? '' : 's'} com o Google` : web ? `Preparar ${vai} capítulo${vai === 1 ? '' : 's'} para a IA` : `Traduzir ${vai} capítulo${vai === 1 ? '' : 's'}`;
  b.disabled = !n;                                              // outra obra em andamento não bloqueia: cada obra tem a sua fila
  reposicionarTrad();
}
function campoLimite() {
  const c = $('bib-limite');
  c.addEventListener('input', () => { definirLimite(c.value); });
  c.addEventListener('blur', atualizarPainelTrad);
  $('bib-limite-menos').addEventListener('click', () => definirLimite(Math.max(1, (limiteRodada() || pendentesDoEscopo().length) - 1)));
  $('bib-limite-mais').addEventListener('click', () => definirLimite((limiteRodada() || 0) + 1));
  $('trad-atalhos').addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) definirLimite(b.dataset.v); });
  $('trad-escopo').addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) { escopoTrad = b.dataset.v; atualizarPainelTrad(); } });
  document.addEventListener('limite-rodada', atualizarPainelTrad);
}
async function traduzir(alvo) {
  tradLog = 0;
  const lim = alvo.lote === 'pendentes' ? limiteRodada() : 0;
  const r = await acao('/api/traduzir', {...alvo, ...(lim ? {limite: lim} : {})}, (x) => x.conjuntos ? `Traduzindo ${x.conjuntos} capítulo(s)…` + (x.restantes ? ` Faltam ${x.restantes} para a próxima rodada.` : '') : 'Tradução iniciada.');
  if (r) { sondarTraducao(); document.dispatchEvent(new CustomEvent('traducao-iniciada')); }
}
let filaAnterior = '';
async function sondarTraducao() {
  let e;
  try { e = await ler('/api/traducao/estado', '&log=999999999'); } catch (_) { return; }
  const dep = e.dependencias || {pronto: true};
  $('trad-aviso').hidden = !!dep.pronto; $('trad-aviso').textContent = dep.mensagem || '';
  const rodando = e.estado === 'executando';
  atualizarPainelTrad();

  $('bib-tr-btn').classList.toggle('ativo', rodando);

  // estado de cada capítulo na lista (trilho)
  const nova = {}; (e.itens || []).forEach((i) => { if (i.rel) nova[i.rel] = i; });
  fila = rodando ? nova : Object.fromEntries(Object.entries(nova).filter(([, i]) => i.estado === 'aguardando' || i.estado === 'interrompido'));   // parado: só ficam os preparados/interrompidos (vêm do disco)
  const assinatura = JSON.stringify(fila);
  if (assinatura !== filaAnterior) { filaAnterior = assinatura; if (obraAberta) desenhar(); }

  if ((tradRodando && !rodando) || (rodando && e.prontos !== prontosVistos)) carregar();
  prontosVistos = e.prontos;
  tradRodando = rodando;
}
$('trad-pendentes').addEventListener('click', () => { fecharMenu(false); traduzir({lote: 'pendentes', ...(escopoObra() ? {obra: obraAberta} : {})}); });
campoLimite();
$('bib-tr-btn').addEventListener('click', () => { if (!obraAberta) escopoTrad = 'obra'; atualizarPainelTrad(); });
/* ---- motor de tradução (o mesmo da aba Traduções; a escolha é sempre explícita) */
const motorComTextos = () => ['web', 'google'].includes((Motor.atual || {}).motor);   // motores que preparam os textos e esperam a tradução (o servidor trata os dois do mesmo jeito)
const MOTOR_TXT = {google: ['Google Tradutor', 'Automático pelo navegador (abre uma janela). Sem API nem chave.'], local: ['TranslateGemma', 'Roda no seu notebook (Ollama). Grátis, mas mais lento.'], mymemory: ['MyMemory', 'Na nuvem, grátis. Tradução literal, qualidade básica.'], web: ['IA na web', 'Manual: você copia os textos, traduz no ChatGPT, Gemini ou Claude e importa de volta.']};
function desenharMotorBib(cfg) {
  const box = $('bib-motor'); box.textContent = '';
  Object.keys(cfg.motores || {}).forEach((v) => {
    const [nome, desc] = MOTOR_TXT[v] || [v, cfg.motores[v]];
    const rot = el('label', 'trad-motor'), r = el('input'); r.type = 'radio'; r.name = 'bib-motor'; r.value = v; r.checked = v === cfg.motor;
    const t = el('span', 'trad-motor-txt'); t.append(el('strong', '', nome), el('span', 'suave', desc)); rot.append(r, t); box.append(rot);
  });
  atualizarPainelTrad();
}
document.addEventListener('motor-mudou', (ev) => { desenharMotorBib(ev.detail); if (obraAberta && bib.obras.length) desenhar(); });   // a contagem de pendentes depende do motor
$('bib-motor').addEventListener('change', async (ev) => {
  const v = ev.target.value, st = $('bib-motor-status');
  await Motor.escolher(v);
  st.textContent = 'Verificando…';
  const h = await Motor.verificar(v); st.textContent = (h.pronto ? '✔ ' : '✖ ') + h.mensagem;
});
Motor.carregar();
$('excluir-tudo').addEventListener('click', async () => {
  const n = bib.obras.length;
  if (!n) { aviso('A biblioteca já está vazia.'); return; }
  if (!await Dialogo.confirmar(`ATENÇÃO: isto apaga TODA a biblioteca.\n\nAs ${n} obra(s), todos os capítulos, traduções e capas vão para a Lixeira e podem ser restaurados por 14 dias.\n\nContinuar?`, {titulo: 'Apagar toda a biblioteca', ok: 'Continuar', perigo: true})) return;
  if (((await Dialogo.perguntar('Para confirmar, digite APAGAR TUDO (em maiúsculas).', {titulo: 'Confirmar exclusão total', rotulo: 'Digite APAGAR TUDO', ok: 'Apagar tudo', perigo: true})) || '').trim() !== 'APAGAR TUDO') { aviso('Nada foi apagado.'); return; }
  const r = await acao('/api/biblioteca/excluir-tudo', {confirmacao: 'APAGAR TUDO'}, (x) => `${x.obras} obra(s) e ${x.capitulos} capítulo(s) movidos para a Lixeira.`);
  if (r) { obraAberta = null; escolhido = null; history.replaceState(null, '', urlDaObra(null)); carregar(); }
});

/* o leitor abre em outra aba e marca "lido" no servidor (isso não muda a "versão" da biblioteca): ao voltar para esta aba, recarrega */
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('pg-biblioteca').hidden) carregar(); });

/* ---- sincronização: a cada 3 s confere a "versão" da biblioteca; só recarrega se mudou */
async function vigiar() {
  if (!$('pg-biblioteca').hidden && !document.hidden) {
    try {
      const v = (await ler('/api/versao')).versao;
      if (v !== bib.versao) await carregar();
      sondarTraducao();
    } catch (_) {}
  }
  setTimeout(vigiar, 3000);
}
document.addEventListener('pagina', (ev) => { if (ev.detail === 'biblioteca') carregar(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('pg-biblioteca').hidden) carregarHistorico(); });
carregar(); vigiar();
irPara(location.hash.slice(1));