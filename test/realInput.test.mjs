import { test, beforeEach, mock as timers } from 'node:test';
import assert from 'node:assert/strict';
import { installMock } from './helpers/chrome-mock.mjs';
import * as realInput from '../extension/lib/realInput.js';

const TAB = 7;
const isOurs = (url) => new URL(url).hostname === 'engine.example';
const SERP = 'https://engine.example/search?q=x';

/** chrome.debugger and chrome.windows, as far as lib/realInput.js uses them. */
function browser({ refuse = null, answer = async () => {} } = {}) {
  const calls = [];
  const listeners = [];
  const state = { calls, windowState: 'normal', answer, sent: () => calls.filter(([name]) => name === 'send').map(([, method, params]) => [method, params]) };
  state.end = (tabId, reason) => listeners.forEach((fn) => fn({ tabId }, reason));
  installMock({
    windows: { get: async () => ({ state: state.windowState }) },
    debugger: {
      async attach({ tabId }, version) {
        calls.push(['attach', tabId, version]);
        if (refuse) throw new Error(refuse);
      },
      async detach({ tabId }) {
        calls.push(['detach', tabId]);
      },
      async sendCommand({ tabId }, method, params) {
        calls.push(['send', method, params]);
        return state.answer(tabId, method, params);
      },
      onDetach: { addListener: (fn) => listeners.push(fn) },
    },
  });
  return state;
}

const from = (more = {}) => ({ tab: { id: TAB, active: false, windowId: 1 }, frameId: 0, url: SERP, ...more });
const MOVE = { kind: 'move', x: 10, y: 20 };

beforeEach(async () => {
  browser();
  await realInput.letGo();
});

test('without the debugging interface (Firefox) it is not offered, and everything goes the usual way', async () => {
  installMock();
  assert.equal(realInput.offered(), false);
  assert.equal(await realInput.take(TAB, isOurs), false);
  assert.equal(realInput.ready(), false);
  assert.equal(await realInput.make(from(), MOVE), false);
  await realInput.letGo();
  realInput.listen(() => assert.fail('nothing to listen to'));
});

test('taking hold of the decoy tab: a leftover is let go first, and the tab passes for one in front', async () => {
  const b = browser();
  assert.equal(realInput.offered(), true);
  assert.equal(await realInput.take(TAB, isOurs), true);
  assert.deepEqual(b.calls, [
    ['detach', TAB],
    ['attach', TAB, '1.3'],
    ['send', 'Emulation.setFocusEmulationEnabled', { enabled: true }],
  ]);
  assert.equal(realInput.ready(), true);
  assert.equal(realInput.holds(TAB), true);
  assert.equal(realInput.holds(TAB + 1), false);
  assert.equal(realInput.holds(undefined), false);
  await realInput.letGo();
  assert.deepEqual(b.calls.at(-1), ['detach', TAB]);
  assert.equal(realInput.ready() || realInput.holds(TAB), false);
});

test('a browser that refuses leaves the session to run the usual way', async () => {
  const b = browser({ refuse: 'Another debugger is already attached to the tab with id: 7.' });
  assert.equal(await realInput.take(TAB, isOurs), false);
  assert.equal(realInput.ready(), false);
  assert.deepEqual(b.sent(), [], 'nothing is sent to a tab it does not hold');
  assert.equal(await realInput.make(from(), MOVE), false);
});

test('only the engine’s own pages get it: elsewhere the tab goes back to being a hidden one', async () => {
  const b = browser();
  await realInput.take(TAB, isOurs);
  await realInput.follow(SERP); // on already: nothing to send
  assert.equal(b.sent().length, 1);
  await realInput.follow('https://article.example/page');
  assert.deepEqual(b.sent().at(-1), ['Emulation.setFocusEmulationEnabled', { enabled: false }]);
  assert.equal(realInput.ready(), false);
  assert.equal(await realInput.make(from({ url: 'https://article.example/page' }), MOVE), false);
  await realInput.follow(SERP);
  assert.equal(realInput.ready(), true);
  assert.equal(await realInput.make(from(), MOVE), true);
});

test('an event is made only for the session’s tab, its top frame, and while nobody looks at the tab', async () => {
  const b = browser();
  assert.equal(await realInput.make(from(), MOVE), false, 'no session holds it');
  await realInput.take(TAB, isOurs);
  const before = b.calls.length;
  for (const [why, sender] of [
    ['another tab', from({ tab: { id: 8, active: false, windowId: 1 } })],
    ['a frame in the page', from({ frameId: 3 })],
    ['a page of another site, whatever the tab shows by now', from({ url: 'https://article.example/' })],
    ['the tab is in front of the user', from({ tab: { id: TAB, active: true, windowId: 1 } })],
    ['no tab at all', from({ tab: undefined })],
  ]) assert.equal(await realInput.make(sender, MOVE), false, why);
  assert.equal(b.calls.length, before, 'nothing was sent for any of them');

  b.windowState = 'minimized'; // the decoys' own minimised window: its tab is "active", but nobody sees it
  assert.equal(await realInput.make(from({ tab: { id: TAB, active: true, windowId: 1 } }), MOVE), true);
  assert.equal(realInput.count(), 1);
});

