// Encaixa um texto numa caixa: acha o maior tamanho de fonte em que as linhas cabem. Sem DOM: quem chama passa
// measure(texto, tamanho) → largura. Serve igual no navegador (canvas) e nos testes (Node).
(function (raiz) {
  function wrap(measure, words, size, width) {
    var lines = [];
    var line = '';
    words.forEach(function (w) {
      var next = line ? line + ' ' + w : w;
      if (line && measure(next, size) > width) { lines.push(line); line = w; } else line = next;
    });
    if (line) lines.push(line);
    return lines;
  }

  // Devolve { size, lines, lineHeight, overflow }. overflow = não coube nem no tamanho mínimo (usa o mínimo mesmo assim).
  function fitText(measure, text, caixa, opcoes) {
    var w = caixa[2];
    var h = caixa[3];
    var o = opcoes || {};
    var fontMax = o.fontMax == null ? 40 : o.fontMax;
    var fontMin = o.fontMin == null ? 8 : o.fontMin;
    var lineHeight = o.lineHeight == null ? 1.12 : o.lineHeight;
    var words = text.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return { size: fontMin, lines: [], lineHeight: lineHeight, overflow: false };
    function cabe(size) {
      if (words.some(function (x) { return measure(x, size) > w; })) return null; // palavra sozinha não cabe na largura
      var lines = wrap(measure, words, size, w);
      return lines.length * size * lineHeight <= h ? lines : null;
    }
    var size = Math.max(fontMin, Math.floor(fontMax));
    var lines = null;
    for (; size >= fontMin; size--) { lines = cabe(size); if (lines) break; }
    if (!lines) {
      size = fontMin;
      return { size: size, lines: wrap(measure, words, size, w), lineHeight: lineHeight, overflow: true };
    }
    // equilibra: mesma quantidade de linhas, na menor largura possível (evita última linha de uma palavra só)
    var narrow = w;
    var sz = size;
    while (narrow > w * 0.5 && wrap(measure, words, sz, narrow * 0.97).length === lines.length &&
           !words.some(function (x) { return measure(x, sz) > narrow * 0.97; })) narrow *= 0.97;
    return { size: size, lines: wrap(measure, words, size, narrow), lineHeight: lineHeight, overflow: false };
  }

  // Como fitText, mas o texto pode VAZAR da caixa: se para caber ele teria de encolher demais (menos que `alvo` do tamanho original,
  // fontMax), a caixa cresce a partir do centro (até 2x em cada lado, sem passar da imagem) antes de a fonte diminuir.
  // Devolve { size, lines, lineHeight, overflow, caixa } com a caixa efetivamente usada.
  function fitFlexible(measure, text, caixa, opcoes) {
    var o = opcoes || {};
    var fontMax = o.fontMax == null ? 40 : o.fontMax;
    var alvo = (o.alvo == null ? 0.8 : o.alvo) * fontMax;
    var limites = o.limites || null;                     // [largura, altura] da imagem
    // A caixa cresce, mas não passa da imagem; se a caixa original já passa (balão cortado: o texto atravessa a emenda), esse excesso é permitido.
    function dentro(c) {
      if (!limites) return c;
      var x0 = Math.max(Math.min(0, caixa[0]), c[0]), y0 = Math.max(Math.min(0, caixa[1]), c[1]);
      var x1 = Math.min(Math.max(limites[0], caixa[0] + caixa[2]), c[0] + c[2]);
      var y1 = Math.min(Math.max(limites[1], caixa[1] + caixa[3]), c[1] + c[3]);
      return x1 - x0 >= 1 && y1 - y0 >= 1 ? [x0, y0, x1 - x0, y1 - y0] : c;
    }
    var melhor = fitText(measure, text, caixa, o);
    melhor.caixa = caixa;
    if (!melhor.overflow && melhor.size >= alvo) return melhor;
    var fatores = [1.15, 1.3, 1.5, 1.75, 2];
    for (var i = 0; i < fatores.length; i++) {
      var k = fatores[i];
      var c = dentro([caixa[0] - caixa[2] * (k - 1) / 2, caixa[1] - caixa[3] * (k - 1) / 2, caixa[2] * k, caixa[3] * k]);
      var r = fitText(measure, text, c, o);
      r.caixa = c;
      if (melhor.overflow && !r.overflow) melhor = r;
      else if (melhor.overflow === r.overflow && r.size > melhor.size) melhor = r;
      if (!melhor.overflow && melhor.size >= alvo) break;
    }
    return melhor;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Encaixe pelo FORMATO do balão. `perfil` = faixas [y, x0, x1] do miolo do balão (sem contorno), de cima para baixo. Cada linha do texto
  // usa a largura que o balão realmente tem naquela altura (balão redondo é estreito em cima e embaixo), centrada na caixa. Sem perfil,
  // a própria caixa é a área útil. A caixa NUNCA cresce e nenhuma palavra é cortada.
  // Ordem: (1) maior fonte que cabe de verdade, do tamanho original para baixo, de 1 em 1 px; (2) não coube: vai até o piso de leitura;
  // (3) nem no piso coube: fica no piso e a área útil ganha a menor folga possível (pequena ultrapassagem), sem cortar nada.
  function largurasDoPerfil(perfil, cx, y0, y1, folga) {            // largura livre, centrada em cx, entre as alturas y0 e y1
    var w = Infinity, achou = false;
    for (var i = 0; i < perfil.length; i++) {
      var f = perfil[i];
      if (f[0] < y0 - 1 || f[0] > y1 + 1) continue;
      achou = true;
      w = Math.min(w, 2 * Math.min(cx - f[1], f[2] - cx));
    }
    if (!achou) {                                                      // faixa fora do balão: só com folga, usando a borda mais próxima
      var cima = perfil[0], baixo = perfil[perfil.length - 1];
      var borda = y1 < cima[0] ? cima : (y0 > baixo[0] ? baixo : null);
      var dist = borda ? (y1 < cima[0] ? cima[0] - y1 : y0 - baixo[0]) : Infinity;
      if (!borda || !folga || dist > folga + 1) return 0;
      w = 2 * Math.min(cx - borda[1], borda[2] - cx);
    }
    return Math.max(0, w);
  }
  function quebrar(measure, words, size, larguras) {                   // guloso, com uma largura por linha; null se passar de larguras.length linhas
    var lines = [], line = '', k = 0;
    for (var i = 0; i < words.length; i++) {
      var w = words[i], prox = line ? line + ' ' + w : w;
      if (k >= larguras.length) return null;
      if (!line && measure(w, size) > larguras[k]) return null;       // palavra sozinha não cabe nesta linha
      if (line && measure(prox, size) > larguras[k]) { lines.push(line); k++; line = w; if (k >= larguras.length || measure(w, size) > larguras[k]) return null; }
      else line = prox;
    }
    if (line) lines.push(line);
    return lines;
  }
  // Piso de leitura, calculado sozinho: 60% do tamanho original da fala e nunca menos que ~1,2% da largura da imagem (a letra que o leitor
  // já aceitou na página), sem passar do próprio tamanho original.
  var PISO_FONTE = 0.6;
  var LEGIVEL_NA_LARGURA = 0.012;
  function pisoDaFonte(fontMax, larguraImagem) {
    var legivel = larguraImagem && isFinite(larguraImagem) ? Math.round(larguraImagem * LEGIVEL_NA_LARGURA) : 0;
    return Math.max(1, Math.min(Math.floor(fontMax), Math.max(Math.ceil(fontMax * PISO_FONTE), legivel)));
  }
  // Respiro entre a letra e o contorno, de cada lado, em fração do corpo da letra (o contorno de balão desenhado a mão come 2-4 px do miolo).
  var MARGEM_BALAO = 0.2;
  // Maior ultrapassagem aceita no piso, de cada lado, em fração do menor lado do balão; cresce em passos até aí.
  var FOLGA_MAX = 0.06;
  var FOLGA_PASSOS = 4;
  function perfilDaCaixa(caixa) {                                       // sem perfil: a caixa é um retângulo
    var p = [], passo = Math.max(1, caixa[3] / 40);
    for (var y = caixa[1]; y <= caixa[1] + caixa[3] + 0.01; y += passo) p.push([y, caixa[0], caixa[0] + caixa[2]]);
    return p;
  }
  function medidasDoPerfil(perfil) {                                    // [maior largura, altura] da área útil
    var larg = 0;
    perfil.forEach(function (f) { larg = Math.max(larg, f[2] - f[1]); });
    return [larg, perfil[perfil.length - 1][0] - perfil[0][0]];
  }
  // Tenta `size` com a folga dada. Devolve o encaixe ou null.
  function encaixarEm(measure, words, caixa, perfil, size, lineHeight, folga) {
    var cx = caixa[0] + caixa[2] / 2, cy = caixa[1] + caixa[3] / 2, lh = size * lineHeight;
    var yTop = perfil[0][0] - folga, yBot = perfil[perfil.length - 1][0] + folga;
    for (var n = 1; n <= 20; n++) {
      var bloco = n * lh, topo = cy - bloco / 2;
      if (topo < yTop - 1 || topo + bloco > yBot + 1) break;           // mais linhas só deixam o bloco mais alto
      var larg = [];
      for (var i = 0; i < n; i++) larg.push(Math.max(0, largurasDoPerfil(perfil, cx, topo + i * lh, topo + (i + 1) * lh, folga) + 2 * folga - 2 * size * MARGEM_BALAO));
      if (larg.some(function (x) { return x < size * 0.8; })) continue;
      var lines = quebrar(measure, words, size, larg);
      if (lines && lines.length <= n) return { size: size, lines: lines, lineHeight: lineHeight, overflow: folga > 0, caixa: [cx - caixa[2] / 2, cy - lines.length * lh / 2, caixa[2], lines.length * lh], forma: true };
    }
    return null;
  }

  // Crescimento: só balão com formato, até 30% acima da letra original e sem passar de 110% da letra típica do capítulo.
  var CRESCE_MAX = 1.3, CRESCE_ATE_REF = 1.1, OCUPACAO_AO_CRESCER = 0.7;
  function tetoDaFala(f, fm, referencia) {
    return temFormato(f) && referencia ? Math.max(fm, Math.min(Math.round(fm * CRESCE_MAX), Math.round(referencia * CRESCE_ATE_REF))) : fm;
  }

  // Encaixa uma fala. opcoes: { fontMax, piso, perfil, limites:[largura, altura da imagem], lineHeight }. Devolve { size, lines, lineHeight, overflow, caixa }.
  function fitBalao(measure, text, caixa, opcoes) {
    var o = opcoes || {};
    var fontMax = Math.floor(o.fontMax == null ? 40 : o.fontMax);
    var piso = o.piso != null ? o.piso : pisoDaFonte(fontMax, o.limites && o.limites[0]);
    piso = Math.max(1, Math.min(piso, fontMax));
    var lineHeight = o.lineHeight == null ? 1.12 : o.lineHeight;
    var words = text.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return { size: piso, lines: [], lineHeight: lineHeight, overflow: false, caixa: caixa };
    var perfil = o.perfil && o.perfil.length >= 2 ? o.perfil : perfilDaCaixa(caixa);
    var size, r;
    // Sobra espaço: passa da letra original até `teto`, mas só enquanto o bloco deixa folga (o balão não pode ficar entupido).
    var alturaUtil = medidasDoPerfil(perfil)[1];
    for (size = Math.floor(o.teto || 0); size > fontMax; size--) {
      r = encaixarEm(measure, words, caixa, perfil, size, lineHeight, 0);
      if (r && r.lines.length * size * lineHeight <= alturaUtil * OCUPACAO_AO_CRESCER) return r;
    }
    for (size = fontMax; size >= piso; size--) {
      r = encaixarEm(measure, words, caixa, perfil, size, lineHeight, 0);
      if (r) return r;
    }
    // Nem no piso coube: fica no piso e a área útil ganha a menor folga que resolve (pequena ultrapassagem).
    var m = medidasDoPerfil(perfil), ref = Math.max(1, Math.min(m[0], m[1])), folga = 0;
    for (var k = 1; k <= FOLGA_PASSOS; k++) {
      folga = ref * FOLGA_MAX * k / FOLGA_PASSOS;
      r = encaixarEm(measure, words, caixa, perfil, piso, lineHeight, folga);
      if (r) return r;
    }
    // Última saída (texto absurdo para o espaço): piso, sem cortar palavra, nas larguras com a folga máxima.
    var cx = caixa[0] + caixa[2] / 2, cy = caixa[1] + caixa[3] / 2, lh = piso * lineHeight;
    var larg = Math.max(1, largurasDoPerfil(perfil, cx, cy - lh / 2, cy + lh / 2, folga) + 2 * folga - 2 * piso * MARGEM_BALAO);
    words.forEach(function (w) { larg = Math.max(larg, measure(w, piso)); });
    var lines = wrap(measure, words, piso, larg);
    return { size: piso, lines: lines, lineHeight: lineHeight, overflow: true, caixa: [cx - caixa[2] / 2, cy - lines.length * lh / 2, caixa[2], lines.length * lh], forma: true };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Colisão entre falas da mesma imagem: cada fala ocupa os retângulos das suas linhas; se dois retângulos de falas diferentes se
  // tocam, as falas se afastam (pelo eixo de menor penetração) e, se ainda não der, a fonte diminui até o piso.
  function retangulos(measure, f, margem) {
    var lh = f.size * f.lineHeight, cx = f.caixa[0] + f.caixa[2] / 2, topo = f.caixa[1] + f.caixa[3] / 2 - lh * f.lines.length / 2;
    return f.lines.map(function (l, i) {
      var w = measure(l, f.size) + f.size * 0.2 + margem * 2;
      return [cx - w / 2, topo + i * lh - margem, w, lh + margem * 2];
    });
  }
  function penetracao(a, b) {                                          // [px, py] = quanto uma entra na outra; null se não se tocam
    var px = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
    var py = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
    return px > 0 && py > 0 ? [px, py] : null;
  }
  function colisoes(rs) {                                              // todos os pares (i<j) com retângulos que se tocam
    var out = [];
    for (var i = 0; i < rs.length; i++) for (var j = i + 1; j < rs.length; j++) {
      var pior = null;
      for (var a = 0; a < rs[i].length; a++) for (var b = 0; b < rs[j].length; b++) {
        var p = penetracao(rs[i][a], rs[j][b]);
        if (p && (!pior || p[0] * p[1] > pior[0] * pior[1])) pior = p;
      }
      if (pior) out.push({ i: i, j: j, p: pior });
    }
    return out;
  }
  // `fonteMax` só é confiável quando veio da tinta de um balão com formato (perfil). Nas falas SEM formato (tradução por cima do original, texto solto)
  // ele sai de um palpite sobre a altura da caixa e costuma vir enorme (95, 120 px num capítulo cujos balões usam 36): o piso (60% dele) ficava
  // alto demais para a tradução caber e ela vazava do espaço. Para essas falas o tamanho de referência nunca passa de TETO_SEM_FORMA vezes a letra
  // típica do capítulo (a mediana das falas com formato), calculada por quem chama com `fonteDeReferencia`.
  var TETO_SEM_FORMA = 1.4;
  function temFormato(f) { return !!(f.perfil && f.perfil.length > 1); }
  function fonteDeReferencia(falas) {
    var v = [];
    falas.forEach(function (f) { if (temFormato(f) && f.fonteMax > 0) v.push(f.fonteMax); });
    if (!v.length) return null;
    v.sort(function (a, b) { return a - b; });
    return v[v.length >> 1];
  }
  function fonteDaFala(f, referencia) {
    var fm = f.fonteMax == null ? 40 : f.fonteMax;
    return !temFormato(f) && referencia ? Math.min(fm, Math.round(referencia * TETO_SEM_FORMA)) : fm;
  }

  // opcoes: { lineHeight, referencia } — `referencia`: letra típica do capítulo (fonteDeReferencia), para as falas sem formato de balão.
  function fitPagina(measure, falas, limites, opcoes) {
    var o = opcoes || {};
    var res = falas.map(function (f) {
      var fm = fonteDaFala(f, o.referencia);
      // o piso nunca parte de uma letra maior que a típica do capítulo: fonteMax superestimado deixava o texto grande e fora do balão
      var piso = pisoDaFonte(o.referencia ? Math.min(fm, o.referencia) : fm, limites && limites[0]);
      var r = fitBalao(f.medir || measure, f.texto, f.caixa, { fontMax: fm, piso: piso, teto: tetoDaFala(f, fm, o.referencia), perfil: f.perfil, lineHeight: o.lineHeight, limites: limites });
      r.fonteMax = fm; r.piso = piso;
      return r;
    });
    var W = limites ? limites[0] : Infinity, H = limites ? limites[1] : Infinity;
    function dentro(r) {                                                // mantém o bloco de texto dentro da imagem
      var c = r.caixa, h = r.lines.length * r.size * r.lineHeight;
      var x = Math.min(Math.max(c[0], Math.min(0, c[0])), Math.max(W - c[2], c[0]));
      var cy = Math.min(Math.max(c[1] + c[3] / 2, h / 2), Math.max(H - h / 2, h / 2));
      r.caixa = [x, cy - c[3] / 2, c[2], c[3]];
    }
    function envolvidasEmColisao() {
      var env = {};
      colisoes(res.map(function (r, i) { return retangulos(falas[i].medir || measure, r, 1); })).forEach(function (c) { env[c.i] = env[c.j] = true; });
      return Object.keys(env);
    }
    // diminui a fonte das falas em colisão (até o piso) e refaz o encaixe no formato do balão onde elas estão agora
    function encolher() {
      var mudou = false;
      envolvidasEmColisao().forEach(function (k) {
        var r = res[k], novo = Math.max(r.piso, Math.floor(r.size * 0.92));
        if (novo >= r.size) return;                                    // já no piso: não encolhe mais
        var n = fitBalao(falas[k].medir || measure, falas[k].texto, r.caixa, { fontMax: novo, piso: r.piso, perfil: falas[k].perfil, lineHeight: o.lineHeight, limites: limites });
        n.fonteMax = r.fonteMax; n.piso = r.piso; res[k] = n; dentro(n);
        mudou = true;
      });
      return mudou;
    }
    // 1) primeiro encolhe, sem tirar a fala do lugar: texto menor dentro do próprio balão é melhor que texto do tamanho certo fora dele
    for (var e = 0; e < 16 && envolvidasEmColisao().length && encolher(); e++);
    // 2) o que continuar colidindo no piso é afastado
    for (var volta = 0; volta < 12; volta++) {
      for (var it = 0; it < 24; it++) {
        var rs = res.map(function (r, i) { return retangulos(falas[i].medir || measure, r, 1); });
        var cols = colisoes(rs);
        if (!cols.length) return res;
        cols.forEach(function (c) {
          var A = res[c.i], B = res[c.j];
          var ca = A.caixa, cb = B.caixa;
          var dx = (ca[0] + ca[2] / 2) - (cb[0] + cb[2] / 2), dy = (ca[1] + ca[3] / 2) - (cb[1] + cb[3] / 2);
          if (c.p[1] <= c.p[0] * 1.5) {                                 // separa na vertical (texto empilhado é o caso comum)
            var d = (c.p[1] + 2) / 2, s = dy >= 0 ? 1 : -1;
            A.caixa = [ca[0], ca[1] + s * d, ca[2], ca[3]]; B.caixa = [cb[0], cb[1] - s * d, cb[2], cb[3]];
          } else {
            var e2 = (c.p[0] + 2) / 2, t = dx >= 0 ? 1 : -1;
            A.caixa = [ca[0] + t * e2, ca[1], ca[2], ca[3]]; B.caixa = [cb[0] - t * e2, cb[1], cb[2], cb[3]];
          }
          dentro(A); dentro(B);
        });
      }
      if (!encolher()) break;                                          // ainda colide e já está tudo no piso
    }
    return res;
  }

  var api = { PISO_FONTE: PISO_FONTE, fonteDeReferencia: fonteDeReferencia, pisoDaFonte: pisoDaFonte, wrap: wrap, fitText: fitText, fitFlexible: fitFlexible, fitBalao: fitBalao, fitPagina: fitPagina, colisoes: colisoes, retangulos: retangulos };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else raiz.LeitorLayout = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
