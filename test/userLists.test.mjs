import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { installMock } from './helpers/chrome-mock.mjs';
import * as userLists from '../extension/lib/userLists.js';
import { parseList, describeLists, buildListRules, BLOCK_RULE_BASE, COOKIE_RULE_BASE, listKindOf } from '../extension/lib/userLists.js';
import * as store from '../extension/lib/store.js';
import { KEYS } from '../extension/lib/store.js';
import { ENTITIES } from '../extension/data/entities.js';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../extension/lib/settings.js';

const withShield = (patch = {}) => sanitizeSettings({ ...structuredClone(DEFAULT_SETTINGS), shield: { ...DEFAULT_SETTINGS.shield, ...patch } });
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

let mock;
beforeEach(() => {
  mock = installMock();
});

test('pasted text: one host per line, with the marks, URLs and list formats people paste', () => {
  const { hosts, skipped } = parseList(
    [
      '03d1265eb7.com', '', '✖', 'Ads.Example.COM.', '', '✖', // a list copied from another extension, with its remove buttons
      '• bullet.example', '"quoted.example",', '*.wild.example', '.dot.example',
      'https://www.site.example/path?q=1', 'http://user.example:8080/',
      '0.0.0.0 hosts-file.example', '127.0.0.1 localhost', '::1 ip6-localhost',
      '||adblock.example^', '||third.example^$third-party', '||path.example/ads/*', '||scoped.example^$domain=a.example',
      '@@||exception.example^', 'cosmetic.example##.banner',
      '# a comment', '! an adblock comment', '[Adblock Plus 2.0]',
      'bücher.example', 'a.example, b.example; c.example',
      'not-a-domain', '1.2.3.4',
    ].join('\n'),
  );
  assert.deepEqual(hosts, [
    '03d1265eb7.com', 'a.example', 'adblock.example', 'ads.example.com', 'b.example', 'bullet.example', 'c.example',
    'dot.example', 'hosts-file.example', 'quoted.example', 'site.example'.replace(/^/, 'www.'), 'third.example', 'user.example', 'wild.example',
    'xn--bcher-kva.example',
  ].sort());
  assert.deepEqual(skipped, ['||path.example/ads/*', '||scoped.example^$domain=a.example', '@@||exception.example^', 'cosmetic.example##.banner', 'not-a-domain']);
});

test('a cookie-list host inside a blocked domain is spared from the block; a blocked host inside that is blocked after all', () => {
  const d = describeLists({ block: ['google.com', 'tracker.example', 'ads.cdn.example.net', 'example.net'], cookies: ['accounts.google.com', 'cdn.example.net', 'cdn.other.example'] });
  assert.deepEqual(d.spared, ['accounts.google.com', 'cdn.example.net']);
  assert.deepEqual(d.deeper, ['ads.cdn.example.net']);
});

