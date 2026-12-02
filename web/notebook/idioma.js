/* Idioma original da obra (Mais ações da obra). O padrão é inglês; japonês e coreano são o suporte secundário e valem só para as próximas
   preparações desta obra: o que já está traduzido não muda. */
const IdiomaObra = (() => {
  const h = (tag, c, x) => { const n = document.createElement(tag); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
  const NOTAS = {
    en: 'O fluxo principal. Nada muda.',
    ja: 'Mangá japonês. O OCR lê hiragana, katakana e kanji (vertical se houver o modelo jpn_vert). A leitura é menos precisa que a do inglês: confira as falas marcadas “revisar”. A ordem de leitura é da direita para a esquerda.',
    ko: 'Manhwa coreano (hangul). O OCR lê na horizontal; confira as falas marcadas “revisar”.',
    es: 'Quadrinho em espanhol. O OCR usa o modelo spa (acentos, ñ, ¿ e ¡); confira as falas marcadas “revisar”.',
  };
  let dlg, corpo, aviso$;
  async function abrir(obra) {
    if (!dlg) {
      dlg = h('dialog', 'webia'); const cab = h('div', 'webia-cab'); cab.append(h('h3', '', 'Idioma original da obra'));
      const x = h('button', 'btn webia-x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Fechar'); x.addEventListener('click', () => dlg.close()); cab.append(x);
      corpo = h('div', 'webia-corpo'); dlg.append(cab, corpo); document.body.append(dlg);
      dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    }
    corpo.replaceChildren(h('p', 'nota', 'Carregando…')); dlg.showModal();
    let atual;
    try { atual = await chamar('/api/web/idioma', {obra: obra.nome}); } catch (e) { corpo.replaceChildren(h('p', 'nota', e.message)); return; }
    const sec = h('section', 'webia-sec'); sec.append(h('p', 'nota', `Obra: ${obra.nome}. Vale para as próximas preparações e traduções; o que já está traduzido não muda.`));
    const grupo = h('div', 'trad-motores'); grupo.setAttribute('role', 'radiogroup'); grupo.setAttribute('aria-label', 'Idioma original');
    const msg = h('p', 'nota'); msg.setAttribute('role', 'status');
    Object.entries(atual.idiomas).forEach(([cod, nome]) => {
      const rot = h('label', 'trad-motor'), r = h('input'); r.type = 'radio'; r.name = 'idioma-obra'; r.value = cod; r.checked = cod === atual.idioma;
      const t = h('span', 'trad-motor-txt'); t.append(h('strong', '', nome[0].toUpperCase() + nome.slice(1) + (cod === 'en' ? ' (padrão)' : '')), h('span', 'suave', NOTAS[cod] || '')); rot.append(r, t); grupo.append(rot);
      r.addEventListener('change', async () => {
        try { const s = await chamar('/api/web/idioma/salvar', {obra: obra.nome, idioma: cod}); msg.textContent = `Idioma original salvo: ${atual.idiomas[s.idioma]}.`; aviso(msg.textContent); }
        catch (e) { r.checked = false; grupo.querySelector(`input[value="${atual.idioma}"]`).checked = true; msg.textContent = e.message; }
      });
    });
    sec.append(grupo, msg); corpo.replaceChildren(sec);
  }
  return {abrir};
})();
