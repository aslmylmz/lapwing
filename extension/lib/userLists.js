/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * "Your lists": two lists of domains that the user keeps, applied as
 * declarativeNetRequest dynamic rules.
 *
 *   block    requests to these domains (and their subdomains) from other
 *            sites are blocked. Opening one yourself still works: pages in
 *            the address bar, links and bookmarks are never blocked.
 *   cookies  requests to these hosts from other sites still load, but send
 *            no cookies and cannot set any (Cookie and Set-Cookie removed).
 *            A host on this list inside a blocked domain (accounts.google.com
 *            in google.com, i0.wp.com in wp.com) is not blocked: it is the
 *            part of that domain that sites need, so it loads without cookies.
 *
 * One owner's sites (data/entities.js) are exempt from each other's entries,
 * so blocking licdn.com elsewhere leaves linkedin.com working. The rules sit
 * with Guard's own blocking: below the per-site pause (allowAllRequests,
 * priority 1000) and the decoy tab's exemption (2000), and below the GA/GTM
 * surrogates (2), so a page waiting on Google Analytics still gets its no-op.
 */

import { api, features, quietly } from './api.js';
import * as store from './store.js';
import { KEYS } from './store.js';
import { ENTITIES } from '../data/entities.js';

export const BLOCK_RULE_BASE = 100_000;
export const COOKIE_RULE_BASE = 200_000;
const RULE_ID_END = 300_000;
const PRIORITY = 1;
export const MAX_ENTRIES = 50_000; // per list
const CHUNK = 4_000; // domains per rule: large lists become several rules

export const isListRuleId = (id) => id >= BLOCK_RULE_BASE && id < RULE_ID_END;
/** 'block' or 'cookies' for one of these rules' ids, else null. */
export const listKindOf = (id) => (id >= COOKIE_RULE_BASE && id < RULE_ID_END ? 'cookies' : id >= BLOCK_RULE_BASE && id < COOKIE_RULE_BASE ? 'block' : null);

/* ------------------------------------------------------------------ */
/* Reading what the user pastes                                          */
/* ------------------------------------------------------------------ */

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const IP = /^(?:\d{1,3}\.){3}\d{1,3}$|^[0-9a-f]*:[0-9a-f:.]*$/i;
// Hosts-file boilerplate, ignored without a word.
const HOSTS_FILE_NAMES = new Set(['localhost', 'localhost.localdomain', 'local', 'broadcasthost', 'ip6-localhost', 'ip6-loopback', 'ip6-localnet', 'ip6-mcastprefix', 'ip6-allnodes', 'ip6-allrouters', 'ip6-allhosts', '0.0.0.0']);
// Adblock-style options that still mean "the whole domain".
const WHOLE_DOMAIN_OPTIONS = new Set(['third-party', '3p', 'important', 'all']);

/** One token: a hostname, null for decoration ("✖", "•", an IP), or false for something unusable. */
function toHost(token) {
  let t = token.trim();
  if (!/[\p{L}\p{N}]/u.test(t) || IP.test(t) || HOSTS_FILE_NAMES.has(t.toLowerCase())) return null;
  // Marks stuck to an entry: bullets, quotes, brackets, a trailing "✖".
  t = t.replace(/^[^\p{L}\p{N}|*.@]+/u, '').replace(/[^\p{L}\p{N}^$/.]+$/u, '');
  if (!t || IP.test(t) || HOSTS_FILE_NAMES.has(t.toLowerCase())) return null;
  if (t.startsWith('@@') || t.includes('#')) return false; // an exception or a cosmetic filter: nothing to block
  let host;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) {
    try {
      host = new URL(t).hostname;
    } catch {
      return false;
    }
  } else if (t.startsWith('|')) {
    // ||ads.example^ (optionally $third-party): a whole domain; a path or other options are not.
    const m = /^\|\|?([^/^$|]+)\^?(?:\$([^/]*))?$/.exec(t);
    if (!m || (m[2] && !m[2].split(',').every((o) => WHOLE_DOMAIN_OPTIONS.has(o.trim().toLowerCase())))) return false;
    host = m[1];
  } else {
    host = t.replace(/^\*?\./, '').split(/[/?:]/)[0];
  }
  host = host.replace(/\.$/, '').toLowerCase();
  if (/[^\x00-\x7f]/.test(host)) {
    try {
      host = new URL(`http://${host}`).hostname; // an international name, in punycode
    } catch {
      return false;
    }
  }
  return HOST.test(host) ? host : false;
}

