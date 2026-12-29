/* Tradução com IA na web (ChatGPT, Gemini, Claude...): preparar textos, copiar/baixar, importar de volta.
   Sem API, sem chave e sem modelo local: a tradução é feita por você no site da IA. */
(() => {
  const h = (tag, classe, texto) => { const e = document.createElement(tag); if (classe) e.className = classe; if (texto != null) e.textContent = texto; return e; };
  const btn = (texto, classe, aoClicar) => { const b = h('button', 'btn ' + (classe || ''), texto); b.type = 'button'; b.addEventListener('click', aoClicar); return b; };
  let dlg = null, timer = 0;

  async function copiar(texto) {
    try { await navigator.clipboard.writeText(texto); return true; } catch (_) { /* sem permissão: cai para o método antigo */ }
    const t = h('textarea'); t.value = texto; t.style.cssText = 'position:fixed;opacity:0'; document.body.append(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (_) {} t.remove(); return ok;
  }
  function baixarTexto(nome, conteudo) {
    const a = h('a'); a.href = URL.createObjectURL(new Blob([conteudo], {type: 'text/plain;charset=utf-8'})); a.download = nome; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  async function baixarServidor(corpo, caminho = '/api/web/baixar') {                                // um arquivo ou ZIP organizado, montado pelo servidor
    const r = await fetch(rota(caminho), {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(corpo)});
    if (!r.ok) { let j = {}; try { j = await r.json(); } catch (_) {} throw new Error(j.erro || `Erro ${r.status}`); }
    const nome = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '')?.[1] || 'textos.zip';
    const a = h('a'); a.href = URL.createObjectURL(await r.blob()); a.download = nome; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* Importação do texto traduzido (colar ou TXT): vale para a biblioteca inteira, então serve à janela de uma obra e à de várias. */
  function criarImportacao(obraNome, chaveRasc, aoMudar) {
    /* ---- 3. importar */
    const sImp = h('section', 'webia-sec'); sImp.append(h('h4', '', 'Importar a tradução'));
    const area = h('textarea', 'webia-area'); area.rows = 6; area.placeholder = 'Cole aqui a tradução que a IA devolveu (várias partes podem ser coladas juntas ou em vezes diferentes)…'; area.spellcheck = false;
    area.setAttribute('aria-label', 'Texto traduzido');
    const arq = h('input'); arq.type = 'file'; arq.multiple = true; arq.accept = '.txt,text/plain'; arq.hidden = true;
    const nomes = h('span', 'nota');
    arq.addEventListener('change', () => { nomes.textContent = arq.files.length ? `${arq.files.length} arquivo(s) escolhido(s)` : ''; });
    const relatorio = h('div', 'webia-relatorio'); relatorio.setAttribute('role', 'status');
    const conteudos = async () => [area.value, ...(await Promise.all([...arq.files].map((f) => f.text())))].filter((t) => t.trim());
    const enviar = async (gravar) => {
      const textos = await conteudos();
      if (!textos.length) { aviso('Cole o texto traduzido ou escolha os arquivos TXT.'); return; }
      let r; try { r = await chamar('/api/web/importar', {obra: obraNome, textos, gravar}); } catch (e) { aviso(e.message); return; }
      seq++; final.textContent = ''; final.className = 'nota';
      mostrar(r, gravar);
      if (!gravar) return;
      if (r.relatorio.capitulos.length && !r.relatorio.capitulos.some((c) => c.original_reenviado)) limparRasc();   // só limpa depois de gravar com sucesso
      aoMudar();
      if (r.aviso) { final.className = 'nota aviso'; final.textContent = r.aviso; }
      if (r.aplicando?.length && r.iniciou) { document.dispatchEvent(new CustomEvent('traducao-iniciada')); confirmar(r.aplicando, Object.fromEntries(r.relatorio.capitulos.map((c) => [c.rel, c.rotulo]))); }
    };
                           // rascunho: sobrevive a fechar o modal e a recarregar a página
    try { area.value = localStorage.getItem(chaveRasc) || ''; } catch (_) {}
    let tRasc = 0;
    area.addEventListener('input', () => { clearTimeout(tRasc); tRasc = setTimeout(() => { try { area.value ? localStorage.setItem(chaveRasc, area.value) : localStorage.removeItem(chaveRasc); } catch (_) {} }, 400); });
    const limparRasc = () => { clearTimeout(tRasc); try { localStorage.removeItem(chaveRasc); } catch (_) {} area.value = ''; };
    const escolher = btn('Escolher arquivos TXT…', '', () => arq.click());
    const acoesImp = h('div', 'webia-linha');
    acoesImp.append(btn('Limpar rascunho', 'pequeno', limparRasc), escolher, nomes, btn('Verificar (não grava)', '', () => enviar(false)), btn('Importar', 'principal', () => enviar(true)), arq);
    sImp.append(area, acoesImp, relatorio);

    function mostrar(r, gravou) {
      const rel = r.relatorio, linhasR = [], caps = rel.capitulos;
      const novas = caps.reduce((n, c) => n + c.novas, 0);
      const cab2 = `${rel.linhas} linha(s) de fala reconhecida(s)` + (rel.introducao_ignorada ? ` · ${rel.introducao_ignorada} linha(s) da introdução de instruções reconhecida(s) e ignorada(s)` : '') + (rel.total_fora ? ` · ${rel.total_fora} linha(s) fora da estrutura ignorada(s)` : '');
      linhasR.push(['nota', cab2]);
      if (!caps.length) linhasR.push(['erro', 'Nada foi importado: nenhum identificador conhecido foi encontrado. Confira se colou o texto devolvido pela IA, com as linhas [código:fala] intactas.']);
      caps.forEach((c) => {
        if (c.original_reenviado) { linhasR.push(['erro', `${c.rotulo}: REJEITADO — o texto colado é o original, sem tradução (${c.iguais_ao_original.length} falas iguais ao original). Nada deste capítulo foi importado.`]); return; }
        const ok = c.completo && !c.desconhecidos.length && !c.duplicados.length && !c.quebrados.length && !c.vazios.length;
        linhasR.push([ok ? 'ok' : (c.completo ? 'aviso' : 'erro'), `${c.rotulo}: ${c.ja_importados + c.novas}/${c.esperados} textos recebidos${gravou ? '' : ` (${c.novas} novos)`}` + (c.completo ? ' · todas as falas recebidas (o capítulo só fica “traduzido” quando terminar de carregar)' : ` · faltam ${c.qtd_faltam}`)]);
        const det = (rot, v) => { if (v.length) linhasR.push(['nota', `   ${rot}: ${v.join(', ')}`]); };
        linhasR.push([c.faltam.length ? 'erro' : 'nota', '   ' + c.mensagem]);
        if (c.ausentes.length) linhasR.push(['nota ausentes', '   Identificadores que faltam:\n' + c.ausentes.join(c.ausentes.length > 30 ? ' ' : '\n')]);
        if (c.mantidas.length) linhasR.push(['nota', `   já traduzidos antes (mantida a tradução anterior, não sobrescrita): ${c.mantidas.join(', ')}`]);
        det('identificador desconhecido (ignorado)', c.desconhecidos); det('duplicados com textos diferentes (ignorados)', c.duplicados);
        det('linha quebrada ou com texto extra (ignorada)', c.quebrados); det('sem texto traduzido (ignorada)', c.vazios);
        if (c.iguais_ao_original.length) linhasR.push(['aviso', `   iguais ao original (aceitas, confira se deviam mudar): ${c.iguais_ao_original.join(', ')}`]);
      });
      const amb = Object.entries(rel.codigos_ambiguos || {});
      if (amb.length) linhasR.push(['erro', 'Código repetido em mais de um capítulo (nada importado para eles): ' + amb.map(([k, v]) => `${k} → ${v.join(' / ')}`).join('; ')]);
      if (rel.codigos_desconhecidos.length) linhasR.push(['aviso', `Códigos de capítulo desconhecidos (ignorados): ${rel.codigos_desconhecidos.join(', ')}. Prepare os textos e exporte de novo.`]);
      if (rel.total_fora) linhasR.push(['nota', `Fora da estrutura (ignoradas): ${rel.linhas_fora_da_estrutura.join(' | ')}`]);
      const incompletos = caps.filter((c) => !c.completo);
      if (!gravou) linhasR.push(['nota', 'Verificação feita: nada foi gravado.']);
      else if (!novas && !caps.some((c) => c.ja_importados)) linhasR.push(['erro', 'Nada foi importado: nenhuma tradução válida foi encontrada no texto colado.']);
      else if (incompletos.length) linhasR.push(['aviso', `Traduções válidas guardadas (${novas} nova(s)). ${incompletos.length} capítulo(s) ainda incompleto(s): importe as falas que faltam e ele é aplicado sozinho. Nada foi aplicado neles.`]);
      relatorio.replaceChildren(...linhasR.map(([cl, t]) => { const p = h('p', 'nota ' + cl, t); if (cl.includes('ausentes')) p.style.whiteSpace = 'pre-wrap'; return p; }));
    }
    const final = h('p', 'nota'); final.setAttribute('role', 'status'); relatorio.after(final);
    let seq = 0;
    async function confirmar(rels, rotulos) {                              // só diz "aplicado" depois de conferir no capítulo
      const meu = ++seq, nome = (r) => rotulos[r] || r;
      final.className = 'nota aviso'; final.textContent = `Aplicando ${rels.length} capítulo(s)… aguarde a confirmação.`;
      let ultimo = {}, parou = 0;
      for (let k = 0; k < 400 && meu === seq && dlg; k++) {
        await new Promise((r) => setTimeout(r, 1500));
        try {
          ultimo = (await chamar('/api/web/aplicados', {rels})).aplicados;
          const t = await ler('/api/traducao/estado', '&log=0');
          if (rels.every((r) => ultimo[r])) break;
          parou = t.estado === 'executando' ? 0 : parou + 1;
          if (parou >= 3) break;                                          // a tarefa acabou e o capítulo não ficou aplicado
        } catch (_) {}
      }
      if (meu !== seq) return;
      const ok = rels.filter((r) => ultimo[r]), mal = rels.filter((r) => !ultimo[r]);
      final.className = 'nota ' + (mal.length ? (ok.length ? 'aviso' : 'erro') : 'ok');
      final.textContent = (ok.length ? `Concluído e aplicado: ${ok.map(nome).join(', ')}. ` : '') + (mal.length ? `NÃO aplicado: ${mal.map(nome).join(', ')} — veja a aba Traduções; as traduções importadas continuam guardadas, clique em Importar de novo para tentar outra vez.` : 'Os capítulos já podem ser lidos.');
      aoMudar();
    }
    return sImp;
  }

  /* Exportação, a mesma para uma obra e para várias: o que entra (por obra), copiar/baixar, e o resto recolhido.
     `pedido()` = corpo do pedido; `porObra()` = [[obra, nº de capítulos marcados]]; `fora()` = prontos que não estão marcados. */
  function painelExportar({caminho, caminhoZip, grupo, pedido, porObra, fora, incluir, assinatura}) {
    const sec = h('section', 'webia-sec webia-exp');
    const marca = (tipo, texto, marcado) => { const i = h('input'); i.type = tipo; i.checked = !!marcado; const l = h('label', 'marcar'); l.append(i, ' ' + texto); return [i, l]; };
    const [cbIntro, lIntro] = marca('checkbox', 'Incluir as instruções para a IA', true);
    const [cbPend, lPend] = marca('checkbox', 'Só as falas ainda sem tradução');
    const [rUm, lUm] = marca('radio', 'Um arquivo', true), [rVarios, lVarios] = marca('radio', 'Dividir em arquivos de até');
    rUm.name = rVarios.name = grupo;
    const limite = h('input'); limite.type = 'number'; limite.min = '2000'; limite.max = '100000'; limite.step = '1000'; limite.setAttribute('aria-label', 'Caracteres por arquivo');
    lVarios.append(' ', limite, ' caracteres');
    const opcoes = h('details', 'webia-mais'); opcoes.append(h('summary', '', 'Opções'), lIntro, lPend, lUm, lVarios);
    const resumo = h('div', 'webia-resumo'); resumo.setAttribute('role', 'status');
    const resultado = h('div', 'webia-resultado');
    sec.append(resumo, resultado, opcoes);
    const corpo = () => ({...pedido(), introducao: cbIntro.checked, somente_pendentes: cbPend.checked, dividir: rVarios.checked, limite: Number(limite.value) || 12000});
    const copiarArq = async (a) => aviso((await copiar(a.conteudo)) ? `“${a.nome}” copiado. Cole na IA.` : 'Não consegui copiar; abra “Ver o texto” e use Ctrl+C, ou baixe o arquivo.');
    let assin = null, verTexto = false, vez = 0;
    function cabecalho(arqs) {
      const obras = porObra(), caps = obras.reduce((n, [, q]) => n + q, 0), falas = arqs.reduce((n, a) => n + a.textos, 0), resto = fora(), letras = arqs.reduce((n, a) => n + a.caracteres, 0);
      const linhas = [h('strong', '', caps ? `${caps} capítulo${caps === 1 ? '' : 's'} de ${obras.length} obra${obras.length === 1 ? '' : 's'}${falas ? ` · ${falas} falas · ${letras.toLocaleString('pt-BR')} caracteres` : ''}` : 'Nenhum capítulo marcado')];
      obras.forEach(([nome, q]) => linhas.push(h('span', 'nota', `${nome}: ${q} capítulo${q === 1 ? '' : 's'}`)));
      if (resto) { const p = h('span', 'nota aviso', `${resto} capítulo${resto === 1 ? ' pronto está' : 's prontos estão'} fora da seleção. `); p.append(btn('Incluir', 'pequeno', incluir)); linhas.push(p); }
      resumo.replaceChildren(...linhas);
    }
    async function gerar() {
      const ped = corpo(), chave = JSON.stringify(ped) + '|' + (assinatura ? assinatura(ped) : '') + '|' + fora();
      if (chave === assin) return;                                       // nada mudou: não refaz (e não pisca)
      assin = chave; const meu = ++vez;
      if (!ped.rels.length) { cabecalho([]); resultado.replaceChildren(); return; }
      let r; try { r = await chamar(caminho, ped); } catch (e) { if (meu === vez) { assin = null; cabecalho([]); resultado.replaceChildren(h('p', 'nota erro', e.message)); } return; }
      if (meu !== vez) return;                                           // a seleção mudou enquanto o pedido ia: vale o mais novo
      const arqs = r.arquivos; cabecalho(arqs); resultado.replaceChildren();
      arqs.forEach((a) => {
        const linha = h('div', 'webia-arq');
        if (arqs.length > 1) linha.append(h('span', 'nome', a.nome), h('span', 'nota num', `${a.capitulos} cap. · ${a.textos} falas · ${a.caracteres.toLocaleString('pt-BR')} caracteres`));
        linha.append(btn(arqs.length === 1 ? 'Copiar textos' : 'Copiar', arqs.length === 1 ? 'principal webia-copiar' : 'principal pequeno', () => copiarArq(a)), btn(arqs.length === 1 ? 'Baixar .txt' : 'Baixar', arqs.length === 1 ? '' : 'pequeno', () => baixarTexto(a.nome, a.conteudo)));
        resultado.append(linha);
      });
      if (arqs.length > 1) resultado.append(btn('Baixar todos (ZIP)', '', async () => { try { await baixarServidor(corpo(), caminhoZip); } catch (e) { aviso(e.message); } }));
      const det = h('details', 'webia-mais'); det.open = verTexto; det.addEventListener('toggle', () => { verTexto = det.open; });
      det.append(h('summary', '', 'Ver o texto'), ...arqs.map((a) => { const t = h('textarea', 'webia-area webia-previa'); t.readOnly = true; t.rows = 10; t.value = a.conteudo; t.spellcheck = false; t.setAttribute('aria-label', 'Conteúdo de ' + a.nome); return t; }));
      resultado.append(det);
    }
    [cbIntro, cbPend, rUm, rVarios, limite].forEach((i) => i.addEventListener('change', gerar));
    return {sec, gerar, limite};
  }

  function abrir(obra, preselecionados = new Set(), abaInicial = 0) {

    if (dlg) dlg.remove();
    dlg = h('dialog', 'webia'); dlg.setAttribute('aria-label', 'Tradução com IA na web');
    const estado = new Map(); let linhas = [];                           // só os capítulos que ainda precisam de tradução (vêm do servidor)                                            // rel → {textos, importados, completo}
    const marcados = new Set(), jaVistos = new Set();
    preselecionados.forEach((r) => marcados.add(r));
    const cab = h('div', 'webia-cab'); cab.append(h('h3', '', `IA na web — ${obra.nome}`));
    const fechar = btn('✕', 'webia-x', () => dlg.close()); fechar.setAttribute('aria-label', 'Fechar'); cab.append(fechar);
    const nota = h('p', 'nota', 'Copie os textos, traduza na IA (ChatGPT, Gemini ou Claude) e cole a resposta em Importar.');

    /* ---- 1. capítulos */
    const sCaps = h('section', 'webia-sec'); sCaps.append(h('h4', '', 'Capítulos'));
    const lista = h('div', 'webia-lista'); lista.setAttribute('role', 'group'); lista.setAttribute('aria-label', 'Capítulos');
    const resumoSel = h('span', 'nota num'), preparo = h('p', 'nota');
    const acoesCaps = h('div', 'webia-linha');
    const btnTodos = btn('Selecionar todos', 'pequeno', () => { const sel = linhas.filter((c) => !travado(c.rel)); const todos = sel.length === marcados.size; marcados.clear(); if (!todos) sel.forEach((c) => marcados.add(c.rel)); desenharLista(); exp.gerar(); });
    let carregou = false, ocupado = false; const emFila = new Set();                   // preparação em andamento: não deixa pedir de novo
    const novos = () => [...marcados].filter((r) => !estado.get(r)?.textos && !emFila.has(r));
    const jaImportado = (r) => !!estado.get(r)?.completo;                  // todos os textos já voltaram da IA: só falta aplicar nas imagens; não é mais "pendente" de escolher nem de preparar
    const travado = (r) => jaImportado(r) || (emFila.has(r) && !estado.get(r)?.textos);   // em preparo: não dá para marcar até os textos ficarem prontos
    const btnPreparar = btn('Preparar textos dos selecionados', 'principal pequeno', async () => {
      const rels = novos();
      if (!rels.length) { aviso('Os capítulos selecionados já estão preparados (ou sendo preparados).'); return; }
      try { await chamar('/api/traduzir', {rels, motor: 'web'}); ocupado = true; rels.forEach((r) => emFila.add(r)); desenharLista(); aviso(`Preparando ${rels.length} capítulo(s): detecta os balões e lê o texto. Acompanhe na aba Traduções.`); document.dispatchEvent(new CustomEvent('traducao-iniciada')); }
      catch (e) { aviso(e.message); }
    });
    acoesCaps.append(btnTodos, btnPreparar, resumoSel);
    sCaps.append(lista, acoesCaps, preparo);

    function desenharLista() {
      const topo = lista.scrollTop;
      if (!linhas.length) { lista.replaceChildren(h('p', 'nota vazio', carregou ? 'Todos os capítulos desta obra já estão traduzidos.' : 'Carregando…')); resumo(); return; }
      [...marcados].forEach((r) => { if (travado(r)) marcados.delete(r); });
      lista.replaceChildren(...linhas.slice().reverse().map((c) => {
        const e = estado.get(c.rel), l = h('label', 'webia-cap');
        const i = h('input'); i.type = 'checkbox'; i.checked = marcados.has(c.rel); i.disabled = travado(c.rel);
        i.addEventListener('change', () => { if (i.checked) marcados.add(c.rel); else marcados.delete(c.rel); resumo(); exp.gerar(); });
        // "traduzido" só existe na Biblioteca, quando a tradução já está aplicada e dá para ler. Aqui a lista é de capítulos que ainda NÃO estão prontos:
        // o que chegou da IA são "textos recebidos"; enquanto o programa limpa os balões e coloca o texto, o capítulo está "carregando".
        const carregando = emFila.has(c.rel);
        const t = !e?.textos && carregando ? 'preparando…'
          : e?.textos ? (e.completo ? (carregando ? `Carregando tradução… (${e.importados}/${e.textos} textos recebidos)` : `${e.importados}/${e.textos} textos recebidos · falta aplicar nas imagens`)
            : `${e.importados}/${e.textos} textos recebidos` + (e.importados ? ` · parcial, faltam ${e.textos - e.importados}` : ' · preparado'))
          : (e?.incompleta ? `${e.incompleta} fala(s) com erro · preparar de novo` : 'textos não preparados');
        if (jaImportado(c.rel)) l.classList.add('importado');
        l.append(i, h('span', 'nome', c.numero != null && c.numero !== '' ? 'Cap. ' + c.numero : c.rotulo), h('span', 'est' + (e?.textos || carregando ? ' ativo' : ''), t));
        return l;
      }));
      lista.scrollTop = topo; resumo();
    }
    function resumo() {
      resumoSel.textContent = `${marcados.size} marcado${marcados.size === 1 ? '' : 's'}`;
      btnPreparar.hidden = !linhas.some((c) => !estado.get(c.rel)?.textos);
      btnPreparar.disabled = !novos().length;       // com preparação em andamento, capítulos da mesma obra entram nela
    }
    const comTextos = () => linhas.filter((c) => estado.get(c.rel)?.textos && !jaImportado(c.rel)).map((c) => c.rel);
    async function atualizar() {
      try {
        const t = await ler('/api/traducao/estado', '&log=0'), a = (t.itens || []).find((i) => i.estado === 'traduzindo');
        ocupado = t.estado === 'executando'; emFila.clear(); (t.itens || []).forEach((i) => { if (ocupado && (i.estado === 'fila' || i.estado === 'traduzindo')) emFila.add(i.rel); });
        preparo.textContent = t.estado === 'executando' ? `Preparando textos${a ? ': ' + a.nome + (a.etapa ? ' — ' + a.etapa : '') : '…'} (pode levar alguns minutos; o conteúdo aparece abaixo quando terminar).` : '';
      } catch (_) {}
      try {
        const r = await chamar('/api/web/capitulos', {obra: obra.nome});
        const primeira = !carregou; estado.clear(); linhas = r.capitulos; carregou = true; [...marcados].forEach((m) => { if (!r.capitulos.some((c) => c.rel === m)) marcados.delete(m); });
        r.capitulos.forEach((c) => { estado.set(c.rel, c); if (c.completo) marcados.delete(c.rel); else if (c.textos && !jaVistos.has(c.rel)) { jaVistos.add(c.rel); if (primeira) marcados.add(c.rel); } });   // marca sozinho só o que já estava preparado ao abrir; o que fica pronto depois, você marca (não entra no pedido sem querer). Importado por completo nunca volta a ser selecionado
        exp.limite.value = exp.limite.value || r.limite_padrao; desenharLista(); exp.gerar();
      } catch (e) { /* janela fechada ou servidor ocupado: tenta na próxima */ }
    }

    const incluidos = () => comTextos().filter((r) => marcados.has(r));
    const exp = painelExportar({caminho: '/api/web/exportar', caminhoZip: '/api/web/baixar', grupo: 'webia-modo',
      pedido: () => ({obra: obra.nome, rels: incluidos()}), porObra: () => (incluidos().length ? [[obra.nome, incluidos().length]] : []),
      fora: () => comTextos().length - incluidos().length, incluir: () => { comTextos().forEach((r) => marcados.add(r)); desenharLista(); exp.gerar(); },
      assinatura: (p) => p.rels.map((r) => estado.get(r)?.textos).join(',')});
    const sUm = h('div'); sUm.append(sCaps, exp.sec);

    const sImp = criarImportacao(obra.nome, 'webia-rascunho:' + obra.nome, () => atualizar());

    /* ---- 4. glossário da obra */
    const sGlo = h('section', 'webia-sec'); sGlo.append(h('h4', '', 'Glossário da obra'));
    sGlo.append(h('p', 'nota', 'Um termo por linha, no formato TERMO = tradução. Para explicar a obra à IA (gênero dos personagens, quem trata quem como), use uma linha __contexto__ = ... Vale só para esta obra: entra na introdução enviada à IA e é conferido pelo tradutor local.'));
    const areaGlo = h('textarea', 'webia-area'); areaGlo.rows = 8; areaGlo.spellcheck = false; areaGlo.setAttribute('aria-label', 'Glossário');
    const doTexto = (t) => Object.fromEntries(t.split('\n').map((l) => l.split('=')).filter((p) => p.length >= 2 && p[0].trim()).map((p) => [p[0].trim(), p.slice(1).join('=').trim()]));
    (async () => { try { const g = await chamar('/api/web/glossario', {obra: obra.nome}); areaGlo.value = Object.entries(g.termos).map(([k, v]) => `${k} = ${v}`).join('\n'); } catch (_) {} })();
    sGlo.append(areaGlo, btn('Salvar glossário', 'principal', async () => { try { const g = await chamar('/api/web/glossario/salvar', {obra: obra.nome, termos: doTexto(areaGlo.value)}); aviso(`Glossário salvo: ${Object.keys(g.termos).length} termo(s).`); } catch (e) { aviso(e.message); } }));

    /* ---- 5. revisão por IA */
    const sRev = h('section', 'webia-sec'); sRev.append(h('h4', '', 'Revisão por IA'));
    sRev.append(h('p', 'nota', 'Exporta só as falas marcadas “revisar” ou “erro” (original + tradução atual). Cole a resposta da IA abaixo: só essas falas são atualizadas.'));
    const areaRev = h('textarea', 'webia-area'); areaRev.rows = 5; areaRev.spellcheck = false; areaRev.setAttribute('aria-label', 'Texto revisado');
    const saidaRev = h('p', 'nota'); saidaRev.setAttribute('role', 'status');
    const enviarRev = async (gravar) => {
      if (!areaRev.value.trim()) { aviso('Cole o texto revisado.'); return; }
      try { const r = await chamar('/api/web/revisao/importar', {obra: obra.nome, textos: [areaRev.value], gravar}); saidaRev.className = 'nota ' + (r.alteradas ? 'ok' : 'erro'); saidaRev.textContent = `${gravar ? 'Atualizadas' : 'Atualizaria'} ${r.alteradas} fala(s)` + (r.ignoradas.length ? ` · ${r.ignoradas.length} ignorada(s): ${r.ignoradas.slice(0, 5).map((x) => x.id + ' (' + x.motivo + ')').join(', ')}` : '') + (r.desconhecidas ? ` · ${r.desconhecidas} linha(s) com código desconhecido` : ''); if (gravar && r.alteradas) { areaRev.value = ''; document.dispatchEvent(new CustomEvent('biblioteca-mudou')); } } catch (e) { aviso(e.message); }
    };
    sRev.append(btn('Copiar falas para revisar', 'principal pequeno', async () => { try { const r = await chamar('/api/web/revisao/exportar', {obra: obra.nome}); aviso((await copiar(r.arquivo.conteudo)) ? `${r.arquivo.textos} fala(s) copiada(s). Cole na IA.` : 'Não consegui copiar.'); } catch (e) { aviso(e.message); } }),
      areaRev, h('div', 'webia-linha').appendChild(btn('Verificar (não grava)', '', () => enviarRev(false))).parentNode, saidaRev);
    sRev.querySelector('.webia-linha').append(btn('Aplicar revisão', 'principal', () => enviarRev(true)));

    const abas = h('div', 'webia-abas'), corpo = h('div', 'webia-corpo'), secoes = [sUm, sImp, sGlo, sRev];
    abas.setAttribute('role', 'tablist');
    const botoes = ['Exportar', 'Importar', 'Glossário', 'Revisão'].map((t, k) => { const b = h('button', 'webia-aba', t); b.type = 'button'; b.setAttribute('role', 'tab'); b.addEventListener('click', () => ir(k)); return b; });
    function ir(k) { secoes.forEach((x, i) => { x.hidden = i !== k; botoes[i].classList.toggle('ativa', i === k); botoes[i].setAttribute('aria-selected', String(i === k)); }); corpo.scrollTop = 0; }
    abas.append(...botoes); corpo.append(nota, ...secoes); ir(abaInicial);
    dlg.append(cab, abas, corpo);
    document.body.append(dlg);
    dlg.addEventListener('close', () => { clearInterval(timer); dlg.remove(); dlg = null; });
    desenharLista(); atualizar(); timer = setInterval(atualizar, 4000);
    dlg.showModal();
  }
  /* Janela única para reunir textos preparados de VÁRIAS obras: exporta tudo junto (cada capítulo com cabeçalho "=== OBRA: … ===") e importa a resposta de uma vez. */
  function abrirVarias() {
    if (dlg) dlg.remove();
    clearInterval(timer);
    dlg = h('dialog', 'webia'); dlg.setAttribute('aria-label', 'Exportar várias obras para a IA na web');
    let obras = [], primeira = true;
    const marcados = new Set();
    const cab = h('div', 'webia-cab'); cab.append(h('h3', '', 'Exportar várias obras'));
    const fechar = btn('✕', 'webia-x', () => dlg.close()); fechar.setAttribute('aria-label', 'Fechar'); cab.append(fechar);
    const nota = h('p', 'nota', 'Marque o que vai junto, copie, traduza na IA e cole a resposta em Importar. Cada capítulo leva o nome da obra.');

    const sSel = h('section', 'webia-sec'); sSel.append(h('h4', '', 'Obras e capítulos'));
    const lista = h('div', 'webia-lista'); lista.setAttribute('role', 'group'); lista.setAttribute('aria-label', 'Obras com textos preparados');
    const todosRels = () => obras.flatMap((o) => o.capitulos.map((c) => c.rel));
    const acoes = h('div', 'webia-linha');
    acoes.append(btn('Selecionar tudo', 'pequeno', () => { const t = todosRels(); const todos = t.length === marcados.size; marcados.clear(); if (!todos) t.forEach((r) => marcados.add(r)); desenhar(); exp.gerar(); }));
    sSel.append(lista, acoes);

    function desenhar() {
      const topo = lista.scrollTop;
      if (!obras.length) { lista.replaceChildren(h('p', 'nota vazio', 'Nenhuma obra com textos preparados. Na Biblioteca, use Traduzir com o motor “IA na web”.')); return; }
      lista.replaceChildren(...obras.map((o) => {
        const grupo = h('div', 'webia-obra');
        const rels = o.capitulos.map((c) => c.rel), nMarc = rels.filter((r) => marcados.has(r)).length;
        const cabO = h('label', 'webia-cap webia-obra-cab'), cx = h('input'); cx.type = 'checkbox'; cx.checked = nMarc === rels.length; cx.indeterminate = nMarc > 0 && nMarc < rels.length;
        cx.addEventListener('change', () => { rels.forEach((r) => cx.checked ? marcados.add(r) : marcados.delete(r)); desenhar(); exp.gerar(); });
        cabO.append(cx, h('strong', 'nome', o.obra), h('span', 'est', `${nMarc} de ${o.capitulos.length} capítulo(s)`));
        grupo.append(cabO);
        o.capitulos.forEach((c) => {
          const l = h('label', 'webia-cap webia-cap-filho'), i = h('input'); i.type = 'checkbox'; i.checked = marcados.has(c.rel);
          i.addEventListener('change', () => { if (i.checked) marcados.add(c.rel); else marcados.delete(c.rel); desenhar(); exp.gerar(); });
          l.append(i, h('span', 'nome', c.numero != null && c.numero !== '' ? 'Cap. ' + c.numero : c.rotulo), h('span', 'est ativo', c.importados ? `${c.importados}/${c.textos} textos recebidos` : `${c.textos} textos`));
          grupo.append(l);
        });
        return grupo;
      }));
      lista.scrollTop = topo;
    }
    async function atualizar() {
      try {
        const r = await chamar('/api/web/obras-preparadas', {});
        obras = r.obras; const existentes = new Set(todosRels()); [...marcados].forEach((m) => { if (!existentes.has(m)) marcados.delete(m); });
        if (!exp.limite.value) exp.limite.value = r.limite_padrao;
        if (primeira) { primeira = false; todosRels().forEach((m) => marcados.add(m)); }   // abre com tudo que já está pronto; o que ficar pronto depois, você inclui
        desenhar(); exp.gerar();
      } catch (_) { /* tenta na próxima */ }
    }

    const exp = painelExportar({caminho: '/api/web/exportar-varias', caminhoZip: '/api/web/baixar-varias', grupo: 'webia-modo-varias',
      pedido: () => ({rels: todosRels().filter((r) => marcados.has(r))}),
      porObra: () => obras.map((o) => [o.obra, o.capitulos.filter((c) => marcados.has(c.rel)).length]).filter(([, n]) => n),
      fora: () => todosRels().filter((r) => !marcados.has(r)).length, incluir: () => { todosRels().forEach((r) => marcados.add(r)); desenhar(); exp.gerar(); },
      assinatura: () => todosRels().join(',')});
    const sUm = h('div'); sUm.append(sSel, exp.sec);

    const sImp = criarImportacao('', 'webia-rascunho:varias', () => atualizar());

    const abas = h('div', 'webia-abas'), corpo = h('div', 'webia-corpo'), secoes = [sUm, sImp];
    abas.setAttribute('role', 'tablist');
    const botoes = ['Exportar', 'Importar'].map((t, k) => { const b = h('button', 'webia-aba', t); b.type = 'button'; b.setAttribute('role', 'tab'); b.addEventListener('click', () => ir(k)); return b; });
    function ir(k) { secoes.forEach((x, i) => { x.hidden = i !== k; botoes[i].classList.toggle('ativa', i === k); botoes[i].setAttribute('aria-selected', String(i === k)); }); corpo.scrollTop = 0; }
    abas.append(...botoes); corpo.append(nota, ...secoes); ir(0);
    dlg.append(cab, abas, corpo);
    document.body.append(dlg);
    dlg.addEventListener('close', () => { clearInterval(timer); dlg.remove(); dlg = null; });
    desenhar(); atualizar(); timer = setInterval(atualizar, 5000);
    dlg.showModal();
  }
  window.WebIA = {abrir, abrirVarias};
})();
