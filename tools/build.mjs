#!/usr/bin/env node
/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Builds browser-specific packages from extension/:
 *   dist/chrome/   + dist/lapwing-chrome-<version>.zip
 *   dist/firefox/  + dist/lapwing-firefox-<version>.zip
 *   --crx adds a signed CRX and update.xml (see docs/signed-releases.md).
 * The source manifest loads unpacked in Chrome as-is (it carries both
 * background keys); the builds trim it per browser. Zips are reproducible
 * (sorted entries, fixed timestamps) and need no dependencies.
 */

import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { manifestFor } from './manifest.mjs';
import { signedRelease } from './crx.mjs';
import { bringUpToDate, writeIfChanged } from './folder.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = path.join(ROOT, 'extension');
const DIST = path.join(ROOT, 'dist');
/** Where Chrome keeps its index of the blocking rules, inside the folder it has loaded. */
const RULE_INDEX = '_metadata/generated_indexed_rulesets';
/** macOS: an item with this attribute stays on this disk, and iCloud and the like leave it alone. */
const NOT_SYNCED = 'com.apple.fileprovider.ignore#P';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function walk(dir, base = dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    if (/\.(pem|key)$/i.test(name)) throw new Error('Keep signing keys outside extension/');
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

/** What a browser's package holds: path → bytes. */
function contents(target, source) {
  const files = new Map(walk(SRC).map((name) => [name, readFileSync(path.join(SRC, name))]));
  files.set('manifest.json', Buffer.from(`${JSON.stringify(manifestFor(target, source), null, 2)}\n`));
  files.set('LICENSE', readFileSync(path.join(ROOT, 'LICENSE')));
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * The browser deletes and recreates its index on every reload, and a synced disk
 * may answer with the copy that stops the extension from loading (folder.mjs).
 */
function keepOffSync(dir) {
  mkdirSync(dir, { recursive: true });
  try {
    execFileSync('xattr', ['-w', NOT_SYNCED, '1', dir], { stdio: 'ignore' });
  } catch {
    /* a disk without extended attributes: nothing to mark */
  }
}

/** Minimal ZIP writer (deflate, UTF-8 names, fixed 2026-01-01 timestamps). */
function zip(files) {
  const DOS_TIME = 0;
  const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of files) {
    const deflated = deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const crc = crc32(data);
    const nameBuf = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(useDeflate ? 8 : 0, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(useDeflate ? 8 : 0, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  const count = centrals.length / 2;
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

// Refuse to package stale rulesets. Only the signing step reads stdin.
execFileSync(process.execPath, [path.join(ROOT, 'tools/gen-rules.mjs'), '--check'], { stdio: ['ignore', 'inherit', 'inherit'] });

const source = JSON.parse(readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
const zipName = (target) => `lapwing-${target}-${source.version}.zip`;
const TARGETS = ['chrome', 'firefox'];

mkdirSync(DIST, { recursive: true });
// Packages of other versions, and copies that a synced disk made of earlier builds (see folder.mjs).
for (const name of readdirSync(DIST)) {
  if (/^(?:chrome|firefox) \d+$|^lapwing-.*\.zip$/.test(name) && !TARGETS.map(zipName).includes(name)) rmSync(path.join(DIST, name), { recursive: true });
}
for (const target of TARGETS) {
  const files = contents(target, source);
  const out = path.join(DIST, target);
  if (target === 'chrome' && process.platform === 'darwin') keepOffSync(out);
  bringUpToDate(out, files, [RULE_INDEX]);
  const file = path.join(DIST, zipName(target));
  writeIfChanged(file, zip(files));
  console.log(`built ${path.relative(ROOT, out)}/ and ${path.relative(ROOT, file)} (${(statSync(file).size / 1024).toFixed(0)} KB)`);
  if (target === 'chrome' && process.argv.includes('--crx')) {
    if (process.stdin.isTTY) throw new Error('Pass the signing key on stdin, not the command line');
    const { name, id, crx, xml } = signedRelease(files, zip, {
      pem: readFileSync(0),
      expectedId: process.env.CRX_EXTENSION_ID,
      repository: process.env.GITHUB_REPOSITORY ?? 'aslmylmz/lapwing',
    });
    writeIfChanged(path.join(DIST, name), crx);
    writeIfChanged(path.join(DIST, 'update.xml'), Buffer.from(xml));
    console.log(`built dist/${name} and dist/update.xml (extension ID: ${id})`);
  }
}
