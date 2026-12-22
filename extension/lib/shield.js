/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Guard: protection for the user's own browsing.
 *
 *   - Tracker blocking with static declarativeNetRequest rulesets, one per
 *     category (ads, analytics, social, session recording, fingerprinting),
 *     third-party requests only. Google Analytics / Tag Manager are swapped
 *     for a no-op surrogate so sites waiting on their callbacks still work.
 *   - Tracking-parameter stripping (utm_*, gclid, fbclid, ...) on top-level
 *     navigations.
 *   - Global Privacy Control: the Sec-GPC header and navigator.globalPrivacyControl.
 *   - Cookie banners: content scripts that click "Reject all" / "Only
 *     necessary" (never "Accept"), through known CMP rules, CMP JavaScript
 *     APIs and a multilingual heuristic.
 *   - A per-site allowlist (dynamic allowAllRequests rule) for breakage.
 *   - The decoy tab is exempted from blocking by default (a session rule
 *     scoped to its tab id), so trackers *see* the decoy browsing: that is
 *     the poisoning half of Lapwing. GPC still applies there, so the
 *     decoy tab sends the same signals as the user's real tabs.
 */

import { api, features, quietly, withTimeout } from './api.js';
import * as store from './store.js';
import { KEYS } from './store.js';
import { SHIELD_CATEGORIES, hostMatches } from './settings.js';
import { listKindOf } from './userLists.js';
import { blockedOnPage, tabKey as uncloakTabKey } from './uncloak.js';
import { SETTINGS_PAGES } from '../data/google-settings.js';

export const RULESETS = Object.freeze(['gpc', 'params', 'surrogates', ...SHIELD_CATEGORIES]);
const BLOCKING_RULESETS = new Set([...SHIELD_CATEGORIES, 'surrogates']);
const ALLOWLIST_RULE_ID = 1;
const DECOY_RULE_ID = 1;
const PRIORITY_ALLOWLIST = 1000;
const PRIORITY_DECOY = 2000;
const RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'other',
];
const SCRIPT_IDS = ['tmn-consent', 'tmn-consent-main', 'tmn-gpc'];
const WEB = ['http://*/*', 'https://*/*'];

const hostOf = (url) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
};

/** Rulesets that should be enabled for these Guard settings. */
export function desiredRulesets(shield) {
  const on = new Set();
  if (!shield?.enabled) return on;
  if (shield.gpc) on.add('gpc');
  if (shield.stripParams) on.add('params');
  for (const category of SHIELD_CATEGORIES) if (shield.categories?.[category]) on.add(category);
  if (shield.categories?.analytics) on.add('surrogates');
  return on;
}

export function allowlistRule(allowlist) {
  if (!allowlist?.length) return null;
  return {
    id: ALLOWLIST_RULE_ID,
    priority: PRIORITY_ALLOWLIST,
    action: { type: 'allowAllRequests' },
    condition: { requestDomains: [...allowlist], resourceTypes: ['main_frame'] },
  };
}

/** Content scripts that should be registered for these settings. */
export function desiredScripts(settings) {
  const sh = settings.shield;
  if (!sh?.enabled) return [];
  const excludeMatches = [...SETTINGS_PAGES, ...(sh.allowlist ?? []).flatMap((h) => [`*://${h}/*`, `*://*.${h}/*`])];
  const scripts = [];
  if (sh.consent) {
    scripts.push({
      id: 'tmn-consent',
      matches: WEB,
      excludeMatches,
      js: ['content/consent-rules.js', 'content/consent-text.js', 'content/consent.js'],
      runAt: 'document_end',
      allFrames: true,
      persistAcrossSessions: true,
    });
    scripts.push({
      id: 'tmn-consent-main',
      matches: WEB,
      excludeMatches,
      js: ['content/consent-main.js'],
      runAt: 'document_end',
      allFrames: true,
      persistAcrossSessions: true,
      world: 'MAIN',
    });
  }
  if (sh.gpc) {
    scripts.push({
      id: 'tmn-gpc',
      matches: WEB,
      js: ['content/gpc-main.js'],
      runAt: 'document_start',
      allFrames: true,
      persistAcrossSessions: true,
      world: 'MAIN',
    });
  }
  return scripts;
}

const signature = (s) =>
  JSON.stringify([s.matches, s.excludeMatches ?? [], s.js, s.runAt ?? 'document_idle', Boolean(s.allFrames), s.world ?? 'ISOLATED']);

