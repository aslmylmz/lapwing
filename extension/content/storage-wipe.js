/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * The site-storage half of "Wipe tracking cookies". Some consent tools
 * (Usercentrics, Sourcepoint, Didomi…) keep a saved "Accept" in local
 * storage, where a cookie wipe cannot reach, and analytics scripts keep IDs
 * there too. Extensions cannot read another site's storage from outside, so
 * after a wipe this script is registered for a while: it runs once on each
 * site's next visit, at document_start in the top frame (before the site's
 * own scripts read anything), deletes those entries and tells the
 * background, which then stops running it on that site. A new choice the
 * site saves afterwards (Guard's refusal) stays. Everything else stays too.
 *
 * Loaded after tracking-names.js.
 */
(() => {
  if (globalThis.__tmnStorageWiped) return;
  globalThis.__tmnStorageWiped = true;
  const api = globalThis.browser ?? globalThis.chrome;
  const names = globalThis.__tmnTrackingNames;
  if (!names || !api?.runtime?.sendMessage) return;

  const removed = { tracking: 0, consent: 0 };
  try {
    const storage = globalThis.localStorage;
    const keys = [];
    for (let i = 0; i < storage.length; i++) keys.push(storage.key(i));
    for (const key of keys) {
      const kind = names.storageKind(key);
      if (!kind || names.isKept(key, storage.getItem(key))) continue;
      storage.removeItem(key);
      removed[kind]++;
    }
  } catch {
    // Storage is blocked or unavailable on this page: nothing to clean.
  }
  try {
    Promise.resolve(api.runtime.sendMessage({ type: 'storage:cleaned', removed })).catch(() => {});
  } catch {
    // The extension was reloaded under this page: the next visit reports instead.
  }
})();
