import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { Rng, fnv1a } from '../extension/lib/rng.js';
import { compileBlocklist, DEFAULT_QUERY_BLOCKLIST, sanitizeSettings } from '../extension/lib/settings.js';
import { BUILTIN_PERSONAS } from '../extension/lib/personas.js';
import {
  STAGES,
  TRANSITIONS,
  TemplateError,
  parseTemplate,
  slotRefs,
  renderTemplate,
  injectTypo,
  keyboardNeighbors,
  validatePersona,
  personaFromSeeds,
  enabledPersonas,
  pickPersona,
  planSession,
  registerQueryRefiner,
  refineSession,
} from '../extension/lib/queryEngine.js';

const REQUIRED = ['cre-analyst', 'espresso', 'botanist', 'watch-collector'];
const STAGE_INDEX = { discover: 0, compare: 1, specific: 2 };
const isBlocked = compileBlocklist(DEFAULT_QUERY_BLOCKLIST);

test('the requested personas are built in and every built-in persona validates', () => {
  const ids = BUILTIN_PERSONAS.map((p) => p.id);
  for (const id of REQUIRED) assert.ok(ids.includes(id), `missing persona ${id}`);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  for (const persona of BUILTIN_PERSONAS) {
    const { ok, errors } = validatePersona(persona);
    assert.ok(ok, `${persona.id}: ${errors.join('; ')}`);
    assert.ok(persona.topics.length >= 3, `${persona.id} has a topic graph`);
  }
});

test('the intent transition matrix is stochastic', () => {
  for (const [from, row] of Object.entries(TRANSITIONS)) {
    const sum = Object.values(row).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `${from} row sums to ${sum}`);
  }
  assert.deepEqual(STAGES, ['discover', 'compare', 'specific']);
});

test('template grammar: slots, optional parts, alternatives, and errors', () => {
  const refs = slotRefs('best {grinder} [for {method}] (vs|or) {grinder2.brand}');
  assert.deepEqual(
    refs.map((r) => [r.base, r.idx, r.attr]),
    [['grinder', '1', null], ['method', '1', null], ['grinder', '2', 'brand']],
  );
  for (const bad of ['{unclosed', 'a [b', 'a (b|c', 'stray ]', '{9bad}']) {
    assert.throws(() => parseTemplate(bad), TemplateError, bad);
  }
});

test('session bindings keep entities and attributes consistent', () => {
  const persona = {
    id: 't',
    name: 'T',
    slots: { watch: [{ name: 'Speedmaster', ref: ['145.022', '105.012'] }, { name: 'Submariner', ref: ['5513'] }] },
    topics: [],
  };
  const topic = { id: 'x', label: 'X', templates: {} };
  for (let seed = 0; seed < 50; seed++) {
    const rng = new Rng(seed);
    const bindings = new Map();
    const a = renderTemplate('{watch} {watch.ref}', { persona, topic, rng, bindings });
    const b = renderTemplate('{watch} reference {watch.ref} vs {watch2}', { persona, topic, rng, bindings });
    const [name, ref] = [a.split(' ')[0], a.split(' ').slice(1).join(' ')];
    assert.ok(b.startsWith(`${name} reference ${ref} vs `), 'same watch and same reference across the session');
    assert.ok(!b.endsWith(name), '{watch2} is a different watch');
  }
  // A failing render commits no bindings.
  const bindings = new Map();
  assert.throws(() => renderTemplate('{watch} {nothing}', { persona, topic, rng: new Rng(1), bindings }));
  assert.equal(bindings.size, 0);
});

test('planned sessions are 3-5 coherent, well-formed, unblocked queries', () => {
  let firstStages = 0;
  let sessions = 0;
  let pivots = 0;
  let transitions = 0;
  let progressed = 0;
  for (const persona of BUILTIN_PERSONAS) {
    for (let seed = 0; seed < 80; seed++) {
      const plan = planSession(persona, { rng: new Rng(seed * 7919 + persona.id.length), isBlocked });
      sessions++;
      assert.equal(plan.personaId, persona.id);
      assert.ok(plan.queries.length >= 3 && plan.queries.length <= 5, `${persona.id}/${seed}: ${plan.queries.length} queries`);
      const lowered = plan.queries.map((q) => q.text.toLowerCase());
      assert.equal(new Set(lowered).size, lowered.length, `${persona.id}/${seed}: no repeated query`);
      for (const q of plan.queries) {
        assert.ok(q.text.length >= 3 && q.text.length <= 128, q.text);
        // Parentheses can be real content ("hud 221(d)(4)"); braces, brackets and bars cannot.
        assert.doesNotMatch(q.text, /[{}[\]|]/, `unrendered template syntax: "${q.text}"`);
        assert.doesNotMatch(q.text, /\s{2,}|^\s|\s$/, `untidy whitespace: "${q.text}"`);
        assert.equal(isBlocked(q.text.toLowerCase()), false, `blocked term in "${q.text}"`);
        assert.ok(STAGES.includes(q.stage));
        assert.ok(persona.topics.some((t) => t.id === q.topicId));
      }
      if (plan.queries[0].stage === 'discover') firstStages++;
      const last = plan.queries.at(-1);
      if (STAGE_INDEX[last.stage] > STAGE_INDEX[plan.queries[0].stage]) progressed++;
      for (let i = 1; i < plan.queries.length; i++) {
        transitions++;
        if (plan.queries[i].topicId !== plan.queries[i - 1].topicId) pivots++;
      }
    }
  }
  assert.ok(firstStages / sessions > 0.6, `sessions mostly open broad (${firstStages}/${sessions})`);
  assert.ok(progressed / sessions > 0.5, `sessions mostly narrow down (${progressed}/${sessions})`);
  assert.ok(pivots / transitions < 0.3, `topic pivots are occasional (${pivots}/${transitions})`);
});

