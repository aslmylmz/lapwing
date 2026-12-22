/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * "Turn off Google's tracking": walks through Google's own settings pages in
 * one tab the user can watch, and has content/google-settings.js switch off
 * each setting they ticked (data/google-settings.js).
 *
 * Google offers no interface for these settings, only the pages. The helper
 * runs in the run's own tab, on Google's settings hosts, after the user
 * pressed the button; never on accounts.google.com. Each setting that was
 * switched off is read again after a fresh load of its page before it is
 * reported as off. The same load gets past whatever popup the helper does not
 * know. Nothing leaves the browser but those page loads.
 *
 * "Put back" is a run through the settings that were turned off in one. There
 * the helper presses nothing, popups included: Google takes "Turn on" as an
 * agreement, so it is the user's to give. The helper shows the page, and goes
 * on once the setting is on.
 *
 * The run lives in session storage, so it survives the background being
 * stopped between pages; what was found per setting is kept in local storage.
 */

import { api, quietly } from './api.js';
import * as store from './store.js';
import { KEYS } from './store.js';
import { ACCOUNT_SETTINGS, ALL_SETTINGS, GOOGLE_HOSTS, SIGNED_OUT_SETTINGS, pageFor, settingById } from '../data/google-settings.js';

export const RUN = 'googleRun'; // its key in session storage
const SCRIPT = 'content/google-settings.js';
const SIGN_IN_HOST = 'accounts.google.com';
const RULE_ID = 2; // session rules: 1 is the decoy tab's (lib/shield.js)
const PRIORITY = 2000;
const RESOURCE_TYPES = ['sub_frame', 'stylesheet', 'script', 'image', 'font', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'];
const MAX_STEERS = 3; // per setting: sent back to its page after a sign-in
const MAX_TRIES = 2; // per setting: page loads on which the helper may press
const MAX_LOOKS = 3; // per setting: fresh copies of its page, to see what it says there

/**
 * A run, where it begins with a setting. `changed`: the helper pressed, or the
 * user did; `said`: the user pressed "It is off now"; `asked`: the helper could
 * not do it alone; `popup`: what the buttons it did not know were called;
 * `waiting`: for the user, 'sign-in' or 'you'.
 */
const FRESH = { steers: 0, tries: 0, looks: 0, changed: false, said: false, asked: false, popup: [], waiting: null };

/** Page loads that concern a run, for webNavigation.onCompleted. */
export const PAGE_FILTERS = [...GOOGLE_HOSTS, SIGN_IN_HOST].map((hostEquals) => ({ hostEquals }));

/** What is kept for a setting, from the helper's last report on it. Null for anything else. */
function outcome({ changed, said }, state) {
  if (state === 'off') return 'off';
  if (state === 'already-off') return changed ? 'off' : 'already-off';
  if (state === 'not-found' || state === 'unavailable') return said ? 'by-you' : changed ? 'unchecked' : 'not-found';
  return state === 'by-you' || state === 'skipped' ? state : null;
}

/** … and on the way back, where only the user changes anything. */
function outcomeBack(state) {
  if (state === 'unavailable') return 'not-found';
  return ['on', 'skipped', 'not-found'].includes(state) ? state : null;
}

const TURNED_OFF = ['off', 'by-you', 'unchecked']; // … in this run, whoever pressed

/**
 * Was a setting turned off in a run, by the helper or by the user? That stays
 * so when a later run finds it off already, and ends when it is put back.
 * Null: not known. Versions before "Put back" kept only what the last run
 * found, so "off already" may have been the work of the one before.
 */
function isOurs(record) {
  if (TURNED_OFF.includes(record?.state)) return true;
  return record?.ours ?? (record?.state === 'already-off' ? null : false);
}
const toPutBack = (known) => ALL_SETTINGS.map((s) => s.id).filter((id) => isOurs(known[id]) !== false);

/** Button labels as the helper sends them: a few short words, nothing that could be anyone's data. */
const wording = (popup) => (Array.isArray(popup) ? popup.filter((text) => typeof text === 'string' && text.length <= 30 && !/[\d@]/.test(text)).slice(0, 6) : []);

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
const hostOf = (url) => parse(url)?.hostname ?? null;

/** Is this address the setting's own page? */
function isPageOf(setting, url) {
  const [page, here] = [parse(setting.url), parse(url)];
  return here?.hostname === page.hostname && here.pathname.startsWith(page.pathname);
}

/* Events can overlap (a page load while a report is handled): one at a time. */
let queue = Promise.resolve();
function inTurn(fn) {
  const job = queue.then(fn);
  queue = job.catch(() => {});
  return job;
}

const load = () => store.session.get(RUN, null);
const save = (run) => store.session.set(RUN, run);
const current = (run) => settingById(run.queue[run.index]);

/** Google's settings pages must work as they are: nothing is blocked in the run's tab while it lasts. */
async function exempt(tabId) {
  const dnr = api.declarativeNetRequest;
  if (!dnr?.updateSessionRules) return;
  const rule = { id: RULE_ID, priority: PRIORITY, action: { type: 'allow' }, condition: { tabIds: [tabId], resourceTypes: RESOURCE_TYPES } };
  await quietly(() => dnr.updateSessionRules({ removeRuleIds: [RULE_ID], addRules: tabId == null ? [] : [rule] }));
}

async function openPage(run) {
  await api.tabs.update(run.tabId, { url: pageFor(current(run)) });
}

async function end(run, why) {
  const done = { ...run, over: why, waiting: null };
  await save(done);
  await exempt(null);
  return done;
}

async function advance(run) {
  const next = { ...run, ...FRESH, index: run.index + 1 };
  if (next.index >= next.queue.length) return end(next, 'finished');
  await save(next);
  await openPage(next);
  return next;
}

/** Begin a run through these settings, in a new tab in front. */
async function begin(list, kind = {}) {
  const onGoogle = { origins: GOOGLE_HOSTS.map((host) => `https://${host}/*`) };
  if ((await quietly(() => api.permissions.contains(onGoogle))) === false) {
    throw new Error('Your browser does not let Lapwing work on Google’s pages. In its extension settings, allow Lapwing on all sites, then try again.');
  }
  const before = await load();
  if (before && !before.over) await end(before, 'stopped');
  const tab = await api.tabs.create({ url: 'about:blank', active: true });
  const run = { ...FRESH, tabId: tab.id, queue: list, index: 0, signedOut: false, over: null, results: {}, ...kind };
  await save(run);
  await exempt(tab.id);
  await openPage(run);
  return summary(run);
}

/** Turn off the ticked settings. */
export const start = (ids) =>
  inTurn(() => {
    const wanted = new Set(Array.isArray(ids) ? ids : []);
    const list = ACCOUNT_SETTINGS.filter((s) => wanted.has(s.id)).map((s) => s.id);
    if (!list.length) throw new Error('Tick at least one setting first.');
    return begin(list);
  });

/** "Put back": to each setting that was turned off in a run, for the user to turn on. */
export const putBack = () =>
  inTurn(async () => {
    const known = await store.get(KEYS.googleSettings, {});
    const list = toPutBack(known);
    if (!list.length) throw new Error('Nothing here was turned off by Lapwing.');
    return begin(list, { back: true, unsure: list.filter((id) => isOurs(known[id]) === null) });
  });

/** A page finished loading in some tab: ours? */
export const onLoaded = ({ tabId, frameId, url, documentLifecycle }) =>
  inTurn(async () => {
    if (frameId !== 0 || documentLifecycle === 'prerender') return;
    const run = await load();
    if (!run || run.over || run.tabId !== tabId) return;
    const host = hostOf(url);
    if (host === SIGN_IN_HOST) {
      await save({ ...run, waiting: 'sign-in' });
      return;
    }
    if (!GOOGLE_HOSTS.includes(host)) return;
    // After signing in, Google may land on another of its pages: back to the setting's.
    if (run.waiting === 'sign-in' && run.steers < MAX_STEERS && !isPageOf(current(run), url)) {
      await save({ ...run, waiting: null, steers: run.steers + 1 });
      await openPage(run);
      return;
    }
    if (run.waiting) await save({ ...run, waiting: null });
    await quietly(() => api.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: [SCRIPT] }));
  });

