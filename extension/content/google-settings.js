/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * "Turn off Google's tracking", on Google's own settings pages. Injected by
 * lib/googleOff.js into the one tab that feature opened, page by page, and
 * never on a sign-in page.
 *
 * It does what a person would: finds the switch that belongs to this setting,
 * and if it is on, presses it and answers "Turn off" when Google asks. Rules:
 *   - the state is read first: a setting that is already off is not touched
 *     (pressing it would turn it on);
 *   - a control is pressed only if its whole label is one of the words below.
 *     "Turn off and delete activity" is not, so nothing is ever deleted;
 *   - "Turn off" is answered only to what appears because of the first press
 *     (a menu, a dialog, a step with "Cancel"), never to another setting;
 *   - Google's other popups (a welcome, "Got it", an offer to delete what is
 *     saved or to turn something on) are passed with the button that changes
 *     nothing: wayPast();
 *   - where something unknown comes up, none of its buttons is pressed. Before
 *     the first press it gets an Escape; after it, the background loads the
 *     page again, and what the setting says there counts;
 *   - what is still on then is left to the user: the panel names the setting,
 *     waits, and goes on once it reads as off.
 * On the way back ("Put back") it presses nothing at all: guide().
 * The wording is from Google's signed-out ad settings page, its help pages and
 * published walkthroughs, as they were on 2026-12-19.
 */
