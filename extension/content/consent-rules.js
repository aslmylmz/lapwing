/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Known consent-management platforms. Each rule says how to *reject*:
 *   detect    selector proving the CMP's banner exists on the page
 *   visible   selector that must be visible before acting (default: detect)
 *   reject    selectors of a direct "Reject all" / "Only necessary" button
 *   rejectText  candidate buttons, filtered by their wording (multilingual)
 *   settings  two-step fallback: open preferences, untick optional
 *             purposes, save the selection
 *   api       name of a CMP JavaScript API handled by consent-main.js
 *   shadow    host element whose open shadow root holds the banner
 *   frame     only run inside frames whose hostname matches this regexp
 *   host      only run on pages whose hostname matches this regexp
 * The engine never clicks anything worded like "Accept" / "Agree", even
 * when a rule's selector points at it.
 */
globalThis.__tmnConsentRules = [
  {
    id: 'onetrust',
    name: 'OneTrust',
    detect: '#onetrust-banner-sdk, #onetrust-consent-sdk',
    visible: '#onetrust-banner-sdk, #onetrust-pc-sdk',
    reject: ['#onetrust-reject-all-handler', '.ot-pc-refuse-all-handler'],
    settings: {
      open: '#onetrust-pc-btn-handler',
      panel: '#onetrust-pc-sdk',
      reject: ['.ot-pc-refuse-all-handler'],
      toggles: '#onetrust-pc-sdk input[type="checkbox"]:checked:not(:disabled)',
      save: ['.save-preference-btn-handler'],
    },
    api: 'onetrust',
  },
  {
    id: 'cookiebot',
    name: 'Cookiebot',
    detect: '#CybotCookiebotDialog',
    reject: ['#CybotCookiebotDialogBodyButtonDecline', '#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll'],
    settings: {
      open: '#CybotCookiebotDialogNavDetails, #CybotCookiebotDialogBodyLevelButtonCustomize',
      panel: '#CybotCookiebotDialog',
      toggles: '#CybotCookiebotDialog input[type="checkbox"]:checked:not(:disabled)',
      save: ['#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowallSelection', '#CybotCookiebotDialogBodyButtonAcceptSelected'],
    },
    api: 'cookiebot',
  },
  {
    id: 'didomi',
    name: 'Didomi',
    detect: '#didomi-host, #didomi-notice, .didomi-popup-container',
    visible: '#didomi-notice, .didomi-popup-container',
    reject: ['#didomi-notice-disagree-button', '.didomi-continue-without-agreeing', '#didomi-radio-option-disagree-to-all'],
    api: 'didomi',
  },
  {
    id: 'usercentrics',
    name: 'Usercentrics',
    shadow: '#usercentrics-root, #usercentrics-cmp-ui',
    detect: '#usercentrics-root, #usercentrics-cmp-ui',
    reject: ['[data-testid="uc-deny-all-button"]', 'button[data-action-type="deny"]', '#deny'],
    api: 'usercentrics',
  },
  {
    id: 'quantcast',
    name: 'InMobi Choice',
    detect: '.qc-cmp2-container, #qc-cmp2-container',
    visible: '.qc-cmp2-summary-buttons, .qc-cmp2-footer',
    rejectText: '.qc-cmp2-summary-buttons button, .qc-cmp2-footer button',
  },
  {
    id: 'sourcepoint',
    name: 'Sourcepoint',
    frame: '(^|\\.)privacy-mgmt\\.com$|(^|\\.)sp-prod\\.net$|sourcepoint',
    detect: '.message-container, .message, [class*="message-component"]',
    reject: ['button.sp_choice_type_13', 'button[title="Reject All"]', 'button[aria-label="Reject All"]'],
    rejectText: 'button.message-component, button[title], [role="button"]',
  },
  {
    id: 'trustarc',
    name: 'TrustArc',
    detect: '#truste-consent-track, #truste-consent-content',
    reject: ['#truste-consent-required'],
  },
  { id: 'osano', name: 'Osano', detect: '.osano-cm-window, .osano-cm-dialog', reject: ['.osano-cm-denyAll', '.osano-cm-deny'] },
  { id: 'complianz', name: 'Complianz', detect: '#cmplz-cookiebanner-container, .cmplz-cookiebanner', reject: ['.cmplz-deny'] },
  { id: 'cookieyes', name: 'CookieYes', detect: '.cky-consent-container', reject: ['.cky-btn-reject'] },
  {
    id: 'cookielawinfo',
    name: 'CookieLawInfo',
    detect: '#cookie-law-info-bar, .cli-bar-container',
    reject: ['#cookie_action_close_header_reject', '.cli_action_button[data-cli_action="reject"]'],
  },
  { id: 'termly', name: 'Termly', detect: '[data-tid="banner-decline"]', reject: ['[data-tid="banner-decline"]'] },
  { id: 'iubenda', name: 'iubenda', detect: '#iubenda-cs-banner', reject: ['.iubenda-cs-reject-btn'] },
  { id: 'klaro', name: 'Klaro', detect: '.klaro .cookie-notice, .klaro .cookie-modal', reject: ['.cm-btn-decline', '.cn-decline'] },
  {
    id: 'fundingchoices',
    name: 'Google Funding Choices',
    detect: '.fc-consent-root',
    reject: ['.fc-cta-do-not-consent'],
    settings: {
      open: '.fc-cta-manage-options',
      panel: '.fc-dialog-container, .fc-consent-root',
      toggles: '.fc-consent-root input[type="checkbox"]:checked:not(:disabled)',
      save: ['.fc-confirm-choices'],
    },
  },
  { id: 'axeptio', name: 'Axeptio', detect: '#axeptio_overlay', reject: ['#axeptio_btn_dismiss'] },
  { id: 'borlabs', name: 'Borlabs Cookie', detect: '#BorlabsCookieBox, ._brlbs-box', reject: ['[data-cookie-refuse]', '._brlbs-refuse-btn a', 'a._brlbs-btn-refuse'] },
  { id: 'consentmanager', name: 'consentmanager', detect: '#cmpbox, .cmpboxBG', reject: ['.cmpboxbtnno', 'a.cmpboxbtn.cmpboxbtnno'], api: 'consentmanager' },
  { id: 'cookiescript', name: 'Cookie Script', detect: '#cookiescript_injected', reject: ['#cookiescript_reject'] },
  { id: 'cookiefirst', name: 'CookieFirst', detect: '[data-cookiefirst-action]', reject: ['[data-cookiefirst-action="reject"]'] },
  { id: 'civic', name: 'Civic Cookie Control', detect: '#ccc, #ccc-notify', reject: ['#ccc-reject-settings', '#ccc-notify-reject'] },
  { id: 'moove', name: 'Moove GDPR', detect: '#moove_gdpr_cookie_info_bar', reject: ['.moove-gdpr-infobar-reject-btn'] },
  { id: 'hubspot', name: 'HubSpot', detect: '#hs-eu-cookie-confirmation', reject: ['#hs-eu-decline-button'] },
  { id: 'shopify', name: 'Shopify', detect: '#shopify-pc__banner', reject: ['#shopify-pc__banner__btn-decline'] },
  { id: 'evidon', name: 'Evidon', detect: '#_evidon_banner', reject: ['#_evidon-decline-button'] },
  { id: 'cookiehub', name: 'CookieHub', detect: '.ch2-container', reject: ['.ch2-deny-all-btn'] },
  { id: 'wix', name: 'Wix', detect: '[data-hook="consent-banner-root"]', reject: ['[data-hook="consent-banner-decline-button"]'] },
  { id: 'cookienotice', name: 'Cookie Notice', detect: '#cookie-notice', reject: ['#cn-refuse-cookie'] },
  { id: 'stackexchange', name: 'Stack Exchange', detect: '.js-consent-banner', reject: ['.js-reject-cookies'] },
  { id: 'amazon', name: 'Amazon', host: '(^|\\.)amazon\\.', detect: '#sp-cc', reject: ['#sp-cc-rejectall-link'] },
  {
    id: 'google',
    name: 'Google',
    host: '(^|\\.)(google|youtube)\\.[a-z.]+$|^consent\\.(google|youtube)\\.[a-z.]+$',
    detect: 'form[action*="consent."], [aria-modal="true"] form, #CXQnmb, .VDity',
    rejectText: 'form[action*="consent."] button, form[action*="consent."] input[type="submit"], [aria-modal="true"] button, #CXQnmb button',
  },
  { id: 'bing', name: 'Microsoft Bing', host: '(^|\\.)bing\\.com$', detect: '#bnp_container, #bnp_cookie_banner', reject: ['#bnp_btn_reject'] },
  { id: 'microsoft', name: 'Microsoft', detect: '#wcpConsentBannerCtrl', rejectText: '#wcpConsentBannerCtrl button' },
  {
    id: 'yahoo',
    name: 'Yahoo',
    host: '(^|\\.)yahoo\\.com$|^guce\\.|^consent\\.',
    detect: '.consent-form, #consent-page, form.consent-form',
    reject: ['button.reject-all', 'button[name="reject"]'],
  },
  {
    id: 'facebook',
    name: 'Meta',
    host: '(^|\\.)(facebook|instagram|threads)\\.(com|net)$',
    detect: '[data-cookiebanner]',
    reject: ['[data-cookiebanner="accept_only_essential_button"]'],
    rejectText: '[role="dialog"] [role="button"], [role="dialog"] button',
  },
  { id: 'linkedin', name: 'LinkedIn', host: '(^|\\.)linkedin\\.com$', detect: '[type="COOKIE_CONSENT"], .artdeco-global-alert', reject: ['button[action-type="DENY"]'] },
  { id: 'reddit', name: 'Reddit', shadow: 'reddit-cookie-banner', detect: 'reddit-cookie-banner', rejectText: 'button' },
  { id: 'tiktok', name: 'TikTok', shadow: 'tiktok-cookie-banner', detect: 'tiktok-cookie-banner', rejectText: 'button' },
];
