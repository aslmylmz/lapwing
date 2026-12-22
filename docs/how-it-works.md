# How Lapwing works

The full account of what Lapwing does and how it is built. The [README](../README.md) has the short version.

## What it does

### Decoys

Classic TrackMeNot sent isolated keyword queries on a fixed timer, which engines can filter out. Lapwing simulates a person researching a topic.

- **Sessions, not single queries.** Each session is 3–5 queries from one persona. It starts with broad questions, moves to comparisons and ends on long-tail specifics. Queries are typed into the engine's own search box, with an occasional typo that is then corrected. The typing goes through the browser's own editing, so the page gets genuine input events.
- **Personas.** There are eight built-in personas:
  - a commercial real-estate analyst;
  - a home espresso enthusiast;
  - an amateur botanist;
  - a vintage watch collector;
  - an amateur astronomer;
  - a weekend trail runner;
  - a sourdough home baker;
  - a slow traveller.

  You can add your own from a few seed topics.
- **Rewording by a model on your computer (optional, off by default).** Queries come from templates and Markov chains. If you run a language model locally with Ollama, or with an OpenAI-compatible server such as LM Studio, llama.cpp or Jan, Settings can let it reword each decoy query so it reads less like a template. Only addresses on this computer are accepted (localhost, 127.0.0.1, [::1]); anything else is refused before a request is made, and a redirect counts as a failure, so the server cannot pass the query on. The model sees the decoy query, the persona's name, the topic and the session's earlier decoy queries, never your own searches. Without a usable answer in time, the template's query is used. "Try it" in Settings shows one rewording, and the activity log marks reworded queries.
- **Reading.** After a search the session opens 1–2 organic results. It reads each one for 8–45 seconds, longer on longer pages, and scrolls with eased, jittered movements. Then it usually goes back to the results page and types the next query there.
- **Timing.** Sessions come in bursts with quiet spells in between, follow a daily rhythm, and are capped per hour and per day:

  | Preset | Sessions/hour | Max per hour | Max per day |
  |---|---|---|---|
  | Low | 0.5 | 2 | 10 |
  | Balanced | 1.25 | 4 | 24 |
  | Aggressive | 3 | 8 | 60 |

  A search of your own can trigger a short burst of decoys on the same engine. Only the engine and the time are used; your query is never read or stored. Scheduling uses `chrome.alarms` and storage, so nothing keeps the service worker alive.
- **Out of your way.** Decoys run in a muted background tab in a grey "decoy" tab group at the end of the window, or in a minimised window if you prefer. Afterwards, the history entries of decoy visits are deleted. Your own earlier visits to the same pages are kept. The browser is also kept from remembering decoy queries as suggestions for the search box.
- **Watch it, or take it.** You can open the decoy tab and watch a session; it carries on. The moment you click, type or scroll in it, or navigate it yourself, the session stops and the tab is yours (ungrouped and unmuted). Your own navigation is never recorded or scrubbed. Keep the group expanded: Chrome and Brave freeze tabs in a collapsed group about two seconds after you collapse it. A session waits up to a minute for the group to be opened again, then stops; the next session expands it again. To keep decoys entirely out of sight, choose the minimised window in Options.
- **Genuine clicks and keys (optional, off by default; Chrome, Edge and Brave).** A page can see whether a click, a key press or a scroll was made by the browser or by a script. The decoys' are made by a script. A switch in Settings › Decoys has the browser make them instead on search pages, so they count as genuine there, and the decoy tab counts as visible.
  - **The price is a bar.** Browsers let extensions do this only through their debugging interface, and say so in every window while a session runs: "“Lapwing” started debugging this browser". The extension uses that interface for nothing but input in the decoy tab, and reads nothing with it.
  - **Where it stops.** Sites that decoys visit get the usual kind, in a tab that counts as hidden: an ad that seemed to be seen would cost its advertiser money. The same goes for the decoy tab while you watch it.
  - **The way back.** "Put back", in Settings and in the popup, ends it at once; a session under way carries on the usual way. Cancel on the bar does the same while a session runs. The bar stays for a few seconds after a session, and Cancel then only closes it.
  - **Without the bar.** Started with `--silent-debugger-extension-api`, the browser shows no bar. It then shows none for any other extension that uses the interface either, so you lose that warning.
