/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Popup dashboard. All state comes from the background (the single writer
 * of storage); this page only renders it and sends commands. Strings that
 * originate in storage (persona names, queries, hosts) are inserted with
 * textContent, never as HTML.
 */

import { stopReason } from '../lib/reasons.js';

const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const SVGNS = 'http://www.w3.org/2000/svg';

const PHASES = {
  starting: 'starting',
  opening: 'opening the decoy tab',
  typing: 'typing the query',
  searching: 'searching',
  consent: 'answering a consent page',
  results: 'looking over the results',
  clicking: 'opening a result',
  reading: 'reading a result',
  returning: 'going back to the results',
  thinking: 'thinking of the next query',
  finishing: 'cleaning up history',
  frozen: 'paused while the decoy tab group is collapsed: expand it to carry on',
};


const START_FAILED = {
  busy: 'A session is already running.',
  'no-engine': 'Turn on at least one search engine in settings.',
  'engines-backoff': 'Every engine is cooling down after a CAPTCHA.',
  'no-persona': 'Turn on at least one persona in settings.',
  'empty-plan': 'No queries could be planned. Check the blocklist in settings.',
  'no-window': 'Open a normal browser window first.',
  'decoy-tab-visible': 'The decoy tab is open in front of you.',
  'tab-error': 'The decoy tab could not be opened.',
};

const CATEGORIES = {
  ads: { label: 'Advertising', about: 'Ad networks, ad exchanges and retargeting pixels.' },
  analytics: { label: 'Analytics', about: 'Usage analytics and audience measurement. Google Analytics and Tag Manager get a harmless stand-in.' },
  social: { label: 'Social', about: 'Social-network pixels and share widgets.' },
  replay: { label: 'Session recording', about: 'Scripts that record your clicks, scrolling and typing.' },
  fingerprinting: { label: 'Fingerprinting', about: 'Scripts that identify your browser from its features.' },
  lists: { label: 'Your lists', about: 'Domains on your own block list (Settings › Your lists).' },
};
const CATEGORY_ORDER = Object.keys(CATEGORIES);

let status = null;
let shield = null;
let tab = null;
let busy = false;

/* ------------------------------------------------------------------ */
/* Helpers                                                               */
/* ------------------------------------------------------------------ */

async function send(type, payload = {}) {
  const res = await api.runtime.sendMessage({ type, ...payload });
  if (!res) throw new Error('The extension did not answer. Try again.');
  if (!res.ok) throw new Error(res.error);
  return res.result;
}

const numberFormat = new Intl.NumberFormat();
const compactFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const fmt = (n) => (Math.abs(n ?? 0) >= 10_000 ? compactFormat.format(n) : numberFormat.format(n ?? 0));
const pct = (x) => `${Math.round(x * 100)}%`;
const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many}`;
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const day = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });

function duration(ms) {
  if (ms < 60_000) return 'under a minute';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) if (child != null) node.append(child);
  return node;
}

const ICONS = {
  good: ['M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-1.1 9.8L3.8 7.7l1.1-1.1 2 2 4.2-4.2 1.1 1.1-5.3 5.3Z', 'var(--good)'],
  warning: ['M8 1.2 15.2 14.5H.8L8 1.2Zm-.9 4.8v4.2h1.8V6H7.1Zm0 5.2V13h1.8v-1.8H7.1Z', 'var(--warning)'],
  neutral: ['M8 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z', 'var(--neutral-dot)'],
};

function icon(kind) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVGNS, 'path');
  const [d, colour] = ICONS[kind] ?? ICONS.neutral;
  path.setAttribute('d', d);
  path.setAttribute('fill-rule', 'evenodd');
  path.style.fill = colour;
  svg.append(path);
  return svg;
}

/* ------------------------------------------------------------------ */
/* Tooltip (enhances; every value is also printed or in the table)      */
/* ------------------------------------------------------------------ */

const tooltip = $('tooltip');

function bindTip(node, build) {
  const show = () => {
    const content = build();
    if (!content) return;
    tooltip.replaceChildren(el('strong', { text: content.value }), el('span', { text: content.label }));
    tooltip.hidden = false;
    const root = $('root').getBoundingClientRect();
    const r = node.getBoundingClientRect();
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;
    const left = Math.min(Math.max(8, r.left - root.left + 12), root.width - width - 8);
    let top = r.bottom - root.top + 6;
    if (top + height > root.height - 4) top = r.top - root.top - height - 6;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${Math.max(4, top)}px`;
  };
  const hide = () => {
    tooltip.hidden = true;
  };
  node.addEventListener('pointerenter', show);
  node.addEventListener('pointerleave', hide);
  node.addEventListener('focus', show);
  node.addEventListener('blur', hide);
}

