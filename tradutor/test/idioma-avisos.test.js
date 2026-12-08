// Idioma original e avisos do OCR: apelidos/região, palpite inglês×espanhol, aviso de idioma que não combina e de muitas regiões não lidas.
process.env.BALOES_MODELO = 'nenhum';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { adivinhar, normalizar, palpiteLatino, reconhecer, valido } from '../src/idioma.js';
import { avisosDoOcr } from '../src/vision/avisos-ocr.js';
import { run } from '../src/vision/run.js';
import { ocrChapter } from '../src/vision/ocr.js';

test('idioma informado: código com região e nome comum valem; desconhecido cai no inglês mas é reconhecido como "informado e desconhecido"', () => {
  for (const v of ['es', 'ES', 'es-MX', 'es_419', 'Spanish', 'espanhol', 'Español', 'castellano', 'spa']) assert.equal(normalizar(v), 'es', v);
  for (const v of ['ja-JP', 'Japanese', 'japonês', 'jpn']) assert.equal(normalizar(v), 'ja', v);
  for (const v of ['ko-KR', 'coreano', 'Korean']) assert.equal(normalizar(v), 'ko', v);
  for (const v of ['en-US', 'English', 'inglês']) assert.equal(normalizar(v), 'en', v);
  assert.equal(valido('fr'), false); assert.equal(valido('zh-CN'), false); assert.equal(valido(''), false);
  assert.deepEqual(reconhecer('fr'), { idioma: 'en', informado: true, conhecido: false });
  assert.deepEqual(reconhecer(undefined), { idioma: 'en', informado: false, conhecido: false });
  assert.deepEqual(reconhecer('es-AR'), { idioma: 'es', informado: true, conhecido: true });
});

test('palpite inglês × espanhol: decide só com folga; palavras comuns às duas línguas não contam', () => {
  assert.equal(adivinhar('¿DÓNDE ESTÁ MI HERMANO?'), 'es');
  assert.equal(adivinhar('NO TE PREOCUPES, YA ESTOY AQUÍ PARA TODO LO QUE NECESITES'), 'es');
  assert.equal(adivinhar("I CAN'T BELIEVE YOU DID THAT"), 'en');
  assert.equal(adivinhar('HELLO'), 'en');
  assert.equal(palpiteLatino('NO ME'), null, '"no" e "me" existem nas duas línguas');
  assert.equal(palpiteLatino('THE MAN IS HERE'), null, 'pouca evidência: nem tenta');
  assert.equal(palpiteLatino('YA ESTA'), null);
  assert.equal(adivinhar('안녕하세요'), 'ko'); assert.equal(adivinhar('こんにちは'), 'ja'); assert.equal(adivinhar('123'), null);
});

const fala = (status, text, extra = {}) => ({ status, text, ...extra });
const ingles = (n) => Array.from({ length: n }, (_, i) => fala('ok', `I CAN'T BELIEVE YOU DID THAT ${i}`));

test('avisosDoOcr: capítulo normal em inglês não tem aviso', () => {
  assert.deepEqual(avisosDoOcr({ out: ingles(10), lang: 'en' }), []);
  assert.deepEqual(avisosDoOcr({ out: [...ingles(8), fala('vazio', '', { motivoVazio: 'sem-palavra-valida' }), fala('vazio', '', { motivoVazio: 'nada-lido' })], lang: 'en' }), [], '20% sem leitura é normal');
});

test('avisosDoOcr: obra em espanhol marcada como inglês → sugere espanhol (pelo texto lido E pelo texto bruto das regiões recusadas) e conta as não lidas', () => {
  const es = ['¿DÓNDE ESTÁ MI HERMANO?', 'NO SE PREOCUPE, YA ESTOY AQUÍ', 'VAMOS, TODO ESTÁ BIEN PERO NO PODEMOS ESPERAR MÁS', 'GRACIAS POR TODO, SEÑOR', 'POR QUÉ LO HICISTE?', 'NO LO SÉ, PERO ESTOY MUY CANSADO'];
  const out = es.map((t, i) => (i < 2 ? fala('revisar', t.replace(/[^A-Z ]/g, '')) : fala('vazio', '', { bruto: t.replace(/[^A-Z ,?]/g, ''), motivoVazio: 'sem-palavra-valida' })));
  const a = avisosDoOcr({ out, lang: 'en' });
  assert.deepEqual(a.map((x) => x.tipo), ['idioma', 'nao-reconhecidos']);
  assert.equal(a[0].idiomaSugerido, 'es'); assert.match(a[0].texto, /espanhol.*inglês/);
  assert.match(a[1].texto, /4 de 6 regiões \(67%\).*sem-palavra-valida: 4/);
});

