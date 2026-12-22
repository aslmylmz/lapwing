/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Settings page. Every change is sent to the background as a partial patch
 * (the background validates and stores it) and saved immediately.
 */

import { stopReason } from '../lib/reasons.js';
import { ACCOUNT_SETTINGS, BROWSER_SETTINGS, LEFT_ALONE, MY_ACTIVITY } from '../data/google-settings.js';

const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const WEB_ORIGINS = ['http://*/*', 'https://*/*'];

const INTENSITY_TEXT = {
  low: 'Occasional sessions with long quiet gaps.',
  balanced: 'Steady bursts around your own activity.',
  aggressive: 'Frequent bursts. More noise, and more CAPTCHAs.',
};
const STAGE = { discover: 'broad', compare: 'comparison', specific: 'specific' };
const OUTCOME = { completed: 'completed', partial: 'partial', aborted: 'stopped' };
const WEIGHTS = [0.25, 0.5, 1, 2, 3, 4];

let data = null;

async function send(type, payload = {}) {
  const res = await api.runtime.sendMessage({ type, ...payload });
  if (!res) throw new Error('The extension did not answer.');
  if (!res.ok) throw new Error(res.error);
  return res.result;
}

let toastTimer = null;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, 2600);
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'checked' || key === 'selected' || key === 'value') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children) if (child != null) node.append(child);
  return node;
}

const getPath = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);

function patchFor(path, value) {
  const keys = path.split('.');
  const patch = {};
  let cursor = patch;
  for (const key of keys.slice(0, -1)) cursor = cursor[key] = {};
  cursor[keys.at(-1)] = value;
  return patch;
}

async function save(patch, message = 'Saved') {
  try {
    const { settings } = await send('updateSettings', { patch });
    data.settings = settings;
    if (data.realInput && 'realInput' in patch) data.realInput.cancelledAt = null;
    renderBound();
    toast(message);
  } catch (e) {
    toast(e.message);
  }
}

async function reload() {
  data = await send('getOptionsData');
  renderAll();
}

