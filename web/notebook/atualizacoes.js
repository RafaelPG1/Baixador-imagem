/* Aba "Atualizações": mostra o que a verificação achou. Só descobre: baixar é uma decisão da pessoa (leva o capítulo para a aba Baixar). */
let atDados = null, atTimer = null, atGeral = null;
const dataHora = (t) => t ? new Date(t).toLocaleString('pt-BR', {dateStyle: 'short', timeStyle: 'short'}) : 'nunca';
const ROTULO_STATUS = {ok: 'em dia', erro: 'erro', cancelada: 'interrompida', sem_lista: 'sem lista', sem_url: 'sem endereço', adiada: 'adiada', nunca: 'ainda não verificada'};
const seguro = (u) => /^https?:\/\//i.test(u || '');

function el(tag, classe, texto) { const e = document.createElement(tag); if (classe) e.className = classe; if (texto != null) e.textContent = texto; return e; }
function botaoPequeno(texto, aoClicar, classe = 'btn pequeno') { const b = el('button', classe, texto); b.type = 'button'; b.addEventListener('click', aoClicar); return b; }

const CLASSE_STATUS = {ok: 'ok', erro: 'erro', cancelada: 'aviso', sem_lista: 'aviso', sem_url: 'aviso', adiada: 'aviso', nunca: ''};
const SVG_LINK = '<svg class="au-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
// cor e capa vêm da Biblioteca (variável `bib` de biblioteca.js), para a obra ter a mesma cara nas duas abas
const obraDaBiblioteca = (nome) => (typeof bib !== 'undefined' && bib.obras.find((x) => x.nome === nome)) || null;
function corDaObra(nome) {
  const b = obraDaBiblioteca(nome); if (b) return String(b.cor);
  let h = 0; for (const ch of nome) h = (h * 31 + ch.charCodeAt(0)) % 6;
  return String(h);
}
function miniatura(nome) {
  const m = el('span', 'au-capa'), b = obraDaBiblioteca(nome);
  const inicial = () => m.replaceChildren(el('span', null, (nome.trim()[0] || '?').toUpperCase()));
  if (b && b.capa && typeof urlCapa === 'function') { const f = el('img'); f.alt = ''; f.loading = 'lazy'; f.decoding = 'async'; f.src = urlCapa(b); f.addEventListener('error', inicial); m.append(f); } else inicial();
  return m;
}

function linhaCapitulo(obra, c) {
  const l = el('div', 'au-cap');
  l.append(el('span', 'num', 'Cap. ' + c.numero));
  if (c.rotulo && c.rotulo.toLowerCase() !== ('chapter ' + c.numero)) l.append(el('span', 'suave', c.rotulo));
  const acoes = el('div', 'au-cap-acoes');
  if (seguro(c.url)) { const a = el('a', 'au-link'); a.innerHTML = SVG_LINK; a.append(el('span', null, 'Abrir no site')); a.href = c.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; acoes.append(a); }
  l.append(acoes);
  return l;
}

/* só vai até a obra no site, sem baixar nada */
function linkDaObra(o) {
  if (!seguro(o.url)) return null;
  const a = el('a', 'au-link au-abrir'); a.innerHTML = SVG_LINK; a.append(el('span', null, 'Abrir obra'));
  a.href = o.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.setAttribute('aria-label', 'Abrir a página de ' + o.nome + ' no site');
  return a;
}

