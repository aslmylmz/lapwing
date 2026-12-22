import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../extension/lib/rng.js';
import { BUILTIN_ENGINES, customEngine } from '../extension/lib/engines.js';
import { BUILTIN_PERSONAS } from '../extension/lib/personas.js';
import { planSession } from '../extension/lib/queryEngine.js';
import {
  CTR_BY_POSITION,
  planClicks,
  organicResults,
  pickResult,
  pageDwellMs,
  readingPlan,
  serpPlan,
  keystrokePlan,
  keyHoldMs,
  applyKeystrokes,
  planDurationMs,
} from '../extension/lib/behavior.js';

const google = BUILTIN_ENGINES.google;
const median = (xs) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];

test('typing a reformulation always produces exactly the next query', () => {
  const rng = new Rng(1);
  const pairs = [
    ['ab cd', 'abXcd'], // regression: the space at the divergence point must not be kept
    ['best espresso machine', 'best espresso grinder'],
    ['best espresso', 'best espresso machine under 500'],
    ['cap rate trends', 'noi vs cash flow'],
    ['', 'first query'],
    ['same query', 'same query'],
    ['longer query text', 'longer'],
    ['a b c d', 'a b x'],
    [' leading', ' leading space'],
    ['sourdough 🍞 times', 'sourdough 🍞🥖 recipe'],
    ['istanbul ferry 🍞', 'istanbul ferry'],
    ['', 'İstanbul’da ılık ekmek 🍞'],
  ];
  for (const persona of BUILTIN_PERSONAS) {
    for (let seed = 0; seed < 15; seed++) {
      const qs = planSession(persona, { rng: new Rng(seed) }).queries.map((q) => q.text);
      for (let i = 1; i < qs.length; i++) pairs.push([qs[i - 1], qs[i]]);
    }
  }
  const alphabet = 'ab c';
  const random = (n) => Array.from({ length: n }, () => alphabet[rng.int(0, alphabet.length - 1)]).join('');
  for (let i = 0; i < 3000; i++) pairs.push([random(rng.int(0, 12)), random(rng.int(1, 12))]);
  for (const [prev, next] of pairs) {
    const plan = keystrokePlan(prev, next, rng, { slipChance: 0.2 });
    assert.equal(applyKeystrokes(prev, plan), next, `${JSON.stringify(prev)} -> ${JSON.stringify(next)}`);
    assert.equal(plan[0].type, 'focus');
    assert.equal(plan.at(-1).type, 'enter');
    assert.ok(plan.every((a) => a.delay >= 0 && a.delay <= 4000));
  }
});

test('reformulations edit the tail; unrelated queries are retyped', () => {
  const rng = new Rng(2);
  const tail = keystrokePlan('best espresso machine', 'best espresso grinder', rng, { slipChance: 0 });
  assert.equal(tail.some((a) => a.type === 'selectAll'), false);
  assert.equal(tail.filter((a) => a.type === 'backspace').length, 'machine'.length);
  assert.equal(tail.filter((a) => a.type === 'char').map((a) => a.ch).join(''), 'grinder');

  const retype = keystrokePlan('cap rate trends', 'noi vs cash flow', rng, { slipChance: 0 });
  assert.equal(retype[1].type, 'selectAll');
  assert.equal(retype.filter((a) => a.type === 'char').length, 'noi vs cash flow'.length);

  const timings = keystrokePlan('', 'a fairly long query to type out', rng, { slipChance: 0 })
    .filter((a) => a.type === 'char')
    .map((a) => a.delay);
  assert.ok(new Set(timings).size > 10, 'inter-key timing varies');
  assert.ok(median(timings) > 80 && median(timings) < 250, `median key delay ${median(timings)} ms`);
});

test('a character is one key press and one Backspace, however many code units it has', () => {
  const rng = new Rng(3);
  const typed = keystrokePlan('', 'ekmek 🍞 şu', rng, { slipChance: 0 }).filter((a) => a.type === 'char').map((a) => a.ch);
  assert.deepEqual(typed, ['e', 'k', 'm', 'e', 'k', ' ', '🍞', ' ', 'ş', 'u']);
  const edited = keystrokePlan('best bread 🍞🥖', 'best bread oven', rng, { slipChance: 0 });
  assert.equal(edited.filter((a) => a.type === 'backspace').length, 2);
});

