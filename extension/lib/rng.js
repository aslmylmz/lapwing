/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Randomness and probability distributions.
 *
 * Production code draws from crypto.getRandomValues so decoy timing and
 * content cannot be predicted from a leaked seed or Math.random state.
 * Tests pass a seed to get a fast, reproducible sfc32 stream instead.
 */

const UINT32 = 0x1_0000_0000;

function cryptoSource() {
  const buffer = new Uint32Array(256);
  let index = buffer.length;
  return () => {
    if (index >= buffer.length) {
      globalThis.crypto.getRandomValues(buffer);
      index = 0;
    }
    return buffer[index++] / UINT32;
  };
}

/** sfc32: small, fast, statistically solid PRNG (PractRand-clean to 2^40+). */
function sfc32Source(seed) {
  // Expand a single integer seed with splitmix32.
  let s = seed >>> 0;
  const split = () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
  let a = split();
  let b = split();
  let c = split();
  let d = split();
  const next = () => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) >>> 0;
    return t / UINT32;
  };
  for (let i = 0; i < 12; i++) next();
  return next;
}

export class Rng {
  /** @param {number} [seed] omit for cryptographic randomness */
  constructor(seed) {
    this.random = seed === undefined ? cryptoSource() : sfc32Source(seed);
    this._spare = null;
  }

  uniform(min = 0, max = 1) {
    return min + (max - min) * this.random();
  }

  /** Integer in [min, max] inclusive. */
  int(min, max) {
    return Math.floor(min + (max - min + 1) * this.random());
  }

  chance(p) {
    return this.random() < p;
  }

  pick(items) {
    if (!items || items.length === 0) return undefined;
    return items[Math.floor(this.random() * items.length)];
  }

  /**
   * Weighted choice. Accepts an array of [item, weight] pairs or an object
   * mapping keys to weights. Non-positive weights are never chosen.
   */
  weighted(entries) {
    const pairs = Array.isArray(entries) ? entries : Object.entries(entries);
    let total = 0;
    for (const [, w] of pairs) if (w > 0) total += w;
    if (total <= 0) return undefined;
    let r = this.random() * total;
    for (const [item, w] of pairs) {
      if (w <= 0) continue;
      r -= w;
      if (r < 0) return item;
    }
    // Floating point slack: return the last positive entry.
    for (let i = pairs.length - 1; i >= 0; i--) if (pairs[i][1] > 0) return pairs[i][0];
    return undefined;
  }

  shuffle(items) {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  /** Standard normal via Box-Muller (with the spare value cached). */
  normal(mean = 0, sd = 1) {
    if (this._spare !== null) {
      const z = this._spare;
      this._spare = null;
      return mean + sd * z;
    }
    let u = 0;
    while (u === 0) u = this.random();
    const v = this.random();
    const mag = Math.sqrt(-2 * Math.log(u));
    this._spare = mag * Math.sin(2 * Math.PI * v);
    return mean + sd * mag * Math.cos(2 * Math.PI * v);
  }

  /** Log-normal parameterised by its median (e^mu) and log-space sigma. */
  logNormal(median, sigma) {
    return median * Math.exp(sigma * this.normal());
  }

  /** Exponential with the given rate (events per unit). */
  exponential(rate) {
    if (!(rate > 0)) return Infinity;
    return -Math.log(1 - this.random()) / rate;
  }

  /**
   * Weibull(shape k, scale lambda). Shape < 1 models "negative aging" dwell:
   * the longer someone has stayed, the less likely they leave right now
   * (Liu, White & Dumais 2010).
   */
  weibull(shape, scale) {
    return scale * Math.pow(-Math.log(1 - this.random()), 1 / shape);
  }

  /** Pareto type I with minimum xm and tail index alpha (heavy tail). */
  pareto(xm, alpha) {
    return xm / Math.pow(1 - this.random(), 1 / alpha);
  }

  /** Bounded Pareto on [lo, hi]: heavy-tailed but never absurd. */
  boundedPareto(lo, hi, alpha) {
    const u = this.random();
    const la = Math.pow(lo, alpha);
    const ha = Math.pow(hi, alpha);
    return Math.pow(-(u * ha - u * la - ha) / (ha * la), -1 / alpha);
  }

  /** Gamma(shape, 1) via Marsaglia-Tsang, with the shape < 1 boost. */
  gamma(shape) {
    if (shape < 1) {
      const u = this.random();
      return this.gamma(1 + shape) * Math.pow(u, 1 / shape);
    }
    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x;
      let v;
      do {
        x = this.normal();
        v = 1 + c * x;
      } while (v <= 0);
      v = v * v * v;
      const u = this.random();
      if (u < 1 - 0.0331 * x ** 4) return d * v;
      if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  }

  beta(a, b) {
    const x = this.gamma(a);
    const y = this.gamma(b);
    return x / (x + y);
  }

  /**
   * Draw from `sampler` until the value lands in [lo, hi]; after `tries`
   * attempts, clamp. Keeps the distribution's shape inside the bounds
   * instead of piling probability mass onto the edges.
   */
  truncated(sampler, lo, hi, tries = 12) {
    let x = sampler();
    for (let i = 0; i < tries && (x < lo || x > hi); i++) x = sampler();
    return clamp(x, lo, hi);
  }
}

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Shared production RNG for the background context. */
export const rng = new Rng();

/** FNV-1a 32-bit: compact fingerprints for "recently used" sets. */
export function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function randomId(prefix = '') {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return prefix + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
