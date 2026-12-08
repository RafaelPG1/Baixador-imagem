import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// O sharp só aceita estes nomes em resize({ kernel }). 'area' (nome do OpenCV) derrubava a detecção de toda página maior que ~3,5 MP:
// "Expected valid kernel name for kernel but received area of type string".
const VALIDOS = new Set(['nearest', 'linear', 'cubic', 'mitchell', 'lanczos2', 'lanczos3', 'mks2013', 'mks2021']);
const arquivos = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? arquivos(p) : p.endsWith('.js') ? [p] : []; });

test('todo kernel passado ao sharp.resize é um nome que o sharp aceita', () => {
  const achados = [];
  // fileURLToPath: no Windows `.pathname` dava "/C:/..." e o caminho virava C:\\C:\\...
  for (const f of arquivos(fileURLToPath(new URL('../src', import.meta.url)))) {
    for (const m of readFileSync(f, 'utf8').matchAll(/kernel:\s*'([^']+)'/g)) achados.push([f, m[1]]);
  }
  assert.ok(achados.length >= 3);
  for (const [f, k] of achados) assert.ok(VALIDOS.has(k), `${f}: kernel inválido "${k}"`);
});