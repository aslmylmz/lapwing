/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Search engine definitions: SERP URL detection, URL building, and the DOM
 * hints the decoy agent uses to find organic results (and avoid ads).
 *
 * DOM hints are plain strings so they can be posted to the content script.
 * They are hints, not hard requirements: the agent falls back to generic
 * heading-link heuristics when an engine changes its markup.
 */

const GENERIC_DOM = Object.freeze({
  searchBox: 'textarea[name="q"], input[type="search"], input[name="q"], input[name="query"], input[name="p"]',
  form: 'form[role="search"], form[action*="search"]',
  submit: 'button[type="submit"], input[type="submit"]',
  results: 'main, [role="main"], #results, #search, #content',
  resultLink: '',
  adContainers: '[aria-label="Ads"], [aria-label="Sponsored"], [data-ad], .ad, .ads, .sponsored',
  adHosts: [],
  adPathRe: '',
  internalHostRe: '',
  redirector: null,
});

export const BUILTIN_ENGINES = Object.freeze({
  google: Object.freeze({
    id: 'google',
    name: 'Google',
    origin: 'https://www.google.com',
    path: '/search',
    queryParam: 'q',
    hostRe: /^(?:www\.)?google\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/,
    stableParams: ['hl', 'gl', 'client', 'sourceid', 'ie', 'oe', 'channel', 'rls', 'safe', 'lr', 'cr', 'pws'],
    navFilters: [
      { hostContains: '.google.', pathPrefix: '/search' },
      { hostPrefix: 'google.', pathPrefix: '/search' },
    ],
    captchaPathPrefixes: ['/sorry/'],
    consentHosts: ['consent.google.com'],
    dom: Object.freeze({
      searchBox: 'textarea[name="q"], input[name="q"]',
      form: 'form[action="/search"], form[role="search"]',
      submit: 'button[type="submit"], input[type="submit"][name="btnK"]',
      results: '#rso, #search, #center_col',
      resultLink: '#rso a[href]:has(h3), #search a[href]:has(h3)',
      adContainers:
        '#tads, #tadsb, #bottomads, [data-text-ad], [data-pla], .commercial-unit-desktop-top, .commercial-unit-desktop-rhs, [aria-label="Ads"], [aria-label="Sponsored"], [aria-label="Sponsored results"]',
      adHosts: ['googleadservices.com', 'googlesyndication.com', 'doubleclick.net'],
      adPathRe: '^/(?:aclk|pagead)',
      internalHostRe: '(?:^|\\.)google\\.[a-z.]+$|googleusercontent\\.com$|gstatic\\.com$|(?:^|\\.)youtube\\.com$',
      redirector: { pathRe: '^/url$', params: ['q', 'url'] },
    }),
  }),
  bing: Object.freeze({
    id: 'bing',
    name: 'Bing',
    origin: 'https://www.bing.com',
    path: '/search',
    queryParam: 'q',
    hostRe: /^(?:www\.|cn\.)?bing\.com$/,
    stableParams: ['setlang', 'cc', 'mkt', 'form', 'FORM', 'PC', 'ensearch'],
    navFilters: [{ hostSuffix: 'bing.com', pathPrefix: '/search' }],
    captchaPathPrefixes: ['/challenge', '/turing'],
    consentHosts: [],
    dom: Object.freeze({
      searchBox: '#sb_form_q, textarea[name="q"], input[name="q"]',
      form: '#sb_form, form[action="/search"]',
      submit: '#sb_form_go, #search_icon',
      results: '#b_results',
      resultLink: '#b_results li.b_algo h2 a[href]',
      adContainers: 'li.b_ad, .b_ad, .b_adSlug, .b_adTop, .b_adBottom, [data-partnertag], .b_adLastChild',
      adHosts: [],
      adPathRe: '^/aclk',
      internalHostRe: '(?:^|\\.)bing\\.com$|(?:^|\\.)msn\\.com$',
      redirector: { pathRe: '^/ck/a$', params: ['u'], encoding: 'bing-a1' },
    }),
  }),
  yahoo: Object.freeze({
    id: 'yahoo',
    name: 'Yahoo',
    origin: 'https://search.yahoo.com',
    path: '/search',
    queryParam: 'p',
    hostRe: /^(?:[a-z]{2}\.)?search\.yahoo\.com$/,
    stableParams: ['fr', 'fr2', 'ei', 'vc'],
    navFilters: [{ hostSuffix: 'search.yahoo.com', pathPrefix: '/search' }],
    captchaPathPrefixes: [],
    consentHosts: ['consent.yahoo.com', 'guce.yahoo.com'],
    dom: Object.freeze({
      searchBox: '#yschsp, input[name="p"]',
      form: '#sf, form[action*="/search"]',
      submit: 'button[type="submit"], .sbb',
      results: '#web, #main',
      resultLink: '#web .algo h3 a[href], #web .compTitle a[href]',
      adContainers:
        '[class*="searchCenterTopAds"], [class*="searchCenterBottomAds"], [class*="searchRightTopAds"], [class*="searchRightBottomAds"], .ads, [data-ad-label]',
      adHosts: ['ads.yahoo.com'],
      adPathRe: '^/(?:cbclk|rdclks)',
      internalHostRe: '(?:^|\\.)yahoo\\.com$',
      redirector: { hostRe: '^r\\.search\\.yahoo\\.com$', segment: 'RU' },
    }),
  }),
  duckduckgo: Object.freeze({
    id: 'duckduckgo',
    name: 'DuckDuckGo',
    origin: 'https://duckduckgo.com',
    path: '/',
    queryParam: 'q',
    hostRe: /^(?:html\.)?duckduckgo\.com$/,
    stableParams: ['t', 'kl', 'kp', 'ia'],
    navFilters: [{ hostSuffix: 'duckduckgo.com', queryContains: 'q=' }],
    captchaPathPrefixes: [],
    consentHosts: [],
    dom: Object.freeze({
      searchBox: 'input[name="q"]',
      form: '#search_form, form[action="/"], form[role="search"]',
      submit: 'button[type="submit"], #search_button',
      results: '[data-testid="mainline"], .react-results--main, #links',
      resultLink: 'article[data-testid="result"] a[data-testid="result-title-a"][href], #links .result__a[href]',
      adContainers: '[data-testid="ad"], .result--ad, .badge--ad, [data-nrn="ad"]',
      adHosts: [],
      adPathRe: '^/y\\.js',
      internalHostRe: '(?:^|\\.)duckduckgo\\.com$',
      redirector: { pathRe: '^/l/$', params: ['uddg'] },
    }),
  }),
});