const lines = (text) =>
  String(text ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

function download(name, object) {
  const url = URL.createObjectURL(new Blob([`${JSON.stringify(object, null, 2)}\n`], { type: 'application/json' }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ------------------------------------------------------------------ */
/* Rendering                                                             */
/* ------------------------------------------------------------------ */

function renderBound() {
  const s = data.settings;
  for (const input of document.querySelectorAll('[data-setting]')) {
    const value = getPath(s, input.dataset.setting);
    if (input.type === 'checkbox') input.checked = Boolean(value);
    else if (input.type === 'radio') input.checked = input.value === value;
    else if (document.activeElement !== input) input.value = value ?? '';
  }
  for (const area of document.querySelectorAll('[data-list]')) {
    if (document.activeElement !== area) area.value = (s[area.dataset.list] ?? []).join('\n');
  }
  $('shieldOptions').disabled = !s.shield.enabled;
  $('isolationGroup').hidden = !data.firefox;
  // Unmasking disguised trackers needs name lookups, which only Firefox offers extensions.
  const uncloakable = Boolean(data.uncloak?.supported);
  $('uncloakSwitch').disabled = !uncloakable;
  if (!uncloakable) $('uncloakSwitch').checked = false;
  $('uncloakNote').hidden = uncloakable && !data.uncloak?.proxiedAt;
  $('braveNote').hidden = !navigator.brave || !s.shield.poisonDecoyTab;
  $('uncloakNote').textContent = uncloakable
    ? 'Requests that go through your proxy are not checked: looking their names up here would reveal them outside the proxy.'
    : 'Firefox only: Chrome gives extensions no way to look up where a name leads. Brave unmasks these trackers itself, in its Shields.';
  $('realInputGroup').hidden = !data.realInput?.offered; // (none from a background that is older than this page)
  $('realInputBack').hidden = !s.realInput;
  $('realInputStatus').textContent = s.realInput
    ? 'On, from the next session.'
    : data.realInput?.cancelledAt
      ? `Switched off on the browser’s bar, ${when(data.realInput.cancelledAt)}.`
      : '';
  $('permissionBox').hidden = !(data.firefox && !data.permissionsGranted);
  $('welcomeState').textContent = s.enabled ? 'Decoys are running.' : 'Decoys are off.';
  $('startDecoys').hidden = s.enabled;
  $('notNow').hidden = s.enabled || s.onboarded;
  renderAllowlist();
  renderShownSites();
}

/** Sites where banners without a way to refuse are shown ("Show it" in the popup). */
function renderShownSites() {
  const hosts = data.settings.shield.showBanners ?? [];
  $('shownSites').hidden = hosts.length === 0;
  $('showBannersList').replaceChildren(
    ...hosts.map((h) => el('li', {}, h, el('button', { type: 'button', 'aria-label': `Hide such banners on ${h} again`, 'data-unshow': h, text: '×' }))),
  );
}

function renderIntensity() {
  const box = $('intensityCards');
  box.replaceChildren(
    ...data.order.map((key) => {
      const p = data.presets[key];
      const perHour = p.sessionsPerHour * 4 * (1 - p.dormancyChance * 0.5);
      return el(
        'label',
        {},
        el('span', { class: 'title' }, el('input', { type: 'radio', name: 'intensity', value: key, 'data-setting': 'intensity' }), p.label),
        el('span', { class: 'desc', text: INTENSITY_TEXT[key] }),
        el('span', {
          class: 'desc',
          text: `About ${perHour < 3 ? perHour.toFixed(1) : Math.round(perHour)} queries an hour while active; at most ${p.maxPerDay} sessions a day.`,
        }),
      );
    }),
  );
}

function engineStatusText(id) {
  const st = data.engineStatus.find((e) => e.id === id);
  if (!st) return null;
  if (st.backoffUntil) return `paused after a CAPTCHA until ${new Date(st.backoffUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  if (st.layoutChanged) return 'its results page looks different: no results found in two sessions';
  if (st.consentBlocked) return 'showed a consent page last time';
  return null;
}

function renderEngines() {
  const list = $('engineList');
  list.replaceChildren(
    ...data.engines.map((engine) => {
      const input = engine.custom
        ? el('input', { type: 'checkbox', checked: engine.enabled, 'data-custom-engine': engine.id })
        : el('input', { type: 'checkbox', 'data-setting': `engines.${engine.id}` });
      const status = engineStatusText(engine.id);
      // A row with a status (and maybe "Resume now") takes the full width.
      const label = el('label', { class: status ? 'switch-line wide' : 'switch-line' }, input, el('span', { text: engine.name }));
      if (status) label.append(el('span', { class: 'status', text: `· ${status}` }));
      const st = data.engineStatus.find((e) => e.id === engine.id);
      if (st?.backoffUntil) {
        // Lift the CAPTCHA pause by hand; the next CAPTCHA pauses twice as long.
        label.append(el('button', { type: 'button', class: 'link', text: 'Resume now', title: 'Another CAPTCHA soon after pauses this engine twice as long.', 'data-resume-engine': engine.id }));
      } else if (st?.layoutChanged) {
        label.append(el('button', { type: 'button', class: 'link', text: 'Try again', 'data-retry-engine': engine.id }));
      }
      if (engine.custom) {
        const remove = el('button', { type: 'button', class: 'link remove', text: 'Remove', 'data-remove-engine': engine.id });
        label.append(remove);
      }
      return label;
    }),
  );
}

function renderPersonas() {
  const list = $('personaList');
  list.replaceChildren(
    ...data.personas.map((p) => {
      const weight = el(
        'select',
        { 'data-persona-weight': p.id, 'aria-label': `How often to choose ${p.name}` },
        ...WEIGHTS.map((w) => el('option', { value: String(w), selected: Math.abs(w - p.weight) < 1e-9, text: `${w}×` })),
      );
      if (!WEIGHTS.some((w) => Math.abs(w - p.weight) < 1e-9)) weight.append(el('option', { value: String(p.weight), selected: true, text: `${p.weight}×` }));
      const links = el(
        'div',
        { class: 'links' },
        el('button', { type: 'button', class: 'link', text: 'Preview', 'data-preview': p.id }),
        el('button', { type: 'button', class: 'link', text: 'Export', 'data-export': p.id }),
        p.custom ? el('button', { type: 'button', class: 'link', text: 'Delete', 'data-delete': p.id }) : null,
      );
      return el(
        'div',
        { class: p.enabled ? 'persona' : 'persona off' },
        el('div', { class: 'icon', 'aria-hidden': 'true', text: p.icon }),
        el(
          'div',
          {},
          el('div', { class: 'name', text: p.custom ? `${p.name} (custom)` : p.name }),
          el('div', { class: 'desc', text: p.description }),
          el('div', { class: 'topics' }, ...p.topics.map((t) => el('span', { text: t }))),
        ),
        el(
          'div',
          { class: 'controls' },
          el('label', {}, el('input', { type: 'checkbox', checked: p.enabled, 'data-persona-enabled': p.id }), 'On'),
          el('label', {}, 'Weight', weight),
          links,
        ),
      );
    }),
  );
}

function renderAllowlist() {
  const list = $('allowlist');
  const hosts = data.settings.shield.allowlist;
  if (hosts.length === 0) {
    list.replaceChildren(el('li', { class: 'empty', text: 'None. Guard protects every site.' }));
  } else {
    list.replaceChildren(
      ...hosts.map((h) =>
        el('li', {}, h, el('button', { type: 'button', 'aria-label': `Turn protection back on for ${h}`, 'data-unallow': h, text: '×' })),
      ),
    );
  }
  const stats = data.shieldStats ?? { consentRejected: 0, byCmp: {} };
  const top = Object.entries(stats.byCmp ?? {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([name, n]) => `${name} ${n}`)
    .join(', ');
  $('shieldStats').textContent = `Cookie banners rejected so far: ${stats.consentRejected ?? 0}${top ? ` (${top})` : ''}.`;
}

async function renderLog() {
  const { log } = await send('getLog');
  const box = $('logList');
  if (!log.length) {
    box.replaceChildren(el('p', { class: 'hint', text: data.settings.keepLog ? 'No decoy sessions yet.' : 'The activity log is turned off.' }));
    return;
  }
  box.replaceChildren(
    ...log.map((entry) => {
      const when = new Date(entry.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
      const seconds = Math.max(1, Math.round((entry.endedAt - entry.at) / 1000));
      const meta = el(
        'div',
        { class: 'meta' },
        el('span', { 'aria-hidden': 'true', text: entry.icon }),
        el('strong', { text: entry.personaName }),
        el('span', { class: 'muted', text: `on ${entry.engineName}` }),
        el('span', { class: 'badge', text: OUTCOME[entry.outcome] ?? entry.outcome }),
        entry.reason === 'manual' ? el('span', { class: 'badge', text: 'run by you' }) : null,
        entry.genuine ? el('span', { class: 'badge', text: 'genuine clicks', title: 'The browser made the clicks, key presses and scrolling on search pages' }) : null,
        el('span', { class: 'when', text: `${when} · ${seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`}` }),
      );
      const queries = el(
        'ol',
        {},
        ...entry.queries.map((q) =>
          el(
            'li',
            { class: q.done ? null : 'skipped' },
            q.text,
            el('span', { class: 'stage', text: `${STAGE[q.stage] ?? q.stage}${q.refined ? ', reworded by your model' : ''}${q.typo ? ', typo' : ''}${q.correction ? ', corrected' : ''}${q.done ? '' : ', not run'}` }),
            q.clicked ? el('span', { class: 'clicked', text: `→ read ${q.clicked}` }) : null,
          ),
        ),
      );
      const reason = stopReason(entry);
      const why = reason ? el('div', { class: 'why', text: reason.charAt(0).toUpperCase() + reason.slice(1) + '.' }) : null;
      const scrub = entry.scrubbed ? el('div', { class: 'hint', text: `History: ${entry.scrubbed.visits} decoy visits removed${entry.scrubbed.kept ? `, ${entry.scrubbed.kept} of your own kept` : ''}.` }) : null;
      return el('article', { class: 'log-item' }, meta, why, queries, scrub);
    }),
  );
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const when = (at) => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function renderWipe() {
  const w = data.lastWipe;
  const parts = [];
  if (w) {
    const kinds = [
      [w.byKind?.tracking, 'tracking ID', 'tracking IDs'],
      [w.byKind?.tracker, 'tracker cookie', 'tracker cookies'],
      [w.byKind?.consent, 'saved cookie choice', 'saved cookie choices'],
    ].filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many));
    const what = w.removed
      ? `removed ${plural(w.removed, 'cookie', 'cookies')} from ${plural(w.sites, 'site', 'sites')} (${kinds.join(', ')})`
      : 'no tracking cookies found';
    parts.push(`${w.auto ? 'Last automatic wipe' : 'Last wipe'}, ${when(w.at)}: ${what}.`);
    const stored = (w.storage?.tracking ?? 0) + (w.storage?.consent ?? 0);
    if (stored) parts.push(`Since then, sites you opened lost ${plural(stored, 'stored choice or ID', 'stored choices and IDs')} (${plural(w.storage.sites, 'site', 'sites')}).`);
    if (w.keptTrackerSites?.length) parts.push(`Kept ${w.keptTrackerSites.join(', ')}: you visit ${w.keptTrackerSites.length === 1 ? 'it' : 'them'} as a site.`);
  }
  const sh = data.settings.shield;
  if (sh.autoWipe !== 'off') {
    if (!sh.enabled) parts.push('Automatic wipes are paused while Guard is off.');
    else if (data.autoWipe?.blocked === 'permission') parts.push('The automatic wipe needs cookie access: click “Wipe tracking cookies” once to allow it.');
    else if (data.autoWipe?.nextAt) parts.push(`Next automatic wipe: ${when(data.autoWipe.nextAt)}.`);
  }
  $('wipeStatus').textContent = parts.join(' ');
}