test('what is sent: mouse and key events only, built from the fields that belong to them', async () => {
  const b = browser();
  await realInput.take(TAB, isOurs);
  const made = async (input) => ((await realInput.make(from(), input)) ? b.sent().at(-1) : null);
  const mouse = (params) => ['Input.dispatchMouseEvent', params];
  const key = (params) => ['Input.dispatchKeyEvent', params];
  assert.deepEqual(await made({ ...MOVE, method: 'Page.navigate', button: 'right' }), mouse({ type: 'mouseMoved', x: 10, y: 20 }));
  assert.deepEqual(await made({ kind: 'press', x: 1, y: 2 }), mouse({ type: 'mousePressed', x: 1, y: 2, button: 'left', buttons: 1, clickCount: 1 }));
  assert.deepEqual(await made({ kind: 'release', x: 1, y: 2 }), mouse({ type: 'mouseReleased', x: 1, y: 2, button: 'left', buttons: 0, clickCount: 1 }));
  assert.deepEqual(await made({ kind: 'wheel', x: 1, y: 2, dy: -40 }), mouse({ type: 'mouseWheel', x: 1, y: 2, deltaX: 0, deltaY: -40 }));
  assert.deepEqual(await made({ kind: 'keydown', key: 'A', code: 'KeyA', keyCode: 65, char: 'A', shift: true }), key({ type: 'keyDown', key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 8, text: 'A', unmodifiedText: 'A' }));
  assert.deepEqual(await made({ kind: 'keyup', key: 'A', code: 'KeyA', keyCode: 65, char: 'A', shift: true }), key({ type: 'keyUp', key: 'A', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 8 }), 'letting go types nothing');
  assert.deepEqual(await made({ kind: 'keydown', key: 'a', code: 'KeyA', keyCode: 65, main: 'meta', edit: 'selectAll' }), key({ type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 4, commands: ['selectAll'] }));
  assert.deepEqual(await made({ kind: 'keydown', key: 'End', code: 'End', keyCode: 35, edit: 'caretEnd' }), key({ type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 0, commands: ['moveToEndOfDocument'] }));
  assert.deepEqual((await made({ kind: 'keydown', key: '🍞', code: '', keyCode: 0, char: '🍞' }))[1].text, '🍞', 'one character, two code units');

  const sent = b.sent().length;
  for (const input of [
    undefined, {}, { kind: 'evaluate', expression: '1' }, { kind: 'constructor', x: 1, y: 1 }, { kind: 'toString', key: 'a' },
    { kind: 'move' }, { kind: 'move', x: NaN, y: 1 }, { kind: 'press', x: -5, y: 1 }, { kind: 'move', x: '1', y: 2 }, { kind: 'wheel', x: 1, y: 1 }, { kind: 'wheel', x: 1, y: 1, dy: Infinity },
    { kind: 'keydown' }, { kind: 'keydown', key: 5 },
  ]) assert.equal(await realInput.make(from(), input), false, JSON.stringify(input));
  assert.equal(b.sent().length, sent, 'and none of it reached the browser');
  assert.equal(realInput.commandFor({ kind: 'keydown', key: 'x', edit: 'deleteToEndOfLine' })[1].commands, undefined, 'no other editing command');
  assert.equal(realInput.commandFor({ kind: 'keydown', key: 'x'.repeat(99), char: 'y'.repeat(99) })[1].text.length, 4);
});

test('an error from a page that leaves counts as made; a lost hold or no answer ends it for the session', async (t) => {
  const b = browser();
  await realInput.take(TAB, isOurs);
  b.answer = async () => {
    throw new Error('{"code":-32000,"message":"Inspected target navigated or closed"}');
  };
  assert.equal(await realInput.make(from(), { kind: 'release', x: 1, y: 1 }), true, 'a click must not be made twice');
  assert.equal(realInput.ready(), true);

  b.answer = async () => {
    throw new Error('Debugger is not attached to the tab with id: 7.');
  };
  assert.equal(await realInput.make(from(), MOVE), false);
  assert.equal(realInput.ready(), false);
  assert.equal(realInput.count(), 1, 'what was made before still counts');

  b.answer = async () => {};
  await realInput.take(TAB, isOurs);
  assert.equal(realInput.count(), 0, 'a new session counts from zero');
  t.after(() => timers.timers.reset());
  timers.timers.enable({ apis: ['setTimeout'] });
  b.answer = () => new Promise(() => {});
  const waiting = realInput.make(from(), MOVE);
  await new Promise((r) => setImmediate(r));
  timers.timers.tick(3000);
  assert.equal(await waiting, false);
  assert.equal(realInput.ready(), false, 'it would only wait again');
  assert.deepEqual(b.calls.at(-1), ['detach', TAB]);
});

test('"Put back" while the browser is at it: the agent makes that event itself', async () => {
  const b = browser();
  await realInput.take(TAB, isOurs);
  let fail;
  b.answer = () => new Promise((resolve, reject) => (fail = reject));
  const pending = realInput.make(from(), { kind: 'press', x: 1, y: 1 });
  await new Promise((r) => setImmediate(r));
  await realInput.letGo();
  fail(new Error('Detached while handling command.'));
  assert.equal(await pending, false);
});

test('Cancel on the browser’s bar is told on; a closed tab is not a wish to stop', async () => {
  const b = browser();
  let cancelled = 0;
  realInput.listen(() => cancelled++);
  await realInput.take(TAB, isOurs);
  b.end(99, 'target_closed');
  assert.equal(realInput.ready(), true, 'another tab');
  b.end(TAB, 'target_closed');
  assert.equal(realInput.ready(), false);
  assert.equal(cancelled, 0);
  await realInput.take(TAB, isOurs);
  b.end(TAB, 'canceled_by_user');
  assert.equal(realInput.ready(), false);
  assert.equal(cancelled, 1);
});