async function syncContentScripts(settings) {
  if (!features.registerContentScripts()) return { registered: [] };
  const want = desiredScripts(settings);
  const have = (await quietly(() => api.scripting.getRegisteredContentScripts({ ids: SCRIPT_IDS }))) ?? [];
  const wantById = new Map(want.map((s) => [s.id, s]));
  const stale = have.filter((s) => !wantById.has(s.id) || signature(wantById.get(s.id)) !== signature(s)).map((s) => s.id);
  if (stale.length) await quietly(() => api.scripting.unregisterContentScripts({ ids: stale }));
  const present = new Set(have.map((s) => s.id).filter((id) => !stale.includes(id)));
  const registered = [...present];
  for (const script of want) {
    if (present.has(script.id)) continue;
    try {
      await api.scripting.registerContentScripts([script]);
      registered.push(script.id);
    } catch (e) {
      // world: 'MAIN' needs Chrome 111+ / Firefox 128+; the isolated parts still work.
      if (script.world !== 'MAIN') console.warn('[TMN] content script registration failed', script.id, e);
    }
  }
  return { registered };
}

/** Bring rulesets, the allowlist rule and content scripts in line with settings. */
export async function applyShield(settings) {
  const sh = settings.shield;
  if (features.dnr()) {
    const dnr = api.declarativeNetRequest;
    const want = desiredRulesets(sh);
    const current = new Set((await quietly(() => dnr.getEnabledRulesets())) ?? []);
    const enableRulesetIds = RULESETS.filter((id) => want.has(id) && !current.has(id));
    const disableRulesetIds = RULESETS.filter((id) => !want.has(id) && current.has(id));
    if (enableRulesetIds.length || disableRulesetIds.length) {
      await dnr.updateEnabledRulesets({ enableRulesetIds, disableRulesetIds });
    }
    const rule = sh.enabled ? allowlistRule(sh.allowlist) : null;
    await dnr.updateDynamicRules({ removeRuleIds: [ALLOWLIST_RULE_ID], addRules: rule ? [rule] : [] });
    // Chrome's built-in action count would include the GPC header rule, which
    // matches every request, so the badge would show a page's request count
    // rather than what was blocked. The popup reports real per-page counts
    // instead. The preference persists across sessions, so clear it explicitly.
    if (dnr.setExtensionActionOptions) {
      await quietly(() => dnr.setExtensionActionOptions({ displayActionCountAsBadgeText: false }));
    }
  }
  await syncContentScripts(settings);
  return { rulesets: [...desiredRulesets(sh)] };
}

/** Exempt (or stop exempting) the decoy tab from blocking. */
export async function setDecoyTab(tabId, settings) {
  const dnr = api.declarativeNetRequest;
  if (!dnr?.updateSessionRules) return;
  const exempt = tabId != null && settings?.shield?.enabled;
  // Poisoning on: nothing is blocked in the decoy tab. Off: it is protected
  // like the user's tabs, except that its top-level navigations are left
  // alone, so a click on a result still reaches the engine's click logger
  // (lib/unwrap.js would otherwise skip it).
  const resourceTypes = settings?.shield?.poisonDecoyTab ? RESOURCE_TYPES : ['main_frame'];
  await quietly(() =>
    dnr.updateSessionRules({
      removeRuleIds: [DECOY_RULE_ID],
      addRules: exempt
        ? [
            {
              id: DECOY_RULE_ID,
              priority: PRIORITY_DECOY,
              action: { type: 'allow' },
              condition: { tabIds: [tabId], resourceTypes },
            },
          ]
        : [],
    }),
  );
}

/* ------------------------------------------------------------------ */
/* Per-tab reporting                                                     */
/* ------------------------------------------------------------------ */

const CONSENT_RANK = { rejected: 4, 'no-reject-option': 2, detected: 1 };
// A banner hidden on the page outranks one left showing (another frame's report does not undo it).
const consentRank = (r) => (CONSENT_RANK[r?.action] ?? 0) + (r?.action === 'no-reject-option' && r.hidden ? 1 : 0);

/** The document in the tab's main frame: Chrome gives it an id (Firefox does not, so null). */
async function pageIdOf(tabId) {
  const frame = await quietly(() => api.webNavigation.getFrame({ tabId, frameId: 0 }));
  return frame?.documentId ?? null;
}

/** Same page as an earlier report: same document where the browser says, else same host. */
const samePage = (prev, page, host) => Boolean(prev) && (prev.page && page ? prev.page === page : prev.host === host);