- **Engine redesigns noticed.** When an engine's results pages show nothing decoys can click in two sessions in a row, its layout has probably changed. The popup and Settings say so, and decoys use your other engines for a day; with only that engine enabled they keep searching there, since the searches still add noise. **Try again** clears the warning.
- **Every stop explained.** The activity log in Options says why each session that stopped early did so (a CAPTCHA, the decoy tab taken over or closed, the group left collapsed, no network). After a CAPTCHA an engine is paused, starting at 30 minutes and doubling with each further CAPTCHA up to a day; "Resume now" (popup warning or Options › Search engines) lifts the pause by hand.

The guardrails:

- Decoys never click ads, sponsored results, downloads, PDFs or next-page links.
- They don't click through to sites where a signed-in visit is visible to others, such as LinkedIn, YouTube or Amazon. The list is editable.
- A blocklist keeps sensitive topics out of decoy queries. It covers health, legal trouble, violence and adult content, and it is editable.
- On a CAPTCHA, decoys stop using that engine for a while. They never try to solve it.

### Guard: protection for your own browsing

- **Tracker blocking.** Third-party requests in five categories are blocked: ads, analytics, social, session replay and fingerprinting. This uses static `declarativeNetRequest` rules. Google Analytics and Tag Manager are swapped for a stand-in script that does nothing but still runs the page's callbacks, so pages that wait for analytics before acting keep working.
- **Cookie banners.** Guard refuses as much as each banner allows and never clicks Accept.
  - It knows 38 consent platforms, including OneTrust, Cookiebot, Didomi, Usercentrics, Sourcepoint, TrustArc and Google Funding Choices. It uses their reject buttons, their settings panels or their JavaScript APIs.
  - For other banners, it reads the wording of anything clickable, in 14 languages. That includes links, a "Reddet" written as a coloured word inside a sentence, an "×" known only by its label ("Reject all and close"), and banners inside shadow DOM.
  - If a banner has no reject button, Guard opens its "Manage options" layer. There it clicks "Reject all" or "Object to all" if available. Otherwise it switches off every optional purpose, including pre-ticked "legitimate interest" ones, and saves that choice. Strictly necessary purposes stay on.
  - A banner that offers no way to refuse at all is hidden. Hiding is not consent: the site gets no answer. Only overlays go: a bar fixed to the window, a pop-up or a full-page wall, together with the dark layer behind it and the scroll lock it put on the page. A notice in the page's own text stays. So does a banner that appears just after you click, since you may have opened it yourself (a "Cookie settings" link). A wall shown inside a frame, as Sourcepoint does, is hidden from the page around it. The popup says "Cookie banner hidden", and **Show it** brings the banner back and keeps such banners on that site; **Hide them again** undoes that. Settings has the switch for hiding and the list of sites where banners are shown.
  - The popup's **Reject cookies on this page** button runs the same steps on demand. Use it for a banner that appeared late, for a tab opened before the extension was installed, or when automatic rejection is switched off.
