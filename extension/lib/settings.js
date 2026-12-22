/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Settings schema, defaults, intensity presets and sanitisation. Every write
 * goes through sanitizeSettings() so malformed patches (or a corrupted
 * storage area) can never put the background into an invalid state.
 */

import { validatePersona } from './queryEngine.js';
import { DEFAULT_TIMEOUT_MS, PROVIDERS, loopbackOrigin } from './localModel.js';

export const SETTINGS_SCHEMA = 1;

/**
 * Intensity presets. `sessionsPerHour` is the long-run mean session rate
 * while the user is active (before daily caps and dormancy). `branching` is
 * the Hawkes branching ratio n (< 1): the expected number of follow-up
 * sessions each session triggers, which produces bursts. `userSearchBoost`
 * is the expected number of extra decoy sessions a real user search triggers.
 */
export const INTENSITY = Object.freeze({
  low: Object.freeze({
    label: 'Low',
    sessionsPerHour: 0.5,
    branching: 0.3,
    userSearchBoost: 0.6,
    dormancyChance: 0.22,
    maxPerHour: 2,
    maxPerDay: 10,
  }),
  balanced: Object.freeze({
    label: 'Balanced',
    sessionsPerHour: 1.25,
    branching: 0.35,
    userSearchBoost: 1.2,
    dormancyChance: 0.15,
    maxPerHour: 4,
    maxPerDay: 24,
  }),
  aggressive: Object.freeze({
    label: 'Aggressive',
    sessionsPerHour: 3,
    branching: 0.4,
    userSearchBoost: 2,
    dormancyChance: 0.08,
    maxPerHour: 8,
    maxPerDay: 60,
  }),
});

export const INTENSITY_ORDER = ['low', 'balanced', 'aggressive'];

/** Terms that must never appear in a decoy query (whole word; `*` = prefix). */
export const DEFAULT_QUERY_BLOCKLIST = Object.freeze([
  'porn', 'porno', 'xxx', 'nude*', 'sex', 'sexy', 'escort*', 'onlyfans',
  'bomb*', 'explosive*', 'detonat*', 'firearm*', 'rifle*', 'pistol*', 'ammo', 'ammunition',
  'terror*', 'jihad*', 'extremis*', 'assassinat*', 'murder*', 'kill', 'killing',
  'suicide', 'overdose', 'self harm', 'cocaine', 'heroin', 'fentanyl', 'meth', 'narcotic*',
  'abortion', 'pregnan*', 'hiv', 'std', 'cancer', 'tumor', 'diagnos*', 'symptom*', 'depression', 'antidepressant*',
  'bankruptcy', 'payday', 'foreclosure', 'debt relief', 'deportation', 'arrest*', 'lawsuit*',
]);

/**
 * Click-through denylist: sites where a logged-in visit becomes visible
 * activity (profile-view notifications, watch history) or changes your
 * recommendations. Matched against the result host and its parents.
 */
export const DEFAULT_CLICK_DENYLIST = Object.freeze([
  'linkedin.com', 'facebook.com', 'instagram.com', 'threads.net', 'x.com', 'twitter.com',
  'tiktok.com', 'snapchat.com', 'youtube.com', 'youtu.be', 'pinterest.com', 'quora.com',
  'amazon.com', 'amazon.co.uk', 'amazon.de', 'amazon.ca',
]);

export const SHIELD_CATEGORIES = Object.freeze(['ads', 'analytics', 'social', 'replay', 'fingerprinting']);
export const AUTO_WIPE = Object.freeze(['off', 'daily', 'weekly', 'monthly']);

