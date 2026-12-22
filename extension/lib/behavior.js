/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Pure behaviour planning: where to click, how long to dwell, how to
 * scroll and how to type. No browser APIs here, so it is unit-tested in
 * Node, and the timelines are computed in the background where timers are
 * not throttled the way background-tab timers are.
 */

import { clamp } from './rng.js';
import { hostMatches } from './settings.js';
import { decodeResultHref } from './engines.js';

/**
 * Organic click-through rate by position (desktop, ~2023 industry studies).
 * Used as relative weights: people mostly click the top few results.
 */
export const CTR_BY_POSITION = Object.freeze([0.28, 0.157, 0.11, 0.08, 0.065, 0.05, 0.04, 0.032, 0.028, 0.025]);

const STAGE_CLICK_WEIGHT = { discover: 1, compare: 1.3, specific: 1.8 };
const DOWNLOAD_RE = /\.(?:pdf|zip|exe|dmg|pkg|msi|apk|iso|rar|7z|tar|gz|bz2|docx?|xlsx?|pptx?|mp4|mov|mp3)$/i;

/** Pick which queries of a session get a click-through (1-2 per session). */
export function planClicks(queries, { enabled = true, rng, twoClickChance = 0.38 } = {}) {
  if (!enabled || queries.length === 0) return [];
  const k = Math.min(queries.length, rng.chance(twoClickChance) ? 2 : 1);
  const chosen = new Set();
  while (chosen.size < k) {
    const pool = queries
      .map((q, i) => [i, (STAGE_CLICK_WEIGHT[q.stage] ?? 1) * (q.typo ? 0.5 : 1)])
      .filter(([i]) => !chosen.has(i));
    chosen.add(rng.weighted(pool));
  }
  return [...chosen].sort((a, b) => a - b);
}

