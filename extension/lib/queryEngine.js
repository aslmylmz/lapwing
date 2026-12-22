/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Session-based query tree engine.
 *
 * Legacy TrackMeNot sent isolated keywords from RSS headlines. A search
 * engine can separate those from a real person easily: they share no topic,
 * no vocabulary and no intent with each other. Real searching happens in
 * *sessions*: a broad discovery query, a comparison, then a long-tail query
 * that reuses words from the earlier ones, with the occasional pivot to a
 * neighbouring interest.
 *
 * This module models that:
 *   - Personas are topic graphs. Topics carry typed slots (entities with
 *     attributes) and semantic templates per intent stage.
 *   - A session is a walk on that graph driven by a Markov chain over
 *     intents (discover -> compare -> specific, plus pivots).
 *   - Bindings persist for the whole session, so queries stay lexically
 *     and semantically coherent.
 *   - Surface realism: mostly-lowercase, occasional typos followed by a
 *     corrected re-query, occasional "reddit" suffix.
 *
 * Everything is local: no network, no remote model. A refiner hook lets a
 * local model (WebLLM / Transformers.js in an offscreen document) rewrite
 * queries; its output is validated and falls back to the template text.
 */

import { BUILTIN_PERSONAS } from './personas.js';

export const STAGES = Object.freeze(['discover', 'compare', 'specific']);

/** Intent transition matrix. "pivot" moves to a related topic. */
export const TRANSITIONS = Object.freeze({
  discover: { discover: 0.18, compare: 0.45, specific: 0.27, pivot: 0.1 },
  compare: { compare: 0.18, specific: 0.55, discover: 0.05, pivot: 0.22 },
  specific: { specific: 0.42, compare: 0.16, discover: 0.07, pivot: 0.35 },
});

const START_STAGE = { discover: 0.75, compare: 0.18, specific: 0.07 };
const PIVOT_STAGE = { discover: 0.5, compare: 0.3, specific: 0.2 };
const SESSION_LENGTH = [[3, 0.35], [4, 0.4], [5, 0.25]];
const LOWERCASE_P = 0.88;
const TYPO_P = 0.035;
const CORRECT_TYPO_P = 0.6;
const REDDIT_P = 0.06;

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SEASONS = ['winter', 'winter', 'spring', 'spring', 'spring', 'summer', 'summer', 'summer', 'fall', 'fall', 'fall', 'winter'];
const GLOBAL_SLOTS = new Set(['year', 'month', 'season', 'quarter']);

/* ------------------------------------------------------------------ */
/* Template parsing                                                     */
/* ------------------------------------------------------------------ */

const SLOT_RE = /^([a-zA-Z][a-zA-Z_]*?)(\d?)(?:\.([a-zA-Z][a-zA-Z_]*?)(\d?))?$/;
const parseCache = new Map();

export class TemplateError extends Error {}
class RenderError extends Error {}

export function parseTemplate(source) {
  if (parseCache.has(source)) return parseCache.get(source);
  let i = 0;
  const parseSeq = (stops) => {
    const items = [];
    let text = '';
    const flush = () => {
      if (text) items.push({ type: 'text', value: text });
      text = '';
    };
    while (i < source.length) {
      const c = source[i];
      if (stops.includes(c)) break;
      if (c === '{') {
        flush();
        const end = source.indexOf('}', i);
        if (end < 0) throw new TemplateError(`Unclosed { in "${source}"`);
        const match = source.slice(i + 1, end).match(SLOT_RE);
        if (!match) throw new TemplateError(`Bad slot "${source.slice(i + 1, end)}" in "${source}"`);
        items.push({ type: 'slot', base: match[1], idx: match[2] || '1', attr: match[3] || null, attrIdx: match[4] || '1' });
        i = end + 1;
      } else if (c === '[') {
        flush();
        i++;
        const seq = parseSeq([']']);
        if (source[i] !== ']') throw new TemplateError(`Unclosed [ in "${source}"`);
        i++;
        items.push({ type: 'opt', seq });
      } else if (c === '(') {
        flush();
        i++;
        const options = [parseSeq(['|', ')'])];
        while (source[i] === '|') {
          i++;
          options.push(parseSeq(['|', ')']));
        }
        if (source[i] !== ')') throw new TemplateError(`Unclosed ( in "${source}"`);
        i++;
        items.push({ type: 'alt', options });
      } else if (c === ']' || c === ')' || c === '|' || c === '}') {
        throw new TemplateError(`Unexpected "${c}" in "${source}"`);
      } else {
        text += c;
        i++;
      }
    }
    flush();
    return { type: 'seq', items };
  };
  const ast = parseSeq([]);
  if (i < source.length) throw new TemplateError(`Trailing input in "${source}"`);
  parseCache.set(source, ast);
  return ast;
}

