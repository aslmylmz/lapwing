import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  DEFAULT_QUERY_BLOCKLIST,
  sanitizeSettings,
  mergePatch,
  compileBlocklist,
  hostMatches,
  normalizeHost,
  slugify,
  sanitizeCustomEngine,
} from '../extension/lib/settings.js';
import { personaFromSeeds } from '../extension/lib/queryEngine.js';

test('garbage in, valid defaults out, never throws', () => {
  for (const raw of [undefined, null, 42, 'x', [], [1, 2], { enabled: 'yes' }, { shield: [] }, { dwell: 'long' }]) {
    const s = sanitizeSettings(raw);
    assert.equal(s.enabled, false);
    assert.equal(s.intensity, 'balanced');
    assert.deepEqual(s.shield, DEFAULT_SETTINGS.shield);
  }
  const deep = sanitizeSettings({ engines: { google: 'no', bing: false, evil: true }, shield: { categories: { ads: 0, social: false } } });
  assert.equal(deep.engines.google, true, 'non-boolean ignored');
  assert.equal(deep.engines.bing, false);
  assert.equal('evil' in deep.engines, false, 'unknown engines dropped');
  assert.equal(deep.shield.categories.ads, true);
  assert.equal(deep.shield.categories.social, false);
});

test('defaults: decoys are opt-in, Guard is on, the decoy tab is a poisoning target', () => {
  assert.equal(DEFAULT_SETTINGS.enabled, false);
  assert.equal(DEFAULT_SETTINGS.shield.enabled, true);
  assert.equal(DEFAULT_SETTINGS.shield.consent, true);
  assert.equal(DEFAULT_SETTINGS.shield.poisonDecoyTab, true);
  assert.deepEqual(DEFAULT_SETTINGS.dwell, { min: 8, max: 45 });
  assert.ok(Object.isFrozen(DEFAULT_SETTINGS));
});

test('"Genuine clicks and keys" is off until it is switched on', () => {
  assert.equal(sanitizeSettings({}).realInput, false);
  assert.equal(sanitizeSettings({ realInput: 'yes' }).realInput, false);
  assert.equal(sanitizeSettings({ realInput: true }).realInput, true);
});

test('numeric fields are clamped and dwell stays ordered', () => {
  const s = sanitizeSettings({ dwell: { min: 200, max: 4 }, debug: { timeScale: 0 }, intensity: 'ludicrous' });
  assert.ok(s.dwell.min < s.dwell.max);
  assert.ok(s.dwell.min >= 3 && s.dwell.max <= 300);
  assert.equal(s.debug.timeScale, 0.02);
  assert.equal(s.intensity, 'balanced');
  assert.equal(sanitizeSettings({ debug: { timeScale: 7 } }).debug.timeScale, 1);
  assert.equal(sanitizeSettings({ intensity: 'aggressive' }).intensity, 'aggressive');
  const personas = sanitizeSettings({ personas: { espresso: { weight: 99 }, 'Bad Id!': { weight: 1 } } }).personas;
  assert.deepEqual(personas, { espresso: { enabled: true, weight: 4 } });
});

test('custom engines need %s and an http(s) URL', () => {
  assert.equal(sanitizeCustomEngine({ name: 'X', urlTemplate: 'https://x.test/search' }), null);
  assert.equal(sanitizeCustomEngine({ name: 'X', urlTemplate: 'javascript:alert(%s)' }), null);
  assert.equal(sanitizeCustomEngine({ name: '', urlTemplate: 'https://x.test/?q=%s' }), null);
  const ok = sanitizeCustomEngine({ name: 'Ecosia Search', urlTemplate: 'https://www.ecosia.org/search?q=%s' });
  assert.deepEqual(ok, { id: 'custom-ecosia-search', name: 'Ecosia Search', urlTemplate: 'https://www.ecosia.org/search?q=%s', enabled: true });
  const s = sanitizeSettings({ customEngines: [ok, ok, { name: 'bad' }] });
  assert.equal(s.customEngines.length, 1, 'duplicates and invalid entries dropped');
});

