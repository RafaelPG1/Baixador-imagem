# Tradutor (sistema do projeto Tradução, usado pelo Baixador)

Núcleo de tradução do Baixador de Imagens, em Node.js 22.9+. Traduz **inglês para português (pt-BR)** páginas de mangá/manhwa:
acha os balões, lê o texto de cada um, traduz, apaga o texto original e entrega os dados para o leitor escrever a tradução por cima.
O Python do Baixador só chama este código (`src/processar-capitulo.js`), um capítulo por vez.

## Instalar (uma vez)

```powershell
cd tradutor
npm install
```

`npm install` fica isolado aqui (`tradutor\node_modules`); o `postinstall` remove os binários do onnxruntime de outros sistemas.
Para o motor local: `ollama pull translategemma:4b`.

## Uso sem o Baixador

```powershell
node src/processar-capitulo.js --capitulo "..\obras\Obra\Cap 001" --motor local
node src/processar-capitulo.js --verificar --motor deepl      # só confere se o motor está pronto
```

- Lê as imagens de `<capítulo>\img\` (ou do próprio capítulo, no formato antigo); **nunca as altera nem copia**.
- Resultado: `<capítulo>\traducao.json` e `<capítulo>\traducao\limpeza\*.png`.
- O trabalho fica em `<capítulo>\traducao.nova\` até o fim; cancelar/falhar e rodar de novo continua de onde parou, e a
  tradução anterior vale até a nova terminar. `--refazer` apenas dispensa o aviso "já traduzido".
- Motores: `local` (TranslateGemma via Ollama), `deepl`, `gemini`, `mymemory`. Sempre explícito (`--motor` ou `TRANSLATION_ENGINE`),
  sem fallback. Variáveis: `OLLAMA_URL`, `LOCAL_MODEL`, `DEEPL_API_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `MYMEMORY_EMAIL`.
- Opcional por capítulo: `<obra>\glossario.json` (`{"TERMO": "tradução"}`) e `<capítulo>\correcoes.json` (`{"p001-b3": "texto"}`).
- `TRADUTOR_EVENTOS=1` faz o Node escrever linhas `@@{json}` de progresso (é como o Baixador mostra as barras).

## Japonês e coreano (suporte secundário)

O padrão é o inglês e nada muda para ele. Para uma obra em japonês ou coreano: no Baixador, Biblioteca → obra → Mais ações → **Idioma original…**
(fica em `<obra>\idioma.json`; sem o arquivo é inglês). Sem o Baixador: `--origem ja`, `--origem ko` ou `--origem es`.

