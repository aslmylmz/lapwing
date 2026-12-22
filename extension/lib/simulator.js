/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Decoy session simulator.
 *
 * Legacy TrackMeNot fired stateless background requests at the search
 * endpoint: no page load, no scripts, no cookies set by the SERP's own
 * JavaScript, no clicks. Trivially separable. Here a session is a real
 * browsing session in a real tab:
 *
 *   - A decoy tab, parked on an extension page between sessions, lives in a
 *     grey "decoy" tab group (or a minimised window), muted and never
 *     active. The group stays expanded: Chrome freezes tabs in collapsed
 *     groups (no timers, no message handling), which would stall the page
 *     agent. In Firefox the tab can live in a dedicated container.
 *   - The service worker drives the timeline (its timers are not throttled
 *     the way background-tab timers are). The content agent
 *     (content/engagement.js) only executes primitives: scan, scroll, move,
 *     hover, click, keystroke.
 *   - Reformulations are typed into the engine's own search box with
 *     human keystroke timing; the first query arrives "from the address bar".
 *   - Each session clicks through to 1-2 organic results (never ads, never
 *     denylisted sites), reads them with a dwell scaled to page length, and
 *     usually returns to the results page.
 *   - Everything the decoy tab visited is scrubbed from history afterwards,
 *     without touching the user's own visits to the same URLs.
 *
 * The session record is persisted after every step, so if the worker is
 * killed mid-session the next wake-up (watchdog alarm, startup) can finish
 * the bookkeeping and scrub history.
 */

import { api, features, isFirefox, quietly, sleep, withTimeout } from './api.js';
import * as store from './store.js';
import { KEYS } from './store.js';
import { rng as defaultRng, fnv1a, randomId } from './rng.js';
import { compileBlocklist } from './settings.js';
import { enabledEngines, buildSearchUrl, matchSerp, isCaptchaUrl, isConsentUrl, getEngine } from './engines.js';
import { enabledPersonas, pickPersona, planSession, refineSession } from './queryEngine.js';
import {
  planClicks,
  organicResults,
  pickResult,
  serpPlan,
  readingPlan,
  keystrokePlan,
  keyHoldMs,
  pageDwellMs,
  thinkTimeMs,
  returnPauseMs,
} from './behavior.js';
import { emptyMetrics, recordSession, personaContext, topicUsage, userEngineAffinity } from './metrics.js';
import { scrubVisits } from './historyScrubber.js';
import { ALARM_WATCHDOG } from './scheduler.js';
import * as realInput from './realInput.js';

const HOUR = 3_600_000;
export const MAX_SESSION_MS = 12 * 60_000;
const NAV_TIMEOUT_MS = 25_000;
const NAV_START_TIMEOUT_MS = 6_000;
const COMMIT_FALLBACK_MS = 4_000;
const AGENT_TIMEOUT_MS = 15_000;
// How long a session waits for a collapsed decoy group to be opened again.
const FROZEN_WAIT_MS = 60_000;
const KEEPALIVE_MS = 20_000;
const TYPE_REFORMULATION_P = 0.78;
const BACK_TO_SERP_P = 0.7;
const BURST_ENGINE_P = 0.8;
const CONTAINER_NAME = 'Lapwing decoys';
const LOG_MAX = 200;
const RECENT_QUERIES_MAX = 400;
const PENDING_SCRUB_TTL_MS = 2 * HOUR;
const CAPTCHA_BACKOFF_BASE_MS = 30 * 60_000;
const IDLE_PATH = 'pages/idle.html';
// Superseded navigations and downloads end in an "aborted" error that is not a failure.
const ABORTED_NAV = /ERR_ABORTED|NS_BINDING_ABORTED|2152398850/;
const NO_RECEIVER = /Receiving end does not exist|Could not establish connection|No matching message handler/i;
const NO_ANSWER = /message port closed/i;

export const idleUrl = () => api.runtime.getURL(IDLE_PATH);
const isParkedUrl = (url) => typeof url === 'string' && (url.startsWith(idleUrl()) || url === 'about:blank');

export class SessionAbort extends Error {
  constructor(reason) {
    super(String(reason ?? 'stopped'));
    this.name = 'SessionAbort';
    this.reason = String(reason ?? 'stopped');
  }
}

class NavigationError extends Error {
  constructor(code, url) {
    super(`navigation failed: ${code}`);
    this.name = 'NavigationError';
    this.code = code;
    this.url = url;
  }
}

class AgentUnavailable extends Error {
  name = 'AgentUnavailable';
}

/* ------------------------------------------------------------------ */
/* Hooks (wired by background.js to avoid import cycles)                */
/* ------------------------------------------------------------------ */

const hooks = {
  onSessionStart: null, // (settings, record) => Promise
  onSessionEnd: null, // (settings, summary) => Promise
  onDecoyTab: null, // (tabId | null) => Promise
};

export function setHooks(next) {
  Object.assign(hooks, next);
}

const callHook = async (name, ...args) => {
  try {
    await hooks[name]?.(...args);
  } catch (e) {
    console.warn(`[TMN] hook ${name} failed`, e);
  }
};

/* ------------------------------------------------------------------ */
/* In-memory handle of the running session                              */
/* ------------------------------------------------------------------ */

let running = null; // { id, controller, record, promise, phase }
let keepaliveTimer = null;

export const isRunning = () => running !== null;

/** Popup-facing snapshot of the running session (or null). */
export function snapshot() {
  if (!running) return null;
  const r = running.record;
  const current = r.queries[Math.min(r.step, r.queries.length - 1)];
  return {
    id: r.id,
    personaId: r.personaId,
    personaName: r.personaName,
    icon: r.icon,
    engineId: r.engineId,
    engineName: r.engineName,
    step: r.step,
    total: r.queries.length,
    phase: running.phase,
    query: current?.text ?? null,
    clicks: r.clicks,
    startedAt: r.startedAt,
    reason: r.reason,
  };
}

function startKeepalive() {
  if (keepaliveTimer) return;
  // Any extension API call resets the MV3 worker's idle timer.
  keepaliveTimer = setInterval(() => quietly(() => api.runtime.getPlatformInfo()), KEEPALIVE_MS);
}

function stopKeepalive() {
  clearInterval(keepaliveTimer);
  keepaliveTimer = null;
}

/* ------------------------------------------------------------------ */
/* Abort helpers                                                         */
/* ------------------------------------------------------------------ */

function check(signal) {
  if (signal.aborted) throw new SessionAbort(signal.reason);
}

