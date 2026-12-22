/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Tracking services that sites set up under their own names (a DNS alias,
 * CNAME, from a subdomain of the site to the service), for lib/uncloak.js.
 * A request to smetrics.shop.example passes for the shop's own; the alias
 * says it goes to shop.example.sc.omtrdc.net, which is Adobe's analytics.
 *
 * Only services whose aliased hosts collect tracking data. Left out on
 * purpose: marketing suites whose aliased hosts also serve the site's own
 * landing pages and forms (Pardot, Act-On, HubSpot), and hosting and CDNs
 * (a site's own subdomain on Cloudflare or Akamai is not tracking).
 *
 * Hand-picked. Canonical names are also checked against AdGuard's list
 * (data/cname-trackers.js, imported), the blocking lists in data/trackers.js
 * and the user's block list. Where this list and AdGuard's both cover a
 * domain, the name here is the one the popup shows.
 */

export const CLOAKING_TRACKERS = Object.freeze([
  { vendor: 'Adobe', category: 'analytics', domains: ['omtrdc.net', '2o7.net', 'adobedc.net'] },
  { vendor: 'Adobe Audience Manager', category: 'ads', domains: ['demdex.net'] },
  { vendor: 'AT Internet (Piano)', category: 'analytics', domains: ['at-o.net', 'ati-host.net', 'xiti.com'] },
  { vendor: 'Eulerian', category: 'analytics', domains: ['eulerian.net'] },
  { vendor: 'Mapp (Webtrekk)', category: 'analytics', domains: ['wt-eu02.net', 'webtrekk.net', 'wt-safetag.com'] },
  { vendor: 'Commanders Act', category: 'analytics', domains: ['commander1.com', 'tagcommander.com'] },
  { vendor: 'Oracle Eloqua', category: 'analytics', domains: ['t.eloqua.com'] },
  { vendor: 'Tealium', category: 'analytics', domains: ['tealiumiq.com'] },
  { vendor: 'Snowplow', category: 'analytics', domains: ['snplow.net'] },
  { vendor: 'TraceDock', category: 'analytics', domains: ['tracedock.com'] },
  { vendor: 'Criteo', category: 'ads', domains: ['dnsdelegation.io'] },
  { vendor: 'Keyade', category: 'ads', domains: ['k.keyade.com'] },
  { vendor: 'Wizaly', category: 'ads', domains: ['wizaly.com'] },
].map((entry) => Object.freeze({ ...entry, domains: Object.freeze(entry.domains) })));
