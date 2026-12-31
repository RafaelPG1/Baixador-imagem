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
  /* ---------- apagar SÓ as letras ----------
     rgba = recorte da página; linhas = caixas das linhas lidas pelo OCR, nas coordenadas do recorte. Regra: na dúvida, não apaga.
     Devolve { patch (RGBA: fundo nos pixels das letras, o resto transparente), fundo, tinta, italico } ou { motivo } quando recusa. */
  function apagarLetras(rgba, W, H, linhas) {
    var alturas = linhas.map(function (l) { return l.h; }).sort(function (a, b) { return a - b; }), lh = alturas[alturas.length >> 1];
    var nucleo = new Uint8Array(W * H), miolo = new Uint8Array(W * H);             // miolo = a linha; núcleo = a linha com folga
    function marcar(m, x0, y0, x1, y1) {
      for (var y = Math.max(0, Math.round(y0)); y < Math.min(H, Math.round(y1)); y++)
        for (var x = Math.max(0, Math.round(x0)); x < Math.min(W, Math.round(x1)); x++) m[y * W + x] = 1;
    }
    linhas.forEach(function (l) { marcar(miolo, l.x, l.y, l.x + l.w, l.y + l.h); });
    /* núcleo = o bloco inteiro com folga: pega palavra que o OCR deixou de fora de uma linha (sobraria atrás da tradução) */
    marcar(nucleo, Math.min.apply(null, linhas.map(function (l) { return l.x; })) - lh * 0.9, Math.min.apply(null, linhas.map(function (l) { return l.y; })) - lh * 0.35,
      Math.max.apply(null, linhas.map(function (l) { return l.x + l.w; })) + lh * 0.9, Math.max.apply(null, linhas.map(function (l) { return l.y + l.h; })) + lh * 0.35);
    /* fundo = a cor mais frequente em volta das letras */
    var caixas = new Map(), total = 0, i, k;
    for (i = 0; i < W * H; i++) {
      if (!nucleo[i]) continue; total++;
      k = (rgba[i * 4] >> 4) << 8 | (rgba[i * 4 + 1] >> 4) << 4 | (rgba[i * 4 + 2] >> 4);
      var c = caixas.get(k); if (!c) caixas.set(k, c = [0, 0, 0, 0]);
      c[0]++; c[1] += rgba[i * 4]; c[2] += rgba[i * 4 + 1]; c[3] += rgba[i * 4 + 2];
    }
    var moda = null; caixas.forEach(function (c) { if (!moda || c[0] > moda[0]) moda = c; });
    if (!moda) return { motivo: 'fora da página' };
    var fundo = [moda[1] / moda[0], moda[2] / moda[0], moda[3] / moda[0]].map(Math.round);
    function dif(i) { return Math.max(Math.abs(rgba[i * 4] - fundo[0]), Math.abs(rgba[i * 4 + 1] - fundo[1]), Math.abs(rgba[i * 4 + 2] - fundo[2])); }
    var tinta = new Uint8Array(W * H); for (i = 0; i < W * H; i++) tinta[i] = dif(i) > 40 ? 1 : 0;
    /* manchas de tinta ligadas: letra fica inteira dentro do núcleo; contorno de balão e desenho saem dele e são PRESERVADOS */
    var visto = new Uint8Array(W * H), letra = new Uint8Array(W * H), preso = new Uint8Array(W * H), pilha = [], mancha = [];
    /* fora das linhas lidas só é letra o que tem altura de letra e está sobre o mesmo fundo (brilho ou detalhe do desenho fica) */
    function ehLetra(m) {
      var x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (var n = 0; n < m.length; n++) { var x = m[n] % W, y = (m[n] / W) | 0; if (miolo[m[n]]) return true; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      if (y1 - y0 > lh * 1.4) return false;
      var volta = 0, iguais = 0;
      for (var b = Math.max(0, y0 - 3); b <= Math.min(H - 1, y1 + 3); b++) for (var a = Math.max(0, x0 - 3); a <= Math.min(W - 1, x1 + 3); a++) {
        if (tinta[b * W + a]) continue; volta++; if (dif(b * W + a) <= 14) iguais++;
      }
      return iguais >= volta * 0.85;
    }
    for (i = 0; i < W * H; i++) {
      if (!tinta[i] || visto[i] || !nucleo[i]) continue;
      var sai = false; pilha.push(i); visto[i] = 1; mancha.length = 0;
      while (pilha.length) {
        var p = pilha.pop(), px = p % W, py = (p / W) | 0; mancha.push(p);
        if (!nucleo[p] || px === 0 || py === 0 || px === W - 1 || py === H - 1) sai = true;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          var nx = px + dx, ny = py + dy, q = ny * W + nx;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H || visto[q] || !tinta[q]) continue;
          visto[q] = 1; pilha.push(q);
        }
      }
      if (!sai && !ehLetra(mancha)) sai = true;
      for (k = 0; k < mancha.length; k++) (sai ? preso : letra)[mancha[k]] = 1;
    }
    var nMiolo = 0, presoNoMiolo = 0, letraNoMiolo = 0, limpos = 0, lisos = 0;
    var r = Math.max(2, Math.round(lh * 0.08)), apagar = new Uint8Array(W * H);     // engorda: leva o serrilhado junto
    for (i = 0; i < W * H; i++) {
      if (!letra[i]) continue;
      var x0 = i % W, y0 = (i / W) | 0;
      for (var b = -r; b <= r; b++) for (var a = -r; a <= r; a++) {
        var X = x0 + a, Y = y0 + b, j = Y * W + X;
        if (X >= 0 && Y >= 0 && X < W && Y < H && !preso[j]) apagar[j] = 1;
      }
    }
    for (i = 0; i < W * H; i++) {
      if (miolo[i]) { nMiolo++; if (preso[i]) presoNoMiolo++; if (letra[i]) letraNoMiolo++; }
      if (nucleo[i] && !apagar[i] && !tinta[i]) { limpos++; if (dif(i) <= 14) lisos++; }
    }
    if (!letraNoMiolo) return { motivo: 'nenhuma letra separada do desenho', fundo: fundo };
    if (presoNoMiolo > nMiolo * 0.004) return { motivo: 'letra encostada no desenho', fundo: fundo };
    if (letraNoMiolo > nMiolo * 0.55 || lisos < limpos * 0.96 || limpos < total * 0.2) return { motivo: 'fundo com textura ou desenho', fundo: fundo };
    /* pinta cada linha de pixels com a média do fundo limpo dela: acompanha degradê de cima para baixo */
    var patch = new Uint8ClampedArray(W * H * 4), soma = [0, 0, 0], n = 0;
    for (var y = 0; y < H; y++) {
      var s = [0, 0, 0], q2 = 0;
      for (var x = 0; x < W; x++) { i = y * W + x; if (nucleo[i] && !apagar[i] && !tinta[i] && dif(i) <= 14) { s[0] += rgba[i * 4]; s[1] += rgba[i * 4 + 1]; s[2] += rgba[i * 4 + 2]; q2++; } }
      var cor = q2 > 8 ? [s[0] / q2, s[1] / q2, s[2] / q2] : fundo;
      for (x = 0; x < W; x++) {
        i = y * W + x; if (!apagar[i]) continue;
        patch[i * 4] = cor[0]; patch[i * 4 + 1] = cor[1]; patch[i * 4 + 2] = cor[2]; patch[i * 4 + 3] = 255;
        if (letra[i] && dif(i) > 90) { soma[0] += rgba[i * 4]; soma[1] += rgba[i * 4 + 1]; soma[2] += rgba[i * 4 + 2]; n++; }
      }
    }
    var claro = fundo[0] * 0.299 + fundo[1] * 0.587 + fundo[2] * 0.114 > 128;
    return { patch: patch, fundo: fundo, tinta: n ? soma.map(function (v) { return Math.round(v / n); }) : claro ? [17, 17, 17] : [255, 255, 255], italico: inclinada(letra, W, linhas) };
  }
  /* Itálico: endireitando as letras pela inclinação certa, as hastes viram colunas cheias (histograma mais concentrado). */
  function inclinada(letra, W, linhas) {
    function nota(s) {
      var total = 0;
      linhas.forEach(function (l) {
        var h = new Map();
        for (var y = Math.round(l.y); y < l.y + l.h; y++) for (var x = Math.max(0, Math.round(l.x)); x < l.x + l.w && x < W; x++) {
          if (y >= 0 && letra[y * W + x]) { var c = Math.round(x + s * (y - l.y)); h.set(c, (h.get(c) || 0) + 1); }
        }
        h.forEach(function (v) { total += v * v; });
      });
      return total;
    }
    var reto = nota(0), melhor = reto, incl = 0;
    for (var s = -0.06; s <= 0.31; s += 0.03) { var v = nota(s); if (v > melhor) { melhor = v; incl = s; } }
    return incl >= 0.11 && melhor > reto * 1.06;
  }
  /* O leitor roda num quadro dentro do app. O Capacitor injeta window.Capacitor também no quadro, mas o Android só aceita
     chamadas da página principal (MessageHandler: "Plugin execution is allowed in Main Frame only") e descarta as outras sem
     responder. Por isso a ponte da página de FORA vem primeiro (sem quadro, parent é a própria janela). */
  function ponte(janela, nome) {
    function de(j) { try { return (j && j.Capacitor && j.Capacitor.Plugins && j.Capacitor.Plugins[nome]) || null; } catch (_) { return null; } }
    return de(janela.parent) || de(janela);
  }
  if (typeof module !== 'undefined') { module.exports = { naPagina: naPagina, coberto: coberto, ponte: ponte, apagarLetras: apagarLetras }; return; }

  var SVG = 'http://www.w3.org/2000/svg';
  var passos = [], zero = Date.now();
  function passo(x) { passos.push((Date.now() - zero) + ' ms  ' + x); if (passos.length > 60) passos.shift(); }
  function comPrazo(promessa, ms) {
    return new Promise(function (ok, falha) {
      var t = setTimeout(function () { falha(new Error('Sem resposta do Android em ' + ms / 1000 + ' s')); }, ms);
      promessa.then(function (v) { clearTimeout(t); ok(v); }, function (e) { clearTimeout(t); falha(e); });
    });
  }
  function el(tag, attrs) { var n = document.createElementNS(SVG, tag); Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); }); return n; }
  /* Camada SVG com a tradução dos blocos de uma página, em pixels da imagem. Cada elemento leva data-b (bloco). null = nada a desenhar. */
  function montarCamada(img, remendo, projeto, blocos) {
    var W = img.naturalWidth, H = img.naturalHeight;
    blocos = blocos.filter(function (b) { return !coberto(b, projeto); });
    if (!blocos.length) return null;
    var camada = el('svg', { viewBox: '0 0 ' + W + ' ' + H, 'class': 'tela-svg' }), medidas = [];
    blocos.forEach(function (b, k) {                                // primeiro todos os fundos, depois todos os textos
      var l = limpar1(img, remendo, b, W, H); medidas.push(l);
      if (l.url) camada.appendChild(el('image', { x: l.x, y: l.y, width: l.w, height: l.h, href: l.url, 'data-b': k }));
      else {                                                        // recusado: o original fica e a tradução vai por cima, na cor do fundo
        var f = Math.max(4, b.w * 0.04);
        camada.appendChild(el('rect', { x: b.x - f, y: b.y - f, width: b.w + 2 * f, height: b.h + 2 * f, rx: f * 2, fill: cor(l.fundo), 'data-b': k }));
        passo('sem apagar (' + l.motivo + '): o original ficou por baixo');
      }
    });
    var fonte = function (b, l) { return (l.italico ? 'italic ' : 'normal ') + '700 100px "Comic Neue", system-ui, sans-serif'; };
    var falas = blocos.map(function (b, k) {
      var l = medidas[k], css = fonte(b, l), alturas = b.linhas.map(function (x) { return x.h; }).sort(function (a, c) { return a - c; });
      var texto = b.caixaAlta ? b.texto.toLocaleUpperCase('pt-BR') : b.texto;
      return { texto: texto, css: css, caixa: [b.x, b.y - b.h * 0.1, b.w, b.h * 1.2], fonteMax: Math.max(10, alturas[alturas.length >> 1] * (b.caixaAlta ? 1.3 : 1.1)),
        medir: function (txt, tam) { pincel.font = css; return pincel.measureText(txt).width * tam / 100; } };
    });
    var res = global.LeitorLayout.fitPagina(falas[0].medir, falas, [W, H], {});
    res.forEach(function (r, k) {
      var l = medidas[k], c = r.caixa, lh = r.size * r.lineHeight, topo = c[1] + c[3] / 2 - lh * (r.lines.length - 1) / 2;
      var tx = el('text', { 'class': 'tela-texto', 'data-b': k, 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: cor(l.tinta || (luz(l.fundo) > 128 ? [17, 17, 17] : [255, 255, 255])), 'font-size': r.size });
      tx.style.font = falas[k].css.replace('100px', r.size + 'px');
      tx.setAttribute('stroke', tx.getAttribute('fill')); tx.setAttribute('stroke-width', r.size * 0.035);   // letra de HQ é mais pesada que o negrito da fonte
      r.lines.forEach(function (linha, i) { var sp = el('tspan', { x: c[0] + c[2] / 2, y: topo + i * lh }); sp.textContent = linha; tx.appendChild(sp); });
      camada.appendChild(tx);
    });
    return { svg: camada, n: blocos.length };
  }
  var pincel = document.createElement('canvas').getContext('2d');
  function cor(c) { return 'rgb(' + c.join(',') + ')'; }
  function luz(c) { return c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114; }
  /* Recorta a região do bloco (com a tradução já apagada do projeto, se visível) e apaga as letras. Bloco que passa da imagem não é apagado. */
  function limpar1(img, remendo, b, W, H) {
    var m = Math.max.apply(null, b.linhas.map(function (l) { return l.h; }));
    var x = Math.max(0, Math.floor(b.x - m)), y = Math.max(0, Math.floor(b.y - m));
    var w = Math.min(W, Math.ceil(b.x + b.w + m)) - x, h = Math.min(H, Math.ceil(b.y + b.h + m)) - y;
    var fundo = [255, 253, 245];
    if (b.x < 0 || b.y < 0 || b.x + b.w > W || b.y + b.h > H) return { motivo: 'balão cortado na emenda', fundo: fundo };
    try {
      var tela = document.createElement('canvas'); tela.width = w; tela.height = h;
      var cx = tela.getContext('2d', { willReadFrequently: true });
      cx.drawImage(img, x, y, w, h, 0, 0, w, h);
      if (remendo && remendo.complete && remendo.naturalWidth) cx.drawImage(remendo, -x, -y, W, H);
      var r = apagarLetras(cx.getImageData(0, 0, w, h).data, w, h, b.linhas.map(function (l) { return { x: l.x - x, y: l.y - y, w: l.w, h: l.h }; }));
      if (!r.patch) return { motivo: r.motivo, fundo: r.fundo || fundo };
      cx.putImageData(new ImageData(r.patch, w, h), 0, 0);
      return { url: tela.toDataURL(), x: x, y: y, w: w, h: h, fundo: r.fundo, tinta: r.tinta, italico: r.italico };
    } catch (erro) { return { motivo: 'não consegui ler a imagem', fundo: fundo }; }
  }

  async function estadoAndroid(nativo) {
    try { var e = await comPrazo(nativo.estado(), 3000); return 'versão do APK: ' + (e.versao || 'antiga') + '; etapa atual: ' + e.etapa + '\n' + e.trilha; }
    catch (erro) { return 'o Android não respondeu ao pedido de estado: ' + (erro && erro.message); }
  }
  /* O fluxo "um toque traduz o que está à vista". ambiente: avisar(texto), limpar(), fotografar() -> {dados, trechos, s} (null = nada carregado),
     desenhar(trecho, blocos) -> quantos, idioma() e a ponte nativa TradutorTela. */
  function criarFluxo(nativo, ambiente) {
    var ocupado = false, geracao = 0;
    async function traduzir() {
      if (ocupado) return;
      var g = ++geracao, inicio = Date.now(), relogio = 0; ocupado = true;
      passos.length = 0; zero = inicio; passo('toque no botão');
      try {
        await ambiente.limpar(); ambiente.avisar('Traduzindo…');
        var foto = await ambiente.fotografar();
        if (!foto) { ambiente.avisar('A página ainda está carregando'); return; }
        passo('JPEG pronto, ' + Math.round(foto.dados.length / 1024) + ' KB; testando a ponte com o Android');
        /* resposta imediata (não passa pela fila do OCR): sem ela a chamada não chega ao Java e esperar não adianta */
        var ola = await comPrazo(nativo.estado(), 3000).catch(function (e) { throw new Error('A ponte com o Android não responde: ' + e.message); });
        passo('Android respondeu (versão ' + (ola.versao || 'antiga') + '); enviando a imagem');
        relogio = setInterval(function () {                     // a etapa real do Android na barra, com o tempo
          comPrazo(nativo.estado(), 3000).then(function (e) { if (relogio && g === geracao) ambiente.avisar(e.etapa + ' (' + Math.round((Date.now() - inicio) / 1000) + ' s)'); },
            function () { if (relogio && g === geracao) ambiente.avisar('Android não responde (' + Math.round((Date.now() - inicio) / 1000) + ' s)'); });
        }, 1000);
        var r = await comPrazo(nativo.traduzir({ imagem: foto.dados, origem: ambiente.idioma() }), 300000);
        clearInterval(relogio); relogio = 0;
        passo('resposta: ' + r.lidos + ' bloco(s) lidos, ' + (r.blocos || []).length + ' traduzido(s)');
        if (g !== geracao) return;
        var porPagina = new Map(), s = foto.s, n = 0;
        (r.blocos || []).forEach(function (b) {
          var p = naPagina({ x: b.x / s, y: b.y / s, w: b.w / s, h: b.h / s }, foto.trechos); if (!p) return;
          p.texto = b.texto; p.caixaAlta = !!b.caixaAlta;
          p.linhas = (b.linhas || [[b.x, b.y, b.w, b.h]]).map(function (l) { return { x: (l[0] / s - p.t.esq) * p.t.escala, y: (l[1] / s - p.t.cima) * p.t.escala, w: l[2] / s * p.t.escala, h: l[3] / s * p.t.escala }; }); if (!porPagina.has(p.t)) porPagina.set(p.t, []); porPagina.get(p.t).push(p);
        });
        for (var par of porPagina) { if (g !== geracao) return; n += await ambiente.desenhar(par[0], par[1]); }
        passo('desenhados: ' + n);
        var tempo = ((Date.now() - inicio) / 1000).toFixed(1).replace('.', ',') + ' s';
        ambiente.avisar(n ? n + ' trecho(s) em ' + tempo : r.blocos && r.blocos.length ? 'Nada novo: já coberto pela tradução' : r.lidos ? 'Li o texto, mas nada a traduzir' : 'Nenhum texto lido aqui');
      } catch (e) {
        passo('ERRO: ' + ((e && e.message) || e));
        if (g === geracao) ambiente.avisar((e && e.message) || 'Não consegui traduzir.');
      } finally { clearInterval(relogio); relogio = 0; if (g === geracao) ocupado = false; }
    }
    /* limpar, trocar de idioma ou fechar: o que estiver em andamento é descartado e o botão volta a responder */
    function cancelar() { geracao++; ocupado = false; }
    return { traduzir: traduzir, cancelar: cancelar };
  }
  global.TelaTraducao = { criarFluxo: criarFluxo, montarCamada: montarCamada, estadoAndroid: estadoAndroid, passos: function () { return passos; } };

  var VERSAO = 'diag-3', nativo = ponte(global, 'TradutorTela');
  var coluna = document.getElementById('coluna'), principal = document.getElementById('paginas');
  if (!nativo || !coluna || !principal) return;

  
  var idioma = 'en'; try { idioma = localStorage.getItem('baixador.tela.idioma') || 'en'; } catch (_) {}

  var estilo = document.createElement('style');
  estilo.textContent = '.tela-svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;z-index:3}'
    + '#tela-barra{position:fixed;z-index:19;left:max(12px,env(safe-area-inset-left));bottom:max(12px,env(safe-area-inset-bottom));max-width:70vw;display:flex;gap:8px;align-items:center;padding:6px 10px;border-radius:12px;background:rgba(33,37,44,.94);color:#e7ebf1;font:13px system-ui,sans-serif}'
    + '#tela-barra button{background:none;border:0;color:inherit;font-size:18px;padding:6px 10px}#tela-barra span{max-width:40vw}#tela-diag{position:fixed;z-index:40;inset:8% 4%;display:flex;flex-direction:column;gap:8px;padding:10px;border-radius:12px;background:#111821;color:#e7ebf1}#tela-diag textarea{flex:1;background:#000;color:#cfe;border:0;font:11px/1.5 monospace}#tela-diag button{padding:10px;border:0;border-radius:8px;background:#2f6fdc;color:#fff}#tela-barra[hidden]{display:none}#tela-barra select{background:#21252c;color:#e7ebf1;border:1px solid #555;border-radius:8px;padding:6px}';
  document.head.appendChild(estilo);

  var botao = document.createElement('button'); botao.type = 'button'; botao.id = 'tela'; botao.setAttribute('aria-pressed', 'false');
  botao.title = 'Traduzir esta tela'; botao.setAttribute('aria-label', botao.title);
  botao.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M8 10h8M12 10v6"/></svg>';
  coluna.appendChild(botao);
  var barra = document.createElement('div'); barra.id = 'tela-barra'; barra.hidden = true;
  barra.innerHTML = '<select aria-label="Idioma do texto a traduzir"><option value="en">Inglês</option><option value="ja">Japonês</option><option value="ko">Coreano</option><option value="zh">Chinês</option></select><span role="status"></span><button type="button" data-a="diag" aria-label="Diagnóstico">ⓘ</button><button type="button" data-a="fechar" aria-label="Fechar a tradução">✕</button>';
  document.body.appendChild(barra);
  var escolha = barra.querySelector('select'), aviso = barra.querySelector('span'); escolha.value = idioma;

  /* ---------- diagnóstico: o que aconteceu em cada etapa, para conferir no aparelho (sem texto das obras) ---------- */
  var rolagem = { quadros: 0, lentos: 0, travados: 0, pior: 0, tarefas: 0, piorTarefa: 0, lista: [] }, ultimoQuadro = 0, ultimaRolagem = 0;
  function quadro(agora) {
    var d = agora - ultimoQuadro; ultimoQuadro = agora;
    rolagem.quadros++; if (d > 34) rolagem.lentos++; if (d > 100) rolagem.travados++; if (d > rolagem.pior) rolagem.pior = d;
    if (Date.now() - ultimaRolagem < 200) global.requestAnimationFrame(quadro); else ultimoQuadro = 0;
  }
  global.addEventListener('scroll', function () {
    ultimaRolagem = Date.now();
    if (!ultimoQuadro) { ultimoQuadro = performance.now(); global.requestAnimationFrame(quadro); }
  }, { passive: true });
  try {
    new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) {
      rolagem.tarefas++; if (e.duration > rolagem.piorTarefa) rolagem.piorTarefa = e.duration;
      /* quando e se foi rolando: separa o travamento da abertura do travamento da rolagem */
      rolagem.lista.push(Math.round(e.startTime / 1000) + 's:' + Math.round(e.duration) + 'ms' + (Date.now() - ultimaRolagem < 200 ? ' (rolando)' : '')); if (rolagem.lista.length > 12) rolagem.lista.shift();
    }); }).observe({ entryTypes: ['longtask'] });
  } catch (_) {}
  async function diagnostico() {
    var nativoDiz = await estadoAndroid(nativo);
    var imgs = [].slice.call(principal.querySelectorAll('figure img:not(.patch)')), prontas = imgs.filter(function (i) { return i.complete && i.naturalWidth; });
    var mp = prontas.map(function (i) { return i.naturalWidth * i.naturalHeight / 1e6; });
    var camada = principal.querySelector('.tela-svg text'), r = camada && camada.getBoundingClientRect();
    var texto = ['DIAGNÓSTICO ' + VERSAO + '  ' + new Date().toLocaleString('pt-BR'), navigator.userAgent,
      'ponte: ' + (global.parent !== global && ponte({ parent: global.parent }, 'TradutorTela') ? 'página de fora' : 'própria janela') + '; leitor-app ' + (global.__leitorApp || 'antigo'), '', '--- leitor (JavaScript) ---', passos.join('\n'), '', '--- Android (Java) ---', nativoDiz, '',
      '--- na tela ---', 'caixas desenhadas: ' + principal.querySelectorAll('.tela-svg text').length + (r ? '; 1ª em x=' + Math.round(r.x) + ' y=' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) : ''), '',
      '--- rolagem (desde que o capítulo abriu) ---', 'quadros ' + rolagem.quadros + '; acima de 34 ms: ' + rolagem.lentos + '; acima de 100 ms: ' + rolagem.travados + '; pior ' + Math.round(rolagem.pior) + ' ms',
      'tarefas longas ' + rolagem.tarefas + '; pior ' + Math.round(rolagem.piorTarefa) + ' ms', 'últimas (tempo desde a abertura): ' + (rolagem.lista.join(', ') || 'nenhuma'),
      'imagens ' + prontas.length + '/' + imgs.length + ' carregadas; soma ' + Math.round(mp.reduce(function (a, b) { return a + b; }, 0)) + ' MP; maior ' + (mp.length ? Math.max.apply(null, mp).toFixed(1) : 0) + ' MP',
      'imagens do notebook: ' + (global.__imagens ? JSON.stringify(global.__imagens) : 'nenhuma (capítulo baixado)')].join('\n');
    var antigo = document.getElementById('tela-diag'); if (antigo) antigo.remove();
    var p = document.createElement('div'); p.id = 'tela-diag';
    p.innerHTML = '<textarea readonly></textarea><button type="button">Copiar</button><button type="button">Fechar</button>';
    var area = p.querySelector('textarea'), botoes = p.querySelectorAll('button'); area.value = texto;
    botoes[0].addEventListener('click', function () { area.select(); document.execCommand('copy'); botoes[0].textContent = 'Copiado'; });
    botoes[1].addEventListener('click', function () { p.remove(); });
    document.body.appendChild(p);
  }

  function limpar() { [].forEach.call(principal.querySelectorAll('.tela-svg'), function (n) { n.remove(); }); }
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

  /* ---------- lado do leitor da WebView ---------- */
  var fluxo = criarFluxo(nativo, {
    limpar: limpar, idioma: function () { return idioma; },
    avisar: function (t) { aviso.textContent = t; },
    fotografar: function () {
      var foto = fotografar();
      if (!foto.trechos.length) return null;
      passo('foto ' + foto.tela.width + 'x' + foto.tela.height + ' de ' + foto.trechos.length + ' página(s)');
      /* toDataURL, não toBlob: o Chromium codifica o toBlob em tempo ocioso e no aparelho isso levou 5,5 s */
      var dados = foto.tela.toDataURL('image/jpeg', 0.9).split(',')[1]; foto.tela.width = foto.tela.height = 0;
      if (!dados) throw new Error('Não consegui preparar a imagem.');
      return { dados: dados, trechos: foto.trechos, s: foto.s };
    },
    desenhar: function (t, blocos) {
      var W = t.img.naturalWidth, projeto = [], tr = t.fig.querySelector('.tr-svg'), remendo = !original() && t.fig.querySelector('img.patch');
      if (tr && !original()) {
        var m = tr.viewBox.baseVal, e = W / m.width;
        projeto = [].map.call(tr.querySelectorAll('text.tr'), function (n) { var c = n.getBBox(); return { x: c.x * e, y: c.y * e, width: c.width * e, height: c.height * e }; });
      }
      var c = montarCamada(t.img, remendo, projeto, blocos);
      if (!c) return 0;
      t.fig.appendChild(c.svg);
      return c.n;
    },
  });
  function traduzirTela() { barra.hidden = false; botao.setAttribute('aria-pressed', 'true'); return fluxo.traduzir(); }

  botao.addEventListener('click', traduzirTela);
  barra.querySelector('[data-a=diag]').addEventListener('click', diagnostico);
  barra.querySelector('[data-a=fechar]').addEventListener('click', function () {
    fluxo.cancelar(); limpar(); barra.hidden = true; botao.setAttribute('aria-pressed', 'false'); nativo.liberar().catch(function () {});
  });
  escolha.addEventListener('change', function () {
    idioma = escolha.value; try { localStorage.setItem('baixador.tela.idioma', idioma); } catch (_) {}
    traduzirTela();
  });
  var ver = document.getElementById('idioma'); if (ver) ver.addEventListener('click', function () { fluxo.cancelar(); limpar(); });
})(typeof window !== 'undefined' ? window : globalThis);
