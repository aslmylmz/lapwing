import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installMock } from './helpers/chrome-mock.mjs';
import { sanitizeSettings } from '../extension/lib/settings.js';
import { REDIRECTORS } from '../extension/data/redirectors.js';
import {
  destinationOf,
  finalDestination,
  redirectorFor,
  unwrapRules,
  apply,
  allowOnce,
  UNWRAP_RULE_BASE,
  SKIP_RULE_ID,
  PRIORITY,
} from '../extension/lib/unwrap.js';

let mock;
beforeEach(() => {
  mock = installMock();
});
const settings = (shield = {}) => sanitizeSettings({ shield });
const enc = encodeURIComponent;
const DEST = 'https://www.example.com/path?a=1&b=two';
const b64url = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// One or more real-world shaped links per redirector, and where each leads.
const SAMPLES = {
  facebook: [`https://l.facebook.com/l.php?u=${enc(DEST)}&h=AT0abc&__tn__=-UK-R`, `https://lm.facebook.com/l.php?u=${enc(DEST)}&h=AT1`],
  instagram: [`https://l.instagram.com/?u=${enc(DEST)}&e=AT2xyz`],
  threads: [`https://l.threads.net/?u=${enc(DEST)}&e=AT3`],
  google: [
    `https://www.google.com/url?q=${enc(DEST)}&sa=U&ved=2ahUKE&usg=AOvVaw1`,
    `https://www.google.de/url?sa=t&rct=j&q=&esrc=s&source=web&cd=&url=${enc(DEST)}&usg=AOvVaw2`,
  ],
  youtube: [`https://www.youtube.com/redirect?event=video_description&redir_token=QUFF&q=${enc(DEST)}&v=abc`],
  bing: [`https://www.bing.com/ck/a?!&&p=abc123&ptn=3&ver=2&hsh=4&fclid=1&u=a1${b64url(DEST)}&ntb=1`],
  yahoo: [`https://r.search.yahoo.com/_ylt=AwrFQ;_ylu=Y29sbwM/RV=2/RE=1700000000/RO=10/RU=${enc(DEST).replace(/%2F/g, '%2f')}/RK=2/RS=abc-`],
  duckduckgo: [`https://duckduckgo.com/l/?uddg=${enc(DEST)}&rut=f00d`],
  reddit: [`https://out.reddit.com/t3_1abcde?url=${enc(DEST)}&token=AQAA&app_name=web2x`],
  linkedin: [`https://www.linkedin.com/redir/redirect?url=${enc(DEST)}&urlhash=x1&trk=public_profile`, `https://www.linkedin.com/safety/go?url=${enc(DEST)}&trk=flagship-messaging-web`],
  vk: [`https://vk.com/away.php?to=${enc(DEST)}&cc_key=`],
  steam: [`https://steamcommunity.com/linkfilter/?u=${enc(DEST)}`, `https://steamcommunity.com/linkfilter/?url=${enc(DEST)}`],
  slack: [`https://slack-redir.net/link?url=${enc(DEST)}`],
  medium: [`https://medium.com/r/?url=${enc(DEST)}`],
  tiktok: [`https://www.tiktok.com/link/v2?aid=1988&lang=en&scene=bio_url&target=${enc(DEST)}`],
  tumblr: [`https://t.umblr.com/redirect?z=${enc(DEST)}&t=Mjc0&b=t%3A1&p=https%3A%2F%2Fx.tumblr.com`],
  disqus: [`https://disq.us/url?url=${enc(`${DEST}:Ab3dEfGhIjKlMnOpQrStUvWx`)}&cuid=123`],
  skimlinks: [`https://go.skimresources.com/?id=12345X678&xs=1&url=${enc(DEST)}&xcust=abc`],
  sovrn: [`https://redirect.viglink.com/?format=go&jsonp=cb&key=abc&u=${enc(DEST)}`],
  awin: [`https://www.awin1.com/cread.php?awinmid=1234&awinaffid=5678&ued=${enc(DEST)}`, `https://www.awin1.com/cread.php?awinmid=1&awinaffid=2&p=${enc(DEST)}`],
  cj: [`https://www.anrdoezrs.net/click-1234567-7654321?url=${enc(DEST)}`, `https://www.tkqlhce.com/links/7654321/type/dlg/sid/abc/${DEST}`],
  rakuten: [`https://click.linksynergy.com/deeplink?id=abc&mid=123&murl=${enc(DEST)}`, `https://click.linksynergy.com/fs-bin/click?id=abc&offerid=1&type=3&subid=0&RD_PARM1=${enc(DEST)}`],
  shareasale: [`https://www.shareasale.com/r.cfm?b=1&u=2&m=3&urllink=${enc(DEST.replace('https://', ''))}&afftrack=`],
  impact: [`https://brand.sjv.io/c/123/456/789?u=${enc(DEST)}&subId1=x`, `https://shop.pxf.io/c/1/2/3?u=${enc(DEST)}`],
  partnerize: [`https://prf.hn/click/camref:1100l3/pubref:x/destination:${enc(DEST)}`],
};

