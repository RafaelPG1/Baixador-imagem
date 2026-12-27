// Etapa 5: o que cada decisão do processamento significa, em português claro, num só lugar. O render.json já sai com a mensagem pronta
// (`limpeza.mensagem`, `exibicao.mensagem`): o leitor e o Baixador só mostram, não precisam de dicionário próprio que possa ficar desatualizado.
//
// Cinco etapas separadas, porque um problema numa não é um problema em outra:
//   detecção  → achou o texto/balão?          OCR → leu direito?          tradução → traduziu?
//   limpeza   → apagou o original?            exibição → a tradução aparece na imagem?
// A limpeza ser recusada NUNCA impede a exibição: sem limpeza, a tradução é desenhada por cima do original.

export const ETAPAS = ['deteccao', 'ocr', 'traducao', 'limpeza', 'exibicao'];

// Motivo ESPECÍFICO da recusa de limpeza (o `motivo` do render): o que de fato aconteceu. `detalhe` (quando existe) acrescenta o que foi visto.
export const MOTIVOS = {
  'confianca-baixa': 'o OCR leu este texto com confiança baixa (abaixo do mínimo para apagar)',
  'texto-ilegivel': 'o texto que o OCR leu não parece palavras do idioma (leitura ilegível)',
  'leitura-suja': 'a leitura do OCR tem lixo (símbolo, caixa mista ou letra trocada)',
  'texto-sem-sentido': 'a leitura do OCR parece uma sequência de palavras curtas sem sentido',
  'palavra-incompleta': 'a leitura do OCR parece ter palavras cortadas',
  'emenda-incerta': 'a fala atravessa a emenda entre duas imagens e a leitura não é segura o bastante',
  'sem-texto': 'o OCR não leu texto nesta região',
  'sem-leitura': 'o OCR não leu texto nesta região',
  'balao-nao-validado': 'o balão não foi confirmado pelo detector de balões',
  'sem-confirmacao-do-detector-de-texto': 'o detector de texto não confirmou que o texto está dentro do balão',
  'recorte-invalido': 'o recorte do balão para apagar ficou inválido',
  'apagado-maior-que-o-texto': 'apagar a região levaria mais que o texto (podia borrar o desenho)',
  'apagado-maior-que-o-balao': 'apagar a região levaria mais que o interior do balão (podia borrar o desenho)',
  'condicao-nao-ideal': 'a leitura só passou com tolerância e o balão não é liso e inteiro o bastante para apagar com segurança',
  'encosta-no-contorno': 'o texto encosta no contorno do balão e não dá para apagar sem mutilar o traço',
  'fundo-nao-liso': 'o fundo atrás do texto não é de uma cor só (degradê, textura ou placa translúcida) e a limpeza deixaria listras',
  'sobrou-texto': 'a limpeza deixaria pedaços do texto original',
  'contorno-afetado': 'a limpeza apagaria parte do contorno ou do desenho',
  'emenda-visivel': 'o remendo ficaria visível sobre o fundo',
  'caixa-fora-do-balao': 'a caixa do texto não está inteira dentro do balão',
};

// Categoria (o `reason` do render): onde a decisão parou.
export const CATEGORIAS = {
  'fora-de-balao': 'não há balão detectado para esta fala (texto achado pelo modelo ou fora de balão)',
  'sem-balao': 'o balão desta fala não foi encontrado na página',
  emenda: 'balão cortado entre duas imagens e sem a outra metade confirmada',
  duvida: 'a limpeza foi recusada por segurança',
  'sem-tinta': 'não foi possível achar o texto do balão para apagar',
};

// Por que a limpeza não foi feita. Sempre diz o motivo REAL; nunca "apagaria demais" para um problema que é de leitura.
export function mensagemDaLimpeza({ categoria, motivo, detalhe } = {}) {
  // código específico conhecido > código específico desconhecido (aparece como está, nunca trocado por outra coisa) > categoria > nada registrado
  const base = (motivo && (MOTIVOS[motivo] ?? `motivo registrado: ${motivo}`)) || (categoria && CATEGORIAS[categoria]) || 'a limpeza não foi feita';
  const cat = motivo && categoria && categoria !== 'duvida' && CATEGORIAS[categoria] ? ` (${CATEGORIAS[categoria]})` : '';
  return `Original mantido: ${base}${cat}${detalhe ? `. Visto: ${detalhe}` : ''}.`.replace(/\.\.$/, '.');
}

// Como a fala aparece (ou não) na imagem.
export const mensagemDaExibicao = (forma, motivo) => ({
  'limpa-e-reescrita': 'O texto original foi apagado e a tradução escrita no lugar.',
  sobreposta: 'A tradução foi desenhada por cima do original (a imagem não foi alterada).',
  copiada: 'Sem letras no idioma de origem: a imagem foi mantida como está.',
  nenhuma: motivo ? `A tradução não aparece na imagem: ${motivo}.` : 'A tradução não aparece na imagem.',
})[forma] ?? '';

// Motivos pelos quais uma fala que não é diálogo ou não tem o que mostrar fica sem tradução na imagem.
export const SEM_EXIBICAO = {
  'sem-conteudo': 'a tradução está vazia ou igual ao texto lido (revise a leitura)',
  'leitura-ilegivel': 'o OCR não conseguiu ler este texto (confiança muito baixa)',
  anuncio: 'é aviso do site de scan, não fala',
  'sem-traducao': 'a fala não tem tradução (erro na tradução)',
  'efeito-sonoro': 'é um efeito sonoro, não uma fala (fica só no tooltip)',
  'texto-da-arte': 'é texto sobre a arte (letreiro ou efeito), não diálogo (fica só no tooltip)',
  'regiao-invalida': 'não há localização suficiente para escrever a tradução',
};
