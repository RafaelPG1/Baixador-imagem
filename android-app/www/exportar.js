/* Exportação da tradução feita no celular: ZIP sem compressão (as imagens já são comprimidas) montado em partes, uma imagem
   por vez, e gravado pelo plugin SalvarZip. Só LÊ o que está no app. Sem o app (navegador de teste) vira download comum. */
(function (raiz) {
  'use strict';
  var PARTE = 384 * 1024, TABELA = null;
  function crc32(u8) {
    if (!TABELA) { TABELA = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; TABELA[n] = c >>> 0; } }
    var r = 0xffffffff; for (var i = 0; i < u8.length; i++) r = TABELA[(r ^ u8[i]) & 255] ^ (r >>> 8);
    return (r ^ 0xffffffff) >>> 0;
  }
  function registro(tam, campos) {                       // campos: [posição, bytes, valor] em little-endian
    var u = new Uint8Array(tam), v = new DataView(u.buffer);
    campos.forEach(function (c) { if (c[1] === 2) v.setUint16(c[0], c[2], true); else v.setUint32(c[0], c[2], true); });
    return u;
  }
  /* escrever(u8) é chamado em ordem; devolve {arquivo(nome, u8), fim()} */
  function zip(escrever, data) {
    var itens = [], pos = 0, enc = new TextEncoder(), d = data || new Date();
    var hora = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), dia = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    async function sai(u8) { pos += u8.length; if (pos > 0xfffffff0) throw new Error('Capítulo grande demais para um ZIP (mais de 4 GB).'); await escrever(u8); }
    return {
      arquivo: async function (nome, u8) {
        var n = enc.encode(nome), crc = crc32(u8), off = pos;
        var cab = registro(30, [[0, 4, 0x04034b50], [4, 2, 20], [6, 2, 0x0800], [10, 2, hora], [12, 2, dia], [14, 4, crc], [18, 4, u8.length], [22, 4, u8.length], [26, 2, n.length]]);
        await sai(cab); await sai(n); await sai(u8);
        itens.push({ n: n, crc: crc, tam: u8.length, off: off });
      },
      fim: async function () {
        var ini = pos;
        for (var i = 0; i < itens.length; i++) {
          var e = itens[i];
          await sai(registro(46, [[0, 4, 0x02014b50], [4, 2, 20], [6, 2, 20], [8, 2, 0x0800], [12, 2, hora], [14, 2, dia], [16, 4, e.crc], [20, 4, e.tam], [24, 4, e.tam], [28, 2, e.n.length], [42, 4, e.off]]));
          await sai(e.n);
        }
        await sai(registro(22, [[0, 4, 0x06054b50], [8, 2, itens.length], [10, 2, itens.length], [12, 4, pos - ini], [16, 4, ini]]));
      },
    };
  }
  /* Mantém o nome original; só numera na frente se a ordem alfabética dos nomes não for a ordem das páginas (ou houver repetidos). */
  function nomes(arqs) {
    var base = arqs.map(function (a) { return String(a).split('/').pop(); });
    var ordenados = base.slice().sort(), ok = base.every(function (n, i) { return ordenados[i] === n && ordenados[i + 1] !== n; });
    var casas = Math.max(3, String(base.length).length);
    return ok ? base : base.map(function (n, i) { return String(i + 1).padStart(casas, '0') + '_' + n; });
  }
  function base64(u8) { var s = ''; for (var i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }

  /* abre o arquivo de saída e entrega escrever() a quem gera o conteúdo; erro no meio apaga o incompleto */
  async function gravar(SZ, opc, gerar) {
    if (!SZ) {
      var pedacos = [];
      await gerar(async function (u8) { pedacos.push(u8.slice()); });
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(pedacos)); a.download = opc.nome; document.body.append(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 60000);
      return { nome: opc.nome, pasta: 'Downloads' };
    }
    var g;
    try { g = await SZ.gravarInicio(opc); }
    catch (e) { throw (e && e.code === 'UNIMPLEMENTED') || /not implemented/i.test((e && e.message) || '') ? new Error('Este APK é antigo: instale o novo para salvar o arquivo.') : e; }
    var buf = new Uint8Array(PARTE), n = 0;
    async function descarregar() { if (n) { await SZ.gravarParte({ id: g.id, dados: base64(buf.subarray(0, n)) }); n = 0; } }
    try {
      await gerar(async function (u8) {
        for (var i = 0; i < u8.length;) { var q = Math.min(PARTE - n, u8.length - i); buf.set(u8.subarray(i, i + q), n); n += q; i += q; if (n === PARTE) await descarregar(); }
      });
      await descarregar();
      return await SZ.gravarFim({ id: g.id });
    } catch (e) {
      try { await SZ.gravarCancelar({ id: g.id }); } catch (_) {}
      throw e;
    }
  }

  var api = { crc32: crc32, zip: zip, nomes: nomes, gravar: gravar };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else raiz.Exportar = api;
})(typeof window !== 'undefined' ? window : globalThis);
