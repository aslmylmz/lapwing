// GPL-2.0-only. EXAMPLES is substituted by build-demo.mjs, with data only.
import { birdAt, timeline, mix, yours, playbackRate } from './timeline.js';

const { sessions, intensities, controls } = EXAMPLES;
const $ = selector => document.querySelector(selector);
const icon = id => `<svg aria-hidden="true"><use href="#${id}"/></svg>`;
const text = (selector, value) => {
  const el = $(selector);
  if (el.textContent !== value) el.textContent = value;
};
const setAction = (name, label) => {
  $('#action use').setAttribute('href', '#' + name);
  text('#action span', label);
};
const tags = (first, second, symbol = 'feather') => {
  text('.original span', first);
  text('.added span', second);
  $('.added use').setAttribute('href', '#' + symbol);
  $('.scene').toggleAttribute('data-quiet', !second);
};

const motion = matchMedia('(prefers-reduced-motion: reduce)');
let meadow;
let view = 'decoys';
let session = sessions[0];
let plan = timeline(session.steps);
let mode = 'preview';
let position = plan.duration;
let visible = false, last = 0, timer;
let recorded = null;
const bookmarks = new Map();
const select = $('#select');
const include = $('#include');
const seek = $('#seek');
const eventAt = () => plan.events.findLast(e => e.time <= position);
const log = [];
let clearedLog = [];
function record(label) {
  const { count, clicks } = eventAt();
  const topics = session.steps.slice(0, count).map(step => session.id + '/' + step.topicId);
  const entry = { name: session.name, count, clicks, topics, label };
  log.unshift(entry);
  if (log.length > 12) log.pop();
  clearedLog = [];
  return entry;
}
record('Example');

const shortNames = {
  espresso: 'Home espresso', botanist: 'Botany', astronomer: 'Astronomy', 'watch-collector': 'Vintage watches',
  'trail-runner': 'Trail running', sourdough: 'Sourdough', 'slow-traveler': 'Slow travel', 'cre-analyst': 'Real estate',
};
const articles = {
  espresso: 'Dial in a shot by changing one thing at a time. Keep the dose and yield steady while adjusting the grind. Taste again before the next change.',
  botanist: 'Compare the outline of the fronds, the shape of each leaflet and the habitat. Record the location and date alongside a photograph.',
  astronomer: 'Find a bright landmark with a low-power eyepiece first. Center your target and then increase the magnification in small steps.',
  'watch-collector': 'Measure the gap between the lugs in millimeters before ordering a strap. Check the dimensions of the spring bars as well.',
  'trail-runner': 'When testing a new pair, try the socks you plan to wear and check the fit on a slope. Leave room for the toes on descents.',
  sourdough: 'Watch the dough as well as the clock. Mark its level in a straight-sided container and look for bubbles along the edges.',
  'slow-traveler': 'Plan a morning in the market before a cooking class. Leave time to walk the neighborhood and sample a few fillings.',
  'cre-analyst': 'Start by laying out the lease schedule. Compare the assumptions for vacancy, rent growth and expenses across scenarios.',
};
const pages = {
  decoys: ['Hide your searches', 'in plain sight.', $('#intro').textContent, 'Decoy persona',
    sessions.map(({ id }) => [id, shortNames[id]])],
  guard: ['Keep trackers', 'off your trail.', 'Try Guard on an example site. See what gets blocked, which cookie choices are possible and what the site still receives.', 'Cookie banner type',
    [['reject', 'Reject available'], ['manage', 'Manage options'], ['wall', 'Accept only']]],
  controls: ['Choose what', 'gets saved.', 'Preview changes to Google or browser settings. This demo uses fictional switches and never opens your account.', 'Example settings',
    [['account', 'Google Account'], ['signedOut', 'Signed out'], ['browser', 'Browser']]],
  activity: ['See what', 'happened.', 'Review example sessions, clicks and topic diversity on this device. Play a session or take over its tab to add an entry.', '', []],
};
for (const { label, maxPerHour, maxPerDay } of intensities) {
  $('#limits').insertAdjacentHTML('beforeend', `<tr><td>${label}</td><td>${maxPerHour}</td><td>${maxPerDay}</td></tr>`);
}

