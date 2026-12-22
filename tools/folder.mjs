/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Brings a folder up to date in place, instead of deleting it and writing it
 * again, for two reasons. A browser may be running from it, and reads the
 * scripts for a page as it goes. And a disk that is synced (a Desktop in
 * iCloud, say) answers a folder that is deleted and back a moment later with a
 * copy next to it: "chrome 2", or "generated_indexed_rulesets 2". With that
 * last one inside _metadata, Chrome refuses to load the extension.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function writeIfChanged(file, data) {
  if (existsSync(file) && readFileSync(file).equals(data)) return;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

/**
 * Make `dir` hold exactly `files` (path → bytes), writing only what differs.
 * `leave` names paths inside it that belong to somebody else and stay as they are.
 */
export function bringUpToDate(dir, files, leave = []) {
  const ours = new Set([...files.keys(), ...leave]);
  const above = new Set();
  for (const name of ours) for (let p = path.posix.dirname(name); p !== '.'; p = path.posix.dirname(p)) above.add(p);
  const clear = (sub) => {
    for (const entry of readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      const p = path.posix.join(sub, entry.name);
      if (above.has(p) && entry.isDirectory()) clear(p);
      else if (!leave.includes(p) && !(files.has(p) && entry.isFile())) rmSync(path.join(dir, p), { recursive: true, force: true });
    }
  };
  if (existsSync(dir)) clear('');
  for (const [name, data] of files) writeIfChanged(path.join(dir, name), data);
}