export const DEFAULT_SETTINGS = Object.freeze({
  schema: SETTINGS_SCHEMA,
  enabled: false, // decoys are opt-in: the onboarding page starts them
  onboarded: false,
  intensity: 'balanced',
  engines: { google: true, bing: true, yahoo: false, duckduckgo: false },
  customEngines: [],
  personas: {},
  customPersonas: [],
  surface: 'tab', // 'tab' (background tab in a 'decoy' group) | 'window' (minimised window)
  isolation: 'container', // Firefox only: 'container' | 'shared'
  clickThrough: true,
  realInput: false, // Chromium: the browser makes the decoys' clicks and keys (lib/realInput.js), and shows a bar about it
  dwell: { min: 8, max: 45 },
  burstOnUserSearch: true,
  respectIdle: true,
  learnEngineParams: true,
  scrubHistory: true,
  keepLog: true,
  queryBlocklist: DEFAULT_QUERY_BLOCKLIST,
  clickDenylist: DEFAULT_CLICK_DENYLIST,
  shield: {
    enabled: true,
    consent: true,
    gpc: true,
    stripParams: true,
    categories: { ads: true, analytics: true, social: true, replay: true, fingerprinting: true },
    poisonDecoyTab: true, // let trackers see decoy traffic (poisoning) while blocking real browsing
    allowlist: [],
    autoWipe: 'off', // 'off' | 'daily' | 'weekly' | 'monthly': wipe tracking cookies on a schedule
    lists: true, // apply "Your lists" (lib/userLists.js), when there are any
    hideBanners: true, // hide a cookie banner that offers no way to refuse (an overlay, never page content)
    unwrapLinks: true, // open click-tracking redirects' destinations directly (lib/unwrap.js)
    uncloak: true, // block trackers disguised as the site's own subdomains (lib/uncloak.js; Firefox only)
    showBanners: [], // sites where the user chose to see such banners ("Show it" in the popup)
  },
  // A language model on this computer that may reword decoy queries (lib/localModel.js): off by default.
  refiner: { enabled: false, provider: 'ollama', url: PROVIDERS.ollama.url, model: '', timeoutMs: DEFAULT_TIMEOUT_MS },
  debug: { timeScale: 1 },
});

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const num = (v, lo, hi, fallback) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const str = (v, max, fallback = '') => (typeof v === 'string' ? v.trim().slice(0, max) : fallback);

