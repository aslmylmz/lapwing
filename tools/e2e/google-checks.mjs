/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Chrome checks for "Turn off Google's tracking" and "Put back" (Settings ›
 * Google), against the stand-in account in google-mock.mjs. Called by run.mjs.
 */

import { ACCOUNT_SETTINGS } from '../../extension/data/google-settings.js';
import { attach, findTarget } from './cdp.mjs';
import { freshGoogle } from './google-mock.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The helper's panel sits in a closed shadow root: read it, and press it, the way a user would (real mouse events). */
async function readPanel(tab) {
  const { root } = await tab.send('DOM.getDocument', { depth: -1, pierce: true });
  const walk = (node, visit) => {
    visit(node);
    for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) walk(child, visit);
  };
  let section = null;
  walk(root, (n) => {
    if (n.nodeName === 'SECTION' && n.attributes?.includes('Lapwing')) section = n;
  });
  if (!section) return null;
  const texts = [];
  const buttons = {};
  walk(section, (n) => {
    if (n.nodeType === 3) texts.push(n.nodeValue);
    if (n.nodeName === 'BUTTON') buttons[n.children?.[0]?.nodeValue ?? ''] = n.nodeId;
  });
  return { text: texts.join(' | '), buttons };
}

async function clickAt(tab, x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) await tab.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
}

async function pressPanel(tab, label) {
  const panel = await readPanel(tab);
  const nodeId = panel?.buttons[label];
  if (!nodeId) throw new Error(`no "${label}" in the panel: ${panel?.text ?? 'no panel'}`);
  const { model } = await tab.send('DOM.getBoxModel', { nodeId });
  const [x1, y1, , , x3, y3] = model.content;
  await clickAt(tab, (x1 + x3) / 2, (y1 + y3) / 2);
}

/** What a person does: a real click on the control with this text, or on `css` where it has none. Of several, the one in front. */
async function clickOn(tab, text, css = 'button, [role="button"], [role="menuitem"]') {
  const spot = await waitFor(() =>
    tab.evaluate(`(() => {
      const says = (el) => el.innerText.replace('arrow_drop_down', '').trim();
      for (const el of [...document.querySelectorAll(${JSON.stringify(css)})].reverse()) {
        if (${JSON.stringify(text)} !== null && says(el) !== ${JSON.stringify(text)}) continue;
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect(), [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
        if (el.contains(document.elementFromPoint(x, y))) return [x, y];
      }
      return null;
    })()`),
  );
  if (!spot) throw new Error(`nothing to click: ${text ?? css}`);
  await clickAt(tab, ...spot);
}

async function waitFor(fn, timeoutMs = 8000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(200)) {
    const value = await fn().catch(() => null);
    if (value) return value;
  }
  return null;
}

/**
 * @param ctl the Settings page (attached)
 * @param inSw evaluate in the service worker
 */
