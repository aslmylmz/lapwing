# Changelog

## 1.0.1 (2027-01-01)

The extension itself is the same as in 1.0.0.

- An optional [signed Chromium package](docs/signed-releases.md) with browser-managed updates from GitHub Releases. The Chromium and Firefox ZIPs stay the same.
- Privacy Badger's lists, ready to load in Settings › Guard › Your lists: a block list and a cookie list, in `extras/privacy-badger/`. They come from EFF's Privacy Badger, keep its license (GNU GPL, version 3 or later) and are not part of the extension. `npm run lists:privacy-badger` rebuilds them from EFF's current data.

## 1.0.0 (2026-12-22)

The first release under the name Lapwing. Lapwing is a rewrite of TrackMeNot 0.10.2 (2017), by Daniel C. Howe and Helen Nissenbaum, for today's browsers. It keeps TrackMeNot's idea, hiding your real searches among decoys, and its license, the GNU GPL, version 2. The code is new.

### New compared with TrackMeNot

**Browsers**
- Manifest V3, for Chrome, Edge and Brave 121 or later, and Firefox 128 or later. Current Chrome no longer runs TrackMeNot's Manifest V2.

**Decoys**
- Research sessions of 3 to 5 queries from a persona, from broad to specific, instead of single queries from news feeds. 8 personas are built in, and you can add your own.
- Queries typed into the engine's own search box through the browser's own editing, with occasional corrected typos. 1 or 2 organic results opened, read and scrolled, then back.
- Bursts and quiet spells, a daily rhythm, caps per hour and per day. Rarer when you are idle, none while the screen is locked.
- Decoy visits removed from history and kept out of form suggestions. A muted tab in a grey group, or a minimised window. The tab is yours the moment you touch it.
- Sensitive topics kept out, signed-in social sites avoided, a pause after a CAPTCHA, which is never solved.
- Optional, off by default: rewording by a model on your own computer, over loopback only; and "Genuine clicks and keys" in Chrome, Edge and Brave.

**Guard**, for your own browsing
- Tracker blocking in five categories, with harmless stand-ins for Google Analytics and Tag Manager.
- Cookie banners refused on 38 consent platforms and in 14 languages. Never Accept. Banners that offer no way to refuse are hidden.
- "Wipe tracking cookies", once or on a schedule.
- Your own lists of domains to block or to load without cookies.
- Global Privacy Control, tracking parameters removed, click-tracking redirects skipped, and disguised trackers blocked in Firefox.

**Google's own tracking**
- 8 Google tracking settings turned off on Google's own pages, with a guided way back. Nothing is deleted.
- The browser's own ad and tracking switches turned off, in Chromium browsers.

**Dashboard and tests**
- Counts, topic diversity, blocked requests per page, and an activity log that explains every early stop.
- 193 unit tests, and offline end-to-end runs in Chrome and Firefox.
