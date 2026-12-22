/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Obfuscation metrics. All counters are local; nothing is ever reported.
 * Real searches are counted (timestamp + engine id) but their content is
 * never read or stored.
 */

export const DAY = 24 * 3600_000;
const TOPIC_WINDOW_MS = 7 * DAY;
// Room for every decoy of those 7 days: Aggressive runs at most 60 sessions a day of at most 5 queries (2,100).
const TOPIC_WINDOW_MAX = 2500;
const OLD_TOPIC_WINDOW_MAX = 600; // what earlier builds kept: about 4 days at Aggressive
const USER_SEARCH_WINDOW_MS = 14 * DAY;

export const emptyMetrics = (now = Date.now()) => ({
  since: now,
  sessions: { completed: 0, partial: 0, aborted: 0 },
  queries: 0,
  clicks: 0,
  byEngine: {},
  byPersona: {},
  recentTopics: [], // [timestamp, "persona:topic"] per decoy query
  // topicsFrom: set when decoys were dropped by count, not age: recentTopics is complete only from then on
  recentSessions: [], // [timestamp, personaId] for persona stickiness/diversity
  userSearches: [], // [timestamp, engineId] of the user's real searches
  history: { urlsDeleted: 0, visitsDeleted: 0 },
  lastSessionAt: null,
});

/** Shannon entropy in bits of a {key: count} map. */
export function shannonEntropy(counts) {
  let total = 0;
  for (const c of Object.values(counts)) if (c > 0) total += c;
  if (total === 0) return 0;
  let h = 0;
  for (const c of Object.values(counts)) {
    if (c <= 0) continue;
    const p = c / total;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Topic-diversity score over the last 7 days of decoy queries.
 *   bits       Shannon entropy H of the topic distribution
 *   maxBits    log2(K) for the K topics currently available
 *   normalized H / maxBits in [0, 1] (Pielou evenness)
 *   effective  2^H, the "effective number of topics"
 */
export function entropyReport(metrics, availableTopicCount, now = Date.now()) {
  const counts = {};
  let sample = 0;
  for (const [t, key] of metrics?.recentTopics ?? []) {
    if (now - t > TOPIC_WINDOW_MS) continue;
    counts[key] = (counts[key] ?? 0) + 1;
    sample++;
  }
  const bits = shannonEntropy(counts);
  const k = Math.max(availableTopicCount, Object.keys(counts).length, 1);
  const maxBits = Math.log2(k);
  return {
    bits,
    maxBits,
    normalized: maxBits > 0 ? bits / maxBits : 0,
    effective: 2 ** bits,
    sample,
    distinct: Object.keys(counts).length,
  };
}

/** Fold a finished session into the metrics (returns a new object). */
export function recordSession(metrics, summary) {
  const m = structuredClone(metrics ?? emptyMetrics(summary.endedAt));
  const done = summary.queriesDone ?? 0;
  const outcome = summary.outcome === 'completed' ? 'completed' : done > 0 ? 'partial' : 'aborted';
  m.sessions[outcome] = (m.sessions[outcome] ?? 0) + 1;
  m.queries += done;
  m.clicks += summary.clicks ?? 0;
  if (done > 0) {
    m.byEngine[summary.engineId] = (m.byEngine[summary.engineId] ?? 0) + done;
    m.byPersona[summary.personaId] = (m.byPersona[summary.personaId] ?? 0) + done;
    for (const topicId of summary.topics ?? []) m.recentTopics.push([summary.endedAt, `${summary.personaId}:${topicId}`]);
    m.recentSessions.push([summary.endedAt, summary.personaId]);
  }
  if (summary.scrubbed) {
    m.history.urlsDeleted += summary.scrubbed.urlsDeleted ?? 0;
    m.history.visitsDeleted += summary.scrubbed.visitsDeleted ?? 0;
  }
  m.lastSessionAt = summary.endedAt;
  return prune(m, summary.endedAt);
}

export function recordUserSearch(metrics, engineId, now = Date.now()) {
  const m = structuredClone(metrics ?? emptyMetrics(now));
  m.userSearches.push([now, engineId]);
  return prune(m, now);
}

export function prune(m, now = Date.now()) {
  const recent = m.recentTopics.filter(([t]) => now - t <= TOPIC_WINDOW_MS);
  m.recentTopics = recent.slice(-TOPIC_WINDOW_MAX);
  const cutNow = recent.length > TOPIC_WINDOW_MAX;
  const cutBefore = m.topicsFrom === undefined && recent.length >= OLD_TOPIC_WINDOW_MAX && m.queries > recent.length;
  if (cutNow || cutBefore) m.topicsFrom = m.recentTopics[0][0];
  m.recentSessions = m.recentSessions.slice(-40);
  m.userSearches = m.userSearches.filter(([t]) => now - t <= USER_SEARCH_WINDOW_MS).slice(-2000);
  return m;
}

/** Engine usage counts from the user's own searches (for decoy targeting). */
export function userEngineAffinity(metrics) {
  const counts = {};
  for (const [, engineId] of metrics?.userSearches ?? []) counts[engineId] = (counts[engineId] ?? 0) + 1;
  return counts;
}

/** Persona stickiness context from recent sessions. */
export function personaContext(metrics) {
  const recent = metrics?.recentSessions ?? [];
  const last = recent.at(-1)?.[1] ?? null;
  let streak = 0;
  for (let i = recent.length - 1; i >= 0 && recent[i][1] === last; i--) streak++;
  const usage = {};
  for (const [, id] of recent.slice(-10)) usage[id] = (usage[id] ?? 0) + 1;
  return { lastPersonaId: last, streak, usage };
}

export function topicUsage(metrics, now = Date.now()) {
  const usage = {};
  for (const [t, key] of metrics?.recentTopics ?? []) if (now - t <= DAY) usage[key] = (usage[key] ?? 0) + 1;
  return usage;
}

/**
 * Share of search traffic (last 7 days) that is decoy, i.e. how diluted the
 * observable query stream is. Null until a real search has been seen. Both
 * kinds are counted over the same days: when the list of decoys does not reach
 * back 7 days (`topicsFrom`), neither does the count of real searches.
 */
export function decoyShare(metrics, now = Date.now()) {
  const weekAgo = now - TOPIC_WINDOW_MS;
  const from = Math.max(weekAgo, metrics?.topicsFrom ?? 0);
  const since = (list) => (list ?? []).filter(([t]) => t >= from).length;
  const real = since(metrics?.userSearches);
  const decoy = since(metrics?.recentTopics);
  if (real === 0) return null;
  return { real, decoy, share: decoy / (decoy + real), days: Math.max(1, Math.round((now - from) / DAY)) };
}