export async function googleChecks({ cdp, server, ctl, call, inSw, check, section, waitUntil }) {
  section('Google: turning off its own tracking (stand-in account)');
  if (!server.tlsPort) {
    console.log('    note: no openssl, so the HTTPS stand-in for Google is not there: skipped');
    return;
  }
  const g = () => server.state.google;
  const runNow = () => call('google:status').then((s) => s.run);
  const over = (timeoutMs = 120_000) => waitUntil(() => runNow().then((r) => (r?.over ? r : null)), { timeoutMs, intervalMs: 500, label: 'end of the run' });
  const inSettings = (expr) => ctl.evaluate(expr);
  const badges = () => inSettings(`Object.fromEntries([...document.querySelectorAll('#googleList .setting')].map((r) => [r.querySelector('input').dataset.id, r.querySelector('.badge')?.textContent ?? null]))`);
  const runTabId = () => inSw(`chrome.storage.session.get('googleRun').then((s) => s.googleRun?.tabId ?? null)`);
  const closeRunTab = async () => inSw(`chrome.tabs.remove(${await runTabId()}).catch(() => {})`);
  const ticks = () => inSettings(`[...document.querySelectorAll('#googleList input')].filter((i) => i.checked).map((i) => i.dataset.id)`);
  const startSays = () => inSettings(`document.getElementById('googleStart').textContent`);
  const tickOnly = (ids) => inSettings(`document.querySelectorAll('#googleList input').forEach((i) => { if (i.checked !== ${JSON.stringify(ids)}.includes(i.dataset.id)) i.click(); })`);
  /** Press the start button, and attach to the tab it opens. */
  const start = async () => {
    const before = new Set((await cdp.send('Target.getTargets')).targetInfos.map((t) => t.targetId));
    await inSettings(`document.getElementById('googleStart').click()`);
    const target = await findTarget(cdp, (t) => t.type === 'page' && !before.has(t.targetId), 10_000);
    return attach(cdp, target.targetId);
  };
  const panelSays = (tab, pattern, timeoutMs = 25_000) =>
    waitUntil(() => readPanel(tab).then((p) => (p && pattern.test(p.text) ? p : null), () => null), { timeoutMs, label: `panel: ${pattern}` }).catch(() => readPanel(tab).catch(() => null));
  const where = (tab) => tab.evaluate('location.href').catch(() => '');
  const hitsOf = (path, since) => server.hits((h) => h.t >= since && h.path === path).length;
  const traps = () => g().events.filter((e) => /^(delete|wrong|turned-on|chrome):/.test(e));

  /* ---------------- everything, signed in ---------------- */
  server.state.google = freshGoogle();
  await inSettings(`document.getElementById('google').scrollIntoView()`);
  const atFirst = await ticks();
  check('Settings lists Google’s settings, all ticked at first', atFirst.join() === ACCOUNT_SETTINGS.map((s) => s.id).join(), atFirst.join(', '));
  let t = Date.now();
  let tab = await start();
  const rule = await waitUntil(() => inSw(`chrome.declarativeNetRequest.getSessionRules().then((r) => r.find((x) => x.id === 2) ?? null)`), { timeoutMs: 5000, label: 'exemption' }).catch(() => null);
  check('one tab opens for Google’s pages, in front, with nothing blocked in it', rule?.action.type === 'allow' && rule.condition.tabIds[0] === (await runTabId()) && (await inSw(`chrome.tabs.get(${await runTabId()}).then((x) => x.active)`)), JSON.stringify(rule?.condition));
  const busy = await waitUntil(() => inSettings(`(() => { const s = document.getElementById('googleStatus').textContent; return /^Working/.test(s) && !document.getElementById('googleStop').hidden && [...document.querySelectorAll('#googleList input')].every((i) => i.disabled) ? s : null; })()`), { timeoutMs: 8000, label: 'status' }).catch(() => null);
  check('… and Settings follows it, with a Stop button and the ticks locked', Boolean(busy), busy ?? 'no status');
  let run = await over().catch(runNow);
  console.log(`    ${((Date.now() - t) / 1000).toFixed(0)} s; ${run.title}\n    ${run.text.replace(/\n/g, '\n    ')}`);
  check('it gets through all of them by itself', run.over === 'finished', run.over ?? `stuck at ${run.name}: ${(await readPanel(tab))?.text ?? 'no panel'}`);
  const left = Object.entries(g().on).filter(([id, on]) => on && !['chrome', 'out-search', 'out-ads'].includes(id)).map(([id]) => id);
  check('every setting that was on is off in the account', left.length === 0, left.join(', ') || g().events.join(' '));
  check('nothing else was pressed: no "delete", no neighbouring setting, nothing turned on', traps().length === 0, traps().join(', '));
  check('each was read again from a fresh copy of its page', hitsOf('/personalization/settings/waa', t) === 2 && hitsOf('/home', t) === 2 && hitsOf('/activitycontrols/location', t) === 1, `waa ${hitsOf('/personalization/settings/waa', t)}, ads ${hitsOf('/home', t)}, timeline ${hitsOf('/activitycontrols/location', t)}`);
  const shown = await badges();
  check(
    'Settings shows what came of each, the one Google has not brought out yet included',
    shown.search === 'not found in your account' && ['personal', 'waa', 'youtube', 'timeline', 'ads', 'partners', 'endorsements'].every((id) => shown[id] === 'off'),
    JSON.stringify(shown),
  );
  check('… and what is off has lost its tick: the button does what is left', (await ticks()).join() === 'search' && (await startSays()) === 'Turn off the ticked ones', `ticked: ${await ticks()}; button: ${await startSays()}`);
  check('… and the panel sums it up', /7 of 8 settings are off/.test((await panelSays(tab, /finished/, 5000))?.text ?? ''), (await readPanel(tab))?.text);
  check('the exemption from blocking ends with the run', (await inSw(`chrome.declarativeNetRequest.getSessionRules().then((r) => r.filter((x) => x.id === 2).length)`)) === 0);
  await pressPanel(tab, 'See the list').catch(() => {});
  const front = await waitUntil(() => inSw(`chrome.tabs.query({ active: true }).then((tabs) => tabs.find((x) => x.url.startsWith(chrome.runtime.getURL('options/')))?.url ?? null)`), { timeoutMs: 5000, label: 'settings in front' }).catch(() => null);
  check('"See the list" brings Settings to the front, at this section', front?.endsWith('#google'), front ?? 'not in front');
  await closeRunTab();

  /* ---------------- again: all off already ---------------- */
  const eventsBefore = g().events.length;
  await tickOnly([]);
  const again = await startSays();
  t = Date.now();
  tab = await start();
  run = await over();
  check(
    '"Check them again" goes through those that are off, and presses nothing',
    again === 'Check them again' && /^Was off already:/.test(run.text) && run.title === '7 of 7 settings are off' && g().events.length === eventsBefore,
    `${run.text} (${g().events.slice(eventsBefore).join(', ') || 'no presses'}; ${((Date.now() - t) / 1000).toFixed(0)} s)`,
  );
  await closeRunTab();

  /* ---------------- "Put back" ---------------- */
  const atStep = (name, timeoutMs = 25_000) => waitUntil(() => runNow().then((r) => (r?.name === name && r.waiting === 'you' ? r : null)), { timeoutMs, label: `waiting at ${name}` }).catch(runNow);
  const putBack = async () => {
    const targets = new Set((await cdp.send('Target.getTargets')).targetInfos.map((x) => x.targetId));
    await inSettings(`document.getElementById('googleBack').click()`);
    return attach(cdp, (await findTarget(cdp, (x) => x.type === 'page' && !targets.has(x.targetId), 10_000)).targetId);
  };
  const offered = () => inSettings(`({ button: document.getElementById('googleBack').checkVisibility() ? document.getElementById('googleBack').textContent : null, about: document.getElementById('googleBackAbout').checkVisibility() })`);
  const { toPutBack } = await call('google:status');
  const button = await offered();
  check(
    '"Put back" is offered for what Lapwing turned off, also after that check; not for the one that was off before',
    button.button === 'Put back' && button.about && toPutBack.join() === 'personal,waa,youtube,ads,partners,endorsements',
    `${JSON.stringify(button)}: ${toPutBack.join(', ')}`,
  );
  // "Turn on" works now, and the tour of the Web & App Activity page has not been taken yet.
  Object.assign(g(), { turnsOn: true, popups: true, met: new Set(['personal', 'youtube', 'timeline', 'ads', 'partners', 'endorsements']), events: [] });
  t = Date.now();
  tab = await putBack();
  const first = await panelSays(tab, /This is off\. To have it back, turn it on here yourself/);
  await atStep('Search personalization');
  await sleep(4000);
  check('it opens the first page, says what to do, and presses nothing itself', Boolean(first?.buttons['Leave it off']) && g().events.length === 0 && hitsOf('/search-personalization', t) === 1, `${first?.text ?? 'no panel'} (${g().events.join(', ') || 'nothing pressed'})`);
  const waits = await inSettings(`document.getElementById('googleStatus').textContent`);
  check('… and Settings says it is waiting for you', /1 of 6, Search personalization\. Turn it on there, or press “Leave it off”/.test(waits) && (await offered()).button === null, waits);
  await clickOn(tab, null, '[role="switch"]');
  await atStep('Web & App Activity');
  await sleep(4000);
  check('once you have turned that on it goes on by itself; Google’s popups there are left to you as well', g().events.join() === 'personal:on' && !g().met.has('waa') && (await tab.evaluate(`document.querySelector('[role="dialog"]')?.innerText ?? ''`)).includes('Welcome'), `${(await runNow()).name}; ${g().events.join(', ')}`);
  for (const text of ['Next', 'Next', 'Done', 'Turn on', 'Cancel']) await clickOn(tab, text);
  await sleep(3000);
  const undecided = await runNow();
  for (const text of ['Turn on', 'Turn on']) await clickOn(tab, text);
  await atStep('YouTube History');
  check('"Cancel" in Google’s question leaves you where you are, "Turn on" takes you to the next one', undecided.name === 'Web & App Activity' && g().events.join() === 'personal:on,met:waa,waa:on' && (await runNow()).name === 'YouTube History', `${undecided.name}, then ${(await runNow()).name}; ${g().events.join(', ')}`);
  for (const text of ['Turn on', 'Turn on', 'Got it']) await clickOn(tab, text); // … and that leads to another page
  const astray = await panelSays(tab, /not the page with the setting/);
  await pressPanel(tab, 'Open its page again').catch(() => {});
  await atStep('Personalized ads');
  check('where Google ends up on another page, the panel takes you back to the setting’s', Boolean(astray) && (await runNow()).name === 'Personalized ads' && g().on.youtube, `${astray?.text ?? 'no panel'}; now at ${(await runNow()).name}`);
  await panelSays(tab, /This is off/);
  await pressPanel(tab, 'Leave it off');
  await atStep('Personalized ads on partner sites');
  await inSettings(`document.getElementById('googleStop').click()`);
  run = await over(8000).catch(runNow);
  const then = await badges();
  check(
    '"Leave it off" leaves it, "Stop" ends it, and Settings shows how far it got',
    run.over === 'stopped' && run.title === '3 of 6 settings are on again' && /^On again: Search personalization, Web & App Activity, YouTube History\.\nLeft off: Personalized ads\.\nNot done: /.test(run.text) && then.waa === 'on again' && then.ads === 'off' && then.partners === 'off',
    `${run.title}: ${run.text.replace(/\n/g, ' ')} ${JSON.stringify(then)}`,
  );
  check('… with no tick at what you have put back: the next turning off leaves it alone', !(await ticks()).some((id) => ['personal', 'waa', 'youtube'].includes(id)), `ticked: ${(await ticks()).join(', ') || 'none'}`);
  await closeRunTab();

  tab = await putBack(); // the rest
  await atStep('Personalized ads');
  await panelSays(tab, /This is off/);
  await pressPanel(tab, 'Leave it off');
  await atStep('Personalized ads on partner sites');
  await clickOn(tab, null, '[role="switch"]');
  await atStep('Your name and photo in ads');
  const boxPanel = await panelSays(tab, /tick the box and press “Save”/);
  await clickOn(tab, null, 'input[type="checkbox"]');
  await sleep(4000);
  const unsaved = await runNow();
  await clickOn(tab, 'Save');
  run = await over(15_000).catch(runNow);
  check('a box that has to be saved: it waits for that, too', Boolean(boxPanel) && !unsaved.over && g().on.endorsements, `${boxPanel?.text ?? 'no panel'}; ${unsaved.over ?? 'still waiting before Save'}`);
  check(
    'a second "Put back" does the rest; in the end only what you left off is off, and nothing else was touched',
    run.over === 'finished' && run.title === '2 of 3 settings are on again' && !g().on.ads && !g().on.timeline && ['personal', 'waa', 'youtube', 'partners', 'endorsements'].every((id) => g().on[id]) && traps().length === 0,
    `${run.title}; ${g().events.join(', ')}`,
  );
  check('… and "Put back" stays for that one; the exemption from blocking has ended', (await call('google:status')).toPutBack.join() === 'ads' && (await offered()).button === 'Put back' && (await inSw(`chrome.declarativeNetRequest.getSessionRules().then((r) => r.filter((x) => x.id === 2).length)`)) === 0);
  await closeRunTab();

  // A record of an older version, which did not keep whose work it was.
  await inSw(`chrome.storage.local.set({ googleSettings: { timeline: { state: 'already-off', at: 1 } } }).then(() => true)`);
  await waitUntil(() => badges().then((b) => b.timeline === 'off' && b.ads === null), { timeoutMs: 5000, label: 'the old record in Settings' }).catch(() => {});
  tab = await putBack();
  const unsure = await panelSays(tab, /may have been off before Lapwing/);
  await pressPanel(tab, 'Leave it off');
  run = await over(8000).catch(runNow);
  check('where an older version did not note who turned it off, the panel says so', Boolean(unsure) && run.over === 'finished' && run.text === 'Left off: Timeline (where you have been).' && !g().on.timeline && traps().length === 0, `${unsure?.text ?? 'no panel'}; ${run.text}`);
  await closeRunTab();

  /* ---------------- the first time: everything Google pops up ---------------- */
  server.state.google = freshGoogle({ popups: true });
  await tickOnly(ACCOUNT_SETTINGS.map((s) => s.id));
  t = Date.now();
  tab = await start();
  const needed = new Set(); // what it had to ask the user for
  run = await waitUntil(() => runNow().then((r) => (r?.waiting && needed.add(`${r.name}: ${r.waiting}`), r?.over ? r : null)), { timeoutMs: 180_000, label: 'end of the run' }).catch(runNow);
  console.log(`    ${((Date.now() - t) / 1000).toFixed(0)} s; ${run.title}\n    ${run.text.replace(/\n/g, '\n    ')}\n    ${g().events.join(' ')}`);
  const stillOn = Object.entries(g().on).filter(([id, on]) => on && !['chrome', 'out-search', 'out-ads'].includes(id)).map(([id]) => id);
  check(
    'with welcomes, offers, questions and “Got it” in the way, it gets through all of them without you',
    run.over === 'finished' && needed.size === 0 && stillOn.length === 0,
    run.over ? [...needed, ...stillOn].join(', ') || run.title : `stuck at ${run.name}: ${(await readPanel(tab))?.text ?? 'no panel'}`,
  );
  check('… nothing deleted, turned on or accepted on the way, and no unknown button pressed', traps().length === 0, traps().join(', '));
  check('… the popups that can be answered were: a tour, cookies, two offers to turn something on, a page that is a welcome', ['waa', 'personal', 'youtube', 'timeline', 'ads'].every((page) => g().met.has(page)), [...g().met].join(', '));
  check('… two in unknown words were closed with Escape, one of them a modal window with the switch behind it', g().met.has('partners') && g().met.has('endorsements'), [...g().met].join(', '));
  const loads = { waa: hitsOf('/personalization/settings/waa', t), personal: hitsOf('/search-personalization', t), youtube: hitsOf('/product/youtube/controls', t), ads: hitsOf('/home', t), partners: hitsOf('/partnerads', t), endorsements: hitsOf('/shared-endorsements', t) };
  check(
    '… each page was loaded once more to see that the change is there; that also left the popups in unknown words behind',
    JSON.stringify(loads) === JSON.stringify({ waa: 2, personal: 2, youtube: 2, ads: 3, partners: 2, endorsements: 2 }) && /^Turned off: [^\n]*Personalized ads on partner sites/.test(run.text), // (the welcome of the ads page reloads it)
    JSON.stringify(loads),
  );
  await closeRunTab();

  /* ---------------- a question in words it does not know ---------------- */
  server.state.google = freshGoogle({ strange: true });
  await tickOnly(['waa']);
  t = Date.now();
  tab = await start();
  const puzzled = await panelSays(tab, /still shows it as on/, 60_000);
  check('a question in unknown words: two tries, nothing pressed there, then it asks you', Boolean(puzzled?.buttons['It is off now']) && g().events.length === 0 && hitsOf('/personalization/settings/waa', t) === 3, `${((Date.now() - t) / 1000).toFixed(0)} s, ${hitsOf('/personalization/settings/waa', t)} loads; ${g().events.join(', ') || 'nothing pressed'}; ${puzzled?.text}`);
  const status = await waitUntil(() => inSettings(`(() => { const s = document.getElementById('googleStatus').textContent; return /^Waiting for you/.test(s) ? s : null; })()`), { timeoutMs: 5000, label: 'status' }).catch(() => null);
  check('… and Settings says it is waiting for you', /please turn off Web & App Activity there/.test(status ?? ''), status ?? 'no such status');
  await pressPanel(tab, 'It is off now'); // … which is not true
  await waitUntil(() => hitsOf('/personalization/settings/waa', t) === 4, { timeoutMs: 8000, label: 'another look' }).catch(() => {});
  const doubts = await panelSays(tab, /still shows it as on/);
  check('“It is off now” is checked as well, on a fresh copy of the page', Boolean(doubts) && (await runNow()).over === null && g().events.length === 0, doubts?.text ?? 'no panel');
  // The user: "Turn off", "Turn off" in the menu, and the button it does not know.
  for (const text of ['Turn off', 'Turn off', 'Stop saving']) await clickOn(tab, text);
  run = await over(40_000).catch(runNow);
  check('… and once you have answered it, it goes on by itself', run?.over === 'finished' && run.text === 'Turned off: Web & App Activity.' && g().events.join() === 'waa:off', `${run?.text}; ${g().events.join(', ')}`);
  const line = await inSettings(`document.getElementById('google-waa').closest('.setting').innerText`);
  check('… and Settings keeps what the unknown buttons were called', /It needed you: .*“Cancel”.*“Stop saving”/.test(line) && (await badges()).waa === 'off', line.replace(/\s+/g, ' '));
  await closeRunTab();

  /* ---------------- its tab not in front ---------------- */
  server.state.google = freshGoogle();
  await tickOnly(['waa']);
  tab = await start();
  const runTab = await runTabId();
  await inSw(`chrome.tabs.query({ url: chrome.runtime.getURL('options/options.html*') }).then(([x]) => chrome.tabs.update(x.id, { active: true })).then(() => true)`);
  await sleep(6000);
  const meanwhile = { run: await runNow(), pressed: g().events.length, says: await inSettings(`document.getElementById('googleStatus').textContent`) };
  await inSw(`chrome.tabs.update(${runTab}, { active: true }).then(() => true)`);
  run = await over(30_000).catch(runNow);
  check('while you are in another tab it waits, and Settings says so', !meanwhile.run.over && meanwhile.pressed === 0 && /it waits while you are elsewhere/.test(meanwhile.says), `${meanwhile.says} (${meanwhile.pressed} pressed)`);
  check('… and back in front it goes on', run?.over === 'finished' && g().on.waa === false && traps().length === 0, run?.text);
  await closeRunTab();

  /* ---------------- a page it does not know ---------------- */
  server.state.google = freshGoogle({ changed: true });
  await tickOnly(['waa']);
  tab = await start();
  const asks = await panelSays(tab, /not clear which switch/);
  check('on a page with two unnamed switches it presses neither, and asks', /not clear which switch/.test(asks?.text ?? '') && g().events.length === 0, asks?.text ?? 'no panel');
  const at = await tab.evaluate(`(() => { const r = document.getElementById('right').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await clickAt(tab, ...at); // the user
  run = await over(40_000).catch(runNow);
  check('… once you have turned it off, it goes on by itself', run?.over === 'finished' && run.text === 'Turned off: Web & App Activity.', run?.text ?? 'still waiting');
  check('… having pressed nothing', g().events.join() === 'waa:off', g().events.join(', '));
  await closeRunTab();

  /* ---------------- a page that does not keep the change ---------------- */
  server.state.google = freshGoogle({ refuses: true });
  await tickOnly(['personal']);
  tab = await start();
  const still = await panelSays(tab, /still shows it as on/);
  await sleep(3000);
  check('a page that reloads itself and is still on: pressed twice at most, then it is yours', Boolean(still?.buttons.Skip) && g().events.join() === 'refused:personal,refused:personal', `${still?.text ?? 'no panel'}; ${g().events.join(', ')}`);
  await pressPanel(tab, 'Skip');
  run = await over(8000).catch(runNow);
  check('… "Skip" goes past it', run?.over === 'finished' && run.text === 'Skipped: Search personalization.' && (await badges()).personal === 'skipped', run?.text);
  await closeRunTab();

  /* ---------------- stopping ---------------- */
  server.state.google = freshGoogle();
  await tickOnly(['youtube', 'ads']);
  tab = await start();
  await panelSays(tab, /YouTube History/);
  await pressPanel(tab, 'Stop');
  run = await over(8000).catch(runNow);
  await sleep(6000);
  check('"Stop" in the panel ends it before anything is pressed', run?.over === 'stopped' && g().events.length === 0 && !(await readPanel(tab)), `${run?.over}; ${g().events.join(', ') || 'no presses'}`);
  await closeRunTab();
  tab = await start();
  await panelSays(tab, /YouTube History/);
  await inSettings(`document.getElementById('googleStop').click()`);
  run = await over(8000).catch(runNow);
  await sleep(6000);
  check('"Stop" in Settings does too', run?.over === 'stopped' && g().events.length === 0 && !(await readPanel(tab)), `${run?.over}; ${g().events.join(', ') || 'no presses'}`);
  await closeRunTab();
  tab = await start();
  await panelSays(tab, /YouTube History/);
  await closeRunTab();
  run = await over(8000).catch(runNow);
  check('… and so does closing the tab', run?.over === 'closed' && /^Not done: YouTube History, Personalized ads\.$/.test(run.text), run?.text);

  /* ---------------- signing in ---------------- */
  server.state.google = freshGoogle({ signedIn: false });
  await tickOnly(['waa']);
  tab = await start();
  const signedOut = await panelSays(tab, /not signed in/);
  check('signed out, the panel offers to sign in or to go on without', Boolean(signedOut?.buttons['Sign in'] && signedOut.buttons['Go on without']), signedOut?.text ?? 'no panel');
  await pressPanel(tab, 'Sign in');
  await waitUntil(() => where(tab).then((u) => u.startsWith('https://accounts.google.com/')), { timeoutMs: 8000, label: 'sign-in page' });
  const waiting = await waitUntil(() => inSettings(`(() => { const s = document.getElementById('googleStatus').textContent; return /sign in/.test(s) ? s : null; })()`), { timeoutMs: 8000, label: 'waiting' }).catch(() => null);
  await sleep(1500);
  check('on Google’s sign-in page it stays out: no panel, and Settings says it is waiting', !(await readPanel(tab)) && Boolean(waiting), waiting ?? 'no status');
  await tab.evaluate(`document.getElementById('next').click()`); // the user signs in
  run = await over(40_000).catch(runNow);
  check('… and after signing in it goes back to the setting and turns it off', run?.over === 'finished' && g().on.waa === false && traps().length === 0, `${run?.text}; ${g().events.join(', ')}`);
  await closeRunTab();

  /* ---------------- without an account ---------------- */
  server.state.google = freshGoogle({ signedIn: false, popups: true });
  await tickOnly(['waa']);
  tab = await start();
  await panelSays(tab, /not signed in/);
  await pressPanel(tab, 'Go on without');
  run = await over(60_000).catch(runNow);
  check(
    'without an account, what Google keeps about the browser is turned off: searches, and ads on each of the page’s tabs',
    run?.over === 'finished' && g().on['out-search'] === false && g().on['out-ads'] === false && g().on['out-web'] === false && traps().length === 0,
    `${run?.text}; ${g().events.join(', ')}`,
  );
  check('… past Google’s cookie question, which is refused, and a note about the page', ['out-search', 'out-ads'].every((page) => g().met.has(page)), g().events.join(', '));
  check('… the ads page loads itself again when that is done, and is still reported as turned off', run?.text === 'Turned off: Search customization, without an account, Personalized ads, without an account.', run?.text);
  await closeRunTab();

  /* ---------------- the browser's own switches ---------------- */
  const note = await inSettings(`({ brave: document.getElementById('braveNote').hidden, group: document.getElementById('browserGroup').hidden, names: [...document.querySelectorAll('#browserList label')].map((l) => l.textContent), ticked: [...document.querySelectorAll('#browserList input')].filter((i) => i.checked).length })`);
  check('"In this browser" lists Chrome’s own switches; the address-bar one is not ticked; no Brave note in Chrome', !note.group && note.brave && note.ticked === note.names.length - 1, JSON.stringify(note));

  /* ---------------- the way there ---------------- */
  const before = new Set((await cdp.send('Target.getTargets')).targetInfos.map((x) => x.targetId));
  const opened = (url) => findTarget(cdp, (x) => x.type === 'page' && !before.has(x.targetId) && url.test(x.url), 10_000);
  await inSw(`chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html?view=shield') }).then(() => true)`);
  const popup = await attach(cdp, (await opened(/popup\.html/)).targetId);
  await waitUntil(() => popup.evaluate(`document.readyState === 'complete' && document.getElementById('openGoogle')?.checkVisibility()`), { timeoutMs: 8000, label: 'popup link' });
  await popup.evaluate(`document.getElementById('openGoogle').click()`);
  const { targetId } = await opened(/options\.html#google$/);
  const settings = await attach(cdp, targetId);
  const place = () => settings.evaluate(`document.querySelector('#googleList input') ? Math.round(document.getElementById('google').getBoundingClientRect().top) : null`).catch(() => null);
  const inView = await waitUntil(async () => Math.abs((await place()) ?? 999) < 60, { timeoutMs: 8000, label: 'section in view' }).catch(() => false);
  check('the link in the toolbar popup opens Settings at this section', inView, `section at ${await place()} px`);
  await cdp.send('Target.closeTarget', { targetId });
}
