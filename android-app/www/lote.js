/* "Baixar todas as traduções": planejamento e estado do lote (sem DOM, testável no Node).
   Só entra capítulo com tradução CONCLUÍDA (mesma regra do download individual: Traduzidos.plano). Parcial e só-original nunca entram.
   O que já está no celular com a tradução completa fica de fora (não baixa de novo). O estado vai inteiro para o localStorage. */
(function (raiz) {
  'use strict';
  var TR = typeof require === 'function' ? require('./traduzidos.js') : raiz.Traduzidos;
  var VERSAO = 1;

  /* obras: [{nome, capitulos:[{rel, rotulo, imagens, traduzido, incompleta}]}]; locais: { rel: capítuloLocal }; escopo: nome da obra ou null (todas). */
  function criar(obras, locais, escopo, pular) {
    var job = { v: VERSAO, criado: Date.now(), escopo: escopo || null, estado: 'pronto', motivo: '', itens: [], res: { obras: 0, comTraducao: 0, traduzidos: 0, jaNoCelular: 0, parciais: 0, semTraducao: 0 } };
    obras.forEach(function (o) {
      if (escopo && o.nome !== escopo) return;
      var p = TR.plano(o.capitulos, locais, 'offline');
      job.res.obras++;
      job.res.traduzidos += p.baixar.length + p.jaNoCelular.length;
      job.res.jaNoCelular += p.jaNoCelular.length; job.res.parciais += p.incompletos.length; job.res.semTraducao += p.semTraducao.length;
      if (p.baixar.length + p.jaNoCelular.length) job.res.comTraducao++;
      var lidos = pular ? p.baixar.filter(pular) : [];                            // já lidos: ficam de fora do download em massa (baixar um deles é na lista da obra)
      if (pular) job.res.lidos = (job.res.lidos || 0) + lidos.length;
      (pular ? p.baixar.filter(function (c) { return !pular(c); }) : p.baixar).forEach(function (c) { job.itens.push({ rel: c.rel, obra: o.nome, rotulo: c.rotulo || c.rel, paginas: c.imagens || 0, concl: true, modo: 'offline', st: 'pendente', erro: '' }); });   // do mais antigo ao mais novo
    });
    return job;
  }

  /* Quais capítulos de UMA obra passam a contar como lidos. caps: [{id, numero}]; h: histórico ({posicoes, lidos}).
     Progresso >= 90% basta; >= 60% basta se um capítulo de número MAIOR foi lido de fato (marcado ou >= 60%; só abrir não conta).
     "Não lido" marcado depois da última leitura sempre vence. */
  function lidosAuto(caps, h) {
    var pos = h.posicoes || {}, marcas = h.lidos || {};
    function ver(c) {
      var p = pos[c.id], m = marcas[c.id], recusado = !!m && !m.v && !(p && p.t > m.t);
      return { id: c.id, num: parseFloat(c.numero), lido: !!m && !!m.v, recusado: recusado, prog: !recusado && p && p.n > 0 ? (p.p - 1 + (p.f || 0)) / p.n : 0 };
    }
    var v = caps.map(ver), ate = -Infinity;                       // ate = maior número com leitura real
    v.forEach(function (c) { if ((c.lido || c.prog >= 0.6) && c.num > ate) ate = c.num; });
    return v.filter(function (c) { return !c.lido && !c.recusado && (c.prog >= 0.9 || (c.prog >= 0.6 && c.num < ate)); }).map(function (c) { return c.id; });
  }

  function resumo(job) {
    var r = { total: job.itens.length, ok: 0, erro: 0, pendente: 0, obras: [] }, por = {};
    job.itens.forEach(function (i) {
      var o = por[i.obra] || (por[i.obra] = { nome: i.obra, total: 0, ok: 0, erro: 0, pendente: 0 }); if (o.total === 0) r.obras.push(o);
      o.total++; o[i.st]++; r[i.st]++;
    });
    return r;
  }
  function proximo(job, ignorar) { return job.itens.find(function (i) { return i.st === 'pendente' && !(ignorar && ignorar.has(i.rel)); }) || null; }
  function marcar(job, rel, st, erro) { var i = job.itens.find(function (x) { return x.rel === rel; }); if (i) { i.st = st; i.erro = erro || ''; } return i; }
  function retentar(job) { var n = 0; job.itens.forEach(function (i) { if (i.st === 'erro') { i.st = 'pendente'; i.erro = ''; n++; } }); return n; }

  /* Cópia local já serve para este item? Traduzido: só com a tradução completa; sem tradução (pedido manual do original): basta existir. */
  function jaTem(i, loc) { return i.concl === false ? !!loc : TR.localServe(loc); }

  /* Pedido manual (um capítulo, seleção ou "baixar traduzidos" de uma obra): vira itens do MESMO lote. modo 'offline' pula o que já está no celular (locais só com cópias válidas); 'zip' baixa sempre. */
  function itensDe(obra, caps, locais, modo) {
    var itens = [], puladas = 0;
    caps.forEach(function (c) {
      var concl = TR.estado(c) === 'concluido', it = { rel: c.rel, obra: obra, rotulo: c.rotulo || c.rel, paginas: c.imagens || 0, concl: concl, modo: modo, man: true, st: 'pendente', erro: '' };
      if (modo === 'offline' && jaTem(it, locais[c.rel])) puladas++; else itens.push(it);
    });
    return { itens: itens, puladas: puladas };
  }
  /* Soma itens a um lote existente sem duplicar: o que já está na fila (pendente) não entra de novo; falha antiga volta a pendente; concluído é reaberto. */
  function adicionar(job, itens) {
    var n = 0;
    itens.forEach(function (it) {
      var x = job.itens.find(function (i) { return i.rel === it.rel && i.modo === it.modo; });
      if (!x) { job.itens.push(it); n++; }
      else if (x.st !== 'pendente') { x.st = 'pendente'; x.erro = ''; x.concl = it.concl; x.man = true; n++; }
    });
    return n;
  }

  /* Ao retomar (ou depois de uma interrupção): o que o celular já tem completo vira ok; o que no notebook deixou de ser concluído sai do lote. */
  function reconciliar(job, obras, locais) {
    var atual = {}; obras.forEach(function (o) { o.capitulos.forEach(function (c) { atual[c.rel] = c; }); });
    job.itens = job.itens.filter(function (i) { return i.st === 'ok' || (i.man ? !!atual[i.rel] : atual[i.rel] && TR.estado(atual[i.rel]) === 'concluido'); });   // pedido manual segue enquanto o capítulo existir; lote automático só com tradução concluída
    job.itens.forEach(function (i) { if (i.st !== 'ok' && i.modo !== 'zip' && jaTem(i, locais[i.rel])) { i.st = 'ok'; i.erro = ''; } });
    return job;
  }

  /* Estimativa de espaço: páginas pendentes × média de bytes por página já guardada. null = sem base para estimar. */
  function estimar(job, paginasLocais, bytesUsados) {
    var pend = job.itens.filter(function (i) { return i.st !== 'ok'; }).reduce(function (s, i) { return s + i.paginas; }, 0);
    if (!pend) return { paginas: 0, bytes: 0 };
    if (!(paginasLocais >= 20) || !(bytesUsados > 0)) return { paginas: pend, bytes: null };
    return { paginas: pend, bytes: Math.round(pend * bytesUsados / paginasLocais) };
  }
  function semEspaco(e) { return !!e && (e.name === 'QuotaExceededError' || /quota|no space|sem espa|ENOSPC/i.test(String(e.message || e))); }

  var api = { criar: criar, resumo: resumo, proximo: proximo, marcar: marcar, retentar: retentar, reconciliar: reconciliar, jaTem: jaTem, itensDe: itensDe, adicionar: adicionar, estimar: estimar, lidosAuto: lidosAuto, semEspaco: semEspaco, VERSAO: VERSAO };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else raiz.Lote = api;
})(typeof window !== 'undefined' ? window : globalThis);
