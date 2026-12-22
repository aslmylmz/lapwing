# Lapwing's brand

This folder holds Lapwing's logo, colours and type, and a small animated scene for the website and the README. Only the toolbar icons go into the extension itself.

## Interactive project demo

From this folder, run `npm ci` and `npm run preview`, then open [the simulation](http://127.0.0.1:4173/).
Use **Play simulation** for the six-times-speed rehearsal, **With decoys** to compare against the baseline and **Search mix** to compare the engine view, local history and Firefox’s separate container. Move near the eggs or tap the nest to trigger the bird’s distraction display.

- **Decoys** uses the extension’s own planner, typing actions, result choices, reading times and scroll plans. `demo/examples.mjs` runs these at build time with fixed seeds. The Kyoto searches, articles and page requests are fictional. Each percentage is a share of this example’s search count. It says nothing about how well any engine can identify you.
- **Guard** lets you change the sample site’s protection, tracker categories and banner type, and try a cookie wipe. **Controls** previews settings from the extension’s Google and browser catalogs. **Activity** summarizes the last 12 sample sessions in memory.
- All actions happen inside the example. No website access, analytics, telemetry, cookies, live search requests, model calls, sign-in, or extension installation are needed.

Run `npm test` to verify the eight example timelines. Run `npm run check:demo` for the Chrome smoke test. It builds the demo, uses a temporary browser profile and writes review images under `review/`.

### Hosting the demo

Run `npm run build:demo` and serve the resulting `dist/` as static files. The build accepts a second output folder, for example `npm run build:demo -- ../../my-site/public/lapwing` from this directory. When syncing, remove superseded hashed modules from the destination’s `assets/` before committing. The HTML, CSS and entry script need revalidation. Only hashed files under `assets/` are suitable for immutable caching. Keep the license and link to the corresponding source with the build.

The portfolio embeds `/lapwing/index.html` from the same origin in the Lapwing project only. It uses an iframe with lazy loading and resizes to the active section. The page also works standalone. Browser requests stay on the same origin unless someone follows a link. The page can run with `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`.

## The idea

A lapwing guards its nest with an act. When something comes too close, the bird runs off with one wing dragging, as if it were broken, and cries out. The intruder follows what looks like easy prey, away from the eggs. Then the lapwing flies off, unhurt.

Lapwing, the extension, works the same way. Its decoy searches give the watchers something to follow, so your real searches are harder to pick out.

Shakespeare knew the trick: "Far from her nest the lapwing cries away" (The Comedy of Errors, act 4, scene 2).

Our lapwing is never hurt or sad. It is pretending, and it knows it. Keep these three things in every drawing of it:

- **The dropped wing.** This is the brand's signature.
- **The sly look.** Its eye glances back at whoever follows it.
- **The cry.** Three short yellow marks by the beak.

It also has a real lapwing's markings: a thin crest swept back from the crown, a white face under a black cap, a black band across the breast, and a green and purple sheen on the wing.

The character is clever, protective and playful.

## Words

The tagline: **Lead them away from what matters.**

How Lapwing talks:

- Plain words and short sentences. No jargon.
- Calm and a little playful, like the bird. Never alarmist.
- Promise only what the extension does. It makes your real searches harder to pick out. It does not make you invisible.

Words and claims we don't use:

- anonymous, untraceable, invisible or undetectable, or lines that mean the same;
- "changes your Instagram ads", "ad blocker", "AI-powered";
- "official", "TrackMeNot 2" or "from NYU". Lapwing is built on TrackMeNot, but it is not affiliated with or endorsed by the original authors;
- "deletes your Google history". Lapwing turns settings off and deletes nothing;
- "works in every browser". It works in Chrome, Edge, Brave and Firefox;
- any number that is not in the main README. The ones we use: 8 personas, 5 categories, 38 platforms, 14 languages and 8 Google settings.

## Logo

The logo files are SVGs in `logo/`, so they stay sharp at any size.

| File | Use it for |
|---|---|
| `lapwing-mark.svg` | The full bird, on light backgrounds. The first choice. |
| `lapwing-mark-on-dark.svg` | The same bird with a cream outline, for dark backgrounds. |
| `lapwing-icon.svg` | The bird's head on a yellow tile: favicon, avatar, store listings. |
| `lapwing-icon-off.svg` | Grey, with the eyes shut: the toolbar icon while Lapwing is turned off. |
| `lapwing-wordmark.svg` | The name in ink, for light backgrounds. |
| `lapwing-wordmark-light.svg` | The name in cream, for dark backgrounds. |

- Below about 48 pixels, use the icon instead of the full bird. The icon holds up down to 16 pixels.
- Give the bird room. Keep other things at least a quarter of its height away.
- Keep it as drawn. Don't recolour, stretch or mirror it, and don't add shadows or glows.
- The wordmark is a drawing, not a font. Use the file instead of typing "lapwing" in a typeface.

The toolbar icons in `icons/` and `../extension/icons/` are made from the two icon SVGs. After you change one, run `npm run icons` from the repository's root folder.

## Colours

| Colour | Hex | Where |
|---|---|---|
| Paper | `#f7f0e3` | Backgrounds |
| Ink | `#1d1a27` | The bird's black, outlines and text |
| White | `#fffdf7` | Face and belly |
| Wing green | `#2f6a58` | The wing; small headings and links |
| Wing blue | `#36506f` | The wing |
| Wing purple | `#57408a` | The wing's tips |
| Cry yellow | `#f4b23e` | The cry marks and the icon's tile |
| Grass | `#9aa65a` | The meadow |
| Off grey | `#8f8c96` | The icon while Lapwing is off |

Ink on paper has a contrast of 15 to 1, and wing green on paper 5.6 to 1, so both work for text. Yellow, grass and grey are too light for text on paper. Use them for shapes.

## Type

- The wordmark is drawn with round strokes of even weight, like the bird's outline.
- Headings and text use the device's own sans-serif: San Francisco on Apple devices, Segoe UI on Windows and Roboto on Android. Inter is used where it is installed.
- Quotes, such as the Shakespeare line, are set in a serif, in italics.

## The scene

`lapwing-meadow.js` draws a meadow, a nest with three eggs, and the lapwing, with three.js. The pointer plays the part of the watcher. On a phone, a tap does the same.

| Where the pointer is | What the lapwing does | Pose |
|---|---|---|
| Near the nest | Runs over, drops a wing and cries, then leads the pointer away | Decoy |
| Away from the nest | Keeps a sly eye on it | On guard |
| Gone for a few seconds | Walks back to the nest and goes to sleep | All clear |

The project demo returns to its active pose after a distraction so that the two search labels stay aligned. The standalone brand preview returns to the nest when the pointer leaves.

The poses match the parts of the extension. The decoy act is the decoy searches. On guard is Guard, which blocks trackers and refuses cookie banners. All clear is Lapwing turned off. The toolbar icon already follows this: when Lapwing is off, the bird's eyes are shut.

### How it stays light

- It loads no images, textures or 3D models. Every shape is built in code from spheres, cones and tubes, plus the logo's wing and tail outlines given some depth. The eyes, the feathers and the weave of the nest are painted by the shaders.
- One small cartoon shader draws every solid shape. The ink outline is the same shape drawn again, a little larger and inside out.
- No multisampling. The live project scene caps the backing buffer at 480,000 pixels. The original standalone brand preview allows 1.3 million. Fixed banner and social renders can opt into higher resolutions.
- The bird accelerates and brakes with a damped spring. Gravity brings it back to the ground after a hop. The wing lags behind each turn. The motion updates in short steps and draws at most about 30 frames a second. Slow devices drop to a lower pixel ratio.
- The canvas stops rendering when the animation settles, the scene scrolls away or the document is hidden. A new interaction wakes it. The project demo uses the SVG artwork for reduced motion, data saver and failed WebGL startup. It loads Three.js only when the scene is in view.
- Three.js and the meadow are about 158 KB combined with gzip. The landscape is a separate static SVG. The simulation is served by the same static host as the rest of the page.
- `dispose()` disconnects listeners, cancels rendering and frees the scene’s graphics resources.

## Preview and images

```sh
cd brand
npm install     # three.js, used only here
npm run serve   # then open http://127.0.0.1:4173/
```

You can add these to the address:

- `?pose=decoy`, `?pose=guard` or `?pose=sleep` to choose the pose;
- `?t=1.44` to show one still moment, in seconds;
- `?layout=social` or `?layout=banner` for the layouts of the images.

The images are rendered in headless Chrome, so Chrome or Chromium must be installed.

```sh
node render.mjs            # social-preview.png (1280 by 640) and banner.png (1280 by 400, at 2x)
node render.mjs --review   # also review/: the page on a desktop at 1x and 2x, two phones, a phone on its side and a tablet
npm run icons              # run from the repository's root folder: the toolbar icons, into brand/icons/ and extension/icons/
```

`social-preview.png` is for GitHub's social preview, under the repository's Settings. `banner.png` goes at the top of the main README. The `review/` folder is not committed.

## On a website

```js
import { mountMeadow } from './lapwing-meadow.js';

const scene = mountMeadow(document.querySelector('canvas'), {
  pointerTarget: document.querySelector('.hero'), // whose pointer is the watcher; by default, the canvas's parent
});
if (!scene.ok) {
  // No WebGL: show logo/lapwing-mark.svg instead.
}
// When the page goes away:
scene.dispose();
```

Its options:

| Option | What it does |
|---|---|
| `time` | A number of seconds: draw that moment once, without animation. |
| `pose` | `'decoy'`, `'guard'` or `'sleep'`: the pose for a still picture, or before anyone moves the pointer. |
| `pixelRatio` | Pixels per CSS pixel. By default, it is chosen for the screen, as above. |
| `landscape` | Set to `true` for the demo’s illustrated ground and tighter pixel budget. |
| `interactive` | `false` to ignore the pointer. |
| `reducedMotion` | `true` or `false`. By default, it follows the system setting. |
| `layout` | Where the nest, the bird and the ground line sit, as shares of the canvas. `index.html` shows one. |
| `paper` | The colour behind the canvas, which the ground fades into. |

It imports `three`. It was built with three.js 0.188.

## The name and the bird

These files are under the GNU GPL, version 2, like the rest of Lapwing. The name and the bird stand for this project. If you make your own version, please give it its own name and look, so nobody mistakes it for Lapwing.
