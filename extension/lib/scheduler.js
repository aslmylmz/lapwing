/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Manifest V3 resilient scheduler.
 *
 * Legacy TrackMeNot chained window.setTimeout() calls in a persistent
 * background page with a near-uniform delay: a metronome, easy to filter,
 * and a design that cannot work in MV3, where the service worker is killed
 * after ~30 s idle. Here:
 *
 *   - The next session time is sampled from a non-homogeneous, self-exciting
 *     point process (a Hawkes process with a circadian baseline):
 *
 *         lambda(t) = gate(t) * ( mu * c(t) + sum_i alpha_i * exp(-beta (t - t_i)) )
 *
 *     c(t) is a 24-hour activity profile (mean 1; quiet at night, busier in
 *     the evening, shifted later at weekends). Every decoy session adds a
 *     small excitation (bursts of related activity); every real user search
 *     adds a larger one, so decoys cluster around real searches, the
 *     modern form of TrackMeNot's "burst mode". gate(t) is 1 when the user
 *     is active, 0.2 when idle and 0 when the screen is locked.
 *   - After a session, with some probability the process goes dormant for a
 *     bounded-Pareto (heavy-tailed) period: the long natural gaps of a real
 *     person who walked away.
 *   - Sampling uses Ogata's thinning algorithm (exact for this intensity).
 *   - Hard hourly and daily caps bound the load regardless of randomness.
 *   - State lives in storage.local and the wake-up is a chrome.alarms alarm,
 *     so nothing depends on the worker staying alive.
 */

import { api } from './api.js';
import * as store from './store.js';
import { KEYS } from './store.js';
import { INTENSITY } from './settings.js';
import { rng as defaultRng } from './rng.js';

export const ALARM_SESSION = 'tmn:session';
export const ALARM_WATCHDOG = 'tmn:watchdog';
export const ALARM_MAINTENANCE = 'tmn:maintenance';

export const HOUR = 3_600_000;
const MIN_GAP_MS = 90_000;
const HORIZON_MS = 12 * HOUR;
const EXCITATION_HALF_LIFE_MS = 15 * 60_000;
export const BETA = Math.LN2 / EXCITATION_HALF_LIFE_MS; // per ms
const BURST_WINDOW_MS = 30 * 60_000;
const DORMANCY_MIN_MS = 20 * 60_000;
const DORMANCY_MAX_MS = 8 * HOUR;
const DORMANCY_ALPHA = 1.2;
const IDLE_RUN_PROBABILITY = 0.35;

// Relative search activity by local hour of day, normalised to mean 1 below.
const RAW_CIRCADIAN = [
  0.12, 0.07, 0.04, 0.03, 0.03, 0.06, 0.2, 0.55, 0.95, 1.2, 1.35, 1.4,
  1.35, 1.35, 1.4, 1.4, 1.35, 1.3, 1.3, 1.45, 1.55, 1.45, 1.05, 0.55,
];
const MEAN = RAW_CIRCADIAN.reduce((a, b) => a + b, 0) / RAW_CIRCADIAN.length;
export const CIRCADIAN = Object.freeze(RAW_CIRCADIAN.map((v) => v / MEAN));
export const CIRCADIAN_MAX = Math.max(...CIRCADIAN);

export const DEFAULT_SCHED = Object.freeze({
  nextAt: null,
  kind: null, // 'arrival' | 'recheck'
  reason: null,
  excitation: { value: 0, at: 0 },
  starts: [], // session start times (last ~25 h) for caps
  lastSessionEnd: null,
  dormantUntil: null,
  burstEngine: null,
  burstUntil: null,
  idleState: 'active',
});

/** Circadian activity multiplier at time t (local time, linear interpolation). */
export function circadian(t) {
  const d = new Date(t);
  const weekend = d.getDay() === 0 || d.getDay() === 6;
  const hour = (d.getHours() + d.getMinutes() / 60 - (weekend ? 1.25 : 0) + 24) % 24;
  const i = Math.floor(hour);
  const f = hour - i;
  return CIRCADIAN[i] * (1 - f) + CIRCADIAN[(i + 1) % 24] * f;
}

export function activityGate(idleState, respectIdle = true) {
  if (!respectIdle) return 1;
  if (idleState === 'locked') return 0;
  if (idleState === 'idle') return 0.2;
  return 1;
}

export function excitationAt(excitation, t) {
  if (!excitation?.value) return 0;
  return excitation.value * Math.exp(-BETA * Math.max(0, t - excitation.at));
}

