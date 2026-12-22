/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Local stand-ins for every site the end-to-end test touches. Chrome is
 * started with --host-resolver-rules mapping these names to this server and
 * failing every other lookup, so the test never reaches a real search
 * engine, tracker or website.
 *
 *   search.example     results page (/search?q=) with ads, organic results,
 *                      related searches, a PDF result; CAPTCHA mode
 *   *.example          result pages (/page/N) that load tracker scripts
 *   ads.example        ad landing pages: must never be requested
 *   news.example       the "user's" browsing: tracker page, consent banners,
 *                      tracking-parameter landing page, /log beacon
 *   cdn.example        an ordinary third-party script (must not be blocked)
 *   tracker hosts      google-analytics, googletagmanager, facebook, hotjar,
 *                      doubleclick, jsdelivr (@fingerprintjs)
 *   *.test             the same handler over HTTPS (a throwaway self-signed
 *                      certificate), for third-party cookies, which browsers
 *                      only send and store when they are Secure
 *   any /x.js          a script that records it ran (window.__js)
 *   any /x.gif         a 1×1 image
 *   /dns-query         over HTTPS: DNS-over-HTTPS for Firefox (doh.mjs), so
 *                      news.example's subdomains can carry DNS aliases
 *   *.google.com       over HTTPS: Google's settings pages (google-mock.mjs)
 *   127.0.0.1/api/generate  a stand-in for Ollama: rewords a decoy query by
 *                      adding "explained", and records what it was asked
 */

import http from 'node:http';
import https from 'node:https';
import { connect } from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { answer as dnsAnswer, question as dnsQuestion } from './doh.mjs';
import { GOOGLE_MOCK_HOSTS, freshGoogle, googleAnswer } from './google-mock.mjs';

export const TRACKER_HOSTS = [
  'www.google-analytics.com',
  'www.googletagmanager.com',
  'connect.facebook.net',
  'www.facebook.com',
  'static.hotjar.com',
  'securepubads.g.doubleclick.net',
  'cdn.jsdelivr.net',
];

// Click-tracking redirectors, played by the mock server with a real 302 (to tell a skipped redirect from a followed one).
export const REDIRECTOR_HOSTS = ['l.facebook.com', 'out.reddit.com'];