test('queries reuse vocabulary within a session', () => {
  let shared = 0;
  let total = 0;
  const words = (text) => new Set(text.toLowerCase().split(/\s+/).filter((w) => w.length > 3));
  for (const persona of BUILTIN_PERSONAS) {
    for (let seed = 0; seed < 40; seed++) {
      const { queries } = planSession(persona, { rng: new Rng(seed + 1000), isBlocked });
      for (let i = 1; i < queries.length; i++) {
        if (queries[i].topicId !== queries[i - 1].topicId) continue;
        total++;
        const earlier = new Set(queries.slice(0, i).flatMap((q) => [...words(q.text)]));
        if ([...words(queries[i].text)].some((w) => earlier.has(w))) shared++;
      }
    }
  }
  assert.ok(shared / total > 0.45, `same-topic follow-ups share a content word ${shared}/${total}`);
});

test('the blocklist and recently used queries are respected', () => {
  const persona = BUILTIN_PERSONAS.find((p) => p.id === 'espresso');
  const noGrinders = compileBlocklist(['grinder*']);
  for (let seed = 0; seed < 60; seed++) {
    const plan = planSession(persona, { rng: new Rng(seed), isBlocked: noGrinders });
    for (const q of plan.queries) assert.equal(noGrinders(q.text.toLowerCase()), false, q.text);
  }
  // Queries recently sent are avoided when an alternative exists.
  const first = planSession(persona, { rng: new Rng(5), length: 5 });
  const recent = new Set(first.queries.map((q) => fnv1a(q.text.toLowerCase())));
  const second = planSession(persona, { rng: new Rng(5), length: 5, recentHashes: recent, hash: fnv1a });
  const repeats = second.queries.filter((q) => recent.has(fnv1a(q.text.toLowerCase()))).length;
  assert.ok(repeats < first.queries.length, `repeats ${repeats}`);
});

test('typos look like slips of the keyboard', () => {
  const rng = new Rng(3);
  for (let i = 0; i < 500; i++) {
    const out = injectTypo('portafilter basket upgrade', rng);
    if (out === null) continue;
    assert.notEqual(out, 'portafilter basket upgrade');
    const a = out.split(' ');
    const b = 'portafilter basket upgrade'.split(' ');
    assert.equal(a.length, 3);
    assert.equal(a.filter((w, k) => w !== b[k]).length, 1, 'exactly one word changed');
  }
  assert.equal(injectTypo('a an the', rng), null, 'short words are left alone');
  assert.deepEqual(keyboardNeighbors('g').sort(), ['b', 'f', 'h', 't', 'v', 'y']);
  assert.deepEqual(keyboardNeighbors('Q').sort(), ['a', 'w']);
  assert.deepEqual(keyboardNeighbors('m').sort(), ['j', 'k', 'n']);
  assert.deepEqual(keyboardNeighbors('7'), []);
});

test('custom topic seeds become a valid persona that uses the seeds', () => {
  const persona = personaFromSeeds({
    name: 'Mechanical keyboards',
    icon: '⌨️',
    seeds: ['hot swap keyboard', 'tactile switches', 'keycap sets', 'hot swap keyboard'],
    facets: ['for programming', 'under 100'],
  });
  assert.equal(persona.id, 'custom-mechanical-keyboards');
  assert.deepEqual(persona.seeds, ['hot swap keyboard', 'tactile switches', 'keycap sets']);
  assert.ok(validatePersona(persona).ok);
  const seen = new Set();
  for (let seed = 0; seed < 40; seed++) {
    for (const q of planSession(persona, { rng: new Rng(seed) }).queries) {
      seen.add(q.text);
      if (q.typo) continue;
      assert.ok(persona.seeds.some((s) => q.text.toLowerCase().includes(s.toLowerCase())), q.text);
    }
  }
  assert.ok(seen.size > 30, 'varied output');
  assert.throws(() => personaFromSeeds({ name: 'x', seeds: ['only one'] }), TemplateError);
});

