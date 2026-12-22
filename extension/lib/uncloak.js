/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Trackers disguised as the site's own subdomains (Firefox only).
 *
 * A site can point a subdomain of its own at a tracker with a DNS alias
 * (CNAME): smetrics.shop.example → shop.example.sc.omtrdc.net. Requests to
 * it pass for the site's own, so blocking by name misses them, and the
 * tracker reads and sets the site's own cookies. Firefox lets an extension
 * ask where a name really points (dns.resolve with "canonical_name"): a
 * request to a subdomain of the page's own site whose canonical name is a
 * known tracker (data/cloaking.js, AdGuard's list in data/cname-trackers.js,
 * the blocking lists of the categories that are on, the user's block list)
 * is cancelled before it is sent. A Google Analytics or Tag Manager script
 * served that way gets the same harmless stand-in as the blocking rules give.
 *
 * A lookup tells nobody anything new. A name is looked up only for a request
 * the browser is about to send directly, through the resolver the browser
 * itself uses for that request a moment later. A request that goes through
 * a proxy is never looked up here: that would reveal the name outside the
 * proxy, to the local resolver, when the proxy resolves names itself.
 *
 * Exempt, like the blocking rules: pages the user opens (main_frame), sites
 * where protection is off, the decoy tab while it lets trackers in, and a
 * tracker's own site (or a site of the same owner).
 *
 * Chrome gives extensions no way to look names up; Brave unmasks these
 * aliases in its own Shields.
 */

import { api, withTimeout } from './api.js';
import * as store from './store.js';
import { KEYS } from './store.js';
import { TRACKERS } from '../data/trackers.js';
import { CLOAKING_TRACKERS } from '../data/cloaking.js';
import { CNAME_TRACKERS } from '../data/cname-trackers.js';
import { DEFAULT_SETTINGS, hostMatches, sanitizeSettings } from './settings.js';
import { entityLookup } from './userLists.js';

export const LOOKUP_TIMEOUT_MS = 1500;
const TTL_MS = 60 * 60 * 1000; // an answer (alias or none) is kept for an hour
const FAILED_TTL_MS = 60 * 1000; // no answer: asked again after a minute
const MAX_CACHE = 2000;
const MAX_TAB_ENTRIES = 50;
const PROXIED_KEY = 'uncloakProxied';
// Everything a page loads; never main_frame (a page the user opens).
const TYPES = ['sub_frame', 'stylesheet', 'script', 'image', 'imageset', 'font', 'object', 'xmlhttprequest', 'ping', 'beacon', 'media', 'other'];
const IP = /^(?:\d{1,3}\.){3}\d{1,3}$|^\[?[0-9a-f]*:[0-9a-f:.]*\]?$/i;
// Tag Manager and Analytics loaders (server-side tagging serves them under the site's name):
// pages may wait on their callbacks, so they get the stand-in, as from the blocking rules.
const SURROGATE_PATH = /\/(?:gtm\.js|gtag\/js|analytics\.js|ga\.js)$/;
export const SURROGATE = 'shims/ga.js';

export const tabKey = (tabId) => `cloaked:${tabId}`;

/** Firefox: names can be looked up, and requests held while that happens. */
export const supported = () => typeof api?.dns?.resolve === 'function' && Boolean(api?.webRequest?.onBeforeSendHeaders?.addListener);

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/* ------------------------------------------------------------------ */
/* Deciding                                                              */
/* ------------------------------------------------------------------ */

/**
 * A function from a name to the tracker it belongs to ({ domain, category,
 * vendor }) or null: the cloaking services and the blocking lists of the
 * categories that are on, then the user's block list when it is in use.
 */
export function trackerMatcher(shield, userBlock = []) {
  const index = new Map();
  const find = (name) => {
    for (let n = name; ; ) {
      const hit = index.get(n);
      if (hit) return hit;
      const dot = n.indexOf('.');
      if (dot < 0) return null;
      n = n.slice(dot + 1);
    }
  };
  const add = (domain, category, vendor) => {
    if (!index.has(domain)) index.set(domain, { domain, category, vendor });
  };
  for (const { vendor, category, domains } of CLOAKING_TRACKERS) {
    if (shield?.categories?.[category]) for (const d of domains) add(d, category, vendor);
  }
  // AdGuard's list, where the hand-picked one does not already cover the domain (its names are shorter).
  for (const { company, category, domains } of CNAME_TRACKERS) {
    if (shield?.categories?.[category]) for (const d of domains) if (!find(d)) add(d, category, company);
  }
  for (const [category, { domains }] of Object.entries(TRACKERS)) {
    if (shield?.categories?.[category]) for (const d of domains) add(d, category, null);
  }
  if (shield?.lists !== false) for (const d of userBlock) if (typeof d === 'string') add(d, 'lists', null);
  return find;
}

/** The host of the page in the tab (the top frame's, for a request from a frame). */
export function topHostOf(details) {
  const ancestors = details.frameAncestors;
  const top = ancestors?.length ? ancestors[ancestors.length - 1].url : (details.documentUrl ?? details.originUrl);
  return top ? hostOf(top) : null;
}

export const isProxied = (details) => Boolean(details.proxyInfo) && details.proxyInfo.type !== 'direct';

/**
 * The host to look up for this request, or null. Only a request the page
 * makes to a subdomain of its own site (Firefox computes thirdParty against
 * the public suffix list) to a host that no list names already, on a site
 * where protection is on. Whether it goes through a proxy is checked apart
 * (isProxied), before any lookup.
 */
export function candidate(details, { settings, decoyTabId = null, match }) {
  const sh = settings?.shield;
  if (!sh?.enabled || !sh.uncloak) return null;
  if (details.type === 'main_frame') return null;
  if (details.thirdParty !== false) return null;
  if (sh.poisonDecoyTab && decoyTabId != null && details.tabId === decoyTabId) return null;
  const host = hostOf(details.url);
  if (!host || IP.test(host) || !host.includes('.')) return null;
  const top = topHostOf(details);
  if (!top || host === top) return null; // the page's own host: an alias there is its hosting
  if (hostMatches(top, sh.allowlist ?? [])) return null;
  if (match(host)) return null; // a tracker under its own name: the blocking rules decide
  return host;
}

/** The tracker an alias leads to, or null when it leads elsewhere or to the site's own owner. */
export function verdict({ host, top, cname, match, entityOf = entityLookup() }) {
  if (!cname || cname === host) return null;
  const hit = match(cname);
  if (!hit) return null;
  if (top === hit.domain || top.endsWith(`.${hit.domain}`)) return null; // the tracker's own site
  const owner = entityOf(hit.domain);
  if (owner >= 0 && owner === entityOf(top)) return null;
  return hit;
}

/* ------------------------------------------------------------------ */
/* Looking names up                                                      */
/* ------------------------------------------------------------------ */

const cache = new Map(); // host → { cname, until }, or the pending lookup

/** Where a host really points: its canonical name, or null (no alias, or no answer in time). */
export function canonicalName(host, { now = Date.now(), timeoutMs = LOOKUP_TIMEOUT_MS } = {}) {
  const known = cache.get(host);
  if (known instanceof Promise) return known;
  if (known && known.until > now) return Promise.resolve(known.cname);
  const lookup = withTimeout(
    Promise.resolve().then(() => api.dns.resolve(host, ['canonical_name'])),
    timeoutMs,
    'name lookup',
  ).then(
    (record) => {
      const name = typeof record?.canonicalName === 'string' ? record.canonicalName.toLowerCase().replace(/\.$/, '') : '';
      const cname = name && name !== host ? name : null;
      remember(host, cname, now + TTL_MS);
      return cname;
    },
    () => {
      remember(host, null, now + FAILED_TTL_MS);
      return null;
    },
  );
  cache.set(host, lookup);
  return lookup;
}

function remember(host, cname, until) {
  cache.delete(host);
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value); // the oldest answer
  cache.set(host, { cname, until });
}

