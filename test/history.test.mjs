import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHistory } from './helpers/chrome-mock.mjs';
import { scrubVisits, windowsByUrl } from '../extension/lib/historyScrubber.js';

const T = 1_750_000_000_000;

test('a URL only the decoy visited is deleted outright', async () => {
  const history = createHistory([{ url: 'https://example.com/a', visitTime: T + 500 }]);
  const stats = await scrubVisits([{ url: 'https://example.com/a', t: T }], history);
  assert.deepEqual(history.calls, [['deleteUrl', 'https://example.com/a']]);
  assert.equal(history.list.length, 0);
  assert.deepEqual([stats.urlsDeleted, stats.visitsDeleted, stats.kept], [1, 1, 0]);
});

test("the user's own visits to the same URL survive", async () => {
  const userVisit = { url: 'https://example.com/a', visitTime: T - 3 * 86_400_000 };
  const decoyVisit = { url: 'https://example.com/a', visitTime: T + 1_200 };
  const history = createHistory([userVisit, decoyVisit, { url: 'https://other.test/', visitTime: T }]);
  const stats = await scrubVisits([{ url: 'https://example.com/a', t: T }], history);
  assert.deepEqual(history.calls, [['deleteRange', T + 1_199, T + 1_201]]);
  assert.deepEqual(history.list, [userVisit, { url: 'https://other.test/', visitTime: T }]);
  assert.deepEqual([stats.urlsDeleted, stats.visitsDeleted, stats.kept], [0, 1, 1]);
});

test('visits outside the decoy window are left alone', async () => {
  const history = createHistory([{ url: 'https://example.com/a', visitTime: T + 10 * 60_000 }]);
  const stats = await scrubVisits([{ url: 'https://example.com/a', t: T }], history);
  assert.deepEqual(history.calls, []);
  assert.equal(stats.visitsDeleted, 0);
});

test('fragments, non-web URLs and failures', async () => {
  const map = windowsByUrl([
    { url: 'https://example.com/a#section', t: T },
    { url: 'chrome-extension://abc/pages/idle.html', t: T },
    { url: 'about:blank', t: T },
  ]);
  assert.deepEqual([...map.keys()], ['https://example.com/a#section', 'https://example.com/a']);

  const failing = {
    getVisits: async ({ url }) => {
      if (url.includes('down')) throw new Error('history unavailable');
      return [{ visitTime: T }];
    },
    deleteUrl: async () => {
      throw new Error('busy');
    },
    deleteRange: async () => {},
  };
  const stats = await scrubVisits([{ url: 'https://down.test/', t: T }, { url: 'https://busy.test/', t: T }], failing);
  assert.deepEqual(stats.remaining.map((r) => r.url).sort(), ['https://busy.test/', 'https://down.test/']);
  assert.ok(stats.remaining.every((r) => r.t === T), 'retries keep the original navigation time');
  assert.deepEqual(await scrubVisits([{ url: 'https://x.test/', t: T }], null), { urlsDeleted: 0, visitsDeleted: 0, kept: 0, remaining: [] });
});
