/* PROTÓTIPO (etapa 0): botão "Nativo" nos capítulos baixados, para comparar o leitor nativo (RecyclerView) com o atual.
   Só LÊ o banco do app. Para remover o protótipo: apague este arquivo, a linha dele no index.html e o LeitorNativoPlugin. */
(function () {
  'use strict';
  var Cap = window.Capacitor;
  if (!Cap || !Cap.isNativePlatform || !Cap.isNativePlatform()) return;
  var nativo = (Cap.Plugins && Cap.Plugins.LeitorNativo) || Cap.registerPlugin('LeitorNativo');
  var tela = document.getElementById('tela'), ocupado = false;

  function pedido(r) { return new Promise(function (ok, erro) { r.onsuccess = function () { ok(r.result); }; r.onerror = function () { erro(r.error); }; }); }
  function banco() {
    var r = indexedDB.open('baixador-leitor', 1);
    r.onupgradeneeded = function () { var d = r.result; d.createObjectStore('obras', { keyPath: 'nome' }); d.createObjectStore('caps', { keyPath: 'id' }); d.createObjectStore('imgs', { keyPath: 'chave' }); };
    return pedido(r);
  }
  function base64(blob) {
    return new Promise(function (ok, erro) {
      var f = new FileReader();
      f.onload = function () { ok(f.result.slice(f.result.indexOf(',') + 1)); }; f.onerror = function () { erro(f.error); };
      f.readAsDataURL(blob);
    });
  }

  async function abrir(id) {
    if (ocupado) return;
    ocupado = true;
    var db = null;
    try {
      db = await banco();
      var cap = await pedido(db.transaction('caps').objectStore('caps').get(id));
      if (!cap) throw new Error('capítulo não encontrado no celular.');
      var imagens = cap.dados.imagens;
      var sessao = (await nativo.abrir({ titulo: cap.rotulo || cap.id })).sessao;
      for (var i = 0; i < imagens.length; i++) {                     // uma por vez: não enche a memória em capítulo grande
        var item = await pedido(db.transaction('imgs').objectStore('imgs').get(id + '|' + imagens[i].arq));
        await nativo.pagina({ sessao: sessao, total: imagens.length, base64: item ? await base64(item.blob) : '' });   // sem arquivo: conta como falha
      }
      await nativo.mostrar({ sessao: sessao });
    } catch (e) {
      var msg = (e && e.message) || String(e);
      if (msg !== 'fechado') {                                       // "fechado" = você saiu enquanto preparava
        await nativo.fechar().catch(function () {});
        await window.Dialogo.avisar(msg, { titulo: 'Leitor nativo' });
      }
    } finally {
      if (db) db.close();
      ocupado = false;
    }
  }

  function botoes() {
    if (!/^#\/obra\//.test(location.hash)) return;
    tela.querySelectorAll('li.item > a.cap[href^="leitor.html?c="]').forEach(function (a) {
      if (a.parentNode.querySelector('.proto-nativo')) return;
      var b = document.createElement('button'); b.type = 'button'; b.className = 'acao proto-nativo'; b.textContent = 'Nativo';
      b.title = 'Abrir no leitor nativo (protótipo)';
      b.setAttribute('aria-label', 'Abrir ' + a.querySelector('.cap-t').textContent + ' no leitor nativo (protótipo)');
      b.addEventListener('click', function () { abrir(new URLSearchParams(a.getAttribute('href').split('?')[1]).get('c')); });
      a.after(b);
    });
  }
  new MutationObserver(botoes).observe(tela, { childList: true, subtree: true });
  botoes();
})();
