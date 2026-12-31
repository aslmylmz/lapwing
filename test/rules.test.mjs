import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve } from 'node:path';
import { installMock } from './helpers/chrome-mock.mjs';
import { buildRulesets, RULESET_IDS, PRIORITY } from '../tools/rules.mjs';
import { manifestFor, GECKO_ID } from '../tools/manifest.mjs';
import { TRACKERS, TRACKING_PARAMS, RESOURCE_TYPES } from '../extension/data/trackers.js';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../extension/lib/settings.js';
import { RULESETS, desiredRulesets, desiredScripts, allowlistRule, setDecoyTab } from '../extension/lib/shield.js';

const EXT = fileURLToPath(new URL('../extension/', import.meta.url));
const manifest = JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8'));
const rulesets = buildRulesets();
const HOST_RE = /^(?=.{1,253}$)(?!-)([a-z0-9-]{1,63}\.)+[a-z0-9-]{2,63}$/;

test('committed rule files match the tracker data (run `npm run rules` after editing)', () => {
  for (const [name, rules] of Object.entries(rulesets)) {
    const file = join(EXT, 'rules', `${name}.json`);
    assert.ok(existsSync(file), `missing rules/${name}.json`);
    assert.equal(readFileSync(file, 'utf8'), `${JSON.stringify(rules, null, 2)}\n`, `rules/${name}.json is stale`);
  }
  assert.deepEqual(Object.keys(rulesets).sort(), [...RULESET_IDS].sort());
  assert.deepEqual([...RULESET_IDS].sort(), [...RULESETS].sort(), 'shield.js and the rule generator agree');
});

test('rules are well-formed: unique ids, third-party blocking only, valid domains', () => {
  for (const [name, rules] of Object.entries(rulesets)) {
    const ids = rules.map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length, `${name}: duplicate ids`);
    assert.ok(ids.every((id) => Number.isInteger(id) && id >= 1), `${name}: ids are positive integers`);
    for (const rule of rules) {
      assert.ok(['block', 'redirect', 'modifyHeaders'].includes(rule.action.type), `${name}: ${rule.action.type}`);
      if (rule.action.type !== 'block') continue;
      assert.equal(rule.condition.domainType, 'thirdParty', `${name}#${rule.id} must be third-party only`);
      assert.equal(rule.condition.resourceTypes?.includes('main_frame') ?? false, false, 'never blocks a page the user opens');
      for (const domain of rule.condition.requestDomains ?? []) {
        assert.match(domain, HOST_RE, `${name}: bad domain "${domain}"`);
        assert.equal(domain.startsWith('www.'), false, domain);
      }
      if (rule.condition.urlFilter) assert.match(rule.condition.urlFilter, /^\|\|[^\s]+$/, rule.condition.urlFilter);
    }
  }
});

test('no domain is listed twice, and site-critical services are never blocked', () => {
  const owner = new Map();
  for (const [category, { domains }] of Object.entries(TRACKERS)) {
    for (const d of domains) {
      assert.equal(owner.has(d), false, `${d} is in both ${owner.get(d)} and ${category}`);
      owner.set(d, category);
    }
  }
  const protectedHosts = [
    // consent platforms: needed to record the rejection
    'cdn.cookielaw.org', 'geolocation.onetrust.com', 'consent.cookiebot.com', 'consentcdn.cookiebot.com',
    'sdk.privacy-mgmt.com', 'cdn.privacy-mgmt.com', 'sdk.didomi.io', 'app.usercentrics.eu', 'web.cmp.usercentrics.eu',
    'consent.trustarc.com', 'cdn.consentmanager.net', 'quantcast.mgr.consensu.org', 'cmp.inmobi.com', 'cdn-cookieyes.com',
    'cs.iubenda.com', 'app.termly.io', 'cmp.osano.com',
    // anti-fraud and CAPTCHAs: logins and checkouts depend on them
    'h.online-metrix.net', 'mpsnare.iesnare.com', 'client.perimeterx.net', 'js.datadome.co', 'www.recaptcha.net',
    'js.hcaptcha.com', 'challenges.cloudflare.com',
    // site code
    'assets.adobedtm.com', 'tags.tiqcdn.com', 'cdn.optimizely.com', 'platform.twitter.com', 'cdn.jsdelivr.net', 'unpkg.com',
    'www.gstatic.com', 'fonts.googleapis.com', 'ajax.googleapis.com', 'maps.googleapis.com', 'www.youtube.com',
  ];
  const blockedDomains = [...owner.keys()];
  for (const host of protectedHosts) {
    const hit = blockedDomains.find((d) => host === d || host.endsWith(`.${d}`));
    assert.equal(hit, undefined, `${host} would be blocked by ${hit}`);
  }
  // Filters are narrow: the reCAPTCHA path on google.com is not caught by the ads filters.
  const filters = Object.values(TRACKERS).flatMap((c) => c.filters);
  const simple = (filter, url) => {
    const body = filter.replace(/^\|\|/, '').replace(/\^$/, '');
    const u = new URL(url);
    return `${u.hostname}${u.pathname}`.replace(/^www\./, '').startsWith(body.replace(/^www\./, ''));
  };
  assert.equal(filters.some((f) => simple(f, 'https://www.google.com/recaptcha/api.js')), false);
  assert.ok(filters.some((f) => simple(f, 'https://www.facebook.com/tr?id=1&ev=PageView')));
});

