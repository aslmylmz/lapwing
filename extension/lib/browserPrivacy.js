/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Tracking built into Chromium browsers (ad topics, ad measurement, link
 * pings…), switched off through the browser's own privacy API. The list is in
 * data/google-settings.js. Needs the optional "privacy" permission, which
 * Settings asks for in the click that uses it; not offered in Firefox.
 *
 * The browser itself undoes these changes when the extension is removed, and
 * `putBack` does so on request.
 */

import { api, isFirefox } from './api.js';
import { BROWSER_SETTINGS } from '../data/google-settings.js';

export const offered = () => !isFirefox();

const settingOf = ({ id, area }) => api.privacy?.[area]?.[id] ?? null;

/** 'on' | 'off' | 'off-by-us' | 'locked' (on, and decided by a policy or another extension) | 'missing' */
async function stateOf(entry) {
  const setting = settingOf(entry);
  if (!setting?.get) return 'missing';
  try {
    const { value, levelOfControl } = await setting.get({});
    if (value === false) return levelOfControl === 'controlled_by_this_extension' ? 'off-by-us' : 'off';
    return levelOfControl === 'controllable_by_this_extension' || levelOfControl === 'controlled_by_this_extension' ? 'on' : 'locked';
  } catch {
    return 'missing';
  }
}

/** Each setting's state, or null while the permission has not been given. */
export async function status() {
  if (!offered() || !api.privacy) return null;
  return Object.fromEntries(await Promise.all(BROWSER_SETTINGS.map(async (entry) => [entry.id, await stateOf(entry)])));
}

export async function turnOff(ids) {
  if (!api.privacy) throw new Error('The browser did not allow changing its privacy settings.');
  for (const entry of BROWSER_SETTINGS.filter((e) => ids?.includes(e.id))) {
    if ((await stateOf(entry)) === 'on') await settingOf(entry).set({ value: false });
  }
  return status();
}

/** Back to the browser's own choice, for everything this extension switched off. */
export async function putBack() {
  if (!api.privacy) return null;
  for (const entry of BROWSER_SETTINGS) if ((await stateOf(entry)) === 'off-by-us') await settingOf(entry).clear({});
  return status();
}
