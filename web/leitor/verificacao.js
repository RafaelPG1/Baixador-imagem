/* Leitura da BIBLIOTECA (administrador): confere o resultado da tradução.
   Só o servidor do notebook entrega este arquivo, e o leitor só o carrega quando /api/leitura vem com admin: true.
   O leitor do usuário (celular, app, exportação) nunca recebe este código nem estes dados. */
/* Diagnóstico de uma fala em CINCO etapas separadas (puro: sem DOM, também testado em Node). Um problema numa etapa não é um problema em outra:
   detecção (achou o texto/balão?) → OCR (leu direito?) → tradução (traduziu?) → limpeza (apagou o original?) → exibição (a tradução aparece na imagem?).
   A limpeza ser recusada NUNCA impede a exibição: sem limpeza, a tradução é desenhada por cima do original. Os textos de limpeza e exibição vêm prontos do
   processamento (`f.limpeza.mensagem`, `f.exibicao.mensagem`) com o motivo REAL; o dicionário LEGADO só existe para capítulos processados antes disso. */
var LeitorDiag = (function () {
  'use strict';
  var TIPOS = { balloon: 'balão', narration: 'narração', model_text: 'texto achado só pelo modelo (sem balão clássico)', free_text: 'texto fora de balão' };
  var ORIGENS = { etapa3: 'detecção clássica', etapa8: 'detector de texto ou modelo' };
  var TRAD_MODOS = { lote: 'em lote', 'lote-dividido': 'lote dividido (a falha de um lote isolou fala a fala)', individual: 'fala por fala', web: 'IA web', cache: 'do cache' };
  var LEGADO = {
    'fora-de-balao': 'não há balão detectado para esta fala',
    'sem-balao': 'o balão desta fala não foi encontrado na página',
    emenda: 'balão cortado entre duas imagens e sem a outra metade confirmada',
    duvida: 'a limpeza foi recusada por segurança (o motivo específico não foi gravado neste capítulo: reprocesse para ver)',
    erro: 'a fala não tem tradução',
    'sem-tinta': 'limpeza forçada: o texto do balão não foi achado', 'texto-da-cena': 'limpeza forçada: texto sobre a arte',
    tamanho: 'limpeza forçada: região atípica', 'sem-fundo': 'limpeza forçada: sem fundo de referência'
  };
  function deteccao(f) {
    var d = f.deteccao;
    if (!d) return f.balaoId != null ? 'balão ' + f.balaoId : 'sem balão clássico';
    return (TIPOS[d.tipo] || d.tipo || 'texto') + (d.origem && d.tipo !== 'model_text' ? ' · ' + (ORIGENS[d.origem] || d.origem) : '')
      + (d.balaoId != null ? ' · balão ' + d.balaoId : ' · sem balão clássico') + (d.modelo ? ' · balão confirmado pelo modelo' : '') + (d.separada ? ' · separada de um balão que se toca' : '');
  }
  function limpeza(f) {
    var l = f.limpeza;
    if (l) return { texto: l.feita ? 'original apagado' + (l.forcada ? ' (limpeza forçada, só na caixa do texto)' : '') : (l.mensagem || 'original mantido'), falha: l.feita === false };
    if (f.modo === 'balao' || f.modo === 'narracao') return { texto: 'original apagado', falha: false };
    if (f.modo === 'nenhum') return { texto: 'nada a apagar (sem letras no idioma de origem)', falha: false };
    if (f.modo === 'texto') return { texto: LEGADO[f.motivo] || 'original apagado só dentro da caixa do texto (limpeza forçada)', falha: false };
    return { texto: 'Original mantido: ' + (LEGADO[f.motivo] || 'motivo não registrado'), falha: true };
  }
  function exibicao(f) {
    var x = f.exibicao;
    if (x) return { texto: x.mensagem + (x.aviso ? ' Atenção: ' + x.aviso + '.' : ''), falha: x.visivel === false, aviso: Boolean(x.aviso) };
    if (f.modo === 'tooltip') return { texto: 'A tradução NÃO aparece na imagem (só no tooltip). Reprocesse o capítulo para ela ser desenhada por cima do original.', falha: true };
    if (f.modo === 'nenhum') return { texto: 'Sem letras no idioma de origem: a imagem foi mantida como está.', falha: false };
    return { texto: 'A tradução foi escrita na imagem.', falha: false };
  }
  function etapas(f) {
    var o = f.ocr, l = limpeza(f), x = exibicao(f);
    var trad = f.erro ? 'erro: ' + f.erro : (f.status || '?') + (f.tradModo ? ' · ' + (TRAD_MODOS[f.tradModo] || f.tradModo) : '') + ((f.glossario || []).length ? ' · fora do glossário: ' + f.glossario.join(', ') : '');
    return [
      { chave: 'deteccao', rotulo: 'Detecção', texto: deteccao(f), falha: false },
      { chave: 'ocr', rotulo: 'OCR', texto: o ? (o.motor || '?') + ' ' + o.confianca + '% (' + o.status + ')' + (o.editado ? ' · editado à mão' : '') : 'sem leitura', falha: !o || o.status === 'vazio' },
      { chave: 'traducao', rotulo: 'Tradução', texto: trad, falha: Boolean(f.erro) || f.status === 'erro' },
      { chave: 'limpeza', rotulo: 'Limpeza', texto: l.texto, falha: l.falha },
      { chave: 'exibicao', rotulo: 'Exibição', texto: x.texto, falha: x.falha }
    ];
  }
  /* resumo curto, para a linha da lista: só o que não está tudo bem */
  function resumo(f) {
    var e = etapas(f), p = [];
    if (f.ocr) p.push('OCR ' + f.ocr.confianca + '% (' + f.ocr.status + ')');
    e.forEach(function (x) { if (x.falha && x.chave !== 'ocr') p.push(x.rotulo + ': ' + x.texto); });
    if (!p.length || p.length === 1) p.push('Limpeza: ' + e[3].texto);
    if (e[4].aviso || !e[4].falha) p.push('Exibição: ' + (f.exibicao && f.exibicao.forma === 'sobreposta' ? 'tradução por cima do original' : f.modo === 'tooltip' ? 'só no tooltip' : 'na imagem'));
    return p.join(' · ');
  }
  return { etapas: etapas, resumo: resumo, deteccao: deteccao };
})();
if (typeof module === 'object' && module.exports) module.exports = LeitorDiag;