export function normalizeHost(input) {
  if (typeof input !== 'string') return null;
  let host = input.trim().toLowerCase();
  try {
    if (host.includes('/') || host.includes(':')) host = new URL(host.includes('://') ? host : `https://${host}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  return /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)*[a-z0-9-]{1,63}$/.test(host) && host.includes('.') ? host : null;
}

function cleanList(values, { max = 500, maxLen = 60, normalize = (s) => s } = {}) {
  if (!Array.isArray(values)) return null;
  const out = [];
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const item = normalize(value.trim().toLowerCase().slice(0, maxLen));
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

export function slugify(text, prefix = '') {
  const slug = String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return prefix + (slug || 'item');
}

export function sanitizeCustomEngine(raw) {
  if (!isObject(raw)) return null;
  const name = str(raw.name, 40);
  const template = str(raw.urlTemplate, 500);
  if (!name || !template.includes('%s')) return null;
  let url;
  try {
    url = new URL(template.replace('%s', 'lapwing'));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return {
    id: typeof raw.id === 'string' && /^custom-[a-z0-9-]{1,40}$/.test(raw.id) ? raw.id : slugify(name, 'custom-'),
    name,
    urlTemplate: template,
    enabled: bool(raw.enabled, true),
  };
}

/** Merge `raw` over the defaults, validating every field. Never throws. */
export function sanitizeSettings(raw) {
  const d = DEFAULT_SETTINGS;
  const s = isObject(raw) ? raw : {};
  const out = structuredClone(d);

  out.enabled = bool(s.enabled, d.enabled);
  out.onboarded = bool(s.onboarded, d.onboarded);
  out.intensity = INTENSITY[s.intensity] ? s.intensity : d.intensity;
  if (isObject(s.engines)) {
    for (const [id, on] of Object.entries(s.engines)) if (id in out.engines) out.engines[id] = bool(on, out.engines[id]);
  }
  if (Array.isArray(s.customEngines)) {
    const seen = new Set();
    out.customEngines = s.customEngines
      .map(sanitizeCustomEngine)
      .filter((e) => e && !seen.has(e.id) && seen.add(e.id))
      .slice(0, 20);
  }
  if (isObject(s.personas)) {
    for (const [id, cfg] of Object.entries(s.personas)) {
      if (!/^[a-z0-9-]{1,48}$/.test(id) || !isObject(cfg)) continue;
      out.personas[id] = { enabled: bool(cfg.enabled, true), weight: num(cfg.weight, 0.25, 4, 1) };
    }
  }
  if (Array.isArray(s.customPersonas)) {
    const seen = new Set();
    out.customPersonas = s.customPersonas
      .filter((p) => validatePersona(p).ok)
      .filter((p) => !seen.has(p.id) && seen.add(p.id))
      .slice(0, 30);
  }
  out.surface = s.surface === 'window' ? 'window' : 'tab';
  out.isolation = s.isolation === 'shared' ? 'shared' : 'container';
  out.clickThrough = bool(s.clickThrough, d.clickThrough);
  out.realInput = bool(s.realInput, d.realInput);
  if (isObject(s.dwell)) {
    const min = num(s.dwell.min, 3, 120, d.dwell.min);
    const max = num(s.dwell.max, 5, 300, d.dwell.max);
    out.dwell = { min: Math.min(min, max - 2), max: Math.max(max, min + 2) };
  }
  out.burstOnUserSearch = bool(s.burstOnUserSearch, d.burstOnUserSearch);
  out.respectIdle = bool(s.respectIdle, d.respectIdle);
  out.learnEngineParams = bool(s.learnEngineParams, d.learnEngineParams);
  out.scrubHistory = bool(s.scrubHistory, d.scrubHistory);
  out.keepLog = bool(s.keepLog, d.keepLog);
  out.queryBlocklist = cleanList(s.queryBlocklist, { max: 1000, maxLen: 40 }) ?? out.queryBlocklist.slice();
  out.clickDenylist = cleanList(s.clickDenylist, { max: 1000, maxLen: 253, normalize: normalizeHost }) ?? out.clickDenylist.slice();

  if (isObject(s.shield)) {
    const sh = s.shield;
    out.shield.enabled = bool(sh.enabled, d.shield.enabled);
    out.shield.consent = bool(sh.consent, d.shield.consent);
    out.shield.gpc = bool(sh.gpc, d.shield.gpc);
    out.shield.stripParams = bool(sh.stripParams, d.shield.stripParams);
    out.shield.poisonDecoyTab = bool(sh.poisonDecoyTab, d.shield.poisonDecoyTab);
    out.shield.lists = bool(sh.lists, d.shield.lists);
    out.shield.hideBanners = bool(sh.hideBanners, d.shield.hideBanners);
    out.shield.unwrapLinks = bool(sh.unwrapLinks, d.shield.unwrapLinks);
    out.shield.uncloak = bool(sh.uncloak, d.shield.uncloak);
    out.shield.autoWipe = AUTO_WIPE.includes(sh.autoWipe) ? sh.autoWipe : d.shield.autoWipe;
    if (isObject(sh.categories)) {
      for (const cat of SHIELD_CATEGORIES) out.shield.categories[cat] = bool(sh.categories[cat], d.shield.categories[cat]);
    }
    out.shield.allowlist = cleanList(sh.allowlist, { max: 500, maxLen: 253, normalize: normalizeHost }) ?? [];
    out.shield.showBanners = cleanList(sh.showBanners, { max: 500, maxLen: 253, normalize: normalizeHost }) ?? [];
  }
  if (isObject(s.debug)) out.debug.timeScale = num(s.debug.timeScale, 0.02, 1, 1);
  if (isObject(s.refiner)) {
    const r = s.refiner;
    out.refiner.enabled = bool(r.enabled, d.refiner.enabled);
    out.refiner.provider = Object.hasOwn(PROVIDERS, r.provider) ? r.provider : d.refiner.provider;
    // Only this computer: any other address falls back to the server's usual local one.
    out.refiner.url = loopbackOrigin(r.url) ?? PROVIDERS[out.refiner.provider].url;
    out.refiner.model = str(r.model, 100, '');
    out.refiner.timeoutMs = num(r.timeoutMs, 1000, 30000, d.refiner.timeoutMs);
  }
  out.schema = SETTINGS_SCHEMA;
  return out;
}

/** Deep-merge a partial patch (objects merge, arrays/values replace). */
export function mergePatch(base, patch) {
  if (!isObject(patch)) return base;
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isObject(value) && isObject(out[key]) ? mergePatch(out[key], value) : structuredClone(value);
  }
  return out;
}

/** Compile the blocklist into a single matcher. */
export function compileBlocklist(terms) {
  const parts = (terms ?? [])
    .filter((t) => typeof t === 'string' && t.trim())
    .map((t) => {
      const term = t.trim().toLowerCase();
      const prefix = term.endsWith('*');
      const body = (prefix ? term.slice(0, -1) : term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      return prefix ? `${body}\\w*` : body;
    });
  if (parts.length === 0) return () => false;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])(?:${parts.join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu');
  return (text) => re.test(text);
}

export function hostMatches(host, list) {
  if (!host) return false;
  const h = host.toLowerCase().replace(/^www\./, '');
  return list.some((entry) => h === entry || h.endsWith(`.${entry}`));
}
