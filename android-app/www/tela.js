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
  /* O leitor roda num quadro dentro do app. O Capacitor injeta window.Capacitor também no quadro, mas o Android só aceita
     chamadas da página principal (MessageHandler: "Plugin execution is allowed in Main Frame only") e descarta as outras sem
     responder. Por isso a ponte da página de FORA vem primeiro (sem quadro, parent é a própria janela). */
  function ponte(janela, nome) {
    function de(j) { try { return (j && j.Capacitor && j.Capacitor.Plugins && j.Capacitor.Plugins[nome]) || null; } catch (_) { return null; } }
    return de(janela.parent) || de(janela);
  }
  if (typeof module !== 'undefined') { module.exports = { naPagina: naPagina, coberto: coberto, ponte: ponte }; return; }

  var VERSAO = 'diag-2', nativo = ponte(global, 'TradutorTela');
  var coluna = document.getElementById('coluna'), principal = document.getElementById('paginas');
  if (!nativo || !coluna || !principal) return;

  var SVG = 'http://www.w3.org/2000/svg', ocupado = false, geracao = 0;
  var idioma = 'en'; try { idioma = localStorage.getItem('baixador.tela.idioma') || 'en'; } catch (_) {}

  var estilo = document.createElement('style');
  estilo.textContent = '.tela-svg{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;z-index:3}'
    + '.tela-svg div{width:100%;height:100%;display:flex;align-items:center;justify-content:center;text-align:center;color:#111;line-height:1.15;font-family:"Comic Neue",system-ui,sans-serif;font-weight:700;overflow-wrap:break-word}'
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
  var passos = [], zero = Date.now();
  function passo(x) { passos.push((Date.now() - zero) + ' ms  ' + x); if (passos.length > 60) passos.shift(); }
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
  function comPrazo(promessa, ms) {
    return new Promise(function (ok, falha) {
      var t = setTimeout(function () { falha(new Error('Sem resposta do Android em ' + ms / 1000 + ' s')); }, ms);
      promessa.then(function (v) { clearTimeout(t); ok(v); }, function (e) { clearTimeout(t); falha(e); });
    });
  }
  async function diagnostico() {
    var nativoDiz;
    try { var e = await comPrazo(nativo.estado(), 3000); nativoDiz = 'versão do APK: ' + (e.versao || 'antiga') + '; etapa atual: ' + e.etapa + '\n' + e.trilha; }
    catch (erro) { nativoDiz = 'o Android não respondeu ao pedido de estado: ' + (erro && erro.message); }
    var imgs = [].slice.call(principal.querySelectorAll('figure img:not(.patch)')), prontas = imgs.filter(function (i) { return i.complete && i.naturalWidth; });
    var mp = prontas.map(function (i) { return i.naturalWidth * i.naturalHeight / 1e6; });
    var camada = principal.querySelector('.tela-svg rect'), r = camada && camada.getBoundingClientRect();
    var texto = ['DIAGNÓSTICO ' + VERSAO + '  ' + new Date().toLocaleString('pt-BR'), navigator.userAgent,
      'ponte: ' + (global.parent !== global && ponte({ parent: global.parent }, 'TradutorTela') ? 'página de fora' : 'própria janela') + '; leitor-app ' + (global.__leitorApp || 'antigo'), '', '--- leitor (JavaScript) ---', passos.join('\n'), '', '--- Android (Java) ---', nativoDiz, '',
      '--- na tela ---', 'caixas desenhadas: ' + principal.querySelectorAll('.tela-svg rect').length + (r ? '; 1ª em x=' + Math.round(r.x) + ' y=' + Math.round(r.y) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) : ''), '',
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

  async function traduzirTela() {
    barra.hidden = false; botao.setAttribute('aria-pressed', 'true');
    if (ocupado) return;
    limpar(); ocupado = true; var g = geracao, inicio = Date.now(), relogio = 0; aviso.textContent = 'Traduzindo…';
    passos = []; zero = inicio; passo('toque no botão');
    try {
      var foto = fotografar();
      if (!foto.trechos.length) { aviso.textContent = 'A página ainda está carregando'; return; }
      passo('foto ' + foto.tela.width + 'x' + foto.tela.height + ' de ' + foto.trechos.length + ' página(s)');
      /* toDataURL, não toBlob: o Chromium codifica o toBlob em tempo ocioso e no aparelho isso levou 5,5 s */
      var dados = foto.tela.toDataURL('image/jpeg', 0.9).split(',')[1]; foto.tela.width = foto.tela.height = 0;
      if (!dados) throw new Error('Não consegui preparar a imagem.');
      passo('JPEG pronto, ' + Math.round(dados.length / 1024) + ' KB; testando a ponte com o Android');
      /* resposta imediata (não passa pela fila do OCR): sem ela a chamada não chega ao Java e esperar não adianta */
      var ola = await comPrazo(nativo.estado(), 3000).catch(function (e) { throw new Error('A ponte com o Android não responde: ' + e.message); });
      passo('Android respondeu (versão ' + (ola.versao || 'antiga') + '); enviando a imagem');
      relogio = setInterval(function () {                     // a etapa real do Android na barra, com o tempo
        comPrazo(nativo.estado(), 3000).then(function (e) { if (relogio && g === geracao) aviso.textContent = e.etapa + ' (' + Math.round((Date.now() - inicio) / 1000) + ' s)'; },
          function () { if (relogio && g === geracao) aviso.textContent = 'Android não responde (' + Math.round((Date.now() - inicio) / 1000) + ' s)'; });
      }, 1000);
      var r = await comPrazo(nativo.traduzir({ imagem: dados, origem: idioma }), 300000);
      clearInterval(relogio); relogio = 0;
      passo('resposta: ' + r.lidos + ' bloco(s) lidos, ' + (r.blocos || []).length + ' traduzido(s)');
      if (g !== geracao) return;
      var porPagina = new Map(), s = foto.s, n = 0;
      (r.blocos || []).forEach(function (b) {
        var p = naPagina({ x: b.x / s, y: b.y / s, w: b.w / s, h: b.h / s }, foto.trechos); if (!p) return;
        p.texto = b.texto; if (!porPagina.has(p.t)) porPagina.set(p.t, []); porPagina.get(p.t).push(p);
      });
      porPagina.forEach(function (blocos, t) { n += desenhar(t, blocos); });
      passo('desenhados: ' + n);
      var tempo = ((Date.now() - inicio) / 1000).toFixed(1).replace('.', ',') + ' s';
      aviso.textContent = n ? n + ' trecho(s) em ' + tempo : r.blocos && r.blocos.length ? 'Nada novo: já coberto pela tradução' : r.lidos ? 'Li o texto, mas nada a traduzir' : 'Nenhum texto lido aqui';
    } catch (e) {
      passo('ERRO: ' + ((e && e.message) || e));
      if (g === geracao) aviso.textContent = (e && e.message) || 'Não consegui traduzir.';
    } finally { clearInterval(relogio); relogio = 0; if (g === geracao) ocupado = false; }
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
  barra.querySelector('[data-a=diag]').addEventListener('click', diagnostico);
  barra.querySelector('[data-a=fechar]').addEventListener('click', function () {
    limpar(); ocupado = false; barra.hidden = true; botao.setAttribute('aria-pressed', 'false'); nativo.liberar().catch(function () {});
  });
  escolha.addEventListener('change', function () {
    idioma = escolha.value; try { localStorage.setItem('baixador.tela.idioma', idioma); } catch (_) {}
    traduzirTela();
  });
  var ver = document.getElementById('idioma'); if (ver) ver.addEventListener('click', limpar);
})(typeof window !== 'undefined' ? window : globalThis);