(function () {
  'use strict';
  if (typeof window === 'undefined') return;
  var L = window.LEITOR; if (!L || !L.dados || !L.dados.admin) return;
  var d = L.dados, NS = 'http://www.w3.org/2000/svg';
  function el(tag, props) { var n = document.createElement(tag); Object.keys(props || {}).forEach(function (k) { n[k] = props[k]; }); return n; }
  function sv(tag, attrs) { var n = document.createElementNS(NS, tag); Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); }); return n; }
  var ROTULO = { ok: 'ok', revisar: 'revisar', erro: 'erro' };
  /* ---------- camada sobre cada imagem: balões e regiões lidas pelo OCR ---------- */
  var formas = {};                                                    // id da fala → forma na imagem (para destacar)
  var dica = el('div', { id: 'v-dica', hidden: true }); document.body.appendChild(dica);
  function escreverDica(f) {
    dica.textContent = '';
    var t1 = el('div', { className: 'v-d-orig' }); t1.append(el('b', { textContent: 'Original: ' }), document.createTextNode(f.original || '—'));
    var t2 = el('div', { className: 'v-d-trad' }); t2.append(el('b', { textContent: 'Tradução: ' }), document.createTextNode(f.texto || (f.erro ? '(sem tradução)' : '—')));
    var t3 = el('div', { className: 'v-d-info' }); t3.append(el('b', { textContent: f.id }));
    LeitorDiag.etapas(f).forEach(function (e) {
      var linha = el('div', { className: 'v-d-etapa' + (e.falha ? ' v-falha' : '') });
      linha.append(el('b', { textContent: e.rotulo + ': ' }), document.createTextNode(e.texto));
      t3.appendChild(linha);
    });
    dica.append(t1, t2, t3);
  }
  function posicionar(forma) {
    var r = forma.getBoundingClientRect(), t = dica.getBoundingClientRect(), m = 8;
    var topo = r.bottom + m; if (topo + t.height > innerHeight - m) topo = Math.max(m, r.top - t.height - m);
    dica.style.top = topo + 'px';
    dica.style.left = Math.min(Math.max(m, r.left + r.width / 2 - t.width / 2), innerWidth - t.width - m) + 'px';
  }
  function camada(fig, im) {
    if (!im.medidas) return;
    var svg = sv('svg', { viewBox: '0 0 ' + im.medidas[0] + ' ' + im.medidas[1], 'class': 'v-camada', 'aria-hidden': 'true' });
    (im.baloes || []).forEach(function (b) {
      svg.appendChild(sv('polygon', { 'class': 'v-balao v-' + b.tipo, points: b.poligono.map(function (q) { return q.join(','); }).join(' ') }));
    });
    (im.conferencia || []).forEach(function (f) {
      if (!f.regiao) return;
      var r = sv('rect', { 'class': 'v-regiao v-e-' + f.estado, x: f.regiao[0], y: f.regiao[1], width: f.regiao[2], height: f.regiao[3], tabindex: 0 });
      r.dataset.id = f.id; formas[f.id] = r;
      function mostrar() { escreverDica(f); dica.hidden = false; posicionar(r); }
      r.addEventListener('pointerenter', mostrar); r.addEventListener('focus', mostrar);
      r.addEventListener('pointerleave', function () { dica.hidden = true; }); r.addEventListener('blur', function () { dica.hidden = true; });
      r.addEventListener('click', function () { escolher(f.id, false); });
      svg.appendChild(r);
    });
    fig.appendChild(svg);
  }
  d.imagens.forEach(function (im, k) { camada(L.figuras[k], im); });

  /* ---------- painel: resumo do processamento e lista das falas ---------- */
  var botao = el('button', { id: 'v-botao', type: 'button', textContent: 'Verificação', title: 'Conferir a tradução' });
  var painel = el('aside', { id: 'v-painel', hidden: true });
  var cab = el('header'); var fechar = el('button', { type: 'button', textContent: '✕', title: 'Fechar' });
  cab.append(el('strong', { textContent: 'Verificação da tradução' }), fechar);
  var v = d.verificacao || {}, c = v.contagens || {};
  var resumo = el('p', { className: 'v-resumo' });
  resumo.textContent = d.traduzido
    ? (v.provedor || v.motor || 'motor desconhecido') + ' · gerado em ' + (v.gerado || '?').replace('T', ' ').slice(0, 16) + ' · ' +
      Object.keys(c).map(function (k) { return c[k] + ' ' + k; }).join(' · ')
    : 'Este capítulo ainda não foi traduzido: só as imagens aparecem.';
  /* exibição: quantas falas aparecem na imagem e de que forma (separado do status da tradução e da limpeza) */
  var exib = { 'limpa-e-reescrita': 0, sobreposta: 0, copiada: 0, nenhuma: 0 };
  d.imagens.forEach(function (im) {
    (im.conferencia || []).forEach(function (f) {
      var k = f.exibicao && f.exibicao.forma ? f.exibicao.forma : (f.modo === 'tooltip' ? 'nenhuma' : f.modo === 'nenhum' ? 'copiada' : 'limpa-e-reescrita');
      exib[k] = (exib[k] || 0) + 1;
    });
  });
  var resumoExib = el('p', { className: 'v-resumo v-exib' });
  resumoExib.textContent = d.traduzido
    ? 'Na imagem: ' + exib['limpa-e-reescrita'] + ' escrita(s) no lugar do original · ' + exib.sobreposta + ' por cima do original (limpeza recusada ou sem balão) · ' + exib.nenhuma + ' sem tradução na imagem (efeito sonoro ou sem tradução; veja o motivo na fala)'
    : '';
  var avisos = el('ul', { className: 'v-avisos' }); (v.avisos || []).forEach(function (a) { avisos.appendChild(el('li', { textContent: a })); });
  function opcao(id, rotulo, classe, ligado) {
    var l = el('label'), i = el('input', { type: 'checkbox', id: id, checked: ligado });
    i.addEventListener('change', function () { document.body.classList.toggle(classe, !i.checked); });
    l.append(i, document.createTextNode(' ' + rotulo)); if (!ligado) document.body.classList.add(classe); return l;
  }
  var marcadas = el('input', { type: 'checkbox', id: 'v-so-marcadas' });
  var opcoes = el('div', { className: 'v-opcoes' });
  opcoes.append(
    opcao('v-baloes', 'Balões detectados', 'v-sem-baloes', false),
    opcao('v-regioes', 'Regiões lidas pelo OCR', 'v-sem-regioes', false),
    (function () { var l = el('label'); l.append(marcadas, document.createTextNode(' Só falas a revisar ou com erro')); return l; })()
  );
  /* Edição manual da tradução: o servidor grava em edicoes.json (sobrevive a reprocessar) e no traducao.json; ids e posições não mudam. */
  var sujo = false;
  function editor(f, li, t) {
    var wrap = el('div', { className: 'v-edit' });
    var abrirB = el('button', { type: 'button', textContent: 'Editar', className: 'v-edit-b' });
    var area = el('textarea', { rows: 3, hidden: true, className: 'v-edit-t', value: f.texto || '' });
    var salvar = el('button', { type: 'button', textContent: 'Salvar', hidden: true }), cancelar = el('button', { type: 'button', textContent: 'Cancelar', hidden: true });
    var msg = el('small', { className: 'v-edit-m', role: 'status' });
    function modo(editando) { area.hidden = salvar.hidden = cancelar.hidden = !editando; abrirB.hidden = editando; if (editando) { area.value = f.texto || ''; area.focus(); } }
    wrap.addEventListener('click', function (e) { e.stopPropagation(); });
    abrirB.addEventListener('click', function () { msg.textContent = ''; modo(true); });
    cancelar.addEventListener('click', function () { modo(false); });
    salvar.addEventListener('click', function () {
      var novo = area.value.replace(/\s+/g, ' ').trim(); if (!novo) { msg.textContent = 'Escreva a tradução.'; return; }
      var ed = {}; ed[f.id] = novo; salvar.disabled = true;
      fetch(L.api('/api/falas/editar'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rel: d.rel, edicoes: ed }) })
        .then(function (r) { return r.json().then(function (j) { return r.ok ? j : Promise.reject(new Error(j.erro || ('Erro ' + r.status))); }); })
        .then(function (j) {
          if (j.alteradas.length) { f.texto = novo; f.estado = 'ok'; f.status = 'ok'; f.erro = null; t.textContent = novo; li.className = 'v-ok v-sel'; sujo = true; msg.textContent = 'Salvo. A imagem atualiza ao fechar este painel.'; }
          else msg.textContent = (j.ignoradas[0] || {}).motivo || 'Nada mudou.';
          modo(false);
        }).catch(function (e) { msg.textContent = e.message; }).then(function () { salvar.disabled = false; });
    });
    wrap.append(abrirB, area, el('div', { className: 'v-edit-a' }), msg); wrap.querySelector('.v-edit-a').append(salvar, cancelar);
    return wrap;
  }
  var lista = el('ol', { className: 'v-lista' });
  var itens = {};
  d.imagens.forEach(function (im) {
    (im.conferencia || []).forEach(function (f) {
      var li = el('li', { className: 'v-' + f.estado }); li.dataset.id = f.id; li.dataset.n = im.n; itens[f.id] = li;
      var linha = el('div', { className: 'v-l-cab' });
      linha.append(el('b', { textContent: 'p.' + im.n + ' · ' + f.id }), el('span', { className: 'v-selo v-e-' + f.estado, textContent: ROTULO[f.estado] || f.estado }));
      var o = el('div', { className: 'v-l-orig', textContent: f.original || '—' });
      var t = el('div', { className: 'v-l-trad', textContent: f.texto || (f.erro ? '(sem tradução)' : '—') });
      li.append(linha, o, t, el('small', { textContent: LeitorDiag.resumo(f) }));
      li.addEventListener('click', function () { escolher(f.id, true); });
      if (d.traduzido && f.status !== 'copiado' && !d.somenteLeitura) li.append(editor(f, li, t));   // a leitura web só confere: editar é no notebook
      lista.appendChild(li);
    });
  });
  if (!lista.children.length) lista.appendChild(el('li', { className: 'v-vazio', textContent: 'Nenhuma fala detectada.' }));
  marcadas.addEventListener('change', function () { painel.classList.toggle('v-filtrada', marcadas.checked); });
  painel.append(cab, resumo, resumoExib, avisos, opcoes, lista);
  document.body.append(botao, painel);

  function abrir(sim) { if (!sim && sujo) { location.reload(); return; } painel.hidden = !sim; botao.setAttribute('aria-expanded', String(sim)); document.body.classList.toggle('v-aberto', sim); }
  botao.addEventListener('click', function () { abrir(painel.hidden); });
  fechar.addEventListener('click', function () { abrir(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !painel.hidden) abrir(false); });

  var escolhida = null;
  function escolher(id, rolar) {
    if (escolhida && formas[escolhida]) formas[escolhida].classList.remove('v-sel');
    if (escolhida && itens[escolhida]) itens[escolhida].classList.remove('v-sel');
    escolhida = id;
    if (formas[id]) { formas[id].classList.add('v-sel'); if (rolar) formas[id].scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    if (itens[id]) { itens[id].classList.add('v-sel'); if (!rolar) { abrir(true); itens[id].scrollIntoView({ block: 'nearest' }); } }
  }
  addEventListener('scroll', function () { dica.hidden = true; }, { passive: true });
})();
