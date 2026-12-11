// Etapa 2: o portão de limpeza não aceita leitura corrompida ou truncada. As frases abaixo são leituras REAIS do capítulo de 46 páginas:
// as sujas são as que o sistema ANTIGO apagava e reescrevia; as corretas são as que continuam sendo limpas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analisarLeitura, MOTIVOS_DE_LEITURA } from '../src/vision/leitura-suspeita.js';
import { textoAutorizado, autorizarLimpeza } from '../src/vision/autorizacao.js';

const codigos = (t, o) => analisarLeitura(t, o).map((s) => s.codigo);

test('leituras sujas reais do capítulo são recusadas, cada uma pelo motivo certo', () => {
  assert.deepEqual(codigos('I\'LL SPREAD IT OUT "AS MUCH AS POSSIBLE TO ATTACK HIM! al', { costurada: true }), ['leitura-suja', 'leitura-suja']); // aspas sem par + "al"
  assert.deepEqual(codigos('IT I THAT\'S THE "DO? THROWING STUFF?!', { costurada: true }), ['leitura-suja']);
  assert.ok(codigos('oucHr YOU BLASTED BRAT!! HOW You SHE/ COWARD?!', { costurada: true }).includes('leitura-suja')); // "/" solto, oucHr, You
  assert.ok(codigos("ICAUSE T'M GONNA TAKE MY SWEET TIME PIT NIL VT LA SHREDS!", { costurada: true }).includes('texto-sem-sentido'));
  assert.ok(codigos('I TRY ME!! NN', { costurada: true }).includes('emenda-incerta'));
});

test('palavras cortadas: letra solta e começo de palavra na borda do texto', () => {
  assert.ok(codigos('HOW D YOU SNEAK IN A KNIFE').includes('palavra-incompleta'), 'letra solta D');
  assert.ok(codigos('HOW DARE YOU SNE').includes('palavra-incompleta'), '"SNE" é o começo cortado de "sneak"');
  assert.deepEqual(codigos('HOW DARE YOU SNEAK IN A KNIFE LIKE A'), []);
  assert.deepEqual(codigos('I A'), [], 'A e I sozinhas são palavras');
});

test('leituras corretas reais do capítulo não geram sinal (nada de falso alarme)', () => {
  for (const t of ["LOOKS LIKE YOU'VE GOT NOWHERE TO RUN NOW.", 'CONSIDER THIS A SPECIAL OCCASION,', "ALL YOU'VE GOT ARE YOUR FISTS!!", "SINCE MY MANA'S RUNNING LOW,",
    'OUCH!! YOU BLASTED BRAT!!', 'COWARD?!', 'HA...!', 'ACK!!', 'UGH...!', 'A KNIFE?!']) assert.deepEqual(codigos(t), [], t);
  for (const t of ["I'LL SPREAD IT OUT AS MUCH AS POSSIBLE TO ATTACK HIM!", "THAT'S THE BEST YOU CAN DO? THROWING STUFF?!", 'TRY ME!!', 'HOW DARE YOU SNEAK IN A KNIFE LIKE A'])
    assert.deepEqual(codigos(t, { costurada: true }), [], t);
});

test('fala costurada: contração impossível (T\'M no lugar de I\'M) e palavra rara não passam; fora da emenda o rigor não é o mesmo', () => {
  const t = "‘CAUSE T'M GONNA TAKE MY SWEET TIME TEARING YOU TO SHREDS!";
  assert.deepEqual(codigos(t, { costurada: true }), ['emenda-incerta']);
  assert.deepEqual(codigos(t, { costurada: false }), [], 'a mesma frase, sem emenda, só é analisada pelas regras gerais');
  assert.ok(codigos("SINCE MY MANA'S RUNNING LOW,", { costurada: true }).includes('emenda-incerta'), 'MANA\'S é raro: numa emenda a leitura não se sustenta no léxico');
});

test('textoAutorizado: leitura suja é recusada mesmo com status ok; motivo e detalhe vêm junto; a fala editada à mão passa; outro idioma não é afetado', () => {
  const r = textoAutorizado({ text: 'OUCH!! YOU SHE/ COWARD', status: 'ok', confidence: 96 });
  assert.equal(r.ok, false);
  assert.equal(r.motivo, 'leitura-suja');
  assert.match(r.detalhe, /\//);
  assert.ok(MOTIVOS_DE_LEITURA.has(r.motivo));
  assert.equal(textoAutorizado({ text: 'OUCH!! YOU SHE/ COWARD', status: 'revisar', confidence: 70 }, { editada: true }).ok, true, 'a pessoa decidiu');
  assert.equal(textoAutorizado({ text: '¡NO TE VAS A ESCAPAR!', status: 'ok', confidence: 90 }, { lang: 'es' }).ok, true);
  assert.equal(textoAutorizado({ text: 'TRY ME!!', status: 'ok', confidence: 76, joinedWith: { page: 11 } }).ok, true);
});

test('textoAutorizado: fala costurada exige confiança 60; sem emenda vale o piso comum (50)', () => {
  const r = textoAutorizado({ text: 'TRY ME!!', status: 'ok', confidence: 55, joinedWith: { page: 11 } });
  assert.equal(r.ok, false);
  assert.equal(r.motivo, 'emenda-incerta');
  assert.equal(textoAutorizado({ text: 'TRY ME!!', status: 'ok', confidence: 55 }).ok, true);
});

test('as regras antigas mantêm os motivos: lixo de baixa confiança continua "texto-ilegivel", confiança baixa continua "confianca-baixa"', () => {
  assert.equal(textoAutorizado({ text: 'DOO HZ SEs CAL Sores Ba TA A A pe Ze Leaves en: VC', status: 'revisar', confidence: 26 }).motivo, 'texto-ilegivel');
  assert.equal(textoAutorizado({ text: 'I CANT BELIEVE YOU DID THAT', status: 'revisar', confidence: 40 }).motivo, 'confianca-baixa');
});

test('autorizarLimpeza repassa o detalhe da recusa', () => {
  const balao = { id: 1, polygon: [[0, 0], [100, 0], [100, 100], [0, 100]] };
  const r = autorizarLimpeza({ unidade: { kind: 'balloon', balloonId: 1, text: 'HOW D YOU SNE', status: 'ok', confidence: 95 }, balao, modo: 'ocr-apenas' });
  assert.equal(r.ok, false);
  assert.equal(r.motivo, 'palavra-incompleta');
  assert.ok(r.detalhe);
});
