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
balão (+5 px) e nenhuma limpeza pinta mais que 2× a caixa do texto lido. O texto pertence ao MENOR polígono que o contém.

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

No fim, só `traducao.json` e `traducao\limpeza\` ficam; as pastas das etapas e o cache são removidos.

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
