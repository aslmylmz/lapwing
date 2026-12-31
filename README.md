<p align="center"><img src="brand/banner.png" alt="Lapwing. A cartoon lapwing, one wing dropped as if broken, cries out beside its nest of three eggs. Lead them away from what matters." width="100%"></p>

# Lapwing

**Lead them away from what matters.**

Lapwing is a browser extension that hides your real searches in a crowd of believable decoy research sessions. It also protects the browsing you do yourself: it blocks trackers, refuses cookie banners and can turn off the tracking settings in your Google Account. Everything runs on your computer.

It is an independent rebuild of [TrackMeNot](https://www.cs.nyu.edu/trackmenot/) (2006) for today's browsers, with much more built on top. It is not affiliated with or endorsed by the original authors.

Why the name: a lapwing protects its nest by pretending to have a broken wing, so that intruders follow it away from the eggs. Lapwing does the same for your searches.

Version 1.0.0, for Chrome, Edge and Brave 121 or later, and Firefox 128 or later. Free and open source under the GNU GPL, version 2.

## Screenshots

<p>
  <img src="docs/screenshots/popup-decoys-light.png" alt="The popup's Decoys view: the current persona, the next and last session, the burst intensity, the totals so far and the topic diversity." width="270">
  &nbsp;
  <img src="docs/screenshots/popup-guard-dark.png" alt="The popup's Guard view, in dark mode: requests blocked on this page by category, and the cookie banner result." width="270">
</p>

<img src="docs/screenshots/options-light.png" alt="Lapwing's Settings page on a fresh install: the welcome card and the decoy settings." width="820">

The screenshots use test data from the offline mock server that the end-to-end tests run against.

## What's new compared with TrackMeNot

| | TrackMeNot 0.10.2 (2017) | Lapwing 1.0 |
|---|---|---|
| Browsers | Manifest V2, which current Chrome no longer runs | Manifest V3: Chrome, Edge and Brave 121+, Firefox 128+ |
| Decoy queries | Single queries built from words in news feeds (Techmeme, Slashdot, New York Times by default) and keyword lists, at a set rate | Research sessions of 3 to 5 queries from a persona (8 built in, or your own), from broad to specific |
| How a search is made | By default a request in the background. In an optional tab mode, typed into the search box with scripted key presses, then one of the first ten results clicked by script | Typed into the engine's own search box through the browser's own editing, with occasional corrected typos; 1 or 2 organic results opened, read and scrolled, then back; never ads, downloads or sponsored links |
| Timing | A steady rate, with bursts after your own searches | Bursts and quiet spells, a daily rhythm, caps per hour and day, rarer when you are idle, none when the screen is locked |
| Leaves no mess | Not handled | Decoy visits removed from history and kept out of form suggestions; a muted, grouped tab or a minimised window; the tab is yours the moment you touch it |
| Plays fair | A keyword blacklist | Sensitive topics kept out, signed-in social sites avoided, backs off on CAPTCHAs and never solves them |
| Tracker blocking | No | Five categories, harmless analytics stand-ins, Global Privacy Control, tracking parameters, click-tracking redirects, your own lists, disguised trackers in Firefox |
| Cookie banners | No | Refuses on 38 consent platforms and in 14 languages, never accepts, hides banners that offer no refusal, wipes tracking cookies |
| Google account | No | Turns off 8 Google tracking settings, with a guided way back |
| Browser settings | No | Turns off the browser's own ad and tracking switches (Chromium) |
| Local AI | No | Optional rewording by a model on your own computer, loopback only |
| Dashboard | A query log | Counts, topic diversity, blocked requests per page, a log that explains every early stop |
| Tests | None | 197 unit tests and offline end-to-end runs in Chrome and Firefox |

## What it does

Lapwing has three parts. [How Lapwing works](docs/how-it-works.md) describes each one in full.

### Decoys

TrackMeNot sent single keyword queries on a timer, which engines can filter out. Lapwing's decoys look like a person researching a topic.

- **Sessions, not single queries.** Each session is 3 to 5 queries from one persona, from broad questions to comparisons to long-tail details. There are 8 built-in personas, from a home espresso enthusiast to an amateur astronomer, and you can add your own.
- **Typed and read like a person.** Queries are typed into the engine's own search box, through the browser's own editing, with an occasional typo that is then corrected. The session opens 1 or 2 organic results, reads each for 8 to 45 seconds while scrolling, and goes back.
- **Human timing.** Sessions come in bursts with quiet spells, follow a daily rhythm and stay within caps per hour and per day. They become much rarer when you are idle and stop while the screen is locked.
- **Out of your way.** Decoys run in a muted background tab in a grey "decoy" tab group, or in a minimised window. Their visits are removed from your history and kept out of your form suggestions. The moment you click, type or scroll in the decoy tab, it is yours.
- **Optional extras, off by default.** A language model on your own computer can reword each query so it reads less like a template. In Chrome, Edge and Brave, "Genuine clicks and keys" has the browser itself make the clicks and key presses on search pages.
- **Guardrails.** Decoys never click ads, sponsored results, downloads, PDFs or next-page links. They avoid sites where a signed-in visit is visible to others, keep sensitive topics out of their queries, and stop using an engine for a while after a CAPTCHA. They never try to solve one.

### Guard

Guard protects the browsing you do yourself.

- **Tracker blocking** in five categories: ads, analytics, social, session replay and fingerprinting. Google Analytics and Tag Manager get a harmless stand-in, so pages that wait for them keep working.
- **Cookie banners refused.** Guard knows 38 consent platforms and reads banners in 14 languages. It refuses as much as each banner allows and never clicks Accept. A banner that offers no way to refuse is hidden, and hiding is not consent: the site gets no answer.
- **Wipe tracking cookies.** One button removes what earlier "Accept all" clicks left behind, on every site. Sign-in cookies stay. It can also run every day, week or month.
- **Your own lists** of domains to block, or to load without cookies. Privacy Badger's lists are ready to load from [extras/privacy-badger/](extras/privacy-badger/README.md).
- **More:** Global Privacy Control on every request, tracking parameters removed from the pages you open, click-tracking redirects skipped, and, in Firefox, trackers disguised as a site's own subdomains blocked.
- **A per-site switch** for any site that breaks.

### Google's own tracking

Guard stops Google's trackers on other sites. What you do on Google itself is recorded in your Google Account, mostly by settings that are on from the start. Settings › Google turns 8 of them off: Search Services History, Search personalization, Web & App Activity, YouTube History, Timeline, personalized ads, personalized ads on partner sites, and your name and photo in ads.

Google offers no other way to change these, so Lapwing opens Google's own pages in a tab in front of you and presses "Turn off" there, as you would. It reads each setting before it presses anything, presses only labels it knows, and never deletes what Google has saved. It never runs on accounts.google.com, the page where you type your password. "Put back" takes you to each setting it turned off, and you press "Turn on" yourself.

In Chrome, Edge and Brave, the same page can also turn off the browser's own ad and tracking switches.

## The privacy promise

- **Your searches and settings stay on your computer.** Decoys visit real sites and you can ask Lapwing to visit Google's settings pages. In Firefox, lookups for disguised trackers go to the resolver Firefox already uses. With the signed CRX only, the browser checks GitHub for updates.
- **No calls home.** Queries are made on your computer from templates and Markov chains. No analytics, no telemetry, no remote AI and no remote rule updates. A unit test scans the code for network calls.
- **The optional model stays on your computer.** Only addresses on this computer are accepted. Anything else is refused before a request is made.
- **Never Accept, never an ad.** Lapwing never clicks Accept on a cookie banner, and decoys never click an ad.
- **Nothing in your Google account is deleted,** and there is a guided way back.

[PRIVACY.md](PRIVACY.md) has the details.

## Install

**Chrome, Edge, Brave and other Chromium browsers (version 121 or later)**

**Signed CRX (where supported).** If the [latest release](https://github.com/aslmylmz/lapwing/releases/latest) includes a `.crx`, right-click it and choose **Save link as…**. After a normal click, Chrome and Chromium may reject the file and delete it. Then open your browser's Extensions page, turn on Developer mode and drag the file onto the page. The browser can then update Lapwing without an unpacked folder. See [where this has been tested](docs/signed-releases.md#browser-check). Chrome and Brave turn it off on Windows and macOS. Use the ZIP there, and in any other browser that refuses it.

**Already using an unpacked copy?** The CRX is a separate installation. Your settings won't move across automatically. Don't run both copies together or remove the old one before noting any settings and lists you want to keep.

**ZIP (manual updates).**

1. Download the Chromium ZIP (`lapwing-chrome-<version>.zip`) from the [latest release](https://github.com/aslmylmz/lapwing/releases/latest) and unzip it. Or build it yourself: `npm run build` makes `dist/chrome`. It needs Node 20 or later and nothing else.
2. Open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and select the folder.

The browser lists "Access the page debugger backend" among the permissions. It is there for "Genuine clicks and keys" and goes unused while that is off; browsers don't let an extension ask for it later. To do without it, delete the line `"debugger",` from `manifest.json` in the folder before you load it. Everything else works the same, and that switch disappears from Settings.

Keep the folder somewhere that isn't synced, so not on a Desktop kept in iCloud, say. The browser writes an index into the folder, and a sync service may duplicate it. After that the browser refuses to load the extension: "Cannot load extension with file or directory name _metadata". If that happens, delete the `_metadata` folder and load the extension again.

**Firefox (version 128 or later)**

Until Lapwing is signed by Mozilla, Firefox can only load it for one session. Unzip `lapwing-firefox-1.0.0.zip` from the [latest release](https://github.com/aslmylmz/lapwing/releases/latest), or build it with `npm run build`. Then open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and pick `manifest.json` in that folder.

**On first run,** a welcome page asks for access to websites. Guard is on from the start. Decoys stay off until you start them.

## Limits

Honest limits are part of a privacy tool.

- **Obfuscation is not anonymity.** An engine that sees your account, IP address and browser still learns a lot about you. Decoys add noise to that picture; they don't remove it.
- **Decoys can be detected.** A determined engine may still tell decoys apart statistically. Pages can also see that the decoy tab is in the background, and who made each event: the browser sets `isTrusted` to true for its own and to false for a script's, and no script can change that. Typed text and the search it sends are the browser's own. Clicks, key presses, wheel turns and pointer moves are made by the extension, so a page script that looks can tell. "Genuine clicks and keys" changes both on search pages, not on the sites decoys visit, and Firefox has nothing like it. Even then, how and when decoys search may give them away.
- **Blocking has gaps.** Blocking works by domain and path, so analytics that a site runs from its own servers, or passes through them, are not caught. Trackers disguised as the site's own subdomains are caught only in Firefox, and only when the alias leads to a service Guard knows. Brave's Shields catch those aliases themselves.
- **Leftovers in Chrome.** Chrome keeps the closed decoy tab in "Recently closed", and extensions cannot remove it there; Firefox can, and does. Downloads started by a decoy page would appear in your downloads list; decoys never click download links, but a page could start one by itself.
- **What the wipe misses.** IDs kept in IndexedDB, session storage or the cache stay, and so does a tracking cookie or storage entry under a name Guard doesn't know. Site storage is cleaned only on sites you open within 30 days of a wipe.
- **Turning off Google's settings is not being unknown to Google.** With them off, Google says it no longer saves that activity in your account or uses it to personalize. It still receives your requests, and its servers log them. What was saved before stays until you delete it in My Activity. Decoy searches no longer show up there either. The button works on the account you signed in to first, and it depends on how Google's pages look: when they change, it hands that setting over to you.
- **Redirects Guard can't skip.** Short links (t.co, bit.ly, lnkd.in) and the click trackers in newsletters keep their destination on the server, so they still go through. An affiliate link opened directly earns its publisher no commission.
- **Hidden banners.** A site whose banner was hidden got no answer, so it may keep asking on every visit, and some sites hold back content until you accept (an embedded video, say). Show the banner from the popup if you want to answer it. Hiding has limits: a wall inside a closed shadow root, or one that rebuilds itself after the first 20 seconds of a page, stays.
- **Your lists are domain-wide.** A blocked domain is blocked on every other site, including things you use there: a sign-in button, a payment form, comments, an embedded player. If a site breaks, turn protection off for it in the popup, or move the host it needs to the cookie list.
- **Cookie-banner result in Firefox.** Chrome identifies each page, so the popup shows the banner result for the exact page. Firefox does not, so there the result may come from an earlier page on the same site.

## Development

```sh
npm test             # 197 unit tests (node:test, no dependencies)
npm run check        # the rules are up to date, then the unit tests
npm run rules        # regenerate rules/*.json from data/trackers.js
npm run build        # dist/chrome, dist/firefox and two reproducible zips
npm run e2e          # end-to-end run in headless Chrome, about 10 minutes
npm run e2e:firefox  # end-to-end run in headless Firefox
npm run lists:privacy-badger  # rebuild extras/privacy-badger/ from EFF's current data
```

The end-to-end runs never reach a real site: a local mock server stands in for search engines, sites, trackers and cookie banners. Run them one at a time. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to contribute and the rules every change must keep. [How Lapwing works](docs/how-it-works.md) maps the code and lists what the end-to-end runs check.

## Credits and license

[TrackMeNot](https://www.cs.nyu.edu/trackmenot/) was created by Daniel C. Howe and Helen Nissenbaum and first released in August 2006. Vincent Toubiana ported it to Chrome and maintained it. The original code is at [vtoubiana/TrackMeNot](https://github.com/vtoubiana/TrackMeNot) (Firefox), whose repository says the project is no longer maintained, and [vtoubiana/TrackMeNot-Chrome](https://github.com/vtoubiana/TrackMeNot-Chrome) (Chrome).

Lapwing is made by Ahmet Selim Yılmaz. It is a rewrite that keeps TrackMeNot's idea. It is not affiliated with or endorsed by the original authors.

Licensed under the GNU General Public License, version 2 only (see [LICENSE](LICENSE)).

The optional lists in [extras/privacy-badger/](extras/privacy-badger/README.md) come from [Privacy Badger](https://privacybadger.org), by the Electronic Frontier Foundation, under the GNU GPL, version 3 or later. They are kept apart from the extension, which never loads them by itself.

`extension/data/cname-trackers.js` is generated from AdGuard's [CNAME-cloaked trackers list](https://github.com/AdguardTeam/cname-trackers), copyright 2021 Adguard Software Ltd, under the MIT License; the file carries the full notice.

The logo, the colours and the animated scene are in [brand/](brand/README.md).
