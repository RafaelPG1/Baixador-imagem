/* Baixador Leitor (app Android, Capacitor). Fala com o notebook pelo HTTPS privado do Tailscale, lista as obras que
   estão lá, baixa capítulos para ler offline (guardados no próprio celular) ou salva ZIPs em Download/Baixador/<obra>/.
   Nenhuma chave de API entra aqui: só a chave de pareamento do notebook, guardada neste aparelho. */
(function () {
  'use strict';
  /* O leitor abre num quadro POR CIMA do app (veja abrirLeitor). Se o app for carregado DENTRO desse quadro (link do leitor para a obra/biblioteca),
     esta cópia não roda: avisa a página de fora, que fecha o quadro e vai para a tela certa. */
  if (window.parent !== window && window.name === 'leitor-quadro') {
    try { window.parent.postMessage({ baixador: 'sair-do-leitor', obra: new URLSearchParams(location.search).get('obra') || '' }, location.origin); } catch (_) {}
    return;
  }
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, classe, texto) { var e = document.createElement(tag); if (classe) e.className = classe; if (texto != null) e.textContent = texto; return e; }
  function guardar(k, v) { try { localStorage.setItem(k, v); } catch (_) {} }
  function lembrar(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
  function esquecer(k) { try { localStorage.removeItem(k); } catch (_) {} }
  var tempo = null;
  function aviso(t) { var a = $('toast'); a.textContent = t; a.hidden = false; clearTimeout(tempo); tempo = setTimeout(function () { a.hidden = true; }, 4500); }
  function mensagemErro(e) { return e && e.name === 'QuotaExceededError' ? 'sem espaço no celular (apague capítulos que já leu)' : (e && e.message) || String(e); }
  var nativo = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  function plugin(nome) {
    if (!nativo) return null;
    var C = window.Capacitor;
    if (C.Plugins && C.Plugins[nome]) return C.Plugins[nome];        // sem bundler, a ponte nativa expõe os plugins aqui
    return typeof C.registerPlugin === 'function' ? C.registerPlugin(nome) : null;
  }

  /* ---------------- banco local (obras baixadas) ---------------- */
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
  function concluida(t) { return new Promise(function (ok, err) { t.oncomplete = ok; t.onerror = function () { err(t.error); }; t.onabort = function () { err(t.error || new Error('Operação cancelada.')); }; }); }
  async function todos(loja, faixa) { var d = await bd(); return pedido(d.transaction(loja).objectStore(loja).getAll(faixa)); }
  async function obter(loja, chave) { var d = await bd(); return pedido(d.transaction(loja).objectStore(loja).get(chave)); }
  var faixaCap = function (id) { return IDBKeyRange.bound(id + '|', id + '|￿'); };
  function apagarCapitulo(id) { return window.Armazem.apagarCapitulo(id); }        // registro, imagens no banco e arquivos
  async function limparObrasVazias() {
    var caps = await todos('caps'), obras = await todos('obras'), usadas = {};
    caps.forEach(function (c) { usadas[c.obra] = 1; });
    var d = await bd(), t = d.transaction('obras', 'readwrite'), lj = t.objectStore('obras');   // lê tudo ANTES: await dentro da transação a encerra
    obras.forEach(function (o) { if (!usadas[o.nome]) lj.delete(o.nome); });
    await concluida(t);
  }

  /* ---------------- ZIP do notebook -> armazenamento local ---------------- */
  var TIPOS = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp' };
  var tipoDe = function (nome) { return TIPOS[(nome.split('.').pop() || '').toLowerCase()] || 'application/octet-stream'; };

  /* Lê o ZIP exportado pelo notebook: um item por capítulo ({ registro, pares, obra }). */
  async function lerExportado(arquivo) {
    var z = await LerZip.abrir(arquivo);
    if (!z.tem('baixador-export.json')) throw new Error('não é um arquivo exportado pelo Baixador.');
    var man = JSON.parse(await z.texto('baixador-export.json'));
    if (man.formato !== 1) throw new Error('formato de exportação desconhecido (' + man.formato + '); atualize o app.');
    var capas = {};
    for (var i = 0; i < man.obras.length; i++) {
      var o = man.obras[i];
      capas[o.nome] = o.capa && z.tem(o.capa) ? await z.blob(o.capa, tipoDe(o.capa)) : null;
    }
    var caps = [];
    for (var k = 0; k < man.capitulos.length; k++) {
      var c = man.capitulos[k], nomeObra = man.obras[c.obra].nome;
      var dados = JSON.parse(await z.texto(c.dir + '/capitulo.json'));
      var pares = [];
      for (var j = 0; j < dados.imagens.length; j++) {
        var im = dados.imagens[j];
        if (z.tem(c.dir + '/img/' + im.arq)) pares.push({ chave: c.id + '|' + im.arq, blob: await z.blob(c.dir + '/img/' + im.arq, tipoDe(im.arq)) });
        if (im.patch && z.tem(c.dir + '/limpeza/' + im.patch)) pares.push({ chave: c.id + '|limpeza/' + im.patch, blob: await z.blob(c.dir + '/limpeza/' + im.patch, 'image/png') });   // texto original apagado
      }
      var registro = {
        id: c.id, obra: nomeObra, rotulo: c.rotulo, numero: c.numero, titulo: c.titulo, paginas: dados.imagens.length, traduzido: !!c.traduzido,
        dados: { titulo: dados.titulo, imagens: dados.imagens }, importado: Date.now(),
      };
      caps.push({ registro: registro, pares: pares, obra: nomeObra });
    }
    return { capas: capas, caps: caps };
  }
  async function importarUm(arquivo) {
    var lido = await lerExportado(arquivo), capas = lido.capas, n = 0;
    for (var k = 0; k < lido.caps.length; k++) {
      var registro = lido.caps[k].registro, pares = lido.caps[k].pares, nomeObra = lido.caps[k].obra, c = registro;
      await window.Armazem.travar(async function () {
        var antigo = await obter('caps', c.id), novo = null;
        if (window.Armazem.ativo()) {                       // arquivos conferidos ANTES de trocar o registro; a versão anterior só sai depois
          novo = await window.Armazem.gravar(registro, pares.map(function (p) { return { nome: p.chave.slice(c.id.length + 1), ler: async function () { return p.blob; } }; }));
          Object.assign(registro, novo);
        }
        try {
          var d = await bd(), t = d.transaction(['caps', 'imgs', 'obras'], 'readwrite');
          t.objectStore('imgs').delete(faixaCap(c.id));
          if (!novo) pares.forEach(function (p) { t.objectStore('imgs').put(p); });
          t.objectStore('caps').put(registro);
          var atual = await pedido(t.objectStore('obras').get(nomeObra));
          t.objectStore('obras').put({ nome: nomeObra, capa: capas[nomeObra] || (atual && atual.capa) || null });
          await concluida(t);
        } catch (e) { if (novo) await window.Armazem.descartar(novo.pasta); throw e; }
        if (antigo) await window.Armazem.descartar(antigo.pasta);
      });
      n++;
    }
    return n;
  }
  async function importarArquivos(arquivos) {
    var feitos = 0, falhas = [];
    for (var a = 0; a < arquivos.length; a++) {
      try { feitos += await importarUm(arquivos[a]); } catch (e) { falhas.push(arquivos[a].name + ': ' + mensagemErro(e)); }
    }
    aviso(falhas.length ? 'Importação com problema — ' + falhas[0] : feitos + ' capítulo(s) importado(s).');
    rotear();
  }

  /* ---------------- conexão com o notebook ---------------- */
  var CHAVE_CFG = 'baixador-conexao';
  function cfg() {
    try { var c = JSON.parse(lembrar(CHAVE_CFG) || 'null'); return c && c.base && c.chave ? c : null; } catch (_) { return null; }
  }
  function nomeHost(base) { return String(base).replace(/^https?:\/\//, ''); }
  /* A conexão fica em dois lugares: localStorage e SharedPreferences nativo (o WebView pode perder o localStorage). Uma cópia refaz a outra. */
  function nativoRede() { return semNativo ? null : plugin('SalvarZip'); }
  var semNativo = false;                                        // plugin antigo (APK sem os métodos novos): cai no fetch do WebView
  function guardarCfg(c) {
    var j = JSON.stringify(c); guardar(CHAVE_CFG, j);
    var S = nativoRede(); if (S) S.guardarConfig({ valor: j }).catch(function () {});
  }
  function esquecerCfg() { esquecer(CHAVE_CFG); var S = nativoRede(); if (S) S.apagarConfig().catch(function () {}); }
  async function restaurarCfg() {
    var S = nativoRede(); if (!S) return;
    try {
      var r = await S.lerConfig(), nativa = r && r.valor;
      if (!cfg() && nativa) guardar(CHAVE_CFG, nativa);          // o WebView perdeu: volta do nativo, sem parear de novo
      else if (cfg() && !nativa) S.guardarConfig({ valor: lembrar(CHAVE_CFG) }).catch(function () {});
    } catch (_) { semNativo = true; }
  }
  function setEstado(ok, texto) { var e = $('estado'); e.className = 'estado ' + (ok ? 'ok' : 'ruim'); e.textContent = texto; if (ok || texto === 'sem conexão') presenca(ok); else presenca(true); }

  /* Notebook fora do ar: a aba dele, o indicador e a barra do lote somem (CSS .sem-notebook) e quem estava nela vai para as Baixadas. Sem mensagem.
     Chave recusada ou erro do notebook NÃO são queda: continuam aparecendo, porque pedem uma ação sua. */
  var semNotebook = false;
  function naAbaNotebook() { return /^(#\/?|#\/online\/.*)?$/.test(location.hash); }
  function presenca(ha) {
    if (semNotebook === !ha) return;
    semNotebook = !ha; document.documentElement.classList.toggle('sem-notebook', semNotebook);
    if (semNotebook && cfg() && naAbaNotebook()) location.replace('#/baixadas');
  }
  /* Pergunta leve a cada 5 s com o app à vista: é o que percebe a queda (e a volta) sem você tocar em nada. Uma pergunta por vez. */
  var sondando = false;
  async function sondar() {
    var e = $('estado');                                      // chave recusada: insistir só faria o notebook bloquear o celular (429)
    if (sondando || document.hidden || !cfg() || (e && /recusad/.test(e.textContent))) return;
    sondando = true;
    try { await fetchAuth('/api/app/ping', { tentativas: 1, limite: 8000 }); } catch (_) {} finally { sondando = false; }
  }
  setInterval(sondar, 5000);
  window.addEventListener('offline', function () { if (cfg()) setEstado(false, 'sem conexão'); });
  window.addEventListener('online', sondar);
  document.addEventListener('visibilitychange', sondar);

  /* Aceita o endereço completo do QR (https://nome.ts.net/?k=CHAVE) ou "nome.ts.net CHAVE". */
  function lerPareamento(texto) {
    texto = (texto || '').trim(); var base, chave;
    if (!texto) throw new Error('Escaneie o QR ou cole o código que aparece no notebook.');
    if (/^https?:\/\//i.test(texto)) {
      var u; try { u = new URL(texto); } catch (_) { throw new Error('Código inválido.'); }
      if (u.protocol !== 'https:') throw new Error('O endereço precisa ser HTTPS (o do Tailscale, terminado em .ts.net).');
      base = u.origin; chave = u.searchParams.get('k');
    } else {
      var p = texto.split(/[\s|;,]+/);
      if (p.length < 2) throw new Error('Código inválido: falta a chave.');
      base = 'https://' + p[0].replace(/\/.*$/, ''); chave = p[1];
    }
    if (!chave) throw new Error('O código não tem a chave (parte “?k=…”).');
    return { base: base, chave: chave };
  }

  /* Diagnóstico por etapa: sem chave (um 401 já prova que o notebook foi alcançado) e com a chave. Mostra o código real da falha. A chave nunca é mostrada. */
  async function diagnosticar(c) {
    var linhas = [], via = nativoRede() ? 'nativo' : 'WebView';
    async function etapa(nome, comChave) {
      var t0 = Date.now();
      try {
        var x = await umaTentativa(comChave ? c : { base: c.base, chave: '-' }, '/api/app/ping', { limite: 10000 });
        linhas.push(nome + ': HTTP ' + x.status + ' (' + (Date.now() - t0) + ' ms)');
      } catch (e) { linhas.push(nome + ': ' + (e.codigo || 'erro') + ' — ' + e.message); }
    }
    await etapa('1 alcança o notebook', false);
    await etapa('2 chave aceita', true);
    return 'Via ' + via + '\n' + linhas.join('\n');
  }

  /* ---- rede: HTTP nativo quando há (sem CORS/regras de rede local do WebView) e fetch como reserva ---- */
  var ESPERA = function (ms, sinal) { return new Promise(function (ok, err) { var t = setTimeout(ok, ms); if (sinal) sinal.addEventListener('abort', function () { clearTimeout(t); var e = new Error('Cancelado.'); e.name = 'AbortError'; err(e); }); }); };
  function falha(codigo, base, detalhe) {
    var host = nomeHost(base), m;
    if (codigo === 'DNS') m = 'O celular não achou “' + host + '”. O Tailscale está ligado no celular? Confira também se o nome .ts.net salvo no notebook é este.';
    else if (codigo === 'TIMEOUT') m = 'O notebook não respondeu a tempo. Ele pode estar desligado, dormindo ou sem internet; com o Tailscale ligado nos dois, tente de novo.';
    else if (codigo === 'RECUSADA') m = 'A conexão com o notebook foi recusada. No notebook, ligue “Leitura pelo celular” e rode o comando “tailscale serve” mostrado lá.';
    else if (codigo === 'SEM_ROTA') m = 'Sem caminho até o notebook. Ligue o Tailscale no celular e no notebook.';
    else if (codigo === 'SSL') m = 'O certificado HTTPS do Tailscale não foi aceito. No painel do Tailscale, ative “HTTPS Certificates” e rode “tailscale serve” de novo no notebook.';
    else if (codigo === 'BAD_GATEWAY') m = 'O Tailscale respondeu, mas o programa do notebook não. Confira se “Leitura pelo celular” está ligada e se a porta do “tailscale serve” é a mostrada lá.';
    else if (codigo === 'FETCH') m = 'O WebView bloqueou a chamada ao notebook (' + (detalhe || 'Failed to fetch') + '). Atualize o app; se continuar, confira o Tailscale nos dois aparelhos.';
    else m = 'Falha de rede ao falar com o notebook' + (detalhe ? ' (' + detalhe + ')' : '') + '.';
    var e = new Error(m); e.codigo = codigo; return e;
  }
  function erroNativo(e, base) {                                // erro do plugin (e.code) -> mensagem específica
    var k = e && e.code;
    if (/^HTTP_40[13]$/.test(k)) return Object.assign(new Error('Chave ou endereço recusado pelo notebook. Use “Parear de novo”.'), { codigo: 'CHAVE' });
    if (/^HTTP_5/.test(k)) return falha('BAD_GATEWAY', base);
    if (k === 'INCOMPLETO') return Object.assign(new Error('Download incompleto; tente de novo.'), { codigo: k });
    return k ? falha(k, base, e.message) : e;
  }
  var TRANSITORIOS = { TIMEOUT: 1, REDE: 1, RECUSADA: 1, BAD_GATEWAY: 1, FETCH: 1 };
  async function umaTentativa(c, caminho, o) {
    var S = o.metodo === 'POST' ? null : nativoRede(), cab = { Authorization: 'Bearer ' + c.chave };
    var tp = tokenPriv(); if (tp) cab['X-Privado'] = tp;                            // área privada aberta neste aparelho   // o HTTP nativo só faz GET: o POST da sincronia vai por fetch
    if (o.metodo === 'POST') cab['Content-Type'] = 'application/json';
    if (S) {
      try {
        var r = await S.requisitar({ url: c.base + caminho, headers: cab, limite: o.limite, binario: !!o.binario });
        return { status: r.status, corpo: r.corpo, tipo: r.tipo, binario: !!o.binario };
      } catch (e) {
        if (e && e.code === 'UNIMPLEMENTED') semNativo = true;
        else throw falha(e && e.code, c.base, e && e.message);
      }
    }
    var ctl = new AbortController(), estourou = false, fim = o.limite > 0 ? setTimeout(function () { estourou = true; ctl.abort(); }, o.limite) : null;
    if (o.signal) o.signal.addEventListener('abort', function () { ctl.abort(); });
    try {
      var f = await fetch(c.base + caminho, { method: o.metodo || 'GET', body: o.metodo === 'POST' ? o.corpo : undefined, headers: cab, signal: ctl.signal, cache: 'no-store' });
      return { status: f.status, resposta: f, binario: !!o.binario };
    } catch (e) { throw falha(estourou ? 'TIMEOUT' : 'FETCH', c.base, e && e.message); }
    finally { if (fim) clearTimeout(fim); }
  }
  function enxergar(x) {
    return {
      status: x.status, ok: x.status >= 200 && x.status < 300,
      json: function () { return x.resposta ? x.resposta.json() : Promise.resolve(JSON.parse(x.corpo || 'null')); },
      blob: function () {
        if (x.resposta) return x.resposta.blob();
        var bin = atob(x.corpo || ''), v = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) v[i] = bin.charCodeAt(i);
        return Promise.resolve(new Blob([v], { type: x.tipo || 'application/octet-stream' }));
      },
      bruto: x.resposta,
    };
  }

  /* Até 3 tentativas (1 s, 2 s) só para falha transitória; erro de chave/endereço (401/403/429) não repete. Nunca é infinito. */
  async function fetchAuth(caminho, opcoes) {
    opcoes = opcoes || {};
    var c = opcoes.cfg || cfg(); if (!c) throw new Error('Conecte ao notebook primeiro.');
    var limite = opcoes.limite == null ? 20000 : opcoes.limite, tentativas = opcoes.tentativas || 3, x, erro;
    for (var n = 0; n < tentativas; n++) {
      if (opcoes.signal && opcoes.signal.aborted) { var ab = new Error('Cancelado.'); ab.name = 'AbortError'; throw ab; }
      try {
        x = await umaTentativa(c, caminho, { limite: limite, signal: opcoes.signal, binario: opcoes.binario, metodo: opcoes.metodo, corpo: opcoes.corpo });
        if (x.status === 502 || x.status === 503 || x.status === 504) throw falha('BAD_GATEWAY', c.base);
        erro = null; break;
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        erro = e;
        if (!TRANSITORIOS[e.codigo] || n === tentativas - 1) break;
        await ESPERA(1000 * Math.pow(2, n), opcoes.signal);
      }
    }
    if (erro) {
      if (opcoes.signal && opcoes.signal.aborted) { var ca = new Error('Cancelado.'); ca.name = 'AbortError'; throw ca; }   // cancelar não é queda
      setEstado(false, 'sem conexão'); throw erro;
    }
    var r = enxergar(x);
    if (r.status === 401) { setEstado(false, 'chave recusada'); throw Object.assign(new Error('Chave recusada: o notebook gerou outra chave. No notebook, abra “Leitura pelo celular”, copie o QR atual e use “Parear de novo”.'), { codigo: 'CHAVE' }); }
    if (r.status === 403) { setEstado(false, 'recusado'); throw Object.assign(new Error('O notebook recusou o endereço. Confira se o nome .ts.net foi salvo na aba Leitura pelo celular e se o comando “tailscale serve” foi executado.'), { codigo: 'HOST' }); }
    if (r.status === 429) throw Object.assign(new Error('Muitas tentativas erradas. Aguarde um minuto.'), { codigo: 'BLOQUEIO' });
    if (!r.ok && !opcoes.tudo) { setEstado(false, 'erro ' + r.status); throw new Error('O notebook respondeu erro ' + r.status + '.'); }   // `tudo`: quem chama trata 4xx/5xx (corpo JSON com o motivo)
    setEstado(true, 'notebook conectado');
    return r;
  }

  /* Baixa para um lugar temporário e devolve { ler, soltar }: no app é um arquivo em cache, que só vira Blob na hora de importar. */
  async function baixarArquivo(caminho, aoProgredir, signal) {
    var S = nativoRede(), c = cfg();
    if (S && c && S.baixarParaCache) {                           // nativo: grava em arquivo e o WebView lê de lá (nada inteiro na memória do JS)
      seguirProgresso(caminho, aoProgredir); garantirOuvinte(S); var caminhoArq = null;
      try {
        if (signal && signal.aborted) { var ab0 = new Error('Cancelado.'); ab0.name = 'AbortError'; throw ab0; }
        var nat = S.baixarParaCache({ url: c.base + caminho, headers: Object.assign({ Authorization: 'Bearer ' + c.chave }, cabPriv()), id: caminho }), aoCancelar = null;
        var parar = new Promise(function (_, rej) {                // cancelar interrompe o download nativo na hora (antes só esperava o capítulo acabar)
          if (!signal) return;
          aoCancelar = function () { Promise.resolve(S.cancelar && S.cancelar({ id: caminho })).catch(function () {}); var ab = new Error('Cancelado.'); ab.name = 'AbortError'; rej(ab); };
          signal.addEventListener('abort', aoCancelar, { once: true });
        });
        nat.then(function (r) { if (signal && signal.aborted && r && r.caminho) S.apagarCache({ caminho: r.caminho }).catch(function () {}); }, function () {});   // terminou depois do cancelamento: não deixa arquivo no cache
        var dl; try { dl = await Promise.race([nat, parar]); } finally { if (signal && aoCancelar) signal.removeEventListener('abort', aoCancelar); }
        caminhoArq = dl.caminho;
        setEstado(true, 'notebook conectado');
        var guardado = caminhoArq; caminhoArq = null;                // a partir daqui quem apaga é o soltar()
        return {
          ler: async function () {
            var rr = await fetch(window.Capacitor.convertFileSrc('file://' + guardado));
            if (!rr.ok) throw new Error('Não consegui ler o download guardado.');
            return rr.blob();
          },
          soltar: function () { S.apagarCache({ caminho: guardado }).catch(function () {}); },
        };
      } catch (e) {
        if ((signal && signal.aborted) || (e && (e.name === 'AbortError' || e.code === 'CANCELADO'))) { var ab = new Error('Cancelado.'); ab.name = 'AbortError'; throw ab; }
        if (e && e.code === 'UNIMPLEMENTED') semNativo = true;
        else {
          var http = /^HTTP_(\d+)$/.exec(e && e.code || '');     // o notebook respondeu (500, 404…): não é queda
          setEstado(false, !http || /^50[234]$/.test(http[1]) ? 'sem conexão' : 'erro ' + http[1]); throw erroNativo(e, c.base);
        }
      } finally { soltarProgresso(caminho, aoProgredir); if (caminhoArq) S.apagarCache({ caminho: caminhoArq }).catch(function () {}); }
    }
    var blob = await baixarNaMemoria(caminho, aoProgredir, signal);
    return { ler: async function () { return blob; }, soltar: function () {} };
  }

  async function baixarNaMemoria(caminho, aoProgredir, signal) {
    var r0 = await fetchAuth(caminho, { limite: 0, signal: signal, tentativas: 1 }), r = r0.bruto;
    if (!r) return r0.blob();
    var total = parseInt(r.headers.get('Content-Length') || '0', 10);
    if (!r.body || !r.body.getReader) return r.blob();
    var leitor = r.body.getReader(), partes = [], recebido = 0;
    for (;;) {
      var passo = await leitor.read();
      if (passo.done) break;
      partes.push(passo.value); recebido += passo.value.length;
      if (aoProgredir) aoProgredir(recebido, total);
    }
    if (total && recebido !== total) throw new Error('Download incompleto; tente de novo.');
    return new Blob(partes, { type: 'application/zip' });
  }

  async function baixarBlob(caminho, aoProgredir, signal) {
    var h = await baixarArquivo(caminho, aoProgredir, signal);
    try { return await h.ler(); } finally { h.soltar(); }
  }

  var scannerProntoTentado = false;
  async function escanearQR() {
    var BS = plugin('BarcodeScanner');
    if (!BS) throw new Error('O leitor de QR só funciona no app instalado. Cole o código.');
    var r;
    try { r = await BS.scan({ formats: ['QR_CODE'] }); }
    catch (e) {
      var msg = (e && e.message) || '';
      if (/cancel/i.test(msg)) return '';
      if (/not available|module/i.test(msg) && !scannerProntoTentado) {
        scannerProntoTentado = true; aviso('Preparando o leitor de QR do Google (só na primeira vez)…');
        await new Promise(function (ok, err) {
          var fim = setTimeout(function () { err(new Error('O leitor de QR não terminou de instalar. Tente de novo ou cole o código.')); }, 120000);
          BS.addListener('googleBarcodeScannerModuleInstallProgress', function (ev) {
            if (ev.state === 4) { clearTimeout(fim); ok(); } else if (ev.state === 3 || ev.state === 5) { clearTimeout(fim); err(new Error('Não consegui instalar o leitor de QR. Cole o código.')); }
          }).then(function () { return BS.installGoogleBarcodeScannerModule(); }).catch(function (x) { clearTimeout(fim); err(x); });
        });
        r = await BS.scan({ formats: ['QR_CODE'] });
      } else throw e;
    }
    var b = r && r.barcodes && r.barcodes[0];
    return (b && (b.rawValue || b.displayValue)) || '';
  }

  /* ---------------- util de telas ---------------- */
  var urls = [];
  function soltarUrls() { urls.forEach(function (u) { URL.revokeObjectURL(u); }); urls = []; }
  function url(blob) { var u = URL.createObjectURL(blob); urls.push(u); return u; }
  var num = function (c) { var v = parseFloat(c.numero); return isNaN(v) ? null : v; };
  function ordenar(caps) {
    return caps.slice().sort(function (a, b) {
      var x = num(a), y = num(b);
      if (x !== null && y !== null && x !== y) return x - y;
      return String(a.rotulo).localeCompare(String(b.rotulo), 'pt', { numeric: true });
    });
  }
  function vazio(titulo, texto) { var v = el('div', 'vazio'), ic = el('span', 'vazio-ic'); ic.innerHTML = svgIc('livro'); v.append(ic, el('strong', '', titulo), el('span', '', texto)); return v; }
  function sair() { soltarUrls(); document.body.classList.remove('conectar'); if (desligarPuxar) desligarPuxar(); atualizadorAtual = null; }
  function marcarAba(nome) {
    document.querySelectorAll('#abas a').forEach(function (a) { if (a.dataset.aba === nome) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  }
  var rotaAtual = 0;
  var vivo = function (eu) { return eu === rotaAtual; };
  var enc = encodeURIComponent;

  /* ---------------- ajudantes de tela ---------------- */
  function corObra(nome) { var h = 0; for (var i = 0; i < nome.length; i++) h = (h * 31 + nome.charCodeAt(i)) >>> 0; return 'var(--l' + (h % 6) + ')'; }
  var TRACOS = {
    baixar: '<path d="M12 3v12M7 11l5 5 5-5M4 20h16"/>',
    ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    lixo: '<path d="M5 7h14M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    voltar: '<path d="M15 6l-6 6 6 6"/>',
    livro: '<path d="M4 5.5C6.5 4.5 9.5 4.5 12 6c2.5-1.5 5.5-1.5 8-.5V19c-2.5-1-5.5-1-8 .5-2.5-1.5-5.5-1.5-8-.5z"/><path d="M12 6v13.5"/>',
    cadeado: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    aberto: '<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 7.5-1.6"/>',
    selecionar: '<rect x="4" y="4" width="16" height="16" rx="4.5"/><path d="M8.5 12.2l2.4 2.4 4.6-5"/>',
    buscar: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
    traduzir: '<path d="M3 5h11M8.5 3v2M5 5c1 4 4 7 8 8M12 5c-1 4-4 7-8 8"/><path d="M13 21l4-10 4 10M14.5 17.5h5"/>',
    chevron: '<path d="M9 6l6 6-6 6"/>',
    pasta: '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H10l2 2.5h6.5A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/>',
    dados: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
    imagem: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4 3.5"/>',
    atualizar: '<path d="M20 12a8 8 0 1 1-2.7-6M20 4v5h-5"/>',
    wifi: '<path d="M4 9.5a12 12 0 0 1 16 0M7 13a7.5 7.5 0 0 1 10 0M10 16.5a3 3 0 0 1 4 0"/><circle cx="12" cy="19.6" r=".6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    adicionar: '<path d="M12 5v14M5 12h14"/>',
    arquivo: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
    fechar: '<path d="M6 6l12 12M18 6L6 18"/>',
  };
  function svgIc(nome) { return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + (TRACOS[nome] || '') + '</svg>'; }
  function icone(nome) { var s = el('span'); s.style.display = 'inline-flex'; s.innerHTML = svgIc(nome); return s.firstChild; }
  function bolha(nome) { var b = el('span', 'ic-bolha'); b.innerHTML = svgIc(nome); return b; }
  function rot(b, nome, texto) { b.replaceChildren(); if (nome) b.append(icone(nome)); b.append(document.createTextNode(texto)); }   // botão com ícone + texto (o nome acessível continua sendo o texto)
  function cabTela(titulo, sub) { var d = el('div', 'cab-tela'); d.append(el('h1', '', titulo)); if (sub) d.append(el('p', 'nota', sub)); return d; }
  function stat(n, rotulo) { var s = el('span', 'stat'); s.append(el('b', '', String(n)), el('span', '', rotulo)); return s; }
  function tile(ic, texto, fn) { var b = el('button', 'tile'); b.type = 'button'; b.append(bolha(ic), document.createTextNode(texto)); b.addEventListener('click', fn); return b; }
  function blocoTit(ic, texto) { var h = el('h2'); h.append(bolha(ic), document.createTextNode(texto)); return h; }
  function pct(a, b) { return b > 0 ? Math.max(0, Math.min(100, Math.round(a / b * 100))) : 0; }
  /* cartão de obra (grade do Notebook e das Baixadas): capa com o nome por cima, estatística embaixo e barra de progresso da tradução. */
  function cartaoObra(href, nome, blob, sub, proporcao, badge) {
    var a = el('a', 'capa'); a.href = href; a.style.setProperty('--cor', corObra(nome));
    var q = el('div', 'capa-quadro'), img = capaObra(nome, blob); var nm = el('span', 'capa-nome'); nm.append(el('span', 'capa-nome-t', nome)); q.append(img, nm);
    if (badge) { var b = el('span', 'capa-badge'); b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'; b.append(document.createTextNode(badge)); q.append(b); }
    var m = el('div', 'capa-meta'); m.append(el('span', 'capa-sub', sub)); a.append(q, m);
    return { a: a, img: img };
  }
  function esqueletoGrade() {
    var d = el('div'); d.setAttribute('aria-busy', 'true'); d.append(el('p', 'nota', 'Conectando ao notebook…'));
    var g = el('div', 'capas'); g.style.marginTop = '14px';
    for (var i = 0; i < 6; i++) { var a = el('div', 'capa sk'), m = el('div', 'capa-meta'); m.append(el('i'), el('i')); a.append(el('div', 'capa-img'), m); g.append(a); }
    d.append(g); return d;
  }
  /* Lido: 'lido:<id>' (fim do capítulo, 90% ou a regra de sequência; o histórico sincroniza); também vale ter parado na última página. */
  function lidoLocal(id, paginas) {
    if (lembrar('lido:' + id) === '1') return true;
    var p = lembrar('pos:' + id); if (!(p !== null && p !== '' && paginas > 0 && Number(p) >= paginas - 1)) return false;
    var h = H.ler(), m = h.lidos[id];                          // "não lido" marcado depois da última leitura vence a última página
    return !(m && !m.v && !((h.posicoes[id] || {}).t > m.t));
  }
  /* Registra como lidos os capítulos que as regras de Lote.lidosAuto reconhecem (vale para "Excluir lidos" e sobrevive a apagar a cópia). */
  function reconhecerLidos() {                       // um argumento por obra
    var h = H.payload(); Array.prototype.forEach.call(arguments, function (caps) { window.Lote.lidosAuto(caps, h).forEach(function (id) { H.marcarLido(id, true); }); });
  }
  function doNotebook(capitulos) { return capitulos.map(function (c) { return { id: c.rel, numero: c.numero }; }); }
  /* Download em massa (todas as traduções / baixar traduzidos da obra) não traz de volta o que você já leu. Capítulo avulso e seleção na lista continuam baixando qualquer um. */
  function jaLido(c) { return lidoLocal(c.rel, c.imagens); }
  function planoSemLidos(caps, locais, modo) { var p = TR.plano(caps, locais, modo); p.lidos = p.baixar.filter(jaLido); p.baixar = p.baixar.filter(function (c) { return !jaLido(c); }); return p; }
  function chip(texto, tipo) { return el('span', 'chip' + (tipo ? ' ' + tipo : ''), texto); }
  function capaObra(nome, blob) {
    var d = el('div', 'capa-img'); d.style.setProperty('--cor', corObra(nome));
    if (blob) { var i = el('img'); i.alt = ''; i.src = url(blob); d.append(i); } else d.append(el('span', 'capa-inicial', (nome.trim()[0] || '?').toUpperCase()));
    return d;
  }
  function voltarPara(href, texto) { var a = el('a', 'voltar'); a.href = href; a.append(icone('voltar'), document.createTextNode(texto)); return a; }
  function segmentos(opcoes, atual, aoMudar) {                  // controle de filtro: [{id, texto}]
    var d = el('div', 'seg'); d.setAttribute('role', 'group');
    opcoes.forEach(function (o) {
      var b = el('button', '', o.texto); b.type = 'button'; b.setAttribute('aria-pressed', o.id === atual ? 'true' : 'false');
      b.addEventListener('click', function () { d.querySelectorAll('button').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); }); b.setAttribute('aria-pressed', 'true'); aoMudar(o.id); });
      d.append(b);
    });
    return d;
  }
  async function gravarMarca(id, completa) {                    // a cópia local guarda se foi baixada com a tradução concluída (evita baixar de novo à toa)
    var c = await obter('caps', id); if (!c) return;
    c.traducaoCompleta = !!completa; var d = await bd(), t = d.transaction('caps', 'readwrite'); t.objectStore('caps').put(c); await concluida(t);
  }
  var TR = window.Traduzidos;
  function pl(n, um, varios) { return n + ' ' + (n === 1 ? um : varios); }

  /* ---------------- tela: conectar ---------------- */
  function telaConectar() {
    var tela = $('tela'); document.body.classList.add('conectar'); marcarAba(''); tela.replaceChildren();
    var bv = el('div', 'boas-vindas'), lg = el('span', 'logo'); lg.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v10M7.5 10l4.5 4.5 4.5-4.5M5 19h14"/></svg>';
    var ps = el('ol', 'passos');
    ['No notebook, abra a aba “Leitura pelo celular” do programa: lá aparece o QR do app.', 'Escaneie o QR aqui embaixo (ou cole o código).', 'O Tailscale precisa estar ligado nos dois aparelhos.'].forEach(function (t) { ps.append(el('li', '', t)); });
    bv.append(lg, el('h1', '', 'Conectar ao notebook'), el('p', '', 'Leia no celular as obras que o notebook baixou e traduziu.'), ps);
    tela.append(bv);
    var acoes = el('div', 'acoes-col');
    var scan = el('button', 'btn principal grande', 'Escanear QR do notebook'); scan.type = 'button';
    var campo = el('textarea', 'campo-texto'); campo.placeholder = 'Ou cole aqui o código (https://….ts.net/?k=…)'; campo.rows = 3; campo.spellcheck = false; campo.autocapitalize = 'off'; campo.setAttribute('aria-label', 'Código de pareamento');
    var ir = el('button', 'btn grande', 'Conectar com o código'); ir.type = 'button';
    var msg = el('p', 'msg'); msg.setAttribute('role', 'alert');
    async function conectarCom(texto) {
      msg.className = 'msg'; msg.textContent = 'Testando conexão…'; scan.disabled = ir.disabled = true;
      try {
        var c = lerPareamento(texto);
        var t0 = Date.now(), r = await fetchAuth('/api/app/ping', { cfg: c, limite: 15000, tentativas: 2 }), j = await r.json();
        guardarCfg(c); cacheOnline = null; try { sessionStorage.removeItem('baixador-online'); } catch (_) {}
        aviso('Conectado ao notebook (' + (Date.now() - t0) + ' ms).'); location.hash = '#/';
      } catch (e) {
        msg.className = 'msg'; msg.textContent = mensagemErro(e);
        try { var c2 = lerPareamento(texto); msg.textContent += '\n\nDiagnóstico…'; var d = await diagnosticar(c2); msg.style.whiteSpace = 'pre-wrap'; msg.textContent = mensagemErro(e) + '\n\nDiagnóstico:\n' + d; } catch (_) { }
      } finally { scan.disabled = ir.disabled = false; }
    }
    scan.addEventListener('click', async function () {
      msg.textContent = '';
      try { var v = await escanearQR(); if (v) await conectarCom(v); } catch (e) { msg.textContent = mensagemErro(e); }
    });
    ir.addEventListener('click', function () { conectarCom(campo.value); });
    acoes.append(scan, campo, ir, msg);
    tela.append(acoes);
    if (cfg()) { var v = el('a', 'btn', 'Cancelar'); v.href = '#/ajustes'; tela.append(v); }
    else { var b = el('a', 'btn', 'Ver obras já baixadas'); b.href = '#/baixadas'; tela.append(b); }
  }

  /* ---------------- tela: obras no notebook (online) ---------------- */
  /* ---- área privada: funciona também SEM internet. A senha é a do .env do notebook; na 1ª vez que é aceita pelo notebook, o celular guarda só um
     hash dela (PBKDF2) para conferir offline. Quais obras são privadas é decidido aqui no celular (marcar/desmarcar funciona offline) e também
     herda as que o notebook marcou. Com internet a área ainda ganha um token (cabeçalho X-Privado) que libera as obras privadas do notebook.
     Limite: é ocultação, não criptografia; os dados continuam no armazenamento do app. */
  var PRIV_MIN = 30, errosSenha = 0, bloqueioAte = 0;
  function tokenPriv() { var t = lembrar('privado-token') || ''; return t && Date.now() < Number(lembrar('privado-ate') || 0) ? t : ''; }
  function cabPriv() { var t = tokenPriv(); return t ? { 'X-Privado': t } : {}; }
  function areaAberta() { return !!tokenPriv() || Date.now() < Number(lembrar('privado-local-ate') || 0); }
  function lerLista(chave) { try { return JSON.parse(lembrar(chave) || '[]'); } catch (_) { return []; } }
  function nomesPrivados() { return lerLista('privado-nomes'); }
  function ePrivada(nome) { return nomesPrivados().indexOf(nome) >= 0; }
  function oculta(nome) { return ePrivada(nome) && !areaAberta(); }
  function limparPrivado() { guardar('privado-token', ''); guardar('privado-ate', '0'); guardar('privado-local-ate', '0'); cacheOnline = null; limparCapas(); try { sessionStorage.removeItem('baixador-online'); } catch (_) {} }
  function b64(buf) { var s = ''; new Uint8Array(buf).forEach(function (x) { s += String.fromCharCode(x); }); return btoa(s); }
  async function hashSenha(senha, sal) {
    var C = window.crypto && window.crypto.subtle; if (!C) return null;
    var chave = await C.importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveBits']);
    return b64(await C.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: sal, iterations: 150000 }, chave, 256));
  }
  async function guardarSenhaLocal(senha) {
    var sal = crypto.getRandomValues(new Uint8Array(16)), h = await hashSenha(senha, sal);
    if (h) guardar('privado-hash', JSON.stringify({ s: b64(sal), h: h }));
  }
  /* true/false; null = este celular ainda não guardou a senha (precisa abrir uma vez com internet) */
  async function conferirSenhaLocal(senha) {
    var g; try { g = JSON.parse(lembrar('privado-hash') || 'null'); } catch (_) { g = null; } if (!g) return null;
    var sal = Uint8Array.from(atob(g.s), function (c) { return c.charCodeAt(0); }), h = await hashSenha(senha, sal); return h === g.h;
  }
  function abriuAgora() { guardar('privado-local-ate', String(Date.now() + PRIV_MIN * 60000)); cacheOnline = null; try { sessionStorage.removeItem('baixador-online'); } catch (_) {} }
  /* Pede a senha numa janela que reabre com o motivo, até acertar ou cancelar. Tenta o notebook; sem rede, confere o hash guardado. */
  async function abrirArea() {
    var erro = '';
    for (;;) {
      if (Date.now() < bloqueioAte) { await Dialogo.avisar('Muitas tentativas. Aguarde um minuto.', { titulo: 'Área privada' }); return false; }
      var senha = await Dialogo.perguntar(erro || 'Digite a senha da área privada (a do .env do notebook).', { titulo: 'Abrir área privada', rotulo: 'Senha', senha: true, ok: 'Abrir' });
      if (senha == null) return false;
      var certa = false;
      try {
        var r = await fetchAuth('/api/app/privado/abrir', { metodo: 'POST', corpo: JSON.stringify({ senha: senha }), tentativas: 1 }), j = await r.json();
        if (j.token) { guardar('privado-token', j.token); guardar('privado-ate', String(Date.now() + j.restante * 1000)); await guardarSenhaLocal(senha); certa = true; } else erro = j.erro || 'Senha incorreta.';
      } catch (_) {                                                // notebook inalcançável: confere offline
        var l = await conferirSenhaLocal(senha);
        if (l === null) { await Dialogo.avisar('Sem conexão com o notebook e este celular ainda não guardou a senha. Abra a área privada uma vez com internet.', { titulo: 'Sem internet' }); return false; }
        if (l) certa = true; else erro = 'Senha incorreta.';
      }
      if (certa) { errosSenha = 0; abriuAgora(); return true; }
      if (++errosSenha >= 5) { bloqueioAte = Date.now() + 60000; errosSenha = 0; }
    }
  }
  /* Marca/desmarca a obra como privada neste celular. Esconder exige senha já guardada (ou a área aberta); mostrar exige a área aberta. */
  async function alternarPrivada(nome) {
    var priv = ePrivada(nome);
    if ((priv || !lembrar('privado-hash')) && !areaAberta() && !(await abrirArea())) return false;
    if (!priv && !(await Dialogo.confirmar('Ela some das listas deste celular (online e baixadas) até você abrir a área privada, com ou sem internet.', { titulo: 'Tornar “' + nome + '” privada?', ok: 'Tornar privada' }))) return false;
    var lista = nomesPrivados().filter(function (n) { return n !== nome; }); if (!priv) lista.push(nome);
    guardar('privado-nomes', JSON.stringify(lista)); cacheOnline = null; try { sessionStorage.removeItem('baixador-online'); } catch (_) {}
    return true;
  }
  function btnPrivada(nome, depois) {
    var b = el('button', 'btn'); b.type = 'button'; rot(b, ePrivada(nome) ? 'aberto' : 'cadeado', ePrivada(nome) ? 'Tornar pública' : 'Tornar privada');
    b.addEventListener('click', async function () {
      try { var estava = ePrivada(nome); if (await alternarPrivada(nome)) { aviso(estava ? 'Obra pública.' : 'Obra privada.'); depois(!estava); } } catch (e) { Dialogo.avisar(mensagemErro(e), { titulo: 'Área privada' }); }
    });
    return b;
  }
  var cacheOnline = null, cacheOnlineT = 0, carregandoOnline = null;
  var FRESCO_MS = 45000;                                   // até 45 s depois da última carga a lista é considerada atual: não pergunta de novo ao notebook
  async function carregarOnline() {
    if (carregandoOnline) return carregandoOnline;         // nunca duas cargas ao mesmo tempo
    carregandoOnline = (async function () {
      try {
        var r = await fetchAuth('/api/biblioteca'); cacheOnline = await r.json();
        if (tokenPriv()) {                                      // herda as privadas do notebook, uma vez (desmarcar aqui não é desfeito)
          var vistos = lerLista('privado-vistos'), nomes = nomesPrivados();
          cacheOnline.obras.forEach(function (o) { if (o.privada && vistos.indexOf(o.nome) < 0) { vistos.push(o.nome); if (nomes.indexOf(o.nome) < 0) nomes.push(o.nome); } });
          guardar('privado-vistos', JSON.stringify(vistos)); guardar('privado-nomes', JSON.stringify(nomes));
        }
        cacheOnline.obras = cacheOnline.obras.filter(function (o) { return !oculta(o.nome); });
        cacheOnlineT = Date.now();
        try { sessionStorage.setItem('baixador-online', JSON.stringify(cacheOnline)); sessionStorage.setItem('baixador-online-t', String(cacheOnlineT)); } catch (_) {}
        return cacheOnline;
      } finally { carregandoOnline = null; }
    })();
    return carregandoOnline;
  }
  /* Capas já baixadas ficam em memória (URL do blob): voltar de uma obra ou trocar de aba não busca tudo de novo. */
  var capasCache = new Map();
  function limparCapas() { capasCache.forEach(function (u) { URL.revokeObjectURL(u); }); capasCache.clear(); }
  function carregarCapa(o, aplicar, eu) {
    if (!(o.pasta && o.capa)) return;
    var k = o.pasta + '|' + (o.capa_v || 0), u = capasCache.get(k);
    if (u) { aplicar(u); return; }
    fetchAuth('/api/capa?p=' + enc(o.pasta) + '&v=' + (o.capa_v || 0), { binario: true, tentativas: 1 }).then(function (r) { return r.blob(); }).then(function (b) {
      var nova = URL.createObjectURL(b); capasCache.set(k, nova);
      if (capasCache.size > 60) { var velha = capasCache.keys().next().value; capasCache.delete(velha); }          // sem revogar: a imagem ainda pode estar na tela; o navegador solta ao fechar a página
      if (vivo(eu)) aplicar(nova);
    }).catch(function () {});
  }
  /* Quando atualizar sozinho: ao entrar na tela, ao voltar ao app e ao reconectar — só se a última carga passou de FRESCO_MS. Nunca em laço. */
  var atualizadorAtual = null;
  function reavaliarOnline() { if (atualizadorAtual && !document.hidden && !carregandoOnline && Date.now() - cacheOnlineT >= FRESCO_MS) atualizadorAtual(); }
  document.addEventListener('visibilitychange', reavaliarOnline);
  window.addEventListener('online', reavaliarOnline);

  /* ---- puxar para atualizar: arrastar para baixo no topo da tela do Notebook */
  var desligarPuxar = null;
  function ativarPuxar(eu, aoAtualizar) {
    if (desligarPuxar) desligarPuxar();
    var ind = $('puxar'), y0 = null, dy = 0, puxando = false, ocupado = false, LIM = 56, MAX = 92;
    function noTopo() { return (window.pageYOffset || document.documentElement.scrollTop || 0) <= 0; }
    function livre(e) { return !ocupado && e.touches.length === 1 && noTopo() && !document.querySelector('.folha-fundo, dialog[open]'); }
    function mostrar(d) { puxando = true; ind.hidden = false; ind.classList.remove('solto', 'girando'); ind.style.setProperty('--puxar', d + 'px'); ind.style.setProperty('--puxar-op', String(Math.min(1, d / 30))); ind.style.setProperty('--puxar-giro', String(d >= LIM ? 1 : d / LIM * 0.5)); }
    function esconder() { ind.classList.add('solto'); ind.classList.remove('girando'); ind.style.setProperty('--puxar', '0px'); ind.style.setProperty('--puxar-op', '0'); setTimeout(function () { if (!puxando && !ocupado) ind.hidden = true; }, 280); }
    function ini(e) { y0 = livre(e) ? e.touches[0].clientY : null; dy = 0; puxando = false; }
    function mov(e) {
      if (y0 === null) return;
      if (!noTopo()) { y0 = null; if (puxando) { puxando = false; esconder(); } return; }
      var d = e.touches[0].clientY - y0;
      if (d <= 0) { if (puxando) { puxando = false; esconder(); } return; }
      dy = Math.min(MAX, d * 0.55);
      if (dy < 6) return;                                                // arrasto curto: o toque segue normal
      if (e.cancelable) e.preventDefault();
      mostrar(dy);
    }
    async function fim() {
      if (y0 === null) return;
      var disparar = puxando && dy >= LIM; y0 = null;
      if (!disparar) { if (puxando) { puxando = false; esconder(); } return; }
      puxando = false; ocupado = true; ind.hidden = false; ind.classList.add('solto', 'girando'); ind.style.setProperty('--puxar', '56px'); ind.style.setProperty('--puxar-op', '1');
      var t0 = Date.now(), msg = '';
      try { await aoAtualizar(); } catch (e) { msg = semNotebook ? ' ' : mensagemErro(e); }
      var resto = 700 - (Date.now() - t0); if (resto > 0) await dormir(resto);
      ocupado = false; esconder(); if (vivo(eu) && msg !== ' ') aviso(msg || 'Atualizado.');
    }
    document.addEventListener('touchstart', ini, { passive: true });
    document.addEventListener('touchmove', mov, { passive: false });
    document.addEventListener('touchend', fim, { passive: true });
    document.addEventListener('touchcancel', fim, { passive: true });
    desligarPuxar = function () {
      document.removeEventListener('touchstart', ini); document.removeEventListener('touchmove', mov); document.removeEventListener('touchend', fim); document.removeEventListener('touchcancel', fim);
      y0 = null; puxando = false; ocupado = false; ind.hidden = true; ind.classList.remove('girando', 'solto'); desligarPuxar = null;
    };
  }
  /* A sessão privada vive no notebook (30 min, e some se o programa reinicia): confere lá, não só pela hora guardada no celular. Sem isso o notebook
     esconde as obras privadas da lista e o lote as deixa de fora (ou as descarta) sem avisar. null = notebook inalcançável. */
  async function sessaoPrivadaNoNotebook() {
    try {
      var j = await (await fetchAuth('/api/app/privado', { tentativas: 1 })).json();
      if (tokenPriv() && !j.aberto) { guardar('privado-token', ''); guardar('privado-ate', '0'); cacheOnline = null; try { sessionStorage.removeItem('baixador-online'); } catch (_) {} }
      return { configurado: !!j.configurado, aberto: !!j.aberto };
    } catch (_) { return null; }
  }
  try { cacheOnline = JSON.parse(sessionStorage.getItem('baixador-online') || 'null'); cacheOnlineT = Number(sessionStorage.getItem('baixador-online-t') || 0); } catch (_) { cacheOnline = null; }   // voltar do leitor não refaz a espera

  function erroOnline(tela, e) {
    if (semNotebook) return;                                  // caiu: a aba já foi escondida, sem tela de erro
    tela.replaceChildren();
    var v = vazio('Não deu para ver as obras do notebook', mensagemErro(e));
    var acoes = el('div', 'acoes-col');
    var de_novo = el('button', 'btn principal grande', 'Tentar de novo'); de_novo.type = 'button'; de_novo.addEventListener('click', rotear);
    var off = el('a', 'btn grande', 'Ver obras baixadas'); off.href = '#/baixadas';
    var rec = el('a', 'btn', 'Reconectar'); rec.href = '#/conectar';
    acoes.append(de_novo, off, rec); tela.append(v, acoes);
  }

  /* ---------------- histórico de leitura e estado das obras (sincronizados com o notebook; o mais novo vence) ---------------- */
  var H = window.Sincronia.criar(localStorage);
  function SUFIXO_COMPACTO() { return lembrar('compacto') === '1' ? '&compacto=1' : ''; }   // opcional: imagens menores (WebP ~1080 px); o padrão é o original
  async function enviarSync(corpo) {
    if (!cfg()) throw new Error('sem notebook');
    var r = await fetchAuth('/api/app/sincronia', { limite: 15000, tentativas: 1, metodo: 'POST', corpo: JSON.stringify(corpo) });
    return r.json();
  }
  async function sincronizar(forcar) {                          // sem rede ou sem notebook: o histórico local segue valendo e vai na próxima
    if (!cfg()) return;
    try { await H.sincronizar(enviarSync, forcar); } catch (_) {}
  }
  H.aoMudarEstado(function (e) { var x = $('sync-hist'); if (x) x.textContent = cfg() ? window.Sincronia.TEXTO_ESTADO[e] : ''; });
  H.automatico(enviarSync);                                      // sem botões: ao abrir, ao voltar ao app, ao reconectar e a cada 20 s (só com o app visível)
  var atualizacaoVerificada = false;
  function avisoAtualizacao(eu, tela) {                         // uma conferência por abertura do app; só aparece se houver versão nova de verdade
    function pintar() {
      if (!atualizacaoNova || !vivo(eu) || tela.querySelector('.aviso-atualizar')) return;
      var a = el('a', 'btn principal aviso-atualizar', 'Atualização disponível (versão ' + atualizacaoNova.versao + '). Toque para instalar.'); a.href = '#/ajustes'; tela.prepend(a);
    }
    if (atualizacaoVerificada) { pintar(); return; }
    atualizacaoVerificada = true;
    verificarAtualizacao().then(pintar, function () {});
  }
  /* Um capítulo traduzido para leitura offline: o mesmo caminho do download individual e do lote. O mesmo capítulo nunca baixa duas vezes ao mesmo tempo. */
  var emCurso = new Set();
  function urlDoCap(rel) { return '/api/app/exportar?rel=' + enc(rel) + SUFIXO_COMPACTO(); }
  async function baixarCapOffline(c, sinal, prg, guardando, adiantado) {   // adiantado: download já pedido pelo lote (que já marcou emCurso)
    if (!adiantado) { if (emCurso.has(c.rel)) throw new Error('Este capítulo já está sendo baixado.'); emCurso.add(c.rel); }
    try {
      var h = await (adiantado || baixarArquivo(urlDoCap(c.rel), prg, sinal));
      try {
        var blob = await h.ler();
        if (guardando) guardando(); await importarUm(blob);
        await gravarMarca(c.rel, TR.estado(c) === 'concluido');
      } finally { h.soltar(); }
    } finally { emCurso.delete(c.rel); }
  }

  /* ---------------- ler do notebook no leitor nativo ----------------
     O capítulo vai para arquivos temporários do app (os mesmos que o leitor nativo já sabe abrir), SEM entrar nas Baixadas.
     shortcut: baixa o capítulo inteiro antes de abrir; se demorar no aparelho, passar a baixar página por página. */
  var CH_TEMP = 'leitor-temp';
  function temporarios() { try { return JSON.parse(lembrar(CH_TEMP)) || []; } catch (_) { return []; } }
  function soltarTemporario(pasta) {
    if (!pasta) return;
    guardar(CH_TEMP, JSON.stringify(temporarios().filter(function (p) { return p !== pasta; })));
    window.Armazem.descartar(pasta).catch(function () {});
  }
  temporarios().forEach(soltarTemporario);                       // sobras de um app fechado no meio da leitura
  function capitulosDoNotebook(obra) {
    var o = cacheOnline && cacheOnline.obras.find(function (x) { return x.nome === obra; });
    return o ? o.capitulos.map(function (c) { return { id: c.rel, obra: obra, rotulo: c.rotulo, numero: c.numero, titulo: c.titulo, online: true }; }) : null;
  }
  window.BaixadorOnline = {
    ativo: function () { return !!cfg() && !semNotebook && window.Armazem.ativo(); },
    capitulos: capitulosDoNotebook,
    soltar: soltarTemporario,
    abrir: async function (rel, sinal, progresso) {              // devolve um capítulo como o do banco, mais temporario: true
      var h = await baixarArquivo(urlDoCap(rel) + '&ler=1', progresso, sinal);   // '&ler=1': id próprio, não colide com o lote baixando o mesmo capítulo
      try {
        var lido = await lerExportado(await h.ler()), item = lido.caps[0];
        if (!item) throw new Error('o notebook não mandou o capítulo');
        var arquivos = await window.Armazem.gravar(item.registro, item.pares.map(function (p) { return { nome: p.chave.slice(item.registro.id.length + 1), ler: async function () { return p.blob; } }; }));
        guardar(CH_TEMP, JSON.stringify(temporarios().concat([arquivos.pasta])));
        if (sinal && sinal.aborted) { soltarTemporario(arquivos.pasta); var ab = new Error('Cancelado.'); ab.name = 'AbortError'; throw ab; }
        return Object.assign({}, item.registro, arquivos, { temporario: true });
      } finally { h.soltar(); }
    },
  };

  /* ---------------- lote: baixar todas as traduções (offline) ---------------- */
  var LOTE = window.Lote, CH_LOTE = 'lote-job', lote = null, ctlLote = null, pedidoLote = null, ouvintesLote = new Set();
  function lerLote() { try { var j = JSON.parse(lembrar(CH_LOTE) || 'null'); return j && j.v === LOTE.VERSAO && Array.isArray(j.itens) ? j : null; } catch (_) { return null; } }
  function salvarLote() { try { if (lote) localStorage.setItem(CH_LOTE, JSON.stringify(lote)); else localStorage.removeItem(CH_LOTE); } catch (_) {} ouvintesLote.forEach(function (f) { f(); }); }
  lote = lerLote();
  if (lote && lote.estado === 'rodando') { lote.estado = 'pausado'; lote.motivo = 'Interrompido (o app foi fechado). Toque em Retomar para continuar.'; salvarLote(); }   // recuperação: o que já ficou no celular conta; o resto segue pendente
  async function espaco() {
    try {
      var e = await navigator.storage.estimate(), cs = await todos('caps'), a = await window.Armazem.info();   // a: os arquivos, que o navegador não conta
      return { uso: (e.usage || 0) + (a ? a.usado : 0), livre: a ? a.livre : (e.quota || 0) - (e.usage || 0), paginas: cs.reduce(function (n, c) { return n + (c.paginas || 0); }, 0) };
    } catch (_) { return null; }
  }
  var ESPACO_MINIMO = 30e6, SIMULTANEOS = 3, FOLGA_PARA_ADIANTAR = 300e6;
  function textoLote() { var r = LOTE.resumo(lote); return 'Traduções offline · ' + (r.ok + r.erro) + ' de ' + r.total; }
  function mapaLocais(lista) { var m = {}; lista.forEach(function (c) { m[c.id] = c; }); return m; }
  /* Cópia local íntegra? O registro do capítulo (id = obra + capítulo) precisa ter todas as páginas guardadas; sem isso ela conta como ausente e baixa de novo. */
  async function copiaValida(c) {
    if (!c) return false;
    if (!c.paginas) return true;                               // registro antigo sem contagem: não dá para provar o contrário
    if (c.pasta) return window.Armazem.completo(c);
    var d = await bd(), chaves = await pedido(d.transaction('imgs').objectStore('imgs').getAllKeys(faixaCap(c.id)));
    return chaves.filter(function (k) { return String(k).indexOf('|limpeza/') < 0; }).length >= c.paginas;
  }
  async function locaisValidos() { var m = {}, cs = await todos('caps'); for (var i = 0; i < cs.length; i++) if (await copiaValida(cs[i])) m[cs[i].id] = cs[i]; return m; }
  function dormir(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  async function rodarLote() {
    if (!lote || ctlLote) return;
    var SZ = plugin('SalvarZip'), nativo = !!(SZ && SZ.iniciarLote), vigia = null, fim = 'concluido', seguidas = [], adiados = new Set(), esperas = 0;
    var adiantados = new Map(), ctlAd = new AbortController();      // downloads pedidos antes da vez; a gravação continua um por vez, na ordem
    ctlLote = new AbortController(); pedidoLote = null; lote.estado = 'rodando'; lote.motivo = ''; salvarLote();
    ctlLote.signal.addEventListener('abort', function () { ctlAd.abort(); });
    function pedirCancelar() { pedidoLote = 'cancelar'; if (ctlLote) ctlLote.abort(); }
    try {
      await sessaoPrivadaNoNotebook();
      var dados = await carregarOnline();                      // lista fresca: o que deixou de ser "concluído" sai, o que já está completo no celular vira ok
      var escondidas = function () { return lote.itens.filter(function (i) { return i.st !== 'ok' && ePrivada(i.obra) && !dados.obras.some(function (o) { return o.nome === i.obra; }); }); };
      if (escondidas().length && await abrirArea()) dados = await carregarOnline();      // a sessão privada fechou: uma senha só, e o lote segue com as obras privadas
      if (escondidas().length) throw Object.assign(new Error('privada'), { semSessao: true });   // sem senha: pausa sem descartar nada (a reconciliação tiraria essas obras do lote)
      LOTE.reconciliar(lote, dados.obras, await locaisValidos()); salvarLote();
      if (nativo) {
        await SZ.iniciarLote({ texto: textoLote() });
        vigia = setInterval(function () { SZ.atualizarLote({ texto: textoLote(), recebido: LOTE.resumo(lote).ok, total: lote.itens.length }).then(function (r) { if (r && r.cancelado && !pedidoLote) pedirCancelar(); }, function () {}); }, 1500);
      }
      for (;;) {
        if (pedidoLote) break;
        var c = LOTE.proximo(lote, adiados);
        if (!c) { if (LOTE.proximo(lote) && esperas++ < 30) { await dormir(2000); adiados.clear(); continue; } break; }   // sobrou só o que um download manual está baixando agora: espera ele acabar
        // obra privada no notebook: sem a sessão dele o servidor responde 404
        var obraC = dados.obras.find(function (o) { return o.nome === c.obra; });
        if (obraC && obraC.privada && !tokenPriv()) { fim = 'pausado'; lote.motivo = 'A área privada fechou (vale 30 minutos). Toque em Retomar e digite a senha para continuar as obras privadas.'; break; }
        var sp = await espaco();
        if (sp && sp.livre < ESPACO_MINIMO) { fim = 'pausado'; lote.motivo = 'Pouco espaço livre (' + mb(Math.max(sp.livre, 0)) + '). Libere espaço e toque em Retomar.'; break; }
        var local = await obter('caps', c.rel);
        if (c.modo !== 'zip' && LOTE.jaTem(c, local) && await copiaValida(local)) { LOTE.marcar(lote, c.rel, 'ok'); salvarLote(); continue; }   // já baixado por outro caminho: não baixa de novo
        if (emCurso.has(c.rel) && !adiantados.has(c.rel)) { adiados.add(c.rel); continue; }
        var S = nativoRede();
        if (c.modo !== 'zip' && S && S.baixarParaCache) {            // sem download em arquivo, um por vez: vários ZIPs na memória não
          var quantos = sp && sp.livre < FOLGA_PARA_ADIANTAR ? 1 : SIMULTANEOS;
          for (var k = 0; k < lote.itens.length && adiantados.size < quantos; k++) {
            var p = lote.itens[k];
            if (p.st !== 'pendente' || p.modo === 'zip' || emCurso.has(p.rel) || adiados.has(p.rel)) continue;
            var obraP = dados.obras.find(function (o) { return o.nome === p.obra; });
            if (obraP && obraP.privada && !tokenPriv()) continue;
            var ja = await obter('caps', p.rel);
            if (p.rel !== c.rel && LOTE.jaTem(p, ja) && await copiaValida(ja)) continue;
            if (pedidoLote || emCurso.has(p.rel)) continue;
            emCurso.add(p.rel);
            var promessa = baixarArquivo(urlDoCap(p.rel), null, ctlAd.signal); promessa.catch(function () {});   // o erro aparece na vez dele
            adiantados.set(p.rel, promessa);
          }
        }
        try {
          if (c.modo === 'zip') { emCurso.add(c.rel); try { await salvarZip({ nome: c.obra }, c, ctlLote.signal); } finally { emCurso.delete(c.rel); } }
          else {
            var pedidoAntes = adiantados.get(c.rel); adiantados.delete(c.rel);
            await baixarCapOffline({ rel: c.rel, traduzido: c.concl !== false, incompleta: 0 }, ctlLote.signal, null, null, pedidoAntes);
          }
          LOTE.marcar(lote, c.rel, 'ok'); seguidas = [];
        } catch (e) {
          if (e && e.name === 'AbortError') break;
          if (obraC && obraC.privada) { var sp2 = await sessaoPrivadaNoNotebook(); if (sp2 && !sp2.aberto) { fim = 'pausado'; lote.motivo = 'A área privada fechou (vale 30 minutos). Toque em Retomar e digite a senha para continuar as obras privadas.'; break; } }   // o erro foi a sessão cair no meio do capítulo: não é falha do capítulo
          if (LOTE.semEspaco(e)) { fim = 'pausado'; lote.motivo = 'Sem espaço no celular. Apague capítulos que já leu e toque em Retomar.'; break; }
          LOTE.marcar(lote, c.rel, 'erro', mensagemErro(e)); seguidas.push(c.rel);
          if (seguidas.length >= 3) { seguidas.forEach(function (r) { LOTE.marcar(lote, r, 'pendente'); }); fim = 'pausado'; lote.motivo = 'Três falhas seguidas (' + mensagemErro(e) + '). Confira a conexão com o notebook e toque em Retomar.'; break; }
        }
        salvarLote();
      }
    } catch (e) { fim = 'pausado'; if (e && e.semSessao) lote.motivo = 'As obras privadas do lote ficam esperando: a área privada está fechada. Toque em Retomar e digite a senha.'; else lote.motivo = 'Não consegui falar com o notebook: ' + mensagemErro(e) + ' Toque em Retomar para tentar de novo.'; }
    finally {
      ctlAd.abort();                                                // o que foi adiantado e não gravado é descartado
      adiantados.forEach(function (p, rel) { emCurso.delete(rel); p.then(function (h) { h.soltar(); }, function () {}); });
      if (vigia) clearInterval(vigia);
      if (nativo) { try { await SZ.finalizarLote(); } catch (_) {} }
      var r = LOTE.resumo(lote);
      if (pedidoLote === 'cancelar') { lote.motivo = ''; descartarPendentes(); }
      lote.estado = pedidoLote === 'cancelar' ? 'cancelado' : pedidoLote === 'pausar' ? 'pausado' : fim === 'pausado' ? 'pausado' : 'concluido';
      if (lote.estado === 'pausado' && pedidoLote === 'pausar') lote.motivo = '';
      if (lote.estado === 'concluido' && r.pendente) lote.estado = 'pausado';
      ctlLote = null; pedidoLote = null; salvarLote();
    }
  }
  function pausarLote() { if (ctlLote && !pedidoLote) { pedidoLote = 'pausar'; salvarLote(); } }
  function descartarPendentes() { lote.itens = lote.itens.filter(function (i) { return i.st !== 'pendente'; }); }   // cancelar de verdade: o que não baixou não volta sozinho num download novo; o que já baixou fica
  function cancelarLote() {
    if (ctlLote) { pedidoLote = 'cancelar'; lote.motivo = 'Cancelando…'; salvarLote(); ctlLote.abort(); }
    else if (lote) { lote.estado = 'cancelado'; lote.motivo = ''; descartarPendentes(); salvarLote(); }
  }
  function liberarLoteCancelado() { if (lote && lote.estado === 'cancelado' && !ctlLote) { lote = null; salvarLote(); } }   // lote cancelado não bloqueia o próximo download
  function fecharLote() { if (ctlLote) return; lote = null; salvarLote(); }
  /* Síncrono de propósito: sem espera entre o teste e a gravação de `lote`, não há como começar dois. Usa o plano que a folha acabou de montar;
     rodarLote confere de novo com a lista fresca do notebook e com o que já está no celular. */
  function iniciarLote(job) {
    liberarLoteCancelado();                          // só baixa; nunca inicia tradução nem mexe nos dados do notebook (só GET)
    if (lote) { aviso('Já existe um lote ' + (lote.estado === 'rodando' ? 'em andamento' : 'aberto') + '. Conclua ou feche antes de iniciar outro.'); return; }
    lote = job; salvarLote(); rodarLote();
  }

  /* Download pedido à mão (um capítulo, seleção, "baixar traduzidos"): entra no MESMO lote e no mesmo serviço em primeiro plano, então
     continua ao trocar de aba ou sair do app e usa os mesmos Pausar/Retomar/Cancelar. Capítulo já íntegro no celular não entra. */
  async function enfileirar(obra, caps, modo) {
    liberarLoteCancelado();
    var r = LOTE.itensDe(obra, caps, await locaisValidos(), modo);
    if (!r.itens.length) { aviso(r.puladas === 1 ? 'Este capítulo já está no celular.' : 'Todos os ' + r.puladas + ' capítulos já estão no celular.'); return 0; }
    if (lote) {
      var n = LOTE.adicionar(lote, r.itens);
      if (!n) { aviso('Já está na fila de downloads.'); return 0; }
      salvarLote(); if (!ctlLote) rodarLote();
    } else { lote = LOTE.criar([], {}); lote.escopo = obra; lote.itens = r.itens; salvarLote(); rodarLote(); }
    aviso(r.itens.length + ' capítulo' + (r.itens.length === 1 ? '' : 's') + ' na fila' + (r.puladas ? ' (' + r.puladas + ' já no celular)' : '') + '. O download continua em segundo plano.');
    return r.itens.length;
  }

  /* Barra fixa em todas as telas: dá para acompanhar, pausar, retomar e cancelar sem voltar à aba dos downloads. */
  function desenharBarra() {
    var host = $('barra-lote'); if (!host) return;
    host.replaceChildren(); host.hidden = !lote; document.body.classList.toggle('com-barra', !!lote); if (!lote) return;
    var r = LOTE.resumo(lote), a = el('a', 'barra-txt'); a.href = lote.escopo ? '#/online/' + enc(lote.escopo) : '#/';
    a.textContent = ROTULO_LOTE[lote.estado] + ' · ' + r.ok + ' de ' + r.total + (r.erro ? ' · ' + r.erro + ' com erro' : '');
    var pg = el('progress'); pg.max = r.total || 1; pg.value = r.ok + r.erro; pg.setAttribute('aria-label', 'Progresso dos downloads');
    var ac = el('span', 'barra-acoes');
    if (lote.estado === 'rodando') ac.append(btnLote(pedidoLote ? '…' : 'Pausar', '', pausarLote), btnLote('Cancelar', 'perigo', cancelarLote));
    else if (lote.estado === 'pausado') ac.append(btnLote('Retomar', 'principal', rodarLote), btnLote('Cancelar', 'perigo', cancelarLote));
    else ac.append(btnLote('Fechar', '', fecharLote));
    host.append(a, pg, ac);
  }
  ouvintesLote.add(desenharBarra);

  var ROTULO_LOTE = { rodando: 'Baixando', pausado: 'Pausado', concluido: 'Concluído', cancelado: 'Cancelado', pronto: 'Pronto' };
  function btnLote(txt, cls, fn) { var b = el('button', 'btn ' + cls, txt); b.type = 'button'; b.addEventListener('click', fn); return b; }
  var loteQueSome = null;
  function desenharLote(host) {
    host.replaceChildren();
    if (!lote) return;
    var r = LOTE.resumo(lote), feitos = r.ok + r.erro, caixa = el('div', 'lote');
    var cab = el('div', 'lote-cab'); cab.append(el('strong', '', (lote.escopo ? 'Traduções de ' + lote.escopo : 'Todas as traduções') + ' · ' + ROTULO_LOTE[lote.estado]), el('span', 'nota', r.ok + ' de ' + r.total + ' baixados' + (r.erro ? ' · ' + r.erro + ' com erro' : '')));
    var pg = el('progress'); pg.max = r.total || 1; pg.value = feitos;
    caixa.append(cab, pg);
    if (lote.motivo) { var m = el('p', 'msg'); m.textContent = lote.motivo; m.setAttribute('role', 'status'); caixa.append(m); }
    if (r.obras.length > 1) {
      var ul = el('ul', 'lote-obras');
      r.obras.forEach(function (o) { var li = el('li'); li.append(el('span', '', o.nome), el('span', 'nota', o.ok + '/' + o.total + (o.erro ? ' · ' + o.erro + ' erro' + (o.erro === 1 ? '' : 's') : ''))); ul.append(li); });
      caixa.append(ul);
    }
    var erros = lote.itens.filter(function (i) { return i.st === 'erro'; });
    if (erros.length) {
      var d = el('details'); d.append(el('summary', '', erros.length + ' falha' + (erros.length === 1 ? '' : 's')));
      var le = el('ul', 'lote-erros'); erros.slice(0, 50).forEach(function (i) { le.append(el('li', '', i.obra + ' — ' + i.rotulo + ': ' + i.erro)); }); d.append(le); caixa.append(d);
    }
    var ac = el('div', 'acoes');
    if (lote.estado === 'rodando') ac.append(btnLote(pedidoLote ? 'Pausando…' : 'Pausar', '', pausarLote), btnLote('Cancelar', 'perigo', cancelarLote));
    else {
      if (lote.estado === 'pausado') ac.append(btnLote('Retomar', 'principal', rodarLote));
      if (erros.length) ac.append(btnLote('Tentar de novo (' + erros.length + ')', '', function () { LOTE.retentar(lote); rodarLote(); }));
      if (lote.estado === 'pausado') ac.append(btnLote('Cancelar lote', 'perigo', cancelarLote));
      else ac.append(btnLote('Fechar', '', fecharLote));
    }
    caixa.append(ac); host.append(caixa);
    if (lote.estado === 'concluido' && !erros.length && loteQueSome !== lote) {   // sem nada a resolver: some sozinho
      var pronto = loteQueSome = lote;
      setTimeout(function () { if (lote === pronto && pronto.estado === 'concluido') fecharLote(); }, 8000);
    }
  }
  /* O lote vive fora da tela: cada tela só se inscreve para mostrar o andamento. */
  function montarLote(eu, host, aoMudar) {
    function f() { if (!vivo(eu)) { ouvintesLote.delete(f); return; } desenharLote(host); if (aoMudar) aoMudar(); }
    ouvintesLote.add(f); desenharLote(host); return f;
  }
  /* Um toque só: o botão mostra "Preparando…" na hora e ignora os seguintes até a folha aparecer (ou dar erro). O estado é do app, não do botão: a tela pode ser redesenhada no meio. */
  var preparandoLote = false;
  function pintarBotaoTodas(b) {
    b.disabled = preparandoLote; b.setAttribute('aria-busy', String(preparandoLote));
    b.querySelector('.t').textContent = preparandoLote ? 'Preparando…' : 'Baixar todas as traduções';
    b.querySelector('.s').textContent = preparandoLote ? 'Conferindo o que falta baixar' : 'Deixe as obras traduzidas prontas para ler sem internet';
  }
  function botaoTodas() {
    var b = el('button', 'acao-hero todas'); b.type = 'button'; b.setAttribute('aria-label', 'Baixar todas as traduções');
    var tx = el('span', 'tx'), seta = icone('chevron'); seta.classList.add('seta-d');
    tx.append(el('span', 't'), el('span', 's')); b.append(bolha('baixar'), tx, seta); pintarBotaoTodas(b);
    b.addEventListener('click', function () { folhaLote(null); });
    return b;
  }
  function preparando(v) { preparandoLote = v; document.querySelectorAll('.acao-hero.todas').forEach(pintarBotaoTodas); }
  async function folhaLote(escopo) {
    if (preparandoLote) return;
    preparando(true);
    try { await montarFolhaLote(escopo); } catch (e) { aviso(mensagemErro(e)); } finally { preparando(false); }
  }
  async function montarFolhaLote(escopo) {
    liberarLoteCancelado();
    var priv = escopo ? null : await sessaoPrivadaNoNotebook(), dados = await carregarOnline();
    reconhecerLidos.apply(null, dados.obras.map(function (o) { return doNotebook(o.capitulos); }));
    var job = LOTE.criar(dados.obras, await locaisValidos(), escopo, jaLido), sp = await espaco(), est = sp ? LOTE.estimar(job, sp.paginas, sp.uso) : { paginas: 0, bytes: null };
    var fundo = el('div', 'folha-fundo'), f = el('div', 'folha'); f.setAttribute('role', 'dialog'); f.setAttribute('aria-modal', 'true');
    var fechar = function () { fundo.remove(); }; fundo.addEventListener('click', function (ev) { if (ev.target === fundo) fechar(); });
    var x = job.res, pend = job.itens.length;
    f.append(el('h2', '', escopo ? 'Baixar traduções de ' + escopo : 'Baixar todas as traduções'));
    var ul = el('ul', 'lote-obras');
    [[escopo ? 'Obra' : 'Obras encontradas', escopo ? '1' : String(x.obras)], ['Obras com tradução concluída', String(x.comTraducao)], ['Capítulos traduzidos', String(x.traduzidos)], ['Já estão no celular', String(x.jaNoCelular)]].concat(x.lidos ? [['Já lidos (ficam de fora)', String(x.lidos)]] : [], [['A baixar agora', String(pend)]]).forEach(function (l) { var li = el('li'); li.append(el('span', '', l[0]), el('strong', '', l[1])); ul.append(li); });
    f.append(ul);
    f.append(el('p', 'nota', 'Ficam de fora: ' + x.parciais + ' com tradução parcial e ' + x.semTraducao + ' sem tradução. Nada é traduzido e os dados do notebook não mudam.'));
    if (x.lidos) f.append(el('p', 'nota', 'Capítulos que você já leu não são baixados de novo por aqui. Para baixar um deles, abra a obra e selecione o capítulo.'));
    var linhaEsp = est.bytes != null ? 'Espaço estimado: ~' + mb(est.bytes) + ' (' + est.paginas + ' páginas)' + (sp ? ' · livre no app: ' + mb(Math.max(sp.livre, 0)) : '') + '. É só uma estimativa.' : pend ? 'Espaço: ' + est.paginas + ' páginas a baixar; ainda não há base para estimar o tamanho' + (sp ? ' (livre no app: ' + mb(Math.max(sp.livre, 0)) + ')' : '') + '.' : '';
    if (linhaEsp) f.append(el('p', 'nota', linhaEsp));
    if (est.bytes != null && sp && est.bytes > sp.livre) f.append(el('p', 'msg erro', 'A estimativa passa do espaço livre. O lote pausa sozinho quando faltar espaço.'));
    if (lote) f.append(el('p', 'msg erro', 'Já existe um lote aberto (' + ROTULO_LOTE[lote.estado].toLowerCase() + '). Conclua ou feche antes.'));
    var acoes = el('div', 'acoes'), go = btnLote('Baixar ' + pend + ' capítulo' + (pend === 1 ? '' : 's'), 'principal grande', function () { fechar(); iniciarLote(job); }), nao = btnLote('Cancelar', '', fechar);
    if (priv && priv.configurado && !priv.aberto) {            // o notebook esconde as obras privadas de quem não abriu a área: avisa e deixa abrir aqui, uma vez, sem abrir obra por obra
      var np = el('p', 'nota', 'As obras privadas ficam de fora enquanto a área privada estiver fechada.'), bp = btnLote('Abrir área privada e incluí-las', '', async function () { fechar(); if (await abrirArea()) folhaLote(escopo); });
      f.append(np, bp);
    }
    go.disabled = !pend || !!lote; acoes.append(go, nao); f.append(acoes); fundo.append(f); document.body.append(fundo); (go.disabled ? nao : go).focus();
  }

  async function telaOnline(eu) {
    var tela = $('tela'); marcarAba('online');
    if (!cfg()) { location.hash = '#/conectar'; return; }
    /* Política de atualização: mostra na hora o que já se sabe e só pergunta ao notebook se a última carga passou de FRESCO_MS (ou se a pessoa puxou a tela). */
    var dados = cacheOnline, desatualizada = !dados || Date.now() - cacheOnlineT >= FRESCO_MS;
    if (!dados) {
      tela.replaceChildren(botaoTodas(), esqueletoGrade());          // o botão não espera a lista: tocar nele aproveita a carga em andamento
      try { dados = await carregarOnline(); desatualizada = false; } catch (e) { if (vivo(eu)) erroOnline(tela, e); return; }
      if (!vivo(eu)) return;
    }
    sincronizar(false);                                       // o histórico já se sincroniza sozinho (ao abrir, ao voltar ao app e a cada 20 s); aqui só respeita o intervalo mínimo
    var locais = await todos('caps'); if (!vivo(eu)) return;
    var marca = '', fLote = null;
    var assinatura = function (d) { return JSON.stringify(d.obras); };
    function pintar(d) {
      marca = assinatura(d);
      var y = window.pageYOffset;
      if (fLote) ouvintesLote.delete(fLote);
      tela.replaceChildren();
      avisoAtualizacao(eu, tela);
      if (!d.obras.length) { tela.append(vazio('O notebook ainda não tem obras', 'Baixe capítulos no programa e volte aqui.')); return; }
      var totalCaps = d.obras.reduce(function (n, o) { return n + o.capitulos.length; }, 0);
      var ocultar = lembrar('ocultar-vazias') !== '0';        // começa ligado
      var obras = ocultar ? d.obras.filter(function (o) { return o.capitulos.length; }) : d.obras;
      tela.append(cabTela('Obras no notebook', pl(obras.length, 'obra', 'obras') + ' · ' + pl(totalCaps, 'capítulo', 'capítulos')));
      var op = el('label', 'opcao-vazias'), cxv = el('input'); cxv.type = 'checkbox'; cxv.checked = ocultar;
      cxv.addEventListener('change', function () { guardar('ocultar-vazias', cxv.checked ? '1' : '0'); pintar(d); });
      op.append(cxv, el('span', '', 'Ocultar obras sem capítulos')); tela.append(op);
      var hostLote = el('div'), bTodas = botaoTodas();
      tela.append(bTodas, hostLote); fLote = montarLote(eu, hostLote);
      var grade = el('div', 'capas');
      obras.forEach(function (o) {
        var meus = locais.filter(function (c) { return c.obra === o.nome; }).length;
        var feitos = o.capitulos.filter(function (c) { return TR.estado(c) === 'concluido'; }).length;
        var c = cartaoObra('#/online/' + enc(o.nome), o.nome, null, o.capitulos.length + ' cap. · ' + feitos + ' traduzido' + (feitos === 1 ? '' : 's'), o.capitulos.length ? feitos / o.capitulos.length : 0, meus ? meus + ' no celular' : '');
        grade.append(c.a);
        carregarCapa(o, function (u) { var i = el('img'); i.alt = ''; i.src = u; c.img.replaceChildren(i); }, eu);     // da memória na hora; senão busca depois (não trava a lista)
      });
      tela.append(grade);
      if (y > 0) window.scrollTo(0, y);
    }
    async function atualizar() {
      var d = await carregarOnline(); locais = await todos('caps');
      if (!vivo(eu)) return;
      if (assinatura(d) !== marca) pintar(d);                 // sem mudança: nada é redesenhado (nada pisca)
    }
    atualizadorAtual = function () { return atualizar().catch(function () {}); };
    ativarPuxar(eu, atualizar);
    pintar(dados);
    if (desatualizada) atualizadorAtual();
  }

  async function telaOnlineObra(eu, nome) {
    var tela = $('tela'); marcarAba('online');
    if (!cfg()) { location.hash = '#/conectar'; return; }
    var dados = cacheOnline, desatualizada = !dados || Date.now() - cacheOnlineT >= FRESCO_MS;
    if (!dados) {
      tela.replaceChildren(esqueletoGrade());
      try { dados = await carregarOnline(); desatualizada = false; } catch (e) { if (vivo(eu)) erroOnline(tela, e); return; }
    }
    if (!vivo(eu)) return;
    var obra = dados.obras.find(function (o) { return o.nome === nome; });
    if (!obra) { aviso('Obra não encontrada no notebook.'); location.hash = '#/'; return; }
    var locais = await locaisValidos();
    if (!vivo(eu)) return;
    var antigos = obra.capitulos;                              // do mais antigo ao mais novo (ordem dos downloads)
    reconhecerLidos(doNotebook(antigos));
    var caps = antigos.slice().reverse();                      // na tela: mais novo primeiro
    var sel = new Set(), filtro = 'todos', modoSel = false, linhas = {}, marca = JSON.stringify(obra);
    tela.replaceChildren();

    /* cabeçalho da obra: capa, nome e números */
    var cab = el('div', 'obra-cab'), info = el('div', 'obra-info'), stats = el('div', 'stats');
    cab.style.setProperty('--cor', corObra(nome));
    var capa = capaObra(nome); info.append(el('h1', '', nome), stats); cab.append(capa, info);
    tela.append(voltarPara('#/', 'Obras'), cab);
    function aplicarCapa(u) { var i = el('img'); i.alt = ''; i.src = u; capa.replaceChildren(i); cab.style.setProperty('--capa-fundo', 'url("' + u + '")'); }
    carregarCapa(obra, aplicarCapa, eu);
    /* pedidos ao notebook: ele confere se está livre, executa e informa em Tarefas */
    var acObra = el('div', 'linha-tarefas');
    acObra.append(tile('buscar', 'Buscar capítulos novos', function () { pedirTarefa('buscar_novos', { obra: nome }, ePrivada(nome)); }), tile('traduzir', 'Traduzir pendentes', function () { pedirTarefa('traduzir', { obra: nome }, ePrivada(nome)); }));
    tela.append(acObra);

    function contagens() { var p = planoSemLidos(antigos, locais, 'offline'); return { p: p, feitos: antigos.filter(function (c) { return TR.estado(c) === 'concluido'; }).length, noCel: antigos.filter(function (c) { return locais[c.rel]; }).length }; }
    var seg = null;
    function montarSeg() {
      var novo = segmentos([{ id: 'todos', texto: 'Todos ' + caps.length }, { id: 'trad', texto: 'Traduzidos ' + contagens().feitos }, { id: 'novos', texto: 'Não baixados' }], filtro, function (f) { filtro = f; desenhar(); });
      if (seg) seg.replaceWith(novo); seg = novo;
    }
    montarSeg();
    /* ferramentas: contador à esquerda e, logo abaixo, Selecionar e Tornar privada lado a lado (mesmo tamanho, mesma linha) */
    var ferr = el('div', 'ferramentas'), linhaF = el('div', 'ferr-linha'), contador = el('span', 'nota'), botoes = el('div', 'ferr-botoes');
    var bSel = el('button', 'btn'); bSel.type = 'button';
    var bVis = el('button', 'btn texto', 'Marcar visíveis'); bVis.type = 'button'; bVis.hidden = true;
    linhaF.append(contador, bVis);
    botoes.append(bSel, btnPrivada(nome, function (priv) { if (priv && !areaAberta()) location.hash = '#/online'; else rotear(); }));
    ferr.append(linhaF, botoes);
    var ul = el('ul', 'lista'); ul.style.setProperty('--cor', corObra(nome));

    function naFila(rel) { return !!lote && lote.itens.some(function (i) { return i.rel === rel && i.modo !== 'zip' && i.st === 'pendente'; }); }
    function visivel(c) { return filtro === 'todos' || (filtro === 'trad' ? TR.estado(c) === 'concluido' : !locais[c.rel]); }
    function desenhar() {
      ul.replaceChildren(); linhas = {};
      var vis = caps.filter(visivel);
      if (!vis.length) ul.append(vazio(filtro === 'trad' ? 'Nenhum capítulo traduzido' : 'Nada por aqui', filtro === 'trad' ? 'Traduza capítulos no notebook e volte aqui.' : 'Todos os capítulos já estão no celular.'));
      vis.forEach(function (c) {
        var e = TR.estado(c), loc = locais[c.rel];
        var li = el('li', 'item' + (e === 'concluido' ? ' concluido' : '')); linhas[c.rel] = li;
        if (modoSel) {
          var marca = el('label', 'marca-cap'), cx = el('input'); cx.type = 'checkbox'; cx.checked = sel.has(c.rel); cx.setAttribute('aria-label', 'Selecionar ' + (c.rotulo || c.rel));
          cx.addEventListener('change', function () { if (cx.checked) sel.add(c.rel); else sel.delete(c.rel); atualizar(); });
          marca.append(cx); li.append(marca);
        }
        var a = el('a', 'cap'); a.href = 'leitor.html?c=' + enc(c.rel); a.setAttribute('aria-label', 'Ler ' + (c.rotulo || c.rel));
        var s = el('span', 'cap-s');
        s.append(el('span', '', c.imagens + ' pág.'), e === 'concluido' ? chip('Traduzido', 'ok') : e === 'incompleto' ? chip('Tradução parcial · ' + c.incompleta + (c.incompleta === 1 ? ' fala' : ' falas') + ' sem traduzir', 'aviso') : chip('Só original'));
        if (loc) s.append(loc.traduzido || !c.traduzido ? chip('No celular', 'info') : chip('Tradução nova', 'aviso'));
        if (modoSel && lidoLocal(c.rel, c.imagens)) s.append(chip('Lido', 'lido'));
        a.append(el('span', 'cap-t', c.rotulo || c.rel), s); li.append(a);
        if (!modoSel && e === 'concluido') {                   // download individual do capítulo traduzido
          var jaTem = TR.localServe(loc), b = el('button', 'acao'); b.type = 'button';
          b.append(icone(jaTem ? 'ok' : 'baixar')); b.setAttribute('aria-label', (jaTem ? 'Já no celular: ' : 'Baixar traduzido: ') + (c.rotulo || c.rel)); b.title = jaTem ? 'Já está no celular' : 'Baixar este capítulo traduzido';
          b.disabled = jaTem || naFila(c.rel); b.dataset.rel = c.rel;
          b.addEventListener('click', function () { rodar([c], 'offline'); });
          li.append(b);
        }
        ul.append(li);
      });
      atualizar();
    }

    var fixa = el('div', 'fixa-baixo'), txt = el('div', 'progresso-txt'), linha = el('div', 'linha');
    txt.setAttribute('role', 'status');
    var bTrad = el('button', 'btn principal grande'), bOff = el('button', 'btn principal'), bZip = el('button', 'btn');
    [bTrad, bOff, bZip].forEach(function (b) { b.type = 'button'; });
    linha.append(bTrad, bOff, bZip); fixa.append(txt, linha);

    var ultimoTxt = '';
    function atualizar() {
      var k = contagens(), n = sel.size;
      stats.replaceChildren(stat(antigos.length, antigos.length === 1 ? 'capítulo' : 'capítulos'), stat(k.feitos, k.feitos === 1 ? 'traduzido' : 'traduzidos'), stat(k.noCel, 'no celular'));
      contador.textContent = modoSel ? n + ' de ' + caps.length + ' selecionado' + (n === 1 ? '' : 's') : caps.filter(visivel).length + ' capítulo' + (caps.filter(visivel).length === 1 ? '' : 's');
      rot(bSel, modoSel ? 'ok' : 'selecionar', modoSel ? 'Concluir' : 'Selecionar'); bSel.classList.toggle('ativo', modoSel); bVis.hidden = !modoSel;
      bTrad.hidden = modoSel; bOff.hidden = bZip.hidden = !modoSel;
      var q = k.p.baixar.length;
      rot(bTrad, q ? 'baixar' : '', q ? 'Baixar traduzidos (' + q + ')' : k.p.lidos.length ? 'Nada novo (o resto já foi lido)' : k.feitos ? 'Traduzidos já estão no celular' : 'Nenhum capítulo traduzido');
      bTrad.disabled = !q;
      rot(bOff, 'livro', 'Ler offline' + (n ? ' (' + n + ')' : '')); rot(bZip, 'arquivo', 'Salvar ZIP' + (n ? ' (' + n + ')' : ''));
      bOff.disabled = bZip.disabled = !n;
      txt.textContent = ultimoTxt || (modoSel ? 'Marque os capítulos e escolha como baixar.' : '');
      txt.hidden = !txt.textContent;
      ul.querySelectorAll('.acao[data-rel]').forEach(function (b) { b.disabled = TR.localServe(locais[b.dataset.rel]) || naFila(b.dataset.rel); });
    }
    bSel.addEventListener('click', function () { modoSel = !modoSel; if (!modoSel) sel.clear(); ultimoTxt = ''; desenhar(); });
    bVis.addEventListener('click', function () { caps.filter(visivel).forEach(function (c) { sel.add(c.rel); }); desenhar(); });

    async function rodar(lista, modo) { ultimoTxt = ''; var n = await enfileirar(obra.nome, lista, modo); if (n) { sel.clear(); modoSel = false; } desenhar(); return n; }   // entra no lote global: segue ao sair da tela
    function escolhidos() { return antigos.filter(function (c) { return sel.has(c.rel); }); }   // do mais antigo para o mais novo
    bOff.addEventListener('click', function () { rodar(escolhidos(), 'offline'); });
    bZip.addEventListener('click', function () { rodar(escolhidos(), 'zip'); });

    /* Baixar todos os traduzidos: a folha mostra exatamente o que entra e o que fica de fora, antes de começar. */
    bTrad.addEventListener('click', function () {
      var off = planoSemLidos(antigos, locais, 'offline'), zip = planoSemLidos(antigos, locais, 'zip');
      if (!off.baixar.length) return;
      var fundo = el('div', 'folha-fundo'), f = el('div', 'folha'); f.setAttribute('role', 'dialog'); f.setAttribute('aria-modal', 'true');
      var fechar = function () { fundo.remove(); };
      fundo.addEventListener('click', function (ev) { if (ev.target === fundo) fechar(); });
      var lista = el('ul'); off.baixar.forEach(function (c) { lista.append(el('li', '', c.rotulo || c.rel)); });
      f.append(el('h2', '', 'Baixar traduzidos de ' + nome), el('p', 'nota', off.baixar.length + ' capítulo' + (off.baixar.length === 1 ? '' : 's') + ' com tradução concluída ' + (off.baixar.length === 1 ? 'será baixado' : 'serão baixados') + ', do mais antigo ao mais novo:'), lista);
      var notas = [];
      var nJa = off.jaNoCelular.length, nPar = off.incompletos.length, nOri = off.semTraducao.length;
      if (nJa) notas.push(nJa === 1 ? '1 capítulo já está no celular com a tradução concluída e não será baixado de novo.' : nJa + ' capítulos já estão no celular com a tradução concluída e não serão baixados de novo.');
      if (nPar) notas.push((nPar === 1 ? '1 capítulo com tradução parcial fica de fora: ' : nPar + ' capítulos com tradução parcial ficam de fora: ') + off.incompletos.map(function (c) { return c.rotulo || c.rel; }).join(', ') + '.');
      if (nOri) notas.push(nOri === 1 ? '1 capítulo sem tradução fica de fora.' : nOri + ' capítulos sem tradução ficam de fora.');
      if (off.lidos.length) notas.push((off.lidos.length === 1 ? '1 capítulo já lido fica' : off.lidos.length + ' capítulos já lidos ficam') + ' de fora. Para baixar um deles, selecione-o na lista da obra.');
      notas.forEach(function (t) { f.append(el('p', 'nota', t)); });
      var acoes = el('div', 'acoes');
      var go = el('button', 'btn principal grande', 'Baixar para ler offline (' + off.baixar.length + ')'), zp = el('button', 'btn', 'Salvar ZIPs no celular (' + zip.baixar.length + ')'), nao = el('button', 'btn', 'Cancelar');
      [go, zp, nao].forEach(function (b) { b.type = 'button'; });
      go.addEventListener('click', function () { fechar(); rodar(off.baixar, 'offline'); });
      zp.addEventListener('click', function () { fechar(); rodar(zip.baixar, 'zip'); });
      nao.addEventListener('click', fechar);
      acoes.append(go, zp, nao); f.append(acoes); fundo.append(f); document.body.append(fundo); go.focus();
    });

    var hostLote = el('div'), ultimaChave = '';
    tela.append(hostLote, seg, ferr, ul, fixa); desenhar();
    montarLote(eu, hostLote, async function () {               // quando o lote baixa um capítulo desta obra, a lista e os botões acompanham
      if (!lote) return; var ch = LOTE.resumo(lote).ok + '/' + lote.itens.length + lote.estado + lote.itens.filter(function (i) { return i.st === 'pendente'; }).length; if (ch === ultimaChave) return; ultimaChave = ch;
      var lv = await locaisValidos(); if (!vivo(eu)) return; locais = lv; desenhar();
    });

    /* Atualização desta obra (puxar a tela, voltar ao app, reabrir): redesenha no lugar, mantendo a seleção e o filtro. */
    async function atualizarObra() {
      var d = await carregarOnline(), lv = await locaisValidos();
      if (!vivo(eu)) return;
      locais = lv;
      var o = d.obras.find(function (x) { return x.nome === nome; });
      if (!o) { aviso('Esta obra não está mais no notebook.'); location.hash = '#/'; return; }
      var m = JSON.stringify(o);
      if (m !== marca) {
        marca = m; obra = o; antigos = o.capitulos; caps = antigos.slice().reverse();
        var existem = new Set(antigos.map(function (c) { return c.rel; })); Array.from(sel).forEach(function (r) { if (!existem.has(r)) sel.delete(r); });
        carregarCapa(o, aplicarCapa, eu); montarSeg();
      }
      desenhar();
    }
    atualizadorAtual = function () { return atualizarObra().catch(function () {}); };
    ativarPuxar(eu, atualizarObra);
    if (desatualizada) atualizadorAtual();
  }

  /* Um ZIP por capítulo, em Download/Baixador/ZIPs/<obra>/ (obra privada: dentro do app, nunca em Downloads) (nativo: direto no armazenamento, sem passar pela memória). */
  /* Progresso dos downloads nativos: cada download tem o seu id (o APK usa 'apk', o capítulo usa o caminho/rel) e o evento 'progresso' traz esse id.
     Antes havia UM callback global: com o APK e capítulos baixando juntos, a % de um aparecia na barra do outro (16%, 88%, 55%, 0%…). */
  var ouvindoProgresso = false, progressos = new Map();
  function garantirOuvinte(SZ) { if (!ouvindoProgresso) { ouvindoProgresso = true; SZ.addListener('progresso', function (ev) { var f = progressos.get(ev.id); if (f) f(ev.recebido, ev.total); }); } }
  function seguirProgresso(id, fn) { if (fn) progressos.set(id, fn); }
  function soltarProgresso(id, fn) { if (fn && progressos.get(id) === fn) progressos.delete(id); }
  async function salvarZip(obra, c, sinal, prg) {
    var conf = cfg(), nome = (obra.nome + ' - ' + (c.rotulo || 'capitulo') + '.zip');
    var SZ = plugin('SalvarZip');
    if (SZ) {
      garantirOuvinte(SZ);
      seguirProgresso(c.rel, prg);
      if (sinal) sinal.addEventListener('abort', function () { try { SZ.cancelar({ id: c.rel }); } catch (_) {} });   // cancelar na tela também cancela o download nativo
      try { await SZ.salvar({ url: conf.base + '/api/app/exportar?rel=' + enc(c.rel) + SUFIXO_COMPACTO(), headers: Object.assign({ Authorization: 'Bearer ' + conf.chave }, cabPriv()), pasta: obra.nome, tipo: 'zip', privada: ePrivada(obra.nome), nome: nome, id: c.rel }); }
      finally { soltarProgresso(c.rel, prg); }
      return;
    }
    var blob = await baixarBlob('/api/app/exportar?rel=' + enc(c.rel) + SUFIXO_COMPACTO(), prg, sinal);     // fora do app (teste no navegador): download comum
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nome; document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 10000);
  }

  /* TXT das falas traduzidas (id + tradução, na ordem original): arquivo em Download/Baixador/TXT/<obra>/ (privada: dentro do app). */
  async function salvarTxt(obraNome, c, original) {
    var nome = obraNome + ' - ' + (c.rotulo || 'capitulo') + (original ? ' (original e traducao)' : '') + '.txt';
    var SZ = plugin('SalvarZip'), rota = '/api/app/txt?rel=' + enc(c.rel) + (original ? '&original=1' : '');
    if (SZ) {
      var conf = cfg();
      return SZ.salvar({ url: conf.base + rota, headers: Object.assign({ Authorization: 'Bearer ' + conf.chave }, cabPriv()), pasta: obraNome, tipo: 'txt', privada: ePrivada(obraNome), nome: nome, id: 'txt:' + c.rel });
    }
    var blob = await baixarBlob(rota, null, null);                         // fora do app (navegador): download comum
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nome; document.body.append(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 10000);
  }
  async function pedirTxt(obraNome, c, original) {
    try { await salvarTxt(obraNome, c, original); aviso('TXT salvo' + (ePrivada(obraNome) ? ' (privado, dentro do app)' : ' em Download/Baixador/TXT') + '. Veja em Ajustes › Arquivos salvos.'); }
    catch (e) { var m = mensagemErro(e); aviso(/404/.test(String(e && e.message || e)) ? 'Tradução ainda não concluída: sem TXT.' : m); }
  }

  /* Tela "Arquivos salvos": o que o app gravou em Download/Baixador (e, com a área privada aberta, a pasta privada do app). */
  async function telaArquivos(eu) {
    var tela = $('tela'), SZ = plugin('SalvarZip'); marcarAba('ajustes'); tela.replaceChildren(cabTela('Arquivos salvos', 'ZIPs e TXTs gravados neste celular'));
    var voltar = el('a', 'btn', 'Voltar'); voltar.href = '#/ajustes';
    if (!SZ) { tela.append(el('p', 'nota', 'Disponível só no app do Android.'), voltar); return; }
    var info = el('p', 'nota', 'Pasta pública: Download/Baixador/ZIPs e Download/Baixador/TXT (aparece no app Arquivos). Obras privadas ficam dentro do app.');
    var abrirP = el('button', 'btn suave', 'Abrir app Arquivos'); abrirP.style.margin = '12px 0 16px'; abrirP.type = 'button';
    abrirP.addEventListener('click', function () { SZ.abrirPasta().catch(function (e) { aviso(mensagemErro(e)); }); });
    var ul = el('ul', 'lista'); tela.append(info, abrirP, ul, voltar);
    try { await SZ.prepararPasta(); } catch (e) { info.textContent += ' (Aviso: ' + mensagemErro(e) + ')'; }
    var itens = [];
    try { itens = (await SZ.listar({ privada: false })).arquivos || []; if (areaAberta()) itens = itens.concat((await SZ.listar({ privada: true })).arquivos || []); }
    catch (e) { ul.append(vazio('Não consegui listar', mensagemErro(e))); return; }
    if (!vivo(eu)) return;
    if (!itens.length) { ul.append(vazio('Nenhum arquivo salvo ainda', 'Salve um ZIP ou TXT de um capítulo traduzido e ele aparece aqui.')); return; }
    itens.sort(function (a, b) { return b.data - a.data; });
    itens.forEach(function (f) {
      var li = el('li', 'item arq'), t = el('div', 'arq-corpo'), ref = { uri: f.uri, caminho: f.caminho, nome: f.nome };
      t.append(el('strong', '', f.nome), el('span', 'nota', f.obra + ' · ' + f.tipo.toUpperCase() + ' · ' + Math.max(1, Math.round(f.bytes / 1024)) + ' KB' + (f.privada ? ' · privado' : '')));
      var ac = el('div', 'acoes');
      function bt(rot, fn) { var b = el('button', 'btn', rot); b.type = 'button'; b.addEventListener('click', function () { fn(ref).then(function () { if (rot === 'Copiar') aviso('Texto copiado.'); }, function (e) { aviso(mensagemErro(e)); }); }); ac.append(b); }
      bt('Abrir', function (r) { return SZ.abrir(r); });
      if (f.tipo === 'txt') bt('Copiar', function (r) { return SZ.copiarTexto(r); });
      bt('Compartilhar', function (r) { return SZ.compartilhar(r); });
      li.append(el('span', 'arq-ic', f.tipo.toUpperCase()), t, ac); ul.append(li);
    });
  }

  /* ---------------- telas: obras baixadas (offline) ---------------- */
  /* Capítulos que continuam baixados no celular mas já não estão no notebook (a pessoa apaga lá o que já leu): avisa e pergunta se apaga aqui.
     Só vale para obra que o notebook ainda lista (inclusive sem capítulos): obra que não aparece pode estar só privada/fechada, então nunca é apagada por palpite. */
  async function acharExtras() {
    var j = await (await fetchAuth('/api/biblioteca', { limite: 12000, tentativas: 1 })).json();
    var no = {}; (j.obras || []).forEach(function (o) { no[o.nome] = (o.capitulos || []).map(function (c) { return c.rel; }); });
    var ocultas = areaAberta() ? [] : nomesPrivados();
    return (await todos('caps')).filter(function (c) { return no[c.obra] && ocultas.indexOf(c.obra) < 0 && no[c.obra].indexOf(c.id) < 0; });
  }
  async function avisoExtras(eu, tela) {
    if (!cfg() || navigator.onLine === false) return;
    var extras; try { extras = await acharExtras(); } catch (_) { return; }              // sem notebook ou sem rede: não há o que comparar
    if (!extras.length || !vivo(eu) || tela.querySelector('.aviso-extras')) return;
    var ign = []; try { ign = JSON.parse(sessionStorage.getItem('extras-ignorados') || '[]'); } catch (_) {}
    extras = extras.filter(function (c) { return ign.indexOf(c.id) < 0; }); if (!extras.length) return;
    var cx = el('div', 'aviso-extras'), n = extras.length;
    cx.append(el('p', '', n + (n === 1 ? ' capítulo baixado no celular não está mais no notebook' : ' capítulos baixados no celular não estão mais no notebook') + ' (você apagou lá).'));
    var acoes = el('div', 'acoes'), apagar = el('button', 'btn principal', 'Apagar do celular'), manter = el('button', 'btn', 'Manter por enquanto');
    apagar.type = manter.type = 'button';
    apagar.addEventListener('click', async function () {
      var lista = extras.slice(0, 8).map(function (c) { return '• ' + c.obra + ' — ' + (c.rotulo || c.titulo || c.id); }).join('\n') + (n > 8 ? '\n… e mais ' + (n - 8) + '.' : '');
      if (!(await Dialogo.confirmar('Apagar ' + n + (n === 1 ? ' capítulo' : ' capítulos') + ' do celular? Eles não estão mais no notebook.\n\n' + lista, { titulo: 'Apagar do celular', ok: 'Apagar', perigo: true }))) return;
      try { for (var i = 0; i < extras.length; i++) await apagarCapitulo(extras[i].id); await limparObrasVazias(); } catch (e) { return Dialogo.avisar(mensagemErro(e), { titulo: 'Apagar do celular' }); }
      aviso(n + (n === 1 ? ' capítulo apagado.' : ' capítulos apagados.')); rotear();
    });
    manter.addEventListener('click', function () { try { sessionStorage.setItem('extras-ignorados', JSON.stringify(ign.concat(extras.map(function (c) { return c.id; })))); } catch (_) {} cx.remove(); });
    acoes.append(apagar, manter); cx.append(acoes); tela.prepend(cx);
  }
  async function telaBaixadas(eu) {
    var tela = $('tela'); marcarAba('baixadas');
    var obras = await todos('obras'), caps = await todos('caps'); if (!vivo(eu)) return;
    var ocultas = areaAberta() ? [] : nomesPrivados();
    obras = obras.filter(function (o) { return ocultas.indexOf(o.nome) < 0; }); caps = caps.filter(function (c) { return ocultas.indexOf(c.obra) < 0; });
    tela.replaceChildren(); avisoAtualizacao(eu, tela); avisoExtras(eu, tela);
    if (!obras.length) {
      tela.append(vazio('Nada baixado ainda', 'Na aba Notebook, abra uma obra, marque os capítulos e toque em “Baixar para ler offline”.'));
      return;
    }
    obras.sort(function (a, b) { return a.nome.localeCompare(b.nome, 'pt', { sensitivity: 'base' }); });
    var nTrTotal = caps.filter(function (c) { return c.traduzido; }).length, st = el('div', 'stats'); st.style.marginBottom = '18px';
    st.append(stat(obras.length, obras.length === 1 ? 'obra' : 'obras'), stat(caps.length, caps.length === 1 ? 'capítulo' : 'capítulos'), stat(nTrTotal, nTrTotal === 1 ? 'traduzido' : 'traduzidos'));
    tela.append(cabTela('Baixadas no celular', 'Leitura sem internet.'), st);
    var grade = el('div', 'capas');
    obras.forEach(function (o) {
      var meus = caps.filter(function (c) { return c.obra === o.nome; }), tr = meus.filter(function (c) { return c.traduzido; }).length;
      grade.append(cartaoObra('#/obra/' + enc(o.nome), o.nome, o.capa, meus.length + ' cap. · ' + tr + ' traduzido' + (tr === 1 ? '' : 's') + ' · ' + meus.reduce(function (s, c) { return s + c.paginas; }, 0) + ' pág.', meus.length ? tr / meus.length : 0, '').a);
    });
    tela.append(grade);
  }

  async function telaObra(eu, nome) {
    var tela = $('tela'); marcarAba('baixadas');
    var caps = ordenar((await todos('caps')).filter(function (c) { return c.obra === nome; })).reverse(); if (!vivo(eu)) return;
    reconhecerLidos(caps);
    tela.replaceChildren();
    if (!caps.length) { location.hash = '#/baixadas'; return; }
    var excluir = el('button', 'btn perigo', 'Excluir obra'); excluir.type = 'button';
    excluir.addEventListener('click', async function () {
      if (!(await Dialogo.confirmar('Só as cópias baixadas são apagadas; o notebook não é afetado.', { titulo: 'Excluir “' + nome + '” do celular?', ok: 'Excluir', perigo: true }))) return;
      for (var i = 0; i < caps.length; i++) await apagarCapitulo(caps[i].id);
      await limparObrasVazias(); aviso('Obra excluída do celular.'); location.hash = '#/baixadas';
    });
    var cab = el('div', 'obra-cab'), info = el('div', 'obra-info'), nTr = caps.filter(function (c) { return c.traduzido; }).length;
    var obraSalva = (await todos('obras')).find(function (o) { return o.nome === nome; });
    var capaEl = capaObra(nome, obraSalva && obraSalva.capa), imgCapa = capaEl.querySelector('img'), st = el('div', 'stats');
    cab.style.setProperty('--cor', corObra(nome)); if (imgCapa) cab.style.setProperty('--capa-fundo', 'url("' + imgCapa.src + '")');
    st.append(stat(caps.length, caps.length === 1 ? 'capítulo' : 'capítulos'), stat(nTr, nTr === 1 ? 'traduzido' : 'traduzidos'), stat('no celular', ''));
    st.lastChild.replaceChildren(el('b', '', '✓'), el('span', '', 'offline'));
    info.append(el('h1', '', nome), st); cab.append(capaEl, info);
    var filtro = 'todos', sel = null, ul = el('ul', 'lista'), barra = el('div', 'ferramentas'); ul.style.setProperty('--cor', corObra(nome));
    var seg = segmentos([{ id: 'todos', texto: 'Todos ' + caps.length }, { id: 'trad', texto: 'Traduzidos ' + nTr }], filtro, function (f) { filtro = f; desenhar(); });
    function desenhar() {
      ul.replaceChildren();
      var vis = caps.filter(function (c) { return filtro === 'todos' || c.traduzido; });
      if (!vis.length) ul.append(vazio('Nenhum capítulo traduzido', 'Baixe capítulos traduzidos na aba Notebook.'));
      desenharBarra(vis);
      vis.forEach(function (c) {
        if (sel) {                                              // modo seleção: marcar capítulos para excluir juntos
          var li0 = el('li', 'item'), lb = el('label', 'cap sel'), cx = el('input'); cx.type = 'checkbox'; cx.checked = sel.has(c.id); 
          cx.addEventListener('change', function () { if (cx.checked) sel.add(c.id); else sel.delete(c.id); desenharBarra(vis); });
          var tx = el('span', 'cap-t', c.rotulo || c.id), corpoSel = el('span', 'sel-corpo'); corpoSel.append(tx);
          if (lidoLocal(c.id, c.paginas)) { var sl = el('span', 'cap-s'); sl.append(chip('Lido', 'lido')); corpoSel.append(sl); }
          lb.append(cx, corpoSel); li0.append(lb); ul.append(li0); return;
        }
        var li = el('li', 'item'); var a = el('a', 'cap'); a.href = 'leitor.html?c=' + enc(c.id);
        var pos = lembrar('pos:' + c.id), s = el('span', 'cap-s');
        s.append(el('span', '', c.paginas + ' pág.'), !c.traduzido ? chip('Só original') : c.traducaoCompleta === false ? chip('Tradução parcial', 'aviso') : chip('Traduzido', 'ok'));
        if (lidoLocal(c.id, c.paginas)) s.append(chip('Lido', 'lido')); else if (pos) s.append(el('span', '', 'parou na pág. ' + (Number(pos) + 1)));
        a.append(el('span', 'cap-t', c.rotulo || c.id), s);
        var x = el('button', 'acao perigo'); x.type = 'button'; x.append(icone('lixo')); x.setAttribute('aria-label', 'Excluir ' + (c.rotulo || c.id)); x.title = 'Excluir este capítulo do celular';
        x.addEventListener('click', async function () {
          if (!(await Dialogo.confirmar('A cópia baixada será apagada; o notebook não é afetado.', { titulo: 'Excluir “' + (c.rotulo || c.id) + '”?', ok: 'Excluir', perigo: true }))) return;
          await apagarCapitulo(c.id); await limparObrasVazias(); aviso('Capítulo excluído.'); rotear();
        });
        li.append(a, x); ul.append(li);
      });
    }
    function desenharBarra(vis) {
      barra.replaceChildren();
      if (!sel) {
        var b0 = el('button', 'btn'); b0.type = 'button'; rot(b0, 'selecionar', 'Selecionar capítulos'); b0.addEventListener('click', function () { sel = new Set(); desenhar(); });
        var lidos = caps.filter(function (c) { return lidoLocal(c.id, c.paginas); }), bL = el('button', 'btn perigo'); bL.type = 'button';
        rot(bL, 'lixo', 'Excluir lidos' + (lidos.length ? ' (' + lidos.length + ')' : '')); bL.disabled = !lidos.length;
        bL.addEventListener('click', async function () {
          var nomes = lidos.map(function (c) { return c.rotulo || c.id; }), resumo = nomes.length > 8 ? nomes.slice(0, 8).join(', ') + ' … e mais ' + (nomes.length - 8) : nomes.join(', ');
          if (!(await Dialogo.confirmar(resumo + '\nSó as cópias baixadas são apagadas; os capítulos não lidos e o notebook não são afetados.', { titulo: 'Excluir ' + lidos.length + (lidos.length === 1 ? ' capítulo lido' : ' capítulos lidos') + ' do celular?', ok: 'Excluir', perigo: true }))) return;
          for (var i = 0; i < lidos.length; i++) await apagarCapitulo(lidos[i].id);
          await limparObrasVazias(); aviso(lidos.length + (lidos.length === 1 ? ' capítulo lido excluído.' : ' capítulos lidos excluídos.')); rotear();
        });
        var par = el('div', 'ferr-botoes'); par.append(b0, bL); barra.append(par); return;
      }
      var n = sel.size, todos = vis.length > 0 && vis.every(function (c) { return sel.has(c.id); });
      var bt = el('button', 'btn', todos ? 'Limpar' : 'Selecionar todos'); bt.type = 'button'; bt.addEventListener('click', function () { if (todos) vis.forEach(function (c) { sel.delete(c.id); }); else vis.forEach(function (c) { sel.add(c.id); }); desenhar(); });
      var bx = el('button', 'btn perigo', n ? 'Excluir ' + n : 'Excluir'); bx.type = 'button'; bx.disabled = !n;
      bx.addEventListener('click', async function () {
        var ids = Array.from(sel), nomes = caps.filter(function (c) { return sel.has(c.id); }).map(function (c) { return c.rotulo || c.id; });
        var resumo = nomes.length > 8 ? nomes.slice(0, 8).join(', ') + ' … e mais ' + (nomes.length - 8) : nomes.join(', ');
        if (!(await Dialogo.confirmar(resumo + '\nSó as cópias baixadas são apagadas; os outros capítulos e o notebook não são afetados.', { titulo: 'Excluir ' + ids.length + (ids.length === 1 ? ' capítulo' : ' capítulos') + ' do celular?', ok: 'Excluir', perigo: true }))) return;
        for (var i = 0; i < ids.length; i++) await apagarCapitulo(ids[i]);
        await limparObrasVazias(); aviso(ids.length + (ids.length === 1 ? ' capítulo excluído.' : ' capítulos excluídos.')); rotear();
      });
      var bc = el('button', 'btn', 'Cancelar'); bc.type = 'button'; bc.addEventListener('click', function () { sel = null; desenhar(); });
      var ln = el('div', 'ferr-linha'), tres = el('div', 'ferr-botoes tres'); ln.append(el('span', 'nota', n + ' selecionado' + (n === 1 ? '' : 's'))); tres.append(bt, bx, bc); barra.append(ln, tres);
    }
    desenhar();
    tela.append(voltarPara('#/baixadas', 'Baixadas'), cab, seg, barra, ul, el('div', 'rodape-obra')); tela.lastChild.append(btnPrivada(nome, function (priv) { if (priv && !areaAberta()) location.hash = '#/baixadas'; else rotear(); }), excluir);
  }

  /* ---------------- atualização do app (o notebook busca o APK novo no GitHub e entrega; o Android pede a confirmação) ---------------- */
  var atualizacaoNova = null;                                   // {versao, nome, tamanho} quando há APK mais novo que este
  function versaoInstalada() { var m = /(\d+)\s*$/.exec(String(window.APP_VERSAO || '')); return m ? parseInt(m[1], 10) : null; }
  /* O app consulta o GitHub direto (repositório público; o nome vem do build: window.APP_REPO) e só recorre ao notebook se o GitHub
     não responder ou o app não souber o repositório (versão de desenvolvimento, ou repositório privado → 404). */
  function repoDoApp() { var r = String(window.APP_REPO || ''); return /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(r) ? r : ''; }
  async function consultarGithub() {
    var repo = repoDoApp(); if (!repo) return null;
    var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, 15000);
    try {
      var r = await fetch('https://api.github.com/repos/' + repo + '/releases/tags/apk-latest', { headers: { Accept: 'application/vnd.github+json' }, signal: ctl.signal, cache: 'no-store' });
      if (!r.ok) return null;
      var d = await r.json(), asset = (d.assets || []).filter(function (a) { return a.name === 'BaixadorLeitor.apk'; })[0], m = /(\d+)\s*$/.exec(String(d.name || '').trim());
      var url = asset && String(asset.browser_download_url || '');
      if (!asset || !m || url.indexOf('https://github.com/' + repo + '/releases/download/') !== 0) return { disponivel: false, motivo: 'A release do GitHub não tem o APK esperado.' };
      return { disponivel: true, versao: parseInt(m[1], 10), nome: String(d.name), tamanho: Number(asset.size) || 0, direto: url };
    } catch (_) { return null; } finally { clearTimeout(t); }
  }
  async function verificarAtualizacao() {
    var j = await consultarGithub(), atual = versaoInstalada();
    if (!j) {
      if (!cfg()) return { novo: false, motivo: 'Não consegui consultar o GitHub (sem internet?). Conecte ao notebook para procurar por ele.' };
      var r = await fetchAuth('/api/app/atualizacao', { limite: 45000 }); j = await r.json();
    }
    if (!j.disponivel) return { novo: false, motivo: j.motivo || 'Sem informação de atualização.' };
    var novo = atual !== null && j.versao > atual;
    atualizacaoNova = novo ? j : null;
    return { novo: novo, info: j, atual: atual };
  }
  async function instalarAtualizacao(aoProgredir) {
    var SZ = plugin('SalvarZip'), conf = cfg() || {};
    if (!SZ || !SZ.instalarApk) throw new Error('A instalação só funciona no app instalado no celular.');
    garantirOuvinte(SZ); seguirProgresso('apk', aoProgredir);
    try {
      if (atualizacaoNova && atualizacaoNova.direto) await SZ.instalarApk({ url: atualizacaoNova.direto, headers: {}, id: 'apk' });   // direto do GitHub (público)
      else await SZ.instalarApk({ url: conf.base + '/api/app/apk', headers: { Authorization: 'Bearer ' + conf.chave }, id: 'apk' });
    }
    catch (e) {
      if (e && (e.message === 'permissao' || e === 'permissao')) throw new Error('Libere “Instalar apps desconhecidos” para o Baixador Leitor na tela que abriu, volte ao app e toque em Baixar e instalar de novo.');
      if (e && e.code === 'ASSINATURA') throw new Error(e.message + '\n\nPara atualizar sem apagar nada, o APK precisa ser assinado com a MESMA chave do app instalado: no GitHub, cadastre em KEYSTORE_BASE64 a chave original (o arquivo chave-apk.base64.txt guardado) e compile de novo. Se essa chave foi perdida, o Android só aceita o app novo depois de desinstalar o atual (as obras baixadas no celular se perdem; as do notebook continuam).');
      throw e;
    } finally { soltarProgresso('apk', aoProgredir); }
  }
  var atualizando = { ativo: false, rec: 0, tot: 0, msg: '', ok: false, pintar: null };
  function emAjustes() { return /^#\/ajustes/.test(location.hash); }
  async function iniciarInstalacao() {
    if (atualizando.ativo) return;                                          // um download por vez (o nativo apaga o APK anterior ao começar)
    var direto = atualizacaoNova && atualizacaoNova.direto;
    Object.assign(atualizando, { ativo: true, rec: 0, tot: 0, ok: false, msg: direto ? 'Baixando o APK do GitHub…' : 'O notebook está buscando o APK no GitHub (só na primeira vez) e enviando ao celular…' });
    if (atualizando.pintar) atualizando.pintar();
    try {
      await instalarAtualizacao(function (rec, tot) { atualizando.rec = rec; atualizando.tot = tot; atualizando.msg = 'Baixando… ' + (tot ? Math.round(rec / tot * 100) + '%' : mb(rec)); if (atualizando.pintar) atualizando.pintar(); });
      atualizando.ok = true; atualizando.msg = 'Pronto: confirme “Atualizar” na tela do Android. Suas obras baixadas continuam no celular.';
    } catch (e) { atualizando.ok = false; atualizando.msg = mensagemErro(e); }
    finally { atualizando.ativo = false; if (atualizando.pintar) atualizando.pintar(); if (!emAjustes()) aviso(atualizando.msg); }   // fora de Ajustes: avisa o resultado
  }
  function blocoAtualizacao() {
    var b = el('section', 'bloco'); b.append(blocoTit('atualizar', 'Atualização do app'));
    var inst = versaoInstalada();
    b.append(el('p', 'nota', 'Versão instalada: ' + (inst === null ? 'de desenvolvimento' : window.APP_VERSAO) + '. Para ter uma versão nova: compile no GitHub (Actions → Compilar APK) e depois toque aqui. O app consulta o GitHub direto (só precisa de internet); o notebook só é usado se o GitHub não responder.'));
    var res = el('p', 'msg'); res.setAttribute('role', 'status');
    var linha = el('div', 'linha'), procurar = el('button', 'btn', 'Procurar atualização'); procurar.type = 'button';
    var instalar = el('button', 'btn principal', 'Baixar e instalar'); instalar.type = 'button'; instalar.hidden = true;
    var prog = el('progress'); prog.hidden = true; prog.max = 1; prog.value = 0;
    function mostrarNova(j) { instalar.hidden = false; instalar.textContent = 'Baixar e instalar a versão ' + j.versao + (j.tamanho ? ' (' + mb(j.tamanho) + ')' : ''); res.className = 'msg ok'; res.textContent = 'Há uma versão nova: ' + (j.nome || j.versao) + '.'; }
    if (atualizacaoNova) mostrarNova(atualizacaoNova);
    procurar.addEventListener('click', async function () {
      if (!cfg() && !repoDoApp()) { res.className = 'msg'; res.textContent = 'Conecte ao notebook primeiro.'; return; }
      procurar.disabled = true; instalar.hidden = true; res.className = 'msg'; res.textContent = 'Consultando o GitHub…';
      try {
        var r = await verificarAtualizacao();
        if (r.novo) mostrarNova(r.info);
        else if (r.motivo) { res.textContent = r.motivo; }
        else { res.className = 'msg ok'; res.textContent = r.atual === null ? 'Versão de desenvolvimento: não dá para comparar. Última no GitHub: ' + r.info.nome + '.' : 'Você já está na versão mais recente (' + r.info.nome + ').'; }
      } catch (e) { res.className = 'msg'; res.textContent = mensagemErro(e); } finally { procurar.disabled = false; }
    });
    /* A instalação vive fora desta tela (estado em `atualizando`): sair de Ajustes não interrompe o download, e ao voltar o progresso reaparece. */
    function pintar() {
      var ativo = atualizando.ativo; procurar.disabled = instalar.disabled = ativo; prog.hidden = !ativo;
      if (ativo) { prog.max = atualizando.tot || 1; prog.value = atualizando.tot ? atualizando.rec : 0; instalar.hidden = false; }
      if (atualizando.msg) { res.className = 'msg' + (atualizando.ok ? ' ok' : ''); res.textContent = atualizando.msg; }
    }
    atualizando.pintar = pintar; if (atualizando.ativo || atualizando.msg) pintar();
    instalar.addEventListener('click', function () { iniciarInstalacao(); });
    linha.append(procurar, instalar); b.append(res, prog, linha);
    return b;
  }

  /* ---------------- tela: ajustes ---------------- */
  function mb(n) { return n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.round(n / 1e6) + ' MB'; }
  async function telaAjustes(eu) {
    var tela = $('tela'); marcarAba('ajustes'); tela.replaceChildren(cabTela('Ajustes', 'Conexão, privacidade e armazenamento'));
    var c = cfg();
    var bConexao = el('section', 'bloco'); bConexao.append(blocoTit('wifi', 'Notebook'));
    bConexao.append(el('p', 'nota', c ? 'Conectado a ' + nomeHost(c.base) : 'Não conectado.'));
    var res = el('p', 'msg'); res.setAttribute('role', 'status');
    var linha = el('div', 'linha');
    if (c) {
      var testar = el('button', 'btn', 'Testar conexão'); testar.type = 'button';
      testar.addEventListener('click', async function () {
        testar.disabled = true; res.className = 'msg'; res.textContent = 'Testando…'; var t0 = Date.now();
        try { var r = await fetchAuth('/api/app/ping', { limite: 15000 }), j = await r.json(); res.className = 'msg ok'; res.textContent = 'OK: notebook respondeu em ' + (Date.now() - t0) + ' ms.'; }
        catch (e) { res.className = 'msg'; res.textContent = mensagemErro(e); } finally { testar.disabled = false; }
      });
      var desc = el('button', 'btn perigo', 'Desconectar'); desc.type = 'button';
      desc.addEventListener('click', async function () { if (!(await Dialogo.confirmar('As obras já baixadas continuam no celular.', { titulo: 'Desconectar deste notebook?', ok: 'Desconectar' }))) return; esquecerCfg(); presenca(true); cacheOnline = null; try { sessionStorage.removeItem('baixador-online'); } catch (_) {} setEstado(false, ''); aviso('Desconectado.'); rotear(); });
      linha.append(testar, desc);
    }
    var par = el('a', 'btn' + (c ? '' : ' principal'), c ? 'Parear de novo' : 'Conectar'); par.href = '#/conectar'; linha.append(par);
    bConexao.append(res, linha);

    var bArq = el('section', 'bloco'); bArq.append(blocoTit('pasta', 'Arquivos salvos'), el('p', 'nota', 'ZIPs e TXTs salvos em Download/Baixador. Obras privadas ficam dentro do app.'));
    var vArq = el('a', 'btn', 'Ver arquivos salvos'); vArq.href = '#/arquivos'; bArq.append(vArq);
    var bArm = el('section', 'bloco'); bArm.append(blocoTit('dados', 'Armazenamento'));
    var uso = el('p', 'nota', 'Calculando…'); bArm.append(uso);
    try {
      var e = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null, a = await window.Armazem.info();
      uso.textContent = e ? 'Em uso pelo app: ' + mb((e.usage || 0) + (a ? a.usado : 0)) + '.' + (a ? ' Livre no aparelho: ' + mb(a.livre) + '.' : '') : 'O sistema não informa o uso.';
    } catch (_) { uso.textContent = 'O sistema não informa o uso.'; }
    if (window.Armazem.ativo()) bArm.append(await blocoMigracao());

    var bComp = el('section', 'bloco'); bComp.append(blocoTit('imagem', 'Qualidade dos downloads'));
    var cb = el('input'); cb.type = 'checkbox'; cb.checked = lembrar('compacto') === '1'; cb.addEventListener('change', function () { guardar('compacto', cb.checked ? '1' : '0'); });
    var rot = el('label', 'linha'); rot.append(cb, document.createTextNode(' Imagens compactadas (menores, qualidade um pouco menor)'));
    bComp.append(rot, el('p', 'nota', 'Vale para os próximos downloads. As imagens do notebook nunca são alteradas; desligado, vem o original.'));
    var bDados = el('section', 'bloco'); bDados.append(blocoTit('livro', 'Obras baixadas'));
    var l2 = el('div', 'linha');
    var imp = el('button', 'btn', 'Importar ZIP do celular'); imp.type = 'button'; imp.title = 'Para ZIPs salvos em Download/Baixador (ou enviados por outro meio)';
    imp.addEventListener('click', function () { $('arquivos').click(); });
    var apagar = el('button', 'btn perigo', 'Apagar todas as baixadas'); apagar.type = 'button';
    apagar.addEventListener('click', async function () {
      if (!(await Dialogo.confirmar('O notebook não é afetado.', { titulo: 'Apagar TODAS as obras baixadas deste celular?', ok: 'Apagar tudo', perigo: true }))) return;
      window.Armazem.parar(); await window.Armazem.apagarTudo(); aviso('Tudo apagado.'); rotear();
    });
    l2.append(imp, apagar); bDados.append(el('p', 'nota', 'Os ZIPs salvos em Download/Baixador não são apagados por aqui.'), l2);

    var bPriv = el('section', 'bloco'); bPriv.append(blocoTit('cadeado', 'Área privada'));
    var stPriv = el('p', 'nota'), btPriv = el('button', 'btn', 'Abrir área privada'); btPriv.type = 'button';
    function pintarPriv() {
      var a = areaAberta(); btPriv.textContent = a ? 'Fechar área privada' : 'Abrir área privada';
      stPriv.textContent = a ? 'Aberta. Fecha sozinha em até ' + PRIV_MIN + ' minutos.' : 'Fechada: as obras privadas ficam ocultas' + (lembrar('privado-hash') ? '. Abre também sem internet.' : '. Abra uma vez com internet para também abrir sem ela.');
    }
    btPriv.addEventListener('click', async function () {
      try {
        if (areaAberta()) { if (tokenPriv()) { try { await fetchAuth('/api/app/privado/fechar', { metodo: 'POST', corpo: '{}', tentativas: 1 }); } catch (_) {} } limparPrivado(); pintarPriv(); return aviso('Área privada fechada.'); }
        if (await abrirArea()) { pintarPriv(); aviso('Área privada aberta.'); }
      } catch (e) { Dialogo.avisar(mensagemErro(e), { titulo: 'Área privada' }); }
    });
    pintarPriv(); bPriv.append(stPriv, btPriv);
    var bSobre = el('section', 'bloco'); bSobre.append(blocoTit('info', 'Sobre'));
    bSobre.append(el('p', 'nota', 'Versão ' + (window.APP_VERSAO === '__VERSAO__' ? 'de desenvolvimento' : window.APP_VERSAO) + '.'));
    var SZi = plugin('SalvarZip');
    if (SZi && SZi.infoApp) { var linhaApp = el('p', 'nota', ''); bSobre.append(linhaApp); SZi.infoApp().then(function (i) { linhaApp.textContent = 'Pacote ' + i.pacote + ' · versionCode ' + i.versionCode + ' · chave de assinatura ' + (i.assinatura || 'desconhecida') + '.'; }, function () {}); }
    bSobre.append(el('p', 'nota', 'Fora de casa: deixe o Tailscale ligado no celular e o notebook ligado, conectado e sem suspender.'));
    var bLeitor = null;
    if (window.Armazem.ativo()) {                                              // só no aplicativo: no navegador há um leitor só
      bLeitor = el('section', 'bloco'); bLeitor.append(blocoTit('livro', 'Leitor padrão'));
      [['nativo', ' Nativo (padrão)'], ['webview', ' WebView (leitor antigo)']].forEach(function (op) {
        var r = el('input'); r.type = 'radio'; r.name = 'leitor'; r.value = op[0]; r.checked = (lembrar('leitor') === 'webview') === (op[0] === 'webview');
        r.addEventListener('change', function () { guardar('leitor', op[0]); });
        var l = el('label', 'linha'); l.append(r, document.createTextNode(op[1])); bLeitor.append(l);
      });
      bLeitor.append(el('p', 'nota', 'Capítulos que o nativo não lê (não baixados ou no formato antigo) continuam abrindo no WebView.'));
    }
    if (vivo(eu)) tela.append.apply(tela, [bConexao, blocoAtualizacao(), bLeitor, bPriv, bArq, bArm, bComp, bDados, bSobre].filter(Boolean));
  }

  /* ---------------- tarefas: comandos para o notebook ----------------
     O celular só PEDE; o notebook confere se está livre, executa, informa o andamento e cancela de verdade. Pedido sem notebook (desligado/sem rede) fica
     na fila deste celular e vai sozinho quando ele voltar; o id do pedido impede que o mesmo comando rode duas vezes. */
  var CMD = window.Comandos, CH_CMD = 'cmd-fila';
  function filaLocal() { try { var l = JSON.parse(localStorage.getItem(CH_CMD) || '[]'); return Array.isArray(l) ? l : []; } catch (_) { return []; } }
  function salvarFilaLocal(l) { try { localStorage.setItem(CH_CMD, JSON.stringify(l)); } catch (_) {} }
  function indisponivel(e) { return !!e && (TRANSITORIOS[e.codigo] || e.codigo === 'DNS'); }
  async function postCmd(caminho, corpo) {
    var r = await fetchAuth(caminho, { metodo: 'POST', corpo: JSON.stringify(corpo), tentativas: 1, limite: 15000, tudo: true }), j = null;
    try { j = await r.json(); } catch (_) {}
    return { status: r.status, j: j || {} };
  }
  async function estadoComandos() { var r = await fetchAuth('/api/app/comandos', { limite: 10000, tentativas: 1 }); return r.json(); }

  var enviandoFila = false;
  async function enviarFilaLocal() {
    if (enviandoFila || !cfg() || navigator.onLine === false) return;
    var l = filaLocal(); if (!l.length) return;
    enviandoFila = true;
    try {
      var remoto = (await estadoComandos()).comandos || [];
      l = CMD.podar(l, remoto);
      var env = CMD.paraEnviar(l, remoto, areaAberta());
      for (var i = 0; i < env.length; i++) {
        var c = env[i], r = await postCmd('/api/app/comandos', { id: c.id, tipo: c.tipo, params: c.params, quando: 'fila' });
        if (r.status === 200 || (r.status === 409 && r.j.comando)) c.enviado = true;               // o notebook tem o pedido (mesmo id = mesmo comando)
        else if (r.status === 404) c.erro = 'A obra não foi achada no notebook (ou é privada e a área privada está fechada).';
        else if (r.status === 400 || r.status === 422 || r.status === 409) c.erro = r.j.erro || 'O notebook recusou o pedido.';
        else break;                                                                                  // 429/503: tenta de novo mais tarde
      }
      salvarFilaLocal(l);
    } catch (_) { /* sem notebook agora: o pedido continua guardado */ } finally { enviandoFila = false; }
  }
  setInterval(function () { if (filaLocal().length) enviarFilaLocal(); }, 20000);
  window.addEventListener('online', enviarFilaLocal);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) enviarFilaLocal(); });

  function guardarLocal(c) { var l = filaLocal(); l.push(c); salvarFilaLocal(l); }

  /* Pede uma tarefa: tenta agora; ocupado → oferece a fila do notebook; notebook fora do ar → oferece guardar neste celular. */
  async function pedirTarefa(tipo, params, privada) {
    var c = CMD.criar(tipo, params, privada), r;
    try { r = await postCmd('/api/app/comandos', { id: c.id, tipo: c.tipo, params: c.params, quando: 'agora' }); }
    catch (e) {
      if (!indisponivel(e)) { await Dialogo.avisar(mensagemErro(e), { titulo: 'Tarefa' }); return false; }
      if (await Dialogo.confirmar('O notebook não respondeu (desligado, dormindo ou sem rede). O pedido fica guardado neste celular e vai sozinho quando ele voltar.', { titulo: 'Guardar na fila do celular?', ok: 'Guardar' })) { guardarLocal(c); aviso('Pedido guardado. Veja em Tarefas.'); location.hash = '#/tarefas'; return true; }
      return false;
    }
    if (r.status === 200) { aviso(r.j.duplicado ? 'Esse pedido já estava no notebook.' : 'Pedido enviado ao notebook.'); location.hash = '#/tarefas'; return true; }
    if (r.status === 409 && r.j.ocupacao) {
      var q = await Dialogo.confirmar(CMD.ocupacaoTexto(r.j.ocupacao) + '\nColocar o pedido na fila do notebook? Ele começa quando o notebook ficar livre.', { titulo: 'Notebook ocupado', ok: 'Colocar na fila' });
      if (!q) return false;
      var f = await postCmd('/api/app/comandos', { id: c.id, tipo: c.tipo, params: c.params, quando: 'fila' });
      if (f.status === 200) { aviso('Pedido na fila do notebook.'); location.hash = '#/tarefas'; return true; }
      await Dialogo.avisar(f.j.erro || 'O notebook recusou o pedido.', { titulo: 'Tarefa' }); return false;
    }
    if (r.status === 409) { aviso('Essa tarefa já está na fila ou em andamento.'); location.hash = '#/tarefas'; return true; }
    await Dialogo.avisar(r.status === 404 ? 'Obra não encontrada no notebook. Se ela for privada, abra a área privada neste celular primeiro.' : (r.j.erro || 'O notebook recusou o pedido.'), { titulo: 'Tarefa' });
    return false;
  }

  async function cancelarTarefa(t) {
    if (t.local) { salvarFilaLocal(filaLocal().filter(function (c) { return c.id !== t.id; })); return true; }
    if (t.estado === 'executando' && !(await Dialogo.confirmar('O notebook para o que está fazendo. O que já foi salvo na biblioteca continua lá.', { titulo: 'Cancelar esta tarefa?', ok: 'Cancelar tarefa', cancelar: 'Voltar' }))) return false;
    try {
      var r = await postCmd('/api/app/comandos/cancelar', { id: t.id });
      if (r.status !== 200) { aviso(r.j.erro || 'Não foi possível cancelar.'); return false; }
      aviso(t.estado === 'pendente' ? 'Pedido cancelado.' : 'Cancelando…'); return true;
    } catch (e) { aviso(indisponivel(e) ? 'O notebook não respondeu; tente de novo.' : mensagemErro(e)); return false; }
  }

  function folhaAdicionarObra() {
    var fundo = el('div', 'folha-fundo'), f = el('div', 'folha'); f.setAttribute('role', 'dialog'); f.setAttribute('aria-modal', 'true');
    var fechar = function () { fundo.remove(); }; fundo.addEventListener('click', function (ev) { if (ev.target === fundo) fechar(); });
    function campo(rotulo, tipo, dica) { var l = el('label', 'campo-rot', rotulo), i = el('input', 'campo-linha'); i.type = tipo; i.placeholder = dica || ''; i.autocomplete = 'off'; l.append(i); f.append(l); return i; }
    f.append(el('h2', '', 'Adicionar obra'));
    f.append(el('p', 'nota', 'O notebook abre o endereço no navegador dele e baixa a partir daquele capítulo, seguindo os próximos.'));
    var nome = campo('Nome da obra', 'text', 'Como aparece na biblioteca'), link = campo('Endereço do primeiro capítulo', 'url', 'https://…'), qtd = campo('Quantos capítulos (0 = até o último)', 'number', '0');
    qtd.value = '0'; qtd.min = '0'; qtd.max = '300';
    var msg = el('p', 'msg'), acoes = el('div', 'acoes');
    var go = btnLote('Enviar ao notebook', 'principal grande', async function () {
      var n = Number(qtd.value);
      if (!nome.value.trim() || !link.value.trim()) { msg.textContent = 'Informe o nome e o endereço.'; return; }
      if (!Number.isInteger(n) || n < 0 || n > 300) { msg.textContent = 'Quantidade: de 0 a 300.'; return; }
      go.disabled = true; var ok = await pedirTarefa('adicionar_obra', { url: link.value.trim(), obra: nome.value.trim(), limite: n }, ePrivada(nome.value.trim()));
      if (ok) fechar(); else go.disabled = false;
    }), nao = btnLote('Cancelar', 'grande', fechar);
    acoes.append(go, nao); f.append(msg, acoes); fundo.append(f); document.body.append(fundo); nome.focus();
  }

  async function telaTarefas(eu) {
    var tela = $('tela'); marcarAba('tarefas');
    if (!cfg()) { location.hash = '#/conectar'; return; }
    tela.replaceChildren(cabTela('Tarefas do notebook', 'Pedidos enviados e andamento'));
    var banner = el('p', 'msg'), oc = el('div', 'tarefa-oc'), lista = el('ul', 'lista'), acoes = el('div', 'linha-tarefas');
    banner.hidden = true;
    acoes.append(tile('buscar', 'Buscar capítulos novos', function () { pedirTarefa('buscar_novos', {}, false); }), tile('adicionar', 'Adicionar obra', folhaAdicionarObra));
    var secCab = el('div', 'sec-cab'), bLimpar = el('button', 'btn suave'); bLimpar.type = 'button'; rot(bLimpar, 'lixo', 'Limpar'); bLimpar.hidden = true;
    secCab.append(el('h2', '', 'Pedidos'), bLimpar);
    tela.append(banner, oc, acoes, secCab, lista);
    var ultimo = null, semNotebook = false, IDADE_MAX = 60 * 60 * 1000;
    /* Só esconde da lista deste celular; nada é apagado no notebook. Já terminada some se: o notebook está inacessível (offline/desconectado), passou 1 hora, ou foi limpa no botão. */
    function limpas() { return lerLista('tarefas-limpas'); }
    function escondida(t, off, jaLimpas) {
      if (t.ativo) return false;
      if (jaLimpas.indexOf(t.id) >= 0) return true;
      if (t.local) return false;                              // pedido que não chegou ao notebook continua visível até ser limpo
      if (off) return true;
      var c = t.criado ? (t.criado > 1e11 ? t.criado : t.criado * 1000) : 0;
      return !!c && Date.now() - c > IDADE_MAX;
    }
    function desenhar(j) {
      oc.replaceChildren();
      if (j) {
        oc.append(el('p', j.ocupacao.livre ? 'nota' : 'tarefa-ocupado', CMD.ocupacaoTexto(j.ocupacao)));
        j.ocupacao.tarefas.forEach(function (t) {
          if (t.progresso == null) { if (t.etapa) oc.append(el('p', 'nota', t.etapa)); return; }
          var p = el('progress'); p.max = 1; p.value = t.progresso; p.setAttribute('aria-label', CMD.tarefaTexto(t)); oc.append(p, el('p', 'nota', (t.etapa ? t.etapa + ' · ' : '') + Math.round(t.progresso * 100) + '%' + (t.na_fila ? ' · +' + t.na_fila + ' na fila' : '')));
        });
      }
      lista.replaceChildren();
      var off = semNotebook || navigator.onLine === false, jl = limpas();
      var itens = CMD.visao(filaLocal(), j ? j.comandos : [], areaAberta()).filter(function (t) { return !escondida(t, off, jl); });
      bLimpar.hidden = !itens.some(function (t) { return !t.ativo; });
      if (!itens.length) lista.append(vazio('Nenhum pedido', 'Peça uma busca, uma obra nova ou uma tradução; o andamento aparece aqui.'));
      itens.forEach(function (t) {
        var li = el('li', 'item tarefa ' + t.estado), corpo = el('div', 'corpo');
        corpo.append(el('span', 'titulo', t.rotulo), el('span', 'nota', t.nome + (t.progresso && t.progresso.capitulo ? ' · ' + t.progresso.capitulo : '') + (t.mensagem ? ' — ' + t.mensagem : '')));
        li.append(corpo);
        if (t.ativo && t.estado !== 'cancelando') {
          var b = el('button', 'acao perigo'); b.type = 'button'; b.setAttribute('aria-label', 'Cancelar ' + t.rotulo); b.append(icone('fechar'));
          b.addEventListener('click', async function () { if (await cancelarTarefa(t)) ciclo(true); });
          li.append(b);
        }
        lista.append(li);
      });
    }
    bLimpar.addEventListener('click', function () {
      var jl = limpas(), atuais = CMD.visao(filaLocal(), ultimo ? ultimo.comandos : [], areaAberta()).filter(function (t) { return !t.ativo; }).map(function (t) { return t.id; });
      guardar('tarefas-limpas', JSON.stringify(jl.concat(atuais).slice(-300)));
      desenhar(ultimo); aviso('Lista limpa.');
    });
    var rodando = false;
    async function ciclo(unico) {
      if (!vivo(eu) || rodando) return; rodando = true;
      var j = null;
      try { j = await estadoComandos(); banner.hidden = true; ultimo = j; semNotebook = false; }
      catch (e) { semNotebook = true; banner.textContent = indisponivel(e) ? 'Notebook indisponível (desligado ou sem rede). Pedidos novos ficam guardados neste celular e seguem sozinhos quando ele voltar.' : mensagemErro(e); banner.hidden = false; }
      if (j) await enviarFilaLocal();
      rodando = false;
      if (!vivo(eu)) return;
      desenhar(j || ultimo);
      if (!unico) setTimeout(ciclo, 2500);
    }
    desenhar(null); ciclo();
  }

  /* Passa os capítulos já baixados do banco do navegador para arquivos do app. Pode parar e continuar depois. */
  async function blocoMigracao() {
    var caixa = el('div', 'migracao'), texto = el('p', 'nota'), bt = el('button', 'btn'); bt.type = 'button'; texto.setAttribute('role', 'status'); caixa.append(texto, bt);
    var A = window.Armazem, faltam = (await A.pendentes()).length;
    function pintar(s) {
      var falhas = s.falhas ? ' ' + s.falhas + ' não foram movidos e seguem como estavam: ' + s.erro + '.' : s.erro && !s.rodando ? ' Parou: ' + s.erro + '.' : '';
      texto.textContent = s.rodando ? 'Movendo para arquivos: ' + s.feitos + ' de ' + s.total + '. Mantenha o app aberto.' + falhas
        : faltam ? faltam + (faltam === 1 ? ' capítulo ainda está' : ' capítulos ainda estão') + ' no formato antigo.' + falhas : 'Todos os capítulos estão em arquivos do app.';
      bt.textContent = s.rodando ? 'Parar' : 'Mover para arquivos'; bt.hidden = !s.rodando && !faltam;
    }
    A.aoMudar(async function (s) { if (!s.rodando) faltam = (await A.pendentes()).length; pintar(s); });
    bt.addEventListener('click', function () { if (A.estado().rodando) A.parar(); else A.migrar(); });
    pintar(A.estado());
    return caixa;
  }

  /* ---------------- rotas ---------------- */
  async function rotear() {
    var eu = ++rotaAtual; sair();
    var h = decodeURIComponent((location.hash || '#/').slice(1)), p = h.split('/'), resto = p.slice(2).join('/');
    try {
      if (p[1] === 'conectar') telaConectar();
      else if (p[1] === 'online' && resto && !semNotebook) await telaOnlineObra(eu, resto);
      else if (p[1] === 'tarefas') await telaTarefas(eu);
      else if (p[1] === 'baixadas') await telaBaixadas(eu);
      else if (p[1] === 'obra' && resto) await telaObra(eu, resto);
      else if (p[1] === 'ler' && resto) { location.replace('leitor.html?c=' + enc(resto)); return; }   // rota antiga: o leitor agora é a página leitor.html
      else if (p[1] === 'arquivos') await telaArquivos(eu);
      else if (p[1] === 'ajustes') await telaAjustes(eu);
      else if (!cfg()) { var n = (await todos('caps')).length; location.hash = n ? '#/baixadas' : '#/conectar'; }
      else if (navigator.onLine === false || (semNotebook && naAbaNotebook())) { location.replace('#/baixadas'); }
      else await telaOnline(eu);
    } catch (e) { if (vivo(eu)) $('tela').replaceChildren(vazio('Algo deu errado', mensagemErro(e))); }
    if (vivo(eu) && p[1] !== 'ler') window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', rotear);
  $('arquivos').addEventListener('change', function (ev) {
    var lista = Array.prototype.slice.call(ev.target.files || []); ev.target.value = '';
    if (lista.length) { aviso('Importando… não feche o app.'); importarArquivos(lista); }
  });
  window.addEventListener('beforeunload', soltarUrls);
  /* Botão voltar do celular: sobe um nível (obra -> lista, abas -> início) e só no início fecha o app. Sem este tratamento o Android fecha o app direto. */
  var nativoApp = plugin('App');
  /* Leitor num quadro sobre o app: a página do app NÃO é descarregada ao ler, então o download em lote (que roda aqui) continua enquanto você lê.
     Antes, abrir leitor.html trocava a página inteira, o laço do lote morria e na volta aparecia "Interrompido (o app foi fechado)". */
  var quadroLeitor = null, rolagemAntes = 0, viewportAntes = null, origemLeitor = '';
  function abrirLeitor(href) {
    if (quadroLeitor) return;
    rolagemAntes = window.pageYOffset || 0; origemLeitor = location.hash || '#/';
    /* de onde o capítulo foi aberto: lido nas Baixadas, o leitor monta a lista só com o que está no celular (sem esperar o notebook) */
    try { sessionStorage.setItem('leitor-origem', /^#\/obra\//.test(origemLeitor) ? 'baixadas' : /^#\/online\//.test(origemLeitor) ? 'notebook' : ''); } catch (_) {}
    var m = document.querySelector('meta[name="viewport"]'); if (m) { viewportAntes = m.getAttribute('content'); m.setAttribute('content', 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no'); }
    var f = document.createElement('iframe'); f.id = 'leitor-quadro'; f.name = 'leitor-quadro'; f.title = 'Leitor'; f.src = href;
    quadroLeitor = f; document.documentElement.classList.add('lendo'); document.body.append(f);
  }
  /* Botão da obra no leitor: volta para a aba de onde você abriu o capítulo (Baixadas ou Notebook).
     Se a obra não tem mais nada no celular e o notebook está acessível, vai para a obra no Notebook (e o inverso, se estiver sem internet). */
  async function destinoDaObra(obra) {
    var e = encodeURIComponent(obra), deBaixadas = /^#\/obra\//.test(origemLeitor), deNotebook = /^#\/online\//.test(origemLeitor);
    var temLocal = (await todos('caps')).some(function (c) { return c.obra === obra; }), podeNotebook = !!cfg() && navigator.onLine !== false;
    if (deNotebook) return podeNotebook ? '#/online/' + e : temLocal ? '#/obra/' + e : '#/baixadas';
    return temLocal ? '#/obra/' + e : podeNotebook ? '#/online/' + e : '#/baixadas';      // veio das Baixadas (ou origem desconhecida): celular primeiro
  }
  async function fecharLeitor(obra) {
    if (!quadroLeitor) return;
    quadroLeitor.remove(); quadroLeitor = null; document.documentElement.classList.remove('lendo'); try { sessionStorage.removeItem('leitor-origem'); } catch (_) {}
    var m = document.querySelector('meta[name="viewport"]'); if (m && viewportAntes != null) m.setAttribute('content', viewportAntes); viewportAntes = null;
    var destino = obra ? await destinoDaObra(obra) : '';
    if (destino && destino !== (location.hash || '#/')) { location.hash = destino; return; }
    var y = rolagemAntes; Promise.resolve(rotear()).then(function () { window.scrollTo(0, y); });       // refaz a tela (Lido, posição…) e volta para onde estava
  }
  document.addEventListener('click', function (ev) {
    if (ev.defaultPrevented || ev.button > 0 || ev.metaKey || ev.ctrlKey) return;
    var a = ev.target.closest && ev.target.closest('a[href^="leitor.html"]'); if (!a) return;
    ev.preventDefault();
    var href = a.getAttribute('href'), id = new URLSearchParams(href.split('?')[1]).get('c');
    if (!window.LeitorNativo || lembrar('leitor') === 'webview') return abrirLeitor(href);   // navegador, ou leitor antigo escolhido nos Ajustes
    window.LeitorNativo.abrir(id).then(function (abriu) { if (!abriu) abrirLeitor(href); });   // formato antigo
  }, true);
  window.addEventListener('message', function (ev) {
    if (ev.origin !== location.origin || !ev.data || ev.data.baixador !== 'sair-do-leitor') return;
    fecharLeitor(ev.data.obra);
  });
  if (nativoApp && nativoApp.addListener) nativoApp.addListener('backButton', function () {
    if (quadroLeitor) { fecharLeitor(); return; }                                 // voltar do celular fecha o leitor e fica no app
    var h = location.hash || '#/';
    if (h === '#/' || h === '#/conectar' || (semNotebook && h === '#/baixadas')) { nativoApp.exitApp(); return; }
    var pai = h.indexOf('#/obra/') === 0 ? '#/baixadas' : '#/';
    location.replace(location.pathname + location.search + pai);                  // replace: não deixa voltas extras no histórico
  });
  /* O leitor (cópia da web) manda para "/leitor?c=…" e "/?obra=…": no app, a primeira é a página leitor.html e a segunda, a tela da obra. */
  (function () {
    var q = new URLSearchParams(location.search);
    if (location.pathname === '/leitor') { location.replace('leitor.html' + location.search); return; }
    if (q.get('obra')) {
      history.replaceState(null, '', location.pathname);
      location.hash = (cfg() && navigator.onLine !== false ? '#/online/' : '#/obra/') + encodeURIComponent(q.get('obra'));
    }
  })();
  /* Recuperação sem laço: ao voltar para o app ou quando a rede volta, se a conexão estava ruim, tenta UMA vez (no máximo a cada 5 s). */
  var ultimaRecuperacao = 0;
  function recuperar() {
    var e = $('estado'), agora = Date.now();
    if (!cfg() || !e || !/ruim/.test(e.className) || agora - ultimaRecuperacao < 5000) return;
    if (/^#\/(conectar|ajustes|ler|obra|baixadas|tarefas|arquivos)/.test(location.hash || '')) return;
    ultimaRecuperacao = agora; cacheOnlineT = 0; rotear();
  }
  window.addEventListener('online', recuperar);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) recuperar(); });
  desenharBarra();
  restaurarCfg().then(rotear, rotear);
  window.Armazem.limparOrfas().catch(function () {});   // pastas que sobraram de um app fechado no meio de uma troca
})();
