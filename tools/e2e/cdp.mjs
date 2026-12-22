// Minimal, dependency-free Chrome DevTools Protocol client over --remote-debugging-pipe.
//
// Branded Chrome (137+) ignores --load-extension, but still allows
// Extensions.loadUnpacked when the browser is started with
// --remote-debugging-pipe and --enable-unsafe-extension-debugging.
// Messages on the pipe are JSON documents separated by NUL bytes:
// Chrome reads commands from fd 3 and writes responses/events to fd 4.

import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

export function findChrome() {
  const hit = CANDIDATES.find((p) => existsSync(p));
  if (!hit) throw new Error('No Chrome/Chromium found. Set CHROME_PATH.');
  return hit;
}

export class CDPConnection {
  constructor(writable, readable) {
    this.writable = writable;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.closed = false;
    let buffer = Buffer.alloc(0);
    readable.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      let idx;
      while ((idx = buffer.indexOf(0)) >= 0) {
        const raw = buffer.subarray(0, idx).toString('utf8');
        buffer = buffer.subarray(idx + 1);
        if (raw) this.#dispatch(JSON.parse(raw));
      }
    });
    readable.on('close', () => {
      this.closed = true;
      for (const { reject, method } of this.pending.values()) reject(new Error(`CDP closed during ${method}`));
      this.pending.clear();
    });
  }

  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('CDP connection closed'));
    const id = ++this.nextId;
    const message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    this.writable.write(JSON.stringify(message) + '\0');
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }

  on(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  waitForEvent(predicate, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error('Timed out waiting for CDP event'));
      }, timeoutMs);
      const off = this.on((msg) => {
        if (predicate(msg)) {
          clearTimeout(timer);
          off();
          resolve(msg);
        }
      });
    });
  }

  #dispatch(msg) {
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const { resolve, reject, method } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
      else resolve(msg.result);
      return;
    }
    for (const listener of this.listeners) listener(msg);
  }
}

export async function launchChrome({ executablePath = findChrome(), headless = true, extraArgs = [], disableFeatures = [] } = {}) {
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'tmn-e2e-profile-'));
  const args = [
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-default-apps',
    '--disable-client-side-phishing-detection',
    '--metrics-recording-only',
    '--password-store=basic',
    '--use-mock-keychain',
    `--disable-features=${['Translate', 'OptimizationHints', 'MediaRouter', 'DialMediaRouteProvider', ...disableFeatures].join(',')}`,
    ...(headless ? ['--headless=new'] : []),
    ...extraArgs,
    'about:blank',
  ];
  const proc = spawn(executablePath, args, { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (d) => {
    stderr += d.toString();
    if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
  });
  const cdp = new CDPConnection(proc.stdio[3], proc.stdio[4]);
  const close = async () => {
    try {
      await Promise.race([cdp.send('Browser.close'), new Promise((r) => setTimeout(r, 3000))]);
    } catch {
      /* already gone */
    }
    if (proc.exitCode === null) proc.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 300));
    rmSync(userDataDir, { recursive: true, force: true });
  };
  return { proc, cdp, userDataDir, close, stderr: () => stderr };
}

/**
 * Load an unpacked extension, from a copy inside the throwaway profile: Chrome
 * writes its index of the blocking rules into the folder it loads, and your own
 * browser may be running from the one in dist/.
 */
export async function loadExtension({ cdp, userDataDir }, dir) {
  const copy = path.join(userDataDir, 'extension-under-test');
  cpSync(dir, copy, { recursive: true, filter: (src) => path.basename(src) !== '_metadata' });
  return (await cdp.send('Extensions.loadUnpacked', { path: copy })).id;
}

/** Attach to a target (flattened session) and return a helper bound to it. */
export async function attach(cdp, targetId) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const session = {
    sessionId,
    send: (method, params) => cdp.send(method, params, sessionId),
    // userGesture: run as if the user had just clicked (permissions.request needs it).
    async evaluate(expression, { awaitPromise = true, timeoutMs = 30000, userGesture = false } = {}) {
      const result = await Promise.race([
        cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture }, sessionId),
        new Promise((_, reject) => setTimeout(() => reject(new Error(`evaluate timed out: ${expression.slice(0, 80)}`)), timeoutMs)),
      ]);
      if (result.exceptionDetails) {
        const d = result.exceptionDetails;
        throw new Error(`Evaluation failed: ${d.exception?.description ?? d.text}`);
      }
      return result.result.value;
    },
  };
  return session;
}

export async function findTarget(cdp, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const hit = targetInfos.find(predicate);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Target not found in time');
}