test('every redirector has samples, and each sample leads to its destination', () => {
  assert.deepEqual(Object.keys(SAMPLES).sort(), REDIRECTORS.map((r) => r.id).sort());
  for (const [id, links] of Object.entries(SAMPLES)) {
    for (const link of links) {
      assert.equal(redirectorFor(link)?.id, id, link);
      assert.equal(destinationOf(link), DEST, link);
    }
  }
});

test('ordinary pages on the same sites are not redirects', () => {
  for (const url of [
    'https://www.facebook.com/',
    'https://www.facebook.com/l.php',
    'https://www.google.com/search?q=url',
    'https://www.google.com/urlshortener',
    'https://mail.google.com/mail/u/0/',
    'https://www.bing.com/search?q=x',
    'https://www.youtube.com/watch?v=abc',
    'https://medium.com/@someone/a-post-1234',
    'https://www.linkedin.com/in/someone',
    'https://vk.com/id1',
    'https://www.reddit.com/r/all',
    'https://duckduckgo.com/?q=x',
    'https://example.com/l.php?u=https%3A%2F%2Fevil.example',
  ]) {
    assert.equal(redirectorFor(url), null, url);
    assert.equal(destinationOf(url), null, url);
  }
});

test('only web destinations: never a script, data or file URL', () => {
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'chrome://settings']) {
    assert.equal(destinationOf(`https://l.facebook.com/l.php?u=${enc(bad)}`), null, bad);
  }
  assert.equal(destinationOf('https://l.facebook.com/l.php?h=only-a-hash'), null, 'no destination in the link');
  assert.equal(destinationOf('https://www.bing.com/ck/a?!&&p=abc&u=a1!!!notbase64'), null);
  // Google's own relative links resolve on Google.
  assert.equal(destinationOf('https://www.google.com/url?q=/intl/en/about/&sa=U'), 'https://www.google.com/intl/en/about/');
  assert.equal(destinationOf('not a url'), null);
});

test('nested redirects are followed to the end', () => {
  const inner = `https://l.facebook.com/l.php?u=${enc(DEST)}&h=x`;
  const outer = `https://www.google.com/url?q=${enc(inner)}&sa=D`;
  assert.equal(destinationOf(outer), inner);
  assert.equal(finalDestination(outer), DEST);
});

/** How Chrome would match a rule against a top-level navigation (requestDomains, then the regex, case-insensitive). */
function ruleMatches(rule, url, initiator) {
  const u = new URL(url);
  const c = rule.condition;
  if (!c.requestDomains.some((d) => u.hostname === d || u.hostname.endsWith(`.${d}`))) return false;
  if (initiator && (c.excludedInitiatorDomains ?? []).some((d) => initiator === d || initiator.endsWith(`.${d}`))) return false;
  return new RegExp(c.regexFilter, 'i').test(url);
}