test('tracking-parameter stripping targets only known parameters', () => {
  const rules = rulesets.params;
  assert.equal(rules.length, TRACKING_PARAMS.length, 'one rule per parameter');
  // Minimal model of the urlFilter syntax used here: "^" matches a separator,
  // i.e. anything but a letter, digit, "_", "-", "." or "%".
  const matches = (filter, url) => {
    const body = filter.slice(1);
    for (let i = url.indexOf(body); i >= 0; i = url.indexOf(body, i + 1)) {
      if (i > 0 && !/[A-Za-z0-9_\-.%]/.test(url[i - 1])) return true;
    }
    return false;
  };
  for (const rule of rules) {
    assert.deepEqual(rule.action.redirect.transform.queryTransform.removeParams, [...TRACKING_PARAMS]);
    assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
    assert.match(rule.condition.urlFilter, /^\^[a-z_]+=$/);
    assert.equal(rule.condition.regexFilter, undefined, 'no regex rules (Chrome caps their size)');
  }
  const hit = (url) => rules.some((r) => matches(r.condition.urlFilter, url));
  assert.ok(hit('https://shop.example/item?id=3&utm_source=news&utm_medium=email'));
  assert.ok(hit('https://site.example/?gclid=abc'));
  assert.ok(hit('https://site.example/?a=1&__s=x'));
  assert.equal(hit('https://site.example/?notutm_source=1&q=utm_source'), false);
  assert.equal(hit('https://site.example/page?id=7&ref=keep'), false);
});

test('priorities: GPC above every allow rule, allow rules above blocking', async () => {
  const [gpc] = rulesets.gpc;
  assert.deepEqual(gpc.action.requestHeaders, [{ header: 'Sec-GPC', operation: 'set', value: '1' }]);
  assert.deepEqual(gpc.condition.resourceTypes, [...RESOURCE_TYPES]);
  const mock = installMock();
  await setDecoyTab(5, sanitizeSettings({}));
  const decoy = mock.declarativeNetRequest.state.session[0];
  assert.equal(decoy.priority, PRIORITY.decoy);
  assert.deepEqual(decoy.condition.resourceTypes, [...RESOURCE_TYPES], 'shield.js and trackers.js list the same types');
  assert.equal(allowlistRule(['a.example']).priority, PRIORITY.allowlist);
  assert.ok(gpc.priority > PRIORITY.decoy && PRIORITY.decoy > PRIORITY.allowlist);
  for (const rule of rulesets.surrogates) assert.ok(rule.priority > PRIORITY.block, 'surrogates beat the GA/GTM block rules');
  for (const name of Object.keys(TRACKERS)) for (const rule of rulesets[name]) assert.ok(rule.priority < PRIORITY.allowlist);
});

