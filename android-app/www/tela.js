/* Tradução do trecho visível (só no app Android). Alternativa para o que a tradução do projeto não cobriu: não mexe nela.
   Lê a PRÓPRIA imagem da página (sem captura de tela nem permissão), e desenha por cima num SVG preso à figura, que acompanha
   rolagem e zoom sozinho. Entra DEPOIS do leitor.js. Nada é gravado: o que foi traduzido fica só na memória desta tela. */
(function (global) {
  'use strict';
  /* ---------- contas (testadas em test/tela.test.js) ---------- */
  /* Tira alta é lida em pedaços de 1,6 larguras, com folga de 0,25 largura para não cortar balão na divisa. */
  function pedacos(largura, altura, de, ate) {
    var passo = Math.round(largura * 1.6), folga = Math.round(largura * 0.25), lista = [];
    for (var i = Math.floor(Math.max(0, de) / passo); i * passo < Math.min(altura, ate); i++) {
      lista.push({ i: i, y0: Math.max(0, i * passo - folga), y1: Math.min(altura, (i + 1) * passo + folga), de: i * passo, ate: (i + 1) * passo });
    }
    return lista;
  }
  /* Sobrepõe o que a tradução do projeto já escreveu? (25% da menor das duas caixas) */
  function coberto(b, caixas) {
    return caixas.some(function (c) {
      var w = Math.min(b.x + b.w, c.x + c.width) - Math.max(b.x, c.x), h = Math.min(b.y + b.h, c.y + c.height) - Math.max(b.y, c.y);
      return w > 0 && h > 0 && w * h > 0.25 * Math.min(b.w * b.h, c.width * c.height);
    });
  }
  if (typeof module !== 'undefined') { module.exports = { pedacos: pedacos, coberto: coberto }; return; }

  /* o leitor roda num quadro: a ponte com o plugin pode estar só na página de fora */
  function plugin(j) { try { return (j.Capacitor && j.Capacitor.Plugins && j.Capacitor.Plugins.TradutorTela) || null; } catch (_) { return null; } }
  var nativo = plugin(global) || plugin(global.parent);
  var coluna = document.getElementById('coluna'), principal = document.getElementById('paginas');
  if (!nativo || !coluna || !principal) return;

  var SVG = 'http://www.w3.org/2000/svg', ativo = false, ocupado = false, geracao = 0, espera = 0, feitos = new Map();
  var idioma = 'en'; try { idioma = localStorage.getItem('baixador.tela.idioma') || 'en'; } catch (_) {}

  var estilo = document.createElement('style');
  estilo.textContent = '.tela-svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;z-index:3}'
    + '.tela-svg div{width:100%;height:100%;display:flex;align-items:center;justify-content:center;text-align:center;color:#111;line-height:1.15;font-family:"Comic Neue",system-ui,sans-serif;font-weight:700;overflow-wrap:break-word}'
    + '#tela-barra{position:fixed;z-index:19;left:max(12px,env(safe-area-inset-left));bottom:max(12px,env(safe-area-inset-bottom));max-width:70vw;display:flex;gap:8px;align-items:center;padding:6px 10px;border-radius:12px;background:rgba(33,37,44,.94);color:#e7ebf1;font:13px system-ui,sans-serif}'
    + '#tela-barra[hidden]{display:none}#tela-barra select{background:#21252c;color:#e7ebf1;border:1px solid #555;border-radius:8px;padding:6px}';
  document.head.appendChild(estilo);

  var botao = document.createElement('button'); botao.type = 'button'; botao.id = 'tela'; botao.setAttribute('aria-pressed', 'false');
  botao.title = 'Traduzir o que está na tela'; botao.setAttribute('aria-label', botao.title);
  botao.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M8 10h8M12 10v6"/></svg>';
  coluna.appendChild(botao);
  var barra = document.createElement('div'); barra.id = 'tela-barra'; barra.hidden = true;
  barra.innerHTML = '<select aria-label="Idioma do texto a traduzir"><option value="en">Inglês</option><option value="ja">Japonês</option><option value="ko">Coreano</option><option value="zh">Chinês</option></select><span role="status"></span>';
  document.body.appendChild(barra);
  var escolha = barra.querySelector('select'), aviso = barra.querySelector('span'); escolha.value = idioma;

  function limpar() { geracao++; feitos.clear(); [].forEach.call(principal.querySelectorAll('.tela-svg'), function (n) { n.remove(); }); }
  function agendar() { if (!ativo) return; clearTimeout(espera); espera = setTimeout(proximo, 400); }   // só depois que a rolagem assenta
  function original() { return document.body.classList.contains('original'); }

  /* primeiro pedaço visível ainda não lido */
  function pendente() {
    var figs = principal.querySelectorAll('figure');
    for (var k = 0; k < figs.length; k++) {
      var fig = figs[k], r = fig.getBoundingClientRect();
      if (r.bottom <= 0 || r.top >= innerHeight || !r.width) continue;
      var img = fig.querySelector('img:not(.patch)'), patch = fig.querySelector('img.patch');
      if (!img || !img.complete || !img.naturalWidth || (patch && !original() && !patch.dataset.erro && !(patch.complete && patch.naturalWidth))) continue;   // o 'load' chama de novo
      var escala = img.naturalWidth / r.width, lista = pedacos(img.naturalWidth, img.naturalHeight, -r.top * escala, (innerHeight - r.top) * escala);
      for (var i = 0; i < lista.length; i++) {
        var chave = k + ':' + lista[i].i;
        if (!feitos.has(chave)) return { chave: chave, fig: fig, img: img, patch: original() || (patch && patch.dataset.erro) ? null : patch, p: lista[i] };
      }
    }
    return null;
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
  async function proximo() {
    if (!ativo || ocupado) return;
    var t = pendente(); if (!t) return;   // o último recado fica na barra
    ocupado = true; var g = geracao, seguir = false; aviso.textContent = 'Traduzindo…';
    try {
      var W = t.img.naturalWidth, H = t.img.naturalHeight, s = Math.min(1, 1440 / W), alto = t.p.y1 - t.p.y0;
      var tela = document.createElement('canvas'); tela.width = Math.round(W * s); tela.height = Math.round(alto * s);
      var cx = tela.getContext('2d');
      cx.drawImage(t.img, 0, t.p.y0, W, alto, 0, 0, tela.width, tela.height);
      if (t.patch) cx.drawImage(t.patch, 0, -t.p.y0 * s, W * s, H * s);   // o que já foi apagado não é relido
      var dados = await paraBase64(tela); tela.width = tela.height = 0;
      if (g !== geracao) return;
      var r = await nativo.traduzir({ imagem: dados, origem: idioma });
      if (g !== geracao) return;
      feitos.set(t.chave, true);
      var n = desenhar(t, (r.blocos || []).map(function (b) { return { x: b.x / s, y: b.y / s + t.p.y0, w: b.w / s, h: b.h / s, texto: b.texto }; }));
      /* nunca terminar em silêncio: dá para saber se parou na leitura, no filtro ou no desenho */
      aviso.textContent = n ? n + ' trecho(s) traduzido(s)' : r.blocos && r.blocos.length ? 'Nada novo: já coberto pela tradução' : r.lidos ? 'Li o texto, mas nada a traduzir' : 'Nenhum texto lido aqui';
      seguir = true;
    } catch (e) {
      if (g === geracao) { feitos.set(t.chave, true); aviso.textContent = (e && e.message) || 'Não consegui traduzir.'; }   // não repete em laço: desligar e ligar tenta de novo
      return;
    } finally { ocupado = false; if (ativo && (seguir || g !== geracao)) agendar(); }
  }

  function el(tag, attrs) { var n = document.createElementNS(SVG, tag); Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); }); return n; }
  function desenhar(t, blocos) {
    var W = t.img.naturalWidth, H = t.img.naturalHeight, camada = t.fig.querySelector('.tela-svg');
    var projeto = [], tr = t.fig.querySelector('.tr-svg');
    if (tr && !original()) {
      var m = tr.viewBox.baseVal, e = W / m.width;
      projeto = [].map.call(tr.querySelectorAll('text.tr'), function (n) { var c = n.getBBox(); return { x: c.x * e, y: c.y * e, width: c.width * e, height: c.height * e }; });
    }
    if (!camada) { camada = el('svg', { viewBox: '0 0 ' + W + ' ' + H, 'class': 'tela-svg' }); t.fig.appendChild(camada); }
    var n = 0;
    blocos.forEach(function (b) {
      var meio = b.y + b.h / 2;
      if (meio < t.p.de || meio >= t.p.ate || coberto(b, projeto)) return;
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

  botao.addEventListener('click', function () {
    ativo = !ativo; botao.setAttribute('aria-pressed', String(ativo)); barra.hidden = !ativo; aviso.textContent = '';
    limpar();
    if (ativo) proximo(); else { clearTimeout(espera); nativo.liberar().catch(function () {}); }
  });
  escolha.addEventListener('change', function () {
    idioma = escolha.value; try { localStorage.setItem('baixador.tela.idioma', idioma); } catch (_) {}
    limpar(); agendar();
  });
  var ver = document.getElementById('idioma'); if (ver) ver.addEventListener('click', function () { limpar(); agendar(); });
  global.addEventListener('scroll', agendar, { passive: true });
  global.addEventListener('resize', agendar);
  principal.addEventListener('load', agendar, true);
  principal.addEventListener('touchend', agendar, { passive: true });   // arrasto de lado e pinça não geram 'scroll'
})(typeof window !== 'undefined' ? window : globalThis);