function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(new SessionAbort(signal.reason));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new SessionAbort(signal.reason));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/* ------------------------------------------------------------------ */
/* Navigation tracking for the decoy tab                                */
/* ------------------------------------------------------------------ */

// Navigations only a person makes: the address bar, a bookmark, reload.
const USER_TRANSITIONS = new Set(['typed', 'auto_bookmark', 'generated', 'keyword', 'keyword_generated', 'reload', 'start_page']);

/**
 * Did the user navigate the decoy tab? Every navigation the session makes is
 * awaited by a waiter, so while one is pending only the address-bar qualifier
 * counts; otherwise a person's transition type, or back/forward, does too.
 */
export function isUserNavigation(d, expecting) {
  const qualifiers = d.transitionQualifiers ?? [];
  if (qualifiers.includes('from_address_bar')) return true;
  if (expecting) return false;
  return USER_TRANSITIONS.has(d.transitionType) || qualifiers.includes('forward_back');
}

/**
 * Dynamic listeners scoped to one tab for the duration of a session.
 * Records every URL the tab visits (commits, server redirects, SPA history
 * updates) for history scrubbing, and lets the session wait for loads.
 *
 * Looking at the decoy tab (or its window) does not stop the session. Using
 * it does: the agent reports clicks, keys and scrolling, and a navigation the
 * user made is caught here, before it is recorded, so the user's own visit
 * is never scrubbed.
 */