test('avisosDoOcr: texto em inglês numa obra marcada como espanhol → sugere inglês; sem muitas regiões o percentual não vale', () => {
  const a = avisosDoOcr({ out: ingles(5), lang: 'es' });
  assert.deepEqual(a.map((x) => [x.tipo, x.idiomaSugerido]), [['idioma', 'en']]);
  const poucas = avisosDoOcr({ out: [fala('vazio', ''), fala('vazio', ''), fala('ok', 'HELLO THERE')], lang: 'en' });
  assert.deepEqual(poucas, [], 'menos de 6 regiões: sem aviso de percentual');
});

test('avisosDoOcr: 80% sem leitura em inglês lembra de japonês/coreano/espanhol; japonês com texto latino continua avisando', () => {
  const out = Array.from({ length: 10 }, (_, i) => (i < 8 ? fala('vazio', '', { motivoVazio: 'nada-lido' }) : fala('ok', 'HELLO')));
  assert.match(avisosDoOcr({ out, lang: 'en' }).at(-1).texto, /japonês, coreano ou espanhol/);
  const ja = avisosDoOcr({ out: ingles(4), lang: 'ja' });
  assert.equal(ja[0].tipo, 'idioma'); assert.match(ja[0].texto, /não japonês/);
});

// ---- Ponta a ponta com o OCR real, em páginas sintéticas de espanhol ---------------------------------------------------------------------
async function paginaEspanhol() {
  // balões redondos com 2 linhas de texto (balões muito achatados com linha longa são descartados pela Etapa 3: ver `descartes` no results.json)
  const frases = [['¿DÓNDE ESTÁ', 'MI HERMANO?'], ['NO SE PREOCUPE,', 'YA ESTOY AQUÍ'], ['POR QUÉ LO HICISTE,', 'SEÑOR?']];
  const b = (cy, ls) => `<ellipse cx="400" cy="${cy}" rx="220" ry="115" fill="#fff" stroke="#111" stroke-width="5"/>` + ls.map((t, i) => `<text x="400" y="${cy - 8 + i * 34}" font-family="DejaVu Sans, Arial" font-weight="bold" font-size="26" text-anchor="middle" fill="#111">${t}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800"><rect width="800" height="800" fill="#9aa7bd"/>${frases.map((t, i) => b(130 + i * 250, t)).join('')}</svg>`;
  const dir = await mkdtemp(path.join(tmpdir(), 'es-')), img = path.join(dir, 'img');
  await import('node:fs/promises').then((f) => f.mkdir(img, { recursive: true }));
  await sharp(Buffer.from(svg)).png().toFile(path.join(img, '001.png'));
  await run(img, path.join(dir, 'etapa3'));
  return dir;
}

test('ponta a ponta: espanhol lido como inglês gera aviso e sugestão; lido como espanhol lê as falas e não avisa', async () => {
  const dir = await paginaEspanhol();
  const res = path.join(dir, 'etapa3', 'results.json');
  const comoIngles = await ocrChapter(res, path.join(dir, 'ing'), { lang: 'en', log() {} });
  const comoEspanhol = await ocrChapter(res, path.join(dir, 'esp'), { lang: 'es', log() {} });
  const unid = comoEspanhol.pages[0].units;
  assert.equal(unid.length, 3);
  assert.ok(unid.every((u) => u.status !== 'vazio'), `falas lidas como espanhol: ${JSON.stringify(unid.map((u) => [u.status, u.text]))}`);
  assert.ok(unid.some((u) => /[ÁÉÍÓÚ¿]/.test(u.text)), 'os acentos do espanhol chegam ao texto');
  assert.equal(comoEspanhol.avisos, undefined, 'idioma certo: sem aviso');
  assert.equal(comoIngles.idiomaSugerido, 'es', JSON.stringify(comoIngles.pages[0].units.map((u) => [u.status, u.text, u.bruto])));
  assert.match(comoIngles.avisos[0], /espanhol/);
});
