/* Imagens dos capítulos baixados em arquivos na área privada do app (plugin Biblioteca), no lugar do IndexedDB.
   O IndexedDB continua sendo o índice (obras e caps). Um capítulo está em arquivos quando o registro tem "pasta" e
   "arquivos" (nome original -> nome do arquivo); sem isso, as imagens ainda estão na loja "imgs".
   Regra: a cópia antiga só é apagada na MESMA transação que passa o registro a apontar para arquivos já conferidos.
   Sem o plugin (navegador), tudo continua como antes. */
(function () {
  'use strict';
  var FOLGA = 200e6;                                    // não migra com menos que isto livre no aparelho
  function capacitor() { try { return (window.parent !== window && window.parent.Capacitor) || window.Capacitor || null; } catch (_) { return window.Capacitor || null; } }
  function plugin() {
    var C = capacitor();
    return C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.Biblioteca || null;
  }

  var _bd = null;
  function bd() {
    if (!_bd) _bd = new Promise(function (ok, erro) {
      var r = indexedDB.open('baixador-leitor', 1);
      r.onupgradeneeded = function () { var d = r.result; d.createObjectStore('obras', { keyPath: 'nome' }); d.createObjectStore('caps', { keyPath: 'id' }); d.createObjectStore('imgs', { keyPath: 'chave' }); };
      r.onsuccess = function () { ok(r.result); }; r.onerror = function () { erro(r.error); };
    });
    return _bd;
  }
  function pedido(r) { return new Promise(function (ok, erro) { r.onsuccess = function () { ok(r.result); }; r.onerror = function () { erro(r.error); }; }); }
  function concluida(t) { return new Promise(function (ok, erro) { t.oncomplete = ok; t.onerror = function () { erro(t.error); }; t.onabort = function () { erro(t.error || new Error('Operação cancelada.')); }; }); }
  async function obter(loja, chave) { var d = await bd(); return pedido(d.transaction(loja).objectStore(loja).get(chave)); }
  async function todos(loja) { var d = await bd(); return pedido(d.transaction(loja).objectStore(loja).getAll()); }
  function faixa(id) { return IDBKeyRange.bound(id + '|', id + '|￿'); }

  /* Uma escrita por vez (importar, migrar, excluir): uma nunca desfaz a outra pelo meio. */
  var fila = Promise.resolve();
  function travar(f) { var r = fila.then(f); fila = r.catch(function () {}); return r; }

  async function sha256(blob) {
    var h = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
    return Array.from(h, function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join('');
  }
  function base64(blob) {
    return new Promise(function (ok, erro) {
      var f = new FileReader();
      f.onload = function () { ok(f.result.slice(f.result.indexOf(',') + 1)); }; f.onerror = function () { erro(f.error); };
      f.readAsDataURL(blob);
    });
  }
  var TIPOS = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', json: 'application/json' };
  function extensao(nome) { var e = (String(nome).split('.').pop() || '').toLowerCase(); return /^[a-z0-9]{1,5}$/.test(e) ? e : ''; }

  var _base = null;
  async function lerArquivo(pasta, arquivo) {
    if (!_base) _base = (await plugin().info()).base;
    var r = await window.fetch(capacitor().convertFileSrc('file://' + _base + '/' + pasta + '/' + arquivo), { cache: 'no-store' });
    if (!r.ok) throw new Error('arquivo do capítulo não abriu (HTTP ' + r.status + ')');
    var b = await r.blob();
    return b.slice(0, b.size, TIPOS[extensao(arquivo)] || 'application/octet-stream');
  }

  /* Grava uma versão nova do capítulo numa pasta nova. "itens": [{ nome, ler: async () => Blob }], um na memória por vez.
     Devolve { pasta, arquivos } só depois de tudo conferido; se algo falhar, a pasta é descartada e nada muda. */
  async function gravar(cap, itens, parou) {
    var P = plugin(), pasta = (await P.nova({ id: cap.id })).pasta, arquivos = {}, gravados = new Map();
    async function um(nome, blob, sha) {
      if (gravados.has(nome)) return;
      await P.gravar({ pasta: pasta, nome: nome, sha256: sha, base64: await base64(blob) });
      gravados.set(nome, sha);
    }
    try {
      for (var i = 0; i < itens.length; i++) {
        if (parou && parou()) throw new Error('parado');
        var blob = await itens[i].ler();
        if (!blob) throw new Error('imagem ausente no banco');
        var h = await sha256(blob), ext = extensao(itens[i].nome), arq = h + (ext ? '.' + ext : '');
        await um(arq, blob, h);
        arquivos[itens[i].nome] = arq;
      }
      var meta = new Blob([JSON.stringify({ id: cap.id, obra: cap.obra, rotulo: cap.rotulo, numero: cap.numero, titulo: cap.titulo, traduzido: cap.traduzido, dados: cap.dados, arquivos: arquivos })]);
      await um('capitulo.json', meta, await sha256(meta));
      await P.confirmar({ pasta: pasta, nomes: Array.from(gravados.keys()), shas: Array.from(gravados.values()) });
      /* os arquivos estão certos no disco; falta provar que a WebView consegue lê-los de volta */
      var prova = gravados.keys().next().value;
      if (await sha256(await lerArquivo(pasta, prova)) !== gravados.get(prova)) throw new Error('o app não leu de volta o arquivo gravado');
      return { pasta: pasta, arquivos: arquivos };
    } catch (e) {
      await P.apagar({ pasta: pasta }).catch(function () {});
      throw e;
    }
  }
  async function descartar(pasta) { if (pasta && plugin()) await plugin().apagar({ pasta: pasta }).catch(function () {}); }   // sobra: a limpeza de órfãs pega depois

  /* Imagem de um capítulo baixado, esteja no banco ou em arquivo. null = não existe. */
  var registros = new Map();
  function registro(id) { if (!registros.has(id)) registros.set(id, obter('caps', id)); return registros.get(id); }
  async function blobDe(id, nome) {
    var r = await obter('imgs', id + '|' + nome);
    if (r) return r.blob;
    for (var tentativa = 0; tentativa < 2; tentativa++) {
      var c = await registro(id), arq = c && c.arquivos && c.arquivos[nome];
      if (arq) { try { return await lerArquivo(c.pasta, arq); } catch (e) { if (tentativa) throw e; } }
      registros.delete(id);                              // migrado ou baixado de novo com o leitor aberto: relê o registro
    }
    return null;
  }

  async function apagarCapitulo(id) {
    return travar(async function () {
      var c = await obter('caps', id), d = await bd(), t = d.transaction(['caps', 'imgs'], 'readwrite');
      t.objectStore('imgs').delete(faixa(id)); t.objectStore('caps').delete(id);
      await concluida(t);
      if (c) await descartar(c.pasta);
      registros.delete(id);
    });
  }
  async function apagarTudo() {
    return travar(async function () {
      var d = await bd(), t = d.transaction(['obras', 'caps', 'imgs'], 'readwrite');
      ['obras', 'caps', 'imgs'].forEach(function (n) { t.objectStore(n).clear(); });
      await concluida(t);
      if (plugin()) await plugin().apagarTudo();
      registros.clear();
    });
  }
  async function limparOrfas() {
    if (!plugin()) return;
    return travar(async function () {
      var usadas = (await todos('caps')).map(function (c) { return c.pasta; }).filter(Boolean);
      try { usadas = usadas.concat(JSON.parse(localStorage.getItem('leitor-temp')) || []); } catch (_) {}   // capítulo aberto direto do notebook
      if (usadas.length) await plugin().limparOrfas({ usadas: usadas });
    });
  }

  /* ---------- migração ---------- */
  async function pendentes() { return (await todos('caps')).filter(function (c) { return !c.pasta; }).map(function (c) { return c.id; }); }

  async function migrarUm(id, parou) {
    var cap = await obter('caps', id); if (!cap || cap.pasta) return false;
    var d = await bd(), chaves = await pedido(d.transaction('imgs').objectStore('imgs').getAllKeys(faixa(id)));
    if ((await plugin().info()).livre < FOLGA) throw Object.assign(new Error('pouco espaço livre; apague capítulos lidos e continue'), { semEspaco: true });
    var r = await gravar(cap, chaves.map(function (chave) {
      return { nome: String(chave).slice(id.length + 1), ler: async function () { var x = await obter('imgs', chave); return x && x.blob; } };
    }), parou);
    var t = d.transaction(['caps', 'imgs'], 'readwrite');
    t.objectStore('caps').put(Object.assign({}, cap, r));
    t.objectStore('imgs').delete(faixa(id));
    try { await concluida(t); } catch (e) { await descartar(r.pasta); throw e; }
    registros.delete(id);
    return true;
  }

  var estado = { rodando: false, feitos: 0, total: 0, falhas: 0, erro: '' }, pararPedido = false, ouvinte = null;
  function avisar() { if (ouvinte) ouvinte(estado); }
  async function migrar() {
    if (estado.rodando || !plugin()) return;
    pararPedido = false; estado = { rodando: true, feitos: 0, total: 0, falhas: 0, erro: '' };
    try {
      var ids = await pendentes(); estado.total = ids.length; avisar();
      for (var i = 0; i < ids.length && !pararPedido; i++) {
        try {
          await travar(function () { return migrarUm(ids[i], function () { return pararPedido; }); });
          estado.feitos++;
        } catch (e) {
          if (e.message === 'parado') break;
          estado.falhas++; estado.erro = e.message || String(e);                        // o capítulo continua inteiro no formato antigo
          if (e.semEspaco || /sem espa|ENOSPC/i.test(estado.erro)) break;
        }
        avisar();
      }
    } catch (e) { estado.erro = e.message || String(e); }
    estado.rodando = false; avisar();
  }

  window.Armazem = {
    ativo: function () { return !!plugin(); }, lerArquivo: lerArquivo,
    travar: travar, gravar: gravar, descartar: descartar, blobDe: blobDe,
    apagarCapitulo: apagarCapitulo, apagarTudo: apagarTudo, limparOrfas: limparOrfas,
    pendentes: pendentes, migrar: migrar, parar: function () { pararPedido = true; },
    estado: function () { return estado; }, aoMudar: function (f) { ouvinte = f; },
    /* capítulo em arquivos: todas as páginas no registro e os arquivos no disco */
    completo: async function (c) {
      var paginas = Object.keys(c.arquivos || {}).filter(function (k) { return k.indexOf('limpeza/') !== 0; }).length;
      return paginas >= c.paginas && !!(await plugin().conferir({ pasta: c.pasta })).ok;
    },
    info: async function () { return plugin() ? plugin().info() : null; },
  };
})();
