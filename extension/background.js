/*
 * Lapwing: a Manifest V3 fork of TrackMeNot (Daniel C. Howe and
 * Helen Nissenbaum; Chrome port by Vincent Toubiana).
 * Licensed under the GNU General Public License, version 2. See LICENSE.
 *
 * Background service worker (Chrome) / event page (Firefox).
 *
 * MV3 rules followed here:
 *   - every listener is registered synchronously at top level, so the
 *     browser can wake the worker for it;
 *   - no state lives only in memory: schedule, in-flight session, metrics
 *     and settings are in storage.local, the wake-up is an alarm;
 *   - this context is the single writer of storage; the popup and the
 *     options page send messages.
 */

import { api, features, isFirefox, quietly } from './lib/api.js';
import * as store from './lib/store.js';
import { KEYS } from './lib/store.js';
import {
  DEFAULT_SETTINGS,
  INTENSITY,
  INTENSITY_ORDER,
  compileBlocklist,
  hostMatches,
  mergePatch,
  normalizeHost,
  sanitizeSettings,
  slugify,
} from './lib/settings.js';
import * as scheduler from './lib/scheduler.js';
import * as simulator from './lib/simulator.js';
import * as shield from './lib/shield.js';
import * as cleanup from './lib/cleanup.js';
import * as userLists from './lib/userLists.js';
import * as unwrap from './lib/unwrap.js';
import * as uncloak from './lib/uncloak.js';
import * as googleOff from './lib/googleOff.js';
import * as browserPrivacy from './lib/browserPrivacy.js';
import * as realInput from './lib/realInput.js';
import { USER_SEARCH_FILTERS, learnProfile, listEngines, matchSerp } from './lib/engines.js';
import { decoyShare, emptyMetrics, entropyReport, prune, recordUserSearch } from './lib/metrics.js';
import { allPersonas, enabledPersonas, personaFromSeeds, planSession, registerQueryRefiner, validatePersona } from './lib/queryEngine.js';
import * as localModel from './lib/localModel.js';
import { BUILTIN_PERSONAS } from './lib/personas.js';
import { rng } from './lib/rng.js';

const run = (fn) =>
  Promise.resolve()
    .then(fn)
    .catch((e) => console.error('[TMN]', e));

/* ------------------------------------------------------------------ */
/* Settings (cached for the worker's lifetime, writes serialised)       */
/* ------------------------------------------------------------------ */

let cached = null;
let settingsChain = Promise.resolve();

async function getSettings() {
  if (!cached) cached = sanitizeSettings(await store.get(KEYS.settings, DEFAULT_SETTINGS));
  return cached;
}

function mutateSettings(mutator) {
  const job = settingsChain.then(async () => {
    const prev = await getSettings();
    const next = sanitizeSettings(await mutator(structuredClone(prev)));
    await store.set(KEYS.settings, next);
    cached = next;
    return { prev, next };
  });
  settingsChain = job.catch(() => {});
  return job;
}

/* ------------------------------------------------------------------ */
/* Wiring                                                                */
/* ------------------------------------------------------------------ */

simulator.setHooks({
  onSessionStart: (settings) => scheduler.noteSessionStart(settings),
  onSessionEnd: async () => {
    const settings = await getSettings();
    await scheduler.noteSessionEnd(settings);
  },
  onDecoyTab: async (tabId) => shield.setDecoyTab(tabId, await getSettings()),
});

const iconSet = (variant) => ({
  16: `icons/${variant}-16.png`,
  32: `icons/${variant}-32.png`,
  48: `icons/${variant}-48.png`,
  128: `icons/${variant}-128.png`,
});

async function refreshIcon(settings) {
  await quietly(() => api.action.setIcon({ path: iconSet(settings.enabled ? 'icon' : 'icon-off') }));
  await quietly(() =>
    api.action.setTitle({ title: `Lapwing: decoys ${settings.enabled ? 'on' : 'paused'}` }),
  );
}

async function ensureMaintenanceAlarm() {
  const existing = await quietly(() => api.alarms.get(scheduler.ALARM_MAINTENANCE));
  if (!existing) await api.alarms.create(scheduler.ALARM_MAINTENANCE, { delayInMinutes: 5, periodInMinutes: 30 });
}

