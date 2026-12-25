/* Leitor global: a mesma página para qualquer obra e capítulo (notebook e celular).
   O capítulo vem do endereço (?c=Obra/Capítulo[&r=id]); os dados, de /api/leitura. Nada é gerado por capítulo. */
(function () {
  'use strict';
  var params = new URLSearchParams(location.search);
  var relPedido = params.get('c') || '', raizId = params.get('r') || '';
  var metaToken = document.querySelector('meta[name=baixador-token]');
  var tok = metaToken ? metaToken.content : '';                       // só o notebook tem token; o celular usa o cookie da chave
  var qt = tok ? 't=' + encodeURIComponent(tok) : '';
  // Botões de zoom: só na leitura do notebook (Leitura Web e celular usam a pinça).
  if (!tok) { var zc = document.getElementById('zoom'); if (zc) zc.remove(); }
  // Leitura Web/celular: o endereço da barra leva a chave de acesso, para copiar e colar em outra aba ou aparelho da mesma rede funcionar.
  var metaChave = document.querySelector('meta[name=baixador-chave]');
  if (!tok && metaChave && metaChave.content && !params.get('k')) { try { history.replaceState(null, '', location.pathname + location.search + (location.search ? '&' : '?') + 'k=' + encodeURIComponent(metaChave.content)); } catch (e) {} }
  function api(caminho, extra) {
    var p = []; if (extra) p.push(extra); if (qt) p.push(qt);
    return caminho + (p.length ? '?' + p.join('&') : '');
  }
  function $(id) { return document.getElementById(id); }
  var principal = $('paginas');
  var figuras = [];

  /* ---------- tradução sobre a página: o PNG de limpeza (texto original apagado) + o texto traduzido em SVG ----------
     Tudo em pixels da imagem original (viewBox): o encaixe do texto não depende do tamanho da tela. */
  var NS = 'http://www.w3.org/2000/svg';
  var FONTE = '"Comic Neue", "Comic Sans MS", system-ui, sans-serif';
  // estilo das letras originais (medido no processamento) → fonte embutida mais próxima; sem estilo = quadrinhos
  var CONDENSADA = '"Barlow Condensed", "Arial Narrow", sans-serif';
  var ESTILOS = {
    'quadrinhos': ['normal', 700, FONTE], 'quadrinhos-italico': ['italic', 700, FONTE],
    'condensada': ['normal', 600, CONDENSADA], 'condensada-italico': ['italic', 600, CONDENSADA],
    'manuscrita': ['normal', 400, '"Patrick Hand", "Comic Neue", cursive']
  };
  function estiloDa(fala) { return ESTILOS[fala.estilo] || ESTILOS.quadrinhos; }
  function cssDaFonte(e) { return e[0] + ' ' + e[1] + ' 100px ' + e[2]; }
  var canvas = document.createElement('canvas').getContext('2d');
  var larguras = {};
  var textos = [];                                                    // { g, fala, medidas }: refeitos quando a fonte embutida termina de carregar
  function medidorDa(fala) {                                          // mede em 100 px e escala (a largura é linear no tamanho)
    var fonte = cssDaFonte(estiloDa(fala));
    return function (texto, tamanho) {
      var chave = fonte + '|' + texto, w = larguras[chave];
      if (w === undefined) { canvas.font = fonte; w = canvas.measureText(texto).width; larguras[chave] = w; }
      return w * tamanho / 100;
    };
  }
  function elSvg(tag, attrs) {
    var n = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }
  function textoDaFala(fala) { return fala.maiuscula ? fala.texto.toLocaleUpperCase('pt-BR') : fala.texto; }
  /* Fundo atrás da tradução (opção do sistema de tradução: /api/traducao/config → fundo_texto; ligado quando ausente).
     Cobre o texto original que sobra atrás da fala. A cor da letra (fala.tinta) não muda: o fundo é que se adapta a ela. */
  var fundoTexto = true;
  var FUNDO_CLARO = '#fff7c2', FUNDO_ESCURO = '#1b2230';              // creme (letra escura) / azul-noite (letra clara)
  function letraClara(cor) {                                          // luminância relativa da tinta; cor que não dá para ler = letra escura (o caso normal)
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(cor || '').trim()), rgb;
    if (m) { var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1]; rgb = [0, 2, 4].map(function (i) { return parseInt(h.substr(i, 2), 16); }); }
    else { m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(String(cor || '')); if (!m) return false; rgb = [+m[1], +m[2], +m[3]]; }
    var l = rgb.map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] > 0.4;
  }
  // Fundo só onde o original continua na imagem (limpeza recusada): um retângulo arredondado por linha do ORIGINAL, na cor do balão. O que a tradução
  // passar além disso já está sobre o fundo limpo e fica legível pelo halo da mesma cor — nada de placa grande nem de fundo vazando do balão.
  function desenharFundo(g, fala, f, medir) {
    var cor = fala.tarja ? fala.tarja.cor : (letraClara(fala.tinta) ? FUNDO_ESCURO : FUNDO_CLARO);
    function faixa(x, y, w, h) {
      var folga = Math.max(3, h * 0.18);                              // cobre a serrilha e o contorno das letras; a borda meio transparente disfarça a emenda
      g.appendChild(elSvg('rect', { x: x - folga, y: y - folga, width: w + 2 * folga, height: h + 2 * folga, rx: folga * 1.8, fill: cor, stroke: cor, 'stroke-opacity': 0.5, 'stroke-width': folga * 0.8 }));
    }
    if (fala.tarja) return fala.tarja.linhas.forEach(function (l) { faixa(l[0], l[1], l[2], l[3]); });
    var lh = f.size * f.lineHeight, cx = f.caixa[0] + f.caixa[2] / 2, topo = f.caixa[1] + f.caixa[3] / 2 - lh * f.lines.length / 2;
    f.lines.forEach(function (linha, i) { var w = medir(linha, f.size); faixa(cx - w / 2, topo + i * lh + lh * 0.1, w, lh * 0.8); });
  }
  // capítulo processado antes da Etapa 2 não traz `estilo`: nas falas por cima do original continua o fundo de antes
  function precisaDeFundo(fala) { return fundoTexto && fala.sobreposto && (fala.tarja || !fala.estilo); }
  function escrever(g, fala, f) {
    g.textContent = '';
    var fundo = precisaDeFundo(fala);
    if (fundo) desenharFundo(g, fala, f, medidorDa(fala));
    var c = f.caixa;
    var t = elSvg('text', { 'class': 'tr', fill: fala.tinta, 'font-size': f.size, 'text-anchor': 'middle', 'dominant-baseline': 'central' });
    var e = estiloDa(fala);
    t.style.fontStyle = e[0]; t.style.fontWeight = e[1]; t.style.fontFamily = e[2];
    if (fundo && fala.tarja && letraClara(fala.tinta) === letraClara(fala.tarja.cor)) t.setAttribute('fill', letraClara(fala.tarja.cor) ? '#111111' : '#ffffff');   // letra da mesma claridade da tarja sumiria
    var halo = fundo && fala.tarja ? fala.tarja.cor : fala.contorno || fala.fundo;   // contorno (letra sobre a arte) ou halo na cor do balão, que mantém legível o que passa do balão
    if (halo) {
      t.setAttribute('stroke', halo); t.setAttribute('stroke-width', f.size * (fala.contorno ? 0.2 : 0.16));
      t.setAttribute('stroke-linejoin', 'round'); t.setAttribute('paint-order', 'stroke');
    }
    var lh = f.size * f.lineHeight, topo = c[1] + c[3] / 2 - lh * (f.lines.length - 1) / 2;
    f.lines.forEach(function (linha, i) { var s = elSvg('tspan', { x: c[0] + c[2] / 2, y: topo + i * lh }); s.textContent = linha; t.appendChild(s); });
    g.appendChild(t);
  }
  // O encaixe é da IMAGEM inteira: cada fala se ajusta ao formato do próprio balão e, depois, as falas se afastam para nunca se sobrepor.
  function ajustarTudo() {
    larguras = {};
    var porImagem = [];
    textos.forEach(function (x) { var k = porImagem.indexOf(x.medidas); if (k < 0) { porImagem.push(x.medidas); k = porImagem.length - 1; } (porImagem[k].itens = porImagem[k].itens || []).push(x); });
    var referencia = window.LeitorLayout.fonteDeReferencia(textos.map(function (x) { return x.fala; }));   // letra típica do capítulo inteiro
    porImagem.forEach(function (medidas) {
      var itens = medidas.itens; delete medidas.itens;
      var res = window.LeitorLayout.fitPagina(medidorDa({}), itens.map(function (x) { return { medir: medidorDa(x.fala), texto: textoDaFala(x.fala), caixa: x.fala.caixa, fonteMax: x.fala.fonteMax, perfil: x.fala.perfil }; }), medidas, { referencia: referencia });
      itens.forEach(function (x, i) { escrever(x.g, x.fala, res[i]); });
    });
  }
  window.ajustarTudo = ajustarTudo;

  /* ---------- montagem da página a partir dos dados do capítulo ---------- */
  function montar(d) {
    principal.textContent = '';
    textos = [];
    var prefixoLimpeza = d.subLimpeza || 'traducao/limpeza/';
    d.imagens.forEach(function (im) {
      var fig = document.createElement('figure'), falas = im.falas || [];
      fig.dataset.n = im.n; fig.dataset.arq = im.arq;
      if (im.medidas) {
        fig.className = 'com-medidas'; fig.style.aspectRatio = im.medidas[0] + '/' + im.medidas[1];
        fig.dataset.w = im.medidas[0]; fig.dataset.h = im.medidas[1];
      }
      var img = document.createElement('img');
      img.src = d.base + (d.sub || '') + encodeURIComponent(im.arq); img.alt = 'Imagem ' + im.n + ': ' + im.arq; img.loading = 'lazy'; img.decoding = 'async';
      fig.appendChild(img);
      if (im.medidas && im.patch) {                                   // texto original apagado, por cima da imagem
        var limpa = document.createElement('img'); limpa.className = 'patch'; limpa.alt = ''; limpa.decoding = 'async';
        limpa.src = d.base + prefixoLimpeza + encodeURIComponent(im.patch);
        fig.appendChild(limpa);
      }
      if (im.medidas && falas.length) {
        var svg = elSvg('svg', { viewBox: '0 0 ' + im.medidas[0] + ' ' + im.medidas[1], 'class': 'tr-svg', 'aria-hidden': 'true' });
        falas.forEach(function (fala) { var g = elSvg('g', {}); svg.appendChild(g); textos.push({ g: g, fala: fala, medidas: im.medidas }); });
        fig.appendChild(svg);
      }
      principal.appendChild(fig);
    });
    figuras = [].slice.call(principal.querySelectorAll('figure'));
    var fim = document.createElement('p'); fim.className = 'fim';
    fim.textContent = 'Fim de “' + d.titulo + '” — ' + d.imagens.length + ' imagem(ns).';
    $('fim').appendChild(fim);
    document.title = d.titulo;
    window.BAIXADOR_BASE = d.base;
    ajustarTudo();
    if (document.fonts && document.fonts.load) Object.keys(ESTILOS).forEach(function (k) { document.fonts.load(cssDaFonte(ESTILOS[k])).then(ajustarTudo, function () {}); });
  }

  /* ---------- progresso lateral: um quadradinho por página; clicar leva à página; mostra o número ---------- */
  var barra = $('progresso'), bolha = $('pq-num'), quadrados = [], paginaAtual = 0, ocultarBolha = null;
  function mostrarNumero(btn, ms) {
    var r = btn.getBoundingClientRect();
    bolha.textContent = btn.dataset.n + ' / ' + figuras.length;
    bolha.style.top = (r.top + r.height / 2) + 'px'; bolha.style.left = (r.right + 6) + 'px'; bolha.hidden = false;
    clearTimeout(ocultarBolha);
    if (ms) ocultarBolha = setTimeout(esconderNumero, ms);
  }
  function esconderNumero() { clearTimeout(ocultarBolha); bolha.hidden = true; }
  function montarProgresso() {
    barra.textContent = ''; quadrados = []; paginaAtual = 0;
    figuras.forEach(function (fig, k) {
      var b = document.createElement('button'); b.type = 'button'; b.dataset.n = k + 1; b.tabIndex = -1;
      b.setAttribute('aria-label', 'Ir para a página ' + (k + 1) + ' de ' + figuras.length);
      b.addEventListener('focus', function () { mostrarNumero(b); });
      b.addEventListener('blur', esconderNumero);
      barra.appendChild(b); quadrados.push(b);
    });
    atualizarProgresso();
  }
  // Toque, clique ou arrasto na barra: a página vem da altura do dedo (a barra ocupa a tela toda, então cada página é uma faixa fina).
  function paginaDaAltura(y) {
    var r = barra.getBoundingClientRect(), n = quadrados.length;
    return Math.max(0, Math.min(n - 1, Math.floor((y - r.top) / r.height * n)));
  }
  function irPara(k, ms) {
    figuras[k].scrollIntoView({ block: 'start' });
    mostrarNumero(quadrados[k]);
  }
  var arrastando = false;
  function selecionar() { barra.classList.add('aberta'); }
  function desselecionar() { barra.classList.remove('aberta'); esconderNumero(); }
  var toqueNaBarra = null;
  barra.addEventListener('pointerdown', function (e) {
    if (!quadrados.length) return;
    // dedo na barra fechada: pode ser só o começo de uma rolagem pela borda. Só vale se for um toque (pointerup sem o navegador assumir o gesto).
    if (e.pointerType === 'touch' && !barra.classList.contains('aberta')) { toqueNaBarra = e.pointerId; return; }
    arrastando = true; selecionar();
    try { barra.setPointerCapture(e.pointerId); } catch (_) {}
    irPara(paginaDaAltura(e.clientY));
    e.preventDefault();
  });
  barra.addEventListener('pointermove', function (e) {
    if (arrastando) irPara(paginaDaAltura(e.clientY));
    else if (e.pointerType === 'mouse' && quadrados.length && !barra.classList.contains('aberta')) mostrarNumero(quadrados[paginaDaAltura(e.clientY)]);
  });
  function soltar() { arrastando = false; if (barra.classList.contains('aberta')) mostrarNumero(quadrados[paginaAtual - 1] || quadrados[0]); }
  barra.addEventListener('pointerup', function (e) {
    if (toqueNaBarra === e.pointerId) { toqueNaBarra = null; selecionar(); irPara(paginaDaAltura(e.clientY)); }
    soltar();
  });
  barra.addEventListener('pointercancel', function () { toqueNaBarra = null; soltar(); });
  barra.addEventListener('pointerleave', function (e) { if (!arrastando && e.pointerType === 'mouse' && !barra.classList.contains('aberta')) esconderNumero(); });
  // selecionada fica assim até tocar em outro lugar
  document.addEventListener('pointerdown', function (e) { if (barra.classList.contains('aberta') && !barra.contains(e.target)) desselecionar(); }, true);
  // Chegar ao fim do capítulo (rolando de verdade, não só abrir uma página curta) marca como lido.
  // Notebook: no servidor (a porta muda a cada abertura, o LocalStorage seria perdido). Celular: LocalStorage (porta fixa).
  var marcado = false;
  function marcarLido() {
    if (marcado || !relCanonico) return; marcado = true;
    if (tok) fetch(api('/api/lidos'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rel: relCanonico, lido: true }) }).catch(function () { marcado = false; });
    else { try { localStorage.setItem('lido:' + relCanonico, '1'); var hh = histLocal(); hh.lidos = hh.lidos || {}; hh.lidos[relCanonico] = { v: true, t: Date.now() }; localStorage.setItem(HIST, JSON.stringify(hh)); } catch (_) {} sincronizarLeitura(true); }
  }
  // Fim de verdade: o rodapé da última página já está na tela (antes bastava a ÚLTIMA página passar de 40% da altura, o que marcava "lido" com ela quase toda por ler).
  function chegouAoFim() {
    var u = figuras[figuras.length - 1];
    return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2 || (!!u && u.getBoundingClientRect().bottom <= window.innerHeight + 2);
  }
  function atualizarProgresso() {
    var total = figuras.length; if (!total) return;
    var p = 1;
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) p = total;   // chegou ao fim
    else { var meio = window.innerHeight * 0.4; for (var j = 0; j < total; j++) { if (figuras[j].getBoundingClientRect().top <= meio) p = j + 1; else break; } }
    if (p === total && window.scrollY > 0 && chegouAoFim()) marcarLido();
    if (p === paginaAtual) return;
    paginaAtual = p;
    if (barra.classList.contains('aberta') && !arrastando) mostrarNumero(quadrados[p - 1]);
    for (var m = 0; m < total; m++) quadrados[m].className = m < p - 1 ? 'lido' : (m === p - 1 ? 'atual' : '');
  }
  var agendado = false;
  function agendar() { if (agendado) return; agendado = true; requestAnimationFrame(function () { agendado = false; atualizarProgresso(); }); }
  window.addEventListener('scroll', agendar, { passive: true });
  window.addEventListener('resize', agendar);
  window.addEventListener('load', agendar);
  if ('ResizeObserver' in window) new ResizeObserver(agendar).observe(principal);

  /* ---------- botões flutuantes: aparecem/somem com dois cliques (ou dois toques) na leitura ---------- */
  var flut = $('flutuantes'), painel = $('painel-lista'), botaoLista = $('lista'), casa = $('casa'), livro = $('livro');
  casa.href = tok ? '/?' + qt + '#biblioteca' : '/';
  var ultimoToque = 0, fecharAjustes = function () {};              // fecharAjustes é preenchido por montarAjustes()
  function fecharLista() { painel.hidden = true; botaoLista.setAttribute('aria-expanded', 'false'); }
  function mostrarOuEsconder() {
    var agora = Date.now(); if (agora - ultimoToque < 450) return; ultimoToque = agora;   // dblclick + double-tap não contam duas vezes
    flut.hidden = !flut.hidden;
    if (flut.hidden) { fecharLista(); fecharAjustes(); }
  }
  /* Dois cliques/toques só valem com a página PARADA: nada de rolagem recente, nenhum deslocamento da página entre os dois
     toques e nenhum arrasto de dedo. Um toque que só para a rolagem (ou termina uma) é descartado e zera a sequência. */
  var PARADA_MS = 220, ultimaRolagem = 0, rolando = false, fimDaRolagem = null;
  function parada() { return !rolando && Date.now() - ultimaRolagem > PARADA_MS; }
  window.addEventListener('scroll', function () {
    ultimaRolagem = Date.now(); rolando = true;
    clearTimeout(fimDaRolagem); fimDaRolagem = setTimeout(function () { rolando = false; }, PARADA_MS);
  }, { passive: true });
  var cliques = [], bloqueioMouseAte = 0;
  principal.addEventListener('click', function (e) {
    if (e.detail === 1) cliques = [];                                 // primeiro clique da sequência
    cliques.push({ y: window.scrollY, ok: parada() });
    if (cliques.length > 2) cliques.shift();
  });
  principal.addEventListener('dblclick', function () {
    if (Date.now() < bloqueioMouseAte) return;                        // dblclick sintetizado depois de um toque descartado
    var par = cliques.slice(-2), mesmaPagina = par.length === 2 && par.every(function (c) { return c.ok && Math.abs(c.y - par[0].y) < 2; });
    cliques = [];
    if (mesmaPagina && parada()) mostrarOuEsconder();
  });
  var toque = null, atual = null;
  principal.addEventListener('touchstart', function (e) {
    var t = e.touches[0];
    atual = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, quando: Date.now(), sy: window.scrollY, moveu: false, rolava: !parada() } : null;
    if (!atual || atual.rolava) { toque = null; bloqueioMouseAte = Date.now() + 700; }   // este toque só parou a rolagem
  }, { passive: true });
  principal.addEventListener('touchmove', function (e) {
    if (!atual) return; var t = e.touches[0];
    if (Math.abs(t.clientX - atual.x) > 10 || Math.abs(t.clientY - atual.y) > 10) { atual.moveu = true; toque = null; }
  }, { passive: true });
  principal.addEventListener('touchcancel', function () { atual = null; toque = null; }, { passive: true });
  principal.addEventListener('touchend', function (e) {
    var t = e.changedTouches[0], agora = Date.now(), a = atual; atual = null;
    if (!a || a.rolava || a.moveu || agora - a.quando > 350 || Math.abs(window.scrollY - a.sy) > 1 || !parada()) { toque = null; bloqueioMouseAte = agora + 700; return; }
    if (toque && agora - toque.quando < 320 && Math.abs(t.clientX - toque.x) < 30 && Math.abs(t.clientY - toque.y) < 30 && Math.abs(window.scrollY - toque.sy) < 2) { toque = null; mostrarOuEsconder(); }
    else toque = { quando: agora, x: t.clientX, y: t.clientY, sy: window.scrollY };
  }, { passive: true });
  /* ---------- zoom com dois dedos: abrir os dedos aumenta (até 4x), fechar volta; perto de 1x encaixa no tamanho padrão ----------
     Como visualizadores de imagem: o ponto entre os dedos fica parado e o zoom cresce a partir dele. Vertical = rolagem da página;
     horizontal = deslocamento próprio (margem negativa em `panX`), sem depender da rolagem lateral do navegador. Com zoom, um dedo só também arrasta de lado. */
  var zoom = 1, larguraBase = 0, panX = 0, pinca = null, arrasto = null, ZOOM_MAX = 4, ZOOM_MIN = 0.25, modoZoom = 'web';
  function distancia(t) { return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY); }
  function largTela() { return document.documentElement.clientWidth; }
  // transform em vez de margem: deslocar de lado não refaz o layout da página (era isso que travava o arrasto)
  function posicionar() { var m = zoom > 1; principal.style.margin = m ? '0' : ''; principal.style.transform = m ? 'translate3d(' + (-panX) + 'px,0,0)' : ''; principal.style.willChange = m ? 'transform' : ''; }
  // largura padrão da coluna, medida sem o zoom aplicado (com zoom ≠ 1 o `width` inline já mudou)
  function medirBase() { var w = principal.style.width; principal.style.width = ''; larguraBase = principal.offsetWidth; principal.style.width = w; }
  // zoom próprio de CADA página (capítulo): chave = leitor (biblioteca/web) + capítulo; só mexe na área de leitura, nunca no zoom do navegador
  function chaveZoom() { return 'baixador.zoom:' + modoZoom + ':' + relCanonico; }
  function guardarZoom() { try { if (zoom === 1) localStorage.removeItem(chaveZoom()); else localStorage.setItem(chaveZoom(), String(zoom)); } catch (e) {} }
  function lerZoom() { try { var z = parseFloat(localStorage.getItem(chaveZoom())); return z >= ZOOM_MIN && z <= ZOOM_MAX ? z : 1; } catch (e) { return 1; } }
  function aplicarZoom(z, mx, my) {
    var r = principal.getBoundingClientRect(), fx = (mx - r.left) / r.width, fy = (my - r.top) / r.height;
    zoom = z;
    principal.style.width = z === 1 ? '' : Math.round(larguraBase * z) + 'px';
    guardarZoom(); if (typeof estadoZoom === 'function') estadoZoom();
    var nl = larguraBase * z;
    panX = z === 1 ? 0 : Math.min(Math.max(0, fx * nl - mx), Math.max(0, nl - largTela()));   // o ponto sob os dedos fica no lugar
    posicionar();
    window.scrollBy(0, principal.getBoundingClientRect().top + fy * principal.getBoundingClientRect().height - my);
  }
  principal.addEventListener('touchstart', function (e) {
    arrasto = e.touches.length === 1 ? { x: e.touches[0].clientX } : null;
    if (e.touches.length !== 2) { if (pinca) fimPinca(); return; }
    medirBase();
    if (pinca) fimPinca();
    pinca = { d: distancia(e.touches), z: zoom };
    principal.addEventListener('touchmove', mexerPinca, { passive: false });
  }, { passive: true });
  // um dedo: ouvinte passivo (não segura a rolagem vertical do navegador); dois dedos: ouvinte que pode cancelar, ligado só durante a pinça
  var quadro = 0;
  function fimPinca() { pinca = null; principal.removeEventListener('touchmove', mexerPinca, { passive: false }); }
  function mexerPinca(e) {
    var t = e.touches;
    if (!pinca || t.length !== 2) return;
    if (e.cancelable) e.preventDefault();
    var z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, pinca.z * distancia(t) / pinca.d));
    if (z !== zoom) aplicarZoom(z, (t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2);
  }
  principal.addEventListener('touchmove', function (e) {
    var t = e.touches;
    if (!arrasto || t.length !== 1 || zoom <= 1) return;
    panX = Math.min(Math.max(0, panX - (t[0].clientX - arrasto.x)), larguraBase * zoom - largTela()); arrasto.x = t[0].clientX;
    if (!quadro) quadro = requestAnimationFrame(function () { quadro = 0; posicionar(); });   // uma atualização por quadro, por mais toques que cheguem
  }, { passive: true });
  principal.addEventListener('touchend', function (e) {
    if (e.touches.length === 1) arrasto = { x: e.touches[0].clientX };          // soltou um dos dois dedos: o que sobrou continua arrastando
    if (!pinca || e.touches.length >= 2) return;
    fimPinca();
    if (Math.abs(zoom - 1) < 0.08) aplicarZoom(1, largTela() / 2, innerHeight / 2);          // quase no padrão: volta ao padrão
  }, { passive: true });
  principal.addEventListener('touchcancel', function () { if (pinca) fimPinca(); arrasto = null; }, { passive: true });
  /* Botões de zoom (+ / −): mesmo mecanismo da pinça, centrado na tela, em passos de 25%, de 25% a 400%. */
  var zMais = $('zoom-mais'), zMenos = $('zoom-menos'), PASSO_ZOOM = 0.25;     // (sem os botões fora do notebook: zMais/zMenos nulos)
  function estadoZoom() { if (!zMais) return; var z = Math.round(zoom * 100); zMais.setAttribute('aria-disabled', String(zoom >= ZOOM_MAX - 0.001)); zMenos.setAttribute('aria-disabled', String(zoom <= ZOOM_MIN + 0.001)); zMais.title = 'Aumentar o zoom (' + z + '%)'; zMenos.title = 'Diminuir o zoom (' + z + '%)'; }
  function passoZoom(sinal) {
    medirBase();
    var alvo = Math.round((zoom + sinal * PASSO_ZOOM) / PASSO_ZOOM) * PASSO_ZOOM;
    alvo = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, alvo));
    if (alvo !== zoom) aplicarZoom(alvo, largTela() / 2, innerHeight / 2);
    estadoZoom();
  }
  if (zMais) { zMais.addEventListener('click', function () { passoZoom(1); }); zMenos.addEventListener('click', function () { passoZoom(-1); }); }
  principal.addEventListener('touchend', estadoZoom, { passive: true });
  /* Com zoom, o computador também desloca de lado: arrastar com o mouse ou rolar na horizontal (trackpad / shift + roda). */
  function deslocar(dx) { if (zoom <= 1) return; panX = Math.min(Math.max(0, panX + dx), Math.max(0, larguraBase * zoom - largTela())); posicionar(); }
  window.addEventListener('wheel', function (e) {
    if (zoom <= 1 || e.ctrlKey) return;
    var dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX; if (!dx) return;
    e.preventDefault(); deslocar(dx);
  }, { passive: false });
  var arrastoMouse = null;
  principal.addEventListener('pointerdown', function (e) { if (e.pointerType === 'mouse' && e.button === 0 && zoom > 1) { arrastoMouse = e.clientX; principal.style.cursor = 'grabbing'; } });
  window.addEventListener('pointermove', function (e) { if (arrastoMouse === null || e.pointerType !== 'mouse') return; deslocar(arrastoMouse - e.clientX); arrastoMouse = e.clientX; });
  window.addEventListener('pointerup', function () { arrastoMouse = null; principal.style.cursor = ''; });
  var larguraTela = innerWidth;
  window.addEventListener('resize', function () { if (innerWidth === larguraTela) return; larguraTela = innerWidth; if (zoom !== 1) { medirBase(); aplicarZoom(zoom, largTela() / 2, innerHeight / 2); } estadoZoom(); });   // girar a tela refaz a largura do zoom da página (a barra de endereço mexe só na altura)
  botaoLista.addEventListener('click', function () {
    var abrir = painel.hidden; if (abrir) fecharAjustes(); painel.hidden = !abrir; botaoLista.setAttribute('aria-expanded', abrir ? 'true' : 'false');
    if (abrir) { var atual = painel.querySelector('[aria-current=true]'); if (atual) atual.scrollIntoView({ block: 'center' }); }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') fecharLista(); });
  document.addEventListener('click', function (e) { if (!painel.hidden && !painel.contains(e.target) && !botaoLista.contains(e.target)) fecharLista(); });
  /* ---------- original / tradução: só esconde os textos sobrepostos; a posição de leitura não muda ---------- */
  var idioma = $('idioma'), CHAVE_IDIOMA = 'baixador.original';
  function lerPreferencia() { try { return localStorage.getItem(CHAVE_IDIOMA) === '1'; } catch (_) { return false; } }
  function aplicarIdioma(original) {
    document.body.classList.toggle('original', original);
    idioma.setAttribute('aria-pressed', String(original));
    var rotulo = original ? 'Ver a tradução' : 'Ver o idioma original';
    idioma.title = rotulo; idioma.setAttribute('aria-label', rotulo);
  }
  function atualizarIdioma() {
    var tem = !!principal.querySelector('.tr-svg, .patch');
    if (tem) idioma.removeAttribute('aria-disabled'); else idioma.setAttribute('aria-disabled', 'true');
    aplicarIdioma(tem && lerPreferencia());
    if (!tem) { idioma.title = 'Este capítulo não tem tradução'; idioma.setAttribute('aria-label', idioma.title); }
  }
  idioma.addEventListener('click', function () {
    if (idioma.getAttribute('aria-disabled') === 'true') return;
    var original = !document.body.classList.contains('original'), y = window.scrollY;
    aplicarIdioma(original); window.scrollTo(0, y);
    try { localStorage.setItem(CHAVE_IDIOMA, original ? '1' : '0'); } catch (_) {}
  });
  if (document.fonts) { if (document.fonts.ready) document.fonts.ready.then(ajustarTudo); if (document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', ajustarTudo); }   // a fonte embutida chega depois do 1º cálculo
  var nomeObra = '';                                                 // preenchido quando a biblioteca responde
  function urlObra(nome) { return (tok ? '/?' + qt + '&obra=' : '/?obra=') + encodeURIComponent(nome) + (tok ? '#biblioteca' : ''); }
  livro.addEventListener('click', function () { if (nomeObra) location.href = urlObra(nomeObra); });
  $('fechar-lista').addEventListener('click', fecharLista);

  /* ---------- posição real do capítulo na obra, lista de capítulos e navegação ---------- */
  var relCanonico = relPedido;
  function href(c) { return '/leitor?c=' + encodeURIComponent(c.rel) + (qt ? '&' + qt : ''); }
  function ligar(a, c) { if (c) { a.href = href(c); a.removeAttribute('aria-disabled'); } else { a.removeAttribute('href'); a.setAttribute('aria-disabled', 'true'); } }
  function numero(c) { var n = parseFloat(c.numero); return isFinite(n) && String(c.numero).trim() !== '' ? n : null; }
  function posicao(obra, i) {
    // Número real do capítulo / último número existente na obra (ex.: 172/175). Sem números, a posição na lista.
    var atual = obra.capitulos[i], ultimo = null;
    obra.capitulos.forEach(function (c) { var n = numero(c); if (n !== null && (ultimo === null || n > numero(ultimo))) ultimo = c; });
    if (numero(atual) !== null && ultimo) return { atual: String(atual.numero), total: String(ultimo.numero) };
    return { atual: String(i + 1), total: String(obra.capitulos.length) };
  }
  function desenharObra(obra, i) {
    var pos = posicao(obra, i), el = $('cap-pos'); el.textContent = '';
    var b = document.createElement('b'); b.textContent = pos.atual; var de = document.createElement('i'); de.textContent = '/' + pos.total;
    el.append(b, de); el.title = 'Capítulo ' + pos.atual + ' de ' + pos.total;
    ligar($('anterior'), obra.capitulos[i - 1]); ligar($('proximo'), obra.capitulos[i + 1]);
    var ul = $('lista-caps'); ul.textContent = '';
    for (var k = obra.capitulos.length - 1; k >= 0; k--) {            // do mais novo para o mais antigo
      var c = obra.capitulos[k], li = document.createElement('li'), a = document.createElement('a');
      var n = document.createElement('b'); n.textContent = numero(c) !== null ? 'Cap. ' + c.numero : (c.rotulo || c.rel); a.appendChild(n);
      if (numero(c) !== null && c.titulo) { var t = document.createElement('span'); t.textContent = c.titulo; a.appendChild(t); }
      if (k === i) { a.setAttribute('aria-current', 'true'); a.addEventListener('click', function (ev) { ev.preventDefault(); fecharLista(); }); a.href = '#'; }
      else a.href = href(c);
      li.appendChild(a); ul.appendChild(li);
    }
    var nav = $('navcap'); nav.textContent = '';
    var voltar = document.createElement('a'); voltar.textContent = '‹ Obra'; voltar.title = 'Voltar para a página da obra'; voltar.href = urlObra(obra.nome);
    var prox = obra.capitulos[i + 1], seguinte = document.createElement('a');
    if (prox) { seguinte.textContent = 'Próximo ›'; seguinte.className = 'principal'; seguinte.href = href(prox); seguinte.title = prox.rotulo || ''; }
    else { seguinte.textContent = 'Último capítulo'; seguinte.setAttribute('aria-disabled', 'true'); }
    nav.append(voltar, seguinte);
    nav.hidden = false;
  }
  function carregarObra() {
    if (raizId) return;                                               // pasta de fora da biblioteca: sem obra, sem navegação
    fetch(api('/api/biblioteca'), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
      var obra = null, i = -1;
      (d.obras || []).forEach(function (o) { o.capitulos.forEach(function (c, k) { if (c.rel === relCanonico) { obra = o; i = k; } }); });
      if (obra) { nomeObra = obra.nome; livro.removeAttribute('aria-disabled'); desenharObra(obra, i); }
    }).catch(function () {});
  }

  /* ---------- leitura da biblioteca (verificação): código e dados à parte, carregados só quando o servidor marca admin ---------- */
  function carregarVerificacao(d) {
    window.LEITOR = { dados: d, figuras: figuras, api: api, principal: principal };
    var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/estatico/verificacao.css'; document.head.appendChild(l);
    var sc = document.createElement('script'); sc.src = '/estatico/verificacao.js'; document.body.appendChild(sc);
  }

  /* ---------- retomar leitura: salva (p, n, f) com calma e volta exatamente ao ponto ---------- */
  var HIST = 'baixador.hist';                                         // celular/app: histórico local, sincronizado pela biblioteca; notebook: no servidor
  function histLocal() { try { return JSON.parse(localStorage.getItem(HIST)) || {}; } catch (_) { return {}; } }
  function posicaoAtual() {
    var total = figuras.length; if (!total) return null;
    var meio = window.innerHeight * 0.4, p = 1;
    for (var j = 0; j < total; j++) { if (figuras[j].getBoundingClientRect().top <= meio) p = j + 1; else break; }
    var r = figuras[p - 1].getBoundingClientRect();
    var f = r.height > 0 ? Math.min(1, Math.max(0, (meio - r.top) / r.height)) : 0;
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) { p = total; f = 1; }   // chegou ao fim: capítulo terminado
    return { p: p, n: total, f: Math.round(f * 1000) / 1000 };
  }
  var sincLeitor = null;
  function sincronizarLeitura(forcar) {                               // celular/app: leva a posição ao notebook enquanto lê (sem botão; no máx. 1 envio por 8 s)
    if (tok || !window.Sincronia) return;
    sincLeitor = sincLeitor || window.Sincronia.criar(localStorage);
    var enviar = window.LEITOR_ENVIAR || function (c) { return fetch('/api/app/sincronia', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) }).then(function (r) { return r.ok ? r.json() : Promise.reject(new Error(String(r.status))); }); };
    sincLeitor.sincronizar(enviar, forcar).catch(function () {});
  }
  var ultimaGravada = null;
  function gravarPosicao(rapido) {
    var a = posicaoAtual(); if (!a || !relCanonico || (window.scrollY === 0 && a.p === 1)) return;
    if (ultimaGravada && ultimaGravada.p === a.p && ultimaGravada.n === a.n && Math.abs(ultimaGravada.f - a.f) < 0.01) return;   // não mudou: sem escrita
    ultimaGravada = a;
    var t = Date.now();
    if (tok) fetch(api('/api/historico/posicao'), { method: 'POST', keepalive: !!rapido, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rel: relCanonico, p: a.p, n: a.n, f: a.f, t: t }) }).catch(function () { ultimaGravada = null; });
    else { var h = histLocal(); h.posicoes = h.posicoes || {}; h.posicoes[relCanonico] = { p: a.p, n: a.n, f: a.f, t: t }; try { localStorage.setItem(HIST, JSON.stringify(h)); } catch (_) {} sincronizarLeitura(!!rapido); }
  }
  var tPos = 0;
  window.addEventListener('scroll', function () { clearTimeout(tPos); tPos = setTimeout(gravarPosicao, 3000); }, { passive: true });   // só quando a rolagem para por 3 s
  document.addEventListener('visibilitychange', function () { if (document.hidden) gravarPosicao(true); });
  window.addEventListener('pagehide', function () { gravarPosicao(true); });

  var usouRolagem = false;
  ['wheel', 'touchstart', 'keydown'].forEach(function (ev) { window.addEventListener(ev, function () { usouRolagem = true; }, { passive: true, once: true }); });
  function aviso(texto, acao, rotulo) {
    var n = document.createElement('div'); n.id = 'retomado'; n.setAttribute('role', 'status');
    n.append(document.createTextNode(texto + ' '));
    if (acao) { var b = document.createElement('button'); b.type = 'button'; b.textContent = rotulo; b.addEventListener('click', function () { acao(); n.remove(); }); n.append(b); }
    document.body.append(n); setTimeout(function () { n.remove(); }, 8000);
  }
  function irParaPosicao(pos) {
    var fig = figuras[pos.p - 1]; if (!fig) return;
    var r = fig.getBoundingClientRect();
    window.scrollTo(0, Math.max(0, window.scrollY + r.top + pos.f * r.height - window.innerHeight * 0.4));
  }
  function retomar(pos) {
    if (!pos || pos.p >= pos.n || pos.n !== figuras.length || (pos.p === 1 && pos.f < 0.02) || location.hash || params.get('inicio') === '1' || params.get('pagina')) return;
    ultimaGravada = { p: pos.p, n: pos.n, f: pos.f };
    var tentativas = 0;
    function aplicar() { if (usouRolagem) return; irParaPosicao(pos); }
    aplicar();
    principal.addEventListener('load', function () { if (++tentativas < 400) aplicar(); }, true);   // imagens carregando mudam a altura: reajusta até a pessoa rolar
    window.addEventListener('load', aplicar);
    setTimeout(function () { usouRolagem = true; }, 6000);
    aviso('Retomado na página ' + pos.p + ' de ' + pos.n + '.', function () { usouRolagem = true; window.scrollTo(0, 0); }, 'Começar do início');
  }
  function irParaPaginaPedida() {                                    // ?pagina=N (vem da pesquisa): abre direto na página da fala
    var n = parseInt(params.get('pagina'), 10); if (!(n >= 1) || !figuras[n - 1]) return;
    function ir() { if (!usouRolagem) figuras[n - 1].scrollIntoView(); }
    ir(); principal.addEventListener('load', ir, true); window.addEventListener('load', ir); setTimeout(function () { usouRolagem = true; }, 6000);
  }
  function carregarPosicao() {
    if (params.get('pagina')) { irParaPaginaPedida(); return; }
    if (tok) fetch(api('/api/historico'), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (h) { retomar((h.posicoes || {})[relCanonico]); }).catch(function () {});
    else retomar((histLocal().posicoes || {})[relCanonico]);
  }

  /* ---------- atalhos de teclado (nunca dentro de campos de texto) ---------- */
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    var alvo = e.target, tag = alvo && alvo.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (alvo && alvo.isContentEditable)) return;
    var k = e.key.length === 1 ? e.key.toLowerCase() : e.key, passo = Math.round(window.innerHeight * 0.85);
    if (k === 'ArrowRight' || k === 'ArrowLeft') { var a = $(k === 'ArrowRight' ? 'proximo' : 'anterior'); if (a && a.getAttribute('href')) { e.preventDefault(); a.click(); } }
    else if (k === 'j') window.scrollBy({ top: passo, behavior: 'smooth' });
    else if (k === 'k') window.scrollBy({ top: -passo, behavior: 'smooth' });
    else if (k === ' ' && tag !== 'BUTTON' && tag !== 'A') { e.preventDefault(); window.scrollBy({ top: e.shiftKey ? -passo : passo, behavior: 'smooth' }); }
    else if (k === 't') idioma.click();
  });

  /* ---------- ajustes de leitura (guardados neste aparelho) ---------- */
  var CHAVE_AJ = 'baixador.ajustes', FUNDOS = [['#10151c', 'Padrão'], ['#000000', 'Preto'], ['#1e1e1e', 'Cinza escuro'], ['#f4efe4', 'Papel']];
  var aj = (function () { try { return JSON.parse(localStorage.getItem(CHAVE_AJ)) || {}; } catch (_) { return {}; } })();
  function aplicarAjustes() {
    var raiz = document.documentElement.style;
    if (aj.largura) raiz.setProperty('--largura', aj.largura + 'px'); else raiz.removeProperty('--largura');
    if (aj.fundo) raiz.setProperty('--fundo', aj.fundo); else raiz.removeProperty('--fundo');
    var claro = aj.fundo === '#f4efe4';                              // fundo claro: texto e painéis da página (não dos botões) ficam escuros
    [['--texto', '#1b1b1b'], ['--suave', '#555a63'], ['--painel', '#e6dfcf'], ['--borda', '#c9c0ac']].forEach(function (v) { if (claro) raiz.setProperty(v[0], v[1]); else raiz.removeProperty(v[0]); });
    principal.style.filter = aj.brilho && aj.brilho !== 100 ? 'brightness(' + aj.brilho / 100 + ')' : '';
  }
  function salvarAjustes() { try { localStorage.setItem(CHAVE_AJ, JSON.stringify(aj)); } catch (_) {} aplicarAjustes(); }
  var lock = null;
  function pedirTela() { if (!aj.tela || !navigator.wakeLock || document.hidden || lock) return; navigator.wakeLock.request('screen').then(function (l) { lock = l; l.addEventListener('release', function () { lock = null; }); }).catch(function () { lock = null; }); }
  function soltarTela() { if (lock) { lock.release().catch(function () {}); lock = null; } }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) pedirTela(); });
  function montarAjustes() {
    var col = $('coluna'); if (!col) return;
    var b = document.createElement('button'); b.type = 'button'; b.id = 'ajustes'; b.title = 'Ajustes de leitura'; b.setAttribute('aria-label', 'Ajustes de leitura'); b.setAttribute('aria-expanded', 'false');
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>';
    col.append(b);
    var pn = document.createElement('div'); pn.className = 'fl'; pn.id = 'painel-ajustes'; pn.hidden = true;
    function linha(rotulo, ctl) { var l = document.createElement('label'); l.append(document.createTextNode(rotulo)); l.append(ctl); return l; }
    var larg = document.createElement('input'); larg.type = 'range'; larg.min = 480; larg.max = 1400; larg.step = 20; larg.value = aj.largura || 800;
    larg.addEventListener('input', function () { aj.largura = Number(larg.value); salvarAjustes(); medirBase(); if (zoom !== 1) aplicarZoom(zoom, largTela() / 2, innerHeight / 2); });
    var bri = document.createElement('input'); bri.type = 'range'; bri.min = 40; bri.max = 120; bri.step = 5; bri.value = aj.brilho || 100;
    bri.addEventListener('input', function () { aj.brilho = Number(bri.value); salvarAjustes(); });
    var cores = document.createElement('div'); cores.className = 'cores';
    FUNDOS.forEach(function (f) { var c = document.createElement('button'); c.type = 'button'; c.title = f[1]; c.setAttribute('aria-label', 'Fundo ' + f[1]); c.style.background = f[0]; c.addEventListener('click', function () { aj.fundo = f[0] === '#10151c' ? '' : f[0]; salvarAjustes(); }); cores.append(c); });
    var tela = document.createElement('input'); tela.type = 'checkbox'; tela.checked = !!aj.tela;
    var suportaTela = !!navigator.wakeLock; if (!suportaTela) tela.disabled = true;
    tela.addEventListener('change', function () { aj.tela = tela.checked; salvarAjustes(); if (aj.tela) pedirTela(); else soltarTela(); });
    var rst = document.createElement('button'); rst.type = 'button'; rst.className = 'rst'; rst.textContent = 'Restaurar padrão';
    rst.addEventListener('click', function () { aj = {}; salvarAjustes(); medirBase(); if (zoom !== 1) aplicarZoom(zoom, largTela() / 2, innerHeight / 2); soltarTela(); larg.value = 800; bri.value = 100; tela.checked = false; });
    pn.append(linha('Largura (computador)', larg), linha('Brilho', bri), linha('Fundo', cores), linha('Manter a tela ligada' + (suportaTela ? '' : ' (este navegador não permite)'), tela), rst);
    document.body.append(pn);
    fecharAjustes = function () { pn.hidden = true; b.setAttribute('aria-expanded', 'false'); };
    b.addEventListener('click', function (e) { e.stopPropagation(); if (pn.hidden) fecharLista(); pn.hidden = !pn.hidden; b.setAttribute('aria-expanded', String(!pn.hidden)); });
    document.addEventListener('click', function (e) { if (!pn.hidden && !pn.contains(e.target) && e.target !== b && !b.contains(e.target)) { pn.hidden = true; b.setAttribute('aria-expanded', 'false'); } });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !pn.hidden) { pn.hidden = true; b.setAttribute('aria-expanded', 'false'); } });
  }
  aplicarAjustes();
  /* Escala da interface: zoom do navegador abaixo de 100% (devicePixelRatio < 1) encolheria também botões e textos; --ui os devolve ao tamanho normal. */
  function escalaDaInterface() { var d = window.devicePixelRatio || 1; var r = document.documentElement.style; r.setProperty('--ui', d < 1 ? Math.min(4, 1 / d).toFixed(3) : '1'); r.setProperty('--ui-bt', d < 1 ? Math.min(4, Math.max(1, 0.75 / d)).toFixed(3) : '1'); }   // botões laterais: piso de 75% do tamanho normal
  escalaDaInterface();
  window.addEventListener('resize', escalaDaInterface);

  /* ---------- início ---------- */
  var acesso = fetch(api('/api/leitura', 'c=' + encodeURIComponent(relPedido) + (raizId ? '&r=' + encodeURIComponent(raizId) : '')), { cache: 'no-store' });
  var configTraducao = fetch(api('/api/traducao/config'), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; });
  acesso.then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); }).then(function (d) {
    return configTraducao.then(function (c) { fundoTexto = !c || c.fundo_texto !== false; return d; });
  }).then(function (d) {
    relCanonico = d.rel; modoZoom = tok ? 'biblioteca' : 'web';
    var z0 = lerZoom(); if (z0 !== 1) { medirBase(); aplicarZoom(z0, largTela() / 2, 0); }   // devolve o zoom que esta página tinha
    estadoZoom();
    montar(d); montarProgresso(); atualizarIdioma(); carregarObra(); montarAjustes(); pedirTela(); carregarPosicao();
    if (d.admin) carregarVerificacao(d);                             // leitura da BIBLIOTECA: só o notebook manda d.admin e entrega estes arquivos
    document.addEventListener('visibilitychange', function () { if (!document.hidden) carregarObra(); });
    setInterval(function () { if (!document.hidden) carregarObra(); }, 20000);   // capítulos novos: o "172/175" acompanha
  }).catch(function (erro) {
    var p = $('carregando');
    p.textContent = erro === 401 || erro === 403 ? 'Sem acesso. Abra o leitor pelo programa.' : 'Capítulo não encontrado.';
  });
})();