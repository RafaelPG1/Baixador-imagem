const test = require('node:test'), assert = require('node:assert');
const C = require('../www/comandos.js');

test('id: formato aceito pelo notebook e sem repetir', () => {
  const a = new Set(); for (let i = 0; i < 500; i++) a.add(C.novoId());
  assert.equal(a.size, 500); a.forEach((x) => assert.match(x, /^[A-Za-z0-9_-]{8,64}$/));
});
test('rótulos', () => {
  assert.equal(C.rotulo({ tipo: 'buscar_novos', params: {} }), 'Buscar capítulos novos (todas as obras)');
  assert.equal(C.rotulo({ tipo: 'traduzir', params: { rels: ['A/1', 'A/2'] } }), 'Traduzir 2 capítulos de “A”');
  assert.equal(C.rotulo({ tipo: 'traduzir', params: { obra: 'A' } }), 'Traduzir os pendentes de “A”');
  assert.equal(C.rotulo({ tipo: 'adicionar_obra', params: { obra: 'N' } }), 'Adicionar a obra “N”');
});
test('paraEnviar: só o que o notebook não conhece; privado espera a área abrir; erro não reenvia', () => {
  const l = [C.criar('buscar_novos', {}, false, 1, 'aaaaaaaa1'), C.criar('traduzir', { obra: 'S' }, true, 2, 'aaaaaaaa2'), { ...C.criar('buscar_novos', { obra: 'x' }, false, 3, 'aaaaaaaa3'), erro: 'x' }, C.criar('buscar_novos', { obra: 'y' }, false, 4, 'aaaaaaaa4')];
  const remoto = [{ id: 'aaaaaaaa4', estado: 'pendente' }];
  assert.deepEqual(C.paraEnviar(l, remoto, false).map((c) => c.id), ['aaaaaaaa1']);
  assert.deepEqual(C.paraEnviar(l, remoto, true).map((c) => c.id), ['aaaaaaaa1', 'aaaaaaaa2']);
});
test('podar: some o que o notebook já terminou, fica o resto', () => {
  const l = [C.criar('buscar_novos', {}, false, 1, 'aaaaaaaa1'), C.criar('buscar_novos', {}, false, 2, 'aaaaaaaa2'), C.criar('buscar_novos', {}, false, 3, 'aaaaaaaa3')];
  const r = [{ id: 'aaaaaaaa1', estado: 'concluido' }, { id: 'aaaaaaaa2', estado: 'executando' }];
  assert.deepEqual(C.podar(l, r).map((c) => c.id), ['aaaaaaaa2', 'aaaaaaaa3']);
});
test('enviado nunca volta a ser enviado, mesmo que o notebook já tenha esquecido o registro', () => {
  const c = { ...C.criar('buscar_novos', {}, false, 1, 'aaaaaaaa1'), enviado: true };
  assert.deepEqual(C.paraEnviar([c], [], true), []);
  assert.deepEqual(C.podar([c], []), []);
  assert.deepEqual(C.podar([c], [{ id: 'aaaaaaaa1', estado: 'executando' }]).length, 1);
});
test('visão: mistura, mais recente primeiro, privado local escondido com a área fechada', () => {
  const l = [C.criar('buscar_novos', {}, false, 100, 'aaaaaaaa1'), C.criar('traduzir', { obra: 'S' }, true, 200, 'aaaaaaaa2')];
  const r = [{ id: 'aaaaaaaa9', tipo: 'traduzir', params: { obra: 'P' }, estado: 'executando', criado: 150, mensagem: '', progresso: { obra: 'P', capitulo: 'Cap 3', progresso: 0.5 } }];
  const v = C.visao(l, r, false);
  assert.deepEqual(v.map((x) => x.id), ['aaaaaaaa9', 'aaaaaaaa1']);
  assert.equal(v[1].estado, 'local'); assert.equal(v[0].ativo, true);
  assert.equal(C.visao(l, r, true).length, 3);
});
test('ocupação em texto', () => {
  assert.equal(C.ocupacaoTexto({ livre: true, tarefas: [] }), 'Notebook livre.');
  assert.equal(C.ocupacaoTexto({ livre: false, tarefas: [{ tipo: 'traduzir', obra: 'Obra A', capitulo: 'Cap 3' }] }), 'Notebook ocupado: Traduzindo · Obra A · Cap 3.');
});