function navigate(next) {
  pause();
  const [title, italic, description, name, options] = pages[next];
  view = next;
  for (const page of Object.keys(pages)) {
    $('#' + page).hidden = page !== view;
    $(`[data-view="${page}"]`).setAttribute('aria-pressed', String(page === view));
  }
  $('#headline').innerHTML = title + '<br><em>' + italic + '</em>';
  text('#intro', description);
  select.disabled = false;
  $('#choice').hidden = !options.length;
  select.setAttribute('aria-label', name);
  select.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
  if (view === 'decoys') select.value = session.id;
  if (view === 'guard') select.value = banner;
  if (view === 'controls') select.value = scope;
  $('#choice use').setAttribute('href', view === 'decoys' ? '#user' : view === 'guard' ? '#shield' : '#sliders');
  refresh();
}
function refresh() {
  if (view === 'decoys') renderDecoys();
  if (view === 'guard') renderGuard();
  if (view === 'controls') renderControls();
  if (view === 'activity') renderActivity();
  if (view !== 'decoys') renderBird();
}
document.querySelectorAll('nav button').forEach(button => button.addEventListener('click', () => {
  if (view !== button.dataset.view) navigate(button.dataset.view);
}));
select.addEventListener('change', () => {
  if (select.disabled) return;
  if (view === 'decoys') {
    const next = sessions.find(s => s.id === select.value);
    if (!next || next === session) return;
    pause();
    bookmarks.set(session.id, { mode, position, recorded });
    session = next;
    plan = timeline(session.steps);
    const saved = bookmarks.get(session.id);
    mode = saved?.mode ?? 'preview';
    position = saved?.position ?? plan.duration;
    recorded = saved?.recorded ?? null;
  }
  if (view === 'guard') banner = select.value;
  if (view === 'controls') scope = select.value;
  refresh();
});
$('#action').addEventListener('click', () => {
  if (view === 'decoys') {
    if (!include.checked) {
      include.checked = true;
      return refresh();
    }
    return mode === 'running' ? pause() : play();
  }
  if (view === 'activity') return navigate('decoys');
  if (view === 'guard') enabled = !enabled;
  if (view === 'controls') applyChanges();
  refresh();
});

// A single short timer updates the active rehearsal only. A background tab or offscreen
// frame consumes neither virtual time nor CPU. Long rendering stalls don't skip whole steps.
function schedule() {
  clearTimeout(timer);
  last = performance.now();
  if (mode === 'running' && inView.size && !document.hidden) {
    timer = setTimeout(tick, visible && meadow && birdFrame.stride > 0 ? 34 : 65);
  }
}
function tick() {
  if (mode !== 'running' || document.hidden || !inView.size) return;
  position = Math.min(plan.duration, position + Math.min(160, performance.now() - last) * playbackRate);
  if (position === plan.duration) {
    mode = 'done';
    recorded ??= record('Completed');
  }
  renderDecoys();
  schedule();
}
function play() {
  if (mode !== 'paused' || position === plan.duration) {
    position = 0;
    recorded = null;
  }
  mode = 'running';
  refresh();
  schedule();
}
function pause() {
  if (mode !== 'running') return;
  mode = 'paused';
  schedule();
  renderDecoys();
}
include.addEventListener('change', () => {
  pause();
  refresh();
});
seek.addEventListener('input', () => {
  if (seek.hidden || !include.checked || view !== 'decoys') return;
  // Capture the user's value before any repaint can put the old one back.
  position = seek.valueAsNumber * plan.duration / 1000;
  mode = 'paused';
  schedule();
  renderDecoys();
});
$('#take').addEventListener('click', () => {
  if ($('#take').hidden || !include.checked || view !== 'decoys') return;
  if (mode === 'taken') {
    // A takeover changes this rehearsal alone. Undo the matching entry,
    // even if the visitor has explored a different persona since then.
    for (const entries of [log, clearedLog]) {
      const index = entries.indexOf(recorded);
      if (index >= 0) entries.splice(index, 1);
    }
    recorded = null;
    mode = 'paused';
  } else {
    pause();
    mode = 'taken';
    recorded = record('Tab taken over');
  }
  renderDecoys();
});

