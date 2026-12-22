import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ask, cleanAnswer, explain, loopbackOrigin, promptFor, refinerFor, RefinerError } from '../extension/lib/localModel.js';
import { sanitizeSettings } from '../extension/lib/settings.js';
import { refineSession, registerQueryRefiner } from '../extension/lib/queryEngine.js';

/** A stand-in for fetch that records each request and answers `reply` (a body, or a function giving a response). */
function fakeFetch(reply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return typeof reply === 'function' ? reply(url, init) : { ok: true, status: 200, json: async () => reply };
  };
  fn.calls = calls;
  return fn;
}
const OLLAMA = { provider: 'ollama', url: 'http://127.0.0.1:11434', model: 'llama3.2:3b' };
const INPUT = { query: 'cap rate trends', stage: 'compare', persona: 'Small landlord', topic: 'Rentals', history: ['noi basics'] };

test('only addresses on this computer are accepted', () => {
  for (const ok of ['http://127.0.0.1:11434', 'http://localhost:1234/v1', 'https://127.0.0.2:8443', 'http://[::1]:11434']) assert.ok(loopbackOrigin(ok), ok);
  assert.equal(loopbackOrigin('http://localhost:1234/v1/chat'), 'http://localhost:1234', 'the origin only');
  for (const bad of [
    'http://192.168.1.5:11434',
    'http://10.0.0.1',
    'https://api.example.com',
    'http://127.0.0.1.example.com',
    'http://localhost.example.com',
    'http://user:pw@127.0.0.1:11434',
    'http://example.com@127.0.0.1',
    'http://0.0.0.0:11434',
    'http://128.0.0.1',
    'http://127.0.0.256',
    'file:///tmp/model',
    'ws://127.0.0.1:1234',
    '',
    null,
    'not an address',
  ]) {
    assert.equal(loopbackOrigin(bad), null, String(bad));
  }
});

test('Ollama and OpenAI-compatible servers get the same question, each its own way', async () => {
  const ollama = fakeFetch({ response: 'Query: "cap rate trends this year"\nA second line' });
  assert.equal(await ask(OLLAMA, INPUT, { fetchImpl: ollama }), 'cap rate trends this year');
  const [call] = ollama.calls;
  assert.equal(call.url, 'http://127.0.0.1:11434/api/generate');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.redirect, 'error', 'a local server cannot pass the query on');
  assert.equal(call.init.credentials, 'omit');
  assert.equal(call.init.referrerPolicy, 'no-referrer');
  assert.equal(call.body.model, 'llama3.2:3b');
  assert.equal(call.body.stream, false);
  assert.equal(call.body.prompt, promptFor(INPUT));
  assert.match(call.body.prompt, /^Searcher: Small landlord$/m);
  assert.match(call.body.prompt, /^Earlier searches: noi basics$/m);
  assert.match(call.body.prompt, /Query to reword: cap rate trends$/);

  const openai = fakeFetch({ choices: [{ message: { content: '<think>Shorter.</think>\ncap rate trends 2026' } }] });
  assert.equal(await ask({ provider: 'openai', url: 'http://localhost:1234', model: 'qwen' }, INPUT, { fetchImpl: openai }), 'cap rate trends 2026');
  assert.equal(openai.calls[0].url, 'http://localhost:1234/v1/chat/completions');
  assert.equal(openai.calls[0].body.messages[1].content, promptFor(INPUT));
  assert.equal(openai.calls[0].body.messages[0].role, 'system');
});

test('anything but this computer is refused before a request is made', async () => {
  const f = fakeFetch({ response: 'x y z' });
  await assert.rejects(ask({ ...OLLAMA, url: 'https://api.example.com' }, INPUT, { fetchImpl: f }), (e) => e.code === 'not-local');
  await assert.rejects(ask({ ...OLLAMA, url: 'http://192.168.1.5:11434' }, INPUT, { fetchImpl: f }), (e) => e.code === 'not-local');
  await assert.rejects(ask({ ...OLLAMA, model: ' ' }, INPUT, { fetchImpl: f }), (e) => e.code === 'no-model');
  assert.equal(f.calls.length, 0);
});

