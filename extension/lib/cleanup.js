/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * "Wipe tracking cookies", all of it:
 *
 *   cookies       go at once (cookieWipe.js);
 *   site storage  is cleaned on each site's next visit by a content script
 *                 (content/storage-wipe.js) that is registered for 30 days
 *                 after a wipe and dropped for each site once that site has
 *                 been cleaned, so a choice the site saves afterwards (Guard's
 *                 refusal) is never touched;
 *   automatic     an optional daily, weekly or monthly wipe on an alarm,
 *                 re-armed from storage whenever the worker starts.
 */

import { api, features, quietly } from './api.js';
import * as store from './store.js';
import { KEYS } from './store.js';
import { wipeTrackingCookies } from './cookieWipe.js';

export const STORAGE_SCRIPT_ID = 'tmn-storage-wipe';
export const WIPE_ALARM = 'tmn:wipe';
const DAY = 86_400_000;
export const AUTO_WIPE_PERIODS = Object.freeze({ daily: DAY, weekly: 7 * DAY, monthly: 30 * DAY });
export const STORAGE_WINDOW_MS = 30 * DAY;
// More sites than this in one window and the cleaner stops early (its
// exclusion list would grow without end); the next wipe starts afresh.
export const MAX_CLEANED_HOSTS = 2000;
const RETRY_MS = 5 * 60_000; // a decoy session is running: wipe a little later
const LATE_MS = 60_000; // overdue because the browser was closed: soon after it starts
const WEB = ['http://*/*', 'https://*/*'];
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/; // what a match pattern can name (no IPv6 literals)

let chain = Promise.resolve();
/** One state change at a time: several sites can report at once. */
function serial(fn) {
  const job = chain.then(fn);
  chain = job.catch(() => {});
  return job;
}

const scaled = (settings, ms) => ms * (settings?.debug?.timeScale ?? 1);
const periodOf = (settings) => (settings?.shield?.enabled ? AUTO_WIPE_PERIODS[settings.shield.autoWipe] ?? null : null);

/* ------------------------------------------------------------------ */
/* Site storage                                                          */
/* ------------------------------------------------------------------ */

/** The cleaner's registration for this window, or null when it should not run. */
export function storageScript(state, now = Date.now()) {
  if (!state || !(state.until > now) || (state.cleaned?.length ?? 0) >= MAX_CLEANED_HOSTS) return null;
  const excludeMatches = (state.cleaned ?? []).filter((h) => HOST.test(h)).map((h) => `*://${h}/*`);
  return {
    id: STORAGE_SCRIPT_ID,
    matches: WEB,
    ...(excludeMatches.length ? { excludeMatches } : {}),
    js: ['content/tracking-names.js', 'content/storage-wipe.js'],
    runAt: 'document_start',
    allFrames: false,
    persistAcrossSessions: true,
  };
}

const shape = (s) => JSON.stringify([s.matches, s.js, s.runAt, Boolean(s.allFrames)]);
const excludes = (s) => JSON.stringify(s.excludeMatches ?? []);

/** Make the registered cleaner match `want` (null: unregistered). */
async function register(want) {
  if (!features.registerContentScripts()) return;
  const scripting = api.scripting;
  const [have] = (await quietly(() => scripting.getRegisteredContentScripts({ ids: [STORAGE_SCRIPT_ID] }))) ?? [];
  if (!want) {
    if (have) await quietly(() => scripting.unregisterContentScripts({ ids: [STORAGE_SCRIPT_ID] }));
    return;
  }
  if (have && shape(have) === shape(want)) {
    if (excludes(have) === excludes(want)) return;
    // Only the list of finished sites changed: update in place, so no page loads without the cleaner.
    if (scripting.updateContentScripts) {
      const updated = await scripting.updateContentScripts([{ id: STORAGE_SCRIPT_ID, excludeMatches: want.excludeMatches ?? [] }]).then(
        () => true,
        () => false,
      );
      if (updated) return;
    }
  }
  if (have) await quietly(() => scripting.unregisterContentScripts({ ids: [STORAGE_SCRIPT_ID] }));
  await scripting.registerContentScripts([want]);
}

const registerQuietly = (want) => register(want).catch((e) => console.warn('[TMN] site-storage cleaner', e));

/**
 * Wipe now: tracking cookies at once, site storage as each site is next
 * opened. `auto` marks the automatic wipe. Returns the record kept as lastWipe.
 */
export function wipe({ auto = false, skipStoreIds = [], now = Date.now() } = {}) {
  return serial(async () => {
    const cookies = await wipeTrackingCookies({ skipStoreIds, now });
    const state = { since: now, until: now + STORAGE_WINDOW_MS, cleaned: [] };
    await store.set(KEYS.storageWipe, state);
    await registerQuietly(storageScript(state, now));
    const record = { ...cookies, auto, storage: { tracking: 0, consent: 0, sites: 0, until: state.until } };
    await store.set(KEYS.lastWipe, record);
    return record;
  });
}

const count = (n) => Math.max(0, Math.min(10_000, Math.floor(Number(n)) || 0));

