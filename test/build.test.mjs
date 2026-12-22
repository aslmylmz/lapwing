import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bringUpToDate } from '../tools/folder.mjs';

const INDEX = '_metadata/generated_indexed_rulesets';
const bytes = (files) => new Map(Object.entries(files).map(([name, text]) => [name, Buffer.from(text)]));
const tree = (dir, base = '') =>
  readdirSync(join(dir, base), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [`${base}${e.name}/`, ...tree(dir, `${base}${e.name}/`)] : [`${base}${e.name}`])).sort();

test('a build updates its folder in place, and clears what a synced disk left there', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tmn-build-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, text) => (mkdirSync(join(dir, name, '..'), { recursive: true }), writeFileSync(join(dir, name), text));

  bringUpToDate(dir, bytes({ 'manifest.json': '{}', 'content/a.js': 'a', 'content/old.js': 'old', 'rules/ads.json': '[]' }), [INDEX]);
  assert.deepEqual(tree(dir), ['content/', 'content/a.js', 'content/old.js', 'manifest.json', 'rules/', 'rules/ads.json']);

  // A browser loads it and keeps its index of the rules there; iCloud makes copies.
  put(`${INDEX}/_ruleset1`, 'index');
  mkdirSync(join(dir, `${INDEX} 2`));
  put('content/a 2.js', 'a');
  mkdirSync(join(dir, 'rules 2'));
  const before = new Date('2026-01-02T03:04:05Z');
  utimesSync(join(dir, 'content/a.js'), before, before);

  bringUpToDate(dir, bytes({ 'manifest.json': '{"a":1}', 'content/a.js': 'a', 'rules/ads.json': '[]', 'lib/new.js': 'new' }), [INDEX]);
  assert.deepEqual(
    tree(dir),
    ['_metadata/', `${INDEX}/`, `${INDEX}/_ruleset1`, 'content/', 'content/a.js', 'lib/', 'lib/new.js', 'manifest.json', 'rules/', 'rules/ads.json'],
    'copies and files that are no longer part of it go; the browser’s index stays',
  );
  assert.equal(readFileSync(join(dir, 'manifest.json'), 'utf8'), '{"a":1}');
  assert.equal(statSync(join(dir, 'content/a.js')).mtimeMs, before.getTime(), 'a file that did not change is not written again');

  // What was a folder becomes a file, and the other way round.
  bringUpToDate(dir, bytes({ content: 'now a file', 'manifest.json/inside': 'now a folder' }), [INDEX]);
  assert.equal(readFileSync(join(dir, 'content'), 'utf8'), 'now a file');
  assert.equal(readFileSync(join(dir, 'manifest.json/inside'), 'utf8'), 'now a folder');
  assert.equal(existsSync(join(dir, INDEX, '_ruleset1')), true);
});
