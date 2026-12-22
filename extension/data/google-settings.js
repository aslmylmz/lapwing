/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Google's own tracking settings, for "Turn off Google's tracking"
 * (lib/googleOff.js, content/google-settings.js, Settings › Google).
 *
 * Addresses, names and effects are from Google's help pages, read on
 * 2026-12-19: support.google.com/accounts/answer/54068 (Web & App Activity),
 * /3118687 (Timeline), /3403513 (shared endorsements), /465 (deleting),
 * support.google.com/websearch/answer/17025248 and /17026260 (Search
 * services), support.google.com/youtube/answer/95725 (YouTube History),
 * support.google.com/My-Ad-Center-Help/answer/12155656 (ads).
 *
 * `names`: how the page itself may title the setting, so the switch that
 * belongs to it can be told from its neighbours. `newer`: Google is still
 * rolling this one out, so an account may not have it.
 */

/** The only hosts where the helper script may run. Never accounts.google.com, where passwords are typed. */
export const GOOGLE_HOSTS = Object.freeze([
  'myactivity.google.com',
  'myaccount.google.com',
  'myadcenter.google.com',
  'adssettings.google.com',
  'www.google.com',
]);

const list = (items) => Object.freeze(items.map((item) => Object.freeze(item)));

/** In the Google Account. Every one of them can be off with Google's services still working. */
export const ACCOUNT_SETTINGS = list([
  {
    id: 'search',
    name: 'Search Services History',
    names: ['Search Services History', 'Arama Hizmetleri Geçmişi'],
    url: 'https://myactivity.google.com/search-services/settings',
    newer: true,
    what: 'What you search for and do in Search, Maps, Shopping and similar services.',
    cost: 'Past searches stop coming up as suggestions.',
  },
  {
    id: 'personal',
    name: 'Search personalization',
    names: ['Search Services Personalization', 'Personalized Recommendations', 'Search personalization'],
    url: 'https://www.google.com/search-personalization',
    newer: true,
    what: 'Uses your activity to choose results, news and AI answers for you.',
    cost: 'Results and feeds stop following your interests.',
  },
  {
    id: 'waa',
    name: 'Web & App Activity',
    names: ['Web & App Activity', 'Web ve Uygulama Etkinliği'],
    url: 'https://myactivity.google.com/personalization/settings/waa',
    what: 'What you do in Google’s other services and, with Chrome sync on, the sites you visit.',
    cost: 'Suggestions get more general, and some Google Assistant features have less to go on.',
  },
  {
    id: 'youtube',
    name: 'YouTube History',
    names: ['YouTube History', 'YouTube Geçmişi'],
    url: 'https://myactivity.google.com/product/youtube/controls',
    what: 'Every video you watch and search for.',
    cost: 'YouTube’s home page may stop suggesting videos. Search and subscriptions still work.',
  },
  {
    id: 'timeline',
    name: 'Timeline (where you have been)',
    names: ['Timeline', 'Location History', 'Zaman Çizelgesi'],
    url: 'https://myaccount.google.com/activitycontrols/location',
    what: 'The places you go with your phone.',
    cost: 'Maps stops keeping a diary of your trips. Navigation, location sharing and Find Hub still work.',
  },
  {
    id: 'ads',
    name: 'Personalized ads',
    names: ['Personalized ads'],
    url: 'https://myadcenter.google.com/home',
    what: 'Uses your activity to choose ads on Google, YouTube and partner sites.',
    cost: 'You see as many ads, not chosen for you. Topics and brands you picked in My Ad Center are forgotten.',
  },
  {
    id: 'partners',
    name: 'Personalized ads on partner sites',
    names: ['Get personalized ads when you visit sites that partner with Google', 'Personalized ads on partner sites & apps'],
    url: 'https://adssettings.google.com/partnerads',
    what: 'The same, for Google’s ads on other websites and apps.',
    cost: 'Nothing but the choice of ads changes.',
  },
  {
    id: 'endorsements',
    name: 'Your name and photo in ads',
    names: ['Shared endorsements', 'Based upon my activity, Google may show my'],
    url: 'https://myaccount.google.com/shared-endorsements',
    checkbox: true,
    what: 'Lets Google show your name, photo and reviews in ads.',
    cost: 'Nothing changes for you.',
  },
]);