/** Every slot reference in a template, flattened. */
export function slotRefs(source) {
  const out = [];
  const walk = (node) => {
    if (node.type === 'slot') out.push(node);
    else if (node.type === 'seq') node.items.forEach(walk);
    else if (node.type === 'opt') walk(node.seq);
    else if (node.type === 'alt') node.options.forEach(walk);
  };
  walk(parseTemplate(source));
  return out;
}

/* ------------------------------------------------------------------ */
/* Rendering                                                            */
/* ------------------------------------------------------------------ */

const nameOf = (value) => (typeof value === 'string' ? value : value.name);

function globalPool(base, now, rng) {
  const date = new Date(now);
  const month = date.getMonth();
  const year = date.getFullYear();
  switch (base) {
    case 'year':
      // Late in the year people already search for next year's models.
      return [String(month >= 10 && rng.chance(0.35) ? year + 1 : year)];
    case 'month':
      return [MONTHS[rng.chance(0.6) ? month : (month + 1) % 12]];
    case 'season':
      return [SEASONS[rng.chance(0.7) ? month : (month + 2) % 12]];
    case 'quarter': {
      const q = Math.floor(month / 3) + 1;
      return [`q${rng.chance(0.6) ? (q === 1 ? 4 : q - 1) : q}`];
    }
    default:
      return null;
  }
}

class Scope {
  constructor(persona, topic, rng, now, bindings) {
    this.persona = persona;
    this.topic = topic;
    this.rng = rng;
    this.now = now;
    this.bindings = bindings;
  }

  pool(base) {
    return this.topic.slots?.[base] ?? this.persona.slots?.[base] ?? globalPool(base, this.now, this.rng);
  }

  resolve(node) {
    const key = `${node.base}#${node.idx}`;
    let entity = this.bindings.get(key);
    if (entity === undefined) {
      const pool = this.pool(node.base);
      if (!pool || pool.length === 0) throw new RenderError(`No values for {${node.base}}`);
      const taken = new Set();
      for (const [k, v] of this.bindings) {
        if (k.startsWith(`${node.base}#`) && !k.includes('.')) taken.add(nameOf(v));
      }
      let candidates = pool.filter((v) => !taken.has(nameOf(v)));
      if (node.attr) candidates = candidates.filter((v) => typeof v === 'object' && v[node.attr] != null);
      if (candidates.length === 0) throw new RenderError(`Exhausted {${node.base}}`);
      entity = this.rng.pick(candidates);
      this.bindings.set(key, entity);
    }
    if (!node.attr) return nameOf(entity);
    if (typeof entity !== 'object' || entity[node.attr] == null) throw new RenderError(`{${node.base}} has no .${node.attr}`);
    const attrKey = `${key}.${node.attr}#${node.attrIdx}`;
    let value = this.bindings.get(attrKey);
    if (value === undefined) {
      const raw = entity[node.attr];
      const list = Array.isArray(raw) ? raw : [raw];
      const taken = new Set();
      for (const [k, v] of this.bindings) if (k.startsWith(`${key}.${node.attr}#`)) taken.add(v);
      const candidates = list.filter((v) => !taken.has(v));
      if (candidates.length === 0) throw new RenderError(`Exhausted {${node.base}.${node.attr}}`);
      value = this.rng.pick(candidates);
      this.bindings.set(attrKey, value);
    }
    return value;
  }

  render(node) {
    switch (node.type) {
      case 'text':
        return node.value;
      case 'slot':
        return this.resolve(node);
      case 'seq':
        return node.items.map((item) => this.render(item)).join('');
      case 'opt':
        return this.rng.chance(0.5) ? this.render(node.seq) : '';
      case 'alt':
        return this.render(this.rng.pick(node.options));
      default:
        throw new RenderError(`Unknown node ${node.type}`);
    }
  }
}

