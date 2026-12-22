import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installMock } from './helpers/chrome-mock.mjs';
import * as store from '../extension/lib/store.js';
import * as googleOff from '../extension/lib/googleOff.js';
import * as browserPrivacy from '../extension/lib/browserPrivacy.js';
import { ACCOUNT_SETTINGS, ALL_SETTINGS, BROWSER_SETTINGS, GOOGLE_HOSTS, LEFT_ALONE, MY_ACTIVITY, SIGNED_OUT_SETTINGS, pageFor, settingById } from '../extension/data/google-settings.js';

const TAB = 31;
const ALL_IDS = ACCOUNT_SETTINGS.map((s) => s.id);
let mock;
let opened; // addresses the run's tab was sent to
let injected; // tabs the helper was injected into
let messages;

beforeEach(() => {
  opened = [];
  injected = [];
  messages = [];
  mock = installMock({
    tabs: {
      create: async ({ url }) => {
        assert.equal(url, 'about:blank', 'the tab is known before its first page loads');
        return { id: TAB };
      },
      update: async (id, { url }) => opened.push([id, url]),
      sendMessage: async (id, msg) => messages.push([id, msg.type]),
    },
  });
  mock.scripting.executeScript = async (details) => {
    injected.push(details);
    return [{ result: null }];
  };
});

const from = (url, { tabId = TAB, frameId = 0 } = {}) => ({ tab: { id: tabId }, frameId, url });
const page = (id) => from(pageFor(settingById(id)));
const loaded = (url, extra = {}) => googleOff.onLoaded({ tabId: TAB, frameId: 0, url, ...extra });
const lastPage = () => opened.at(-1)?.[1];
const sessionRules = () => mock.declarativeNetRequest.state.session;

/* ---------------- the catalog ---------------- */

test('every setting says where it is, what it records and what turning it off costs', () => {
  const ids = ALL_SETTINGS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of ALL_SETTINGS) {
    const url = new URL(s.url);
    assert.equal(url.protocol, 'https:', s.id);
    assert.ok(GOOGLE_HOSTS.includes(url.hostname), `${s.id}: ${url.hostname}`);
    assert.ok(s.name && s.what && s.cost && s.names.length, s.id);
    assert.equal(new URL(pageFor(s)).searchParams.get('hl'), 'en');
  }
  assert.equal(GOOGLE_HOSTS.includes('accounts.google.com'), false, 'the helper never runs where passwords are typed');
  for (const s of LEFT_ALONE) assert.ok(s.name && s.why);
  assert.ok(MY_ACTIVITY.startsWith('https://myactivity.google.com/'));
  for (const s of BROWSER_SETTINGS) assert.ok(s.name && s.what && ['websites', 'services'].includes(s.area), s.id);
});

