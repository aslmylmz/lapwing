/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Page-world half of the cookie-banner module. CMP JavaScript APIs live in
 * the page's own JavaScript world, which the isolated content script cannot
 * reach; consent.js asks for a rejection with a `tmn-consent-api` DOM event
 * (string detail) and gets a `tmn-consent-api-done` event back. Only
 * rejection calls exist here, so a page dispatching the event itself can at
 * most make its own CMP record a refusal.
 */
(() => {
  const APIS = {
    onetrust() {
      const sdk = window.OneTrust ?? window.Optanon;
      if (typeof sdk?.RejectAll !== 'function') return false;
      sdk.RejectAll();
      return true;
    },
    didomi() {
      if (typeof window.Didomi?.setUserDisagreeToAll !== 'function') return false;
      window.Didomi.setUserDisagreeToAll();
      return true;
    },
    async usercentrics() {
      const v2 = window.UC_UI;
      if (typeof v2?.denyAllConsents === 'function') {
        await v2.denyAllConsents();
        await v2.closeCMP?.();
        return true;
      }
      const v3 = window.__ucCmp;
      if (typeof v3?.denyAllConsents === 'function') {
        await v3.denyAllConsents();
        await v3.saveConsents?.();
        await v3.closeCmp?.();
        return true;
      }
      return false;
    },
    cookiebot() {
      const cb = window.Cookiebot;
      if (typeof cb?.submitCustomConsent !== 'function') return false;
      cb.submitCustomConsent(false, false, false); // preferences, statistics, marketing
      cb.hide?.();
      return true;
    },
    consentmanager() {
      if (typeof window.__cmp !== 'function') return false;
      window.__cmp('setConsent', 0);
      return true;
    },
  };

  // consent.js re-sends a request until it is answered: run each CMP call
  // once and answer repeats from the first call's result.
  const calls = new Map();
  document.addEventListener('tmn-consent-api', (event) => {
    const name = typeof event.detail === 'string' ? event.detail : '';
    if (!Object.hasOwn(APIS, name)) return;
    const recent = calls.get(name);
    if (!recent || Date.now() - recent.at > 5000) {
      const result = Promise.resolve()
        .then(() => APIS[name]())
        .then(Boolean, () => false);
      calls.set(name, { at: Date.now(), result });
    }
    calls.get(name).result.then((ok) => {
      document.dispatchEvent(new CustomEvent('tmn-consent-api-done', { detail: JSON.stringify({ name, ok }) }));
    });
  });
})();
