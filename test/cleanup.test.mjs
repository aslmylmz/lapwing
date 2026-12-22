import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { installMock } from './helpers/chrome-mock.mjs';
import * as cleanup from '../extension/lib/cleanup.js';
import * as store from '../extension/lib/store.js';
import { KEYS } from '../extension/lib/store.js';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../extension/lib/settings.js';

const DAY = 86_400_000;
const T = 1_800_000_000_000;
const withShield = (patch) => sanitizeSettings({ ...structuredClone(DEFAULT_SETTINGS), shield: { ...DEFAULT_SETTINGS.shield, ...patch } });

const source = (file) => readFileSync(new URL(`../extension/content/${file}`, import.meta.url), 'utf8');
const names = (() => {
  const context = vm.createContext({});
  vm.runInContext(source('tracking-names.js'), context);
  return context.__tmnTrackingNames;
})();

let mock;
let removedCookies;
beforeEach(() => {
  removedCookies = [];
  mock = installMock({
    cookies: {
      async getAllCookieStores() {
        return [{ id: '0' }];
      },
      async getAll({ partitionKey }) {
        return partitionKey ? [] : [{ name: '_ga', domain: '.shop.example', path: '/', secure: true, storeId: '0' }];
      },
      async remove(details) {
        removedCookies.push(details);
        return details;
      },
    },
    tabs: { async query() { return []; } },
    history: { async search() { return []; } },
  });
});

const registered = () => mock.scripting.registered.get(cleanup.STORAGE_SCRIPT_ID) ?? null;

test('site-storage names: saved choices and tracking IDs go; the site’s own entries and opt-outs stay', () => {
  for (const key of ['uc_settings', 'ucData', '_sp_user_consent_1234', 'didomi_token', 'euconsent-v2', 'truste.eu.cookie.notice_preferences', 'cookieConsent', 'cookie_preferences', 'cookiesAccepted', 'gdpr_consent', 'OptanonConsent']) {
    assert.equal(names.storageKind(key), 'consent', key);
  }
  for (const key of ['ajs_anonymous_id', 'ajs_user_traits', 'AMP_unsent_0123456789', '_hjSessionUser_42', 'id5id', '_pubcid', '_ym_uid', 'cto_bundle', 'mp_abc_mixpanel', 'optimizely_data$$pending_events']) {
    assert.equal(names.storageKind(key), 'tracking', key);
  }
  for (const key of ['cart', 'theme', 'auth_token', 'session', 'cookie_cart', 'draft:42', 'mp_optout', 'cto_optout', 'ga-disable-G-1', 'consent_form_step', '']) {
    assert.equal(names.storageKind(key), null, `${key} stays`);
  }
  assert.equal(names.isKept('id', 'OPT_OUT'), true, 'an opt-out written in the value');
  assert.equal(names.isKept('uc_settings', JSON.stringify({ services: [{ name: 'Opt-out cookie', status: true }], padding: 'x'.repeat(40) })), false, 'a long record that merely mentions opting out is not one');
});

test('the cleaner removes only those entries, at once, and reports to the background', async () => {
  const entries = new Map([
    ['uc_settings', '{"consent":"all"}'],
    ['ajs_anonymous_id', '"a1b2"'],
    ['cart', '[1,2]'],
    ['mp_optout', '1'],
    ['consent_tracker', 'OPT_OUT'],
  ]);
  const sent = [];
  const localStorage = {
    get length() {
      return entries.size;
    },
    key: (i) => [...entries.keys()][i] ?? null,
    getItem: (k) => entries.get(k) ?? null,
    removeItem: (k) => entries.delete(k),
  };
  const context = vm.createContext({ localStorage, chrome: { runtime: { sendMessage: async (m) => sent.push(m) } } });
  vm.runInContext(source('tracking-names.js'), context);
  vm.runInContext(source('storage-wipe.js'), context);
  vm.runInContext(source('storage-wipe.js'), context); // a second injection in the same page does nothing
  assert.deepEqual([...entries.keys()], ['cart', 'mp_optout', 'consent_tracker']);
  // The message was built inside the vm's realm: compare it as plain data.
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ type: 'storage:cleaned', removed: { tracking: 1, consent: 1 } }]);
});

test('a wipe removes cookies at once and registers the cleaner for every site, before their scripts run', async () => {
  const record = await cleanup.wipe({ now: T });
  assert.equal(removedCookies.length, 1);
  assert.deepEqual(record.storage, { tracking: 0, consent: 0, sites: 0, until: T + cleanup.STORAGE_WINDOW_MS });
  assert.equal(record.auto, false);
  const script = registered();
  assert.deepEqual(
    { js: script.js, runAt: script.runAt, allFrames: script.allFrames, matches: script.matches, excludeMatches: script.excludeMatches },
    { js: ['content/tracking-names.js', 'content/storage-wipe.js'], runAt: 'document_start', allFrames: false, matches: ['http://*/*', 'https://*/*'], excludeMatches: undefined },
  );
  assert.deepEqual(await store.get(KEYS.lastWipe), record);
});