/** What Google keeps about a browser that is not signed in. */
export const SIGNED_OUT_SETTINGS = list([
  {
    id: 'out-search',
    name: 'Search customization, without an account',
    names: ['Search customization'],
    url: 'https://www.google.com/history/optout',
    what: 'Searches made in this browser while signed out.',
    cost: 'Results stop following earlier searches.',
  },
  {
    id: 'out-ads',
    name: 'Personalized ads, without an account',
    names: ['Personalized ads on Google'],
    url: 'https://adssettings.google.com/anonymous',
    tabs: true, // Search, YouTube and Web, each with its own switch
    what: 'Ads chosen from what this browser does while signed out.',
    cost: 'Nothing but the choice of ads changes.',
  },
]);

/** Built into Chromium browsers (chrome.privacy; lib/browserPrivacy.js). */
export const BROWSER_SETTINGS = list([
  {
    id: 'topicsEnabled',
    area: 'websites',
    name: 'Ad topics',
    what: 'Chrome guesses your interests from the sites you visit and tells other sites.',
  },
  {
    id: 'fledgeEnabled',
    area: 'websites',
    name: 'Site-suggested ads',
    what: 'Sites you visit can have Chrome show you their ads elsewhere.',
  },
  {
    id: 'adMeasurementEnabled',
    area: 'websites',
    name: 'Ad measurement',
    what: 'Chrome reports to advertisers which ads led to a visit or a purchase.',
  },
  {
    id: 'hyperlinkAuditingEnabled',
    area: 'websites',
    name: 'Link-click pings',
    what: 'Tells a tracker which link you clicked as you leave a page.',
  },
  {
    id: 'alternateErrorPagesEnabled',
    area: 'services',
    name: 'Suggestions for addresses that fail',
    what: 'Sends the address to Google when a page cannot be found.',
  },
  {
    id: 'searchSuggestEnabled',
    area: 'services',
    name: 'Address-bar suggestions from your search engine',
    optional: true, // noticeable, so not ticked at first
    what: 'Sends what you type in the address bar, letter by letter. Without it, suggestions come only from your own history and bookmarks.',
  },
]);

/** Listed in Settings with the reason, and never switched off by the extension. */
export const LEFT_ALONE = list([
  {
    name: 'Gemini history',
    url: 'https://myactivity.google.com/product/gemini',
    why: 'Gemini stops keeping your chats, and most of its connected apps stop working.',
  },
  {
    name: 'Gmail “smart features”',
    url: 'https://mail.google.com/mail/u/0/#settings/general',
    why: 'Inbox tabs, Smart Compose and Smart Reply go away.',
  },
  {
    name: 'Apps and sites you sign in to with Google',
    url: 'https://myaccount.google.com/connections',
    why: 'Removing one can lock you out of it. Worth a look for any you no longer use.',
  },
  { name: 'Safe Browsing', why: 'It warns you about phishing and malware.' },
]);

/** Where what Google has already saved can be deleted (by you: the extension never deletes there). */
export const MY_ACTIVITY = 'https://myactivity.google.com/myactivity';

export const ALL_SETTINGS = Object.freeze([...ACCOUNT_SETTINGS, ...SIGNED_OUT_SETTINGS]);
export const settingById = (id) => ALL_SETTINGS.find((s) => s.id === id) ?? null;

/**
 * Match patterns for these pages. The cookie-banner scripts stay away from
 * them: a dialog about privacy there is not a cookie banner.
 */
export const SETTINGS_PAGES = Object.freeze([
  ...GOOGLE_HOSTS.filter((host) => host !== 'www.google.com').map((host) => `*://${host}/*`),
  ...ALL_SETTINGS.map((s) => new URL(s.url)).filter((u) => u.hostname === 'www.google.com').map((u) => `*://${u.hostname}${u.pathname}*`),
]);

/** The setting's page, in English where Google honours it: the wording the helper knows best. */
export function pageFor(setting) {
  const url = new URL(setting.url);
  url.searchParams.set('hl', 'en');
  return url.href;
}