test('the manifest references files that exist', () => {
  const ids = manifest.declarative_net_request.rule_resources.map((r) => r.id);
  assert.deepEqual(ids, [...RULESET_IDS]);
  for (const r of manifest.declarative_net_request.rule_resources) assert.ok(existsSync(join(EXT, r.path)), r.path);
  const enabled = manifest.declarative_net_request.rule_resources.filter((r) => r.enabled).map((r) => r.id).sort();
  assert.deepEqual(enabled, [...desiredRulesets(DEFAULT_SETTINGS.shield)].sort(), 'static defaults match default settings');
  const files = [
    manifest.background.service_worker,
    ...manifest.background.scripts,
    manifest.action.default_popup,
    manifest.options_ui.page,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.web_accessible_resources.flatMap((w) => w.resources),
    ...rulesets.surrogates.map((r) => r.action.redirect.extensionPath.replace(/^\//, '')),
    ...desiredScripts(DEFAULT_SETTINGS).flatMap((s) => s.js),
    'content/engagement.js',
    'pages/idle.html',
  ];
  for (const f of files) assert.ok(existsSync(join(EXT, f)), f);
});

test('extension pages and modules only reference local files that exist', () => {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  const all = walk(EXT);
  for (const file of all.filter((f) => f.endsWith('.html'))) {
    const html = readFileSync(file, 'utf8');
    for (const [, ref] of html.matchAll(/<(?:script|link|img)\b[^>]*\b(?:src|href)="([^"]+)"/g)) {
      assert.doesNotMatch(ref, /^(?:https?:)?\/\//, `${file}: remote resource ${ref}`);
      assert.ok(existsSync(resolve(dirname(file), ref.split(/[?#]/)[0])), `${file}: missing ${ref}`);
    }
    assert.doesNotMatch(html, /\son[a-z]+="/, `${file}: inline event handler (blocked by the CSP)`);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>\s*\S/, `${file}: inline script (blocked by the CSP)`);
  }
  for (const file of all.filter((f) => f.endsWith('.js'))) {
    const js = readFileSync(file, 'utf8');
    for (const [, spec] of js.matchAll(/^\s*(?:import|export)\s[^'";()=]*?\bfrom\s+['"]([^'"]+)['"]/gm)) {
      assert.ok(spec.startsWith('.'), `${file}: bare import ${spec}`);
      assert.ok(existsSync(resolve(dirname(file), spec)), `${file}: missing import ${spec}`);
    }
    assert.doesNotMatch(js, /\beval\s*\(|new Function\s*\(/, `${file}: dynamic code`);
  }
});

test('permissions stay minimal and the CSP strict', () => {
  // "debugger" is in for "Genuine clicks and keys" (lib/realInput.js), an option that is off until chosen:
  // Chrome does not let it be asked for later.
  const forbidden = ['<all_urls>', 'management', 'nativeMessaging', 'webRequestBlocking', 'downloads', 'cookies', 'proxy', 'clipboardRead'];
  for (const p of forbidden) assert.equal(manifest.permissions.includes(p), false, p);
  // Asked for when first used: cookies by the cookie wipe, privacy by Settings › Google › In this browser.
  assert.deepEqual(manifest.optional_permissions, ['cookies', 'privacy']);
  assert.equal(manifest.incognito, 'not_allowed');
  assert.doesNotMatch(manifest.content_security_policy.extension_pages, /unsafe|https?:|\*/);
  assert.equal(manifest.manifest_version, 3);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.version, manifest.version);
});

test('per-browser manifests', () => {
  const chrome = manifestFor('chrome', manifest);
  assert.deepEqual(chrome.background, { service_worker: 'background.js', type: 'module' });
  assert.equal(chrome.browser_specific_settings, undefined);
  assert.equal(chrome.update_url, undefined, 'only the signed CRX checks for updates');

  const firefox = manifestFor('firefox', manifest);
  assert.equal(firefox.update_url, undefined);
  assert.deepEqual(firefox.background, { scripts: ['background.js'], type: 'module' });
  assert.equal(firefox.minimum_chrome_version, undefined);
  for (const p of ['tabGroups', 'debugger']) {
    assert.ok(chrome.permissions.includes(p), p);
    assert.equal(firefox.permissions.includes(p), false, `${p} is not in Firefox`);
  }
  for (const p of ['contextualIdentities', 'cookies', 'sessions', 'dns', 'webRequestBlocking']) assert.ok(firefox.permissions.includes(p), p);
  for (const p of ['dns', 'webRequestBlocking']) assert.equal(chrome.permissions.includes(p), false, `${p} is Firefox-only`);
  assert.equal(firefox.optional_permissions, undefined, 'cookies is required in Firefox, and privacy is for Chromium’s own switches');
  assert.equal(firefox.browser_specific_settings.gecko.id, GECKO_ID);
  assert.deepEqual(firefox.browser_specific_settings.gecko.data_collection_permissions, { required: ['none'] });
  assert.equal('use_dynamic_url' in firefox.web_accessible_resources[0], false);
  assert.ok('use_dynamic_url' in manifest.web_accessible_resources[0], 'source manifest untouched');
});
