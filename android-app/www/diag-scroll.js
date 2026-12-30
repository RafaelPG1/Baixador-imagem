/* Diagnóstico de rolagem do leitor (só no app). Desligado, só põe um botão nos controles; ligado, MEDE sem mudar o carregamento.
   Nada sai do aparelho: o relatório é um texto que a pessoa copia. Entra ANTES do leitor-app.js. */
(function () {
  'use strict';
  var LIGA = 'diag-scroll', GUARDA = 'diag-scroll-sessoes';
  function ler(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function por(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
  var ligado = ler(LIGA) === '1', coluna = document.getElementById('coluna');
  if (coluna) {
    var b = document.createElement('button'); b.type = 'button'; b.textContent = ligado ? 'D●' : 'D';
    b.title = b.ariaLabel = ligado ? 'Desligar o diagnóstico de rolagem' : 'Ligar o diagnóstico de rolagem';
    b.addEventListener('click', function () { por(LIGA, ligado ? '0' : '1'); if (!ligado) por(GUARDA, '[]'); location.reload(); });
    coluna.appendChild(b);
  }
  if (!ligado) return;

  var t0 = performance.now(), principal = document.getElementById('paginas');
  var agora = function () { return Math.round(performance.now() - t0); };
  var imgs = {}, eventos = [], lentos = [], tarefas = [], idb = [];
  var q = { total: 0, m25: 0, m50: 0, m100: 0, subindo: 0, lentosSubindo: 0 }, vel = [], pior = 0;
  var heapIni = performance.memory ? performance.memory.usedJSHeapSize : 0, heapMax = heapIni;
  function ev(nome) { eventos.push([agora(), nome]); if (eventos.length > 400) eventos.shift(); }
  function de(chave) { return imgs[chave] || (imgs[chave] = { pedidos: 0 }); }
  function figDe(arq) { var f = principal.querySelectorAll('figure'); for (var i = 0; i < f.length; i++) if (f[i].dataset.arq === arq) return f[i]; return null; }

  /* quando o leitor pede a imagem ao banco local e quanto o banco demora */
  var obter = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (k) {
    var r = obter.apply(this, arguments);
    if (this.name === 'imgs' && typeof k === 'string') {
      var nome = k.split('|').slice(1).join('|'), patch = nome.indexOf('limpeza/') === 0, x = de(nome), ini = performance.now();
      x.pedidos++; x.tPedido = agora(); x.patch = patch;
      if (!patch) { var f = figDe(nome); if (f) x.antes = Math.round((f.getBoundingClientRect().top - innerHeight) / innerHeight * 100) / 100; }
      ev(patch ? 'pede-limpeza' : 'pede-imagem');
      r.addEventListener('success', function () { x.msBanco = Math.round(performance.now() - ini); idb.push(x.msBanco); x.kb = r.result && r.result.blob ? Math.round(r.result.blob.size / 1024) : 0; });
    }
    return r;
  };
  principal.addEventListener('load', function (e) {
    var im = e.target, f = im.parentNode; if (!f || !f.dataset || !f.dataset.arq) return;
    var patch = im.className === 'patch', arq = patch ? null : f.dataset.arq;
    ev(patch ? 'carregou-limpeza' : 'carregou-imagem');
    if (patch) return;
    var x = de(arq); x.tCarregou = agora(); x.px = [im.naturalWidth, im.naturalHeight];
    if (x.tVisivel != null && x.espera == null) x.espera = x.tCarregou - x.tVisivel;   // esteve na tela em branco
  }, true);

  /* quando cada página entra na tela */
  var vis = new IntersectionObserver(function (l) {
    l.forEach(function (it) {
      var x = de(it.target.dataset.arq);
      x.visivel = it.isIntersecting;
      if (!it.isIntersecting) return;
      if (x.tVisivel == null) { x.tVisivel = agora(); if (x.tCarregou != null) x.espera = 0; } else x.revisitas = (x.revisitas || 0) + 1;
    });
  });
  new MutationObserver(function (_, mo) {
    var f = principal.querySelectorAll('figure'); if (!f.length) return; mo.disconnect();
    for (var i = 0; i < f.length; i++) vis.observe(f[i]);
    ev('montou-capitulo');
  }).observe(principal, { childList: true });
  new MutationObserver(function (l) { if (l.some(function (m) { return m.target.tagName === 'g'; })) ev('escreveu-traducao'); })
    .observe(principal, { childList: true, subtree: true });

  /* quadros: só enquanto há rolagem */
  var rolando = false, ultimo = 0, ultimaRol = 0, y = scrollY, subindo = false, amostraT = 0, amostraY = 0;
  /* Travadas que o tempo de quadro não mostra: a página vinha deslizando rápido (sem dedo) e parou de uma vez. A inércia normal freia aos poucos. */
  var dedos = 0, tocouEm = -1, mov = 0, movY = scrollY, velMov = 0, paradas = [], codigo = [], rolagemMs = 0;
  ['touchstart', 'touchend', 'touchcancel'].forEach(function (n) { addEventListener(n, function (e) { dedos = e.touches.length; tocouEm = performance.now(); }, { passive: true, capture: true }); });
  function naBorda() { return scrollY <= 2 || innerHeight + scrollY >= document.documentElement.scrollHeight - 2; }
  function parou(ms, voltou) {
    if (velMov > 1200 && !dedos && tocouEm < mov && !naBorda()) {
      paradas.push({ t: agora(), velocidade_antes: Math.round(velMov), parado_ms: Math.round(ms), voltou_a_andar: voltou, junto: eventos.filter(function (e) { return e[0] >= agora() - ms - 300; }).map(function (e) { return e[1]; }).filter(function (v, i, a) { return a.indexOf(v) === i; }) });
      if (paradas.length > 20) paradas.shift();
    }
    velMov = 0;
  }
  function movimento() {
    var t = performance.now();
    if (scrollY === movY) return;
    if (mov && t - mov > 60) parou(t - mov, true);
    velMov = mov && t - mov < 100 ? Math.abs(scrollY - movY) / Math.max(8, t - mov) * 1000 : 0; movY = scrollY; mov = t;
  }
  /* o próprio programa mandando rolar também interrompe o deslize: registrado com quem pediu */
  function espiar(alvo, nome) {
    var original = alvo[nome];
    alvo[nome] = function () {
      codigo.push({ t: agora(), chamada: nome, de: String(new Error().stack || '').split('\n').slice(2, 3).join('').trim().replace(/https?:\/\/[^/]+\//g, '') });
      if (codigo.length > 20) codigo.shift(); ev('codigo-rolou');
      return original.apply(this, arguments);
    };
  }
  espiar(window, 'scrollTo'); espiar(window, 'scrollBy'); espiar(Element.prototype, 'scrollIntoView');
  function quadro(ts) {
    movimento();
    if (ultimo) {
      rolagemMs += ts - ultimo;
      var d = ts - ultimo; q.total++; if (subindo) q.subindo++;
      if (d > pior) pior = Math.round(d);
      if (d > 25) {
        q.m25++; if (d > 50) q.m50++; if (d > 100) q.m100++; if (subindo) q.lentosSubindo++;
        var fim = agora(), ini = fim - d - 100;
        lentos.push({ t: fim, ms: Math.round(d), junto: eventos.filter(function (e) { return e[0] >= ini; }).map(function (e) { return e[1]; }).filter(function (v, i, a) { return a.indexOf(v) === i; }) });
        if (lentos.length > 300) lentos.shift();
      }
    }
    ultimo = ts;
    if (ts - amostraT > 500) { if (amostraT) vel.push(Math.abs(scrollY - amostraY) / (ts - amostraT) * 1000); amostraT = ts; amostraY = scrollY; }
    if (performance.now() - ultimaRol < 250) requestAnimationFrame(quadro); else { parou(performance.now() - mov, false); rolando = false; ultimo = 0; amostraT = 0; mov = 0; if (botao) botao.textContent = 'Relatório (' + Math.round(rolagemMs / 1000) + 's)'; }
  }
  addEventListener('scroll', function () {
    ultimaRol = performance.now(); if (scrollY !== y) subindo = scrollY < y; y = scrollY;
    if (!rolando) { rolando = true; requestAnimationFrame(quadro); }
  }, { passive: true });

  /* tarefas longas: com o nome da função quando o WebView informa (long-animation-frame) */
  var tipos = (window.PerformanceObserver && PerformanceObserver.supportedEntryTypes) || [];
  var tipo = tipos.indexOf('long-animation-frame') >= 0 ? 'long-animation-frame' : tipos.indexOf('longtask') >= 0 ? 'longtask' : '';
  if (tipo) new PerformanceObserver(function (l) {
    l.getEntries().forEach(function (e) {
      tarefas.push({ t: Math.round(e.startTime - t0), ms: Math.round(e.duration), rolando: rolando, scripts: (e.scripts || []).map(function (s) { return (s.sourceURL || '').split('/').pop() + ':' + (s.sourceFunctionName || s.invoker || '') + ' ' + Math.round(s.duration) + 'ms'; }).slice(0, 4) });
      tarefas.sort(function (a, b) { return b.ms - a.ms; }); if (tarefas.length > 40) tarefas.pop();
    });
  }).observe({ type: tipo, buffered: true });

  function p(a, f) { if (!a.length) return null; var s = a.slice().sort(function (x, z) { return x - z; }); return Math.round(s[Math.min(s.length - 1, Math.floor(f * s.length))] * 100) / 100; }
  function resumo() {
    if (performance.memory) heapMax = Math.max(heapMax, performance.memory.usedJSHeapSize);
    var l = Object.keys(imgs).map(function (k) { return imgs[k]; }), pg = l.filter(function (x) { return !x.patch; });
    var esperas = pg.filter(function (x) { return x.espera > 0; }).map(function (x) { return x.espera; });
    var antes = pg.filter(function (x) { return x.antes != null; }).map(function (x) { return x.antes; });
    var carga = pg.filter(function (x) { return x.tCarregou != null && x.tPedido != null; }).map(function (x) { return x.tCarregou - x.tPedido; });
    var bytes = 0; principal.querySelectorAll('img').forEach(function (i) { bytes += i.naturalWidth * i.naturalHeight * 4; });
    var figs = principal.querySelectorAll('figure'), junto = {};
    lentos.forEach(function (x) { (x.junto.length ? x.junto : ['(nada registrado)']).forEach(function (n) { junto[n] = (junto[n] || 0) + 1; }); });
    return {
      capitulo: new URLSearchParams(location.search).get('c'), leitor: window.__leitorApp, duracao_s: Math.round((performance.now() - t0) / 1000), dentro_de_iframe: window !== window.parent,
      paginas: figs.length, com_medidas: principal.querySelectorAll('figure.com-medidas').length, com_limpeza: principal.querySelectorAll('img.patch').length, falas: principal.querySelectorAll('.tr-svg > g').length,
      imagens: {
        pedidas: pg.filter(function (x) { return x.pedidos; }).length, carregadas: pg.filter(function (x) { return x.tCarregou != null; }).length,
        pendentes: pg.filter(function (x) { return x.pedidos && x.tCarregou == null; }).length, visiveis_agora: pg.filter(function (x) { return x.visivel; }).length,
        vistas: pg.filter(function (x) { return x.tVisivel != null; }).length, pedidas_de_novo: l.filter(function (x) { return x.pedidos > 1; }).length,
        revisitas: pg.reduce(function (n, x) { return n + (x.revisitas || 0); }, 0),
        apareceram_em_branco: esperas.length, branco_ms_p50: p(esperas, 0.5), branco_ms_p95: p(esperas, 0.95),
        antecedencia_em_telas_p50: p(antes, 0.5), antecedencia_em_telas_min: p(antes, 0),
        banco_ms_p50: p(idb, 0.5), banco_ms_p95: p(idb, 0.95), pedido_ate_carregar_ms_p50: p(carga, 0.5), pedido_ate_carregar_ms_p95: p(carga, 0.95),
        kb_p50: p(l.map(function (x) { return x.kb || 0; }), 0.5),
        maior_px: pg.reduce(function (m, x) { return x.px && x.px[0] * x.px[1] > m[0] * m[1] ? x.px : m; }, [0, 0]),
      },
      rolagem_s: Math.round(rolagemMs / 1000), paradas_bruscas: paradas, rolagem_pelo_codigo: codigo,
      quadros: { medidos: q.total, acima_25ms: q.m25, acima_50ms: q.m50, acima_100ms: q.m100, pior_ms: pior, subindo: q.subindo, lentos_subindo: q.lentosSubindo, junto_dos_lentos: junto, piores: lentos.slice().sort(function (a, b) { return b.ms - a.ms; }).slice(0, 8) },
      velocidade_px_s_p50: p(vel, 0.5), velocidade_px_s_p95: p(vel, 0.95), altura_tela: innerHeight,
      tarefas_longas: { fonte: tipo || 'indisponível', piores: tarefas.slice(0, 8) },
      memoria: { js_mb_inicio: Math.round(heapIni / 1048576), js_mb_pico: Math.round(heapMax / 1048576), imagens_no_dom_mb_se_decodificadas: Math.round(bytes / 1048576), nos_dom: document.getElementsByTagName('*').length },
    };
  }
  var id = Date.now(), ultimoResumo = null;
  function sessoes() { try { return JSON.parse(ler(GUARDA)) || []; } catch (_) { return []; } }
  function salvar() { ultimoResumo = resumo(); var l = sessoes().filter(function (s) { return s.id !== id; }); l.push({ id: id, r: ultimoResumo }); por(GUARDA, JSON.stringify(l.slice(-6))); }
  setInterval(function () { if (!rolando && !document.hidden) salvar(); }, 5000);
  addEventListener('pagehide', salvar);

  /* decodificação: medida só quando o relatório é pedido (não interfere na leitura) */
  async function decodificacao() {
    var l = [].slice.call(principal.querySelectorAll('figure > img:not(.patch)')).filter(function (i) { return i.naturalWidth; }).slice(-6), tempos = [];
    for (var i = 0; i < l.length; i++) {
      try { var blob = await (await fetch(l[i].currentSrc)).blob(), ini = performance.now(), bm = await createImageBitmap(blob); tempos.push(Math.round(performance.now() - ini)); bm.close(); } catch (_) {}
    }
    return { amostras: tempos.length, ms: tempos };
  }
  var botao = document.createElement('button'); botao.type = 'button'; botao.textContent = 'Relatório';
  botao.style.cssText = 'position:fixed;z-index:40;left:30px;bottom:14px;padding:8px 12px;border:0;border-radius:8px;background:#b45309;color:#fff;font:600 13px system-ui;opacity:.85';
  botao.addEventListener('click', async function () {
    salvar(); var dec = await decodificacao();
    var texto = JSON.stringify({ diagnostico: 'scroll-1', aparelho: { ua: navigator.userAgent, tela: screen.width + 'x' + screen.height, dpr: devicePixelRatio, nucleos: navigator.hardwareConcurrency, ram_gb_aprox: navigator.deviceMemory }, decodificacao: dec, sessoes: sessoes().map(function (s) { return s.r; }) });
    var cx = document.createElement('div'); cx.style.cssText = 'position:fixed;z-index:41;inset:5%;display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:10px;background:#18202b;color:#fff';
    var area = document.createElement('textarea'); area.readOnly = true; area.value = texto; area.style.cssText = 'flex:1;font:11px monospace';
    var copiar = document.createElement('button'), fechar = document.createElement('button'); copiar.textContent = 'Copiar relatório'; fechar.textContent = 'Fechar';
    copiar.style.cssText = fechar.style.cssText = 'padding:12px';
    copiar.onclick = function () { area.select(); copiar.textContent = document.execCommand('copy') ? 'Copiado' : 'Selecione o texto e copie'; };
    fechar.onclick = function () { cx.remove(); };
    cx.append(area, copiar, fechar); document.body.appendChild(cx);
  });
  document.body.appendChild(botao);
})();
