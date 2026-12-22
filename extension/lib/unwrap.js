/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Skip click-tracking redirects. A session rule per redirector
 * (data/redirectors.js) sends a top-level navigation to one of them to
 * pages/unwrap.html, with the whole link after "#". The redirector is never
 * asked: the page reads the destination out of the link and replaces itself
 * with it, so Back returns to the page the link was on.
 *
 * Session rules, rebuilt whenever the extension starts: in Chrome the page
 * is web-accessible only through a per-session URL (use_dynamic_url), which
 * websites cannot probe for and which changes when the browser restarts.
 *
 * Left alone: the decoy tab (its allow rule outranks these, since engines
 * should see decoy clicks), links clicked on a site where protection is
 * off, and links to such a site (the page checks the destination).
 */
import { api, features, quietly } from './api.js';
import { REDIRECTORS } from '../data/redirectors.js';

export const UNWRAP_RULE_BASE = 300_000;
export const SKIP_RULE_ID = 399_999; // "Continue through the redirect" for one tab
export const PRIORITY = 900; // above parameter stripping (1); below the allowlist (1000) and the decoy tab (2000)
const PRIORITY_SKIP = 950;
export const PAGE = 'pages/unwrap.html';
export const isUnwrapRuleId = (id) => id >= UNWRAP_RULE_BASE && id <= SKIP_RULE_ID;

/** Is `host` one of these domains or under one? */
export const within = (host, list) => list.some((h) => host === h || host.endsWith(`.${h}`));
const paths = new Map(REDIRECTORS.map((r) => [r, new RegExp(`^${r.path}`, 'i')]));

const toUrl = (value, base) => {
  try {
    return value instanceof URL ? value : new URL(value, base);
  } catch {
    return null;
  }
};

/** The redirector this link goes through, or null. */
export function redirectorFor(link) {
  const u = toUrl(link);
  if (!u || !/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.toLowerCase();
  const tail = u.pathname + u.search;
  return REDIRECTORS.find((r) => within(host, r.hosts) && paths.get(r).test(tail)) ?? null;
}

const decode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};

/** Bing: "a1" followed by the URL in base64url. */
function bing(value) {
  const body = value.replace(/^a1/, '').replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(body.padEnd(Math.ceil(body.length / 4) * 4, '='));
    return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** A "/marker…/" path segment, decoded; or everything after the marker when it holds a plain URL with slashes. */
function segment(path, marker) {
  const i = path.indexOf(marker);
  if (i < 0) return null;
  const rest = path.slice(i + marker.length);
  if (/^https?:\/\//i.test(rest)) return rest;
  return decode(rest.split('/')[0]);
}

/** Where a click-tracking link leads (an http or https URL), or null when the link does not say. */
export function destinationOf(link) {
  const u = toUrl(link);
  const r = u && redirectorFor(u);
  if (!r) return null;
  let raw = null;
  if (r.decode === 'yahoo') raw = segment(u.pathname, '/RU=');
  else if (r.decode === 'partnerize') raw = segment(u.pathname, 'destination:');
  else {
    raw = r.param.map((p) => u.searchParams.get(p)).find(Boolean) ?? null;
    if (!raw && r.decode === 'cj') raw = (u.pathname + u.search).match(/\/(https?:\/\/.+)$/i)?.[1] ?? null;
  }
  if (raw && r.decode === 'bing') raw = bing(raw);
  if (raw && r.decode === 'disqus') raw = raw.replace(/:[\w-]{16,}$/, '');
  if (raw && r.decode === 'no-scheme' && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw.replace(/^\/+/, '')}`;
  const dest = raw ? toUrl(raw.trim(), u) : null;
  if (!dest || !/^https?:$/.test(dest.protocol) || dest.href === u.href) return null;
  return dest.href;
}

/** Follow nested redirectors (a Google link to a Facebook link) as far as they say; at most a few hops. */
export function finalDestination(link) {
  let dest = destinationOf(link);
  for (let hops = 0; dest && hops < 3; hops++) {
    const next = destinationOf(dest);
    if (!next) break;
    dest = next;
  }
  return dest;
}

/** One session rule per redirector, sending its links to `page` (the unwrap page's URL). */
export function unwrapRules(settings, page) {
  const sh = settings?.shield;
  if (!sh?.enabled || !sh.unwrapLinks || !page) return [];
  const allowlist = sh.allowlist ?? [];
  return REDIRECTORS.map((r, i) => ({
    id: UNWRAP_RULE_BASE + i,
    priority: PRIORITY,
    action: { type: 'redirect', redirect: { regexSubstitution: `${page}#\\0` } },
    condition: {
      regexFilter: `^https?://[^/]+${r.path}.*`,
      requestDomains: [...r.hosts],
      resourceTypes: ['main_frame'],
      ...(allowlist.length ? { excludedInitiatorDomains: [...allowlist] } : {}),
    },
  }));
}

/** Bring the session rules in line with the settings (at every start: the page's URL may have changed). */
export async function apply(settings) {
  const dnr = api.declarativeNetRequest;
  if (!features.dnr() || !dnr.updateSessionRules) return { rules: 0 };
  const want = unwrapRules(settings, api.runtime.getURL(PAGE));
  const have = ((await quietly(() => dnr.getSessionRules())) ?? []).filter((r) => isUnwrapRuleId(r.id));
  await dnr.updateSessionRules({ removeRuleIds: have.map((r) => r.id), addRules: want });
  return { rules: want.length };
}

let skipTimer = null;
/** "Continue through the redirect": let this tab open that redirector once (for 30 seconds at most). */
export async function allowOnce(tabId, link) {
  const host = toUrl(link)?.hostname;
  if (!Number.isInteger(tabId) || tabId < 0 || !host || !redirectorFor(link)) throw new Error('Not a tracking redirect.');
  const dnr = api.declarativeNetRequest;
  await dnr.updateSessionRules({
    removeRuleIds: [SKIP_RULE_ID],
    addRules: [{ id: SKIP_RULE_ID, priority: PRIORITY_SKIP, action: { type: 'allow' }, condition: { tabIds: [tabId], requestDomains: [host], resourceTypes: ['main_frame'] } }],
  });
  clearTimeout(skipTimer);
  skipTimer = setTimeout(() => quietly(() => dnr.updateSessionRules({ removeRuleIds: [SKIP_RULE_ID] })), 30_000);
  skipTimer?.unref?.(); // (Node, in tests: do not hold the process open)
}
