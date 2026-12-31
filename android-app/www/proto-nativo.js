/* Leitor nativo dos capítulos baixados (plugin LeitorNativo). Aqui fica o que o leitor guarda, nos MESMOS lugares do leitor
   da WebView: "pos:<id>", "lido:<id>", o histórico "baixador.hist" (sincronizado pelo app.js) e a preferência "baixador.original".
   As falas traduzidas são desenhadas aqui com o mesmo código do leitor (desenho.js e layout.js, copiados de web/leitor), uma
   imagem transparente por fala, já na largura da tela; o nativo só as coloca sobre a página. */
(function () {
  'use strict';
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
  var nativo = (Cap.Plugins && Cap.Plugins.LeitorNativo) || Cap.registerPlugin('LeitorNativo');
  var tela = document.getElementById('tela');
  var atual = null, pedidoDeAbrir = 0, rolagemDaLista = 0;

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
  /* escala = pixels da tela por pixel da página. Devolve [{ base64, x, y, w, h }] em pixels da tela, a partir do alto da página. */
  async function desenharPagina(im, escala, referencia, fontes) {
    var D = window.Desenho, L = window.LeitorLayout, falas = im.falas || [], saida = [];
    if (!im.medidas || !falas.length) return saida;
    var palco = D.elSvg('svg', { viewBox: '0 0 ' + im.medidas[0] + ' ' + im.medidas[1], width: im.medidas[0], height: im.medidas[1] });
    palco.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden';
    document.body.append(palco);
    try {
      var grupos = falas.map(function () { var g = D.elSvg('g', {}); palco.appendChild(g); return g; });
      var ajuste = L.fitPagina(D.medidorDa({}), falas.map(function (f) { return { medir: D.medidorDa(f), texto: D.textoDaFala(f), caixa: f.caixa, fonteMax: f.fonteMax, perfil: f.perfil }; }), im.medidas, { referencia: referencia });
      for (var i = 0; i < falas.length; i++) {
        D.escrever(grupos[i], falas[i], ajuste[i]);
        var b = grupos[i].getBBox(); if (!b.width || !b.height) continue;
        var folga = Math.max(12, ajuste[i].size * 0.5);                      // contorno, halo e fundo passam da caixa do texto
        var x0 = Math.floor((b.x - folga) * escala), y0 = Math.floor((b.y - folga) * escala);
        var w = Math.ceil((b.x + b.width + folga) * escala) - x0, h = Math.ceil((b.y + b.height + folga) * escala) - y0;
        var familia = D.estiloDa(falas[i])[2];
        var css = fontes.filter(function (f) { return familia.indexOf('"' + f.familia + '"') >= 0; }).map(function (f) { return f.css; }).join('');
        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="' + [x0 / escala, y0 / escala, w / escala, h / escala].join(' ') + '"><style>' + css + '</style>' +
          new XMLSerializer().serializeToString(grupos[i]) + '</svg>';
        var img = await imagem('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
        var tela2d = document.createElement('canvas'); tela2d.width = w; tela2d.height = h; tela2d.getContext('2d').drawImage(img, 0, 0);
        var url = tela2d.toDataURL('image/png');
        saida.push({ base64: url.slice(url.indexOf(',') + 1), x: x0, y: y0, w: w, h: h });
      }
    } finally { palco.remove(); }
    return saida;
  }

  /* ---------- abrir um capítulo ---------- */
  function ordenar(a, b) {
    var x = parseFloat(a.numero), y = parseFloat(b.numero);
    if (isFinite(x) && isFinite(y) && x !== y) return x - y;
    return String(a.rotulo || a.id).localeCompare(String(b.rotulo || b.id), 'pt', { numeric: true });
  }
  function avisar(msg) { return window.Dialogo.avisar(msg, { titulo: 'Leitor nativo' }); }

  async function abrir(id) {
    var meu = ++pedidoDeAbrir, db = null, abriu = false;
    try {
      db = await banco();
      var cap = await pedido(db.transaction('caps').objectStore('caps').get(id));
      if (!cap) throw new Error('capítulo não encontrado no celular.');
      if (!cap.pasta) throw new Error('este capítulo ainda está no formato antigo. Mova em Ajustes → Armazenamento, ou baixe de novo.');
      var irmaos = (await pedido(db.transaction('caps').objectStore('caps').getAll())).filter(function (c) { return c.obra === cap.obra; }).sort(ordenar);
      var abriveis = irmaos.filter(function (c) { return c.pasta; });
      var i = abriveis.findIndex(function (c) { return c.id === id; });
      var imagens = cap.dados.imagens;
      var fontes = await carregarFontes();
      var r = await nativo.preparar({ titulo: cap.rotulo || cap.id }); abriu = true;
      var referencia = window.LeitorLayout.fonteDeReferencia([].concat.apply([], imagens.map(function (im) { return im.medidas ? im.falas || [] : []; })));
      var paginas = [];
      for (var k = 0; k < imagens.length; k++) {
        var im = imagens[k], falas = [];
        var desenhadas = im.medidas ? await desenharPagina(im, r.largura / im.medidas[0], referencia, fontes) : [];
        for (var n = 0; n < desenhadas.length; n++) {
          var d = desenhadas[n];
          falas.push({ numero: (await nativo.fala({ sessao: r.sessao, base64: d.base64 })).numero, x: d.x, y: d.y, w: d.w, h: d.h });
        }
        paginas.push({ arquivo: cap.arquivos[im.arq] || '0'.repeat(64), limpeza: (im.medidas && im.patch && cap.arquivos['limpeza/' + im.patch]) || null, falas: falas });
      }
      if (meu !== pedidoDeAbrir) return;
      /* volta de onde parou: o histórico (ponto exato) e, sem ele, a página guardada em "pos:" */
      var h = (historico().posicoes || {})[id], pos = {};
      if (h && h.p < h.n && h.n === imagens.length && !(h.p === 1 && h.f < 0.02)) pos = { p: h.p, f: h.f };
      else { var salvo = parseInt(ler('pos:' + id), 10); if (salvo > 0 && salvo < imagens.length) pos = { indice: salvo }; }
      atual = { sessao: r.sessao, id: id, ultima: h || null };
      var numeros = irmaos.filter(function (c) { return isFinite(parseFloat(c.numero)); });
      await nativo.mostrar(Object.assign({
        sessao: r.sessao, pasta: cap.pasta, largura: r.largura, paginas: paginas,
        numero: numeros.length && isFinite(parseFloat(cap.numero)) ? cap.numero + ' / ' + numeros[numeros.length - 1].numero : (i + 1) + ' / ' + abriveis.length,
        capitulos: abriveis.map(function (c) { return { id: c.id, rotulo: c.rotulo || c.id, atual: c.id === id }; }),
        anterior: i > 0 ? abriveis[i - 1].id : null, proximo: i < abriveis.length - 1 ? abriveis[i + 1].id : null,
        traduzido: paginas.some(function (p) { return p.limpeza || p.falas.length; }), original: ler('baixador.original') === '1',
      }, pos));
    } catch (e) {
      var msg = (e && e.message) || String(e);
      if (msg !== 'fechado' && meu === pedidoDeAbrir) {                        // "fechado" = você saiu enquanto preparava
        if (abriu) await nativo.fechar().catch(function () {});
        await avisar(msg);
      }
    } finally {
      if (db) db.close();
    }
  }

  /* ---------- o que o nativo conta ---------- */
  function gravarPosicao(e) {
    var id = atual.id, t = Date.now(), h = historico();
    guardar('pos:' + id, String(e.indice));
    var u = atual.ultima, mudou = !u || u.p !== e.p || u.n !== e.n || Math.abs(u.f - e.f) >= 0.01;
    if (mudou) { h.posicoes = h.posicoes || {}; h.posicoes[id] = atual.ultima = { p: e.p, n: e.n, f: e.f, t: t }; }
    if (e.fim && e.p === e.n && ler('lido:' + id) !== '1') {
      guardar('lido:' + id, '1'); h.lidos = h.lidos || {}; h.lidos[id] = { v: true, t: t }; mudou = true;
    }
    if (mudou) guardar('baixador.hist', JSON.stringify(h));
  }
  function evento(e) {
    if (e.tipo === 'fechado') pedidoDeAbrir++;                                   // cancela o que estiver sendo preparado
    if (atual && e.sessao === atual.sessao) {
      if (e.tipo === 'posicao') gravarPosicao(e);
      else if (e.tipo === 'idioma') guardar('baixador.original', e.original ? '1' : '0');
      else if (e.tipo === 'navegar') abrir(e.id);
    }
    if (e.tipo === 'fechado') {                                                  // refaz a lista (Lido, "parou na pág.") sem perder o lugar
      atual = null;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      setTimeout(function () { window.scrollTo(0, rolagemDaLista); }, 250);
    }
  }
  nativo.addListener('leitor', evento);

  function botoes() {
    if (!/^#\/obra\//.test(location.hash)) return;
    tela.querySelectorAll('li.item > a.cap[href^="leitor.html?c="]').forEach(function (a) {
      if (a.parentNode.querySelector('.proto-nativo')) return;
      var b = document.createElement('button'); b.type = 'button'; b.className = 'acao proto-nativo'; b.textContent = 'Nativo';
      b.title = 'Abrir no leitor nativo';
      b.setAttribute('aria-label', 'Abrir ' + a.querySelector('.cap-t').textContent + ' no leitor nativo');
      b.addEventListener('click', function () { rolagemDaLista = window.pageYOffset || 0; abrir(new URLSearchParams(a.getAttribute('href').split('?')[1]).get('c')); });
      a.after(b);
    });
  }
  new MutationObserver(botoes).observe(tela, { childList: true, subtree: true });
  botoes();
})();
