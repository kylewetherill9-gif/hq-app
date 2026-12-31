// Software Update: looks for a new version every few hours and when asked, and starts the updater (scripts/update.mjs).
import fs from 'node:fs';
import path from './platform.js';
import cp from 'node:child_process';
import { ROOT, DATA_DIR } from './env.js';
import { getSetting, setSetting, changed, log, listItems } from './db.js';
import { localVersion, localReleases, lookUp, readState, writeState, isClone, newer } from './release.js';

const VERSION = localVersion(), HISTORY = localReleases(); // what is running, not what the folder says halfway through an update
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
let looking = null, lookError = null;
export const version = () => VERSION;

export function updateStatus() {
  const s = readState();
  // The updater was cut off (the computer went off): say so instead of "updating" for ever.
  const cut = s.status === 'running' && s.pid && !alive(s.pid);
  const latest = s.latest && newer(s.latest.version, VERSION) ? s.latest : null;
  return {
    version: VERSION, system: process.platform === 'win32' ? 'Windows' : 'Mac', latest, history: HISTORY.slice(0, 10), clone: isClone(), auto: !!getSetting('auto_update'),
    checkedAt: s.checkedAt || null, looking: !!looking, lookError,
    status: cut ? 'failed' : s.status || 'idle', step: cut ? null : s.step || null,
    failure: cut ? 'The update was cut off. Press Update now to try again.' : s.status === 'failed' ? s.error : null,
    done: s.status === 'done' && s.to === VERSION ? { at: s.doneAt, clashed: s.clashed || [], patch: s.patch || null } : null,
  };
}

export function lookForUpdate() {
  if (looking) return looking;
  looking = (async () => {
    try {
      const f = await lookUp();
      lookError = null;
      if (readState().status !== 'running') writeState({ checkedAt: new Date().toISOString(), latest: f.releases.length ? { version: f.version, releases: f.releases } : null });
    } catch (e) {
      lookError = e.code === 'NOCLONE' ? e.message : /resolve host|connect|timed out|network/i.test(e.message) ? 'HQ couldn’t reach GitHub. Check the internet connection and try again.' : `HQ couldn’t look for updates: ${e.message}`;
    }
  })().finally(() => { looking = null; changed('update'); });
  return looking;
}

const posting = () => listItems().some((i) => i.stage === 'publishing' || i.meta?.cook?.status === 'sending');
export function startUpdate(by = 'owner') {
  const s = updateStatus();
  if (s.status === 'running') return s;
  if (!s.clone) return { error: 'This copy of HQ was downloaded as a folder, so it can’t update itself. Ask whoever gave you HQ for the setup link.' };
  if (posting()) return { error: 'A post is going out right now. Update when it’s done, in a minute or two.' };
  writeState({ status: 'running', step: 'Starting', beat: new Date().toISOString(), pid: null, error: null });
  const out = fs.openSync(path.join(DATA_DIR, 'update.log'), 'a');
  // On its own (detached): it has to outlive this server, which it restarts.
  const p = cp.spawn(process.execPath, [path.join(ROOT, 'scripts/update.mjs')], { cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
  p.on('error', (e) => { writeState({ status: 'failed', error: e.message }); changed('update'); });
  p.on('close', () => changed('update'));
  if (p.pid) writeState({ pid: p.pid });
  p.unref();
  fs.closeSync(out);
  log(by, 'note', `Updating HQ${s.latest ? ` to ${s.latest.version}` : ''}`);
  changed('update');
  return updateStatus();
}
export function setAuto(on) { setSetting('auto_update', !!on); changed('update'); return updateStatus(); }

// Checks a minute after the start and every 3 hours. With "Install by itself" on, a new version goes in at night, or as
// soon as no HQ window has been open for 20 minutes. One that failed isn't tried again by itself.
export function startUpdates(windows = () => 0) {
  let idleSince = Date.now();
  setTimeout(lookForUpdate, 60e3);
  setInterval(lookForUpdate, 3 * 3600e3);
  setInterval(() => {
    if (windows()) idleSince = Date.now();
    const s = updateStatus(), h = new Date().getHours();
    if (!s.auto || !s.latest || s.status === 'running') return;
    if (s.status === 'failed' && readState().to === s.latest.version) return;
    if ((h >= 2 && h < 5) || Date.now() - idleSince > 20 * 60e3) startUpdate('system');
  }, 60e3);
}
