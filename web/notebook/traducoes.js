/* Aba Traduções: acompanha a tradução em andamento (a mesma tarefa usada pela Biblioteca e pelo "Traduzir automaticamente"). */
(() => {
  let cursorLog = 0, rodando = false, vistoInicio = 0, pendente = null;
  const ROTULO = {fila: 'Na fila', traduzindo: 'Traduzindo…', pronto: 'Pronto', falhou: 'Falhou', cancelado: 'Cancelado', aguardando: 'Aguardando IA web', interrompido: 'Interrompido'};
  const hms = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + 'h ' : '') + (h || m ? String(m).padStart(h ? 2 : 1, '0') + 'min ' : '') + String(x).padStart(h || m ? 2 : 1, '0') + 's'; };
  const visivel = () => !$('pg-traducoes').hidden;

  /* uma linha de capítulo; `daObra` = os itens da mesma obra (cancelar só este capítulo só faz sentido se há outro na fila dela) */
  function linhaItem(i, ativo, daObra) {
      const li = document.createElement('li'); li.className = i.estado;
      const nome = document.createElement('span'); nome.className = 'nome'; nome.textContent = i.nome;
      const est = document.createElement('span'); est.className = 'est au-selo ' + ({traduzindo: 'ativo', pronto: 'ok', falhou: 'erro', cancelado: 'aviso', interrompido: 'aviso', aguardando: 'aviso'}[i.estado] || '');
      est.textContent = (ROTULO[i.estado] || i.estado) + (i.estado === 'traduzindo' && i.total ? ` ${Math.floor((i.feitas || 0) / i.total * 100)}%` : '')
        + (i.estado === 'traduzindo' && i.etapa ? ` · ${i.etapa}` : '');
      li.append(nome, est);
      if (i.rel && ativo && (i.estado === 'fila' || (i.estado === 'traduzindo' && daObra.length > 1))) {
        const x = document.createElement('button'); x.type = 'button'; x.className = 'btn pequeno'; x.textContent = 'Cancelar';
        x.title = i.estado === 'fila' ? 'Tirar da fila' : 'Cancelar só este capítulo (a fila continua)';
        x.addEventListener('click', async () => { await acao('/api/traducao/cancelar-item', {rel: i.rel}, (r) => (r.onde === 'fila' ? 'Capítulo tirado da fila.' : 'Cancelando este capítulo…')); sondar(); });
        li.append(x);
      }
      if (i.rel && i.estado === 'aguardando' && !daObra.agrupado) {          // no cartão da obra há um botão só
        const x = document.createElement('button'); x.type = 'button'; x.className = 'btn pequeno principal'; x.textContent = 'Exportar / importar';
        x.title = 'Abre o texto pronto para a IA e a área para colar a tradução';
        x.addEventListener('click', () => { const f = typeof achar === 'function' ? achar(i.rel) : null; if (f) WebIA.abrir(f.obra, new Set([i.rel])); else aviso('Abra a obra na Biblioteca → Mais ações → Glossário e revisão.'); });
        li.append(x);
      }
      if (i.rel && i.estado === 'interrompido') {
        const r = document.createElement('button'); r.type = 'button'; r.className = 'btn pequeno principal'; r.textContent = 'Retomar';
        r.title = 'Volta à fila; o que já foi feito deste capítulo é aproveitado';
        r.addEventListener('click', async () => { try { await chamar('/api/traducao/retomar', {rel: i.rel}); document.dispatchEvent(new CustomEvent('traducao-iniciada')); } catch (x) { aviso(x.message); } sondar(); });
        const d = document.createElement('button'); d.type = 'button'; d.className = 'btn pequeno'; d.textContent = 'Remover';
        d.title = 'Tira da fila. Nenhum arquivo é apagado.';
        d.addEventListener('click', async () => { try { await chamar('/api/traducao/remover', {rel: i.rel}); } catch (x) { aviso(x.message); } sondar(); });
        li.append(r, d);
      }
      if (i.rel && (i.estado === 'cancelado' || i.estado === 'falhou')) {
        const x = document.createElement('button'); x.type = 'button'; x.className = 'btn pequeno'; x.textContent = 'Tentar de novo';
        x.title = 'Refaz só este capítulo, com o mesmo motor da tradução original';
        x.addEventListener('click', () => retentar(i.rel));
        li.append(x);
      }
      if (i.estado === 'traduzindo' && i.total) { const m = document.createElement('div'); m.className = 'mini'; const b = document.createElement('div'); b.style.width = Math.floor((i.feitas || 0) / i.total * 100) + '%'; m.append(b); li.append(m); }
      if (i.estado === 'falhou' && i.motivo) { const x = document.createElement('span'); x.className = 'motivo'; x.textContent = i.motivo; li.append(x); }
    return li;
  }

  /* Contagem tirada da própria lista (o que se vê): o número do motor não inclui quem espera a IA, e dava "0/2" com 3 capítulos. */
  const contar = (itens) => itens.reduce((n, i) => { const k = {pronto: 'prontos', aguardando: 'exportar', fila: 'fila', traduzindo: 'fila', falhou: 'problema', cancelado: 'problema', interrompido: 'problema'}[i.estado]; if (k) n[k]++; return n; }, {prontos: 0, exportar: 0, fila: 0, problema: 0});
  const porNome = (a, b) => a.nome.localeCompare(b.nome, 'pt-BR', {numeric: true});
  /* ordem pelo número: a fila diz "Cap 121" e o que vem do disco "Capítulo 120", então pelo nome o 120 ia parar no fim */
  const numeroCap = (i) => { const m = [...i.nome.matchAll(/Cap(?:ítulo|\.)?\s*(\d+(?:\.\d+)?)/gi)].pop(); return m ? Number(m[1]) : Infinity; };
  const porCapitulo = (a, b) => (numeroCap(a) - numeroCap(b)) || porNome(a, b);

  /* Capítulos exportáveis do cartão: perguntados ao servidor como a janela faz (no máximo a cada 3,5 s). Até a 1ª resposta vale a fila. */
  const prontosIA = new Map();                                     // obra → {rels, quando}
  function paraExportar(itens) {
    const fila = itens.filter((i) => i.rel && i.estado === 'aguardando').map((i) => i.rel);
    const f = typeof achar === 'function' ? itens.map((i) => i.rel && achar(i.rel)).find(Boolean) : null;
    if (!f || !window.WebIA?.exportaveis) return fila;
    const nome = f.obra.nome, c = prontosIA.get(nome) || {rels: null, quando: 0};
    prontosIA.set(nome, c);
    if (visivel() && !c.pedindo && Date.now() - c.quando > 5000) {       // um pedido por vez: biblioteca lenta não acumula consultas
      c.pedindo = true;
      window.WebIA.exportaveis(nome).then((r) => { c.rels = r; }, () => { c.rels = null; }).finally(() => { c.pedindo = false; c.quando = Date.now(); });
    }
    return c.rels || fila;
  }

  /* cartão de uma obra: identificação, situação, progresso e controles só dela */
  function cartaoObra(o, itensDaObra) {
    const ativa = o.estado === 'executando', li = document.createElement('li'); li.className = 'tr-obra'; li.dataset.obra = o.obra;
    itensDaObra = itensDaObra.slice().sort(porCapitulo); itensDaObra.agrupado = true;
    const n = contar(itensDaObra), total = itensDaObra.length, espera = paraExportar(itensDaObra);
    n.exportar = espera.length;
    const cab = document.createElement('div'); cab.className = 'tr-obra-cab';
    const nome = document.createElement('strong'); nome.className = 'nome'; nome.textContent = o.obra; nome.title = o.obra;
    const parados = itensDaObra.filter((i) => ['interrompido', 'cancelado', 'falhou'].includes(i.estado) && i.rel).length;
    const traduzindo = itensDaObra.some((i) => i.estado === 'traduzindo');
    const chip = document.createElement('span');
    const [classe, texto] = ativa ? ['ativo', o.cancelando ? 'Cancelando…' : traduzindo ? (o.modo === 'web' || o.modo === 'google' ? 'Preparando' : 'Traduzindo') : 'Aguardando vaga']
      : o.estado === 'erro' ? ['erro', 'Erro'] : parados ? ['aviso', 'Parada'] : n.exportar ? ['aviso', o.modo === 'google' ? 'Aguardando o Google' : 'Pronta para exportar'] : n.prontos ? ['ok', 'Concluída'] : ['', 'Ociosa'];
    chip.className = 'au-selo ' + classe; chip.textContent = texto;
    const pct = ativa ? (o.total ? Math.floor(Math.min(o.feitas, o.total) / o.total * 100) : 0) : total ? Math.floor(n.prontos / total * 100) : 0;                  // parada: só conta o que já dá para ler
    const num = document.createElement('span'); num.className = 'nota num';
    num.textContent = [`${total} capítulo${total === 1 ? '' : 's'}`, n.prontos && `${n.prontos} traduzido${n.prontos === 1 ? '' : 's'}`, n.exportar && `${n.exportar} para exportar`, n.fila && `${n.fila} em preparo`, n.problema && `${n.problema} parado${n.problema === 1 ? '' : 's'}`, ativa && o.eta != null && `faltam ~${hms(o.eta)}`].filter(Boolean).join(' · ');
    cab.append(nome, chip);
    const botoes = document.createElement('span'); botoes.className = 'tr-obra-acoes';
    const botao = (rot, titulo, fn, principal) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn pequeno' + (principal ? ' principal' : ''); b.textContent = rot; b.title = titulo; b.addEventListener('click', fn); botoes.append(b); };
    if (espera.length) botao(`Exportar / importar (${espera.length})`, 'Abre os textos prontos desta obra e a área para colar a tradução', () => {
      const f = typeof achar === 'function' ? achar(espera[0]) : null;
      if (f) WebIA.abrir(f.obra, new Set(espera)); else aviso('Abra a obra na Biblioteca → Mais ações → Glossário e revisão.');
    }, true);
    if (ativa) botao(o.cancelando ? 'Cancelando…' : 'Cancelar obra', `Cancela só a tradução de “${o.obra}”; as outras obras continuam`, async () => { await acao('/api/traducao/cancelar', {obra: o.obra}, () => 'Cancelando só esta obra…'); sondar(); });
    if (!ativa && parados) botao('Retomar obra', `Volta à fila só os capítulos parados de “${o.obra}”`, async () => { try { await chamar('/api/traducao/retomar-paradas', {obra: o.obra}); document.dispatchEvent(new CustomEvent('traducao-iniciada')); } catch (x) { aviso(x.message); } sondar(); }, !espera.length);
    cab.append(botoes);
    const barra = document.createElement('div'); barra.className = 'au-progresso tr-barra' + (o.estado === 'erro' ? ' erro' : !ativa && pct === 100 ? ' ok' : '');
    barra.setAttribute('role', 'progressbar'); barra.setAttribute('aria-label', 'Andamento de ' + o.obra); barra.setAttribute('aria-valuenow', String(pct));
    const dentro = document.createElement('div'); dentro.className = 'tr-barra-in'; dentro.style.width = pct + '%'; barra.append(dentro);
    const lista = document.createElement('ul'); lista.className = 'tr-obra-itens';
    lista.append(...itensDaObra.map((i) => linhaItem(i, ativa, itensDaObra)));
    li.append(cab, num, barra);
    if (o.erro && o.estado === 'erro') { const x = document.createElement('p'); x.className = 'nota erro'; x.textContent = o.erro; li.append(x); }
    li.append(lista);
    return li;
  }

  function desenhar(e) {
    const ativo = e.estado === 'executando', todos = e.itens || [], itens = todos.filter((i) => i.estado !== 'refeito');   // 'refeito': já voltou para a fila
    const algo = ativo || itens.length > 0;
    const refazer = itens.filter((i) => i.rel && (i.estado === 'cancelado' || i.estado === 'falhou')).length;
    for (const [id, estado, rot] of [['tr-limpar-cancelados', 'cancelado', 'Limpar cancelados'], ['tr-limpar-prontos', 'pronto', 'Limpar traduzidos']]) {
      const q = itens.filter((i) => i.estado === estado).length; $(id).hidden = !q; $(id).textContent = `${rot} (${q})`;
    }
    $('tr-retentar').hidden = !refazer; $('tr-retentar').textContent = refazer > 1 ? `Tentar de novo (${refazer})` : 'Tentar de novo';
    const retomaveis = itens.filter((i) => i.rel && ['interrompido', 'cancelado', 'falhou'].includes(i.estado)).length, travada = ativo && e.sem_andamento != null;
    $('tr-retomar').hidden = !(retomaveis || travada); $('tr-recomecar').hidden = !(retomaveis || travada);
    $('tr-retomar').textContent = travada ? 'Retomar tradução travada' : retomaveis > 1 ? `Retomar traduções (${retomaveis})` : 'Retomar traduções';
    $('aba-trad-ponto').hidden = !ativo;
    $('tr-vazio').hidden = algo; $('tr-painel').hidden = !algo;
    $('tr-cancelar').hidden = !ativo; $('tr-cancelar').disabled = !!e.cancelando;
    const nAtivas = (e.obras || []).filter((o) => o.estado === 'executando').length;
    $('tr-cancelar').textContent = e.cancelando ? 'Cancelando…' : nAtivas > 1 ? `Cancelar tudo (${nAtivas} obras)` : 'Cancelar tradução';
    const chip = $('tr-chip');
    chip.className = 'au-selo ' + (ativo ? 'ativo' : e.estado === 'concluido' ? 'ok' : e.estado === 'erro' ? (e.erro === 'Tradução cancelada.' ? 'aviso' : 'erro') : '');
    if (travada || (!ativo && retomaveis)) chip.className = 'au-selo aviso';
    chip.textContent = travada ? `Parada (sem andamento há ${Math.round(e.sem_andamento / 60)} min)` : !ativo && retomaveis ? `Parada (${retomaveis} capítulo${retomaveis > 1 ? 's' : ''} para retomar)` : ativo ? (e.cancelando ? 'Cancelando…' : 'Em andamento') : e.estado === 'concluido' ? 'Concluída' : e.estado === 'erro' ? (e.erro === 'Tradução cancelada.' ? 'Cancelada' : 'Com erro') : 'Nenhuma tradução';
    // capítulos preparados em outra sessão vêm do disco sem faixa: entram no cartão da obra deles (ou num cartão só deles)
    const obraDe = (i) => i.obra || (i.rel || '').split('/')[0];
    const obras = (e.obras || []).slice();
    itens.forEach((i) => { if (i.rel && !obras.some((o) => (i.faixa ? o.faixa === i.faixa : o.obra === obraDe(i)))) obras.push({obra: obraDe(i), estado: 'ocioso'}); });
    const grupos = e.obras ? obras.map((o) => [o, itens.filter((i) => (i.faixa ? i.faixa === o.faixa : obraDe(i) === o.obra))]).filter(([, l]) => l.length) : [];
    const exportar = new Set(grupos.length ? grupos.flatMap(([, l]) => paraExportar(l)) : itens.filter((i) => i.rel && i.estado === 'aguardando').map((i) => i.rel));
    const nEsp = exportar.size;
    $('tr-exportar-varias').hidden = new Set([...exportar].map((r) => r.split('/')[0])).size < 2;   // com uma obra só, o botão do cartão basta
    $('tr-exportar-varias').textContent = `Exportar várias obras (${nEsp} capítulos)`;
    if (!algo) return;
    const dep = e.dependencias || {pronto: true};
    $('tr-aviso').hidden = !!dep.pronto; $('tr-aviso').textContent = dep.mensagem || '';
    $('tr-erro').hidden = !(e.estado === 'erro' && e.erro); $('tr-erro').textContent = e.erro || '';

    const atual = itens.find((i) => i.estado === 'traduzindo');
    const av = $('tr-avisos'); av.hidden = !(e.avisos && e.avisos.length); av.textContent = (e.avisos || []).join(' ');
    const total = e.total || 0, feitas = Math.min(e.feitas || 0, total || e.feitas || 0);
    const pct = e.estado === 'concluido' ? 100 : total ? Math.floor(feitas / total * 100) : 0;
    $('tr-atual').textContent = ativo ? (atual ? `Traduzindo agora: ${atual.nome}${atual.etapa ? ' — ' + atual.etapa : ''}` : 'Preparando…')
      : e.estado === 'concluido' ? (e.resumo && e.resumo.aguardando && !e.resumo.capitulos ? 'Textos preparados.' : 'Tradução concluída.') : e.estado === 'erro' ? (e.erro === 'Tradução cancelada.' ? 'Tradução cancelada.' : 'A tradução parou.') : '';
    const barra = $('tr-barra'); barra.setAttribute('aria-valuenow', String(pct));
    barra.className = 'au-progresso tr-barra' + (e.estado === 'concluido' ? ' ok' : e.estado === 'erro' && e.erro !== 'Tradução cancelada.' ? ' erro' : '');
    $('tr-barra-in').style.width = pct + '%';
    const fim = e.fim || e.agora, dec = Math.max(0, fim - e.inicio);
    const n = contar(itens);
    n.exportar = nEsp;
    const partes = [`${pct}%`, `${n.prontos} de ${itens.length} capítulo(s) traduzido(s)`, n.exportar && `${n.exportar} para exportar`, ativo && e.inicio && `decorrido ${hms(dec)}`].filter(Boolean);   // sem início conhecido não há tempo decorrido
    if (ativo && e.eta != null) partes.push(`faltam cerca de ${hms(e.eta)} (estimativa pelos capítulos anteriores)`);      // histórico real; não é horário garantido
    else if (ativo && e.inicio && feitas > 0 && total > feitas) partes.push(`faltam cerca de ${hms(dec * (total - feitas) / feitas)} (estimativa)`);
    const parados = itens.filter((i) => i.estado === 'interrompido').length;
    if (parados && !ativo) partes.push(`${parados} capítulo(s) interrompido(s) quando o programa foi fechado: retome ou remova abaixo`);
    $('tr-numeros').textContent = partes.join(' · ');

    const ul = $('tr-fila');
    ul.className = 'tr-fila' + (grupos.length ? ' tr-obras' : '');
    ul.replaceChildren(...(grupos.length ? grupos.map(([o, l]) => cartaoObra(o, l)) : itens.map((i) => linhaItem(i, ativo, itens))));   // sem `obras` (servidor antigo): lista simples como antes
    const r = e.resumo;
    $('tr-resumo').textContent = r ? `Resultado: ${r.falas} fala(s) em ${r.capitulos} capítulo(s)` + (r.revisar ? ` · ${r.revisar} a revisar` : '') + (r.erros ? ` · ${r.erros} com erro` : '') + (r.falhas && r.falhas.length ? ` · ${r.falhas.length} capítulo(s) com falha` : '') + '.' : '';
    if (e.log && e.log.length) { anexarLog($('tr-log'), e.log); cursorLog = e.log_total; }
  }

  async function retentar(rel) {
    try { const r = await chamar('/api/traducao/tentar-novamente', rel ? {rel} : {}); aviso(`${r.capitulos} capítulo(s) na fila de novo.`); document.dispatchEvent(new CustomEvent('traducao-iniciada')); }
    catch (e) { aviso(e.message); }
    sondar();
  }
  $('tr-retentar').addEventListener('click', () => retentar(''));
  async function retomarParadas(recomecar) {                       // público e privado: o servidor só inclui o que o modo privado atual deixa ver
    try {
      const r = await chamar('/api/traducao/retomar-paradas', {recomecar});
      aviso(`${(r.retomados || 0) + (r.refeitos || 0) + (r.travados || 0)} capítulo(s) voltaram à fila; continuam de onde pararam.`);
      document.dispatchEvent(new CustomEvent('traducao-iniciada'));
    } catch (e) { aviso(e.message); }
    sondar();
  }
  $('tr-retomar').addEventListener('click', () => retomarParadas(false));
  $('tr-exportar-varias').addEventListener('click', () => { if (window.WebIA) WebIA.abrirVarias(); else aviso('Ainda carregando… tente de novo.'); });
  $('tr-recomecar').addEventListener('click', () => { if (confirm('Descartar o andamento parcial dos capítulos parados e recomeçá-los? As traduções já concluídas não são apagadas.')) retomarParadas(true); });
  async function limpar(estado) {                                  // só tira da lista; nenhum arquivo é apagado
    try { const r = await chamar('/api/traducao/limpar', {estados: [estado]}); aviso(`${r.removidos} registro(s) tirado(s) da lista. Os arquivos continuam na biblioteca.`); }
    catch (e) { aviso(e.message); }
    sondar();
  }
  $('tr-limpar-cancelados').addEventListener('click', () => limpar('cancelado'));
  $('tr-limpar-prontos').addEventListener('click', () => limpar('pronto'));

  /* aviso de fim da fila: dentro do site e, com permissão, do navegador (não é horário nem promessa: só diz que parou) */
  function avisarFim(e) {
    const r = e.resumo || {};
    const texto = e.estado === 'concluido' ? `Fila terminada: ${r.falas || 0} fala(s) em ${r.capitulos || 0} capítulo(s)${r.aguardando ? `, ${r.aguardando} aguardando a IA web` : ''}.`
      : e.erro === 'Tradução cancelada.' ? 'Tradução cancelada.' : `A tradução parou: ${e.erro || 'erro'}`;
    aviso(texto);
    try { if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification('Baixador de Imagens', {body: texto}); } catch (_) {}
  }
  document.addEventListener('traducao-iniciada', () => { try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch (_) {} });
  async function sondar() {
    clearTimeout(pendente);
    let proximo = 6000;
    if (!document.hidden) {
      try {
        let e = await ler('/api/traducao/estado', '&log=' + cursorLog);
        if (e.inicio !== vistoInicio || e.log_total < cursorLog) {      // tradução nova: recomeça o registro do zero
          vistoInicio = e.inicio; cursorLog = 0; $('tr-log').textContent = '';
          if (e.log_total) e = await ler('/api/traducao/estado', '&log=0');
        }
        const estavaRodando = rodando; rodando = e.estado === 'executando'; desenhar(e);
        if (estavaRodando && !rodando) avisarFim(e);
        proximo = rodando ? 1000 : visivel() ? 3000 : 6000;
      } catch (_) {}
    }
    pendente = setTimeout(sondar, proximo);
  }
  /* ---- motor de tradução (a configuração é a mesma da Biblioteca) */
  const MOTOR_TEXTO = {google: ['Google Tradutor', 'Automático: abre uma janela do navegador e traduz sozinho. Sem API nem chave; pode pedir verificação do Google.'], local: ['TranslateGemma', 'Roda no Ollama, neste computador. Grátis e padrão.'], mymemory: ['MyMemory', 'Na nuvem, grátis. Tradução literal, qualidade básica.'],
    web: ['IA na web', 'Manual: você copia os textos, traduz no ChatGPT, Gemini ou Claude e importa de volta. Sem API nem chave.']};
  function desenharMotores(cfg) {
    const caixa = $('tr-motor-opcoes');
    if (!caixa.children.length) {
      Object.entries(cfg.motores || {}).forEach(([valor, rotulo]) => {
        const l = document.createElement('label'); l.className = 'tr-op';
        const r = document.createElement('input'); r.type = 'radio'; r.name = 'tr-motor'; r.value = valor;
        r.addEventListener('change', async () => { await Motor.escolher(valor); verificarMotor(); });
        const [nome, desc] = MOTOR_TEXTO[valor] || [rotulo, ''];
        const t = document.createElement('span'); t.className = 'tr-op-txt'; t.append(Object.assign(document.createElement('strong'), {textContent: nome}), Object.assign(document.createElement('span'), {className: 'suave', textContent: desc}));
        l.append(r, t); caixa.append(l);
      });
    }
    caixa.querySelectorAll('input').forEach((r) => { r.checked = r.value === cfg.motor; });
    const sel = $('tr-modelo'), modelos = {...(cfg.modelos || {})};
    if (cfg.modelo && !(cfg.modelo in modelos)) modelos[cfg.modelo] = cfg.modelo;
    sel.replaceChildren(...Object.entries(modelos).map(([v, r]) => new Option(r, v)));
    sel.value = cfg.modelo;
    const rotulo = (cfg.motores || {})[cfg.motor] || cfg.motor, local = cfg.motor === 'local';
    const modos = cfg.modos || {}; $('tr-modo').replaceChildren(...Object.entries(modos).map(([v, r]) => new Option(r, v))); $('tr-modo').value = cfg.modo || 'normal'; $('tr-modo-campo').hidden = !local || !Object.keys(modos).length;
    $('tr-fundo').checked = cfg.fundo_texto !== false;
    $('tr-google-campo').hidden = cfg.motor !== 'google'; $('tr-google-ia').checked = cfg.google_revisao_ia === true;
    $('tr-modelo-campo').hidden = !local; $('tr-motor-resumo').textContent = (MOTOR_TEXTO[cfg.motor] || [rotulo])[0];
    $('tr-uso').textContent = 'Próximas traduções: ' + rotulo + ' (' + (cfg.idiomas || 'idioma original da obra → pt-BR') + ')' + (local ? ' · modelo: ' + (modelos[cfg.modelo] || cfg.modelo) + (cfg.modo === 'velocidade' ? ' · modo velocidade' : '') : '');
  }
  $('tr-fundo').addEventListener('change', () => Motor.escolherFundoTexto($('tr-fundo').checked));
  $('tr-google-ia').addEventListener('change', () => Motor.escolherGoogleIA($('tr-google-ia').checked));
  $('tr-modo').addEventListener('change', () => Motor.escolherModo($('tr-modo').value));
  $('tr-modelo').addEventListener('change', async () => { await Motor.escolherModelo($('tr-modelo').value); if (Motor.atual.motor === 'local') verificarMotor(); });
  document.addEventListener('motor-mudou', (ev) => desenharMotores(ev.detail));
  async function verificarMotor() {
    const st = $('tr-hy-status'), b = $('tr-hy-verificar'); b.disabled = true; st.textContent = 'Verificando…';
    const h = await Motor.verificar(Motor.atual.motor);
    st.textContent = h.mensagem ? (h.pronto ? '✔ ' : '✖ ') + h.mensagem : ''; st.className = 'nota ' + (h.pronto ? 'ok' : 'erro');
    b.disabled = false;
  }
  $('tr-hy-verificar').addEventListener('click', verificarMotor);
  Motor.carregar();
  $('tr-cancelar').addEventListener('click', async () => { try { await chamar('/api/traducao/cancelar'); aviso('Cancelando a tradução…'); sondar(); } catch (e) { aviso(e.message); } });
  document.addEventListener('pagina', (ev) => { if (ev.detail === 'traducoes') sondar(); });
  document.addEventListener('traducao-iniciada', sondar);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sondar(); });
  sondar();
})();
