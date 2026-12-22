#!/usr/bin/env node
/**
 * Builds the optional lists in extras/privacy-badger/ from the data that EFF
 * publishes with Privacy Badger, read the way Privacy Badger reads it:
 *
 * - Block: what its pre-trained data (seed.json) blocks, plus every domain seen
 *   tracking on 3 or more sites, its threshold. Domains that follow EFF's Do Not
 *   Track policy are left out.
 * - Strip cookies: what Privacy Badger loads without cookies instead of
 *   blocking. These are the hosts on its cookie list (the "yellowlist") that its
 *   data marks that way, or that sit inside a blocked domain (accounts.google.com
 *   in google.com).
 *
 *   npm run lists:privacy-badger                      # EFF's current data
 *   npm run lists:privacy-badger -- seed.json pbconfig.json   # local copies
 *
 * The extension never downloads anything. This script is run by hand.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const OUT_DIR = path.join(ROOT, 'extras', 'privacy-badger');
const SOURCE = 'https://raw.githubusercontent.com/EFForg/privacybadger/master/src/data/';
// constants.TRACKING_THRESHOLD in Privacy Badger.
const THRESHOLD = 3;

/** The host itself and every parent with a dot: a.b.example.com, b.example.com, example.com. */
function suffixes(host) {
  const out = [host];
  for (let i = host.indexOf('.'); i !== -1; i = host.indexOf('.', i + 1)) {
    const rest = host.slice(i + 1);
    if (rest.includes('.')) out.push(rest);
  }
  return out;
}

/** seed.json and pbconfig.json in, two sorted lists of hosts out. */
export function buildLists(seed, config) {
  const actions = seed.action_map ?? {};
  const yellow = new Set(config.yellowlist ?? []);
  const onYellowlist = (host) => suffixes(host).some((s) => yellow.has(s));
  const block = new Set();
  const cookies = new Set();

  for (const [host, entry] of Object.entries(actions)) {
    if (entry.dnt) continue;
    if (entry.heuristicAction === 'block') block.add(host);
    else if (entry.heuristicAction === 'cookieblock') cookies.add(host);
  }
  for (const [base, sites] of Object.entries(seed.snitch_map ?? {})) {
    if (new Set(sites).size >= THRESHOLD && !actions[base]?.dnt) block.add(base);
  }
  // A host on the cookie list, or under one, loads without cookies instead.
  for (const host of [...block]) {
    if (onYellowlist(host)) {
      block.delete(host);
      cookies.add(host);
    }
  }
  // Cookie-list hosts inside a blocked domain: google.com blocked, books.google.com without cookies.
  for (const host of yellow) {
    if (suffixes(host).slice(1).some((parent) => block.has(parent))) cookies.add(host);
  }
  return { block: [...block].sort(), cookies: [...cookies].sort() };
}

function header(name, field, version) {
  return [
    `# Privacy Badger's ${name}, for Lapwing: Settings › Guard › Your lists › ${field}.`,
    '# From Privacy Badger by the Electronic Frontier Foundation (EFF): https://privacybadger.org',
    `# Built by tools/privacy-badger-lists.mjs from its data (seed.json version ${version}).`,
    '# GPL-3.0-or-later. Copyright Electronic Frontier Foundation and contributors. See COPYING.',
    '# Optional and kept apart from Lapwing, which never loads it by itself. See README.md.',
    '',
  ].join('\n');
}

async function load(file, name) {
  if (file) return JSON.parse(readFileSync(file, 'utf8'));
  const response = await fetch(SOURCE + name);
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  return response.json();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [seedFile, configFile] = process.argv.slice(2);
  const seed = await load(seedFile, 'seed.json');
  const config = await load(configFile, 'pbconfig.json');
  const { block, cookies } = buildLists(seed, config);
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(path.join(OUT_DIR, 'block.txt'), header('block list', 'Block', seed.version) + block.join('\n') + '\n');
  writeFileSync(path.join(OUT_DIR, 'cookies.txt'), header('cookie list', 'Strip cookies', seed.version) + cookies.join('\n') + '\n');
  console.log(`seed.json ${seed.version}: ${block.length} to block, ${cookies.length} without cookies, in ${path.relative(ROOT, OUT_DIR)}/`);
}
