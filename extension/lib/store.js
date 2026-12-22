/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Thin persistence layer over storage.local.
 *
 * MV3 service workers are terminated whenever they idle, so *all* state that
 * must outlive a single event (schedule, in-flight session, metrics) lives
 * here, never in module globals. The background is the only writer; UI pages
 * send messages. Writes to a key are serialised so concurrent event handlers
 * in the same worker cannot lose updates through interleaved read-modify-write.
 */

import { api } from './api.js';

export const KEYS = Object.freeze({
  settings: 'settings',
  sched: 'sched',
  session: 'session',
  decoyTab: 'decoyTab',
  metrics: 'metrics',
  log: 'activityLog',
  engineHealth: 'engineHealth',
  engineProfiles: 'engineProfiles',
  pendingScrub: 'pendingScrub',
  lastWipe: 'lastWipe',
  storageWipe: 'storageWipe',
  autoWipe: 'autoWipe',
  userLists: 'userLists', // "Your lists": the domains (thousands), kept out of settings, which the popup reads often
  userListsInfo: 'userListsInfo', // their counts, for the popup
  userListsApplied: 'userListsApplied', // a signature of the rules last applied
  recentQueries: 'recentQueries',
  shieldStats: 'shieldStats',
  realInput: 'realInput', // { cancelledAt }: "Genuine clicks and keys" was ended on the browser's bar
  googleSettings: 'googleSettings', // Google's own settings, as last seen: { id: { state, at, ours?, popup? } } (lib/googleOff.js)
});

const queues = new Map();

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

export async function get(key, fallback) {
  const result = await api.storage.local.get(key);
  return result[key] === undefined ? clone(fallback) : result[key];
}

export async function getMany(keys) {
  return api.storage.local.get(keys);
}

export async function set(key, value) {
  await api.storage.local.set({ [key]: value });
}

export async function remove(key) {
  await api.storage.local.remove(key);
}

/**
 * Serialised read-modify-write. `mutate` receives the current value and may
 * return a replacement (or mutate in place and return undefined).
 */
export function update(key, mutate, fallback) {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(async () => {
    const current = await get(key, fallback);
    const replaced = await mutate(current);
    const value = replaced === undefined ? current : replaced;
    await set(key, value);
    return value;
  });
  queues.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

/** Ephemeral per-browser-session state (tab reports). Falls back to local. */
export const session = {
  area: () => api.storage.session ?? api.storage.local,
  async get(key, fallback) {
    const result = await session.area().get(key);
    return result[key] === undefined ? clone(fallback) : result[key];
  },
  async set(key, value) {
    await session.area().set({ [key]: value });
  },
  async remove(key) {
    await session.area().remove(key);
  },
};
