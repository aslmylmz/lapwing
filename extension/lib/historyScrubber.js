/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Remove decoy visits from local browser history without touching yours.
 *
 * history.deleteUrl() removes *every* visit to a URL, including the user's
 * own earlier visits to the same page. So:
 *   - if every visit to the URL happened inside a decoy navigation window,
 *     deleteUrl() it (this also clears it from address-bar suggestions);
 *   - otherwise delete only the decoy visits, each with a 2 ms deleteRange
 *     around its exact visitTime, leaving the user's visits intact.
 */

import { api } from './api.js';

const WINDOW_BEFORE_MS = 2_000;
const WINDOW_AFTER_MS = 120_000;

/** Collapse tracked navigation entries into per-URL time windows. */
export function windowsByUrl(entries) {
  const map = new Map();
  for (const { url, t } of entries ?? []) {
    if (!url || !/^https?:/i.test(url)) continue;
    // History may hold the URL with or without its fragment; cover both.
    for (const key of new Set([url, url.split('#')[0]])) {
      const list = map.get(key) ?? [];
      list.push([t - WINDOW_BEFORE_MS, t + WINDOW_AFTER_MS]);
      map.set(key, list);
    }
  }
  return map;
}

const inAnyWindow = (time, windows) => windows.some(([a, b]) => time >= a && time <= b);

/**
 * @param {Array<{url: string, t: number}>} entries decoy navigations
 * @returns {Promise<{urlsDeleted: number, visitsDeleted: number, kept: number, remaining: Array}>}
 */
export async function scrubVisits(entries, history = api.history) {
  const stats = { urlsDeleted: 0, visitsDeleted: 0, kept: 0, remaining: [] };
  if (!history) return stats;
  for (const [url, windows] of windowsByUrl(entries)) {
    let visits;
    try {
      visits = await history.getVisits({ url });
    } catch {
      stats.remaining.push({ url, t: windows[0][0] + WINDOW_BEFORE_MS });
      continue;
    }
    if (!visits || visits.length === 0) continue;
    const decoy = visits.filter((v) => inAnyWindow(v.visitTime, windows));
    if (decoy.length === 0) continue;
    try {
      if (decoy.length === visits.length) {
        await history.deleteUrl({ url });
        stats.urlsDeleted++;
        stats.visitsDeleted += decoy.length;
      } else {
        for (const visit of decoy) {
          await history.deleteRange({ startTime: visit.visitTime - 1, endTime: visit.visitTime + 1 });
          stats.visitsDeleted++;
        }
        stats.kept += visits.length - decoy.length;
      }
    } catch {
      stats.remaining.push({ url, t: windows[0][0] + WINDOW_BEFORE_MS });
    }
  }
  return stats;
}
