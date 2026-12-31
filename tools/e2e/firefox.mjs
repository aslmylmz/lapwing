#!/usr/bin/env node
/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Firefox smoke test: installs dist/firefox as a temporary add-on through
 * WebDriver BiDi and checks Guard, one decoy session (in its container) and
 * its typing, the tracking-cookie wipe with site storage, your lists, and turning off
 * Google's own tracking (and putting it back) in a stand-in account, against the same local mock
 * server as the Chrome run.
 *
 * Containment: Firefox has no host-resolver rules, so a PAC script sends
 * *.example, the tracker hosts and Google's settings hosts to the mock server
 * (as an HTTP proxy) and every other host to a closed port, with no fallback
 * to direct connections.
 * Names are resolved only by the mock server's DNS-over-HTTPS endpoint
 * (doh.mjs; NXDOMAIN outside its zone), or, without openssl, not at all
 * (native DNS answers only "localhost"). Nothing reaches a real site. Two
 * subdomains of news.example go DIRECT, through that resolver, for the
 * disguised-tracker check.
 *
 *   node tools/e2e/firefox.mjs [--no-build] [--headful]
 *
 * Needs Firefox 138+ (FIREFOX_PATH if it is not in the usual place).
 */

import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { startServer, TRACKER_HOSTS, REDIRECTOR_HOSTS, RESULTS } from './server.mjs';
import { DNS_ZONE } from './doh.mjs';
import { GOOGLE_MOCK_HOSTS, freshGoogle } from './google-mock.mjs';
import { typingChecks } from './typing-checks.mjs';
import { GECKO_ID } from '../manifest.mjs';
import { ACCOUNT_SETTINGS } from '../../extension/data/google-settings.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const section = (name) => console.log(`\n${name}`);
async function waitUntil(fn, { timeoutMs = 15000, intervalMs = 250, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(intervalMs);
  }
}

function findFirefox() {
  const candidates = [
    process.env.FIREFOX_PATH,
    '/Applications/Firefox.app/Contents/MacOS/firefox',
    '/usr/bin/firefox',
    '/usr/lib/firefox/firefox',
    'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
  ].filter(Boolean);
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error('No Firefox found. Set FIREFOX_PATH.');
  return hit;
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

/** Minimal WebDriver BiDi client over Node's built-in WebSocket. */
class Bidi {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === 'event') {
        for (const fn of this.listeners) fn(msg);
        return;
      }
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.type === 'error') waiter.reject(new Error(`${waiter.method}: ${msg.error}: ${msg.message}`));
      else waiter.resolve(msg.result);
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error(`cannot connect to ${url}`)), { once: true });
    });
    return new Bidi(ws);
  }
  send(method, params = {}, timeoutMs = 60000) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  /** Evaluate in a context; the expression must produce a JSON string. */
  async json(context, expression) {
    const res = await this.send('script.evaluate', { expression, target: { context }, awaitPromise: true, resultOwnership: 'none' });
    if (res.type === 'exception') throw new Error(`evaluate failed: ${res.exceptionDetails?.text ?? 'exception'}`);
    if (res.result?.type !== 'string') throw new Error(`evaluate returned ${res.result?.type}`);
    return JSON.parse(res.result.value);
  }
  close() {
    this.ws.close();
  }
}

if (!args.includes('--no-build')) execFileSync(process.execPath, [path.join(ROOT, 'tools/build.mjs')], { stdio: 'inherit' });

const server = await startServer();
const P = server.port;
const UUID = randomUUID();
const ORIGIN = `moz-extension://${UUID}/`;
const profile = mkdtempSync(path.join(tmpdir(), 'tmn-firefox-'));