/* ------------------------------------------------------------------ */
/* Decoys view                                                           */
/* ------------------------------------------------------------------ */

function scheduleText(s) {
  const { settings, sched } = s;
  const now = Date.now();
  if (!settings.enabled) return 'Decoys are paused. Nothing runs until you start them.';
  if (sched.dormantUntil && sched.dormantUntil > now) return `Taking a natural break until ${clock(sched.dormantUntil)}.`;
  if (!sched.nextAt) {
    return sched.reason === 'waiting-for-activity' ? 'Waiting until you are back at the computer.' : 'Planning the next session…';
  }
  if (sched.kind === 'recheck') return `Quiet for now. Next check at ${clock(sched.nextAt)}.`;
  const soon = sched.reason === 'user-search' ? ', sooner because you just searched' : '';
  return `Next session in about ${duration(Math.max(0, sched.nextAt - now))}${soon}.`;
}

function renderPill(s) {
  const pill = $('statusPill');
  const state = s.session ? 'running' : s.settings.enabled ? 'on' : 'off';
  pill.dataset.state = state;
  $('statusText').textContent = state === 'running' ? 'Session running' : state === 'on' ? 'Decoys on' : 'Paused';
  $('logo').src = s.settings.enabled ? '../icons/icon-32.png' : '../icons/icon-off-32.png';
}

function renderWarnings(s) {
  const list = $('warnings');
  list.replaceChildren(
    ...s.warnings.map((w) => {
      const li = el('li', {}, icon('warning'), el('span', { text: w.text }));
      if (w.action === 'resume') {
        // Lift a CAPTCHA pause by hand (the next CAPTCHA pauses twice as long).
        const button = el('button', { type: 'button', class: 'link', text: 'Resume now', title: 'Another CAPTCHA soon after pauses this engine twice as long.' });
        button.addEventListener('click', () => act(() => send('engines:resume', { id: w.engine })));
        li.append(button);
      } else if (w.action === 'retry') {
        // The engine's layout looked changed: let decoys use it again (two more empty sessions flag it again).
        const button = el('button', { type: 'button', class: 'link', id: `retry-${w.engine}`, text: 'Try again' });
        button.addEventListener('click', () => act(() => send('engines:retryLayout', { id: w.engine })));
        li.append(button);
      } else if (w.action) {
        const button = el('button', { type: 'button', class: 'link', text: w.action === 'welcome' ? 'Grant access' : 'Open settings' });
        button.addEventListener('click', () => openOptions(w.action === 'welcome' ? 'welcome' : ''));
        li.append(button);
      }
      return li;
    }),
  );
  list.hidden = s.warnings.length === 0;
}

function renderPersona(s) {
  const session = s.session;
  const persona = s.persona;
  $('personaIcon').textContent = (session ? session.icon : persona?.icon) || '•';
  $('personaName').textContent = (session ? session.personaName : persona?.name) || 'No persona enabled';
  $('personaEyebrow').textContent = session ? 'Active persona' : s.lastSession ? 'Current persona' : 'Persona';
  const chip = $('engineChip');
  chip.hidden = !session;
  chip.textContent = session?.engineName ?? '';

  const state = $('sessionState');
  const steps = $('steps');
  const query = $('currentQuery');
  if (session) {
    const n = Math.min(session.step + 1, session.total);
    state.replaceChildren(`Query ${n} of ${session.total}`, el('span', { class: 'muted', text: `· ${PHASES[session.phase] ?? 'working'}` }));
    steps.replaceChildren(
      ...Array.from({ length: session.total }, (_, i) =>
        el('span', { class: i < session.step ? 'done' : i === session.step ? 'current' : null }),
      ),
    );
    steps.hidden = false;
    query.textContent = session.query ? `“${session.query}”` : '';
    query.hidden = !session.query;
  } else {
    state.textContent = scheduleText(s);
    steps.hidden = true;
    query.hidden = true;
  }

  const last = $('lastSession');
  if (!session && s.lastSession) {
    const ls = s.lastSession;
    const parts = [`Last session ${duration(Date.now() - ls.at)} ago`, `${plural(ls.queries, 'query', 'queries')} on ${ls.engineName}`];
    const why = stopReason(ls);
    if (why) parts.push(why);
    last.textContent = parts.join(' · ');
    last.hidden = false;
  } else {
    last.hidden = true;
  }
}