function renderAll() {
  renderWipe();
  renderGoogle();
  renderBrowserSwitches();
  renderIntensity();
  renderEngines();
  renderPersonas();
  renderBound();
}

/* ------------------------------------------------------------------ */
/* Google's own tracking                                                 */
/* ------------------------------------------------------------------ */

// Ticked: everything, except what would be noticed in daily use.
const ticked = {
  google: new Set(ACCOUNT_SETTINGS.map((s) => s.id)),
  browser: new Set(BROWSER_SETTINGS.filter((s) => !s.optional).map((s) => s.id)),
};

/** One line of a list of switches. `kind` is the set of ticks it belongs to. */
function settingRow(kind, { id, name, what, cost, url, badge, done, title, note, disabled, checked = ticked[kind].has(id) }) {
  const field = `${kind}-${id}`;
  return el(
    'div',
    { class: 'setting' },
    el('input', { type: 'checkbox', id: field, checked, disabled, 'data-tick': kind, 'data-id': id, 'aria-describedby': `${field}-about` }),
    el(
      'div',
      {},
      el('label', { for: field, text: name }),
      badge ? el('span', { class: done ? 'badge done' : 'badge', text: badge, title }) : null,
      el('p', { class: 'hint', id: `${field}-about`, text: cost ? `${what} Off: ${cost}` : what }),
      note ? el('p', { class: 'hint', text: note }) : null,
    ),
    url ? el('a', { href: url, target: '_blank', rel: 'noreferrer', text: 'Open', 'aria-label': `Open ${name} on Google’s site` }) : null,
  );
}

