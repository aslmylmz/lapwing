import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY,
  emptyMetrics,
  shannonEntropy,
  entropyReport,
  recordSession,
  recordUserSearch,
  userEngineAffinity,
  personaContext,
  topicUsage,
  decoyShare,
  prune,
} from '../extension/lib/metrics.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('Shannon entropy in bits', () => {
  assert.equal(shannonEntropy({}), 0);
  assert.equal(shannonEntropy({ a: 5 }), 0);
  assert.ok(close(shannonEntropy({ a: 1, b: 1 }), 1));
  assert.ok(close(shannonEntropy({ a: 2, b: 2, c: 2, d: 2 }), 2));
  assert.ok(close(shannonEntropy({ a: 1, b: 1, zero: 0, neg: -3 }), 1), 'non-positive counts ignored');
  // Skewed distributions have less entropy than even ones.
  assert.ok(shannonEntropy({ a: 9, b: 1 }) < shannonEntropy({ a: 5, b: 5 }));
});

test('entropy report: evenness against available topics, effective count, 7-day window', () => {
  const now = Date.now();
  const m = emptyMetrics(now);
  m.recentTopics = [
    [now - 1000, 'p:a'], [now - 1000, 'p:b'], [now - 1000, 'p:c'], [now - 1000, 'p:d'],
    [now - 8 * DAY, 'p:old'],
  ];
  const r = entropyReport(m, 16, now);
  assert.ok(close(r.bits, 2));
  assert.ok(close(r.maxBits, 4));
  assert.ok(close(r.normalized, 0.5));
  assert.ok(close(r.effective, 4));
  assert.equal(r.sample, 4);
  assert.equal(r.distinct, 4);
  const empty = entropyReport(emptyMetrics(now), 0, now);
  assert.deepEqual([empty.bits, empty.maxBits, empty.normalized, empty.effective], [0, 0, 0, 1]);
});

test('recordSession classifies outcomes and folds counters', () => {
  const t = Date.now();
  let m = emptyMetrics(t);
  m = recordSession(m, {
    outcome: 'completed', queriesDone: 4, clicks: 2, engineId: 'google', personaId: 'espresso',
    topics: ['machines', 'machines', 'grinders', 'technique'], endedAt: t, scrubbed: { urlsDeleted: 5, visitsDeleted: 7 },
  });
  m = recordSession(m, { outcome: 'aborted', queriesDone: 2, clicks: 0, engineId: 'bing', personaId: 'botanist', topics: ['ferns', 'ferns'], endedAt: t + 1 });
  m = recordSession(m, { outcome: 'aborted', queriesDone: 0, clicks: 0, engineId: 'bing', personaId: 'botanist', topics: [], endedAt: t + 2 });
  assert.deepEqual(m.sessions, { completed: 1, partial: 1, aborted: 1 });
  assert.equal(m.queries, 6);
  assert.equal(m.clicks, 2);
  assert.deepEqual(m.byEngine, { google: 4, bing: 2 });
  assert.deepEqual(m.byPersona, { espresso: 4, botanist: 2 });
  assert.equal(m.recentTopics.length, 6);
  assert.deepEqual(m.history, { urlsDeleted: 5, visitsDeleted: 7 });
  assert.equal(m.lastSessionAt, t + 2);
  assert.deepEqual(topicUsage(m, t + 3), { 'espresso:machines': 2, 'espresso:grinders': 1, 'espresso:technique': 1, 'botanist:ferns': 2 });
});

test('persona context reports the streak and recent usage', () => {
  const m = emptyMetrics(0);
  m.recentSessions = [[1, 'a'], [2, 'b'], [3, 'b'], [4, 'b']];
  assert.deepEqual(personaContext(m), { lastPersonaId: 'b', streak: 3, usage: { a: 1, b: 3 } });
  assert.deepEqual(personaContext(null), { lastPersonaId: null, streak: 0, usage: {} });
});

test('real searches are counted by engine only, and decoy share needs a real search', () => {
  const now = Date.now();
  let m = emptyMetrics(now);
  assert.equal(decoyShare(m, now), null);
  m = recordUserSearch(m, 'google', now);
  m = recordUserSearch(m, 'google', now);
  m = recordUserSearch(m, 'bing', now);
  assert.deepEqual(m.userSearches[0], [now, 'google'], 'only a timestamp and an engine id');
  assert.deepEqual(userEngineAffinity(m), { google: 2, bing: 1 });
  m.recentTopics = Array.from({ length: 9 }, () => [now, 'p:t']);
  assert.deepEqual(decoyShare(m, now), { real: 3, decoy: 9, share: 0.75, days: 7 });
  // Old real searches age out of the 14-day window.
  const later = recordUserSearch(m, 'bing', now + 15 * DAY);
  assert.equal(later.userSearches.length, 1);
});

/** A week at Aggressive: 60 sessions a day of 5 queries, and 30 real searches a day. */
function aweek(now, perDay = 300) {
  const m = emptyMetrics(now - 7 * DAY);
  const every = DAY / perDay;
  for (let t = now - 7 * DAY + 1; t <= now; t += every) m.recentTopics.push([Math.round(t), 'p:t']);
  for (let t = now - 7 * DAY + 1; t <= now; t += DAY / 30) m.userSearches.push([Math.round(t), 'google']);
  m.queries = m.recentTopics.length;
  return m;
}

test('a full week of decoys at the busiest setting is kept, so the share covers the same days as the real searches', () => {
  const now = Date.now();
  const m = prune(aweek(now), now);
  assert.equal(m.recentTopics.length, 2100);
  assert.equal(m.topicsFrom, undefined, 'nothing was dropped');
  assert.deepEqual(decoyShare(m, now), { real: 210, decoy: 2100, share: 2100 / 2310, days: 7 });
});

test('decoys dropped by an earlier version’s limit: real searches are counted over the days that are left', () => {
  const now = Date.now();
  // Earlier versions kept the last 600 only: two days of these, against seven days of real searches.
  const old = aweek(now);
  old.recentTopics = old.recentTopics.slice(-600);
  const m = prune(old, now);
  const share = decoyShare(m, now);
  assert.equal(share.days, 2);
  assert.equal(share.decoy, 600);
  assert.ok(share.real >= 59 && share.real <= 61, `real searches of two days, not seven: ${share.real}`);
  assert.ok(Math.abs(share.share - 10 / 11) < 0.01, `ten decoys to a real search: ${share.share}`);
  // As the days pass, the window fills up again and the mark stops mattering.
  const later = decoyShare(prune({ ...m, userSearches: [[now + 8 * DAY, 'google']] }, now + 8 * DAY), now + 8 * DAY);
  assert.equal(later.days, 7);
});

test('600 decoys that are all there ever were are not mistaken for a list cut short', () => {
  const now = Date.now();
  const m = aweek(now, 90);
  m.recentTopics = m.recentTopics.slice(0, 600);
  m.queries = 600;
  assert.equal(prune(m, now).topicsFrom, undefined);
  assert.equal(decoyShare(m, now).days, 7);
});

test('more decoys than fit: the oldest go, and the share counts from the oldest one left', () => {
  const now = Date.now();
  const m = prune(aweek(now, 500), now);
  assert.equal(m.recentTopics.length, 2500);
  assert.equal(m.topicsFrom, m.recentTopics[0][0]);
  assert.equal(decoyShare(m, now).days, 5);
});
