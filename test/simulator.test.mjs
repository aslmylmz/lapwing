import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installMock, createHistory } from './helpers/chrome-mock.mjs';
import { Rng } from '../extension/lib/rng.js';
import * as store from '../extension/lib/store.js';
import { emptyMetrics, recordUserSearch } from '../extension/lib/metrics.js';
import { BUILTIN_ENGINES } from '../extension/lib/engines.js';
import {
  chooseEngine,
  retryPendingScrub,
  isUserNavigation,
  clearBackoff,
  handover,
  engineStatus,
  noteLayout,
  preferSteady,
  clearLayoutFlag,
} from '../extension/lib/simulator.js';
import { sanitizeSettings } from '../extension/lib/settings.js';
import { STOP_REASONS, stopReason } from '../extension/lib/reasons.js';

const engines = [BUILTIN_ENGINES.google, BUILTIN_ENGINES.bing, BUILTIN_ENGINES.duckduckgo];
let mock;
beforeEach(() => {
  mock = installMock();
});

test('decoys follow the engine the user just searched on', () => {
  const rng = new Rng(1);
  const now = Date.now();
  const sched = { burstEngine: 'bing', burstUntil: now + 60_000 };
  let bing = 0;
  for (let i = 0; i < 4000; i++) if (chooseEngine(engines, { metrics: null, sched, rng, now }).id === 'bing') bing++;
  assert.ok(bing / 4000 > 0.8, `burst engine chosen ${bing}/4000`);
  // After the burst window, the choice falls back to overall affinity.
  let expired = 0;
  for (let i = 0; i < 4000; i++) if (chooseEngine(engines, { metrics: null, sched, rng, now: now + 120_000 }).id === 'bing') expired++;
  assert.ok(Math.abs(expired / 4000 - 1 / 3) < 0.04, `uniform without affinity: ${expired}/4000`);
  assert.equal(chooseEngine([], { rng }), null);
});

test('engine choice mirrors where the user really searches', () => {
  const rng = new Rng(2);
  let m = emptyMetrics();
  for (let i = 0; i < 30; i++) m = recordUserSearch(m, 'google');
  const counts = {};
  for (let i = 0; i < 6000; i++) {
    const id = chooseEngine(engines, { metrics: m, sched: null, rng }).id;
    counts[id] = (counts[id] ?? 0) + 1;
  }
  assert.ok(counts.google > 2 * counts.bing, JSON.stringify(counts));
  assert.ok(counts.bing > 600 && counts.duckduckgo > 600, 'other engines still get some decoys');
});

test('pending history scrubs are retried until their own deadline, then dropped', async () => {
  const now = Date.now();
  const history = createHistory([
    { url: 'https://late.example/a', visitTime: now - 60_000 },
    { url: 'https://expired.example/', visitTime: now - 3 * 3_600_000 },
  ]);
  installMock({ history });
  await store.set(store.KEYS.pendingScrub, [
    { url: 'https://late.example/a', t: now - 61_000, until: now + 3_600_000 },
    { url: 'https://expired.example/', t: now - 3 * 3_600_000, until: now - 1 },
  ]);
  const result = await retryPendingScrub(now);
  assert.equal(result.urlsDeleted, 1);
  assert.deepEqual(history.calls, [['deleteUrl', 'https://late.example/a']], 'expired entries are not touched');
  assert.deepEqual(await store.get(store.KEYS.pendingScrub), []);
  const metrics = await store.get(store.KEYS.metrics);
  assert.deepEqual(metrics.history, { urlsDeleted: 1, visitsDeleted: 1 });

  // A failing deletion stays queued, but never past its original deadline.
  const failing = {
    getVisits: async () => [{ visitTime: now - 1000 }],
    deleteUrl: async () => {
      throw new Error('busy');
    },
    deleteRange: async () => {},
  };
  installMock({ history: failing });
  const deadline = now + 600_000;
  await store.set(store.KEYS.pendingScrub, [{ url: 'https://busy.example/', t: now - 1000, until: deadline }]);
  await retryPendingScrub(now);
  assert.deepEqual(await store.get(store.KEYS.pendingScrub), [{ url: 'https://busy.example/', t: now - 1000, until: deadline }]);
  await retryPendingScrub(deadline + 1);
  assert.deepEqual(await store.get(store.KEYS.pendingScrub), []);
  assert.equal(await retryPendingScrub(now), null, 'nothing pending');
});

