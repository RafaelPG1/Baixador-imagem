/* Tradução da tela atual (só no app Android): um toque traduz o que está à vista, como no app de referência. Alternativa para o que a tradução do projeto não cobriu: não mexe nela.
   Lê a PRÓPRIA imagem da página (sem captura de tela nem permissão), e desenha por cima num SVG preso à figura, que acompanha
   rolagem e zoom sozinho. Entra DEPOIS do leitor.js. Nada é gravado: o que foi traduzido fica só na memória desta tela. */
(function (global) {
  'use strict';
  /* ---------- contas (testadas em test/tela.test.js) ---------- */
  /* Em que página caiu o bloco lido na tela, e onde, em pixels da imagem. */
  function naPagina(b, trechos) {
    var meio = b.y + b.h / 2;
    for (var i = 0; i < trechos.length; i++) {
      var t = trechos[i];
      if (meio >= t.topo && meio < t.base) return { t: t, x: (b.x - t.esq) * t.escala, y: (b.y - t.cima) * t.escala, w: b.w * t.escala, h: b.h * t.escala };
    }
    return null;
  }
  /* Sobrepõe o que a tradução do projeto já escreveu? (25% da menor das duas caixas) */
  function coberto(b, caixas) {
    return caixas.some(function (c) {
      var w = Math.min(b.x + b.w, c.x + c.width) - Math.max(b.x, c.x), h = Math.min(b.y + b.h, c.y + c.height) - Math.max(b.y, c.y);
      return w > 0 && h > 0 && w * h > 0.25 * Math.min(b.w * b.h, c.width * c.height);
    });
  }
  if (typeof module !== 'undefined') { module.exports = { naPagina: naPagina, coberto: coberto }; return; }

  /* o leitor roda num quadro: a ponte com o plugin pode estar só na página de fora */
  function plugin(j) { try { return (j.Capacitor && j.Capacitor.Plugins && j.Capacitor.Plugins.TradutorTela) || null; } catch (_) { return null; } }
  var nativo = plugin(global) || plugin(global.parent);
  var coluna = document.getElementById('coluna'), principal = document.getElementById('paginas');
  if (!nativo || !coluna || !principal) return;

  var SVG = 'http://www.w3.org/2000/svg', ocupado = false, geracao = 0;
  var idioma = 'en'; try { idioma = localStorage.getItem('baixador.tela.idioma') || 'en'; } catch (_) {}

  var estilo = document.createElement('style');
  estilo.textContent = '.tela-svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;z-index:3}'
    + '.tela-svg div{width:100%;height:100%;display:flex;align-items:center;justify-content:center;text-align:center;color:#111;line-height:1.15;font-family:"Comic Neue",system-ui,sans-serif;font-weight:700;overflow-wrap:break-word}'
    + '#tela-barra{position:fixed;z-index:19;left:max(12px,env(safe-area-inset-left));bottom:max(12px,env(safe-area-inset-bottom));max-width:70vw;display:flex;gap:8px;align-items:center;padding:6px 10px;border-radius:12px;background:rgba(33,37,44,.94);color:#e7ebf1;font:13px system-ui,sans-serif}'
    + '#tela-barra button{background:none;border:0;color:inherit;font-size:18px;padding:6px 10px}#tela-barra[hidden]{display:none}#tela-barra select{background:#21252c;color:#e7ebf1;border:1px solid #555;border-radius:8px;padding:6px}';
  document.head.appendChild(estilo);

  var botao = document.createElement('button'); botao.type = 'button'; botao.id = 'tela'; botao.setAttribute('aria-pressed', 'false');
  botao.title = 'Traduzir esta tela'; botao.setAttribute('aria-label', botao.title);
  botao.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M8 10h8M12 10v6"/></svg>';
  coluna.appendChild(botao);
  var barra = document.createElement('div'); barra.id = 'tela-barra'; barra.hidden = true;
  barra.innerHTML = '<select aria-label="Idioma do texto a traduzir"><option value="en">Inglês</option><option value="ja">Japonês</option><option value="ko">Coreano</option><option value="zh">Chinês</option></select><span role="status"></span><button type="button" aria-label="Fechar a tradução">✕</button>';
  document.body.appendChild(barra);
  var escolha = barra.querySelector('select'), aviso = barra.querySelector('span'); escolha.value = idioma;

  function limpar() { geracao++; [].forEach.call(principal.querySelectorAll('.tela-svg'), function (n) { n.remove(); }); }
  function original() { return document.body.classList.contains('original'); }

  /* "Foto" da tela montada com os pixels das próprias páginas: sem botões, sem permissão de captura, uma leitura só (pega balão na emenda). */
  function fotografar() {
    var larg = global.innerWidth, alt = global.innerHeight, s = Math.min(global.devicePixelRatio || 1, 1440 / larg);
    var tela = document.createElement('canvas'); tela.width = Math.round(larg * s); tela.height = Math.round(alt * s);
    var cx = tela.getContext('2d'), trechos = [];
    [].forEach.call(principal.querySelectorAll('figure'), function (fig) {
      var r = fig.getBoundingClientRect(), img = fig.querySelector('img:not(.patch)'), patch = fig.querySelector('img.patch');
      if (r.bottom <= 0 || r.top >= alt || !r.width || !img || !img.complete || !img.naturalWidth) return;
      cx.drawImage(img, r.left * s, r.top * s, r.width * s, r.height * s);
      if (!original() && patch && patch.complete && patch.naturalWidth) cx.drawImage(patch, r.left * s, r.top * s, r.width * s, r.height * s);   // o já apagado não é relido
      trechos.push({ fig: fig, img: img, topo: Math.max(0, r.top), base: Math.min(alt, r.bottom), esq: r.left, cima: r.top, escala: img.naturalWidth / r.width });
    });
    return { tela: tela, trechos: trechos, s: s };
  }

  /* toBlob comprime fora da linha principal (toDataURL travava a rolagem) */
  function paraBase64(tela) {
    return new Promise(function (ok, falha) {
      tela.toBlob(function (blob) {
        if (!blob) { falha(new Error('Não consegui preparar a imagem.')); return; }
        var leitor = new FileReader(); leitor.onload = function () { ok(String(leitor.result).split(',')[1]); }; leitor.onerror = function () { falha(leitor.error); }; leitor.readAsDataURL(blob);
      }, 'image/jpeg', 0.9);
    });
  }

  async function traduzirTela() {
    barra.hidden = false; botao.setAttribute('aria-pressed', 'true');
    if (ocupado) return;
    limpar(); ocupado = true; var g = geracao, inicio = Date.now(); aviso.textContent = 'Traduzindo…';
    try {
      var foto = fotografar();
      if (!foto.trechos.length) { aviso.textContent = 'A página ainda está carregando'; return; }
      var dados = await paraBase64(foto.tela); foto.tela.width = foto.tela.height = 0;
      var r = await nativo.traduzir({ imagem: dados, origem: idioma });
      if (g !== geracao) return;
      var porPagina = new Map(), s = foto.s, n = 0;
      (r.blocos || []).forEach(function (b) {
        var p = naPagina({ x: b.x / s, y: b.y / s, w: b.w / s, h: b.h / s }, foto.trechos); if (!p) return;
        p.texto = b.texto; if (!porPagina.has(p.t)) porPagina.set(p.t, []); porPagina.get(p.t).push(p);
      });
      porPagina.forEach(function (blocos, t) { n += desenhar(t, blocos); });
      var tempo = ((Date.now() - inicio) / 1000).toFixed(1).replace('.', ',') + ' s';
      aviso.textContent = n ? n + ' trecho(s) em ' + tempo : r.blocos && r.blocos.length ? 'Nada novo: já coberto pela tradução' : r.lidos ? 'Li o texto, mas nada a traduzir' : 'Nenhum texto lido aqui';
    } catch (e) {
      if (g === geracao) aviso.textContent = (e && e.message) || 'Não consegui traduzir.';
    } finally { ocupado = false; }
  }

  function el(tag, attrs) { var n = document.createElementNS(SVG, tag); Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); }); return n; }
  function desenhar(t, blocos) {
    var W = t.img.naturalWidth, H = t.img.naturalHeight, camada;
    var projeto = [], tr = t.fig.querySelector('.tr-svg');
    if (tr && !original()) {
      var m = tr.viewBox.baseVal, e = W / m.width;
      projeto = [].map.call(tr.querySelectorAll('text.tr'), function (n) { var c = n.getBBox(); return { x: c.x * e, y: c.y * e, width: c.width * e, height: c.height * e }; });
    }
    camada = el('svg', { viewBox: '0 0 ' + W + ' ' + H, 'class': 'tela-svg' }); t.fig.appendChild(camada);
    var n = 0;
    blocos.forEach(function (b) {
      if (coberto(b, projeto)) return;
      n++;
      var f = Math.max(4, b.w * 0.04), x = b.x - f, y = b.y - f, w = b.w + 2 * f, h = b.h + 2 * f;
      var fundo = el('rect', { x: x, y: y, width: w, height: h, rx: f * 2, fill: '#fffdf5' }), fo = el('foreignObject', { x: x, y: y, width: w, height: h });
      var d = document.createElement('div'); d.textContent = b.texto; fo.appendChild(d); camada.appendChild(fundo); camada.appendChild(fo);
      var tam = Math.min(h * 0.8, Math.sqrt(w * h / (Math.max(1, b.texto.length) * 0.6)));
      for (d.style.fontSize = tam + 'px'; tam > 12 && (d.scrollHeight > h + 1 || d.scrollWidth > w + 1); d.style.fontSize = tam + 'px') tam *= 0.92;
      if (d.scrollHeight > h + 1) { fundo.setAttribute('height', d.scrollHeight); fo.setAttribute('height', d.scrollHeight); }   // texto longo cresce para baixo em vez de sumir
    });
    return n;
  }

  botao.addEventListener('click', traduzirTela);
  barra.querySelector('button').addEventListener('click', function () {
    limpar(); barra.hidden = true; botao.setAttribute('aria-pressed', 'false'); nativo.liberar().catch(function () {});
  });
  escolha.addEventListener('change', function () {
    idioma = escolha.value; try { localStorage.setItem('baixador.tela.idioma', idioma); } catch (_) {}
    traduzirTela();
  });
  var ver = document.getElementById('idioma'); if (ver) ver.addEventListener('click', limpar);
})(typeof window !== 'undefined' ? window : globalThis);