test('a key is held for a moment, and is up again before the next one goes down', () => {
  const rng = new Rng(4);
  const usual = Array.from({ length: 2000 }, () => keyHoldMs(400, rng));
  assert.ok(usual.every((ms) => ms >= 35 && ms <= 190), `${Math.min(...usual)} to ${Math.max(...usual)} ms`);
  assert.ok(median(usual) > 70 && median(usual) < 100, `median ${median(usual)} ms`);
  assert.ok(new Set(usual).size > 50, 'never the same twice in a row for long');
  for (const next of [40, 60, 90]) for (let i = 0; i < 200; i++) assert.ok(keyHoldMs(next, rng) <= next * 0.6 + 1);
  assert.ok(keyHoldMs(undefined, rng) <= 190, 'the last key has none after it');
});

test('organic results: ads, engine links, downloads and plain http are dropped; redirects decoded', () => {
  const candidates = [
    { index: 0, href: 'https://www.googleadservices.com/pagead/aclk?sa=L&ai=x', text: 'Sponsored' },
    { index: 1, href: 'https://www.google.com/aclk?sa=l&ai=y', text: 'Ad' },
    { index: 2, href: 'https://www.google.com/url?q=https://example.com/a&sa=U', text: 'Example A' },
    { index: 3, href: 'https://example.org/b', text: 'Example B' },
    { index: 4, href: 'https://www.google.com/search?q=related', text: 'Related search' },
    { index: 5, href: 'https://maps.google.com/?q=x', text: 'Maps' },
    { index: 6, href: 'https://example.net/report.pdf', text: 'PDF' },
    { index: 7, href: 'http://plain.example/page', text: 'HTTP' },
    { index: 8, href: 'https://example.org/b', text: 'Duplicate' },
    { index: 9, href: 'https://www.linkedin.com/in/someone', text: 'Profile' },
    { index: 10, href: 'javascript:void(0)', text: 'JS' },
    { index: 11, href: 'https://www.youtube.com/watch?v=1', text: 'Video' },
  ];
  const out = organicResults(candidates, google, { denylist: ['linkedin.com'] });
  assert.deepEqual(out.map((r) => r.index), [2, 3, 9]);
  assert.deepEqual(out.map((r) => r.rank), [0, 1, 2]);
  assert.equal(out[0].dest, 'https://example.com/a');
  assert.equal(out[0].host, 'example.com');
  assert.deepEqual(out.map((r) => r.denied), [false, false, true]);

  const withHttp = organicResults(candidates, google, { allowHttp: true });
  assert.ok(withHttp.some((r) => r.index === 7), 'http allowed when the engine itself is http');
});

test('organic results on a generic (custom) engine skip same-site links', () => {
  const engine = customEngine({ id: 'custom-x', name: 'X', urlTemplate: 'https://search.example/find?q=%s' });
  const out = organicResults(
    [
      { index: 0, href: 'https://search.example/find?q=next', sameHost: true },
      { index: 1, href: 'https://search.example/about', sameHost: true },
      { index: 2, href: 'https://result.example/page', sameHost: false },
    ],
    engine,
  );
  assert.deepEqual(out.map((r) => r.index), [2]);
});

test('result choice is position-biased and never picks a denied site', () => {
  const rng = new Rng(3);
  const results = Array.from({ length: 10 }, (_, i) => ({ index: i, rank: i, denied: i === 0 }));
  const counts = new Array(10).fill(0);
  for (let i = 0; i < 20000; i++) counts[pickResult(results, rng).rank]++;
  assert.equal(counts[0], 0);
  assert.ok(counts[1] > counts[3] && counts[3] > counts[9], counts.join(','));
  const share = counts[1] / 20000;
  const expected = CTR_BY_POSITION[1] / CTR_BY_POSITION.slice(1).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(share - expected) < 0.02);
  assert.equal(pickResult([{ rank: 0, denied: true }], rng), null);
});

