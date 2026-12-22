#!/usr/bin/env node
/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * End-to-end test in a real Chrome against local mock sites (tools/e2e/server.mjs).
 * Every hostname Chrome resolves is either mapped to the mock server or
 * fails (MAP * ~NOTFOUND), so nothing reaches a real search engine, tracker
 * or website.
 *
 *   node tools/e2e/run.mjs [--no-build] [--headful] [--screenshots <dir>]
 *
 * Covers: Guard (tracker blocking, GA/GTM surrogates, GPC header + JS,
 * tracking-parameter stripping, cookie banners rejected and never accepted,
 * per-site allowlist, "Wipe tracking cookies", site storage cleaned on the
 * next visit, the automatic wipe, your lists: blocking and cookie stripping,
 * the latter over HTTPS on *.test), Google's own tracking turned off in a
 * stand-in account, and put back (google-checks.mjs), and decoy sessions (typed reformulations,
 * going back to the results, organic
 * click-throughs, ads never clicked, decoy tab exempt from blocking, history
 * scrubbed while the user's own visits survive, metrics, watching the decoy
 * tab without stopping it, takeover by a real scroll or by the user's own
 * navigation, a collapsed decoy group pausing and resuming a session,
 * CAPTCHA backoff and "Resume now", what a page and the browser make of the
 * typing (typing-checks.mjs), clicks and keys made by the browser itself, and
 * the ways back from that (genuine-checks.mjs), scheduler arming).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { launchChrome, loadExtension, attach, findTarget } from './cdp.mjs';
import { startServer, TRACKER_HOSTS, REDIRECTOR_HOSTS, RESULTS } from './server.mjs';
import { GOOGLE_MOCK_HOSTS } from './google-mock.mjs';
import { googleChecks } from './google-checks.mjs';
import { typingChecks } from './typing-checks.mjs';
import { genuineChecks } from './genuine-checks.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const SHOTS = option('--screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const section = (title) => console.log(`\n${title}`);

async function waitUntil(fn, { timeoutMs = 15000, intervalMs = 250, label = 'condition' } = {}) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

if (!flag('--no-build')) execFileSync(process.execPath, [path.join(ROOT, 'tools/build.mjs')], { stdio: 'inherit' });

