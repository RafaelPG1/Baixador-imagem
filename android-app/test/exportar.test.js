'use strict';
const test = require('node:test'), assert = require('node:assert'), zlib = require('node:zlib');
const E = require('../www/exportar.js');

test('crc32 igual ao do zlib', () => { const b = Buffer.from('página 1 \u00e7'); assert.equal(E.crc32(b), zlib.crc32(b)); });

test('nomes: mantém os originais; numera só se a ordem alfabética trocar as páginas ou houver repetidos', () => {
  assert.deepEqual(E.nomes(['img/001.jpg', 'img/002.jpg']), ['001.jpg', '002.jpg']);
  assert.deepEqual(E.nomes(['1.png', '2.png', '10.png']), ['001_1.png', '002_2.png', '003_10.png']);
  assert.deepEqual(E.nomes(['a/1.png', 'b/1.png']), ['001_1.png', '002_1.png']);
});

test('gravação: falha no meio cancela o arquivo e repassa o erro', async () => {
  const chamadas = [];
  const SZ = { gravarInicio: async () => ({ id: 'g1' }), gravarParte: async () => { throw new Error('sem espaço'); },
    gravarFim: async () => chamadas.push('fim'), gravarCancelar: async () => chamadas.push('cancelar') };
  await assert.rejects(E.gravar(SZ, { nome: 'a.zip' }, (escrever) => escrever(new Uint8Array(900000))), /sem espaço/);
  assert.deepEqual(chamadas, ['cancelar']);
});

test('gravação: APK sem o método avisa que é antigo', async () => {
  const SZ = { gravarInicio: async () => { throw Object.assign(new Error('"SalvarZip.gravarInicio()" is not implemented on android'), { code: 'UNIMPLEMENTED' }); } };
  await assert.rejects(E.gravar(SZ, {}, async () => {}), /APK é antigo/);
});