test('one or two click-throughs per session, favouring specific queries', () => {
  const rng = new Rng(4);
  const queries = [{ stage: 'discover' }, { stage: 'compare' }, { stage: 'specific' }, { stage: 'specific', typo: true }];
  const hits = new Array(4).fill(0);
  let twos = 0;
  for (let i = 0; i < 5000; i++) {
    const plan = planClicks(queries, { rng });
    assert.ok(plan.length >= 1 && plan.length <= 2);
    assert.deepEqual(plan, [...new Set(plan)].sort((a, b) => a - b));
    plan.forEach((i) => hits[i]++);
    if (plan.length === 2) twos++;
  }
  assert.ok(hits[2] > hits[0], 'specific beats discover');
  assert.ok(hits[3] < hits[2], 'typos are clicked less');
  assert.ok(Math.abs(twos / 5000 - 0.38) < 0.03);
  assert.deepEqual(planClicks(queries, { rng, enabled: false }), []);
  assert.deepEqual(planClicks([{ stage: 'discover' }], { rng, twoClickChance: 1 }), [0]);
});

test('dwell stays within 8-45 s and grows with page length', () => {
  const rng = new Rng(5);
  for (const words of [0, 50, 400, 2000, 20000]) {
    for (let i = 0; i < 400; i++) {
      const ms = pageDwellMs({ words }, { min: 8, max: 45 }, rng);
      assert.ok(ms >= 8000 && ms <= 45000, `${words} words: ${ms}`);
    }
  }
  const short = median(Array.from({ length: 801 }, () => pageDwellMs({ words: 80 }, {}, rng)));
  const long = median(Array.from({ length: 801 }, () => pageDwellMs({ words: 3000 }, {}, rng)));
  assert.ok(long > short * 1.8, `long page ${long} ms vs short page ${short} ms`);
  const custom = pageDwellMs({ words: 99999 }, { min: 20, max: 30 }, rng);
  assert.ok(custom >= 20000 && custom <= 30000);
});

test('reading plans fill the dwell and scroll within the page', () => {
  const rng = new Rng(6);
  let longPages = 0;
  let scrolledLong = 0;
  for (let i = 0; i < 400; i++) {
    const metrics = { viewportHeight: 800, scrollHeight: rng.pick([600, 900, 2400, 9000, 30000]), words: 1000 };
    const dwell = rng.int(8000, 45000);
    const steps = readingPlan(metrics, dwell, rng);
    const total = planDurationMs(steps);
    assert.ok(total >= dwell && total <= dwell + 1500, `plan ${total} ms for dwell ${dwell} ms`);
    let y = 0;
    const maxScroll = Math.max(0, metrics.scrollHeight - metrics.viewportHeight);
    for (const s of steps) {
      if (s.type !== 'scroll') continue;
      y += s.distance;
      assert.ok(y >= -1 && y <= maxScroll + 1, `scroll position ${y} of ${maxScroll}`);
      assert.ok(s.durationMs >= 180 && s.durationMs <= 1400);
    }
    if (metrics.scrollHeight >= 2400) {
      longPages++;
      if (steps.some((s) => s.type === 'scroll')) scrolledLong++;
    }
  }
  // Readers occasionally bounce without scrolling, but long pages almost always get scrolled.
  assert.ok(scrolledLong / longPages > 0.95, `${scrolledLong}/${longPages} long pages scrolled`);
});

test('results-page plan scrolls to the target, hovers, then clicks it', () => {
  const rng = new Rng(7);
  const results = Array.from({ length: 8 }, (_, i) => ({ index: i + 10, rank: i, top: 200 + i * 160 }));
  for (let i = 0; i < 200; i++) {
    const target = results[rng.int(0, 7)];
    const steps = serpPlan({ results, viewportHeight: 800, target, rng });
    assert.deepEqual(steps.at(-1), { type: 'click', index: target.index });
    assert.deepEqual(steps.at(-3), { type: 'hover', index: target.index });
    const scrolled = steps.filter((s) => s.type === 'scroll').reduce((a, s) => a + s.distance, 0);
    assert.ok(scrolled <= target.top, 'never scrolls past the target');
    const noClick = serpPlan({ results, viewportHeight: 800, target: null, rng });
    assert.equal(noClick.some((s) => s.type === 'click'), false);
  }
});