/** The cleaner finished on `host` (its report from a top frame) and removed `removed` entries. */
export function noteCleaned(host, removed, now = Date.now()) {
  return serial(async () => {
    const state = await store.get(KEYS.storageWipe, null);
    if (!state || !(state.until > now)) {
      await registerQuietly(null);
      return { counted: false };
    }
    const h = String(host ?? '').toLowerCase();
    const tracking = count(removed?.tracking);
    const consent = count(removed?.consent);
    const fresh = Boolean(h) && !state.cleaned.includes(h);
    if (fresh) {
      state.cleaned.push(h);
      await store.set(KEYS.storageWipe, state);
    }
    if (tracking + consent > 0) {
      await store.update(KEYS.lastWipe, (w) => {
        if (!w || w.at !== state.since) return w; // the record of another wipe
        const s = w.storage ?? { tracking: 0, consent: 0, sites: 0, until: state.until };
        w.storage = { ...s, tracking: s.tracking + tracking, consent: s.consent + consent, sites: s.sites + (fresh ? 1 : 0) };
        return w;
      }, null);
    }
    if (fresh) await registerQuietly(storageScript(state, now));
    return { counted: true, sites: state.cleaned.length };
  });
}

/* ------------------------------------------------------------------ */
/* Automatic wipe                                                        */
/* ------------------------------------------------------------------ */

/**
 * Arm (or clear) the automatic wipe. It falls one period after the last wipe,
 * or after the schedule was chosen if that is later (choosing "every week"
 * does not wipe at once). Overdue (the browser was closed): soon after now.
 * Returns when it fires, or null when it is off.
 */
export async function scheduleAutoWipe(settings, { now = Date.now() } = {}) {
  const period = periodOf(settings);
  const auto = (await store.get(KEYS.autoWipe, null)) ?? {};
  if (!period) {
    await quietly(() => api.alarms.clear(WIPE_ALARM));
    if (Object.keys(auto).length) await store.set(KEYS.autoWipe, {});
    return null;
  }
  const since = auto.since && auto.period === settings.shield.autoWipe ? auto.since : now;
  const last = await store.get(KEYS.lastWipe, null);
  const when = Math.max(Math.max(last?.at ?? 0, since) + period, now + scaled(settings, LATE_MS));
  await api.alarms.create(WIPE_ALARM, { when });
  await store.set(KEYS.autoWipe, { ...auto, period: settings.shield.autoWipe, since, nextAt: when });
  return when;
}

/**
 * The automatic wipe's alarm. From the background: whether a decoy session is
 * running (then a little later) and which cookie store is the decoy's.
 */
export async function onWipeAlarm(settings, { sessionRunning = false, skipStoreIds = [], now = Date.now() } = {}) {
  if (!periodOf(settings)) {
    await scheduleAutoWipe(settings, { now });
    return { ran: false, why: 'off' };
  }
  if (sessionRunning) {
    const when = now + scaled(settings, RETRY_MS);
    await api.alarms.create(WIPE_ALARM, { when });
    await store.update(KEYS.autoWipe, (a) => ({ ...(a ?? {}), nextAt: when }), {});
    return { ran: false, why: 'session' };
  }
  if (!api.cookies?.getAll) {
    // Cookie access was withdrawn (it is optional in Chrome): say so, and try again a period from now.
    await store.update(KEYS.autoWipe, (a) => ({ ...(a ?? {}), since: now, blocked: 'permission' }), {});
    await scheduleAutoWipe(settings, { now });
    return { ran: false, why: 'permission' };
  }
  const record = await wipe({ auto: true, skipStoreIds, now });
  await store.update(KEYS.autoWipe, (a) => {
    const { blocked, ...rest } = a ?? {};
    return rest;
  }, {});
  await scheduleAutoWipe(settings, { now });
  return { ran: true, record };
}

/** After a wipe by hand: the next automatic one falls a period later, and a permission problem is solved. */
export async function afterManualWipe(settings, now = Date.now()) {
  await store.update(KEYS.autoWipe, (a) => {
    const { blocked, ...rest } = a ?? {};
    return rest;
  }, {});
  return scheduleAutoWipe(settings, { now });
}

/** For the popup and settings: when the next automatic wipe runs, and whether it is blocked. */
export async function autoWipeState(settings) {
  const auto = (await store.get(KEYS.autoWipe, null)) ?? {};
  const on = Boolean(periodOf(settings));
  return { schedule: on ? settings.shield.autoWipe : 'off', nextAt: on ? auto.nextAt ?? null : null, blocked: on ? auto.blocked ?? null : null };
}

/** On every worker start and every half hour: the cleaner and the automatic wipe as they should be. */
export async function sync(settings, now = Date.now()) {
  await serial(async () => registerQuietly(storageScript(await store.get(KEYS.storageWipe, null), now)));
  // Re-arm only when the alarm is missing (the browser may drop alarms over a restart) or off.
  const alarm = await quietly(() => api.alarms.get(WIPE_ALARM));
  if (!alarm || !periodOf(settings)) await scheduleAutoWipe(settings, { now });
}
