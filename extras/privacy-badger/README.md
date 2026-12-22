# Privacy Badger's lists, for Lapwing

These two lists come from [Privacy Badger](https://privacybadger.org), the tracker blocker made by the [Electronic Frontier Foundation](https://www.eff.org) (EFF). Thank you to EFF and to everyone who works on Privacy Badger.

They are optional. Lapwing never loads them by itself.

| File | What it holds | Where it goes in Lapwing |
| --- | --- | --- |
| `block.txt` | Domains that Privacy Badger blocks from the start, a few thousand of them. Every day, EFF's crawler, Badger Sett, visits thousands of popular sites, and a domain that tracks people across 3 or more of them is blocked. | Block |
| `cookies.txt` | Several hundred hosts that Privacy Badger loads without cookies instead of blocking, because blocking them breaks sites: sign-in, CAPTCHAs, maps, video, payments. | Strip cookies |

## How to use them

1. In Lapwing, open Settings › Guard › Your lists.
2. Put `block.txt` in **Block** and `cookies.txt` in **Strip cookies**. Paste them or load the files.
3. Press **Save lists**.

Load both. Without the cookie list, the block list would also block things like Google's sign-in and CAPTCHAs on other sites.

## Before you load them

- **Embedded players stay blank.** When Privacy Badger blocks an embedded player, it puts a button in its place that loads it on request. Lapwing has no such button, so players from these companies won't show on other sites: Spotify, SoundCloud, Twitch, X, Instagram, TikTok and others. To keep one, add its host to **Strip cookies**: it then loads without cookies. For Spotify, that is `open.spotify.com`. You can also turn protection off for one site in Lapwing's popup.
- **They are a snapshot.** EFF updates this data with new versions of Privacy Badger. To rebuild the files from EFF's current data, run `npm run lists:privacy-badger`.

## How they are built

`tools/privacy-badger-lists.mjs` reads two files from [Privacy Badger's repository](https://github.com/EFForg/privacybadger/tree/master/src/data), the way Privacy Badger reads them:

- `seed.json`, its pre-trained data. A domain is blocked if the data marks it blocked, or if it was seen tracking on 3 or more sites. Domains that follow EFF's Do Not Track policy are left out.
- `pbconfig.json`, which holds the cookie list (Privacy Badger calls it the yellowlist). A host there loads without cookies when the data marks it that way, or when it sits inside a blocked domain (accounts.google.com in google.com).

## License

The lists are EFF's work. They are licensed under the GNU General Public License, version 3 or later (see [COPYING](COPYING)), and copyright the Electronic Frontier Foundation and Privacy Badger's contributors.

Lapwing itself is licensed under the GNU GPL, version 2 only. That is why the lists sit in this folder, apart from the extension: they are not built into it, not part of its downloads, and not turned on by default.