const server = await startServer();
const P = server.port;
const hostRules = [
  `MAP *.example 127.0.0.1:${P}`,
  ...TRACKER_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${P}`),
  ...REDIRECTOR_HOSTS.map((h) => `MAP ${h} 127.0.0.1:${P}`),
  ...(server.tlsPort ? ['*.test', ...GOOGLE_MOCK_HOSTS].map((h) => `MAP ${h} 127.0.0.1:${server.tlsPort}`) : []), // HTTPS: third-party cookies, Google's settings
  'MAP * ~NOTFOUND',
  'EXCLUDE 127.0.0.1', // this machine only: the mock server's stand-in for a local model
].join(', ');
const chrome = await launchChrome({
  headless: !flag('--headful'),
  // The HTTPS side's certificate is a throwaway self-signed one, and nothing else is reachable.
  extraArgs: [
    `--host-resolver-rules=${hostRules}`,
    '--window-size=1280,900',
    '--ignore-certificate-errors',
    // For the one button of the browser's own window that is pressed here (genuine-checks.mjs).
    '--enable-ui-devtools=0',
    '--enable-features=ui-debug-tools,ui-debug-tools-enable-synthetic-events',
  ],
  disableFeatures: ['HttpsUpgrades', 'HttpsFirstBalancedModeAutoEnable', 'HttpsFirstModeV2ForTypicallySecureUsers'],
});
const { cdp } = chrome;
const swErrors = [];
let exitCode = 1;

try {
  const EXT = await loadExtension(chrome, path.join(ROOT, 'dist/chrome'));
  const ORIGIN = `chrome-extension://${EXT}/`;
  console.log(`extension ${EXT} loaded; mock server on 127.0.0.1:${P}`);

  /* ---------------- service worker and control page ---------------- */
  let sw;
  async function attachSw() {
    const target = await findTarget(cdp, (t) => t.type === 'service_worker' && t.url === `${ORIGIN}background.js`, 20000);
    sw = await attach(cdp, target.targetId);
    await sw.send('Runtime.enable');
    await sw.evaluate(`(() => {
      if (globalThis.__e2e) return 'ok';
      globalThis.__e2e = { events: [] };
      const push = (kind) => (d) => {
        if (!/^https?:/.test(d.url)) return;
        const ev = globalThis.__e2e.events;
        ev.push({ kind, t: Date.now(), url: d.url, tabId: d.tabId, type: d.type, error: d.error ?? null, redirectUrl: d.redirectUrl ?? null, status: d.statusCode ?? null });
        if (ev.length > 20000) ev.splice(0, 5000);
      };
      chrome.webRequest.onErrorOccurred.addListener(push('error'), { urls: ['<all_urls>'] });
      chrome.webRequest.onBeforeRedirect.addListener(push('redirect'), { urls: ['<all_urls>'] });
      chrome.webRequest.onCompleted.addListener(push('completed'), { urls: ['<all_urls>'] });
      // Chrome 132+ reports when it freezes a tab (no timers, no message handling).
      chrome.tabs.onUpdated.addListener((tabId, info) => {
        if ('frozen' in info) globalThis.__e2e.events.push({ kind: 'frozen', t: Date.now(), tabId, frozen: info.frozen, url: '' });
      });
      // Back/forward navigations: the session's return to a results page.
      chrome.webNavigation.onCommitted.addListener((d) => {
        if (d.frameId === 0 && (d.transitionQualifiers ?? []).includes('forward_back')) globalThis.__e2e.events.push({ kind: 'back', t: Date.now(), tabId: d.tabId, url: d.url });
      });
      return 'ok';
    })()`);
  }
  await attachSw();
  cdp.on((msg) => {
    if (msg.sessionId !== sw?.sessionId) return;
    if (msg.method === 'Runtime.exceptionThrown') swErrors.push(msg.params.exceptionDetails?.exception?.description ?? msg.params.exceptionDetails?.text);
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') swErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  const inSw = async (expr) => {
    try {
      return await sw.evaluate(expr);
    } catch (e) {
      if (!/closed|No target|not found|detached/i.test(e.message)) throw e;
      await attachSw(); // the worker was restarted
      return sw.evaluate(expr);
    }
  };
  const events = (pred) => inSw('globalThis.__e2e.events').then((list) => list.filter(pred));

  const welcome = await findTarget(cdp, (t) => t.type === 'page' && t.url.startsWith(`${ORIGIN}options/options.html`), 20000);
  check('installation opens the welcome page', welcome.url.endsWith('#welcome'), welcome.url);
  const ctl = await attach(cdp, welcome.targetId);
  async function call(type, payload = {}) {
    const res = await ctl.evaluate(`chrome.runtime.sendMessage(${JSON.stringify({ type, ...payload })})`);
    if (!res?.ok) throw new Error(`${type}: ${res?.error ?? 'no response'}`);
    return res.result;
  }
  await waitUntil(() => call('getStatus').then(Boolean, () => false), { label: 'background ready' });

  await call('updateSettings', {
    patch: {
      onboarded: true,
      engines: { google: false, bing: false, yahoo: false, duckduckgo: false },
      customEngines: [{ id: 'custom-mock', name: 'MockSearch', urlTemplate: 'http://search.example/search?q=%s', enabled: true }],
      debug: { timeScale: 0.05 },
    },
  });

  /* ---------------- the user's tab ---------------- */
  const userTab = await inSw(`chrome.tabs.create({ url: 'http://news.example/?user=1', active: true }).then((t) => t.id)`);
  const userTarget = await findTarget(cdp, (t) => t.type === 'page' && t.url === 'http://news.example/?user=1');
  const page = await attach(cdp, userTarget.targetId);
  await page.send('Page.enable');
  async function navigate(url, settleMs = 600) {
    for (let attempt = 1; ; attempt++) {
      const loaded = cdp.waitForEvent((m) => m.sessionId === page.sessionId && m.method === 'Page.loadEventFired', 20000);
      const r = await page.send('Page.navigate', { url });
      // A navigation the test itself started a moment before (the search it just sent
      // with Enter, say) can cancel this one. That is the test racing itself: try again.
      if (r.errorText === 'net::ERR_ABORTED' && attempt < 3) {
        loaded.catch(() => {});
        await sleep(500);
        continue;
      }
      if (r.errorText) throw new Error(`navigate ${url}: ${r.errorText}`);
      await loaded;
      await sleep(settleMs);
      return;
    }
  }
  // Click the toolbar button the way a user does: Chrome opens the real popup
  // and grants activeTab for the page, which is what lets the popup read the
  // page's blocked-request counts. Needs the tab's own target, not its page.
  async function clickToolbar(url) {
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{}] });
    const tabTarget = targetInfos.find((x) => x.type === 'tab' && x.url === url);
    if (!tabTarget) throw new Error(`no tab target for ${url}`);
    const seen = new Set(targetInfos.map((x) => x.targetId));
    await cdp.send('Extensions.triggerAction', { id: EXT, targetId: tabTarget.targetId });
    return findTarget(cdp, (x) => x.type === 'page' && x.url.startsWith(`${ORIGIN}popup/popup.html`) && !seen.has(x.targetId), 10000);
  }

  /* ================= Guard ================= */
  section('Guard: trackers, surrogates, GPC');
  let t = Date.now();
  await navigate('http://news.example/trackers', 1500);
  const pageState = await page.evaluate(`({
    gpc: navigator.globalPrivacyControl,
    gaCallback: window.__gaCallback, gtmCallback: window.__gtmCallback, cdn: window.__cdnLoaded === true,
    trackers: Object.keys(window).filter((k) => k.startsWith('__tracker_')),
  })`);
  check('navigator.globalPrivacyControl is true', pageState.gpc === true);
  check('GA surrogate fires the page’s hitCallback', pageState.gaCallback === true);
  check('GTM surrogate fires dataLayer eventCallback', pageState.gtmCallback === true);
  check('an ordinary third-party script still loads', pageState.cdn);
  check('no real tracker script ran', pageState.trackers.length === 0, pageState.trackers.join(', '));
  const userEvents = await events((e) => e.tabId === userTab && e.t >= t);
  const blockedUrls = userEvents.filter((e) => e.kind === 'error' && e.error === 'net::ERR_BLOCKED_BY_CLIENT').map((e) => e.url);
  for (const fragment of ['connect.facebook.net', 'www.facebook.com/tr', 'google-analytics.com/collect', 'static.hotjar.com', 'doubleclick.net', '@fingerprintjs']) {
    check(`blocked: ${fragment}`, blockedUrls.some((u) => u.includes(fragment)));
  }
  const shimmed = userEvents.filter((e) => e.kind === 'redirect' && /\/shims\/ga\.js$/.test(e.redirectUrl ?? '')).map((e) => new URL(e.url).pathname);
  check('analytics.js and gtm.js are swapped for the surrogate', shimmed.includes('/analytics.js') && shimmed.includes('/gtm.js'), shimmed.join(', '));
  const trackerHits = server.hits((h) => h.t >= t && TRACKER_HOSTS.includes(h.host));
  check('no tracker request reached the network', trackerHits.length === 0, trackerHits.map((h) => h.host + h.path).join(', '));
  const doc = server.hits((h) => h.t >= t && h.host === 'news.example' && h.path === '/trackers')[0];
  const cdnHit = server.hits((h) => h.t >= t && h.host === 'cdn.example')[0];
  check('Sec-GPC: 1 on the page request', doc?.gpc === '1');
  check('Sec-GPC: 1 on subresource requests', cdnHit?.gpc === '1');
  const observed = blockedUrls.length + shimmed.length;
  const badge = await inSw(`chrome.action.getBadgeText({ tabId: ${userTab} })`);
  check('no request count on the toolbar badge (Chrome’s count would include every GPC header)', badge === '', `badge "${badge}"`);
  const withheld = (await call('shield:report', { tabId: userTab })).report;
  check('before a toolbar click the page’s counts are not readable (no activeTab)', withheld.blocked === null && withheld.countsWhy === 'no-access', JSON.stringify(withheld));
  const popupTarget = await clickToolbar('http://news.example/trackers');
  const popup = await attach(cdp, popupTarget.targetId);
  // The target exists before its document has loaded.
  await waitUntil(() => popup.evaluate(`document.readyState === 'complete' && Boolean(document.getElementById('tab-shield'))`), { timeoutMs: 8000, label: 'popup loaded' });
  await popup.evaluate(`document.getElementById('tab-shield').click()`);
  const shown = await waitUntil(
    () =>
      popup.evaluate(`(() => {
        const total = document.getElementById('blockedTotal').textContent;
        if (!total || total === '—') return null;
        const rows = [...document.querySelectorAll('#categoryRows tr')].map((r) => [r.querySelector('th').textContent, r.querySelector('.num').textContent]);
        return { total, host: document.getElementById('siteHost').textContent, rows: Object.fromEntries(rows) };
      })()`),
    { timeoutMs: 8000, label: 'popup counts' },
  ).catch(() => null);
  const counted = (await call('shield:report', { tabId: userTab })).report;
  check('clicking the toolbar button opens the popup and grants activeTab', counted.blocked != null && counted.countsWhy === null, JSON.stringify(counted));
  check('the popup counts exactly the requests blocked or swapped on this page', counted.blocked === observed, `reported ${counted.blocked}, observed ${observed}`);
  const wantByCategory = { ads: 1, analytics: 3, social: 2, replay: 1, fingerprinting: 1 };
  check(
    '… by category: surrogates count as analytics; GPC headers and parameter rules are not counted',
    Object.entries(wantByCategory).every(([c, n]) => counted.byCategory?.[c] === n),
    JSON.stringify(counted.byCategory),
  );
  check('the real popup shows that total for this site', shown?.total === String(observed) && shown?.host === 'news.example', JSON.stringify(shown));
  await cdp.send('Target.closeTarget', { targetId: popupTarget.targetId });

  section('Guard: tracking parameters');
  t = Date.now();
  await navigate('http://news.example/landing?id=7&utm_source=newsletter&utm_medium=email&gclid=abc123&ref=keep');
  const landing = server.hits((h) => h.t >= t && h.path === '/landing');
  check('utm_* and gclid stripped before the request is sent', landing.length === 1 && landing[0].search === '?id=7&ref=keep', landing.map((h) => h.search).join(' | '));
  const href = await page.evaluate('location.href');
  check('the address bar shows the clean URL', href === 'http://news.example/landing?id=7&ref=keep', href);

  section('Guard: cookie banners');
  const consentLog = (cmp, since) => server.hits((h) => h.t >= since && h.path === '/log' && h.search.includes(`cmp=${cmp}&`)).map((h) => new URLSearchParams(h.search).get('choice') + (h.search.includes('optional=') ? `:${new URLSearchParams(h.search).get('optional')}` : ''));
  for (const [slug, cmp, want] of [
    ['onetrust', 'onetrust', 'reject'],
    ['didomi-api', 'didomi', 'reject-api'],
    ['generic-tr', 'generic-tr', 'reject'],
    ['fc-settings', 'fc', 'save:0'],
    ['generic-settings', 'generic-settings', 'save:0'], // unknown CMP: every optional purpose switched off, then saved
    ['generic-layer2', 'generic-layer2', 'reject'], // unknown CMP: "Reject all" on the second layer
    ['inline-tr', 'inline-tr', 'reject'], // "Reddet" as a scripted span in a sentence, in a bar that never says "cookie" in its markup
    ['shadow', 'shadow', 'reject'], // a banner inside an open shadow root
    ['icon-close', 'icon-close', 'reject'], // an "×" whose accessible name says "Reject all and close"
  ]) {
    t = Date.now();
    await navigate(`http://news.example/consent/${slug}`, 300);
    const got = await waitUntil(() => (consentLog(cmp, t).length ? consentLog(cmp, t) : null), { timeoutMs: 8000, label: slug }).catch(() => []);
    check(`${slug}: answered with "${want}"`, got.includes(want), got.join(',') || 'nothing clicked');
    check(`${slug}: never accepted`, !got.some((c) => c.startsWith('accept')));
  }
  // Elements Guard hid: an inline display:none !important.
  const hiddenOnPage = () =>
    page.evaluate(`[...document.querySelectorAll('body *')].filter((e) => e.style.getPropertyValue('display') === 'none' && e.style.getPropertyPriority('display') === 'important').map((e) => e.id || e.className || e.localName)`);
  const showing = (selector) => page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).display !== 'none'`);
  t = Date.now();
  await navigate('http://news.example/consent/accept-only', 3500);
  check('accept-only banner: nothing clicked', consentLog('accept-only', t).length === 0, consentLog('accept-only', t).join(','));
  check('… and hidden, since it offers no way to refuse', !(await showing('.cookie-notice')), (await hiddenOnPage()).join(', '));
  for (const slug of ['newsletter', 'article']) {
    t = Date.now();
    await navigate(`http://news.example/consent/${slug}`, 3500);
    const gone = await hiddenOnPage();
    check(`not a cookie banner (${slug}): nothing clicked or hidden`, consentLog(slug, t).length === 0 && gone.length === 0, [...consentLog(slug, t), ...gone].join(','));
  }
  t = Date.now();
  await navigate('http://news.example/consent/accept-inline', 3500);
  const inlineGone = await hiddenOnPage();
  check('a cookie notice inside the page\'s own text: nothing clicked or hidden', consentLog('accept-inline', t).length === 0 && inlineGone.length === 0, [...consentLog('accept-inline', t), ...inlineGone].join(','));

  section('Guard: banners that offer no way to refuse');
  const WALL = 'http://news.example/consent/accept-wall';
  const wallState = () =>
    page.evaluate(`({ wall: getComputedStyle(document.getElementById('consent-wall')).display !== 'none', layer: getComputedStyle(document.querySelector('.layer')).display !== 'none', overflow: getComputedStyle(document.documentElement).overflowY })`);
  t = Date.now();
  await navigate(WALL, 3500);
  const wallBefore = await wallState();
  check('a cookie wall without a way to refuse: nothing clicked', consentLog('accept-wall', t).length === 0, consentLog('accept-wall', t).join(','));
  check('… the wall and the dark layer over the page are hidden', !wallBefore.wall && !wallBefore.layer, JSON.stringify(wallBefore));
  await page.evaluate('window.scrollTo(0, 0)');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 450, deltaX: 0, deltaY: 800 });
  const scrolled = await waitUntil(() => page.evaluate('scrollY').then((y) => (y > 0 ? y : null)), { timeoutMs: 3000, label: 'wheel scroll' }).catch(() => 0);
  check('… and the page scrolls again (its scroll lock lifted)', wallBefore.overflow !== 'hidden' && scrolled > 0, `${wallBefore.overflow}, scrolled to ${scrolled}`);

  const shieldPopup = async (url) => {
    const target = await clickToolbar(url);
    const popup = await attach(cdp, target.targetId);
    await waitUntil(() => popup.evaluate(`document.readyState === 'complete' && Boolean(document.getElementById('tab-shield'))`), { timeoutMs: 8000, label: 'popup loaded' });
    await popup.evaluate(`document.getElementById('tab-shield').click()`);
    return { popup, close: () => cdp.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {}) };
  };
  const factWith = (popup, id) =>
    waitUntil(() => popup.evaluate(`document.getElementById(${JSON.stringify(id)}) ? document.getElementById('facts').textContent : null`), { timeoutMs: 8000, label: id }).catch(() => null);
  const shownSites = () => inSw(`chrome.storage.local.get('settings').then((s) => s.settings?.shield?.showBanners ?? [])`);
  const wallPopup = await shieldPopup(WALL);
  const hiddenFact = await factWith(wallPopup.popup, 'showBanner');
  check('the popup says the banner was hidden, and offers "Show it"', /Cookie banner hidden/.test(hiddenFact ?? ''), hiddenFact ?? 'no "Show it"');
  await wallPopup.popup.evaluate(`document.getElementById('showBanner').click()`);
  const wallBack = await waitUntil(() => wallState().then((w) => (w.wall && w.layer && w.overflow === 'hidden' ? w : null)), { timeoutMs: 8000, label: 'shown again' }).catch(() => null);
  check('"Show it" brings back the wall, its layer and the page\'s own scroll lock', Boolean(wallBack), JSON.stringify(await wallState()));
  check('… and remembers the site', (await shownSites()).includes('news.example'), JSON.stringify(await shownSites()));
  const shownFact = await factWith(wallPopup.popup, 'hideBanners');
  check('… and the popup offers "Hide them again"', /shown here/.test(shownFact ?? ''), shownFact ?? 'no "Hide them again"');
  await wallPopup.close();
  t = Date.now();
  await navigate(WALL, 3500);
  const onReturn = await wallState();
  check('on that site the wall now stays, and is still not answered', onReturn.wall && consentLog('accept-wall', t).length === 0, JSON.stringify(onReturn));
  const againPopup = await shieldPopup(WALL);
  await factWith(againPopup.popup, 'hideBanners');
  await againPopup.popup.evaluate(`document.getElementById('hideBanners').click()`);
  const wallGone = await waitUntil(() => wallState().then((w) => (!w.wall ? w : null)), { timeoutMs: 15000, label: 'hidden again' }).catch(() => null);
  check('"Hide them again" hides it now and forgets the choice', Boolean(wallGone) && !(await shownSites()).includes('news.example'), JSON.stringify(await shownSites()));
  await againPopup.close();
  check('nothing was ever clicked on the wall', consentLog('accept-wall', 0).length === 0);
  await call('updateSettings', { patch: { shield: { hideBanners: false } } });
  t = Date.now();
  await navigate(WALL, 3500);
  check('with hiding turned off, the wall stays', (await wallState()).wall && consentLog('accept-wall', t).length === 0);
  await call('updateSettings', { patch: { shield: { hideBanners: true } } });
  const shieldReport = await call('shield:report', { tabId: userTab });
  check('rejections are counted once per banner, per CMP', shieldReport.stats.consentRejected === 9, JSON.stringify(shieldReport.stats));

  section('Guard: "Reject cookies on this page"');
  await call('updateSettings', { patch: { shield: { consent: false } } });
  t = Date.now();
  await navigate('http://news.example/consent/generic-tr', 2500);
  check('with automatic rejection off, a banner is left alone', consentLog('generic-tr', t).length === 0, consentLog('generic-tr', t).join(','));
  const manualTarget = await clickToolbar('http://news.example/consent/generic-tr');
  const manual = await attach(cdp, manualTarget.targetId);
  await waitUntil(() => manual.evaluate(`document.readyState === 'complete' && Boolean(document.getElementById('rejectNow'))`), { timeoutMs: 8000, label: 'popup loaded' });
  await manual.evaluate(`document.getElementById('tab-shield').click()`);
  await waitUntil(() => manual.evaluate(`!document.getElementById('shieldBody').hidden && document.getElementById('siteHost').textContent === 'news.example'`), { timeoutMs: 8000, label: 'shield view' });
  const factBefore = await manual.evaluate(`document.getElementById('facts').textContent`);
  check('the popup does not claim a banner was answered on this page', !/Cookie banner rejected/.test(factBefore), factBefore);
  await manual.evaluate(`document.getElementById('rejectNow').click()`);
  const said = await waitUntil(() => manual.evaluate(`(() => { const n = document.getElementById('rejectNote'); return n.hidden ? null : n.textContent; })()`), { timeoutMs: 20000, label: 'reject result' }).catch(() => null);
  check('"Reject cookies on this page" injects the engine and rejects', consentLog('generic-tr', t).includes('reject') && !consentLog('generic-tr', t).includes('accept'), consentLog('generic-tr', t).join(',') || 'nothing clicked');
  check('… and the popup says so', /rejected/i.test(said ?? ''), said ?? 'no answer');
  const factAfter = await waitUntil(() => manual.evaluate(`(() => { const f = document.getElementById('facts').textContent; return /Cookie banner rejected/.test(f) ? f : null; })()`), { timeoutMs: 5000, label: 'fact' }).catch(() => null);
  check('… and reports the banner as rejected on this page', Boolean(factAfter), factAfter ?? 'fact not updated');
  await manual.evaluate(`document.getElementById('rejectNote').hidden = true`);
  await manual.evaluate(`document.getElementById('rejectNow').click()`);
  const again = await waitUntil(() => manual.evaluate(`(() => { const n = document.getElementById('rejectNote'); return n.hidden ? null : n.textContent; })()`), { timeoutMs: 20000, label: 'second result' }).catch(() => null);
  check('… and asked again, says it was already rejected (and clicks nothing more)', /already rejected/i.test(again ?? '') && consentLog('generic-tr', t).length === 1, `${again ?? 'no answer'} / ${consentLog('generic-tr', t).join(',')}`);
  await cdp.send('Target.closeTarget', { targetId: manualTarget.targetId });
  await call('updateSettings', { patch: { shield: { consent: true } } });

  section('Guard: per-site allowlist');
  await call('shield:toggleSite', { host: 'news.example' });
  t = Date.now();
  await navigate('http://news.example/trackers', 1500);
  const allowedEvents = await events((e) => e.tabId === userTab && e.t >= t);
  check('allowlisted site: nothing blocked', !allowedEvents.some((e) => e.error === 'net::ERR_BLOCKED_BY_CLIENT'));
  check('allowlisted site: no surrogate', !allowedEvents.some((e) => /\/shims\/ga\.js$/.test(e.redirectUrl ?? '')));
  check('allowlisted site: GPC still sent', server.hits((h) => h.t >= t && h.path === '/trackers')[0]?.gpc === '1');
  t = Date.now();
  await navigate('http://news.example/consent/onetrust', 3000);
  check('allowlisted site: cookie banner left alone', consentLog('onetrust', t).length === 0);
  const back = await call('shield:toggleSite', { host: 'news.example' });
  check('site removed from the allowlist again', back.allowlisted === false, JSON.stringify(back));

  section('Guard: "Wipe tracking cookies"');
  // What earlier "Accept all" clicks leave behind, next to cookies that must
  // survive. Set through CDP, as sites would: the extension cannot read
  // cookies until the user allows it in the click.
  const inADay = Math.floor(Date.now() / 1000) + 86400;
  const jar = [
    { name: '_ga', value: 'GA1.1.123.456', domain: '.news.example', go: 'a Google Analytics ID' },
    { name: 'OptanonConsent', value: 'groups=C0001:1,C0002:1,C0004:1', domain: '.news.example', go: 'a saved "Accept all"' },
    { name: 'IDE', value: 'AHWqTUk', domain: '.doubleclick.net', secure: true, sameSite: 'None', go: 'an ad-tech cookie' },
    { name: 'test_cookie', value: 'CheckForPermission', domain: '.doubleclick.net', secure: true, sameSite: 'None', partitionKey: { topLevelSite: 'https://news.example', hasCrossSiteAncestor: true }, go: 'a partitioned ad-tech cookie' },
    { name: 'SOCS', value: 'CAISHAgBEhJnd3M', domain: '.google.com', secure: true, go: 'Google’s saved consent' },
    { name: 'fr', value: '0abc.1', domain: '.facebook.com', secure: true, sameSite: 'None', go: 'Meta’s ad ID' },
    { name: 'session', value: 'u42', url: 'http://news.example/', keep: 'a site sign-in' },
    { name: 'SID', value: 'g.a000', domain: '.google.com', secure: true, keep: 'the Google sign-in' },
    { name: 'c_user', value: '1000', domain: '.facebook.com', secure: true, keep: 'the Facebook sign-in' },
    { name: 'id', value: 'OPT_OUT', domain: '.doubleclick.net', secure: true, sameSite: 'None', keep: 'the DoubleClick opt-out' },
    { name: 'dash_pref', value: 'dark', domain: '.hotjar.com', secure: true, keep: 'a tracking company whose site the user uses' },
  ];
  await cdp.send('Storage.setCookies', { cookies: jar.map(({ go, keep, ...c }) => ({ path: '/', expires: inADay, ...c })) });
  await inSw(`chrome.history.addUrl({ url: 'https://insights.hotjar.com/sites' })`); // the user's own Hotjar dashboard
  const cookieJar = async () => (await cdp.send('Storage.getCookies')).cookies;
  const domainOf = (c) => (c.domain ?? new URL(c.url).hostname).replace(/^\./, '');
  const inJar = (cookies, c) => cookies.some((x) => x.name === c.name && x.domain.replace(/^\./, '') === domainOf(c) && Boolean(x.partitionKey) === Boolean(c.partitionKey));
  const beforeWipe = await cookieJar();
  const missing = jar.filter((c) => !inJar(beforeWipe, c));
  check('the test cookies are in the browser (one partitioned)', missing.length === 0, missing.map((c) => c.name).join(', '));
  // The same clicks left records in the site's own storage too: the saved
  // "Accept" (Usercentrics keeps it there) and an analytics ID, next to a
  // shopping cart and an opt-out that must stay.
  await navigate('http://news.example/?user=1', 200);
  await page.evaluate(`(() => {
    localStorage.clear();
    localStorage.setItem('uc_settings', 'accept');
    localStorage.setItem('ajs_anonymous_id', '"a1b2c3"');
    localStorage.setItem('cart', '[1,2]');
    localStorage.setItem('mp_optout', '1');
  })()`);
  t = Date.now();
  await navigate('http://news.example/consent/local-cmp', 1500);
  check(
    'a site that keeps "Accept" in its own storage shows no banner while the record is there',
    consentLog('local-cmp-load', t).join() === 'accept' && consentLog('local-cmp', t).length === 0,
    `found ${consentLog('local-cmp-load', t).join() || 'nothing'}; clicked ${consentLog('local-cmp', t).join() || 'nothing'}`,
  );
  const refusedWipe = await call('shield:wipeCookies').then(() => 'wiped', (e) => e.message);
  check('before cookie access is allowed, the wipe refuses and says why', /Allow cookie access/.test(refusedWipe), refusedWipe);
  await navigate('http://news.example/?user=1', 300);
  const wipeTarget = await clickToolbar('http://news.example/?user=1');
  const wipePopup = await attach(cdp, wipeTarget.targetId);
  await waitUntil(() => wipePopup.evaluate(`document.readyState === 'complete' && Boolean(document.getElementById('wipeCookies'))`), { timeoutMs: 8000, label: 'popup loaded' });
  await wipePopup.evaluate(`document.getElementById('tab-shield').click()`);
  await wipePopup.evaluate(`document.getElementById('wipeCookies').click()`, { userGesture: true });
  const armed = await wipePopup.evaluate(`document.getElementById('wipeCookies').textContent`);
  check('the first click only asks to confirm', armed === 'Click again to wipe' && inJar(await cookieJar(), jar[0]), armed);
  await wipePopup.evaluate(`document.getElementById('wipeCookies').click()`, { userGesture: true });
  const wipeSaid = await waitUntil(
    () => wipePopup.evaluate(`(() => {
      const n = document.getElementById('wipeNote').textContent, e = document.getElementById('actionNote');
      if (/^(Removed|No tracking|Cookie access)/.test(n)) return n;
      return !e.hidden && e.textContent ? 'error: ' + e.textContent : null;
    })()`),
    { timeoutMs: 20000, label: 'wipe result' },
  ).catch(() => null);
  const granted = await inSw(`chrome.permissions.contains({ permissions: ['cookies'] })`);
  check('the second click asks for cookie access (granted without a prompt: no warning)', granted === true, String(granted));
  check('… and the popup says what was removed', /^Removed \d+ tracking cookies? from \d+ sites?/.test(wipeSaid ?? ''), wipeSaid ?? 'no answer');
  const afterWipe = await cookieJar();
  const survived = jar.filter((c) => c.go && inJar(afterWipe, c));
  const lost = jar.filter((c) => c.keep && !inJar(afterWipe, c));
  check(`removed: ${jar.filter((c) => c.go).map((c) => c.go).join(', ')}`, survived.length === 0, survived.map((c) => `${c.name} still there`).join(', '));
  check(`kept: ${jar.filter((c) => c.keep).map((c) => c.keep).join(', ')}`, lost.length === 0, lost.map((c) => `${c.name} deleted`).join(', '));
  const lastWipe = await inSw(`chrome.storage.local.get('lastWipe').then((s) => s.lastWipe ?? null)`);
  check('the result is saved for Settings, naming the tracker site kept', lastWipe?.removed >= jar.filter((c) => c.go).length && lastWipe.keptTrackerSites?.includes('hotjar.com'), JSON.stringify(lastWipe));
  await cdp.send('Target.closeTarget', { targetId: wipeTarget.targetId }).catch(() => {});

  // Site storage: cleaned as each site is next opened, before its own scripts run.
  const cleanerScript = () => inSw(`chrome.scripting.getRegisteredContentScripts({ ids: ['tmn-storage-wipe'] }).then(([s]) => s ?? null)`);
  const cleaner = await cleanerScript();
  check(
    'the wipe registers the site-storage cleaner for every site, at document start',
    cleaner?.runAt === 'document_start' && cleaner.matches.includes('https://*/*') && !(cleaner.excludeMatches ?? []).length,
    JSON.stringify(cleaner),
  );
  const siteStorage = () => page.evaluate(`JSON.stringify(Object.fromEntries(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)])))`).then(JSON.parse);
  t = Date.now();
  await navigate('http://news.example/consent/local-cmp', 300);
  const reasked = await waitUntil(() => (consentLog('local-cmp', t).length ? consentLog('local-cmp', t) : null), { timeoutMs: 8000, label: 'local-cmp banner' }).catch(() => []);
  check('next visit: the stored "Accept" is gone before the site reads it, so the site asks again', consentLog('local-cmp-load', t).join() === 'none', `found ${consentLog('local-cmp-load', t).join() || 'nothing'}`);
  check('… and Guard refuses', reasked.includes('reject') && !reasked.includes('accept'), reasked.join(',') || 'nothing clicked');
  const storedNow = await siteStorage();
  check(
    '… the analytics ID went too; the cart and the opt-out stayed',
    !('ajs_anonymous_id' in storedNow) && storedNow.cart === '[1,2]' && storedNow.mp_optout === '1',
    JSON.stringify(storedNow),
  );
  const leftOut = await waitUntil(() => cleanerScript().then((s) => ((s?.excludeMatches ?? []).includes('*://news.example/*') ? s.excludeMatches : null)), { timeoutMs: 5000, label: 'site left out' }).catch(() => null);
  check('the cleaned site is then left out, so the answer it saves now is never touched', Boolean(leftOut), JSON.stringify(leftOut));
  t = Date.now();
  await navigate('http://news.example/consent/local-cmp', 1500);
  check(
    '… and the visit after, the site remembers the refusal: no banner',
    consentLog('local-cmp-load', t).join() === 'deny' && consentLog('local-cmp', t).length === 0,
    `found ${consentLog('local-cmp-load', t).join() || 'nothing'}; clicked ${consentLog('local-cmp', t).join() || 'nothing'}`,
  );
  const storageCount = await inSw(`chrome.storage.local.get('lastWipe').then((s) => s.lastWipe?.storage ?? null)`);
  check('the wipe’s record counts what site storage lost', storageCount?.tracking === 1 && storageCount.consent === 1 && storageCount.sites === 1, JSON.stringify(storageCount));
  const settingsTab = await inSw(`chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html'), active: false }).then((t) => t.id)`);
  const settingsTarget = await findTarget(cdp, (x) => x.type === 'page' && x.url === `${ORIGIN}options/options.html`);
  const settingsPage = await attach(cdp, settingsTarget.targetId);
  const wipeStatus = await waitUntil(() => settingsPage.evaluate(`document.getElementById('wipeStatus')?.textContent || null`), { timeoutMs: 8000, label: 'wipe status' }).catch(() => null);
  check('Settings reports both', /^Last wipe, .*: removed .*Since then, sites you opened lost 2 stored choices and IDs \(1 site\)\./.test(wipeStatus ?? ''), wipeStatus ?? 'empty');

  section('Guard: automatic wipe');
  const DAY = 86_400_000;
  const wipeAlarm = () => inSw(`chrome.alarms.get('tmn:wipe').then((a) => a?.scheduledTime ?? null)`);
  await settingsPage.evaluate(`(() => { const s = document.getElementById('autoWipe'); s.value = 'daily'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, { userGesture: true });
  const firstAt = await waitUntil(() => wipeAlarm(), { timeoutMs: 5000, label: 'wipe alarm' }).catch(() => null);
  check('"Every day" in Settings arms the wipe a day out, not at once', firstAt && Math.abs(firstAt - (Date.now() + DAY)) < 60_000, firstAt ? new Date(firstAt).toISOString() : 'no alarm');
  const nextSaid = await waitUntil(() => settingsPage.evaluate(`(() => { const s = document.getElementById('wipeStatus').textContent; return /Next automatic wipe/.test(s) ? s : null; })()`), { timeoutMs: 5000, label: 'next wipe' }).catch(() => null);
  check('… and says when', Boolean(nextSaid), nextSaid ?? 'no date shown');
  await cdp.send('Storage.setCookies', { cookies: [{ name: '_ga', value: 'GA1.1.777.888', domain: '.news.example', path: '/', expires: inADay }] });
  await page.evaluate(`localStorage.setItem('ajs_anonymous_id', '"d4e5f6"')`);
  await inSw(`chrome.alarms.create('tmn:wipe', { when: Date.now() + 100 })`); // the day has passed
  const autoRecord = await waitUntil(() => inSw(`chrome.storage.local.get('lastWipe').then((s) => (s.lastWipe?.auto ? s.lastWipe : null))`), { timeoutMs: 15000, label: 'automatic wipe' }).catch(() => null);
  check('when it falls due, the wipe runs on its own', autoRecord?.auto === true && autoRecord.removed >= 1, JSON.stringify(autoRecord));
  check('… removing the tracking cookie set since', !inJar(await cookieJar(), { name: '_ga', domain: '.news.example' }));
  const rearmed = await wipeAlarm();
  check('… and arms the next one a day later', rearmed && Math.abs(rearmed - (Date.now() + DAY)) < 60_000, rearmed ? new Date(rearmed).toISOString() : 'no alarm');
  const freshCleaner = await cleanerScript();
  check('… with a fresh site-storage window (no site left out yet)', freshCleaner && !(freshCleaner.excludeMatches ?? []).length, JSON.stringify(freshCleaner?.excludeMatches));
  await navigate('http://news.example/?user=1', 600);
  const storedAfterAuto = await siteStorage();
  check('… so the new analytics ID goes on the next visit', !('ajs_anonymous_id' in storedAfterAuto) && storedAfterAuto.cart === '[1,2]', JSON.stringify(storedAfterAuto));
  await settingsPage.evaluate(`(() => { const s = document.getElementById('autoWipe'); s.value = 'off'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`, { userGesture: true });
  const cleared = await waitUntil(() => wipeAlarm().then((a) => (a === null ? 'cleared' : null)), { timeoutMs: 5000, label: 'alarm cleared' }).catch(() => null);
  check('"Never" clears it', cleared === 'cleared');

  section('Guard: your lists');
  const jsRan = () => page.evaluate(`JSON.stringify(window.__js ?? [])`).then(JSON.parse);
  const pixelHits = (since) => server.hits((h) => h.t >= since && h.host === 'cdn.cookies.test' && h.path === '/px.gif');
  const tidCookie = async () => (await cookieJar()).find((c) => c.name === 'tid' && c.domain.replace(/^\./, '') === 'cdn.cookies.test')?.value ?? null;
  t = Date.now();
  await navigate('http://news.example/lists', 800);
  const ranBefore = await jsRan();
  check('without lists, the page loads all its scripts', ['blocked.example/b.js', 'keep.blocked.example/k.js', 'news.example/own.js'].every((x) => ranBefore.includes(x)), ranBefore.join(', '));
  // Is there a third-party cookie to strip? The pixel sets one; the next load sends it.
  let cookieBaseline = false;
  if (server.tlsPort) {
    await navigate('http://news.example/lists', 800);
    cookieBaseline = Boolean(pixelHits(t).at(-1)?.cookie?.includes('tid=')) && (await tidCookie()) !== null;
    if (!cookieBaseline) console.log('    note: this Chrome keeps no third-party cookies by itself, so stripping them cannot be seen here');
  } else console.log('    note: no openssl, so the HTTPS cookie checks are skipped');

  // Your lists exactly as pasted (each host followed by a ✖ line), plus the mock hosts.
  // The lists are kept out of the repository: set LISTS_DIR, or put them in lists/.
  // Without them, the mock hosts alone are pasted and every check below still runs.
  const LISTS_DIR = process.env.LISTS_DIR || path.join(ROOT, 'lists');
  const listFile = (name) => {
    const file = path.join(LISTS_DIR, name);
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : [];
  };
  const pasted = (hosts) => hosts.map((h) => `${h}\n\n✖`).join('\n');
  const yourBlock = listFile('block.txt');
  const yourCookies = listFile('cookies.txt');
  if (!yourBlock.length && !yourCookies.length) console.log('    note: no lists found (they are not in the repository), so only the test hosts are pasted');
  await settingsPage.evaluate(`(() => {
    document.getElementById('listBlock').value = ${JSON.stringify(pasted([...yourBlock, 'blocked.example']))};
    document.getElementById('listCookies').value = ${JSON.stringify(pasted([...yourCookies, 'keep.blocked.example', 'cookies.test']))};
    document.getElementById('saveLists').click();
  })()`);
  const listsSaid = await waitUntil(
    () => settingsPage.evaluate(`(() => { const s = document.getElementById('listsStatus').textContent; return /blocked on other sites|accept|could not/i.test(s) ? s : null; })()`),
    { timeoutMs: 30000, label: 'lists saved' },
  ).catch(() => null);
  const counts = (listsSaid ?? '').match(/^([\d,.]+) domains? blocked on other sites; ([\d,.]+) hosts? loads? there without cookies\. ([\d,.]+) cookie-list hosts? sits? inside/);
  const num = (x) => Number(String(x).replace(/\D/g, ''));
  check(
    `${yourBlock.length || yourCookies.length ? `your lists, pasted as you sent them (${yourBlock.length} and ${yourCookies.length} entries` : 'lists pasted with only the test hosts (and'} with their ✖ marks), are cleaned and accepted by Chrome`,
    counts && num(counts[1]) === yourBlock.length + 1 && num(counts[2]) === yourCookies.length + 2 && num(counts[3]) >= 1,
    listsSaid ?? 'no answer',
  );
  const fields = await settingsPage.evaluate(`({ block: document.getElementById('listBlock').value, cookies: document.getElementById('listCookies').value })`);
  check('… shown back one host per line, without the marks', !/✖/.test(fields.block + fields.cookies) && fields.block.split('\n').length === yourBlock.length + 1, `${fields.block.split('\n').length} lines`);
  const listRules = await inSw(`chrome.declarativeNetRequest.getDynamicRules().then((rules) => rules.filter((r) => r.id >= 100000).map((r) => ({ id: r.id, type: r.action.type, domains: r.condition.requestDomains.length })))`);
  check(
    '… as blocking and cookie-stripping rules in the browser, every entry in one',
    listRules.filter((r) => r.type === 'block').reduce((n, r) => n + r.domains, 0) === yourBlock.length + 1 && listRules.filter((r) => r.type === 'modifyHeaders').reduce((n, r) => n + r.domains, 0) === yourCookies.length + 2,
    `${listRules.length} rules`,
  );

  const tidBefore = await tidCookie();
  t = Date.now();
  await navigate('http://news.example/lists', 800);
  const ranAfter = await jsRan();
  check('a domain on your block list is blocked on other sites', !ranAfter.includes('blocked.example/b.js') && server.hits((h) => h.t >= t && h.host === 'blocked.example').length === 0, ranAfter.join(', '));
  check('a host of that domain on your cookie list still loads', ranAfter.includes('keep.blocked.example/k.js'));
  check('the site’s own script is untouched', ranAfter.includes('news.example/own.js'));
  if (cookieBaseline) {
    const hit = pixelHits(t).at(-1);
    check('a host on your cookie list gets no cookies from other sites', Boolean(hit) && hit.cookie === null, hit ? hit.cookie ?? 'none sent' : 'not requested');
    const tidAfter = await tidCookie();
    check('… and cannot set any', tidAfter === tidBefore, `${tidBefore} → ${tidAfter}`);
  }
  t = Date.now();
  await navigate('http://blocked.example/', 400);
  check('opening a blocked domain yourself still works', server.hits((h) => h.t >= t && h.host === 'blocked.example' && h.path === '/').length === 1 && (await page.evaluate('document.title')) === 'blocked.example');

  await navigate('http://news.example/lists', 800);
  const listsPopupTarget = await clickToolbar('http://news.example/lists');
  const listsPopup = await attach(cdp, listsPopupTarget.targetId);
  await waitUntil(() => listsPopup.evaluate(`document.readyState === 'complete' && Boolean(document.getElementById('tab-shield'))`), { timeoutMs: 8000, label: 'popup loaded' });
  await listsPopup.evaluate(`document.getElementById('tab-shield').click()`);
  const listsView = await waitUntil(
    () => listsPopup.evaluate(`(() => {
      const rows = [...document.querySelectorAll('#categoryRows tr')].map((r) => r.textContent);
      return rows.some((r) => r.startsWith('Your lists')) ? { rows, facts: document.getElementById('facts').textContent } : null;
    })()`),
    { timeoutMs: 8000, label: 'lists row' },
  ).catch(() => null);
  check('the popup counts the request your block list stopped on this page', Boolean(listsView?.rows.includes('Your lists1')), JSON.stringify(listsView?.rows));
  check('… and the requests sent without cookies', /\d+ requests? sent without cookies/.test(listsView?.facts ?? ''), listsView?.facts ?? 'no facts');
  await cdp.send('Target.closeTarget', { targetId: listsPopupTarget.targetId }).catch(() => {});

  const setListsSwitch = (on) =>
    settingsPage.evaluate(`(() => { const c = document.querySelector('[data-setting="shield.lists"]'); c.checked = ${on}; c.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const listRuleCount = () => inSw(`chrome.declarativeNetRequest.getDynamicRules().then((rules) => rules.filter((r) => r.id >= 100000).length)`);
  await setListsSwitch(false);
  const offCount = await waitUntil(() => listRuleCount().then((n) => (n === 0 ? 'none' : null)), { timeoutMs: 8000, label: 'rules removed' }).catch(() => null);
  t = Date.now();
  await navigate('http://news.example/lists', 800);
  check('"Use your lists" off: the rules go, and the page loads everything again', offCount === 'none' && (await jsRan()).includes('blocked.example/b.js'));
  await setListsSwitch(true);
  const onCount = await waitUntil(() => listRuleCount().then((n) => (n > 0 ? n : null)), { timeoutMs: 8000, label: 'rules back' }).catch(() => null);
  check('… and back on, they return', onCount === listRules.length, `${onCount} rules`);
  await settingsPage.evaluate(`(() => { document.getElementById('listBlock').value = ''; document.getElementById('listCookies').value = ''; document.getElementById('saveLists').click(); })()`);
  const emptied = await waitUntil(() => settingsPage.evaluate(`/^No lists yet/.test(document.getElementById('listsStatus').textContent) || null`), { timeoutMs: 8000, label: 'lists cleared' }).catch(() => null);
  check('emptying both lists removes every rule', emptied === true && (await listRuleCount()) === 0);
  await inSw(`chrome.tabs.remove(${settingsTab})`);

  section('Guard: click-tracking redirects');
  const LINKS = 'http://news.example/links';
  const redirectorHits = (since) => server.hits((h) => h.t >= since && h.path !== '/favicon.ico' && (REDIRECTOR_HOSTS.includes(h.host) || h.host === 'www.google.com'));
  // Click a link on the links page the way a user does, and see where the tab ends up.
  const follow = async (id, until) => {
    await navigate(LINKS, 300);
    const since = Date.now();
    await page.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`, { userGesture: true });
    const landed = await waitUntil(() => page.evaluate('location.href').catch(() => '').then((u) => (until(u) ? u : null)), { timeoutMs: 10000, label: `link ${id}` }).catch(() => null);
    return { landed, since };
  };
  let hop = await follow('fb', (u) => u.startsWith('http://dest.example/'));
  check('a Facebook link opens its destination directly', hop.landed === 'http://dest.example/fb?x=1', hop.landed ?? 'did not land');
  check('… without asking Facebook', redirectorHits(hop.since).length === 0, redirectorHits(hop.since).map((h) => h.host + h.path).join(', '));
  check('… and with no referrer from the page the link was on', server.hits((h) => h.t >= hop.since && h.host === 'dest.example' && h.path === '/fb')[0]?.referer === null);
  await page.evaluate('history.back()');
  const backTo = await waitUntil(() => page.evaluate('location.href').catch(() => '').then((u) => (u === LINKS ? u : null)), { timeoutMs: 8000, label: 'back' }).catch(() => null);
  check('… and Back returns to the page the link was on', backTo === LINKS, await page.evaluate('location.href'));
  hop = await follow('rd', (u) => u.startsWith('http://dest.example/'));
  check('a Reddit outbound link, likewise', hop.landed === 'http://dest.example/rd' && redirectorHits(hop.since).length === 0, hop.landed ?? 'did not land');
  hop = await follow('nested', (u) => u.startsWith('http://dest.example/'));
  check('a Google link to a Facebook link goes straight to the end', hop.landed === 'http://dest.example/nested' && redirectorHits(hop.since).length === 0, `${hop.landed} / ${redirectorHits(hop.since).map((h) => h.host).join(',')}`);
  hop = await follow('bare', (u) => u.includes('/pages/unwrap.html'));
  // The address changes before the page's module runs: wait for it to show the stop page.
  const stopped = hop.landed && (await waitUntil(() => page.evaluate(`document.getElementById('stopped')?.hidden === false ? document.querySelector('h1').textContent : null`).catch(() => null), { timeoutMs: 5000, label: 'stop page' }).catch(() => null));
  check('a link that does not say where it leads stops on a page that explains', Boolean(stopped) && redirectorHits(hop.since).length === 0, stopped ?? hop.landed ?? 'did not stop');
  await page.evaluate(`document.getElementById('continue').click()`, { userGesture: true });
  const through = await waitUntil(() => page.evaluate('location.href').catch(() => '').then((u) => (u.startsWith('http://l.facebook.com/') ? u : null)), { timeoutMs: 8000, label: 'continue' }).catch(() => null);
  check('… and "Continue through the redirect" goes through it', Boolean(through) && redirectorHits(hop.since).length === 1, through ?? 'did not continue');
  const unwrapStats = (await call('shield:report', { tabId: userTab })).stats;
  check('skipped redirects are counted', unwrapStats.unwrapped === 3, JSON.stringify(unwrapStats));
  await call('shield:toggleSite', { host: 'news.example' });
  hop = await follow('fb', (u) => u.startsWith('http://dest.example/'));
  check('on a site where protection is off, the link goes through the redirect', hop.landed === 'http://dest.example/fb?x=1' && redirectorHits(hop.since).length === 1, `${redirectorHits(hop.since).length} redirector hit(s)`);
  await call('shield:toggleSite', { host: 'news.example' });
  await call('updateSettings', { patch: { shield: { unwrapLinks: false } } });
  hop = await follow('fb', (u) => u.startsWith('http://dest.example/'));
  check('with the switch off, links go through the redirect', hop.landed === 'http://dest.example/fb?x=1' && redirectorHits(hop.since).length === 1);
  await call('updateSettings', { patch: { shield: { unwrapLinks: true } } });
  hop = await follow('fb', (u) => u.startsWith('http://dest.example/'));
  check('… and back on, they skip it again', hop.landed === 'http://dest.example/fb?x=1' && redirectorHits(hop.since).length === 0);

  /* ================= Google ================= */
  await googleChecks({ cdp, server, ctl, call, inSw, check, section, waitUntil });
  await inSw(`chrome.tabs.update(${userTab}, { active: true }).then(() => true)`);

  /* ================= Decoys ================= */
  section('Decoys: a full session');
  for (const url of RESULTS) await navigate(url, 150); // the user's own earlier visits
  await waitUntil(
    async () => (await inSw(`Promise.all(${JSON.stringify(RESULTS)}.map((url) => chrome.history.getVisits({ url }))).then((v) => v.every((x) => x.length > 0))`)),
    { label: 'user visits in history' },
  );
  await navigate('http://news.example/?user=1', 200);
  await sleep(1200);
  const T0 = Date.now();
  const started = await call('runNow');
  check('manual session starts', started.started === true, started.why ?? '');
  let decoyTab = null;
  const phases = new Set();
  let groupInfo = null;
  let sessionRuleOk = false;
  let activeWhileRunning = new Set();
  await waitUntil(
    async () => {
      const status = await call('getStatus');
      if (status.session) {
        phases.add(status.session.phase);
        if (decoyTab === null) {
          decoyTab = await inSw(`chrome.storage.local.get('session').then((s) => s.session?.tabId ?? null)`);
        }
        if (decoyTab !== null && !groupInfo) {
          groupInfo = await inSw(`chrome.tabs.get(${decoyTab}).then(async (tab) => ({ active: tab.active, muted: tab.mutedInfo?.muted, group: tab.groupId === -1 ? null : await chrome.tabGroups.get(tab.groupId) }))`);
        }
        if (decoyTab !== null && !sessionRuleOk) {
          sessionRuleOk = await inSw(`chrome.declarativeNetRequest.getSessionRules().then((rules) => rules.some((r) => r.action.type === 'allow' && r.condition.tabIds?.includes(${decoyTab})))`);
        }
        const active = await inSw(`chrome.tabs.query({ active: true }).then((tabs) => tabs.map((t) => t.id))`);
        active.forEach((id) => activeWhileRunning.add(id));
        return false;
      }
      return status.lastSession && status.lastSession.at >= T0 - 1000 ? status : false;
    },
    { timeoutMs: 240000, intervalMs: 300, label: 'session end' },
  );
  const lastEntry = async () => (await call('getLog')).log[0];
  const entry = await lastEntry();
  const done = entry.queries.filter((q) => q.done);
  console.log(`    persona: ${entry.icon} ${entry.personaName}; outcome ${entry.outcome}${entry.why ? ` (${entry.why})` : ''}; phases: ${[...phases].join(' > ')}`);
  for (const q of entry.queries) console.log(`      ${q.done ? '✓' : '·'} [${q.stage}] ${q.text}${q.clicked ? '  → clicked' : ''}${q.typo ? '  (typo)' : ''}`);
  check('session completed', entry.outcome === 'completed', `${entry.outcome} ${entry.why ?? ''}`);
  check('3-5 queries', entry.queries.length >= 3 && entry.queries.length <= 5, String(entry.queries.length));
  check(
    'decoy tab in an open grey “decoy” tab group, muted, never active',
    groupInfo?.group?.collapsed === false && groupInfo.group.title === 'decoy' && groupInfo.muted === true && groupInfo.active === false && !activeWhileRunning.has(decoyTab),
    JSON.stringify(groupInfo),
  );
  const freezes = await events((e) => e.kind === 'frozen' && e.tabId === decoyTab && e.t >= T0 && e.frozen === true);
  check('Chrome never froze the decoy tab during the session', freezes.length === 0, `${freezes.length} freeze(s)`);
  check('the user’s tab stayed active', activeWhileRunning.size === 1 && activeWhileRunning.has(userTab), [...activeWhileRunning].join(','));
  check('decoy tab exempted from blocking while it runs', sessionRuleOk);

  const serpHits = server.hits((h) => h.t >= T0 && h.host === 'search.example' && h.path === '/search');
  const qOf = (h) => new URLSearchParams(h.search).get('q');
  // Going back to a results page may fetch it again (it is sent no-store),
  // so a query's own search is its first request.
  const firstHits = done.map((q) => serpHits.find((h) => qOf(h) === q.text));
  const backs = await events((e) => e.kind === 'back' && e.tabId === decoyTab && e.t >= T0);
  check('queries reached the engine as planned', firstHits.every(Boolean));
  check(
    'one search per query, plus a reload for each return to the results',
    serpHits.length >= done.length && serpHits.length <= done.length + backs.length,
    `${serpHits.length} SERP requests for ${done.length} queries and ${backs.length} return(s)`,
  );
  if (phases.has('returning')) check('after a click-through, the session goes back to the results page', backs.length >= 1, `${backs.length} back navigation(s)`);
  check('first query arrives like an address-bar search (no referrer)', firstHits[0] && firstHits[0].referer === null);
  const typed = firstHits.slice(1).filter((h) => h?.referer?.startsWith('http://search.example/search'));
  if (firstHits.length >= 4) check('reformulations are typed into the engine’s own search box', typed.length >= 1, `${typed.length}/${firstHits.length - 1}`);
  else console.log(`    (typed reformulations: ${typed.length}/${firstHits.length - 1})`);
  check('Sec-GPC on decoy searches too', serpHits.every((h) => h.gpc === '1'));
  // Article pages are only ever navigated to. (Sec-Fetch-Dest would say so, but
  // browsers send Sec-Fetch-* only to secure origins, and these are http:.)
  const clickHits = server.hits((h) => h.t >= T0 && /^\/page\/\d+$/.test(h.path));
  check('click-throughs happened as real link clicks from the results page', clickHits.length === entry.clicks && entry.clicks >= 1 && clickHits.every((h) => h.referer === 'http://search.example/'), `${clickHits.length} visits, ${entry.clicks} clicks, referers ${[...new Set(clickHits.map((h) => h.referer))].join(',')}`);
  check('no ad, PDF, related-search or next-page link was followed', server.hits((h) => h.host === 'ads.example' || h.host === 'docs.example').length === 0 && !serpHits.some((h) => /near me$/.test(qOf(h)) || h.search.includes('start=')));

  const decoyEvents = await events((e) => e.tabId === decoyTab && e.t >= T0);
  check('trackers are not blocked in the decoy tab (they see the decoy browsing)', decoyEvents.length > 0 && !decoyEvents.some((e) => e.error === 'net::ERR_BLOCKED_BY_CLIENT') && !decoyEvents.some((e) => /\/shims\/ga\.js$/.test(e.redirectUrl ?? '')), `${decoyEvents.filter((e) => TRACKER_HOSTS.some((h) => e.url.includes(h))).length} tracker requests observed`);

  const history = await inSw(`(async () => {
    const items = await chrome.history.search({ text: '', startTime: ${T0 - 1000}, maxResults: 1000 });
    const results = await Promise.all(${JSON.stringify(RESULTS)}.map(async (url) => ({ url, visits: (await chrome.history.getVisits({ url })).map((v) => v.visitTime) })));
    return { recent: items.map((i) => i.url), results };
  })()`);
  check('decoy searches removed from history', !history.recent.some((u) => u.includes('search.example')), history.recent.join(' '));
  check('no decoy visit left in history', history.recent.length === 0 || history.recent.every((u) => u.startsWith('http://news.example/')), history.recent.join(' '));
  check('the user’s own earlier visits to the same pages survive', history.results.every((r) => r.visits.length >= 1 && r.visits.every((v) => v < T0)), JSON.stringify(history.results.map((r) => r.visits.length)));
  const status1 = await call('getStatus');
  check('metrics: session, queries and clicks counted', status1.metrics.totalSessions === 1 && status1.metrics.queries === done.length && status1.metrics.clicks === entry.clicks, JSON.stringify({ sessions: status1.metrics.sessions, queries: status1.metrics.queries, clicks: status1.metrics.clicks }));
  check('metrics: scrubbed visits counted', status1.metrics.history.visitsDeleted >= done.length, JSON.stringify(status1.metrics.history));
  check('metrics: topic entropy reported', status1.entropy.sample === done.length && status1.entropy.maxBits > 3 && status1.entropy.bits >= 0, JSON.stringify(status1.entropy));
  const parked = await inSw(`chrome.tabs.get(${decoyTab}).then((tab) => tab.url)`);
  check('decoy tab parked on the idle page between sessions', parked.startsWith(`${ORIGIN}pages/idle.html`), parked);

  const inProgress = (phases = ['results', 'clicking', 'reading', 'thinking', 'typing']) =>
    waitUntil(async () => {
      const s = (await call('getStatus')).session;
      return s && phases.includes(s.phase) ? s : null;
    }, { timeoutMs: 60000, intervalMs: 100, label: `session in ${phases.join('/')}` });
  // The CDP page session of the decoy tab's current document (it navigates on its own).
  async function decoyPage(tabId) {
    const url = await inSw(`chrome.tabs.get(${tabId}).then((tab) => tab.url)`);
    const target = await findTarget(cdp, (x) => x.type === 'page' && x.url === url, 3000);
    return attach(cdp, target.targetId);
  }

  section('Decoys: watching, then taking over');
  await sleep(1500);
  let T1 = 0;
  let tabInSession = null;
  let stepOpened = 0;
  let watching = null;
  // A short session can finish on its own while the test watches: then it tries another.
  for (let attempt = 1; attempt <= 3; attempt++) {
    T1 = Date.now();
    const begun = (await call('runNow')).started === true;
    if (attempt === 1) check('second session starts', begun);
    await inProgress();
    tabInSession = await inSw(`chrome.storage.local.get('session').then((s) => s.session?.tabId ?? null)`);
    await inSw(`chrome.tabs.update(${tabInSession}, { active: true }).then(() => true)`);
    stepOpened = (await call('getStatus')).session?.step ?? 0;
    await sleep(5000);
    watching = (await call('getStatus')).session;
    if (watching) break;
    const ended = await lastEntry();
    if (!(ended.at >= T1 - 1000 && ended.outcome === 'completed')) break; // stopped for another reason: that is the failure
    console.log(`    (session ${attempt} finished on its own while watched; trying another)`);
    // Lapwing never starts a session in a decoy tab that is in front of you: look away first.
    await inSw(`chrome.tabs.update(${userTab}, { active: true }).then(() => true)`);
  }
  check('opening the decoy tab to watch does not stop the session', Boolean(watching), watching ? `still on query ${watching.step + 1}, ${watching.phase}` : 'stopped');
  // A real (trusted) wheel turn in the page is the user: retry across page loads,
  // since the agent re-attaches to each new document on its first command.
  for (let i = 0; i < 12 && (await call('getStatus')).session; i++) {
    const s = await decoyPage(tabInSession).catch(() => null);
    await s?.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 320, y: 320, deltaX: 0, deltaY: 160 }).catch(() => {});
    await sleep(700);
  }
  await waitUntil(async () => !(await call('getStatus')).session, { timeoutMs: 30000, label: 'takeover stop' });
  const entry2 = await lastEntry();
  check('a real scroll in the decoy tab stops the session and hands the tab over', entry2.at >= T1 - 1000 && entry2.why === 'user-takeover', `${entry2.outcome} ${entry2.why}, opened on query ${stepOpened + 1}`);
  const released = await inSw(`chrome.tabs.get(${tabInSession}).then((tab) => ({ group: tab.groupId, muted: tab.mutedInfo?.muted }))`);
  check('the tab is handed over: out of the group, unmuted', released.group === -1 && released.muted === false, JSON.stringify(released));
  // The decoy tab's exemption is the session rule naming a tab; the others (skipping redirects) apply everywhere.
  const rulesAfter = (await inSw('chrome.declarativeNetRequest.getSessionRules()')).filter((r) => r.condition.tabIds);
  check('the handed-over tab is protected by Guard again', rulesAfter.length === 0, JSON.stringify(rulesAfter));
  const history2 = await inSw(`chrome.history.search({ text: 'search.example', startTime: ${T1 - 1000}, maxResults: 100 }).then((i) => i.map((x) => x.url))`);
  check('the interrupted session was scrubbed too', history2.length === 0, history2.join(' '));

  section('Decoys: your own navigation in the decoy tab');
  await inSw(`chrome.tabs.update(${userTab}, { active: true }).then(() => true)`);
  await sleep(1000);
  const T5 = Date.now();
  check('third session starts', (await call('runNow')).started === true);
  await inProgress(['results', 'thinking', 'reading']);
  const tab5 = await inSw(`chrome.storage.local.get('session').then((s) => s.session?.tabId ?? null)`);
  await inSw(`chrome.tabs.update(${tab5}, { active: true }).then(() => true)`);
  const ownUrl = `http://news.example/own-reading?t=${T5}`;
  const page5 = await decoyPage(tab5);
  // As if typed into the address bar (Chrome marks those "from_address_bar").
  await page5.send('Page.navigate', { url: ownUrl, transitionType: 'address_bar' });
  await waitUntil(async () => !(await call('getStatus')).session, { timeoutMs: 30000, label: 'stop after own navigation' });
  const entry5 = await lastEntry();
  check('typing an address into the decoy tab stops the session: the tab is yours', entry5.at >= T5 - 1000 && entry5.why === 'user-takeover', `${entry5.outcome} ${entry5.why}`);
  const own = await inSw(`Promise.all([chrome.tabs.get(${tab5}), chrome.history.getVisits({ url: ${JSON.stringify(ownUrl)} })]).then(([tab, visits]) => ({ url: tab.url, group: tab.groupId, visits: visits.length }))`);
  check('… your page stays in front of you, and your visit stays in history', own.url === ownUrl && own.group === -1 && own.visits >= 1, JSON.stringify(own));
  const pending = await inSw(`chrome.storage.local.get('pendingScrub').then((s) => (s.pendingScrub ?? []).map((e) => e.url))`);
  check('… and the session never queued it for scrubbing', pending.length > 0 && !pending.some((u) => u.startsWith('http://news.example/own-reading')), `${pending.length} decoy URLs queued`);
  await inSw(`chrome.tabs.update(${userTab}, { active: true }).then(() => true)`);

  section('Decoys: a collapsed decoy group');
  // Chrome freezes tabs in collapsed groups about two seconds after the fact.
  // A slower clock makes sure the session still has commands to send by then
  // (it also scales the one-minute wait for the group to be opened, to 18 s).
  await call('updateSettings', { patch: { debug: { timeScale: 0.3 } } });
  await sleep(1000);
  const T2 = Date.now();
  check('fourth session starts', (await call('runNow')).started === true);
  await inProgress();
  const decoyRec = await inSw(`chrome.storage.local.get('decoyTab').then((s) => s.decoyTab ?? null)`);
  const collapse = (collapsed) => inSw(`chrome.tabGroups.update(${decoyRec.groupId}, { collapsed: ${collapsed} }).then(() => true)`);
  await collapse(true);
  const frozenAt = await waitUntil(async () => ((await call('getStatus')).session?.phase === 'frozen' ? Date.now() : null), { timeoutMs: 45000, intervalMs: 200, label: 'frozen phase' }).catch(() => null);
  check('collapsing the group pauses the session while the browser has the tab frozen', Boolean(frozenAt) && Boolean((await call('getStatus')).session), frozenAt ? `paused ${Math.round((frozenAt - T2) / 1000)} s into the session` : 'never paused');
  await collapse(false);
  const resumedPhase = await waitUntil(async () => {
    const s = (await call('getStatus')).session;
    return s && s.phase !== 'frozen' ? s.phase : null;
  }, { timeoutMs: 15000, intervalMs: 150, label: 'resume' }).catch(() => null);
  check('expanding it again lets the session carry on', Boolean(resumedPhase), resumedPhase ?? 'did not resume');
  await collapse(true);
  const collapsedAt = Date.now();
  await waitUntil(async () => !(await call('getStatus')).session, { timeoutMs: 120000, label: 'stop after collapse' });
  const stopSecs = Math.round((Date.now() - collapsedAt) / 1000);
  const entry4 = await lastEntry();
  check(
    'left collapsed, the session gives up after the wait (scaled to 18 s here)',
    entry4.at >= T2 - 1000 && entry4.why === 'tab-frozen' && stopSecs >= 15 && stopSecs <= 75,
    `${entry4.outcome} ${entry4.why}, ${stopSecs} s after the collapse`,
  );
  await call('updateSettings', { patch: { debug: { timeScale: 0.05 } } });

  section('Decoys: CAPTCHA backoff');
  server.state.captcha = true;
  await sleep(500);
  check('fifth session starts', (await call('runNow')).started === true);
  const reopened = await inSw(`chrome.tabGroups.get(${decoyRec.groupId}).then((g) => g.collapsed, () => null)`);
  check('a new session reopens the collapsed decoy group', reopened === false, String(reopened));
  await waitUntil(async () => !(await call('getStatus')).session, { timeoutMs: 60000, label: 'captcha stop' });
  const entry3 = await lastEntry();
  check('a CAPTCHA ends the session', entry3.why === 'captcha', `${entry3.outcome} ${entry3.why}`);
  const status3 = await call('getStatus');
  const mock = status3.engines.find((e) => e.id === 'custom-mock');
  check('the engine backs off', mock?.backoffUntil > Date.now() + 20 * 60_000, JSON.stringify(mock));
  check('a warning explains the backoff', status3.warnings.some((w) => w.id.startsWith('backoff')), JSON.stringify(status3.warnings.map((w) => w.id)));
  const refused = await call('runNow');
  check('no session while backing off', refused.started === false && refused.why === 'engines-backoff', JSON.stringify(refused));
  // "Resume now" in the popup's warning lifts the pause by hand.
  await navigate('http://news.example/?user=1', 300);
  const resumeTarget = await clickToolbar('http://news.example/?user=1');
  const resumePopup = await attach(cdp, resumeTarget.targetId);
  const resumeButton = await waitUntil(
    () => resumePopup.evaluate(`(() => { const b = [...document.querySelectorAll('#warnings button')].find((x) => x.textContent === 'Resume now'); if (!b) return null; b.click(); return true; })()`),
    { timeoutMs: 8000, label: 'Resume now button' },
  ).catch(() => null);
  const lifted = await waitUntil(async () => {
    const st = await call('getStatus');
    return !st.engines.find((e) => e.id === 'custom-mock')?.backoffUntil && !st.warnings.some((w) => w.id.startsWith('backoff')) ? true : null;
  }, { timeoutMs: 8000, label: 'backoff lifted' }).catch(() => null);
  check('"Resume now" in the popup lifts the CAPTCHA pause', resumeButton && lifted, resumeButton ? (lifted ? '' : 'still paused') : 'no button');
  await cdp.send('Target.closeTarget', { targetId: resumeTarget.targetId }).catch(() => {});
  check('… so a session can start again', (await call('runNow')).started === true);
  await waitUntil(async () => !(await call('getStatus')).session, { timeoutMs: 60000, label: 'second captcha stop' });
  const entry6 = await lastEntry();
  const mock2 = (await call('getStatus')).engines.find((e) => e.id === 'custom-mock');
  check('another CAPTCHA pauses the engine twice as long (an hour)', entry6.why === 'captcha' && mock2?.backoffUntil > Date.now() + 50 * 60_000, `${entry6.why}, paused ${Math.round((mock2?.backoffUntil - Date.now()) / 60_000)} min`);
  server.state.captcha = false;

  section('Decoys: an engine that changed its layout');
  await call('engines:resume', { id: 'custom-mock' });
  server.state.layout = 'changed';
  for (const n of [1, 2]) {
    check(`session ${n} on the changed results page starts`, (await call('runNow')).started === true);
    await waitUntil(async () => !(await call('getStatus')).session, { timeoutMs: 120000, label: `layout session ${n}` });
  }
  const changedEntry = await lastEntry();
  const status7 = await call('getStatus');
  check('… they found nothing to click', (changedEntry.clicks ?? 0) === 0, `${changedEntry.outcome}, ${changedEntry.clicks} click(s)`);
  check('two sessions without results flag the engine', status7.engines.find((e) => e.id === 'custom-mock')?.layoutChanged === true, JSON.stringify(status7.engines));
  const layoutWarning = status7.warnings.find((w) => w.id === 'layout-custom-mock');
  check('a warning explains it (the only engine: searches go on, clicks wait)', /looks different/.test(layoutWarning?.text ?? '') && /still add noise/.test(layoutWarning?.text ?? ''), layoutWarning?.text ?? 'no warning');
  server.state.layout = null;
  await navigate('http://news.example/?user=1', 300);
  const retryTarget = await clickToolbar('http://news.example/?user=1');
  const retryPopup = await attach(cdp, retryTarget.targetId);
  const retried = await waitUntil(
    () => retryPopup.evaluate(`(() => { const b = document.getElementById('retry-custom-mock'); if (!b) return null; b.click(); return true; })()`),
    { timeoutMs: 8000, label: 'Try again button' },
  ).catch(() => null);
  const unflagged = await waitUntil(async () => {
    const st = await call('getStatus');
    return !st.engines.find((e) => e.id === 'custom-mock')?.layoutChanged && !st.warnings.some((w) => w.id.startsWith('layout-')) ? true : null;
  }, { timeoutMs: 8000, label: 'layout flag cleared' }).catch(() => null);
  check('"Try again" in the popup clears it', Boolean(retried && unflagged), retried ? (unflagged ? '' : 'still flagged') : 'no button');
  await cdp.send('Target.closeTarget', { targetId: retryTarget.targetId }).catch(() => {});

  section('Decoys: a language model on this computer');
  const MODEL_URL = `http://127.0.0.1:${server.port}`; // the mock server plays Ollama
  const serpQueries = (since) => server.hits((h) => h.t >= since && h.host === 'search.example' && h.path === '/search').map(qOf);
  const elsewhere = (await call('updateSettings', { patch: { refiner: { enabled: true, provider: 'ollama', url: 'http://news.example:11434', model: 'mock-model' } } })).settings.refiner;
  check('an address that is not on this computer is never kept', elsewhere.url === 'http://127.0.0.1:11434', elsewhere.url);
  await call('updateSettings', { patch: { refiner: { url: MODEL_URL } } });
  const modelTab = await inSw(`chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html'), active: false }).then((t) => t.id)`);
  const modelTarget = await waitUntil(async () => (await cdp.send('Target.getTargets')).targetInfos.find((x) => x.type === 'page' && x.url.includes('/options/options.html')), { label: 'settings page' });
  const modelPage = await attach(cdp, modelTarget.targetId);
  await waitUntil(() => modelPage.evaluate(`Boolean(document.getElementById('testRefiner'))`), { label: 'settings ready' });
  await modelPage.evaluate(`document.getElementById('testRefiner').click()`);
  const tried = await waitUntil(() => modelPage.evaluate(`(() => { const t = document.getElementById('refinerResult').textContent; return /became|refused|answer|Nothing/.test(t) ? t : null; })()`), { timeoutMs: 15000, label: 'Try it' }).catch(() => null);
  check('"Try it" in Settings shows the model’s wording', /became “.* explained”/.test(tried ?? ''), tried ?? 'no answer');
  await inSw(`chrome.tabs.remove(${modelTab})`);
  const TM = Date.now();
  check('a session with the model starts', (await call('runNow')).started === true);
  await waitUntil(async () => !(await call('getStatus')).session, { timeoutMs: 180000, label: 'session with the model' });
  const modelEntry = await lastEntry();
  const asks = server.state.modelAsks.filter((a) => a.t >= TM);
  const reworded = modelEntry.queries.filter((q) => q.refined && !q.typo); // a typo is the reworded query, mistyped
  for (const q of modelEntry.queries) console.log(`      ${q.done ? '✓' : '·'} [${q.stage}] ${q.text}${q.refined ? '  (reworded)' : ''}${q.typo ? '  (typo)' : ''}`);
  check('the model is asked for each query, with the decoy query, persona and topic only', asks.length >= 3 && asks.every((a) => a.model === 'mock-model' && /^Searcher: .+$/m.test(a.prompt) && /^Topic: .+$/m.test(a.prompt) && a.query && !a.cookie && !a.referer), `${asks.length} ask(s)`);
  check('its wording replaces the template’s, and the engine sees it', reworded.length >= 3 && reworded.every((q) => q.text.endsWith(' explained')) && serpQueries(TM).some((q) => q.endsWith(' explained')), `${reworded.length} reworded; ${serpQueries(TM).join(' | ')}`);
  check('nothing else was sent to it', server.hits((h) => h.t >= TM && h.host === '127.0.0.1' && h.path !== '/api/generate').length === 0);
  await call('updateSettings', { patch: { refiner: { enabled: false } } });

  await typingChecks({
    server,
    api: 'chrome',
    inExt: inSw,
    async typeAsUser(url, text) {
      await navigate(url, 400);
      await page.evaluate(`document.querySelector('[name=q]').select()`);
      const press = async (key, more = {}) => {
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key, ...more });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, ...more, text: undefined });
      };
      for (const ch of text) await press(ch);
      await press('Enter', { text: '\r', code: 'Enter', windowsVirtualKeyCode: 13 });
    },
    formFiles: ['Web Data', 'Web Data-wal', 'Web Data-journal'].map((f) => path.join(chrome.userDataDir, 'Default', f)),
    check,
    section,
    waitUntil,
  });

  await navigate('http://news.example/?user=1', 300);
  await genuineChecks({ cdp, userDataDir: chrome.userDataDir, server, ctl, call, inSw, page, userTab, clickToolbar, lastEntry, inProgress, decoyPage, check, section, waitUntil });

  section('Scheduler');
  await call('updateSettings', { patch: { enabled: true } });
  const sched = (await call('getStatus')).sched;
  const alarm = await inSw(`chrome.alarms.get('tmn:session')`);
  check('enabling decoys arms the session alarm', (sched.nextAt > Date.now() && alarm?.scheduledTime >= Date.now()) || (sched.reason === 'waiting-for-activity' && sched.idleState !== 'active'), JSON.stringify({ ...sched, alarm: alarm?.scheduledTime }));
  await call('updateSettings', { patch: { enabled: false } });
  const alarmOff = await inSw(`chrome.alarms.get('tmn:session')`);
  const decoyAfterPause = await inSw(`chrome.storage.local.get('decoyTab').then((s) => s.decoyTab ?? null)`);
  check('pausing clears the alarm and closes the decoy tab', !alarmOff && (await call('getStatus')).sched.reason === 'paused' && !decoyAfterPause?.tabId, JSON.stringify(decoyAfterPause));

  check('no errors in the service worker', swErrors.length === 0, swErrors.slice(0, 3).join(' | '));
  // Host rules send *.example and the tracker hosts to the mock server, *.test
  // and Google's settings hosts to its HTTPS side, and fail every other name, so a
  // completed request elsewhere would mean a leak in the harness itself (an IP literal, say).
  const local = (u) => {
    const h = new URL(u).hostname;
    const u2 = new URL(u);
    if (h === '127.0.0.1' && u2.port === String(server.port) && u2.pathname === '/api/generate') return true; // the stand-in local model
    return h.endsWith('.example') || TRACKER_HOSTS.includes(h) || REDIRECTOR_HOSTS.includes(h) || (Boolean(server.tlsPort) && (h.endsWith('.test') || GOOGLE_MOCK_HOSTS.includes(h)));
  };
  const strays = (await events((e) => e.kind === 'completed')).filter((e) => !local(e.url));
  check('every request that completed went to the local mock server', strays.length === 0, strays.slice(0, 3).map((e) => e.url).join(', '));
  console.log(`  note: ${server.state.tlsAttempts} HTTPS connection attempt(s) reached the mock server`);

  /* ---------------- screenshots ---------------- */
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await navigate('http://news.example/trackers', 1200);
    // Grant activeTab for the page so the Guard view can show its counts.
    const grant = await clickToolbar('http://news.example/trackers');
    await sleep(800);
    await cdp.send('Target.closeTarget', { targetId: grant.targetId });
    const shoot = async (url, file, { width = 360, height = 620, dark = false } = {}) => {
      const tabId = await inSw(`chrome.tabs.create({ url: ${JSON.stringify(url)}, active: false }).then((t) => t.id)`);
      const target = await findTarget(cdp, (x) => x.type === 'page' && x.url === url);
      const s = await attach(cdp, target.targetId);
      await s.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
      await s.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
      await sleep(1800);
      const { data } = await s.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(SHOTS, file), Buffer.from(data, 'base64'));
      await inSw(`chrome.tabs.remove(${tabId})`);
    };
    await shoot(`${ORIGIN}popup/popup.html?tab=${userTab}&view=decoys`, 'popup-decoys-light.png');
    await shoot(`${ORIGIN}popup/popup.html?tab=${userTab}&view=decoys`, 'popup-decoys-dark.png', { dark: true });
    // Taller than the popup can be (600 px), so the wipe card below the fold shows too.
    await shoot(`${ORIGIN}popup/popup.html?tab=${userTab}&view=shield`, 'popup-guard-light.png', { height: 860 });
    await shoot(`${ORIGIN}popup/popup.html?tab=${userTab}&view=shield`, 'popup-guard-dark.png', { height: 860, dark: true });
    await shoot(`${ORIGIN}options/options.html`, 'options-light.png', { width: 1100, height: 1400 });
    console.log(`\nscreenshots in ${SHOTS}`);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  if (failed.length) for (const f of failed) console.log(`  FAIL ${f.name}${f.detail ? ` (${f.detail})` : ''}`);
  exitCode = failed.length ? 1 : 0;
} catch (error) {
  console.error('\nE2E aborted:', error);
  if (swErrors.length) console.error('service worker errors:', swErrors.slice(0, 5));
} finally {
  await chrome.close();
  await server.close();
}
process.exit(exitCode);
