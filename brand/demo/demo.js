// GPL-2.0-only. EXAMPLES is substituted by build-demo.mjs, with data only.
import { timeline, mix, yours } from './timeline.js';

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
let playing = false, visible = false, last = 0, timer;
const rate = 6;
const select = $('#select');
const include = $('#include');
const seek = $('#seek');
const eventAt = () => plan.events.findLast(e => e.time <= position);
const log = [];
function record(label) {
  const { count, clicks } = eventAt();
  const topics = session.steps.slice(0, count).map(step => session.id + '/' + step.topicId);
  log.unshift({ name: session.name, count, clicks, topics, label });
  if (log.length > 12) log.pop();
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
  if (playing) pause();
  const [title, italic, description, name, options] = pages[next];
  view = next;
  for (const page of Object.keys(pages)) {
    $('#' + page).hidden = page !== view;
    $(`[data-view="${page}"]`).setAttribute('aria-pressed', String(page === view));
  }
  $('#headline').innerHTML = title + '<br><em>' + italic + '</em>';
  text('#intro', description);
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
  meadow?.setPose(view === 'decoys' && include.checked ? 'decoy' : 'guard');
}
document.querySelectorAll('nav button').forEach(button => button.addEventListener('click', () => navigate(button.dataset.view)));
select.addEventListener('change', () => {
  if (view === 'decoys') {
    pause();
    session = sessions.find(s => s.id === select.value);
    plan = timeline(session.steps);
    position = plan.duration;
    mode = 'preview';
    include.checked = true;
  }
  if (view === 'guard') banner = select.value;
  if (view === 'controls') scope = select.value;
  refresh();
});
$('#action').addEventListener('click', () => {
  if (view === 'decoys') return playing ? pause() : play();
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
  if (playing && inView.size && !document.hidden) timer = setTimeout(tick, 65);
}
function tick() {
  position = Math.min(plan.duration, position + Math.min(200, performance.now() - last) * rate);
  if (position === plan.duration) {
    playing = false;
    mode = 'done';
    record('Completed');
  }
  renderDecoys();
  schedule();
}
function play() {
  if (mode !== 'paused' || position === plan.duration) position = 0;
  include.checked = true;
  mode = 'running';
  playing = true;
  refresh();
  schedule();
}
function pause() {
  if (!playing) return;
  playing = false;
  mode = 'paused';
  schedule();
  renderDecoys();
  meadow?.pause();
}
include.addEventListener('change', () => {
  pause();
  refresh();
});
seek.addEventListener('input', () => {
  pause();
  position = Number(seek.value) * plan.duration / 1000;
  mode = 'paused';
  renderDecoys();
});
$('#take').addEventListener('click', () => {
  pause();
  mode = 'taken';
  record('Tab taken over');
  renderDecoys();
  meadow?.setPose('guard');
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

let previousFeed = '', previousPhase = '', previousEvent, previousMode;
function renderDecoys() {
  const event = eventAt();
  const on = include.checked;
  const preview = mode === 'preview';
  const taken = mode === 'taken';
  const completed = mode === 'done';
  const count = on ? event.count : 0;
  const key = session.id + count + (event.phase === 'done' || taken);
  const phase = mode + event.phase + count;
  if (previousPhase !== phase) {
    if (playing && (event.phase === 'scan' || event.phase === 'open')) meadow?.distract();
    previousPhase = phase;
  }
  seek.value = String(Math.round(position * 1000 / plan.duration));
  if (playing && previousEvent === event && previousMode === mode) return;
  previousEvent = event;
  previousMode = mode;
  const action = playing ? ['pause', 'Pause'] : mode === 'paused' && position < plan.duration
    ? ['play', 'Resume'] : preview ? ['play', 'Play simulation'] : ['again', 'Replay'];
  setAction(...action);
  $('#player').hidden = preview || !on;
  $('#take').hidden = taken || position === plan.duration;
  seek.hidden = taken;
  if (!$('#player').hidden) renderTab(event);
  const progress = taken ? 'You took over · tab unmuted, session stopped' :
    (completed ? '' : rate + '× · ') + event.label;
  text('#stageName', progress);
  seek.setAttribute('aria-valuetext', event.label);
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
$('#wipe').addEventListener('click', () => { wiped = true; renderGuard(); });
const row = (label, result) => `<li><span>${label}</span><b>${result}</b></li>`;
function renderGuard() {
  let blocked = 0;
  document.querySelectorAll('#categories input').forEach((box, i) => {
    box.disabled = !enabled;
    if (enabled && box.checked) blocked += categories[i][1];
  });
  setAction('shield', enabled ? 'Disable on site' : 'Enable on site');
  text('#blocked', `${blocked} of 15 tracking requests blocked`);
  tags('garden.example', blocked + ' blocked', 'shield');
  const result = { reject: 'Rejected', manage: 'Necessary only', wall: 'Hidden · no answer' };
  $('#siteResults').innerHTML = row('Cookie banner', enabled ? result[banner] : 'Awaiting a choice')
    + row('Global Privacy Control', 'Sec-GPC: 1') + row('Destination', enabled ? '/roses' : '/roses?utm_source=ad')
    + row('Tracking redirect', enabled ? 'Skipped' : 'Followed')
    + row('Listed video host', enabled ? 'Without cookies' : 'With cookies');
  $('#wipe').disabled = wiped;
  if (wiped) text('#wiped', 'Two tracking IDs removed. The sign-in cookie stays.');
}

// Every scope has independent sample state, including a setting that was already off.
let scope = 'account';
const initial = key => controls[key].map((_, i) => key === 'account' && i === 4 ? 'already off' : 'on');
const settings = Object.fromEntries(Object.keys(controls).map(key => [key, initial(key)]));
const guided = new Set();
const optional = new Set();
$('#resetControls').addEventListener('click', () => {
  settings[scope] = initial(scope);
  guided.delete(scope);
  optional.delete(scope);
  renderControls();
});
function applyChanges() {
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
      button.onclick = () => { list[i] = 'on'; renderControls(); $('#action').focus({ preventScroll: true }); };
      el.lastElementChild.replaceWith(button);
    } else if (!count && extra) {
      el.lastElementChild.outerHTML = '<label class="switch">Include<input type="checkbox"><span></span></label>';
      const box = el.querySelector('input');
      box.checked = optional.has(scope);
      box.onchange = () => box.checked ? optional.add(scope) : optional.delete(scope);
    }
    return el;
  }));
}
$('#clear').onclick = () => { log.length = 0; renderActivity(); };
function renderActivity() {
  setAction('play', 'Try a session');
  tags('Local log', log.length + (log.length === 1 ? ' session' : ' sessions'), 'pulse');
  $('#clear').disabled = !log.length;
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
}
async function loadBird() {
  if (!visible || document.hidden || loading || meadow || motion.matches || navigator.connection?.saveData) return;
  loading = true;
  try {
    const { mountMeadow } = await import('../lapwing-meadow.js');
    if (!visible || document.hidden || motion.matches) return;
    const mounted = mountMeadow(canvas, {
      landscape: true, pointerTarget: scene, pose: view === 'decoys' && include.checked ? 'decoy' : 'guard',
      layout: aspect => ({ nest: .185, bird: .67, ground: .83, size: Math.min(.52, aspect * .28) }),
    });
    if (mounted.ok) {
      meadow = mounted;
      $('.fallback').hidden = true;
    }
  } catch { /* A failed graphics module leaves the illustrated fallback in place. */ }
  finally { loading = false; }
}
canvas.addEventListener('webglcontextlost', () => { $('.fallback').hidden = false; });
canvas.addEventListener('webglcontextrestored', () => { $('.fallback').hidden = !!meadow; });
motion.addEventListener('change', () => motion.matches ? unload() : loadBird());
const inView = new Set();
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.isIntersecting) inView.add(entry.target);
    else inView.delete(entry.target);
  }
  visible = inView.has($('.hero'));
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
