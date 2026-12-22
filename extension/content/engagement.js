/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Decoy-tab engagement agent.
 *
 * Injected with scripting.executeScript into the top frame of the decoy tab
 * only; it is never declared for other pages. The background owns the
 * timeline and sends one primitive at a time:
 *
 *   ping, scan, scroll, move, hover, click, navigate, back, focusSearch, key
 *
 * Animations are time-based (progress = elapsed / duration), so they finish
 * on time even when a hidden tab's timers are throttled.
 *
 * The browser marks every event with who made it: isTrusted is true for the
 * browser's own (a person's click, or an edit, a submit or a scroll that a
 * script asked the browser for) and false for one a script made up. Nothing
 * here can set it. So typing is left to the browser (see edit()), while
 * pointer, wheel and key events have to be made here, and a page that looks
 * can tell.
 *
 * Unless "Genuine clicks and keys" is on: then each of those is first asked of
 * the browser (see genuine()), and made here only where that is refused.
 *
 * The user may open this tab and watch. The first real click, key press,
 * wheel turn or touch in it (a trusted one that the agent did not just ask
 * for) hands the tab over: the background is told, and every later action
 * refuses with { paused: true }. No element is added to the page, so the site
 * cannot see the extension.
 */
(() => {
  if (globalThis.__tmnAgent) return;
  const ext = globalThis.browser ?? globalThis.chrome;
  const state = {
    links: [],
    box: null,
    handedOver: false,
    real: false, // ask the browser to make the events of this command
    asked: { pointerdown: -1, keydown: -1, wheel: -1 }, // when the last request for one of these was answered
    aim: null, // { el, met }: what the browser's click is meant for, and whether it got there
    ptr: {
      x: Math.round(innerWidth * (0.3 + Math.random() * 0.4)),
      y: Math.round(innerHeight * (0.2 + Math.random() * 0.4)),
      over: null,
    },
  };
  globalThis.__tmnAgent = state;

  const AD_LABEL =
    /^(?:ad|ads|advert|advertisement|sponsored|sponsored results?|sponsored links?|promoted|anzeige|anzeigen|gesponsert|werbung|annonce|annonces|sponsoris[ée]|publicidad|anuncio|anuncios|an[úu]ncio|patrocinado|reklam|reklamlar|sponsorlu|sponsorizzato|annuncio|advertentie|gesponsord|reklama|sponsorowane|реклама|広告|광고|赞助|廣告|إعلان)$/iu;
  const GENERIC_BOX = 'textarea[name="q"], input[type="search"], input[name="q"], input[name="query"], input[name="p"]';
  const CAPTCHA_SERP =
    'form#captcha-form, #captcha-form, iframe[src*="recaptcha/"], iframe[src*="hcaptcha.com"], iframe[src*="challenges.cloudflare.com"], .g-recaptcha, .h-captcha, #challenge-form, #cf-challenge-running';
  const CAPTCHA_PAGE = '#challenge-form, #cf-challenge-running, iframe[src*="challenges.cloudflare.com"], form#captcha-form';
  const CHROME_SEL = 'nav, header, footer, form, aside, [role="navigation"], [role="banner"], [role="contentinfo"], [role="search"]';

  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const rand = (lo, hi) => lo + Math.random() * (hi - lo);
  const norm = (text) => String(text ?? '').replace(/[\s ·•:|()[\]\-–—]+/g, ' ').trim();
  const looking = () => document.visibilityState === 'visible' && document.hasFocus();
  const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  /**
   * Wait for the next animation step. Resolves true when a frame was painted.
   * requestAnimationFrame never fires in a page that is not being rendered,
   * which a background tab (or a window being minimised) can be even while it
   * reports "visible", so race it with a timer: every animation finishes, at
   * worst throttled to about one step per second in a hidden tab.
   */
  const frame = () =>
    new Promise((resolve) => {
      let settled = false;
      const finish = (painted) => {
        if (settled) return;
        settled = true;
        resolve(painted);
      };
      if (document.visibilityState === 'visible') requestAnimationFrame(() => finish(true));
      setTimeout(() => finish(false), 34);
    });
  const easeInOutCubic = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);
  const easeOutCubic = (p) => 1 - (1 - p) ** 3;

  function queryAll(selector, root = document) {
    if (!selector) return [];
    try {
      return [...root.querySelectorAll(selector)];
    } catch {
      return []; // unsupported selector (e.g. :has in an old engine)
    }
  }

  const rendered = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

  /* -------------------------------------------------------------- */
  /* Result discovery                                                 */
  /* -------------------------------------------------------------- */

  function genericLinks() {
    const out = new Set();
    for (const h of queryAll('h1, h2, h3')) {
      const a = h.closest('a[href]') ?? h.querySelector('a[href]');
      if (a && !a.closest(CHROME_SEL)) out.add(a);
    }
    return [...out];
  }

  /** The largest ancestor of `anchor` that contains no other candidate link. */
  function resultBlock(anchor, anchors) {
    let block = anchor;
    for (let el = anchor.parentElement, depth = 0; el && el !== document.body && depth < 8; el = el.parentElement, depth++) {
      let count = 0;
      for (const other of anchors) if (el.contains(other) && ++count > 1) break;
      if (count > 1) break;
      block = el;
    }
    return block;
  }

  function hasAdLabel(block) {
    for (let el = block; el && el !== document.body; el = el.parentElement) {
      const label = el.getAttribute?.('aria-label');
      if (label && AD_LABEL.test(norm(label))) return true;
    }
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let n = 0;
    for (let node = walker.nextNode(); node && n < 400; node = walker.nextNode(), n++) {
      const text = norm(node.nodeValue);
      if (text && text.length <= 24 && AD_LABEL.test(text)) return true;
    }
    return false;
  }

  function collectLinks(dom) {
    let anchors = dom?.resultLink ? queryAll(dom.resultLink) : [];
    if (anchors.length === 0) anchors = genericLinks();
    anchors = anchors.map((a) => (a.matches('a[href]') ? a : a.closest('a[href]'))).filter(Boolean);
    const ads = queryAll(dom?.adContainers);
    const seen = new Set();
    const out = [];
    for (const a of anchors) {
      if (out.length >= 40) break;
      if (!/^https?:/i.test(a.href) || seen.has(a.href)) continue;
      if (!rendered(a)) continue;
      if (ads.some((ad) => ad.contains(a))) continue;
      if (hasAdLabel(resultBlock(a, anchors))) continue;
      seen.add(a.href);
      out.push(a);
    }
    return out;
  }

  /* -------------------------------------------------------------- */
  /* Geometry                                                         */
  /* -------------------------------------------------------------- */

  function scrollRoot() {
    const se = document.scrollingElement ?? document.documentElement;
    if (se.scrollHeight > se.clientHeight + 40) return se;
    // App-like pages scroll an inner container instead of the document.
    const queue = [...(document.body?.children ?? [])];
    let best = null;
    for (let i = 0; i < queue.length && i < 300; i++) {
      const el = queue[i];
      const extra = el.scrollHeight - el.clientHeight;
      if (extra > 200 && /auto|scroll/.test(getComputedStyle(el).overflowY) && (!best || extra > best.extra)) best = { el, extra };
      if (queue.length < 300) queue.push(...el.children);
    }
    return best?.el ?? se;
  }

  const isDocRoot = (root) => root === (document.scrollingElement ?? document.documentElement);
  const currentY = (root) => (isDocRoot(root) ? window.scrollY : root.scrollTop);
  const viewport = (root) => (isDocRoot(root) ? window.innerHeight || root.clientHeight : root.clientHeight);

  function pageMetrics() {
    const root = scrollRoot();
    const text = document.body ? document.body.innerText || '' : '';
    let words = 0;
    for (const _ of text.matchAll(/\S+/g)) if (++words >= 50000) break;
    return { words, scrollHeight: root.scrollHeight, viewportHeight: viewport(root), scrollY: currentY(root) };
  }

  /* -------------------------------------------------------------- */
  /* Input                                                            */
  /* -------------------------------------------------------------- */

  // What the page sees of a request, where that would otherwise say the user is here (onUserInput).
  const COMES_AS = { press: 'pointerdown', keydown: 'keydown', wheel: 'wheel' };

  /**
   * "Genuine clicks and keys": have the browser make this event, through the
   * background (lib/realInput.js). False where that is off or not possible just
   * now; the caller then makes the event itself.
   */
  async function genuine(kind, details) {
    if (!state.real) return false;
    const type = COMES_AS[kind];
    if (type) state.asked[type] = Infinity;
    try {
      state.real = (await ext.runtime.sendMessage({ type: 'decoy:input', kind, ...details }))?.result === true;
    } catch {
      state.real = false; // extension reloaded
    }
    if (type) state.asked[type] = performance.now(); // refused or not: one made before may still be on its way
    return state.real; // refused once, the rest of this command goes the usual way
  }

  function mouseInit(x, y, extra = {}) {
    return {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: Math.round(window.screenX + x),
      screenY: Math.round(window.screenY + (window.outerHeight - window.innerHeight) + y),
      ...extra,
    };
  }

  function fire(el, type, x, y, extra = {}) {
    const init = mouseInit(x, y, extra);
    const event = type.startsWith('pointer')
      ? new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', isPrimary: true, ...init })
      : new MouseEvent(type, init);
    return el.dispatchEvent(event);
  }

  /** The whole pixel inside the window that is nearest to a point. */
  const onScreen = (x, y) => ({
    x: clamp(Math.round(x), 1, Math.max(2, innerWidth - 2)),
    y: clamp(Math.round(y), 1, Math.max(2, innerHeight - 2)),
  });

  /** True if the browser moved it, which also waits for the next frame. */
  async function pointerTo(x, y) {
    const { x: px, y: py } = onScreen(x, y);
    const movement = { movementX: px - state.ptr.x, movementY: py - state.ptr.y };
    state.ptr.x = px;
    state.ptr.y = py;
    const el = document.elementFromPoint(px, py) ?? document.body;
    if (!el) return false;
    const prev = state.ptr.over;
    state.ptr.over = el;
    if (await genuine('move', { x: px, y: py })) return true;
    if (prev !== el) {
      if (prev?.isConnected) {
        fire(prev, 'pointerout', px, py, { relatedTarget: el });
        fire(prev, 'mouseout', px, py, { relatedTarget: el });
        fire(prev, 'pointerleave', px, py, { bubbles: false, relatedTarget: el });
        fire(prev, 'mouseleave', px, py, { bubbles: false, relatedTarget: el });
      }
      fire(el, 'pointerover', px, py, { relatedTarget: prev });
      fire(el, 'mouseover', px, py, { relatedTarget: prev });
      fire(el, 'pointerenter', px, py, { bubbles: false, relatedTarget: prev });
      fire(el, 'mouseenter', px, py, { bubbles: false, relatedTarget: prev });
    }
    fire(el, 'pointermove', px, py, movement);
    fire(el, 'mousemove', px, py, movement);
    return false;
  }

  function bezier(t, p0, p1, p2, p3) {
    const u = 1 - t;
    return {
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    };
  }

  /** Curved, decelerating pointer path (Fitts-like), with a little tremor. */
  async function moveTo(x, y, durationMs) {
    const p0 = { x: state.ptr.x, y: state.ptr.y };
    const p3 = { x, y };
    const dx = x - p0.x;
    const dy = y - p0.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const bend = rand(-0.5, 0.5) * Math.min(240, len * 0.6);
    const p1 = { x: p0.x + dx * 0.3 + nx * bend, y: p0.y + dy * 0.3 + ny * bend };
    const p2 = { x: p0.x + dx * 0.75 + nx * bend * 0.4, y: p0.y + dy * 0.75 + ny * bend * 0.4 };
    const t0 = performance.now();
    for (let byBrowser = false; ; ) {
      if (!byBrowser) await frame();
      const p = Math.min(1, (performance.now() - t0) / Math.max(16, durationMs));
      const pt = bezier(easeOutCubic(p), p0, p1, p2, p3);
      const tremor = p < 1 ? 1.2 : 0;
      byBrowser = await pointerTo(pt.x + rand(-tremor, tremor), pt.y + rand(-tremor, tremor));
      if (p >= 1) break;
    }
  }

  function wheel(dy) {
    const el = document.elementFromPoint(state.ptr.x, state.ptr.y) ?? document.body;
    if (!el) return true;
    return el.dispatchEvent(
      new WheelEvent('wheel', { ...mouseInit(state.ptr.x, state.ptr.y), deltaX: 0, deltaY: dy, deltaZ: 0, deltaMode: 0 }),
    );
  }

  /** Ease-in-out scroll with per-frame speed jitter (never reverses mid-gesture). */
  async function scroll(distance, durationMs) {
    const root = scrollRoot();
    const startY = currentY(root);
    const maxY = Math.max(0, root.scrollHeight - viewport(root));
    const target = Math.round(clamp(startY + distance, 0, maxY) - startY);
    if (Math.abs(target) < 1) return { scrollY: startY, moved: 0 };
    const scrollBy = (dy) => (isDocRoot(root) ? window : root).scrollBy(0, dy);
    const t0 = performance.now();
    const sign = Math.sign(target);
    let done = 0;
    let byBrowser = false;
    for (let paced = false; ; ) {
      const painted = paced || (await frame()); // the browser's answer to a wheel turn comes with the next frame
      paced = false;
      const p = Math.min(1, (performance.now() - t0) / Math.max(16, durationMs));
      let dy = target * easeInOutCubic(p) - done;
      dy = p < 1 ? Math.round(dy * rand(0.85, 1.15)) : target - done;
      if (Math.sign(dy) === -sign) dy = 0;
      if (dy !== 0) {
        done += dy;
        paced = byBrowser = await genuine('wheel', { x: state.ptr.x, y: state.ptr.y, dy });
        if (!byBrowser) {
          // A page that cancels the wheel event (custom scroller) scrolls itself.
          if (wheel(dy)) scrollBy(dy);
          // A document that is not being rendered gets no rendering update, so
          // the browser's own scroll events would not fire; emit one per step.
          if (!painted) (isDocRoot(root) ? document : root).dispatchEvent(new Event('scroll', { bubbles: isDocRoot(root) }));
        }
      }
      if (p >= 1) break;
    }
    if (byBrowser) {
      // The browser's wheel turns what is under the pointer. If that was a box of its own, the page itself is still where it was.
      await atRest(root);
      const missing = target - (currentY(root) - startY);
      if (Math.abs(missing) > Math.abs(target) / 2) scrollBy(missing);
    }
    return { scrollY: currentY(root), moved: done };
  }

  /** Some systems let the page glide on after the wheel has stopped. */
  async function atRest(root) {
    for (let y = null, i = 0; i < 25 && y !== currentY(root); i++) {
      y = currentY(root);
      await later(40);
    }
  }

  function pointInside(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width * rand(0.2, 0.75), y: r.top + r.height * rand(0.3, 0.7), r };
  }

  const inViewport = (r) => r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;

  /** A point of `el` with nothing in front of it, or null. */
  function openPoint(el) {
    for (let i = 0; i < 12; i++) {
      const { x, y } = pointInside((i >= 8 && el.querySelector('h1, h2, h3')) || el);
      const at = onScreen(x, y);
      if (el.contains(document.elementFromPoint(at.x, at.y))) return at;
    }
    return null;
  }

  /**
   * Click through the browser. Such a click lands on whatever is at that place
   * by then, so the place is checked just before the press, and a click that
   * reaches anything else is stopped (stopStrays), which might be an ad. False:
   * nothing came of it, and the caller makes the click itself.
   */
  async function clickByBrowser(el) {
    for (let tries = 0; state.real && tries < 3; tries++) {
      const { r } = pointInside(el);
      if (!inViewport(r)) await scroll(r.top + r.height / 2 - innerHeight * rand(0.35, 0.6), rand(350, 800));
      const at = openPoint(el);
      if (!at) return false;
      await moveTo(at.x, at.y, rand(260, 520));
      if (!el.contains(document.elementFromPoint(at.x, at.y))) continue; // it moved in the meantime
      if (el.matches('a[href]')) el.target = '_self'; // stay in the decoy tab
      const aim = { el, met: false };
      state.aim = aim;
      try {
        if (!(await genuine('press', at))) return false;
        await later(rand(55, 140));
        if (await genuine('release', at)) return aim.met;
        // Switched off between the two: the second half is made here.
        fire(el, 'pointerup', at.x, at.y, { button: 0, buttons: 0 });
        fire(el, 'mouseup', at.x, at.y, { button: 0, buttons: 0, detail: 1 });
        fire(el, 'click', at.x, at.y, { button: 0, buttons: 0, detail: 1 });
        return true;
      } finally {
        state.aim = null;
      }
    }
    return false;
  }

  function stopStrays(event) {
    if (!state.aim || !event.isTrusted) return;
    if (!state.aim.el.contains(event.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else if (event.type === 'click') state.aim.met = true;
  }

  async function click(el) {
    if (await clickByBrowser(el)) return { ok: true, href: el.href ?? null };
    let { x, y, r } = pointInside(el);
    if (!inViewport(r)) {
      el.scrollIntoView({ block: 'center' });
      ({ x, y, r } = pointInside(el));
    }
    await moveTo(x, y, rand(260, 520));
    if (el.matches('a[href]')) el.target = '_self'; // stay in the decoy tab
    fire(el, 'pointerdown', x, y, { button: 0, buttons: 1 });
    fire(el, 'mousedown', x, y, { button: 0, buttons: 1, detail: 1 });
    el.focus?.({ preventScroll: true });
    await later(rand(55, 140)); // key-press hold
    fire(el, 'pointerup', x, y, { button: 0, buttons: 0 });
    fire(el, 'mouseup', x, y, { button: 0, buttons: 0, detail: 1 });
    fire(el, 'click', x, y, { button: 0, buttons: 0, detail: 1 });
    return { ok: true, href: el.href ?? null };
  }

  /* -------------------------------------------------------------- */
  /* Typing                                                           */
  /* -------------------------------------------------------------- */

  const SHIFTED = { '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', $: 'Digit4', '%': 'Digit5', '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0', '?': 'Slash', ':': 'Semicolon', '"': 'Quote', '+': 'Equal' };
  const PLAIN = { ' ': 'Space', '-': 'Minus', '.': 'Period', ',': 'Comma', "'": 'Quote', '/': 'Slash', ';': 'Semicolon', '=': 'Equal' };

  function codeFor(key) {
    if (/^[A-Z][a-z]+/.test(key)) return key; // Enter, Backspace, End...
    if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
    if (/^[0-9]$/.test(key)) return `Digit${key}`;
    return PLAIN[key] ?? SHIFTED[key] ?? '';
  }

  // By the key, not the character: "?" and "/" are one key.
  const KEYCODES = { Enter: 13, Backspace: 8, End: 35, ArrowRight: 39, Space: 32, Minus: 189, Period: 190, Comma: 188, Quote: 222, Slash: 191, Semicolon: 186, Equal: 187 };
  function keyCodeFor(key) {
    const code = codeFor(key);
    return KEYCODES[code] ?? (/^(?:Key|Digit)(.)$/.exec(code)?.[1].charCodeAt(0) || 0);
  }

  const isShifted = (key) => /^[A-Z]$/.test(key) || key in SHIFTED;

  function key(el, type, keyName, extra = {}) {
    const keyCode = keyCodeFor(keyName);
    const shiftKey = isShifted(keyName);
    return el.dispatchEvent(
      new KeyboardEvent(type, {
        key: keyName,
        code: codeFor(keyName),
        keyCode,
        which: keyCode,
        charCode: type === 'keypress' && keyName.length === 1 ? keyName.charCodeAt(0) : 0,
        shiftKey,
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        ...extra,
      }),
    );
  }

  function input(el, type, inputType, data = null) {
    return el.dispatchEvent(new InputEvent(type, { inputType, data, bubbles: true, cancelable: type === 'beforeinput', composed: true }));
  }

  /**
   * Have the browser make the edit, as it does for a key press: the page gets
   * the browser's own input events, and a change event later. False if it
   * would not (the box cannot take the focus, say); the caller then changes
   * the text itself.
   */
  function edit(box, command, text) {
    return focusOn(box) && document.execCommand(command, false, text);
  }

  /** Put the focus on the box, if it is not there. False if it does not take it. */
  function focusOn(box) {
    const focused = () => box.getRootNode().activeElement === box;
    if (!focused()) box.focus({ preventScroll: true });
    return focused();
  }

  /**
   * Browsers remember what was sent from a box, to suggest it the next time,
   * and decoy queries must not turn up there. Most engines' boxes opt out of
   * that themselves.
   */
  function unremembered(box) {
    if ((box.autocomplete || box.form?.autocomplete) !== 'off') box.autocomplete = 'off';
  }

  function findBox(selector) {
    const all = [...queryAll(selector), ...queryAll(GENERIC_BOX)];
    return all.find((el) => rendered(el) && !el.disabled && !el.readOnly) ?? null;
  }

  function submit(box, formSel, submitSel) {
    const form = box.form ?? box.closest('form') ?? queryAll(formSel)[0] ?? null;
    if (form) {
      try {
        HTMLFormElement.prototype.requestSubmit.call(form);
        return true;
      } catch {
        try {
          HTMLFormElement.prototype.submit.call(form);
          return true;
        } catch {
          /* fall through */
        }
      }
    }
    const button = queryAll(submitSel).find(rendered);
    if (button) {
      button.click();
      return true;
    }
    return false;
  }

  /** Which key does this on this system, and what it does to the text. */
  function keyPress({ type, ch }) {
    switch (type) {
      case 'selectAll':
        return { key: 'a', main: mac ? 'meta' : 'ctrl', edit: type };
      case 'caretEnd':
        return { ...(mac ? { key: 'ArrowRight', main: 'meta' } : { key: 'End' }), edit: type };
      case 'backspace':
        return { key: 'Backspace', edit: type };
      case 'char':
        return ch ? { key: ch, char: ch, shift: isShifted(ch) } : null;
      case 'enter':
        return { key: 'Enter', char: '\r' };
      default:
        return null;
    }
  }

  /**
   * Press a key through the browser, hold it a moment, and let go. Null where
   * that is off or not possible: the caller goes on as if nothing happened.
   */
  async function keyByBrowser(box, action, msg) {
    const press = state.real ? keyPress(action) : null;
    if (!press || !focusOn(box)) return null;
    const details = { ...press, code: codeFor(press.key), keyCode: keyCodeFor(press.key) };
    // Enter: what it is about to send must be the query, whatever became of the keys before it.
    if (action.type === 'enter' && typeof msg.expect === 'string' && box.value !== msg.expect) {
      box.select();
      edit(box, 'insertText', msg.expect);
    }
    let sent = false;
    let ignored = false; // Enter: by the page, which leaves it to the browser
    const onSubmit = () => (sent = true);
    const onEdit = (event) => {
      if (event.inputType !== 'insertLineBreak') return;
      ignored = true;
      if (box.localName === 'textarea') event.preventDefault(); // it would add a line to the query
    };
    addEventListener('submit', onSubmit, true);
    box.addEventListener('beforeinput', onEdit, true);
    const pressed = await genuine('keydown', details);
    removeEventListener('submit', onSubmit, true);
    box.removeEventListener('beforeinput', onEdit, true);
    if (!pressed) return null;
    const ok = action.type !== 'enter' || sent || !ignored || submit(box, msg.form, msg.submit);
    await later(Number(msg.holdMs) || 0);
    if (!(await genuine('keyup', details))) key(box, 'keyup', press.key);
    return { ok, value: box.value, held: true };
  }

  async function typeKey(action, msg) {
    const box = state.box?.isConnected ? state.box : findBox(msg.selector);
    if (!box) return { ok: false, error: 'no-search-box' };
    state.box = box;
    unremembered(box);
    const done = await keyByBrowser(box, action, msg);
    if (done) return done;
    switch (action.type) {
      case 'focus':
        box.focus();
        return { ok: true };
      case 'selectAll': {
        const mods = mac ? { metaKey: true } : { ctrlKey: true };
        key(box, 'keydown', 'a', mods);
        box.select();
        key(box, 'keyup', 'a', mods);
        return { ok: true };
      }
      case 'caretEnd':
        key(box, 'keydown', 'End');
        box.setSelectionRange(box.value.length, box.value.length);
        key(box, 'keyup', 'End');
        return { ok: true };
      case 'backspace': {
        if (key(box, 'keydown', 'Backspace') && box.value && !edit(box, 'delete') && input(box, 'beforeinput', 'deleteContentBackward')) {
          const start = box.selectionStart ?? box.value.length;
          const end = box.selectionEnd ?? start;
          if (start !== end) box.setRangeText('', start, end, 'end');
          else if (start > 0) box.setRangeText('', start - 1, start, 'end');
          input(box, 'input', 'deleteContentBackward');
        }
        key(box, 'keyup', 'Backspace');
        return { ok: true, value: box.value };
      }
      case 'char': {
        const ch = String(action.ch ?? '');
        if (!ch) return { ok: false };
        if (key(box, 'keydown', ch) && key(box, 'keypress', ch) && !edit(box, 'insertText', ch) && input(box, 'beforeinput', 'insertText', ch)) {
          const start = box.selectionStart ?? box.value.length;
          const end = box.selectionEnd ?? start;
          box.setRangeText(ch, start, end, 'end');
          input(box, 'input', 'insertText', ch);
        }
        key(box, 'keyup', ch);
        return { ok: true, value: box.value };
      }
      case 'enter': {
        const proceed = key(box, 'keydown', 'Enter') && key(box, 'keypress', 'Enter');
        const submitted = proceed ? submit(box, msg.form, msg.submit) : true; // a prevented Enter means the page handles it
        key(box, 'keyup', 'Enter');
        return { ok: submitted };
      }
      default:
        return { ok: false, error: 'unknown-key-action' };
    }
  }

  /* -------------------------------------------------------------- */
  /* Handover                                                         */
  /* -------------------------------------------------------------- */

  // Keys that switch tabs or apps rather than use the page.
  const PASSING_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'Super', 'Hyper', 'Fn', 'FnLock', 'CapsLock', 'Escape']);

  async function handOver(how) {
    if (state.handedOver) return;
    // While the browser makes the events, this page only passes for one in front: the background knows whether it is.
    state.handedOver = !state.real;
    try {
      const answer = await ext.runtime.sendMessage({ type: 'decoy:handover', how });
      if (answer?.result?.yours) state.handedOver = true;
    } catch {
      /* extension reloaded */
    }
  }

  // Only a page in front of the user receives trusted input, or one whose agent asked the browser for it. That was
  // then created before the request was answered, though a wheel turn arrives in the page up to a frame later.
  function onUserInput(event) {
    if (!event.isTrusted || state.handedOver || event.timeStamp <= state.asked[event.type]) return;
    if (event.type === 'keydown' && (event.ctrlKey || event.metaKey || event.altKey || PASSING_KEYS.has(event.key))) return;
    handOver(event.type);
  }
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    addEventListener(type, onUserInput, { capture: true, passive: true });
  }
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) addEventListener(type, stopStrays, true);
  // A click into a cross-origin frame shows up here only as focus leaving the page.
  addEventListener('blur', () => {
    if (document.visibilityState === 'visible' && document.activeElement?.tagName === 'IFRAME') handOver('frame');
  });

  /* -------------------------------------------------------------- */
  /* Commands                                                         */
  /* -------------------------------------------------------------- */

  async function scan(msg) {
    const deadline = performance.now() + Math.max(0, msg.waitMs ?? 0);
    while (document.readyState === 'loading' && performance.now() < deadline) await later(100);
    let links = [];
    if (msg.mode === 'serp') {
      for (;;) {
        links = collectLinks(msg.dom);
        if (links.length || performance.now() >= deadline) break;
        await later(250);
      }
    }
    state.links = links;
    const metrics = pageMetrics();
    const captchaSel = msg.mode === 'serp' ? CAPTCHA_SERP : CAPTCHA_PAGE;
    const captcha = links.length === 0 && document.querySelector(captchaSel) && (msg.mode === 'serp' || metrics.words < 150);
    return {
      ok: true,
      kind: captcha ? 'captcha' : msg.mode,
      url: location.href,
      searchBox: msg.mode === 'serp' ? Boolean(findBox(msg.dom?.searchBox)) : false,
      metrics,
      candidates: links.map((a, index) => {
        const r = a.getBoundingClientRect();
        let sameHost = false;
        try {
          sameHost = new URL(a.href).host === location.host;
        } catch {
          /* ignore */
        }
        return {
          index,
          href: a.href,
          text: (a.innerText || a.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 140),
          top: Math.round(r.top + window.scrollY),
          height: Math.round(r.height),
          sameHost,
        };
      }),
    };
  }

  const ACTIONS = new Set(['scroll', 'move', 'hover', 'click', 'navigate', 'back', 'focusSearch', 'key']);

  async function handle(msg) {
    if (ACTIONS.has(msg.cmd) && state.handedOver) return { paused: true };
    state.real = msg.real === true;
    switch (msg.cmd) {
      case 'ping':
        return { ok: true, url: location.href, visible: looking() };
      case 'scan':
        return scan(msg);
      case 'scroll':
        return { ok: true, ...(await scroll(Number(msg.distance) || 0, Number(msg.durationMs) || 400)) };
      case 'move': {
        await moveTo(rand(0.1, 0.9) * innerWidth, rand(0.15, 0.85) * innerHeight, Number(msg.durationMs) || 600);
        return { ok: true };
      }
      case 'hover': {
        const el = state.links[msg.index];
        if (!el?.isConnected) return { ok: false, error: 'stale-index' };
        const { x, y, r } = pointInside(el);
        if (!inViewport(r)) return { ok: false, error: 'offscreen' };
        await moveTo(x, y, Number(msg.durationMs) || 500);
        return { ok: true };
      }
      case 'click': {
        const el = state.links[msg.index];
        if (!el?.isConnected) return { ok: false, error: 'stale-index' };
        return click(el);
      }
      case 'navigate': {
        const el = state.links[msg.index];
        if (!el?.href) return { ok: false, error: 'stale-index' };
        location.assign(el.href);
        return { ok: true };
      }
      case 'back':
        // The page's own history.back(): the browser's back (tabs.goBack) skips
        // entries left without a user gesture, which every page the agent
        // clicked away from is. The navigation starts after this answer is sent.
        history.back();
        return { ok: true };
      case 'focusSearch': {
        const box = findBox(msg.selector);
        if (!box) return { ok: false, error: 'no-search-box' };
        state.box = box;
        unremembered(box);
        if (await clickByBrowser(box)) return { ok: true, value: box.value ?? '' };
        const { x, y } = pointInside(box);
        await moveTo(x, y, rand(300, 600));
        fire(box, 'pointerdown', x, y, { button: 0, buttons: 1 });
        fire(box, 'mousedown', x, y, { button: 0, buttons: 1, detail: 1 });
        box.focus();
        fire(box, 'pointerup', x, y, { button: 0 });
        fire(box, 'mouseup', x, y, { button: 0, detail: 1 });
        fire(box, 'click', x, y, { button: 0, detail: 1 });
        return { ok: true, value: box.value ?? '' };
      }
      case 'key':
        return typeKey(msg.action ?? {}, msg);
      default:
        return { ok: false, error: 'unknown-command' };
    }
  }

  ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.tmnAgent !== true || sender.id !== ext.runtime.id) return false;
    handle(msg).then(sendResponse, (error) => sendResponse({ ok: false, error: String(error?.message ?? error) }));
    return true;
  });
})();