function cartaoNovos(o) {
  const c = el('article', 'au-novo'); c.dataset.cor = corDaObra(o.nome);
  const cab = el('div', 'au-novo-cab'), quem = el('div', 'au-quem');
  quem.append(el('strong', null, o.nome), el('span', 'suave', 'capítulos novos · verificada em ' + dataHora(o.t)));
  const baixar = botaoPequeno('Baixar', () => levarParaBaixar(o), 'btn pequeno principal');
  baixar.title = 'Vai para “Baixar imagens” em “Baixar tudo automaticamente”, igual ao Atualizar da Biblioteca: parte do último capítulo salvo e baixa todos os novos.';
  const link = linkDaObra(o);
  cab.append(miniatura(o.nome), quem, baixar, ...(link ? [link] : []),
             botaoPequeno('Dispensar aviso', async () => { try { await chamar('/api/verificacao/dispensar', {obra: o.nome}); carregarAtualizacoes(); } catch (e) { aviso(e.message); } }));
  const lista = el('div', 'au-caps'); o.novos.forEach((n) => lista.append(linhaCapitulo(o.nome, n)));
  c.append(cab, lista);
  return c;
}

/* "Baixar": o mesmo caminho do botão Atualizar da Biblioteca (Baixar.atualizarObra → modo “Baixar tudo automaticamente”, a partir do último capítulo salvo) */
async function levarParaBaixar(o) {
  const url = await urlParaAtualizar(o.nome);
  if (!url) { aviso('Nenhum capítulo desta obra guarda o endereço (capitulo.json). Baixe um capítulo pelo programa para poder atualizar.'); return; }
  if (await Baixar.atualizarObra(url, o.nome)) irPara('baixar');
}

/* Estado de agora de cada obra: enquanto a atualização geral roda vale ela (na fila → atualizando → resultado); senão vale o último resultado guardado,
   que a atualização geral também grava (antes só a verificação gravava, e o cartão ficava preso nela). */
function estadoDaObra(o) {
  const g = atGeral && atGeral.rodando ? atGeral : null, v = atDados && atDados.andamento;
  const r = g && (g.resultados || []).find((x) => x.obra === o.nome);
  if (g && g.obra === o.nome) return {rotulo: 'atualizando…', classe: 'ativo', ativo: true, hora: 0};
  if (g && (g.fila || []).includes(o.nome) && !r) return {rotulo: 'na fila', classe: '', ativo: false, hora: 0};
  if (v && v.rodando && v.obra === o.nome) return {rotulo: 'verificando…', classe: 'ativo', ativo: true, hora: 0};
  if (r) return {rotulo: r.status === 'ok' ? (r.novos ? '+' + plural(r.novos, 'capítulo baixado', 'capítulos baixados') : 'em dia') : ROTULO_STATUS[r.status] || r.status,
                 classe: CLASSE_STATUS[r.status] || '', ativo: false, hora: 0, erro: r.status === 'ok' ? '' : r.mensagem};
  return {rotulo: o.status === 'ok' && o.novos.length ? 'capítulos novos' : ROTULO_STATUS[o.status] || o.status, classe: CLASSE_STATUS[o.status] || '', ativo: false, hora: o.t, erro: o.status === 'ok' ? '' : o.erro};
}

function linhaObra(o) {
  const e = estadoDaObra(o), verificando = e.ativo;
  const l = el('article', 'au-item' + (o.ligada ? '' : ' desligada') + (verificando ? ' verificando' : '')); l.dataset.cor = corDaObra(o.nome);
  const cx = el('input', 'au-sw'); cx.type = 'checkbox'; cx.checked = o.ligada; cx.setAttribute('aria-label', 'Verificar ' + o.nome); cx.title = 'Incluir esta obra nas verificações';
  cx.addEventListener('change', async () => {
    const desligadas = atDados.obras.filter((x) => !(x.nome === o.nome ? cx.checked : x.ligada)).map((x) => x.nome);
    try { await chamar('/api/verificacao/config', {desligadas}); o.ligada = cx.checked; l.classList.toggle('desligada', !o.ligada); } catch (e) { aviso(e.message); cx.checked = !cx.checked; }
  });
  const selo = el('span', 'au-selo ' + e.classe, e.rotulo);
  if (e.erro) selo.title = e.erro;
  const meta = e.hora ? dataHora(e.hora) : '';
  const info = el('div', 'au-info'); info.append(selo); if (meta) info.append(el('span', 'suave', meta));
  if (o.ultimo_baixado) info.append(el('span', 'suave au-ultimo', 'Último baixado: Cap. ' + o.ultimo_baixado));
  const acoes = el('div', 'au-acoes'), link = linkDaObra(o);
  if (link) acoes.append(link);
  const atualizar = botaoPequeno('Atualizar', () => iniciarAtualizacao([o.nome])); atualizar.setAttribute('aria-label', 'Atualizar só ' + o.nome);
  acoes.append(atualizar);
  l.append(miniatura(o.nome), Object.assign(el('strong', 'au-nome', o.nome), {title: o.nome}), cx, info, acoes);
  if (e.erro) l.append(el('p', 'au-erro-txt', e.erro));
  return l;
}