test('custom personas are validated', () => {
  const good = personaFromSeeds({ name: 'Bikes', seeds: ['gravel bike', 'bike tires'] });
  const bad = { id: 'BAD ID', name: '', topics: [] };
  const s = sanitizeSettings({ customPersonas: [good, bad, good] });
  assert.deepEqual(s.customPersonas.map((p) => p.id), ['custom-bikes']);
});

test('lists are normalised: hosts lowercased, www and URLs stripped, junk dropped', () => {
  const s = sanitizeSettings({
    clickDenylist: ['WWW.Example.COM', 'https://news.site.org/path?q=1', 'not a host', 'localhost', 'example.com'],
    shield: { allowlist: ['Bank.example', 'http://www.shop.test/', 42], showBanners: ['https://www.News.example/a', 'news.example', 'nodot'] },
    queryBlocklist: ['  Foo ', 'foo', 'bar*'],
  });
  assert.deepEqual(s.clickDenylist, ['example.com', 'news.site.org']);
  assert.deepEqual(s.shield.allowlist, ['bank.example', 'shop.test']);
  assert.deepEqual(s.shield.showBanners, ['news.example']);
  assert.equal(s.shield.hideBanners, true, 'banners without a way to refuse are hidden by default');
  assert.equal(sanitizeSettings({ shield: { hideBanners: 'no' } }).shield.hideBanners, true);
  assert.equal(sanitizeSettings({ shield: { hideBanners: false } }).shield.hideBanners, false);
  assert.deepEqual(s.queryBlocklist, ['foo', 'bar*']);
  assert.equal(normalizeHost('https://user@sub.Example.org:8443/x'), 'sub.example.org');
  assert.equal(normalizeHost('nodot'), null);
  assert.equal(normalizeHost(null), null);
});

test('mergePatch merges objects and replaces arrays', () => {
  const base = { a: 1, nested: { x: 1, y: 2 }, list: [1, 2, 3] };
  const out = mergePatch(base, { nested: { y: 5 }, list: [9] });
  assert.deepEqual(out, { a: 1, nested: { x: 1, y: 5 }, list: [9] });
  assert.deepEqual(base.nested, { x: 1, y: 2 }, 'input not mutated');
  assert.equal(mergePatch(base, null), base);
});

test('the blocklist matches whole words, prefixes and multi-word terms only', () => {
  const blocked = compileBlocklist(['kill', 'bomb*', 'self harm', 'c++']);
  assert.equal(blocked('how to kill weeds'), true);
  assert.equal(blocked('skill tree'), false, 'no substring matches');
  assert.equal(blocked('bombing raid'), true);
  assert.equal(blocked('abomb'), false);
  assert.equal(blocked('self  harm'), true);
  assert.equal(blocked('learn c++ fast'), true, 'regex metacharacters are escaped');
  assert.equal(blocked('KILL'), true, 'case-insensitive');
  assert.equal(compileBlocklist([])('anything'), false);

  const defaults = compileBlocklist(DEFAULT_QUERY_BLOCKLIST);
  for (const q of ['early pregnancy signs', 'cancer treatment', 'payday loans near me', 'symptoms of flu']) assert.equal(defaults(q), true, q);
  for (const q of ['best espresso grinder 2026', 'fern spore propagation', 'cap rate by market']) assert.equal(defaults(q), false, q);
});

test('host matching covers subdomains but not lookalikes', () => {
  assert.equal(hostMatches('www.linkedin.com', ['linkedin.com']), true);
  assert.equal(hostMatches('de.linkedin.com', ['linkedin.com']), true);
  assert.equal(hostMatches('notlinkedin.com', ['linkedin.com']), false);
  assert.equal(hostMatches('', ['linkedin.com']), false);
  assert.equal(slugify('Café Déjà Vu!'), 'cafe-deja-vu');
  assert.equal(slugify('!!!', 'p-'), 'p-item');
});