(() => {
  if (globalThis.__tmnGoogleSettings) return;
  globalThis.__tmnGoogleSettings = true;
  const ext = globalThis.browser ?? globalThis.chrome;

  const FIND_MS = 12_000; // for the page to show its switch
  const TAB_MS = 3_000; // … and for one tab of a page that has loaded
  const BARE_MS = 4_000; // no switch by then: the page may be a welcome itself, or keep the switch in a dialog
  const STEP_MS = 9_000; // for Google to react to a press
  const STUCK_MS = 4_000; // … and to move on from something unknown, or after "Turn off" was answered
  const SETTLE_MS = 1_200; // a setting must read as off this long, with nothing left to answer
  const CALM_MS = 700; // a popup must look the same this long before it is passed: more of it may be coming
  const INSIST_MS = 2_500; // a button that did nothing by then gets the events of a real press
  const MAX_ANSWERS = 15; // presses on one page

  // In English, Turkish, German, French, Spanish, Italian, Portuguese, Dutch and Polish; compared without . , and !
  const TURN_OFF = ['turn off', 'devre dışı bırak', 'deaktivieren', 'désactiver', 'desactivar', 'disattiva', 'desativar', 'uitzetten', 'wyłącz'];
  const TURN_ON = ['turn on', 'etkinleştir', 'aktivieren', 'activer', 'activar', 'attiva', 'ativar', 'aanzetten', 'włącz'];
  const SAVE = ['save', 'kaydet', 'speichern', 'enregistrer', 'guardar', 'salva', 'salvar', 'opslaan', 'zapisz'];
  const CANCEL = ['cancel', 'iptal', 'abbrechen', 'annuler', 'cancelar', 'annulla', 'annuleren', 'anuluj'];
  // Ways past a popup. These change nothing, wherever they are …
  const GOT_IT = ['got it', 'ok got it', 'got it thanks', 'anladım', 'verstanden', "j'ai compris", 'entendido', 'ho capito', 'entendi', 'begrepen', 'rozumiem'];
  const NO = [
    ...['no thanks', 'no thank you', 'not now', 'skip', 'skip for now', 'skip tour', 'maybe later', 'later', 'remind me later', 'dismiss', 'reject all'],
    ...['hayır teşekkürler', 'şimdi değil', 'atla', 'daha sonra', 'tümünü reddet', 'nein danke', 'nicht jetzt', 'jetzt nicht', 'überspringen', 'später', 'alle ablehnen'],
    ...['non merci', 'pas maintenant', 'ignorer', 'passer', 'plus tard', 'tout refuser', 'no gracias', 'ahora no', 'omitir', 'más tarde', 'rechazar todo'],
    ...['no grazie', 'non ora', 'salta', 'più tardi', 'rifiuta tutto', 'não obrigado', 'agora não', 'pular', 'mais tarde', 'rejeitar tudo'],
    ...['nee bedankt', 'niet nu', 'overslaan', 'alles afwijzen', 'nie dziękuję', 'nie teraz', 'pomiń', 'później', 'odrzuć wszystko'],
  ];
  const CLOSE = ['close', 'close dialog', 'kapat', 'schließen', 'fermer', 'cerrar', 'chiudi', 'fechar', 'sluiten', 'zamknij'];
  // … and these only where nothing is being decided: "OK" may also mean "yes, delete it".
  const GO_ON = ['ok', 'okay', 'done', 'next', 'continue', 'get started', "let's go", 'start exploring', 'i understand', 'understood', 'sounds good'];
  // (What these find too much only makes it more careful.)
  const DELETES = /delet|\beras(?:e|ing)|\bclear|remov|\bwipe|\breset|\bsil(?:in|me\w*|ebil\w*)?\b|temizl|lösch|entfern|supprim|effac|elimin|borra|exclu|apag|cancell[aei]|rimuov|verwijder|wissen|usu[nńw]|skasu/;
  const AGREES = /\b(?:agree|accept|consent|allow|acknowledg|terms|polic(?:y|ies)|opt in|turn(?:ed|ing)? on|enable|connect|link(?:ed|ing)?\b)|kabul|akzept|zustimm|acept|accett|aceit|akkoord|zgadz/;
  const TURNS_OFF = /\b(?:turn(?:ed|ing)?(?: \S+){0,6} off|switch(?:ed|ing)? off|disabl\w+|paus(?:e|ed|ing))\b/;

  const POPUP = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';
  const OVERLAY = `${POPUP}, [role="menu"], [role="listbox"]`;
  const CHOICE = '[role="menuitem"], [role="menuitemradio"], [role="option"], [role="radio"]';
  const TICK = '[role="switch"], [role="checkbox"], input[type="checkbox"]';
  const CONTROLS = `button, [role="button"], [role="combobox"], ${TICK}, ${CHOICE}`;
  const ICONS = 'i, svg, [class*="material-icons"], [class*="material-symbols"]';
  const TEXTS = 'h1, h2, h3, h4, h5, [role="heading"], span, div, p, label, a';

  const started = performance.now();
  let item = null; // the setting this page is about (data/google-settings.js)
  let changed = false; // it was turned off on an earlier copy of this page
  let over = false; // reported, or stopped by the user: nothing more is pressed on this page
  let last = null; // the latest press
  let answers = 0; // presses so far

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const norm = (s) =>
    String(s ?? '')
      .replace(/\b[a-z0-9]+(?:_[a-z0-9]+)+\b/g, ' ') // icon-font names ("arrow_drop_down") are not words
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/\u0307/g, ''); // "İ" in lower case leaves a loose dot

  /** A browser all but stops a tab that is not in front, and Google's dialogs with it: wait. True if there was a wait. */
  async function inFront() {
    if (!document.hidden) return false;
    while (document.hidden) await new Promise((resolve) => document.addEventListener('visibilitychange', resolve, { once: true }));
    return true;
  }

  /** Wait for `fn` to return something, `ms` at most (each press on the way starts that anew). */
  async function until(fn, ms) {
    let from = performance.now();
    for (;;) {
      if (await inFront()) from = performance.now();
      const value = over ? null : fn();
      if (value || over || performance.now() - Math.max(from, last?.at ?? 0) > ms) return value;
      await sleep(250);
    }
  }

  /* ---------------- reading the page ---------------- */

  const shown = (el) => el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true });
  function visible(el) {
    const box = el.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    // A styled checkbox is often a transparent input over a drawing of one.
    return el.matches('input') ? el.checkVisibility({ checkVisibilityCSS: true }) : shown(el);
  }

  function textWithoutIcons(el) {
    const parts = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) if (!walk.currentNode.parentElement?.closest(ICONS)) parts.push(walk.currentNode.data);
    return parts.join(' ');
  }

  /** Everything a control may be called: its text, its text without icons, its accessible name. */
  function labels(el) {
    const named = (el.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    const own = [el.innerText, textWithoutIcons(el), el.getAttribute('aria-label'), named, el.matches('input') ? el.labels?.[0]?.textContent : ''];
    return [...new Set(own.map(norm).filter(Boolean))];
  }

  const key = (el) => labels(el).join(' | ');
  const says = (el, words) => labels(el).some((label) => words.includes(label.replace(/[.,!]/g, '').replace(/’/g, "'")));
  const controls = () => [...document.querySelectorAll(CONTROLS)].filter(visible);
  /** Of nested matches (a button inside a div with role=button), the inner one: a click there reaches both. */
  const innermost = (els) => els.filter((el) => !els.some((other) => other !== el && el.contains(other)));
  const isDisabled = (el) => el.disabled === true || el.getAttribute('aria-disabled') === 'true';

  /** Length of the longest of these setting names that the control is called by (0: none). */
  function calledBy(el, names) {
    const words = labels(el);
    return Math.max(0, ...names.filter((name) => words.some((w) => w.includes(name))).map((name) => name.length));
  }

  /** "Turn off", or "Turn off" and the setting's name. */
  const tells = (el, verbs) => says(el, verbs) || labels(el).some((label) => verbs.some((verb) => item.names.some((name) => label === `${verb} ${name}`)));

  /** Is the setting this control belongs to on? null when the control says nothing about that. */
  function stateOf(el) {
    const words = labels(el);
    if (tells(el, TURN_OFF)) return 'on';
    if (tells(el, TURN_ON)) return 'off';
    if (el.matches('[role="switch"]') || (item.checkbox && el.matches(TICK))) {
      const ticked = el.matches('input') ? (el.indeterminate ? null : String(el.checked)) : el.getAttribute('aria-checked');
      return { true: 'on', false: 'off' }[ticked] ?? null;
    }
    // "On ▾" next to the setting's name, or a control called "<setting> … on".
    for (const state of ['on', 'off']) {
      if (words.some((w) => w === state || (w.endsWith(` ${state}`) && item.names.some((name) => w.includes(name))))) return state;
    }
    return null;
  }

  const isNamedIn = (box) => Boolean(box) && item.names.some((name) => norm(box.innerText).includes(name));

  /**
   * The controls that show a setting's state: those on the page itself. Where
   * there are none after a while, those in a dialog that names the setting,
   * but no "Turn on": that may be Google offering something else.
   */
  function settings() {
    const all = innermost(controls().filter((el) => stateOf(el)));
    const onPage = all.filter((el) => !el.closest(OVERLAY));
    if (onPage.length || performance.now() - started < BARE_MS) return onPage;
    return all.filter((el) => isNamedIn(el.closest(POPUP)) && !tells(el, TURN_ON));
  }

  /** The one switch among these and its state, or null when that is unclear. */
  function pick(els) {
    let one = els.length === 1 ? els[0] : null;
    if (els.length > 1) {
      const off = els.filter((el) => says(el, TURN_OFF));
      const on = els.filter((el) => says(el, TURN_ON));
      // "Turn off" outranks the smaller switches listed under it.
      if (off.length + on.length === 1) one = off[0] ?? on[0];
      // Never chosen yet: "Turn on" and "Turn off" side by side.
      else if (off.length === 1 && on.length === 1 && off[0].parentElement === on[0].parentElement) one = off[0];
    }
    return one && { el: one, state: stateOf(one) };
  }

  const leaves = (root) => [...root.querySelectorAll(TEXTS)].filter((el) => el.childElementCount === 0);

  /**
   * The setting's own switch and its state, or null when that is unclear:
   * the one named after the setting, else the only one in the section that
   * names it (and no other setting), else the only one on the setting's page.
   */
  function read() {
    const found = settings()
      .map((el) => ({ el, ours: calledBy(el, item.names), theirs: calledBy(el, item.others) }))
      .filter(({ ours, theirs }) => ours >= theirs); // not another setting's
    const named = found.filter(({ ours }) => ours > 0).map(({ el }) => el);
    if (named.length) return pick(named);
    const rest = found.map(({ el }) => el);
    const isTitle = (el) => el.textContent.length < 120 && item.names.some((name) => norm(el.textContent).includes(name)) && visible(el);
    // (A popup may name the setting as well: its text says nothing about the switches on the page.)
    const titles = leaves(document).filter((el) => isTitle(el) && rest.some((r) => r.closest(OVERLAY) === el.closest(OVERLAY)));
    for (const title of titles) {
      let box = title.parentElement;
      while (box && !rest.some((el) => box.contains(el))) box = box.parentElement;
      if (!box || leaves(box).some((el) => item.others.includes(norm(el.textContent)))) continue;
      const hit = pick(rest.filter((el) => box.contains(el)));
      if (hit) return hit;
    }
    return location.pathname.startsWith(new URL(item.url).pathname) ? pick(rest) : null;
  }

  const missing = () => /\b404\b/.test(document.title);

  /** Signed out, Google shows a "Sign in" link, on the page itself or on the one it sends you to. */
  function signInLink() {
    const links = [...document.querySelectorAll('a[href^="https://accounts.google.com/"]')];
    if (links.some((a) => /^\/(SignOutOptions|Logout)/i.test(a.pathname))) return null;
    return links.find((a) => /^\/(ServiceLogin|InteractiveLogin|(v3\/)?signin)\b/i.test(a.pathname) && visible(a)) ?? null;
  }

  /* ---------------- pressing ---------------- */

  const used = new WeakMap(); // control → what it and its popup said when it was pressed
  const looked = new WeakMap(); // control → the buttons around it, and since when they are the same

  /** A control in its popup. (Google keeps one button through the steps of a dialog, with other words on it.) */
  const said = (el, box) => `${key(el)}\n${box?.innerText ?? ''}`;
  const isNew = (el, box) => used.get(el) !== said(el, box);

  function press(el, box = null) {
    last = { el, box, said: said(el, box), at: performance.now(), insisted: el.matches(TICK) };
    used.set(el, last.said);
    answers += 1;
    el.scrollIntoView({ block: 'nearest' });
    el.click();
  }

  /** For a button that did not react to a plain click: the events of a real one, in order. */
  function pressFully(el) {
    const { left, top, width, height } = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, clientX: left + width / 2, clientY: top + height / 2 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...at, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    el.dispatchEvent(new PointerEvent('pointerup', at));
    el.dispatchEvent(new MouseEvent('mouseup', at));
    el.dispatchEvent(new MouseEvent('click', at));
  }

  /**
   * Is what was pressed last still there as it was? Then Google may be at it,
   * or a plain click was not enough: it is pressed once more, fully. (Not a
   * switch: pressed twice, it would be on again.)
   */
  function unmoved(ms) {
    if (!last || performance.now() - last.at > ms || !last.el.isConnected || !visible(last.el) || said(last.el, last.box) !== last.said) return false;
    if (!last.insisted && performance.now() - last.at > INSIST_MS && !isDisabled(last.el)) {
      last.insisted = true;
      pressFully(last.el);
    }
    return true;
  }

  /** Have the buttons around this one been the same for a moment? */
  function steady(el, box, ms) {
    const now = box ? buttonsIn(box).map(key).join('\n') : key(el);
    if (looked.get(el)?.buttons !== now) looked.set(el, { buttons: now, since: performance.now() });
    return performance.now() - looked.get(el).since >= ms;
  }

  /** Google enables some buttons only once the text above them has been scrolled through. */
  function scrollThrough(el) {
    const box = el.closest(OVERLAY) ?? document.scrollingElement;
    for (const part of [box, ...box.querySelectorAll('*')]) if (part.scrollHeight > part.clientHeight + 8) part.scrollTop = part.scrollHeight;
  }

  /* ---------------- Google's popups ---------------- */

  const buttonsIn = (box) => innermost([...box.querySelectorAll(`${CONTROLS}, a`)].filter(visible));

  /** Is any of it at its place in the window, in front or not? */
  function inWindow(el) {
    const { left, top, width, height } = el.getBoundingClientRect();
    const within = (at, size) => Math.min(Math.max(at, 0), size - 1);
    return document.elementsFromPoint(within(left + width / 2, innerWidth), within(top + height / 2, innerHeight)).some((hit) => el.contains(hit));
  }

  /** The popups that are open, the one in front first. (Google keeps some closed ones on the page, folded away.) */
  const popups = () => [...document.querySelectorAll(POPUP)].filter((box) => shown(box) && (inWindow(box) || buttonsIn(box).some(inWindow))).reverse();
  const offersToDelete = (buttons) => buttons.some((el) => DELETES.test(key(el)));

  /** Does this control say yes to turning the setting off? */
  const confirms = (el) => tells(el, TURN_OFF) || says(el, ['pause']) || (el.matches(CHOICE) && says(el, ['off']));

  /** … or does it do so because of the question above it ("Are you sure? When you disable this setting …")? */
  function goesAhead(el) {
    const text = norm(el.closest(POPUP)?.innerText);
    return says(el, ['confirm', 'yes', ...GO_ON]) && TURNS_OFF.test(text) && !DELETES.test(text) && !TURN_ON.some((word) => text.includes(word));
  }

  /** Is anything being decided here: a choice to make, something to delete, to turn on or to agree to? */
  function decides(box, buttons) {
    const text = [norm(box.innerText), ...buttons.map(key)].join('\n');
    return (
      buttons.some((el) => says(el, CANCEL) || el.matches(`${TICK}, ${CHOICE}`)) ||
      Boolean(box.querySelector('input:not([type="hidden"]), select, textarea')) ||
      DELETES.test(text) || AGREES.test(text) || TURN_ON.some((word) => text.includes(word))
    );
  }

  /**
   * The button that gets past a popup and changes nothing: "No thanks", "Got
   * it", "Cancel" where Google offers to delete, the X (if `mayClose`), or
   * "Next" and "OK" where nothing is being decided. Null for a question about
   * the setting itself, and for a popup without such a button.
   */
  function wayPast(box, { mayClose = false, own = false } = {}) {
    const buttons = buttonsIn(box);
    if (buttons.some(confirms)) return null;
    const way = (words) => buttons.find((el) => says(el, words) && !isDisabled(el) && isNew(el, box)) ?? null;
    const harmless = way(NO) ?? way(GOT_IT);
    if (harmless || own) return harmless; // `own`: the setting's switch is in this dialog
    return (offersToDelete(buttons) ? way(CANCEL) : null) ?? (mayClose ? way(CLOSE) : null) ?? (decides(box, buttons) ? null : way(GO_ON));
  }

  const escaped = new WeakSet(); // popups that got an Escape

  /** Close a popup as the Escape key does, which agrees to nothing. */
  function escape(box) {
    escaped.add(box);
    if (box.matches('dialog[open]')) return box.requestClose ? box.requestClose() : box.close();
    const pressed = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true, composed: true };
    const target = box.contains(document.activeElement) ? document.activeElement : box;
    for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, pressed));
    return undefined;
  }

  /** Get past what stands in front of the switch. True while there is something to do about it. */
  function passing(now) {
    const boxes = popups();
    const own = (box) => Boolean(now) && box.contains(now.el);
    const ways = boxes.map((box) => [box, wayPast(box, { own: own(box), mayClose: !own(box) && !isNamedIn(box) })]);
    // Still no switch: the page itself may be a welcome.
    if (!now && performance.now() - started > BARE_MS) ways.push([document.body, wayPast(document.body)]);
    const [box, way] = (answers < MAX_ANSWERS && ways.find((pair) => pair[1])) || [];
    if (way) {
      if (steady(way, box, CALM_MS)) press(way, box);
      return true;
    }
    if (unmoved(INSIST_MS + 1500)) return true;
    // One in words it does not know. (Not one that may be the setting's own, still without its switch.)
    const unknown = boxes.find((b) => !escaped.has(b) && !own(b) && (now || !isNamedIn(b)) && !buttonsIn(b).some(confirms));
    if (unknown && steady(unknown, unknown, CALM_MS)) escape(unknown);
    return Boolean(unknown);
  }

  /** What `find` finds, once nothing that can be passed is in front of it. */
  function look(find) {
    const now = find();
    return passing(now) ? null : now;
  }

  /** Off, and no popup that still waits for a decision about it. */
  function isOff(now) {
    const open = (box) => !box.contains(now.el) && !wayPast(box) && buttonsIn(box).some((el) => confirms(el) || says(el, CANCEL));
    return now?.state === 'off' && !popups().some(open);
  }

  /** Is the user done with this setting: no question of Google's still open, nothing left to save? */
  function isSettled(now) {
    const open = (box) => !box.contains(now.el) && decides(box, buttonsIn(box));
    return !popups().some(open) && !(item.checkbox && controls().some((el) => says(el, SAVE) && !isDisabled(el)));
  }

  /* ---------------- turning a setting off ---------------- */

  /** The switch and its state, read twice: the page may still be drawing. Null if none shows up in time. */
  async function settled(find, ms) {
    const first = await until(() => look(find), ms);
    if (!first) return null;
    await sleep(600);
    // It was turned off a moment ago: give the page longer before it is pressed again.
    if (changed && find()?.state === 'on') await sleep(2000);
    return (await until(() => look(find), BARE_MS)) ?? first;
  }

  let puzzle = []; // the controls that came up and were not understood

  /**
   * Turn one setting off, given a way to find its switch. `mayPress` is asked before the first press.
   * 'off' | 'already-off' | 'not-found' | 'needs-you' | 'again': pressed, and what came of it is not clear
   */
  async function turnOff(find, mayPress, { findMs = FIND_MS, save = false } = {}) {
    let now = await settled(find, findMs);
    if (!now) return 'not-found';
    if (now.state === 'off') return 'already-off';
    if (!(await mayPress()) || over) return 'needs-you';
    now = find() ?? now;
    if (now.state === 'off') return 'already-off';

    const main = now.el;
    const before = new Map(controls().map((el) => [el, key(el)]));
    const already = new Set([...document.querySelectorAll(OVERLAY)].filter(shown));
    /** What the press brought up: controls that were not there, or were called something else. */
    const fresh = () => innermost(controls().filter((el) => before.get(el) !== key(el)));

    /** Is this in something that opened above the page, though not marked as a menu or a dialog? Nothing in it was there before. */
    function inNewLayer(el) {
      const old = [...before.keys()].filter((was) => was.isConnected && visible(was));
      for (let box = el.parentElement; box && box !== document.body && !old.some((was) => box.contains(was)); box = box.parentElement) {
        const { position, zIndex } = getComputedStyle(box);
        if (/^(fixed|absolute)$/.test(position) && zIndex !== 'auto') return true;
      }
      return false;
    }

    /** What to press next, if that is clear: the "Turn off" of Google's question, else a way past a popup. */
    function answer(step) {
      // Google asks in a menu, in a dialog, or on a step of its own in the page, which also offers "Cancel".
      const inPage = !answered && step.some((el) => !el.closest(OVERLAY) && says(el, CANCEL));
      const asks = (el) => el.matches(CHOICE) || (el.closest(OVERLAY) ? !already.has(el.closest(OVERLAY)) : inPage || (confirms(el) && inNewLayer(el)));
      const question = step.filter(asks);
      const yes = question.filter(confirms);
      if (!yes.length) yes.push(...question.filter(goesAhead));
      const open = yes.filter((el) => isNew(el, el.closest(POPUP)));
      if (open.length) return open.length === 1 ? open[0] : null;
      // (Not in a popup whose "Turn off" was just pressed: Google may still be at it, and "Not now" would take it back.)
      const past = popups().filter((box) => !yes.some((el) => box.contains(el))).map((box) => wayPast(box, { own: box.contains(main) })).find(Boolean);
      if (past) return past;
      const harmless = (el) => says(el, GOT_IT) || (says(el, NO) && !step.some(confirms));
      return step.find((el) => !el.closest(OVERLAY) && harmless(el) && isNew(el, null)) ?? null;
    }

    const began = performance.now();
    let since = began; // … when the page last changed, or was pressed
    let scene = '';
    let answered = false; // Google's question, outside a menu
    let offSince = null;
    press(main);
    for (;;) {
      await sleep(250);
      if (await inFront()) since = performance.now();
      if (over) return 'needs-you';
      now = find();
      const step = fresh();
      const next = answers < MAX_ANSWERS ? answer(step) : null;
      const view = JSON.stringify([step.map(key), now?.state, next ? isDisabled(next) : null]);
      if (view !== scene) [scene, since] = [view, performance.now()];

      if (next) {
        offSince = null;
        const box = next.closest(POPUP);
        const sure = confirms(next) || goesAhead(next);
        if (isDisabled(next)) scrollThrough(next);
        else if (steady(next, box, sure ? 250 : CALM_MS)) {
          press(next, box);
          since = performance.now();
          answered ||= sure && !next.matches(CHOICE);
        }
      } else if (isOff(now)) {
        const button = save ? controls().find((el) => says(el, SAVE) && !isDisabled(el) && isNew(el, null)) : null;
        if (button) {
          press(button);
          since = performance.now();
          offSince = null;
          continue;
        }
        offSince ??= performance.now();
        if (performance.now() - offSince > SETTLE_MS) return 'off';
      } else {
        offSince = null;
        const unknown = step.find((el) => el.closest(POPUP));
        if (unknown) scrollThrough(unknown);
      }

      // Still on the press? Then Google gets its time. Something unknown, or nothing after "Turn off", is given less.
      const busy = next || ((last.el !== main || !step.length) && unmoved(STEP_MS));
      const patience = busy || !(step.length || answered) ? STEP_MS : STUCK_MS;
      if (performance.now() - since > patience || performance.now() - began > 60_000) {
        puzzle = step;
        return 'again';
      }
    }
  }

  /** A page with a tab per kind of ad, each with its own switch. */
  async function turnOffTabs(mayPress) {
    const tabs = await until(() => {
      const found = [...document.querySelectorAll('[role="tab"]')].filter(visible);
      return found.length ? found : null;
    }, FIND_MS);
    const results = [];
    for (const tab of tabs ?? []) {
      if (over) break;
      tab.click();
      await sleep(900);
      // A tab that says its ads cannot be personalized yet has no switch: nothing to turn off there.
      results.push(await turnOff(() => pick(settings()), mayPress, { findMs: TAB_MS }));
    }
    return ['again', 'needs-you', 'off', 'already-off'].find((result) => results.includes(result)) ?? 'not-found';
  }

  /* ---------------- the panel ---------------- */

  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const INK = dark ? '#efefef' : '#191919';
  const SOFT = dark ? '#9c9c9c' : '#666666';
  const LINE = dark ? 'rgba(255,255,255,0.14)' : 'rgba(11,11,11,0.14)';

  // Styles are set through the CSSOM: the page's Content-Security-Policy does not apply to that.
  function make(tag, style, text = null, attributes = {}) {
    const el = document.createElement(tag);
    Object.assign(el.style, style);
    if (text !== null) el.textContent = text;
    for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
    return el;
  }

  // At the bottom: Google keeps its account button, and some of these settings, at the top right.
  const panel = (() => {
    const host = make('div', { all: 'initial', position: 'fixed', bottom: '16px', right: '16px', zIndex: '2147483647' });
    const root = host.attachShadow({ mode: 'closed' });
    const box = make(
      'section',
      {
        boxSizing: 'border-box', width: '330px', padding: '14px 16px', borderRadius: '12px', font: '14px/1.45 system-ui, sans-serif',
        color: INK, background: dark ? '#191919' : '#ffffff', border: `1px solid ${LINE}`, boxShadow: '0 8px 28px rgba(0,0,0,0.28)',
      },
      null,
      { 'aria-label': 'Lapwing' },
    );
    const step = make('div', { fontSize: '12px', color: SOFT });
    const title = make('div', { fontWeight: '600', margin: '2px 0 4px' });
    const text = make('div', { whiteSpace: 'pre-line' }, '', { role: 'status' });
    const buttons = make('div', { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '12px' });
    box.append(step, title, text, buttons);
    root.append(box);

    function show({ head, name, say, actions = [] }) {
      if (!host.isConnected) document.documentElement.append(host);
      step.textContent = head;
      title.textContent = name;
      text.textContent = say;
      buttons.replaceChildren(
        ...actions.map(([label, onClick, primary]) => {
          const button = make(
            'button',
            {
              font: '500 13px/1.3 system-ui, sans-serif', padding: '7px 13px', borderRadius: '8px', cursor: 'pointer',
              color: primary ? '#ffffff' : INK, background: primary ? '#2370cd' : 'transparent', border: `1px solid ${primary ? '#2370cd' : LINE}`,
            },
            label,
            { type: 'button' },
          );
          // Only a real click counts: nothing on the page may press these.
          button.addEventListener('click', (event) => event.isTrusted && onClick());
          return button;
        }),
      );
    }
    return { show, close: () => host.remove() };
  })();

  /* ---------------- the run ---------------- */

  async function send(type, payload = {}) {
    const res = await ext.runtime.sendMessage({ type, ...payload }).catch(() => null);
    return res?.ok ? res.result : null;
  }

  /** What a popup's buttons are called, to show in Settings: short words only, nothing else from the page. */
  const wording = (els) => [...new Set(els.map((el) => el.innerText.replace(/\s+/g, ' ').trim()).filter((text) => text && text.length <= 30 && !/[\d@]/.test(text)))].slice(0, 6);

  async function main() {
    const job = await send('google:job');
    if (!job) return;
    item = { ...job.item, names: job.item.names.map(norm), others: job.item.others.map(norm) };
    changed = job.changed;
    // "Stop" in Settings. (Only the extension itself can send messages here.)
    ext.runtime.onMessage.addListener((msg) => {
      if (msg?.type !== 'google:stopped') return;
      over = true;
      panel.close();
    });

    /** Tell the background how this page went; it opens the next one, or says the run is over. */
    async function finish(type, payload) {
      if (over) return;
      over = true;
      const answer = await send(type, payload);
      if (answer?.summary) {
        panel.show({
          head: 'Lapwing · finished',
          name: answer.summary.title,
          say: answer.summary.text,
          actions: [['See the list', () => send('google:results'), true], ['Close', () => panel.close()]],
        });
      } else if (!answer?.next) panel.close();
    }
    const report = (state) => finish('google:report', { id: item.id, state });
    const choose = (choice) => finish('google:choose', { choice });
    const stop = ['Stop', () => choose('stop')];
    const say = (text, actions = []) => over || panel.show({ head: `Lapwing · ${job.step} of ${job.total}`, name: item.name, say: text, actions: [...actions, stop] });

    say(changed ? 'Checking that it stayed off…' : 'Looking for the switch…');
    if (missing()) return report('unavailable');

    if (job.account && !changed) {
      const find = job.back ? read : () => look(read);
      const link = await until(() => signInLink() ?? (find() ? 'signed in' : null), 4000);
      if (over) return undefined;
      if (link?.href) {
        return panel.show({
          head: 'Lapwing',
          name: 'You are not signed in to Google here',
          say: `Sign in to change your account’s settings.${job.back ? '' : ' Or go on without: Google then stops personalizing searches and ads for this browser only.'}`,
          actions: [['Sign in', () => location.assign(link.href), true], ...(job.back ? [] : [['Go on without', () => choose('signed-out')]]), stop],
        });
      }
    }

    // A popup may have led to another page than the setting's. (Or its address has changed: then this one is it.)
    const home = new URL(item.url);
    const elsewhere = (changed || job.back) && !(location.hostname === home.hostname && location.pathname.startsWith(home.pathname));
    const findMs = elsewhere ? BARE_MS + 1000 : FIND_MS;

    /**
     * The way back: the user turns the setting on, this shows them where, and
     * goes on once it is on. Nothing is pressed here, not even past a popup:
     * Google takes "Turn on" as an agreement.
     */
    async function guide() {
      await until(read, findMs);
      await sleep(600); // the page may still be drawing
      let asked = false;
      // On already when its page came up, or turned on by the user, who may still be at it.
      const isOn = (now) => now?.state === 'on' && !item.tabs && (!asked || isSettled(now));
      for (; !over; await sleep(1000)) {
        if (isOn(read())) {
          await sleep(SETTLE_MS);
          if (isOn(read())) return report('on');
        }
        if (asked) continue;
        asked = true;
        send('google:asking', { id: item.id });
        const now = read();
        now?.el.scrollIntoView({ block: 'center' });
        const isOnNow = (primary) => ['It is on now', () => report('on'), primary];
        const leave = ['Leave it off', () => report('skipped')];
        const reopen = (primary) => ['Open its page again', () => location.assign(item.url), primary];
        if (!now && elsewhere) {
          say('This is not the page with the setting. Open that one again, and Lapwing can see whether it is on.', [reopen(true), isOnNow(), leave]);
          continue;
        }
        const off = job.unsure ? 'This is off. It may have been off before Lapwing, too: an older version did not note that. ' : 'This is off. ';
        const what = !now ? 'It is not clear which switch on this page is the right one. ' : now.state === 'off' ? off : '';
        const how = item.checkbox ? 'tick the box and press “Save”' : 'turn it on';
        const then = now && !item.tabs ? 'Lapwing goes on once it is on.' : 'Then press “It is on now”.';
        say(
          `${what}To have it back, ${how} here yourself. Google takes that as your agreement, so Lapwing does not press it.\n${then}`,
          now ? [isOnNow(item.tabs), leave] : [isOnNow(true), reopen(), leave],
        );
      }
      return undefined;
    }
    if (job.back) return guide();

    /** Once per page load: the background keeps count, as Google reloads some of these pages after a change. */
    let allowed = null;
    async function mayPress() {
      allowed ??= await send('google:pressing', { id: item.id });
      if (allowed) say(changed ? 'It is still on. Trying once more…' : 'It is on. Turning it off…');
      return allowed;
    }
    const result = item.tabs ? await turnOffTabs(mayPress) : await turnOff(read, mayPress, { save: item.checkbox, findMs });
    if (over) return undefined;
    if (result === 'off' || result === 'already-off') return report(result);

    // Not clear what came of it, or no switch in sight (elsewhere, behind a popup, on an empty page): a fresh copy of the page tells.
    const lost = result === 'not-found';
    const veiled = lost && job.looks < (changed ? 2 : 1) && (elsewhere || popups().length > 0 || (!item.newer && !settings().length));
    if (result === 'again' || veiled) {
      const popup = wording(puzzle.length ? puzzle : popups().flatMap(buttonsIn));
      if ((await send('google:report', { id: item.id, state: 'again', popup }))?.next) {
        over = true;
        return undefined;
      }
    }
    if (lost && (changed || item.newer)) return report(result);

    // The user's turn. Goes on by itself once the setting reads as off.
    send('google:asking', { id: item.id });
    const why = lost
      ? 'It is not clear which switch on this page is the right one. If you see “Turn off” or a switch for this setting, please use it yourself.'
      : 'Google still shows it as on. Please turn it off on this page yourself.';
    const then = item.tabs ? 'Then press “It is off now”.' : 'Lapwing goes on once it is off.';
    say(`${why}\n${then}`, [['It is off now', () => report('by-you'), true], ['Skip', () => report('skipped')]]);
    while (!over && !item.tabs) {
      await sleep(1000);
      if (!isOff(read())) continue;
      await sleep(SETTLE_MS);
      if (isOff(read())) return report('off');
    }
    return undefined;
  }

  main().catch((e) => console.warn('[TMN] Google settings', e));
})();