function renderTab(event) {
  const reading = event.phase === 'read';
  const typing = event.phase === 'type';
  $('#tab').hidden = ['done', 'cleanup'].includes(event.phase) || mode === 'taken';
  $('#article').hidden = !reading;
  $('#results').hidden = reading;
  text('#query span', typing ? (motion.matches ? 'Typing…' : event.value + '│') : event.value);
  const title = shortNames[session.id] + ' · Field guide';
  if (reading) {
    text('#article strong', title);
    text('#article p', articles[session.id]);
    $('#article div').style.transform = motion.matches ? '' : `translateY(-${event.scroll * 108 / 1600}px)`;
  } else {
    $('#results s').hidden = typing;
    text('#results strong', typing ? session.name + ' · Muted tab' : title);
  }
}

let birdFrame;
function renderBird() {
  const decoys = view === 'decoys';
  const active = decoys && include.checked && mode !== 'taken';
  const count = decoys ? (include.checked ? eventAt().count : 0) : plan.searches.length;
  const frame = birdAt(plan, position, count, active);
  // A static illustration is also the fallback on devices without WebGL.
  if (!meadow) {
    frame.x = .70;
    frame.stride = 0;
  }
  scene.toggleAttribute('data-guard', !decoys);
  if (!decoys) text('#stepCount', '');
  if (birdFrame?.x === frame.x && birdFrame.active === frame.active && birdFrame.stride === frame.stride) return;
  birdFrame = frame;
  scene.style.setProperty('--bird-x', (frame.x * 100).toFixed(3) + '%');
  if (visible) meadow?.showSession(frame);
}

let previousFeed = '', previousEvent, previousMode;
function renderDecoys() {
  const event = eventAt();
  const playing = mode === 'running';
  const on = include.checked;
  const preview = mode === 'preview';
  const taken = mode === 'taken';
  const completed = event.phase === 'done';
  const count = on ? event.count : 0;
  const key = session.id + count + (event.phase === 'done' || taken) + on;
  renderBird();
  seek.value = String(Math.round(position * 1000 / plan.duration));
  seek.setAttribute('aria-valuetext', `${Math.round(seek.value / 10)}% · ${event.label}`);
  if (playing && previousEvent === event && previousMode === mode) return;
  previousEvent = event;
  previousMode = mode;
  select.disabled = !on;
  const action = !on ? ['feather', 'Show decoys'] : playing ? ['pause', 'Pause'] : mode === 'paused' && position < plan.duration
    ? ['play', 'Resume'] : preview ? ['play', 'Play simulation'] : ['again', 'Replay'];
  setAction(...action);
  $('#player').hidden = preview || !on;
  $('#take').hidden = !taken && (recorded !== null || event.phase === 'cleanup' || event.phase === 'done');
  text('#take', taken ? 'Undo takeover' : 'Take over tab');
  seek.hidden = taken;
  if (!$('#player').hidden) renderTab(event);
  const progress = taken ? 'You took over · tab unmuted, session stopped' :
    (completed ? '' : playing ? playbackRate + '× · ' : 'Paused · ') + event.label;
  text('#stageName', progress);
  text('#stepCount', preview ? 'Sample decoy' : `${count} of ${plan.searches.length} decoys`);
  let bubble = event.value;
  if (preview) bubble = session.steps[0].text;
  else if (taken) bubble = 'Tab is yours';
  else if (event.phase === 'read') bubble = 'Reading · ' + Math.round(session.steps[event.count - 1].read / 1000) + ' s';
  else if (event.phase === 'type') bubble = motion.matches ? 'Typing…' : bubble + '│';
  else if (event.phase === 'cleanup') bubble = 'Clearing visits…';
  tags(yours.at(-1).text, on ? bubble : '');
  if (previousFeed === key) return;
  previousFeed = key;
  const rows = [...yours, ...plan.searches.slice(0, count)].reverse();
  const feed = rows.map(({ time, decoy, text: query }, i) => {
    const li = document.createElement('li');
    const stamp = new Date(Date.UTC(2026, 8, 12, 10, 45) + time).toISOString().slice(11, 16);
    li.className = (decoy ? 'decoy' : '') + (playing && !i ? ' new' : '');
    li.innerHTML = `<time>${stamp}</time>${icon(decoy ? 'feather' : 'search')}<span></span><span class="badge">${decoy ? 'Decoy' : 'Yours'}</span>`;
    li.querySelector('span').textContent = query;
    return li;
  });
  $('#feed').replaceChildren(...feed);
  renderMix();
}