test('rules: third-party subresources only, the spared hosts excluded, one owner’s sites exempt from each other', () => {
  const rules = buildListRules({
    block: ['google.com', 'google.de', 'tracker.example', 'licdn.com', 'linkedin.com'],
    cookies: ['accounts.google.com', 'gstatic.com', 'cdn.example'],
  });
  const ids = rules.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  for (const r of rules) {
    assert.equal(r.priority, 1, 'below the surrogates, the per-site pause and the decoy tab');
    assert.equal(r.condition.domainType, 'thirdParty');
    assert.deepEqual(r.condition.excludedResourceTypes, ['main_frame'], 'a page you open yourself is never blocked');
    for (const d of [...r.condition.requestDomains, ...(r.condition.excludedRequestDomains ?? []), ...(r.condition.excludedInitiatorDomains ?? [])]) assert.match(d, DOMAIN);
  }
  const blockFor = (host) => rules.find((r) => r.action.type === 'block' && r.condition.requestDomains.includes(host));
  const cookiesFor = (host) => rules.find((r) => r.action.type === 'modifyHeaders' && r.condition.requestDomains.includes(host));

  const plain = blockFor('tracker.example');
  assert.deepEqual(plain.condition.requestDomains, ['tracker.example']);
  assert.equal(plain.condition.excludedInitiatorDomains, undefined);
  assert.equal(listKindOf(plain.id), 'block');

  const google = blockFor('google.com');
  assert.deepEqual(google.condition.requestDomains, ['google.com', 'google.de']);
  assert.deepEqual(google.condition.excludedRequestDomains, ['accounts.google.com'], 'the part of google.com that sites need still loads');
  for (const own of ['youtube.com', 'google.co.in', 'gstatic.com']) assert.ok(google.condition.excludedInitiatorDomains.includes(own), own);
  assert.ok(!google.condition.excludedInitiatorDomains.includes('doubleclick.net'), 'tracking domains are never exempted');

  const linkedin = blockFor('licdn.com');
  assert.deepEqual(linkedin.condition.requestDomains, ['licdn.com', 'linkedin.com']);
  assert.ok(linkedin.condition.excludedInitiatorDomains.includes('linkedin.com'), 'linkedin.com still loads licdn.com');

  const strip = cookiesFor('accounts.google.com');
  assert.deepEqual(strip.condition.requestDomains, ['accounts.google.com', 'gstatic.com']);
  assert.deepEqual(strip.action, {
    type: 'modifyHeaders',
    requestHeaders: [{ header: 'cookie', operation: 'remove' }],
    responseHeaders: [{ header: 'set-cookie', operation: 'remove' }],
  });
  assert.ok(strip.condition.excludedInitiatorDomains.includes('youtube.com'), 'youtube.com keeps its Google sign-in');
  assert.equal(listKindOf(strip.id), 'cookies');
  assert.equal(cookiesFor('cdn.example').condition.excludedInitiatorDomains, undefined);
  assert.ok(strip.id >= COOKIE_RULE_BASE && google.id >= BLOCK_RULE_BASE && google.id < COOKIE_RULE_BASE);

  assert.deepEqual(buildListRules({ block: [], cookies: [] }), []);
  assert.deepEqual(buildListRules(null), []);
});

test('a large list becomes several rules; nested entries get a rule of their own', () => {
  const block = Array.from({ length: 9_001 }, (_, i) => `t${i}.example`);
  const rules = buildListRules({ block, cookies: [] });
  assert.deepEqual(rules.map((r) => r.condition.requestDomains.length), [4000, 4000, 1001]);
  const nested = buildListRules({ block: ['example.net', 'ads.cdn.example.net'], cookies: ['cdn.example.net'] });
  assert.deepEqual(
    nested.filter((r) => r.action.type === 'block').map((r) => [r.condition.requestDomains, r.condition.excludedRequestDomains ?? null]),
    [[['example.net'], ['cdn.example.net']], [['ads.cdn.example.net'], null]],
  );
});

test('the owners are well-formed and never share a domain', () => {
  const seen = new Map();
  for (const e of ENTITIES) {
    assert.ok(e.domains.length >= 2, `${e.name} groups at least two domains`);
    for (const d of e.domains) {
      assert.match(d, DOMAIN, `${e.name}: ${d}`);
      assert.ok(!seen.has(d), `${d} is in both ${seen.get(d)} and ${e.name}`);
      seen.set(d, e.name);
    }
  }
  for (const tracker of ['doubleclick.net', 'google-analytics.com', 'googletagmanager.com', 'facebook.net', 'omtrdc.net', 'demdex.net', 'clarity.ms', 'top-mail.ru']) {
    assert.ok(!seen.has(tracker), `${tracker} must not be exempted`);
  }
});

