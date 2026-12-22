/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Click-tracking redirects that carry their destination inside the link: a
 * social network's "you are leaving" hop, a search engine's click logger,
 * an affiliate network's click counter. Guard sends such a link straight to
 * its destination (lib/unwrap.js), so the redirector never sees the click.
 *
 *   hosts   host names; a rule also covers their subdomains
 *   path    what follows the host, as a regular expression (RE2: no
 *           lookarounds, no backreferences); the rest of the URL may follow
 *   param   query parameters that may hold the destination, in order
 *   decode  a format of its own:
 *             bing        "a1" + the destination in base64url
 *             yahoo       the destination in a "/RU=…/" path segment
 *             disqus      the destination with ":<hash>" appended
 *             cj          ?url=, or the destination at the end of the path
 *             partnerize  the destination in a "destination:…" path segment
 *             no-scheme   the destination without "https://"
 *
 * Left out on purpose: link scanners that guard against phishing and
 * malware (Outlook Safe Links, Proofpoint, Mimecast), and short links whose
 * destination is not in the link at all (t.co, lnkd.in, bit.ly).
 */
import { ENTITIES } from './entities.js';

const GOOGLE = ENTITIES.find((e) => e.name === 'Google').domains.filter((d) => d.startsWith('google.'));

export const REDIRECTORS = Object.freeze(
  [
    { id: 'facebook', name: 'Facebook', hosts: ['l.facebook.com', 'lm.facebook.com', 'l.messenger.com'], path: '/l\\.php\\?', param: ['u'] },
    { id: 'instagram', name: 'Instagram', hosts: ['l.instagram.com'], path: '/\\?', param: ['u'] },
    { id: 'threads', name: 'Threads', hosts: ['l.threads.net', 'l.threads.com'], path: '/\\?', param: ['u'] },
    { id: 'google', name: 'Google', hosts: GOOGLE, path: '/url\\?', param: ['url', 'q'] },
    { id: 'youtube', name: 'YouTube', hosts: ['youtube.com'], path: '/redirect\\?', param: ['q'] },
    { id: 'bing', name: 'Bing', hosts: ['bing.com'], path: '/ck/a\\?', param: ['u'], decode: 'bing' },
    { id: 'yahoo', name: 'Yahoo', hosts: ['r.search.yahoo.com'], path: '/.*/RU=[^/]+/', decode: 'yahoo' },
    { id: 'duckduckgo', name: 'DuckDuckGo', hosts: ['duckduckgo.com'], path: '/l/\\?', param: ['uddg'] },
    { id: 'reddit', name: 'Reddit', hosts: ['out.reddit.com'], path: '/[^/?]*\\?', param: ['url'] },
    { id: 'linkedin', name: 'LinkedIn', hosts: ['linkedin.com'], path: '/(redir/redirect|safety/go)/?\\?', param: ['url'] },
    { id: 'vk', name: 'VK', hosts: ['vk.com', 'vk.ru'], path: '/away\\.php\\?', param: ['to'] },
    { id: 'steam', name: 'Steam', hosts: ['steamcommunity.com'], path: '/linkfilter/?\\?', param: ['u', 'url'] },
    { id: 'slack', name: 'Slack', hosts: ['slack-redir.net'], path: '/link\\?', param: ['url'] },
    { id: 'medium', name: 'Medium', hosts: ['medium.com'], path: '/r/?\\?', param: ['url'] },
    { id: 'tiktok', name: 'TikTok', hosts: ['tiktok.com'], path: '/link/v2\\?', param: ['target'] },
    { id: 'tumblr', name: 'Tumblr', hosts: ['t.umblr.com'], path: '/redirect\\?', param: ['z'] },
    { id: 'disqus', name: 'Disqus', hosts: ['disq.us'], path: '/url\\?', param: ['url'], decode: 'disqus' },
    // Affiliate networks: the shop is reached without the network's click cookie.
    { id: 'skimlinks', name: 'Skimlinks', hosts: ['go.skimresources.com'], path: '/?\\?', param: ['url'] },
    { id: 'sovrn', name: 'Sovrn', hosts: ['redirect.viglink.com'], path: '/?\\?', param: ['u'] },
    { id: 'awin', name: 'Awin', hosts: ['awin1.com'], path: '/(cread|pclick)\\.php\\?', param: ['ued', 'p'] },
    {
      id: 'cj',
      name: 'CJ',
      hosts: ['anrdoezrs.net', 'dpbolvw.net', 'jdoqocy.com', 'kqzyfj.com', 'tkqlhce.com'],
      path: '/(click-[0-9]+-[0-9]+\\?|links/[0-9]+/type/dlg/)',
      param: ['url'],
      decode: 'cj',
    },
    { id: 'rakuten', name: 'Rakuten Advertising', hosts: ['click.linksynergy.com'], path: '/(deeplink|link|fs-bin/click)\\?', param: ['murl', 'RD_PARM1'] },
    { id: 'shareasale', name: 'ShareASale', hosts: ['shareasale.com'], path: '/r\\.cfm\\?', param: ['urllink'], decode: 'no-scheme' },
    { id: 'impact', name: 'Impact', hosts: ['sjv.io', 'pxf.io', '7eer.net', 'evyy.net'], path: '/c/[^?]*\\?', param: ['u'] },
    { id: 'partnerize', name: 'Partnerize', hosts: ['prf.hn'], path: '/click/.*destination:', decode: 'partnerize' },
  ].map((r) => Object.freeze({ ...r, hosts: Object.freeze(r.hosts), param: Object.freeze(r.param ?? []) })),
);