/* Só redesenha a lista quando algo dela muda (senão as capas piscariam a cada consulta, de 2 em 2 s durante a atualização). */
let atObrasAss = '';
function desenharObras() {
  if (!atDados) return;
  const obras = [...atDados.obras].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));   // a mesma ordem da fila do servidor
  const ass = JSON.stringify(obras.map((o) => { const e = estadoDaObra(o), b = obraDaBiblioteca(o.nome); return [o.nome, o.url, o.ligada, o.ultimo_baixado, e.rotulo, e.hora, e.erro, b ? b.capa_v || 1 : 0]; }));
  if (ass === atObrasAss) return;
  atObrasAss = ass;
  $('at-qtd').textContent = `(${atDados.obras.filter((o) => o.ligada).length} de ${atDados.obras.length} ligadas)`;
  $('at-obras').replaceChildren(...obras.map(linhaObra));
}

function notificar(d) {                                  // avisa uma vez por verificação com novidades (toast sempre; aviso do navegador se a pessoa permitiu)
  const ultima = d.historico[0];
  let visto = Number(lerPref('at-visto'));                  // cookie: a porta do servidor muda a cada abertura e o localStorage se perdia
  if (!visto) { visto = Date.now(); gravarPref('at-visto', String(visto)); }
  const novas = d.historico.filter((h) => h.t > visto && h.novos > 0);
  if (!novas.length) return;
  gravarPref('at-visto', String(ultima.t));
  const nomes = [...new Set(novas.flatMap((h) => h.obras.map((o) => o.nome)))];
  const texto = `Capítulos novos em: ${nomes.slice(0, 3).join(', ')}${nomes.length > 3 ? '…' : ''}`;
  aviso(texto);
  if ($('at-notificar').checked && 'Notification' in window && Notification.permission === 'granted') { try { new Notification('Capítulos novos', {body: texto}); } catch (_) {} }
}