function trackTab(tabId, { onSignal, onVisit, onPage }) {
  const visited = [];
  const waiters = new Set();
  const subs = [];
  let handedOver = false;
  const sub = (event, fn, ...extra) => {
    if (!event?.addListener) return;
    try {
      event.addListener(fn, ...extra);
      subs.push([event, fn]);
    } catch {
      /* listener filter unsupported here */
    }
  };
  const mine = (d) => d.tabId === tabId && d.frameId === 0;
  const visit = (url) => {
    if (!url || handedOver) return;
    const entry = { url, t: Date.now() };
    visited.push(entry);
    onVisit?.(entry);
  };
  const each = (fn) => {
    for (const w of [...waiters]) fn(w);
  };

  const nav = api.webNavigation;
  sub(nav?.onBeforeNavigate, (d) => mine(d) && each((w) => w.started(d)));
  sub(nav?.onCommitted, (d) => {
    if (!mine(d) || handedOver) return;
    if (isUserNavigation(d, waiters.size > 0)) {
      handedOver = true;
      onSignal('user-takeover');
      return;
    }
    visit(d.url);
    onPage?.(d.url);
    each((w) => w.committed(d));
  });
  sub(nav?.onDOMContentLoaded, (d) => mine(d) && each((w) => w.loaded(d)));
  sub(nav?.onCompleted, (d) => mine(d) && each((w) => w.loaded(d)));
  sub(nav?.onHistoryStateUpdated, (d) => {
    if (!mine(d)) return;
    visit(d.url);
    each((w) => w.loaded(d));
  });
  sub(nav?.onReferenceFragmentUpdated, (d) => mine(d) && visit(d.url));
  sub(nav?.onErrorOccurred, (d) => mine(d) && each((w) => w.error(d)));
  sub(nav?.onCreatedNavigationTarget, (d) => {
    if (d.sourceTabId === tabId) onSignal('popup', d);
  });
  if (features.webRequest()) {
    sub(
      api.webRequest.onBeforeRedirect,
      (d) => {
        if (d.tabId === tabId && d.type === 'main_frame') visit(d.url);
      },
      { urls: ['http://*/*', 'https://*/*'], tabId, types: ['main_frame'] },
    );
  }
  sub(api.tabs?.onRemoved, (id) => id === tabId && onSignal('tab-closed'));

  /**
   * Wait for the next main-frame load whose URL passes `accept`.
   * Resolves with the URL on DOMContentLoaded/load/SPA update (or a few
   * seconds after commit, for back-forward-cache restores that fire no
   * load events). Rejects on navigation errors, on timeout, or if no
   * navigation starts within `startTimeoutMs`.
   */
  function expect({ accept = () => true, timeoutMs = NAV_TIMEOUT_MS, startTimeoutMs = null, signal } = {}) {
    let finish;
    const promise = new Promise((resolve, reject) => {
      let fallback = null;
      let startTimer = startTimeoutMs ? setTimeout(() => finish(new NavigationError('no-navigation')), startTimeoutMs) : null;
      const overall = setTimeout(() => finish(new NavigationError('timeout')), timeoutMs);
      const onAbort = () => finish(new SessionAbort(signal.reason));
      const w = {
        started() {
          clearTimeout(startTimer);
        },
        committed(d) {
          clearTimeout(startTimer);
          if (!accept(d.url)) return;
          clearTimeout(fallback);
          fallback = setTimeout(() => finish(null, d.url), COMMIT_FALLBACK_MS);
        },
        loaded(d) {
          if (accept(d.url)) finish(null, d.url);
        },
        error(d) {
          if (!ABORTED_NAV.test(String(d.error))) finish(new NavigationError(d.error, d.url));
        },
      };
      finish = (error, url) => {
        clearTimeout(fallback);
        clearTimeout(startTimer);
        clearTimeout(overall);
        waiters.delete(w);
        signal?.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve(url);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      waiters.add(w);
    });
    promise.catch(() => {}); // a waiter may be abandoned; avoid unhandled rejections
    promise.cancel = () => finish(new NavigationError('cancelled'));
    return promise;
  }

  return {
    visited,
    expect,
    /** The user took the tab: record nothing more. */
    release() {
      handedOver = true;
    },
    dispose() {
      for (const [event, fn] of subs) quietly(() => event.removeListener(fn));
      subs.length = 0;
      for (const w of [...waiters]) w.error({ error: 'disposed' });
    },
  };
}

/* ------------------------------------------------------------------ */
/* Content agent                                                         */
/* ------------------------------------------------------------------ */

async function injectAgent(tabId) {
  try {
    await api.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content/engagement.js'] });
  } catch (e) {
    throw new AgentUnavailable(e?.message ?? String(e));
  }
}

/** The page may be gone before it can answer one of these. Doing it again, on the next page, would be another click or search. */
const mayLeave = ({ cmd, action }) => cmd === 'click' || action?.type === 'enter';

async function agentSend(tabId, message, timeoutMs = AGENT_TIMEOUT_MS) {
  const payload = { tmnAgent: true, ...message, real: realInput.ready() };
  const send = () => withTimeout(api.tabs.sendMessage(tabId, payload, { frameId: 0 }), timeoutMs, `agent ${message.cmd}`);
  let result;
  try {
    result = await send();
  } catch (e) {
    const unheard = NO_RECEIVER.test(String(e?.message)) || (NO_ANSWER.test(String(e?.message)) && !mayLeave(message));
    if (!unheard) throw e;
  }
  // The agent always answers with an object. No answer means it is not in
  // this page yet, whether or not some other content script heard the message.
  if (result != null) return result;
  await injectAgent(tabId);
  return send();
}

/* ------------------------------------------------------------------ */
/* Decoy tab lifecycle                                                   */
/* ------------------------------------------------------------------ */

export async function decoyTabId() {
  return (await store.get(KEYS.decoyTab, null))?.tabId ?? null;
}

async function pickWindow() {
  const last = await quietly(() => api.windows.getLastFocused({ populate: true, windowTypes: ['normal'] }));
  if (last && !last.incognito && (last.type ?? 'normal') === 'normal') return last;
  const all = (await quietly(() => api.windows.getAll({ populate: true, windowTypes: ['normal'] }))) ?? [];
  return all.find((w) => !w.incognito && (w.type ?? 'normal') === 'normal') ?? null;
}

/** Firefox: the decoy container's cookie store (its cookies are the decoy identity), or null. */
export async function decoyCookieStoreId() {
  const found = (await quietly(() => api.contextualIdentities?.query({ name: CONTAINER_NAME }))) ?? [];
  return found[0]?.cookieStoreId ?? null;
}

async function ensureContainer() {
  const found = (await quietly(() => api.contextualIdentities.query({ name: CONTAINER_NAME }))) ?? [];
  if (found[0]) return found[0].cookieStoreId;
  const created = await api.contextualIdentities.create({ name: CONTAINER_NAME, color: 'purple', icon: 'fingerprint' });
  return created.cookieStoreId;
}

async function createDecoyTab(settings) {
  const isolated = isFirefox() && settings.isolation === 'container' && features.containers();
  const cookieStoreId = isolated ? await ensureContainer() : undefined;
  const jar = cookieStoreId ? { cookieStoreId } : {};
  const url = idleUrl();

  if (settings.surface === 'window') {
    const props = { url, state: 'minimized', type: 'normal', ...jar };
    if (!isFirefox()) props.focused = false;
    const win = await api.windows.create(props);
    const tab = win.tabs?.[0] ?? (await api.tabs.query({ windowId: win.id }))[0];
    await quietly(() => api.tabs.update(tab.id, { muted: true }));
    await quietly(() => api.tabs.update(tab.id, { autoDiscardable: false }));
    return { tabId: tab.id, windowId: win.id, groupId: null, ownWindow: true, surface: 'window', isolated, cookieStoreId: cookieStoreId ?? null, createdAt: Date.now() };
  }

  const win = await pickWindow();
  if (!win) throw new SessionAbort('no-window');
  const index = win.tabs?.length ?? 0;
  let tab;
  try {
    tab = await api.tabs.create({ windowId: win.id, url, active: false, index, ...jar });
  } catch (e) {
    if (!cookieStoreId) throw e;
    // Some Firefox builds refuse extension pages in containers.
    tab = await api.tabs.create({ windowId: win.id, url: 'about:blank', active: false, index, ...jar });
  }
  await quietly(() => api.tabs.update(tab.id, { muted: true }));
  await quietly(() => api.tabs.update(tab.id, { autoDiscardable: false }));
  let groupId = null;
  if (features.tabGroups()) {
    groupId =
      (await quietly(async () => {
        const id = await api.tabs.group({ tabIds: [tab.id], createProperties: { windowId: win.id } });
        await api.tabGroups.update(id, { title: 'decoy', color: 'grey', collapsed: false });
        return id;
      })) ?? null;
  }
  return { tabId: tab.id, windowId: win.id, groupId, ownWindow: false, surface: 'tab', isolated, cookieStoreId: cookieStoreId ?? null, createdAt: Date.now() };
}

/** Give a tab the user has taken over back to them: ungroup, unmute, forget. */
async function releaseTab(rec) {
  await store.remove(KEYS.decoyTab);
  await callHook('onDecoyTab', null);
  if (!rec) return;
  await quietly(() => api.tabs.update(rec.tabId, { muted: false }));
  if (rec.groupId != null) await quietly(() => api.tabs.ungroup(rec.tabId));
}

async function forgetClosed(kind, url) {
  if (!features.forgetClosedTab()) return; // Chrome has no API to drop "recently closed" entries
  const recent = (await quietly(() => api.sessions.getRecentlyClosed({ maxResults: 10 }))) ?? [];
  for (const entry of recent) {
    if (kind === 'tab' && entry.tab && (isParkedUrl(entry.tab.url) || entry.tab.url === url)) {
      await quietly(() => api.sessions.forgetClosedTab(entry.tab.windowId, entry.tab.sessionId));
      return;
    }
    if (kind === 'window' && entry.window && entry.window.tabs?.some((t) => isParkedUrl(t.url))) {
      await quietly(() => api.sessions.forgetClosedWindow(entry.window.sessionId));
      return;
    }
  }
}

async function windowFocused(windowId) {
  const win = await quietly(() => api.windows.get(windowId));
  return Boolean(win?.focused);
}

/**
 * Chrome freezes tabs in a collapsed tab group within seconds, so a decoy
 * group the user collapsed is expanded again when a session starts. (A
 * collapse during a session ends it instead: see agent().)
 */
async function reopenDecoyGroup(rec, tab) {
  if (rec.groupId == null || tab.groupId !== rec.groupId || !features.tabGroups()) return;
  const group = await quietly(() => api.tabGroups.get(rec.groupId));
  if (group?.collapsed) await quietly(() => api.tabGroups.update(rec.groupId, { collapsed: false }));
}

async function acquireDecoyTab(settings) {
  const wantIsolated = isFirefox() && settings.isolation === 'container' && features.containers();
  const rec = await store.get(KEYS.decoyTab, null);
  if (rec) {
    const tab = await quietly(() => api.tabs.get(rec.tabId));
    const url = tab?.url || tab?.pendingUrl;
    const parked = tab && isParkedUrl(url);
    // A session the user watched left the tab on its last page; if it is still
    // there, nobody has used the tab since, and it can be parked and reused.
    const leftAsIs = Boolean(tab && !parked && rec.leftOn && url === rec.leftOn);
    const visible = tab && (rec.ownWindow ? await windowFocused(rec.windowId) : tab.active);
    const fits = rec.surface === settings.surface && Boolean(rec.isolated) === wantIsolated;
    if (tab && (parked || leftAsIs) && !visible && fits) {
      if (rec.ownWindow) await quietly(() => api.windows.update(rec.windowId, { state: 'minimized' }));
      else await reopenDecoyGroup(rec, tab);
      if (leftAsIs) {
        await park(rec.tabId);
        delete rec.leftOn;
        await store.set(KEYS.decoyTab, rec);
      }
      return rec;
    }
    if (tab && visible) throw new SessionAbort('decoy-tab-visible');
    if (tab && parked) await closeDecoyTab();
    else await releaseTab(tab ? rec : null);
  }
  const fresh = await createDecoyTab(settings);
  await store.set(KEYS.decoyTab, fresh);
  return fresh;
}

/** Close the decoy tab (on pause). A tab the user has navigated is released instead. */
export async function closeDecoyTab() {
  const rec = await store.get(KEYS.decoyTab, null);
  if (!rec) return;
  const tab = await quietly(() => api.tabs.get(rec.tabId));
  if (tab && !isParkedUrl(tab.url || tab.pendingUrl)) {
    await releaseTab(rec);
    return;
  }
  await store.remove(KEYS.decoyTab);
  await callHook('onDecoyTab', null);
  if (!tab) return;
  if (rec.ownWindow) {
    await quietly(() => api.windows.remove(rec.windowId));
    await forgetClosed('window');
  } else {
    await quietly(() => api.tabs.remove(rec.tabId));
    await forgetClosed('tab', tab.url);
  }
}

/** Startup: close decoy tabs restored by session restore (their ids changed). */
export async function cleanupRestoredTabs() {
  const rec = await store.get(KEYS.decoyTab, null);
  const live = rec ? await quietly(() => api.tabs.get(rec.tabId)) : null;
  if (rec && !live) await store.remove(KEYS.decoyTab);
  const tabs = (await quietly(() => api.tabs.query({}))) ?? [];
  const prefix = idleUrl();
  for (const tab of tabs) {
    if (tab.id === live?.id) continue;
    if ((tab.url || tab.pendingUrl || '').startsWith(prefix)) await quietly(() => api.tabs.remove(tab.id));
  }
}

/** Send the decoy tab to the idle page. False when it stays where it is: gone, or in front of the user. */
async function park(tabId, tracker = null) {
  const tab = await quietly(() => api.tabs.get(tabId));
  if (!tab) return false;
  if (isParkedUrl(tab.url)) return true;
  if (tab.active) return false; // the user is watching: leave the page in front of them
  const nav = tracker?.expect({ accept: isParkedUrl, timeoutMs: 8_000 });
  const ok = await quietly(() => api.tabs.update(tabId, { url: idleUrl() }));
  if (ok === undefined) await quietly(() => api.tabs.update(tabId, { url: 'about:blank' }));
  await nav?.catch(() => {});
  return true;
}

/** A session ended while the user watched: remember the page it left, to park the tab later if nobody used it. */
async function noteLeftOn(tabId) {
  const tab = await quietly(() => api.tabs.get(tabId));
  const rec = await store.get(KEYS.decoyTab, null);
  if (tab?.url && rec?.tabId === tabId) await store.set(KEYS.decoyTab, { ...rec, leftOn: tab.url });
}

/** After a worker crash: park the decoy tab if a dead session left it on a decoy page. */
async function parkStale() {
  const rec = await store.get(KEYS.decoyTab, null);
  if (!rec) return;
  await realInput.letGo(rec.tabId);
  if (rec.ownWindow && (await windowFocused(rec.windowId))) return;
  await park(rec.tabId);
}

/* ------------------------------------------------------------------ */
/* Choices                                                               */
/* ------------------------------------------------------------------ */

export function chooseEngine(engines, { metrics, sched, rng, now = Date.now() }) {
  if (engines.length === 0) return null;
  if (sched?.burstEngine && sched.burstUntil > now) {
    const burst = engines.find((e) => e.id === sched.burstEngine);
    if (burst && rng.chance(BURST_ENGINE_P)) return burst;
  }
  const usage = userEngineAffinity(metrics);
  const total = Object.values(usage).reduce((a, b) => a + b, 0);
  return rng.weighted(engines.map((e) => [e, 1 + (3 * (usage[e.id] ?? 0)) / (1 + total)]));
}

function backoffActive(health, engineId, now) {
  return (health?.[engineId]?.backoffUntil ?? 0) > now;
}

// Results pages without a single organic result in this many sessions in a
// row: the engine has probably changed its layout. Decoys then prefer other
// engines for a day (searches there still add noise, clicks would not work).
const LAYOUT_MISSES = 2;
const LAYOUT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function layoutSuspect(health, engineId, now) {
  const at = health?.[engineId]?.layoutChangedAt;
  return Boolean(at) && now - at < LAYOUT_COOLDOWN_MS;
}

/** Engines whose layout looks changed go last: only when no other engine can be used. */
export function preferSteady(engines, health, now = Date.now()) {
  const steady = engines.filter((e) => !layoutSuspect(health, e.id, now));
  return steady.length ? steady : engines;
}

/** After a session: did its results pages show results? Two sessions without any flag the engine. */
export async function noteLayout(record, now = Date.now()) {
  const serps = record.serps ?? 0;
  if (serps < 2) return; // too little to judge
  await store.update(
    KEYS.engineHealth,
    (h) => {
      const e = { ...(h[record.engineId] ?? {}) };
      if (record.serpsWithResults) {
        e.layoutMisses = 0;
        e.layoutChangedAt = null;
      } else {
        e.layoutMisses = (e.layoutMisses ?? 0) + 1;
        if (e.layoutMisses >= LAYOUT_MISSES) e.layoutChangedAt = now;
      }
      h[record.engineId] = e;
      return h;
    },
    {},
  );
}

/** "Try again" on an engine whose layout looked changed: decoys may use it as before. */
export async function clearLayoutFlag(engineId) {
  let cleared = false;
  await store.update(
    KEYS.engineHealth,
    (h) => {
      if (!h[engineId]?.layoutChangedAt && !h[engineId]?.layoutMisses) return h;
      h[engineId] = { ...h[engineId], layoutChangedAt: null, layoutMisses: 0 };
      cleared = true;
      return h;
    },
    {},
  );
  return cleared;
}

/* ------------------------------------------------------------------ */
/* Session entry points                                                  */
/* ------------------------------------------------------------------ */

/**
 * Plan and start a decoy session. Resolves once the session has started
 * (or been refused); `promise` settles when it ends.
 */
export async function runSession(settings, { reason = 'scheduled', rng = defaultRng, now = Date.now() } = {}) {
  if (running) return { started: false, why: 'busy' };
  const stale = await store.get(KEYS.session, null);
  if (stale) {
    await parkStale();
    await finalizeRecord(stale, settings, { outcome: 'aborted', why: 'interrupted' });
  }

  const { metrics, engineHealth, engineProfiles, recentQueries, sched } = await store.getMany([
    KEYS.metrics,
    KEYS.engineHealth,
    KEYS.engineProfiles,
    KEYS.recentQueries,
    KEYS.sched,
  ]);
  const usable = enabledEngines(settings).filter((e) => !backoffActive(engineHealth, e.id, now));
  if (usable.length === 0) return { started: false, why: enabledEngines(settings).length ? 'engines-backoff' : 'no-engine' };
  const engines = preferSteady(usable, engineHealth, now);
  const engine = chooseEngine(engines, { metrics, sched, rng, now });

  const personas = enabledPersonas(settings);
  if (personas.length === 0) return { started: false, why: 'no-persona' };
  const persona = pickPersona(personas, personaContext(metrics), rng);
  const isBlocked = compileBlocklist(settings.queryBlocklist);
  let plan = planSession(persona, {
    rng,
    now,
    recentHashes: new Set(recentQueries ?? []),
    topicUsage: topicUsage(metrics, now),
    isBlocked,
    hash: fnv1a,
  });
  // A local model gets its own time limit (it may be loading); without one, the default.
  plan = await refineSession(plan, persona, { isBlocked, timeoutMs: settings.refiner?.enabled ? settings.refiner.timeoutMs + 500 : undefined });
  if (plan.queries.length === 0) return { started: false, why: 'empty-plan' };

  let rec;
  try {
    rec = await acquireDecoyTab(settings);
  } catch (e) {
    return { started: false, why: e instanceof SessionAbort ? e.reason : 'tab-error' };
  }

  const record = {
    id: randomId('s-'),
    status: 'running',
    reason,
    startedAt: now,
    heartbeatAt: now,
    engineId: engine.id,
    engineName: engine.name,
    personaId: persona.id,
    personaName: persona.name,
    icon: persona.icon ?? '•',
    queries: plan.queries.map((q) => ({ ...q, done: false, clicked: null })),
    clickPlan: planClicks(plan.queries, { enabled: settings.clickThrough, rng }),
    step: 0,
    clicks: 0,
    visited: [],
    tabId: rec.tabId,
  };
  await store.set(KEYS.session, record);

  const controller = new AbortController();
  running = { id: record.id, controller, record, phase: 'starting', promise: null, ctx: null };
  const profile = settings.learnEngineParams ? (engineProfiles ?? {})[engine.id] : null;
  const ctx = makeContext({ settings, engine, profile, record, rng, signal: controller.signal });
  ctx.tab = rec;
  running.ctx = ctx;
  running.promise = execute(ctx).finally(() => {
    running = null;
  });
  return { started: true, id: record.id, promise: running.promise };
}

/**
 * The agent saw the user click, type or scroll in the decoy tab: the tab is
 * theirs. A running session stops (and records nothing more); a tab left on
 * a page after a session the user watched is simply let go.
 */
export async function handover(tabId) {
  if (tabId == null) return false;
  if (running?.record.tabId === tabId) {
    running.ctx?.tracker?.release();
    running.controller.abort('user-takeover');
    return true;
  }
  const rec = await store.get(KEYS.decoyTab, null);
  if (rec?.tabId === tabId) await releaseTab(rec);
  return false;
}

/** Abort the running session (if any) and wait for its bookkeeping. */
export async function stopSession(reason = 'stopped') {
  if (!running) return false;
  const { controller, promise } = running;
  controller.abort(reason);
  await promise?.catch(() => {});
  return true;
}

/** Watchdog alarm: heartbeat, enforce the time limit, recover from a killed worker. */
export async function onWatchdog(settings) {
  if (running) {
    const r = running.record;
    r.heartbeatAt = Date.now();
    if (Date.now() - r.startedAt > MAX_SESSION_MS + 60_000) running.controller.abort('timeout');
    return;
  }
  const stale = await store.get(KEYS.session, null);
  if (stale) {
    await parkStale();
    await finalizeRecord(stale, settings, { outcome: 'aborted', why: 'interrupted' });
  }
  await quietly(() => api.alarms.clear(ALARM_WATCHDOG));
}

/** Startup / maintenance: finish the bookkeeping of a session a dead worker left behind. */
export async function recover(settings) {
  if (running) return;
  const stale = await store.get(KEYS.session, null);
  if (stale) {
    await parkStale();
    await finalizeRecord(stale, settings, { outcome: 'aborted', why: 'interrupted' });
  }
}

/* ------------------------------------------------------------------ */
/* Execution                                                             */
/* ------------------------------------------------------------------ */

function makeContext({ settings, engine, profile, record, rng, signal }) {
  const scale = settings.debug?.timeScale ?? 1;
  const T = (ms) => Math.max(0, Math.round(ms * scale));
  return {
    settings,
    engine,
    profile,
    record,
    rng,
    signal,
    T,
    tabId: null,
    tracker: null,
    onSerp: false,
    pause: (ms) => abortable(sleep(T(ms)), signal),
    persistChain: Promise.resolve(),
  };
}

function persist(ctx) {
  ctx.record.heartbeatAt = Date.now();
  ctx.persistChain = ctx.persistChain.then(() => store.set(KEYS.session, ctx.record)).catch(() => {});
  return ctx.persistChain;
}

function setPhase(ctx, phase) {
  if (running && running.record === ctx.record) running.phase = phase;
}

/**
 * Brave and Chrome freeze a tab about two seconds after its tab group is
 * collapsed, and thaw it as soon as the group is opened (Chrome 132+ reports
 * tab.frozen). A frozen page cannot answer, so wait for the group to be
 * opened again, for up to a minute, then give up on the session.
 */
async function whileFrozen(ctx) {
  const frozen = async () => (await quietly(() => api.tabs.get(ctx.tabId)))?.frozen === true;
  if (!(await frozen())) return;
  const phase = running?.record === ctx.record ? running.phase : null;
  setPhase(ctx, 'frozen');
  const end = Date.now() + ctx.T(FROZEN_WAIT_MS);
  do {
    if (Date.now() >= end) throw new SessionAbort('tab-frozen');
    await abortable(sleep(500), ctx.signal);
  } while (await frozen());
  if (phase) setPhase(ctx, phase);
}

async function agent(ctx, message, timeoutMs) {
  check(ctx.signal);
  await whileFrozen(ctx);
  const result = await abortable(agentSend(ctx.tabId, message, timeoutMs), ctx.signal);
  // The agent refuses once the user has clicked, typed or scrolled in the page.
  if (result?.paused) {
    ctx.tracker?.release();
    running?.controller.abort('user-takeover');
    throw new SessionAbort('user-takeover');
  }
  return result;
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

function onEngineHost(engine, url) {
  const host = hostOf(url);
  if (!host) return false;
  if (engine.hostRe.test(host)) return true;
  const r = engine.dom.redirector;
  return Boolean(r?.hostRe && new RegExp(r.hostRe).test(host));
}

const isSerpFor = (ctx, url) => matchSerp(url, ctx.settings)?.engine.id === ctx.engine.id;

async function execute(ctx) {
  const { settings, record, signal } = ctx;
  let outcome = 'completed';
  let why = null;
  const limit = setTimeout(() => running?.controller.abort('timeout'), MAX_SESSION_MS);
  startKeepalive();
  await quietly(() => api.alarms.create(ALARM_WATCHDOG, { periodInMinutes: 1 }));
  const rec = ctx.tab;
  ctx.tabId = rec.tabId;
  await callHook('onDecoyTab', rec.tabId);
  await callHook('onSessionStart', settings, record);

  try {
    setPhase(ctx, 'opening');
    ctx.tracker = trackTab(rec.tabId, {
      onVisit: (entry) => {
        record.visited.push(entry);
        persist(ctx);
      },
      onSignal: (kind, detail) => {
        if (kind === 'popup') {
          // A page tried to open a new tab/window from the decoy tab: close it.
          if (detail?.url) record.visited.push({ url: detail.url, t: Date.now() });
          quietly(() => api.tabs.remove(detail.tabId));
          return;
        }
        running?.controller.abort(kind);
      },
      onPage: (url) => realInput.follow(url),
    });
    if (settings.realInput) record.realInput = await realInput.take(rec.tabId, (url) => onEngineHost(ctx.engine, url));

    for (let i = 0; i < record.queries.length; i++) {
      check(signal);
      await runQuery(ctx, i);
      record.step = i + 1;
      await persist(ctx);
      if (i < record.queries.length - 1) {
        setPhase(ctx, 'thinking');
        await ctx.pause(thinkTimeMs(ctx.rng));
      }
    }
  } catch (e) {
    outcome = 'aborted';
    why = e instanceof SessionAbort ? e.reason : e?.name === 'AgentUnavailable' ? 'agent-unavailable' : String(e?.message ?? e).slice(0, 120);
    if (!(e instanceof SessionAbort)) console.warn('[TMN] session error', e);
  } finally {
    clearTimeout(limit);
    setPhase(ctx, 'finishing');
    await realInput.letGo();
    if (record.realInput) record.genuine = realInput.count();
    if (why === 'user-takeover') {
      await releaseTab(await store.get(KEYS.decoyTab, null));
    } else if (why === 'tab-closed') {
      await store.remove(KEYS.decoyTab);
      await callHook('onDecoyTab', null);
      await forgetClosed('tab', record.visited.at(-1)?.url);
    } else if (ctx.tracker && !(await park(ctx.tabId, ctx.tracker))) {
      await noteLeftOn(ctx.tabId);
    }
    ctx.tracker?.dispose();
    await ctx.persistChain;
    await finalizeRecord(record, settings, { outcome, why });
    stopKeepalive();
    await quietly(() => api.alarms.clear(ALARM_WATCHDOG));
  }
}

async function runQuery(ctx, i) {
  const { record, engine, rng, signal, tracker } = ctx;
  const q = record.queries[i];

  // 1. Issue the query: typed into the results page's search box, or
  //    "from the address bar".
  setPhase(ctx, 'typing');
  let landed = null;
  if (i > 0 && ctx.onSerp && rng.chance(TYPE_REFORMULATION_P)) landed = await typeQuery(ctx, q.text);
  if (!landed) {
    setPhase(ctx, 'searching');
    const url = buildSearchUrl(engine, q.text, ctx.profile);
    const nav = tracker.expect({ signal });
    await api.tabs.update(ctx.tabId, { url });
    landed = await nav.catch((e) => {
      if (e instanceof SessionAbort) throw e;
      // Offline or DNS failure: the query never reached the engine.
      if (e instanceof NavigationError && e.code !== 'timeout') throw new SessionAbort('network');
      return null;
    });
  }
  check(signal);
  const tab = await quietly(() => api.tabs.get(ctx.tabId));
  let url = tab?.url || landed || '';

  // 2. Consent interstitial (e.g. consent.google.com): Guard's consent
  //    module rejects it and the engine redirects back; wait for that.
  if (isConsentUrl(engine, url)) {
    setPhase(ctx, 'consent');
    const back = await tracker.expect({ accept: (u) => !isConsentUrl(engine, u), timeoutMs: 10_000, signal }).catch((e) => {
      if (e instanceof SessionAbort) throw e;
      return null;
    });
    if (!back) {
      await noteEngine(engine.id, { consentBlockedAt: Date.now() });
      throw new SessionAbort('consent');
    }
    url = back;
  }

  // 3. CAPTCHA: never try to solve it. Back off this engine exponentially.
  if (isCaptchaUrl(engine, url)) await captcha(ctx);

  setPhase(ctx, 'results');
  let scan = null;
  try {
    scan = await agent(ctx, { cmd: 'scan', mode: 'serp', dom: engine.dom, waitMs: 6000 }, 20_000);
  } catch (e) {
    if (e instanceof SessionAbort) throw e;
  }
  if (scan?.kind === 'captcha') await captcha(ctx);
  q.done = true;
  await persist(ctx);
  if (!scan) {
    ctx.onSerp = false;
    await ctx.pause(returnPauseMs(rng));
    return;
  }

  const results = organicResults(scan.candidates, engine, {
    denylist: ctx.settings.clickDenylist,
    allowHttp: url.startsWith('http:'),
  });
  // How the results pages looked, to notice an engine that changed its layout (noteLayout).
  record.serps = (record.serps ?? 0) + 1;
  if (results.length) record.serpsWithResults = (record.serpsWithResults ?? 0) + 1;
  const target = record.clickPlan.includes(i) ? pickResult(results, rng) : null;
  const steps = serpPlan({ results, viewportHeight: scan.metrics?.viewportHeight ?? 800, target, rng });
  ctx.onSerp = Boolean(scan.searchBox);
  const click = await runSteps(ctx, steps);
  if (!click || !target) return;

  // 4. Click-through and reading dwell.
  setPhase(ctx, 'clicking');
  const dest = await clickResult(ctx, target);
  if (!dest) return;
  q.clicked = hostOf(dest) || target.host;
  record.clicks++;
  await persist(ctx);
  ctx.onSerp = false;
  setPhase(ctx, 'reading');
  await readPage(ctx);

  // 5. Usually "pogo-stick" back to the results for the next reformulation.
  if (i < record.queries.length - 1 && rng.chance(BACK_TO_SERP_P)) {
    setPhase(ctx, 'returning');
    const nav = tracker.expect({ accept: (u) => isSerpFor(ctx, u), timeoutMs: 12_000, startTimeoutMs: 4_000, signal });
    // The page goes back itself. Chrome's tabs.goBack() skips history entries
    // that navigated on without a user gesture (its history-manipulation
    // intervention), and the agent's clicks carry none, so from an article it
    // finds no page to go back to. It stays the fallback where there is no agent.
    let went = Boolean((await agent(ctx, { cmd: 'back' }).catch(swallowAgent))?.ok);
    if (!went) {
      // tabs.goBack() resolves with nothing: success is "did not throw".
      went = await Promise.resolve()
        .then(() => api.tabs.goBack(ctx.tabId))
        .then(
          () => true,
          () => false,
        );
    }
    if (!went) nav.cancel();
    const back = await nav.catch((e) => {
      if (e instanceof SessionAbort) throw e;
      return null;
    });
    if (went && back) {
      ctx.onSerp = true;
      await ctx.pause(returnPauseMs(rng));
    }
  }
}

async function captcha(ctx) {
  const now = Date.now();
  await store.update(
    KEYS.engineHealth,
    (h) => {
      const e = h[ctx.engine.id] ?? {};
      e.strikes = (e.strikes ?? 0) + 1;
      e.lastCaptchaAt = now;
      e.backoffUntil = now + Math.min(24 * HOUR, CAPTCHA_BACKOFF_BASE_MS * 2 ** (e.strikes - 1));
      h[ctx.engine.id] = e;
      return h;
    },
    {},
  );
  throw new SessionAbort('captcha');
}

async function noteEngine(engineId, patch) {
  await store.update(
    KEYS.engineHealth,
    (h) => {
      h[engineId] = { ...(h[engineId] ?? {}), ...patch };
      return h;
    },
    {},
  );
}

async function runSteps(ctx, steps) {
  for (const step of steps) {
    check(ctx.signal);
    if (step.type === 'pause') {
      await ctx.pause(step.ms);
    } else if (step.type === 'scroll') {
      const durationMs = Math.max(16, ctx.T(step.durationMs));
      await agent(ctx, { cmd: 'scroll', distance: step.distance, durationMs }, durationMs + 8000).catch(swallowAgent);
    } else if (step.type === 'move') {
      const durationMs = Math.max(16, ctx.T(ctx.rng.logNormal(650, 0.4)));
      await agent(ctx, { cmd: 'move', durationMs }, durationMs + 8000).catch(swallowAgent);
    } else if (step.type === 'hover') {
      const durationMs = Math.max(16, ctx.T(ctx.rng.logNormal(520, 0.35)));
      await agent(ctx, { cmd: 'hover', index: step.index, durationMs }, durationMs + 8000).catch(swallowAgent);
    } else if (step.type === 'click') {
      return step;
    }
  }
  return null;
}

function swallowAgent(e) {
  if (e instanceof SessionAbort) throw e;
  return null;
}

/** For mayLeave() commands: no answer is no "no". Whether the tab goes anywhere tells. */
function perhapsDone(e) {
  if (e instanceof SessionAbort) throw e;
  return { ok: true };
}

/** Click an organic result and wait until the tab lands off the engine. */
async function clickResult(ctx, target) {
  const { tracker, signal, engine } = ctx;
  const accept = (u) => /^https?:/i.test(u) && !onEngineHost(engine, u);
  let nav = tracker.expect({ accept, startTimeoutMs: NAV_START_TIMEOUT_MS, signal });
  const res = await agent(ctx, { cmd: 'click', index: target.index }).catch(perhapsDone);
  let dest = res?.ok ? await nav.catch(swallowAgent) : (nav.cancel(), null);
  if (!dest) {
    // A slow site may have left the engine without finishing its load yet.
    const tab = await quietly(() => api.tabs.get(ctx.tabId));
    if (tab?.url && accept(tab.url)) return tab.url;
  }
  if (!dest) {
    // The page swallowed the click (or it opened a blocked popup): follow the link directly.
    nav = tracker.expect({ accept, startTimeoutMs: NAV_START_TIMEOUT_MS, signal });
    const res2 = await agent(ctx, { cmd: 'navigate', index: target.index }).catch(swallowAgent);
    dest = res2?.ok ? await nav.catch(swallowAgent) : (nav.cancel(), null);
  }
  return dest;
}

async function readPage(ctx) {
  const { rng, settings } = ctx;
  let scan = null;
  try {
    scan = await agent(ctx, { cmd: 'scan', mode: 'page', waitMs: 0 }, 15_000);
  } catch (e) {
    if (e instanceof SessionAbort) throw e;
  }
  const metrics = scan?.metrics ?? { words: 600, scrollHeight: 2400, viewportHeight: 800 };
  const dwellMs = pageDwellMs(metrics, settings.dwell, rng);
  if (!scan || scan.kind === 'captcha') {
    // No agent on this page (PDF viewer, error page, challenge): just stay a while.
    await ctx.pause(Math.min(dwellMs, settings.dwell.min * 1000 * 1.5));
    return;
  }
  await runSteps(ctx, readingPlan(metrics, dwellMs, rng));
}

async function typeQuery(ctx, text) {
  const { engine, rng, signal, tracker } = ctx;
  let focus;
  try {
    focus = await agent(ctx, { cmd: 'focusSearch', selector: engine.dom.searchBox });
  } catch (e) {
    if (e instanceof SessionAbort) throw e;
    return null;
  }
  if (!focus?.ok) return null;
  const actions = keystrokePlan(focus.value ?? '', text, rng);
  let held = 0; // the pause before a key counts from when the one before it went down
  for (const [i, action] of actions.entries()) {
    await ctx.pause(Math.max(0, action.delay - held));
    // A key made by the browser is held for a moment.
    const hold = realInput.ready() ? keyHoldMs(actions[i + 1]?.delay, rng) : 0;
    const holdMs = ctx.T(hold);
    if (action.type === 'enter') {
      const accept = (u) => isSerpFor(ctx, u) || isCaptchaUrl(engine, u) || isConsentUrl(engine, u);
      const nav = tracker.expect({ accept, startTimeoutMs: NAV_START_TIMEOUT_MS, signal });
      const res = await agent(ctx, { cmd: 'key', action: { type: 'enter' }, form: engine.dom.form, submit: engine.dom.submit, expect: text, holdMs }).catch(perhapsDone);
      if (!res?.ok) {
        nav.cancel();
        return null;
      }
      return nav.catch(swallowAgent);
    }
    const res = await agent(ctx, { cmd: 'key', action: { type: action.type, ch: action.ch }, holdMs }).catch(swallowAgent);
    if (!res?.ok) return null;
    held = res.held ? hold : 0;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Bookkeeping                                                           */
/* ------------------------------------------------------------------ */

async function finalizeRecord(record, settings, { outcome, why }) {
  const endedAt = Date.now();
  const done = record.queries.filter((q) => q.done);
  const finalOutcome = outcome === 'completed' && done.length === record.queries.length ? 'completed' : outcome;

  let scrubbed = null;
  if (settings.scrubHistory && record.visited?.length) {
    scrubbed = await scrubVisits(record.visited);
    // One follow-up pass at the next maintenance alarm catches visits the
    // history service recorded late; failed deletions are retried too.
    const followUp = record.visited.map((e) => ({ url: e.url, t: e.t, until: endedAt + PENDING_SCRUB_TTL_MS }));
    await store.update(KEYS.pendingScrub, (list) => [...(list ?? []), ...followUp].slice(-2000), []);
  }
  if (settings.scrubHistory) await quietly(() => api.history?.deleteUrl({ url: idleUrl() }));

  const summary = {
    id: record.id,
    outcome: finalOutcome,
    why,
    queriesDone: done.length,
    clicks: record.clicks ?? 0,
    engineId: record.engineId,
    personaId: record.personaId,
    topics: done.map((q) => q.topicId),
    scrubbed,
    endedAt,
  };
  await store.update(KEYS.metrics, (m) => recordSession(m, summary), emptyMetrics(endedAt));
  if (done.length) {
    await store.update(
      KEYS.recentQueries,
      (list) => [...(list ?? []), ...done.map((q) => fnv1a(q.text.toLowerCase()))].slice(-RECENT_QUERIES_MAX),
      [],
    );
  }
  if (settings.keepLog) {
    const entry = {
      id: record.id,
      at: record.startedAt,
      endedAt,
      reason: record.reason,
      outcome: finalOutcome,
      why,
      engineId: record.engineId,
      engineName: record.engineName,
      personaId: record.personaId,
      personaName: record.personaName,
      icon: record.icon,
      clicks: record.clicks ?? 0,
      genuine: record.genuine ?? 0, // clicks, key presses and moves the browser made ("Genuine clicks and keys")
      queries: record.queries.map((q) => ({
        text: q.text,
        stage: q.stage,
        topicLabel: q.topicLabel,
        done: q.done,
        clicked: q.clicked,
        typo: Boolean(q.typo),
        correction: Boolean(q.correction),
        refined: Boolean(q.refined), // reworded by the local model
      })),
      scrubbed: scrubbed ? { urls: scrubbed.urlsDeleted, visits: scrubbed.visitsDeleted, kept: scrubbed.kept } : null,
    };
    await store.update(KEYS.log, (log) => [entry, ...(log ?? [])].slice(0, LOG_MAX), []);
  }
  await noteLayout(record, endedAt);
  if (done.length && finalOutcome !== 'aborted') {
    await noteEngine(record.engineId, { lastOkAt: endedAt, consentBlockedAt: null });
    await store.update(
      KEYS.engineHealth,
      (h) => {
        const e = h[record.engineId];
        if (e?.strikes) e.strikes = Math.max(0, e.strikes - 1);
        return h;
      },
      {},
    );
  }
  await store.remove(KEYS.session);
  await callHook('onSessionEnd', settings, summary);
  return summary;
}

/** Maintenance alarm: second scrub pass and retries of failed deletions. */
export async function retryPendingScrub(now = Date.now()) {
  const pending = await store.get(KEYS.pendingScrub, []);
  if (!pending.length) return null;
  const live = pending.filter((e) => (e.until ?? 0) > now);
  const result = await scrubVisits(live);
  // Retry failed deletions until the entry's own deadline; never extend it.
  const until = new Map(live.map((e) => [e.url, e.until]));
  const retry = result.remaining
    .map((e) => ({ url: e.url, t: e.t, until: until.get(e.url) ?? now }))
    .filter((e) => e.until > now);
  await store.set(KEYS.pendingScrub, retry.slice(-500));
  if (result.visitsDeleted || result.urlsDeleted) {
    await store.update(
      KEYS.metrics,
      (m) => {
        m.history.urlsDeleted += result.urlsDeleted;
        m.history.visitsDeleted += result.visitsDeleted;
        return m;
      },
      emptyMetrics(now),
    );
  }
  return result;
}

/**
 * "Resume now": the user lifts an engine's CAPTCHA pause by hand. The strike
 * count stays, so another CAPTCHA soon after pauses the engine twice as long.
 */
export async function clearBackoff(engineId) {
  let cleared = false;
  await store.update(
    KEYS.engineHealth,
    (h) => {
      if (!h[engineId]?.backoffUntil) return h;
      h[engineId] = { ...h[engineId], backoffUntil: null, resumedAt: Date.now() };
      cleared = true;
      return h;
    },
    {},
  );
  return cleared;
}

/** Engine status for the UI: backoff and consent warnings. */
export async function engineStatus(settings, now = Date.now()) {
  const health = await store.get(KEYS.engineHealth, {});
  return enabledEngines(settings).map((engine) => {
    const h = health[engine.id] ?? {};
    return {
      id: engine.id,
      name: engine.name,
      backoffUntil: (h.backoffUntil ?? 0) > now ? h.backoffUntil : null,
      consentBlocked: Boolean(h.consentBlockedAt),
      layoutChanged: Boolean(h.layoutChangedAt),
      lastOkAt: h.lastOkAt ?? null,
    };
  });
}

export { getEngine };