const GOOGLE_STATE = {
  off: ['off', true],
  'already-off': ['off', true],
  'by-you': ['off, you said', true],
  unchecked: ['turned off, not confirmed'],
  'not-found': ['not found in your account'],
  skipped: ['skipped'],
  on: ['on again'],
};

function runText(run) {
  if (!run) return '';
  if (!run.over) {
    if (run.waiting === 'sign-in') return 'Waiting for you to sign in, in the tab with Google’s page.';
    if (run.waiting === 'you' && run.back) return `Waiting for you in the tab with Google’s page: ${run.step} of ${run.total}, ${run.name}. Turn it on there, or press “Leave it off”.`;
    if (run.waiting === 'you') return `Waiting for you in the tab with Google’s page: please turn off ${run.name} there.`;
    return `Working in the tab with Google’s page: ${run.step} of ${run.total}, ${run.name}. Keep that tab in front: it waits while you are elsewhere.`;
  }
  const why = { stopped: 'Stopped. ', closed: 'The tab was closed. ' }[run.over] ?? '';
  return `${why}${run.title}.\n${run.text}`;
}

const isRunning = () => Boolean(data.google.run && !data.google.run.over);
const shownState = (id) => GOOGLE_STATE[data.google.known[id]?.state] ?? []; // [badge, is it off?]
const isOff = (id) => Boolean(shownState(id)[1]);
/** What the button works on: the ticked ones or, with none ticked, those that are off, again (Google can turn one back on). */
const toDo = () => (ticked.google.size ? [...ticked.google] : ACCOUNT_SETTINGS.map((s) => s.id).filter(isOff));

let listed = {}; // the results the list showed last

function renderGoogle() {
  const { known, run } = data.google;
  // A tick means "still to do", so a setting found off loses it, and so does one that was put back. (Ticked again, it is looked at again.)
  for (const { id } of ACCOUNT_SETTINGS) if ((isOff(id) || known[id]?.state === 'on') && known[id].at !== listed[id]?.at) ticked.google.delete(id);
  listed = known;
  $('googleList').replaceChildren(
    ...ACCOUNT_SETTINGS.map((s) => {
      const [badge, done] = shownState(s.id);
      const { at, popup } = known[s.id] ?? {};
      const note = popup && `It needed you: Google asked something Lapwing does not know, with the buttons ${popup.map((text) => `“${text}”`).join(', ')}.`;
      return settingRow('google', { ...s, badge, done, note, title: badge && `As seen ${when(at)}`, disabled: isRunning() });
    }),
  );
  renderStart();
  $('googleStop').hidden = !isRunning();
  $('googleBack').hidden = $('googleBackAbout').hidden = isRunning() || !data.google.toPutBack?.length;
  $('googleStatus').textContent = runText(run);
  $('myActivity').href = MY_ACTIVITY;
  $('leftAlone').replaceChildren(
    ...LEFT_ALONE.map((s) => el('li', {}, s.url ? el('a', { href: s.url, target: '_blank', rel: 'noreferrer', text: s.name }) : s.name, `: ${s.why}`)),
  );
}

