/* Adaptador do leitor no app. O leitor (leitor.js) é a MESMA cópia da web; aqui só trocamos de onde vêm os dados:
   - capítulo baixado no celular  -> lido do banco local (funciona sem internet);
   - capítulo que só está no notebook -> lido direto dele, com a chave no cabeçalho (sem baixar a obra);
   e os links do leitor ("capítulo anterior/próximo", "Obra", "Biblioteca") passam a abrir as telas do app.
   Entra ANTES do leitor.js. Nenhuma chave de API aqui: só a chave de pareamento guardada pelo app. */
(function () {
  'use strict';
  /* Tela travada: o navegador não pode diminuir/ampliar a página (era isso que mostrava imagens a mais e desalinhava) nem deslizá-la de lado.
     O zoom de dois dedos é do próprio leitor (leitor.js): só amplia e volta ao padrão. Fica aqui porque leitor.html/css/js são cópias da web. */
  (function travarTela() {
    var v = 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no', m = document.querySelector('meta[name="viewport"]');
    if (m) m.setAttribute('content', v); else { m = document.createElement('meta'); m.name = 'viewport'; m.content = v; document.head.appendChild(m); }
    var st = document.createElement('style'); st.textContent = 'html,body{overflow-x:hidden;overscroll-behavior-x:none;touch-action:pan-y}'; document.head.appendChild(st);
  })();
  var nativoFetch = window.fetch.bind(window);
  var CHAVE_CFG = 'baixador-conexao', PREF = '/__ler/';
  var enc = encodeURIComponent;
  function lembrar(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function guardar(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
  function cabPriv() { var t = lembrar('privado-token') || '', h = {}; if (t && Date.now() < Number(lembrar('privado-ate') || 0)) h['X-Privado'] = t; return h; }   // área privada aberta no app
  function cfg() { try { var c = JSON.parse(lembrar(CHAVE_CFG) || 'null'); return c && c.base && c.chave ? c : null; } catch (_) { return null; } }

  /* histórico: o leitor (leitor.js) manda a posição ao notebook enquanto a pessoa lê; aqui só entra a chave */
  window.LEITOR_ENVIAR = function (corpo) {
    var c = cfg(); if (!c) return Promise.reject(new Error('sem notebook'));
    return nativoFetch(c.base + '/api/app/sincronia', { method: 'POST', headers: { Authorization: 'Bearer ' + c.chave, 'Content-Type': 'application/json' }, body: JSON.stringify(corpo), cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error(String(r.status))); });
  };

  /* ---------- banco local (o mesmo do app.js) ---------- */
  var _bd = null;
  function bd() {
    if (!_bd) _bd = new Promise(function (ok, err) {
      var r = indexedDB.open('baixador-leitor', 1);
      r.onupgradeneeded = function () { var d = r.result; d.createObjectStore('obras', { keyPath: 'nome' }); d.createObjectStore('caps', { keyPath: 'id' }); d.createObjectStore('imgs', { keyPath: 'chave' }); };
      r.onsuccess = function () { ok(r.result); }; r.onerror = function () { err(r.error); };
    });
    return _bd;
  }
  function pedido(r) { return new Promise(function (ok, err) { r.onsuccess = function () { ok(r.result); }; r.onerror = function () { err(r.error); }; }); }
  async function obter(loja, chave) { var d = await bd(); return pedido(d.transaction(loja).objectStore(loja).get(chave)); }
  async function todos(loja) { var d = await bd(); return pedido(d.transaction(loja).objectStore(loja).getAll()); }

  /* ---------- pedidos ao notebook ---------- */
  function resposta(status, corpo) { return new Response(typeof corpo === 'string' ? corpo : JSON.stringify(corpo), { status: status, headers: { 'Content-Type': 'application/json' } }); }
  /* HTTP nativo (sem as regras de CORS/rede local do WebView); sem o plugin novo, usa o fetch do WebView. Até 2 tentativas, só para falha de rede. */
  var semNativo = false;
  /* Dentro do quadro do app, a ponte nativa (Capacitor) fica na página de fora: o mesmo HTTP nativo vale aqui. */
  /* A de fora vem PRIMEIRO: o quadro também tem window.Capacitor, mas o Android descarta, sem responder, chamadas que não vêm da página principal. */
  function capacitor() { try { return (window.parent !== window && window.parent.Capacitor) || window.Capacitor || null; } catch (_) { return window.Capacitor || null; } }
  window.__leitorApp = 'carga-1';
  async function umaVez(c, caminho, limite) {
    var C = capacitor(), S = !semNativo && C && C.Plugins && C.Plugins.SalvarZip;
    if (S) {
      var texto = caminho.indexOf('/api/') === 0;
      try {
        var r = await S.requisitar({ url: c.base + caminho, headers: Object.assign({ Authorization: 'Bearer ' + c.chave }, cabPriv()), limite: limite || 20000, binario: !texto });
        var v = r.corpo || '';
        if (!texto) { var bin = atob(v); v = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) v[i] = bin.charCodeAt(i); }
        var corpo = r.status === 204 || r.status === 304 ? null : v;
        return new Response(corpo, { status: r.status, headers: { 'Content-Type': r.tipo || 'application/octet-stream' } });
      } catch (e) { if (!(e && e.code === 'UNIMPLEMENTED')) throw e; semNativo = true; }
    }
    var ctl = new AbortController(), fim = setTimeout(function () { ctl.abort(); }, limite || 20000);
    try { return await nativoFetch(c.base + caminho, { headers: Object.assign({ Authorization: 'Bearer ' + c.chave }, cabPriv()), signal: ctl.signal, cache: 'no-store' }); }
    finally { clearTimeout(fim); }
  }
  async function doNotebook(caminho, limite) {
    var c = cfg(); if (!c) throw new Error('sem-conexao');
    try { return await umaVez(c, caminho, limite); }
    catch (e) { await new Promise(function (ok) { setTimeout(ok, 1000); }); return umaVez(c, caminho, limite); }
  }
  var motivoFalha = '';
  function falhou(motivo) { motivoFalha = motivo; }

  /* ---------- /api/leitura: baixado primeiro; senão, direto do notebook ---------- */
  async function leitura(rel) {
    var cap = null; try { cap = await obter('caps', rel); } catch (_) {}
    if (cap) {
      return resposta(200, { rel: cap.id, obra: cap.obra, rotulo: cap.rotulo, titulo: cap.dados.titulo, imagens: cap.dados.imagens,
        base: PREF + 'l/' + enc(cap.id) + '/', sub: '', subLimpeza: 'limpeza/' });
    }
    if (!cfg()) { falhou('Este capítulo não está baixado e o app não está conectado ao notebook.'); return resposta(404, { erro: 'sem-conexao' }); }
    var r;
    try { r = await doNotebook('/api/leitura?c=' + enc(rel), 25000); }
    catch (_) { falhou('Sem conexão com o notebook e este capítulo não foi baixado. Confira o Tailscale e se o notebook está ligado.'); return resposta(503, { erro: 'offline' }); }
    if (r.status === 401) falhou('O notebook recusou a chave. Conecte de novo em Ajustes.');
    else if (r.status === 403) falhou('O notebook recusou o endereço. Confira o nome .ts.net salvo no programa.');
    else if (!r.ok) falhou('O notebook não achou este capítulo.');
    if (!r.ok) return resposta(r.status === 404 ? 404 : 503, { erro: 'falha' });
    var d = await r.json();
    d.base = PREF + 'o' + d.base;                                    // /__ler/o/ler/<obra>/<capítulo>/…
    return resposta(200, d);
  }

  /* ---------- /api/biblioteca: o que o notebook tem + o que já está baixado ---------- */
  var ultimaBiblioteca = null, PRAZO_LISTA = 3000;
  var rolouEm = 0;
  window.addEventListener('scroll', function () { rolouEm = Date.now(); }, { passive: true });
  /* cada capítulo é uma página nova (location.replace): a lembrança de "o notebook acabou de falhar" fica na sessão */
  function falhouEm() { try { return Number(sessionStorage.getItem('leitor-lista-falhou') || 0); } catch (_) { return 0; } }
  function marcarFalha(v) { try { sessionStorage.setItem('leitor-lista-falhou', String(v)); } catch (_) {} }
  var _locais = null;
  function capitulosLocais() {
    return _locais || (_locais = todos('caps').then(function (l) {
      return l.map(function (c) { return { id: c.id, obra: c.obra, numero: c.numero, titulo: c.titulo, rotulo: c.rotulo, traduzido: c.traduzido }; });
    }));
  }
  async function biblioteca() {
    /* o leitor atualiza esta lista a cada 20 s; a primeira vem na hora, as seguintes não disputam com a rolagem */
    while (ultimaBiblioteca && Date.now() - rolouEm < 600) await new Promise(function (ok) { setTimeout(ok, 600); });
    var remota = null;
    /* O seletor de capítulos (‹ 2/6 ›) espera esta lista. Notebook inacessível ou lento (Tailscale desligado…) não pode deixá-lo em "–" por 15 s a cada capítulo:
       espera o notebook só PRAZO_LISTA e, se não vier, monta a lista com os capítulos baixados (que abrem sem internet). */
    var origem = ''; try { origem = sessionStorage.getItem('leitor-origem') || ''; } catch (_) {}
    /* aberto pela aba Baixadas: lista só dos capítulos baixados, na hora; o notebook não entra (nem precisa estar ligado) */
    if (origem !== 'baixadas' && cfg() && navigator.onLine !== false && Date.now() - falhouEm() > 30000) {          // acabou de falhar? não espera de novo no capítulo seguinte
      var pedidoRemoto = doNotebook('/api/biblioteca', 8000).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      pedidoRemoto.then(function (j) { if (j) marcarFalha(0); });
      remota = await Promise.race([pedidoRemoto, new Promise(function (ok) { setTimeout(function () { ok(null); }, PRAZO_LISTA); })]);
      if (!remota) marcarFalha(Date.now());
    }
    var obras = remota && remota.obras ? remota.obras : [], achados = {};
    obras.forEach(function (o) { o.capitulos.forEach(function (c) { achados[c.rel] = 1; }); });
    var locais = []; try { locais = await capitulosLocais(); } catch (_) { _locais = null; }
    var porObra = {};
    obras.forEach(function (o) { porObra[o.nome] = o; });
    locais.forEach(function (c) {                                    // baixado e ausente no notebook: continua navegável
      if (achados[c.id]) return;
      var o = porObra[c.obra] || (porObra[c.obra] = { nome: c.obra, capitulos: [] }); if (obras.indexOf(o) < 0) obras.push(o);
      o.capitulos.push({ rel: c.id, numero: c.numero, titulo: c.titulo, rotulo: c.rotulo, traduzido: !!c.traduzido });
    });
    obras.forEach(function (o) {
      o.capitulos.sort(function (a, b) {
        var x = parseFloat(a.numero), y = parseFloat(b.numero);
        if (isFinite(x) && isFinite(y) && x !== y) return x - y;
        return String(a.rotulo || a.rel).localeCompare(String(b.rotulo || b.rel), 'pt', { numeric: true });
      });
    });
    ultimaBiblioteca = { remota: !!remota };
    return resposta(200, { obras: obras });
  }

  window.fetch = function (entrada, opcoes) {
    var alvo; try { alvo = new URL(typeof entrada === 'string' ? entrada : entrada.url, location.href); } catch (_) { return nativoFetch(entrada, opcoes); }
    if (alvo.origin === location.origin) {
      if (alvo.pathname === '/api/leitura') return leitura(alvo.searchParams.get('c') || '');
      if (alvo.pathname === '/api/biblioteca') return biblioteca();
    }
    return nativoFetch(entrada, opcoes);
  };

  /* ---------- imagens ----------
     Capítulo baixado: TODAS as páginas entram na fila logo ao abrir, da mais perto da tela para a mais longe. O navegador só decodifica as que
     estão perto; as outras ficam prontas, sem os pixels na memória. Capítulo lido do notebook: só uma janela em volta da página à vista. */
  var pendentes = [], ativos = 0, MAX = 4, ESPERA = 20000, ANTES_NOTEBOOK = 2, DEPOIS_NOTEBOOK = 8;
  function urlDaImagem(v) {                                          // v = /__ler/l/<rel>/<arq>  ou  /__ler/o/ler/<…>/<arq>
    if (v.indexOf(PREF + 'l/') === 0) {
      var p = v.slice((PREF + 'l/').length).split('/'), rel = decodeURIComponent(p[0]), arq = decodeURIComponent(p.slice(1).join('/'));
      var guardada = window.Armazem ? window.Armazem.blobDe(rel, arq) : obter('imgs', rel + '|' + arq).then(function (r) { return r && r.blob; });
      return guardada.then(function (b) { if (!b) throw new Error('imagem local ausente'); return URL.createObjectURL(b); });
    }
    var caminho = v.slice((PREF + 'o').length);                      // /ler/<…> como o notebook entende
    return imagemDoNotebook(caminho).then(function (b) { return URL.createObjectURL(b); });
  }
  /* O nativo grava a imagem num arquivo e o WebView lê de lá: base64 pela ponte + laço byte a byte travava a rolagem a cada página. */
  async function imagemDoNotebook(caminho) {
    var inicio = Date.now(), m = window.__imagens || (window.__imagens = { porArquivo: 0, porPonte: 0, msTotal: 0, msPior: 0 });
    function medir(via) { var d = Date.now() - inicio; m[via]++; m.msTotal += d; if (d > m.msPior) m.msPior = d; }
    var C = capacitor(), S = C && C.Plugins && C.Plugins.SalvarZip, c = cfg();
    if (S && S.baixarParaCache && C.convertFileSrc && c) {
      var arquivo = null;
      try {
        var d = await S.baixarParaCache({ url: c.base + caminho, headers: Object.assign({ Authorization: 'Bearer ' + c.chave }, cabPriv()), id: 'ler:' + caminho });
        arquivo = d.caminho;
        var f = await nativoFetch(C.convertFileSrc('file://' + arquivo));
        if (!f.ok) throw new Error('HTTP ' + f.status);
        var blob = await f.blob(); medir('porArquivo'); return blob;
      } catch (e) { if (!(e && e.code === 'UNIMPLEMENTED')) throw e; }
      finally { if (arquivo) S.apagarCache({ caminho: arquivo }).catch(function () {}); }
    }
    var r = await doNotebook(caminho, 60000); if (!r.ok) throw new Error('HTTP ' + r.status); medir('porPonte'); return r.blob();
  }
  /* Onde a pessoa está: páginas visíveis. `root: document` é o que faz o observador enxergar direito dentro do quadro do app.
     Observa a FIGURA, não a imagem: imagem ainda sem arquivo tem altura 0 e só era percebida com a página já na tela. */
  var naTela = new Set(), atual = 0, sentido = 1, alvo = -1;          // alvo: página em que a leitura está sendo retomada
  var observador = null;
  function viu(itens) {
    itens.forEach(function (it) { if (it.isIntersecting) naTela.add(it.target.__i); else naTela.delete(it.target.__i); });
    if (!naTela.size) return;
    var k = Math.min.apply(null, Array.from(naTela));
    if (k !== atual) { sentido = k > atual ? 1 : -1; atual = k; }
    agendarFila();
  }
  try { observador = new IntersectionObserver(viu, { root: document }); } catch (_) {}   // WebView antigo: sem observador, carrega tudo em ordem
  function indice(img) {
    var f = img.parentNode; if (!f || !f.parentNode) return -1;
    if (f.__i === undefined) { f.__i = Array.prototype.indexOf.call(f.parentNode.children, f); if (observador) observador.observe(f); }
    return f.__i;
  }
  function escolher() {                                               // o pendente mais urgente: visível, depois à frente no sentido da rolagem (atrás conta em dobro)
    var centro = alvo >= 0 ? alvo : atual, melhor = -1, menor = Infinity;
    for (var n = 0; n < pendentes.length; n++) {
      var img = pendentes[n], i = indice(img), d = i < 0 ? 0 : (i - centro) * (alvo >= 0 ? 1 : sentido);
      var visivel = i === alvo || naTela.has(i);
      if (observador && !visivel && !img.__forcar && img.__virtual.indexOf(PREF + 'o') === 0 && (d < -ANTES_NOTEBOOK || d > DEPOIS_NOTEBOOK)) continue;
      var nota = (visivel ? -1 : d >= 0 ? d : -2 * d + 0.5) + (img.className === 'patch' ? 0.1 : 0);   // a limpeza logo depois da página dela
      if (nota < menor) { menor = nota; melhor = n; }
    }
    return melhor;
  }
  var agendada = false;
  function agendarFila() { if (!agendada) { agendada = true; setTimeout(rodarFila, 0); } }   // só depois de montar o capítulo inteiro
  function rodarFila() {
    agendada = false;
    while (ativos < MAX) { var n = escolher(); if (n < 0) return; carregar(pendentes.splice(n, 1)[0]); }
  }
  function carregar(img) {
    var livre = false, prazo = setTimeout(liberar, ESPERA);          // pedido pendurado (ponte/rede) não segura a vaga para sempre
    function liberar() { if (livre) return; livre = true; clearTimeout(prazo); ativos--; agendarFila(); }
    ativos++;
    urlDaImagem(img.__virtual).then(function (u) {
      img.loading = 'eager';                                          // o leitor marca "lazy": com isso o navegador adiava a imagem já pedida
      desc.set.call(img, u);
    }, function () {
      if (!img.__tentou) { img.__tentou = true; pendentes.push(img); }   // tenta de novo sem segurar a vaga (antes, 4 falhas travavam a fila)
      else { img.alt = (img.alt || '') + ' (não carregou)'; img.dataset.erro = '1'; img.__fim(); }
    }).then(liberar, liberar);
  }
  var desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  Object.defineProperty(HTMLImageElement.prototype, 'src', {
    configurable: true, enumerable: true,
    get: function () { return desc.get.call(this); },
    set: function (v) {
      if (typeof v === 'string' && v.indexOf(PREF) === 0) {
        var img = this; img.__virtual = v;
        img.__pronta = new Promise(function (ok) { img.__fim = ok; img.addEventListener('load', ok, { once: true }); img.addEventListener('error', ok, { once: true }); });
        pendentes.push(img); agendarFila();
      } else desc.set.call(this, v);
    },
  });
  window.__carregarImagensAte = function (k) {                      // usado para voltar de onde parou
    var figs = [].slice.call(document.querySelectorAll('#paginas figure'), 0, k + 1); alvo = k;
    /* com as medidas, a altura das páginas anteriores já está reservada: basta a página de destino. Sem elas, todas até o destino. */
    if (figs.every(function (f) { return f.classList.contains('com-medidas'); })) figs = figs.slice(k);
    var imgs = []; figs.forEach(function (f) { imgs.push.apply(imgs, f.querySelectorAll('img')); });
    imgs.forEach(function (i) { i.__forcar = true; indice(i); });
    rodarFila();
    return Promise.all(imgs.map(function (i) { return i.__pronta; }));
  };
  window.__retomou = function (k) { alvo = -1; atual = k; sentido = 1; agendarFila(); };

  /* ---------- links: o leitor monta /leitor?c=…, / e /?obra=…; no app isso são páginas do app ---------- */
  function paraApp(u) {
    if (u.pathname === '/leitor') return 'leitor.html' + u.search;
    return null;
  }
  document.addEventListener('click', function (ev) {
    if (ev.defaultPrevented || ev.button > 0 || ev.metaKey || ev.ctrlKey) return;
    var a = ev.target.closest && ev.target.closest('a[href]'); if (!a) return;
    var u; try { u = new URL(a.getAttribute('href'), location.href); } catch (_) { return; }
    if (u.origin !== location.origin) return;
    var destino = paraApp(u);
    if (destino) { ev.preventDefault(); location.replace(destino); }   // replace: capítulos não empilham no histórico, o voltar do celular volta à obra
  }, true);

  /* ---------- botão voltar do celular: volta (à obra); sem histórico, abre a tela inicial do app ---------- */
  var nativoApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (nativoApp && nativoApp.addListener) nativoApp.addListener('backButton', function () { if (history.length > 1) history.back(); else location.href = 'index.html'; });

  /* ---------- erro legível quando o capítulo não abre ---------- */
  document.addEventListener('DOMContentLoaded', function () {
    var c = document.getElementById('carregando'); if (!c || !window.MutationObserver) return;
    var mo = new MutationObserver(function () {
      if (motivoFalha && c.textContent !== motivoFalha && !document.querySelector('#paginas figure')) { c.textContent = motivoFalha; }
    });
    mo.observe(c, { childList: true, characterData: true, subtree: true });
  });

  /* ---------- volta de onde parou (por capítulo, guardado neste celular) ---------- */
  document.addEventListener('DOMContentLoaded', function () {
    var rel = new URLSearchParams(location.search).get('c') || '', principal = document.getElementById('paginas');
    if (!rel || !principal) return;
    var chave = 'pos:' + rel, restaurado = false;
    function figuras() { return [].slice.call(principal.querySelectorAll('figure')); }
    function atual() {
      var f = figuras(), ref = window.innerHeight * 0.3, k = 0;
      for (var i = 0; i < f.length; i++) { if (f[i].getBoundingClientRect().top <= ref) k = i; else break; }
      return k;
    }
    var gravar = null;
    function gravarJa() { clearTimeout(gravar); gravar = null; if (restaurado) guardar(chave, String(atual())); }
    window.addEventListener('scroll', function () { clearTimeout(gravar); gravar = setTimeout(gravarJa, 300); }, { passive: true });
    window.addEventListener('pagehide', function () { if (gravar) gravarJa(); });
    new MutationObserver(function (_, mo) {
      var f = figuras(); if (!f.length || restaurado) return; mo.disconnect();
      var salvo = parseInt(lembrar(chave), 10);
      if (!(salvo > 0 && salvo < f.length)) { restaurado = true; return; }
      var limite = new Promise(function (ok) { setTimeout(ok, 5000); });
      Promise.race([window.__carregarImagensAte(salvo), limite]).then(function () {
        if (window.ajustarTudo) window.ajustarTudo();
        figuras()[salvo].scrollIntoView({ block: 'start' }); restaurado = true; window.__retomou(salvo);
      });
    }).observe(principal, { childList: true });
  });
})();
