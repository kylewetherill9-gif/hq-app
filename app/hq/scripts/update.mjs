// Puts the newest version of HQ on this computer. The server starts it (Settings → Software Update), so does `hq update`.
// It runs by itself, because HQ restarts halfway through. Everything is tried out before HQ is touched, and a version that
// doesn't build, doesn't start or doesn't answer is taken off again:
//   1. a copy of the database   2. the new code, merged with anything you changed   3. the screens, built to one side
//   4. a trial start of the new server on an empty database   5. the restart, and does it answer?
// Your posts, settings, logins and spaces live outside git, so an update never writes to them. If you (or Claude) changed
// HQ's own code: changes that fit stay; where both changed the same lines, your version of clients/ and swipe/ wins and
// the new version wins in HQ's code, for those lines only: the rest of your changes in that file stay. Everything you had
// changed is also saved in data/update/<version>/your-changes.patch.
import fs from 'node:fs';
import os from 'node:os';
import path from '../server/platform.js';
import cp from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, REPO, DATA_DIR } from '../server/env.js';
import { PORT } from '../server/config.js';
import { git, lookUp, localVersion, writeState, readState, WORK } from '../server/release.js';

const WIN = process.platform === 'win32';
const DIST = path.join(ROOT, 'dist'), NEXT = path.join(WORK, 'dist-next'), OLD = path.join(WORK, 'dist-old');
const YOURS = /^(clients\/|swipe\/|hq\.config\.json$|setup\/)/;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const lines = (s) => s.split('\0').filter(Boolean);
const step = (text) => { writeState({ status: 'running', step: text, beat: new Date().toISOString(), pid: process.pid }); console.log(`→ ${text}`); };

// A program → resolves when it ends well, else throws with the end of what it said.
const run = (cmd, args, { timeout = 10 * 60e3, env = {}, shell = false } = {}) => new Promise((ok, no) => {
  const p = cp.spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { said = (said + d).slice(-6000); });
  const t = setTimeout(() => p.kill(), timeout);
  p.on('error', no);
  p.on('close', (code) => { clearTimeout(t); if (code === 0) ok(said); else no(new Error(said.trim().split('\n').slice(-6).join('\n') || `${path.basename(cmd)} stopped (${code})`)); });
});
function npmInstall() {
  const bin = path.dirname(process.execPath);
  const cli = [path.join(bin, 'node_modules/npm/bin/npm-cli.js'), path.join(bin, '../lib/node_modules/npm/bin/npm-cli.js'), path.join(bin, '../libexec/lib/node_modules/npm/bin/npm-cli.js')].find((f) => fs.existsSync(f));
  const args = ['install', '--no-audit', '--no-fund', '--no-save'];
  return cli ? run(process.execPath, [cli, ...args]) : run('npm', args, { shell: WIN });
}
const answers = async (port, seconds, version) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(400)) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/config`, { signal: AbortSignal.timeout(2000) });
      if (r.ok && (!version || (await r.json()).version === version)) return true;
    } catch {}
  }
  return false;
};

function saveDatabase() {
  const file = path.join(DATA_DIR, 'hq.db');
  if (!fs.existsSync(file)) return;
  const p = (n) => String(n).padStart(2, '0'), d = new Date();
  const dir = path.join(DATA_DIR, 'backups', `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`);
  fs.mkdirSync(dir, { recursive: true });
  const to = path.join(dir, 'hq.db');
  fs.rmSync(to, { force: true });
  const db = new DatabaseSync(file);
  try { db.exec('PRAGMA busy_timeout = 10000'); db.exec(`VACUUM INTO '${to.replaceAll("'", "''")}'`); } finally { db.close(); }
}

// The new server, started on an empty database and a spare port with none of its jobs: does it start at all?
async function trialStart(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-try-')), port = 20000 + Math.floor(Math.random() * 20000);
  let said = '';
  const p = cp.spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HQ_DATA_DIR: dir, HQ_PORT: String(port), HQ_TRIAL: '1' } });
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { said = (said + d).slice(-3000); });
  const gone = new Promise((r) => { p.on('close', () => r(false)); p.on('error', () => r(false)); });
  const ok = await Promise.race([answers(port, 40, version), gone]);
  p.kill(); await gone;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  if (!ok) throw new Error(`The new version didn’t start: ${said.trim().split('\n').slice(-4).join(' ')}`);
}