function renderStart() {
  $('googleStart').textContent = ticked.google.size || !toDo().length ? 'Turn off the ticked ones' : 'Check them again';
  $('googleStart').disabled = isRunning() || !toDo().length;
}

async function refreshGoogle() {
  data.google = await send('google:status');
  renderGoogle();
}

/** The browser's own switches. Their state is known once the permission is given. */
function renderBrowserSwitches() {
  const states = data.browserPrivacy;
  $('browserGroup').hidden = data.firefox;
  const present = BROWSER_SETTINGS.filter((s) => states?.[s.id] !== 'missing');
  const off = present.filter((s) => states?.[s.id] === 'off');
  $('browserList').replaceChildren(
    ...present
      .filter((s) => !off.includes(s))
      .map((s) => {
        const fixed = { 'off-by-us': { badge: 'off', done: true }, locked: { badge: 'set by a policy or another extension' } }[states?.[s.id]];
        return settingRow('browser', { ...s, ...(fixed && { ...fixed, checked: false, disabled: true }) });
      }),
  );
  const ours = present.some((s) => states?.[s.id] === 'off-by-us');
  $('browserOff').hidden = Boolean(states) && !present.some((s) => states[s.id] === 'on');
  $('browserBack').hidden = !ours;
  $('browserStatus').textContent = [
    off.length ? `Off in this browser anyway: ${off.map((s) => s.name).join(', ')}.` : '',
    !states && navigator.brave ? 'Brave comes with most of these off already.' : '',
    states ? '' : 'Your browser asks you to allow this first.',
    'Removing Lapwing puts everything here back.',
  ].filter(Boolean).join(' ');
  $('chromeNote').hidden = !navigator.userAgentData?.brands?.some((b) => b.brand === 'Google Chrome');
}

function bindGoogle() {
  $('google').addEventListener('change', ({ target }) => {
    const { tick, id } = target.dataset;
    if (!tick) return;
    ticked[tick][target.checked ? 'add' : 'delete'](id);
    renderStart();
  });
  const act = (id, fn) =>
    $(id).addEventListener('click', async () => {
      try {
        await fn();
      } catch (e) {
        toast(e.message);
      }
    });
  const run = (id, type, payload = () => ({})) =>
    $(id).addEventListener('click', async () => {
      try {
        data.google = await send(type, payload());
        renderGoogle();
      } catch (e) {
        $('googleStatus').textContent = e.message;
      }
    });
  run('googleStart', 'google:start', () => ({ ids: toDo() }));
  run('googleBack', 'google:putBack');
  act('googleStop', async () => {
    data.google = await send('google:stop');
    renderGoogle();
  });
  act('browserOff', async () => {
    if (!ticked.browser.size) return toast('Tick at least one first.');
    // Optional, so the browser asks, in this click.
    if (!(await api.permissions.request({ permissions: ['privacy'] }))) return toast('The browser did not allow it, so nothing was changed.');
    data.browserPrivacy = await send('browser:turnOff', { ids: [...ticked.browser] });
    renderBrowserSwitches();
    toast('Turned off in this browser');
  });
  act('browserBack', async () => {
    data.browserPrivacy = await send('browser:putBack');
    renderBrowserSwitches();
    toast('Back as the browser had them');
  });
  $('chromeSettings').addEventListener('click', () => api.tabs.create({ url: 'chrome://settings/googleServices' }));
  // A run works in another tab: follow it here.
  api.storage.onChanged.addListener((changes) => {
    if (data && ('googleRun' in changes || 'googleSettings' in changes)) refreshGoogle().catch(() => {});
  });
}

/* ------------------------------------------------------------------ */
/* Your lists                                                            */
/* ------------------------------------------------------------------ */

const many = (n, one, more) => `${Number(n).toLocaleString()} ${n === 1 ? one : more}`;
let listsInfo = null; // counts of the saved lists
let listsDirty = false; // the text fields hold changes not saved yet