function desenharAtualizacoes(d) {
  atDados = d;
  if (document.activeElement !== $('at-periodica')) $('at-periodica').checked = d.config.periodica;
  if (document.activeElement !== $('at-intervalo')) $('at-intervalo').value = String(d.config.intervalo_h);
  const rodando = !!(d.andamento && d.andamento.rodando);
  $('at-verificar').disabled = rodando; $('at-verificar').classList.toggle('rodando', rodando);
  $('at-cancelar').hidden = !rodando; if (!rodando) $('at-cancelar').disabled = false;
  $('at-verificar-txt').textContent = rodando ? 'Verificando…' : 'Atualizar todas';
  const pct = rodando && d.andamento.total ? Math.round((d.andamento.feitas || 0) / d.andamento.total * 100) : 0;
  $('at-progresso').hidden = !rodando; $('at-prog-barra').style.width = Math.max(4, pct) + '%'; $('at-estado').classList.toggle('rodando', rodando);
  $('at-estado').textContent = rodando ? `Verificando ${d.andamento.feitas || 0} de ${d.andamento.total || 0}${d.andamento.obra ? ': ' + d.andamento.obra : ''}` : `Última atualização: ${dataHora(d.ultima)}`;
  const comNovos = d.obras.filter((o) => o.novos.length);
  $('aba-at-ponto').hidden = !comNovos.length;
  const cabNovos = el('div', 'au-cab'); cabNovos.append(el('h2', null, 'Obras com capítulos novos'));
  $('at-novos').replaceChildren(...(comNovos.length ? [cabNovos, ...comNovos.map(cartaoNovos)] : []));
  atualizarVazio();
  desenharObras();
  $('at-limpar-hist').hidden = !d.historico.length;
  $('at-hist').replaceChildren(...(d.historico.length ? d.historico.map((h) => {
    const l = el('div', 'au-evento' + (h.erros ? ' erro' : h.novos ? ' ok' : ''));
    const t = el('div', 'au-evento-t'); t.append(el('strong', null, dataHora(h.t)), el('span', h.novos ? 'chip ok' : 'suave', h.novos ? 'com novidades' : 'sem novidades'));
    if (h.erros) t.append(el('span', 'chip erro', `${h.erros} com problema`));
    const obras = h.obras && h.obras.length ? h.obras.map((o) => o.nome).join(', ') : '';
    l.append(t, el('div', 'au-evento-s suave', [`${h.segundos}s`, obras].filter(Boolean).join(' · ')));
    return l;
  }) : [el('p', 'nota', 'Nenhuma verificação ainda.')]));
  notificar(d);
}

/* Andamento e resultado da atualização geral (a fila do servidor): as obras que ganharam capítulo aparecem pela capa;
   as que não tinham nada ficam em uma linha só; as com problema, com o motivo e o botão de tentar de novo. */
let atResAssinatura = '';
const plural = (n, um, muitos) => `${n} ${n === 1 ? um : muitos}`;

/* "Nenhum capítulo novo" só vale quando NADA foi achado: nem na verificação, nem na última atualização geral (que já baixa o que acha). */
function atualizarVazio() {
  if (!atDados) return;
  const verificando = !!(atDados.andamento && atDados.andamento.rodando);
  const temGeral = !!(atGeral && (atGeral.rodando || (atGeral.resultados || []).length));
  $('at-vazio').hidden = verificando || temGeral || atDados.obras.some((o) => o.novos.length);
}

function textoDoResultado(g, total, comErro, verificadas) {
  if (g.rodando) return [total ? plural(total, 'capítulo novo baixado', 'capítulos novos baixados') + ' até agora' : 'Procurando capítulos novos…',
                         `${g.feitas || 0} de ${plural(g.total || 0, 'obra verificada', 'obras verificadas')}.`];
  if (g.cancelada) return ['Atualização cancelada', total ? `${plural(total, 'capítulo foi baixado', 'capítulos foram baixados')} antes de parar.` : 'Nenhum capítulo foi baixado antes de parar.'];
  if (total) return [plural(total, 'capítulo novo baixado', 'capítulos novos baixados'), `Na última atualização geral, ${plural(verificadas, 'obra verificada', 'obras verificadas')}.`];
  if (comErro) return [`Não deu para atualizar ${plural(comErro, 'obra', 'obras')}`, 'Veja o motivo abaixo e tente de novo.'];
  return ['Tudo em dia', `Nenhum capítulo novo em ${plural(verificadas, 'obra verificada', 'obras verificadas')}.`];
}

function obraComNovos(r) {
  const b = el('button', 'au-res-obra'); b.type = 'button'; b.dataset.cor = corDaObra(r.obra);
  const quadro = el('span', 'au-res-quadro'); quadro.append(miniatura(r.obra), el('span', 'au-res-mais', '+' + r.novos));
  b.append(quadro, el('span', 'au-res-nome', r.obra));
  const rotulo = `${r.obra}: ${plural(r.novos, 'capítulo novo', 'capítulos novos')}`;
  if (obraDaBiblioteca(r.obra)) {
    b.title = `${r.obra} (abrir na Biblioteca)`; b.setAttribute('aria-label', rotulo + '. Abrir na Biblioteca');
    b.addEventListener('click', () => { irPara('biblioteca'); abrirObra(r.obra); });
  } else { b.disabled = true; b.title = r.obra; b.setAttribute('aria-label', rotulo); }
  return b;
}