// Reached directly, resolved through the local DNS-over-HTTPS endpoint: the disguised-tracker check.
const DIRECT_HOSTS = server.tlsPort ? ['smetrics.news.example', 'static.news.example', 'ss.news.example'] : [];
const PROXIED_HOSTS = [...TRACKER_HOSTS, ...REDIRECTOR_HOSTS, ...(server.tlsPort ? GOOGLE_MOCK_HOSTS : [])];
const pac = `function FindProxyForURL(url, host) {
  if (host === 'localhost' || host === '127.0.0.1') return 'DIRECT';
  if (${JSON.stringify(DIRECT_HOSTS)}.indexOf(host) >= 0) return 'DIRECT';
  if (dnsDomainIs(host, '.example') || ${JSON.stringify(PROXIED_HOSTS)}.indexOf(host) >= 0) return 'PROXY 127.0.0.1:${P}';
  return 'PROXY 127.0.0.1:9';
}`;
const prefs = {
  'network.proxy.type': 2,
  'network.proxy.autoconfig_url': `data:text/plain;charset=utf-8,${encodeURIComponent(pac)}`,
  'network.proxy.failover_direct': false,
  'network.dns.native-is-localhost': true,
  ...(server.tlsPort
    ? {
        // Every lookup goes to the mock server's resolver (DNS-over-HTTPS only, mode 3).
        'network.trr.mode': 3,
        'network.trr.uri': `https://127.0.0.1:${server.tlsPort}/dns-query`,
        'network.trr.custom_uri': `https://127.0.0.1:${server.tlsPort}/dns-query`,
        'network.trr.allow-rfc1918': true,
        'network.trr.confirmationNS': 'skip',
        'network.trr.wait-for-portal': false,
        'network.trr.disable-ECS': true,
        'network.dns.echconfig.enabled': false,
        'network.dns.http3_echconfig.enabled': false,
        'network.dns.use_https_rr_as_altsvc': false,
        'network.dns.upgrade_with_https_rr': false,
        'network.captive-portal-service.enabled': false,
        'network.connectivity-service.enabled': false,
      }
    : { 'network.trr.mode': 5 }),
  'network.dns.disablePrefetch': true,
  'network.prefetch-next': false,
  'network.predictor.enabled': false,
  'network.http.speculative-parallel-limit': 0,
  'dom.security.https_first': false,
  'dom.security.https_first_schemeless': false,
  'dom.security.https_only_mode': false,
  'privacy.userContext.enabled': true,
  'extensions.webextensions.uuids': JSON.stringify({ [GECKO_ID]: UUID }),
  'browser.shell.checkDefaultBrowser': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.enabled': false,
};
writeFileSync(
  path.join(profile, 'user.js'),
  Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n') + '\n',
);

const bidiPort = await freePort();
const firefox = spawn(
  findFirefox(),
  [...(args.includes('--headful') ? [] : ['--headless']), '--no-remote', '--profile', profile, '--remote-debugging-port', String(bidiPort)],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);
let stderr = '';
firefox.stderr.on('data', (chunk) => (stderr += chunk));
firefox.stdout.on('data', () => {});

