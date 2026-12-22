/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * "Genuine clicks and keys" (Settings › Decoys; off by default): decoy clicks,
 * key presses, mouse movement and wheel turns made by the browser itself.
 *
 * The browser marks every event with who made it (isTrusted), and no script
 * can set that mark. The one way an extension has is the browser's debugging
 * interface, in Chromium only: input sent through it is the browser's own. The
 * price is a bar in every window, "… started debugging this browser", for as
 * long as it is in use.
 *
 * The page agent (content/engagement.js) stays in charge of what to do and
 * asks here before each event. Where the answer is no, it makes that event
 * itself, as it does with the switch off. The answer is yes only
 *   - in the decoy tab of the running session, which take() took hold of;
 *   - on the search engine's own pages. There the tab also passes for one in
 *     front, as the browser does not deliver mouse movement to a hidden one.
 *     On the sites a decoy visits it stays hidden: they would count their ads
 *     as seen, and advertisers would pay for what nobody saw;
 *   - while the tab is not in front of the user. Their own clicks take the tab
 *     over (simulator.js), and have to be told from these.
 *
 * Only Input and Emulation commands are sent, made here from a few checked
 * fields. Nothing is read from the page this way.
 */

import { api, quietly, withTimeout } from './api.js';

const PROTOCOL = '1.3';
const PATIENCE_MS = 3000; // for an answer; input usually has one within 10 ms
const SHIFT = 8; // modifier bits of the protocol
const MAIN_MODIFIER = { ctrl: 2, meta: 4 };

/** What the bar's Cancel, and its X, are called in onDetach. */
const CANCELLED = 'canceled_by_user';

/** Only the package for Chromium browsers has the permission; Firefox has no such interface. */
export const offered = () => typeof api?.debugger?.attach === 'function';

let held = null; // { tabId, isOurs, inFront }: the tab of the running session
let made = 0; // events the browser made since take()

const send = (tabId, method, params) => withTimeout(api.debugger.sendCommand({ tabId }, method, params), PATIENCE_MS, method);

/**
 * Take hold of the decoy tab for a session. `isOurs` tells whether an address
 * is one of the search engine's pages. False where the browser refuses (a
 * policy, another debugger on the tab): the session then runs the usual way.
 */
export async function take(tabId, isOurs) {
  made = 0;
  if (!offered()) return false;
  // Left over from a background that was stopped in the middle of a session.
  await quietly(() => api.debugger.detach({ tabId }));
  try {
    await api.debugger.attach({ tabId }, PROTOCOL);
  } catch (e) {
    console.warn('[TMN] genuine clicks: the browser refused', e?.message ?? e);
    return false;
  }
  held = { tabId, isOurs, inFront: false };
  // The tab still shows the extension's own idle page. From here the first results page begins like one the user opened.
  await passForFront(true);
  return held !== null;
}

/** Let go of the tab: the session goes on the usual way, and the bar goes a few seconds later. */
export async function letGo(tabId = held?.tabId) {
  held = null;
  if (tabId != null && offered()) await quietly(() => api.debugger.detach({ tabId }));
}

/** How many events the browser has made for this session, or the last one. */
export const count = () => made;

/** Is this the tab of a session that has the browser make its events? */
export const holds = (tabId) => held !== null && held.tabId === tabId;

/** Have the page believe that its tab is in front of the user and has the focus, or stop that. */
async function passForFront(on) {
  const ours = held;
  if (!ours || ours.inFront === on) return;
  ours.inFront = on;
  try {
    await send(ours.tabId, 'Emulation.setFocusEmulationEnabled', { enabled: on });
  } catch (e) {
    console.warn('[TMN] genuine clicks', e?.message ?? e);
    if (held === ours) await letGo();
  }
}

/** The tab now shows this page. */
export const follow = (url) => passForFront(Boolean(held?.isOurs(url)));

/** Is it worth asking, on the page the decoy tab shows now? */
export const ready = () => Boolean(held?.inFront);

/** Is this tab in front of the user? A tab of a window that is behind others may be. */
export async function seen(tab) {
  if (!tab?.active) return false;
  const win = await quietly(() => api.windows.get(tab.windowId));
  return win?.state !== 'minimized';
}

const MOUSE = { move: 'mouseMoved', press: 'mousePressed', release: 'mouseReleased', wheel: 'mouseWheel' };
const KEYS = { keydown: 'keyDown', keyup: 'keyUp' };
// What a key does to the text. A Mac leaves that to the system, which these key presses never pass through.
const EDITS = { selectAll: 'selectAll', backspace: 'deleteBackward', caretEnd: 'moveToEndOfDocument' };
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

/** The command for an event the agent asks for, or null if that is not one. */
export function commandFor({ kind, x, y, dy, key, code, keyCode, char, shift, main, edit } = {}) {
  if (Object.hasOwn(MOUSE, kind)) {
    if (![x, y].every((n) => Number.isFinite(n) && n >= 0)) return null;
    const event = { type: MOUSE[kind], x, y };
    if (kind === 'press' || kind === 'release') Object.assign(event, { button: 'left', buttons: kind === 'press' ? 1 : 0, clickCount: 1 });
    if (kind === 'wheel') {
      if (!Number.isFinite(dy)) return null;
      Object.assign(event, { deltaX: 0, deltaY: dy });
    }
    return ['Input.dispatchMouseEvent', event];
  }
  if (Object.hasOwn(KEYS, kind)) {
    if (!text(key, 20)) return null;
    const event = {
      type: KEYS[kind],
      key: text(key, 20),
      code: text(code, 20),
      windowsVirtualKeyCode: Number.isInteger(keyCode) ? keyCode : 0,
      modifiers: (shift ? SHIFT : 0) + (MAIN_MODIFIER[main] ?? 0),
    };
    if (kind === 'keydown' && text(char, 4)) event.text = event.unmodifiedText = text(char, 4);
    if (kind === 'keydown' && Object.hasOwn(EDITS, edit)) event.commands = [EDITS[edit]];
    return ['Input.dispatchKeyEvent', event];
  }
  return null;
}

/** The agent asks for an event. True: the browser made it. False: the agent makes it itself. */
export async function make(sender, input) {
  const ours = held;
  if (!ours?.inFront || sender.tab?.id !== ours.tabId || sender.frameId !== 0 || !ours.isOurs(sender.url)) return false;
  const command = commandFor(input);
  if (!command || (await seen(sender.tab)) || held !== ours) return false;
  try {
    await send(ours.tabId, ...command);
  } catch (e) {
    // Let go of in the meantime, or no answer at all: the rest of the session goes the usual way.
    if (held !== ours || e?.name === 'TimeoutError' || /not attached/i.test(String(e?.message))) {
      if (held === ours) await letGo();
      return false;
    }
    // Anything else comes from a page that leaves because of this very event.
  }
  made += 1;
  return true;
}

/** Tell when the user ends it on the browser's bar. Call at the top level, so that this wakes the background. */
export function listen(onCancel) {
  api?.debugger?.onDetach?.addListener(({ tabId }, reason) => {
    if (held?.tabId === tabId) held = null;
    if (reason === CANCELLED) onCancel();
  });
}