export const onTabRemoved = (tabId) =>
  inTurn(async () => {
    const run = await load();
    if (run && !run.over && run.tabId === tabId) await end(run, 'closed');
  });

/** The run this message belongs to: from the helper in the run's tab, on one of Google's settings pages. */
async function runOf(sender) {
  const run = await load();
  const ours = run && !run.over && sender.tab?.id === run.tabId && sender.frameId === 0 && GOOGLE_HOSTS.includes(hostOf(sender.url));
  return ours ? run : null;
}

/** Is the sender the tab of the last run, finished or not? (For "See the list".) */
export async function isRunTab(sender) {
  const run = await load();
  return Boolean(run) && sender.tab?.id === run.tabId && GOOGLE_HOSTS.includes(hostOf(sender.url));
}

/** What the helper should do on the page it is on. */
export const job = (sender) =>
  inTurn(async () => {
    const run = await runOf(sender);
    if (!run) return null;
    const setting = current(run);
    const { id, name, names, checkbox = false, tabs = false, newer = false } = setting;
    const account = ACCOUNT_SETTINGS.includes(setting);
    const others = (account ? ACCOUNT_SETTINGS : SIGNED_OUT_SETTINGS).filter((s) => s !== setting).flatMap((s) => s.names);
    return {
      item: { id, name, names, others, url: pageFor(setting), checkbox, tabs, newer },
      back: run.back === true,
      unsure: Boolean(run.unsure?.includes(id)),
      changed: run.changed,
      looks: run.looks,
      step: run.index + 1,
      total: run.queue.length,
      account,
    };
  });

/** The run, if this message is about the setting it is at. */
async function runAt(sender, id) {
  const run = await runOf(sender);
  return run?.queue[run.index] === id ? run : null;
}

