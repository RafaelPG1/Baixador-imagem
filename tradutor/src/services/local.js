import { TranslationError } from '../errors.js';
import { loopedTail } from '../repeticao.js';
import { IDIOMAS, PADRAO, normalizar } from '../idioma.js';
import { vazamento } from '../vision/contexto-traducao.js';

// Formato de prompt do TranslateGemma. Fica numa constante para ajustar sem mexer no resto.
// `source`: idioma original ('en' é o padrão; o texto do prompt em inglês não muda). TranslateGemma entende ja e ko.
// Etapa 4: `extras` ({ termos, nota, previas }, de vision/contexto-traducao.js) acrescenta o que o modelo precisa saber da OBRA: que é fala de
// mangá/manhwa, a nota do glossário, os termos fixos que a fala usa e as falas anteriores da cena (só como contexto). Sem `extras` o prompt é
// exatamente o de sempre.
export const blocoDeContexto = (extras) => {
  if (!extras) return '';
  const L = ['The text is dialogue from a manhwa/manga. Translate it as natural, spoken Brazilian Portuguese that fits the scene, never word by word.'];
  if (extras.nota) L.push(`About this work: ${extras.nota}`);
  if (extras.termos?.length) L.push(`Fixed terms of this work (always use exactly these Portuguese terms): ${extras.termos.map(([t, pt]) => `"${t}" = "${pt}"`).join('; ')}.`);
  if (extras.previas?.length) L.push(`The previous lines of the same scene, only for context (do not translate or repeat them):\n${extras.previas.map((p) => `EN: ${p.en}\nPT: ${p.pt}`).join('\n')}`);
  return `${L.join('\n')}\n`;
};

export const prompt = (text, source = PADRAO, extras = null) => {
  const lang = IDIOMAS[normalizar(source)].ingles;
  return `You are a professional ${lang} (${normalizar(source)}) to Brazilian Portuguese (pt-BR) translator. ` +
    `Your goal is to accurately convey the meaning and nuances of the original ${lang} text ` +
    'while adhering to Portuguese grammar, vocabulary, and cultural sensitivities.\n' +
    'Produce only the Portuguese translation, without any additional explanations or commentary.' +
    (extras ? `\n${blocoDeContexto(extras)}` : ' ') +
    `Please translate the following ${lang} text into Portuguese:\n\n\n` +
    text;
};

const fail = (code, message, status = 502) => new TranslationError(code, message, status);

// Níveis de amostragem. O 0 (temperatura 0, igual ao que sempre foi usado) dá a tradução mais fiel e repetível; é o de todas as
// chamadas normais. Os níveis 1 e 2 só são usados DEPOIS de uma repetição ou de uma resposta cortada, para quebrar o laço:
// um pouco de aleatoriedade (com a semente fixa, o resultado continua repetível) e penalidade maior para token repetido.
const SAMPLING = [
  { temperature: 0 },
  { temperature: 0.3, top_k: 64, top_p: 0.95, repeat_penalty: 1.18, seed: 7 },
  { temperature: 0.6, top_k: 64, top_p: 0.95, repeat_penalty: 1.3, seed: 11 },
];
export const RETRY_LEVELS = SAMPLING.length;

// Teto de tokens de saída proporcional ao texto: uma tradução nunca precisa de muito mais que o original (e texto em
// MAIÚSCULAS, o normal em mangá, gasta mais tokens por letra). Sem teto, um laço ocupa o notebook até o limite de contexto.
// Japonês/coreano: cada caractere vira várias palavras em português, então o teto sobe (2.5 por caractere) para não cortar a tradução.
export const numPredictFor = (text, source = 'en') => Math.min(2048, Math.max(160, Math.ceil(String(text).length * (source === 'en' ? 0.8 : 2.5)) + 96));