$('#scopeMix').addEventListener('change', renderMix);
function renderMix() {
  const scope = $('#scopeMix').value;
  const event = eventAt();
  const submitted = include.checked ? event.count : 0;
  const cleared = event.phase === 'done' || mode === 'taken';
  const count = scope === 'firefox' || (scope === 'history' && cleared) ? 0 : submitted;
  const { total, percent } = mix(count);
  text('#total', String(total));
  text('#yourCount', String(yours.length));
  text('#decoyCount', String(count));
  $('.ring').style.setProperty('--real', percent + '%');
  $('#impact').innerHTML = count
    ? `Your searches make up <strong>${percent}%</strong> of this sample, down from <strong>100%</strong> without decoys.`
    : 'All <strong>3 searches</strong> in this sample point to a trip to Kyoto.';
  let note = 'An engine can still recognize your account, IP address or browser, and may spot decoys.';
  if (scope === 'history') note = cleared
    ? 'After cleanup, the browser keeps your searches. The engine still received the decoys that ran.'
    : 'Decoy visits can appear locally during playback. Lapwing cleans them up when the session ends.';
  if (scope === 'firefox') note = 'With Firefox’s default separate container, decoys use different cookies and stay out of your signed-in cookie profile.';
  if (!include.checked) note = 'Switch on “With decoys” to compare the same three example searches.';
  text('#limit', note);
}

// Guard operates on a fixed set of sample requests. Never inspect host page data.
let enabled = true, banner = 'reject', wiped = false;
const categories = [['Ads', 6], ['Analytics', 4], ['Social', 2], ['Session replay', 2], ['Fingerprinting', 1]];
for (const [name, amount] of categories) {
  $('#categories').insertAdjacentHTML('beforeend', `<li>${name}<label class="switch">${amount}<input type="checkbox" checked aria-label="Block ${name}"><span></span></label></li>`);
}
$('#categories').addEventListener('change', renderGuard);
$('#wipe').addEventListener('click', () => { wiped = !wiped; renderGuard(); });
const row = (label, result) => `<li><span>${label}</span><b>${result}</b></li>`;
function renderGuard() {
  let blocked = 0;
  document.querySelectorAll('#categories input').forEach((box, i) => {
    box.disabled = !enabled;
    if (enabled && box.checked) blocked += categories[i][1];
  });
  setAction('shield', enabled ? 'Disable on site' : 'Enable on site');
  select.disabled = !enabled;
  const total = categories.reduce((sum, [, n]) => sum + n, 0);
  text('#blocked', enabled ? `${blocked} of ${total} tracking requests blocked`
    : 'Guard is off here. Enable it to change categories and banner handling.');
  tags('garden.example', blocked + ' blocked', 'shield');
  const result = { reject: 'Rejected', manage: 'Necessary only', wall: 'Hidden · no answer' };
  $('#siteResults').innerHTML = row('Cookie banner', enabled ? result[banner] : 'Awaiting a choice')
    + row('Global Privacy Control', 'Sec-GPC: 1') + row('Destination', enabled ? '/roses' : '/roses?utm_source=ad')
    + row('Tracking redirect', enabled ? 'Skipped' : 'Followed')
    + row('Listed video host', enabled ? 'Without cookies' : 'With cookies');
  text('#wipe', wiped ? 'Restore sample cookies' : 'Wipe tracking cookies');
  text('#wiped', wiped ? 'Two tracking IDs removed. The sign-in cookie stays.'
    : 'The sample starts with two tracking IDs and a sign-in cookie.');
}

