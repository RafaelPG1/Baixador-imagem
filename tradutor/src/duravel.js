import { open, rename } from 'node:fs/promises';

// Grava num temporário, força para o disco e só então troca: ou fica o arquivo antigo inteiro, ou o novo (queda de energia não deixa meio arquivo).
export async function writeFileDurable(file, data) {
  const tmp = `${file}.tmp`;
  const fh = await open(tmp, 'w');
  try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }
  await rename(tmp, file);
}
