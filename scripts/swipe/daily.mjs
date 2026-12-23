// The swipe refresh on a PC: the same steps as daily.sh, in the same order (a test keeps the two alike). HQ's Refresh now
// button runs it, and at 4:30 in the morning the service does (node app/hq/windows/nightly.mjs on). While it works,
// data/swipe/running.json says which step it is on, for HQ to show.
import fs from 'node:fs';
import cp from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import path, { python } from '../../app/hq/server/platform.js';
import { REPO, DATA_DIR, readEnv } from '../../app/hq/server/env.js';

const NOW = path.join(DATA_DIR, 'swipe/running.json'), since = Date.now();
const has = (f) => fs.existsSync(path.join(REPO, f));
// Runs one step and prints what it says. A step that fails is noted and the rest goes on.
function step(script, ...args) {
  const line = [path.basename(script), ...args].join(' ');
  fs.writeFileSync(NOW, JSON.stringify({ pid: process.pid, since, step: line }));
  return new Promise((done) => {
    const p = cp.spawn(python(DATA_DIR), [path.join('scripts/swipe', script), ...args], { cwd: REPO, stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' } });
    p.on('error', (e) => { console.log(`! ${line}: ${e.message}`); done(false); }).on('close', (code) => done(code === 0));
  });
}

fs.mkdirSync(path.dirname(NOW), { recursive: true });
const alive = setInterval(() => { try { fs.utimesSync(NOW, new Date(), new Date()); } catch {} }, 20e3);
try {
  console.log(`=== swipe daily ${new Date().toLocaleString('sv').slice(0, 16)} ===`);
  await step('swipe.py', 'watchlist');
  await step('swipe.py', 'own');
  let watched = 0;
  try { const db = new DatabaseSync(path.join(DATA_DIR, 'swipe.db'), { readOnly: true }); watched = db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE on_watchlist=1 OR grp='own'").get().n; db.close(); } catch {}
  if (!watched) console.log('watchlist: no accounts yet (add some to swipe/watchlist.md); skipping the treg pull');
  else if (!(await step('treg_pull.py', '--pages', '1', '--reel-pages', '1', '--covers', '24', ...(has('swipe/fit.json') ? ['--fit', 'swipe/fit.json'] : [])))) console.log('watchlist: treg pull stopped (see above); carrying on');
  // Optional extra collectors, only when the script and its token are both there.
  const env = readEnv();
  if (has('scripts/swipe/meta_pull.py') && env.SWIPE_IG_TOKEN && !(await step('meta_pull.py'))) console.log('watchlist: Meta pull refused; carrying on');
  if (has('scripts/swipe/apify_pull.py') && env.APIFY_TOKEN) await step('apify_pull.py');
  await step('swipe.py', 'ingest');
  if (has('swipe/breakdowns') && fs.readdirSync(path.join(REPO, 'swipe/breakdowns')).some((f) => f.endsWith('.json'))) await step('swipe.py', 'breakdown');
  for (const s of ['analyse', 'export', 'daily']) await step('swipe.py', s);
  process.exitCode = (await step('swipe.py', 'status')) ? 0 : 1; // like daily.sh, whose last step decides
} finally { clearInterval(alive); fs.rmSync(NOW, { force: true }); }
