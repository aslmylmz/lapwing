// GPL-2.0-only. Smoke-test the static bundle without loading an extension.
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { attach, launchChrome } from '../tools/e2e/cdp.mjs';
import { serve } from './serve.mjs';

const server = await serve();
const base = process.env.DEMO_URL ?? `http://127.0.0.1:${server.address().port}/dist/`;
const chrome = await launchChrome({ extraArgs: ['--enable-unsafe-swiftshader', '--hide-scrollbars'] });
const wait = ms => new Promise(r => setTimeout(r, ms));
try {
  const { targetId } = await chrome.cdp.send('Target.createTarget', { url: 'about:blank' });
  const page = await attach(chrome.cdp, targetId);
  const issues = [];
  chrome.cdp.on(({ method, params }) => {
    if (method === 'Runtime.exceptionThrown') issues.push(params.exceptionDetails);
    if (method === 'Log.entryAdded' && params.entry.level === 'error') issues.push(params.entry.text);
    if (method === 'Network.requestWillBeSent' && new URL(params.request.url).origin !== new URL(base).origin)
      issues.push('Unexpected request ' + params.request.url);
  });
  for (const api of ['Page', 'Runtime', 'Log', 'Network', 'Performance']) await page.send(api + '.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.framesDrawn = 0;
    const proto = WebGL2RenderingContext.prototype;
    const clear = proto.clear;
    proto.clear = function (...args) { framesDrawn++; return clear.apply(this, args) };
  ` });
  const evaluate = body => page.evaluate(`(() => {const $ = s => document.querySelector(s); ${body}})()`);
  const get = expression => evaluate('return ' + expression);
  const click = selector => evaluate(`$('${selector}').click()`);
  const change = (selector, value, event = 'change') => evaluate(`
    $('${selector}').value = ${JSON.stringify(value)};
    $('${selector}').dispatchEvent(new Event('${event}', { bubbles: true }));
  `);
  const until = async (expression, timeout = 6000) => {
    const start = Date.now();
    while (!await get(expression).catch(() => false)) {
      if (Date.now() - start > timeout) throw new Error(expression + ' timed out. ' + JSON.stringify(issues));
      await wait(100);
    }
  };
  const size = width => page.send('Emulation.setDeviceMetricsOverride', { width, height: 990, mobile: width < 550, deviceScaleFactor: 1 });
  const snap = async name => {
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    await writeFile('review/' + name + '.png', Buffer.from(data, 'base64'));
  };
  await mkdir('review', { recursive: true });
  await size(1280);
  await page.send('Page.navigate', { url: base });
  await until(`$('#total')?.textContent === '7' && framesDrawn > 1`);
  await wait(3300);
  const frames = await get('framesDrawn');
  await wait(400);
  assert.equal(await get('framesDrawn'), frames, 'the idle scene must stop rendering');
  const pixels = await get("$('canvas').width * $('canvas').height");
  assert.ok(pixels <= 480000);
  const { metrics } = await page.send('Performance.getMetrics');
  console.log({ pixels, frames, heapMB: metrics.find(m => m.name === 'JSHeapUsedSize').value / 1048576 });
  await snap('desktop');
  await change('#scopeMix', 'history');
  assert.equal(await get("$('#total').textContent"), '3');
  await change('#scopeMix', 'firefox');
  assert.equal(await get("$('#total').textContent"), '3');
  await change('#scopeMix', 'engine');
  assert.equal(await get("$('#total').textContent"), '7');
  await evaluate(`const r = $('.scene').getBoundingClientRect();
    $('.scene').dispatchEvent(new PointerEvent('pointerdown', { clientX: r.left + r.width * .185, clientY: r.top + r.height * .8 }));`);
  await until('framesDrawn > ' + (frames + 2));
  await click('#include');
  assert.equal(await get("$('#total').textContent"), '3');
  await click('#include');
  await click('#action');
  await until("$('#decoyCount').textContent === '1'");
  await click('#action');
  assert.equal(await get("$('#action span').textContent"), 'Resume');
  await snap('rehearsal');
  await change('#seek', 180, 'input');
  assert.ok(await get("!$('#article').hidden"));
  await click('#include');
  await click('#include');
  assert.ok(await get("!$('#player').hidden"));
  await change('#seek', 600, 'input');
  await click('#take');
  await click('[data-view=activity]');
  assert.match(await get("$('#log').textContent"), /taken over/);
  await click('#clear');
  assert.ok(await get("$('#clear').disabled"));
  await click('#action');
  await change('#select', 'astronomer');
  assert.equal(await get("$('#total').textContent"), '6');
  await click('#action');
  await until("$('#action span').textContent === 'Replay'", 30000);
  assert.match(await get("$('#stageName').textContent"), /complete/);
  await click('[data-view=guard]');
  await change('#select', 'wall');
  assert.match(await get("$('#siteResults').textContent"), /no answer/);
  await click('#categories input');
  assert.match(await get("$('#blocked').textContent"), /^9 of 15/);
  await click('#action');
  assert.match(await get("$('#blocked').textContent"), /^0 of 15/);
  await click('#wipe');
  assert.ok(await get("$('#wipe').disabled"));
  await snap('guard');
  await click('[data-view=controls]');
  await click('#action');
  assert.match(await get("$('#accountStatus').textContent"), /verified 7/);
  await click('#action');
  await click('#settings button');
  assert.equal(await get("document.querySelectorAll('#settings button').length"), 6);
  await snap('controls');
  await change('#select', 'browser');
  await click('#action');
  assert.match(await get("$('#accountStatus').textContent"), /verified 5/);
  await click('[data-view=activity]');
  await snap('activity');
  for (const width of [1166, 900, 768, 390, 320]) {
    await size(width);
    for (const name of ['guard', 'controls', 'activity', 'decoys']) {
      await click('[data-view=' + name + ']');
      assert.ok(await get('document.documentElement.scrollWidth <= innerWidth'), name + ' overflow ' + width);
    }
    await change('#select', 'espresso');
    await wait(350);
    await snap('width-' + width);
  }
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.send('Page.reload', { ignoreCache: true });
  await wait(800);
  await until("$('#total')?.textContent === '7'");
  assert.equal(await get('framesDrawn'), 0);
  assert.equal(await get("performance.getEntriesByType('resource').some(r => r.name.includes('lapwing-meadow'))"), false);
  await click('#action');
  await click('#action');
  await change('#seek', 500, 'input');
  await snap('reduced');
  assert.deepEqual(issues, []);
  console.log('Demo flows, idle frames, widths, reduced motion and resource origins passed.');
} finally {
  await chrome.close();
  server.close();
}