// Every scope has independent sample state, including a setting that was already off.
let scope = 'account';
const initial = key => controls[key].map(s => s.id === 'timeline' ? 'already off' : 'on');
const settings = Object.fromEntries(Object.keys(controls).map(key => [key, initial(key)]));
const guided = new Set();
const optional = new Set();
const beforeReset = new Map();
$('#resetControls').addEventListener('click', () => {
  const saved = beforeReset.get(scope);
  if (saved) {
    settings[scope] = saved.list;
    if (saved.reviewing) guided.add(scope);
    if (saved.extra) optional.add(scope);
    beforeReset.delete(scope);
  } else {
    beforeReset.set(scope, { list: settings[scope], reviewing: guided.has(scope), extra: optional.has(scope) });
    settings[scope] = initial(scope);
    guided.delete(scope);
    optional.delete(scope);
  }
  renderControls();
});
function applyChanges() {
  beforeReset.delete(scope);
  const list = settings[scope];
  if (list.includes('off')) {
    if (scope === 'browser') settings[scope] = initial(scope);
    else if (guided.has(scope)) guided.delete(scope);
    else guided.add(scope);
  } else {
    settings[scope] = list.map((state, i) => state === 'on' && (!controls[scope][i].optional || optional.has(scope)) ? 'off' : state);
  }
}
function renderControls() {
  const list = settings[scope];
  const count = list.filter(s => s === 'off').length;
  if (!count) guided.delete(scope);
  const restoring = guided.has(scope);
  const undo = beforeReset.has(scope);
  $('#resetControls').disabled = !undo && !count && !optional.has(scope);
  text('#resetControls', undo ? 'Undo reset' : 'Reset example');
  setAction(count ? 'again' : 'sliders', restoring ? 'Finish review' : count ? 'Put back' : 'Simulate turn off');
  text('#scope', select.selectedOptions[0].text + ' settings');
  text('#accountStatus', restoring ? 'Choose which settings to turn back on yourself. Finish review to leave the others off.'
    : count ? `Changed and verified ${count} in this example. Existing history stays.`
    : scope === 'account' ? 'Timeline is already off. Lapwing will skip it and verify the other seven.'
    : 'Preview the effect of each setting below. No real settings will change.');
  tags('Sample settings', count ? count + ' changed' : 'Review switches', 'sliders');
  $('#settings').replaceChildren(...controls[scope].map(({ name, what, cost, optional: extra }, i) => {
    const el = document.createElement('article');
    el.innerHTML = `<div><strong>${name}</strong><p class="muted">${list[i] !== 'on' && cost ? cost : what}</p></div><b>${list[i]}</b>`;
    if (restoring && list[i] === 'off') {
      const button = document.createElement('button');
      button.className = 'outline';
      button.textContent = 'Turn on';
      button.setAttribute('aria-label', 'Turn on ' + name);
      button.onclick = () => {
        list[i] = 'on';
        renderControls();
        ($('#settings button') ?? $('#resetControls:not(:disabled)') ?? $('#action')).focus();
      };
      el.lastElementChild.replaceWith(button);
    } else if (!count && extra) {
      el.lastElementChild.outerHTML = '<label class="switch">Include<input type="checkbox"><span></span></label>';
      const box = el.querySelector('input');
      box.setAttribute('aria-label', 'Include ' + name);
      box.checked = optional.has(scope);
      box.onchange = () => {
        beforeReset.delete(scope);
        if (box.checked) optional.add(scope);
        else optional.delete(scope);
        text('#resetControls', 'Reset example');
        $('#resetControls').disabled = !box.checked;
      };
    }
    return el;
  }));
}
$('#clear').onclick = () => {
  if (clearedLog.length) {
    log.push(...clearedLog);
    clearedLog = [];
  } else clearedLog = log.splice(0);
  renderActivity();
};
function renderActivity() {
  setAction('play', 'Try a session');
  tags('Local log', log.length + (log.length === 1 ? ' session' : ' sessions'), 'pulse');
  $('#clear').disabled = !log.length && !clearedLog.length;
  text('#clear', clearedLog.length ? 'Undo clear' : 'Clear log');
  text('#logStatus', clearedLog.length ? 'Sample log cleared. Undo before recording another session.' : '');
  $('#log').innerHTML = log.map(s => row(s.name, s.label + ' · ' + s.count + ' queries')).join('') || '<li>No sample sessions yet.</li>';
  const sum = field => log.reduce((n, s) => n + s[field], 0);
  $('#metrics').innerHTML = row('Decoy searches', sum('count')) + row('Organic clicks', sum('clicks'))
    + row('Personas', new Set(log.map(s => s.name)).size) + row('Distinct topics', new Set(log.flatMap(s => s.topics)).size);
}

