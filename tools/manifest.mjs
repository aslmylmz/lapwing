/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 * Per-browser manifest transforms used by tools/build.mjs (and tested).
 */

export const GECKO_ID = 'lapwing@aselimyilmaz.com';

export function manifestFor(target, source) {
  const m = structuredClone(source);
  if (target === 'chrome') {
    m.background = { service_worker: 'background.js', type: 'module' };
    return m;
  }
  m.background = { scripts: ['background.js'], type: 'module' };
  delete m.minimum_chrome_version;
  // Firefox has neither. Chrome grants "debugger" at install or not at all (lib/realInput.js).
  m.permissions = m.permissions.filter((p) => p !== 'tabGroups' && p !== 'debugger');
  // dns and webRequestBlocking: unmasking trackers disguised as a site's own subdomains (lib/uncloak.js).
  m.permissions.push('contextualIdentities', 'cookies', 'sessions', 'dns', 'webRequestBlocking');
  // Firefox needs cookie access for the decoy container anyway: not optional there.
  // "privacy" is for switches only Chromium browsers have (lib/browserPrivacy.js).
  m.optional_permissions = (m.optional_permissions ?? []).filter((p) => p !== 'cookies' && p !== 'privacy');
  if (m.optional_permissions.length === 0) delete m.optional_permissions;
  for (const entry of m.web_accessible_resources ?? []) delete entry.use_dynamic_url;
  m.browser_specific_settings = {
    gecko: {
      id: GECKO_ID,
      strict_min_version: '128.0',
      data_collection_permissions: { required: ['none'] },
    },
  };
  return m;
}
