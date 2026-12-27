// Which version of HQ this is, and which one is out. The list of versions is releases.json (newest first); a new version
// is out once that file changes on GitHub, so work that isn't shipped yet never reaches anyone.
// Used by the server (update.js) and by the updater itself (scripts/update.mjs), so nothing here may open the database.
import fs from 'node:fs';
import path from './platform.js';
import cp from 'node:child_process';
import { ROOT, REPO, DATA_DIR } from './env.js';

export const FEED = process.env.HQ_UPDATE_REPO || 'https://github.com/kylewetherill9-gif/hq-app.git';
export const BRANCH = process.env.HQ_UPDATE_BRANCH || (process.platform === 'win32' ? 'windows' : 'main');
export const LIST = 'app/hq/releases.json';
export const WORK = path.join(DATA_DIR, 'update'); // the updater's own folder: its state, the old screens, kept files
const STATE = path.join(WORK, 'state.json');

const GIT = [process.env.HQ_GIT, '/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git', 'C:/Program Files/Git/cmd/git.exe',
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs/Git/cmd/git.exe')].find((p) => p && fs.existsSync(p)) || 'git';
// Runs git in the HQ folder → what it says. It never stops to ask for a password.
export const git = (args, { timeout = 60e3, cwd = REPO } = {}) => new Promise((ok, no) => {
  cp.execFile(GIT, ['-c', 'core.quotepath=off', '-c', 'user.name=HQ update', '-c', 'user.email=update@hq.local', '-c', 'commit.gpgsign=false', ...args],
    { cwd, timeout, maxBuffer: 64e6, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', LC_ALL: 'C' } },
    (e, out, err) => (e ? no(Object.assign(new Error(String(err || out || e.message).trim().split('\n').slice(-3).join(' ')), { code: e.code })) : ok(out)));
});

const list = (text) => { const l = JSON.parse(text); if (!Array.isArray(l) || !l[0]?.version) throw new Error('The list of versions can’t be read'); return l; };
export const localReleases = () => { try { return list(fs.readFileSync(path.join(ROOT, 'releases.json'), 'utf8')); } catch { return []; } };
export const localVersion = () => localReleases()[0]?.version || '1.0.0';
// 1.10.0 is newer than 1.9.2.
export function newer(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

export const isClone = () => fs.existsSync(path.join(REPO, '.git'));

// Asks GitHub → { version, commit, releases: the ones newer than this copy }. `commit` is the last one that shipped a
// version (the last change to releases.json along the branch itself), not whatever was pushed after it.
export async function lookUp() {
  if (!isClone()) throw Object.assign(new Error('This copy of HQ was downloaded as a folder, so it can’t update itself. Ask whoever gave you HQ for the setup link.'), { code: 'NOCLONE' });
  const shallow = (await git(['rev-parse', '--is-shallow-repository'])).trim() === 'true';
  await git(['fetch', '--quiet', '--no-tags', ...(shallow ? ['--unshallow'] : []), FEED, `+refs/heads/${BRANCH}:refs/hq/latest`], { timeout: 5 * 60e3 });
  const commit = (await git(['log', '--first-parent', '-m', '-1', '--format=%H', 'refs/hq/latest', '--', LIST])).trim();
  if (!commit) return { version: localVersion(), commit: null, releases: [] };
  const all = list(await git(['show', `${commit}:${LIST}`]));
  const mine = localVersion();
  return { version: all[0].version, commit, releases: all.filter((r) => newer(r.version, mine)) };
}

// How the update is going, kept in a file: the server restarts halfway through, and the screen picks it up again.
export const readState = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } };
export function writeState(patch) {
  fs.mkdirSync(WORK, { recursive: true });
  const next = { ...readState(), ...patch };
  fs.writeFileSync(`${STATE}.tmp`, JSON.stringify(next, null, 2));
  fs.renameSync(`${STATE}.tmp`, STATE);
  return next;
}