test('each cleaned site drops out of the cleaner, so a choice it saves later stays; counts add up', async () => {
  await cleanup.wipe({ now: T });
  await cleanup.noteCleaned('news.example', { tracking: 1, consent: 2 }, T + 1000);
  assert.deepEqual(registered().excludeMatches, ['*://news.example/*']);
  await cleanup.noteCleaned('news.example', { tracking: 0, consent: 1 }, T + 2000); // two tabs raced
  await cleanup.noteCleaned('shop.example', { tracking: 0, consent: 0 }, T + 3000);
  await cleanup.noteCleaned('[::1]', { tracking: 1, consent: 0 }, T + 4000); // no match pattern can name it
  assert.deepEqual(registered().excludeMatches, ['*://news.example/*', '*://shop.example/*']);
  const { storage } = await store.get(KEYS.lastWipe);
  assert.deepEqual(storage, { tracking: 2, consent: 3, sites: 2, until: T + cleanup.STORAGE_WINDOW_MS });
});

test('the cleaner stops when its window closes, or at the site cap, and sync restores it while open', async () => {
  await cleanup.wipe({ now: T });
  mock.scripting.registered.clear(); // the browser dropped it
  await cleanup.sync(withShield({}), T + DAY);
  assert.ok(registered(), 'restored while the window is open');
  const late = await cleanup.noteCleaned('news.example', { tracking: 1, consent: 0 }, T + 31 * DAY);
  assert.equal(late.counted, false);
  assert.equal(registered(), null, 'unregistered after 30 days');

  await cleanup.wipe({ now: T });
  const state = await store.get(KEYS.storageWipe);
  state.cleaned = Array.from({ length: cleanup.MAX_CLEANED_HOSTS - 1 }, (_, i) => `site${i}.example`);
  await store.set(KEYS.storageWipe, state);
  await cleanup.noteCleaned('one-more.example', { tracking: 0, consent: 0 }, T + 1000);
  assert.equal(registered(), null, 'stops at the cap');
});

test('automatic wipe: a period after the later of the last wipe and when it was chosen; never drifts; overdue runs soon', async () => {
  assert.equal(await cleanup.scheduleAutoWipe(withShield({ autoWipe: 'off' }), { now: T }), null);
  assert.equal(await mock.alarms.get(cleanup.WIPE_ALARM), undefined);

  const weekly = withShield({ autoWipe: 'weekly' });
  assert.equal(await cleanup.scheduleAutoWipe(weekly, { now: T }), T + 7 * DAY, 'choosing it does not wipe at once');
  assert.equal(await cleanup.scheduleAutoWipe(weekly, { now: T + DAY }), T + 7 * DAY, 'a worker restart does not push it back');
  await store.set(KEYS.lastWipe, { at: T + 2 * DAY });
  assert.equal(await cleanup.scheduleAutoWipe(weekly, { now: T + 2 * DAY }), T + 9 * DAY, 'a wipe by hand moves it');
  const daily = withShield({ autoWipe: 'daily' });
  assert.equal(await cleanup.scheduleAutoWipe(daily, { now: T + 3 * DAY }), T + 4 * DAY, 'a new schedule counts from now');
  assert.equal(await cleanup.scheduleAutoWipe(daily, { now: T + 30 * DAY }), T + 30 * DAY + 60_000, 'overdue: a minute after the browser starts');
  assert.equal((await mock.alarms.get(cleanup.WIPE_ALARM)).scheduledTime, T + 30 * DAY + 60_000);
  assert.equal(await cleanup.scheduleAutoWipe(withShield({ autoWipe: 'daily', enabled: false }), { now: T }), null, 'off while Guard is off');
  assert.deepEqual(await store.get(KEYS.autoWipe), {});
});

test('the automatic wipe waits for a running session, says when cookie access is missing, and otherwise wipes', async () => {
  const daily = withShield({ autoWipe: 'daily' });
  await cleanup.scheduleAutoWipe(daily, { now: T });

  const waited = await cleanup.onWipeAlarm(daily, { sessionRunning: true, now: T + DAY });
  assert.equal(waited.why, 'session');
  assert.equal((await mock.alarms.get(cleanup.WIPE_ALARM)).scheduledTime, T + DAY + 5 * 60_000);
  assert.equal(removedCookies.length, 0);

  const cookies = mock.cookies;
  delete mock.cookies;
  const blocked = await cleanup.onWipeAlarm(daily, { now: T + DAY + 1 });
  assert.equal(blocked.why, 'permission');
  assert.deepEqual(await cleanup.autoWipeState(daily), { schedule: 'daily', nextAt: T + 2 * DAY + 1, blocked: 'permission' });

  mock.cookies = cookies;
  const ran = await cleanup.onWipeAlarm(daily, { now: T + 2 * DAY + 1 });
  assert.equal(ran.ran, true);
  assert.equal(ran.record.auto, true);
  assert.equal(removedCookies.length, 1);
  assert.deepEqual(await cleanup.autoWipeState(daily), { schedule: 'daily', nextAt: T + 3 * DAY + 1, blocked: null });
});

test('settings: the schedule is one of four values', () => {
  assert.equal(DEFAULT_SETTINGS.shield.autoWipe, 'off');
  assert.equal(withShield({ autoWipe: 'weekly' }).shield.autoWipe, 'weekly');
  assert.equal(withShield({ autoWipe: 'hourly' }).shield.autoWipe, 'off');
});
