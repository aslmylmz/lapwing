import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSettings } from '../extension/lib/settings.js';
import {
  BUILTIN_ENGINES,
  USER_SEARCH_FILTERS,
  customEngine,
  enabledEngines,
  getEngine,
  matchSerp,
  isCaptchaUrl,
  isConsentUrl,
  learnProfile,
  buildSearchUrl,
  decodeResultHref,
} from '../extension/lib/engines.js';

const { google, bing, yahoo, duckduckgo } = BUILTIN_ENGINES;
const settings = sanitizeSettings({
  engines: { google: true, bing: false, yahoo: true, duckduckgo: false },
  customEngines: [
    { id: 'custom-local', name: 'Local', urlTemplate: 'http://127.0.0.1:8080/search?q=%s', enabled: true },
    { id: 'custom-off', name: 'Off', urlTemplate: 'https://off.example/?s=%s', enabled: false },
  ],
});

test('results pages of every engine are recognised, other pages are not', () => {
  const cases = [
    ['https://www.google.com/search?q=fern+spores', 'google', 'fern spores'],
    ['https://www.google.de/search?q=farn&hl=de', 'google', 'farn'],
    ['https://www.google.co.uk/search?q=tea', 'google', 'tea'],
    ['https://www.bing.com/search?q=watch+straps', 'bing', 'watch straps'],
    ['https://search.yahoo.com/search?p=cap+rate', 'yahoo', 'cap rate'],
    ['https://duckduckgo.com/?q=espresso&ia=web', 'duckduckgo', 'espresso'],
    ['https://html.duckduckgo.com/html/?q=espresso', 'duckduckgo', 'espresso'],
    ['http://127.0.0.1:8080/search?q=local+test', 'custom-local', 'local test'],
  ];
  for (const [url, id, query] of cases) {
    const m = matchSerp(url, settings);
    assert.ok(m, url);
    assert.equal(m.engine.id, id, url);
    assert.equal(m.query, query, url);
  }
  for (const url of [
    'https://www.google.com/maps?q=x',
    'https://www.google.com/search?q=',
    'https://mail.google.com/search?q=x',
    'https://www.google.com.evil.example/search?q=x',
    'https://notgoogle.com/search?q=x',
    'ftp://www.google.com/search?q=x',
    'not a url',
  ]) {
    assert.equal(matchSerp(url, settings), null, url);
  }
});

test('enabled engines follow settings, including custom engines', () => {
  assert.deepEqual(enabledEngines(settings).map((e) => e.id), ['google', 'yahoo', 'custom-local']);
  assert.equal(getEngine('custom-off', settings).name, 'Off');
  assert.equal(getEngine('nope', settings), null);
  const local = getEngine('custom-local', settings);
  assert.equal(local.queryParam, 'q');
  assert.equal(local.custom, true);
  assert.ok(local.hostRe.test('127.0.0.1'));
  assert.equal(local.hostRe.test('127.0.0.10'), false);
});

test('search URLs look typed: learned origin and stable params only', () => {
  assert.equal(buildSearchUrl(google, 'cap rate trends'), 'https://www.google.com/search?q=cap+rate+trends');
  const profile = learnProfile(google, 'https://www.google.de/search?q=secret+query&hl=de&oq=secret&ei=abc&client=firefox-b-d&sxsrf=tok');
  assert.deepEqual(profile.params, { hl: 'de', client: 'firefox-b-d' }, 'no query-bearing or per-request params');
  assert.equal(profile.origin, 'https://www.google.de');
  assert.equal(JSON.stringify(profile).includes('secret'), false, 'the real query is never stored');
  assert.equal(buildSearchUrl(google, 'farn', profile), 'https://www.google.de/search?q=farn&hl=de&client=firefox-b-d');
  // A tampered profile cannot redirect decoys elsewhere or inject parameters.
  const evil = { origin: 'https://evil.example', params: { hl: 'de"><script>', q: 'x', tbm: 'isch' } };
  assert.equal(buildSearchUrl(google, 'farn', evil), 'https://www.google.com/search?q=farn');
  assert.equal(buildSearchUrl(duckduckgo, 'espresso'), 'https://duckduckgo.com/?q=espresso&ia=web');
  assert.equal(buildSearchUrl(yahoo, 'a&b'), 'https://search.yahoo.com/search?p=a%26b');
  const local = customEngine({ id: 'custom-x', name: 'X', urlTemplate: 'http://127.0.0.1:9/search?q=%s' });
  assert.equal(buildSearchUrl(local, 'a b&c'), 'http://127.0.0.1:9/search?q=a+b%26c');
  assert.equal(learnProfile(local, 'http://127.0.0.1:9/search?q=x'), null);
  assert.equal(learnProfile(google, 'https://www.bing.com/search?q=x'), null);
});

test('click-tracking redirectors are decoded', () => {
  assert.equal(decodeResultHref(google, 'https://www.google.com/url?q=https://example.com/a%3Fx%3D1&sa=U'), 'https://example.com/a?x=1');
  const a1 = `a1${Buffer.from('https://example.com/page').toString('base64url')}`;
  assert.equal(decodeResultHref(bing, `https://www.bing.com/ck/a?!&&p=abc&u=${a1}&ntb=1`), 'https://example.com/page');
  assert.equal(decodeResultHref(duckduckgo, 'https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fb&rut=x'), 'https://example.org/b');
  assert.equal(
    decodeResultHref(yahoo, 'https://r.search.yahoo.com/_ylt=abc/RV=2/RE=1/RO=10/RU=https%3a%2f%2fexample.net%2fc/RK=2/RS=x-'),
    'https://example.net/c',
  );
  assert.equal(decodeResultHref(google, 'https://example.com/direct'), 'https://example.com/direct');
  // A redirector path on another host is not trusted as a redirector.
  assert.equal(decodeResultHref(google, 'https://evil.example/url?q=https://x.test/'), 'https://evil.example/url?q=https://x.test/');
  assert.equal(decodeResultHref(google, 'nonsense'), null);
});

test('CAPTCHA and consent interstitials are detected', () => {
  assert.equal(isCaptchaUrl(google, 'https://www.google.com/sorry/index?continue=x'), true);
  assert.equal(isCaptchaUrl(google, 'https://www.google.com/search?q=x'), false);
  assert.equal(isCaptchaUrl(bing, 'https://www.bing.com/turing/captcha/challenge'), true);
  assert.equal(isConsentUrl(google, 'https://consent.google.com/m?continue=x'), true);
  assert.equal(isConsentUrl(yahoo, 'https://guce.yahoo.com/consent'), true);
  assert.equal(isConsentUrl(bing, 'https://www.bing.com/'), false);
});

test('webNavigation filters cover every builtin engine', () => {
  assert.ok(USER_SEARCH_FILTERS.length >= 4);
  const filterMatches = (f, u) =>
    (!f.hostContains || u.hostname.includes(f.hostContains)) &&
    (!f.hostPrefix || u.hostname.startsWith(f.hostPrefix)) &&
    (!f.hostSuffix || u.hostname.endsWith(f.hostSuffix)) &&
    (!f.pathPrefix || u.pathname.startsWith(f.pathPrefix)) &&
    (!f.queryContains || u.search.includes(f.queryContains));
  for (const url of [
    'https://www.google.com/search?q=x',
    'https://google.com/search?q=x',
    'https://www.bing.com/search?q=x',
    'https://search.yahoo.com/search?p=x',
    'https://duckduckgo.com/?q=x',
  ]) {
    assert.ok(USER_SEARCH_FILTERS.some((f) => filterMatches(f, new URL(url))), url);
  }
});
