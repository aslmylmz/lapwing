import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installMock } from './helpers/chrome-mock.mjs';
import { SHIELD_CATEGORIES, sanitizeSettings } from '../extension/lib/settings.js';
import * as store from '../extension/lib/store.js';
import { KEYS } from '../extension/lib/store.js';
import { CLOAKING_TRACKERS } from '../extension/data/cloaking.js';
import { CNAME_TRACKERS, CNAME_TRACKERS_UPDATED } from '../extension/data/cname-trackers.js';
import { parse as parseAdGuard } from '../tools/import-cname-trackers.mjs';
import { tabReport } from '../extension/lib/shield.js';
import * as uncloak from '../extension/lib/uncloak.js';

const settings = (shield = {}) => sanitizeSettings({ shield });
const PAGE = 'https://www.shop.example/basket';
// What Firefox reports, in onBeforeSendHeaders, for an image on PAGE from one of the shop's own subdomains.
const req = (host, extra = {}) => ({
  url: `https://${host}/b/ss/x.gif`,
  type: 'image',
  tabId: 7,
  thirdParty: false,
  documentUrl: PAGE,
  frameAncestors: [],
  proxyInfo: null,
  ...extra,
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));
const HOST_RE = /^(?=.{1,253}$)([a-z0-9-]{1,63}\.)+[a-z]{2,63}$/;

let mock;
let asked;
let listeners;
const ALIASES = new Map([
  ['smetrics.shop.example', 'shop.example.sc.omtrdc.net.'], // Adobe Analytics, with the root dot
  ['cdn.shop.example', 'shop.example.edgekey.net'], // hosting
  ['fp.shop.example', 'shop-example.dnsdelegation.io'], // Criteo
  ['ss.shop.example', 'eu1.stape.io'], // server-side Tag Manager, under the shop's name
  ...['m1', 'm2', 'm3'].map((p) => [`${p}.shop.example`, `${p}.shop.example.sc.omtrdc.net`]),
]);

beforeEach(() => {
  uncloak.__reset();
  asked = [];
  listeners = { request: null, storage: [] };
  mock = installMock({
    dns: {
      resolve: async (host, flags) => {
        asked.push([host, flags]);
        return { addresses: ['192.0.2.1'], canonicalName: ALIASES.get(host) ?? host, isTRR: false };
      },
    },
    webRequest: { onBeforeSendHeaders: { addListener: (fn, filter, extra) => (listeners.request = { fn, filter, extra }) } },
  });
  mock.storage.onChanged = { addListener: (fn) => listeners.storage.push(fn) };
});

test('the cloaking services are well-formed and belong to Guard categories', () => {
  const seen = new Set();
  for (const { vendor, category, domains } of CLOAKING_TRACKERS) {
    assert.ok(vendor, 'named');
    assert.ok(SHIELD_CATEGORIES.includes(category), `${vendor}: ${category}`);
    for (const d of domains) {
      assert.ok(HOST_RE.test(d), `${vendor}: ${d}`);
      assert.ok(!seen.has(d), `${d} listed twice`);
      seen.add(d);
    }
  }
});

test('AdGuard’s list is imported whole, but for the marketing suites that serve forms', () => {
  assert.ok(CNAME_TRACKERS.length >= 50, `${CNAME_TRACKERS.length} companies`);
  assert.match(CNAME_TRACKERS_UPDATED, /^\d{4}-\d{2}-\d{2}$/);
  for (const { company, category, domains } of CNAME_TRACKERS) {
    assert.ok(SHIELD_CATEGORIES.includes(category), `${company}: ${category}`);
    for (const d of domains) assert.ok(HOST_RE.test(d), `${company}: ${d}`);
  }
  const names = CNAME_TRACKERS.map((c) => c.company);
  assert.ok(!names.includes('Pardot') && !names.includes('Act-On'));
  assert.equal(CNAME_TRACKERS.find((c) => c.company === 'LexisNexis Risk Solutions')?.category, 'fingerprinting', 'sign-in checks: the Fingerprinting switch governs it');

  const sample = [
    '! TimeUpdated: 2026-12-07T16:15:58+00:00',
    '! Company: Pardot',
    '||go.pardot.com^',
    '! Company: Criteo',
    '||dnsdelegation.io^',
    '||storetail.io^',
    '! Company: Somebody',
    '||not a domain^',
    '##.cosmetic',
  ].join('\n');
  const parsed = parseAdGuard(sample);
  assert.equal(parsed.updated, '2026-12-07');
  assert.deepEqual(parsed.companies, [{ company: 'Criteo', category: 'ads', domains: ['dnsdelegation.io', 'storetail.io'] }]);
  assert.equal(parsed.skipped.length, 2, 'anything but a plain domain is skipped');
});

