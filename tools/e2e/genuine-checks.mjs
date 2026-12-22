/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Chrome checks for "Genuine clicks and keys" (lib/realInput.js): what a
 * results page and an article can tell about the decoys' input, that the user
 * notices no more than the browser's bar, and every way back. Called by run.mjs.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { attach } from './cdp.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Press "Cancel" on the browser's debugging bar. The DevTools protocol does not
 * reach the browser's own window; its UI DevTools do, which run.mjs switches on.
 */
async function pressCancel(userDataDir) {
  const port = readFileSync(path.join(userDataDir, 'UIDevToolsActivePort'), 'utf8').trim();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/0`);
  const waiting = new Map();
  ws.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    waiting.get(id)?.(error ? Promise.reject(new Error(error.message)) : result);
  };
  const soon = (promise, what) => Promise.race([promise, sleep(5000).then(() => Promise.reject(new Error(`no answer: ${what}`)))]);
  const ask = (method, params = {}) =>
    soon(new Promise((resolve) => {
      waiting.set(waiting.size + 1, resolve);
      ws.send(JSON.stringify({ id: waiting.size, method, params }));
    }), method);
  try {
    await soon(new Promise((resolve) => (ws.onopen = resolve)), 'connection');
    await ask('DOM.enable');
    await ask('CSS.enable');
    const { root } = await ask('DOM.getDocument');
    const find = (node, inBar = false) => {
      const name = `${node.nodeName} ${(node.attributes ?? []).join(' ')}`;
      if (inBar && /MdTextButton/.test(name)) return node.nodeId;
      for (const child of node.children ?? []) {
        const hit = find(child, inBar || /InfoBar/.test(name));
        if (hit) return hit;
      }
      return null;
    };
    const nodeId = find(root);
    if (!nodeId) return false;
    for (const type of ['mousePressed', 'mouseReleased']) await ask('DOM.dispatchMouseEvent', { nodeId, event: { type, x: 10, y: 10, button: 'left', wheelDirection: 'none' } });
    return true;
  } finally {
    ws.close();
  }
}

const isResults = (visit) => /^http:\/\/search\.example\/search\?q=/.test(visit.url);
const isArticle = (visit) => /\/page\/\d+$/.test(visit.url);
const INPUT = ['pointermove', 'mousemove', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'wheel', 'keydown', 'keypress', 'keyup'];
/** How many input events these pages got: { genuine, made up } by type. */
function tally(visits) {
  const genuine = {};
  const madeUp = {};
  for (const { events } of visits) {
    for (const type of INPUT) {
      if (events[type]) genuine[type] = (genuine[type] ?? 0) + events[type];
      if (events[`${type}!`]) madeUp[type] = (madeUp[type] ?? 0) + events[`${type}!`];
    }
  }
  return { genuine, madeUp, text: `genuine: ${list(genuine)}; made up: ${list(madeUp)}` };
}
const list = (counts) => Object.entries(counts).map(([type, n]) => `${n} ${type}`).join(', ') || 'none';

/**
 * @param ctl          the Settings page (attached)
 * @param page         the user's own page, in front (attached), in tab `userTab`
 * @param inSw         evaluate in the service worker
 * @param clickToolbar press the toolbar button on the page with this address
 * @param inProgress   wait for a session in one of these phases
 * @param decoyPage    attach to the page the decoy tab shows
 */
export async function genuineChecks({ cdp, userDataDir, server, ctl, call, inSw, page, userTab, clickToolbar, lastEntry, inProgress, decoyPage, check, section, waitUntil }) {
  section('Decoys: genuine clicks and keys');
  const { saw, typed } = server.state;
  const visits = (since, kind) => saw.filter((v) => v.t >= since && kind(v));
  const adHits = (since) => server.hits((h) => h.t >= since && h.host === 'ads.example').length;
  const tabId = () => inSw(`chrome.storage.local.get('decoyTab').then((s) => s.decoyTab?.tabId ?? null)`);
  // By the extension, that is: this test attaches to pages as well. (The command changes nothing.)
  const attached = (id) => inSw(`chrome.debugger.sendCommand({ tabId: ${id} }, 'Page.getLayoutMetrics').then(() => true, (e) => !/not attached/i.test(e.message))`);
  const isOn = () => inSw(`chrome.storage.local.get('settings').then((s) => s.settings.realInput)`);
  const settingsPage = () =>
    ctl.evaluate(`({ offered: !document.getElementById('realInputGroup').hidden, on: document.querySelector('[data-setting="realInput"]').checked, back: !document.getElementById('realInputBack').hidden, says: document.getElementById('realInputStatus').textContent })`);
  const switchOn = async () => {
    await ctl.evaluate(`document.querySelector('[data-setting="realInput"]').click()`);
    return waitUntil(() => settingsPage().then((s) => (s.back ? s : null)), { timeoutMs: 5000, label: 'switched on' }).catch(settingsPage);
  };
  const openPopup = async () => {
    const target = await clickToolbar(await inSw(`chrome.tabs.get(${userTab}).then((t) => t.url)`));
    const popup = await attach(cdp, target.targetId);
    await waitUntil(() => popup.evaluate(`document.readyState === 'complete' && Boolean(document.getElementById('tab-decoys'))`), { timeoutMs: 8000, label: 'popup loaded' });
    await popup.evaluate(`document.getElementById('tab-decoys').click()`);
    return { read: (expr) => popup.evaluate(expr), close: () => cdp.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {}) };
  };
  const ended = (since) =>
    waitUntil(async () => {
      if ((await call('getStatus')).session) return null;
      const entry = await lastEntry();
      return entry?.at >= since - 1000 ? entry : null;
    }, { timeoutMs: 240_000, intervalMs: 300, label: 'end of the session' });

  const usual = saw.filter((v) => isResults(v) && v.first === 'hidden' && v.last === 'hidden');
  if (usual.length) {
    const t = tally(usual);
    check('without it, a results page sees made-up clicks and keys, in a page nobody looks at', Object.keys(t.genuine).length === 0 && t.madeUp.click > 0 && t.madeUp.keydown > 0, `${usual.length} pages; ${t.text}`);
  }
  const atFirst = await settingsPage();
  check('Settings offers it, switched off, with nothing to put back', atFirst.offered && !atFirst.on && !atFirst.back, JSON.stringify(atFirst));

  /* ---------------- a whole session ---------------- */
  const on = await switchOn();
  check('… once it is on, there is a "Put back"', on.on && on.back && (await isOn()), JSON.stringify(on));
  await page.evaluate(`(() => { window.__mine = []; for (const type of ['blur', 'focus', 'visibilitychange', 'resize', ${INPUT.map((t) => `'${t}'`)}]) addEventListener(type, () => __mine.push(type), true); })()`);
  const mine = () => page.evaluate(`({ events: [...new Set(__mine)], focused: document.hasFocus(), height: innerHeight })`);
  const atRest = await mine();
  let since;
  let typedBefore;
  let entry;
  let decoy;
  let bar = 0;
  let wasAttached = false;
  const front = new Set();
  // Some sessions go from search to search by address and type nothing: then one more.
  for (let tries = 0; tries < 4 && !(entry && typed.length > typedBefore); tries++) {
    since = Date.now();
    typedBefore = typed.length;
    const { started } = await call('runNow');
    if (!tries) check('a session with it starts', started === true);
    await inProgress();
    decoy = await tabId();
    const entryP = ended(since);
    for (let over = false; !over; ) {
      bar = Math.max(bar, atRest.height - (await mine()).height);
      wasAttached ||= await attached(decoy);
      for (const id of await inSw(`chrome.tabs.query({ active: true }).then((tabs) => tabs.map((t) => t.id))`)) front.add(id);
      over = await Promise.race([entryP.then(() => true, () => true), sleep(400).then(() => false)]);
    }
    entry = await entryP;
  }
  const results = visits(since, isResults);
  const articles = visits(since, isArticle);
  const onResults = tally(results);
  check('it completes, and the log counts what the browser made', entry.outcome === 'completed' && entry.genuine > 20 && entry.clicks >= 1, `${entry.outcome} ${entry.why ?? ''}, ${entry.clicks} click(s), ${entry.genuine} events`);
  check('on the results pages every click, key press, pointer move and wheel turn is genuine (isTrusted)', results.length >= 3 && Object.keys(onResults.madeUp).length === 0 && ['pointermove', 'click', 'keydown', 'keyup'].every((type) => onResults.genuine[type] > 0), `${results.length} pages; ${onResults.text}`);
  // Coming back from a visited site, where the tab is a hidden one, takes the browser some milliseconds.
  const inFront = (v) => v.first === 'visible, focused' || (v.later[0]?.[0] === 'visible' && v.later[0][1] < 1000);
  const turns = (v) => `${v.first}${v.later.map(([state, ms]) => `, ${state} at ${ms} ms`).join('')}`;
  check('… and each of those pages passes for one in front, with the focus', results.every(inFront) && results[0].first === 'visible, focused', results.map(turns).join(' | '));
  const sent = typed.slice(typedBefore);
  check('… and the queries arrive as planned, key by key', sent.length > 0 && sent.every((r) => entry.queries.some((q) => q.text === r.now) && r.seen.every((e) => e.trusted)), sent.map((r) => r.now).join(' | ') || 'none was typed');
  const hiddenSoon = (v) => v.last === 'hidden' && (v.first === 'hidden' || v.later[0]?.[1] < 1000);
  check('on the sites it visits nothing changes: hidden, and no click or key there is genuine', articles.length === entry.clicks && articles.every((v) => hiddenSoon(v) && Object.keys(tally([v]).genuine).length === 0), articles.map((v) => `${turns(v)}; ${tally([v]).text}`).join(' | '));
  check('no ad was clicked', adHits(since) === 0);
  const after = await mine();
  check('your own tab stays in front and keeps the focus; no click or key of the decoys reaches it', after.events.every((type) => type === 'resize') && after.focused === atRest.focused && [...front].join() === String(userTab), `${after.events.join(', ') || 'no events'}; in front: ${[...front].join(', ')}`);
  check('the browser shows its bar while the session runs', wasAttached && bar > 20 && bar < 120, `${bar} px`);
  const gone = await waitUntil(async () => (await mine()).height === atRest.height, { timeoutMs: 12_000, label: 'bar gone' }).catch(() => false);
  check('… and takes it away afterwards, with nothing left attached', gone && !(await attached(decoy)));
  const badge = await ctl.evaluate(`chrome.runtime.sendMessage({ type: 'getLog' }).then((r) => r.result.log[0].genuine)`);
  check('the activity log has the number', badge === entry.genuine, String(badge));

  /* ---------------- pages that make it hard ---------------- */
  server.state.trap = server.state.eager = true;
  since = Date.now();
  await call('runNow');
  const hard = await ended(since);
  server.state.trap = server.state.eager = false;
  const pressed = visits(since, isResults).flatMap((v) => v.pressed);
  check('an ad that slides under the click at the last moment is hit, and goes nowhere', pressed.includes('http://ads.example/ad/trap') && adHits(since) === 0, pressed.join(', '));
  check('… and the result is opened after all', hard.outcome === 'completed' && hard.clicks >= 1 && visits(since, isArticle).length === hard.clicks, `${hard.outcome} ${hard.why ?? ''}, ${hard.clicks} click(s)`);
  const searches = server.hits((h) => h.t >= since && h.host === 'search.example' && h.path === '/search').map((h) => new URLSearchParams(h.search).get('q'));
  const backs = (await inSw(`globalThis.__e2e.events.filter((e) => e.kind === 'back' && e.t >= ${since}).length`)) ?? 0;
  check('a page that leaves during the key press is not searched twice', searches.length <= hard.queries.length + backs, `${searches.length} requests for ${hard.queries.length} queries and ${backs} return(s)`);

  /* ---------------- the ways back ---------------- */
  /** Run a session, do `what` in the middle of it, and see how it goes on. */
  const inTheMiddle = async (what) => {
    since = Date.now();
    await call('runNow');
    await waitUntil(async () => (await inProgress(['results', 'typing', 'thinking'])).step >= 1, { timeoutMs: 90_000, label: 'second query' });
    const before = await attached(await tabId());
    const at = Date.now();
    const did = await what();
    const letGo = await waitUntil(async () => !(await attached(await tabId())), { timeoutMs: 5000, intervalMs: 50, label: 'let go' }).then(() => Date.now() - at, () => null);
    const off = await waitUntil(async () => !(await isOn()), { timeoutMs: 3000, label: 'switched off' }).catch(() => false);
    const still = Boolean((await call('getStatus')).session);
    const entry = await ended(since);
    return { did, entry, ok: before && letGo !== null && off && still && entry.outcome === 'completed', text: `attached before ${before}, let go after ${letGo} ms, off ${off}, session still running ${still}; ${entry.outcome} ${entry.why ?? ''}, ${entry.genuine} events by the browser`, rest: tally(visits(since, (v) => isResults(v) && v.began > at + 1000)) };
  };

  const inPopup = await inTheMiddle(async () => {
    const popup = await openPopup();
    const line = await waitUntil(() => popup.read(`document.getElementById('realInputNote').hidden ? null : document.getElementById('realInputNote').textContent`), { timeoutMs: 5000, label: 'line in the popup' }).catch(() => null);
    await popup.read(`document.getElementById('realInputBack').click()`);
    const says = await waitUntil(() => popup.read(`document.getElementById('actionNote').hidden || !document.getElementById('realInputNote').hidden ? null : document.getElementById('actionNote').textContent`), { timeoutMs: 5000, label: 'answer in the popup' }).catch(() => null);
    await popup.close();
    return { line, says };
  });
  check('the popup says why there is a bar, with "Put back"', /bar/.test(inPopup.did.line ?? '') && /usual way/.test(inPopup.did.says ?? ''), JSON.stringify(inPopup.did));
  check('"Put back" in the middle of a session ends it at once, and the session carries on', inPopup.ok, inPopup.text);
  check('… the usual way', Object.keys(inPopup.rest.genuine).length === 0 && Object.keys(inPopup.rest.madeUp).length > 0, inPopup.rest.text);
  const followed = await settingsPage();
  check('Settings, open meanwhile, follows', !followed.on && !followed.back && followed.says === '', JSON.stringify(followed));

  await switchOn();
  const cancelled = await inTheMiddle(() => pressCancel(userDataDir).catch((e) => e.message));
  check('"Cancel" on the browser’s own bar does the same', cancelled.did === true && cancelled.ok, `pressed: ${cancelled.did}; ${cancelled.text}`);
  const told = await settingsPage();
  check('… and Settings says that this is why it is off', !told.on && !told.back && /browser’s bar/.test(told.says), JSON.stringify(told));

  /* ---------------- the user looks, then takes over ---------------- */
  await switchOn();
  check('switched on again, Settings no longer mentions that', (await settingsPage()).says.startsWith('On'), (await settingsPage()).says);
  const show = (id) => inSw(`chrome.tabs.update(${id}, { active: true }).then(() => true)`);
  since = Date.now();
  await call('runNow');
  await inProgress();
  const restlessTab = await tabId();
  let looks = 0;
  const restless = ended(since);
  for (let over = false; !over; looks++) {
    await show(restlessTab);
    await sleep(150 + Math.random() * 200);
    await show(userTab);
    over = await Promise.race([restless.then(() => true, () => true), sleep(150 + Math.random() * 400).then(() => false)]);
  }
  const looked = await restless;
  check('opening the decoy tab and leaving it again, over and over, is not taking it over', looked.outcome === 'completed', `opened ${looks} times; ${looked.outcome} ${looked.why ?? ''}, ${looked.genuine} events by the browser`);

  const BY_HAND = {
    scroll: (s) => s.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 320, y: 320, deltaX: 0, deltaY: 160 }),
    click: (s) => Promise.all(['mousePressed', 'mouseReleased'].map((type) => s.send('Input.dispatchMouseEvent', { type, x: 4, y: 4, button: 'left', clickCount: 1 }))),
    key: (s) => s.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 }),
  };
  /** Open the decoy tab in the middle of a session, watch it for a while, then take it over with the first scroll, click or key. */
  const watchAndTake = async (how) => {
    await show(userTab);
    since = Date.now();
    await call('runNow');
    await inProgress(['results', 'typing', 'thinking']);
    const opened = await tabId();
    await show(opened);
    const openedAt = Date.now();
    const running = async () => Boolean((await call('getStatus')).session);
    // Until a results page that was opened after that has had some input.
    const watched = await waitUntil(async () => {
      const s = await decoyPage(opened).catch(() => null);
      const now = await s?.evaluate(`window.__saw && performance.timeOrigin > ${openedAt} ? __saw : null`).catch(() => null);
      return (now && isResults(now) && Object.keys(now.events).length) || !(await running()) ? now : null;
    }, { timeoutMs: 60_000, intervalMs: 300, label: 'input while watched' }).catch(() => null);
    const wentOn = await running();
    for (let i = 0; i < 12 && (await running()); i++) {
      const s = await decoyPage(opened).catch(() => null);
      if (s) await BY_HAND[how](s).catch(() => {});
      await sleep(700);
    }
    return { watched, wentOn, entry: await ended(since), free: !(await attached(opened)) };
  };
  for (const how of Object.keys(BY_HAND)) {
    let seen = await watchAndTake(how);
    for (let i = 0; i < 3 && seen.entry.outcome === 'completed'; i++) seen = await watchAndTake(how); // the session was over before the test had done anything
    if (how === 'scroll') {
      check('while you watch, the decoys go on, with input of their own: yours can be told from it', seen.watched?.events && Object.keys(tally([seen.watched]).genuine).length === 0, seen.watched?.events ? tally([seen.watched]).text : 'nothing seen');
    }
    check(`… and your first ${how} there makes it your tab`, seen.wentOn && seen.entry.why === 'user-takeover' && seen.free, `${seen.entry.outcome} ${seen.entry.why ?? ''}${seen.wentOn ? '' : `, before any ${how}`}`);
  }
  await show(userTab);
  await ctl.evaluate(`document.getElementById('realInputBack').click()`);
  const back = await waitUntil(async () => !(await isOn()), { timeoutMs: 5000, label: 'put back' }).catch(() => false);
  check('"Put back" in Settings switches it off', back && !(await settingsPage()).back, JSON.stringify(await settingsPage()));
}
