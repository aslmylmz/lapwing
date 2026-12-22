/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Global Privacy Control, JavaScript half (page world, document_start).
 * The Sec-GPC: 1 request header is set by the gpc ruleset; this exposes
 * the matching navigator.globalPrivacyControl === true so sites that check
 * the property (as the GPC spec allows) see the same signal.
 */
(() => {
  try {
    if (navigator.globalPrivacyControl === true) return; // browser already sends GPC
    Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', {
      get: function globalPrivacyControl() {
        return true;
      },
      configurable: true,
      enumerable: true,
    });
  } catch {
    /* a page froze Navigator.prototype; the header still applies */
  }
})();
