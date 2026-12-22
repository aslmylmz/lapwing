import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installMock } from './helpers/chrome-mock.mjs';
import { classifyCookie, trackerDomains, trackerFor, wipeTrackingCookies } from '../extension/lib/cookieWipe.js';

const trackers = trackerDomains();
const kind = (name, domain, visited) => classifyCookie({ name, domain }, { trackers, visited });

test('tracking IDs go wherever they are; sign-ins and ordinary site cookies stay', () => {
  for (const [name, domain] of [
    ['_ga', '.shop.example'], ['_ga_ABC123', '.shop.example'], ['_gid', 'news.example'], ['_fbp', '.shop.example'],
    ['_gcl_au', '.shop.example'], ['_hjSessionUser_123', '.shop.example'], ['__hstc', '.shop.example'],
    ['_uetvid', '.shop.example'], ['ajs_anonymous_id', 'app.example'], ['mp_0123abcd_mixpanel', '.shop.example'],
    ['amp_a1b2c3', '.shop.example'], ['fr', '.facebook.com'], ['_pk_id.1.abcd', 'blog.example'],
  ]) {
    assert.equal(kind(name, domain), 'tracking', `${name} on ${domain}`);
  }
  for (const [name, domain] of [
    ['session', 'shop.example'], ['SID', '.google.com'], ['__Secure-3PSID', '.google.com'], ['c_user', '.facebook.com'],
    ['xs', '.facebook.com'], ['li_at', '.linkedin.com'], ['fr', '.shop.example'], ['amp_token', 'shop.example'],
    ['visitor_id', 'shop.example'], ['mf_session', 'shop.example'], ['NID', '.google.com'], ['cart', 'shop.example'],
  ]) {
    assert.equal(kind(name, domain), null, `${name} on ${domain} stays`);
  }
});

test('saved cookie choices go, so the site asks again; opt-outs stay', () => {
  for (const [name, domain] of [
    ['OptanonConsent', '.shop.example'], ['euconsent-v2', '.news.example'], ['CookieConsent', 'shop.example'],
    ['didomi_token', '.news.example'], ['cmplz_marketing', 'blog.example'], ['_iub_cs-123', '.shop.example'],
    ['SOCS', '.google.com'], ['CONSENT', '.youtube.com'], ['SOCS', '.google.co.uk'], ['FCCDCF', '.news.example'],
  ]) {
    assert.equal(kind(name, domain), 'consent', `${name} on ${domain}`);
  }
  assert.equal(kind('CONSENT', 'shop.example'), null, 'a generic CONSENT cookie elsewhere is the site’s own');
  for (const name of ['usprivacy', '__gpp', '_ga-disable-UA-1', '__hs_opt_out', 'mp_optout', 'fs_optout']) {
    assert.equal(kind(name, '.shop.example'), null, `${name} is a refusal worth keeping`);
  }
  // DoubleClick's opt-out is only in the value: "id=OPT_OUT".
  const optOut = (name, value, domain) => classifyCookie({ name, value, domain }, { trackers });
  assert.equal(optOut('id', 'OPT_OUT', '.doubleclick.net'), null, 'an opt-out written in the value stays');
  assert.equal(optOut('id', '22a8c3f1e0', '.doubleclick.net'), 'tracker', 'the same name with an ID goes');
});

test('every cookie of a tracking domain goes, unless it looks like a sign-in or the user uses that site', () => {
  assert.equal(trackerFor('stats.g.doubleclick.net', trackers), 'doubleclick.net');
  assert.equal(trackerFor('bing.com', trackers), null, 'bat.bing.com is listed, bing.com is not');
  assert.equal(kind('IDE', '.doubleclick.net'), 'tracker');
  assert.equal(kind('uuid2', '.adnxs.com'), 'tracker');
  assert.equal(kind('MUID', '.bing.com'), 'tracking', 'the Microsoft ad ID, by name');
  assert.equal(kind('_U', '.bing.com'), null, 'a Microsoft sign-in is not on a tracking domain');
  assert.equal(kind('anything', '.hotjar.com'), 'tracker');
  assert.equal(kind('anything', '.hotjar.com', new Set(['hotjar.com'])), null, 'a dashboard the user logs into');
  assert.equal(kind('_hjSessionUser_1', '.hotjar.com', new Set(['hotjar.com'])), 'tracking', 'its tracking IDs still go');
  assert.equal(kind('session_token', '.mixpanel.com'), null, 'auth-looking names stay even on a tracking domain');
  assert.equal(kind('__Secure-id', '.doubleclick.net'), null);
});

test('the wipe removes what it should in every store but the decoy container, partitioned cookies included', async () => {
  const jar = [
    { name: '_ga', domain: '.shop.example', path: '/', secure: true, storeId: '0' },
    { name: 'session', domain: 'shop.example', path: '/', secure: true, storeId: '0' },
    { name: 'OptanonConsent', domain: '.news.example', path: '/', secure: false, storeId: '0' },
    { name: 'IDE', domain: '.doubleclick.net', path: '/', secure: true, storeId: '0', partitionKey: { topLevelSite: 'https://news.example' } },
    { name: 'pref', domain: '.hotjar.com', path: '/', secure: true, storeId: '0' },
    { name: '_ga', domain: '.shop.example', path: '/', secure: true, storeId: 'firefox-container-9' },
  ];
  const removed = [];
  const mock = installMock({
    cookies: {
      async getAllCookieStores() {
        return [{ id: '0' }, { id: 'firefox-container-9' }];
      },
      async getAll({ storeId, partitionKey }) {
        return jar.filter((c) => c.storeId === storeId && Boolean(c.partitionKey) === Boolean(partitionKey));
      },
      async remove(details) {
        removed.push(details);
        return details;
      },
    },
    tabs: { async query() { return [{ url: 'https://insights.hotjar.com/sites' }, { url: 'chrome://newtab/' }]; } },
    history: { async search() { return []; } },
  });
  assert.ok(mock.cookies);
  const result = await wipeTrackingCookies({ skipStoreIds: ['firefox-container-9'], now: 5 });
  assert.deepEqual(
    removed.map((d) => `${d.name}@${d.url}`).sort(),
    ['IDE@https://doubleclick.net/', 'OptanonConsent@http://news.example/', '_ga@https://shop.example/'],
  );
  assert.deepEqual(removed.find((d) => d.name === 'IDE').partitionKey, { topLevelSite: 'https://news.example' });
  assert.ok(removed.every((d) => d.storeId === '0'), 'the decoy container is left alone');
  assert.deepEqual(result, { at: 5, removed: 3, sites: 3, byKind: { tracking: 1, tracker: 1, consent: 1 }, kept: 2, keptTrackerSites: ['hotjar.com'] });
});