function listsSummary(info) {
  if (!info?.block && !info?.cookies) return 'No lists yet.';
  const parts = [`${many(info.block, 'domain', 'domains')} blocked on other sites; ${many(info.cookies, 'host loads', 'hosts load')} there without cookies.`];
  if (info.spared) {
    parts.push(`${many(info.spared, 'cookie-list host sits', 'cookie-list hosts sit')} inside blocked domains and ${info.spared === 1 ? 'loads' : 'load'} without cookies instead of being blocked.`);
  }
  if (!data.settings.shield.lists) parts.push('Your lists are turned off.');
  else if (!data.settings.shield.enabled) parts.push('Guard is off, so they do nothing for now.');
  return parts.join(' ');
}

function renderLists(extra = '') {
  $('blockCount').textContent = listsInfo?.block ? `· ${many(listsInfo.block, 'domain', 'domains')}` : '';
  $('cookieCount').textContent = listsInfo?.cookies ? `· ${many(listsInfo.cookies, 'host', 'hosts')}` : '';
  const saved = listsInfo?.updatedAt ? ` Saved ${when(listsInfo.updatedAt)}.` : '';
  $('listsStatus').textContent = `${listsSummary(listsInfo)}${saved}${extra ? ` ${extra}` : ''}`;
}

/** The saved lists into the text fields, one host per line. */
async function loadLists() {
  const lists = await send('lists:get');
  $('listBlock').value = lists.block.join('\n');
  $('listCookies').value = lists.cookies.join('\n');
  listsInfo = lists.info;
  listsDirty = false;
  renderLists();
}

