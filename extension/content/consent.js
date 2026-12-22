/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Cookie-banner module (isolated world, every frame, document_end).
 *
 * Goal: answer consent banners with the *least* consent on offer, never
 * more. In order of preference:
 *   1. a known CMP's own "Reject all" / "Only necessary" button;
 *   2. the CMP's JavaScript API (OneTrust.RejectAll(), Didomi
 *      setUserDisagreeToAll(), ... via consent-main.js in the page world);
 *   3. the CMP's preferences panel: untick every optional purpose, save;
 *   4. a heuristic for unknown banners: a visible cookie/consent container
 *      with a control worded like "Reject" or "Only necessary" in one of
 *      14 languages (including Turkish KVKK wording). Controls need not be
 *      buttons: a "Reddet" link or a scripted span inside a sentence counts,
 *      and a banner whose markup never says "cookie" is found from that
 *      wording instead, as long as it asks (offers "Accept", or sits in an
 *      overlay). Open shadow roots are searched too;
 *   5. for an unknown banner that only offers "Accept" and "Manage options":
 *      open the options, take a second-layer "Reject all" / "Object to all"
 *      if there is one, otherwise switch off every optional purpose
 *      (legitimate-interest ones included) and save that selection.
 * Hard rule: anything worded like "Accept" / "Agree" / "Allow all" is never
 * clicked, whatever a selector says.
 *
 * When a banner offers no way to refuse, it is hidden (unless the user
 * turned that off, or chose "Show it" for the site): hiding gives no
 * consent, the site simply gets no answer. Only an overlay goes: a fixed or
 * sticky bar, a modal or a full-page wall, with the dark layer behind it
 * and the scroll lock it put on the page; never a notice in the page's own
 * flow, and never a banner the user may have just opened themselves (a
 * "Cookie settings" link). A wall inside a frame (Sourcepoint) is hidden
 * from the page around it, at the background's request.
 *
 * The popup's "Reject cookies on this page" calls __tmnConsentRun() in every
 * frame: the engine re-arms (another observation window, another settings
 * walk) and answers with what it did.
 *
 * Never inside a CAPTCHA or other challenge: a container holding one is not
 * treated as a banner, whatever its wording.
 */