function obraComProblema(r, rodando) {
  const l = el('div', 'au-res-erro'), t = el('div', 'au-res-erro-t');
  t.append(el('strong', null, r.obra)); if (r.mensagem) t.append(el('span', 'suave', r.mensagem));
  const b = botaoPequeno('Tentar de novo', () => iniciarAtualizacao([r.obra])); b.disabled = rodando;
  l.append(t, b);
  return l;
}

function desenharResultado(g) {
  const caixa = $('at-geral'), res = g.resultados || [], semEndereco = g.sem_endereco || [];
  // só redesenha quando algo muda (senão as capas piscariam a cada consulta); a Biblioteca carregando depois também conta
  const assinatura = JSON.stringify([g.rodando, g.cancelada, g.feitas, g.total, res, semEndereco, res.map((r) => { const o = obraDaBiblioteca(r.obra); return o ? o.capa_v || 1 : 0; })]);
  if (assinatura === atResAssinatura) return;
  atResAssinatura = assinatura;
  caixa.hidden = !res.length && !semEndereco.length && !g.rodando;
  if (caixa.hidden) { caixa.replaceChildren(); return; }
  const novas = res.filter((r) => r.novos > 0).sort((a, b) => b.novos - a.novos);
  const erros = res.filter((r) => r.status === 'erro'), canceladas = res.filter((r) => r.status === 'cancelada' && !r.novos);
  const emDia = res.filter((r) => r.status === 'ok' && !r.novos);
  const total = novas.reduce((n, r) => n + r.novos, 0);
  const [titulo, detalhe] = textoDoResultado(g, total, erros.length, res.length);
  const cab = el('div', 'au-res-cab'); cab.append(el('h3', null, titulo), el('p', 'suave', detalhe));
  if (!g.rodando) cab.append(botaoPequeno('Limpar', async () => {
    try { await chamar('/api/atualizacao-geral/limpar', {}); carregarAtualizacoes(); } catch (e) { aviso(e.message); }
  }, 'btn pequeno au-limpar'));
  const partes = [cab];
  if (novas.length) { const grade = el('div', 'au-res-capas'); grade.append(...novas.map(obraComNovos)); partes.push(grade); }
  if (erros.length) { const lista = el('div', 'au-res-erros'); lista.append(...erros.map((r) => obraComProblema(r, !!g.rodando))); partes.push(lista); }
  const rodape = [];
  const linha = (rotulo, nomes) => { const p = el('p'); p.append(el('strong', null, rotulo + ' '), el('span', null, nomes.join(', '))); return p; };
  if (emDia.length && (novas.length || erros.length || canceladas.length)) rodape.push(linha('Sem capítulo novo:', emDia.map((r) => r.obra)));
  if (canceladas.length) rodape.push(linha('Interrompidas:', canceladas.map((r) => r.obra)));
  if (semEndereco.length) rodape.push(linha('Sem endereço do último capítulo (não atualizadas):', semEndereco));
  if (rodape.length) { const r = el('div', 'au-res-resto suave'); r.append(...rodape); partes.push(r); }
  caixa.replaceChildren(...partes);
}