test('names are matched to trackers: cloaking services, the category lists, your block list', () => {
  const match = uncloak.trackerMatcher(settings().shield, ['tracker.example']);
  assert.deepEqual(match('shop.example.sc.omtrdc.net'), { domain: 'omtrdc.net', category: 'analytics', vendor: 'Adobe' });
  assert.equal(match('shop-example.dnsdelegation.io').vendor, 'Criteo');
  assert.equal(match('stats.g.doubleclick.net').category, 'ads', 'the blocking lists count too');
  assert.equal(match('eu.tracker.example').category, 'lists');
  assert.equal(match('shop.example.edgekey.net'), null, 'hosting is not tracking');
  assert.equal(match('omtrdc.net.shop.example'), null, 'whole labels, from the end');
  assert.equal(match('notomtrdc.net'), null);
  assert.equal(match('eu1.stape.io').vendor, 'Stape', 'from AdGuard’s list');
  assert.equal(match('h.online-metrix.net').category, 'fingerprinting');
  assert.equal(uncloak.trackerMatcher(settings({ categories: { fingerprinting: false } }).shield)('h.online-metrix.net'), null);

  // Categories and your lists switched off are not used.
  const some = uncloak.trackerMatcher(settings({ categories: { analytics: false }, lists: false }).shield, ['tracker.example']);
  assert.equal(some('shop.example.sc.omtrdc.net'), null);
  assert.equal(some('eu.tracker.example'), null);
  assert.equal(some('shop-example.dnsdelegation.io').vendor, 'Criteo', 'advertising is still on');
});

test('only requests to the site’s own subdomains, on protected pages, are looked up', () => {
  const s = { settings: settings(), decoyTabId: 9, match: uncloak.trackerMatcher(settings().shield) };
  const look = (r, extra = {}) => uncloak.candidate(r, { ...s, ...extra });
  assert.equal(look(req('smetrics.shop.example')), 'smetrics.shop.example');
  assert.equal(look(req('smetrics.shop.example', { type: 'main_frame' })), null, 'a page the user opens is never blocked');
  assert.equal(look(req('smetrics.other.example', { thirdParty: true })), null, 'other sites: the blocking rules decide');
  assert.equal(look(req('smetrics.shop.example', { thirdParty: undefined })), null, 'unknown: not looked up');
  assert.equal(look(req('www.shop.example')), null, 'the page’s own host: an alias there is its hosting');
  assert.equal(look(req('192.0.2.7')), null);
  assert.equal(look(req('metrics.shop.example'), { match: uncloak.trackerMatcher(settings().shield, ['metrics.shop.example']) }), null, 'listed by name already');

  // In a frame, the page in the tab decides.
  const framed = req('smetrics.shop.example', {
    documentUrl: 'https://help.shop.example/chat',
    frameAncestors: [{ url: 'https://help.shop.example/chat', frameId: 3 }, { url: PAGE, frameId: 0 }],
  });
  assert.equal(look(framed), 'smetrics.shop.example');
  assert.equal(uncloak.topHostOf(framed), 'www.shop.example');

  assert.equal(look(req('smetrics.shop.example'), { settings: settings({ allowlist: ['shop.example'] }) }), null, 'protection off for the site');
  assert.equal(look(req('smetrics.shop.example'), { settings: settings({ uncloak: false }) }), null, 'the switch');
  assert.equal(look(req('smetrics.shop.example'), { settings: settings({ enabled: false }) }), null, 'Guard off');
  // The decoy tab lets trackers in while poisoning is on; otherwise it is protected like any tab.
  assert.equal(look(req('smetrics.shop.example', { tabId: 9 })), null);
  assert.equal(look(req('smetrics.shop.example', { tabId: 9 }), { settings: settings({ poisonDecoyTab: false }) }), 'smetrics.shop.example');

  assert.equal(uncloak.isProxied(req('a.shop.example')), false);
  assert.equal(uncloak.isProxied(req('a.shop.example', { proxyInfo: { type: 'socks', host: '127.0.0.1', port: 9050, proxyDNS: true } })), true);
  assert.equal(uncloak.isProxied(req('a.shop.example', { proxyInfo: { type: 'direct' } })), false);
});