test('the helper presses exact words only, and none of them deletes, agrees or turns on', () => {
  const source = readFileSync(new URL('../extension/content/google-settings.js', import.meta.url), 'utf8');
  const words = [...source.matchAll(/const (TURN_OFF|TURN_ON|SAVE|CANCEL|GOT_IT|NO|CLOSE|GO_ON) = \[([\s\S]*?)\];\n/g)];
  assert.deepEqual(words.map(([, name]) => name), ['TURN_OFF', 'TURN_ON', 'SAVE', 'CANCEL', 'GOT_IT', 'NO', 'CLOSE', 'GO_ON']);
  const lists = Object.fromEntries(words.map(([, name, list]) => [name, [...list.matchAll(/"([^"]+)"|'([^']+)'/g)].map(([, a, b]) => a ?? b)]));
  const [, pattern, flags] = /const DELETES = \/(.*)\/(\w*);/.exec(source);
  const deletes = new RegExp(pattern, flags);
  const all = Object.values(lists).flat();
  assert.equal(new Set(all).size, all.length, 'each word means one thing');
  for (const [name, list] of Object.entries(lists)) {
    assert.ok(list.length > 5, name);
    for (const w of list) {
      assert.equal(w, w.toLowerCase().trim(), `${name}: ${w} is compared in lower case`);
      assert.doesNotMatch(w, /[.,!’]/, `${name}: ${w} is compared without these`);
      assert.doesNotMatch(w, deletes, w);
      assert.doesNotMatch(w, /agree|accept|allow|consent|akzept|zustimm|acept|accett|aceit|akkoord|zgadz|kabul|izin ver/, w);
    }
  }
  assert.equal(lists.TURN_OFF.length, lists.TURN_ON.length, 'both directions known in every language, so an off switch is recognised');
  assert.equal(lists.TURN_OFF.includes('kapat'), false, 'in Turkish, "Kapat" also means Close');
  assert.ok(lists.GO_ON.includes('ok') && lists.GO_ON.includes('done'), '"OK" under "Delete your activity?" would delete it: only where nothing is being decided');
  for (const label of ['delete old activity', 'turn off and delete activity', 'etkinliği sil', 'aktivitäten löschen', 'supprimer', 'eliminar', 'borrar todo', 'cancella', 'excluir', 'apagar', 'verwijderen', 'usuń', 'erase everything', 'clear history', 'remove all', 'reset']) {
    assert.match(label, deletes, label);
  }
  for (const label of ['use cameras', 'silent mode', 'manage activity', 'learn more', 'auto-save', 'no thanks', 'cancel']) assert.doesNotMatch(label, deletes, label);
  assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|innerHTML|insertAdjacentHTML/);
});

/* ---------------- the run ---------------- */

test('a run opens one tab, exempts it from blocking, and visits the ticked settings in order', async () => {
  const s = await googleOff.start(['ads', 'waa', 'nonsense']);
  assert.deepEqual([s.step, s.total, s.name], [1, 2, 'Web & App Activity'], 'in the catalog’s order');
  assert.deepEqual(opened, [[TAB, pageFor(settingById('waa'))]]);
  assert.deepEqual(sessionRules().map((r) => [r.id, r.action.type, r.condition.tabIds]), [[2, 'allow', [TAB]]]);

  await loaded(lastPage());
  assert.deepEqual(injected, [{ target: { tabId: TAB, frameIds: [0] }, files: ['content/google-settings.js'] }]);
  const job = await googleOff.job(page('waa'));
  assert.equal(job.item.id, 'waa');
  assert.deepEqual([job.changed, job.looks, job.step, job.total, job.account, job.back], [false, 0, 1, 2, true, false]);
  assert.ok(job.item.others.includes('YouTube History') && !job.item.others.includes('Web & App Activity'));

  // Switched off: the page is loaded afresh and read again before that counts.
  assert.deepEqual(await googleOff.report(page('waa'), { id: 'waa', state: 'off' }), { next: true });
  assert.equal(opened.length, 2);
  assert.equal(lastPage(), pageFor(settingById('waa')));
  const second = await googleOff.job(page('waa'));
  assert.deepEqual([second.changed, second.looks, second.step], [true, 1, 1]);
  assert.deepEqual(await store.get(store.KEYS.googleSettings, {}), {});
  assert.deepEqual(await googleOff.report(page('waa'), { id: 'waa', state: 'already-off' }), { next: true });
  assert.equal((await store.get(store.KEYS.googleSettings)).waa.state, 'off');

  // The next one was off already; with it, the run is over.
  assert.equal(lastPage(), pageFor(settingById('ads')));
  const { summary } = await googleOff.report(page('ads'), { id: 'ads', state: 'already-off' });
  assert.equal(summary.title, '2 of 2 settings are off');
  assert.equal(summary.text, 'Turned off: Web & App Activity.\nWas off already: Personalized ads.');
  assert.equal(sessionRules().length, 0, 'the exemption ends with the run');
  const { run, known } = await googleOff.status();
  assert.equal(run.over, 'finished');
  assert.deepEqual(Object.fromEntries(Object.entries(known).map(([id, k]) => [id, k.state])), { waa: 'off', ads: 'already-off' });
  assert.equal(await googleOff.job(page('ads')), null, 'no more work after the run');
});

test('still on on the fresh copy: pressed once more, then the user is asked, and their word is checked', async () => {
  const at = page('youtube');
  const id = 'youtube';
  await googleOff.start([id]);
  for (const look of [1, 2]) {
    assert.equal(await googleOff.pressing(at, { id }), true, `press ${look}`);
    assert.deepEqual(await googleOff.report(at, { id, state: 'off' }), { next: true });
    assert.equal((await googleOff.job(at)).looks, look);
  }
  assert.equal(await googleOff.pressing(at, { id }), false, 'twice is enough');
  await googleOff.asking(at, { id });
  assert.equal((await googleOff.status()).run.waiting, 'you');
  assert.deepEqual(await store.get(store.KEYS.googleSettings, {}), {}, 'nothing is called off yet');

  // "It is off now": read on one more fresh copy.
  const pages = opened.length;
  assert.deepEqual(await googleOff.report(at, { id, state: 'by-you' }), { next: true });
  assert.equal(opened.length, pages + 1);
  assert.equal((await googleOff.status()).run.waiting, null);
  const { summary } = await googleOff.report(at, { id, state: 'already-off' });
  assert.equal(summary.text, 'Turned off: YouTube History.');
  assert.equal((await store.get(store.KEYS.googleSettings)).youtube.state, 'off');
});

test('where the fresh copy cannot tell either, the user’s word stands; said twice, it is not doubted again', async () => {
  for (const [id, then] of [['youtube', 'not-found'], ['waa', 'by-you']]) {
    await googleOff.start([id]);
    await googleOff.report(page(id), { id, state: 'by-you' });
    const { summary } = await googleOff.report(page(id), { id, state: then });
    assert.equal((await store.get(store.KEYS.googleSettings))[id].state, 'by-you');
    assert.equal(summary.title, '1 of 1 setting is off');
  }
  await googleOff.start(['youtube']);
  const { summary } = await googleOff.report(page('youtube'), { id: 'youtube', state: 'skipped' });
  assert.equal(summary.text, 'Skipped: YouTube History.');
});

test('something unknown came up: the page is loaded again, three times at most', async () => {
  const id = 'waa';
  const popup = ['Stop saving', 'Cancel'];
  await googleOff.start([id]);
  await googleOff.pressing(page(id), { id });
  assert.deepEqual(await googleOff.report(page(id), { id, state: 'again', popup }), { next: true });
  assert.equal(lastPage(), pageFor(settingById(id)));
  const { summary } = await googleOff.report(page(id), { id, state: 'already-off' });
  assert.equal(summary.text, 'Turned off: Web & App Activity.', 'that was enough');
  assert.equal('popup' in (await store.get(store.KEYS.googleSettings)).waa, false, 'and it did not need the user');

  // Nothing was pressed: a page that shows no switch is not "turned off".
  await googleOff.start([id]);
  const results = [];
  for (let i = 0; i < 4; i++) results.push(await googleOff.report(page(id), { id, state: 'again' }));
  assert.deepEqual(results, [{ next: true }, { next: true }, { next: true }, null], 'then the user is asked');
  await googleOff.report(page(id), { id, state: 'not-found' });
  assert.equal((await store.get(store.KEYS.googleSettings)).waa.state, 'not-found');
});

test('what the unknown buttons were called is kept when it needed the user: a few short words, nobody’s data', async () => {
  const id = 'ads';
  await googleOff.start([id]);
  await googleOff.report(page(id), { id, state: 'again', popup: ['Stop showing', 'me@example.com', 'Order 12', 'x'.repeat(31), 7, null, 'Cancel', 'a', 'b', 'c', 'd', 'e'] });
  await googleOff.report(page(id), { id, state: 'again', popup: 'not a list' });
  await googleOff.asking(page(id), { id });
  await googleOff.report(page(id), { id, state: 'skipped' });
  const { ads } = await store.get(store.KEYS.googleSettings);
  assert.deepEqual([ads.state, ads.popup], ['skipped', ['Stop showing', 'Cancel', 'a', 'b', 'c', 'd']]);
});

test('a page that cannot be read again is said to be unconfirmed, not off', async () => {
  await googleOff.start(['timeline']);
  await googleOff.report(page('timeline'), { id: 'timeline', state: 'off' });
  const { summary } = await googleOff.report(page('timeline'), { id: 'timeline', state: 'not-found' });
  assert.equal((await store.get(store.KEYS.googleSettings)).timeline.state, 'unchecked');
  assert.equal(summary.title, '0 of 1 setting is off');
  assert.match(summary.text, /Turned off, but the page did not show it afterwards/);
});

test('a page that loads itself again after the press: that load is the second look', async () => {
  await googleOff.start(['ads', 'waa']);
  assert.equal(await googleOff.pressing(page('waa'), { id: 'waa' }), true);
  const pages = opened.length;
  assert.deepEqual(await googleOff.report(page('waa'), { id: 'waa', state: 'already-off' }), { next: true });
  assert.equal((await store.get(store.KEYS.googleSettings)).waa.state, 'off', 'turned off by the run, not "was off already"');
  assert.equal(opened.length, pages + 1, 'on to the next setting, without loading this one a third time');
  // The count starts anew with each setting.
  const { summary } = await googleOff.report(page('ads'), { id: 'ads', state: 'already-off' });
  assert.equal(summary.text, 'Turned off: Web & App Activity.\nWas off already: Personalized ads.');

  // … and one whose switch cannot be found any more is not called missing from the account.
  await googleOff.start(['youtube']);
  await googleOff.pressing(page('youtube'), { id: 'youtube' });
  await googleOff.report(page('youtube'), { id: 'youtube', state: 'not-found' });
  assert.equal((await store.get(store.KEYS.googleSettings)).youtube.state, 'unchecked');
});

test('a page that reloads without keeping the change does not have the helper press for ever', async () => {
  await googleOff.start(['waa']);
  const asked = [];
  for (let i = 0; i < 4; i++) asked.push(await googleOff.pressing(page('waa'), { id: 'waa' }));
  assert.deepEqual(asked, [true, true, false, false]);
  assert.equal((await googleOff.status()).run.over, null, 'the panel asks the user');

  await googleOff.start(['waa']);
  assert.equal(await googleOff.pressing(page('waa'), { id: 'ads' }), false, 'only for the setting it is at');
  await googleOff.stop();
  assert.equal(await googleOff.pressing(page('waa'), { id: 'waa' }), false, 'nor after "Stop"');
});

test('messages count only from the run’s own tab, its main frame, and Google’s settings pages', async () => {
  await googleOff.start(['waa']);
  const url = pageFor(settingById('waa'));
  for (const sender of [
    from(url, { tabId: 99 }),
    from(url, { frameId: 4 }),
    from('https://accounts.google.com/v3/signin/identifier'),
    from('https://evil.example/personalization/settings/waa'),
    from('not a url'),
    { tab: undefined, frameId: 0, url },
  ]) {
    assert.equal(await googleOff.job(sender), null, sender.url);
    assert.equal(await googleOff.pressing(sender, { id: 'waa' }), false);
    assert.equal(await googleOff.report(sender, { id: 'waa', state: 'off' }), null);
    await googleOff.asking(sender, { id: 'waa' });
    assert.equal(await googleOff.choose(sender, { choice: 'stop' }), null);
  }
  for (const msg of [{ id: 'ads', state: 'off' }, { id: 'waa', state: 'constructor' }, { id: 'waa', state: 'made up' }]) {
    assert.equal(await googleOff.report(page('waa'), msg), null, JSON.stringify(msg));
  }
  const { run } = await googleOff.status();
  assert.deepEqual([run.over, run.step, run.waiting], [null, 1, null], 'the run stands where it was');
});

test('the helper is injected in the run’s tab only, and never on a sign-in page', async () => {
  await loaded(pageFor(settingById('waa')));
  assert.equal(injected.length, 0, 'no run, no helper');
  await googleOff.start(['waa']);
  await loaded(lastPage(), { tabId: 99 });
  await loaded(lastPage(), { frameId: 3 });
  await loaded(lastPage(), { documentLifecycle: 'prerender' });
  await loaded('https://accounts.google.com/v3/signin/identifier?continue=x');
  await loaded('https://mail.google.com/mail/u/0/');
  assert.equal(injected.length, 0);
  assert.equal((await googleOff.status()).run.waiting, 'sign-in');
  assert.deepEqual(googleOff.PAGE_FILTERS.map((f) => f.hostEquals), [...GOOGLE_HOSTS, 'accounts.google.com']);
});

test('after signing in, the run goes back to the setting’s page if Google lands elsewhere, and does not loop', async () => {
  await googleOff.start(['waa']);
  const signIn = 'https://accounts.google.com/v3/signin/identifier';
  const elsewhere = 'https://myactivity.google.com/?continue=x';
  for (let i = 0; i < 3; i++) {
    await loaded(signIn);
    await loaded(elsewhere);
    assert.equal(opened.length, 2 + i, 'sent back to the setting');
    assert.equal(injected.length, 0);
  }
  await loaded(signIn);
  await loaded(elsewhere);
  assert.equal(opened.length, 4, 'three times at most');
  assert.equal(injected.length, 1, 'then the helper runs where it is');
  await loaded(signIn);
  await loaded(pageFor(settingById('waa')));
  assert.equal(injected.length, 2);
  assert.equal((await googleOff.status()).run.waiting, null);
});

test('signed out, the user can go on with what Google keeps about the browser', async () => {
  await googleOff.start(ALL_IDS);
  const welcome = from('https://myactivity.google.com/?continue=x');
  assert.deepEqual(await googleOff.choose(welcome, { choice: 'signed-out' }), { next: true });
  assert.equal(lastPage(), pageFor(SIGNED_OUT_SETTINGS[0]));
  const job = await googleOff.job(page('out-search'));
  assert.deepEqual([job.item.id, job.step, job.total, job.account], ['out-search', 1, 2, false]);
  await googleOff.report(page('out-search'), { id: 'out-search', state: 'already-off' });
  assert.equal((await googleOff.job(page('out-ads'))).item.tabs, true);
  await googleOff.report(page('out-ads'), { id: 'out-ads', state: 'off' });
  const { summary } = await googleOff.report(page('out-ads'), { id: 'out-ads', state: 'already-off' });
  assert.equal(summary.title, '2 of 2 settings are off');
});

test('stopping from Settings tells the page at once; closing the tab ends the run', async () => {
  await googleOff.start(['waa', 'youtube']);
  await googleOff.report(page('waa'), { id: 'waa', state: 'already-off' });
  await googleOff.stop();
  assert.deepEqual(messages, [[TAB, 'google:stopped']]);
  let { run } = await googleOff.status();
  assert.equal(run.over, 'stopped');
  assert.equal(run.text, 'Was off already: Web & App Activity.\nNot done: YouTube History.');
  assert.equal(sessionRules().length, 0);

  await googleOff.start(['youtube']);
  await googleOff.onTabRemoved(99);
  assert.equal((await googleOff.status()).run.over, null);
  await googleOff.onTabRemoved(TAB);
  ({ run } = await googleOff.status());
  assert.deepEqual([run.over, run.text], ['closed', 'Not done: YouTube History.']);
  await loaded(pageFor(settingById('youtube')));
  assert.equal(injected.length, 0);
});

test('a run needs at least one setting; a new run replaces the old one', async () => {
  await assert.rejects(googleOff.start([]), /Tick at least one/);
  await assert.rejects(googleOff.start('waa'), /Tick at least one/);
  await assert.rejects(googleOff.start(['out-ads']), /Tick at least one/, 'signed-out settings are offered in the panel only');
  await googleOff.start(['waa']);
  await googleOff.start(['ads']);
  assert.equal((await googleOff.status()).run.name, 'Personalized ads');
  assert.equal(sessionRules().length, 1);
});

test('without access to Google’s pages it says so, instead of opening a tab where nothing happens', async () => {
  let asked;
  mock.permissions = { contains: async (p) => ((asked = p), false) };
  await assert.rejects(googleOff.start(['waa']), /does not let Lapwing work on Google’s pages/);
  assert.deepEqual(asked, { origins: GOOGLE_HOSTS.map((h) => `https://${h}/*`) });
  assert.deepEqual([opened.length, sessionRules().length, (await googleOff.status()).run], [0, 0, null]);
  mock.permissions = { contains: async () => true };
  await googleOff.start(['waa']);
  assert.equal(opened.length, 1);
});

/* ---------------- the way back ---------------- */

const known = () => store.get(store.KEYS.googleSettings, {});
/** A whole turn-off run through these, each ending as it says here. */
async function turnOffRun(ends) {
  await googleOff.start(Object.keys(ends));
  for (const { id } of ACCOUNT_SETTINGS.filter((s) => s.id in ends)) {
    if (ends[id] === 'off') await googleOff.report(page(id), { id, state: 'off' });
    await googleOff.report(page(id), { id, state: ends[id] === 'off' ? 'already-off' : ends[id] });
  }
}

test('"Put back" is about what a run turned off, also after a later check found it off already', async () => {
  assert.deepEqual((await googleOff.status()).toPutBack, []);
  await assert.rejects(googleOff.putBack(), /Nothing here was turned off/);
  assert.equal(opened.length, 0);

  await turnOffRun({ waa: 'off', timeline: 'already-off', ads: 'skipped' });
  assert.deepEqual((await googleOff.status()).toPutBack, ['waa'], 'not what was off before, nor what was skipped');
  await turnOffRun({ waa: 'already-off', timeline: 'already-off' }); // "Check them again"
  assert.equal((await known()).waa.state, 'already-off');
  assert.deepEqual((await googleOff.status()).toPutBack, ['waa']);

  // What was kept by versions before "Put back" counts as well, and so does what was turned off without an account.
  const at = 1;
  await store.set(store.KEYS.googleSettings, {
    search: { state: 'off', at }, waa: { state: 'by-you', at }, youtube: { state: 'unchecked', at },
    ads: { state: 'not-found', at }, partners: { state: 'skipped', at }, 'out-ads': { state: 'off', at },
  });
  assert.deepEqual((await googleOff.status()).toPutBack, ['search', 'waa', 'youtube', 'out-ads']);
  const s = await googleOff.putBack();
  assert.deepEqual([s.back, s.step, s.total, s.name], [true, 1, 4, 'Search Services History']);
  assert.equal(lastPage(), pageFor(settingById('search')));
});

test('an older version’s check overwrote who turned it off: such a setting is shown as well, and the panel says it is not known', async () => {
  // Turned off by the first run, found off by a second one, with a version that kept only the latter.
  const at = 1;
  await store.set(store.KEYS.googleSettings, { search: { state: 'off', at }, personal: { state: 'already-off', at }, timeline: { state: 'already-off', at } });
  assert.deepEqual((await googleOff.status()).toPutBack, ['search', 'personal', 'timeline']);
  await turnOffRun({ search: 'already-off', personal: 'already-off', youtube: 'already-off' }); // one more check, with this version
  assert.deepEqual((await googleOff.status()).toPutBack, ['search', 'personal', 'timeline'], 'youtube was off before, and this version knows it');

  await googleOff.putBack();
  const unsure = [];
  for (const id of ['search', 'personal', 'timeline']) {
    unsure.push((await googleOff.job(page(id))).unsure);
    await googleOff.report(page(id), { id, state: id === 'timeline' ? 'skipped' : 'on' });
  }
  assert.deepEqual(unsure, [false, true, true]);
  assert.deepEqual((await googleOff.status()).toPutBack, ['timeline']);
  await turnOffRun({ timeline: 'off' });
  await googleOff.putBack();
  assert.equal((await googleOff.job(page('timeline'))).unsure, false, 'turned off by a run in the meantime');
});

test('on the way back nothing may be pressed; what the user turns on is theirs again, what they leave off can be put back later', async () => {
  await turnOffRun({ waa: 'off', youtube: 'off', ads: 'off', endorsements: 'off' });
  await googleOff.putBack();
  const job = await googleOff.job(page('waa'));
  assert.deepEqual([job.back, job.changed, job.account, job.item.id, job.item.url], [true, false, true, 'waa', pageFor(settingById('waa'))]);
  assert.equal(await googleOff.pressing(page('waa'), { id: 'waa' }), false);
  for (const state of ['off', 'already-off', 'again', 'by-you', 'constructor']) {
    assert.equal(await googleOff.report(page('waa'), { id: 'waa', state }), null, `"${state}" means nothing here`);
  }
  assert.equal(await googleOff.choose(page('waa'), { choice: 'signed-out' }), null, 'nor is there a way on without the account');
  assert.equal((await googleOff.status()).run.step, 1);

  await googleOff.asking(page('waa'), { id: 'waa' });
  assert.equal((await googleOff.status()).run.waiting, 'you');
  const pages = opened.length;
  assert.deepEqual(await googleOff.report(page('waa'), { id: 'waa', state: 'on' }), { next: true });
  assert.equal(opened.length, pages + 1, 'the user saw it: no second look');
  assert.deepEqual([(await known()).waa.state, (await known()).waa.ours], ['on', undefined]);

  await googleOff.report(page('youtube'), { id: 'youtube', state: 'skipped' });
  assert.equal((await known()).youtube.state, 'off', '"Leave it off": as it was');
  await googleOff.report(page('ads'), { id: 'ads', state: 'unavailable' });
  const { summary } = await googleOff.report(page('endorsements'), { id: 'endorsements', state: 'on' });
  assert.equal(summary.title, '2 of 4 settings are on again');
  assert.equal(summary.text, 'On again: Web & App Activity, Your name and photo in ads.\nNot found: Personalized ads.\nLeft off: YouTube History.');
  assert.deepEqual((await googleOff.status()).toPutBack, ['youtube', 'ads']);
  assert.equal(sessionRules().length, 0, 'the exemption ends with this run, too');

  // Off again, by a new run: the helper presses as it always did.
  await googleOff.start(['waa']);
  assert.equal((await googleOff.job(page('waa'))).back, false);
  assert.equal(await googleOff.pressing(page('waa'), { id: 'waa' }), true);
  await googleOff.report(page('waa'), { id: 'waa', state: 'already-off' });
  assert.deepEqual((await googleOff.status()).toPutBack, ['waa', 'youtube', 'ads']);
});

test('a way back that is stopped keeps the rest for later; without an account it goes by the browser’s own pages', async () => {
  await turnOffRun({ waa: 'off', youtube: 'off' });
  await googleOff.putBack();
  await googleOff.report(page('waa'), { id: 'waa', state: 'on' });
  await googleOff.stop();
  const { run, toPutBack } = await googleOff.status();
  assert.deepEqual([run.over, run.text, toPutBack], ['stopped', 'On again: Web & App Activity.\nNot done: YouTube History.', ['youtube']]);

  await store.set(store.KEYS.googleSettings, { 'out-search': { state: 'off', at: 1 } });
  await googleOff.putBack();
  const job = await googleOff.job(page('out-search'));
  assert.deepEqual([job.account, job.item.others], [false, SIGNED_OUT_SETTINGS.filter((s) => s.id !== 'out-search').flatMap((s) => s.names)]);
});

test('the helper’s way back has no way to press anything', () => {
  const source = readFileSync(new URL('../extension/content/google-settings.js', import.meta.url), 'utf8');
  const [guide] = /async function guide\(\) \{[\s\S]*?\n    \}\n/.exec(source);
  assert.ok(guide.includes("report('on')"));
  assert.doesNotMatch(guide, /press(?:Fully)?\(|passing\(|look\(|escape\(|settled\(|turnOff|\.click\(|dispatchEvent|\.checked/);
  // … and what runs before it looks for popups to pass only when turning off.
  const before = source.slice(source.indexOf('async function main()'), source.indexOf('async function guide()'));
  assert.deepEqual(before.match(/.*\b(?:look|passing|press|turnOff)\(.*/g).map((l) => l.trim()), ['const find = job.back ? read : () => look(read);']);
  assert.match(source, /if \(job\.back\) return guide\(\);\n\n    \/\*\* Once per page load/, 'and the pressing part comes after it');
});

/* ---------------- the browser's own switches ---------------- */

function fakePrivacy(values, level = 'controllable_by_this_extension') {
  const states = Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { value, level }]));
  const own = structuredClone(states);
  const area = (name) =>
    Object.fromEntries(
      BROWSER_SETTINGS.filter((s) => s.area === name && s.id in states).map(({ id }) => [
        id,
        {
          get: async () => ({ value: states[id].value, levelOfControl: states[id].level }),
          set: async ({ value }) => {
            if (value) throw new Error('only to be switched off');
            states[id] = { value, level: 'controlled_by_this_extension' };
          },
          clear: async () => {
            states[id] = structuredClone(own[id]);
          },
        },
      ]),
    );
  return { states, websites: area('websites'), services: area('services') };
}

test('browser switches: only what is on is turned off, and it can be put back', async () => {
  assert.equal(await browserPrivacy.status(), null, 'nothing to read before the permission is given');
  await assert.rejects(browserPrivacy.turnOff(['topicsEnabled']), /did not allow/);
  const privacy = fakePrivacy({ topicsEnabled: false, adMeasurementEnabled: true, hyperlinkAuditingEnabled: true, searchSuggestEnabled: true });
  mock = installMock({ privacy });
  const before = await browserPrivacy.status();
  assert.deepEqual(before, {
    topicsEnabled: 'off', fledgeEnabled: 'missing', adMeasurementEnabled: 'on', hyperlinkAuditingEnabled: 'on', alternateErrorPagesEnabled: 'missing', searchSuggestEnabled: 'on',
  });
  const after = await browserPrivacy.turnOff(['topicsEnabled', 'adMeasurementEnabled', 'hyperlinkAuditingEnabled', 'fledgeEnabled', 'webRTCIPHandlingPolicy']);
  assert.deepEqual([after.topicsEnabled, after.adMeasurementEnabled, after.hyperlinkAuditingEnabled, after.searchSuggestEnabled], ['off', 'off-by-us', 'off-by-us', 'on'], 'the unticked one stays');
  assert.deepEqual(await browserPrivacy.putBack(), before);
});

test('browser switches: one set by a policy is reported, not fought; Firefox is not offered them', async () => {
  mock = installMock({ privacy: fakePrivacy({ hyperlinkAuditingEnabled: true }, 'controlled_by_other_extensions') });
  assert.equal((await browserPrivacy.status()).hyperlinkAuditingEnabled, 'locked');
  assert.equal((await browserPrivacy.turnOff(['hyperlinkAuditingEnabled'])).hyperlinkAuditingEnabled, 'locked');
  mock = installMock({ privacy: fakePrivacy({ hyperlinkAuditingEnabled: true }), runtime: { getBrowserInfo: async () => ({ name: 'Firefox' }) } });
  assert.equal(browserPrivacy.offered(), false);
  assert.equal(await browserPrivacy.status(), null);
});
