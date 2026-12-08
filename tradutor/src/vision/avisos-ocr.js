// Avisos que o OCR dá sobre o capítulo: idioma original que não combina com o texto lido, e muitas regiões que não viraram texto.
// Função pura (recebe as falas lidas), para o log, o leitor e o rastro mostrarem a mesma coisa.
import { IDIOMAS, adivinhar, fracaoNaEscrita } from '../idioma.js';

export const MIN_REGIOES = 6;       // com menos regiões que isto o percentual não diz nada
export const LIMITE_NAO_LIDAS = 0.4; // 40% ou mais das regiões sem texto reconhecido já é "elevado"
const nome = (l) => IDIOMAS[l]?.nome ?? l;

// out: falas do ocr.json ({ status, text, bruto, motivoVazio }). Devolve [{ tipo, texto, idiomaSugerido? }].
export function avisosDoOcr({ out, lang }) {
  const avisos = [];
  const lidas = out.filter((o) => o.status !== 'vazio' && o.text);
  const vazias = out.filter((o) => o.status === 'vazio');
  // o que o OCR realmente leu: as falas aceitas e, nas recusadas, o texto bruto (é nele que o inglês lendo espanhol aparece)
  const palpite = adivinhar([...lidas.map((o) => o.text), ...vazias.map((o) => o.bruto).filter(Boolean)].join(' '));
  const mudar = 'Defina o idioma original da obra (Mais ações da obra) e processe de novo.';
  if (lang === 'en' && palpite && palpite !== 'en') avisos.push({ tipo: 'idioma', idiomaSugerido: palpite, texto: `O texto lido parece ser ${nome(palpite)}, mas o idioma original da obra está como inglês. ${mudar}` });
  else if (lang === 'es' && palpite === 'en') avisos.push({ tipo: 'idioma', idiomaSugerido: 'en', texto: `O texto lido parece ser inglês, mas o idioma original da obra está como espanhol. ${mudar}` });
  else if (lang !== 'en' && lang !== 'es') {
    const fora = lidas.filter((o) => fracaoNaEscrita(o.text, lang) < 0.5).length;
    if (lidas.length && fora > lidas.length / 2) avisos.push({ tipo: 'idioma', idiomaSugerido: palpite ?? undefined, texto: `O texto lido parece ser ${palpite ? nome(palpite) : 'de outro idioma'}, não ${nome(lang)}. ${mudar}` });
  }
  if (out.length >= MIN_REGIOES && vazias.length >= LIMITE_NAO_LIDAS * out.length) {
    const motivos = Object.entries(vazias.reduce((m, o) => ({ ...m, [o.motivoVazio ?? 'sem-motivo']: (m[o.motivoVazio ?? 'sem-motivo'] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}: ${v}`);
    const pct = Math.round((100 * vazias.length) / out.length);
    avisos.push({ tipo: 'nao-reconhecidos', texto: `${vazias.length} de ${out.length} regiões (${pct}%) não foram reconhecidas como texto (${motivos.join('; ')}). Pode ser o idioma original errado, texto muito estilizado ou arte tomada por texto.${vazias.length >= 0.8 * out.length && lang === 'en' ? ' Se a obra for em japonês, coreano ou espanhol, defina o idioma original dela.' : ''} O rastro (rastro.json) mostra o que foi lido em cada região.` });
  }
  return avisos;
}