function renderControls(s) {
  const toggle = $('toggleEnabled');
  toggle.textContent = s.settings.enabled ? 'Pause decoys' : s.settings.onboarded ? 'Resume decoys' : 'Start decoys';
  toggle.classList.toggle('primary', !s.settings.enabled);
  toggle.disabled = busy;
  const runNow = $('runNow');
  runNow.textContent = s.session ? 'Stop session' : 'Run a session now';
  runNow.disabled = busy;
  $('realInputNote').hidden = !s.realInput?.on;
  $('realInputBack').disabled = busy;
}

function expectedQueriesPerHour(p) {
  return p.sessionsPerHour * 4 * (1 - p.dormancyChance * 0.5);
}

function renderIntensity(s, key = s.settings.intensity) {
  const slider = $('intensity');
  const index = s.order.indexOf(key);
  if (document.activeElement !== slider) slider.value = String(index);
  const preset = s.presets[key];
  $('intensityValue').textContent = preset.label;
  slider.setAttribute('aria-valuetext', preset.label);
  const q = expectedQueriesPerHour(preset);
  $('intensityHint').textContent = `About ${q < 3 ? q.toFixed(1) : Math.round(q)} decoy queries an hour while you're active, in bursts. At most ${preset.maxPerHour} sessions an hour and ${preset.maxPerDay} a day.`;
}

function setMeter(meter, fill, value, max, level = null) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  fill.style.width = `${(ratio * 100).toFixed(1)}%`;
  if (level) fill.dataset.level = level;
  else delete fill.dataset.level;
  meter.setAttribute('aria-valuenow', String(Math.round(value * 100) / 100));
}

function renderMetrics(s) {
  const m = s.metrics;
  $('since').textContent = m.since ? `since ${day(m.since)}` : '';
  $('kpiSessions').textContent = fmt(m.totalSessions);
  $('kpiQueries').textContent = fmt(m.queries);
  $('kpiClicks').textContent = fmt(m.clicks);
  $('kpiScrubbed').textContent = fmt(m.history?.visitsDeleted ?? 0);

  const e = s.entropy;
  const enough = e.sample >= 8;
  const low = enough && e.sample >= 20 && e.normalized < 0.5;
  $('entropyValue').textContent = enough ? `${e.bits.toFixed(1)} bits` : '—';
  $('entropyMax').textContent = enough ? `of ${e.maxBits.toFixed(1)} possible` : '';
  setMeter($('entropyMeter'), $('entropyFill'), enough ? e.normalized : 0, 1, low ? 'warning' : null);
  const note = $('entropyNote');
  if (!enough) {
    note.textContent = `Fills in as decoy sessions run (${plural(e.sample, 'query', 'queries')} so far).`;
  } else if (low) {
    note.replaceChildren(
      icon('warning'),
      ' ',
      el('span', { class: 'status', text: 'Low.' }),
      ` ${pct(e.normalized)} of the maximum. Turn on more personas to spread decoy topics.`,
    );
  } else {
    note.textContent = `${pct(e.normalized)} of the maximum · about ${Math.round(e.effective)} topics in rotation · last 7 days`;
  }

  const share = s.share;
  if (share) {
    $('shareValue').textContent = pct(share.share);
    setMeter($('shareMeter'), $('shareFill'), share.share * 100, 100);
    $('shareNote').textContent = `${plural(share.decoy, 'decoy query', 'decoy queries')} vs ${plural(share.real, 'real search', 'real searches')}, last ${plural(share.days, 'day', 'days')}`;
  } else {
    $('shareValue').textContent = '—';
    setMeter($('shareMeter'), $('shareFill'), 0, 100);
    $('shareNote').textContent = 'Appears after your next search on Google, Bing, Yahoo or DuckDuckGo.';
  }
}

function render() {
  if (!status) return;
  $('root').setAttribute('aria-busy', 'false');
  renderPill(status);
  renderWarnings(status);
  renderPersona(status);
  renderControls(status);
  renderIntensity(status);
  renderMetrics(status);
  renderWipeHint(status);
}

