import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installMock } from './helpers/chrome-mock.mjs';
import { sanitizeSettings, SHIELD_CATEGORIES } from '../extension/lib/settings.js';
import * as store from '../extension/lib/store.js';
import { ALL_SETTINGS, pageFor } from '../extension/data/google-settings.js';
import {
  RULESETS,
  desiredRulesets,
  allowlistRule,
  desiredScripts,
  applyShield,
  setDecoyTab,
  recordConsent,
  forgetTab,
  tabReport,
  toggleAllowlist,
  rejectNow,
  bestAnswer,
  bannersHiddenOn,
  showBanners,
} from '../extension/lib/shield.js';

const settings = (shield = {}) => sanitizeSettings({ shield });
let mock;
beforeEach(() => {
  mock = installMock();
});

test('rulesets follow the Guard settings', () => {
  assert.deepEqual([...desiredRulesets(settings().shield)].sort(), [...RULESETS].sort());
  assert.equal(desiredRulesets(settings({ enabled: false }).shield).size, 0);
  const some = desiredRulesets(settings({ gpc: false, stripParams: false, categories: { analytics: false, social: false } }).shield);
  assert.deepEqual([...some].sort(), ['ads', 'fingerprinting', 'replay']);
  assert.ok(desiredRulesets(settings().shield).has('surrogates'), 'surrogates ride with analytics');
  assert.equal(allowlistRule([]), null);
  assert.deepEqual(allowlistRule(['bank.example']).condition, { requestDomains: ['bank.example'], resourceTypes: ['main_frame'] });
});

test('applyShield syncs rulesets, the allowlist rule and content scripts, and keeps the action-count badge off', async () => {
  mock.declarativeNetRequest.state.enabled = new Set(['ads', 'stale-unknown']);
  await applyShield(settings({ allowlist: ['bank.example'], categories: { replay: false } }));
  const dnr = mock.declarativeNetRequest.state;
  assert.deepEqual([...dnr.enabled].filter((id) => RULESETS.includes(id)).sort(), RULESETS.filter((id) => id !== 'replay').sort());
  assert.equal(dnr.dynamic.length, 1);
  assert.equal(dnr.dynamic[0].action.type, 'allowAllRequests');
  // The built-in count would include GPC header matches (every request), so it stays off.
  assert.deepEqual(dnr.actionOptions, { displayActionCountAsBadgeText: false });

  const scripts = mock.scripting.registered;
  assert.deepEqual([...scripts.keys()].sort(), ['tmn-consent', 'tmn-consent-main', 'tmn-gpc']);
  const consent = scripts.get('tmn-consent');
  assert.deepEqual(consent.js, ['content/consent-rules.js', 'content/consent-text.js', 'content/consent.js']);
  assert.deepEqual(consent.excludeMatches.slice(-2), ['*://bank.example/*', '*://*.bank.example/*']);
  assert.deepEqual(scripts.get('tmn-consent-main').excludeMatches, consent.excludeMatches);
  assert.equal(consent.allFrames, true);
  assert.equal(scripts.get('tmn-gpc').world, 'MAIN');
  assert.equal(scripts.get('tmn-gpc').runAt, 'document_start');
  assert.equal('excludeMatches' in scripts.get('tmn-gpc'), false, 'GPC is sent on allowlisted sites too');

  // Re-applying identical settings does not re-register (which would throw on duplicates).
  await applyShield(settings({ allowlist: ['bank.example'], categories: { replay: false } }));
  // Changing the allowlist re-registers the consent scripts with the new exclusions.
  await applyShield(settings({ allowlist: ['bank.example', 'shop.example'] }));
  assert.ok(scripts.get('tmn-consent').excludeMatches.includes('*://shop.example/*'));
  assert.equal(dnr.enabled.has('replay'), true);

  // Turning Guard off disables everything.
  await applyShield(settings({ enabled: false }));
  assert.equal([...dnr.enabled].filter((id) => RULESETS.includes(id)).length, 0);
  assert.equal(dnr.dynamic.length, 0);
  assert.equal(scripts.size, 0);
  assert.deepEqual(dnr.actionOptions, { displayActionCountAsBadgeText: false });
});