/** Turn a custom engine (`urlTemplate` contains %s) into an engine object. */
export function customEngine(def) {
  const probe = new URL(def.urlTemplate.replace('%s', '__TMN__'));
  let queryParam = null;
  for (const [key, value] of probe.searchParams) if (value.includes('__TMN__')) queryParam = key;
  return Object.freeze({
    id: def.id,
    name: def.name,
    custom: true,
    origin: probe.origin,
    path: probe.pathname,
    queryParam,
    urlTemplate: def.urlTemplate,
    hostRe: new RegExp(`^${probe.hostname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
    stableParams: [],
    navFilters: [],
    captchaPathPrefixes: [],
    consentHosts: [],
    dom: GENERIC_DOM,
  });
}

/** All engines the user can target, builtin first. */
export function listEngines(settings) {
  const builtins = Object.values(BUILTIN_ENGINES);
  const customs = (settings?.customEngines ?? []).map((def) => {
    try {
      return customEngine(def);
    } catch {
      return null;
    }
  });
  return [...builtins, ...customs.filter(Boolean)];
}

export function enabledEngines(settings) {
  return listEngines(settings).filter((engine) =>
    engine.custom ? settings.customEngines.find((c) => c.id === engine.id)?.enabled : settings.engines[engine.id],
  );
}

export function getEngine(id, settings) {
  return listEngines(settings).find((engine) => engine.id === id) ?? null;
}

function parse(url) {
  try {
    return url instanceof URL ? url : new URL(url);
  } catch {
    return null;
  }
}

/**
 * If `url` is a results page of a known engine, return { engine, query }.
 * Used both to recognise the user's real searches and to sanity-check
 * where the decoy tab ended up.
 */
export function matchSerp(url, settings) {
  const u = parse(url);
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
  for (const engine of listEngines(settings)) {
    if (!engine.hostRe.test(u.hostname)) continue;
    const pathOk =
      engine.id === 'duckduckgo'
        ? u.pathname === '/' || u.pathname.startsWith('/html')
        : u.pathname === engine.path || u.pathname === `${engine.path}/`;
    if (!pathOk || !engine.queryParam) continue;
    const query = u.searchParams.get(engine.queryParam);
    if (query && query.trim()) return { engine, query };
  }
  return null;
}

export function isCaptchaUrl(engine, url) {
  const u = parse(url);
  if (!u) return false;
  return engine.captchaPathPrefixes.some((prefix) => u.pathname.startsWith(prefix));
}

export function isConsentUrl(engine, url) {
  const u = parse(url);
  return Boolean(u && engine.consentHosts.some((host) => u.hostname === host));
}

const SAFE_PARAM_VALUE = /^[A-Za-z0-9_.\-]{1,40}$/;

/**
 * Learn how this browser talks to an engine from one of the user's own
 * searches: the origin (e.g. a local ccTLD) and a whitelist of stable client
 * parameters. Query-bearing and per-request tokens (q, oq, gs_lp, ei, ved,
 * sxsrf, ...) are never kept, so nothing about the real query is stored.
 */
export function learnProfile(engine, url) {
  const u = parse(url);
  if (!u || engine.custom || !engine.hostRe.test(u.hostname)) return null;
  const params = {};
  for (const name of engine.stableParams) {
    const value = u.searchParams.get(name);
    if (value && SAFE_PARAM_VALUE.test(value)) params[name] = value;
  }
  return { origin: u.origin, params, learnedAt: Date.now() };
}

/** Build a results-page URL as if the query was typed into the address bar. */
export function buildSearchUrl(engine, query, profile) {
  if (engine.custom) {
    return engine.urlTemplate.replace('%s', encodeURIComponent(query).replace(/%20/g, '+'));
  }
  const origin = profile?.origin && engine.hostRe.test(new URL(profile.origin).hostname) ? profile.origin : engine.origin;
  const url = new URL(engine.path, origin);
  url.searchParams.set(engine.queryParam, query);
  for (const [name, value] of Object.entries(profile?.params ?? {})) {
    if (engine.stableParams.includes(name) && SAFE_PARAM_VALUE.test(value)) url.searchParams.set(name, value);
  }
  if (engine.id === 'duckduckgo' && !url.searchParams.has('ia')) url.searchParams.set('ia', 'web');
  return url.toString();
}

/** Resolve a result href through an engine's click-tracking redirector. */
export function decodeResultHref(engine, href) {
  const u = parse(href);
  if (!u) return null;
  const r = engine.dom.redirector;
  if (r) {
    if (r.segment && r.hostRe && new RegExp(r.hostRe).test(u.hostname)) {
      const match = u.pathname.match(new RegExp(`/${r.segment}=([^/]+)`));
      if (match) return parse(safeDecode(match[1]))?.toString() ?? null;
    }
    if (r.pathRe && new RegExp(r.pathRe).test(u.pathname) && engine.hostRe.test(u.hostname)) {
      for (const param of r.params ?? []) {
        const value = u.searchParams.get(param);
        if (!value) continue;
        if (r.encoding === 'bing-a1' && value.startsWith('a1')) {
          const decoded = base64UrlDecode(value.slice(2));
          if (decoded) return parse(decoded)?.toString() ?? null;
        } else {
          return parse(value)?.toString() ?? null;
        }
      }
    }
  }
  return u.toString();
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function base64UrlDecode(text) {
  try {
    const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    return decodeURIComponent(
      Array.from(atob(padded), (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''),
    );
  } catch {
    return null;
  }
}

/** webNavigation URL filters that cover every builtin engine's SERP. */
export const USER_SEARCH_FILTERS = Object.freeze(Object.values(BUILTIN_ENGINES).flatMap((e) => e.navFilters));
