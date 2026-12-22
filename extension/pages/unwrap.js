/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * A click-tracking link, sent here by a session rule (lib/unwrap.js) with
 * the whole link after "#": open its destination in its place, so the
 * redirector never sees the click and Back returns to the page the link was
 * on. A link to a site where protection is off goes through the redirect as
 * it was; one that does not say where it leads stops here and asks.
 */
import { api } from '../lib/api.js';
import { finalDestination, within } from '../lib/unwrap.js';

const link = location.hash.slice(1); // the link exactly as requested (already percent-encoded)

async function goThrough() {
  await api.runtime.sendMessage({ type: 'unwrap:allowOnce', link });
  location.replace(link);
}

async function main() {
  const dest = finalDestination(link);
  if (!dest) {
    document.getElementById('link').textContent = link;
    document.getElementById('continue').addEventListener('click', () => goThrough().catch(() => {}));
    document.title = 'Tracking redirect';
    document.getElementById('stopped').hidden = false;
    return;
  }
  const { settings } = await api.storage.local.get('settings').catch(() => ({}));
  if (within(new URL(dest).hostname, settings?.shield?.allowlist ?? [])) {
    await goThrough(); // protection is off there: the site may count on the redirect
    return;
  }
  api.runtime.sendMessage({ type: 'unwrap:done', from: new URL(link).hostname }).catch(() => {});
  location.replace(dest);
}

main();
