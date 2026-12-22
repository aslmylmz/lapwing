/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Names of cookies and site-storage entries that hold tracking IDs or saved
 * cookie choices. Shared by the cookie wipe (lib/cookieWipe.js, which imports
 * this file for its side effect) and the site-storage cleaner
 * (content/storage-wipe.js, loaded just after it), so it is a classic script
 * that sets one global rather than an ES module.
 *
 *   tracking  identifiers that analytics, ad and session-replay scripts keep
 *             on any site (_ga, _fbp, _hjSessionUser_…, ajs_anonymous_id…);
 *   consent   saved cookie choices (OneTrust, TCF strings, Usercentrics…),
 *             so that sites ask again and Guard can refuse.
 *
 * Opt-out records are never matched: they are refusals worth keeping.
 */
globalThis.__tmnTrackingNames = (() => {
  const glob = (pattern) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  const compile = (names) => names.map((n) => (n instanceof RegExp ? n : glob(n)));

  // Cookies, and the same names in site storage.
  const TRACKING = compile([
    // Google Analytics, Ads, Optimize, server-side tagging
    '_ga', '_ga_*', '_gid', '_gat', '_gat_*', '__utma', '__utmb', '__utmc', '__utmt', '__utmt_*', '__utmz', '__utmv',
    '_dc_gtm_*', '_gcl_*', '_gac_*', '__gads', '__gpi', '__eoi', '_gaexp', '_opt_*', 'FPID', 'FPLC', 'FPAU', 'FPGCL*',
    // Meta, Microsoft (UET, Clarity), TikTok, Pinterest, Snap, Reddit, X, LinkedIn Insight
    '_fbp', '_fbc', '_uetsid', '_uetvid', '_uetmsclkid', '_clck', '_clsk', 'MUID', 'MUIDB',
    '_ttp', '_tt_enable_cookie', 'ttcsid', 'ttcsid_*', '_pin_unauth', '_pinterest_ct_ua', '_epik', '_derived_epik',
    '_scid', '_scid_r', '_sctr', '_rdt_uuid', '_rdt_cid', '_twclid', 'muc_ads', 'li_fat_id', '_li_dcdm_c', 'li_sugr', 'ln_or',
    // Session replay and product analytics
    '_hjid', '_hjSessionUser_*', '_hjSession_*', '_hjAbsoluteSessionInProgress', '_hjFirstSeen', '_hjIncludedIn*',
    '_hjTLDTest', '_hjLocalStorageTest', '_hjSessionStorageTest', '_hjCachedUserAttributes', '_hjUserAttributesHash',
    'fs_uid', 'fs_lua', 'fs_cid', /^mf_[0-9a-f-]{20,}$/i, 'mf_user', '_lo_uid', '_lo_v', '_lorid', '_lo_rid', '_ce.s', '_ce.clock_data', '_ce.gtld',
    '_ce.irv', 'cebs', 'cebsp_', '_hp2_id.*', '_hp2_ses_props.*', '_hp2_props.*', 'mp_*_mixpanel', /^amp_[0-9a-f]{6}(\..*)?$/i, /^AMP_(MKTG_)?[0-9A-F]{10}$/i,
    'amplitude_id*', 'ajs_anonymous_id', 'ajs_user_id', 'ajs_group_id', 'ph_*_posthog', '_pendo_*',
    // Marketing automation and chat identity
    '__hstc', '__hssc', '__hssrc', 'hubspotutk', 'messagesUtk', '_mkto_trk', /^visitor_id\d+(-hash)?$/, '__kla_id', 'intercom-id-*',
    'driftt_aid', 'drift_aid',
    // Adobe, Optimizely, Criteo, Quantcast, Comscore, Taboola, Yandex Metrica, Matomo
    's_cc', 's_sq', 's_vi', 's_fid', 's_ecid', 'AMCV_*', 'AMCVS_*', 'mbox', 'optimizelyEndUserId', 'cto_bundle',
    'cto_bidid', '__qca', '_scor_uid', 't_gid', 't_pt_gid', 'taboola_*', '_ym_uid', '_ym_d', '_ym_isad', '_ym_visorc',
    '_pk_id.*', '_pk_ses.*', '_pk_ref.*', '_pk_cvar.*',
  ]);

  // Site storage only: where these scripts keep IDs when they are not cookies.
  const STORAGE_TRACKING = compile([
    'ajs_user_traits', 'ajs_group_properties', 'amplitude_unsent*', 'AMP_unsent_*', 'hjViewportId', 'hjActiveViewportIds',
    '_uetsid_exp', '_uetvid_exp', '_ym_*', /^_ym\d+_/, 'cto_*', 'criteo_*', 'optimizely_data$$*', 'taboola global:*',
    // Ad-tech identity graphs (Prebid user IDs, ID5, UID2, LiveRamp, Lotame, LiveIntent, Yahoo ConnectID)
    '_pubcid*', '_sharedid*', 'pbjs-unifiedid*', '_pbjs_userid_consent_data', 'id5id*', '__uid2_advertising_token',
    '_lr_env*', 'idl_env*', 'panoramaId*', '_cc_id', '_lc2_fpi*', '_au_1d', 'connectId', 'hadronId*', 'lotame_*',
  ]);

  const CONSENT = compile([
    'OptanonConsent', 'OptanonAlertBoxClosed', // OneTrust
    'euconsent', 'euconsent-v2', 'eupubconsent-v2', 'addtl_consent', // IAB TCF
    'didomi_token', // Didomi
    'CookieConsent', 'CookieConsentBulkSetting-*', 'CookieConsentBulkTicket', // Cookiebot
    'uc_user_interaction', 'uc_settings', // Usercentrics
    'consentUUID', 'consentDate', '_sp_su', '_sp_v1_*', '_sp_enable_dfp_personalized_ads', // Sourcepoint
    'notice_preferences', 'notice_gdpr_prefs', 'notice_behavior', 'notice_poptime', 'cmapi_cookie_privacy', 'cmapi_gtm_bl', 'TAconsentID', // TrustArc
    'cmplz_*', // Complianz
    'cookieyes-consent', 'cky-consent', 'cookielawinfo-checkbox-*', 'viewed_cookie_policy', 'CookieLawInfoConsent', // CookieYes
    'borlabs-cookie', '_iub_cs-*', 'osano_consentmanager', 'osano_consentmanager_uuid', 'klaro', 'CookieScriptConsent',
    'CookieControl', 'axeptio_cookies', 'axeptio_authorized_vendors', 'axeptio_all_vendors', 'FCCDCF', 'FCNEC',
    '__cmpconsent*', '__cmpcc*', 'cookiefirst-consent', 'cookiehub', 'moove_gdpr_popup', '__hs_cookie_cat_pref',
    '__hs_initial_opt_in', '_tracking_consent', 'CONSENTMGR', '_ketch_consent_v1_', 'MSCC', 'consent-policy',
    'CookieInformationConsent', 'cc_cookie', 'cookieconsent_status', 'cookieconsent_dismissed', 'cookie-agreed',
    'cookie-agreed-version', 'cookie-agreed-categories', 'cookie_notice_accepted', 'cookie_consent', 'cookies_consent',
    'cookies_accepted', 'cookie_accepted', 'accept_cookies', 'acceptCookies', 'cookiesAccepted', 'gdpr_consent', 'gdpr-consent',
    'fides_consent',
  ]);

  // Site storage only: consent tools that keep the choice there (Usercentrics,
  // Sourcepoint, Didomi, InMobi Choice, Osano, TrustArc, Termly, consentmanager…),
  // and the generic names sites give their own banner's answer.
  const STORAGE_CONSENT = compile([
    'uc_ui_version', 'uc_gcm', 'uc_tcf', 'ucData', 'ucString', // Usercentrics
    '_sp_user_consent_*', '_sp_local_state', '_sp_non_keyed_local_state', // Sourcepoint
    'didomi_dcs', '_cmpRepromptHash', 'noniabvendorconsent', 'osano_consentmanager_expdate',
    'truste.eu.cookie.*', 'TERMLY_API_CACHE', '__cmp*',
    /^cookies?[-_]?(consent|notice|banner|law|choices?|preferences|prefs|settings|policy)([-_.].*)?$/i,
    /^cookies?[-_]?(accepted|agreed|allowed|dismissed|acknowledged)$/i,
    /^(gdpr|ccpa|privacy)[-_]?(consent|accepted|agreed|choices?|preferences)$/i,
  ]);

  // Short, generic cookie names that are tracking only on one company's domains.
  const SCOPED_TRACKING = {
    fr: ['facebook.com', 'messenger.com', 'instagram.com'],
    personalization_id: ['twitter.com', 'x.com'],
    guest_id_ads: ['twitter.com', 'x.com'],
    guest_id_marketing: ['twitter.com', 'x.com'],
    UserMatchHistory: ['linkedin.com'],
    AnalyticsSyncHistory: ['linkedin.com'],
    ANID: ['google'],
  };
  const GOOGLE_CONSENT = new Set(['SOCS', 'CONSENT']);
  const GOOGLE_SITE = /(^|\.)(google\.[a-z]{2,3}(\.[a-z]{2})?|youtube\.com)$/;

  // Never deleted: refusals worth keeping (opt-out and do-not-track records,
  // US privacy strings that may say "opted out"). Some opt-outs are only in
  // the value: DoubleClick's is "id=OPT_OUT", and NAI members write similar ones.
  const KEEP = [/opt.?out/i, /disable/i, /do.?not.?track/i, /^usprivacy$/i, /^__gpp/i, /^_pk_ignore$/i, /^dnt$/i, /^__hs_opt_out$/i];
  const KEEP_VALUE = /opt.?out/i;
  // On a tracker's own domain, names that look like a login are left alone.
  const AUTH_LIKE = /(^|[_.-])(sess(ion)?|auth|token|login|csrf|xsrf|jwt|sso)([_.-]|$)|^__(Host|Secure)-/i;

  const any = (list, s) => list.some((re) => re.test(s));
  /** An opt-out, by name, or by a short value that says so ("OPT_OUT"). */
  const isKept = (name, value) => {
    const v = String(value ?? '');
    return any(KEEP, String(name ?? '')) || (v.length <= 40 && KEEP_VALUE.test(v));
  };

  /** What a site-storage entry holds, by its key: 'consent', 'tracking', or null (the site's own: keep). */
  function storageKind(key) {
    const k = String(key ?? '');
    if (!k || any(KEEP, k)) return null;
    if (any(CONSENT, k) || any(STORAGE_CONSENT, k)) return 'consent';
    if (any(TRACKING, k) || any(STORAGE_TRACKING, k)) return 'tracking';
    return null;
  }

  return Object.freeze({ TRACKING, CONSENT, SCOPED_TRACKING, GOOGLE_CONSENT, GOOGLE_SITE, AUTH_LIKE, any, isKept, storageKind });
})();