export function addExcitation(excitation, t, amount) {
  return { value: excitationAt(excitation, t) + amount, at: t };
}

/** Process parameters for an intensity preset (rates in events per ms). */
export function processParams(intensity) {
  const preset = INTENSITY[intensity] ?? INTENSITY.balanced;
  const mean = preset.sessionsPerHour / HOUR;
  return {
    ...preset,
    // A stationary Hawkes process has mean mu / (1 - n): pick mu so the
    // long-run session rate matches the preset.
    mu: mean * (1 - preset.branching),
    // Jump sizes whose integrals equal the expected number of triggered sessions.
    alphaSelf: preset.branching * BETA,
    alphaUser: preset.userSearchBoost * BETA,
  };
}

export function intensityAt(t, state, { mu, gate }) {
  return gate * (mu * circadian(t) + excitationAt(state.excitation, t));
}

/**
 * Ogata thinning: next event time after `from`, or a recheck time at the
 * horizon if none occurs in it. Returns null when the gate is closed.
 */
export function sampleNextArrival(from, state, { mu, gate }, rng = defaultRng, horizonMs = HORIZON_MS) {
  if (!(gate > 0)) return null;
  const end = from + horizonMs;
  let t = from;
  for (let guard = 0; guard < 100_000; guard++) {
    // Excitation only decays, so the bound at t holds for every later time.
    const bound = gate * (mu * CIRCADIAN_MAX + excitationAt(state.excitation, t));
    if (!(bound > 0)) return null;
    t += rng.exponential(bound);
    if (t >= end) return { at: end, kind: 'recheck' };
    if (rng.random() * bound <= intensityAt(t, state, { mu, gate })) return { at: t, kind: 'arrival' };
  }
  return { at: end, kind: 'recheck' };
}

/** Push `t` later until the hourly/daily caps and minimum gap are respected. */
export function applyCaps(t, starts, { maxPerHour, maxPerDay }, rng = defaultRng) {
  const sorted = [...starts].sort((a, b) => a - b);
  let at = t;
  for (let guard = 0; guard < 50; guard++) {
    const inHour = sorted.filter((s) => s > at - HOUR && s <= at);
    if (inHour.length >= maxPerHour) {
      at = inHour[0] + HOUR + rng.uniform(60_000, 15 * 60_000);
      continue;
    }
    const inDay = sorted.filter((s) => s > at - 24 * HOUR && s <= at);
    if (inDay.length >= maxPerDay) {
      at = inDay[0] + 24 * HOUR + rng.uniform(5 * 60_000, 60 * 60_000);
      continue;
    }
    break;
  }
  const last = sorted.at(-1);
  if (last !== undefined) at = Math.max(at, last + MIN_GAP_MS);
  return at;
}

export function sessionsInLast(starts, windowMs, now = Date.now()) {
  return starts.filter((s) => now - s < windowMs).length;
}

/* ------------------------------------------------------------------ */
/* Persistent scheduling                                                */
/* ------------------------------------------------------------------ */

export const getState = () => store.get(KEYS.sched, DEFAULT_SCHED);

/**
 * Sample the next session and arm the alarm. Safe to call at any time
 * (startup, settings change, idle-state change, after a session).
 */
export async function reschedule(settings, { reason = 'reschedule', now = Date.now(), rng = defaultRng } = {}) {
  if (!settings.enabled) {
    await api.alarms.clear(ALARM_SESSION);
    await store.update(KEYS.sched, (s) => ({ ...s, nextAt: null, kind: null, reason: 'paused' }), DEFAULT_SCHED);
    return null;
  }
  const params = processParams(settings.intensity);
  return store.update(
    KEYS.sched,
    async (state) => {
      const s = { ...DEFAULT_SCHED, ...state };
      const gate = activityGate(s.idleState, settings.respectIdle);
      const start = Math.max(now, s.dormantUntil ?? 0, (s.lastSessionEnd ?? 0) + MIN_GAP_MS);
      const sample = sampleNextArrival(start, s, { mu: params.mu, gate }, rng);
      if (!sample) {
        await api.alarms.clear(ALARM_SESSION);
        return { ...s, nextAt: null, kind: null, reason: 'waiting-for-activity' };
      }
      const at = sample.kind === 'arrival' ? applyCaps(sample.at, s.starts, params, rng) : sample.at;
      await api.alarms.create(ALARM_SESSION, { when: Math.max(at, Date.now() + 1000) });
      return { ...s, nextAt: at, kind: sample.kind, reason };
    },
    DEFAULT_SCHED,
  );
}