test('applying: the rules follow the lists and the switches, and an unchanged set is not sent again', async () => {
  const dnr = mock.declarativeNetRequest;
  let updates = 0;
  const update = dnr.updateDynamicRules.bind(dnr);
  dnr.updateDynamicRules = async (arg) => {
    updates++;
    return update(arg);
  };
  await dnr.updateDynamicRules({ addRules: [{ id: 1, priority: 1000, action: { type: 'allowAllRequests' }, condition: { requestDomains: ['bank.example'], resourceTypes: ['main_frame'] } }] });
  await store.set(KEYS.userLists, { block: ['tracker.example'], cookies: ['cdn.example'] });
  const on = withShield();
  assert.deepEqual(await userLists.apply(on), { rules: 2, changed: true });
  assert.deepEqual(dnr.state.dynamic.map((r) => r.id).sort((a, b) => a - b), [1, BLOCK_RULE_BASE, COOKIE_RULE_BASE], 'the allowlist rule is left alone');
  const before = updates;
  assert.deepEqual(await userLists.apply(on), { rules: 2, changed: false });
  assert.equal(updates, before, 'nothing sent when nothing changed');
  await userLists.apply(withShield({ lists: false }));
  assert.deepEqual(dnr.state.dynamic.map((r) => r.id), [1]);
  await userLists.apply(on);
  await userLists.apply(withShield({ enabled: false }));
  assert.deepEqual(dnr.state.dynamic.map((r) => r.id), [1], 'Guard off: no lists');
});

test('saving cleans the text, stores the lists apart from settings, and keeps the old lists if the browser refuses', async () => {
  const s = withShield();
  const result = await userLists.save({ block: 'google.com\n✖\nTracker.example\nnot a domain', cookies: 'accounts.google.com' }, s);
  assert.equal(result.block, 2);
  assert.equal(result.cookies, 1);
  assert.equal(result.spared, 1);
  assert.equal(result.skippedCount, 3);
  assert.deepEqual((await store.get(KEYS.userLists)).block, ['google.com', 'tracker.example']);
  assert.deepEqual(await userLists.info(), { block: 2, cookies: 1, spared: 1, updatedAt: (await store.get(KEYS.userLists)).updatedAt });
  assert.ok(!('userLists' in s.shield), 'settings hold only the switch');
  // Settings reads them back as hosts, with the counts apart.
  const loaded = await userLists.load();
  assert.deepEqual([loaded.block, loaded.cookies], [['google.com', 'tracker.example'], ['accounts.google.com']]);
  assert.deepEqual(loaded.info, await userLists.info());

  mock.declarativeNetRequest.updateDynamicRules = async () => {
    throw new Error('Rule with id 100000 has an invalid domain.');
  };
  await assert.rejects(userLists.save({ block: 'other.example', cookies: '' }, s), /did not accept these lists: Rule with id 100000/);
  assert.deepEqual((await store.get(KEYS.userLists)).block, ['google.com', 'tracker.example'], 'the lists that worked are kept');
  await assert.rejects(userLists.save({ block: Array.from({ length: userLists.MAX_ENTRIES + 1 }, (_, i) => `h${i}.example`).join('\n'), cookies: '' }, s), /most it can hold/);
});

const LISTS = new URL('../lists/', import.meta.url);
test('the lists kept in lists/ parse cleanly and build into rules the browser can hold', { skip: !existsSync(new URL('block.txt', LISTS)) }, () => {
  const block = parseList(readFileSync(new URL('block.txt', LISTS), 'utf8'));
  const cookies = parseList(readFileSync(new URL('cookies.txt', LISTS), 'utf8'));
  assert.deepEqual([block.skipped, cookies.skipped], [[], []]);
  const rules = buildListRules({ block: block.hosts, cookies: cookies.hosts });
  assert.ok(rules.length > 0 && rules.length < 200, `${rules.length} rules`);
  const blocked = rules.filter((r) => r.action.type === 'block').flatMap((r) => r.condition.requestDomains);
  const stripped = rules.filter((r) => r.action.type === 'modifyHeaders').flatMap((r) => r.condition.requestDomains);
  assert.equal(blocked.length, block.hosts.length, 'every blocked domain is in exactly one rule');
  assert.equal(stripped.length, cookies.hosts.length);
  assert.ok(rules.every((r) => r.condition.requestDomains.length <= 4000));
});
