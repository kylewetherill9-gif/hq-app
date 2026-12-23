// The nightly refresh of Trending on a PC: the service looks once a minute whether it is time. 4:30 in the morning, or as
// soon as the PC is awake after that. The switch is a file, so it stays as you left it:
//   node app/hq/windows/nightly.mjs on | off
import fs from 'node:fs';
import cp from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from '../server/platform.js';
import { REPO, DATA_DIR } from '../server/env.js';

const FILE = path.join(DATA_DIR, 'swipe/nightly.json');
const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; } };
const write = (v) => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(v)); };
const day = (d) => d.toLocaleDateString('sv');

export const nightlyDue = (now = new Date(), s = read()) => !!s?.on && s.last !== day(now) && now.getHours() * 60 + now.getMinutes() >= 4 * 60 + 30;
export function runNightly() {
  write({ ...read(), last: day(new Date()) });
  const fd = fs.openSync(path.join(DATA_DIR, 'swipe/daily.log'), 'a');
  cp.spawn(process.execPath, [path.join(REPO, 'scripts/swipe/daily.mjs')], { cwd: REPO, stdio: ['ignore', fd, fd] }).on('error', () => {});
  fs.closeSync(fd);
}
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const to = process.argv[2];
  if (!['on', 'off'].includes(to)) { console.log(`The nightly refresh is ${read()?.on ? 'on' : 'off'}. Change it with: node app/hq/windows/nightly.mjs on | off`); process.exit(to ? 1 : 0); }
  // Switched on after 4:30 it starts tomorrow, not this minute.
  write({ on: to === 'on', last: nightlyDue(new Date(), { on: true }) ? day(new Date()) : read()?.last });
  console.log(to === 'on' ? 'The nightly refresh is on: every day at 4:30, or when the PC wakes up after that. Log: app/hq/data/swipe/daily.log' : 'The nightly refresh is off.');
}
