// Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
//
// Renders the brand images from index.html in headless Chrome:
//   node render.mjs            -> social-preview.png (1280x640, for GitHub's social preview)
//                                 banner.png         (1280x400 at 2x, for the README)
//   node render.mjs --review   -> also review/*.png: the live page on a desktop at 1x and 2x, two phones, a phone
//                                 on its side and a tablet, with numbers
//   node render.mjs --icons    -> only the toolbar icons from logo/lapwing-icon*.svg, at the sizes the extension
//                                 uses, into icons/ and ../extension/icons/ (npm run icons does this)
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attach, launchChrome } from '../tools/e2e/cdp.mjs';
import { serve } from './serve.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// The moment of the lapwing's act that the still images show. The review images use the live page's own
// choice of resolution, so they show what a visitor with that screen would see.
const MOMENT = Number(process.env.MOMENT ?? 1.44);

const JOBS = [
  // The scene is drawn at twice the size it is captured at, so its edges come out smooth.
  { file: 'social-preview.png', width: 1280, height: 640, scale: 1, query: { layout: 'social', t: MOMENT, dpr: 2 } },
  { file: 'banner.png', width: 1280, height: 400, scale: 2, query: { layout: 'banner', t: MOMENT, dpr: 4 } },
];
const REVIEW = [
  { file: 'review/hero-1440.png', width: 1440, height: 900, scale: 1, query: { t: MOMENT } },
  { file: 'review/hero-1440-retina.png', width: 1440, height: 900, scale: 2, query: { t: MOMENT } },
  { file: 'review/phone-390.png', width: 390, height: 844, scale: 3, phone: true, query: { t: MOMENT } },
  { file: 'review/phone-360.png', width: 360, height: 740, scale: 3, phone: true, query: { t: MOMENT } },
  { file: 'review/phone-sideways-844.png', width: 844, height: 390, scale: 3, phone: true, query: { t: MOMENT } },
  { file: 'review/tablet-768.png', width: 768, height: 1024, scale: 2, query: { t: MOMENT } },
];

const jobs = process.argv.includes('--icons') ? [] : process.argv.includes('--review') ? [...JOBS, ...REVIEW] : JOBS;
const server = await serve();
const base = `http://127.0.0.1:${server.address().port}/`;
const chrome = await launchChrome({ extraArgs: ['--enable-unsafe-swiftshader', '--hide-scrollbars', '--force-color-profile=srgb'] });
try {
  if (process.argv.includes('--icons')) {
    // Each size is drawn from the SVG at that size, on a transparent page.
    const { targetId } = await chrome.cdp.send('Target.createTarget', { url: 'about:blank' });
    const page = await attach(chrome.cdp, targetId);
    await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    await page.send('Page.enable');
    for (const [svg, name] of [['lapwing-icon.svg', 'icon'], ['lapwing-icon-off.svg', 'icon-off']]) {
      for (const size of [16, 32, 48, 128]) {
        await page.send('Emulation.setDeviceMetricsOverride', { width: size, height: size, deviceScaleFactor: 1, mobile: false });
        await page.send('Page.navigate', { url: `${base}logo/${svg}` });
        await new Promise((r) => setTimeout(r, 300));
        const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: size, height: size, scale: 1 } });
        // One copy for the brand folder, one for the extension itself.
        for (const dir of [path.join(ROOT, 'icons'), path.join(ROOT, '..', 'extension', 'icons')]) {
          await mkdir(dir, { recursive: true });
          await writeFile(path.join(dir, `${name}-${size}.png`), Buffer.from(data, 'base64'));
        }
      }
      console.log(`icons/${name}-{16,32,48,128}.png`);
    }
    await chrome.cdp.send('Target.closeTarget', { targetId });
  }
  for (const job of jobs) {
    const { targetId } = await chrome.cdp.send('Target.createTarget', { url: 'about:blank' });
    const page = await attach(chrome.cdp, targetId);
    await page.send('Emulation.setDeviceMetricsOverride', { width: job.width, height: job.height, deviceScaleFactor: job.scale, mobile: Boolean(job.phone) });
    // A phone has a touch screen and no hover, so the page shows its touch wording.
    if (job.phone) await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.send('Page.enable');
    await page.send('Performance.enable');
    await page.send('Page.navigate', { url: `${base}?${new URLSearchParams(job.query)}` });
    const started = Date.now();
    while (!(await page.evaluate('window.lapwingReady === true').catch(() => false))) {
      if (Date.now() - started > 20000) throw new Error(`${job.file}: the page never said it was ready`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const info = await page.evaluate('JSON.stringify(window.lapwing && window.lapwing.ok ? window.lapwing.info() : { ok: false })');
    const { metrics } = await page.send('Performance.getMetrics').catch(() => ({ metrics: [] }));
    const heap = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value;
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    const out = path.join(ROOT, job.file);
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, Buffer.from(data, 'base64'));
    console.log(`${job.file}  ${job.width}x${job.height}@${job.scale}x  ${info}  heap ${heap ? (heap / 1048576).toFixed(1) + ' MB' : '?'}`);
    await chrome.cdp.send('Target.closeTarget', { targetId });
  }
} finally {
  await chrome.close();
  server.close();
}