/* ------------------------------------------------------------------ */
/* Guard view                                                           */
/* ------------------------------------------------------------------ */

/** A line in the facts list; `action` ({ label, id, run }) adds a link-style button at its end. */
function fact(kind, text, detail, action) {
  let button = null;
  if (action) {
    button = el('button', { type: 'button', class: 'link', id: action.id, text: action.label });
    button.addEventListener('click', () => act(action.run));
  }
  return el('li', {}, icon(kind), el('span', { text }), detail ? el('span', { class: 'detail', text: detail }) : null, button);
}

/** "Show it": the hidden banner comes back, and banners stay on this site. */
async function showBanner() {
  if (!tab?.id) return;
  const { report } = await send('shield:showBanner', { tabId: tab.id });
  if (shield) shield.report = report;
  renderShield();
}

/** "Hide them again": hide this page's banner, and such banners on this site from now on. */
async function hideBannersAgain() {
  if (!tab?.id) return;
  const { result, report } = await send('shield:hideBanners', { tabId: tab.id });
  if (shield) shield.report = report;
  renderShield();
  const status = $('rejectNote');
  status.textContent = rejectOutcome(result);
  status.hidden = false;
}

function renderShield() {
  if (!shield) return;
  const { report, stats, settings: sh, lists } = shield;
  const notice = $('shieldNotice');
  const body = $('shieldBody');
  const toggle = $('siteSwitch');
  $('siteHost').textContent = report?.host ?? 'This page';
  $('consentTotal').textContent = `Cookie banners rejected so far: ${fmt(stats?.consentRejected ?? 0)}`;
  $('shieldCount').textContent = report?.blocked ? fmt(report.blocked) : '';

  notice.replaceChildren();
  if (!report?.supported) {
    notice.textContent = 'Guard works on websites. This page belongs to the browser.';
    notice.hidden = false;
    body.hidden = true;
    toggle.disabled = true;
    return;
  }
  toggle.disabled = !sh.enabled;
  toggle.setAttribute('aria-checked', String(sh.enabled && !report.allowlisted));
  if (!sh.enabled) {
    const button = el('button', { type: 'button', class: 'link', text: 'Turn Guard on' });
    button.addEventListener('click', () => act(async () => {
      await send('updateSettings', { patch: { shield: { enabled: true } } });
      $('reloadHint').hidden = false;
      await loadShield();
    }));
    notice.append('Guard is off everywhere. ', button);
    notice.hidden = false;
    body.hidden = true;
    return;
  }
  if (report.allowlisted) {
    notice.textContent = 'Protection is off on this site, so trackers can load here.';
    notice.hidden = false;
    body.hidden = true;
    return;
  }
  notice.hidden = true;
  body.hidden = false;

  const counts = report.byCategory;
  $('blockedTotal').textContent = report.blocked == null ? '—' : fmt(report.blocked);
  $('blockedLabel').textContent =
    report.blocked == null
      ? report.countsWhy === 'no-access'
        ? 'Counts show when this panel is opened from the toolbar button on the page.'
        : 'Blocked-request counts are not available in this browser.'
      : report.blocked === 1
        ? 'request blocked on this page'
        : 'requests blocked on this page';

  // "Your lists" has a row once there is a block list.
  const shown = CATEGORY_ORDER.filter((c) => c !== 'lists' || lists?.block > 0);
  const max = Math.max(1, ...shown.map((c) => counts?.[c] ?? 0));
  const ranked = [...shown].sort((a, b) => (counts?.[b] ?? 0) - (counts?.[a] ?? 0) || CATEGORY_ORDER.indexOf(a) - CATEGORY_ORDER.indexOf(b));
  $('categoryRows').replaceChildren(
    ...ranked.map((category) => {
      const n = counts?.[category] ?? 0;
      const on = category === 'lists' ? sh.lists !== false : sh.categories?.[category] !== false;
      const bar = el('span', { class: 'bar' });
      bar.style.width = `${(n / max) * 100}%`;
      const row = el(
        'tr',
        { tabindex: '0' },
        el('th', { scope: 'row', text: on ? CATEGORIES[category].label : `${CATEGORIES[category].label} (off)` }),
        el('td', {}, el('div', { class: 'bar-cell' }, el('span', { class: 'bar-track', 'aria-hidden': 'true' }, bar), el('span', { class: n ? 'num' : 'num zero', text: counts ? fmt(n) : '—' }))),
      );
      bindTip(row, () => ({
        value: counts ? `${plural(n, 'request', 'requests')} blocked` : CATEGORIES[category].label,
        label: on ? CATEGORIES[category].about : `${CATEGORIES[category].about} ${category === 'lists' ? 'Your lists are turned off.' : 'Blocking is turned off for this category.'}`,
      }));
      return row;
    }),
  );

  const facts = [];
  const consent = report.consent;
  // What happened on this page comes first: "Reject cookies on this page"
  // works with automatic rejection off, too.
  const hideAgain = { label: 'Hide them again', id: 'hideBanners', run: hideBannersAgain };
  if (consent?.action === 'rejected') {
    const how = consent.cmp !== 'generic' ? consent.cmp : consent.method === 'settings' ? 'optional purposes off' : 'detected by wording';
    facts.push(fact('good', 'Cookie banner rejected', how));
  } else if (consent?.action === 'no-reject-option' && consent.hidden) {
    facts.push(fact('good', 'Cookie banner hidden', 'no way to refuse', { label: 'Show it', id: 'showBanner', run: showBanner }));
  } else if (consent?.action === 'no-reject-option' && report.bannersShown && sh.hideBanners !== false) {
    facts.push(fact('warning', 'Banner offers no way to reject', 'shown here', hideAgain));
  } else if (!sh.consent) facts.push(fact('neutral', 'Automatic cookie-banner rejection is off'));
  else if (consent?.action === 'no-reject-option') facts.push(fact('warning', 'Banner offers no way to reject', 'left unanswered'));
  else facts.push(fact('neutral', 'No cookie banner answered on this page'));
  // "Show it" was chosen for this site, and no banner says so above: the way back.
  if (report.bannersShown && sh.hideBanners !== false && !(consent?.action === 'no-reject-option')) {
    facts.push(fact('neutral', 'Banners without a way to refuse are shown here', null, hideAgain));
  }
  if (report.cloaked?.length) {
    // Firefox: subdomains of this site that lead to a tracker (lib/uncloak.js).
    const who = [...new Set(report.cloaked.map((c) => c.vendor ?? c.domain))].join(', ');
    facts.push(fact('good', `${plural(report.cloaked.length, 'disguised tracker', 'disguised trackers')} blocked`, `${who}, under this site’s name`));
  }
  if (report.cookieless > 0 && sh.lists !== false) {
    facts.push(fact('good', `${plural(report.cookieless, 'request', 'requests')} sent without cookies`, 'your cookie list'));
  }
  facts.push(sh.gpc ? fact('good', 'Global Privacy Control signal sent') : fact('neutral', 'Global Privacy Control is off'));
  facts.push(sh.stripParams ? fact('good', 'Tracking parameters removed from links') : fact('neutral', 'Link tracking parameters are kept'));
  facts.push(
    sh.unwrapLinks !== false
      ? fact('good', 'Click-tracking redirects skipped', stats?.unwrapped ? `${fmt(stats.unwrapped)} so far` : null)
      : fact('neutral', 'Click-tracking redirects are followed'),
  );
  $('facts').replaceChildren(...facts);
}