async function saveLists() {
  const button = $('saveLists');
  button.disabled = true;
  $('listsStatus').textContent = 'Saving…';
  try {
    const result = await send('lists:save', { block: $('listBlock').value, cookies: $('listCookies').value });
    await loadLists(); // back as stored: cleaned, sorted, without duplicates
    const skipped = [...result.skipped.block, ...result.skipped.cookies];
    renderLists(
      result.skippedCount
        ? `Left out ${many(result.skippedCount, 'entry that is not a domain', 'entries that are not domains')}: ${skipped.slice(0, 5).join(', ')}${result.skippedCount > 5 ? '…' : ''}`
        : '',
    );
    toast('Lists saved');
  } catch (e) {
    $('listsStatus').textContent = e.message;
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Events                                                                */
/* ------------------------------------------------------------------ */

/** "Wipe automatically": Chrome makes cookie access optional, so ask for it in this change. */
function setAutoWipe(select) {
  const value = select.value;
  const allowed = value === 'off' || data.firefox ? Promise.resolve(true) : api.permissions.request({ permissions: ['cookies'] }).catch(() => false);
  allowed.then(async (ok) => {
    if (!ok) {
      select.value = data.settings.shield.autoWipe;
      toast('Cookie access was not allowed, so nothing will be wiped automatically.');
      return;
    }
    await save({ shield: { autoWipe: value } }, value === 'off' ? 'Automatic wipe off' : 'Automatic wipe on');
    data.autoWipe = (await send('getOptionsData')).autoWipe;
    renderWipe();
  });
}

document.addEventListener('change', (event) => {
  const target = event.target;
  const bound = target.closest('[data-setting]');
  if (bound?.dataset.setting === 'shield.autoWipe') {
    setAutoWipe(bound);
    return;
  }
  if (bound) {
    let value;
    if (bound.type === 'checkbox') value = bound.checked;
    else if (bound.type === 'radio') {
      if (!bound.checked) return;
      value = bound.value;
    } else if (bound.dataset.type === 'number') value = Number(bound.value);
    else value = bound.value;
    const patch = patchFor(bound.dataset.setting, value);
    if (bound.dataset.setting === 'enabled') patch.onboarded = true;
    save(patch).then(() => /^shield\.(lists|enabled)$/.test(bound.dataset.setting) && renderLists());
    return;
  }
  const area = target.closest('[data-list]');
  if (area) {
    save({ [area.dataset.list]: lines(area.value) });
    return;
  }
  if (target.dataset.customEngine) {
    const customEngines = data.settings.customEngines.map((e) => (e.id === target.dataset.customEngine ? { ...e, enabled: target.checked } : e));
    save({ customEngines });
    return;
  }
  if (target.dataset.personaEnabled) {
    const id = target.dataset.personaEnabled;
    const current = data.personas.find((p) => p.id === id);
    save({ personas: { [id]: { enabled: target.checked, weight: current?.weight ?? 1 } } }).then(reload);
    return;
  }
  if (target.dataset.personaWeight) {
    const id = target.dataset.personaWeight;
    const current = data.personas.find((p) => p.id === id);
    save({ personas: { [id]: { enabled: current?.enabled ?? true, weight: Number(target.value) } } }).then(reload);
  }
});

let lastPreview = null;

async function preview(personaId) {
  try {
    const plan = await send('previewSession', { personaId });
    lastPreview = personaId;
    $('previewTitle').textContent = `${plan.icon} ${plan.personaName}: a sample session`;
    $('previewList').replaceChildren(
      ...plan.queries.map((q) => el('li', {}, q.text, el('span', { class: 'stage', text: `${STAGE[q.stage] ?? q.stage} · ${q.topicLabel}${q.typo ? ' · typo' : ''}` }))),
    );
    $('preview').hidden = false;
  } catch (e) {
    toast(e.message);
  }
}

document.addEventListener('click', async (event) => {
  const t = event.target.closest('button');
  if (!t) return;
  try {
    if (t.dataset.preview) await preview(t.dataset.preview);
    else if (t.dataset.export) {
      const { persona } = await send('exportPersona', { id: t.dataset.export });
      download(`${persona.id}.json`, persona);
    } else if (t.dataset.delete) {
      if (!confirm('Delete this custom persona?')) return;
      await send('deletePersona', { id: t.dataset.delete });
      await reload();
      toast('Persona deleted');
    } else if (t.dataset.retryEngine) {
      const { engineStatus } = await send('engines:retryLayout', { id: t.dataset.retryEngine });
      data.engineStatus = engineStatus;
      renderEngines();
      toast('Decoys may use it again. Two more sessions without results flag it again.');
    } else if (t.dataset.resumeEngine) {
      const { engineStatus } = await send('engines:resume', { id: t.dataset.resumeEngine });
      data.engineStatus = engineStatus;
      renderEngines();
      toast('Decoys may search there again. Another CAPTCHA pauses it twice as long.');
    } else if (t.dataset.removeEngine) {
      await save({ customEngines: data.settings.customEngines.filter((e) => e.id !== t.dataset.removeEngine) }, 'Engine removed');
      await reload();
    } else if (t.dataset.unallow) {
      await save({ shield: { allowlist: data.settings.shield.allowlist.filter((h) => h !== t.dataset.unallow) } }, 'Protection back on');
    } else if (t.dataset.unshow) {
      await save({ shield: { showBanners: data.settings.shield.showBanners.filter((h) => h !== t.dataset.unshow) } }, 'Banners there are hidden again');
    }
  } catch (e) {
    toast(e.message);
  }
});

function bindRealInput() {
  $('realInputBack').addEventListener('click', () => save({ realInput: false }, 'Back to the usual way'));
  // It can also be ended in the popup or on the browser's bar: follow that here.
  api.storage.onChanged.addListener(async (changes) => {
    const now = changes.settings?.newValue?.realInput;
    if (!data || now === undefined || now === data.settings.realInput) return;
    const fresh = await send('getOptionsData').catch(() => null);
    if (!fresh) return;
    data.settings = fresh.settings;
    data.realInput = fresh.realInput;
    renderBound();
  });
}

function bindForms() {
  $('previewAgain').addEventListener('click', () => lastPreview && preview(lastPreview));

  $('engineForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const engine = { name: String(form.get('name')), urlTemplate: String(form.get('urlTemplate')), enabled: true };
    const before = data.settings.customEngines.length;
    await save({ customEngines: [...data.settings.customEngines, engine] }, 'Engine added');
    if (data.settings.customEngines.length === before) toast('That URL needs to be http(s) and contain %s.');
    else event.target.reset();
    await reload();
  });

  $('seedForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      const { persona } = await send('savePersonaFromSeeds', {
        name: String(form.get('name')),
        icon: String(form.get('icon') || '✨'),
        seeds: lines(form.get('seeds')),
        facets: lines(form.get('facets')),
      });
      event.target.reset();
      await reload();
      toast(`Saved ${persona.name}`);
      await preview(persona.id);
    } catch (e) {
      $('seedState').textContent = e.message;
    }
  });

  $('importFile').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const persona = JSON.parse(await file.text());
      const result = await send('importPersona', { persona });
      await reload();
      $('importState').textContent = `Imported ${result.persona.name}.`;
    } catch (e) {
      $('importState').textContent = `Could not import: ${e.message}`;
    }
  });

  // A new server kind brings its usual local address, unless one of the other kind's was typed over.
  $('refinerProvider').addEventListener('change', () => {
    const usual = { ollama: 'http://127.0.0.1:11434', openai: 'http://127.0.0.1:1234' };
    const url = $('refinerUrl');
    if (!url.value || Object.values(usual).includes(url.value)) {
      url.value = usual[$('refinerProvider').value];
      url.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  $('testRefiner').addEventListener('click', async () => {
    const out = $('refinerResult');
    $('testRefiner').disabled = true;
    out.textContent = 'Asking the model…';
    try {
      const res = await send('refiner:test');
      out.textContent = res.ok ? `“${res.from}” became “${res.text}” (${(res.ms / 1000).toFixed(1)} s).` : res.error;
    } catch (e) {
      out.textContent = `Could not ask: ${e.message}`;
    } finally {
      $('testRefiner').disabled = false;
    }
  });

  $('allowForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = event.target.elements.host;
    const before = data.settings.shield.allowlist.length;
    await save({ shield: { allowlist: [...data.settings.shield.allowlist, input.value] } }, 'Protection turned off for that site');
    if (data.settings.shield.allowlist.length === before) toast('That does not look like a website address.');
    else input.value = '';
  });

  $('startDecoys').addEventListener('click', () => save({ enabled: true, onboarded: true }, 'Decoys started. The first session runs within the hour.'));
  $('notNow').addEventListener('click', () => save({ onboarded: true }, 'Decoys stay off. Start them from the toolbar button any time.'));
  $('grantAccess').addEventListener('click', async () => {
    const granted = await api.permissions.request({ origins: WEB_ORIGINS });
    await reload();
    toast(granted ? 'Access granted' : 'Access not granted');
  });
  $('clearData').addEventListener('click', async () => {
    if (!confirm('Clear all statistics and the activity log? Settings and personas are kept.')) return;
    await send('clearData');
    $('clearState').textContent = 'Cleared.';
    await renderLog();
  });
  // Two clicks: the first asks for confirmation, the second wipes (within 6 s).
  let wipeArmed = null;
  $('wipeCookies').addEventListener('click', async () => {
    const button = $('wipeCookies');
    if (!wipeArmed) {
      button.textContent = 'Click again to wipe';
      wipeArmed = setTimeout(() => {
        wipeArmed = null;
        button.textContent = 'Wipe tracking cookies';
      }, 6000);
      return;
    }
    clearTimeout(wipeArmed);
    wipeArmed = null;
    button.textContent = 'Wipe tracking cookies';
    // Cookie access is optional: the browser asks once, in this click.
    const allowed = await api.permissions.request({ permissions: ['cookies'] }).catch(() => false);
    if (!allowed) return toast('Cookie access was not allowed, so nothing was wiped.');
    button.disabled = true;
    try {
      data.lastWipe = await send('shield:wipeCookies');
      data.autoWipe = (await send('getOptionsData')).autoWipe; // the next automatic wipe moved
      renderWipe();
      toast(data.lastWipe.removed ? `Removed ${data.lastWipe.removed} tracking cookies` : 'No tracking cookies found');
    } catch (e) {
      toast(e.message);
    } finally {
      button.disabled = false;
    }
  });
  $('clearLog').addEventListener('click', async () => {
    await send('clearLog');
    await renderLog();
  });

  $('saveLists').addEventListener('click', saveLists);
  for (const id of ['listBlock', 'listCookies']) $(id).addEventListener('input', () => (listsDirty = true));
  let fileFor = null;
  $('loadBlockFile').addEventListener('click', () => {
    fileFor = 'listBlock';
    $('listFile').click();
  });
  $('loadCookieFile').addEventListener('click', () => {
    fileFor = 'listCookies';
    $('listFile').click();
  });
  $('listFile').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !fileFor) return;
    if (file.size > 8_000_000) return toast('That file is too large (8 MB at most).');
    $(fileFor).value = await file.text();
    listsDirty = true;
    $('listsStatus').textContent = `Loaded ${file.name} into the ${fileFor === 'listBlock' ? 'block' : 'cookie'} list. Click “Save lists” to use it.`;
  });
  window.addEventListener('beforeunload', (event) => {
    if (!listsDirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
}

function trackSections() {
  const links = new Map([...document.querySelectorAll('.side a')].map((a) => [a.getAttribute('href').slice(1), a]));
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        for (const [id, a] of links) a.setAttribute('aria-current', String(id === entry.target.id));
      }
    },
    { rootMargin: '-20% 0px -70% 0px' },
  );
  for (const id of links.keys()) {
    const section = $(id);
    if (section) observer.observe(section);
  }
}

async function init() {
  bindForms();
  bindRealInput();
  bindGoogle();
  trackSections();
  await reload();
  await loadLists();
  await renderLog();
  if (location.hash) $(location.hash.slice(1))?.scrollIntoView();
}

init().catch((e) => toast(e.message));
