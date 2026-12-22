/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Why a decoy session ended early, in words. Shared by the popup and the
 * activity log on the settings page.
 */

export const STOP_REASONS = Object.freeze({
  captcha: 'stopped at a CAPTCHA: decoys on this engine pause for a while',
  'user-takeover': 'stopped because you took over the decoy tab (clicked, typed or browsed in it)',
  paused: 'stopped when you paused decoys',
  stopped: 'stopped by you',
  'tab-closed': 'stopped: the decoy tab was closed',
  'tab-frozen': 'stopped: the browser paused the decoy tab, which it does while the tab’s group is collapsed',
  network: 'stopped: no network',
  consent: 'stopped at a consent page',
  interrupted: 'interrupted (the browser closed or restarted)',
  timeout: 'hit the time limit',
  'agent-unavailable': 'stopped: the page could not be scripted',
});

/** The reason for an entry that did not complete, or null. */
export function stopReason(entry) {
  if (!entry || entry.outcome === 'completed' || !entry.why) return null;
  return STOP_REASONS[entry.why] ?? `stopped: ${String(entry.why).slice(0, 120)}`;
}
