/* Modo privado: obras marcadas como privadas só aparecem depois de digitar a senha (SENHA_PRIVADO no .env do notebook).
   Fecha sozinho depois de um tempo. Isto esconde da interface; não criptografa os arquivos. */
const Privado = (() => {
  const btn = document.getElementById('privado-btn');
  let estado = {configurado: false, aberto: false, restante: 0};

  const rotulo = () => {
    const t = btn && btn.querySelector('span'); if (!t) return;
    t.textContent = estado.aberto ? `Fechar modo privado (${Math.max(1, Math.round(estado.restante / 60))} min)` : 'Abrir modo privado…';
  };
  async function atualizar() {
    try { estado = await ler('/api/privado'); } catch (_) { return; }
    rotulo();
  }
  async function depoisDeMudar() { await atualizar(); if (typeof carregar === 'function') carregar(); }

  async function alternar() {
    await atualizar();
    if (estado.aberto) { await chamar('/api/privado/fechar'); return depoisDeMudar(); }
    if (!estado.configurado) return Dialogo.avisar('Defina SENHA_PRIVADO no arquivo .env do notebook e reinicie o notebook.', {titulo: 'Senha não definida'});
    erro = '';
    for (;;) {                                                // senha errada: a janela reabre com o motivo, até acertar ou cancelar
      const senha = await Dialogo.perguntar(erro || 'As obras privadas ficam ocultas até você digitar a senha.', {titulo: 'Abrir modo privado', rotulo: 'Senha', senha: true, ok: 'Abrir'});
      if (senha == null) return;
      try { await chamar('/api/privado/abrir', {senha}); return depoisDeMudar(); } catch (e) { erro = e.message; }
    }
  }
  let erro = '';

  /** Marca/desmarca uma obra. Esconder some da lista na hora (a lista recarrega). */
  async function marcar(obra, privado) {
    await chamar('/api/privado/marcar', {pasta: obra.pasta, privado});
    await depoisDeMudar();
  }

  if (btn) { btn.addEventListener('click', alternar); atualizar(); setInterval(atualizar, 30000); }
  return {marcar, atualizar, get aberto() { return estado.aberto; }};
})();
