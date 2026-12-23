// Daily backups of HQ's database (posts, scripts, settings, inbox) and the two config files.
// data/ is not in git, so without this one bad write or a dead disk loses everything.
// Each backup is a folder data/backups/<YYYY-MM-DD-HHmm>/ holding hq.db (a VACUUM INTO copy: consistent while
// HQ runs), hq.config.json and cook-accounts.json. The newest KEEP are kept. Secrets (.env) are never copied.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { db } from './db.js';
import { DATA_DIR, REPO } from './env.js';
import { CONFIG_FILE } from './config.js';
import { freeGB } from './media.js';

export const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const KEEP = 14;
const DAY = 24 * 3600e3;
const NAME = /^\d{4}-\d{2}-\d{2}-\d{4}$/;
let running = null;

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

const sizeOf = (dir) => {
  let n = 0;
  for (const f of fs.readdirSync(dir)) { try { n += fs.statSync(path.join(dir, f)).size; } catch {} }
  return n;
};

export function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR)
    .filter((n) => NAME.test(n) && fs.existsSync(path.join(BACKUP_DIR, n, 'hq.db')))
    .sort().reverse()
    .map((n) => {
      const dir = path.join(BACKUP_DIR, n);
      return { name: n, at: fs.statSync(path.join(dir, 'hq.db')).mtime.toISOString(), bytes: sizeOf(dir) };
    });
}

function prune() {
  for (const b of listBackups().slice(KEEP)) fs.rmSync(path.join(BACKUP_DIR, b.name), { recursive: true, force: true });
}

// One backup at a time; a second call while one runs gets the same result. Two in the same minute: the second
// replaces the first (same folder name), so the list never has near-duplicates.
export function backupNow(reason = 'daily') {
  if (running) return running;
  running = (async () => {
    if (freeGB() < 1) throw new Error(`Not enough free disk for a backup (${freeGB().toFixed(1)} GB free)`);
    const name = stamp();
    const dir = path.join(BACKUP_DIR, name);
    const tmp = dir + '.part';
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    try {
      db.exec(`VACUUM INTO '${path.join(tmp, 'hq.db').replaceAll("'", "''")}'`);
      for (const f of [CONFIG_FILE, path.join(REPO, 'cook-accounts.json')]) {
        if (fs.existsSync(f)) fs.copyFileSync(f, path.join(tmp, path.basename(f)));
      }
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(tmp, dir);
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
    prune();
    return { name, reason };
  })().finally(() => { running = null; });
  return running;
}

export function backupStatus() {
  const list = listBackups();
  const free = freeGB();
  return {
    dir: BACKUP_DIR,
    keep: KEEP,
    last: list[0] || null,
    count: list.length,
    bytes: list.reduce((n, b) => n + b.bytes, 0),
    backups: list,
    freeGB: Math.round(free * 10) / 10,
    lowDisk: free < 15,
  };
}

// Shows the newest backup in Finder on the Mac (nothing visible happens on the phone).
export function revealBackups() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const last = listBackups()[0];
  const args = last ? ['-R', path.join(BACKUP_DIR, last.name, 'hq.db')] : [BACKUP_DIR];
  return new Promise((ok) => execFile('/usr/bin/open', args, () => ok({ ok: true })));
}

// Hourly check: back up when the newest backup is about a day old (or there is none). First check a minute after start.
export function startBackups(onDone = () => {}) {
  const tick = () => {
    const last = listBackups()[0];
    if (last && Date.now() - Date.parse(last.at) < DAY - 10 * 60e3) return;
    backupNow('daily').then((r) => onDone(null, r), (e) => onDone(e));
  };
  setTimeout(tick, 60e3);
  setInterval(tick, 3600e3);
}
