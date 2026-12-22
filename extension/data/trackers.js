/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Tracker lists for Guard. tools/gen-rules.mjs compiles these into the
 * static declarativeNetRequest rulesets in rules/*.json; edit here and
 * run `npm run rules`.
 *
 * Every block rule is third-party only (domainType: thirdParty) and never
 * applies to top-level navigations, so visiting e.g. hotjar.com directly
 * still works.
 *
 * Deliberately NOT blocked, because blocking them breaks sites or hurts
 * the user more than the tracking does:
 *   - consent-management platforms (OneTrust/cookielaw, Cookiebot,
 *     consensu.org, privacy-mgmt.com, Didomi...): the consent module needs
 *     them to *record the rejection*;
 *   - anti-fraud / bot defence (ThreatMetrix, iovation, PerimeterX,
 *     DataDome, reCAPTCHA, hCaptcha): logins and checkouts depend on them;
 *   - tag managers that ship site code (assets.adobedtm.com,
 *     tags.tiqcdn.com), A/B testing (cdn.optimizely.com, flicker and
 *     broken layouts) and embed SDKs (platform.twitter.com).
 * Google Tag Manager and Google Analytics are replaced by a no-op
 * surrogate (shims/ga.js) instead of being blocked outright, so sites
 * that wait for their callbacks keep working.
 */

export const TRACKERS = Object.freeze({
  ads: {
    label: 'Advertising',
    domains: [
      'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'adservice.google.com',
      'googletagservices.com', 'amazon-adsystem.com', 'adnxs.com', 'adsrvr.org', 'criteo.com',
      'criteo.net', 'taboola.com', 'outbrain.com', 'rubiconproject.com', 'pubmatic.com', 'openx.net',
      'casalemedia.com', 'indexww.com', 'media.net', 'yieldmo.com', 'sharethrough.com', '3lift.com',
      'triplelift.com', 'smartadserver.com', 'adform.net', 'bidswitch.net', 'mathtag.com', 'demdex.net',
      'everesttech.net', 'bluekai.com', 'krxd.net', 'rlcdn.com', 'id5-sync.com', 'crwdcntrl.net',
      'exelator.com', 'agkn.com', 'eyeota.net', 'tapad.com', 'quantserve.com', 'moatads.com',
      'doubleverify.com', 'adsafeprotected.com', 'serving-sys.com', 'teads.tv', 'gumgum.com',
      'spotxchange.com', 'springserve.com', 'lijit.com', 'zemanta.com', 'revcontent.com', 'mgid.com',
      'adroll.com', 'steelhousemedia.com', 'simpli.fi', 'contextweb.com', '33across.com',
      'ads.yahoo.com', 'advertising.com', 'bat.bing.com', 'adzerk.net', 'bidr.io', 'rfihub.com',
    ],
    filters: ['||adservice.google.', '||google.com/pagead/', '||google.com/ads/', '||google.com/ccm/collect'],
  },
  analytics: {
    label: 'Analytics',
    domains: [
      'google-analytics.com', 'analytics.google.com', 'googletagmanager.com', 'segment.io',
      'cdn.segment.com', 'api.segment.io', 'mixpanel.com', 'mxpnl.com', 'amplitude.com',
      'heapanalytics.com', 'kissmetrics.com', 'kissmetrics.io', 'woopra.com', 'chartbeat.com',
      'chartbeat.net', 'parsely.com', 'nr-data.net', 'js-agent.newrelic.com',
      'browser-intake-datadoghq.com', 'browser-intake-datadoghq.eu', 'stats.wp.com', 'pixel.wp.com',
      'statcounter.com', 'getclicky.com', 'matomo.cloud', 'plausible.io', 'usefathom.com',
      'simpleanalyticscdn.com', 'posthog.com', 'pendo.io', 'logx.optimizely.com', 'omtrdc.net',
      '2o7.net', 'tealiumiq.com', 'mc.yandex.ru', 'mc.yandex.com', 'hm.baidu.com',
      'scorecardresearch.com', 'imrworldwide.com', 'quantcount.com', 'hs-analytics.net',
      'hscollectedforms.net', 'track.hubspot.com', 'munchkin.marketo.net', 'mktoresp.com',
      'pi.pardot.com', 'appsflyer.com', 'adjust.com',
    ],
    filters: [],
  },
  social: {
    label: 'Social trackers',
    domains: [
      'connect.facebook.net', 'analytics.tiktok.com', 'snap.licdn.com', 'px.ads.linkedin.com',
      'ads-twitter.com', 'analytics.twitter.com', 'ct.pinterest.com', 'tr.snapchat.com',
      'sc-static.net', 'alb.reddit.com', 'q.quora.com', 'addthis.com', 'addthisedge.com',
      'sharethis.com',
    ],
    filters: ['||facebook.com/tr^', '||t.co/i/adsct', '||s.pinimg.com/ct/'],
  },
  replay: {
    label: 'Session recording',
    domains: [
      'hotjar.com', 'hotjar.io', 'clarity.ms', 'fullstory.com', 'mouseflow.com', 'crazyegg.com',
      'luckyorange.com', 'luckyorange.net', 'smartlook.com', 'smartlook.cloud', 'inspectlet.com',
      'logrocket.io', 'lr-ingest.io', 'quantummetric.com', 'contentsquare.net', 'contentsquare.com',
      'clicktale.net', 'decibelinsight.net', 'sessioncam.com',
    ],
    filters: [],
  },
  fingerprinting: {
    label: 'Fingerprinting',
    domains: ['fpjs.io', 'fpcdn.io', 'openfpcdn.io', 'fpjscdn.net'],
    filters: ['||cdn.jsdelivr.net/npm/@fingerprintjs/', '||unpkg.com/@fingerprintjs/'],
  },
});

/** Scripts replaced by a no-op surrogate rather than blocked. */
export const SURROGATES = Object.freeze([
  { filter: '||google-analytics.com/analytics.js', path: '/shims/ga.js' },
  { filter: '||google-analytics.com/ga.js', path: '/shims/ga.js' },
  { filter: '||googletagmanager.com/gtag/js', path: '/shims/ga.js' },
  { filter: '||googletagmanager.com/gtm.js', path: '/shims/ga.js' },
]);

/** Click identifiers and campaign tags removed from top-level navigations. */
export const TRACKING_PARAMS = Object.freeze([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'mc_eid', 'mc_cid',
  'igshid', 'yclid', '_hsenc', '_hsmi', 'mkt_tok', 'ttclid', 'twclid', 'li_fat_id', 'epik',
  'rb_clickid', 'oly_anon_id', 'oly_enc_id', 'vero_id', 'wickedid', '__s', 's_cid', 'ef_id',
  'irclickid', 'srsltid',
]);

/** Resource types understood by both Chrome and Firefox DNR. */
export const RESOURCE_TYPES = Object.freeze([
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'other',
]);
