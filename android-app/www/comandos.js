/* Comandos para o notebook (buscar novos capítulos, adicionar obra, traduzir): lógica da fila deste celular, sem DOM (testável no Node).
   O notebook é quem executa e decide se está livre; aqui só ficam os pedidos que ainda não chegaram a ele (notebook desligado/sem rede).
   Cada pedido tem um `id` próprio: reenviar o mesmo id nunca duplica a tarefa no notebook. */
(function (raiz) {
  'use strict';
  var FINAIS = { concluido: 1, erro: 1, cancelado: 1 };
  var NOMES = { pendente: 'Na fila do notebook', executando: 'Em andamento', cancelando: 'Cancelando…', concluido: 'Concluído', erro: 'Erro', cancelado: 'Cancelado', local: 'Aguardando o notebook' };

  function novoId(rnd) {
    var letras = 'abcdefghijklmnopqrstuvwxyz0123456789', s = 'c', b = new Uint8Array(24);
    if (rnd) b = rnd(24); else if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b); else for (var i = 0; i < 24; i++) b[i] = Math.floor(Math.random() * 256);
    for (var j = 0; j < 24; j++) s += letras[b[j] % letras.length];
    return s;
  }

  function rotulo(c) {
    var p = c.params || {};
    if (c.tipo === 'adicionar_obra') return 'Adicionar a obra “' + (p.obra || '?') + '”';
    if (c.tipo === 'buscar_novos') return p.obra ? 'Buscar capítulos novos de “' + p.obra + '”' : 'Buscar capítulos novos (todas as obras)';
    if (c.tipo === 'traduzir') {
      if (p.rels && p.rels.length) { var o = String(p.rels[0]).split('/')[0]; return 'Traduzir ' + p.rels.length + (p.rels.length === 1 ? ' capítulo' : ' capítulos') + ' de “' + o + '”'; }
      return 'Traduzir os pendentes de “' + (p.obra || '?') + '”';
    }
    return 'Tarefa';
  }

  /* privada: a obra é privada neste aparelho (some das telas e não é enviada com a área privada fechada). */
  function criar(tipo, params, privada, agora, id) {
    return { id: id || novoId(), tipo: tipo, params: params, privada: !!privada, criado: agora || Date.now() };
  }

  function ids(remoto) { var m = {}; (remoto || []).forEach(function (c) { m[c.id] = c; }); return m; }

  /* O que ainda precisa ser enviado: não está no notebook, não deu erro de pedido e (se privado) a área privada está aberta. */
  function paraEnviar(locais, remoto, areaAberta) {
    var no = ids(remoto);
    return locais.filter(function (c) { return !no[c.id] && !c.enviado && !c.erro && (!c.privada || areaAberta); });
  }

  /* Tira da fila local o que o notebook já terminou (ou já recebeu e esqueceu da lista curta dele), para o aparelho não guardar para sempre.
   Nunca reenvia o que `enviado`: o notebook pode já ter executado e podado o registro, e reenviar repetiria a tarefa. */
  function podar(locais, remoto) {
    var no = ids(remoto);
    return locais.filter(function (c) { return !((no[c.id] && FINAIS[no[c.id].estado]) || (c.enviado && !no[c.id])); });
  }

  /* Lista única para a tela: o que o notebook sabe + o que só está aqui. Mais recente primeiro. */
  function visao(locais, remoto, areaAberta) {
    var no = ids(remoto), saida = [];
    (remoto || []).forEach(function (c) { saida.push({ id: c.id, rotulo: rotulo(c), estado: c.estado, nome: NOMES[c.estado] || c.estado, mensagem: c.mensagem || '', progresso: c.progresso || null, criado: c.criado || 0, local: false, ativo: !FINAIS[c.estado] }); });
    (locais || []).forEach(function (c) {
      if (no[c.id] || (c.privada && !areaAberta)) return;
      saida.push({ id: c.id, rotulo: rotulo(c), estado: c.erro ? 'erro' : 'local', nome: c.erro ? 'Não enviado' : NOMES.local, mensagem: c.erro || 'Será enviado quando o notebook estiver ligado e conectado.', progresso: null, criado: c.criado, local: true, ativo: !c.erro });
    });
    return saida.sort(function (a, b) { return (b.criado || 0) - (a.criado || 0); });
  }

  function tarefaTexto(t) {
    var nomes = { traduzir: 'Traduzindo', buscar_novos: 'Buscando capítulos novos', adicionar_obra: 'Baixando uma obra nova', navegador: 'Usando o navegador', verificar: 'Verificando atualizações' };
    var s = nomes[t.tipo] || 'Trabalhando';
    if (t.obra) s += ' · ' + t.obra;
    if (t.capitulo) s += ' · ' + t.capitulo;
    return s;
  }

  function ocupacaoTexto(oc) {
    if (!oc || oc.livre) return 'Notebook livre.';
    return 'Notebook ocupado: ' + oc.tarefas.map(tarefaTexto).join('; ') + '.';
  }

  var api = { novoId: novoId, rotulo: rotulo, criar: criar, paraEnviar: paraEnviar, podar: podar, visao: visao, tarefaTexto: tarefaTexto, ocupacaoTexto: ocupacaoTexto, NOMES: NOMES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else raiz.Comandos = api;
})(typeof window !== 'undefined' ? window : globalThis);
