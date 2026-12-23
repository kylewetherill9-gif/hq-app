// Keeps HQ running on a PC, without a window (on a Mac, macOS does this). It starts the server, starts it again if it ever
// stops, writes what it says to data/server.log, and runs the nightly refresh of Trending when that is switched on.
//   node windows/serve.mjs --start   starts it and ends: what the shortcut in the Startup folder does when you sign in
//   node windows/serve.mjs           the service itself (there is only ever one)
import fs from 'node:fs';
import net from 'node:net';
import cp from 'node:child_process';
import path from '../server/platform.js';
import { nightlyDue, runNightly } from './nightly.mjs';
import { ROOT, WIN, DATA_DIR, LOG, PIPE, tell, startService } from './names.mjs';

if (process.argv.includes('--start')) { if (!(await tell('status'))) await startService(); process.exit(0); }

fs.mkdirSync(DATA_DIR, { recursive: true });
if ((fs.statSync(LOG, { throwIfNoEntry: false })?.size || 0) > 5e6) fs.renameSync(LOG, path.join(DATA_DIR, 'server.old.log'));
const say = (s) => fs.appendFileSync(LOG, `${new Date().toLocaleString('sv')} ${s}\n`);

const since = Date.now();
let hq = null, at = 0, timer = null, stopping = false;
function start() {
  clearTimeout(timer); timer = null; at = Date.now();
  const fd = fs.openSync(LOG, 'a');
  // The fourth pipe closes when this service ends, and the server then ends too: it never runs on by itself.
  const p = hq = cp.spawn(process.execPath, [path.join(ROOT, 'server/index.js')], { cwd: ROOT, stdio: ['ignore', fd, fd, 'ipc'] });
  fs.closeSync(fd);
  p.on('error', (e) => say(`The server didn't start: ${e.message}`));
  p.on('close', (code) => {
    if (hq !== p) return;
    hq = null;
    if (stopping) return;
    const rest = Date.now() - at < 10e3 ? 10e3 : 500; // one that stops at once waits, so it can't spin
    say(`The server stopped (${code}). Starting it again in ${rest / 1000} s.`);
    timer = setTimeout(start, rest);
  });
}
const end = () => new Promise((done) => { clearTimeout(timer); const p = hq; if (!p) return done(); hq = null; p.once('close', done); p.kill(); });

const orders = {
  status: () => ({ since, pid: process.pid, server: hq?.pid || null }),
  restart: async () => { await end(); start(); return orders.status(); },
  stop: async () => { stopping = true; await end(); setTimeout(() => process.exit(0), 100); return { stopped: true }; },
};
const door = net.createServer((c) => {
  c.on('error', () => {});
  c.once('data', async (d) => c.end(JSON.stringify((await orders[String(d).trim()]?.()) ?? { error: 'unknown' })));
});
door.on('error', async (e) => {
  if (e.code !== 'EADDRINUSE') { say(`The service didn't start: ${e.message}`); process.exit(1); }
  if (await tell('status')) process.exit(0); // it is running already
  if (WIN) process.exit(1);
  fs.rmSync(PIPE, { force: true }); door.listen(PIPE);
});
door.listen(PIPE, () => {
  say('Service started'); start();
  setInterval(() => { if (nightlyDue()) runNightly(); }, 60e3);
});
