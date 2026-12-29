/* Tradução de um capítulo inteiro no próprio celular (PROTÓTIPO), usada só pela aba Tarefas. Independente do notebook e da tradução de tela:
   usa o mesmo motor do aparelho (plugin TradutorTela: OCR + tradução) e o mesmo apagador de letras (apagarLetras, de tela.js).
   O capítulo baixado NUNCA é alterado: o resultado vai para um banco separado ('baixador-traducao'). Nada de texto das obras em log ou relatório.
   O capítulo é lido como uma tira contínua, em janelas com sobreposição, para o balão dividido entre duas páginas sair inteiro. */
(function (raiz) {
  'use strict';
  var LARGURA = 1080, PASSO = 1100, MARGEM = 250, FOLGA = 20, PRAZO = 300000;

  /* ---------- contas (testadas em test/traducao-capitulo.test.js) ---------- */
  /* medidas [{w,h}] -> posição de cada página na tira de LARGURA px */
  function tira(medidas) {
    var total = 0, paginas = medidas.map(function (m) { var h = Math.round(m.h * LARGURA / m.w), p = { topo: total, h: h, w: m.w, alt: m.h }; total += h; return p; });
    return { paginas: paginas, total: total };
  }
  function janela(i, total) { return { y0: Math.max(0, i * PASSO - MARGEM), y1: Math.min(total, (i + 1) * PASSO + MARGEM) }; }
  /* janelas que podem ter um bloco que encosta na página (o bloco passa no máximo MARGEM do centro dele) */
  function janelasDaPagina(p, total) {
    var a = Math.floor(Math.max(0, p.topo - MARGEM) / PASSO), b = Math.floor(Math.max(0, Math.min(total, p.topo + p.h + MARGEM) - 1) / PASSO), r = [];
    for (var i = a; i <= b; i++) r.push(i);
    return r;
  }
  /* bloco (coordenadas da tira) pertence à janela i se o centro cai na faixa só dela */
  function doNucleo(b, i) { var c = b.y + b.h / 2; return c >= i * PASSO - FOLGA && c < (i + 1) * PASSO + FOLGA; }
  /* o mesmo balão lido por duas janelas vizinhas entra uma vez só */
  function semRepetidos(blocos) {
    return blocos.filter(function (b, k) {
      return !blocos.slice(0, k).some(function (a) {
        var w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        return w > 0 && h > 0 && w * h > 0.3 * Math.min(a.w * a.h, b.w * b.h);
      });
    });
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { tira: tira, janela: janela, janelasDaPagina: janelasDaPagina, doNucleo: doNucleo, semRepetidos: semRepetidos, PASSO: PASSO, MARGEM: MARGEM }; return; }

  /* ---------- banco próprio ---------- */
  var _bd = null;
  function bd() {
    if (!_bd) _bd = new Promise(function (ok, err) {
      var r = indexedDB.open('baixador-traducao', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('tarefas', { keyPath: 'id' }); r.result.createObjectStore('paginas', { keyPath: 'chave' }); };
      r.onsuccess = function () { ok(r.result); }; r.onerror = function () { err(r.error); };
    });
    return _bd;
  }
  function pedido(r) { return new Promise(function (ok, err) { r.onsuccess = function () { ok(r.result); }; r.onerror = function () { err(r.error); }; }); }
  async function ler(loja, chave) { var d = await bd(); return pedido(d.transaction(loja).objectStore(loja).get(chave)); }
  async function lerTodas() { var d = await bd(); return pedido(d.transaction('tarefas').objectStore('tarefas').getAll()); }
  /* a página pronta e o progresso entram na mesma transação: interrompeu, retoma daí */
  async function gravar(tarefa, pagina) {
    var d = await bd(), t = d.transaction(['tarefas', 'paginas'], 'readwrite');
    t.objectStore('tarefas').put(tarefa); if (pagina) t.objectStore('paginas').put(pagina);
    await new Promise(function (ok, err) { t.oncomplete = ok; t.onerror = t.onabort = function () { err(t.error || new Error('Não consegui gravar.')); }; });
  }
  async function remover(id) {
    var d = await bd(), t = d.transaction(['tarefas', 'paginas'], 'readwrite');
    t.objectStore('tarefas').delete(id); t.objectStore('paginas').delete(IDBKeyRange.bound(id + '|', id + '|\uffff'));
    await new Promise(function (ok, err) { t.oncomplete = ok; t.onerror = function () { err(t.error); }; });
  }

  /* ---------- execução: um capítulo por vez ---------- */
  var dep = null, atual = null, pedidoParar = '', ouvintes = new Set();
  function avisar() { ouvintes.forEach(function (f) { f(); }); }
  function dormir(ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); }
  function comPrazo(p, ms) {
    return new Promise(function (ok, falha) {
      var t = setTimeout(function () { falha(new Error('O Android não respondeu em ' + ms / 1000 + ' s')); }, ms);
      p.then(function (v) { clearTimeout(t); ok(v); }, function (e) { clearTimeout(t); falha(e); });
    });
  }
  function tela(w, h) { var c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  async function blobDe(c) {
    var b = await new Promise(function (ok) { c.toBlob(ok, 'image/jpeg', 0.92); });
    if (!b) throw new Error('Não consegui gerar a imagem.');
    return b;
  }
  /* Fora da aba do app (minimizado) ou com o leitor aberto: espera, para não disputar com a rolagem. */
  async function esperarVez() { while (!pedidoParar && (document.hidden || document.getElementById('leitor-quadro'))) await dormir(1000); }
  var trava = null;
  async function manterTela() { try { if (navigator.wakeLock && !document.hidden) trava = await navigator.wakeLock.request('screen'); } catch (_) {} }
  document.addEventListener('visibilitychange', function () { if (atual && !document.hidden) manterTela(); });

  /* lê uma janela: monta o trecho da tira, pede OCR + tradução e prepara o apagamento de cada bloco */
  async function lerJanela(i, t, bitmap, idioma, m) {
    var j = janela(i, t.total), c = tela(LARGURA, j.y1 - j.y0), cx = c.getContext('2d', { willReadFrequently: true });
    cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
    for (var k = 0; k < t.paginas.length; k++) {
      var p = t.paginas[k];
      if (p.topo + p.h <= j.y0 || p.topo >= j.y1) continue;
      cx.drawImage(await bitmap(k), 0, p.topo - j.y0, LARGURA, p.h);
    }
    var ini = performance.now(), r = await comPrazo(dep.nativo.traduzir({ imagem: c.toDataURL('image/jpeg', 0.92).split(',')[1], origem: idioma }), PRAZO);
    m.msOcr += performance.now() - ini; m.janelas++;
    m.lidos = (m.lidos || 0) + (r.lidos || 0); m.devolvidos = (m.devolvidos || 0) + (r.blocos || []).length;   // só para o relatório
    var blocos = [];
    (r.blocos || []).forEach(function (b) {
      var noTiro = { x: b.x, y: b.y + j.y0, w: b.w, h: b.h };
      if (!doNucleo(noTiro, i)) return;
      var linhas = b.linhas || [[b.x, b.y, b.w, b.h]], alturas = linhas.map(function (l) { return l[3]; }).sort(function (a, z) { return a - z; }), folga = alturas[alturas.length - 1];
      var x = Math.max(0, Math.floor(b.x - folga)), y = Math.max(0, Math.floor(b.y - folga));
      var w = Math.min(c.width, Math.ceil(b.x + b.w + folga)) - x, h = Math.min(c.height, Math.ceil(b.y + b.h + folga)) - y;
      var l = raiz.apagarLetras(cx.getImageData(x, y, w, h).data, w, h, linhas.map(function (q) { return { x: q[0] - x, y: q[1] - y, w: q[2], h: q[3] }; }));
      noTiro.texto = b.texto; noTiro.caixaAlta = !!b.caixaAlta; noTiro.italico = !!l.italico;
      noTiro.fundo = l.fundo || [255, 253, 245]; noTiro.tinta = l.tinta; noTiro.motivo = l.motivo || '';
      noTiro.linhas = linhas.map(function (q) { return { x: q[0], y: q[1] + j.y0, w: q[2], h: q[3] }; });
      if (l.patch) { var pc = tela(w, h); pc.getContext('2d').putImageData(new ImageData(l.patch, w, h), 0, 0); noTiro.patch = pc; noTiro.px = x; noTiro.py = y + j.y0; }
      blocos.push(noTiro);
    });
    ajustar(blocos, t.total);
    c.width = c.height = 0;
    return blocos;
  }
  var pincel = null;
  function cor(c) { return 'rgb(' + c.join(',') + ')'; }
  function fonte(b, px) { return (b.italico ? 'italic ' : 'normal ') + '700 ' + px + 'px "Comic Neue", system-ui, sans-serif'; }
  /* mesmo ajuste de letra da leitura (layout.js) */
  function ajustar(blocos, total) {
    if (!blocos.length) return;
    pincel = pincel || tela(1, 1).getContext('2d');
    var falas = blocos.map(function (b) {
      var alturas = b.linhas.map(function (l) { return l.h; }).sort(function (a, z) { return a - z; });
      return { texto: b.caixaAlta ? b.texto.toLocaleUpperCase('pt-BR') : b.texto, caixa: [b.x, b.y - b.h * 0.1, b.w, b.h * 1.2],
        fonteMax: Math.max(10, alturas[alturas.length >> 1] * (b.caixaAlta ? 1.3 : 1.1)),
        medir: function (txt, tam) { pincel.font = fonte(b, 100); return pincel.measureText(txt).width * tam / 100; } };
    });
    raiz.LeitorLayout.fitPagina(falas[0].medir, falas, [LARGURA, total], {}).forEach(function (r, k) { blocos[k].ajuste = r; });
  }
  /* desenha em coordenadas da tira: primeiro fundos, depois textos; o que passa da página é cortado pelo canvas */
  function desenhar(cx, blocos) {
    blocos.forEach(function (b) {
      if (b.patch) { cx.drawImage(b.patch, b.px, b.py); return; }
      cx.fillStyle = cor(b.fundo);                                     // apagamento recusado: fundo só nas linhas do original, como na leitura
      b.linhas.forEach(function (l) {
        var f = l.h * 0.15; cx.beginPath();
        if (cx.roundRect) cx.roundRect(l.x - f, l.y - f, l.w + 2 * f, l.h + 2 * f, l.h * 0.3); else cx.rect(l.x - f, l.y - f, l.w + 2 * f, l.h + 2 * f);
        cx.fill();
      });
    });
    blocos.forEach(function (b) {
      var r = b.ajuste, c = r.caixa, lh = r.size * r.lineHeight, topo = c[1] + c[3] / 2 - lh * (r.lines.length - 1) / 2;
      var luz = b.fundo[0] * 0.299 + b.fundo[1] * 0.587 + b.fundo[2] * 0.114;
      cx.font = fonte(b, r.size); cx.textAlign = 'center'; cx.textBaseline = 'middle';
      cx.fillStyle = cx.strokeStyle = cor(b.tinta || (luz > 128 ? [17, 17, 17] : [255, 255, 255]));
      cx.lineWidth = r.size * 0.035; cx.lineJoin = 'round';
      r.lines.forEach(function (linha, i) { cx.strokeText(linha, c[0] + c[2] / 2, topo + i * lh); cx.fillText(linha, c[0] + c[2] / 2, topo + i * lh); });
    });
  }

  async function carregarFontes() {
    if (!raiz.FontFace || !document.fonts) return;
    await Promise.all([['comic-neue-700.woff2', 'normal'], ['comic-neue-700-italic.woff2', 'italic']].map(function (f) {
      var face = new FontFace('Comic Neue', 'url(' + f[0] + ')', { weight: '700', style: f[1] });
      return face.load().then(function (x) { document.fonts.add(x); }, function () {});
    }));
  }

  async function rodar(id) {
    if (atual) { dep.aviso('Já há um capítulo sendo traduzido.'); return; }
    atual = id; pedidoParar = '';
    var tarefa = null, bitmaps = new Map();
    try {
      tarefa = await ler('tarefas', id); if (!tarefa) return;
      var cap = await dep.obter('caps', id);
      if (!cap) throw new Error('O capítulo não está mais no celular.');
      if (!dep.nativo) throw new Error('Este APK não tem o tradutor do aparelho.');
      tarefa.estado = 'rodando'; tarefa.motivo = ''; await gravar(tarefa); avisar();
      await manterTela(); await carregarFontes();
      var arquivos = cap.dados.imagens.map(function (im) { return im.arq; }), medidas = [];
      var original = async function (k) { var x = await dep.obter('imgs', id + '|' + arquivos[k]); if (!x) throw new Error('Falta a imagem ' + (k + 1) + '.'); return x.blob; };
      for (var k = 0; k < arquivos.length; k++) {
        var md = cap.dados.imagens[k].medidas;
        if (!md) { var b0 = await createImageBitmap(await original(k)); md = [b0.width, b0.height]; b0.close(); }
        medidas.push({ w: md[0], h: md[1] });
      }
      var t = tira(medidas), janelas = new Map(), seguidas = 0, m = tarefa.medidas;
      var bitmap = async function (n) { if (!bitmaps.has(n)) bitmaps.set(n, await createImageBitmap(await original(n))); return bitmaps.get(n); };
      for (k = 0; k < arquivos.length; k++) {
        if (tarefa.prontas[k]) continue;
        await esperarVez(); if (pedidoParar) break;
        var p = t.paginas[k], precisa = janelasDaPagina(p, t.total), ini = performance.now();
        janelas.forEach(function (_, i) { if (i < precisa[0]) janelas.delete(i); });
        bitmaps.forEach(function (bm, n) { if (n < k - 1) { bm.close(); bitmaps.delete(n); } });
        try {
          var blocos = [];
          for (var q = 0; q < precisa.length && !pedidoParar; q++) {
            await esperarVez(); if (pedidoParar) break;
            var i = precisa[q];
            if (!janelas.has(i)) janelas.set(i, await lerJanela(i, t, bitmap, tarefa.idioma, m));
            blocos = blocos.concat(janelas.get(i));
          }
          if (pedidoParar) break;
          blocos = semRepetidos(blocos).filter(function (b) {          // só o que de fato encosta nesta página (o apagamento passa uma linha do bloco)
            var r = b.ajuste.caixa, f = b.linhas[0].h;
            return Math.min(b.y - f, r[1]) < p.topo + p.h && Math.max(b.y + b.h + f, r[1] + r[3]) > p.topo;
          });
          var saida = null;
          if (blocos.length) {                                         // página sem texto: fica a original, sem recomprimir
            var larg = Math.max(p.w, LARGURA), c = tela(larg, Math.round(p.alt * larg / p.w)), cx = c.getContext('2d'), f = larg / LARGURA;
            cx.drawImage(await bitmap(k), 0, 0, c.width, c.height);
            cx.setTransform(f, 0, 0, f, 0, -p.topo * f);
            desenhar(cx, blocos);
            saida = await blobDe(c); c.width = c.height = 0;
          }
          /* contagem pela página onde está o centro do bloco: cada bloco conta uma vez */
          blocos.forEach(function (b) {
            var y = b.y + b.h / 2; if (y < p.topo || y >= p.topo + p.h) return;
            m.blocos++; if (b.patch) m.apagados++; else { m.sobrepostos++; m.motivos[b.motivo] = (m.motivos[b.motivo] || 0) + 1; }
          });
          tarefa.prontas[k] = saida ? 2 : 1; delete tarefa.falhas[k]; seguidas = 0;
          m.ms += performance.now() - ini; m.bytes += saida ? saida.size : 0;
          if (performance.memory) m.heapMB = Math.max(m.heapMB, Math.round(performance.memory.usedJSHeapSize / 1e6));
          await gravar(tarefa, saida ? { chave: id + '|' + k, blob: saida } : null);
        } catch (e) {
          if (e && e.name === 'QuotaExceededError') throw new Error('Sem espaço no celular.');
          tarefa.falhas[k] = (e && e.message) || String(e); await gravar(tarefa);
          if (++seguidas >= 3) throw new Error('Três páginas falharam em seguida: ' + tarefa.falhas[k]);
        }
        avisar();
      }
      var feitas = Object.keys(tarefa.prontas).length;
      tarefa.estado = feitas === tarefa.total ? 'concluido' : Object.keys(tarefa.falhas).length && !pedidoParar ? 'com-falhas' : 'pausado';
      await gravar(tarefa);
    } catch (e) {
      if (tarefa) { tarefa.estado = 'pausado'; tarefa.motivo = (e && e.message) || String(e); await gravar(tarefa).catch(function () {}); }
      else dep.aviso((e && e.message) || String(e));
    } finally {
      bitmaps.forEach(function (bm) { bm.close(); });
      if (pedidoParar === 'cancelar') await remover(id);
      if (trava) { trava.release().catch(function () {}); trava = null; }
      if (dep.nativo) dep.nativo.liberar().catch(function () {});
      atual = null; pedidoParar = ''; avisar();
    }
  }
  async function adicionar(cap, idioma) {
    if (await ler('tarefas', cap.id)) { dep.aviso('Este capítulo já está na lista.'); return; }
    if (atual) { dep.aviso('No protótipo é um capítulo por vez: espere ou pause o atual.'); return; }
    await gravar({ id: cap.id, obra: cap.obra, rotulo: cap.rotulo || cap.id, idioma: idioma, total: cap.dados.imagens.length, estado: 'pausado', motivo: '', prontas: {}, falhas: {}, criado: Date.now(),
      medidas: { ms: 0, msOcr: 0, janelas: 0, blocos: 0, apagados: 0, sobrepostos: 0, motivos: {}, bytes: 0, heapMB: 0 } });
    avisar(); rodar(cap.id);
  }
  /* chamado ao excluir o capítulo do celular: a cópia traduzida (inclusive de obra privada) vai junto */
  async function apagar(id) { if (atual === id) { pedidoParar = 'cancelar'; return; } await remover(id); avisar(); }

  /* Sem nenhum texto da obra: só identificação, contagens, tempos e mensagens de erro. */
  async function relatorio(x) {
    var m = x.medidas, n = Object.keys(x.prontas).length, cap = await dep.obter('caps', x.id);
    var geradas = 0, bytes = 0, semTexto = [], faltam = [];
    for (var k = 0; k < x.total; k++) {
      if (x.prontas[k] === 2) { var p = await ler('paginas', x.id + '|' + k); if (p) { geradas++; bytes += p.blob.size; } else faltam.push(k + 1); }
      else if (x.prontas[k] === 1) semTexto.push(k + 1);
      else faltam.push(k + 1);
    }
    var nd = function (v) { return v == null ? 'não registrado (tradução feita antes desta versão)' : v; };
    return ['TRADUÇÃO NO CELULAR (protótipo) - relatório técnico', 'gerado em ' + new Date().toLocaleString('pt-BR'),
      'obra: ' + x.obra, 'capítulo: ' + x.rotulo, 'identificador: ' + x.id, 'aparelho: ' + navigator.userAgent,
      'iniciada em ' + new Date(x.criado).toLocaleString('pt-BR'), 'idioma de origem: ' + x.idioma, 'estado: ' + x.estado + (x.motivo ? ' (' + x.motivo + ')' : ''),
      'páginas do capítulo: ' + x.total + (cap ? '' : ' (o capítulo não está mais no celular)'), 'páginas processadas: ' + n, 'páginas com falha: ' + Object.keys(x.falhas).length,
      'páginas ainda não traduzidas: ' + (faltam.join(', ') || 'nenhuma'), 'páginas sem texto encontrado: ' + (semTexto.join(', ') || 'nenhuma'),
      'tempo total de processamento: ' + Math.round(m.ms / 1000) + ' s (' + (n ? (m.ms / n / 1000).toFixed(1) : '?') + ' s por página; pausas não contam)',
      'tempo em OCR+tradução: ' + Math.round(m.msOcr / 1000) + ' s em ' + m.janelas + ' janela(s)',
      'blocos reconhecidos pelo OCR, somando as janelas (a sobreposição conta duas vezes): ' + nd(m.lidos),
      'blocos devolvidos com tradução, somando as janelas: ' + nd(m.devolvidos),
      'blocos traduzidos nas páginas (sem repetição): ' + m.blocos,
      'blocos apagados: ' + m.apagados, 'blocos sobrepostos (não apagados): ' + m.sobrepostos,
      'motivos: ' + (Object.keys(m.motivos).map(function (q) { return (q || 'sem motivo') + ': ' + m.motivos[q]; }).join(' | ') || 'nenhum'),
      'imagens geradas: ' + geradas + ', ' + (bytes / 1e6).toFixed(1) + ' MB', 'heap JS máximo: ' + (m.heapMB || '?') + ' MB',
      'falhas: ' + (Object.keys(x.falhas).map(function (q) { return 'pág. ' + (Number(q) + 1) + ': ' + x.falhas[q]; }).join(' | ') || 'nenhuma')].join('\r\n') + '\r\n';
  }

  /* ---------- exportação (só leitura) ---------- */
  var exportando = false;
  function nomeArquivo(x, sufixo) { return (x.obra + ' - ' + x.rotulo).slice(0, 90) + sufixo; }
  async function salvarRelatorio(x) {
    var texto = new TextEncoder().encode('\ufeff' + await relatorio(x));
    return raiz.Exportar.gravar(dep.salvar, { pasta: x.obra, nome: nomeArquivo(x, ' - relatorio.txt'), tipo: 'txt', privada: dep.ePrivada(x.obra) }, function (escrever) { return escrever(texto); });
  }
  async function salvarZip(x, progresso) {
    var cap = await dep.obter('caps', x.id);
    if (!cap) throw new Error('O capítulo não está mais no celular: não dá para exportar o original.');
    var arqs = cap.dados.imagens.map(function (im) { return im.arq; }), nomes = raiz.Exportar.nomes(arqs);
    var u8 = async function (blob) { return new Uint8Array(await blob.arrayBuffer()); };
    var original = async function (k) { var r = await dep.obter('imgs', x.id + '|' + arqs[k]); if (!r) throw new Error('Falta a imagem original ' + (k + 1) + '.'); return r.blob; };
    return raiz.Exportar.gravar(dep.salvar, { pasta: x.obra, nome: nomeArquivo(x, ' - original e traduzido.zip'), tipo: 'zip', privada: dep.ePrivada(x.obra) }, async function (escrever) {
      var z = raiz.Exportar.zip(escrever), faltam = [], copiadas = [];
      for (var k = 0; k < arqs.length; k++) { progresso('Original ' + (k + 1) + ' de ' + arqs.length); await z.arquivo('original/' + nomes[k], await u8(await original(k))); }
      for (k = 0; k < arqs.length; k++) {
        progresso('Traduzido ' + (k + 1) + ' de ' + arqs.length);
        if (x.prontas[k] === 2) {
          var p = await ler('paginas', x.id + '|' + k);
          if (!p) throw new Error('Falta a página traduzida ' + (k + 1) + '.');
          await z.arquivo('traduzido/' + nomes[k].replace(/\.[^.]*$/, '') + '.jpg', await u8(p.blob));
        } else if (x.prontas[k] === 1) { copiadas.push(k + 1); await z.arquivo('traduzido/' + nomes[k], await u8(await original(k))); }
        else faltam.push(k + 1);
      }
      var leia = 'original/: as ' + arqs.length + ' páginas como estão no app.\r\ntraduzido/: imagens geradas pelo celular.\r\n'
        + 'Sem texto encontrado (cópia da original em traduzido/): ' + (copiadas.join(', ') || 'nenhuma') + '.\r\n'
        + 'Não traduzidas (FORA de traduzido/): ' + (faltam.join(', ') || 'nenhuma') + '.\r\n';
      await z.arquivo('LEIA-ME.txt', new TextEncoder().encode('\ufeff' + leia));
      await z.arquivo('relatorio.txt', new TextEncoder().encode('\ufeff' + await relatorio(x)));
      await z.fim();
    });
  }
  /* os dois botões, o andamento e "Compartilhar" do último arquivo salvo */
  function painelExportar(x) {
    var d = el('div', 'tc-acoes'), aviso = el('span', 'nota'), comp = null;
    aviso.setAttribute('role', 'status');
    function exportar(fazer) {
      return async function () {
        if (exportando) { dep.aviso('Espere a exportação atual terminar.'); return; }
        exportando = true; if (comp) { comp.remove(); comp = null; }
        aviso.textContent = 'Preparando…';
        try {
          var atualizado = await ler('tarefas', x.id); if (!atualizado) throw new Error('A tradução foi excluída.');
          var r = await fazer(atualizado, function (t) { aviso.textContent = t; });
          aviso.textContent = 'Salvo: ' + r.nome + ' em ' + r.pasta;
          if (dep.salvar && (r.uri || r.caminho)) {
            comp = botao('Compartilhar', function () { dep.salvar.compartilhar({ uri: r.uri, caminho: r.caminho, nome: r.nome }).catch(function (e) { aviso.textContent = 'Arquivo salvo, mas não compartilhei: ' + e.message; }); });
            d.insertBefore(comp, aviso);
          }
        } catch (e) { aviso.textContent = 'Não salvei: ' + ((e && e.message) || e) + ' A tradução continua guardada no app.'; }
        finally { exportando = false; }
      };
    }
    d.append(botao('Baixar relatório', exportar(salvarRelatorio)), botao('Baixar ZIP (original e traduzido)', exportar(salvarZip)), aviso);
    return d;
  }

  /* ---------- tela dentro da aba Tarefas ---------- */
  var el = function (tag, classe, texto) { var e = document.createElement(tag); if (classe) e.className = classe; if (texto != null) e.textContent = texto; return e; };
  function botao(texto, fn, classe) { var b = el('button', 'btn ' + (classe || ''), texto); b.type = 'button'; b.addEventListener('click', fn); return b; }
  var CSS = '.tc-ver{position:fixed;inset:0;z-index:60;background:#000;overflow-y:auto}.tc-ver img{display:block;width:100%;height:auto}'
    + '.tc-cab{position:sticky;top:0;display:flex;flex-wrap:wrap;gap:8px;padding:10px;padding-top:max(10px,env(safe-area-inset-top));background:rgba(10,12,20,.94);z-index:1}'
    + '.tc-bloco{display:flex;flex-direction:column;gap:8px;margin-bottom:18px}.tc-bloco select{padding:10px;border-radius:10px;background:#171a26;color:inherit;border:1px solid #333a4d}'
    + '.tc-bloco progress{width:100%}.tc-acoes{display:flex;flex-wrap:wrap;gap:8px}.tc-exp{width:100%}.tc-topo{padding:10px;background:#0b0e17}.tc-bloco textarea{width:100%;height:11em;background:#000;color:#cfe;font:11px/1.4 monospace}';

  /* conferência do resultado, com alternância para o original; não é o leitor */
  async function ver(x) {
    var cap = await dep.obter('caps', x.id);
    var caixa = el('div', 'tc-ver'), cab = el('div', 'tc-cab'), urls = [], original = false, lista = el('div');
    function fechar() { urls.forEach(URL.revokeObjectURL); caixa.remove(); raiz.removeEventListener('hashchange', fechar); }
    async function montar() {
      urls.forEach(URL.revokeObjectURL); urls = []; lista.replaceChildren();
      for (var k = 0; cap && k < cap.dados.imagens.length; k++) {
        var pronta = !original && x.prontas[k] === 2 ? await ler('paginas', x.id + '|' + k) : null;
        var r = pronta || await dep.obter('imgs', x.id + '|' + cap.dados.imagens[k].arq); if (!r) continue;
        var img = el('img'); img.loading = 'lazy'; img.alt = 'Página ' + (k + 1); var u = URL.createObjectURL(r.blob); urls.push(u); img.src = u;
        var md = cap.dados.imagens[k].medidas; if (md) img.style.aspectRatio = md[0] + '/' + md[1];
        lista.append(img);
      }
    }
    var alt = botao('Ver original', function () { original = !original; alt.textContent = original ? 'Ver tradução' : 'Ver original'; montar(); });
    var exp = painelExportar(x); exp.classList.add('tc-topo'); cab.append(botao('Fechar', fechar), alt); caixa.append(cab, exp, lista); document.body.append(caixa);
    raiz.addEventListener('hashchange', fechar);
    await montar();
  }

  async function montarTela(host, dependencias) {
    dep = dependencias;
    if (!document.getElementById('tc-css')) { var s = el('style'); s.id = 'tc-css'; s.textContent = CSS; document.head.append(s); }
    var caps = (await dep.todos('caps')).filter(function (c) { return !dep.oculta(c.obra); });
    caps.sort(function (a, b) { return (a.obra + ' ' + (a.rotulo || a.id)).localeCompare(b.obra + ' ' + (b.rotulo || b.id), 'pt', { numeric: true }); });
    var bloco = el('section', 'tc-bloco'), escolha = el('select'), idioma = el('select'), lista = el('div', 'tc-bloco');
    escolha.setAttribute('aria-label', 'Capítulo baixado'); idioma.setAttribute('aria-label', 'Idioma do capítulo');
    caps.forEach(function (c) { var o = el('option', '', c.obra + ' — ' + (c.rotulo || c.id) + (c.traduzido ? ' (já tem tradução)' : '')); o.value = c.id; escolha.append(o); });
    [['en', 'Inglês'], ['ja', 'Japonês'], ['ko', 'Coreano'], ['zh', 'Chinês']].forEach(function (i) { var o = el('option', '', i[1]); o.value = i[0]; idioma.append(o); });
    bloco.append(el('h2', '', 'Traduzir no celular (protótipo)'));
    if (caps.length) {
      bloco.append(escolha, idioma, botao('Traduzir capítulo', function () { var c = caps.find(function (y) { return y.id === escolha.value; }); if (c) adicionar(c, idioma.value).catch(function (e) { dep.aviso(e.message); }); }),
        el('p', 'nota', 'O capítulo original não é alterado. Deixe o app aberto e a tela ligada; minimizado, a tradução espera.'));
    } else bloco.append(el('p', 'nota', 'Baixe um capítulo na aba Notebook para traduzir aqui.'));
    host.replaceChildren(bloco, lista);

    var desenhando = false, denovo = false;
    async function pintar() {
      if (!host.isConnected) { ouvintes.delete(pintar); return; }
      if (desenhando) { denovo = true; return; }
      desenhando = true;
      var todas = (await lerTodas()).filter(function (x) { return !dep.oculta(x.obra); }).sort(function (a, b) { return b.criado - a.criado; });
      var abertos = new Map(); lista.querySelectorAll('[data-id]').forEach(function (e) { var t = e.querySelector('.tc-exp'); if (t) abertos.set(e.dataset.id, t); });
      lista.replaceChildren();
      todas.forEach(function (x) {
        var d = el('div', 'tc-bloco'), n = Object.keys(x.prontas).length, nf = Object.keys(x.falhas).length, rodando = atual === x.id;
        var estado = rodando ? 'Traduzindo' : x.estado === 'concluido' ? 'Concluído' : x.estado === 'com-falhas' ? 'Terminou com falhas' : 'Pausado';
        var p = el('progress'); p.max = x.total; p.value = n; p.setAttribute('aria-label', 'Páginas traduzidas');
        d.append(el('strong', '', x.obra + ' — ' + x.rotulo), p, el('span', 'nota', estado + ' · ' + n + ' de ' + x.total + ' páginas' + (nf ? ' · ' + nf + ' com falha' : '')));
        if (x.motivo) d.append(el('p', 'msg', x.motivo));
        var a = el('div', 'tc-acoes');
        if (rodando) a.append(botao('Pausar', function () { pedidoParar = 'pausar'; dep.aviso('Pausando…'); }));
        else if (n < x.total) a.append(botao(nf ? 'Tentar de novo' : 'Retomar', function () { rodar(x.id); }));
        if (n) a.append(botao('Ver resultado', function () { ver(x); }));
        a.append(botao('Relatório', async function () {
          var t = d.querySelector('textarea'); if (t) { t.remove(); return; }
          t = el('textarea'); t.readOnly = true; t.value = await relatorio(x); d.append(t); t.select(); try { document.execCommand('copy'); dep.aviso('Relatório copiado.'); } catch (_) {}
        }));
        a.append(botao('Exportar', function () {
          var t = d.querySelector('.tc-exp'); if (t) { t.remove(); return; }
          t = painelExportar(x); t.classList.add('tc-exp'); d.append(t);
        }));
        a.append(botao(rodando ? 'Cancelar' : 'Excluir', async function () {
          if (!(await dep.confirmar('Apaga só esta tradução feita no celular. O capítulo original continua.', { titulo: (rodando ? 'Cancelar' : 'Excluir') + ' a tradução?', ok: 'Apagar', perigo: true }))) return;
          if (atual === x.id) pedidoParar = 'cancelar'; else { await remover(x.id); avisar(); }
        }, 'perigo'));
        d.dataset.id = x.id; d.append(a); if (abertos.has(x.id)) d.append(abertos.get(x.id)); lista.append(d);
      });
      desenhando = false;
      if (denovo) { denovo = false; pintar(); }
    }
    ouvintes.add(pintar); await pintar();
  }

  raiz.TraducaoCapitulo = { montar: montarTela, apagar: function (id) { return apagar(id); } };
})(typeof window !== 'undefined' ? window : globalThis);