const WIPE_HINT = 'Removes tracking IDs, tracker cookies and saved “Accept” choices on every site. Sign-ins stay.';
const SCHEDULE = { daily: 'every day', weekly: 'every week', monthly: 'every month' };
let wipeNoteBusy = false; // the note shows a confirmation or a result: refreshes leave it alone

/** The wipe card's resting text, with the automatic schedule when there is one. */
function wipeHint(s) {
  const auto = s?.autoWipe;
  if (!auto?.nextAt || !SCHEDULE[auto.schedule]) return WIPE_HINT;
  const next = new Date(auto.nextAt).toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${WIPE_HINT} Also runs ${SCHEDULE[auto.schedule]} (next on ${next}).`;
}

function renderWipeHint(s) {
  if (!wipeNoteBusy) $('wipeNote').textContent = wipeHint(s);
}

/** What "Wipe tracking cookies" did, in words. */
function wipeOutcome(r) {
  const later = 'Choices and IDs that sites keep in their own storage go as you next open each site.';
  if (!r || r.removed === 0) return `No tracking cookies found. ${later}`;
  const consent = r.byKind?.consent ?? 0;
  let text = `Removed ${r.removed} tracking ${r.removed === 1 ? 'cookie' : 'cookies'} from ${r.sites} ${r.sites === 1 ? 'site' : 'sites'}`;
  if (consent) text += ` (${consent} ${consent === 1 ? 'was a saved cookie choice' : 'were saved cookie choices'}: those sites ask again)`;
  text += `. ${later} Sign-ins stay.`;
  if (r.keptTrackerSites?.length) text += ` Kept ${r.keptTrackerSites.slice(0, 3).join(', ')}${r.keptTrackerSites.length > 3 ? '…' : ''}: you visit ${r.keptTrackerSites.length === 1 ? 'it' : 'them'} as a site.`;
  return text;
}

/** What "Reject cookies on this page" did, in words. */
function rejectOutcome(result) {
  if (result?.action === 'rejected') {
    const cmp = result.cmp && result.cmp !== 'generic' ? ` (${result.cmp})` : '';
    return result.earlier ? `The cookie banner on this page was already rejected${cmp}.` : `Cookie banner rejected${cmp}.`;
  }
  if (result?.action === 'no-reject-option') {
    return result.hidden ? 'This banner offers no way to refuse, so it was hidden. Hiding it gives no consent.' : 'This banner offers no way to refuse, so it was left alone.';
  }
  return 'No cookie banner found on this page.';
}

async function loadShield() {
  if (!tab?.id) {
    shield = { report: null, stats: null, settings: status?.settings.shield ?? {} };
  } else {
    shield = await send('shield:report', { tabId: tab.id });
  }
  renderShield();
}

/* ------------------------------------------------------------------ */
/* Actions                                                               */
/* ------------------------------------------------------------------ */

function note(text) {
  const n = $('actionNote');
  n.textContent = text ?? '';
  n.hidden = !text;
}

async function act(fn) {
  if (busy) return;
  busy = true;
  note(null);
  if (status) renderControls(status);
  try {
    await fn();
  } catch (e) {
    note(e.message);
  } finally {
    busy = false;
    await refresh();
  }
}

function openOptions(hash = '') {
  if (!hash) api.runtime.openOptionsPage();
  else api.tabs.create({ url: api.runtime.getURL(`options/options.html#${hash}`) });
  window.close();
}

