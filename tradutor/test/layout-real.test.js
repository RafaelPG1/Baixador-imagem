// Páginas reais (balões da obra de teste): a tradução, mesmo bem mais longa que o original, fica dentro do miolo do balão.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
import { createRequire } from 'node:module';
import { cleanUnit } from '../src/vision/clean.js';
import { reciboParaTeste } from '../src/vision/autorizacao.js';

const L = createRequire(import.meta.url)('../../web/leitor/layout.js');
const medir = (t, s) => t.length * s * 0.6;   // largura média de Comic Neue Bold em caixa alta
const doc = JSON.parse(fs.readFileSync(new URL('./fixtures/emenda-real/paginas.json', import.meta.url), 'utf8'));
const CASOS = [[9, 1, 'PORQUE EU VOU LEVAR TODO O MEU TEMPO DO MUNDO PARA TE RASGAR EM PEDACINHOS BEM DEVAGAR E COM MUITO CUIDADO!'], [19, 1, 'ESSE É O MÁXIMO QUE VOCÊ CONSEGUE FAZER? FICAR JOGANDO COISAS EM MIM O TEMPO TODO, SÉRIO MESMO?!!'], [31, 1, 'AI!! SEU PIRRALHO DESGRAÇADO, COMO VOCÊ TEVE CORAGEM DE FAZER ISSO COMIGO?!!']];

for (const [n, idTexto, traducao] of CASOS) {
  test(`página real ${n}: tradução longa fica dentro do balão, sem crescer a caixa nem cortar palavra`, async () => {
    const p = doc.paginas.find((x) => x.number === n), t = p.texts.find((x) => x.id === idTexto), b = p.balloons.find((x) => x.id === t.balloonId);
    const { data, info } = await sharp(new URL(`./fixtures/emenda-real/${p.file}`, import.meta.url).pathname).flatten({ background: '#fff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const W = info.width, H = info.height;
    const u = cleanUnit({ rgb: new Uint8Array(data), W, H, polygon: b.polygon, bbox: t.bbox, patch: new Uint8Array(W * H * 4), autorizacao: reciboParaTeste() });
    assert.ok(!u.empty && u.perfil.length > 4);
    const r = L.fitPagina(medir, [{ texto: traducao, caixa: u.box, fonteMax: u.fontMax, perfil: u.perfil }], [W, H])[0];
    assert.equal(r.lines.join(' '), traducao, 'nenhuma palavra cortada ou perdida');
    assert.ok(r.size >= L.pisoDaFonte(u.fontMax, W) && r.size <= u.fontMax);
    assert.equal(r.caixa[2], u.box[2], 'a caixa não cresce');
    const lh = r.size * r.lineHeight, cx = u.box[0] + u.box[2] / 2, topo = r.caixa[1];
    r.lines.forEach((linha, i) => {                                  // cada linha dentro do miolo do balão na sua altura
      const y0 = topo + i * lh, y1 = y0 + lh, fx = u.perfil.filter((f) => f[0] >= y0 && f[0] <= y1);
      const w = medir(linha, r.size), livre = fx.length ? Math.min(...fx.map((f) => 2 * Math.min(cx - f[1], f[2] - cx))) : Infinity;
      assert.ok(r.overflow || w <= livre, `linha ${i} (${w.toFixed(0)}px) passa do balão (${livre.toFixed(0)}px)`);
    });
  });
}
