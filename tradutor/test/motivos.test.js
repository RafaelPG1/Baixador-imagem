// Etapa 5: as mensagens de limpeza e exibição dizem o motivo REAL. Antes, "duvida" aparecia no leitor como "limpeza recusada por dúvida (apagaria demais)"
// mesmo quando a causa era a confiança do OCR, e as falas sem limpeza eram descritas como "tradução só no tooltip".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATEGORIAS, ETAPAS, MOTIVOS, SEM_EXIBICAO, mensagemDaExibicao, mensagemDaLimpeza } from '../src/vision/motivos.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'vision');

test('confianca-baixa: a mensagem fala da confiança do OCR, não de "apagaria demais"', () => {
  const m = mensagemDaLimpeza({ categoria: 'duvida', motivo: 'confianca-baixa' });
  assert.match(m, /confiança baixa/);
  assert.doesNotMatch(m, /apagaria demais/);
  assert.match(m, /^Original mantido:/);
});

test('o detalhe do que foi visto acompanha a mensagem; categoria específica entra entre parênteses', () => {
  assert.equal(mensagemDaLimpeza({ categoria: 'duvida', motivo: 'leitura-suja', detalhe: 'símbolo "/"' }), 'Original mantido: a leitura do OCR tem lixo (símbolo, caixa mista ou letra trocada). Visto: símbolo "/".');
  assert.match(mensagemDaLimpeza({ categoria: 'emenda', motivo: 'emenda-incerta', detalhe: 'palavra desconhecida "T\'M"' }), /emenda entre duas imagens.*\(balão cortado entre duas imagens/s);
  assert.match(mensagemDaLimpeza({ categoria: 'fora-de-balao' }), /não há balão detectado/);
  assert.match(mensagemDaLimpeza({ categoria: 'duvida', motivo: 'codigo-novo-sem-texto' }), /motivo registrado: codigo-novo-sem-texto/, 'código desconhecido aparece como está, nunca como outra coisa');
  assert.match(mensagemDaLimpeza({}), /a limpeza não foi feita/);
});

test('toda recusa que o código emite tem mensagem própria (nenhum código novo fica sem texto)', async () => {
  const codigos = new Set();
  for (const arquivo of ['autorizacao.js', 'leitura-suspeita.js', 'clean.js']) {
    const fonte = await readFile(path.join(SRC, arquivo), 'utf8');
    for (const m of fonte.matchAll(/(?:recusa\(|motivo:\s*|recusar\([^,]+,\s*)'([a-z][a-z0-9-]+)'/g)) codigos.add(m[1]);
    for (const m of fonte.matchAll(/add\('([a-z-]+)',/g)) codigos.add(m[1]); // sinais de leitura-suspeita.js
  }
  for (const c of ['leitura-suja', 'texto-sem-sentido', 'palavra-incompleta', 'emenda-incerta', 'confianca-baixa', 'texto-ilegivel', 'caixa-fora-do-balao', 'apagado-maior-que-o-texto', 'apagado-maior-que-o-balao', 'encosta-no-contorno']) codigos.add(c);
  const semTexto = [...codigos].filter((c) => !MOTIVOS[c] && !CATEGORIAS[c] && !SEM_EXIBICAO[c] && !['duvida', 'erro', 'fora-de-balao', 'sem-balao', 'emenda', 'sem-tinta'].includes(c));
  assert.deepEqual(semTexto, [], `códigos de recusa sem mensagem em motivos.js: ${semTexto.join(', ')}`);
});

test('mensagemDaExibicao: cada forma de aparecer (ou não) na imagem tem texto, e "nenhuma" diz por quê', () => {
  assert.match(mensagemDaExibicao('sobreposta'), /por cima do original.*não foi alterada/);
  assert.match(mensagemDaExibicao('limpa-e-reescrita'), /apagado/);
  assert.match(mensagemDaExibicao('copiada'), /Sem letras/);
  assert.equal(mensagemDaExibicao('nenhuma', SEM_EXIBICAO['efeito-sonoro']), 'A tradução não aparece na imagem: é um efeito sonoro, não uma fala (fica só no tooltip).');
  assert.deepEqual(ETAPAS, ['deteccao', 'ocr', 'traducao', 'limpeza', 'exibicao']);
});