- **Wipe tracking cookies.** One button, in the popup and in Settings, undoes what earlier "Accept all" clicks left behind, on every site. It removes:
  - tracking IDs that analytics, ad and session-replay scripts keep as a site's own cookies (`_ga`, `_fbp`, `_hjSessionUser_…` and many more);
  - every cookie of a known ad-tech or tracking domain;
  - saved cookie choices (OneTrust, IAB TCF, Cookiebot, Google's `SOCS`…), so sites ask again and Guard refuses.

  Sign-in cookies stay. So do opt-out records, and the cookies of a tracking company whose own site you use, such as an analytics dashboard you log in to (judged from your history and open tabs). Firefox's decoy container is left alone. In Chrome, the first wipe adds cookie access without a dialog; Firefox has it from installation.

  Some choices and IDs live in a site's own storage instead (Usercentrics keeps its "Accept" there, Segment its ID). Those go the next time you open each site, before the site's own scripts run. A choice the site saves after that, such as Guard's refusal, is kept. This cleanup runs for 30 days after a wipe.

  Settings › Clean up can also repeat the wipe automatically, every day, week or month. An automatic wipe waits while a decoy session is running.
- **Your lists.** Settings › Your lists takes two lists of domains that you keep:
  - **Block:** requests from other sites to these domains, and to their subdomains, are blocked.
  - **Strip cookies:** these hosts still load on other sites, but without cookies in either direction. A host here that sits inside a blocked domain (accounts.google.com in google.com) loads this way instead of being blocked.

  Pages you open yourself are never blocked: from the address bar, a link or a bookmark. One owner's sites leave each other alone, so linkedin.com still loads licdn.com and youtube.com keeps its Google sign-in; domains that exist to track, such as doubleclick.net, are never exempted. Paste a list or load a text file. Web addresses, hosts-file lines and `||domain^` entries work too, and marks such as ✖ are ignored. Privacy Badger's lists are ready to load from [extras/privacy-badger/](../extras/privacy-badger/README.md). The lists are stored apart from the settings and become browser rules: about 70 for 4,000 domains.
- **Global Privacy Control.** Every request carries the `Sec-GPC: 1` header, and pages see `navigator.globalPrivacyControl` as `true`.
- **Tracking parameters.** `utm_*`, `gclid`, `fbclid` and similar parameters are removed from pages you open.
- **Click-tracking redirects.** Some links pass through a service that logs the click before sending you on: Facebook's and Instagram's "leaving" hop, Google's `/url`, Bing's `/ck/a`, Yahoo and DuckDuckGo result links, YouTube, Reddit, LinkedIn, VK, Steam, Slack, Medium, TikTok, Tumblr, Disqus, and affiliate networks such as Awin, CJ, Rakuten, Skimlinks, Sovrn, ShareASale, Impact and Partnerize. When the destination is written in the link, Guard opens it directly. The redirector is never contacted, the destination gets no referrer, and Back returns to the page you were on. Links clicked on a site where protection is off, links to such a site, and the decoy tab's clicks go through as usual. Link scanners that guard against phishing (Outlook Safe Links, Proofpoint, Mimecast) are not touched. A link that doesn't say where it leads stops on a page that offers to continue.
- **Trackers disguised as the site's own subdomains (Firefox).** Some sites point a subdomain of their own, such as `smetrics.shop.example`, at a tracker with a DNS alias (CNAME cloaking). The tracker then passes for the site and gets its cookies. In Firefox, Guard looks up where the site's subdomains really point. It blocks a request whose alias leads to a known tracker. That means the services in AdGuard's list of disguised trackers (about 75 companies, such as Adobe, AT Internet, Criteo, Eulerian, Stape and Webtrekk), a few more picked by hand (Tealium, Snowplow), any domain on the blocking lists, or your block list. Two companies from AdGuard's list are left out, Pardot and Act-On, because their aliases also serve the site's own landing pages and forms. A Google Analytics or Tag Manager script served this way gets the same harmless stand-in as from the blocking rules. A name is looked up only for a request Firefox is about to send directly, through the resolver Firefox uses for it anyway. Requests that go through a proxy are not looked up, since that would reveal the name outside the proxy; Settings says so when it happens. Chrome gives extensions no way to look names up; Brave's Shields unmask these aliases themselves.
- **Per-site switch.** If a site breaks, turn protection off for that site from the popup. GPC is still sent there.

The popup shows how many requests were blocked on the current page, by category, including your lists and, in Firefox, disguised trackers (named), and how many went out without cookies. The toolbar icon shows no count. Chrome's built-in count would include the GPC header, which is added to every request, so it would show roughly a page's total requests rather than what was blocked.

The decoy tab is exempt from blocking by default. Trackers then record the decoy browsing, which spreads the noise to their profiles too. You can turn this off in the options. In Brave, the browser's own Shields still work in the decoy tab, so the trackers on Brave's lists never load there; Settings says so.

### Google's own tracking

Guard stops Google's trackers on other sites. What you do on Google itself is recorded in your Google Account, mostly by settings that are on from the start. Settings › Google turns them off (the popup's Guard tab links to it):

