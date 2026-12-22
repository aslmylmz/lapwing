/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * "Wipe tracking cookies": undo what earlier "Accept all" clicks left behind,
 * without signing the user out of anything. Three kinds of cookie go:
 *
 *   tracking  identifiers that analytics, ad and session-replay scripts keep
 *             as first-party cookies on any site (_ga, _fbp, _hjSessionUser_…);
 *   tracker   every cookie of a known tracking domain (Guard's own lists plus
 *             more ad-tech), except auth-looking ones, and except domains the
 *             user visits as a site (a dashboard they log into: per history
 *             and open tabs);
 *   consent   saved cookie choices (OneTrust, TCF strings, Cookiebot, Didomi,
 *             Google's SOCS…), so sites ask again and Guard can refuse.
 *
 * Kept: everything else, including logins and opt-out records (an opt-out is
 * a refusal worth keeping). Firefox's decoy container is skipped.
 */

import { api, isFirefox, quietly } from './api.js';
import { TRACKERS } from '../data/trackers.js';
import '../content/tracking-names.js'; // a classic script, shared with the site-storage cleaner

const { TRACKING, CONSENT, SCOPED_TRACKING, GOOGLE_CONSENT, GOOGLE_SITE, AUTH_LIKE, any, isKept } = globalThis.__tmnTrackingNames;

// Pure ad-tech and data-broker domains that Guard does not block (yet) but
// whose cookies are only ever identifiers. Nobody logs in to these.
const MORE_AD_TECH = [
  'adsymptotic.com', 'dotomi.com', 'w55c.net', 'turn.com', 'ipredictive.com', 'liadm.com', 'pippio.com',
  'ctnsnet.com', 'postrelease.com', 'sitescout.com', 'yieldlab.net', 'sonobi.com', 'onetag-sys.com', 'smaato.net',
  'lkqd.net', 'flashtalking.com', 'tribalfusion.com', 'zeotap.com', 'semasio.net', 'mookie1.com',
  'company-target.com', 'nexac.com', 'adition.com', 'adscale.de', 'creativecdn.com', 'stickyadstv.com',
];

export const under = (host, domain) => host === domain || host.endsWith(`.${domain}`);
const hostOf = (cookie) => String(cookie.domain ?? '').replace(/^\./, '').toLowerCase();

/** Every domain whose cookies are only identifiers. */
export function trackerDomains() {
  const out = new Set(MORE_AD_TECH);
  for (const category of Object.values(TRACKERS)) for (const d of category.domains ?? []) out.add(d.toLowerCase());
  return out;
}

/** The tracker domain a host belongs to (it, or a parent domain of it, is on the list), or null. */
export function trackerFor(host, trackers) {
  const labels = host.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    const candidate = labels.slice(i).join('.');
    if (trackers.has(candidate)) return candidate;
  }
  return null;
}

/** Why this cookie goes ('tracking' | 'tracker' | 'consent'), or null to keep it. */
export function classifyCookie(cookie, { trackers, visited = new Set() }) {
  const name = String(cookie.name ?? '');
  const host = hostOf(cookie);
  if (!name || !host || isKept(name, cookie.value)) return null;
  if (any(CONSENT, name)) return 'consent';
  if (GOOGLE_CONSENT.has(name) && GOOGLE_SITE.test(host)) return 'consent';
  if (any(TRACKING, name)) return 'tracking';
  const scoped = SCOPED_TRACKING[name];
  if (scoped?.some((d) => (d === 'google' ? GOOGLE_SITE.test(host) : under(host, d)))) return 'tracking';
  const tracker = trackerFor(host, trackers);
  if (tracker && !visited.has(tracker) && !AUTH_LIKE.test(name)) return 'tracker';
  return null;
}

/** Does the user use this domain as a website (history, or an open tab)? Then its cookies may be a login. */
async function usedAsSite(domain, openHosts) {
  if ([...openHosts].some((h) => under(h, domain))) return true;
  const items = (await quietly(() => api.history.search({ text: domain, startTime: 0, maxResults: 200 }))) ?? [];
  return items.some((item) => {
    try {
      return under(new URL(item.url).hostname, domain);
    } catch {
      return false;
    }
  });
}

const cookieKey = (c) => [c.storeId, c.domain, c.path, c.name, JSON.stringify(c.partitionKey ?? null), c.firstPartyDomain ?? ''].join('|');

/** All cookies of one store, unpartitioned and partitioned (CHIPS, Firefox's Total Cookie Protection). */
async function cookiesIn(storeId) {
  const base = { ...(storeId != null ? { storeId } : {}), ...(isFirefox() ? { firstPartyDomain: null } : {}) };
  const plain = (await quietly(() => api.cookies.getAll(base))) ?? [];
  const partitioned = (await quietly(() => api.cookies.getAll({ ...base, partitionKey: {} }))) ?? [];
  const seen = new Map();
  for (const c of [...plain, ...partitioned]) seen.set(cookieKey(c), c);
  return [...seen.values()];
}

function removal(c) {
  const host = hostOf(c);
  const details = { url: `http${c.secure ? 's' : ''}://${host}${c.path || '/'}`, name: c.name, storeId: c.storeId };
  if (c.partitionKey) details.partitionKey = c.partitionKey;
  if (isFirefox()) details.firstPartyDomain = c.firstPartyDomain ?? '';
  return details;
}

/**
 * Delete tracking cookies in every cookie store the extension can reach,
 * except `skipStoreIds` (the decoy container). Returns what was removed.
 */
export async function wipeTrackingCookies({ skipStoreIds = [], now = Date.now() } = {}) {
  const trackers = trackerDomains();
  const stores = (await quietly(() => api.cookies.getAllCookieStores())) ?? [{ id: undefined }];
  const all = [];
  for (const s of stores) if (!skipStoreIds.includes(s.id)) all.push(...(await cookiesIn(s.id)));

  const openHosts = new Set(
    ((await quietly(() => api.tabs.query({}))) ?? []).flatMap((t) => {
      try {
        return [new URL(t.url).hostname];
      } catch {
        return [];
      }
    }),
  );
  const visited = new Set();
  for (const domain of new Set(all.map((c) => trackerFor(hostOf(c), trackers)).filter(Boolean))) {
    if (await usedAsSite(domain, openHosts)) visited.add(domain);
  }

  const byKind = { tracking: 0, tracker: 0, consent: 0 };
  const sites = new Set();
  let removed = 0;
  for (const cookie of all) {
    const kind = classifyCookie(cookie, { trackers, visited });
    if (!kind) continue;
    const gone = await quietly(() => api.cookies.remove(removal(cookie)));
    if (!gone) continue;
    removed++;
    byKind[kind]++;
    sites.add(hostOf(cookie));
  }
  return { at: now, removed, sites: sites.size, byKind, kept: all.length - removed, keptTrackerSites: [...visited].sort() };
}