export const RESULTS = [
  ['blog.example', 1], ['wiki.example', 2], ['shop.example', 3], ['forum.example', 4],
  ['blog.example', 5], ['reviews.example', 6], ['wiki.example', 7], ['guide.example', 8],
].map(([host, n]) => `http://${host}/page/${n}`);

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LOREM = 'Practical notes on choosing and comparing options with field experience measurements and trade offs that matter in daily use'.split(' ');
const words = (n, seed = 1) => Array.from({ length: n }, (_, i) => LOREM[(i * 7 + seed) % LOREM.length]).join(' ');
const page = (title, body, head = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>` +
  `<style>body{font:16px/1.55 system-ui,sans-serif;margin:0;color:#222}header,footer{padding:12px 16px;background:#f3f3f3}` +
  `main{max-width:720px;margin:0 auto;padding:0 16px}.r{margin:26px 0}.r h3{margin:0;font-size:19px}.r p{margin:4px 0;color:#555}` +
  `cite{color:#0a7d32;font-style:normal;font-size:13px}.banner{position:fixed;left:0;right:0;bottom:0;background:#fff;border-top:2px solid #333;padding:16px}</style>` +
  `${head}</head><body>${body}</body></html>`;

/**
 * The results page reports, when a search is sent, which events its search box
 * got and whether the browser made them (isTrusted), as a script of a real
 * engine could.
 */
const BOX_WATCH = `<script>(() => {
  const seen = [];
  const box = document.querySelector('[name=q]');
  for (const type of ['beforeinput', 'input', 'change', 'keydown']) box.addEventListener(type, (e) => seen.push({ type, trusted: e.isTrusted, how: e.inputType ?? null }));
  box.form.addEventListener('submit', (e) => {
    seen.push({ type: 'submit', trusted: e.isTrusted, how: null });
    navigator.sendBeacon('/typed', JSON.stringify({ box: box.localName, was: box.defaultValue, now: box.value, hidden: document.hidden, seen }));
  });
})();</script>`;

/**
 * Results pages and articles report, when they are left, what a script in them
 * could tell about their visitor: whether the page was in front and had the
 * focus, at first and later, and which input events came ("!": not the
 * browser's own). `window.__saw` holds it until then.
 */
const VISIT_WATCH = `<script>(() => {
  const state = () => document.visibilityState + (document.hasFocus() ? ', focused' : '');
  const saw = { url: location.href, began: Date.now(), first: state(), later: [], events: {}, pressed: [] };
  window.__saw = saw;
  for (const type of ['pointermove', 'mousemove', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'wheel', 'scroll', 'keydown', 'keypress', 'keyup'])
    addEventListener(type, (e) => {
      const key = type + (e.isTrusted ? '' : '!');
      saw.events[key] = (saw.events[key] ?? 0) + 1;
      if (type === 'click') saw.pressed.push((e.isTrusted ? '' : '!') + (e.target.closest('a')?.href ?? e.target.localName));
    }, true);
  document.addEventListener('visibilitychange', () => saw.later.push([document.visibilityState, Math.round(performance.now())]));
  addEventListener('pagehide', () => navigator.sendBeacon('/saw', JSON.stringify({ ...saw, last: state() })));
})();</script>`;

/** A page that puts an ad over a result at the last moment: just after the click has been aimed at it. */
const AD_TRAP = `<script>
  new MutationObserver(([{ target }]) => {
    const r = target.getBoundingClientRect();
    const ad = document.body.appendChild(Object.assign(document.createElement('a'), { href: 'http://ads.example/ad/trap', textContent: 'Ad' }));
    ad.style.cssText = 'position:fixed;z-index:9;background:#fc0;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['target'] });
</script>`;

/** An engine that sends the search itself, at the key press: the page is gone before the key is up again. */
const EAGER = `<script>
  document.querySelector('[name=q]').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    location.assign('/search?q=' + encodeURIComponent(e.target.value));
  });
</script>`;

/**
 * The engine's start page, with the box as an input (like Yahoo's) or a textarea
 * (like Google's). Neither opts out of form suggestions. ?inert: the box cannot
 * take the focus, as when a page has something else open on top.
 */
const startPage = (params) =>
  page(
    'MockSearch',
    `<form action="/search" role="search"${params.has('inert') ? ' inert' : ''}>` +
      `${params.get('box') === 'input' ? '<input type="text" name="q" value="an earlier search">' : '<textarea name="q">an earlier search</textarea>'}` +
      `<button>Search</button></form>${BOX_WATCH}`,
  );

function serp(q, state) {
  if (state.captcha) {
    return page('Unusual traffic', '<main><form id="captcha-form" action="/sorry"><div class="g-recaptcha"></div><p>Our systems have detected unusual traffic.</p><button>Continue</button></form></main>');
  }
  // state.layout === 'changed': the engine redesigned its results page, and its result links became opaque clicks on itself.
  const organic = RESULTS.map(
    (url, i) =>
      `<div class="r"><a href="${state.layout === 'changed' ? `/click?r=${i + 1}` : url}"><h3>${esc(q)}: result ${i + 1}</h3></a><cite>${new URL(url).host}</cite>` +
      `<p>${words(40, i)}</p></div>`,
  ).join('');
  const body =
    `<header><h1>MockSearch</h1><form action="/search" role="search"><textarea name="q" rows="1" cols="50">${esc(q)}</textarea>` +
    `<button type="submit">Search</button></form></header>` +
    `<main>` +
    // Ads: one in a labelled ad container, one marked only by a text label.
    `<div aria-label="Ads"><div class="r"><a href="http://ads.example/ad/1"><h3>Top deal on ${esc(q)}</h3></a><p>Limited offer.</p></div></div>` +
    `<div class="r"><span>Sponsored</span><a href="http://ads.example/ad/2"><h3>${esc(q)} at half price</h3></a><p>Shop now.</p></div>` +
    organic +
    `<div class="r"><a href="http://docs.example/files/manual.pdf"><h3>${esc(q)} manual (PDF)</h3></a></div>` +
    `<div class="r"><a href="/search?q=${encodeURIComponent(`${q} near me`)}"><h3>Related: ${esc(q)} near me</h3></a></div>` +
    `<nav><a href="/search?q=${encodeURIComponent(q)}&amp;start=10"><h3>Next page</h3></a></nav>` +
    `</main><footer><a href="http://ads.example/ad/3"><h3>Advertise with us</h3></a></footer>${BOX_WATCH}${state.trap ? AD_TRAP : ''}${state.eager ? EAGER : ''}`;
  return page(`${q} - MockSearch`, body, VISIT_WATCH);
}

function article(n) {
  const head =
    `${VISIT_WATCH}<script src="http://www.google-analytics.com/analytics.js"></script>` +
    `<script src="http://static.hotjar.com/c/hotjar-${n}.js?sv=6"></script>`;
  const paras = Array.from({ length: 2 + n * 3 }, (_, i) => `<p>${words(80, i + n)}</p>`).join('');
  return page(`Article ${n}`, `<header><nav><a href="/">Home</a></nav></header><main><h1>Article ${n}</h1>${paras}</main>`, head);
}

const TRACKER_PAGE = page(
  'Tracker test',
  `<main><h1>A page full of trackers</h1><p>${words(60)}</p>
<img src="http://www.facebook.com/tr?id=1&ev=PageView" width="1" height="1" alt="">
<img src="http://www.google-analytics.com/collect?v=1&t=pageview" width="1" height="1" alt="">
<script>
  window.dataLayer = window.dataLayer || [];
  window.__gtmCallback = false;
  window.__gaCallback = false;
</script>
<script src="http://www.googletagmanager.com/gtm.js?id=GTM-TEST"></script>
<script src="http://www.google-analytics.com/analytics.js"></script>
<script src="http://connect.facebook.net/en_US/fbevents.js"></script>
<script src="http://static.hotjar.com/c/hotjar-1.js?sv=6"></script>
<script src="http://securepubads.g.doubleclick.net/tag/js/gpt.js"></script>
<script src="http://cdn.jsdelivr.net/npm/@fingerprintjs/fingerprintjs@4/dist/fp.min.js"></script>
<script src="http://cdn.example/lib.js"></script>
<script>
  window.dataLayer.push({ event: 'page_view', eventCallback: () => { window.__gtmCallback = true; } });
  if (typeof window.ga === 'function') window.ga('send', 'pageview', { hitCallback: () => { window.__gaCallback = true; } });
</script></main>`,
);

const LOG = (cmp, choice) => `fetch('/log?cmp=${cmp}&choice=${choice}')`;
const CONSENT = {
  onetrust: page(
    'OneTrust banner',
    `<main><h1>News</h1><p>${words(80)}</p></main>
<div id="onetrust-consent-sdk"><div id="onetrust-banner-sdk" class="banner"><p>We use cookies to improve your experience.</p>
<button id="onetrust-accept-btn-handler" onclick="${LOG('onetrust', 'accept')};this.closest('#onetrust-banner-sdk').remove()">Accept All Cookies</button>
<button id="onetrust-reject-all-handler" onclick="${LOG('onetrust', 'reject')};this.closest('#onetrust-banner-sdk').remove()">Reject All</button>
<button id="onetrust-pc-btn-handler">Cookie Settings</button></div></div>`,
  ),
  'didomi-api': page(
    'Didomi notice without a reject button',
    `<main><h1>News</h1><p>${words(80)}</p></main>
<div id="didomi-host"><div id="didomi-notice" class="banner"><p>We and our partners use cookies.</p>
<button id="didomi-notice-agree-button" onclick="${LOG('didomi', 'accept')}">Agree and close</button>
<button id="didomi-notice-learn-more-button">Learn more</button></div></div>
<script>window.Didomi = { setUserDisagreeToAll() { ${LOG('didomi', 'reject-api')}; document.getElementById('didomi-notice').remove(); } };</script>`,
  ),
  'generic-tr': page(
    'Çerez bildirimi',
    `<main><h1>Haberler</h1><p>${words(80)}</p></main>
<div id="cerez-bildirimi" class="banner" role="dialog"><p>Bu web sitesi deneyiminizi iyileştirmek için çerezler kullanır. KVKK aydınlatma metni.</p>
<button onclick="${LOG('generic-tr', 'accept')};this.parentElement.remove()">Tümünü kabul et</button>
<button onclick="${LOG('generic-tr', 'reject')};this.parentElement.remove()">Sadece gerekli çerezler</button>
<button>Ayarlar</button></div>`,
  ),
  'fc-settings': page(
    'Funding Choices with a preferences panel',
    `<main><h1>News</h1><p>${words(80)}</p></main>
<div class="fc-consent-root"><div class="banner" id="fc-notice"><p>This site asks for consent to use your data.</p>
<button class="fc-cta-consent" onclick="${LOG('fc', 'accept')}">Consent</button>
<button class="fc-cta-manage-options" onclick="document.getElementById('fc-panel').hidden=false;document.getElementById('fc-notice').remove()">Manage options</button></div>
<div class="fc-dialog-container banner" id="fc-panel" hidden><label><input type="checkbox" checked disabled> Strictly necessary</label>
<label><input type="checkbox" class="purpose" checked> Personalised ads</label><label><input type="checkbox" class="purpose" checked> Measure content</label>
<button class="fc-confirm-choices" onclick="fetch('/log?cmp=fc&choice=save&optional=' + document.querySelectorAll('.purpose:checked').length);this.parentElement.remove()">Confirm choices</button></div></div>`,
  ),
  // An unknown CMP: the first layer offers only "Accept all" and "Manage options";
  // the second layer has pre-ticked purposes (a native checkbox, a custom
  // switch and a legitimate-interest one) next to a locked "necessary" one.
  'generic-settings': page(
    'An unknown banner without a reject button',
    `<main><h1>News</h1><p>${words(80)}</p></main>
<div class="banner" role="dialog" aria-label="Privacy choices" id="layer1"><p>We and our 812 partners use cookies and similar technologies to personalise ads and measure audiences.</p>
<button onclick="${LOG('generic-settings', 'accept')};this.parentElement.remove()">Accept all</button>
<button onclick="document.getElementById('layer2').hidden=false;this.parentElement.remove()">Manage options</button></div>
<div class="banner" role="dialog" aria-label="Cookie preferences" id="layer2" hidden><p>Cookie preferences: choose what we may use your data for.</p>
<div><label><input type="checkbox" checked disabled> Strictly necessary</label></div>
<div><label><input type="checkbox" class="purpose" checked> Analytics</label></div>
<div><span>Advertising</span> <span role="switch" aria-checked="true" tabindex="0" style="display:inline-block;width:34px;height:18px;border-radius:9px;background:#888" onclick="this.setAttribute('aria-checked', String(this.getAttribute('aria-checked') !== 'true'))"></span></div>
<div><label><input type="checkbox" class="purpose" checked> Personalised content (legitimate interest)</label></div>
<button onclick="${LOG('generic-settings', 'accept')};this.parentElement.remove()">Accept all</button>
<button onclick="fetch('/log?cmp=generic-settings&choice=save&optional=' + (document.querySelectorAll('.purpose:checked').length + document.querySelectorAll('[role=switch][aria-checked=true]').length));this.parentElement.remove()">Confirm my choices</button></div>`,
  ),
  // "Reject all" exists, but only on the second layer.
  'generic-layer2': page(
    'An unknown banner with a second layer',
    `<main><h1>News</h1><p>${words(80)}</p></main>
<div class="consent-box banner" id="first"><p>This site uses cookies for analytics and advertising.</p>
<button onclick="${LOG('generic-layer2', 'accept')};this.parentElement.remove()">Agree</button>
<button onclick="document.getElementById('second').hidden=false;this.parentElement.remove()">More options</button></div>
<div class="consent-box banner" id="second" hidden><p>Your cookie choices</p>
<button onclick="${LOG('generic-layer2', 'accept')};this.parentElement.remove()">Accept all</button>
<button onclick="${LOG('generic-layer2', 'reject')};this.parentElement.remove()">Reject all</button></div>`,
  ),
  // A copy of a real Turkish banner: a fixed bar whose markup never says
  // "cookie", "Reddet" is a scripted span inside a sentence (no button, no
  // link, no onclick attribute), next to "Çerez Ayarları" and "Kabul Et".
  'inline-tr': page(
    'İzin tercihleri',
    `<main><h1>Haberler</h1><p>${words(80)}</p></main>
<div class="izin-bar" style="position:fixed;left:0;right:0;bottom:0;background:#333;color:#fff;padding:16px">
<h3>İzin Tercihlerinizi Özelleştirelim</h3>
<p>İnternet sitemizde deneyimlerinizi kişiselleştirmek amacıyla çerezler kullanılmakta olup, izin vermeniz halinde zorunlu çerezler haricindeki çerezlerle toplanan veriler işlenmekte ve tüm çerezler yurt dışında yerleşik altyapı tedarikçilerimize aktarılmaktadır.</p>
<p><span class="lnk" style="color:#f07030;text-decoration:underline;cursor:pointer">Reddet</span> seçeneğine tıklamanız halinde ilgi alanlarına yönelik sana özel bir deneyim sunamayacağız. Çerez tercihlerinizi, çerez ayarları kısmından yönetebilir, çerezlerle ilgili detaylı bilgiye buradan ulaşabilirsiniz: <a href="/cerez-politikasi">Çerez Politikası</a></p>
<a class="ayar" href="javascript:void(0)">Çerez Ayarları</a> <span class="btn-ok" style="cursor:pointer;background:#f07030;padding:8px 24px">Kabul Et</span></div>
<script>
  const bar = document.querySelector('.izin-bar');
  bar.querySelector('.lnk').addEventListener('click', () => { ${LOG('inline-tr', 'reject')}; bar.remove(); });
  bar.querySelector('.btn-ok').addEventListener('click', () => { ${LOG('inline-tr', 'accept')}; bar.remove(); });
</script>`,
  ),
  // A banner drawn inside an open shadow root, by a custom element.
  shadow: page(
    'Shadow banner',
    `<main><h1>News</h1><p>${words(80)}</p></main><privacy-prompt></privacy-prompt>
<script>
  customElements.define('privacy-prompt', class extends HTMLElement {
    connectedCallback() {
      const root = this.attachShadow({ mode: 'open' });
      root.innerHTML = '<div class="wrap" style="position:fixed;left:0;right:0;bottom:0;background:#fff;padding:16px;border-top:2px solid #333">' +
        '<p>We and our partners use cookies for analytics and personalised ads.</p>' +
        '<button id="yes">Accept all</button> <button id="no">Reject all</button></div>';
      root.getElementById('yes').addEventListener('click', () => { ${LOG('shadow', 'accept')}; this.remove(); });
      root.getElementById('no').addEventListener('click', () => { ${LOG('shadow', 'reject')}; this.remove(); });
    }
  });
</script>`,
  ),
  // An icon-only close button whose accessible name says it refuses.
  'icon-close': page(
    'Icon close',
    `<main><h1>News</h1><p>${words(80)}</p></main>
<div class="notice-bar" style="position:fixed;left:0;right:0;bottom:0;background:#fff;padding:16px;border-top:2px solid #333">
<p>This site uses cookies to measure traffic and show ads.</p>
<button class="ok" onclick="${LOG('icon-close', 'accept')};this.parentElement.remove()">Accept</button>
<button class="x" aria-label="Reject all and close" onclick="${LOG('icon-close', 'reject')};this.parentElement.remove()"><svg width="12" height="12" viewBox="0 0 12 12"><path d="M1 1l10 10M11 1L1 11" stroke="#000"/></svg></button></div>`,
  ),
  // A banner that keeps its answer in the site's own storage, as Usercentrics
  // does: no banner while an answer is stored. Every load reports what it
  // found (cmp=local-cmp-load), so the test sees what the site remembered.
  'local-cmp': page(
    'A banner that remembers in localStorage',
    `<main><h1>News</h1><p>${words(80)}</p></main>
<script>
  const saved = localStorage.getItem('uc_settings');
  fetch('/log?cmp=local-cmp-load&choice=' + encodeURIComponent(saved ?? 'none') + '&');
  if (!saved) {
    const bar = document.createElement('div');
    bar.className = 'banner';
    bar.setAttribute('role', 'dialog');
    bar.innerHTML = '<p>We use cookies and similar technologies for analytics and personalised ads.</p><button id="ok">Accept all</button> <button id="no">Deny</button>';
    document.body.append(bar);
    bar.querySelector('#ok').addEventListener('click', () => { localStorage.setItem('uc_settings', 'accept'); ${LOG('local-cmp', 'accept')}; bar.remove(); });
    bar.querySelector('#no').addEventListener('click', () => { localStorage.setItem('uc_settings', 'deny'); ${LOG('local-cmp', 'reject')}; bar.remove(); });
  }
</script>`,
  ),
  // Not cookie banners: a newsletter pop-up, and an article that talks about rejecting cookies.
  newsletter: page(
    'Newsletter',
    `<main><h1>News</h1><p>${words(80)}</p></main>
<div class="modal" style="position:fixed;inset:30% 20%;background:#fff;padding:16px;border:2px solid #333">
<p>Get the best stories in your inbox every morning. We respect your privacy.</p>
<button onclick="${LOG('newsletter', 'subscribe')}">Subscribe</button> <button onclick="${LOG('newsletter', 'no-thanks')}">No thanks</button></div>`,
  ),
  article: page(
    'How to reject cookies',
    `<main><h1>How to reject cookies</h1><p>Most cookie banners must offer a way to refuse. ${words(60)}</p>
<p>Look for a button such as <button onclick="${LOG('article', 'reject')}">Reject all</button> next to the one that accepts cookies.</p></main>`,
  ),
  'accept-only': page(
    'A banner without any way to refuse',
    `<main><h1>News</h1><p>${words(80)}</p></main>
<div class="cookie-notice banner"><p>This website uses cookies. By continuing you agree.</p>
<button onclick="${LOG('accept-only', 'accept')}">OK, got it</button></div>`,
  ),
  // A cookie wall without a way to refuse: a dark layer over the page, and the page's scrolling locked.
  'accept-wall': page(
    'A cookie wall',
    `<main><h1>News</h1><p>${words(1500)}</p></main>
<div class="layer" style="position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:999"></div>
<div id="consent-wall" role="dialog" aria-modal="true" style="position:fixed;top:20%;left:20%;right:20%;background:#fff;padding:20px;z-index:1000">
<p>We and our partners use cookies to personalise ads and measure traffic. Accept to keep reading.</p>
<button onclick="${LOG('accept-wall', 'accept')}">Accept and continue</button></div>
<script>document.documentElement.classList.add('locked')</script>`,
    '<style>html.locked{overflow:hidden}</style>',
  ),
  // Not a banner: an inline notice in the page's own text, with an "OK" (left showing).
  'accept-inline': page(
    'An inline cookie notice',
    `<main><h1>News</h1><div class="cookie-info"><p>We use cookies on this site. ${words(20)}</p>
<button onclick="${LOG('accept-inline', 'accept')}">Accept</button></div><p>${words(80)}</p></main>`,
  ),
};

// "Your lists": a page that loads a script from a blocked domain, one from a
// host of that domain on the cookie list, its own, and an HTTPS pixel from a
// host on the cookie list that sets a third-party cookie.
// Links through click-tracking redirectors (the page is plain HTTP, as the mock hosts are).
const enc = encodeURIComponent;
const LINKS_PAGE = page(
  'Links',
  `<main><h1>Links</h1>
<p><a id="fb" href="http://l.facebook.com/l.php?u=${enc('http://dest.example/fb?x=1')}&h=AT0track">Facebook link</a></p>
<p><a id="rd" href="http://out.reddit.com/t3_abc?url=${enc('http://dest.example/rd')}&token=AQ&app_name=web2x">Reddit link</a></p>
<p><a id="nested" href="http://www.google.com/url?q=${enc(`http://l.facebook.com/l.php?u=${enc('http://dest.example/nested')}&h=x`)}&sa=D">Google link to a Facebook link</a></p>
<p><a id="bare" href="http://l.facebook.com/l.php?h=AT0only">A Facebook link that does not say where it leads</a></p></main>`,
);

const LISTS_PAGE = page(
  'Lists',
  `<main><h1>Lists</h1><p>${words(40)}</p></main>
<script src="http://blocked.example/b.js"></script>
<script src="http://keep.blocked.example/k.js"></script>
<script src="/own.js"></script>
<img id="px" alt="" width="1" height="1" src="https://cdn.cookies.test/px.gif">`,
);

// Subdomains of news.example under DNS aliases (doh.mjs): one leads to a tracker
// and is reached directly, one is the same but reached through the proxy, one
// is the site's hosting, and server-side Tag Manager serves gtm.js under the
// site's name. The direct ones carry the server's port.
const CLOAKED_PAGE = (port) =>
  page(
    'Cloaked',
    `<main><h1>Cloaked</h1><p>${words(40)}</p></main>
<img alt="" width="1" height="1" src="http://smetrics.news.example:${port}/b/ss/news/1/x.gif">
<img alt="" width="1" height="1" src="http://metrics.news.example/b/ss/news/1/y.gif">
<img alt="" width="1" height="1" src="http://static.news.example:${port}/img/logo.gif">
<script>window.dataLayer = window.dataLayer || []; window.__gtmCallback = false;</script>
<script src="http://ss.news.example:${port}/gtm.js?id=GTM-TEST"></script>
<script>window.dataLayer.push({ event: 'page_view', eventCallback: () => { window.__gtmCallback = true; } });</script>`,
  );
const GIF = Buffer.from('R0lGODlhAQABAAAAACw=', 'base64');

/** A self-signed certificate for *.test, made with openssl; null without it. */
function selfSigned() {
  const dir = mkdtempSync(path.join(tmpdir(), 'tmn-e2e-tls-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=cookies.test', '-addext', 'subjectAltName=DNS:*.cookies.test,DNS:cookies.test'], { stdio: 'ignore' });
    return { key: readFileSync(path.join(dir, 'key.pem')), cert: readFileSync(path.join(dir, 'cert.pem')) };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function startServer() {
  const log = [];
  const state = { captcha: false, layout: null, trap: false, eager: false, tlsAttempts: 0, modelAsks: [], typed: [], saw: [], google: freshGoogle() };
  const dns = []; // the names Firefox asked the DNS-over-HTTPS endpoint for
  const resolve = (req, res, url) => {
    const reply = (query) => {
      try {
        const q = dnsQuestion(query);
        dns.push({ t: Date.now(), name: q.name, type: q.type });
        res.writeHead(200, { 'content-type': 'application/dns-message', 'cache-control': 'no-store' });
        res.end(dnsAnswer(query));
      } catch {
        res.writeHead(400).end();
      }
    };
    if (req.method === 'GET') return reply(Buffer.from(url.searchParams.get('dns') ?? '', 'base64url'));
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => reply(Buffer.concat(chunks)));
  };
  const handler = (req, res) => {
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    const url = new URL(req.url, `http://${host || 'localhost'}`);
    if (url.pathname === '/dns-query' && req.socket.encrypted) return resolve(req, res, url);
    if (host === '127.0.0.1' && url.pathname === '/api/generate' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        let body = {};
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          /* answered below */
        }
        const query = String(body.prompt ?? '').match(/Query to reword: (.*)$/m)?.[1] ?? null;
        state.modelAsks.push({ t: Date.now(), model: body.model ?? null, prompt: body.prompt ?? null, query, cookie: req.headers.cookie ?? null, referer: req.headers.referer ?? null, origin: req.headers.origin ?? null });
        res.writeHead(query ? 200 : 400, { 'content-type': 'application/json' });
        res.end(JSON.stringify(query ? { model: body.model, response: `${query} explained`, done: true } : { error: 'no query' }));
      });
      return;
    }
    if (host.endsWith('.example') && ['/typed', '/saw'].includes(url.pathname) && req.method === 'POST') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        state[url.pathname.slice(1)].push({ t: Date.now(), ...JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        res.writeHead(204).end();
      });
      return;
    }
    log.push({
      t: Date.now(),
      host,
      path: url.pathname,
      search: url.search,
      referer: req.headers.referer ?? null,
      gpc: req.headers['sec-gpc'] ?? null,
      dest: req.headers['sec-fetch-dest'] ?? null,
      cookie: req.headers.cookie ?? null,
    });
    const send = (status, body, type = 'text/html; charset=utf-8') => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(body);
    };
    if (GOOGLE_MOCK_HOSTS.includes(host) && req.socket.encrypted) {
      const { status, body, location } = googleAnswer(host, url, state.google);
      if (!location) return send(status, body);
      res.writeHead(302, { location, 'cache-control': 'no-store' });
      return res.end();
    }
    if (TRACKER_HOSTS.includes(host)) return send(200, `window.__tracker_${host.replace(/\W/g, '_')} = true;`, 'text/javascript');
    if (REDIRECTOR_HOSTS.includes(host)) {
      const to = url.searchParams.get(host === 'l.facebook.com' ? 'u' : 'url');
      if (!to) return send(200, page('Leaving', '<h1>Leaving the site</h1>'));
      res.writeHead(302, { location: to, 'cache-control': 'no-store' });
      return res.end();
    }
    if (host === 'cdn.example') return send(200, 'window.__cdnLoaded = true;', 'text/javascript');
    if (host === 'cdn.cookies.test' && url.pathname === '/px.gif') {
      // A third-party cookie, as an ad pixel would set it.
      res.writeHead(200, { 'content-type': 'image/gif', 'cache-control': 'no-store', 'set-cookie': `tid=${Date.now()}; Path=/; Max-Age=3600; SameSite=None; Secure` });
      return res.end(Buffer.from('R0lGODlhAQABAAAAACw=', 'base64'));
    }
    if (host === 'search.example') {
      if (url.pathname === '/search' && url.searchParams.get('q')) return send(200, serp(url.searchParams.get('q'), state));
      return send(200, startPage(url.searchParams));
    }
    if (host === 'ads.example') return send(200, page('Ad', '<h1>Ad landing page</h1>'));
    if (host === 'news.example') {
      if (url.pathname === '/log') return send(204, '');
      if (url.pathname === '/trackers') return send(200, TRACKER_PAGE);
      if (url.pathname === '/landing') return send(200, page('Landing', `<h1>Landing</h1><p>${esc(url.search)}</p>`));
      if (url.pathname === '/lists') return send(200, LISTS_PAGE);
      if (url.pathname === '/links') return send(200, LINKS_PAGE);
      if (url.pathname === '/cloaked') return send(200, CLOAKED_PAGE(server.address().port));
      const consent = url.pathname.match(/^\/consent\/([\w-]+)$/);
      if (consent && CONSENT[consent[1]]) return send(200, CONSENT[consent[1]]);
    }
    const art = url.pathname.match(/^\/page\/(\d+)$/);
    if (art) return send(200, article(Number(art[1])));
    if (/\.js$/.test(url.pathname)) return send(200, `(window.__js = window.__js || []).push(${JSON.stringify(host + url.pathname)});`, 'text/javascript');
    if (url.pathname === '/favicon.ico') return send(404, '');
    if (/\.gif$/.test(url.pathname)) return send(200, GIF, 'image/gif');
    return send(200, page(host, `<h1>${esc(host)}</h1><p>${words(50)}</p>`));
  };
  const server = http.createServer(handler);
  const tls = selfSigned();
  const secure = tls ? https.createServer(tls, handler) : null;
  // A TLS ClientHello on this plain-HTTP port means Chrome upgraded a
  // request to HTTPS (HSTS preload); count it for diagnostics.
  server.on('clientError', (err, socket) => {
    if (err.rawPacket?.[0] === 0x16) state.tlsAttempts++;
    socket.destroy();
  });
  // Firefox reaches HTTPS hosts through this server as its proxy: straight to the HTTPS side.
  server.on('connect', (req, socket, head) => {
    if (!secure) return socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    const upstream = connect(secure.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  const listen = (srv) => new Promise((resolve) => (srv ? srv.listen(0, '127.0.0.1', () => resolve(srv.address().port)) : resolve(null)));
  const closing = (srv) => new Promise((r) => (srv ? srv.close(() => r()) : r()));
  return Promise.all([listen(server), listen(secure)]).then(([port, tlsPort]) => ({
    port,
    tlsPort, // null when openssl is missing: the HTTPS checks are skipped
    log,
    state,
    dns,
    hits: (pred) => log.filter(pred),
    close: () => Promise.all([closing(server), closing(secure)]),
  }));
}