/* ------------------------------------------------------------------ */
/* The listener                                                          */
/* ------------------------------------------------------------------ */

let state = null; // { settings, decoyTabId, userBlock, match }
let loading = null;
let proxyNoted = false;
const entityOf = entityLookup();

function setState({ settings, decoyTabId, userBlock }) {
  state = { settings, decoyTabId, userBlock, match: trackerMatcher(settings.shield, userBlock) };
}

function loadState() {
  loading ??= store
    .getMany([KEYS.settings, KEYS.decoyTab, KEYS.userLists])
    .then((data) =>
      setState({
        settings: sanitizeSettings(data[KEYS.settings] ?? DEFAULT_SETTINGS),
        decoyTabId: data[KEYS.decoyTab]?.tabId ?? null,
        userBlock: data[KEYS.userLists]?.block ?? [],
      }),
    )
    .finally(() => {
      loading = null;
    });
  return loading;
}

function onStorageChanged(changes, area) {
  if (area !== 'local' || !state) return;
  const settings = changes[KEYS.settings];
  const decoy = changes[KEYS.decoyTab];
  const lists = changes[KEYS.userLists];
  if (!settings && !decoy && !lists) return;
  setState({
    settings: settings ? sanitizeSettings(settings.newValue ?? DEFAULT_SETTINGS) : state.settings,
    decoyTabId: decoy ? (decoy.newValue?.tabId ?? null) : state.decoyTabId,
    userBlock: lists ? (lists.newValue?.block ?? []) : state.userBlock,
  });
}

