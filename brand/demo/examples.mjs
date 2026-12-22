// GPL-2.0-only. Build-time inputs only. Never ship browser APIs or a live search engine.
import { BUILTIN_PERSONAS } from '../../extension/lib/personas.js';
import { planSession } from '../../extension/lib/queryEngine.js';
import { Rng } from '../../extension/lib/rng.js';
import { keystrokePlan, planClicks, pageDwellMs, readingPlan, serpScanMs, thinkTimeMs, returnPauseMs } from '../../extension/lib/behavior.js';
import { ACCOUNT_SETTINGS, SIGNED_OUT_SETTINGS, BROWSER_SETTINGS } from '../../extension/data/google-settings.js';
import { INTENSITY } from '../../extension/lib/settings.js';

// Reproducible walks through the extension's own topic graphs. Choose readable examples.
const seeds = {
  espresso: 34, botanist: 12, astronomer: 13, 'watch-collector': 99,
  'trail-runner': 50, sourdough: 25, 'slow-traveler': 1, 'cre-analyst': 116,
};
export const sessions = Object.entries(seeds).map(([id, seed]) => {
  const persona = BUILTIN_PERSONAS.find(p => p.id === id);
  const rng = new Rng(seed);
  const { queries } = planSession(persona, { rng, now: Date.UTC(2026, 8, 12, 12) });
  const clicks = planClicks(queries, { rng });
  const steps = queries.map(({ text, topicId }, i) => ({
    text, topicId,
    keys: keystrokePlan(queries[i - 1]?.text, text, rng).map(a => [a.delay, a.ch ?? a.type]),
    scan: Math.round(serpScanMs(rng)),
    read: clicks.includes(i) ? pageDwellMs({ words: 360 }, {}, rng) : 0,
    wait: Math.round(clicks.includes(i) ? returnPauseMs(rng) : thinkTimeMs(rng)),
  }));
  for (const step of steps) {
    if (step.read) step.scroll = readingPlan({ viewportHeight: 800, scrollHeight: 2400 }, step.read, rng);
  }
  return { id, name: persona.name, steps };
});

const describe = entries => entries.map(({ id, name, what, cost, optional }) => ({ id, name, what, cost, optional }));
export const controls = {
  account: describe(ACCOUNT_SETTINGS), signedOut: describe(SIGNED_OUT_SETTINGS), browser: describe(BROWSER_SETTINGS),
};
export const intensities = Object.values(INTENSITY).map(({ label, maxPerHour, maxPerDay }) => ({ label, maxPerHour, maxPerDay }));