test('a browser without MAIN-world scripts still gets the isolated consent script', async () => {
  const original = mock.scripting.registerContentScripts.bind(mock.scripting);
  mock.scripting.registerContentScripts = async (list) => {
    if (list.some((s) => s.world === 'MAIN')) throw new Error('world is not supported');
    return original(list);
  };
  await applyShield(settings());
  assert.deepEqual([...mock.scripting.registered.keys()], ['tmn-consent']);
});

test('the cookie-banner scripts stay off Google’s own settings pages, where a privacy dialog is not a banner', () => {
  const [consent] = desiredScripts(settings());
  const runsOn = (url) => {
    const u = new URL(url);
    const matches = (pattern) => {
      const [, host, path] = pattern.match(/^\*:\/\/([^/]+)(\/.*)$/);
      const glob = (s) => new RegExp(`^${s.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
      return (host.startsWith('*.') ? u.hostname === host.slice(2) || u.hostname.endsWith(host.slice(1)) : u.hostname === host) && glob(path).test(u.pathname + u.search);
    };
    return !consent.excludeMatches.some(matches);
  };
  for (const s of ALL_SETTINGS) assert.equal(runsOn(pageFor(s)), false, s.url);
  assert.equal(runsOn('https://myactivity.google.com/?continue=x'), false);
  for (const url of ['https://www.google.com/', 'https://www.google.com/search?q=x', 'https://consent.google.com/m?continue=x', 'https://www.youtube.com/']) {
    assert.equal(runsOn(url), true, `${url}: banners are still refused there`);
  }
});

test('consent and GPC scripts can be switched off independently', () => {
  assert.deepEqual(desiredScripts(settings({ consent: false })).map((s) => s.id), ['tmn-gpc']);
  assert.deepEqual(desiredScripts(settings({ gpc: false })).map((s) => s.id), ['tmn-consent', 'tmn-consent-main']);
  assert.deepEqual(desiredScripts(settings({ enabled: false })), []);
});

test('the decoy tab is exempted from blocking only while poisoning is on, and its clicks always reach the engine', async () => {
  const dnr = mock.declarativeNetRequest.state;
  await setDecoyTab(42, settings());
  assert.equal(dnr.session.length, 1);
  assert.deepEqual(dnr.session[0].condition.tabIds, [42]);
  assert.equal(dnr.session[0].action.type, 'allow');
  assert.ok(dnr.session[0].priority > allowlistRule(['x.example']).priority);
  await setDecoyTab(43, settings());
  assert.deepEqual(dnr.session.map((r) => r.condition.tabIds[0]), [43], 'one rule, replaced');
  await setDecoyTab(null, settings());
  assert.equal(dnr.session.length, 0);
  await setDecoyTab(44, settings({ poisonDecoyTab: false }));
  assert.deepEqual(dnr.session[0].condition, { tabIds: [44], resourceTypes: ['main_frame'] }, 'poisoning off: blocking applies, but top-level navigations (result clicks) are left alone');
  assert.ok(dnr.session[0].priority > 900, 'above the unwrap rules');
  await setDecoyTab(44, settings({ enabled: false }));
  assert.equal(dnr.session.length, 0);
});

test('consent reports keep the strongest result per page and count rejections', async () => {
  const tab = { id: 7, url: 'https://www.news.example/article' };
  await recordConsent(tab, { action: 'detected', cmp: 'onetrust' });
  await recordConsent(tab, { action: 'rejected', cmp: 'onetrust', method: 'rule' });
  await recordConsent(tab, { action: 'detected', cmp: 'generic' });
  const saved = await store.session.get('tab:7');
  assert.equal(saved.action, 'rejected');
  assert.equal(saved.host, 'news.example');
  assert.equal(saved.method, 'rule');
  const stats = await store.get(store.KEYS.shieldStats);
  assert.equal(stats.consentRejected, 1);
  assert.deepEqual(stats.byCmp, { onetrust: 1 });

  // Navigating to another site replaces the stale report.
  await recordConsent({ id: 7, url: 'https://shop.example/' }, { action: 'no-reject-option', cmp: 'generic' });
  assert.equal((await store.session.get('tab:7')).host, 'shop.example');
  await recordConsent({ id: -1, url: 'https://x.example/' }, { action: 'rejected' });
  await recordConsent(tab, {});
  assert.equal((await store.get(store.KEYS.shieldStats)).consentRejected, 1, 'invalid reports ignored');
  await forgetTab(7);
  assert.equal(await store.session.get('tab:7', null), null);
});

test('tab report counts blocked requests by category for the current document', async () => {
  const dnr = mock.declarativeNetRequest.state;
  mock.scripting.executeResult = 5000.7; // performance.timeOrigin of the page
  const hit = (rulesetId, timeStamp = 6000, tabId = 3, ruleId = 1) => ({ rule: { rulesetId, ruleId }, tabId, timeStamp });
  dnr.matched = [
    hit('ads'), hit('ads'), hit('analytics'), hit('surrogates'), hit('social'),
    hit('gpc'), hit('params'), // header and parameter rules are not "blocked"
    hit('ads', 4000), // an earlier page in the same tab
    hit('ads', 6000, 4), // another tab
    // Your lists: a blocked request, two sent without cookies; the allowlist rule is neither.
    hit('_dynamic', 6000, 3, 100_000), hit('_dynamic', 6000, 3, 200_000), hit('_dynamic', 6000, 3, 200_001), hit('_dynamic', 6000, 3, 1),
  ];
  const s = settings();
  await recordConsent({ id: 3, url: 'https://site.example/a' }, { action: 'rejected', cmp: 'didomi' });
  const report = await tabReport({ id: 3, url: 'https://site.example/a' }, s);
  assert.equal(report.blocked, 6);
  assert.equal(report.countsWhy, null);
  assert.deepEqual(report.byCategory, { ads: 2, analytics: 2, social: 1, replay: 0, fingerprinting: 0, lists: 1 });
  assert.deepEqual(Object.keys(report.byCategory), [...SHIELD_CATEGORIES, 'lists']);
  assert.equal(report.cookieless, 2);
  assert.equal(report.consent.cmp, 'didomi');
  assert.equal(report.allowlisted, false);

  // Without activeTab for the tab, Chrome refuses getMatchedRules: no counts, and the popup says why.
  const original = mock.declarativeNetRequest.getMatchedRules;
  mock.declarativeNetRequest.getMatchedRules = async () => {
    throw new Error('The extension must have activeTab granted for the specified tab ID.');
  };
  const refused = await tabReport({ id: 3, url: 'https://site.example/a' }, s);
  assert.equal(refused.blocked, null);
  assert.equal(refused.byCategory, null);
  assert.equal(refused.countsWhy, 'no-access');
  assert.equal(refused.consent.cmp, 'didomi', 'the cookie-banner result does not depend on it');
  delete mock.declarativeNetRequest.getMatchedRules;
  assert.equal((await tabReport({ id: 3, url: 'https://site.example/a' }, s)).countsWhy, 'unsupported');
  mock.declarativeNetRequest.getMatchedRules = original;

  const unsupported = await tabReport({ id: 9, url: 'chrome://settings' }, s);
  assert.equal(unsupported.supported, false);
  assert.equal(unsupported.blocked, null);
  const allowed = await tabReport({ id: 3, url: 'https://sub.site.example/' }, settings({ allowlist: ['site.example'] }));
  assert.equal(allowed.allowlisted, true);
  assert.equal(allowed.consent, null, 'consent report belongs to another host');
});

test('a cookie-banner result belongs to the page it came from', async () => {
  let doc = 'doc-1';
  mock.webNavigation = { getFrame: async ({ frameId }) => (frameId === 0 ? { documentId: doc } : null) };
  const s = settings();
  const pageA = { id: 5, url: 'https://news.example/a' };
  const pageB = { id: 5, url: 'https://news.example/b' };
  await recordConsent(pageA, { action: 'rejected', cmp: 'OneTrust' });
  await recordConsent(pageA, { action: 'rejected', cmp: 'OneTrust' }); // its second layer
  await recordConsent(pageA, { action: 'no-reject-option', cmp: 'generic' }); // a weaker report from another frame
  assert.equal((await store.get(store.KEYS.shieldStats)).consentRejected, 1, 'one banner, one rejection');
  assert.equal((await tabReport(pageA, s)).consent.action, 'rejected');

  doc = 'doc-2'; // the next page on the same site
  assert.equal((await tabReport(pageB, s)).consent, null, 'the last page’s banner is not this page’s');
  await recordConsent(pageB, { action: 'no-reject-option', cmp: 'generic' });
  assert.equal((await tabReport(pageB, s)).consent.action, 'no-reject-option', 'a new page starts over');
  await recordConsent(pageB, { action: 'rejected', cmp: 'generic', method: 'settings' });
  assert.equal((await tabReport(pageB, s)).consent.method, 'settings');
  assert.equal((await store.get(store.KEYS.shieldStats)).consentRejected, 2);

  delete mock.webNavigation; // no document ids (Firefox): fall back to the site
  await recordConsent({ id: 6, url: 'https://shop.example/' }, { action: 'rejected', cmp: 'Didomi' });
  assert.equal((await tabReport({ id: 6, url: 'https://shop.example/cart' }, s)).consent.cmp, 'Didomi');
});

test('"Reject cookies on this page" runs the engine in every frame, injecting it into pages that predate it', async () => {
  const runs = [];
  const injected = [];
  let present = false;
  let answers = () => [{ action: 'rejected', cmp: 'generic', method: 'settings' }, null];
  mock.scripting.executeScript = async (details) => {
    if (details.func) {
      runs.push(details);
      return (present ? answers(details.args[0]) : [null, null]).map((result) => ({ result }));
    }
    injected.push(details);
    present = true;
    return [];
  };
  const tab = { id: 8, url: 'https://shop.example/' };
  assert.deepEqual(await rejectNow(tab, 1000), { action: 'rejected', cmp: 'generic', method: 'settings' });
  assert.equal(runs.length, 2, 'ran, injected, ran again');
  assert.ok(runs.every((d) => d.target.tabId === 8 && d.target.allFrames === true && !d.world));
  assert.deepEqual(runs[0].args, [{ since: 1000, waitMs: 0 }]);
  assert.deepEqual(injected.map((d) => d.world ?? 'ISOLATED'), ['MAIN', 'ISOLATED']);
  assert.ok(injected.every((d) => d.target.tabId === 8 && d.target.allFrames === true));
  assert.deepEqual(injected[1].files, ['content/consent-rules.js', 'content/consent-text.js', 'content/consent.js']);

  injected.length = 0;
  runs.length = 0;
  assert.equal((await rejectNow(tab)).action, 'rejected');
  assert.equal(injected.length, 0, 'an engine already on the page is not injected twice');
  assert.equal(runs.length, 1, 'a rejection is final: no second, waiting pass');

  // Nothing yet: one more pass gives a late banner a few seconds.
  runs.length = 0;
  answers = ({ waitMs }) => (waitMs ? [{ action: 'no-reject-option', cmp: 'generic' }, { action: 'none' }] : [{ action: 'none' }, null]);
  assert.deepEqual(await rejectNow(tab), { action: 'no-reject-option', cmp: 'generic' });
  assert.deepEqual(runs.map((d) => d.args[0].waitMs), [0, 4000]);

  answers = () => [{ action: 'none' }, null];
  assert.deepEqual(await rejectNow(tab), { action: 'none' });
  mock.scripting.executeScript = async () => {
    throw new Error('No tab with id: 8.');
  };
  await assert.rejects(rejectNow(tab), /No tab/);
});

test('the best answer across frames: a fresh rejection, then an earlier one, then "no way to reject"', () => {
  const fresh = { action: 'rejected', cmp: 'OneTrust' };
  const earlier = { action: 'rejected', cmp: 'generic', earlier: true };
  const none = { action: 'none' };
  const noOption = { action: 'no-reject-option', cmp: 'generic' };
  assert.equal(bestAnswer([none, earlier, fresh, noOption]), fresh);
  assert.equal(bestAnswer([none, noOption, earlier]), earlier);
  assert.equal(bestAnswer([null, none, noOption]), noOption);
  assert.deepEqual(bestAnswer([null, null]), { action: 'none' });
  assert.deepEqual(bestAnswer([]), { action: 'none' });
  const hidden = { action: 'no-reject-option', cmp: 'generic', hidden: true };
  assert.equal(bestAnswer([noOption, hidden, none]), hidden, 'a frame that hid the banner says more than one that could not');
  assert.equal(bestAnswer([hidden, earlier]), earlier);
});

test('banners without a way to refuse are hidden unless the user chose otherwise for the site', () => {
  const url = 'https://www.news.example/article';
  assert.equal(bannersHiddenOn(settings(), url), true, 'on by default');
  assert.equal(bannersHiddenOn(settings({ hideBanners: false }), url), false);
  assert.equal(bannersHiddenOn(settings({ showBanners: ['news.example'] }), url), false, '"Show it" for the site');
  assert.equal(bannersHiddenOn(settings({ showBanners: ['news.example'] }), 'https://shop.example/'), true, 'other sites still');
  assert.equal(bannersHiddenOn(settings({ allowlist: ['news.example'] }), url), false, 'protection off there');
  assert.equal(bannersHiddenOn(settings({ enabled: false }), url), false);
  assert.equal(bannersHiddenOn(settings(), 'chrome://settings'), false);
});

test('a hidden banner stays the page\'s result until "Show it" brings it back', async () => {
  const tab = { id: 9, url: 'https://news.example/a' };
  await recordConsent(tab, { action: 'no-reject-option', cmp: 'generic' });
  assert.equal((await store.session.get('tab:9')).hidden, false);
  await recordConsent(tab, { action: 'no-reject-option', cmp: 'generic', hidden: true });
  await recordConsent(tab, { action: 'no-reject-option', cmp: 'frame' }); // another frame, later
  const saved = await store.session.get('tab:9');
  assert.equal(saved.hidden, true);
  assert.equal(saved.cmp, 'generic');
  assert.equal((await tabReport(tab, settings({ showBanners: ['news.example'] }))).bannersShown, true);
  mock.scripting.executeResult = 2; // two elements shown again
  assert.equal(await showBanners(tab), 2);
  assert.equal((await store.session.get('tab:9')).hidden, false);
  // A rejection still outranks everything.
  await recordConsent(tab, { action: 'rejected', cmp: 'generic' });
  assert.equal((await store.session.get('tab:9')).action, 'rejected');
  await recordConsent(tab, { action: 'no-reject-option', cmp: 'generic', hidden: true });
  assert.equal((await store.session.get('tab:9')).action, 'rejected');
});

test('toggleAllowlist adds and removes', () => {
  assert.deepEqual(toggleAllowlist([], 'a.example'), ['a.example']);
  assert.deepEqual(toggleAllowlist(['a.example', 'b.example'], 'a.example'), ['b.example']);
  assert.deepEqual(toggleAllowlist(undefined, 'c.example'), ['c.example']);
});
