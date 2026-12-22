import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installMock } from './helpers/chrome-mock.mjs';
import { Rng } from '../extension/lib/rng.js';
import { INTENSITY, sanitizeSettings } from '../extension/lib/settings.js';
import * as store from '../extension/lib/store.js';
import {
  ALARM_SESSION,
  HOUR,
  CIRCADIAN,
  CIRCADIAN_MAX,
  circadian,
  activityGate,
  excitationAt,
  addExcitation,
  processParams,
  intensityAt,
  sampleNextArrival,
  applyCaps,
  sessionsInLast,
  reschedule,
  ensureArmed,
  gate,
  getState,
  noteSessionStart,
  noteSessionEnd,
  noteUserSearch,
  noteIdleState,
  expectedQueriesPerHour,
} from '../extension/lib/scheduler.js';

const MIN = 60_000;
const settings = (patch = {}) => sanitizeSettings({ enabled: true, ...patch });

/** A local-time timestamp on the first weekday (Mon-Fri) at or after the given date. */
function weekdayAt(hour, minute = 0) {
  const d = new Date(2026, 2, 2, hour, minute); // 2 March 2026
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d.getTime();
}
function saturdayAt(hour, minute = 0) {
  const d = new Date(2026, 2, 2, hour, minute);
  while (d.getDay() !== 6) d.setDate(d.getDate() + 1);
  return d.getTime();
}

let mock;
beforeEach(() => {
  mock = installMock();
});

test('the circadian profile has mean 1 and follows local time', () => {
  const avg = CIRCADIAN.reduce((a, b) => a + b, 0) / 24;
  assert.ok(Math.abs(avg - 1) < 1e-12);
  assert.equal(CIRCADIAN_MAX, Math.max(...CIRCADIAN));
  assert.ok(Math.abs(circadian(weekdayAt(14)) - CIRCADIAN[14]) < 1e-12);
  // Linear interpolation between hours.
  assert.ok(Math.abs(circadian(weekdayAt(14, 30)) - (CIRCADIAN[14] + CIRCADIAN[15]) / 2) < 1e-12);
  // Night is much quieter than the evening peak.
  assert.ok(circadian(weekdayAt(3)) < 0.1 * circadian(weekdayAt(20)));
  // Weekends run 1h15 later: Saturday 10:15 behaves like a weekday 9:00.
  assert.ok(Math.abs(circadian(saturdayAt(10, 15)) - CIRCADIAN[9]) < 1e-12);
});

test('the activity gate closes when locked and throttles when idle', () => {
  assert.equal(activityGate('active'), 1);
  assert.equal(activityGate('idle'), 0.2);
  assert.equal(activityGate('locked'), 0);
  assert.equal(activityGate('locked', false), 1);
});

test('excitation decays with a 15-minute half-life and accumulates', () => {
  const e = { value: 2, at: 0 };
  assert.ok(Math.abs(excitationAt(e, 15 * MIN) - 1) < 1e-9);
  assert.ok(Math.abs(excitationAt(e, 30 * MIN) - 0.5) < 1e-9);
  assert.equal(excitationAt(e, -5), 2, 'never grows backwards in time');
  assert.equal(excitationAt(null, 10), 0);
  const added = addExcitation(e, 15 * MIN, 3);
  assert.deepEqual(added, { value: 4, at: 15 * MIN });
});

test('process parameters reproduce each preset as a stationary Hawkes rate', () => {
  for (const [name, preset] of Object.entries(INTENSITY)) {
    const p = processParams(name);
    const stationary = p.mu / (1 - preset.branching);
    assert.ok(Math.abs(stationary * HOUR - preset.sessionsPerHour) < 1e-9, name);
    assert.ok(p.alphaSelf > 0 && p.alphaUser > p.alphaSelf, `${name}: user searches excite more than decoys`);
  }
  assert.equal(processParams('nonsense').sessionsPerHour, INTENSITY.balanced.sessionsPerHour);
  assert.ok(expectedQueriesPerHour('aggressive') > expectedQueriesPerHour('balanced'));
  assert.ok(expectedQueriesPerHour('balanced') > expectedQueriesPerHour('low'));
});

test('thinning returns null when the gate is closed and rechecks at the horizon', () => {
  const rng = new Rng(5);
  const state = { excitation: { value: 0, at: 0 } };
  assert.equal(sampleNextArrival(0, state, { mu: 1 / HOUR, gate: 0 }, rng), null);
  const tiny = sampleNextArrival(0, state, { mu: 1e-15, gate: 1 }, rng, HOUR);
  assert.deepEqual(tiny, { at: HOUR, kind: 'recheck' });
});

/** Simulate the process the way the extension uses it (rechecks continue from the horizon). */
function simulate({ intensity, days, seed, selfExcite = true, start = weekdayAt(0) }) {
  const rng = new Rng(seed);
  const params = processParams(intensity);
  const end = start + days * 24 * HOUR;
  const state = { excitation: { value: 0, at: start } };
  const arrivals = [];
  let t = start;
  while (t < end) {
    const s = sampleNextArrival(t, state, { mu: params.mu, gate: 1 }, rng);
    t = s.at;
    if (s.kind !== 'arrival' || t >= end) continue;
    arrivals.push(t);
    if (selfExcite) state.excitation = addExcitation(state.excitation, t, params.alphaSelf);
  }
  return arrivals;
}

