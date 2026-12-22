/*
 * Lapwing: a Manifest V3 fork of TrackMeNot (Howe & Nissenbaum).
 * Licensed under the GNU General Public License, version 2. See LICENSE.
 *
 * Cross-browser WebExtension namespace. Firefox exposes the promise-based
 * `browser` namespace; Chrome MV3 `chrome.*` methods return promises when no
 * callback is supplied. `api` is a live ESM binding so tests can swap in mocks.
 */

export let api = globalThis.browser ?? globalThis.chrome;

/** Test hook: replace the extension API with a mock. */
export function __setApi(mock) {
  api = mock;
}

export const isFirefox = () => typeof api?.runtime?.getBrowserInfo === 'function';

export const features = {
  tabGroups: () => Boolean(api?.tabGroups?.update && api?.tabs?.group),
  containers: () => Boolean(api?.contextualIdentities?.create),
  dnr: () => Boolean(api?.declarativeNetRequest?.updateEnabledRulesets),
  forgetClosedTab: () => Boolean(api?.sessions?.forgetClosedTab),
  webRequest: () => Boolean(api?.webRequest?.onBeforeRedirect),
  idle: () => Boolean(api?.idle?.queryState),
  registerContentScripts: () => Boolean(api?.scripting?.registerContentScripts),
};

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Resolve `promise`, or reject after `ms` with a labelled timeout error. */
export function withTimeout(promise, ms, label = 'operation') {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(`${label} timed out after ${ms} ms`)), ms);
    }),
  ]);
}

export class TimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimeoutError';
  }
}

/** Swallow errors from best-effort calls (closing a tab that is already gone, etc.). */
export async function quietly(fn) {
  try {
    return await fn();
  } catch {
    return undefined;
  }
}