(() => {
  if (globalThis.__tmnConsentEngine) return;
  globalThis.__tmnConsentEngine = true;
  const ext = globalThis.browser ?? globalThis.chrome;
  const RULES = Array.isArray(globalThis.__tmnConsentRules) ? globalThis.__tmnConsentRules : [];
  const TEXT = globalThis.__tmnConsentText;
  if (!TEXT) return;
  const { classify } = TEXT;
  const TOP = window === window.top;
  const OBSERVE_MS = 20_000;
  const THROTTLE_MS = 400;

  const COOKIE_TEXT =
    /cookie|çerez|kvkk|gdpr|consent|datenschutz|privacy|privacidad|confidentialité|privacidade|riservatezza|tracker|traceurs|kekse|evästeet|cookiebeleid|prywatnoś|ciasteczk|souhlas|samtycke|samtykke/i;
  const CONTAINER_SEL = [
    '[id*="cookie" i]', '[class*="cookie" i]', '[id*="consent" i]', '[class*="consent" i]',
    '[id*="gdpr" i]', '[class*="gdpr" i]', '[id*="cerez" i]', '[class*="cerez" i]',
    '[id*="kvkk" i]', '[class*="kvkk" i]', '[aria-label*="cookie" i]', '[aria-label*="consent" i]',
    '[aria-label*="çerez" i]', '[role="dialog"]', '[role="alertdialog"]', 'dialog[open]',
  ].join(', ');
  // Real buttons and links, ARIA controls, and elements wired up by script.
  // (A span that only has a click listener is found by its wording: see worded().)
  const BUTTON_SEL =
    'button, [role="button"], [role="link"], [role="menuitem"], input[type="button"], input[type="submit"], a, [onclick], [tabindex]:not([tabindex="-1"])';
  // Cheap first filter for text that could be a refusal, before classify().
  const REFUSAL_HINT =
    /reject|declin|deny|refus|disagree|disallow|opt.?out|object|necess|essential|required|functional|technical|only|without|thanks|reddet|kabul etm|izin verm|onaylam|hay[ıi]r|zorunlu|gerekli|ablehn|verweiger|widersp|notwendig|erforderlich|danke|refuser|sans|merci|rechaz|necesari|gracias|rifiut|necessari|grazie|weiger|afwijz|noodzakelijk|bedankt|rejeit|recus|necess[aá]ri|odrzu|niezb|avvis|avb[öo]j|avsl|n[öo]dv[äa]nd|afvis|n[øo]dvendig|hylk|v[äa]lttäm|odm[íi]t|nesouhl|nezbytn/i;
  // Challenge widgets: their "Continue" / "Submit" buttons are never ours to press.
  const CHALLENGE_SEL = [
    '#captcha-form', '.g-recaptcha', '.h-captcha', '.cf-turnstile', '#challenge-form', '#cf-challenge-running',
    'iframe[src*="recaptcha"]', 'iframe[src*="hcaptcha"]', 'iframe[src*="challenges.cloudflare.com"]', 'iframe[src*="captcha" i]',
    '[id*="captcha" i]', '[class*="captcha" i]',
  ].join(', ');
  const TOGGLE_SEL = 'input[type="checkbox"], [role="switch"], [role="checkbox"]';
  // Stricter than COOKIE_TEXT: the settings walk switches things off, so the
  // banner has to be about cookies or consent, not just mention privacy.
  const CONSENT_WORDS =
    /cookie|çerez|kvkk|consent|tracking|gdpr|einwillig|consentement|consentimiento|consenso|toestemming|consentimento|zgod|souhlas|samtyk|evästeet/i;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function queryAll(root, selector) {
    if (!root || !selector) return [];
    try {
      return [...root.querySelectorAll(selector)];
    } catch {
      return [];
    }
  }

  function isVisible(el) {
    if (!el?.isConnected || el.getClientRects().length === 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
  }

  /** What a control says: its text, or for an icon button ("×", an SVG) its accessible name. */
  function labelOf(el) {
    const text = (el.innerText || el.value || '').replace(/\s+/g, ' ').trim();
    if (/\p{L}{2}/u.test(text)) return text;
    const named =
      el.getAttribute?.('aria-label') ||
      el.title ||
      el.querySelector?.('[aria-label]')?.getAttribute('aria-label') ||
      el.querySelector?.('img[alt]')?.alt ||
      '';
    return (named || text || el.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function linkLeavesPage(el) {
    if (!el.matches('a[href]')) return false;
    const href = (el.getAttribute('href') || '').trim();
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return false;
    try {
      const u = new URL(el.href, location.href);
      return u.origin !== location.origin || u.pathname !== location.pathname;
    } catch {
      return true;
    }
  }

  /**
   * Click unless the control is worded as consent. `save` mode (preference
   * panels) only refuses "accept/allow ALL" so "Allow selection" works.
   */
  function safeClick(el, { mode = 'reject', allowLinks = false } = {}) {
    if (!el) return false;
    const label = labelOf(el);
    const kind = classify(label);
    if (mode === 'save' ? TEXT.isAcceptAll(label) : kind === 'accept') return false;
    if (!allowLinks && linkLeavesPage(el)) return false;
    press(el);
    return true;
  }

  /** A full press, for controls that listen to pointer or mouse events rather than click. */
  function press(el) {
    const init = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
    try {
      el.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerType: 'mouse', isPrimary: true }));
      el.dispatchEvent(new MouseEvent('mousedown', init));
      el.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerType: 'mouse', isPrimary: true }));
      el.dispatchEvent(new MouseEvent('mouseup', init));
    } catch {
      /* no PointerEvent here: click() alone */
    }
    el.click();
  }

  function rejectScore(el) {
    return TEXT.rejectScore(labelOf(el));
  }

  function bestReject(buttons) {
    let best = null;
    let bestScore = 0;
    for (const el of buttons) {
      const score = rejectScore(el);
      if (score > bestScore) {
        best = el;
        bestScore = score;
      }
    }
    return best;
  }

  async function waitFor(predicate, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (predicate()) return true;
      await sleep(150);
    }
    return predicate();
  }

  /**
   * Ask consent-main.js (page world) to reject through the CMP's API. The
   * two scripts are injected independently, so the page-world listener may
   * not exist yet on the first request: re-send until it answers (it
   * de-duplicates, so the CMP is called once).
   */
  function callApi(name) {
    return new Promise((resolve) => {
      const send = () => document.dispatchEvent(new CustomEvent('tmn-consent-api', { detail: name }));
      const resend = setInterval(send, 250);
      const timer = setTimeout(() => finish(false), 1500);
      function onDone(event) {
        try {
          const data = JSON.parse(event.detail);
          if (data.name === name) finish(Boolean(data.ok));
        } catch {
          /* not ours */
        }
      }
      function finish(ok) {
        clearInterval(resend);
        clearTimeout(timer);
        document.removeEventListener('tmn-consent-api-done', onDone);
        resolve(ok);
      }
      document.addEventListener('tmn-consent-api-done', onDone);
      send();
    });
  }

  function rootFor(rule) {
    if (!rule.shadow) return document;
    const host = queryAll(document, rule.shadow)[0];
    return host?.shadowRoot ?? null; // closed shadow roots are out of reach
  }

  function applies(rule) {
    const host = location.hostname;
    if (rule.frame) return new RegExp(rule.frame).test(host);
    if (!TOP) return false;
    return !rule.host || new RegExp(rule.host).test(host);
  }

  async function settingsFlow(root, s) {
    const open = queryAll(root, s.open).find(isVisible);
    if (!open || classify(labelOf(open)) === 'accept') return false;
    open.click();
    await waitFor(() => queryAll(root, s.panel).some(isVisible), 3000);
    for (const selector of s.reject ?? []) {
      const button = queryAll(root, selector).find(isVisible);
      if (button && safeClick(button)) return true;
    }
    for (const box of queryAll(root, s.toggles)) {
      if (box.checked && !box.disabled) box.click(); // optional purposes only; required ones are disabled
    }
    await sleep(250);
    for (const selector of s.save ?? []) {
      const button = queryAll(root, selector).find(isVisible);
      if (button && safeClick(button, { mode: 'save' })) return true;
    }
    return false;
  }

  async function tryRule(rule) {
    if (!applies(rule)) return null;
    const root = rootFor(rule);
    if (!root || queryAll(root, rule.detect).length === 0) return null;
    // Present but hidden: usually already answered on an earlier visit.
    if (!queryAll(root, rule.visible ?? rule.detect).some(isVisible)) return null;
    for (const selector of rule.reject ?? []) {
      const button = queryAll(root, selector).find(isVisible);
      if (button && safeClick(button, { allowLinks: true })) return { cmp: rule.name, action: 'rejected', method: 'button' };
    }
    if (rule.rejectText) {
      const button = bestReject(queryAll(root, rule.rejectText).filter(isVisible));
      if (button && safeClick(button, { allowLinks: true })) return { cmp: rule.name, action: 'rejected', method: 'text' };
    }
    if (rule.api && (await callApi(rule.api))) return { cmp: rule.name, action: 'rejected', method: 'api' };
    if (rule.settings && (await settingsFlow(root, rule.settings))) return { cmp: rule.name, action: 'rejected', method: 'settings' };
    for (const el of queryAll(root, rule.detect).filter(isVisible)) noOptionEls.add(el);
    return { cmp: rule.name, action: 'no-reject-option', method: 'rule' };
  }

  /* ---- where banners live: the document and open shadow roots ---- */

  let shadowCache = { at: 0, roots: [] };
  /** Open shadow roots in the page (custom-element banners), refreshed at most every 1.5 s. */
  function shadowRoots() {
    if (Date.now() - shadowCache.at < 1500) return shadowCache.roots.filter((r) => r.host?.isConnected);
    const roots = [];
    const visit = (root, depth) => {
      for (const el of queryAll(root, '*')) {
        if (!el.shadowRoot) continue;
        roots.push(el.shadowRoot);
        if (depth < 2) visit(el.shadowRoot, depth + 1);
      }
    };
    visit(document, 0);
    shadowCache = { at: Date.now(), roots };
    return roots;
  }
  const searchRoots = () => [document, ...shadowRoots()];
  const parentOf = (node) => node.parentElement ?? (node.parentNode instanceof ShadowRoot ? node.parentNode.host : null);
  const unsafe = (el) => Boolean(el.querySelector?.('input[type="password"]') || el.matches?.(CHALLENGE_SEL) || el.querySelector?.(CHALLENGE_SEL));

  function genericContainers(maxLength = 6000) {
    const seen = new Set();
    const out = [];
    for (const el of searchRoots().flatMap((root) => queryAll(root, CONTAINER_SEL))) {
      if (seen.has(el) || !isVisible(el)) continue;
      const text = el.innerText || '';
      if (text.length < 20 || text.length > maxLength || !COOKIE_TEXT.test(text)) continue;
      if (unsafe(el)) continue; // a login dialog or a CAPTCHA, not a banner
      seen.add(el);
      out.push(el);
    }
    return out;
  }

  /* ---- controls found by their wording ---- */

  /**
   * Elements whose own short text is a refusal ("Reddet", "Only necessary"),
   * resolved to the control that receives the click: the nearest button or
   * link, or else the element itself when it shows a pointer cursor (a span
   * wired up by script).
   */
  function worded(root, limit = 30_000) {
    const out = new Set();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let node = walker.nextNode(); node && seen < limit; node = walker.nextNode(), seen++) {
      const text = node.nodeValue;
      if (!text || text.length > 80 || !REFUSAL_HINT.test(text) || TEXT.rejectScore(text) === 0) continue;
      const host = node.parentElement;
      if (!host || NOT_TEXT.has(host.tagName)) continue;
      const control = host.closest(BUTTON_SEL);
      const target = control && labelOf(control).length <= 80 ? control : getComputedStyle(host).cursor === 'pointer' ? host : null;
      if (target && isVisible(target)) out.add(target);
    }
    // Icon buttons ("×", an SVG) say what they do only in their accessible name.
    for (const el of queryAll(root, '[aria-label], [title]')) {
      if (out.has(el) || /\p{L}{2}/u.test(el.innerText || '')) continue;
      if (!el.matches(BUTTON_SEL) && getComputedStyle(el).cursor !== 'pointer') continue;
      if (TEXT.rejectScore(labelOf(el)) > 0 && isVisible(el)) out.add(el);
    }
    return [...out];
  }

  const NOT_TEXT = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'OPTION']);

  /** Every control in a banner that could be a refusal: marked-up ones and worded ones. */
  const controls = (root) => [...new Set([...queryAll(root, BUTTON_SEL).filter(isVisible), ...worded(root, 5000)])];

  /** Is this a prompt waiting for an answer (not an article that mentions rejecting cookies)? */
  function asks(banner) {
    if (queryAll(banner, BUTTON_SEL).some((b) => isVisible(b) && classify(labelOf(b)) === 'accept')) return true;
    for (let node = banner, i = 0; node && node !== document.body && i < 8; node = parentOf(node), i++) {
      if (node.matches?.('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog')) return true;
      const position = getComputedStyle(node).position;
      if (position === 'fixed' || position === 'sticky') return true;
    }
    return false;
  }

  /**
   * The banner around a refusal: the nearest ancestor (across shadow
   * boundaries) about cookies or consent. Stricter than COOKIE_TEXT, so a
   * newsletter pop-up that only says "we respect your privacy" is left alone.
   */
  function bannerAround(el) {
    for (let node = parentOf(el), i = 0; node && node !== document.body && node !== document.documentElement && i < 12; node = parentOf(node), i++) {
      const text = node.innerText || '';
      if (text.length > 6000) return null;
      if (text.length >= 30 && CONSENT_WORDS.test(text)) return node;
    }
    return null;
  }

  /**
   * Banners whose markup gives nothing away (no "cookie" in any id or class,
   * no dialog role): start from refusal wording anywhere on the page.
   */
  let wordedAt = 0;
  function rejectByWording() {
    // A walk over every text node: at most every 1.5 s (a manual run resets this).
    if (Date.now() - wordedAt < 1500) return null;
    wordedAt = Date.now();
    for (const root of searchRoots()) {
      for (const el of worded(root)) {
        const banner = bannerAround(el);
        if (!banner || unsafe(banner) || !asks(banner)) continue;
        const best = bestReject([el, ...controls(banner)]);
        if (best && safeClick(best)) return { cmp: 'generic', action: 'rejected', method: 'wording' };
      }
    }
    return null;
  }

  /* ---- switches in a preferences panel ---- */

  const toggleOn = (el) => (el.matches('input') ? el.checked : el.getAttribute('aria-checked') === 'true');
  const toggleLocked = (el) => el.disabled || el.getAttribute('aria-disabled') === 'true' || Boolean(el.closest('fieldset[disabled]'));
  // Custom switches often hide the real checkbox; the row around it shows.
  const shown = (el) => isVisible(el) || isVisible(el.parentElement);

  /** What a switch is for: its label, or the text of the row that holds only it. */
  function toggleLabel(el) {
    const parts = [el.getAttribute('aria-label') ?? ''];
    for (const id of (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)) {
      parts.push(labelOf(document.getElementById(id) ?? document.createElement('i')));
    }
    if (el.id) for (const label of queryAll(document, `label[for="${CSS.escape(el.id)}"]`)) parts.push(labelOf(label));
    const wrapping = el.closest('label');
    if (wrapping) parts.push(labelOf(wrapping));
    if (!parts.join('').trim()) {
      let node = el.parentElement;
      for (let i = 0; node && i < 6; i++, node = node.parentElement) {
        if (queryAll(node, TOGGLE_SEL).length > 1) break;
        const text = labelOf(node);
        if (text.length >= 3) {
          parts.push(text.slice(0, 300));
          break;
        }
      }
    }
    return parts.join(' ');
  }

  const optional = (root) => queryAll(root, TOGGLE_SEL).filter((el) => shown(el) && !toggleLocked(el) && !TEXT.isRequired(toggleLabel(el)));

  /** Switch off the optional purposes in `root` and save; null when `root` has none, or no save button. */
  async function refuseSelection(root) {
    const save = queryAll(root, BUTTON_SEL).find((b) => isVisible(b) && TEXT.isSave(labelOf(b)));
    const toggles = optional(root);
    if (!save || !toggles.length) return null;
    for (const el of toggles) if (toggleOn(el)) el.click();
    await sleep(250);
    // A page that switched a purpose back on gets no "save" from us.
    if (optional(root).some(toggleOn)) return null;
    const button = save.isConnected ? save : queryAll(root, BUTTON_SEL).find((b) => isVisible(b) && TEXT.isSave(labelOf(b)));
    return button && safeClick(button, { mode: 'save' }) ? { cmp: 'generic', action: 'rejected', method: 'settings' } : null;
  }

  /** The preferences layer: the visible consent container showing the most switches, or one offering "Reject all". */
  function findPanel(banner) {
    const containers = genericContainers(60_000); // purpose and vendor lists are long
    let best = null;
    let most = 0;
    for (const c of containers) {
      const n = queryAll(c, TOGGLE_SEL).filter(shown).length;
      if (n > most) [best, most] = [c, n];
    }
    return best ?? containers.find((c) => c !== banner && bestReject(queryAll(c, BUTTON_SEL).filter(isVisible))) ?? null;
  }

  /**
   * "Reject the most" for an unknown banner that offers no reject button:
   * refuse the purposes shown on the banner itself, or open its options and
   * take a second-layer "Reject all" / "Object to all", or switch off every
   * optional purpose there and save the selection.
   */
  async function refuseInSettings(banner) {
    const inline = await refuseSelection(banner);
    if (inline) return inline;
    const opener = queryAll(banner, BUTTON_SEL).find((b) => isVisible(b) && TEXT.isSettings(labelOf(b)) && !linkLeavesPage(b));
    if (!opener) return null;
    opener.click();
    let panel = null;
    await waitFor(() => (panel = findPanel(banner)), 3000);
    if (!panel) return null;
    const reject = bestReject(queryAll(panel, BUTTON_SEL).filter(isVisible));
    if (reject && safeClick(reject)) return { cmp: 'generic', action: 'rejected', method: 'settings' };
    const refused = await refuseSelection(panel);
    if (refused) return refused;
    noOptionEls.add(banner).add(panel);
    return { cmp: 'generic', action: 'no-reject-option', method: 'settings' };
  }

  let walked = false; // one settings walk per page (and per request from the popup)

  async function genericReject() {
    const frameLooksLikeCmp = /consent|cmp|privacy|cookie|gdpr/i.test(location.hostname);
    if (!TOP && !frameLooksLikeCmp) return null;
    const containers = genericContainers();
    for (const container of containers) {
      const button = bestReject(controls(container));
      if (button && safeClick(button)) return { cmp: 'generic', action: 'rejected', method: 'heuristic' };
    }
    const byWording = rejectByWording();
    if (byWording) return byWording;
    const asking = containers.filter((c) => queryAll(c, BUTTON_SEL).some((b) => isVisible(b) && classify(labelOf(b)) === 'accept'));
    if (!asking.length) return null;
    const banner = asking.find((c) => CONSENT_WORDS.test(c.innerText || ''));
    if (banner && !walked) {
      walked = true;
      const result = await refuseInSettings(banner);
      if (result) return result;
    }
    // A pop-up that only says "we respect your privacy" is not hidden: it must be about cookies or consent.
    for (const c of asking) if (CONSENT_WORDS.test(c.innerText || '')) noOptionEls.add(c);
    return { cmp: 'generic', action: 'no-reject-option', method: 'heuristic' };
  }

  async function attempt() {
    noOptionEls = new Set();
    let fallback = null;
    for (const rule of RULES) {
      const result = await tryRule(rule);
      if (result?.action === 'rejected') return result;
      fallback = fallback ?? result;
    }
    const generic = await genericReject();
    // A known CMP without a reject path may still yield to the settings walk.
    return generic?.action === 'rejected' ? generic : (fallback ?? generic);
  }

  /** Tell the background; resolves to its answer (for "no way to refuse": may it be hidden here?). */
  async function report(result) {
    try {
      const sent = ext.runtime.sendMessage({ type: 'shield:consent', ...result, host: location.hostname, frame: !TOP });
      const answer = await Promise.race([sent, sleep(5000).then(() => null)]);
      return answer?.ok ? answer.result : null;
    } catch {
      return null; // extension reloaded
    }
  }

  /* ---- a banner that offers no way to refuse: hide it ---- */

  const USER_OPENED_MS = 3000; // a banner showing up this soon after the user's click may be one they opened
  // Wrappers named after cookies or consent (OneTrust's #onetrust-consent-sdk holds the banner and its dark layer).
  const CMP_NAME = /cookie|consent|gdpr|cmp|privacy|onetrust|didomi|cybot|truste|osano|cmplz|iubenda|klaro|axeptio|borlabs|usercentrics|sp_message|cerez|kvkk/i;
  const MEDIA = 'img, video, iframe, canvas, object, embed';
  const CONTROLS = 'a[href], button, input, select, textarea';
  let noOptionEls = new Set(); // banners of the latest pass that offer no way to refuse
  let hideHere = null; // the background's answer for this site (null: not asked yet)
  let shownByUser = false; // "Show it" in the popup: nothing more is hidden on this page
  let reportedHidden = false;
  let lastHidden = null; // { ...result, hidden: true, at } of the banner hidden on this page
  const hiddenEls = new Map(); // element -> its own inline display (to show it again)
  const unlocked = new Map(); // html / body -> its own inline overflow-y
  let lastInput = 0;
  if (TOP) {
    addEventListener('pointerdown', (e) => e.isTrusted && (lastInput = Date.now()), true);
    addEventListener('keydown', (e) => e.isTrusted && (e.key === 'Enter' || e.key === ' ') && (lastInput = Date.now()), true);
  }

  const nameOf = (el) => `${el.id || ''} ${el.getAttribute?.('class') ?? ''} ${el.localName}`;
  const textSize = (el) => (el.innerText || '').replace(/\s+/g, ' ').trim().length;
  const visibleMedia = (el) => queryAll(el, MEDIA).filter(isVisible).length;
  const pageRoot = (el) => !el || el === document.body || el === document.documentElement;
  const overlaid = (el) => {
    const position = getComputedStyle(el).position;
    return position === 'fixed' || position === 'sticky' || el.matches('dialog[open], [aria-modal="true"]');
  };

  /**
   * What to hide for a banner: the nearest fixed, sticky or modal box around
   * it that holds nothing more than the banner (a known CMP's root around
   * such a box counts), widened to wrappers named after cookies or consent
   * that add nothing. Null for a notice in the page's own flow, which stays.
   */
  function overlayFor(el) {
    if (pageRoot(el)) return null;
    const own = textSize(el);
    const media = visibleMedia(el);
    const fits = (node) =>
      !pageRoot(node) && textSize(node) <= own + Math.max(60, own * 0.15) && visibleMedia(node) <= media + 2 && !node.querySelector('main, article, [role="main"]');
    let box = null;
    for (let node = el, i = 0; node && i < 10 && fits(node); node = parentOf(node), i++) {
      if (overlaid(node)) {
        box = node;
        break;
      }
    }
    if (!box && fits(el) && CMP_NAME.test(nameOf(el)) && queryAll(el, '*').slice(0, 400).some((d) => overlaid(d) && isVisible(d))) box = el;
    if (!box) return null;
    for (let node = parentOf(box); node && CMP_NAME.test(nameOf(node)) && fits(node); node = parentOf(node)) box = node;
    return box;
  }

  /** Hide (or hide again, after the page showed it) one element; true when it is hidden by us. */
  function hideElement(el) {
    if (pageRoot(el)) return false;
    if (!hiddenEls.has(el)) hiddenEls.set(el, [el.style.getPropertyValue('display'), el.style.getPropertyPriority('display')]);
    if (el.style.getPropertyValue('display') !== 'none' || el.style.getPropertyPriority('display') !== 'important') {
      el.style.setProperty('display', 'none', 'important');
    }
    return true;
  }

  /** A layer still covering the page once the banner is gone: textless, positioned, over the whole window. */
  function coveringLayer(el) {
    for (let node = el, i = 0; node && !pageRoot(node) && i < 4; node = node.parentElement, i++) {
      const position = getComputedStyle(node).position;
      if (position !== 'fixed' && position !== 'absolute') continue;
      const r = node.getBoundingClientRect();
      if (r.width < innerWidth * 0.9 || r.height < innerHeight * 0.9) continue;
      if (textSize(node) || node.matches(`${MEDIA}, ${CONTROLS}`) || node.querySelector(`${MEDIA}, ${CONTROLS}`)) return null;
      return node;
    }
    return null;
  }

  /** The scroll lock a banner puts on html or body, when the page has more to show below. */
  function unlockScroll() {
    const html = document.documentElement;
    const locked = [html, document.body].filter((el) => el && (unlocked.has(el) || /hidden|clip/.test(getComputedStyle(el).overflowY)));
    if (!locked.length || Math.max(html.scrollHeight, document.body?.scrollHeight ?? 0) <= innerHeight + 40) return;
    for (const el of locked) {
      if (!unlocked.has(el)) unlocked.set(el, [el.style.getPropertyValue('overflow-y'), el.style.getPropertyPriority('overflow-y')]);
      el.style.setProperty('overflow-y', 'auto', 'important');
    }
  }

  /** Hide these banners (their overlays), the layers left over them, and the scroll lock. */
  function hideBanners(elements) {
    let hid = 0;
    for (const el of elements) {
      if (!el?.isConnected) continue;
      const box = hiddenEls.has(el) ? el : overlayFor(el);
      if (box && hideElement(box)) hid++;
    }
    if (!hid) return false;
    for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.2], [0.8, 0.8], [0.2, 0.8], [0.8, 0.2]]) {
      const layer = coveringLayer(document.elementFromPoint(innerWidth * fx, innerHeight * fy));
      if (layer) hideElement(layer);
    }
    unlockScroll();
    return true;
  }

  function showHidden() {
    const restore = (map, property) => {
      for (const [el, [value, priority]] of map) {
        if (value) el.style.setProperty(property, value, priority);
        else el.style.removeProperty(property);
      }
      map.clear();
    };
    restore(hiddenEls, 'display');
    restore(unlocked, 'overflow-y');
  }

  /** "No way to refuse": report it once, then hide the banner if this site allows it. */
  async function noOption(result) {
    if (!reportedNoOption) {
      reportedNoOption = true;
      hideHere = Boolean((await report(result))?.hide);
    }
    if (!TOP || !hideHere || shownByUser || Date.now() - lastInput < USER_OPENED_MS) return result;
    if (!hideBanners([...noOptionEls])) return result;
    const hidden = { ...result, hidden: true };
    lastHidden = { ...hidden, at: Date.now() };
    if (!reportedHidden) {
      reportedHidden = true;
      report(hidden);
    }
    return hidden;
  }

  let done = false;
  let inflight = null;
  let reportedNoOption = false;
  let timer = null;
  let rejections = 0;
  let lastRejected = null; // { ...result, at } of the latest rejection on this page

  /** One pass; concurrent callers share the pass in progress. Resolves to its result. */
  function run() {
    if (done) return Promise.resolve(null);
    inflight ??= (async () => {
      try {
        const result = await attempt();
        if (result?.action === 'rejected') {
          rejections++;
          lastRejected = { ...result, at: Date.now() };
          report(result);
          // A second layer (or a re-rendered banner) gets one more pass.
          if (rejections >= 2) done = true;
        } else if (result?.action === 'no-reject-option') {
          return await noOption(result);
        }
        return result;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  const observer = new MutationObserver(() => {
    if (done || timer) return;
    timer = setTimeout(() => {
      timer = null;
      run();
    }, THROTTLE_MS);
  });
  let stopTimer = null;
  function arm() {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden'],
    });
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => {
      observer.disconnect();
      done = true;
    }, OBSERVE_MS);
  }
  arm();
  run();

  /**
   * "Reject cookies on this page" from the popup. The background calls this
   * in every frame through scripting.executeScript (not a message listener,
   * which would also hear, and answer, messages meant for the decoy agent).
   * `since` is when the user asked: a rejection made after it (including the
   * automatic pass that runs when this engine is injected on request) is the
   * answer; an older one is reported as `earlier`. `waitMs` gives a banner
   * that is still loading time to appear.
   */
  let armedFor = null;
  globalThis.__tmnConsentRun = async ({ since = Date.now(), waitMs = 0 } = {}) => {
    if (armedFor !== since) {
      armedFor = since;
      shadowCache = { at: 0, roots: [] };
      wordedAt = 0;
      done = false;
      rejections = 0;
      reportedNoOption = false;
      reportedHidden = false;
      hideHere = null;
      shownByUser = false;
      walked = false;
      arm();
    }
    const result = await run();
    if (result?.action === 'rejected') return result;
    for (let waited = 0; waited < waitMs && !(lastRejected?.at >= since); waited += 250) await sleep(250);
    if (lastRejected) return { ...lastRejected, earlier: lastRejected.at < since };
    // A banner hidden earlier is no longer visible, so this pass found nothing: say what happened to it.
    return result ?? (lastHidden ? { ...lastHidden, earlier: lastHidden.at < since } : { action: 'none' });
  };

  /**
   * A consent wall inside a frame (from `host`) offered no way to refuse:
   * the background asks the page around it to hide the frame's overlay.
   */
  globalThis.__tmnConsentHideFrame = (host) => {
    if (!TOP || shownByUser || Date.now() - lastInput < USER_OPENED_MS) return false;
    const frames = searchRoots()
      .flatMap((root) => queryAll(root, 'iframe'))
      .filter((f) => {
        try {
          return isVisible(f) && new URL(f.src, location.href).hostname === host;
        } catch {
          return false;
        }
      });
    if (!hideBanners(frames)) return false;
    lastHidden = { cmp: 'frame', action: 'no-reject-option', method: 'frame', hidden: true, at: Date.now() };
    return true;
  };

  /** "Show it" in the popup: bring back what was hidden on this page, and hide nothing more here. */
  globalThis.__tmnConsentShow = () => {
    shownByUser = true;
    const n = hiddenEls.size;
    showHidden();
    lastHidden = null;
    return n;
  };
})();