function parseUrl(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/**
 * Turn raw anchors reported by the agent into organic results: decode
 * click-tracking redirectors, drop ads, engine-internal links, downloads,
 * non-HTTPS links and denylisted sites. Keeps the organic rank.
 */
export function organicResults(candidates, engine, { denylist = [], allowHttp = false } = {}) {
  const dom = engine?.dom ?? {};
  const adPath = dom.adPathRe ? new RegExp(dom.adPathRe) : null;
  const internal = dom.internalHostRe ? new RegExp(dom.internalHostRe) : null;
  const redirectorHost = dom.redirector?.hostRe ? new RegExp(dom.redirector.hostRe) : null;
  const out = [];
  const seen = new Set();
  for (const candidate of candidates ?? []) {
    const raw = parseUrl(candidate.href);
    if (!raw || (raw.protocol !== 'https:' && raw.protocol !== 'http:')) continue;
    if ((dom.adHosts ?? []).some((h) => raw.hostname === h || raw.hostname.endsWith(`.${h}`))) continue;
    const onEngine = engine?.hostRe?.test(raw.hostname) || (redirectorHost && redirectorHost.test(raw.hostname));
    if (adPath && onEngine && adPath.test(raw.pathname)) continue;
    const dest = parseUrl(engine ? decodeResultHref(engine, candidate.href) : candidate.href);
    if (!dest) continue;
    const viaRedirector = dest.href !== raw.href;
    if (onEngine && !viaRedirector) continue; // a link to the engine itself (related searches, maps...)
    if (internal && internal.test(dest.hostname)) continue;
    if (!internal && candidate.sameHost && !viaRedirector) continue;
    if (dest.protocol !== 'https:' && !(allowHttp && dest.protocol === 'http:')) continue;
    if (DOWNLOAD_RE.test(dest.pathname)) continue;
    if (seen.has(dest.href)) continue;
    seen.add(dest.href);
    out.push({ ...candidate, dest: dest.href, host: dest.hostname, rank: out.length, denied: hostMatches(dest.hostname, denylist) });
    if (out.length >= 12) break;
  }
  return out;
}

/** Position-biased choice among organic results, skipping denylisted sites. */
export function pickResult(results, rng) {
  const eligible = results.filter((r) => !r.denied && r.rank < CTR_BY_POSITION.length);
  if (eligible.length === 0) return null;
  return rng.weighted(eligible.map((r) => [r, CTR_BY_POSITION[r.rank]]));
}

/* ------------------------------------------------------------------ */
/* Timing                                                               */
/* ------------------------------------------------------------------ */

/** Time spent scanning a results page before acting. */
export const serpScanMs = (rng) => rng.truncated(() => rng.logNormal(5200, 0.55), 1800, 25000);

/** Pause between finishing with one query and typing the next. */
export const thinkTimeMs = (rng) => rng.truncated(() => rng.logNormal(3600, 0.6), 1200, 30000);

/** Re-orientation pause after coming back to the results page. */
export const returnPauseMs = (rng) => rng.truncated(() => rng.logNormal(1700, 0.5), 600, 8000);

/**
 * Dwell on a destination page, scaled by page length and clamped to the
 * configured bounds (default 8-45 s). Skimmers read roughly a fifth to a
 * quarter of the words on a page (Nielsen) at ~230 wpm; a log-normal around
 * that estimate is resampled until it lands inside the bounds, so the bounds
 * do not collect a spike of probability mass.
 */
export function pageDwellMs(metrics, { min = 8, max = 45 } = {}, rng) {
  const words = Math.max(0, metrics?.words ?? 0);
  const readFraction = rng.uniform(0.18, 0.3);
  const wpm = rng.logNormal(230, 0.2);
  const readSeconds = ((words * readFraction) / wpm) * 60;
  const median = clamp(readSeconds, min + 2, Math.max(min + 2, max - 4));
  const seconds = rng.truncated(() => rng.logNormal(median, 0.3), min, max);
  return Math.round(seconds * 1000);
}

export function scrollDurationMs(distance, rng) {
  return Math.round(clamp(rng.logNormal(220 + 18 * Math.sqrt(Math.abs(distance)), 0.25), 180, 1400));
}

/**
 * Reading plan for a destination page: alternating reading pauses and
 * variable-size scroll flicks toward a target depth, with occasional
 * upward re-reads and idle mouse movement, filling `dwellMs`.
 */
export function readingPlan(metrics, dwellMs, rng) {
  const vh = metrics?.viewportHeight > 0 ? metrics.viewportHeight : 800;
  const maxScroll = Math.max(0, (metrics?.scrollHeight ?? vh) - vh);
  const steps = [];
  let t = 0;
  const pause = (ms) => {
    const v = Math.max(0, Math.round(ms));
    steps.push({ type: 'pause', ms: v });
    t += v;
  };

  if (maxScroll < vh * 0.25) {
    pause(dwellMs * rng.uniform(0.35, 0.55));
    steps.push({ type: 'move' });
    pause(Math.max(0, dwellMs - t));
    return steps;
  }

  // Most readers stop part-way down; short pages get read further.
  const depth = maxScroll < vh * 2 ? rng.beta(4, 2) : rng.beta(2, 2.6);
  const targetY = depth * maxScroll;
  let y = 0;
  pause(clamp(rng.logNormal(Math.min(4000, dwellMs * 0.18), 0.4), 600, dwellMs * 0.4));

  for (let guard = 0; guard < 60 && t < dwellMs - 700; guard++) {
    let distance;
    if (y > vh && rng.chance(0.12)) distance = -rng.uniform(0.15, 0.45) * vh;
    else distance = rng.logNormal(0.55 * vh, 0.45);
    if (y + distance > targetY) distance = targetY - y;
    if (Math.abs(distance) < 24) {
      if (rng.chance(0.5)) steps.push({ type: 'move' });
      pause(dwellMs - t);
      break;
    }
    const durationMs = scrollDurationMs(distance, rng);
    // Track the position the agent will actually reach (it scrolls whole pixels).
    const px = Math.round(distance);
    steps.push({ type: 'scroll', distance: px, durationMs });
    y += px;
    t += durationMs;
    const gesturesLeft = Math.max(1, Math.ceil((targetY - y) / (0.55 * vh)));
    const timeLeft = dwellMs - t;
    if (timeLeft <= 0) break;
    if (rng.chance(0.25)) steps.push({ type: 'move' });
    pause(clamp(rng.logNormal(timeLeft / (gesturesLeft + 1), 0.5), 350, timeLeft));
  }
  if (t < dwellMs) pause(dwellMs - t);
  return steps;
}

/**
 * Results-page plan: scan from the top, scroll the chosen result into view,
 * glance over a result or two above it, then hover and click. Without a
 * click target, scroll a little (or not) and leave.
 */
export function serpPlan({ results = [], viewportHeight = 800, target = null, rng }) {
  const steps = [];
  const scanMs = serpScanMs(rng);
  steps.push({ type: 'pause', ms: Math.round(scanMs * rng.uniform(0.35, 0.6)) });
  let y = 0;
  const scrollTo = (goalY) => {
    for (let guard = 0; guard < 12 && goalY - y > 40; guard++) {
      const distance = Math.round(Math.min(goalY - y, rng.logNormal(0.6 * viewportHeight, 0.35)));
      steps.push({ type: 'scroll', distance, durationMs: scrollDurationMs(distance, rng) });
      y += distance;
      steps.push({ type: 'pause', ms: Math.round(rng.logNormal(900, 0.5)) });
    }
  };
  if (target) {
    const goal = Math.max(0, (target.top ?? 0) - viewportHeight * rng.uniform(0.25, 0.45));
    scrollTo(goal);
    const above = results.filter((r) => r.rank < target.rank).slice(-2);
    for (const r of above) {
      if (rng.chance(0.45)) {
        steps.push({ type: 'hover', index: r.index });
        steps.push({ type: 'pause', ms: Math.round(rng.logNormal(700, 0.5)) });
      }
    }
    steps.push({ type: 'hover', index: target.index });
    steps.push({ type: 'pause', ms: Math.round(rng.logNormal(500, 0.45)) });
    steps.push({ type: 'click', index: target.index });
  } else {
    if (rng.chance(0.45)) scrollTo(viewportHeight * rng.uniform(0.4, 1.6));
    if (rng.chance(0.4) && results.length) {
      steps.push({ type: 'hover', index: rng.pick(results.slice(0, 4)).index });
    }
    steps.push({ type: 'pause', ms: Math.round(scanMs * rng.uniform(0.3, 0.5)) });
  }
  return steps;
}

/* ------------------------------------------------------------------ */
/* Typing                                                               */
/* ------------------------------------------------------------------ */

function commonPrefix(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * Keystroke actions that turn the search box value `prev` into `next`,
 * the way people reformulate: keep the shared leading words and edit the
 * tail, or select-all and retype when little is shared. Inter-key timing is
 * log-normal with slower word boundaries, occasional hesitations, rare
 * fat-finger slips corrected with Backspace, and key-repeat when holding
 * Backspace.
 */
export function keystrokePlan(prev, next, rng, { slipChance = 0.015 } = {}) {
  const actions = [{ type: 'focus', delay: Math.round(rng.logNormal(450, 0.4)) }];
  const before = prev ?? '';
  let keep = 0;
  if (before) {
    const shared = commonPrefix(before, next);
    if (shared === before.length) keep = shared;
    // Keep whole shared words only: look for the word boundary inside the shared prefix.
    else if (shared > 0 && shared >= Math.min(before.length, next.length) * 0.4) keep = before.lastIndexOf(' ', shared - 1) + 1;
  }
  if (before && keep === 0) {
    actions.push({ type: 'selectAll', delay: Math.round(rng.logNormal(260, 0.35)) });
  } else if (before) {
    actions.push({ type: 'caretEnd', delay: Math.round(rng.logNormal(180, 0.35)) });
    const deletions = [...before.slice(keep)].length; // characters: one may be two code units long
    for (let i = 0; i < deletions; i++) {
      // Holding Backspace: an initial delay, then auto-repeat.
      const delay = i === 0 ? rng.logNormal(260, 0.3) : rng.logNormal(55, 0.25);
      actions.push({ type: 'backspace', delay: Math.round(delay) });
    }
  }

  const text = [...next.slice(keep)];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    let delay = rng.logNormal(135, 0.42);
    if (i > 0 && text[i - 1] === ' ') delay *= 1.55;
    if (rng.chance(0.045)) delay += rng.logNormal(650, 0.5);
    if (/[a-z]/i.test(ch) && rng.chance(slipChance)) {
      const neighbour = NEIGHBOR_CACHE[ch.toLowerCase()];
      if (neighbour) {
        actions.push({ type: 'char', ch: neighbour, delay: Math.round(clamp(delay, 35, 2500)) });
        actions.push({ type: 'backspace', delay: Math.round(rng.logNormal(320, 0.35)) });
        delay = rng.logNormal(170, 0.35);
      }
    }
    actions.push({ type: 'char', ch, delay: Math.round(clamp(delay, 35, 2500)) });
  }
  actions.push({ type: 'enter', delay: Math.round(rng.logNormal(480, 0.45)) });
  return actions;
}

/**
 * How long a key stays down: 85 ms or so. It comes up before the next one goes
 * down, which is `untilNext` ms after this one did.
 */
export const keyHoldMs = (untilNext, rng) =>
  Math.round(Math.min(rng.truncated(() => rng.logNormal(85, 0.3), 35, 190), (untilNext ?? Infinity) * 0.6));

const NEIGHBOR_CACHE = { a: 's', b: 'v', c: 'x', d: 's', e: 'w', f: 'd', g: 'f', h: 'g', i: 'u', j: 'h', k: 'j', l: 'k', m: 'n', n: 'b', o: 'i', p: 'o', q: 'w', r: 'e', s: 'a', t: 'r', u: 'y', v: 'c', w: 'q', x: 'z', y: 't', z: 'x' };

/** Replay keystroke actions on a string (used by tests and the dry-run preview). */
export function applyKeystrokes(prev, actions) {
  let value = prev ?? '';
  let selectAll = false;
  for (const a of actions) {
    if (a.type === 'selectAll') selectAll = true;
    else if (a.type === 'caretEnd') selectAll = false;
    else if (a.type === 'backspace') {
      value = selectAll ? '' : [...value].slice(0, -1).join('');
      selectAll = false;
    } else if (a.type === 'char') {
      value = selectAll ? a.ch : value + a.ch;
      selectAll = false;
    }
  }
  return value;
}

/** Total wall time of a step list (ms). */
export const planDurationMs = (steps) =>
  steps.reduce((sum, s) => sum + (s.ms ?? 0) + (s.delay ?? 0) + (s.durationMs ?? 0), 0);