test('an alias is blocked only when it leads to a tracker of another owner', () => {
  const match = uncloak.trackerMatcher(settings().shield, ['licdn.com']);
  const top = 'www.shop.example';
  assert.equal(uncloak.verdict({ host: 'smetrics.shop.example', top, cname: 'shop.example.sc.omtrdc.net', match }).vendor, 'Adobe');
  assert.equal(uncloak.verdict({ host: 'cdn.shop.example', top, cname: 'shop.example.edgekey.net', match }), null);
  assert.equal(uncloak.verdict({ host: 'plain.shop.example', top, cname: null, match }), null);
  assert.equal(uncloak.verdict({ host: 'a.omtrdc.net', top: 'www.omtrdc.net', cname: 'b.sc.omtrdc.net', match }), null, 'the tracker’s own site');
  assert.equal(uncloak.verdict({ host: 'media.linkedin.com', top: 'www.linkedin.com', cname: 'media.licdn.com', match }), null, 'one owner’s sites');
  assert.equal(uncloak.verdict({ host: 'media.shop.example', top, cname: 'media.licdn.com', match }).category, 'lists', 'elsewhere, your list applies');
});

test('names are looked up once an hour, and a missing answer lets the request through', async () => {
  assert.equal(await uncloak.canonicalName('smetrics.shop.example'), 'shop.example.sc.omtrdc.net');
  assert.equal(await uncloak.canonicalName('smetrics.shop.example'), 'shop.example.sc.omtrdc.net');
  assert.deepEqual(asked, [['smetrics.shop.example', ['canonical_name']]], 'asked once');
  await Promise.all([uncloak.canonicalName('fp.shop.example'), uncloak.canonicalName('fp.shop.example')]);
  assert.equal(asked.filter(([h]) => h === 'fp.shop.example').length, 1, 'two requests at once share one lookup');
  assert.equal(await uncloak.canonicalName('plain.shop.example'), null, 'no alias');
  await uncloak.canonicalName('smetrics.shop.example', { now: Date.now() + 61 * 60 * 1000 });
  assert.equal(asked.filter(([h]) => h === 'smetrics.shop.example').length, 2, 'asked again after an hour');

  mock.dns.resolve = async () => {
    throw new Error('NS_ERROR_UNKNOWN_HOST');
  };
  assert.equal(await uncloak.canonicalName('gone.shop.example'), null);
  mock.dns.resolve = () => new Promise(() => {});
  assert.equal(await uncloak.canonicalName('slow.shop.example', { timeoutMs: 20 }), null, 'no answer in time');
});

