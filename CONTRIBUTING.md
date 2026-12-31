# Contributing to Lapwing

Thank you for helping. Bug reports, broken sites, cookie banners Lapwing misses and pull requests are all welcome.

## Before you open an issue

- Say which browser you use, and its version, and which version of Lapwing.
- Name the site or the search engine, if there is one.
- **Never paste your real searches or your activity log unedited.** Remove anything personal first. A decoy query is fine to share; your own searches are not.
- Security problems go by email, not in an issue. See [SECURITY.md](SECURITY.md).

## Getting started

Lapwing has no dependencies. You need Node 20 or later. For the end-to-end runs you also need Chrome or Chromium, Firefox 138 or later, and `openssl`.

```sh
npm test             # unit tests, under a second
npm run check        # the rules are up to date, then the unit tests
npm run build        # dist/chrome, dist/firefox and two reproducible zips
npm run e2e          # headless Chrome, about 10 minutes
npm run e2e:firefox  # headless Firefox
```

- Set `CHROME_PATH` or `FIREFOX_PATH` if a browser isn't found.
- Run the two end-to-end suites one at a time, never together.
- Both build first, unless you pass `--no-build`. Both stay offline.
- `node tools/e2e/run.mjs --screenshots <dir>` also saves the screenshots used in the README.
- After changing `extension/data/trackers.js`, run `npm run rules` and commit the files it writes.

[How Lapwing works](docs/how-it-works.md) maps the code to what it does.

For the optional signed Chromium package, see [Signed releases](docs/signed-releases.md). Ordinary builds and tests need no key.

## Rules every change must keep

These were deliberate choices. A pull request that breaks one will not be merged, however useful it is otherwise.

**Making queries**

- It stays 100% local: templates, Markov chains, or an optional model on the user's own computer (Ollama, LM Studio, WebLLM, Transformers.js and the like).
- No remote or paid model APIs, ever. They would leak queries, IP addresses and metadata.
- No analytics, no telemetry and no remote rule updates.

**Decoys**

- They never click ads, sponsored results, downloads, PDFs or next-page links.
- They run at human-scale rates, within the caps.
- They back off on CAPTCHAs and never solve them.
- They never read or store the user's own searches. Bursts use only the engine and the time.
- They never automate Instagram or other social networks.

**Cookie banners**

- Never accept consent. Refuse, or hide an overlay that offers no way to refuse. Hiding is not consent.

**Google settings**

- Never run on accounts.google.com.
- Read a setting before pressing anything.
- Press only exact, known labels. Never press anything that deletes, agrees or turns something on. "OK" and "Next" only where nothing is being decided.
- Never delete saved activity.
- Work only in the tab the user's click opened.
- On the way back ("Put back"), press nothing at all. The user presses "Turn on".

**"Genuine clicks and keys"**

- Only on the search engines' own pages, never on the sites decoys visit, and never while the decoy tab is in front of the user.
- Only input and focus commands. Nothing is read from the page.

**Tests**

- Tests never send traffic to real sites. Everything goes to the local mock server.
- Don't change what a test expects just to make it pass. Fix the code, or explain in the pull request why the expectation was wrong.

## Good to know

- **Names in the code.** Guard was once called Shield, and Lapwing grew out of TrackMeNot. Inside the code, settings keys, file names and ids still use the old names: `shield`, `__tmn…`, `tmn-…` and the `[TMN]` log prefix. Keep them. Renaming a settings key would wipe every user's settings.
- **No new dependencies** in the extension or its tools. The `brand/` folder is the one exception: its preview uses three.js.
- **Tracker lists.** Lapwing ships its own lists, plus AdGuard's list of disguised trackers (MIT). Don't build EasyList, EasyPrivacy, Disconnect, DuckDuckGo's Tracker Radar, Ghostery's TrackerDB, Peter Lowe's list or Privacy Badger's into the extension: their licenses don't allow it here, or say nothing.
- **Privacy Badger's lists** sit apart, in `extras/privacy-badger/`, under their own license (GNU GPL, version 3 or later). They are optional: keep them out of `extension/`, and never load them by default. To rebuild them from EFF's current data, run `npm run lists:privacy-badger` and review the diff.
- **Refreshing AdGuard's list.** The extension never downloads anything, so the list is imported by hand:

  ```sh
  curl -o /tmp/original.txt https://raw.githubusercontent.com/AdguardTeam/cname-trackers/master/data/combined_original_trackers.txt
  node tools/import-cname-trackers.mjs /tmp/original.txt
  ```

- **Words.** Text that people read, in the extension and in the docs, uses plain words and short sentences. Promise only what the code does. [brand/README.md](brand/README.md) lists the claims Lapwing never makes.

## License

Lapwing is licensed under the GNU General Public License, version 2 only. By contributing, you agree that your contribution is licensed the same way.
