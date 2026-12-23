// Restarts HQ on a PC so the newest changes show (`hq restart` runs it; the Mac's is bin/restart.sh).
//   1. The screens changed since the last build → builds them. That fails: HQ keeps the last good ones.
//   2. Checks the server's code. A mistake there: HQ keeps running the last good version.
//   3. Restarts the server and waits until it answers. An open window loads the new screens by itself.
import fs from 'node:fs';
import cp from 'node:child_process';
import path from '../server/platform.js';
import { ROOT, NAME, SERVE, tell, startService, stopService, answers, openWindow, olderThan, buildScreens } from './names.mjs';

const at = (...f) => f.map((x) => path.join(ROOT, x));
if (olderThan(...at('dist/index.html'), at('src', 'index.html', 'vite.config.js', 'public'), (n) => /^(icon-.*|apple-touch-icon)\.png$/.test(n))) {
  console.log('→ Building the screens');
  try { buildScreens(); } catch { console.log('✗ The screens didn’t build: HQ keeps the last good ones'); process.exit(1); }
}
try { cp.execFileSync(process.execPath, at('scripts/check.mjs'), { cwd: ROOT, stdio: 'inherit' }); } catch { console.log('✗ Not restarted: HQ keeps running the last good version'); process.exit(1); }

console.log('→ Server');
const s = await tell('status');
if (s && fs.statSync(SERVE).mtimeMs < s.since) await tell('restart'); // else the service itself changed, or isn't running
else { if (s) await stopService(); await startService(); }
if (!(await answers())) { console.log('✗ The server isn’t answering yet (see app/hq/data/server.log)'); process.exit(1); }
if (process.argv.includes('--open')) await openWindow();
console.log(`✓ ${NAME} restarted`);