- Search Services History, Search personalization, Web & App Activity, YouTube History and Timeline;
- personalized ads, the same on partner sites, and your name and photo in ads.

Google's services keep working without them; each line in Settings says what changes. Google offers no interface for these settings, only its own pages. So the extension opens those pages one after another, in a tab in front of you, and presses "Turn off" there, as you would:

- **It reads before it presses.** A setting that is already off is left alone.
- **It presses only what it knows.** The whole label of a control must be a known wording, such as "Turn off" or "Got it" (in nine languages). "Turn off and delete activity" is not one, so nothing Google has saved is deleted.
- **It gets past Google's popups.** Google puts some in the way: a welcome the first time you open a page, a "Got it", an offer to delete what it has saved or to turn something on. Each is answered with the button that changes nothing, such as "No thanks", "Skip", "Reject all" or the X. "OK" and "Next" count only where nothing is being decided. In a popup whose words it doesn't know, it presses no button: it tries the Escape key, or loads the page again.
- **It checks afterwards.** It loads the page again and reads the setting once more before calling it off. If it is still on, it tries a second time.
- **It asks when unsure.** If a setting is still on after that, or it can't tell which switch is the right one, a small panel asks you to turn it off yourself. Once you have, it goes on. If a popup was the reason, Settings shows what its buttons were called, so you can report it. Those few words stay on your computer.
- **It stays away from your password.** It never runs on accounts.google.com. If you are not signed in, you can sign in first. Or go on without an account: it then turns off what Google keeps about the browser, which is search customization and personalized ads.

Settings shows how far it is. Keep Google's tab in front meanwhile: browsers all but stop a tab in the background, so the extension waits until you are back. "Stop", in the panel or in Settings, ends it, and so does closing the tab.

**Putting it back.** "Put back" goes to every setting that was turned off this way, and not to those that were off before. There the extension presses nothing, popups included: Google takes "Turn on" as your agreement, so that press is yours. The panel names the setting and goes on once it is on; "Leave it off" skips it. What Google forgot when a setting went off, such as ad topics you had picked, doesn't come back.

In Chrome, Edge and Brave, the same page lists tracking built into the browser: ad topics, site-suggested ads, ad measurement, link-click pings, suggestions for addresses that fail and, not ticked at first, address-bar suggestions. Turning these off needs the optional "privacy" permission, which the browser asks for in that click. The "Put back" beside them restores them at once, and so does removing the extension. Brave comes with most of these off.

Gemini history, Gmail's smart features, the apps connected to your account and Safe Browsing stay on, because something would stop working. Settings lists them with the reason, and links to where you can change them.


### Decoys in Firefox

**Firefox cookie isolation.** Firefox can run decoys in a separate container, which is the default. In a container, decoys never touch your signed-in sessions, but they also don't pollute the profile tied to your normal cookies. With shared cookies, decoys look like you, which is the point of obfuscation, but signed-in engines will record them in your account history. Chrome has no containers, so there decoys always share your cookies.

## How it works

