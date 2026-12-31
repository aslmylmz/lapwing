# Privacy

Lapwing runs entirely in your browser. It has no server, no account and no analytics. This page says what leaves your computer, what stays on it, and why Lapwing asks for each permission.

## What leaves your computer

Only these, and only as described:

- **The decoy browsing.** Decoy searches on the search engines you enabled, and visits to 1 or 2 of their organic results. This traffic is the point of decoys: it is meant to be seen.
- **Google's settings pages,** when you press the button in Settings › Google. Lapwing opens them in a tab in front of you and presses "Turn off" there, as you would.
- **Name lookups for disguised trackers (Firefox only).** To find trackers disguised as a site's own subdomains, Lapwing asks where such a name really points. It asks the resolver Firefox already uses for that same request. Requests that go through a proxy are never looked up.
- **Updates (signed CRX only).** The browser checks GitHub Releases for new versions and downloads the signed package when needed. GitHub and its download servers see the connection's IP address. The browser may include the extension ID, installed version and browser details. It also sends the cookies it keeps for github.com. If you are signed in to GitHub, GitHub can link the check to your account. Lapwing sends no searches, settings or activity log with these requests. The ZIPs have no such update URL.
- **The optional local model.** If you turn on rewording by a language model, Lapwing sends it the decoy query, the persona's name, the topic and the session's earlier decoy queries. Only addresses on your own computer are accepted (localhost, 127.0.0.1, [::1]). Anything else is refused before a request is made, and a redirect counts as a failure.

## What never leaves your computer

- Your own searches. Lapwing never reads or stores them. When a search of yours starts a burst of decoys, only the engine and the time are used.
- Your browsing history, your settings, your counts, your activity log and your lists.
- Lapwing collects no analytics, telemetry or crash reports. There are no calls home and no remote rule updates. Query generation is local, from templates and Markov chains. A unit test scans the code for network calls.

## What stays on your computer

Lapwing keeps these in the browser's storage for extensions:

- your settings, personas and lists;
- counts, topic diversity and the activity log;
- which Google settings it turned off, so that "Put back" knows where to go.

Removing the extension deletes all of it. It also restores the browser's own switches that Lapwing turned off. Google settings it turned off stay off until you turn them on again.

## What Lapwing changes, and how to undo it

- **Your history:** the visits decoys made are removed. Your own earlier visits to the same pages are kept.
- **Your cookies:** Lapwing removes cookies only when you press "Wipe tracking cookies", or turn on the automatic wipe. Sign-in cookies stay. Sites set cookies during decoy visits, as during any visit; in Firefox, decoys keep theirs in a container of their own by default.
- **Your Google Account:** only when you press the button, and only to turn settings off. Nothing Google has saved is deleted. "Put back" takes you to each setting it turned off, and you press "Turn on" yourself.
- **The browser's own ad and tracking switches** (Chrome, Edge and Brave): only when you turn them off in Settings. "Put back" restores them, and so does removing the extension.

## Permissions

| Permission | Why |
|---|---|
| Access to all websites | Guard refuses cookie banners and blocks trackers on every site; decoys search and read pages; Settings › Google works on Google's settings pages. |
| `declarativeNetRequest` | Blocking trackers, adding Global Privacy Control, removing tracking parameters and skipping click-tracking redirects, with rules the browser applies itself. |
| `scripting` | The page scripts that refuse cookie banners, type and scroll in the decoy tab, and work on Google's settings pages. |
| `tabs`, `tabGroups` | Opening and managing the decoy tab, and keeping it in its grey "decoy" group (Chromium). |
| `webNavigation`, `webRequest` | Following the decoy tab's pages and redirects, noticing when you search on an engine yourself (only the engine and the time are used), and knowing when one of Google's settings pages has loaded. |
| `history` | Removing the decoy visits from your history. The cookie wipe also looks there to keep the cookies of a tracking company whose own site you use. |
| `idle` | Making decoys rarer when you are away, and stopping them while the screen is locked. |
| `alarms` | Scheduling decoy sessions and the automatic wipe. |
| `storage` | Keeping your settings, lists and counts. |
| `activeTab` | Showing the blocked requests for the page you are on, when you click the toolbar button. |
| `debugger` (Chromium) | Only for "Genuine clicks and keys", off by default: input in the decoy tab on search pages, nothing else, and nothing is read. The [README](README.md#install) explains how to load Lapwing without it. |
| `cookies` | "Wipe tracking cookies". In Chromium it is added on your first wipe; Firefox has it from installation. |
| `privacy` (asked for when needed) | Turning off the browser's own ad and tracking switches. |
| `contextualIdentities`, `sessions` (Firefox) | Running decoys in their own container, and removing the closed decoy tab from "Recently closed". |
| `dns`, `webRequestBlocking` (Firefox) | Looking up disguised trackers, as described above, and blocking a request whose alias leads to one. |

Lapwing never runs in private windows.

## Questions

Open an issue on GitHub, or write to selim.yilmaz@metu.edu.tr.
