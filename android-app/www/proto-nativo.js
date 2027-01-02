/* Leitor padrão dos capítulos baixados (plugin LeitorNativo). Aqui fica o que o leitor guarda, nos MESMOS lugares do leitor
   da WebView: "pos:<id>", "lido:<id>", o histórico "baixador.hist" (sincronizado pelo app.js) e a preferência "baixador.original".
   As falas traduzidas são desenhadas aqui com o mesmo código do leitor (desenho.js e layout.js, copiados de web/leitor), uma
   imagem transparente por fala, já na largura da tela; o nativo as guarda (cache) e as coloca sobre a página.
   Capítulo que não está no celular vem do notebook para arquivos temporários (BaixadorOnline, no app.js).
   O leitor da WebView continua só para o formato antigo e para quando não há como gravar o temporário. */
(function () {
  'use strict';
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
  var nativo = (Cap.Plugins && Cap.Plugins.LeitorNativo) || Cap.registerPlugin('LeitorNativo');
  var FORMATO = 1;                        // aumente se o desenho das falas mudar (invalida o cache)
  var atual = null, pedidoDeAbrir = 0, rolagemDaLista = 0, destino = '', baixando = null;   // baixando: AbortController do capítulo vindo do notebook
  var tradutor = (Cap.Plugins && Cap.Plugins.TradutorTela) || null, Tela = window.TelaTraducao;

  function pedido(r) { return new Promise(function (ok, erro) { r.onsuccess = function () { ok(r.result); }; r.onerror = function () { erro(r.error); }; }); }
  function banco() {
    var r = indexedDB.open('baixador-leitor', 1);
    r.onupgradeneeded = function () { var d = r.result; d.createObjectStore('obras', { keyPath: 'nome' }); d.createObjectStore('caps', { keyPath: 'id' }); d.createObjectStore('imgs', { keyPath: 'chave' }); };
    return pedido(r);
  }
  function ler(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function guardar(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
  function historico() { try { return JSON.parse(ler('baixador.hist')) || {}; } catch (_) { return {}; } }

  /* ---------- fontes embutidas (as mesmas do leitor.css) ---------- */
  var FONTES = [['Comic Neue', 'normal', 700, 'comic-neue-700'], ['Comic Neue', 'italic', 700, 'comic-neue-700-italic'],
    ['Barlow Condensed', 'normal', 600, 'barlow-condensed-600'], ['Barlow Condensed', 'italic', 600, 'barlow-condensed-600-italic'],
    ['Patrick Hand', 'normal', 400, 'patrick-hand-400']];
  var fontesProntas = null;
  function comoData(blob) {
    return new Promise(function (ok, erro) { var f = new FileReader(); f.onload = function () { ok(f.result); }; f.onerror = function () { erro(f.error); }; f.readAsDataURL(blob); });
  }
  function carregarFontes() {
    return fontesProntas || (fontesProntas = Promise.all(FONTES.map(async function (f) {
      var r = await fetch(f[3] + '.woff2'); if (!r.ok) throw new Error('fonte ' + f[3] + ' ausente');
      var dados = await comoData(await r.blob());
      var face = new FontFace(f[0], 'url(' + dados + ')', { style: f[1], weight: String(f[2]) });
      document.fonts.add(await face.load());
      return { familia: f[0], css: '@font-face{font-family:"' + f[0] + '";font-style:' + f[1] + ';font-weight:' + f[2] + ';src:url(' + dados + ') format("woff2")}' };
    })).catch(function (e) { fontesProntas = null; throw e; }));
  }

  /* ---------- falas: uma imagem transparente por balão ---------- */
  function imagem(src) { return new Promise(function (ok, erro) { var i = new Image(); i.onload = function () { ok(i); }; i.onerror = function () { erro(new Error('não consegui desenhar o texto traduzido')); }; i.src = src; }); }
  /* Texto do projeto de uma página, encaixado num SVG escondido (o mesmo encaixe do leitor da WebView). Quem chama remove o palco. */
  function montarPagina(im, referencia) {
    var D = window.Desenho, L = window.LeitorLayout, falas = im.falas;
    var palco = D.elSvg('svg', { viewBox: '0 0 ' + im.medidas[0] + ' ' + im.medidas[1], width: im.medidas[0], height: im.medidas[1] });
    palco.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden';
    document.body.append(palco);
    try {
      var grupos = falas.map(function () { var g = D.elSvg('g', {}); palco.appendChild(g); return g; });
      var ajuste = L.fitPagina(D.medidorDa({}), falas.map(function (f) { return { medir: D.medidorDa(f), texto: D.textoDaFala(f), caixa: f.caixa, fonteMax: f.fonteMax, perfil: f.perfil }; }), im.medidas, { referencia: referencia });
      falas.forEach(function (f, i) { D.escrever(grupos[i], f, ajuste[i]); });
      return { palco: palco, grupos: grupos, ajuste: ajuste };
    } catch (e) { palco.remove(); throw e; }
  }
  async function rasterizar(svg, w, h) {
    var img = await imagem('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
    var c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(img, 0, 0);
    var url = c.toDataURL('image/png');
    return url.slice(url.indexOf(',') + 1);
  }
  /* Um elemento (grupo, texto, fundo) vira uma imagem. escala = unidades do nativo por unidade da página. */
  async function sprite(el, escala, folga, css) {
    var b = el.getBBox(); if (!b.width || !b.height) return null;
    /* bordas pares: o nativo guarda no dobro da tela, e assim cada 2x2 cai num pixel inteiro (sem borrar a letra sem zoom) */
    var x0 = 2 * Math.floor((b.x - folga) * escala / 2), y0 = 2 * Math.floor((b.y - folga) * escala / 2);
    var w = 2 * Math.ceil((b.x + b.width + folga) * escala / 2) - x0, h = 2 * Math.ceil((b.y + b.height + folga) * escala / 2) - y0;
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="' + [x0 / escala, y0 / escala, w / escala, h / escala].join(' ') + '"><style>' + css + '</style>' +
      new XMLSerializer().serializeToString(el) + '</svg>';
    return { base64: await rasterizar(svg, w, h), x: x0, y: y0, w: w, h: h };
  }
  function cssDe(fontes, familia) { return fontes.filter(function (f) { return familia.indexOf('"' + f.familia + '"') >= 0; }).map(function (f) { return f.css; }).join(''); }
  /* Devolve [{ base64, x, y, w, h }] nas unidades do nativo, a partir do alto da página. */
  async function desenharPagina(im, escala, referencia, fontes) {
    var falas = im.falas || [], saida = [];
    if (!im.medidas || !falas.length) return saida;
    var m = montarPagina(im, referencia);
    try {
      for (var i = 0; i < falas.length; i++) {
        var s = await sprite(m.grupos[i], escala, Math.max(12, m.ajuste[i].size * 0.5), cssDe(fontes, window.Desenho.estiloDa(falas[i])[2]));   // folga: contorno, halo e fundo passam da caixa do texto
        if (s) saida.push(s);
      }
    } finally { m.palco.remove(); }
    return saida;
  }

  /* ---------- tradução de tela: o fluxo, a limpeza das letras e o desenho são os do tela.js ---------- */
  function referenciaDe(imagens) { return window.LeitorLayout.fonteDeReferencia([].concat.apply([], imagens.map(function (im) { return temFalas(im) ? im.falas : []; }))); }
  async function abrirImagem(a, arq) {
    var blob = a.temporario ? (a.arquivos[arq] ? await window.Armazem.lerArquivo(a.pasta, a.arquivos[arq]) : null) : await window.Armazem.blobDe(a.id, arq); if (!blob) throw new Error('imagem do capítulo ausente');
    var url = URL.createObjectURL(blob);
    try { return await imagem(url); } finally { URL.revokeObjectURL(url); }
  }
  async function desenharTraducao(a, i, blocos) {
    var im = a.imagens[i], fontes = await carregarFontes(), img = await abrirImagem(a, im.arq), W = img.naturalWidth;
    var remendo = !a.original && im.medidas && im.patch ? await abrirImagem(a, 'limpeza/' + im.patch).catch(function () { return null; }) : null;
    var projeto = [];
    if (!a.original && temFalas(im)) {
      var m = montarPagina(im, referenciaDe(a.imagens)), e = W / im.medidas[0];
      try { projeto = [].map.call(m.palco.querySelectorAll('text.tr'), function (n) { var c = n.getBBox(); return { x: c.x * e, y: c.y * e, width: c.width * e, height: c.height * e }; }); }
      finally { m.palco.remove(); }
    }
    var camada = Tela.montarCamada(img, remendo, projeto, blocos);
    if (!camada) return 0;
    var k = a.largura / W, saida = [], css = cssDe(fontes, '"Comic Neue"');
    camada.svg.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden';
    camada.svg.setAttribute('width', W); camada.svg.setAttribute('height', img.naturalHeight);
    document.body.append(camada.svg);
    try {
      for (var el of [].slice.call(camada.svg.children)) {
        if (el.tagName === 'image') {                                 // o fundo já apagado é um PNG: vai direto
          var x = +el.getAttribute('x'), y = +el.getAttribute('y'), w = +el.getAttribute('width'), h = +el.getAttribute('height'), url = el.getAttribute('href');
          saida.push({ base64: url.slice(url.indexOf(',') + 1), x: Math.round(x * k), y: Math.round(y * k), w: Math.round(w * k), h: Math.round(h * k) });
        } else { var s = await sprite(el, k, el.tagName === 'text' ? +el.getAttribute('font-size') * 0.2 : 1, css); if (s) saida.push(s); }
      }
    } finally { camada.svg.remove(); }
    await nativo.telaPagina({ sessao: a.sessao, versao: a.versaoTela, i: i, falas: saida });
    return camada.n;
  }
  function criarTela(a) {
    return Tela.criarFluxo(tradutor, {
      idioma: function () { return ler('baixador.tela.idioma') || 'en'; },
      avisar: function (t) { nativo.telaAviso({ sessao: a.sessao, texto: t }).catch(function () {}); },
      limpar: async function () { a.versaoTela = (await nativo.telaLimpar({ sessao: a.sessao })).versao; },
      fotografar: async function () {
        var r = await nativo.telaFoto({ sessao: a.sessao });
        return r.imagem ? { dados: r.imagem, trechos: r.trechos, s: r.escala } : null;
      },
      desenhar: function (t, blocos) { return desenharTraducao(a, t.i, blocos); },
    });
  }
  async function diagnosticar() {
    var texto = ['DIAGNÓSTICO (leitor nativo)  ' + new Date().toLocaleString('pt-BR'), navigator.userAgent, '', '--- leitor (JavaScript) ---', Tela.passos().join('\n'), '', '--- Android (Java) ---', await Tela.estadoAndroid(tradutor)].join('\n');
    await nativo.telaDiagnostico({ texto: texto });
  }
  function encerrarTela(a, liberar) {
    if (!a || !a.fluxo) return;
    a.fluxo.cancelar();
    if (liberar) tradutor.liberar().catch(function () {});
  }

  /* ---------- abrir um capítulo ---------- */
  function ordenar(a, b) {
    var x = parseFloat(a.numero), y = parseFloat(b.numero);
    if (isFinite(x) && isFinite(y) && x !== y) return x - y;
    return String(a.rotulo || a.id).localeCompare(String(b.rotulo || b.id), 'pt', { numeric: true });
  }
  async function chaveDoCache(imagens) {
    var b = new TextEncoder().encode(FORMATO + '|' + window.APP_VERSAO + '|' + JSON.stringify(imagens));
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
  }
  var temFalas = function (im) { return !!(im.medidas && im.falas && im.falas.length); };

  /* Desenha o que falta, começando pela página à vista (que muda enquanto você rola). Fechar o leitor encerra. */
  async function preparar(sessao, imagens, faltam, largura) {
    var referencia = referenciaDe(imagens);
    var fontes = null;
    try { fontes = await carregarFontes(); } catch (_) {}
    while (faltam.length && atual && atual.sessao === sessao) {
      var vista = atual.pagina, nota = function (i) { var d = i - vista; return d >= 0 ? d : -2 * d + 0.5; };
      var melhor = 0;
      for (var n = 1; n < faltam.length; n++) if (nota(faltam[n]) < nota(faltam[melhor])) melhor = n;
      var i = faltam.splice(melhor, 1)[0], falas = null;
      if (fontes) { try { falas = await desenharPagina(imagens[i], largura / imagens[i].medidas[0], referencia, fontes); } catch (_) {} }
      await nativo.pagina({ sessao: sessao, i: i, falas: falas || [], falhou: !falas });   // sem texto: a página fica no original
    }
  }

  function cancelarBaixando() { if (baixando) { baixando.abort(); baixando = null; } }
  function soltarTemp(a) { if (a && a.temporario && window.BaixadorOnline) window.BaixadorOnline.soltar(a.pasta); }
  function dizer(texto, ms) {                                    // com o leitor aberto o recado é dele; senão, o do app
    if (atual) { nativo.mensagem({ sessao: atual.sessao, texto: texto, ms: ms || 4000 }).catch(function () {}); return; }
    var t = document.getElementById('toast'); if (!t) return;
    t.textContent = texto; t.hidden = !texto; clearTimeout(dizer.t); dizer.t = setTimeout(function () { t.hidden = true; }, ms || 4000);
  }
  /* Capítulo que não está no celular: vem do notebook para arquivos temporários. */
  async function doNotebook(id) {
    var ctl = baixando = new AbortController(), ultimo = -1;
    dizer('Abrindo do notebook…', 60000);
    try {
      return await window.BaixadorOnline.abrir(id, ctl.signal, function (recebido, total) {
        var pc = total > 0 ? Math.floor(recebido * 20 / total) * 5 : -1;
        if (pc > ultimo && !ctl.signal.aborted) { ultimo = pc; dizer('Abrindo do notebook… ' + pc + '%', 60000); }
      });
    } finally { if (baixando === ctl) baixando = null; }
  }

  /* false = este leitor não serve para o capítulo (formato antigo, ou não deu para trazê-lo) ou não abriu: use o da WebView. */
  async function abrir(id, daLista) {
    var meu = ++pedidoDeAbrir, db = null, temp = null, online = window.BaixadorOnline;
    cancelarBaixando();
    if (daLista) rolagemDaLista = window.pageYOffset || 0;
    try {
      db = await banco();
      var cap = await pedido(db.transaction('caps').objectStore('caps').get(id));
      if (cap && !cap.pasta) return false;
      var daqui = !!cap;
      if (!cap) {
        if (!online || !online.ativo()) return false;
        db.close(); db = null;
        cap = temp = await doNotebook(id);
        if (meu !== pedidoDeAbrir) { soltarTemp(temp); return true; }
        db = await banco();
      }
      /* vindo do notebook, anterior/próximo seguem a lista dele (inclusive o que não foi baixado) */
      var doNote = online && online.ativo() && (!daqui || /^#\/online\//.test(location.hash)) ? online.capitulos(cap.obra) : null;
      var irmaos = doNote || (await pedido(db.transaction('caps').objectStore('caps').getAll())).filter(function (c) { return c.obra === cap.obra; }).sort(ordenar);
      if (!irmaos.some(function (c) { return c.id === id; })) irmaos = [cap];
      var abriveis = irmaos.filter(function (c) { return c.pasta || c.online || c.id === id; });
      var i = abriveis.findIndex(function (c) { return c.id === id; });
      var imagens = cap.dados.imagens;
      var paginas = imagens.map(function (im) {
        return { arquivo: cap.arquivos[im.arq] || '0'.repeat(64), limpeza: (im.medidas && im.patch && cap.arquivos['limpeza/' + im.patch]) || null, falas: temFalas(im) };
      });
      /* volta de onde parou: o histórico (ponto exato) e, sem ele, a página guardada em "pos:" */
      var h = (historico().posicoes || {})[id], pos = {};
      if (h && h.p < h.n && h.n === imagens.length && !(h.p === 1 && h.f < 0.02)) pos = { p: h.p, f: h.f };
      else { var salvo = parseInt(ler('pos:' + id), 10); if (salvo > 0 && salvo < imagens.length) pos = { indice: salvo }; }
      var numeros = irmaos.filter(function (c) { return isFinite(parseFloat(c.numero)); });
      var chave = await chaveDoCache(imagens);
      if (meu !== pedidoDeAbrir) { soltarTemp(temp); return true; }
      var r = await nativo.abrir(Object.assign({
        titulo: cap.rotulo || cap.id, pasta: cap.pasta, chave: chave, paginas: paginas,
        numero: numeros.length && isFinite(parseFloat(cap.numero)) ? cap.numero + ' / ' + numeros[numeros.length - 1].numero : (i + 1) + ' / ' + abriveis.length,
        capitulos: abriveis.map(function (c) {
          var n = isFinite(parseFloat(c.numero));
          return { id: c.id, rotulo: c.rotulo || c.id, numero: n ? String(c.numero) : '', item: n ? 'Cap. ' + c.numero + (c.titulo ? '   ' + c.titulo : '') : c.rotulo || c.id, atual: c.id === id };
        }),
        zoom: parseFloat(ler('baixador.zoom:web:' + id)) || 1, tela: !!(tradutor && Tela), idiomaTela: ler('baixador.tela.idioma') || 'en',
        anterior: i > 0 ? abriveis[i - 1].id : null, proximo: i < abriveis.length - 1 ? abriveis[i + 1].id : null,
        traduzido: paginas.some(function (p) { return p.limpeza || p.falas; }), original: ler('baixador.original') === '1',
      }, pos));
      encerrarTela(atual);
      soltarTemp(atual);
      dizer('', 1);
      atual = { temporario: !!temp, pasta: cap.pasta, arquivos: cap.arquivos, sessao: r.sessao, id: id, obra: cap.obra, ultima: h || null, pagina: pos.p ? pos.p - 1 : pos.indice || 0,
        imagens: imagens, largura: r.largura, original: ler('baixador.original') === '1', versaoTela: 0, fluxo: null };
      if (r.faltam.length) preparar(r.sessao, imagens, r.faltam.slice(), r.largura).catch(function () {});   // só rejeita quando o leitor foi fechado
      return true;
    } catch (e) {
      soltarTemp(temp);
      if (((e && e.message) || '') === 'fechado' || (e && e.name === 'AbortError') || meu !== pedidoDeAbrir) return true;
      if (e && e.codigo) { dizer('Não consegui abrir: ' + e.message, 6000); return true; }   // falha de rede: o outro leitor também não abriria
      await nativo.fechar().catch(function () {});
      var t = document.getElementById('toast');
      if (t) { t.textContent = 'O leitor nativo não abriu (' + ((e && e.message) || e) + '). Abrindo no anterior.'; t.hidden = false; setTimeout(function () { t.hidden = true; }, 6000); }
      return false;
    } finally {
      if (db) db.close();
    }
  }
  window.LeitorNativo = { abrir: function (id) { return abrir(id, true); } };

  /* ---------- o que o nativo conta ---------- */
  function gravarPosicao(e) {
    var id = atual.id, t = Date.now(), h = historico();
    atual.pagina = e.p - 1;                                                      // o que desenhar primeiro
    guardar('pos:' + id, String(e.indice));
    var u = atual.ultima, mudou = !u || u.p !== e.p || u.n !== e.n || Math.abs(u.f - e.f) >= 0.01;
    if (mudou) { h.posicoes = h.posicoes || {}; h.posicoes[id] = atual.ultima = { p: e.p, n: e.n, f: e.f, t: t }; }
    if (((e.fim && e.p === e.n) || (e.p - 1 + e.f) / e.n >= 0.9) && ler('lido:' + id) !== '1') {   // fim, ou 90%: eventos só saem com a lista parada
      guardar('lido:' + id, '1'); h.lidos = h.lidos || {}; h.lidos[id] = { v: true, t: t }; mudou = true;
    }
    if (mudou) guardar('baixador.hist', JSON.stringify(h));
  }
  function evento(e) {
    if (e.tipo === 'fechado') { pedidoDeAbrir++; cancelarBaixando(); }           // cancela o que estiver sendo preparado
    if (atual && e.sessao === atual.sessao) {
      if (e.tipo === 'posicao') gravarPosicao(e);
      else if (e.tipo === 'idioma') { guardar('baixador.original', e.original ? '1' : '0'); atual.original = !!e.original; encerrarTela(atual); }
      else if (e.tipo === 'navegar') { encerrarTela(atual, true); abrir(e.id, false); }
      else if (e.tipo === 'zoom') { try { if (e.zoom === 1) localStorage.removeItem('baixador.zoom:web:' + atual.id); else localStorage.setItem('baixador.zoom:web:' + atual.id, String(e.zoom)); } catch (_) {} }
      else if (e.tipo === 'sair' && e.destino === 'obra') destino = (/^#\/online\//.test(location.hash) && navigator.onLine !== false ? '#/online/' : '#/obra/') + encodeURIComponent(atual.obra);
      else if (e.tipo === 'refazer') preparar(atual.sessao, atual.imagens, e.paginas.slice(), atual.largura).catch(function () {});
      else if (e.tipo === 'telaDiag') diagnosticar().catch(function () {});
      else if (e.tipo === 'telaFechar') encerrarTela(atual, true);
      else if (e.tipo === 'tela' || e.tipo === 'telaIdioma') {
        if (e.tipo === 'telaIdioma') guardar('baixador.tela.idioma', e.origem);
        (atual.fluxo || (atual.fluxo = criarTela(atual))).traduzir();
      }
    }
    if (e.tipo === 'fechado') {                                                  // refaz a lista (Lido, "parou na pág.") sem perder o lugar
      encerrarTela(atual, true);
      soltarTemp(atual);
      atual = null;
      var ir = destino; destino = '';
      if (ir && ir !== location.hash) { location.hash = ir; return; }   // livro: a tela da obra
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      setTimeout(function () { window.scrollTo(0, rolagemDaLista); }, 250);
    }
  }
  nativo.addListener('leitor', evento);
  window.addEventListener('hashchange', function () { if (!atual && baixando) { pedidoDeAbrir++; cancelarBaixando(); dizer('', 1); } });   // saiu da tela enquanto baixava

})();
