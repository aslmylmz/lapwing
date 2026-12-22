import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rng, fnv1a, clamp, randomId } from '../extension/lib/rng.js';

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const draw = (n, f) => Array.from({ length: n }, f);

test('a seeded stream is reproducible and seeds differ', () => {
  const a = draw(20, ((r) => () => r.random())(new Rng(42)));
  const b = draw(20, ((r) => () => r.random())(new Rng(42)));
  const c = draw(20, ((r) => () => r.random())(new Rng(43)));
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('the unseeded stream uses crypto randomness', () => {
  const r = new Rng();
  const xs = draw(2000, () => r.random());
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  assert.ok(Math.abs(mean(xs) - 0.5) < 0.05);
});

test('uniform, int and chance stay in range', () => {
  const r = new Rng(1);
  for (let i = 0; i < 5000; i++) {
    const u = r.uniform(3, 7);
    assert.ok(u >= 3 && u < 7);
    const k = r.int(2, 5);
    assert.ok(Number.isInteger(k) && k >= 2 && k <= 5);
  }
  const ints = new Set(draw(2000, () => r.int(2, 5)));
  assert.deepEqual([...ints].sort(), [2, 3, 4, 5]);
  const hits = draw(20000, () => r.chance(0.3)).filter(Boolean).length / 20000;
  assert.ok(Math.abs(hits - 0.3) < 0.02);
});

test('weighted follows the weights and never picks non-positive weights', () => {
  const r = new Rng(7);
  const counts = { a: 0, b: 0, c: 0, z: 0 };
  for (let i = 0; i < 30000; i++) counts[r.weighted({ a: 1, b: 2, c: 3, z: 0 })]++;
  assert.equal(counts.z, 0);
  assert.ok(Math.abs(counts.a / 30000 - 1 / 6) < 0.015);
  assert.ok(Math.abs(counts.c / 30000 - 1 / 2) < 0.015);
  assert.equal(r.weighted([['x', 0], ['y', -1]]), undefined);
  assert.equal(r.weighted([]), undefined);
  assert.equal(r.pick([]), undefined);
});

test('distribution samplers have the expected moments and bounds', () => {
  const r = new Rng(11);
  const exp = draw(40000, () => r.exponential(0.5));
  assert.ok(Math.abs(mean(exp) - 2) < 0.06);
  assert.equal(r.exponential(0), Infinity);

  const normals = draw(40000, () => r.normal(10, 2));
  const m = mean(normals);
  const sd = Math.sqrt(mean(normals.map((x) => (x - m) ** 2)));
  assert.ok(Math.abs(m - 10) < 0.05);
  assert.ok(Math.abs(sd - 2) < 0.05);

  const ln = draw(20001, () => r.logNormal(100, 0.5)).sort((a, b) => a - b);
  assert.ok(Math.abs(ln[10000] - 100) < 3, 'log-normal median');

  const bp = draw(20000, () => r.boundedPareto(20, 480, 1.2));
  assert.ok(bp.every((x) => x >= 20 && x <= 480));
  const sorted = bp.slice().sort((a, b) => a - b);
  assert.ok(sorted[10000] < mean(bp), 'right-skewed: median below mean');

  const beta = draw(20000, () => r.beta(2, 5));
  assert.ok(beta.every((x) => x > 0 && x < 1));
  assert.ok(Math.abs(mean(beta) - 2 / 7) < 0.01);

  const small = draw(20000, () => r.gamma(0.5));
  assert.ok(Math.abs(mean(small) - 0.5) < 0.03);

  const wb = draw(20000, () => r.weibull(1, 3));
  assert.ok(Math.abs(mean(wb) - 3) < 0.1);
});

test('truncated keeps the shape inside the bounds', () => {
  const r = new Rng(3);
  const xs = draw(5000, () => r.truncated(() => r.normal(0, 1), -1, 1));
  assert.ok(xs.every((x) => x >= -1 && x <= 1));
  const atEdge = xs.filter((x) => x === -1 || x === 1).length;
  assert.ok(atEdge < 5, 'resampling, not clamping, handles most out-of-range draws');
});

test('fnv1a matches the reference vectors; helpers behave', () => {
  assert.equal(fnv1a(''), 0x811c9dc5);
  assert.equal(fnv1a('a'), 0xe40c292c);
  assert.equal(fnv1a('foobar'), 0xbf9cf968);
  assert.equal(clamp(5, 0, 3), 3);
  assert.equal(clamp(-1, 0, 3), 0);
  assert.match(randomId('s-'), /^s-[0-9a-f]{16}$/);
});