async function bootstrap() {
  const settings = await getSettings();
  await shield.applyShield(settings).catch((e) => console.warn('[TMN] shield', e));
  await userLists.apply(settings).catch((e) => console.warn('[TMN] your lists', e));
  await unwrap.apply(settings).catch((e) => console.warn('[TMN] unwrap', e));
  await cleanup.sync(settings).catch((e) => console.warn('[TMN] cleanup', e));
  await ensureMaintenanceAlarm();
  if (features.idle()) {
    await quietly(() => api.idle.setDetectionInterval(900));
    const state = await quietly(() => api.idle.queryState(900));
    if (state) await scheduler.noteIdleState(settings, state);
  }
  await simulator.recover(settings);
  await scheduler.ensureArmed(settings);
  await refreshIcon(settings);
}

/* ------------------------------------------------------------------ */
/* Lifecycle                                                             */
/* ------------------------------------------------------------------ */

api.runtime.onInstalled.addListener((details) =>
  run(async () => {
    if (details.reason === 'install') {
      await mutateSettings(() => structuredClone(DEFAULT_SETTINGS));
      await quietly(() => api.tabs.create({ url: api.runtime.getURL('options/options.html#welcome') }));
    } else {
      await mutateSettings((s) => s); // migrate through sanitizeSettings
    }
    await bootstrap();
  }),
);

api.runtime.onStartup.addListener(() =>
  run(async () => {
    await simulator.cleanupRestoredTabs();
    await bootstrap();
  }),
);

api.permissions?.onAdded?.addListener(() => run(async () => shield.applyShield(await getSettings())));

/* ------------------------------------------------------------------ */
/* Alarms                                                                */
/* ------------------------------------------------------------------ */

api.alarms.onAlarm.addListener((alarm) => run(() => onAlarm(alarm)));

async function onAlarm(alarm) {
  const settings = await getSettings();
  if (alarm.name === scheduler.ALARM_SESSION) {
    const decision = await scheduler.gate(settings);
    if (!decision.run) {
      await scheduler.reschedule(settings, { reason: decision.why });
      return;
    }
    const result = await simulator.runSession(settings, { reason: 'scheduled' });
    if (!result.started) {
      await scheduler.reschedule(settings, { reason: result.why });
      return;
    }
    await result.promise; // keeps this event alive; the session reschedules itself when done
  } else if (alarm.name === scheduler.ALARM_WATCHDOG) {
    await simulator.onWatchdog(settings);
  } else if (alarm.name === scheduler.ALARM_MAINTENANCE) {
    await simulator.retryPendingScrub();
    await store.update(KEYS.metrics, (m) => prune(m), emptyMetrics());
    await simulator.recover(settings);
    await scheduler.ensureArmed(settings);
    await cleanup.sync(settings);
  } else if (alarm.name === cleanup.WIPE_ALARM) {
    await cleanup.onWipeAlarm(settings, { sessionRunning: simulator.isRunning(), skipStoreIds: await decoyStores() });
  }
}

/* ------------------------------------------------------------------ */
/* The user's real searches (timing and engine only, never the query)   */
/* ------------------------------------------------------------------ */

const SKIP_TRANSITIONS = new Set(['reload', 'auto_subframe', 'manual_subframe']);

async function onUserNavigation(d) {
  if (d.frameId !== 0 || d.tabId < 0) return;
  if (SKIP_TRANSITIONS.has(d.transitionType) || d.transitionQualifiers?.includes('forward_back')) return;
  if (d.documentLifecycle === 'prerender') return;
  if (d.tabId === (await simulator.decoyTabId())) return;
  const settings = await getSettings();
  const match = matchSerp(d.url, settings);
  if (!match || match.engine.custom) return;
  await store.update(KEYS.metrics, (m) => recordUserSearch(m, match.engine.id), emptyMetrics());
  if (settings.learnEngineParams) {
    const profile = learnProfile(match.engine, d.url);
    if (profile) await store.update(KEYS.engineProfiles, (p) => ({ ...(p ?? {}), [match.engine.id]: profile }), {});
  }
  await scheduler.noteUserSearch(settings, match.engine.id);
}

