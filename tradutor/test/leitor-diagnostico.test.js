// Etapa 5: o diagnóstico do leitor (web/leitor/verificacao.js) separa as cinco etapas e mostra o motivo REAL. O módulo é puro (sem DOM) e é carregado aqui.
// Os textos de limpeza/exibição vêm prontos do processamento (render.json → leitor.json); estas fixtures têm a forma real do capítulo de 46 páginas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const Diag = createRequire(import.meta.url)('../../web/leitor/verificacao.js');
const por = (f) => Object.fromEntries(Diag.etapas(f).map((e) => [e.chave, e]));

// p009-b1 do capítulo real: balão costurado, OCR com T'M, limpeza recusada, tradução desenhada por cima
const p009 = {
  id: 'p009-b1', estado: 'revisar', status: 'ok', tradModo: 'lote', glossario: [], modo: 'texto', motivo: 'duvida', sobreposto: true, balaoId: 1,
  ocr: { status: 'revisar', motor: 'tesseract', confianca: 73, editado: false },
  deteccao: { tipo: 'balloon', origem: 'etapa3', balaoId: 1, modelo: true, separada: false },
  limpeza: { feita: false, categoria: 'emenda', motivo: 'emenda-incerta', detalhe: 'contração impossível "T\'M" numa fala costurada', mensagem: 'Original mantido: a fala atravessa a emenda entre duas imagens e a leitura não é segura o bastante. Visto: contração impossível "T\'M" numa fala costurada.' },
  exibicao: { visivel: true, forma: 'sobreposta', motivo: '', mensagem: 'A tradução foi desenhada por cima do original (a imagem não foi alterada).' },
};

test('cinco etapas separadas: detecção, OCR, tradução, limpeza e exibição, nessa ordem', () => {
  assert.deepEqual(Diag.etapas(p009).map((e) => e.chave), ['deteccao', 'ocr', 'traducao', 'limpeza', 'exibicao']);
  const e = por(p009);
  assert.match(e.deteccao.texto, /balão · detecção clássica · balão 1 · balão confirmado pelo modelo/);
  assert.equal(e.ocr.texto, 'tesseract 73% (revisar)');
  assert.equal(e.traducao.texto, 'ok · em lote');
});

test('a limpeza recusada mostra o motivo real e NÃO esconde a exibição: tradução por cima do original', () => {
  const e = por(p009);
  assert.equal(e.limpeza.falha, true);
  assert.match(e.limpeza.texto, /Original mantido: a fala atravessa a emenda.*T'M/);
  assert.doesNotMatch(e.limpeza.texto, /apagaria demais/);
  assert.equal(e.exibicao.falha, false, 'a tradução aparece');
  assert.match(e.exibicao.texto, /por cima do original/);
});

test('efeito sonoro: a detecção e a tradução estão boas, a limpeza não se aplica e a exibição diz por que não aparece', () => {
  const f = { id: 'p020-t1', estado: 'ok', status: 'ok', tradModo: 'lote', glossario: [], modo: 'tooltip', motivo: 'fora-de-balao', balaoId: null,
    ocr: { status: 'revisar', motor: 'tesseract', confianca: 57, editado: false }, deteccao: { tipo: 'model_text', origem: 'etapa3', balaoId: null, modelo: true, separada: false },
    limpeza: { feita: false, categoria: 'fora-de-balao', mensagem: 'Original mantido: não há balão detectado para esta fala (texto achado pelo modelo ou fora de balão).' },
    exibicao: { visivel: false, forma: 'nenhuma', motivo: 'efeito-sonoro', mensagem: 'A tradução não aparece na imagem: é um efeito sonoro, não uma fala (fica só no tooltip).' } };
  const e = por(f);
  assert.match(e.deteccao.texto, /texto achado só pelo modelo \(sem balão clássico\)/);
  assert.doesNotMatch(e.deteccao.texto, /detecção clássica/, 'texto do modelo não é "detecção clássica"');
  assert.equal(e.traducao.falha, false);
  assert.equal(e.exibicao.falha, true);
  assert.match(e.exibicao.texto, /efeito sonoro/);
});

test('fala limpa e reescrita: nenhuma etapa em falha', () => {
  const f = { id: 'p004-b1', estado: 'ok', status: 'ok', tradModo: 'lote', glossario: [], modo: 'balao', motivo: '', balaoId: 1, ocr: { status: 'ok', motor: 'tesseract', confianca: 96, editado: false },
    limpeza: { feita: true, mensagem: '' }, exibicao: { visivel: true, forma: 'limpa-e-reescrita', mensagem: 'O texto original foi apagado e a tradução escrita no lugar.' } };
  assert.ok(Diag.etapas(f).every((e) => !e.falha));
  assert.equal(por(f).limpeza.texto, 'original apagado');
});

test('capítulo processado antes da Etapa 5 (sem limpeza/exibicao): o texto é honesto sobre o que não foi gravado, e não diz "apagaria demais"', () => {
  const antigo = { id: 'p012-b1', estado: 'ok', status: 'ok', modo: 'tooltip', motivo: 'duvida', balaoId: 1, ocr: { status: 'revisar', motor: 'tesseract', confianca: 40, editado: false } };
  const e = por(antigo);
  assert.match(e.limpeza.texto, /Original mantido: a limpeza foi recusada por segurança \(o motivo específico não foi gravado neste capítulo: reprocesse para ver\)/);
  assert.doesNotMatch(e.limpeza.texto, /apagaria demais/);
  assert.equal(e.exibicao.falha, true);
  assert.match(e.exibicao.texto, /NÃO aparece na imagem.*Reprocesse/);
  const semBalao = por({ ...antigo, motivo: 'fora-de-balao', balaoId: null });
  assert.match(semBalao.limpeza.texto, /não há balão detectado/);
  assert.doesNotMatch(semBalao.limpeza.texto, /tradução só no tooltip/);
});

test('erro de tradução: a etapa de tradução falha e a exibição também, com os motivos separados', () => {
  const f = { id: 'p001-b1', estado: 'erro', status: 'erro', erro: 'o modelo repetiu a instrução', modo: 'tooltip', motivo: 'erro', balaoId: 1, ocr: { status: 'ok', motor: 'tesseract', confianca: 90, editado: false },
    limpeza: { feita: false, categoria: 'erro', mensagem: 'Sem tradução: não há o que escrever, e o original foi mantido.' }, exibicao: { visivel: false, forma: 'nenhuma', motivo: 'sem-traducao', mensagem: 'A tradução não aparece na imagem: a fala não tem tradução (erro na tradução).' } };
  const e = por(f);
  assert.equal(e.ocr.falha, false, 'o OCR leu bem');
  assert.equal(e.traducao.falha, true);
  assert.match(e.traducao.texto, /erro: o modelo repetiu a instrução/);
  assert.equal(e.exibicao.falha, true);
});

test('resumo da lista: mostra o que não está bem e como a tradução aparece', () => {
  assert.match(Diag.resumo(p009), /OCR 73% \(revisar\).*Limpeza: Original mantido.*Exibição: tradução por cima do original/s);
  assert.match(Diag.resumo({ ...p009, limpeza: { feita: true }, exibicao: { visivel: true, forma: 'limpa-e-reescrita', mensagem: 'x' }, modo: 'balao' }), /Exibição: na imagem/);
});