// Keep the simulation usable without WebGL, on data saver and with reduced motion.
const scene = $('.scene');
const canvas = $('canvas');
let loading = false;
function unload() {
  meadow?.dispose();
  meadow = null;
  canvas.width = canvas.height = 1;
  $('.fallback').hidden = false;
  renderBird();
}
async function loadBird() {
  if (!visible || document.hidden || loading || meadow || motion.matches || navigator.connection?.saveData) return;
  loading = true;
  try {
    const { mountMeadow } = await import('../lapwing-meadow.js');
    if (!visible || document.hidden || motion.matches) return;
    const mounted = mountMeadow(canvas, {
      landscape: true, sessionFrame: birdFrame,
      layout: aspect => ({ nest: .185, bird: .67, ground: .83, size: Math.min(.52, aspect * .28) }),
    });
    if (mounted.ok) {
      meadow = mounted;
      renderBird();
      $('.fallback').hidden = true;
    }
  } catch { /* A failed graphics module leaves the illustrated fallback in place. */ }
  finally { loading = false; }
}
canvas.addEventListener('webglcontextlost', () => { $('.fallback').hidden = false; });
canvas.addEventListener('webglcontextrestored', () => { $('.fallback').hidden = !!meadow; });
motion.addEventListener('change', () => {
  if (motion.matches) unload();
  else loadBird();
  previousEvent = null;
  if (view === 'decoys') renderDecoys();
});
const inView = new Set();
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.isIntersecting) inView.add(entry.target);
    else inView.delete(entry.target);
  }
  const wasVisible = visible;
  visible = inView.has($('.hero'));
  if (visible && !wasVisible) meadow?.showSession(birdFrame);
  schedule();
  loadBird();
});
observer.observe($('.hero'));
observer.observe($('#player'));
observer.observe($('#decoys .columns'));
document.addEventListener('visibilitychange', () => { schedule(); loadBird(); });
window.addEventListener('pagehide', () => { clearTimeout(timer); unload(); });
window.addEventListener('pageshow', () => { schedule(); loadBird(); });
navigate('decoys');