export function tidy(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,?!.])/g, '$1')
    .trim();
}

/** Render one template against session bindings. Commits bindings only on success. */
export function renderTemplate(source, { persona, topic, rng, now = Date.now(), bindings = new Map() }) {
  const trial = new Map(bindings);
  const scope = new Scope(persona, topic, rng, now, trial);
  const text = tidy(scope.render(parseTemplate(source)));
  for (const [k, v] of trial) bindings.set(k, v);
  return text;
}

/* ------------------------------------------------------------------ */
/* Surface realism                                                      */
/* ------------------------------------------------------------------ */

const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'];
const NEIGHBORS = (() => {
  const map = {};
  KEYBOARD_ROWS.forEach((row, r) => {
    [...row].forEach((ch, c) => {
      const near = [];
      for (let dr = -1; dr <= 1; dr++) {
        const rowStr = KEYBOARD_ROWS[r + dr];
        if (!rowStr) continue;
        // Rows are staggered: the row above sits left of this one, the row below right.
        for (const dc of dr === 0 ? [-1, 1] : dr < 0 ? [0, 1] : [-1, 0]) {
          const n = rowStr[c + dc];
          if (n) near.push(n);
        }
      }
      map[ch] = near;
    });
  });
  return map;
})();

export const keyboardNeighbors = (ch) => NEIGHBORS[ch.toLowerCase()] ?? [];

/** Introduce one realistic typo into a word of the query (or return null). */
export function injectTypo(text, rng) {
  const words = text.split(' ');
  const candidates = words.map((w, i) => [i, w]).filter(([, w]) => /^[a-z]{4,}$/i.test(w));
  if (candidates.length === 0) return null;
  const [index, word] = rng.pick(candidates);
  const pos = rng.int(1, word.length - 2);
  let typo;
  const kind = rng.weighted([['substitute', 0.4], ['omit', 0.25], ['transpose', 0.2], ['double', 0.15]]);
  if (kind === 'substitute') {
    const near = keyboardNeighbors(word[pos]);
    if (near.length === 0) return null;
    typo = word.slice(0, pos) + rng.pick(near) + word.slice(pos + 1);
  } else if (kind === 'omit') {
    typo = word.slice(0, pos) + word.slice(pos + 1);
  } else if (kind === 'transpose') {
    typo = word.slice(0, pos) + word[pos + 1] + word[pos] + word.slice(pos + 2);
  } else {
    typo = word.slice(0, pos) + word[pos] + word.slice(pos);
  }
  if (typo === word) return null;
  words[index] = typo;
  return words.join(' ');
}

/* ------------------------------------------------------------------ */
/* Persona validation & custom personas                                 */
/* ------------------------------------------------------------------ */

const ID_RE = /^[a-z0-9-]{1,48}$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function validateSlots(slots, where, errors) {
  if (slots === undefined) return;
  if (!isObject(slots)) {
    errors.push(`${where}: slots must be an object`);
    return;
  }
  for (const [name, values] of Object.entries(slots)) {
    if (!/^[a-zA-Z][a-zA-Z_]*$/.test(name) || GLOBAL_SLOTS.has(name)) errors.push(`${where}: bad slot name "${name}"`);
    if (!Array.isArray(values) || values.length === 0 || values.length > 300) {
      errors.push(`${where}: slot "${name}" needs 1-300 values`);
      continue;
    }
    for (const value of values) {
      if (typeof value === 'string') {
        if (!value.trim() || value.length > 80) errors.push(`${where}: slot "${name}" has an empty/long value`);
      } else if (isObject(value)) {
        if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80) errors.push(`${where}: entity in "${name}" needs a name`);
        for (const [attr, attrValue] of Object.entries(value)) {
          if (attr === 'name') continue;
          const list = Array.isArray(attrValue) ? attrValue : [attrValue];
          if (list.length === 0 || list.some((x) => typeof x !== 'string' || !x.trim() || x.length > 80)) {
            errors.push(`${where}: entity "${value.name}" has a bad "${attr}"`);
          }
        }
      } else {
        errors.push(`${where}: slot "${name}" has a non-string value`);
      }
    }
  }
}