// `onMetrics`: opcional; recebe os números que o Ollama devolve ao fim de cada resposta (tokens e tempos em ns). Só para medir; não muda nada.
export function createLocal({ model = 'translategemma:4b', url = 'http://127.0.0.1:11434', fetchFn = fetch, onMetrics } = {}) {
  return {
    name: `Local (${model})`,
    // opts.retry: 0 = normal; 1 e 2 = amostragem alternativa depois de uma repetição (veja SAMPLING).
    async translate(text, opts = {}) {
      let out = '';
      let done = false;
      let doneReason;
      let loopAbort = false;
      const sampling = SAMPLING[Math.min(Math.max(Number(opts.retry) || 0, 0), SAMPLING.length - 1)];
      const stop = new AbortController();
      try {
        const res = await fetchFn(`${url}/api/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [{ role: 'user', content: prompt(text, opts.source, opts.contexto) }],
            stream: true, // com stream o servidor responde na hora e não estoura o timeout de cabeçalho em textos longos
            keep_alive: '30m', // a leitura de um capítulo grande (etapas 3, 8 e 4a) passa de 9 min sem falar com o Ollama; com 10 min ele descarregaria o modelo e recarregaria no capítulo seguinte
            options: { ...sampling, num_ctx: 4096, num_predict: numPredictFor(text, opts.source) },
          }),
          signal: AbortSignal.any([AbortSignal.timeout(10 * 60_000), stop.signal]),
        });
        if (!res.ok) {
          const detail = (await res.json().catch(() => ({}))).error ?? '';
          if (res.status === 404 || /not found/i.test(detail)) {
            throw fail('MODEL_MISSING', `O modelo ${model} não está instalado. Rode: ollama pull ${model}`);
          }
          throw fail('UPSTREAM_ERROR', `O Ollama respondeu com erro (HTTP ${res.status}). ${detail}`.trim());
        }
        const decoder = new TextDecoder();
        let buffer = '';
        const eat = (line) => {
          if (!line.trim()) return;
          const part = JSON.parse(line);
          if (part.error) {
            // limite de tokens repetidos do próprio Ollama (30 iguais seguidos): laço do modelo ou repetição legítima da origem
            if (/repeat limit/i.test(part.error)) throw Object.assign(fail('REPETITION', `O Ollama interrompeu a tradução por repetição de tokens (${part.error}).`), { partial: out });
            throw fail('UPSTREAM_ERROR', `O Ollama falhou: ${part.error}`);
          }
          out += part.message?.content ?? '';
          if (part.done) {
            done = true; doneReason = part.done_reason;
            if (onMetrics) { const { eval_count, eval_duration, prompt_eval_count, prompt_eval_duration, load_duration, total_duration } = part; onMetrics({ eval_count, eval_duration, prompt_eval_count, prompt_eval_duration, load_duration, total_duration }); }
          }
          // laço no meio da geração: não espera o Ollama (ou o teto de tokens) para desistir
          if (!done && loopedTail(out, text)) { loopAbort = true; stop.abort(); }
        };
        for await (const chunk of res.body) {
          buffer += decoder.decode(chunk, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop();
          lines.forEach(eat);
        }
        eat(buffer);
      } catch (err) {
        if (loopAbort) throw Object.assign(fail('REPETITION', 'O modelo entrou em repetição e a tradução foi interrompida.'), { partial: out });
        if (err instanceof TranslationError) throw err;
        if (err.name === 'TimeoutError') throw fail('UPSTREAM_TIMEOUT', 'A tradução local demorou mais de 10 minutos e foi cancelada. Tente um texto menor ou o modelo 4b.');
        if (err instanceof SyntaxError) throw fail('UPSTREAM_ERROR', 'O Ollama devolveu uma resposta ilegível.');
        throw fail('UPSTREAM_UNREACHABLE', 'O Ollama não está rodando. Abra o Ollama e tente de novo.');
      }
      // Resposta que não terminou NUNCA vale como tradução: cortada por tamanho, ou a conexão acabou sem o fim da resposta.
      if (!done) throw Object.assign(fail('TRUNCATED', 'A resposta do Ollama terminou antes do fim (cortada no meio); não foi usada.'), { partial: out });
      if (doneReason && doneReason !== 'stop') throw Object.assign(fail('TRUNCATED', `A resposta do Ollama foi cortada (${doneReason}); não foi usada.`), { partial: out });
      out = out.trim();
      if (!out) throw fail('EMPTY_RESPONSE', 'O modelo não devolveu tradução. Tente de novo.');
      const vazou = opts.contexto ? vazamento(out, opts.contexto) : null; // repetiu a instrução ou a fala de contexto: não vale como tradução
      if (vazou) throw Object.assign(fail('LEAK', `${vazou}; a resposta não foi usada.`), { partial: out });
      return out;
    },
  };
}
