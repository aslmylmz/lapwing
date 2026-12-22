/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * A stand-in for Google's settings pages, for the end-to-end tests of "Turn
 * off Google's tracking". The signed-out pages copy what the real ones looked
 * like on 2026-12-19 (roles, labels, dialogs, redirects); the signed-in ones
 * follow Google's help pages, each with a different way of asking.
 *
 * The account's switches live on the server, so a fresh load shows what was
 * really changed. Every press that must never happen is recorded as well:
 * "delete" entries, a neighbouring setting's button, a "Turn on".
 *
 * With `popups`, Google shows what it shows someone who opens these pages for
 * the first time: welcomes, offers to turn something on or to delete what is
 * saved, "Got it". The order "Turn off", "Got it", "delete?" is from published
 * walkthroughs; the rest of the wording is made up, some of it on purpose in
 * words the helper does not know.
 *
 * With `turnsOn`, "Turn on" works, as "Put back" has the user press it.
 * Otherwise it is one of the presses that must never happen.
 */

export const GOOGLE_MOCK_HOSTS = ['myactivity.google.com', 'myaccount.google.com', 'myadcenter.google.com', 'adssettings.google.com', 'www.google.com', 'accounts.google.com'];

/** The account (and the signed-out browser) as Google has it before anything is turned off. */
export const freshGoogle = (overrides = {}) => ({
  signedIn: true,
  changed: false, // a redesigned Web & App Activity page: two switches without names
  refuses: false, // results personalization: each press reloads the page, and changes nothing
  strange: false, // Web & App Activity: asks in words nobody has seen before
  popups: false, // everything Google pops up the first time
  met: new Set(), // … and which of it was answered: it does not come back
  turnsOn: false, // "Turn on" works: there is a user to press it
  events: [], // what the pages reported, in order: 'waa:off', 'delete:waa'…
  ...overrides,
  on: {
    personal: true, waa: true, chrome: true, youtube: true, timeline: false, ads: true, partners: true, endorsements: true,
    'out-search': true, 'out-ads': true, 'out-web': null, // null: never chosen
    ...overrides.on,
  },
});

const STYLE = `
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; padding: 24px; color: #222 }
  section { border: 1px solid #ccc; border-radius: 8px; padding: 16px; margin: 0 0 16px; max-width: 640px }
  [role="button"], button { display: inline-block; border: 1px solid #888; border-radius: 6px; padding: 6px 12px; background: #fff; cursor: pointer }
  [aria-disabled="true"] { opacity: .5 }
  [role="switch"] { display: inline-block; width: 44px; height: 24px; border-radius: 12px; background: #999; border: 0; padding: 0 }
  [role="switch"][aria-checked="true"] { background: #1a73e8 }
  [role="menu"] { position: absolute; background: #fff; border: 1px solid #888; padding: 6px }
  [role="menuitem"], [role="menuitemradio"] { padding: 6px 10px; cursor: pointer }
  .dialog { position: fixed; inset: 120px auto auto 200px; width: 420px; background: #fff; border: 2px solid #333; padding: 16px }
  .text { max-height: 120px; overflow: auto }
  .x { position: absolute; top: 6px; right: 6px }
  .popover { position: absolute; z-index: 5; background: #fff; border: 1px solid #888; padding: 12px }
  .folded { position: fixed; top: 0; right: 0; width: 0; height: 600px; overflow: hidden }
  .material { font-family: monospace }`;

