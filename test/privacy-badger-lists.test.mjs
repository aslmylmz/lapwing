import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildLists, OUT_DIR } from '../tools/privacy-badger-lists.mjs';
import { parseList, buildListRules } from '../extension/lib/userLists.js';

test('Privacy Badger lists are built the way Privacy Badger reads its data', () => {
  const seed = {
    action_map: {
      'tracker.example': { heuristicAction: 'block', dnt: false },
      'cdn.tracker.example': { heuristicAction: 'block', dnt: false },
      'polite.example': { heuristicAction: 'block', dnt: true },
      'login.big.example': { heuristicAction: 'cookieblock', dnt: false },
      'widgets.cdn.example': { heuristicAction: 'block', dnt: false },
      'seen.example': { heuristicAction: 'allow', dnt: false },
    },
    snitch_map: {
      'big.example': ['a.com', 'b.com', 'c.com'],
      'two.example': ['a.com', 'b.com'],
      'repeat.example': ['a.com', 'a.com', 'b.com'],
      'cdn.example': ['a.com', 'b.com', 'c.com'],
      'polite.example': ['a.com', 'b.com', 'c.com'],
    },
  };
  const config = { yellowlist: ['cdn.example', 'maps.big.example', 'login.big.example', 'elsewhere.example'] };
  assert.deepEqual(buildLists(seed, config), {
    // Marked blocked, or tracking on 3 different sites; never a site that follows the DNT policy.
    block: ['big.example', 'cdn.tracker.example', 'tracker.example'],
    // On the cookie list or under it, and only when tracking or inside a blocked domain.
    cookies: ['cdn.example', 'login.big.example', 'maps.big.example', 'widgets.cdn.example'],
  });
});

test('the Privacy Badger lists in extras/ load cleanly into Your lists', () => {
  const read = (name) => readFileSync(path.join(OUT_DIR, name), 'utf8');
  const blockText = read('block.txt');
  const cookieText = read('cookies.txt');
  for (const text of [blockText, cookieText]) {
    assert.match(text, /^# .*Privacy Badger/m, 'says where it comes from');
    assert.match(text, /^# GPL-3\.0-or-later/m, 'carries its license');
  }
  const block = parseList(blockText);
  const cookies = parseList(cookieText);
  assert.deepEqual(block.skipped, []);
  assert.deepEqual(cookies.skipped, []);
  assert.ok(block.hosts.length > 1000, `${block.hosts.length} hosts to block`);
  assert.ok(cookies.hosts.length > 100, `${cookies.hosts.length} hosts without cookies`);
  const blocked = new Set(block.hosts);
  assert.deepEqual(cookies.hosts.filter((h) => blocked.has(h)), [], 'no host is on both lists');
  // A few hundred rules at most; Chrome allows thousands of dynamic rules.
  const rules = buildListRules({ block: block.hosts, cookies: cookies.hosts });
  assert.ok(rules.length > 0 && rules.length < 500, `${rules.length} rules`);
  assert.match(readFileSync(path.join(OUT_DIR, 'COPYING'), 'utf8'), /GNU GENERAL PUBLIC LICENSE\s+Version 3/);
});