test('the user navigating the decoy tab is told apart from the session’s own navigations', () => {
  const nav = (transitionType, transitionQualifiers = []) => ({ transitionType, transitionQualifiers });
  // The session's own: links, form submits, redirects (always awaited, but not user types anyway).
  for (const d of [nav('link'), nav('form_submit'), nav('link', ['client_redirect']), nav('link', ['server_redirect'])]) {
    assert.equal(isUserNavigation(d, false), false, JSON.stringify(d));
    assert.equal(isUserNavigation(d, true), false, JSON.stringify(d));
  }
  // The address bar always means the user, even while the session waits for a load of its own.
  assert.equal(isUserNavigation(nav('typed', ['from_address_bar']), true), true);
  assert.equal(isUserNavigation(nav('link', ['from_address_bar']), true), true);
  // Typed, bookmark, reload, back/forward: the user's when the session is not navigating.
  for (const d of [nav('typed'), nav('auto_bookmark'), nav('generated'), nav('keyword'), nav('reload'), nav('link', ['forward_back'])]) {
    assert.equal(isUserNavigation(d, false), true, JSON.stringify(d));
    assert.equal(isUserNavigation(d, true), false, `${JSON.stringify(d)} while expecting`);
  }
  assert.equal(isUserNavigation({ transitionType: 'typed' }, false), true, 'no qualifiers list (Firefox) is fine');
});

test('"Resume now" lifts a CAPTCHA pause but keeps the strike count', async () => {
  const settings = sanitizeSettings({});
  const now = Date.now();
  await store.set(store.KEYS.engineHealth, { google: { strikes: 2, lastCaptchaAt: now - 1000, backoffUntil: now + 3_600_000 } });
  assert.ok((await engineStatus(settings, now)).find((e) => e.id === 'google').backoffUntil);
  assert.equal(await clearBackoff('google'), true);
  const health = await store.get(store.KEYS.engineHealth);
  assert.equal(health.google.backoffUntil, null);
  assert.equal(health.google.strikes, 2, 'the next CAPTCHA still pauses longer');
  assert.equal((await engineStatus(settings, now)).find((e) => e.id === 'google').backoffUntil, null);
  assert.equal(await clearBackoff('google'), false, 'nothing to lift');
  assert.equal(await clearBackoff('bing'), false);
});

test('a handover from a tab that is not the decoy tab changes nothing; from a left decoy tab, lets it go', async () => {
  const updates = [];
  mock.tabs = { async update(id, props) { updates.push([id, props]); return {}; }, async ungroup(id) { updates.push([id, 'ungroup']); } };
  assert.equal(await handover(null), false);
  await store.set(store.KEYS.decoyTab, { tabId: 7, groupId: 3, surface: 'tab', leftOn: 'https://www.bing.com/search?q=x' });
  assert.equal(await handover(99), false);
  assert.ok(await store.get(store.KEYS.decoyTab), 'another tab cannot release the decoy tab');
  assert.equal(await handover(7), false, 'no session was running');
  assert.equal(await store.get(store.KEYS.decoyTab, null), null, 'the tab is the user’s now');
  assert.deepEqual(updates, [[7, { muted: false }], [7, 'ungroup']]);
});

test('every stop reason the simulator records has words', () => {
  for (const why of ['captcha', 'user-takeover', 'paused', 'stopped', 'tab-closed', 'tab-frozen', 'network', 'consent', 'interrupted', 'timeout']) {
    assert.ok(STOP_REASONS[why], why);
  }
  assert.equal(stopReason({ outcome: 'completed', why: null }), null);
  assert.equal(stopReason({ outcome: 'aborted', why: 'tab-frozen' }), STOP_REASONS['tab-frozen']);
  assert.match(stopReason({ outcome: 'aborted', why: 'Something odd' }), /^stopped: Something odd$/);
});

test('two sessions in a row without a single result flag an engine whose layout changed', async () => {
  const settings = sanitizeSettings({});
  const now = Date.now();
  const empty = { engineId: 'google', serps: 4, serpsWithResults: 0 };
  await noteLayout({ engineId: 'google', serps: 1, serpsWithResults: 0 }, now); // one page: too little to judge
  assert.equal((await store.get(store.KEYS.engineHealth, {})).google, undefined);
  await noteLayout(empty, now);
  assert.equal((await engineStatus(settings, now)).find((e) => e.id === 'google').layoutChanged, false, 'one empty session is not enough');
  await noteLayout(empty, now);
  assert.equal((await engineStatus(settings, now)).find((e) => e.id === 'google').layoutChanged, true);

  // Other engines first, for a day; the flagged one only when nothing else can be used.
  const health = await store.get(store.KEYS.engineHealth);
  const google = { id: 'google' };
  const bing = { id: 'bing' };
  assert.deepEqual(preferSteady([google, bing], health, now + 1000), [bing]);
  assert.deepEqual(preferSteady([google], health, now + 1000), [google], 'searches there still add noise');
  assert.deepEqual(preferSteady([google, bing], health, now + 25 * 3_600_000), [google, bing], 'tried again after a day');

  // A session with results clears it; so does "Try again".
  await noteLayout({ engineId: 'google', serps: 3, serpsWithResults: 1 }, now);
  assert.equal((await engineStatus(settings, now)).find((e) => e.id === 'google').layoutChanged, false);
  await noteLayout(empty, now);
  await noteLayout(empty, now);
  assert.equal(await clearLayoutFlag('google'), true);
  assert.equal((await engineStatus(settings, now)).find((e) => e.id === 'google').layoutChanged, false);
  assert.equal(await clearLayoutFlag('google'), false, 'nothing to clear');
});