- OCR: Tesseract com `jpn`, `kor` e `spa` (pacotes `@tesseract.js-data/jpn`, `kor` e `spa`, instalados pelo `npm install`; o PaddleOCR não é usado). Texto vertical em japonês precisa do
  modelo `jpn_vert`, que não tem pacote npm: coloque `jpn_vert.traineddata` (do repositório tessdata_best) em `tradutor\dados-ocr\`. Sem ele o vertical sai pior.
- Toda fala lida com confiança baixa, e todo texto vertical, vai para **revisar**; "ok" só com confiança alta e a escrita certa (`src/ocr/cjk.js`). Esses limiares não foram calibrados com páginas reais.
- Tradução: TranslateGemma/MyMemory/Gemini/DeepL recebem o idioma original; o inglês do pedido continua idêntico. Glossário: termos japoneses/coreanos valem por trecho.
- Mangá japonês: ordem de leitura da direita para a esquerda dentro da mesma faixa. Uma obra tem um idioma só; falas de idiomas diferentes não se misturam.
- Medição do OCR: `test\medicao-ocr-cjk\`.

## Etapas (cada uma grava na sua pasta dentro de `traducao.nova\`)

| Etapa | Código | O que faz |
|---|---|---|
| 3 | `src/vision/detect.js`, `run.js` | balões e regiões de texto (OpenCV) |
| 8 | `src/vision/textstage.js`, `textdet.js` | detecção de texto por modelo (PP-OCRv4, opcional) |
| 4a | `src/vision/ocr.js`, `src/ocr/` | OCR por região (Tesseract; PaddleOCR de reserva) |
| 4b | `src/vision/translate.js`, `src/services/` | tradução em lotes com contexto e cache |
| 4c | `src/vision/translation-view.js` | junta tudo por página |
| 6 | `src/vision/clean.js`, `clean-free.js` | limpeza do texto original (PNG por página) e caixa de cada fala; toda fala traduzida é escrita (`cleanForce` é o último recurso quando o balão não foi reconhecido) |
| leitor | `src/obra/pipeline.js` | consolida o `traducao.json` (campo `formato: 2`) |

**Autorização da limpeza** (`src/vision/autorizacao.js`, o ÚNICO lugar que decide): nada é apagado sem o "recibo" que `autorizarLimpeza` devolve;
`cleanUnit`, `cleanForce` e `cleanFree` recusam rodar sem ele. O OCR é só evidência (texto legível), nunca autoriza sozinho. Além dele é exigido que o
balão esteja VALIDADO por evidência independente, conforme o modo do capítulo (aparece no log e em `render.json`):

| modo | evidência de balão | força |
|---|---|---|
| `modelo` | o modelo de balões (abaixo) concorda com o polígono do balão; a limpeza fica dentro da caixa do modelo (+6 px) | forte |
| `detector-texto` | o detector de texto da Etapa 8 confirmou o texto dentro do balão | média |
| `ocr-apenas` | nenhuma (só texto legível: `confiança 50+` e 80% de palavras reais; japonês/coreano 60+) | fraca |

Dúvida preserva a imagem original e a tradução vai para o tooltip (`reason: "duvida"`, com `motivo`: `balao-nao-validado`, `texto-ilegivel`, `confianca-baixa`,
`caixa-fora-do-balao`, `apagado-maior-que-o-texto`, `recorte-invalido`, `sem-confirmacao-do-detector-de-texto`). A limpeza "à força" exige a caixa inteira dentro do
balão (+5 px) e nenhuma limpeza pinta mais que 2× a caixa do texto lido. O texto pertence ao MENOR polígono que o contém. Texto solto cujo centro fica fora do polígono, mas que continua uma fala do balão e toca o contorno (balão com gradiente cortado no meio da fala), é ligado a ele por `src/vision/proximos.js`: distância medida da borda da caixa, até ½ altura da linha do balão (5–40 px), só `free_text` alinhado a uma linha dele e com tamanho de texto; efeito sonoro nunca. A limpeza continua só dentro do polígono (+5 px). Narração solta ao lado do balão (legenda em letra fina, sem caixa) vira unidade própria (`proximoDoBalao`): `free_text` em linha, letra de texto (≤ 7% da largura), a até 15% da largura da página do contorno ou colada a outra legenda aceita; o OCR (2+ palavras lidas) decide se é frase — letreiro e arte caem ali. Entra na ordem de leitura e é traduzida por cima do original (sem limpeza).

**Detector de balões por modelo** (`src/vision/baloes-modelo.js`, `validar-baloes.js`): RT-DETR-v2 de `ogkalu/comic-text-and-bubble-detector` (Apache-2.0), ONNX na CPU
com o `onnxruntime-node` que o projeto já usa na Etapa 8. Os pesos não vêm no projeto: `node scripts/baixar-modelo-baloes.js` (168 MB, confere o SHA-256) ou
`node scripts/baixar-modelo-baloes.js v4s-int8` (11 MB, mais rápido; depois `BALOES_MODELO=v4s-int8`). `BALOES_MODELO=nenhum` desliga. Sem o modelo o sistema funciona nos
modos mais fracos acima, com um aviso no log. Os resultados ficam em `etapa6/validacao.json`.

**Imagens muito verticais** (`src/vision/tiles.js`): se altura/largura ≥ 2,5 a Etapa 3 detecta em blocos na resolução ORIGINAL (altura ~1,8× a largura, sobreposição de 0,9× a
largura), sem reduzir a imagem; as coordenadas voltam somando só o início do bloco ao y, e o que aparece em dois blocos é unido (vale a versão não cortada pela borda do bloco).
Páginas comuns seguem exatamente o caminho de antes. Capítulos já feitos só ganham isso com "refazer" (a Etapa 3 de capítulos antigos não é refeita; só a limpeza e o leitor).

**Diagnóstico visual:** `node src/vision/diagnostico.js <pasta do capítulo> [--paginas 1,3] [--altura 1400] [--todas]` grava em `<capítulo>/diagnostico/` uma folha por faixa
com 6 painéis (original, candidatos, validados/recusados + caixas do modelo, caixas do OCR, regiões autorizadas e apagadas, resultado) e um `resumo.json` com a contagem de
candidatos, validados, recusados e balões do modelo sem polígono. Só lê os resultados; não altera o capítulo.

**Rastro persistente** (`src/vision/rastro.js`): no fim de cada capítulo é gravado `traducao\rastro.json` (a única coisa das etapas que sobrevive à publicação) com, para cada fala, o caminho
completo: balão, origem do texto, o que o OCR leu (inclusive o texto bruto das regiões recusadas e o motivo: `sem-palavra-valida`, `nada-lido`, ...), tradução, limpeza e o destino final, mais os
descartes de cada etapa com o motivo (balões que a detecção clássica rejeitou, caixas do detector de texto descartadas, textos soltos fora de balão), os balões que o modelo viu e a detecção clássica
não, os avisos e o log da execução. Os 6 casos (balão não detectado, balão sem texto, texto não reconhecido, descartado antes da tradução, sem tradução válida, fora do leitor) estão contados em
`casos`. Para ler sem abrir o JSON: `node src/vision/rastro-resumo.js <pasta do capítulo>` (texto, sem imagens, dá para colar numa conversa).

**Textos do modelo de balões** (`src/vision/texto-modelo.js`, Etapa 8): o detector de balões também dá as caixas `text_bubble`. Sem balão clássico ali, a caixa vira um texto `model_text`, que vai para OCR e
tradução mas NUNCA para a limpeza (sem balão validado a limpeza recusa: tooltip, original intacto). Dentro de um balão clássico, o bloco do modelo estende o recorte que ficou curto (só se a união cabe
dentro do polígono do balão e não passa de 8× o texto atual) ou acrescenta o bloco que faltava; recusas ficam registradas nos descartes. As detecções do modelo ficam gravadas em cada página (`modelo`) e a
Etapa 6 as reaproveita. Sem o modelo instalado nada disso acontece.

**Tradução: cache e edições por fala.** O cache de lote vale por POSIÇÃO e só se as falas guardadas são as de agora (os ids são sempre os atuais), então um balão novo que desloca os ids não cola a
tradução na fala errada; cache sem as falas guardadas (formato antigo) é ignorado. Edições (`edicoes.json`) e correções de OCR (`correcoes.json`) são por id: só valem se a fala com aquele id continua no
mesmo lugar do resultado publicado anterior (`vision/ancoras.js`); senão são ignoradas com aviso.

**OCR de falas curtas** (`ocr/manga.js`, `falaCurta`): "NO!", "OK?", "OH NO!", "IT IS ME", "UH...", "KYAAH!" deixam de ser tomadas por ruído quando todas as palavras são inglês de verdade (para palavras de
2 letras vale uma lista curada) e a confiança média é 80+; fragmento de arte continua `vazio`.

**Idioma original** (`src/idioma.js`, `vision/avisos-ocr.js`): vale "es", "es-MX", "Spanish", "espanhol" etc. (antes qualquer coisa fora do código exato virava inglês em silêncio; idioma informado e
desconhecido agora gera aviso). O OCR compara o texto lido (e o bruto das regiões recusadas) com o idioma escolhido e avisa quando parece espanhol/inglês trocado, e avisa quando 40% ou mais das regiões
(6+) não foram reconhecidas como texto, com os motivos. Os avisos vão para o log, para `warnings` do leitor e para o rastro.

No fim, ficam só `traducao.json`, `traducao\limpeza\` e `traducao\rastro.json`; as pastas das etapas e o cache são removidos (por isso o diagnóstico visual só funciona antes da publicação).

## Repetição e respostas cortadas (Ollama)

`src/services/local.js` só aceita uma resposta que terminou (`done` e `done_reason: stop`); cortada por tamanho, por queda da conexão ou
por repetição, ela é descartada (`TRUNCATED` / `REPETITION`). `src/repeticao.js` detecta laços e reduz repetições da origem;
`src/vision/translate.js` refaz o lote fala por fala, com até 3 amostragens, e por último frase por frase. Fala que não sai inteira
fica com status `erro`, nunca com tradução pela metade.

## Testes

```powershell
npm test
```

`test/processar-capitulo.test.js` roda o fluxo completo (detecção, OCR e limpeza de verdade) com um Ollama de mentira.
O encaixe de texto (`web/leitor/layout.js`) é testado aqui também, porque o leitor usa o mesmo código no navegador.
