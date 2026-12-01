/* Janelas do sistema no lugar de alert/confirm/prompt: Dialogo.confirmar / avisar / perguntar (todas devolvem Promise).
   Compartilhado pelo notebook, pelo leitor do celular e pelo app Android (que tem cópia em www/). Traz o próprio CSS (usa as cores do tema quando existem). */
(function (raiz) {
  var CSS = '.dlg{width:min(440px,92vw);max-height:90dvh;padding:0;border:1px solid var(--borda,#2a3544);border-radius:var(--raio,12px);background:var(--painel,#18202b);color:var(--texto,#e8edf3);overflow:auto;box-shadow:0 18px 50px rgb(0 0 0/.5)}' +
    '.dlg::backdrop{background:rgb(0 0 0/.55)}.dlg-corpo{display:grid;gap:12px;padding:20px 20px 16px}.dlg h3{margin:0;font-size:1.08rem}' +
    '.dlg p{margin:0;line-height:1.45;overflow-wrap:anywhere;color:var(--suave,#9aa7b6)}.dlg p.dlg-forte{color:var(--texto,#e8edf3)}' +
    '.dlg input{width:100%;box-sizing:border-box;min-height:44px;padding:0 12px;border:1px solid var(--borda,#2a3544);border-radius:8px;background:var(--fundo,#0e141b);color:inherit;font:inherit}' +
    '.dlg input:focus-visible,.dlg button:focus-visible{outline:2px solid var(--acento,#6ea8ff);outline-offset:2px}' +
    '.dlg-erro{color:var(--erro,#ff7a7a)!important;min-height:1.2em}' +
    '.dlg-acoes{display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;padding-top:4px}' +
    '.dlg-acoes button{min-height:44px;padding:0 18px;border-radius:8px;border:1px solid var(--borda,#2a3544);background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer;touch-action:manipulation}' +
    '.dlg-acoes button.dlg-ok{background:var(--acento,#6ea8ff);border-color:transparent;color:#07101c}' +
    '.dlg-acoes button.dlg-perigo{background:var(--erro,#e5484d);border-color:transparent;color:#fff}' +
    '@media (max-width:520px){.dlg-acoes button{flex:1}}';

  function el(tag, cls, txt) { var n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; }
  function estilo() { if (document.getElementById('dlg-css')) return; var s = el('style'); s.id = 'dlg-css'; s.textContent = CSS; document.head.appendChild(s); }

  /* opcoes: titulo, ok (texto do botão), cancelar (texto, ou false = sem cancelar), perigo, campo {valor, senha, rotulo}, validar(valor) → texto de erro ou '' */
  function abrir(texto, o) {
    estilo(); o = o || {};
    return new Promise(function (resolver) {
      var d = el('dialog', 'dlg'), corpo = el('form', 'dlg-corpo'), campo = null, erro = null, fim = false;
      d.setAttribute('aria-labelledby', 'dlg-t'); corpo.method = 'dialog';
      var t = el('h3', '', o.titulo || 'Aviso'); t.id = 'dlg-t'; corpo.appendChild(t);
      String(texto || '').split('\n').filter(function (l) { return l.trim(); }).forEach(function (l, i) { corpo.appendChild(el('p', i === 0 ? 'dlg-forte' : '', l)); });
      if (o.campo) {
        var rot = el('label', '', o.campo.rotulo || ''); campo = el('input'); campo.type = o.campo.senha ? 'password' : 'text'; campo.value = o.campo.valor || '';
        campo.autocomplete = 'off'; campo.spellcheck = false; campo.maxLength = 300; if (o.campo.rotulo) { campo.setAttribute('aria-label', o.campo.rotulo); }
        erro = el('p', 'dlg-erro'); erro.setAttribute('role', 'alert'); corpo.append(campo, erro);
      }
      var acoes = el('div', 'dlg-acoes'), cancelar = o.cancelar === false ? null : el('button', '', o.cancelar || 'Cancelar'), ok = el('button', 'dlg-ok' + (o.perigo ? ' dlg-perigo' : ''), o.ok || 'OK');
      ok.type = 'submit'; if (cancelar) { cancelar.type = 'button'; acoes.appendChild(cancelar); } acoes.appendChild(ok); corpo.appendChild(acoes);
      d.appendChild(corpo);
      function fechar(v) { if (fim) return; fim = true; d.close(); d.remove(); resolver(v); }
      corpo.addEventListener('submit', function (e) {
        e.preventDefault();
        if (!campo) return fechar(true);
        var msg = o.validar ? o.validar(campo.value) : ''; if (msg) { erro.textContent = msg; campo.focus(); return; }
        fechar(campo.value);
      });
      if (cancelar) cancelar.addEventListener('click', function () { fechar(campo ? null : false); });
      d.addEventListener('cancel', function (e) { e.preventDefault(); fechar(cancelar ? (campo ? null : false) : true); });     // Esc
      document.body.appendChild(d); d.showModal();
      (campo || (o.perigo && cancelar) || ok).focus();                                // ação perigosa: o foco começa em "Cancelar"
    });
  }

  raiz.Dialogo = {
    confirmar: function (texto, o) { o = o || {}; return abrir(texto, { titulo: o.titulo || 'Confirmar', ok: o.ok || 'Confirmar', cancelar: o.cancelar, perigo: o.perigo }); },
    avisar: function (texto, o) { o = o || {}; return abrir(texto, { titulo: o.titulo || 'Aviso', ok: o.ok || 'Entendi', cancelar: false }).then(function () {}); },
    /* texto digitado, ou null se cancelou */
    perguntar: function (texto, o) { o = o || {}; return abrir(texto, { titulo: o.titulo || 'Digite', ok: o.ok || 'Salvar', cancelar: o.cancelar, perigo: o.perigo, campo: { valor: o.valor, senha: o.senha, rotulo: o.rotulo }, validar: o.validar }); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