let exitCode = 1;
let bidi = null;
try {
  await waitUntil(() => /WebDriver BiDi listening on (ws:\/\/\S+)/.test(stderr), { timeoutMs: 30000, label: 'Firefox remote agent' });
  bidi = await Bidi.connect(`ws://127.0.0.1:${bidiPort}/session`);
  // acceptInsecureCerts: the resolver's certificate is a throwaway self-signed one.
  const session = await bidi.send('session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  console.log(`${session.capabilities.browserName} ${session.capabilities.browserVersion}; mock server on 127.0.0.1:${P}`);

  section('Install');
  const installed = await bidi.send('webExtension.install', { extensionData: { type: 'path', path: path.join(ROOT, 'dist/firefox') } });
  check('installs as a temporary add-on', installed.extension === GECKO_ID, installed.extension);
  const contexts = async () => (await bidi.send('browsingContext.getTree', {})).contexts;
  const welcome = await waitUntil(async () => (await contexts()).find((c) => c.url.startsWith(`${ORIGIN}options/options.html`)), { timeoutMs: 20000, label: 'welcome page' });
  check('installation opens the welcome page', welcome.url.endsWith('#welcome'), welcome.url);
  const ctl = welcome.context;
  const call = async (type, payload = {}) => {
    const res = await bidi.json(ctl, `browser.runtime.sendMessage(${JSON.stringify({ type, ...payload })}).then((r) => JSON.stringify(r ?? null))`);
    if (!res?.ok) throw new Error(`${type}: ${res?.error ?? 'no response'}`);
    return res.result;
  };
  const ext = (expr) => bidi.json(ctl, `Promise.resolve(${expr}).then((v) => JSON.stringify(v ?? null))`);
  const status0 = await waitUntil(() => call('getStatus').catch(() => null), { label: 'background ready' });
  check('the background page answers', status0.firefox === true, `firefox=${status0.firefox}`);
  check('website access granted at install', !status0.warnings.some((w) => w.id === 'permissions'), JSON.stringify(status0.warnings.map((w) => w.id)));
  const rulesets = await ext('browser.declarativeNetRequest.getEnabledRulesets()');
  check('all Guard rulesets enabled', ['gpc', 'params', 'surrogates', 'ads', 'analytics', 'social', 'replay', 'fingerprinting'].every((id) => rulesets.includes(id)), rulesets.join(','));
  const scripts = await ext('browser.scripting.getRegisteredContentScripts().then((s) => s.map((x) => x.id))');
  check('consent and GPC content scripts registered (including MAIN world)', ['tmn-consent', 'tmn-consent-main', 'tmn-gpc'].every((id) => scripts.includes(id)), scripts.join(','));

  await call('updateSettings', {
    patch: {
      onboarded: true,
      engines: { google: false, bing: false, yahoo: false, duckduckgo: false },
      customEngines: [{ id: 'custom-mock', name: 'MockSearch', urlTemplate: 'http://search.example/search?q=%s', enabled: true }],
      debug: { timeScale: 0.05 },
    },
  });

  /* ---------------- the user's tab ---------------- */
  const { context: page } = await bidi.send('browsingContext.create', { type: 'tab' });
  const navigate = async (url, settleMs = 600) => {
    await bidi.send('browsingContext.navigate', { context: page, url, wait: 'complete' });
    await sleep(settleMs);
  };

  section('Guard');
  let t = Date.now();
  await navigate('http://news.example/trackers', 1500);
  const state = await bidi.json(
    page,
    `JSON.stringify({ gpc: navigator.globalPrivacyControl, ga: window.__gaCallback === true, gtm: window.__gtmCallback === true, cdn: window.__cdnLoaded === true, trackers: Object.keys(window).filter((k) => k.startsWith('__tracker_')) })`,
  );
  check('navigator.globalPrivacyControl is true', state.gpc === true);
  check('GA and GTM surrogates fire the page’s callbacks', state.ga && state.gtm, JSON.stringify(state));
  check('an ordinary third-party script still loads', state.cdn);
  check('no real tracker script ran', state.trackers.length === 0, state.trackers.join(', '));
  const trackerHits = server.hits((h) => h.t >= t && TRACKER_HOSTS.includes(h.host));
  check('no tracker request reached the network', trackerHits.length === 0, trackerHits.map((h) => h.host + h.path).join(', '));
  check('Sec-GPC: 1 on the page and its subresources', server.hits((h) => h.t >= t && h.path === '/trackers')[0]?.gpc === '1' && server.hits((h) => h.t >= t && h.host === 'cdn.example')[0]?.gpc === '1');

  t = Date.now();
  await navigate('http://news.example/landing?id=7&utm_source=newsletter&gclid=abc123&ref=keep');
  const landing = server.hits((h) => h.t >= t && h.path === '/landing');
  check('tracking parameters stripped before the request', landing.length === 1 && landing[0].search === '?id=7&ref=keep', landing.map((h) => h.search).join(' | '));

  const consentLog = (cmp, since) =>
    server
      .hits((h) => h.t >= since && h.path === '/log' && h.search.includes(`cmp=${cmp}&`))
      .map((h) => {
        const q = new URLSearchParams(h.search);
        return q.get('choice') + (q.has('optional') ? `:${q.get('optional')}` : '');
      });
  for (const [slug, cmp, want] of [
    ['onetrust', 'onetrust', 'reject'],
    ['didomi-api', 'didomi', 'reject-api'],
    ['generic-tr', 'generic-tr', 'reject'],
    ['generic-settings', 'generic-settings', 'save:0'],
    ['inline-tr', 'inline-tr', 'reject'],
    ['shadow', 'shadow', 'reject'],
    ['icon-close', 'icon-close', 'reject'],
  ]) {
    t = Date.now();
    await navigate(`http://news.example/consent/${slug}`, 300);
    const got = await waitUntil(() => (consentLog(cmp, t).length ? consentLog(cmp, t) : null), { timeoutMs: 8000, label: slug }).catch(() => []);
    check(`cookie banner ${slug}: answered "${want}", never accepted`, got.includes(want) && !got.some((c) => c.startsWith('accept')), got.join(',') || 'nothing clicked');
  }
  // No way to refuse: the wall and its dark layer are hidden and the page scrolls; nothing is clicked.
  t = Date.now();
  await navigate('http://news.example/consent/accept-wall', 3000);
  const wall = await bidi.json(
    page,
    `JSON.stringify({ wall: getComputedStyle(document.getElementById('consent-wall')).display, layer: getComputedStyle(document.querySelector('.layer')).display, overflow: getComputedStyle(document.documentElement).overflowY })`,
  );
  check('a cookie wall without a way to refuse: hidden with its layer, scrolling back, nothing clicked', wall.wall === 'none' && wall.layer === 'none' && wall.overflow !== 'hidden' && consentLog('accept-wall', t).length === 0, JSON.stringify(wall));
  t = Date.now();
  await navigate('http://news.example/consent/newsletter', 3000);
  const kept = await bidi.json(page, `JSON.stringify(getComputedStyle(document.querySelector('.modal')).display)`);
  check('a newsletter pop-up is not a cookie banner: left showing, nothing clicked', kept !== 'none' && consentLog('newsletter', t).length === 0, kept);

  section('Decoys: a session in a container');
  for (const url of RESULTS) await navigate(url, 100); // the user's own earlier visits
  await navigate('http://news.example/?user=1', 300);
  await sleep(1200); // keep the user's own visits clear of the session's time window
  const T0 = Date.now();
  const started = await call('runNow');
  check('manual session starts', started.started === true, started.why ?? '');
  let decoy = null;
  await waitUntil(
    async () => {
      const status = await call('getStatus');
      if (status.session && !decoy) {
        const id = await ext(`browser.storage.local.get('session').then((s) => s.session?.tabId ?? null)`);
        if (id != null) decoy = await ext(`browser.tabs.get(${id}).then((t) => ({ id: t.id, active: t.active, muted: t.mutedInfo?.muted, cookieStoreId: t.cookieStoreId }))`);
      }
      return !status.session && status.lastSession && status.lastSession.at >= T0 - 1000;
    },
    { timeoutMs: 240000, intervalMs: 400, label: 'session end' },
  );
  const entry = (await call('getLog')).log[0];
  const done = entry.queries.filter((q) => q.done);
  console.log(`    persona: ${entry.icon} ${entry.personaName}; outcome ${entry.outcome}${entry.why ? ` (${entry.why})` : ''}`);
  for (const q of entry.queries) console.log(`      ${q.done ? '✓' : '·'} [${q.stage}] ${q.text}${q.clicked ? '  → clicked' : ''}`);
  check('session completed', entry.outcome === 'completed', `${entry.outcome} ${entry.why ?? ''}`);
  const identities = await ext(`browser.contextualIdentities.query({}).then((list) => list.map((c) => ({ name: c.name, id: c.cookieStoreId })))`);
  const box = identities.find((c) => c.id === decoy?.cookieStoreId);
  check('the decoy tab runs in its own container, muted and in the background', box && decoy.cookieStoreId !== 'firefox-default' && decoy.muted === true && decoy.active === false, JSON.stringify({ decoy, container: box?.name }));
  const serpHits = server.hits((h) => h.t >= T0 && h.host === 'search.example' && h.path === '/search');
  const qOf = (h) => new URLSearchParams(h.search).get('q');
  // Going back to a results page refetches it: Firefox keeps no-store pages out of its back/forward cache.
  check('every query reached the engine', done.every((q) => serpHits.some((h) => qOf(h) === q.text)), `${serpHits.length} results-page loads for ${done.length} queries`);
  // Article pages are only ever navigated to. (Sec-Fetch-Dest would say so, but
  // browsers send Sec-Fetch-* only to secure origins, and these are http:.)
  const clickHits = server.hits((h) => h.t >= T0 && /^\/page\/\d+$/.test(h.path));
  check('click-throughs happened as link clicks from the results page', entry.clicks >= 1 && clickHits.length === entry.clicks, `${clickHits.length} visits, ${entry.clicks} clicks`);
  // Chance decides whether a reformulation is typed or loaded, and about 1 session in 22 types none. Then another one has to.
  const typed = () => server.hits((h) => h.t >= T0 && h.host === 'search.example' && h.path === '/search' && h.referer?.startsWith('http://search.example/search')).length;
  let sessions = 1;
  for (; typed() === 0 && sessions < 3; sessions++) {
    const t = Date.now();
    await call('runNow');
    await waitUntil(
      async () => {
        const status = await call('getStatus');
        return !status.session && status.lastSession?.at >= t - 1000;
      },
      { timeoutMs: 240000, intervalMs: 400, label: 'another session' },
    );
  }
  check('reformulations are typed into the engine’s own search box', typed() >= 1, `${typed()} typed in ${sessions} session(s)`);
  const history = await ext(`(async () => {
    const items = await browser.history.search({ text: '', startTime: ${T0}, maxResults: 1000 });
    const results = await Promise.all(${JSON.stringify(RESULTS)}.map(async (url) => (await browser.history.getVisits({ url })).map((v) => v.visitTime)));
    return { recent: items.map((i) => i.url), results };
  })()`);
  check('no decoy visit left in history', history.recent.length === 0, history.recent.join(' '));
  check(
    'the user’s own earlier visits to the same pages survive (and only those)',
    history.results.every((visits) => visits.length >= 1 && visits.every((v) => v < T0)),
    JSON.stringify(history.results.map((v) => v.length)),
  );

  await typingChecks({
    server,
    api: 'browser',
    inExt: ext,
    async typeAsUser(url, text) {
      await navigate(url, 400);
      await bidi.json(page, `(document.querySelector('[name=q]').focus(), document.querySelector('[name=q]').select(), '1')`);
      const keys = [...text, '\uE007'].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]);
      await bidi.send('input.performActions', { context: page, actions: [{ type: 'key', id: 'keys', actions: keys }] });
    },
    formFiles: ['formhistory.sqlite', 'formhistory.sqlite-wal'].map((f) => path.join(profile, f)),
    check,
    section,
    waitUntil,
  });

  section('Guard: "Wipe tracking cookies"');
  // Firefox has cookie access from installation (it needs it for the container).
  const inADay = Math.floor(Date.now() / 1000) + 86400;
  const jar = [
    { url: 'http://news.example/', name: '_ga', value: 'GA1.1.1.2', domain: '.news.example', go: true },
    { url: 'http://news.example/', name: 'OptanonConsent', value: 'groups=C0004:1', domain: '.news.example', go: true },
    { url: 'https://doubleclick.net/', name: 'test_cookie', value: 'x', domain: '.doubleclick.net', secure: true, partitionKey: { topLevelSite: 'http://news.example' }, go: true },
    { url: 'http://news.example/', name: 'session', value: 'u42' },
    { url: 'https://doubleclick.net/', name: 'id', value: 'OPT_OUT', domain: '.doubleclick.net', secure: true },
    { url: 'http://news.example/', name: '_ga', value: 'GA1.1.9.9', domain: '.news.example', storeId: decoy?.cookieStoreId },
  ];
  const set = await ext(`Promise.all(${JSON.stringify(jar.map(({ go, ...c }) => ({ ...c, expirationDate: inADay })))}.map((c) => browser.cookies.set(c).then((r) => Boolean(r), (e) => String(e))))`);
  check('test cookies set (one partitioned, one in the decoy container)', set.every((x) => x === true), JSON.stringify(set));
  // The site's own storage: a saved "Accept" and an analytics ID next to a cart.
  await navigate('http://news.example/?user=1', 200);
  await bidi.json(page, `(localStorage.clear(), localStorage.setItem('uc_settings', 'accept'), localStorage.setItem('ajs_anonymous_id', 'a1b2'), localStorage.setItem('cart', '[1,2]'), JSON.stringify(true))`);
  const wiped = await call('shield:wipeCookies');
  const left = await ext(`(async () => {
    const stores = (await browser.cookies.getAllCookieStores()).map((s) => s.id);
    const all = [];
    for (const storeId of stores) all.push(...(await browser.cookies.getAll({ storeId, firstPartyDomain: null, partitionKey: {} })));
    return all.map((c) => ({ name: c.name, storeId: c.storeId, partitioned: Boolean(c.partitionKey), value: c.value }));
  })()`);
  const has = (c) => left.some((x) => x.name === c.name && x.storeId === (c.storeId ?? 'firefox-default') && x.partitioned === Boolean(c.partitionKey));
  const survived = jar.filter((c) => c.go && has(c));
  const lost = jar.filter((c) => !c.go && !has(c));
  check('tracking ID, saved "Accept" and a partitioned ad-tech cookie removed', survived.length === 0, `${survived.map((c) => c.name).join(', ')} / ${JSON.stringify(wiped)}`);
  check('sign-in, the DoubleClick opt-out and the decoy container’s cookies kept', lost.length === 0, lost.map((c) => `${c.name}${c.storeId ? ' (decoy)' : ''}`).join(', '));
  t = Date.now();
  await navigate('http://news.example/consent/local-cmp', 300);
  const reasked = await waitUntil(() => (consentLog('local-cmp', t).length ? consentLog('local-cmp', t) : null), { timeoutMs: 8000, label: 'local-cmp banner' }).catch(() => []);
  const keys = await bidi.json(page, `JSON.stringify(Object.keys(localStorage).sort())`);
  check(
    'site storage, on the next visit: the saved "Accept" and the analytics ID gone before the site reads them, the cart kept; Guard refuses the banner that returns',
    consentLog('local-cmp-load', t).join() === 'none' && reasked.includes('reject') && !reasked.includes('accept') && keys.join() === 'cart,uc_settings',
    `found ${consentLog('local-cmp-load', t).join() || 'nothing'}; clicked ${reasked.join(',') || 'nothing'}; left ${keys.join(',')}`,
  );
  const excluded = await waitUntil(() => ext(`browser.scripting.getRegisteredContentScripts({ ids: ['tmn-storage-wipe'] }).then(([s]) => s?.excludeMatches ?? [])`).then((x) => (x.includes('*://news.example/*') ? x : null)), { timeoutMs: 5000, label: 'site left out' }).catch(() => null);
  check('… and the cleaned site is left out from then on', Boolean(excluded), JSON.stringify(excluded));

  section('Guard: your lists');
  const saved = await call('lists:save', { block: 'blocked.example\n\n✖', cookies: 'keep.blocked.example\n\n✖' });
  check('lists saved and accepted (the ✖ marks ignored)', saved.block === 1 && saved.cookies === 1 && saved.spared === 1 && saved.rules === 2, JSON.stringify(saved));
  t = Date.now();
  await navigate('http://news.example/lists', 800);
  const ran = await bidi.json(page, `JSON.stringify(window.__js ?? [])`);
  check(
    'a blocked domain’s script is stopped on other sites; its host on the cookie list and the site’s own script load',
    !ran.includes('blocked.example/b.js') && ran.includes('keep.blocked.example/k.js') && ran.includes('news.example/own.js') && server.hits((h) => h.t >= t && h.host === 'blocked.example').length === 0,
    ran.join(', '),
  );
  t = Date.now();
  await navigate('http://blocked.example/', 300);
  check('opening the blocked domain yourself still works', server.hits((h) => h.t >= t && h.host === 'blocked.example' && h.path === '/').length === 1);
  const cleared = await call('lists:save', { block: '', cookies: '' });
  check('emptied lists leave no rules', cleared.rules === 0 && (await ext('browser.declarativeNetRequest.getDynamicRules().then((r) => r.filter((x) => x.id >= 100000).length)')) === 0);

  section('Guard: click-tracking redirects');
  const viaFacebook = `http://l.facebook.com/l.php?u=${encodeURIComponent('http://dest.example/fb?x=1')}&h=AT0track`;
  t = Date.now();
  await bidi.send('browsingContext.navigate', { context: page, url: viaFacebook, wait: 'complete' }).catch(() => {});
  const landed = await waitUntil(
    () => bidi.json(page, 'JSON.stringify(location.href)').catch(() => '').then((u) => (u.startsWith('http://dest.example/') ? u : null)),
    { timeoutMs: 10000, label: 'destination' },
  ).catch(() => null);
  const asked = server.hits((h) => h.t >= t && REDIRECTOR_HOSTS.includes(h.host)).length;
  check('a Facebook link opens its destination directly, without asking Facebook', landed === 'http://dest.example/fb?x=1' && asked === 0, `${landed ?? 'did not land'} / ${asked} redirector hit(s)`);

  section('Guard: trackers disguised as the site’s own subdomains');
  if (!server.tlsPort) console.log('  note: no openssl, so no local DNS-over-HTTPS resolver: skipped');
  else {
    const CLOAKED = 'http://news.example/cloaked';
    const reached = (since, host) => server.hits((h) => h.t >= since && h.host === host).length;
    const lookedUp = (since, name) => server.dns.some((q) => q.t >= since && q.name === name);
    t = Date.now();
    await navigate(CLOAKED, 1500);
    check(
      'a subdomain whose alias leads to a tracker is looked up, and blocked before anything is sent',
      lookedUp(t, 'smetrics.news.example') && reached(t, 'smetrics.news.example') === 0,
      `alias ${DNS_ZONE['smetrics.news.example'].cname}; looked up: ${lookedUp(t, 'smetrics.news.example')}; ${reached(t, 'smetrics.news.example')} request(s) reached it`,
    );
    check('… one whose alias leads to the site’s hosting loads', reached(t, 'static.news.example') === 1);
    const gtmCallback = await bidi.json(page, 'JSON.stringify(window.__gtmCallback === true)');
    check('a Tag Manager script served under the site’s name gets the stand-in (the page’s callback runs)', gtmCallback && reached(t, 'ss.news.example') === 0, `callback ${gtmCallback}; ${reached(t, 'ss.news.example')} request(s) reached it`);
    check('a request that goes through a proxy is never looked up (it loads, as Guard cannot tell)', reached(t, 'metrics.news.example') === 1 && !server.dns.some((q) => q.name === 'metrics.news.example'));
    const [cloakedTab] = await ext(`browser.tabs.query({ url: ${JSON.stringify(CLOAKED)} }).then((tabs) => tabs.map((x) => x.id))`);
    const cloaked = (await call('shield:report', { tabId: cloakedTab })).report?.cloaked;
    const named = Object.fromEntries((cloaked ?? []).map((c) => [c.host, c.vendor]));
    check('the popup names what it blocked', cloaked?.length === 2 && named['smetrics.news.example'] === 'Adobe' && named['ss.news.example'] === 'Stape', JSON.stringify(cloaked));
    const options = await call('getOptionsData');
    check('Settings tells that requests through a proxy are not checked', options.uncloak?.supported === true && Boolean(options.uncloak.proxiedAt), JSON.stringify(options.uncloak));
    await call('updateSettings', { patch: { shield: { uncloak: false } } });
    t = Date.now();
    await navigate(CLOAKED, 1200);
    check('with the switch off, the disguised tracker loads', reached(t, 'smetrics.news.example') === 1);
    await call('updateSettings', { patch: { shield: { uncloak: true } } });
    await call('shield:toggleSite', { host: 'news.example' });
    t = Date.now();
    await navigate(CLOAKED, 1200);
    check('on a site where protection is off, it loads too', reached(t, 'smetrics.news.example') === 1);
    await call('shield:toggleSite', { host: 'news.example' });
    t = Date.now();
    await navigate(CLOAKED, 1200);
    check('… and protected again, it is blocked again', reached(t, 'smetrics.news.example') === 0);
  }

  section('Google: turning off its own tracking (stand-in account)');
  if (!server.tlsPort) console.log('  note: no openssl, so the HTTPS stand-in for Google is not there: skipped');
  else {
    const g = () => server.state.google;
    const traps = () => g().events.filter((e) => /^(delete|wrong|turned-on|chrome):/.test(e));
    const runEnds = () => waitUntil(() => call('google:status').then(({ run }) => (run?.over ? run : null)), { timeoutMs: 120_000, intervalMs: 500, label: 'end of the run' }).catch(() => call('google:status').then((s) => s.run));
    const listed = await ext(`({ rows: document.querySelectorAll('#googleList input').length, chromeOnly: document.getElementById('browserGroup').hidden })`);
    check('Settings lists Google’s settings, without Chrome’s own switches', listed.rows === ACCOUNT_SETTINGS.length && listed.chromeOnly === true, JSON.stringify(listed));
    const stillOn = () => ACCOUNT_SETTINGS.map((s) => s.id).filter((id) => g().on[id]);
    server.state.google = freshGoogle();
    await call('google:start', { ids: ACCOUNT_SETTINGS.map((s) => s.id) });
    const exempt = await ext('browser.declarativeNetRequest.getSessionRules().then((rules) => rules.some((r) => r.id === 2))');
    let run = await runEnds();
    check('every setting that was on is off in the account', run.over === 'finished' && stillOn().length === 0 && g().events.length === 6, `${stillOn().join(', ') || run.title}; ${g().events.join(' ')}`);
    check('nothing else was pressed: no "delete", no neighbouring setting, nothing turned on', traps().length === 0, traps().join(', '));
    server.state.google = freshGoogle({ popups: true });
    await call('google:start', { ids: ACCOUNT_SETTINGS.map((s) => s.id) });
    run = await runEnds();
    check('… also with everything Google pops up the first time in the way', run.over === 'finished' && stillOn().length === 0, `${stillOn().join(', ') || run.title}${run.over ? '' : `, stuck at ${run.name}`}; ${g().events.join(' ')}`);
    check('… with nothing deleted, turned on or accepted, and no unknown button pressed', traps().length === 0, traps().join(', '));
    check('nothing is blocked in that tab while the run lasts, and only then', exempt && (await ext('browser.declarativeNetRequest.getSessionRules().then((rules) => rules.every((r) => r.id !== 2))')));

    // "Put back": you turn one on, the others are on again already.
    server.state.google = freshGoogle({ turnsOn: true, on: { waa: false } });
    const others = new Set((await contexts()).map((c) => c.context));
    await call('google:putBack');
    const { context: backTab } = await waitUntil(async () => (await contexts()).find((c) => !others.has(c.context)), { label: 'the tab of the way back' });
    const waiting = await waitUntil(() => call('google:status').then((s) => (s.run.waiting === 'you' ? s.run : null)), { timeoutMs: 60_000, intervalMs: 500, label: 'your turn' }).catch(() => null);
    await sleep(3000);
    const untouched = g().events.join();
    for (const nth of ['the page’s', 'the question’s']) {
      const spot = await waitUntil(
        () => bidi.json(backTab, `(() => {
          const el = [...document.querySelectorAll('button, [role="button"]')].filter((b) => b.innerText.replace('arrow_drop_down', '').trim() === 'Turn on').at(-1);
          if (!el || (${nth === 'the question’s'} && !el.closest('[role="dialog"]'))) return 'null';
          const r = el.getBoundingClientRect();
          return JSON.stringify([Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]);
        })()`),
        { timeoutMs: 8000, label: `${nth} “Turn on”` },
      );
      await bidi.send('input.performActions', {
        context: backTab,
        actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerMove', x: spot[0], y: spot[1] }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }],
      });
    }
    run = await runEnds();
    check(
      '"Put back" goes past what is on again, waits for you to press “Turn on” where it is off, and presses nothing itself',
      waiting?.name === 'Web & App Activity' && untouched === '' && run.over === 'finished' && run.title === '6 of 6 settings are on again' && g().events.join() === 'waa:on' && (await call('google:status')).toPutBack.length === 0,
      `${waiting?.name ?? 'did not wait'}; ${run.title}; ${g().events.join(' ')}`,
    );

    /** The panel's buttons, in its closed shadow root, as { label: shared id }. */
    const panelButtons = async (context) => {
      const { result } = await bidi.send('script.evaluate', { expression: 'document.documentElement.lastElementChild', target: { context }, awaitPromise: false, serializationOptions: { maxDomDepth: 8, includeShadowTree: 'all' } });
      const buttons = {};
      const walk = (node) => {
        if (node?.value?.localName === 'button') buttons[node.value.children?.[0]?.value?.nodeValue ?? ''] = node.sharedId;
        for (const child of [...(node?.value?.children ?? []), node?.value?.shadowRoot]) if (child) walk(child);
      };
      walk(result);
      return buttons;
    };
    server.state.google = freshGoogle({ signedIn: false });
    const before = new Set((await contexts()).map((c) => c.context));
    await call('google:start', { ids: ['waa'] });
    const { context: runTab } = await waitUntil(async () => (await contexts()).find((c) => !before.has(c.context)), { label: 'the run’s tab' });
    const buttons = await waitUntil(() => panelButtons(runTab).then((b) => (b['Go on without'] ? b : null), () => null), { timeoutMs: 15000, label: 'panel' }).catch(() => ({}));
    check('signed out, the panel offers to sign in or to go on without', Boolean(buttons['Sign in'] && buttons['Go on without'] && buttons.Stop), Object.keys(buttons).join(', ') || 'no panel');
    await bidi.send('input.performActions', {
      context: runTab,
      actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerMove', x: 0, y: 0, origin: { type: 'element', element: { sharedId: buttons['Go on without'] } } }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }],
    });
    run = await runEnds();
    check(
      'without an account, what Google keeps about the browser is turned off',
      run.over === 'finished' && /^Turned off: [^\n]*$/.test(run.text) && ['out-search', 'out-ads', 'out-web'].every((id) => g().on[id] === false) && traps().length === 0,
      `${run.text.replace(/\n/g, ' ')} ${g().events.join(' ')}`,
    );
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) for (const f of failed) console.log(`  FAIL ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
  exitCode = failed.length ? 1 : 0;
} catch (error) {
  console.error('\nFirefox smoke test aborted:', error);
  if (/error|exception/i.test(stderr)) console.error(stderr.split('\n').filter((l) => /error|exception/i.test(l)).slice(-10).join('\n'));
} finally {
  try {
    await bidi?.send('session.end', {}, 5000);
  } catch {
    /* closing anyway */
  }
  bidi?.close();
  firefox.kill();
  await sleep(500);
  await server.close();
  rmSync(profile, { recursive: true, force: true });
}
process.exit(exitCode);