async function restart() {
  if (process.env.HQ_RESTART) return run(process.execPath, [process.env.HQ_RESTART]); // the tests bring their own
  const file = path.join(ROOT, 'windows/restart.mjs');
  await (WIN ? run(process.execPath, [file]) : run('/bin/bash', [path.join(ROOT, 'bin/restart.sh')]));
}

// A file of HQ's code both sides changed: the new version's lines where they clash, yours everywhere else. False when there
// is nothing to mix (one side deleted it, both added it, a picture) or it must be the new version's as a whole.
const WHOLE = /(^|\/)(releases|package-lock)\.json$/;
async function mix(f, theNew) {
  if (WHOLE.test(f)) return false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-mix-'));
  try {
    const [base, ours, theirs] = [1, 2, 3].map((n) => path.join(dir, String(n)));
    for (const [n, to] of [[1, base], [2, ours], [3, theirs]]) fs.writeFileSync(to, await git(['show', `:${n}:${f}`]));
    const text = await git(['merge-file', '-p', `--${theNew}`, ours, base, theirs]);
    await git(['checkout', `--${theNew}`, '--', f]); // the file as git writes it here, so it keeps its mode
    fs.writeFileSync(path.join(REPO, f), text);
    await git(['add', '--', f]);
    return true;
  } catch { return false; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// Files both sides changed: yours stay yours, HQ's code takes the new version's lines (yours are kept in the patch).
// During a merge the new version is "theirs"; when your unsaved changes go back on top of it, it is "ours".
async function settle(theNew) {
  const files = [...new Set(lines(await git(['diff', '--name-only', '--diff-filter=U', '-z'])))];
  const mine = theNew === 'theirs' ? 'ours' : 'theirs';
  for (const f of files) {
    const side = YOURS.test(f) ? mine : theNew;
    if (side === theNew && await mix(f, theNew)) continue;
    try { await git(['checkout', `--${side}`, '--', f]); await git(['add', '--', f]); } catch { await git(['rm', '-f', '-q', '--ignore-unmatch', '--', f]); }
  }
  return files;
}

async function update() {
  fs.mkdirSync(WORK, { recursive: true });
  step('Looking for the newest version');
  const from = localVersion(), found = await lookUp();
  if (!found.releases.length) { writeState({ status: 'idle', step: null, latest: null, checkedAt: new Date().toISOString() }); console.log(`✓ HQ ${from} is the newest version`); return; }
  const version = found.version, keep = path.join(WORK, version);
  if (fs.existsSync(path.join(REPO, '.git/MERGE_HEAD')) || fs.existsSync(path.join(REPO, '.git/rebase-merge'))) throw new Error('HQ’s folder has an unfinished git merge. Ask Claude to finish or cancel it, then update again.');
  writeState({ from, to: version, startedAt: new Date().toISOString(), error: null, clashed: [] });

  step('Saving a copy of your posts and settings');
  saveDatabase();

  const before = (await git(['rev-parse', 'HEAD'])).trim();
  const base = (await git(['merge-base', before, found.commit]).catch(() => '')).trim();
  if (!base) throw new Error('This copy of HQ doesn’t share its history with the one that ships updates. Ask whoever gave you HQ for the setup link.');
  const lock = async (c) => git(['show', `${c}:app/hq/package-lock.json`]).catch(() => '');
  const aside = []; // your own new files that sit where the update puts one of its own
  let stash = null, swapped = false, installed = false, clashed = [];

  // Everything as it was, whatever step this got to.
  const back = async () => {
    await git(['merge', '--abort']).catch(() => {});
    await git(['reset', '--hard', '-q', before]);
    for (const f of aside) { const to = path.join(REPO, f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(keep, 'files', f), to); }
    if (stash) { await git(['stash', 'apply', '-q', stash]); await git(['reset', '-q']); await dropStash(); }
    if (installed) await npmInstall().catch(() => {});
    if (swapped && fs.existsSync(OLD)) { fs.rmSync(DIST, { recursive: true, force: true }); fs.renameSync(OLD, DIST); const t = new Date(); fs.utimesSync(path.join(DIST, 'index.html'), t, t); }
  };
  const dropStash = async () => {
    const at = (await git(['stash', 'list', '--format=%H'])).trim().split('\n').indexOf(stash);
    if (at >= 0) await git(['stash', 'drop', '-q', `stash@{${at}}`]);
  };

  try {
    step('Getting the new version');
    // package-lock.json changes by itself when npm runs: not a change of yours.
    await git(['checkout', '-q', '--', 'app/hq/package-lock.json']).catch(() => {});
    if ((await git(['status', '--porcelain', '--untracked-files=no'])).trim()) {
      fs.mkdirSync(keep, { recursive: true });
      await git(['stash', 'push', '-q', '-m', `HQ update to ${version}`]);
      stash = (await git(['rev-parse', 'refs/stash'])).trim();
    }
    const yourWork = await git(['diff', base, stash || before, '--', 'app', 'scripts', '.claude', 'docs']);
    const adds = lines(await git(['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', before, found.commit]));
    const loose = new Set(lines(await git(['ls-files', '--others', '-z'])));
    for (const f of adds.filter((x) => loose.has(x))) {
      const to = path.join(keep, 'files', f);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(REPO, f), to);
      fs.rmSync(path.join(REPO, f));
      aside.push(f);
    }
    try { await git(['merge', '--no-edit', '-q', found.commit]); } catch (e) {
      if (!fs.existsSync(path.join(REPO, '.git/MERGE_HEAD'))) throw e;
      clashed.push(...(await settle('theirs')));
      await git(['commit', '-q', '--no-verify', '-m', `HQ ${version}`]);
    }
    if (stash) {
      try { await git(['stash', 'apply', '-q', stash]); } catch (e) {
        const both = await settle('ours');
        if (!both.length) throw e;
        clashed.push(...both);
      }
      await git(['reset', '-q']);
    }
    clashed = [...new Set([...clashed, ...aside])].filter((f) => !YOURS.test(f));
    if (clashed.length) { fs.mkdirSync(keep, { recursive: true }); fs.writeFileSync(path.join(keep, 'your-changes.patch'), yourWork); }

    if ((await lock(before)) !== (await lock('HEAD')) || !fs.existsSync(path.join(ROOT, 'node_modules/vite'))) {
      step('Getting the parts it needs');
      installed = true;
      await npmInstall();
    }

    step('Building the screens');
    fs.rmSync(NEXT, { recursive: true, force: true });
    await run(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'error', '--outDir', NEXT, '--emptyOutDir']);
    if (!fs.existsSync(path.join(NEXT, 'index.html'))) throw new Error('The screens didn’t build');

    step('Trying it out');
    await trialStart(version);

    step('Restarting HQ');
    fs.rmSync(OLD, { recursive: true, force: true });
    if (fs.existsSync(DIST)) fs.renameSync(DIST, OLD);
    swapped = true;
    fs.renameSync(NEXT, DIST);
    let slip = null;
    await restart().catch((e) => { slip = e; });
    if (!(await answers(PORT, 60, version))) throw slip || new Error('The new version didn’t answer after the restart');
  } catch (e) {
    console.error(e.message);
    step('Putting the version you had back');
    const restarted = swapped;
    await back();
    if (restarted) { await restart().catch(() => {}); await answers(PORT, 60); }
    throw e;
  }
  if (stash) await dropStash();
  for (const d of [OLD, NEXT]) fs.rmSync(d, { recursive: true, force: true });
  writeState({ status: 'done', step: null, latest: null, doneAt: new Date().toISOString(), clashed, patch: clashed.length ? path.join(keep, 'your-changes.patch') : null });
  console.log(`✓ HQ ${version} is on${clashed.length ? `\n! You had changed the same lines in ${clashed.join(', ')}. The new version’s are in place for those; your lines are in ${path.join(keep, 'your-changes.patch')}` : ''}`);
}

// Only one at a time. One that died (the computer went off) doesn't block the next.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const was = readState();
if (was.status === 'running' && was.pid && was.pid !== process.pid && alive(was.pid) && Date.now() - Date.parse(was.beat) < 30 * 60e3) { console.log('HQ is updating already'); process.exit(1); }
try { await update(); } catch (e) {
  writeState({ status: 'failed', step: null, error: String(e.message || e).slice(0, 600), failedAt: new Date().toISOString() });
  console.error(`✗ Not updated. HQ is as it was: ${e.message}`);
  process.exit(1);
}