/**
 * The helper is about to press on this page: may it? It asks once per page
 * load. Should a change not stick, this ends the pressing, and the panel asks
 * the user. On the way back it never may.
 */
export const pressing = (sender, { id }) =>
  inTurn(async () => {
    const run = await runAt(sender, id);
    if (!run || run.back || run.tries >= MAX_TRIES) return false;
    await save({ ...run, tries: run.tries + 1, changed: true });
    return true;
  });

/** The helper needs the user on this page. (Settings says so.) */
export const asking = (sender, { id }) =>
  inTurn(async () => {
    const run = await runAt(sender, id);
    if (run) await save({ ...run, asked: true, waiting: 'you' });
  });

/**
 * The helper is done with this page. What it turned off, what the user says is
 * off, and what came of a press where that is not clear ('again') is read once
 * more on a fresh copy of the page. Null: that was enough, ask the user.
 */
export const report = (sender, { id, state, popup }) =>
  inTurn(async () => {
    const run = await runAt(sender, id);
    if (!run) return null;
    if (!run.back && (state === 'by-you' ? !run.said : ['off', 'again'].includes(state) && run.looks < MAX_LOOKS)) {
      const words = wording(popup);
      await save({
        ...run,
        looks: run.looks + 1,
        changed: run.changed || state !== 'again',
        said: run.said || state === 'by-you',
        popup: words.length ? words : run.popup,
        waiting: null,
      });
      await openPage(run);
      return { next: true };
    }
    const result = run.back ? outcomeBack(state) : outcome(run, state);
    if (!result) return null;
    const record = { state: result, at: Date.now(), ...(run.asked && run.popup.length ? { popup: run.popup } : {}) };
    // (What the user leaves off on the way back stays as it was, to be put back another time.)
    if (!run.back || result === 'on') {
      await store.update(KEYS.googleSettings, (all) => ({ ...all, [id]: run.back ? record : { ...record, ours: TURNED_OFF.includes(result) || isOurs(all[id]) } }), {});
    }
    const after = await advance({ ...run, results: { ...run.results, [id]: result } });
    return after.over ? { summary: summary(after) } : { next: true };
  });

/** The user chose in the panel: go on signed out, or stop. */
export const choose = (sender, { choice }) =>
  inTurn(async () => {
    const run = await runOf(sender);
    if (!run) return null;
    if (choice === 'signed-out' && !run.signedOut && !run.back) {
      const next = { ...run, ...FRESH, signedOut: true, queue: SIGNED_OUT_SETTINGS.map((s) => s.id), index: 0, results: {} };
      await save(next);
      await openPage(next);
      return { next: true };
    }
    if (choice === 'stop') await end(run, 'stopped');
    return null;
  });

/** "Stop" in Settings. The tab stays open, for the user to carry on by hand. */
export const stop = () =>
  inTurn(async () => {
    const run = await load();
    if (!run || run.over) return;
    await end(run, 'stopped');
    await quietly(() => api.tabs.sendMessage(run.tabId, { type: 'google:stopped' }, { frameId: 0 }));
  });

const names = (ids) => ids.map((id) => settingById(id)?.name ?? id).join(', ');

/** The run in words, for the panel and for Settings. */
export function summary(run) {
  const by = (...states) => run.queue.filter((id) => states.includes(run.results[id]));
  const off = by('off', 'by-you');
  const unchecked = by('unchecked');
  const already = by('already-off');
  const notFound = by('not-found');
  const skipped = by('skipped');
  const on = by('on');
  const left = run.over ? run.queue.filter((id) => !run.results[id]) : [];
  const lines = [
    on.length && `On again: ${names(on)}.`,
    off.length && `Turned off: ${names(off)}.`,
    unchecked.length && `Turned off, but the page did not show it afterwards: ${names(unchecked)}.`,
    already.length && `Was off already: ${names(already)}.`,
    notFound.length && `${run.back ? 'Not found' : 'Not found, so your account may not have it yet'}: ${names(notFound)}.`,
    skipped.length && `${run.back ? 'Left off' : 'Skipped'}: ${names(skipped)}.`,
    left.length && `Not done: ${names(left)}.`,
  ].filter(Boolean);
  const total = run.queue.length;
  const are = total === 1 ? 'setting is' : 'settings are';
  return {
    over: run.over,
    waiting: run.waiting,
    back: run.back === true,
    signedOut: run.signedOut,
    step: Math.min(run.index + 1, total),
    total,
    name: run.over ? null : (current(run)?.name ?? null),
    title: run.back ? `${on.length} of ${total} ${are} on again` : `${off.length + already.length} of ${total} ${are} off`,
    text: lines.join('\n'),
  };
}

/** For Settings: the last known state of each setting, which of them "Put back" is about, and the run if there is one. */
export async function status() {
  const run = await load();
  const known = await store.get(KEYS.googleSettings, {});
  return { known, toPutBack: toPutBack(known), run: run ? summary(run) : null };
}
