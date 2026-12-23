// What the PC scripts share: this HQ's name and address, where its parts are, and how to talk to its background service.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import crypto from 'node:crypto';
import cp from 'node:child_process';
import path, { WIN, BROWSER } from '../server/platform.js';
import { CONFIG, PORT, REPO_ROOT } from '../server/config.js';
import { ROOT, DATA_DIR } from '../server/env.js';

export { WIN, PORT, REPO_ROOT, ROOT, DATA_DIR, BROWSER };
export const NAME = CONFIG.appName;
export const FILE_NAME = NAME.replace(/[<>:"/\\|?*]/g, '').replace(/[. ]+$/, '').trim() || 'HQ'; // what its shortcuts are called
export const URL_ = `http://localhost:${PORT}`;
export const LOG = path.join(DATA_DIR, 'server.log');
export const ICON = path.join(DATA_DIR, 'app.ico');
export const SERVE = path.join(ROOT, 'windows/serve.mjs');
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The service listens on a pipe only this computer has. The name comes from the folder, so two HQs don't mix.
const id = crypto.createHash('sha1').update(DATA_DIR.toLowerCase()).digest('hex').slice(0, 12);
export const PIPE = WIN ? `\\\\.\\pipe\\hq-${id}` : `${os.tmpdir()}/hq-${id}.sock`; // the second one is only for the tests on a Mac
// tell('status' | 'restart' | 'stop') → what the service answers, or null when it isn't running.
export const tell = (word) => new Promise((done) => {
  let said = '';
  const c = net.connect(PIPE, () => c.write(`${word}\n`));
  c.setTimeout(20e3, () => c.destroy());
  c.on('data', (d) => { said += d; }).on('error', () => {}).on('close', () => { try { done(JSON.parse(said)); } catch { done(null); } });
});
export async function startService() {
  cp.spawn(process.execPath, [SERVE], { cwd: ROOT, detached: true, stdio: 'ignore' }).unref();
  for (let n = 0; n < 40; n++) { const s = await tell('status'); if (s) return s; await wait(250); }
  return null;
}
export async function stopService() {
  if (!(await tell('stop'))) return false;
  for (let n = 0; n < 40 && (await tell('status')); n++) await wait(250);
  return true;
}
export async function answers(seconds = 30) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(400)) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/config`, { signal: AbortSignal.timeout(2000) })).ok) return true; } catch {}
  }
  return false;
}

// PowerShell, for what only it can do. `vars` reach the script as $env:…, so no name or path needs quoting.
export const powershell = (script, vars = {}) => cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
  `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { encoding: 'utf8', env: { ...process.env, ...vars } }).trim();

// HQ in a window of its own: Chrome (or Edge) without tabs or an address bar.
export const openWindow = (hash = '') => new Promise((done) => {
  cp.spawn(BROWSER, [`--app=${URL_}/${hash}`], { detached: true, stdio: 'ignore', show: true }).on('error', () => done(false)).on('spawn', () => done(true)).unref();
});
// The window that is already open comes to the front; without one, a new one opens on that page.
export function frontWindow(hash = '') {
  try { if (powershell('(New-Object -ComObject WScript.Shell).AppActivate($env:HQ_TITLE)', { HQ_TITLE: NAME }) === 'True') return Promise.resolve(true); } catch {}
  return openWindow(hash);
}

// Is `file` older than anything in these folders and files? (A build that no longer shows the newest code.)
export function olderThan(file, places, skip = () => false) {
  let t; try { t = fs.statSync(file).mtimeMs; } catch { return true; }
  const newer = (p) => { const s = fs.statSync(p, { throwIfNoEntry: false }); return !!s && (s.isDirectory() ? fs.readdirSync(p).some((n) => newer(path.join(p, n))) : !skip(path.basename(p)) && s.mtimeMs > t); };
  return places.some(newer);
}
// The screens, built into dist/.
export const buildScreens = () => cp.execFileSync(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit' });
