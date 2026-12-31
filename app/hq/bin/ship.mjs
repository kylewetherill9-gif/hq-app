#!/usr/bin/env node
// ship: sends a new version of HQ to everyone who has it. For the owner of the GitHub repo only (GitHub refuses anyone else).
// Every HQ then shows it in Settings → Software Update. Nothing you push reaches people until you ship.
//
//   node app/hq/bin/ship.mjs --title "Faster planner" --note "The planner opens at once" --note "…"  [--big]
//        runs the checks, adds the version to releases.json (1.1.0 → 1.1.1, --big → 1.2.0), commits, sends it to Macs
//        (main), then merges it into the PC version (windows) and sends that
//   node app/hq/bin/ship.mjs --windows   finishes the PC version after a clash was sorted out by hand
//   --dry   does everything except sending
import fs from 'node:fs';
import path from '../server/platform.js';
import cp from 'node:child_process';
import { ROOT, REPO, DATA_DIR } from '../server/env.js';
import { localReleases, FEED } from '../server/release.js';

const args = process.argv.slice(2), all = (k) => args.flatMap((a, i) => (a === `--${k}` ? [args[i + 1]] : [])).filter(Boolean), has = (k) => args.includes(`--${k}`);
const stop = (t) => { console.error(`✗ ${t}`); process.exit(1); };
const out = (cmd, a, cwd = REPO) => cp.execFileSync(cmd, a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const show = (cmd, a, cwd = ROOT) => cp.execFileSync(cmd, a, { cwd, stdio: 'inherit' });
const PC = path.join(DATA_DIR, 'ship-windows');
const send = (branch, cwd) => { if (has('dry')) console.log(`  (dry run: ${branch} not sent)`); else show('git', ['push', FEED, `HEAD:${branch}`], cwd); };

function windows() {
  const app = path.join(PC, 'app/hq');
  if (!fs.existsSync(PC)) {
    out('git', ['fetch', '-q', FEED, '+refs/heads/windows:refs/hq/windows']);
    out('git', ['worktree', 'add', '-q', '--detach', PC, 'refs/hq/windows']);
    try { out('git', ['merge', '--no-edit', out('git', ['rev-parse', 'HEAD'])], PC); } catch {
      const f = out('git', ['diff', '--name-only', '--diff-filter=U'], PC);
      if (!f) stop('The merge into the PC version failed');
      stop(`Macs have it. The PC version clashes in:\n  ${f.replaceAll('\n', '\n  ')}\nSort those out in ${PC} (keep "./platform.js" for path), commit there, then run: node app/hq/bin/ship.mjs --windows`);
    }
  }
  if (out('git', ['status', '--porcelain', '--untracked-files=no'], PC)) stop(`Commit the changes in ${PC} first`);
  if (!fs.existsSync(path.join(app, 'node_modules'))) fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'), 'dir');
  show(process.execPath, ['scripts/check.mjs'], app);
  show(process.execPath, ['--test', 'test/*.test.mjs'], app);
  send('windows', PC);
  fs.rmSync(path.join(app, 'node_modules'), { force: true });
  out('git', ['worktree', 'remove', '--force', PC]);
  console.log('✓ PCs get it');
}

// Someone's own HQ (another repo, often private) must never go out to everyone: only a copy of the repo that ships may.
const name = (u) => u.replace(/\.git$/, '').replace(/\/+$/, '').split(/[/:]/).slice(-2).join('/').toLowerCase();
let origin = ''; try { origin = out('git', ['remote', 'get-url', 'origin']); } catch {}
if (name(origin) !== name(FEED)) stop(`This copy of HQ comes from ${origin ? name(origin) : 'nowhere on GitHub'}, not ${name(FEED)}, so it can’t send versions out. Ship from a copy of ${name(FEED)}.`);

if (has('windows')) { windows(); process.exit(0); }
const notes = all('note'), title = all('title')[0];
if (!title || !notes.length) stop('Say what’s new: --title "…" --note "…" (one --note per change, in plain words)');
if (out('git', ['rev-parse', '--abbrev-ref', 'HEAD']) !== 'main') stop('Ship from the main branch');
if (out('git', ['status', '--porcelain', '--untracked-files=no'])) stop('Commit your changes first');
out('git', ['fetch', '-q', FEED, '+refs/heads/main:refs/hq/latest']);
try { out('git', ['merge-base', '--is-ancestor', 'refs/hq/latest', 'HEAD']); } catch { stop('GitHub has changes this copy doesn’t. Get them first: git pull'); }
show(process.execPath, ['scripts/check.mjs']);
show(process.execPath, ['--test', 'test/*.test.mjs']);

const list = localReleases(), [a, b, c] = (list[0]?.version || '1.0.0').split('.').map(Number), d = new Date();
const version = has('big') ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
fs.writeFileSync(path.join(ROOT, 'releases.json'), `${JSON.stringify([{ version, date, title, notes }, ...list], null, 2)}\n`);
out('git', ['commit', '-q', '-m', `HQ ${version}: ${title}`, '--', 'app/hq/releases.json']);
send('main', REPO);
console.log(`✓ HQ ${version} is out for Macs`);
windows();