let atGeralRodava = false;
function desenharGeral(g) {
  atGeral = g;
  const rodando = !!g.rodando;
  const acabou = atGeralRodava && !rodando;
  atGeralRodava = rodando;
  if (acabou) setTimeout(carregarAtualizacoes, 0);            // terminou agora: busca os resultados já guardados em vez de mostrar os antigos até a próxima consulta
  if (rodando) {
    $('at-progresso').hidden = false; $('at-prog-barra').style.width = Math.max(4, Math.round(100 * (g.feitas || 0) / Math.max(1, g.total || 1))) + '%';
    $('at-estado').classList.add('rodando'); $('at-estado').textContent = `Atualizando ${Math.min((g.feitas || 0) + 1, g.total)} de ${g.total}${g.obra ? ': ' + g.obra : ''}`;
  }
  const velho = !!(atDados && atDados.andamento && atDados.andamento.rodando);
  $('at-verificar').disabled = rodando || velho; $('at-cancelar').hidden = !rodando && !velho;
  if (rodando) { $('at-verificar-txt').textContent = 'Atualizando…'; $('at-cancelar').disabled = false; $('at-cancelar').textContent = 'Cancelar atualização'; }
  desenharResultado(g);
  desenharObras();
  atualizarVazio();
}

async function carregarAtualizacoes() {
  try { desenharAtualizacoes(await ler('/api/verificacao')); } catch (_) {}
  try { desenharGeral(await ler('/api/atualizacao-geral')); } catch (_) {}
  clearTimeout(atTimer);
  const ativa = !$('pg-atualizacoes').hidden, rodando = (atDados && atDados.andamento && atDados.andamento.rodando) || (atGeral && atGeral.rodando);
  atTimer = setTimeout(carregarAtualizacoes, rodando ? 2000 : ativa ? 15000 : 60000);   // acompanha de perto só quando há verificação rodando
}
/* "Verificar atualizações" = o botão Atualizar de cada obra, na fila do servidor (Baixar.atualizarTodas). Nada de verificação paralela. */
async function iniciarAtualizacao(obras) {
  await Baixar.atualizarTodas(obras);
  carregarAtualizacoes();
}
$('at-verificar').addEventListener('click', () => iniciarAtualizacao(null));
$('at-limpar-hist').addEventListener('click', async (ev) => {
  ev.preventDefault(); ev.stopPropagation();             // o botão fica dentro do <summary>: não pode recolher o bloco
  if (!await Dialogo.confirmar('Apagar todo o histórico de verificações?\nConfigurações, resultados atuais e capítulos novos não são afetados.', {titulo: 'Limpar histórico', ok: 'Limpar', perigo: true})) return;
  try { await chamar('/api/verificacao/limpar-historico', {}); atDados.historico = []; desenharAtualizacoes(atDados); aviso('Histórico limpo.'); } catch (e) { aviso(e.message); }
  carregarAtualizacoes();
});
$('at-cancelar').addEventListener('click', async () => {
  $('at-cancelar').disabled = true;
  try { await chamar('/api/atualizacao-geral/cancelar', {}); await chamar('/api/verificacao/cancelar', {}); aviso('Cancelando…'); } catch (e) { aviso(e.message); }
  carregarAtualizacoes();
});
$('at-periodica').addEventListener('change', async () => { try { await chamar('/api/verificacao/config', {periodica: $('at-periodica').checked}); aviso($('at-periodica').checked ? 'Verificação periódica ligada.' : 'Verificação periódica desligada.'); } catch (e) { aviso(e.message); } });
$('at-intervalo').addEventListener('change', async () => { try { await chamar('/api/verificacao/config', {intervalo_h: Number($('at-intervalo').value)}); } catch (e) { aviso(e.message); } });
$('at-notificar').checked = lerPref('at-notificar') === '1' && 'Notification' in window && Notification.permission === 'granted';
$('at-notificar').addEventListener('change', async () => {
  if ($('at-notificar').checked && 'Notification' in window && Notification.permission !== 'granted') {
    if (await Notification.requestPermission() !== 'granted') { $('at-notificar').checked = false; aviso('O navegador não permitiu avisos.'); }
  }
  gravarPref('at-notificar', $('at-notificar').checked ? '1' : '');
});
document.addEventListener('pagina', (ev) => { if (ev.detail === 'atualizacoes') carregarAtualizacoes(); });
carregarAtualizacoes();