function slotAvailable(persona, topic, ref) {
  if (GLOBAL_SLOTS.has(ref.base)) return !ref.attr;
  const pool = topic.slots?.[ref.base] ?? persona.slots?.[ref.base];
  if (!pool) return false;
  if (!ref.attr) return true;
  return pool.some((v) => isObject(v) && v[ref.attr] != null);
}

/** Structural validation for built-in, imported and seed-generated personas. */
export function validatePersona(persona) {
  const errors = [];
  if (!isObject(persona)) return { ok: false, errors: ['persona must be an object'] };
  if (typeof persona.id !== 'string' || !ID_RE.test(persona.id)) errors.push('id must match [a-z0-9-]{1,48}');
  if (typeof persona.name !== 'string' || !persona.name.trim() || persona.name.length > 60) errors.push('name must be 1-60 chars');
  if (persona.icon !== undefined && (typeof persona.icon !== 'string' || persona.icon.length > 16)) errors.push('icon must be a short string');
  if (persona.description !== undefined && (typeof persona.description !== 'string' || persona.description.length > 240)) errors.push('description too long');
  validateSlots(persona.slots, 'persona', errors);
  if (!Array.isArray(persona.topics) || persona.topics.length === 0 || persona.topics.length > 20) {
    errors.push('topics must be a non-empty array (max 20)');
    return { ok: false, errors };
  }
  const topicIds = new Set();
  for (const topic of persona.topics) {
    if (!isObject(topic) || typeof topic.id !== 'string' || !ID_RE.test(topic.id)) {
      errors.push('every topic needs an id matching [a-z0-9-]{1,48}');
      continue;
    }
    if (topicIds.has(topic.id)) errors.push(`duplicate topic "${topic.id}"`);
    topicIds.add(topic.id);
  }
  for (const topic of persona.topics) {
    if (!isObject(topic) || !topicIds.has(topic.id)) continue;
    const where = `topic "${topic.id}"`;
    if (typeof topic.label !== 'string' || !topic.label.trim() || topic.label.length > 60) errors.push(`${where}: label must be 1-60 chars`);
    if (topic.weight !== undefined && !(Number.isFinite(topic.weight) && topic.weight > 0 && topic.weight <= 10)) errors.push(`${where}: weight must be in (0, 10]`);
    if (topic.related !== undefined) {
      if (!isObject(topic.related)) errors.push(`${where}: related must be an object`);
      else {
        for (const [rid, w] of Object.entries(topic.related)) {
          if (!topicIds.has(rid)) errors.push(`${where}: related topic "${rid}" does not exist`);
          if (!(Number.isFinite(w) && w > 0)) errors.push(`${where}: related weight for "${rid}" must be > 0`);
        }
      }
    }
    validateSlots(topic.slots, where, errors);
    if (!isObject(topic.templates)) {
      errors.push(`${where}: templates missing`);
      continue;
    }
    for (const stage of STAGES) {
      const list = topic.templates[stage];
      if (!Array.isArray(list) || list.length === 0 || list.length > 60) {
        errors.push(`${where}: needs 1-60 "${stage}" templates`);
        continue;
      }
      for (const source of list) {
        if (typeof source !== 'string' || source.length > 160) {
          errors.push(`${where}: template too long`);
          continue;
        }
        try {
          for (const ref of slotRefs(source)) {
            if (!slotAvailable(persona, topic, ref)) {
              errors.push(`${where}: "${source}" references unknown {${ref.base}${ref.attr ? `.${ref.attr}` : ''}}`);
            }
          }
        } catch (e) {
          errors.push(`${where}: ${e.message}`);
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

const SEED_TEMPLATES = {
  discover: ['{seed}', 'what is {seed}', '{seed} for beginners', 'best {seed} [{year}]', '{seed} guide', '{seed} explained'],
  compare: ['{seed} vs {seed2}', '{seed} or {seed2}', '{seed} alternatives', '{seed} review', '{seed} pros and cons'],
  specific: ['how does {seed} work', 'is {seed} worth it', '{seed} price', '{seed} tips', '{seed} {year}', 'how to choose {seed}', '{seed} reddit'],
};

/**
 * Build a persona from user-supplied seed phrases ("custom topic seeds").
 * Optional facets ("for small apartments", "second hand") become long-tail
 * modifiers.
 */
export function personaFromSeeds({ name, icon = '✨', seeds, facets = [], id }) {
  const clean = (list) =>
    [...new Set((list ?? []).map((s) => String(s).replace(/\s+/g, ' ').trim()).filter((s) => s.length >= 2 && s.length <= 60))].slice(0, 200);
  const seedList = clean(seeds);
  const facetList = clean(facets);
  if (seedList.length < 2) throw new TemplateError('Add at least two seed phrases.');
  const templates = structuredClone(SEED_TEMPLATES);
  if (facetList.length > 0) {
    templates.specific.push('{seed} {facet}', 'best {seed} {facet}');
    templates.compare.push('{seed} vs {seed2} {facet}');
  }
  const slug = String(name ?? 'custom')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
  const persona = {
    id: id ?? `custom-${slug || 'topic'}`,
    name: String(name ?? 'Custom topic').trim().slice(0, 60) || 'Custom topic',
    icon: String(icon).slice(0, 16),
    description: `Custom topic seeds (${seedList.length} phrases).`,
    custom: true,
    seeds: seedList,
    facets: facetList,
    slots: { seed: seedList, ...(facetList.length ? { facet: facetList } : {}) },
    topics: [{ id: 'seeds', label: String(name ?? 'Custom').slice(0, 60) || 'Custom', weight: 1, templates }],
  };
  const check = validatePersona(persona);
  if (!check.ok) throw new TemplateError(check.errors.join('; '));
  return persona;
}

/* ------------------------------------------------------------------ */
/* Persona / topic selection                                            */
/* ------------------------------------------------------------------ */

export function allPersonas(settings) {
  return [...BUILTIN_PERSONAS, ...(settings?.customPersonas ?? [])];
}

/** Personas the user has enabled, with their weights. */
export function enabledPersonas(settings) {
  return allPersonas(settings)
    .map((persona) => {
      const cfg = settings?.personas?.[persona.id];
      return { persona, weight: cfg?.weight ?? 1, enabled: cfg?.enabled ?? true };
    })
    .filter((p) => p.enabled && p.weight > 0);
}

/**
 * Sticky persona choice: real people keep the same interest for a while,
 * so a coherent alternate profile is more convincing than random noise.
 * Recently over-used personas are down-weighted to keep entropy up.
 */
export function pickPersona(candidates, { lastPersonaId, streak = 0, usage = {} } = {}, rng) {
  if (candidates.length === 0) return null;
  if (lastPersonaId && streak < 3 && rng.chance(0.5)) {
    const last = candidates.find((c) => c.persona.id === lastPersonaId);
    if (last) return last.persona;
  }
  return rng.weighted(candidates.map((c) => [c.persona, c.weight / (1 + 0.25 * (usage[c.persona.id] ?? 0))]));
}

function pickStartTopic(persona, topicUsage, rng) {
  return rng.weighted(
    persona.topics.map((t) => [t, (t.weight ?? 1) / (1 + 0.3 * (topicUsage?.[`${persona.id}:${t.id}`] ?? 0))]),
  );
}

function pivotTopic(persona, topic, rng) {
  const related = Object.entries(topic.related ?? {})
    .map(([id, w]) => [persona.topics.find((t) => t.id === id), w])
    .filter(([t]) => t);
  if (related.length > 0) return rng.weighted(related);
  const others = persona.topics.filter((t) => t.id !== topic.id);
  return others.length ? rng.pick(others) : topic;
}

/* ------------------------------------------------------------------ */
/* Session planning                                                     */
/* ------------------------------------------------------------------ */

function chooseTemplate(topic, stage, bindings, used, rng) {
  const list = (topic.templates[stage] ?? []).filter((t) => !used.has(t));
  if (list.length === 0) return null;
  // Prefer templates that reuse what this session already talks about.
  return rng.weighted(
    list.map((source) => {
      const refs = slotRefs(source);
      const reused = refs.filter((r) => bindings.has(`${r.base}#${r.idx}`)).length;
      return [source, 1 + 1.5 * reused];
    }),
  );
}

/**
 * Plan a multi-turn research session for `persona`.
 *
 * @returns {{ personaId, personaName, icon, queries: Array<{text, stage, topicId, topicLabel, typo?, correction?}> }}
 */
export function planSession(persona, { rng, now = Date.now(), recentHashes = new Set(), topicUsage = {}, isBlocked = () => false, hash = null, length } = {}) {
  const bindings = new Map();
  const usedTemplates = new Set();
  const texts = new Set();
  const queries = [];
  const targetLength = length ?? rng.weighted(SESSION_LENGTH);

  let topic = pickStartTopic(persona, topicUsage, rng);
  let stage = rng.weighted(START_STAGE);
  let pendingCorrection = null;

  const advance = () => {
    const move = rng.weighted(TRANSITIONS[stage]);
    if (move !== 'pivot') {
      stage = move;
      return;
    }
    const next = pivotTopic(persona, topic, rng);
    if (next !== topic) {
      // Keep persona-level bindings (the same city, the same watch); drop
      // the old topic's private slots so the new topic starts fresh.
      for (const name of Object.keys(topic.slots ?? {})) {
        for (const key of [...bindings.keys()]) if (key.startsWith(`${name}#`)) bindings.delete(key);
      }
      topic = next;
    }
    stage = rng.weighted(PIVOT_STAGE);
  };

  for (let step = 0; queries.length < targetLength && step < targetLength * 6; step++) {
    if (pendingCorrection) {
      queries.push({ ...pendingCorrection, correction: true });
      texts.add(pendingCorrection.text);
      pendingCorrection = null;
      continue;
    }

    let text = null;
    for (let attempt = 0; attempt < 8 && !text; attempt++) {
      const source = chooseTemplate(topic, stage, bindings, usedTemplates, rng);
      if (!source) break;
      usedTemplates.add(source);
      let candidate;
      try {
        candidate = renderTemplate(source, { persona, topic, rng, now, bindings });
      } catch (e) {
        if (e instanceof RenderError) continue;
        throw e;
      }
      if (candidate.length < 3 || candidate.length > 120) continue;
      const lower = candidate.toLowerCase();
      if (texts.has(lower) || isBlocked(lower)) continue;
      if (hash && recentHashes.has(hash(lower)) && attempt < 6) continue;
      text = candidate;
    }

    if (text) {
      if ((stage === 'compare' || stage === 'specific') && rng.chance(REDDIT_P)) text += ' reddit';
      const surface = rng.chance(LOWERCASE_P) ? text.toLowerCase() : text;
      const query = { text: surface, stage, topicId: topic.id, topicLabel: topic.label };
      texts.add(surface.toLowerCase());
      const typo = rng.chance(TYPO_P) ? injectTypo(surface, rng) : null;
      if (typo) {
        // Typed it wrong; often re-searches the corrected query next.
        queries.push({ ...query, text: typo, typo: true });
        if (queries.length < targetLength && rng.chance(CORRECT_TYPO_P)) pendingCorrection = query;
      } else {
        queries.push(query);
      }
    }

    advance();
  }

  return {
    personaId: persona.id,
    personaName: persona.name,
    icon: persona.icon ?? '•',
    queries,
  };
}

/* ------------------------------------------------------------------ */
/* Optional local-model refiners                                        */
/* ------------------------------------------------------------------ */

const refiners = new Set();

/**
 * Register a local query refiner: `async ({ query, stage, persona, topic, history }) => string | null`.
 * Intended for an on-device model (WebLLM or Transformers.js running in an
 * offscreen document). Refiners must not touch the network with the query.
 * Returns an unregister function.
 */
export function registerQueryRefiner(refiner) {
  refiners.add(refiner);
  return () => refiners.delete(refiner);
}

export async function refineSession(plan, persona, { isBlocked = () => false, timeoutMs = 1500 } = {}) {
  if (refiners.size === 0) return plan;
  const history = [];
  for (const query of plan.queries) {
    for (const refiner of refiners) {
      let timer;
      try {
        const out = await Promise.race([
          refiner({ query: query.text, stage: query.stage, persona: persona.name, topic: query.topicLabel, history: history.slice() }),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), timeoutMs);
          }),
        ]);
        if (typeof out !== 'string') continue;
        const text = tidy(out.split('\n')[0]);
        if (text.length >= 3 && text.length <= 120 && !isBlocked(text.toLowerCase()) && !history.includes(text)) {
          query.text = text;
          query.refined = true;
        }
      } catch {
        /* fall back to the template text */
      } finally {
        clearTimeout(timer);
      }
    }
    history.push(query.text);
  }
  return plan;
}