/**
 * Hostnames from pasted text or a file: one per line, or separated by spaces
 * or commas. Takes full URLs, hosts-file lines ("0.0.0.0 ads.example"),
 * "||ads.example^" and "*.ads.example"; ignores comments (# or !), bullets
 * and marks such as "✖". Returns the hosts (lowercase, punycode, unique,
 * sorted) and the tokens it could not use.
 */
export function parseList(text) {
  const hosts = new Set();
  const skipped = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^[#!]/.test(line) || /^\[.*\]$/.test(line)) continue;
    for (const token of line.split(/[\s,;]+/)) {
      const host = toHost(token);
      if (host) hosts.add(host);
      else if (host === false) skipped.push(token);
    }
  }
  return { hosts: [...hosts].sort(), skipped };
}

/* ------------------------------------------------------------------ */
/* Rules                                                                 */
/* ------------------------------------------------------------------ */

/** Parent domains with at least one dot: a.b.example.com -> b.example.com, example.com. */
function parentsOf(host) {
  const out = [];
  for (let i = host.indexOf('.'); i !== -1; i = host.indexOf('.', i + 1)) {
    const rest = host.slice(i + 1);
    if (rest.includes('.')) out.push(rest);
  }
  return out;
}

/** host → index of its owner in `entities`, or -1 (also used by lib/uncloak.js). */
export function entityLookup(entities = ENTITIES) {
  const byDomain = new Map();
  entities.forEach((e, i) => e.domains.forEach((d) => byDomain.set(d, i)));
  return (host) => {
    if (byDomain.has(host)) return byDomain.get(host);
    for (const p of parentsOf(host)) if (byDomain.has(p)) return byDomain.get(p);
    return -1;
  };
}

const sane = (list) => [...new Set((Array.isArray(list) ? list : []).filter((h) => typeof h === 'string' && HOST.test(h)))].sort();

function chunks(list) {
  const out = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
}

/** Hosts grouped by owner (index into entities, -1 for none), in a stable order. */
function byOwner(hosts, entityOf) {
  const groups = new Map();
  for (const h of hosts) {
    const e = entityOf(h);
    if (!groups.has(e)) groups.set(e, []);
    groups.get(e).push(h);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]);
}

/**
 * How the two lists combine: which cookie-list hosts are spared from a block
 * (they load without cookies), and which blocked hosts sit inside one of
 * those (blocked after all).
 */
export function describeLists(lists) {
  const block = sane(lists?.block);
  const cookies = sane(lists?.cookies);
  const blockSet = new Set(block);
  const spared = cookies.filter((h) => !blockSet.has(h) && parentsOf(h).some((p) => blockSet.has(p)));
  const sparedSet = new Set(spared);
  const deeper = block.filter((h) => parentsOf(h).some((p) => sparedSet.has(p)));
  return { block, cookies, spared, deeper };
}

/** The dynamic rules for these lists (none when both are empty). */
export function buildListRules(lists, { entities = ENTITIES } = {}) {
  const { block, cookies, spared, deeper } = describeLists(lists);
  const entityOf = entityLookup(entities);
  const deeperSet = new Set(deeper);
  // Each spared host, under the blocked entries that contain it.
  const sparedUnder = new Map();
  const blockSet = new Set(block);
  for (const s of spared) {
    for (const p of parentsOf(s)) {
      if (!blockSet.has(p)) continue;
      if (!sparedUnder.has(p)) sparedUnder.set(p, []);
      sparedUnder.get(p).push(s);
    }
  }
  const condition = (owner, requestDomains, extra = {}) => ({
    requestDomains,
    ...extra,
    domainType: 'thirdParty',
    excludedResourceTypes: ['main_frame'],
    ...(owner >= 0 ? { excludedInitiatorDomains: [...entities[owner].domains] } : {}),
  });

  const rules = [];
  let blockId = BLOCK_RULE_BASE;
  for (const [owner, hosts] of byOwner(block.filter((h) => !deeperSet.has(h)), entityOf)) {
    for (const part of chunks(hosts)) {
      const spare = [...new Set(part.flatMap((h) => sparedUnder.get(h) ?? []))].sort();
      rules.push({
        id: blockId++,
        priority: PRIORITY,
        action: { type: 'block' },
        condition: condition(owner, part, spare.length ? { excludedRequestDomains: spare } : {}),
      });
    }
  }
  for (const [owner, hosts] of byOwner(deeper, entityOf)) {
    for (const part of chunks(hosts)) rules.push({ id: blockId++, priority: PRIORITY, action: { type: 'block' }, condition: condition(owner, part) });
  }
  let cookieId = COOKIE_RULE_BASE;
  for (const [owner, hosts] of byOwner(cookies, entityOf)) {
    for (const part of chunks(hosts)) {
      rules.push({
        id: cookieId++,
        priority: PRIORITY,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'cookie', operation: 'remove' }],
          responseHeaders: [{ header: 'set-cookie', operation: 'remove' }],
        },
        condition: condition(owner, part),
      });
    }
  }
  return rules;
}