async function refresh() {
  try {
    status = await send('getStatus');
    render();
  } catch (e) {
    note(e.message);
  }
}

function selectTab(name, focus = false) {
  for (const which of ['decoys', 'shield']) {
    const button = $(`tab-${which}`);
    const selected = which === name;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    $(`panel-${which}`).hidden = !selected;
    if (selected && focus) button.focus();
  }
  try {
    localStorage.setItem('tmn.popupTab', name);
  } catch {
    /* storage unavailable */
  }
}

function bind() {
  $('toggleEnabled').addEventListener('click', () =>
    act(async () => {
      const enabled = !status.settings.enabled;
      await send('updateSettings', { patch: { enabled, onboarded: true } });
    }),
  );
  $('runNow').addEventListener('click', () =>
    act(async () => {
      if (status.session) {
        await send('stopSession');
        return;
      }
      const result = await send('runNow');
      if (!result.started) note(START_FAILED[result.why] ?? 'The session could not start.');
    }),
  );
  $('realInputBack').addEventListener('click', () =>
    act(async () => {
      await send('updateSettings', { patch: { realInput: false } });
      note('Back to the usual way. The browser’s bar goes within seconds.');
    }),
  );
  const slider = $('intensity');
  slider.addEventListener('input', () => status && renderIntensity(status, status.order[Number(slider.value)]));
  slider.addEventListener('change', () =>
    act(() => send('updateSettings', { patch: { intensity: status.order[Number(slider.value)] } })),
  );
  $('openOptions').addEventListener('click', () => openOptions());
  $('openSettings').addEventListener('click', () => openOptions());
  $('openLog').addEventListener('click', () => openOptions('log'));
  $('openGoogle').addEventListener('click', () => openOptions('google'));
  $('siteSwitch').addEventListener('click', () =>
    act(async () => {
      if (!shield?.report?.host) return;
      await send('shield:toggleSite', { host: shield.report.host });
      $('reloadHint').hidden = false;
      await loadShield();
    }),
  );
  $('rejectNow').addEventListener('click', () =>
    act(async () => {
      if (!tab?.id) return;
      const button = $('rejectNow');
      const status = $('rejectNote');
      button.disabled = true;
      button.textContent = 'Looking for a cookie banner…';
      status.hidden = true;
      try {
        const { result } = await send('shield:rejectNow', { tabId: tab.id });
        status.textContent = rejectOutcome(result);
        status.hidden = false;
      } finally {
        button.disabled = false;
        button.textContent = 'Reject cookies on this page';
      }
      await loadShield();
    }),
  );
  // Two clicks: the first explains, the second wipes (within 6 s).
  let wipeArmed = null;
  $('wipeCookies').addEventListener('click', () => {
    const button = $('wipeCookies');
    const note = $('wipeNote');
    if (!wipeArmed) {
      button.textContent = 'Click again to wipe';
      button.dataset.armed = '';
      wipeNoteBusy = true;
      note.textContent = 'Sites will ask about cookies again, and Guard refuses for you. You stay signed in.';
      wipeArmed = setTimeout(() => {
        wipeArmed = null;
        delete button.dataset.armed;
        button.textContent = 'Wipe tracking cookies';
        wipeNoteBusy = false;
        renderWipeHint(status);
      }, 6000);
      return;
    }
    clearTimeout(wipeArmed);
    wipeArmed = null;
    delete button.dataset.armed;
    // Cookie access is optional: the browser asks once, in this click.
    const allowed = api.permissions.request({ permissions: ['cookies'] }).catch(() => false);
    act(async () => {
      button.disabled = true;
      button.textContent = 'Wiping…';
      try {
        if (!(await allowed)) {
          note.textContent = 'Cookie access was not allowed, so nothing was wiped.';
          return;
        }
        note.textContent = wipeOutcome(await send('shield:wipeCookies'));
      } finally {
        button.disabled = false;
        button.textContent = 'Wipe tracking cookies';
      }
    });
  });
  $('reloadTab').addEventListener('click', () => {
    if (tab?.id) api.tabs.reload(tab.id);
    window.close();
  });
  for (const which of ['decoys', 'shield']) {
    const button = $(`tab-${which}`);
    button.addEventListener('click', () => selectTab(which));
    button.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        selectTab(which === 'decoys' ? 'shield' : 'decoys', true);
      }
    });
  }
  bindTip($('entropyBlock'), () => {
    const e = status?.entropy;
    if (!e || e.sample === 0) return null;
    const k = Math.round(2 ** e.maxBits);
    return {
      value: `H = ${e.bits.toFixed(2)} bits`,
      label: `Shannon entropy of the topics of the last ${plural(e.sample, 'decoy query', 'decoy queries')} (7 days). The maximum is log₂ ${k} = ${e.maxBits.toFixed(2)} bits for the ${k} topics available; 2^H ≈ ${e.effective.toFixed(1)} equally used topics.`,
    };
  });
  bindTip($('shareBlock'), () => {
    const sh = status?.share;
    if (!sh) return null;
    return {
      value: `${pct(sh.share)} decoy`,
      label: `Of ${fmt(sh.decoy + sh.real)} searches in the last ${plural(sh.days, 'day', 'days')}, ${fmt(sh.decoy)} were decoys. An observer sees your ${fmt(sh.real)} real ones mixed in among them.`,
    };
  });
}

async function init() {
  bind();
  let saved = 'decoys';
  try {
    saved = localStorage.getItem('tmn.popupTab') === 'shield' ? 'shield' : 'decoys';
  } catch {
    /* storage unavailable */
  }
  // ?tab=<id>&view=shield opens the dashboard for a given tab (tests and
  // screenshots open popup.html in a tab of its own).
  const params = new URLSearchParams(location.search);
  if (params.get('view') === 'shield' || params.get('view') === 'decoys') saved = params.get('view');
  selectTab(saved);
  const forced = Number(params.get('tab'));
  tab = Number.isInteger(forced) && forced > 0 ? await api.tabs.get(forced).catch(() => null) : null;
  if (!tab) [tab] = await api.tabs.query({ active: true, currentWindow: true });
  await refresh();
  await loadShield().catch((e) => note(e.message));
  setInterval(refresh, 1000);
}

init();