test('one session rule per redirector, to the unwrap page with the whole link after "#"', () => {
  const page = 'chrome-extension://abc/pages/unwrap.html';
  const rules = unwrapRules(settings(), page);
  assert.equal(rules.length, REDIRECTORS.length);
  assert.deepEqual(rules.map((r) => r.id), REDIRECTORS.map((_, i) => UNWRAP_RULE_BASE + i));
  for (const r of rules) {
    assert.equal(r.priority, PRIORITY);
    assert.deepEqual(r.condition.resourceTypes, ['main_frame']);
    assert.equal(r.action.redirect.regexSubstitution, `${page}#\\0`);
    assert.doesNotMatch(r.condition.regexFilter, /\(\?[=!<]|\\[1-9]/, 'RE2 has no lookarounds or backreferences');
  }
  assert.ok(PRIORITY < 1000, 'the allowlist (1000) and the decoy tab (2000) outrank it');
  for (const [id, links] of Object.entries(SAMPLES)) {
    const rule = rules[REDIRECTORS.findIndex((r) => r.id === id)];
    for (const link of links) assert.ok(ruleMatches(rule, link), `${id}: ${link}`);
  }
  const all = (url) => rules.some((r) => ruleMatches(r, url));
  assert.equal(all('https://www.google.com/search?q=x'), false);
  assert.equal(all('https://www.facebook.com/'), false);
  assert.equal(all(`https://example.com/l.php?u=${enc(DEST)}`), false);
});

test('rules respect the switches and the sites where protection is off', () => {
  const page = 'chrome-extension://abc/pages/unwrap.html';
  assert.deepEqual(unwrapRules(settings({ unwrapLinks: false }), page), []);
  assert.deepEqual(unwrapRules(settings({ enabled: false }), page), []);
  const rules = unwrapRules(settings({ allowlist: ['forum.example'] }), page);
  assert.deepEqual(rules[0].condition.excludedInitiatorDomains, ['forum.example']);
  assert.equal(ruleMatches(rules[0], SAMPLES.facebook[0], 'forum.example'), false, 'a link clicked where protection is off goes through');
  assert.equal(ruleMatches(rules[0], SAMPLES.facebook[0], 'news.example'), true);
});

test('apply replaces the session rules (at every start), and a skip lets one tab through once', async () => {
  const dnr = mock.declarativeNetRequest.state;
  dnr.session.push({ id: 1, priority: 2000, action: { type: 'allow' }, condition: { tabIds: [5] } }); // the decoy tab's
  dnr.session.push({ id: SKIP_RULE_ID, priority: 950, action: { type: 'allow' }, condition: { tabIds: [9] } }); // left over
  assert.deepEqual(await apply(settings()), { rules: REDIRECTORS.length });
  assert.equal(dnr.session.length, REDIRECTORS.length + 1);
  assert.ok(dnr.session.some((r) => r.id === 1), 'the decoy rule stays');
  assert.ok(!dnr.session.some((r) => r.id === SKIP_RULE_ID), 'a stale skip goes');
  assert.match(dnr.session.find((r) => r.id === UNWRAP_RULE_BASE).action.redirect.regexSubstitution, /^chrome-extension:\/\/test-extension\/pages\/unwrap\.html#/);
  await apply(settings());
  assert.equal(dnr.session.length, REDIRECTORS.length + 1, 'no duplicates');
  await apply(settings({ unwrapLinks: false }));
  assert.deepEqual(dnr.session.map((r) => r.id), [1]);

  await allowOnce(7, SAMPLES.reddit[0]);
  const skip = dnr.session.find((r) => r.id === SKIP_RULE_ID);
  assert.deepEqual(skip.condition, { tabIds: [7], requestDomains: ['out.reddit.com'], resourceTypes: ['main_frame'] });
  assert.equal(skip.action.type, 'allow');
  await assert.rejects(allowOnce(7, 'https://example.com/'), /Not a tracking redirect/);
  await assert.rejects(allowOnce(undefined, SAMPLES.reddit[0]), /Not a tracking redirect/);
});