/** Make sure an alarm exists for the persisted schedule (alarms can be lost on restart). */
export async function ensureArmed(settings, opts = {}) {
  if (!settings.enabled) return reschedule(settings, opts);
  const [alarm, state] = await Promise.all([api.alarms.get(ALARM_SESSION), getState()]);
  if (alarm && state.nextAt) return state.nextAt;
  if (state.nextAt && state.nextAt > Date.now()) {
    await api.alarms.create(ALARM_SESSION, { when: state.nextAt });
    return state.nextAt;
  }
  return reschedule(settings, { ...opts, reason: 'rearm' });
}

/**
 * Decide, at alarm time, whether to run now. Conditions may have changed
 * since the time was sampled (screen locked, caps hit, a recheck alarm).
 */
export async function gate(settings, { now = Date.now(), rng = defaultRng } = {}) {
  if (!settings.enabled) return { run: false, why: 'paused' };
  const s = { ...DEFAULT_SCHED, ...(await getState()) };
  if (s.kind === 'recheck') return { run: false, why: 'recheck' };
  if (s.dormantUntil && s.dormantUntil > now) return { run: false, why: 'dormant' };
  const params = processParams(settings.intensity);
  if (sessionsInLast(s.starts, HOUR, now) >= params.maxPerHour) return { run: false, why: 'hourly-cap' };
  if (sessionsInLast(s.starts, 24 * HOUR, now) >= params.maxPerDay) return { run: false, why: 'daily-cap' };
  const g = activityGate(s.idleState, settings.respectIdle);
  if (g === 0) return { run: false, why: 'locked' };
  if (g < 1 && !rng.chance(IDLE_RUN_PROBABILITY)) return { run: false, why: 'idle' };
  return { run: true, why: 'scheduled' };
}

export async function noteSessionStart(settings, { now = Date.now() } = {}) {
  const params = processParams(settings.intensity);
  await store.update(
    KEYS.sched,
    (s) => ({
      ...DEFAULT_SCHED,
      ...s,
      starts: [...(s.starts ?? []).filter((t) => now - t < 25 * HOUR), now],
      excitation: addExcitation(s.excitation, now, params.alphaSelf),
      nextAt: null,
    }),
    DEFAULT_SCHED,
  );
}

export async function noteSessionEnd(settings, { now = Date.now(), rng = defaultRng } = {}) {
  const params = processParams(settings.intensity);
  await store.update(
    KEYS.sched,
    (s) => {
      const dormant = rng.chance(params.dormancyChance)
        ? now + rng.boundedPareto(DORMANCY_MIN_MS, DORMANCY_MAX_MS, DORMANCY_ALPHA)
        : null;
      return { ...DEFAULT_SCHED, ...s, lastSessionEnd: now, dormantUntil: dormant };
    },
    DEFAULT_SCHED,
  );
  return reschedule(settings, { reason: 'after-session', now, rng });
}

/** A real user search: excite the process (burst) and break any dormancy. */
export async function noteUserSearch(settings, engineId, { now = Date.now(), rng = defaultRng } = {}) {
  if (!settings.enabled || !settings.burstOnUserSearch) return null;
  const params = processParams(settings.intensity);
  await store.update(
    KEYS.sched,
    (s) => ({
      ...DEFAULT_SCHED,
      ...s,
      excitation: addExcitation(s.excitation, now, params.alphaUser),
      burstEngine: engineId,
      burstUntil: now + BURST_WINDOW_MS,
      dormantUntil: null,
    }),
    DEFAULT_SCHED,
  );
  // By memorylessness, resampling from "now" with the raised intensity is exact.
  return reschedule(settings, { reason: 'user-search', now, rng });
}

export async function noteIdleState(settings, idleState, opts = {}) {
  const previous = (await getState()).idleState;
  await store.update(KEYS.sched, (s) => ({ ...DEFAULT_SCHED, ...s, idleState }), DEFAULT_SCHED);
  if (previous !== idleState) return reschedule(settings, { ...opts, reason: `idle:${idleState}` });
  return null;
}

/** Expected decoy queries per active hour for a preset (for the UI). */
export function expectedQueriesPerHour(intensity, queriesPerSession = 4) {
  const p = INTENSITY[intensity] ?? INTENSITY.balanced;
  return p.sessionsPerHour * queriesPerSession * (1 - p.dormancyChance * 0.5);
}