/** A consent module report from a content script (any frame of the tab). */
export async function recordConsent(tab, report) {
  if (!tab?.id || tab.id < 0 || !report?.action) return;
  const key = `tab:${tab.id}`;
  const host = hostOf(tab.url) ?? report.host ?? null;
  const page = await pageIdOf(tab.id);
  const prev = await store.session.get(key, null);
  const same = samePage(prev, page, host);
  if (same && consentRank(prev) > consentRank(report)) return;
  await store.session.set(key, {
    host,
    page,
    cmp: String(report.cmp ?? 'generic').slice(0, 40),
    action: report.action,
    method: String(report.method ?? '').slice(0, 20),
    hidden: report.action === 'no-reject-option' && report.hidden === true,
    at: Date.now(),
  });
  // One banner per page: a second layer (or a second frame) is not a second rejection.
  if (report.action === 'rejected' && !(same && prev.action === 'rejected')) {
    await store.update(
      KEYS.shieldStats,
      (s) => {
        s.consentRejected = (s.consentRejected ?? 0) + 1;
        const cmp = String(report.cmp ?? 'generic').slice(0, 40);
        s.byCmp = s.byCmp ?? {};
        s.byCmp[cmp] = (s.byCmp[cmp] ?? 0) + 1;
        return s;
      },
      { consentRejected: 0, byCmp: {}, since: Date.now() },
    );
  }
}

export const forgetTab = (tabId) => Promise.all([store.session.remove(`tab:${tabId}`), store.session.remove(uncloakTabKey(tabId))]);

/**
 * May a banner that offers no way to refuse be hidden on this page? Guard
 * on, hiding on, and neither "Show it" nor "protection off" for the site.
 */
export function bannersHiddenOn(settings, url) {
  const sh = settings?.shield;
  const host = hostOf(url);
  return Boolean(host && sh?.enabled && sh.hideBanners && !hostMatches(host, sh.showBanners ?? []) && !hostMatches(host, sh.allowlist ?? []));
}

/** A consent wall in a frame from `frameHost` offered no way to refuse: hide it from the page around it. */
export async function hideFrameBanner(tab, frameHost) {
  if (!tab?.id || !frameHost) return false;
  const results = await quietly(() =>
    api.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      func: (host) => globalThis.__tmnConsentHideFrame?.(host) ?? false,
      args: [String(frameHost)],
    }),
  );
  return results?.[0]?.result === true;
}

/** "Show it": bring back the banner hidden on this page. */
export async function showBanners(tab) {
  if (!tab?.id) return 0;
  const results = await quietly(() =>
    api.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] }, func: () => globalThis.__tmnConsentShow?.() ?? 0 }),
  );
  const key = `tab:${tab.id}`;
  const record = await store.session.get(key, null);
  if (record?.hidden) await store.session.set(key, { ...record, hidden: false });
  return Number(results?.[0]?.result) || 0;
}

/** The cookie-banner scripts, for a page that loaded before they were registered (or with them off). */
async function injectConsent(tabId) {
  const target = { tabId, allFrames: true };
  await quietly(() => api.scripting.executeScript({ target, files: ['content/consent-main.js'], world: 'MAIN' }));
  await api.scripting.executeScript({ target, files: ['content/consent-rules.js', 'content/consent-text.js', 'content/consent.js'] });
}

const RANK = { rejected: 3, 'no-reject-option': 2, none: 1 };

/** The most telling of the frames' answers: a fresh rejection, then an earlier one, then "no way to reject" (hidden first). */
export function bestAnswer(answers) {
  let best = null;
  const score = (a) => (RANK[a?.action] ?? 0) * 2 + ((a?.action === 'rejected' && !a.earlier) || (a?.action === 'no-reject-option' && a.hidden) ? 1 : 0);
  for (const a of answers) if (a && score(a) > score(best)) best = a;
  return best ?? { action: 'none' };
}

/**
 * "Reject cookies on this page": run the cookie-banner engine now in every
 * frame of the tab and return what it did ({action: 'rejected' | 'no-reject-option' | 'none', cmp, earlier}).
 * Works with automatic rejection switched off, and on pages that predate the extension.
 * The engine is called through scripting.executeScript rather than a message,
 * so it never answers (or swallows) messages meant for other content scripts.
 */