test('the listener blocks a disguised tracker, never looks up a proxied request, and counts what it blocked', async () => {
  await mock.storage.local.set({ [KEYS.settings]: settings(), [KEYS.decoyTab]: { tabId: 9 } });
  assert.equal(uncloak.listen(), true);
  const { fn, filter, extra } = listeners.request;
  assert.deepEqual(extra, ['blocking']);
  assert.deepEqual(filter.urls, ['http://*/*', 'https://*/*']);
  assert.equal(filter.types.includes('main_frame'), false);

  assert.deepEqual(await fn(req('smetrics.shop.example')), { cancel: true });
  assert.deepEqual(await fn(req('cdn.shop.example')), {}, 'hosting: goes through');
  const loader = req('ss.shop.example', { url: 'https://ss.shop.example/gtm.js?id=GTM-ABC1', type: 'script' });
  assert.deepEqual(await fn(loader), { redirectUrl: 'chrome-extension://test-extension/shims/ga.js' }, 'a Tag Manager loader gets the stand-in');
  assert.equal(fn(req('smetrics.other.example', { thirdParty: true })), undefined, 'answered at once, no lookup');

  asked.length = 0;
  const proxied = req('fp.shop.example', { proxyInfo: { type: 'socks', host: '127.0.0.1', port: 9050, proxyDNS: true } });
  assert.equal(fn(proxied), undefined);
  assert.equal(asked.length, 0, 'a proxied request is never looked up');
  await flush();
  assert.ok(await uncloak.proxiedAt(), 'noted, for Settings');

  const stats = (await mock.storage.local.get(KEYS.shieldStats))[KEYS.shieldStats];
  assert.equal(stats.uncloaked, 2);
  const onPage = await uncloak.blockedOnPage(7, 'shop.example');
  assert.deepEqual(onPage.map((e) => [e.host, e.vendor, e.category]), [['smetrics.shop.example', 'Adobe', 'analytics'], ['ss.shop.example', 'Stape', 'analytics']]);
  assert.deepEqual(await uncloak.blockedOnPage(7, 'other.example'), [], 'another site in the tab');
  assert.deepEqual(await uncloak.blockedOnPage(7, 'shop.example', Date.now() + 1000), [], 'an earlier page');
  // Several at once on one page: none is lost.
  await Promise.all(['m1', 'm2', 'm3'].map((p) => fn(req(`${p}.shop.example`, { tabId: 8 }))));
  await flush();
  assert.deepEqual((await uncloak.blockedOnPage(8, 'shop.example')).map((e) => e.host).sort(), ['m1.shop.example', 'm2.shop.example', 'm3.shop.example']);

  // Settings follow storage: switched off, nothing is looked up.
  for (const changed of listeners.storage) changed({ [KEYS.settings]: { newValue: settings({ uncloak: false }) } }, 'local');
  asked.length = 0;
  assert.equal(fn(req('fp.shop.example')), undefined);
  assert.equal(asked.length, 0);
  // The decoy tab moving is followed too.
  for (const changed of listeners.storage) changed({ [KEYS.settings]: { newValue: settings() }, [KEYS.decoyTab]: { newValue: { tabId: 7 } } }, 'local');
  assert.equal(fn(req('fp.shop.example')), undefined, 'the decoy tab, while it lets trackers in');
});

test('no listener where names cannot be looked up (Chrome)', () => {
  installMock();
  assert.equal(uncloak.supported(), false);
  assert.equal(uncloak.listen(), false);
});

test('the popup counts disguised trackers with their category', async () => {
  mock.scripting.executeResult = 5000; // performance.timeOrigin of the page
  mock.declarativeNetRequest.state.matched = [{ rule: { rulesetId: 'ads', ruleId: 1 }, tabId: 7, timeStamp: 6000 }];
  await store.session.set(uncloak.tabKey(7), [
    { t: 6100, top: 'www.shop.example', host: 'smetrics.shop.example', cname: 'shop.example.sc.omtrdc.net', vendor: 'Adobe', category: 'analytics', domain: 'omtrdc.net' },
    { t: 4000, top: 'www.shop.example', host: 'fp.shop.example', cname: 'x.dnsdelegation.io', vendor: 'Criteo', category: 'ads', domain: 'dnsdelegation.io' }, // the page before
  ]);
  const report = await tabReport({ id: 7, url: PAGE }, settings());
  assert.equal(report.blocked, 2);
  assert.equal(report.byCategory.ads, 1);
  assert.equal(report.byCategory.analytics, 1);
  assert.deepEqual(report.cloaked, [{ host: 'smetrics.shop.example', vendor: 'Adobe', category: 'analytics', domain: 'omtrdc.net' }]);
});
