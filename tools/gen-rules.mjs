#!/usr/bin/env node
/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 * Writes extension/rules/*.json from extension/data/trackers.js.
 *   node tools/gen-rules.mjs          write the files
 *   node tools/gen-rules.mjs --check  exit 1 if they are stale
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildRulesets } from './rules.mjs';

const dir = fileURLToPath(new URL('../extension/rules/', import.meta.url));
const check = process.argv.includes('--check');
mkdirSync(dir, { recursive: true });

let stale = 0;
for (const [name, rules] of Object.entries(buildRulesets())) {
  const file = `${dir}${name}.json`;
  const text = `${JSON.stringify(rules, null, 2)}\n`;
  let current = null;
  try {
    current = readFileSync(file, 'utf8');
  } catch {
    /* missing */
  }
  if (current === text) continue;
  stale++;
  if (check) console.error(`stale: rules/${name}.json`);
  else {
    writeFileSync(file, text);
    console.log(`wrote rules/${name}.json (${rules.length} rule${rules.length === 1 ? '' : 's'})`);
  }
}
if (check && stale) process.exit(1);
if (!stale) console.log('rules up to date');