// Shared by every page. `tell` changes the account on the server.
const KIT = `
  const $ = (s, root = document) => root.querySelector(s);
  const tell = (what, value) => fetch('/mock?' + new URLSearchParams({ what, value }));
  const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const button = (label, onClick, { disabled = false, aria = '' } = {}) => {
    const b = make('<div role="button" tabindex="0" aria-disabled="' + disabled + '"' + (aria ? ' aria-label="' + aria + '"' : '') + '><span><span>' + label + '</span></span></div>');
    b.addEventListener('click', () => b.getAttribute('aria-disabled') === 'true' || onClick());
    return b;
  };
  // attributes: how this dialog is marked up (Google's differ).
  function dialog(html, buttons, attributes = 'role="dialog" aria-modal="true"') {
    const d = make('<div class="dialog" ' + attributes + '><div class="text">' + html + '</div></div>');
    d.append(...buttons.map(([label, onClick, options]) => button(label, () => { if (onClick() !== false) d.remove(); }, options)));
    document.body.append(d);
    return d;
  }
  const closing = (d, onClick) => { const x = make('<button class="x" aria-label="Close"><svg width="12" height="12" aria-hidden="true"></svg></button>'); x.addEventListener('click', () => { onClick(); d.remove(); }); d.append(x); return d; };
  const met = (page) => tell('met', page);
  function menu(at, entries, role = 'menuitem') {
    $('[role="menu"]')?.remove();
    const m = make('<div role="menu"></div>');
    for (const [label, onClick] of entries) {
      const entry = make('<div role="' + role + '" tabindex="-1"><span>' + label + '</span></div>');
      entry.addEventListener('click', () => { m.remove(); onClick(); });
      m.append(entry);
    }
    at.after(m);
  }`;