test('without excitation the arrivals are a circadian Poisson process at rate mu', () => {
  const days = 60;
  const params = processParams('balanced');
  const arrivals = simulate({ intensity: 'balanced', days, seed: 9, selfExcite: false });
  const expected = params.mu * days * 24 * HOUR;
  assert.ok(Math.abs(arrivals.length - expected) / expected < 0.1, `${arrivals.length} vs ${expected.toFixed(0)}`);
  // Arrivals follow the daily profile: far more in the evening than at night.
  const byHour = new Array(24).fill(0);
  for (const t of arrivals) byHour[new Date(t).getHours()]++;
  assert.ok(byHour[20] > 8 * byHour[3], `evening ${byHour[20]} vs night ${byHour[3]}`);
});

test('the full Hawkes process matches each preset rate in the long run and is bursty', () => {
  for (const [intensity, seed] of [['low', 1], ['balanced', 2], ['aggressive', 3]]) {
    const days = 120;
    const arrivals = simulate({ intensity, days, seed });
    const rate = arrivals.length / (days * 24);
    const target = INTENSITY[intensity].sessionsPerHour;
    assert.ok(Math.abs(rate - target) / target < 0.15, `${intensity}: ${rate.toFixed(3)}/h vs ${target}/h`);
    // Bursts and idle gaps: inter-arrival times are over-dispersed relative
    // to a homogeneous Poisson process (coefficient of variation 1).
    const gaps = arrivals.slice(1).map((t, i) => t - arrivals[i]);
    const m = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - m) ** 2, 0) / gaps.length);
    assert.ok(sd / m > 1.1, `${intensity}: CV ${(sd / m).toFixed(2)}`);
  }
});

test('intensityAt combines baseline and excitation under the gate', () => {
  const t = weekdayAt(20);
  const state = { excitation: { value: 5 / HOUR, at: t } };
  const v = intensityAt(t, state, { mu: 1 / HOUR, gate: 0.2 });
  assert.ok(Math.abs(v - 0.2 * (circadian(t) / HOUR + 5 / HOUR)) < 1e-18);
});

test('caps push sessions past the hourly and daily limits and keep a minimum gap', () => {
  const rng = new Rng(4);
  const now = weekdayAt(12);
  const hourly = [now - 50 * MIN, now - 30 * MIN, now - 10 * MIN];
  const at = applyCaps(now, hourly, { maxPerHour: 3, maxPerDay: 100 }, rng);
  assert.ok(at >= hourly[0] + HOUR, 'waits until the oldest start leaves the hour');
  assert.ok(sessionsInLast(hourly, HOUR, at) < 3);

  const daily = Array.from({ length: 10 }, (_, i) => now - (23 - 2 * i) * HOUR);
  const at2 = applyCaps(now, daily, { maxPerHour: 10, maxPerDay: 10 }, rng);
  assert.ok(at2 >= daily[0] + 24 * HOUR);

  const gap = applyCaps(now, [now - 30_000], { maxPerHour: 10, maxPerDay: 100 }, rng);
  assert.ok(gap >= now - 30_000 + 90_000, 'minimum gap after the last start');
  assert.equal(applyCaps(now, [], { maxPerHour: 1, maxPerDay: 1 }, rng), now);
});

test('reschedule arms the alarm, and pausing clears it', async () => {
  const s = settings();
  const now = Date.now();
  const at = await reschedule(s, { now, rng: new Rng(1) });
  const state = await getState();
  assert.ok(state.nextAt >= now);
  assert.ok(['arrival', 'recheck'].includes(state.kind));
  const alarm = mock.alarms.alarms.get(ALARM_SESSION);
  assert.ok(alarm && alarm.when >= now, 'session alarm armed');
  assert.equal(at.nextAt, state.nextAt);

  await reschedule({ ...s, enabled: false });
  assert.equal(mock.alarms.alarms.has(ALARM_SESSION), false);
  assert.equal((await getState()).reason, 'paused');
});

test('a locked screen stops scheduling until activity returns', async () => {
  const s = settings();
  await noteIdleState(s, 'locked', { rng: new Rng(2) });
  let state = await getState();
  assert.equal(state.reason, 'waiting-for-activity');
  assert.equal(state.nextAt, null);
  assert.equal(mock.alarms.alarms.has(ALARM_SESSION), false);
  await noteIdleState(s, 'active', { rng: new Rng(2) });
  state = await getState();
  assert.equal(state.reason, 'idle:active');
  assert.ok(mock.alarms.alarms.has(ALARM_SESSION));
  // Repeating the same state does not resample.
  assert.equal(await noteIdleState(s, 'active'), null);
});