api.webNavigation?.onCommitted?.addListener((d) => run(() => onUserNavigation(d)), {
  url: USER_SEARCH_FILTERS.map((f) => ({ ...f })),
});

api.idle?.onStateChanged?.addListener((state) => run(async () => scheduler.noteIdleState(await getSettings(), state)));

api.tabs.onRemoved.addListener((tabId) => run(() => Promise.all([shield.forgetTab(tabId), googleOff.onTabRemoved(tabId)])));

// "Turn off Google's tracking": the next of Google's settings pages has loaded in its tab.
api.webNavigation?.onCompleted?.addListener((d) => run(() => googleOff.onLoaded(d)), { url: googleOff.PAGE_FILTERS });

// "Genuine clicks and keys": Cancel (or the X) on the browser's bar switches it off, as "Put back" does.
realInput.listen(() =>
  run(async () => {
    if (!(await getSettings()).realInput) return;
    await store.set(KEYS.realInput, { cancelledAt: Date.now() }); // first: Settings, if open, looks when the switch changes
    const { prev, next } = await mutateSettings((s) => ({ ...s, realInput: false }));
    await applySideEffects(prev, next);
  }),
);

// Firefox: trackers disguised as the site's own subdomains. Registered here, at the
// top level, so the browser wakes the background for the requests it holds.
uncloak.listen();

// A language model on this computer may reword decoy queries (off by default; lib/localModel.js).
registerQueryRefiner(localModel.refinerFor(getSettings));

/* ------------------------------------------------------------------ */
/* Settings side effects                                                 */
/* ------------------------------------------------------------------ */

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function applySideEffects(prev, next) {
  if (!same(prev.shield, next.shield)) {
    await shield.applyShield(next);
    await shield.setDecoyTab(await simulator.decoyTabId(), next);
  }
  if (prev.shield.autoWipe !== next.shield.autoWipe || prev.shield.enabled !== next.shield.enabled) {
    await cleanup.scheduleAutoWipe(next);
  }
  if (prev.shield.lists !== next.shield.lists || prev.shield.enabled !== next.shield.enabled) {
    await userLists.apply(next).catch((e) => console.warn('[TMN] your lists', e));
  }
  if (prev.shield.unwrapLinks !== next.shield.unwrapLinks || prev.shield.enabled !== next.shield.enabled || !same(prev.shield.allowlist, next.shield.allowlist)) {
    await unwrap.apply(next).catch((e) => console.warn('[TMN] unwrap', e));
  }
  if (prev.enabled && !next.enabled) {
    await simulator.stopSession('paused');
    await simulator.closeDecoyTab();
  }
  if (prev.realInput && !next.realInput) await realInput.letGo(); // a running session goes on without
  if (!prev.realInput && next.realInput) await store.remove(KEYS.realInput);
  if ((prev.surface !== next.surface || prev.isolation !== next.isolation) && !simulator.isRunning()) {
    await simulator.closeDecoyTab();
  }
  if (
    prev.enabled !== next.enabled ||
    prev.intensity !== next.intensity ||
    prev.respectIdle !== next.respectIdle ||
    prev.burstOnUserSearch !== next.burstOnUserSearch
  ) {
    await scheduler.reschedule(next, { reason: 'settings' });
  }
  if (prev.enabled !== next.enabled) await refreshIcon(next);
}

/* ------------------------------------------------------------------ */
/* Status for the popup                                                  */
/* ------------------------------------------------------------------ */

function personaInfo(persona) {
  return persona ? { id: persona.id, name: persona.name, icon: persona.icon ?? '•' } : null;
}