/** onBeforeSendHeaders: by then Firefox knows whether the request goes through a proxy. */
export function check(details) {
  if (!state) return loadState().then(() => (state ? check(details) : undefined), () => undefined);
  const host = candidate(details, state);
  if (!host) return undefined;
  if (isProxied(details)) {
    noteProxy();
    return undefined;
  }
  return decide(details, host);
}

async function decide(details, host) {
  const top = topHostOf(details);
  const cname = await canonicalName(host);
  const hit = state && verdict({ host, top, cname, match: state.match, entityOf });
  if (!hit) return {};
  record(details, { host, cname, top, hit }).catch(() => {});
  if (details.type === 'script' && SURROGATE_PATH.test(new URL(details.url).pathname)) return { redirectUrl: api.runtime.getURL(SURROGATE) };
  return { cancel: true };
}

function noteProxy() {
  if (proxyNoted) return;
  proxyNoted = true;
  store.session.set(PROXIED_KEY, Date.now()).catch(() => {});
}

let tabWrites = Promise.resolve(); // one at a time: a page often has several disguised requests at once

async function record(details, { host, cname, top, hit }) {
  const counted = store.update(KEYS.shieldStats, (s) => ({ ...s, uncloaked: (s.uncloaked ?? 0) + 1 }), { consentRejected: 0, byCmp: {}, since: Date.now() });
  if (details.tabId >= 0) {
    const t = Date.now();
    const key = tabKey(details.tabId);
    tabWrites = tabWrites
      .then(async () => {
        const entries = (await store.session.get(key, [])).filter((e) => e.top === top);
        entries.push({ t, top, host, cname, vendor: hit.vendor, category: hit.category, domain: hit.domain });
        await store.session.set(key, entries.slice(-MAX_TAB_ENTRIES));
      })
      .catch(() => {});
    await tabWrites;
  }
  await counted;
}

/**
 * Start listening (Firefox). Call at the top level of the background script,
 * so the browser wakes it for requests. Returns false where names cannot be
 * looked up.
 */
export function listen() {
  if (!supported()) return false;
  api.webRequest.onBeforeSendHeaders.addListener(check, { urls: ['http://*/*', 'https://*/*'], types: TYPES }, ['blocking']);
  api.storage.onChanged?.addListener(onStorageChanged);
  return true;
}

/* ------------------------------------------------------------------ */
/* Reporting                                                             */
/* ------------------------------------------------------------------ */

/** The disguised trackers blocked on the page in this tab (since `since`, when known). */
export async function blockedOnPage(tabId, host, since = null) {
  const entries = await store.session.get(tabKey(tabId), []);
  const page = (h) => h?.replace(/^www\./, '');
  return entries.filter((e) => page(e.top) === page(host) && (since == null || e.t >= since));
}

/** When a request was left unchecked because it went through a proxy (this browser session), or null. */
export const proxiedAt = () => store.session.get(PROXIED_KEY, null);

/** Test hook: forget the cached answers and the state. */
export function __reset() {
  cache.clear();
  state = null;
  loading = null;
  proxyNoted = false;
}
