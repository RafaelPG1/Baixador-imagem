/* Duas janelas de manutenção em lote:
   - Limpeza.capitulos(): manda para a Lixeira os capítulos baixados SÓ das obras marcadas (a obra, a capa e o histórico de downloads ficam);
   - Limpeza.acompanhamento(): tira obras (ou devolve) do acompanhamento de atualizações, sem apagar nenhum capítulo.
   Cada janela faz uma coisa só; as duas ficam separadas de propósito para não se confundirem. */
const Limpeza = (() => {
  const h = (tag, c, x) => { const n = document.createElement(tag); if (c) n.className = c; if (x != null) n.textContent = x; return n; };
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
  const tam = (b) => (typeof tamanhoLegivel === 'function' ? tamanhoLegivel(b) : Math.round(b / 1048576) + ' MB');
  function btn(texto, classe, aoClicar) { const b = h('button', 'btn ' + (classe || ''), texto); b.type = 'button'; b.addEventListener('click', aoClicar); return b; }
  function janela(titulo, rotulo) {
    const dlg = h('dialog', 'webia limpeza'); dlg.setAttribute('aria-label', rotulo || titulo);
    const cab = h('div', 'webia-cab'); cab.append(h('h3', '', titulo));
    const x = btn('✕', 'webia-x', () => dlg.close()); x.setAttribute('aria-label', 'Fechar'); cab.append(x);
    const corpo = h('div', 'webia-corpo'); dlg.append(cab, corpo); document.body.append(dlg);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => dlg.remove());
    return {dlg, corpo};
  }
  /* Lista de obras com caixa de marcar, busca e "marcar tudo". `itens`: [{nome, info}]; devolve {el, marcados, definir(itens), marcar(nomes)}. */
  function seletor(aoMudar) {
    const marcados = new Set(); let itens = [], filtro = '';
    const raiz = h('div', 'limp-sel'), busca = h('input'); busca.type = 'search'; busca.placeholder = 'Buscar obra'; busca.setAttribute('aria-label', 'Buscar obra na lista'); busca.autocomplete = 'off';
    const lista = h('div', 'webia-lista'); lista.setAttribute('role', 'group');
    const visiveis = () => itens.filter((i) => !filtro || i.nome.toLowerCase().includes(filtro));
    function desenhar() {
      const topo = lista.scrollTop, v = visiveis();
      lista.replaceChildren(...(v.length ? v.map((i) => {
        const l = h('label', 'webia-cap'), cx = h('input'); cx.type = 'checkbox'; cx.checked = marcados.has(i.nome);
        cx.addEventListener('change', () => { cx.checked ? marcados.add(i.nome) : marcados.delete(i.nome); aoMudar(); });
        l.append(cx, Object.assign(h('span', 'nome limp-nome', i.nome), {title: i.nome}), h('span', 'est', i.info)); return l;
      }) : [h('p', 'nota vazio', itens.length ? 'Nenhuma obra com esse nome.' : 'Nenhuma obra aqui.')]));
      lista.scrollTop = topo;
    }
    busca.addEventListener('input', () => { filtro = busca.value.trim().toLowerCase(); desenhar(); });
    const todas = btn('Marcar todas', 'pequeno', () => { const v = visiveis(), tudo = v.length && v.every((i) => marcados.has(i.nome)); v.forEach((i) => tudo ? marcados.delete(i.nome) : marcados.add(i.nome)); desenhar(); aoMudar(); });
    const barra = h('div', 'webia-linha'); barra.append(busca, todas);
    raiz.append(barra, lista);
    return {el: raiz, barra, marcados, definir(novos) { itens = novos; [...marcados].forEach((n) => { if (!novos.some((i) => i.nome === n)) marcados.delete(n); }); desenhar(); aoMudar(); },
            marcar(nomes) { marcados.clear(); nomes.forEach((n) => marcados.add(n)); desenhar(); aoMudar(); }};
  }
  function marcador(texto, dica, marcado) {
    const l = h('label', 'marcar'), c = h('input'); c.type = 'checkbox'; c.checked = !!marcado; l.append(c, h('span', '', texto)); if (dica) l.title = dica; return {l, c};
  }

  /* ---- 2) capítulos baixados de várias obras → Lixeira */
  async function capitulos() {
    try { if (typeof carregar === 'function') await carregar(); } catch (_) {}
    const obras = bib.obras.filter((o) => o.capitulos.length);
    const {dlg, corpo} = janela('Limpar capítulos de várias obras');
    const nota = h('p', 'nota', 'Marque as obras cujos capítulos baixados você quer remover. Os capítulos vão para a Lixeira (dá para restaurar por 14 dias). A obra, a capa e o histórico de downloads ficam, então a verificação não oferece de novo o que você já baixou. Obras não marcadas não são tocadas.');
    const resumo = h('span', 'nota num'), ir = btn('Revisar exclusão…', 'perigo', revisar); ir.disabled = true;
    const soLidos = marcador('Só capítulos marcados como lidos', 'Mantém os capítulos que você ainda não leu.', false);
    const sel = seletor(atualizar);
    const lidasInteiras = obras.filter((o) => o.capitulos.every((c) => c.lido)).map((o) => o.nome);
    const info = (o) => { const l = o.capitulos.filter((c) => c.lido).length; return `${plural(o.capitulos.length, 'capítulo', 'capítulos')} · ${l === o.capitulos.length ? 'todos lidos' : plural(l, 'lido', 'lidos')}`; };
    sel.definir(obras.map((o) => ({nome: o.nome, info: info(o)})));
    const lidas = btn(`Marcar obras 100% lidas${lidasInteiras.length ? ` (${lidasInteiras.length})` : ''}`, 'pequeno', () => sel.marcar(lidasInteiras)); lidas.disabled = !lidasInteiras.length;
    lidas.title = 'Marca só as obras em que todos os capítulos baixados estão marcados como lidos.'; sel.barra.append(lidas);
    function atualizar() {
      const n = sel.marcados.size, caps = obras.filter((o) => sel.marcados.has(o.nome)).reduce((s, o) => s + (soLidos.c.checked ? o.capitulos.filter((c) => c.lido).length : o.capitulos.length), 0);
      resumo.textContent = n ? `${plural(n, 'obra marcada', 'obras marcadas')} · ${plural(caps, 'capítulo', 'capítulos')}` : 'Nenhuma obra marcada';
      ir.disabled = !n || !caps;
    }
    soLidos.c.addEventListener('change', atualizar);
    async function revisar() {
      ir.disabled = true;
      try {
        const nomes = [...sel.marcados], so_lidos = soLidos.c.checked;
        const p = await chamar('/api/biblioteca/limpeza/previa', {obras: nomes, so_lidos});
        if (!p.capitulos) { aviso('Nada para excluir nas obras marcadas.'); return; }
        const linhas = p.obras.map((o) => `• ${o.obra}: ${plural(o.capitulos, 'capítulo', 'capítulos')}, ${plural(o.arquivos, 'arquivo', 'arquivos')}`).join('\n');
        const ok = await Dialogo.confirmar(`Excluir os capítulos baixados de ${plural(p.obras.length, 'obra', 'obras')}?\n\n${linhas}\n\nTotal: ${plural(p.capitulos, 'capítulo', 'capítulos')} e ${plural(p.arquivos, 'arquivo', 'arquivos')} (${tam(p.bytes)}).\n\nVão para a Lixeira e podem ser restaurados por 14 dias. As obras, as capas e o registro do que já foi baixado ficam; as outras obras não são afetadas.`,
                                           {titulo: 'Excluir capítulos', ok: `Excluir ${plural(p.capitulos, 'capítulo', 'capítulos')}`, perigo: true});
        if (!ok) return;
        const r = await chamar('/api/biblioteca/limpeza/executar', {obras: nomes, so_lidos});
        const falhas = r.obras.filter((o) => o.erro);
        aviso(`${plural(r.capitulos, 'capítulo movido', 'capítulos movidos')} para a Lixeira.` + (falhas.length ? ` Falhou em ${falhas.map((o) => o.obra).join(', ')}: ${falhas[0].erro}` : ''));
        if (typeof carregar === 'function') carregar();
        if (!falhas.length) dlg.close(); else { sel.marcar(falhas.map((o) => o.obra)); }
      } catch (e) { aviso(e.message); } finally { atualizar(); }
    }
    const rodape = h('div', 'webia-linha limp-rodape'); rodape.append(resumo, ir);
    corpo.append(nota, h('section', 'webia-sec'), rodape);
    const sec = corpo.querySelector('.webia-sec'); sec.append(sel.el, soLidos.l);
    atualizar(); dlg.showModal();
  }

  /* ---- 3) acompanhamento das atualizações (nenhum capítulo é apagado aqui) */
  async function acompanhamento() {
    const {dlg, corpo} = janela('Obras acompanhadas nas atualizações');
    const nota = h('p', 'nota', 'Obra que terminou? Pare de acompanhá-la: ela sai das verificações (manual, periódica e “Atualizar todas”) e da lista de pendências, e não volta sozinha. Os capítulos baixados, o histórico de leitura e o registro do que já foi baixado não são apagados.');
    const secA = h('section', 'webia-sec'), secB = h('section', 'webia-sec');
    const resA = h('span', 'nota num'), parar = btn('Parar de acompanhar…', 'principal', pararAcao); parar.disabled = true;
    const concluida = marcador('Marcar como concluída no histórico', 'Anota na ficha da obra que ela terminou. Não apaga nada.', true);
    const limpaHist = marcador('Tirar também do histórico de verificações', 'Some o nome dela da lista “Histórico de verificações”.', false);
    const selA = seletor(() => { resA.textContent = selA.marcados.size ? plural(selA.marcados.size, 'obra marcada', 'obras marcadas') : 'Nenhuma obra marcada'; parar.disabled = !selA.marcados.size; });
    const resB = h('span', 'nota num'), voltar = btn('Voltar a acompanhar', '', voltarAcao); voltar.disabled = true;
    const selB = seletor(() => { resB.textContent = selB.marcados.size ? plural(selB.marcados.size, 'obra marcada', 'obras marcadas') : ''; voltar.disabled = !selB.marcados.size; });
    const rodA = h('div', 'webia-linha limp-rodape'); rodA.append(resA, parar);
    const rodB = h('div', 'webia-linha limp-rodape'); rodB.append(resB, voltar);
    secA.append(h('h4', '', 'Acompanhadas'), selA.el, concluida.l, limpaHist.l, rodA);
    secB.append(h('h4', '', 'Fora do acompanhamento'), selB.el, rodB);
    corpo.append(nota, secA, secB);
    function desenhar() {
      const d = atDados || {obras: [], removidas: []};
      selA.definir(d.obras.map((o) => ({nome: o.nome, info: o.novos.length ? plural(o.novos.length, 'capítulo novo', 'capítulos novos') : (o.ligada ? (typeof ROTULO_STATUS !== 'undefined' && ROTULO_STATUS[o.status]) || '' : 'verificação desligada')})));
      selB.definir((d.removidas || []).map((n) => ({nome: n, info: 'fora do acompanhamento'})));
      secB.hidden = !(d.removidas || []).length;
    }
    async function pararAcao() {
      const nomes = [...selA.marcados];
      if (!await Dialogo.confirmar(`Parar de acompanhar ${plural(nomes.length, 'obra', 'obras')}?\n\n${nomes.map((n) => '• ' + n).join('\n')}\n\nDeixam de ser verificadas e de aparecer como obras com pendências. Nenhum capítulo é apagado e você pode voltar a acompanhá-las aqui.`, {titulo: 'Parar de acompanhar', ok: 'Parar de acompanhar'})) return;
      parar.disabled = true;
      try {
        const r = await chamar('/api/verificacao/parar', {obras: nomes, concluida: concluida.c.checked, limpar_historico: limpaHist.c.checked});
        aviso(`${plural(r.removidas.length, 'obra deixou', 'obras deixaram')} de ser acompanhada${r.removidas.length === 1 ? '' : 's'}.`);
        await carregarAtualizacoes(); desenhar();
      } catch (e) { aviso(e.message); parar.disabled = !selA.marcados.size; }
    }
    async function voltarAcao() {
      voltar.disabled = true;
      try {
        const r = await chamar('/api/verificacao/parar', {obras: [...selB.marcados], remover: false});
        aviso(`${plural(r.voltaram.length, 'obra volta', 'obras voltam')} a ser acompanhada${r.voltaram.length === 1 ? '' : 's'}.`);
        await carregarAtualizacoes(); desenhar();
      } catch (e) { aviso(e.message); }
    }
    desenhar(); dlg.showModal();
  }
  return {capitulos, acompanhamento};
})();
document.getElementById('abrir-limpeza')?.addEventListener('click', () => Limpeza.capitulos());
document.getElementById('at-gerenciar')?.addEventListener('click', (ev) => { ev.preventDefault(); ev.stopPropagation(); Limpeza.acompanhamento(); });   // fica dentro do <summary>: não pode recolher o bloco