async function collectWarnings(settings, engines, personas) {
  const warnings = [];
  if (engines.length === 0) warnings.push({ id: 'no-engine', text: 'No search engine is enabled for decoys.', action: 'options' });
  const backoff = engines.filter((e) => e.backoffUntil);
  for (const e of backoff) {
    const until = new Date(e.backoffUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    warnings.push({ id: `backoff-${e.id}`, text: `${e.name} asked for a CAPTCHA, so decoys there are paused until ${until}.`, action: 'resume', engine: e.id });
  }
  for (const e of engines.filter((x) => x.layoutChanged)) {
    const others = engines.some((x) => x.id !== e.id && !x.layoutChanged && !x.backoffUntil);
    warnings.push({
      id: `layout-${e.id}`,
      text: others
        ? `${e.name}'s results page looks different: decoys found no results to click there in their last two sessions. Decoys use your other engines for a day; an update to Lapwing may be needed.`
        : `${e.name}'s results page looks different: decoys found no results to click there in their last two sessions. Their searches still add noise; clicks wait for an update to Lapwing.`,
      action: 'retry',
      engine: e.id,
    });
  }
  for (const e of engines.filter((x) => x.consentBlocked)) {
    warnings.push({
      id: `consent-${e.id}`,
      text: `${e.name} showed a consent page to the decoy tab. Turn on Guard › cookie banners, or answer it once on ${e.name}.`,
    });
  }
  if (personas.length === 0) warnings.push({ id: 'no-persona', text: 'Every persona is turned off.', action: 'options' });
  const autoWipe = await cleanup.autoWipeState(settings);
  if (autoWipe.schedule !== 'off' && (autoWipe.blocked === 'permission' || !api.cookies?.getAll)) {
    warnings.push({ id: 'autowipe-permission', text: 'The automatic cookie wipe needs cookie access. Click “Wipe tracking cookies” once to allow it.' });
  }
  if (isFirefox()) {
    const granted = await quietly(() => api.permissions.contains({ origins: ['http://*/*', 'https://*/*'] }));
    if (granted === false) {
      warnings.push({ id: 'permissions', text: 'Website access is not granted yet, so decoys and Guard cannot run.', action: 'welcome' });
    }
  }
  return warnings;
}

async function getStatus({ tabId } = {}) {
  const settings = await getSettings();
  const data = await store.getMany([KEYS.metrics, KEYS.sched, KEYS.log, KEYS.shieldStats]);
  const metrics = data[KEYS.metrics] ?? emptyMetrics();
  const sched = { ...scheduler.DEFAULT_SCHED, ...(data[KEYS.sched] ?? {}) };
  const personas = enabledPersonas(settings);
  const topicCount = personas.reduce((n, p) => n + p.persona.topics.length, 0);
  const session = simulator.snapshot();
  const last = data[KEYS.log]?.[0] ?? null;
  const lastPersona = last ? { id: last.personaId, name: last.personaName, icon: last.icon } : null;
  const fallbackPersona = personaInfo(personas[0]?.persona);
  const tab = tabId != null ? await quietly(() => api.tabs.get(tabId)) : null;
  const engines = await simulator.engineStatus(settings);
  return {
    now: Date.now(),
    firefox: isFirefox(),
    settings,
    presets: INTENSITY,
    order: INTENSITY_ORDER,
    session,
    persona: session ? { id: session.personaId, name: session.personaName, icon: session.icon } : lastPersona ?? fallbackPersona,
    lastSession: last
      ? { at: last.endedAt, outcome: last.outcome, why: last.why, engineName: last.engineName, queries: last.queries.filter((q) => q.done).length }
      : null,
    sched: {
      nextAt: sched.nextAt,
      kind: sched.kind,
      reason: sched.reason,
      dormantUntil: sched.dormantUntil,
      idleState: sched.idleState,
      lastHour: scheduler.sessionsInLast(sched.starts ?? [], scheduler.HOUR),
    },
    metrics: {
      since: metrics.since,
      sessions: metrics.sessions,
      totalSessions: (metrics.sessions.completed ?? 0) + (metrics.sessions.partial ?? 0),
      queries: metrics.queries,
      clicks: metrics.clicks,
      history: metrics.history,
      lastSessionAt: metrics.lastSessionAt,
      byEngine: metrics.byEngine,
      byPersona: metrics.byPersona,
    },
    entropy: entropyReport(metrics, topicCount),
    share: decoyShare(metrics),
    engines,
    shield: tab ? await shield.tabReport(tab, settings) : null,
    shieldStats: data[KEYS.shieldStats] ?? { consentRejected: 0, byCmp: {} },
    autoWipe: await cleanup.autoWipeState(settings),
    lists: await userLists.info(),
    realInput: { on: settings.realInput && realInput.offered() },
    warnings: await collectWarnings(settings, engines, personas),
  };
}

/* ------------------------------------------------------------------ */
/* Personas                                                              */
/* ------------------------------------------------------------------ */

const MAX_PERSONA_BYTES = 200_000;

async function savePersona(persona) {
  if (BUILTIN_PERSONAS.some((p) => p.id === persona.id)) throw new Error('That id belongs to a built-in persona.');
  const { next } = await mutateSettings((s) => {
    s.customPersonas = [...s.customPersonas.filter((p) => p.id !== persona.id), persona];
    s.personas[persona.id] = s.personas[persona.id] ?? { enabled: true, weight: 1 };
    return s;
  });
  if (!next.customPersonas.some((p) => p.id === persona.id)) throw new Error('The persona did not pass validation.');
  return persona;
}

function personaSummary(settings) {
  return allPersonas(settings).map((p) => ({
    id: p.id,
    name: p.name,
    icon: p.icon ?? '•',
    description: p.description ?? '',
    custom: Boolean(p.custom),
    topics: p.topics.map((t) => t.label),
    enabled: settings.personas[p.id]?.enabled ?? true,
    weight: settings.personas[p.id]?.weight ?? 1,
  }));
}

/* ------------------------------------------------------------------ */
/* Messages                                                              */
/* ------------------------------------------------------------------ */

const PAGE_HANDLERS = {
  getStatus,

  async getOptionsData() {
    const settings = await getSettings();
    const engines = listEngines(settings).map((e) => ({
      id: e.id,
      name: e.name,
      custom: Boolean(e.custom),
      urlTemplate: e.urlTemplate ?? null,
      enabled: e.custom ? Boolean(settings.customEngines.find((c) => c.id === e.id)?.enabled) : Boolean(settings.engines[e.id]),
    }));
    return {
      settings,
      defaults: DEFAULT_SETTINGS,
      presets: INTENSITY,
      order: INTENSITY_ORDER,
      personas: personaSummary(settings),
      engines,
      engineStatus: await simulator.engineStatus(settings),
      firefox: isFirefox(),
      uncloak: { supported: uncloak.supported(), proxiedAt: await uncloak.proxiedAt() },
      permissionsGranted: (await quietly(() => api.permissions.contains({ origins: ['http://*/*', 'https://*/*'] }))) ?? true,
      shieldStats: await store.get(KEYS.shieldStats, { consentRejected: 0, byCmp: {} }),
      lastWipe: await store.get(KEYS.lastWipe, null),
      autoWipe: await cleanup.autoWipeState(settings),
      google: await googleOff.status(),
      browserPrivacy: await browserPrivacy.status(),
      realInput: { offered: realInput.offered(), ...(await store.get(KEYS.realInput, {})) },
    };
  },

  async updateSettings({ patch }) {
    const { prev, next } = await mutateSettings((s) => mergePatch(s, patch));
    await applySideEffects(prev, next);
    return { settings: next };
  },

  async runNow() {
    const result = await simulator.runSession(await getSettings(), { reason: 'manual' });
    return { started: result.started, why: result.why ?? null };
  },

  async stopSession() {
    return { stopped: await simulator.stopSession('stopped') };
  },

  // "Wipe tracking cookies" (popup and settings). The page asks for the
  // optional "cookies" permission first, in the click that started it.
  async 'shield:wipeCookies'() {
    if (!api.cookies?.getAll) throw new Error('Allow cookie access first: the browser asks when you click the button.');
    const result = await cleanup.wipe({ skipStoreIds: await decoyStores() });
    await cleanup.afterManualWipe(await getSettings());
    return result;
  },

  // "Your lists" in Settings: the domains themselves (thousands, so only on request).
  async 'lists:get'() {
    return userLists.load();
  },

  async 'lists:save'({ block, cookies }) {
    return userLists.save({ block: String(block ?? ''), cookies: String(cookies ?? '') }, await getSettings());
  },

  // Settings › Google: Google's own switches (lib/googleOff.js), and the browser's (lib/browserPrivacy.js).
  'google:status': () => googleOff.status(),
  async 'google:start'({ ids }) {
    await googleOff.start(ids);
    return googleOff.status();
  },
  async 'google:putBack'() {
    await googleOff.putBack();
    return googleOff.status();
  },
  async 'google:stop'() {
    await googleOff.stop();
    return googleOff.status();
  },
  'browser:turnOff': ({ ids }) => browserPrivacy.turnOff(ids),
  'browser:putBack': () => browserPrivacy.putBack(),

  // "Resume now" on an engine paused after a CAPTCHA.
  async 'engines:resume'({ id }) {
    const settings = await getSettings();
    const resumed = await simulator.clearBackoff(String(id ?? ''));
    if (resumed && settings.enabled) await scheduler.reschedule(settings, { reason: 'settings' });
    return { resumed, engineStatus: await simulator.engineStatus(settings) };
  },

  // "Try again" on an engine whose results page looked changed.
  async 'engines:retryLayout'({ id }) {
    const settings = await getSettings();
    const cleared = await simulator.clearLayoutFlag(String(id ?? ''));
    return { cleared, engineStatus: await simulator.engineStatus(settings) };
  },

  /** "Try it" in Settings: one decoy-like query through the local model, with the saved settings. */
  async 'refiner:test'() {
    const { refiner } = await getSettings();
    const sample = { query: 'best budget mechanical keyboard for typing', stage: 'compare', persona: 'Home office tinkerer', topic: 'Keyboards', history: [] };
    const t0 = Date.now();
    try {
      const text = await localModel.ask(refiner, sample);
      if (!text) throw new localModel.RefinerError('empty');
      return { ok: true, from: sample.query, text, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: localModel.explain(e, refiner), code: e?.code ?? null };
    }
  },

  async previewSession({ personaId }) {
    const settings = await getSettings();
    const persona = allPersonas(settings).find((p) => p.id === personaId) ?? enabledPersonas(settings)[0]?.persona;
    if (!persona) throw new Error('No persona to preview.');
    return planSession(persona, { rng, isBlocked: compileBlocklist(settings.queryBlocklist) });
  },

  async savePersonaFromSeeds({ name, icon, seeds, facets, id }) {
    const safeId = typeof id === 'string' && id.startsWith('custom-') ? id : undefined;
    return { persona: await savePersona(personaFromSeeds({ name, icon, seeds, facets, id: safeId })) };
  },

  async importPersona({ persona }) {
    if (!persona || typeof persona !== 'object') throw new Error('Not a persona file.');
    if (JSON.stringify(persona).length > MAX_PERSONA_BYTES) throw new Error('The persona file is too large.');
    const p = structuredClone(persona);
    p.id = typeof p.id === 'string' && /^custom-[a-z0-9-]{1,40}$/.test(p.id) ? p.id : slugify(p.name ?? 'imported', 'custom-');
    p.custom = true;
    const check = validatePersona(p);
    if (!check.ok) throw new Error(check.errors.slice(0, 5).join('; '));
    return { persona: await savePersona(p) };
  },

  async deletePersona({ id }) {
    await mutateSettings((s) => {
      s.customPersonas = s.customPersonas.filter((p) => p.id !== id);
      delete s.personas[id];
      return s;
    });
    return { deleted: id };
  },

  async exportPersona({ id }) {
    const persona = allPersonas(await getSettings()).find((p) => p.id === id);
    if (!persona) throw new Error('Unknown persona.');
    return { persona };
  },

  async getLog() {
    return { log: await store.get(KEYS.log, []) };
  },

  async clearLog() {
    await store.set(KEYS.log, []);
    return { cleared: true };
  },

  async clearData() {
    await Promise.all([
      store.set(KEYS.metrics, emptyMetrics()),
      store.set(KEYS.log, []),
      store.set(KEYS.recentQueries, []),
      store.set(KEYS.engineHealth, {}),
      store.set(KEYS.engineProfiles, {}),
      store.set(KEYS.shieldStats, { consentRejected: 0, byCmp: {}, since: Date.now() }),
    ]);
    return { cleared: true };
  },

  async 'shield:report'({ tabId }) {
    const settings = await getSettings();
    const tab = tabId != null ? await quietly(() => api.tabs.get(tabId)) : null;
    return {
      report: tab ? await shield.tabReport(tab, settings) : null,
      stats: await store.get(KEYS.shieldStats, { consentRejected: 0, byCmp: {} }),
      settings: settings.shield,
      lists: await userLists.info(),
    };
  },

  async 'shield:rejectNow'({ tabId }) {
    const tab = tabId != null ? await quietly(() => api.tabs.get(tabId)) : null;
    if (!/^https?:/i.test(tab?.url ?? '')) throw new Error('Cookie banners can only be answered on websites.');
    const result = await shield.rejectNow(tab);
    return { result, report: await shield.tabReport(tab, await getSettings()) };
  },

  // "Show it": the hidden banner comes back, and banners stay on this site.
  async 'shield:showBanner'({ tabId }) {
    const tab = tabId != null ? await quietly(() => api.tabs.get(tabId)) : null;
    const h = normalizeHost(tab?.url ?? '');
    if (!h || !/^https?:/i.test(tab.url)) throw new Error('Banners can only be shown on websites.');
    const { prev, next } = await mutateSettings((s) => {
      if (!hostMatches(h, s.shield.showBanners)) s.shield.showBanners = [...s.shield.showBanners.slice(-499), h];
      return s;
    });
    await applySideEffects(prev, next);
    await shield.showBanners(tab);
    return { report: await shield.tabReport(tab, next) };
  },

  // "Hide them again": the site leaves the "Show it" list, and this page's banner goes.
  async 'shield:hideBanners'({ tabId }) {
    const tab = tabId != null ? await quietly(() => api.tabs.get(tabId)) : null;
    const h = normalizeHost(tab?.url ?? '');
    if (!h || !/^https?:/i.test(tab.url)) throw new Error('Banners can only be hidden on websites.');
    const { prev, next } = await mutateSettings((s) => {
      s.shield.showBanners = s.shield.showBanners.filter((e) => !(h === e || h.endsWith(`.${e}`)));
      return s;
    });
    await applySideEffects(prev, next);
    const result = await shield.rejectNow(tab);
    return { result, report: await shield.tabReport(tab, next) };
  },

  // The unwrap page: a click-tracking redirect was skipped (counted), or the user chose to go through one.
  async 'unwrap:done'() {
    await store.update(KEYS.shieldStats, (s) => ({ ...s, unwrapped: (s.unwrapped ?? 0) + 1 }), { consentRejected: 0, byCmp: {}, since: Date.now() });
    return null;
  },
  async 'unwrap:allowOnce'({ link }, sender) {
    await unwrap.allowOnce(sender.tab?.id, String(link ?? ''));
    return null;
  },

  async 'shield:toggleSite'({ host }) {
    const h = normalizeHost(host);
    if (!h) throw new Error('Protection can only be changed for websites.');
    const { prev, next } = await mutateSettings((s) => {
      const matching = s.shield.allowlist.filter((e) => h === e || h.endsWith(`.${e}`));
      s.shield.allowlist = matching.length ? s.shield.allowlist.filter((e) => !matching.includes(e)) : [...s.shield.allowlist, h];
      return s;
    });
    await applySideEffects(prev, next);
    return { host: h, allowlisted: hostMatches(h, next.shield.allowlist) };
  },
};

const CONTENT_HANDLERS = {
  // A cookie-banner result. For "no way to refuse", the answer says whether
  // the page may hide the banner; a wall inside a frame is hidden from the
  // page around it, here.
  async 'shield:consent'(msg, sender) {
    await shield.recordConsent(sender.tab, msg);
    if (msg.action !== 'no-reject-option' || msg.hidden) return null;
    const hide = shield.bannersHiddenOn(await getSettings(), sender.tab?.url);
    if (!hide || !sender.frameId) return { hide };
    if (await shield.hideFrameBanner(sender.tab, msg.host)) await shield.recordConsent(sender.tab, { ...msg, hidden: true });
    return { hide: false };
  },
  // The helper on Google's settings pages. It is answered only in the tab of a run the user started.
  'google:job': (msg, sender) => googleOff.job(sender),
  'google:pressing': (msg, sender) => googleOff.pressing(sender, msg),
  'google:asking': (msg, sender) => googleOff.asking(sender, msg),
  'google:report': (msg, sender) => googleOff.report(sender, msg),
  'google:choose': (msg, sender) => googleOff.choose(sender, msg),
  async 'google:results'(msg, sender) {
    if (await googleOff.isRunTab(sender)) await openSettings('google');
    return null;
  },
  // The decoy agent saw a click, a key press or a wheel turn in the decoy tab: the user's, unless the
  // browser makes the decoys' own and the tab is not in front of anybody.
  async 'decoy:handover'(msg, sender) {
    if (realInput.holds(sender.tab?.id) && !(await realInput.seen(sender.tab))) return { yours: false };
    await simulator.handover(sender.tab?.id ?? null);
    return { yours: true };
  },
  // The decoy agent asks the browser to make a click, a key press or a move ("Genuine clicks and keys").
  'decoy:input': (msg, sender) => realInput.make(sender, msg),
  // The site-storage cleaner finished on a site (lib/cleanup.js). The site is
  // the sender's own top frame, never a name the page could supply.
  async 'storage:cleaned'(msg, sender) {
    if (sender.frameId !== 0) return null;
    let host;
    try {
      host = new URL(sender.url).hostname;
    } catch {
      return null;
    }
    // Firefox's decoy container has storage of its own: cleaning it there says nothing about the user's.
    if (sender.tab?.cookieStoreId && (await decoyStores()).includes(sender.tab.cookieStoreId)) return null;
    // In Chrome the decoy tab shares the user's storage, so the site is clean
    // now; but the user did not open it, so it is not counted as one they did.
    const byDecoy = sender.tab?.id != null && sender.tab.id === (await simulator.decoyTabId());
    await cleanup.noteCleaned(host, byDecoy ? { tracking: 0, consent: 0 } : msg.removed);
    return null;
  },
};

// The unwrap page is reached by websites' links, so in Chrome it lives at a per-session URL of its own.
const isExtensionPage = (sender) =>
  typeof sender.url === 'string' && (sender.url.startsWith(api.runtime.getURL('')) || sender.url.split('#')[0] === api.runtime.getURL(unwrap.PAGE));

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || sender.id !== api.runtime.id) return false;
  // Extension pages get the full API; content scripts may only report a
  // cookie-banner result or a cleaned site, hand the decoy tab to the user, ask
  // for input in it, or work through Google's settings in a run the user started.
  const table = isExtensionPage(sender) ? PAGE_HANDLERS : sender.tab ? CONTENT_HANDLERS : null;
  if (!table || !Object.hasOwn(table, msg.type)) return false;
  Promise.resolve()
    .then(() => table[msg.type](msg, sender))
    .then(
      (result) => sendResponse({ ok: true, result }),
      (error) => sendResponse({ ok: false, error: String(error?.message ?? error) }),
    );
  return true;
});

/** Settings, at a section: in the tab where it is open already, if any. */
async function openSettings(section) {
  const page = api.runtime.getURL('options/options.html');
  const url = `${page}#${section}`;
  const [open] = (await quietly(() => api.tabs.query({ url: `${page}*` }))) ?? [];
  if (!open) return api.tabs.create({ url });
  await quietly(() => api.windows.update(open.windowId, { focused: true }));
  return api.tabs.update(open.id, { active: true, url });
}

/** Cookie stores that belong to the decoys (Firefox's container), which wipes leave alone. */
async function decoyStores() {
  return [await simulator.decoyCookieStoreId()].filter(Boolean);
}

// Re-arm on every worker start: alarms survive restarts, but a browser that
// was closed through a scheduled time may have dropped the alarm.
run(async () => {
  const settings = await getSettings();
  await scheduler.ensureArmed(settings);
});
