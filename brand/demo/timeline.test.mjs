import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessions, controls, intensities } from './examples.mjs';
import { BUILTIN_PERSONAS } from '../../extension/lib/personas.js';
import { timeline, mix, birdAt } from './timeline.js';

test('the site covers the whole built-in catalog and settings scopes', () => {
  assert.deepEqual(sessions.map(s => s.id).sort(), BUILTIN_PERSONAS.map(p => p.id).sort());
  assert.equal(controls.account.length, 8);
  assert.equal(controls.signedOut.length, 2);
  assert.equal(controls.browser.length, 6);
  assert.deepEqual(intensities.map(i => i.label), ['Low', 'Balanced', 'Aggressive']);
});
test('the mix counts submitted searches only', () => {
  assert.deepEqual(mix(0), { total: 3, percent: 100 });
  assert.deepEqual(mix(4), { total: 7, percent: 43 });
  assert.deepEqual(mix(5), { total: 8, percent: 38 });
});
for (const { name, steps } of sessions) {
  test(name + ' has one forward step per submission and reproducible holds', () => {
    const plan = timeline(steps);
    const sample = t => birdAt(plan, t, plan.searches.filter(q => q.time <= t).length);
    let last = sample(0);
    for (const [i, query] of plan.searches.entries()) {
      const next = plan.searches[i + 1]?.time ?? plan.duration;
      assert.deepEqual(sample(query.time), last);
      const halfway = sample(query.time + 1000);
      assert.ok(halfway.stride > 0 && halfway.x > last.x);
      const hold = sample(next - 1);
      assert.equal(hold.stride, 0);
      assert.ok(Math.abs(hold.distance - (i + 1)) < 1e-8);
      assert.ok(halfway.x < hold.x);
      assert.deepEqual(sample(query.time + 1000), halfway);
      last = hold;
    }
    assert.deepEqual(sample(plan.duration), last);
    assert.ok(Math.abs(last.x - .70) < 1e-8);
  });
  test(name + ' typing, click, scroll and cleanup reconcile', () => {
    const { searches, events, duration } = timeline(steps);
    assert.ok(steps.length >= 3 && steps.length <= 5);
    assert.deepEqual(searches.map(s => s.text), steps.map(s => s.text));
    assert.equal(events[0].count, 0);
    assert.equal(events.at(-1).count, steps.length);
    assert.ok(events.at(-1).clicks >= 1 && events.at(-1).clicks <= 2);
    assert.equal(events.at(-1).time, duration);
    assert.equal(events.at(-2).phase, 'cleanup');
    assert.equal(events.at(-1).phase, 'done');
    assert.equal(events.filter(e => e.phase === 'open').length, steps.filter(s => s.read).length);
    assert.ok(events.some(e => e.phase === 'read' && e.scroll > 0));
    for (const [i, event] of events.entries()) {
      assert.ok(!i || events[i - 1].time <= event.time);
      assert.ok(event.scroll >= 0 && event.scroll <= 1600);
      if (event.phase === 'scan') assert.equal(searches[event.count - 1].time, event.time);
    }
  });
}