| Part | Role |
|---|---|
| `extension/background.js` | Service worker: wires alarms, messages and navigation events to the modules below. |
| `lib/scheduler.js` | Decides when sessions run, using the process described below. |
| `lib/queryEngine.js`, `lib/personas.js` | Decides what to search: persona topic graphs, staged sessions, templates and Markov chains, typos, the blocklist, and avoiding repeats. |
| `lib/simulator.js`, `lib/behavior.js` | Runs a session: the decoy tab, plans for typing, scrolling and clicking, dwell times, CAPTCHA backoff, handing the tab back to you. |
| `content/engagement.js` | Carries out those plans inside the page. |
| `lib/realInput.js` | "Genuine clicks and keys": attaches the debugging interface to the decoy tab for a session, turns what the page script asks for into input made by the browser, and lets go of it. |
| `lib/historyScrubber.js` | Removes decoy visits from history without touching yours. |
| `lib/shield.js`, `data/trackers.js`, `rules/` | Tracker blocking, stand-in scripts, GPC, parameter stripping, the per-site allowlist. |
| `content/consent*.js` | Cookie-banner rejection: platform rules, platform APIs, the wording classifier and the generic settings walk. |
| `lib/cookieWipe.js`, `content/tracking-names.js` | "Wipe tracking cookies": which cookies and storage entries count as tracking, and which stay. |
| `lib/cleanup.js`, `content/storage-wipe.js` | The rest of the wipe: site storage on each site's next visit, and the automatic wipe. |
| `lib/userLists.js`, `data/entities.js` | Your lists: reading what you paste, building the rules, and which domains share an owner. |
| `lib/unwrap.js`, `data/redirectors.js`, `pages/unwrap.*` | Click-tracking redirects: where each kind of link keeps its destination, the session rules, and the page that opens the destination. |
| `lib/googleOff.js`, `content/google-settings.js`, `data/google-settings.js` | Google's own tracking: the run through Google's settings pages and the way back, the helper that reads and presses on them, and the list of settings with what turning each one off changes. |
| `lib/browserPrivacy.js` | The browser's own tracking switches, through `chrome.privacy`. |
| `lib/uncloak.js`, `data/cloaking.js`, `data/cname-trackers.js` | Trackers disguised as the site's own subdomains (Firefox): which requests are looked up, the cache of answers, and the services sites alias (picked by hand, and imported from AdGuard). |
| `lib/localModel.js` | The optional rewording of decoy queries by a model on this computer: the loopback-only rule, the request for each kind of server, cleaning its answer. |
| `lib/metrics.js` | Session, query and click counters, and topic diversity measured as Shannon entropy. |
| `popup/`, `options/` | Dashboard (persona, session state, metrics, Guard report, intensity, pause) and settings. |

**Scheduling.** The scheduler is a self-exciting Hawkes process on top of a circadian baseline, sampled with Ogata thinning. After a session it may go quiet for a long while (bounded-Pareto dormancy). Sessions stop while the screen is locked. After 15 minutes without input they become much rarer. They never run past the caps.

**Local models.** `lib/localModel.js` is the optional rewording described above, registered through `registerQueryRefiner()` in `lib/queryEngine.js`. The hook takes any async function that may rewrite a query, so another on-device model (WebLLM or Transformers.js in an offscreen document, say) can be added the same way. A refiner's output is ignored if it throws, times out, repeats an earlier query or contains a blocked term. A unit test allows `fetch` in `lib/localModel.js` alone.


## The end-to-end tests

`node tools/e2e/run.mjs [--headful] [--no-build] [--screenshots DIR]` needs Chrome or Chromium; set `CHROME_PATH` if it isn't found.

**What the end-to-end run covers.** It loads `dist/chrome` and checks:

- tracker blocking, stand-in scripts and GPC;
- the toolbar click that unlocks the popup's per-page counts;
- that the decoy tab is never frozen, that collapsing its group pauses a session and expanding it resumes the session, and that a group left collapsed ends it;
- parameter stripping, cookie-banner rejection and the popup's "Reject cookies on this page";
- banners that offer no way to refuse: a bar and a cookie wall hidden, with the wall's dark layer and scroll lock; a notice inside the page's text, a newsletter pop-up and an article about cookies left alone; "Show it", "Hide them again", and the switch;
- the allowlist;
- "Wipe tracking cookies": what goes and what stays, including a partitioned cookie and an opt-out;
- site storage cleaned on each site's next visit: a banner that keeps its "Accept" in local storage asks again, is refused, and the refusal stays; then the automatic wipe;
- your lists, pasted the way you sent them: blocking, cookie stripping, pages opened directly, the popup's counts, and switching them off;
- click-tracking redirects skipped (Facebook, Reddit, a Google link to a Facebook link) with no request to the redirector and no referrer, Back to the page the link was on, the page for a link that doesn't say where it leads, the count, and links going through where protection is off or with the switch off;
- Google's own tracking, in a stand-in account: every setting that is on turned off and read again, nothing else pressed (a "delete" entry, a neighbouring setting's button, a switch that is already off), a first visit with every popup in the way (a tour, cookies, offers to turn something on or to delete, "Got it", a survey in unknown words) without your help, a page or a question it doesn't know and a page that won't keep the change handed over to you, waiting while its tab is not in front, "Stop" in both places, signing in halfway, going on without an account, and "Put back", with you pressing every "Turn on";
- a complete decoy session: typing, clicks, going back to the results, history cleanup and metrics;
- the typing on its own, in an input and a textarea: the text arrives as typed, the page gets the browser's own input events, and the browser keeps your searches as form suggestions but no decoy;
- watching the decoy tab without stopping it, and handing it over on a real scroll or on your own navigation, without scrubbing your own visit;
- "Genuine clicks and keys": every click, key press and scroll on the search pages made by the browser, and no ad opened, even when one slides under the click; visited sites, and a decoy tab you watch, left to the usual way; "Put back" in the popup and Cancel on the browser's own bar in the middle of a session, and "Put back" in Settings; opening and leaving the decoy tab again and again without stopping it, and taking it over with a real scroll, click or key;
- CAPTCHA backoff, "Resume now", an engine whose results page changed (warning and "Try again"), and the scheduler;
- a local model (the mock server stands in for Ollama on 127.0.0.1): an address elsewhere never kept, "Try it" in Settings, and a session whose queries it rewords, asked only the decoy query, persona and topic, with no cookie or referrer.

`node tools/e2e/firefox.mjs [--headful] [--no-build]` needs Firefox 138 or later; set `FIREFOX_PATH` if it isn't found. It installs `dist/firefox` as a temporary add-on through WebDriver BiDi and checks:

- the install, the background page, the rulesets and the content scripts;
- blocking, stand-in scripts, GPC, parameter stripping and seven cookie-banner flows, plus a cookie wall hidden and a newsletter pop-up left alone;
- a click-tracking redirect skipped;
- trackers disguised as a site's subdomains, through a local DNS-over-HTTPS resolver: an alias to a tracker blocked before the request is sent, an alias to the site's hosting left alone, a request through the proxy never looked up, the popup and Settings, the switch and the per-site switch;
- one decoy session in its own container, including history cleanup, and the typing on its own, as in Chrome;
- "Wipe tracking cookies", including a partitioned cookie, and leaving the decoy container's cookies alone, then site storage on the next visit;
- blocking with your lists;
- Google's own tracking turned off in the stand-in account: signed in, with and without popups in the way, and without an account; then "Put back".

User takeover, CAPTCHA backoff and the scheduler are exercised in Chrome only. So is "Genuine clicks and keys", which Firefox doesn't have.

**How it stays offline.** A local mock server stands in for everything: a search engine, sites, trackers and cookie banners.

- In Chrome, `--host-resolver-rules` points those hostnames at it, and every other hostname fails to resolve.
- In Firefox, a proxy auto-config script routes those hostnames to it and every other host to a closed port, with no fallback to direct connections. Names resolve only through the mock server's DNS-over-HTTPS endpoint, which knows a handful of test names and answers "no such name" for the rest.

Either way, no request reaches a real site. Google's settings pages and one mock host are served over HTTPS, with a throwaway self-signed certificate made by `openssl` (those checks are skipped without it). Browsers send and store third-party cookies only when they are Secure, so stripping them can only be seen there.

The stand-in for Google's signed-out pages copies the real ones as they were on 19 December 2026. The signed-in pages follow Google's help pages and published walkthroughs, since no test account was used. The wording of most popups is made up.