test('gate explains why a session should not run', async () => {
  const s = settings();
  const now = Date.now();
  assert.deepEqual(await gate({ ...s, enabled: false }), { run: false, why: 'paused' });

  await store.set(store.KEYS.sched, { kind: 'recheck' });
  assert.equal((await gate(s, { now })).why, 'recheck');

  await store.set(store.KEYS.sched, { kind: 'arrival', dormantUntil: now + HOUR });
  assert.equal((await gate(s, { now })).why, 'dormant');

  const starts = [now - 40 * MIN, now - 30 * MIN, now - 20 * MIN, now - 10 * MIN];
  await store.set(store.KEYS.sched, { kind: 'arrival', starts });
  assert.equal((await gate(s, { now })).why, 'hourly-cap');

  const day = Array.from({ length: 24 }, (_, i) => now - (i + 1) * 59 * MIN);
  await store.set(store.KEYS.sched, { kind: 'arrival', starts: day });
  assert.equal((await gate(s, { now })).why, 'daily-cap');

  await store.set(store.KEYS.sched, { kind: 'arrival', idleState: 'locked' });
  assert.equal((await gate(s, { now })).why, 'locked');
  assert.equal((await gate({ ...s, respectIdle: false }, { now })).run, true);

  await store.set(store.KEYS.sched, { kind: 'arrival', idleState: 'idle' });
  const idle = await Promise.all(Array.from({ length: 200 }, (_, i) => gate(s, { now, rng: new Rng(i) })));
  const ran = idle.filter((g) => g.run).length;
  assert.ok(ran > 40 && ran < 110, `idle runs ${ran}/200 (about 35%)`);

  await store.set(store.KEYS.sched, { kind: 'arrival' });
  assert.deepEqual(await gate(s, { now }), { run: true, why: 'scheduled' });
});

test('session start and end update caps, excitation and dormancy', async () => {
  const s = settings();
  const now = Date.now();
  await noteSessionStart(s, { now });
  let state = await getState();
  assert.deepEqual(state.starts, [now]);
  assert.ok(state.excitation.value > 0);
  assert.equal(state.nextAt, null);

  // With dormancy forced on, the next session waits at least 20 minutes.
  const always = { chance: () => true, boundedPareto: (lo) => lo + 1000, exponential: () => 1, random: () => 0 };
  await noteSessionEnd(s, { now, rng: always });
  state = await getState();
  assert.equal(state.lastSessionEnd, now);
  assert.ok(state.dormantUntil >= now + 20 * MIN);
  assert.ok(state.nextAt >= state.dormantUntil);
});

test('a real user search excites the process, breaks dormancy and marks the burst engine', async () => {
  const s = settings();
  const now = Date.now();
  await store.set(store.KEYS.sched, { dormantUntil: now + 5 * HOUR, excitation: { value: 0, at: 0 } });
  await noteUserSearch(s, 'bing', { now, rng: new Rng(8) });
  const state = await getState();
  assert.equal(state.dormantUntil, null);
  assert.equal(state.burstEngine, 'bing');
  assert.equal(state.burstUntil, now + 30 * MIN);
  assert.ok(state.excitation.value > 0);
  assert.equal(state.reason, 'user-search');
  assert.ok(state.nextAt < now + 5 * HOUR, 'dormancy no longer delays the next session');

  // Disabled burst mode leaves the schedule alone.
  const before = await getState();
  assert.equal(await noteUserSearch({ ...s, burstOnUserSearch: false }, 'google', { now }), null);
  assert.deepEqual(await getState(), before);
});

test('a user search makes the next decoy session come sooner on average', () => {
  const p = processParams('balanced');
  const t0 = weekdayAt(15);
  const waits = (excited) => {
    const rng = new Rng(excited ? 21 : 22);
    const out = [];
    for (let i = 0; i < 3000; i++) {
      const state = { excitation: excited ? { value: p.alphaUser, at: t0 } : { value: 0, at: t0 } };
      out.push(sampleNextArrival(t0, state, { mu: p.mu, gate: 1 }, rng).at - t0);
    }
    return out.sort((a, b) => a - b)[1500];
  };
  assert.ok(waits(true) < 0.5 * waits(false), 'median wait after a user search is much shorter');
});

test('ensureArmed restores a lost alarm from the persisted schedule', async () => {
  const s = settings();
  const future = Date.now() + 2 * HOUR;
  await store.set(store.KEYS.sched, { nextAt: future, kind: 'arrival' });
  assert.equal(mock.alarms.alarms.has(ALARM_SESSION), false);
  assert.equal(await ensureArmed(s), future);
  assert.equal(mock.alarms.alarms.get(ALARM_SESSION).when, future);

  // A stale nextAt in the past triggers a fresh sample instead.
  mock.alarms.alarms.clear();
  await store.set(store.KEYS.sched, { nextAt: Date.now() - HOUR, kind: 'arrival' });
  await ensureArmed(s, { rng: new Rng(3) });
  assert.equal((await getState()).reason, 'rearm');
  assert.ok(mock.alarms.alarms.has(ALARM_SESSION));
});