/** FNV-1a: enough to tell whether the rules changed since they were applied. */
function hash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/**
 * Bring the dynamic rules in line with the stored lists and settings. Skips
 * the browser call when nothing changed (it is not free with thousands of
 * domains). Throws if the browser refuses the rules.
 */
export async function apply(settings) {
  if (!features.dnr()) return { rules: 0, changed: false };
  const dnr = api.declarativeNetRequest;
  const on = Boolean(settings?.shield?.enabled && settings.shield.lists !== false);
  const lists = on ? await store.get(KEYS.userLists, null) : null;
  const want = lists ? buildListRules(lists) : [];
  const signature = `${want.length}:${hash(JSON.stringify(want))}`;
  const have = ((await quietly(() => dnr.getDynamicRules())) ?? []).filter((r) => isListRuleId(r.id));
  if ((await store.get(KEYS.userListsApplied, null)) === signature && have.length === want.length) {
    return { rules: want.length, changed: false };
  }
  await dnr.updateDynamicRules({ removeRuleIds: have.map((r) => r.id), addRules: want });
  await store.set(KEYS.userListsApplied, signature);
  return { rules: want.length, changed: true };
}

/** Save the lists from the user's text (both fields) and apply them. */
export async function save({ block, cookies }, settings) {
  const b = parseList(block);
  const c = parseList(cookies);
  for (const [name, parsed] of [['block list', b], ['cookie list', c]]) {
    if (parsed.hosts.length > MAX_ENTRIES) throw new Error(`The ${name} has ${parsed.hosts.length.toLocaleString('en')} entries; the most it can hold is ${MAX_ENTRIES.toLocaleString('en')}.`);
  }
  const previous = await store.get(KEYS.userLists, null);
  const lists = { block: b.hosts, cookies: c.hosts, updatedAt: Date.now() };
  await store.set(KEYS.userLists, lists);
  let applied;
  try {
    applied = await apply(settings);
  } catch (e) {
    // The browser refused the rules: keep the lists that worked.
    if (previous) await store.set(KEYS.userLists, previous);
    else await store.remove(KEYS.userLists);
    await quietly(() => apply(settings));
    throw new Error(`The browser did not accept these lists: ${e?.message ?? e}`);
  }
  const counts = summary(lists);
  await store.set(KEYS.userListsInfo, counts);
  return {
    ...counts,
    rules: applied.rules,
    skipped: { block: b.skipped.slice(0, 20), cookies: c.skipped.slice(0, 20) },
    skippedCount: b.skipped.length + c.skipped.length,
  };
}

/** Counts for Settings and the popup. */
export function summary(lists) {
  const d = describeLists(lists);
  return { block: d.block.length, cookies: d.cookies.length, spared: d.spared.length, updatedAt: lists?.updatedAt ?? null };
}

/** The counts alone (a small read, for the popup). */
export const info = () => store.get(KEYS.userListsInfo, null);

/** The stored lists, for Settings: the hosts, and their counts under `info`. */
export async function load() {
  const lists = (await store.get(KEYS.userLists, null)) ?? { block: [], cookies: [] };
  return { block: sane(lists.block), cookies: sane(lists.cookies), info: summary(lists) };
}
