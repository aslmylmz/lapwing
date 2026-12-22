/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * An optional query refiner (queryEngine.registerQueryRefiner) backed by a
 * language model on the user's own computer. Off by default. It understands
 * Ollama, and the OpenAI-compatible servers of LM Studio, llama.cpp, Jan and
 * others.
 *
 * Only addresses on this computer are ever contacted: localhost, 127.x.x.x
 * and [::1]. Anything else is refused before a request is made, and a
 * redirect counts as a failure, so a local server cannot pass the query on.
 * The model sees the decoy query, the persona's name, the topic and the
 * session's earlier decoy queries, never anything the user searched or
 * browsed. Without a usable answer in time, the template's query stands.
 */

export const PROVIDERS = Object.freeze({
  ollama: Object.freeze({ label: 'Ollama', url: 'http://127.0.0.1:11434', path: '/api/generate' }),
  openai: Object.freeze({ label: 'OpenAI-compatible server', url: 'http://127.0.0.1:1234', path: '/v1/chat/completions' }),
});
export const DEFAULT_TIMEOUT_MS = 8000;
const MAX_TOKENS = 40;

const SYSTEM =
  'You reword web search queries so they read as if a person typed them into a search engine. ' +
  'Keep the meaning and the language. Reply with the query only: one line, no quotes, no explanation.';
const STAGE_WORDS = { discover: 'starting to look into it', compare: 'comparing options', specific: 'after one specific detail' };

export class RefinerError extends Error {
  constructor(code, status = null) {
    super(code);
    this.name = 'RefinerError';
    this.code = code; // not-local | no-model | refused | no-such-model | http | timeout | unreachable | empty
    this.status = status;
  }
}

/** The origin of a loopback http(s) address, or null for anything else. */
export function loopbackOrigin(input) {
  let url;
  try {
    url = new URL(String(input ?? '').trim());
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  const loopback = host === 'localhost' || host === '::1' || /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(host);
  return loopback ? url.origin : null;
}

/** What the model is asked, apart from the fixed instructions. */
export function promptFor({ query, stage, persona, topic, history = [] }) {
  return [
    persona ? `Searcher: ${persona}` : null,
    topic ? `Topic: ${topic}` : null,
    stage ? `Stage: ${STAGE_WORDS[stage] ?? stage}` : null,
    history.length ? `Earlier searches: ${history.slice(-4).join(' | ')}` : null,
    `Query to reword: ${query}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The query in a model's reply, or null: first line, without a label, quotes or a reasoning block. */
export function cleanAnswer(text) {
  if (typeof text !== 'string') return null;
  const first = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!first) return null;
  const line = first
    .replace(/^(?:(?:reworded|rewritten|new)\s+)?(?:query|search)\s*:\s*/i, '')
    .replace(/^["'“”‘’`*]+|["'“”‘’`*.]+$/g, '')
    .trim();
  if (!line || line.length > 120 || /https?:\/\/|www\./i.test(line)) return null;
  return line;
}

/**
 * Ask the local model to reword one decoy query. Resolves to the new text
 * or null (an unusable answer); rejects with a RefinerError when the server
 * cannot be asked.
 */
export async function ask(config, input, { fetchImpl = globalThis.fetch, timeoutMs } = {}) {
  const origin = loopbackOrigin(config?.url);
  if (!origin) throw new RefinerError('not-local');
  const provider = PROVIDERS[config.provider] ? config.provider : 'ollama';
  const model = String(config.model ?? '').trim();
  if (!model) throw new RefinerError('no-model');
  const prompt = promptFor(input);
  const body =
    provider === 'ollama'
      ? { model, system: SYSTEM, prompt, stream: false, options: { temperature: 0.7, num_predict: MAX_TOKENS } }
      : { model, messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }], temperature: 0.7, max_tokens: MAX_TOKENS, stream: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await fetchImpl(origin + PROVIDERS[provider].path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) throw new RefinerError(res.status === 403 ? 'refused' : res.status === 404 ? 'no-such-model' : 'http', res.status);
    const data = await res.json();
    return cleanAnswer(provider === 'ollama' ? data?.response : data?.choices?.[0]?.message?.content);
  } catch (e) {
    if (e instanceof RefinerError) throw e;
    throw new RefinerError(controller.signal.aborted ? 'timeout' : 'unreachable');
  } finally {
    clearTimeout(timer);
  }
}

/** A refiner for registerQueryRefiner that reads the settings each time (off: it answers nothing). */
export function refinerFor(getSettings, options = {}) {
  return async (input) => {
    const { refiner } = await getSettings();
    if (!refiner?.enabled) return null;
    return ask(refiner, input, options).catch(() => null);
  };
}

/** Plain words for a failure, for Settings. */
export function explain(error, config) {
  switch (error?.code) {
    case 'not-local':
      return 'Only addresses on this computer can be used (localhost, 127.0.0.1).';
    case 'no-model':
      return 'Enter the name of a model the server has.';
    case 'refused':
      return config?.provider === 'ollama'
        ? 'Ollama refused the request. Start it with OLLAMA_ORIGINS set to allow extensions, for example OLLAMA_ORIGINS=chrome-extension://*,moz-extension://*'
        : 'The server refused the request. Allow requests from browser extensions in its settings (CORS).';
    case 'no-such-model':
      return 'The server does not know that model (or that address is not this kind of server).';
    case 'timeout':
      return 'No answer in time. A model can take a while to load the first time: try again, or allow more time.';
    case 'unreachable':
      return 'Nothing answered at that address. Is the server running?';
    case 'empty':
      return 'The model answered, but not with a usable query.';
    default:
      return `The server answered with an error${error?.status ? ` (${error.status})` : ''}.`;
  }
}