export async function rejectNow(tab, now = Date.now()) {
  const call = async (waitMs) => {
    const results = await withTimeout(
      api.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: (options) => globalThis.__tmnConsentRun?.(options) ?? null,
        args: [{ since: now, waitMs }],
      }),
      15_000,
      'cookie banner',
    );
    return (results ?? []).map((r) => r?.result ?? null);
  };
  let answers = await call(0);
  if (answers.every((a) => a === null)) {
    // Not in this page: rejection is off, or the page loaded before it was on.
    await injectConsent(tab.id);
    answers = await call(0);
  }
  const best = bestAnswer(answers);
  // Nothing rejected on this page yet: give a banner that is still loading a few seconds.
  return best.action === 'rejected' ? best : bestAnswer([best, ...(await call(4000))]);
}

/** When did the document in this tab start loading? (to count only its matches) */
async function documentStart(tabId) {
  const results = await quietly(() =>
    api.scripting.executeScript({ target: { tabId, frameIds: [0] }, func: () => performance.timeOrigin }),
  );
  const value = results?.[0]?.result;
  return Number.isFinite(value) ? Math.floor(value) : null;
}

/**
 * Guard status for the popup's current tab: blocked requests by category
 * on this page (getMatchedRules is available for the active tab through
 * activeTab), the cookie-banner result and the allowlist state.
 */
export async function tabReport(tab, settings) {
  const sh = settings.shield;
  const host = hostOf(tab?.url);
  const report = {
    host,
    supported: Boolean(host),
    enabled: Boolean(sh.enabled),
    allowlisted: host ? hostMatches(host, sh.allowlist) : false,
    bannersShown: host ? hostMatches(host, sh.showBanners ?? []) : false, // "Show it" was chosen for this site
    blocked: null,
    byCategory: null, // the categories, and "lists" for Your lists
    cookieless: null, // requests that went out without cookies (your cookie list)
    // Why there are no counts: 'unsupported' (no getMatchedRules in this
    // browser) or 'no-access' (activeTab not granted for this tab, which a
    // click on the toolbar button does, or the browser's call quota ran out).
    countsWhy: null,
    consent: null,
    cloaked: null, // trackers disguised as this site's own subdomains, blocked (Firefox)
  };
  if (!tab?.id || !host) return report;
  const dnr = api.declarativeNetRequest;
  const since = await documentStart(tab.id);
  if (!dnr?.getMatchedRules) report.countsWhy = 'unsupported';
  else {
    const res = await quietly(() => dnr.getMatchedRules(since ? { tabId: tab.id, minTimeStamp: since } : { tabId: tab.id }));
    if (res?.rulesMatchedInfo) {
      const byCategory = Object.fromEntries([...SHIELD_CATEGORIES, 'lists'].map((c) => [c, 0]));
      let blocked = 0;
      let cookieless = 0;
      for (const info of res.rulesMatchedInfo) {
        const id = info.rule?.rulesetId;
        if (id === '_dynamic') {
          const kind = listKindOf(info.rule.ruleId);
          if (kind === 'block') {
            byCategory.lists++;
            blocked++;
          } else if (kind === 'cookies') cookieless++;
          continue;
        }
        if (!BLOCKING_RULESETS.has(id)) continue;
        const category = id === 'surrogates' ? 'analytics' : id;
        byCategory[category]++;
        blocked++;
      }
      report.blocked = blocked;
      report.byCategory = byCategory;
      report.cookieless = cookieless;
    } else report.countsWhy = 'no-access';
  }
  // Blocked by lib/uncloak.js, not by a rule: counted with their category.
  const cloaked = await blockedOnPage(tab.id, host, since);
  if (cloaked.length) {
    report.cloaked = cloaked.map(({ host: h, vendor, category, domain }) => ({ host: h, vendor, category, domain }));
    if (report.byCategory) {
      for (const c of cloaked) report.byCategory[c.category in report.byCategory ? c.category : 'analytics']++;
      report.blocked += cloaked.length;
    }
  }
  const consent = await store.session.get(`tab:${tab.id}`, null);
  if (consent && consent.host === host && (!consent.page || consent.page === (await pageIdOf(tab.id)))) report.consent = consent;
  return report;
}

/** Toggle protection for a site; returns the new allowlist. */
export function toggleAllowlist(allowlist, host) {
  const list = [...(allowlist ?? [])];
  const i = list.indexOf(host);
  if (i >= 0) list.splice(i, 1);
  else list.push(host);
  return list;
}
