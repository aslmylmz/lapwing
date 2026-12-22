/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * What a page, and the browser, make of the typing in the decoy tab. Used by
 * the Chrome and the Firefox run. The stand-in engine reports which events its
 * search box got and whether the browser made them (isTrusted); the browser's
 * own database of form entries shows whether it would offer a decoy query as a
 * suggestion later.
 */

import { readFileSync } from 'node:fs';

const START = (box) => `http://search.example/?box=${box}`;

/** Runs in the extension: the decoy tab's own script types into the page's search box, in a background tab. */
const drive = (api, url, text) => `(async () => {
  const tab = await ${api}.tabs.create({ url: ${JSON.stringify(url)}, active: false });
  // Firefox calls a new tab complete before its page has begun to load.
  const loaded = (t) => t.status === 'complete' && t.url === ${JSON.stringify(url)};
  while (!loaded(await ${api}.tabs.get(tab.id))) await new Promise((r) => setTimeout(r, 100));
  // From the root: Firefox resolves a relative path against the page this runs in. It also reports a failure in the result only.
  const [injected] = await ${api}.scripting.executeScript({ target: { tabId: tab.id }, files: ['/content/engagement.js'] });
  if (injected.error) throw new Error(String(injected.error.message ?? injected.error));
  const send = (msg) => ${api}.tabs.sendMessage(tab.id, { tmnAgent: true, selector: '[name="q"]', form: 'form', submit: 'button', ...msg }, { frameId: 0 });
  const press = (type, ch) => send({ cmd: 'key', action: { type, ch } });
  await send({ cmd: 'focusSearch' });
  await press('selectAll');
  for (const ch of ${JSON.stringify(text)}) await press('char', ch); // whole characters
  for (const step of [['char', 'x'], ['backspace'], ['enter']]) await press(...step); // a slip, corrected
  return tab.id;
})()`;

const edits = (report) => report.seen.filter((e) => e.type !== 'keydown');
const told = (report) => {
  const counts = {};
  for (const e of report.seen) {
    const key = `${e.type}${e.trusted ? '' : ' (made by a script)'}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return `${report.box}: ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ')}`;
};

/**
 * @param inExt      run an expression in the extension, where `api` is its API object
 * @param typeAsUser real key presses: open the address, replace what is in the box, press Enter
 * @param formFiles  the files this browser keeps form entries in
 */
export async function typingChecks({ server, api, inExt, typeAsUser, formFiles, check, section, waitUntil }) {
  section('Decoys: typing');
  const { typed } = server.state;
  const sessions = typed.slice();
  if (sessions.length) {
    check('in the sessions so far, every edit in the engine’s search box was the browser’s own (isTrusted)', sessions.every((r) => edits(r).length > 1 && edits(r).every((e) => e.trusted)), `${sessions.length} typed; ${told(sessions.at(-1))}`);
  }

  const queries = { input: 'sourdough hydration chart', textarea: 'naïve “İstanbul” ferry 🍞 times' };
  for (const [kind, text] of Object.entries(queries)) {
    const tab = await inExt(drive(api, START(kind), text));
    const report = await waitUntil(() => typed.slice(sessions.length).find((r) => r.box === kind), { timeoutMs: 8000, label: `what the ${kind} got` }).catch(() => null);
    check(`typing into ${kind === 'input' ? 'an input' : 'a textarea'}, in a background tab: the query arrives as typed`, report?.now === text && report.hidden === true, JSON.stringify(report && { now: report.now, hidden: report.hidden }));
    check(
      '… and text, correction and sending are the browser’s own events (isTrusted); only the key presses are made up',
      Boolean(report) &&
        edits(report).every((e) => e.trusted) &&
        report.seen.filter((e) => e.type === 'input' && e.how === 'insertText').length === [...text].length + 1 &&
        report.seen.filter((e) => e.type === 'input' && e.how === 'deleteContentBackward').length === 1 &&
        report.seen.filter((e) => e.type === 'submit').length === 1,
      report ? told(report) : 'no report',
    );
    await inExt(`${api}.tabs.remove(${tab}).then(() => true)`);
  }

  // A box the browser will not edit for us: the agent changes the text itself, as it always did.
  const without = 'tide tables by hand';
  const before = typed.length;
  const inertTab = await inExt(drive(api, `${START('input')}&inert`, without));
  const inert = await waitUntil(() => typed[before], { timeoutMs: 8000, label: 'what the box without focus got' }).catch(() => null);
  check('a box that cannot take the focus still gets the query, with events made by the extension', inert?.now === without && inert.seen.some((e) => e.type === 'input' && !e.trusted), inert ? `${inert.now}; ${told(inert)}` : 'no report');
  await inExt(`${api}.tabs.remove(${inertTab}).then(() => true)`);

  // The same box, used by a person: that entry shows the browser keeps such things, and when it has written them down.
  const own = 'my own search for a ferry';
  const remembers = (text) =>
    formFiles.some((file) => {
      try {
        return readFileSync(file).includes(text);
      } catch {
        return false; // not written yet
      }
    });
  await typeAsUser(START('input'), own);
  const kept = await waitUntil(() => remembers(own), { timeoutMs: 20000, label: 'the user’s own entry' }).catch(() => false);
  check('the browser remembers what you type into that box, to suggest it later', kept, kept ? '' : 'not found: the next check says nothing');
  const decoys = [queries.input, without, ...sessions.map((r) => r.now)];
  const leaked = decoys.filter(remembers);
  check('… but no decoy query, so none turns up among your suggestions', kept && leaked.length === 0, leaked.join(' | '));
}