test('persona validation catches structural mistakes', () => {
  const base = personaFromSeeds({ name: 'ok', seeds: ['aa bb', 'cc dd'] });
  const broken = structuredClone(base);
  broken.topics[0].templates.discover = ['{missing} thing'];
  assert.match(validatePersona(broken).errors.join(), /unknown \{missing\}/);
  const dup = structuredClone(base);
  dup.topics.push(structuredClone(dup.topics[0]));
  assert.match(validatePersona(dup).errors.join(), /duplicate topic/);
  const related = structuredClone(base);
  related.topics[0].related = { nowhere: 1 };
  assert.match(validatePersona(related).errors.join(), /does not exist/);
  assert.equal(validatePersona(null).ok, false);
  assert.equal(validatePersona({ ...base, id: 'Has Spaces' }).ok, false);
  const reserved = structuredClone(base);
  reserved.slots.year = ['1999'];
  assert.equal(validatePersona(reserved).ok, false, 'global slot names are reserved');
});

test('persona choice is sticky but spreads usage, and respects settings', () => {
  const settings = sanitizeSettings({ personas: { espresso: { enabled: false }, botanist: { weight: 4 } } });
  const candidates = enabledPersonas(settings);
  assert.equal(candidates.some((c) => c.persona.id === 'espresso'), false);
  const rng = new Rng(17);
  let stuck = 0;
  for (let i = 0; i < 2000; i++) if (pickPersona(candidates, { lastPersonaId: 'astronomer', streak: 1 }, rng).id === 'astronomer') stuck++;
  assert.ok(stuck / 2000 > 0.45, 'keeps the current persona about half the time');
  let after = 0;
  for (let i = 0; i < 2000; i++) if (pickPersona(candidates, { lastPersonaId: 'astronomer', streak: 3 }, rng).id === 'astronomer') after++;
  assert.ok(after / 2000 < 0.2, 'a long streak ends');
  const counts = {};
  for (let i = 0; i < 4000; i++) {
    const id = pickPersona(candidates, {}, rng).id;
    counts[id] = (counts[id] ?? 0) + 1;
  }
  assert.ok(counts.botanist > 2 * counts.astronomer, 'weights apply');
  assert.equal(pickPersona([], {}, rng), null);
});

test('local refiners can rewrite queries, with validation and fallbacks', async () => {
  const persona = BUILTIN_PERSONAS[0];
  const plan = () => ({ queries: [{ text: 'cap rate trends', stage: 'discover', topicLabel: 'Market' }, { text: 'noi vs cash flow', stage: 'compare', topicLabel: 'Market' }] });
  const seen = [];
  const off = registerQueryRefiner(async ({ query, history }) => {
    seen.push(history.length);
    return `${query} 2026\nignored second line`;
  });
  const refined = await refineSession(plan(), persona);
  off();
  assert.deepEqual(refined.queries.map((q) => q.text), ['cap rate trends 2026', 'noi vs cash flow 2026']);
  assert.ok(refined.queries.every((q) => q.refined));
  assert.deepEqual(seen, [0, 1], 'refiners see the session so far');

  const offBlocked = registerQueryRefiner(async () => 'cocaine prices');
  const offThrow = registerQueryRefiner(async () => {
    throw new Error('model crashed');
  });
  const offSlow = registerQueryRefiner(() => new Promise(() => {}));
  const kept = await refineSession(plan(), persona, { isBlocked, timeoutMs: 20 });
  offBlocked();
  offThrow();
  offSlow();
  assert.deepEqual(kept.queries.map((q) => q.text), ['cap rate trends', 'noi vs cash flow']);

  const untouched = plan();
  assert.equal(await refineSession(untouched, persona), untouched, 'no refiners: plan returned as is');
});

test('zero-leak: extension code never opens network connections itself', async () => {
  const root = new URL('../extension/', import.meta.url);
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
      if (entry.isDirectory()) await walk(url);
      else if (/\.(m?js|html)$/.test(entry.name)) files.push(url);
    }
  };
  await walk(root);
  assert.ok(files.length > 20);
  const NETWORK = /\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket|EventSource\s*\(|sendBeacon|importScripts\s*\(|new\s+Image\s*\(|<script[^>]+src=["']https?:|<link[^>]+href=["']https?:/;
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, NETWORK, `${file.pathname.split('/extension/')[1]} uses a network API`);
    // Name lookups only in lib/uncloak.js: for requests the browser sends directly, which it looks up itself anyway.
    if (!file.pathname.endsWith('/extension/lib/uncloak.js')) assert.doesNotMatch(code, /\bdns\.resolve\s*\(/, `${file.pathname.split('/extension/')[1]} looks names up`);
    // fetch only in lib/localModel.js, which asks a model on this computer and refuses
    // every other address before a request is made (test/localModel.test.mjs).
    if (!file.pathname.endsWith('/extension/lib/localModel.js')) assert.doesNotMatch(code, /\bfetch\b/, `${file.pathname.split('/extension/')[1]} mentions fetch`);
  }
});