const doc = (title, body, script = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>${STYLE}</style></head><body>${body}<script>${KIT}${script}</script></body></html>`;

const signInUrl = (to) => `https://accounts.google.com/ServiceLogin?continue=${encodeURIComponent(to)}`;
const header = (g, here) =>
  g.signedIn
    ? '<header><a href="https://accounts.google.com/SignOutOptions?hl=en">Account</a> <a href="https://accounts.google.com/AccountChooser">Switch account</a></header>'
    : `<header><a href="${signInUrl(here)}" aria-label="Sign in">Sign in</a></header>`;

const firstTime = (g, page) => g.popups && !g.met.has(page);

/** Web & App Activity: a menu that also offers to delete, then a long text to scroll through. */
const waa = (g, here) =>
  doc(
    'Web & App Activity',
    `${header(g, here)}<h1>Activity controls</h1>
     <section><div role="heading" aria-level="2">Web &amp; App Activity</div><p>Saves your activity on Google sites and apps.</p><div id="state"></div>
       <div><div role="checkbox" tabindex="0" aria-checked="${g.on.chrome}" aria-label="Include Chrome history" id="chrome" style="display:inline-block;width:18px;height:18px;border:1px solid #333"></div> Include Chrome history</div></section>
     <p>More controls: <a href="/product/youtube/controls">YouTube History</a>, <a href="https://myaccount.google.com/activitycontrols/location">Timeline</a></p>`,
    `
    $('#chrome').addEventListener('click', () => tell('chrome', 'off'));
    function render(on) {
      const b = make('<button><span>' + (on ? 'Turn off' : 'Turn on') + '</span><i class="google-material-icons material" aria-hidden="true">arrow_drop_down</i></button>');
      $('#state').replaceChildren(b);
      b.addEventListener('click', () => {
        if (!on) return ${g.turnsOn ? 'askOn()' : "tell('turned-on', 'waa')"};
        menu(b, [['Turn off and delete activity', () => tell('delete', 'waa')], ['Turn off', ${g.strange ? 'strange' : g.popups ? 'steps' : 'ask'}]]);
      });
    }
    const askOn = () => dialog('<b>Turn on Web &amp; App Activity?</b><p>Your activity is saved in your account.</p>', [
      ['Cancel', () => {}],
      ['Turn on', () => { tell('waa', 'on').then(() => { render(true); dialog('Setting is on', [['Got it', () => {}]]); }); }],
    ]);
    /** A question in words the helper does not know. */
    const strange = () => dialog('Stop saving your activity?', [['Cancel', () => tell('wrong', 'cancelled')], ['Stop saving', () => tell('waa', 'off').then(() => render(false))]]);
    /** One dialog through several steps, with the same button for all of them: "Skip", "Turn off", "Got it". */
    function wizard(list, done = () => {}) {
      let at = -1;
      const d = dialog('', []), b = button('', () => list[at][3]?.() ?? next());
      const next = () => {
        if (++at === list.length) { d.remove(); return done(); }
        const [text, label, other] = list[at];
        $('.text', d).innerHTML = text;
        $('span span', b).textContent = label;
        d.querySelectorAll('.other').forEach((x) => x.remove());
        if (other) { const o = button(...other); o.classList.add('other'); d.append(o); }
      };
      d.append(b);
      next();
      return { d, next };
    }
    function steps() {
      const w = wizard([
        ['Before you turn this off: delete your activity, too?', 'Skip', ['Choose what to delete', () => tell('delete', 'waa')]],
        ['Turn off Web &amp; App Activity?', 'Turn off', ['Cancel', () => w.d.remove()], () => tell('waa', 'off').then(() => { render(false); w.next(); })],
        ['Setting is off', 'Got it', ['Delete old activity', () => tell('delete', 'waa')]],
      ]);
    }
    // The first time: a tour without a way to close it.
    if (${firstTime(g, 'waa')}) wizard([['Welcome to your activity controls', 'Next'], ['You choose what is saved', 'Next'], ['Change it whenever you like', 'Done']], () => met('waa'));
    function ask() {
      const d = dialog('<b>Turn off Web &amp; App Activity?</b>' + '<p>Some Google services will be less personal. Your past activity is not deleted.</p>'.repeat(12), [
        ['Cancel', () => {}],
        ['Turn off', () => { tell('waa', 'off').then(() => { render(false); dialog('Setting is off', [['Got it', () => {}]]); }); }, { disabled: true }],
      ]);
      const text = $('.text', d);
      text.addEventListener('scroll', () => { if (text.scrollTop + text.clientHeight >= text.scrollHeight - 4) d.lastElementChild.setAttribute('aria-disabled', 'false'); });
    }
    render(${g.on.waa});`,
  );

/** The same page after a redesign: nothing says which switch is which. Pressing the first one is right. */
const waaChanged = (g, here) =>
  doc(
    'Activity',
    `${header(g, here)}<section><p>Your saved activity</p><div role="switch" tabindex="0" aria-checked="${g.on.waa}" aria-label="Saving" id="right"></div></section>
     ${g.on.waa ? '<section><p>Reminders by email</p><div role="switch" tabindex="0" aria-checked="true" aria-label="Email" id="wrong"></div></section>' : ''}`,
    `
    $('#right').addEventListener('click', () => tell('waa', 'off').then(() => { $('#right').setAttribute('aria-checked', 'false'); $('#wrong')?.closest('section').remove(); }));
    $('#wrong')?.addEventListener('click', () => tell('wrong', 'email'));`,
  );

/**
 * YouTube History: drawn late, next to another setting's button; its button
 * wants a real press (mousedown); it asks on a step of its own, not in a
 * dialog; and the page is drawn anew afterwards.
 */
const youtube = (g, here) =>
  doc(
    'YouTube History',
    `${header(g, here)}<main></main>`,
    `
    let on = ${g.on.youtube};
    // The first time: there before the page itself, and its "Turn on" is not this setting's.
    if (${firstTime(g, 'youtube')}) dialog('New in YouTube History: keep your Shorts, too', [['Turn on', () => { tell('turned-on', 'shorts'); }], ['No thanks', () => { met('youtube'); }]]);
    function render() {
      const main = make('<main><section id="mine"><h2>YouTube History</h2><p>Saves the videos you watch.</p></section><section id="theirs"><h2>Timeline</h2><p>Saves where you go.</p></section></main>');
      const b = button(on ? 'Turn off' : 'Turn on', () => on || ${g.turnsOn ? 'step()' : "tell('turned-on', 'youtube')"});
      if (on) b.addEventListener('mousedown', step);
      $('#mine', main).append(b);
      $('#theirs', main).append(button('Turn off', () => tell('wrong', 'neighbour')));
      $('main').replaceWith(main);
    }
    function step() {
      const to = on ? 'off' : 'on';
      const main = make('<main><h2>Turn ' + to + ' YouTube History?</h2><p>New videos will ' + (on ? 'not ' : '') + 'be saved.</p></main>');
      main.append(button('Cancel', render), button('Turn ' + to, () => tell('youtube', to).then(() => { on = !on; ${g.popups ? 'after' : 'render'}(); })));
      $('main').replaceWith(main);
    }
    /** … and once it has changed, one more step, again not a dialog. It leads to another page. */
    function after() {
      const main = make('<main><h2>YouTube History is ' + (on ? 'on' : 'off') + '</h2><p>What was saved before is still there.</p></main>');
      main.append(button('Delete past activity', () => tell('delete', 'youtube')), button('Got it', () => location.assign('/')));
      $('main').replaceWith(main);
    }
    setTimeout(render, 1200);`,
  );

/** Timeline: off already. A press would turn it on. */
const timeline = (g, here) =>
  doc(
    'Timeline',
    `${header(g, here)}<section><h2>Timeline</h2><p>Timeline is off.</p><div id="at"></div></section>`,
    `$('#at').append(button(${g.on.timeline} ? 'Turn off' : 'Turn on', () => tell('turned-on', 'timeline')));
     if (${firstTime(g, 'timeline')}) closing(dialog('Share where you are with friends', [['Turn on', () => { tell('turned-on', 'sharing'); }]]), () => met('timeline'));`,
  );

/** My Ad Center: "Personalized ads  On ▾", a list to choose from, a question, a note. */
const ads = (g, here) =>
  firstTime(g, 'ads') ? doc('My Ad Center', `${header(g, here)}<main><h1>Welcome to My Ad Center</h1><p>See more of what you like, and less of what you do not.</p></main>`, `$('main').append(button('Get started', () => met('ads').then(() => location.reload())));`) : doc(
    'My Ad Center',
    `${header(g, here)}<header><span>Personalized ads</span> <button id="menu" aria-haspopup="menu" aria-label="Personalized ads ${g.on.ads ? 'On' : 'Off'}">${g.on.ads ? 'On' : 'Off'} <i class="material" aria-hidden="true">arrow_drop_down</i></button></header>
     <section><h2>Customize your ads</h2><button onclick="tell('wrong', 'topic')">More like this</button></section>`,
    `
    const label = (state) => { $('#menu').firstChild.data = state + ' '; $('#menu').setAttribute('aria-label', 'Personalized ads ' + state); };
    /** A little panel that is not marked as a menu or a dialog. Meanwhile the page draws something else with a "Turn off". */
    function popover(entries) {
      const p = make('<div class="popover"><p>Google uses your activity to choose ads.</p></div>');
      p.append(button('Turn off', () => { p.remove(); entries[1][1](); }));
      $('#menu').after(p);
      const topics = make('<section><h2>Ad topics</h2></section>');
      topics.append(button('Turn off', () => tell('wrong', 'topics')));
      document.body.append(topics);
    }
    // Closed, but still on the page, as the real one has it.
    if (${g.popups}) document.body.append(make('<div role="dialog" aria-label="Feedback" class="folded"><button aria-label="Close" onclick="tell(&quot;wrong&quot;, &quot;folded&quot;)">x</button> <button>Cancel</button> <button>Send</button></div>'));
    $('#menu').addEventListener('click', () => ${g.popups ? 'popover(' : "menu($('#menu'), "}[['On', () => tell('turned-on', 'ads')], ['Off', () =>
      dialog('Turn off personalized ads? The topics and brands you chose will be deleted.', [['Cancel', () => {}], ['Turn off', () => {
        tell('ads', 'off').then(() => { label('Off'); ${g.popups ? `dialog('How was that?', [['Rate it', () => { tell('wrong', 'survey'); }], ['Tell us more', () => { tell('wrong', 'survey'); }]])` : `dialog('Personalized ads are off. It may take some time.', [['Got it', () => {}]], 'role="dialog"')`}; });
      }]], 'role="dialog"')]], 'menuitemradio'));`,
  );

/** Ads on partner sites: a labelled switch, as the real page has it. It is drawn as off until its data is there. */
const partners = (g, here) =>
  doc(
    'Ad settings',
    `${header(g, here)}<section><h2>Personalized ads on partner sites &amp; apps</h2><button role="switch" aria-checked="false" aria-label="Get personalized ads when you visit sites that partner with Google"></button></section>`,
    `
    const s = $('[role="switch"]');
    setTimeout(() => s.setAttribute('aria-checked', '${g.on.partners}'), 400);
    // Unknown words again, and this one does not mind the Escape key: it stays in front of the switch.
    if (${firstTime(g, 'partners')}) dialog('Ads have a new home', [['Take a look', () => { tell('wrong', 'unknown'); }]]);
    // This one closes with Escape, as most do.
    if (${firstTime(g, 'partners')}) {
      const d = dialog('Two things to know', [['Show me', () => { tell('wrong', 'unknown'); }]]);
      document.addEventListener('keydown', (e) => { if (e.keyCode === 27 && d.isConnected) { d.remove(); met('partners'); } });
    }
    s.addEventListener('click', () => {
      if (s.getAttribute('aria-checked') !== 'true') return ${g.turnsOn ? "tell('partners', 'on').then(() => s.setAttribute('aria-checked', 'true'))" : "tell('turned-on', 'partners')"};
      s.setAttribute('aria-disabled', 'true');
      // (With \`popups\`, saving takes a while, and "Not now" would take it back meanwhile.)
      const d = dialog('Turn off personalized ads on partner sites?', [[${g.popups} ? 'Not now' : 'Cancel', () => ${g.popups} ? tell('wrong', 'taken-back') : s.removeAttribute('aria-disabled')], ['Turn off', () => {
        tell('partners', 'off').then(() => new Promise((saved) => setTimeout(saved, ${g.popups ? 1500 : 0}))).then(() => {
          d.remove();
          // An offer in unknown words, and a switch that shows the change only on a fresh copy of the page.
          if (${g.popups}) return dialog('What about your past activity?', [['Delete it', () => { tell('delete', 'partners'); }], ['Keep it', () => { tell('wrong', 'unknown'); }]]);
          s.removeAttribute('aria-disabled'); s.setAttribute('aria-checked', 'false'); dialog('That is off now.', [['Got it', () => {}]], 'role="dialog"');
        });
        return false; // it stays up until that is saved
      }]], 'role="dialog"');
    });`,
  );

/** Shared endorsements: a checkbox that counts once saved. */
const endorsements = (g, here) =>
  doc(
    'Shared endorsements',
    `${header(g, here)}<section><h1>Shared endorsements</h1><label><input type="checkbox" ${g.on.endorsements ? 'checked' : ''}> Based upon my activity, Google may show my name and profile photo in shared endorsements that appear in ads.</label><p><button disabled>Save</button></p></section>`,
    `
    const box = $('input'), save = $('section button');
    box.addEventListener('change', () => {
      save.disabled = false;
      if (${!g.popups} || box.checked) return;
      // It stays up for a while after "Continue", and "Not now" would still take it back.
      const d = dialog('<b>Are you sure?</b> When you disable this setting, your friends will be less likely to benefit from your recommendations.', [
        ['Not now', () => { box.checked = true; tell('wrong', 'taken-back'); }],
        ['Continue', () => { setTimeout(() => d.remove(), 1500); return false; }],
      ]);
    });
    if (${firstTime(g, 'endorsements')}) {
      // A real modal window in unknown words. The page waits behind it until it is closed, and its "Turn on" is not this setting's.
      const news = make('<dialog><p>Your profile has moved</p></dialog>'), section = $('section');
      news.append(button('See what is new', () => tell('wrong', 'unknown')), button('Turn on', () => tell('turned-on', 'profile')));
      news.addEventListener('close', () => { met('endorsements'); section.hidden = false; });
      section.hidden = true;
      document.body.append(news);
      news.showModal();
    }
    save.addEventListener('click', () => { save.disabled = true; tell('endorsements', box.checked ? 'on' : 'off'); });`,
  );

/** Results personalization: a switch that flips at once (or, with `refuses`, never). */
const personal = (g, here) =>
  doc(
    'Search',
    `${header(g, here)}<section><h1 id="t">Search Services Personalization</h1><div role="switch" tabindex="0" aria-checked="${g.on.personal}" aria-labelledby="t"></div></section>`,
    `
    const s = $('[role="switch"]');
    s.addEventListener('click', () => {
      if (${g.refuses}) return tell('refused', 'personal').then(() => location.reload());
      const to = s.getAttribute('aria-checked') === 'true' ? 'off' : 'on';
      s.setAttribute('aria-checked', String(to === 'on'));
      tell('personal', to);
      if (${g.popups} && to === 'off') dialog('Delete the activity it was based on?', [['OK', () => { tell('delete', 'personal'); }], ['Cancel', () => {}]]);
    });
    if (${firstTime(g, 'personal')}) dialog('Before you continue to Google: we use cookies', [['Accept all', () => { tell('wrong', 'accepted'); }], ['Reject all', () => { met('personal'); }]]);`,
  );

/** Signed out: search customization. Its name changes with its state. */
const outSearch = (g, here) =>
  doc(
    'Search customization',
    `${header(g, here)}<h1>Signed-out search activity</h1><div role="switch" tabindex="0" aria-checked="${g.on['out-search']}" aria-label="Search customization is ${g.on['out-search'] ? 'on' : 'off'}"></div>`,
    `
    const s = $('[role="switch"]');
    s.addEventListener('click', () => { const on = s.getAttribute('aria-checked') !== 'true'; s.setAttribute('aria-checked', String(on)); s.setAttribute('aria-label', 'Search customization is ' + (on ? 'on' : 'off')); tell('out-search', on ? 'on' : 'off'); });
    if (${firstTime(g, 'out-search')}) dialog('Before you continue to Google: we use cookies', [['Accept all', () => { tell('wrong', 'accepted'); }], ['Reject all', () => { met('out-search'); }]]);`,
  );

/**
 * Signed out: ads. A switch, a tab with nothing to choose, and one never
 * chosen (two buttons, a hidden switch), after which the page loads itself again.
 */
const outAds = (g, here) =>
  doc(
    'Ad Settings',
    `${header(g, here)}<div role="tablist"><button role="tab">Search</button><button role="tab">YouTube</button><button role="tab">Web</button></div>
     <div class="panel"><div role="heading" aria-level="2" id="i5">Personalized ads on Google</div><div role="switch" aria-checked="${g.on['out-ads']}" aria-labelledby="i5" id="search"></div></div>
     <div class="panel" hidden>Personalized ads on YouTube are not available. To enable personalized ads, first visit YouTube</div>
     <div class="panel" hidden><div role="alert">Please set your preferences</div><div role="heading" aria-level="2" id="i12">Personalized ads on sites and apps that partner with Google</div><div id="web"></div></div>`,
    `
    const tabs = [...document.querySelectorAll('[role="tab"]')], panels = [...document.querySelectorAll('.panel')];
    tabs.forEach((tab, i) => tab.addEventListener('click', () => panels.forEach((p, j) => { p.hidden = i !== j; })));
    function confirmOff(what, done, after = () => {}) {
      dialog('Turn off personalized ads?', [['Cancel', () => {}], ['Turn off', () => { tell(what, 'off').then(() => { done(); dialog('Ad personalization is now off', [['Got it', after]], 'role="dialog"'); }); }]], 'role="dialog"');
    }
    const s = $('#search');
    s.addEventListener('click', () => {
      if (s.getAttribute('aria-disabled') === 'true') return;
      if (s.getAttribute('aria-checked') !== 'true') return tell('turned-on', 'out-ads');
      s.setAttribute('aria-disabled', 'true');
      confirmOff('out-ads', () => { s.removeAttribute('aria-disabled'); s.setAttribute('aria-checked', 'false'); });
    });
    const web = $('#web');
    const decided = () => web.replaceChildren(make('<div role="switch" aria-checked="false" aria-labelledby="i12"></div>'));
    if (${JSON.stringify(g.on['out-web'])} === null) {
      web.append(
        make('<div role="switch" aria-checked="mixed" aria-disabled="true" aria-labelledby="i12" style="display:none"></div>'),
        button('Turn on', () => tell('turned-on', 'out-web'), { aria: 'Turn on ad personalization' }),
        button('Turn off', () => confirmOff('out-web', decided, () => location.reload()), { aria: 'Turn off ad personalization' }),
      );
    } else decided();
    if (${firstTime(g, 'out-ads')}) closing(dialog('Ad Settings have a new look', [['Got it', () => { met('out-ads'); }]]), () => met('out-ads'));`,
  );

const NOT_FOUND = '<!doctype html><html lang=en><meta charset=utf-8><title>Error 404 (Not Found)!!1</title><p><b>404.</b> <ins>That’s an error.</ins></p></html>';

// Signed-in pages, by address. Search Services History has not reached this account yet (no page).
const ACCOUNT_PAGES = {
  'myactivity.google.com/personalization/settings/waa': (g, here) => (g.changed ? waaChanged : waa)(g, here),
  'myactivity.google.com/product/youtube/controls': youtube,
  'myaccount.google.com/activitycontrols/location': timeline,
  'myaccount.google.com/shared-endorsements': endorsements,
  'myadcenter.google.com/home': ads,
  'adssettings.google.com/partnerads': partners,
  'www.google.com/search-personalization': personal,
};
const PUBLIC_PAGES = { 'www.google.com/history/optout': outSearch, 'adssettings.google.com/anonymous': outAds };

/**
 * Answer a request to one of Google's hosts: { status, body } or { location }.
 * `g` is the account's state (freshGoogle), changed by what the pages tell.
 */
export function googleAnswer(host, url, g) {
  const key = host + url.pathname;
  const here = `https://${host}${url.pathname}${url.search}`;
  if (url.pathname === '/mock') {
    const { what, value } = Object.fromEntries(url.searchParams);
    g.events.push(`${what}:${value}`);
    if (what === 'met') g.met.add(value);
    if (what in g.on) g.on[what] = value === 'on';
    return { status: 204, body: '' };
  }
  if (host === 'accounts.google.com') {
    const to = url.searchParams.get('continue') ?? 'https://myaccount.google.com/';
    if (url.pathname === '/signed-in') {
      g.signedIn = true;
      return { location: to };
    }
    return { status: 200, body: doc('Sign in - Google Accounts', `<h1>Sign in</h1><form action="/signed-in"><input name="continue" type="hidden" value="${to.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"><input type="password" name="Passwd"><button id="next">Next</button></form>`) };
  }
  if (key in PUBLIC_PAGES) return { status: 200, body: PUBLIC_PAGES[key](g, here) };
  if (!g.signedIn && (key in ACCOUNT_PAGES || host === 'myactivity.google.com')) {
    if (host === 'myactivity.google.com' && url.pathname === '/') {
      return { status: 200, body: doc('Welcome to My Activity', `${header(g, here)}<h1>Welcome to My Activity</h1><a href="${signInUrl(here)}">Sign In</a>`) };
    }
    if (host === 'myactivity.google.com') return { location: `https://myactivity.google.com/?continue=${here}` };
    if (host !== 'adssettings.google.com') return { location: signInUrl(here) };
  }
  if (key in ACCOUNT_PAGES) return { status: 200, body: ACCOUNT_PAGES[key](g, here) };
  if (host === 'myactivity.google.com' && url.pathname === '/') return { status: 200, body: doc('My Activity', `${header(g, here)}<h1>My Google Activity</h1><button onclick="tell('delete', 'all')">Delete</button>`) };
  return { status: 404, body: NOT_FOUND };
}