test('failures are named for Settings, and the refiner itself never throws', async () => {
  const status = (code) => fakeFetch(() => ({ ok: false, status: code, json: async () => ({}) }));
  await assert.rejects(ask(OLLAMA, INPUT, { fetchImpl: status(403) }), (e) => e.code === 'refused');
  await assert.rejects(ask(OLLAMA, INPUT, { fetchImpl: status(404) }), (e) => e.code === 'no-such-model');
  await assert.rejects(ask(OLLAMA, INPUT, { fetchImpl: status(500) }), (e) => e.code === 'http' && e.status === 500);
  const down = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(ask(OLLAMA, INPUT, { fetchImpl: down }), (e) => e.code === 'unreachable');
  const hang = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  await assert.rejects(ask(OLLAMA, INPUT, { fetchImpl: hang, timeoutMs: 20 }), (e) => e.code === 'timeout');
  assert.match(explain(new RefinerError('refused'), OLLAMA), /OLLAMA_ORIGINS/);
  assert.match(explain(new RefinerError('not-local'), OLLAMA), /this computer/);

  const settings = (refiner) => async () => sanitizeSettings({ refiner });
  const off = fakeFetch({ response: 'x y z' });
  assert.equal(await refinerFor(settings({ enabled: false, model: 'm' }), { fetchImpl: off })(INPUT), null, 'off: nothing asked');
  assert.equal(off.calls.length, 0);
  assert.equal(await refinerFor(settings({ enabled: true, model: 'm' }), { fetchImpl: down })(INPUT), null, 'a failure: the template stands');
});

test('answers are cleaned to one plain query', () => {
  assert.equal(cleanAnswer('  "best espresso grinder under 200"  '), 'best espresso grinder under 200');
  assert.equal(cleanAnswer('Reworded query: espresso grinder burr vs blade.'), 'espresso grinder burr vs blade');
  assert.equal(cleanAnswer('<think>The user wants…</think>\n\nespresso grinder reviews'), 'espresso grinder reviews');
  assert.equal(cleanAnswer('see https://example.com/grinders'), null);
  assert.equal(cleanAnswer('x'.repeat(130)), null);
  assert.equal(cleanAnswer(''), null);
  assert.equal(cleanAnswer(null), null);
});

test('settings keep the model on this computer, and it is off by default', () => {
  const s = sanitizeSettings({ refiner: { enabled: true, provider: 'openai', url: 'http://192.168.1.5:1234', model: 'qwen', timeoutMs: 999999 } });
  assert.deepEqual(s.refiner, { enabled: true, provider: 'openai', url: 'http://127.0.0.1:1234', model: 'qwen', timeoutMs: 30000 });
  assert.equal(sanitizeSettings({}).refiner.enabled, false);
  assert.equal(sanitizeSettings({ refiner: { provider: 'cloud' } }).refiner.provider, 'ollama');
});

test('in a session, the model’s wording replaces the template’s', async () => {
  const fetchImpl = fakeFetch((url, init) => {
    const query = JSON.parse(init.body).prompt.match(/Query to reword: (.*)$/m)[1];
    return { ok: true, status: 200, json: async () => ({ response: `${query} in 2026` }) };
  });
  const unregister = registerQueryRefiner(refinerFor(async () => sanitizeSettings({ refiner: { enabled: true, model: 'm' } }), { fetchImpl }));
  try {
    const plan = { queries: [{ text: 'cap rate trends', stage: 'discover', topicLabel: 'Rentals' }, { text: 'noi vs cash flow', stage: 'compare', topicLabel: 'Rentals' }] };
    const refined = await refineSession(plan, { name: 'Small landlord' });
    assert.deepEqual(refined.queries.map((q) => [q.text, q.refined]), [['cap rate trends in 2026', true], ['noi vs cash flow in 2026', true]]);
    assert.match(fetchImpl.calls[1].body.prompt, /Earlier searches: cap rate trends in 2026/, 'the model sees the session so far');
  } finally {
    unregister();
  }
});
