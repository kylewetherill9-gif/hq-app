// treg lookups that cost nothing: every call goes through the tool's ":free" id (200 a day each), which treg refuses rather
// than charges once the day's are used. Used for a trending post's real pictures (trendcopy.js) and for searching Instagram by
// keyword or name (trendfind.js). The paid pulls of the watched accounts are swipestatus.js.
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { TREG } from './swipestatus.js';

const PATH = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].join(':');

export function tregFree(tool, data, { timeout = 75e3 } = {}) {
  return new Promise((ok, no) => execFile(TREG, ['call', `${tool}:free`, '--data', JSON.stringify(data)], { timeout, maxBuffer: 1 << 26, env: { ...process.env, PATH } }, (err, out, stderr) => {
    const text = String(out || ''), said = `${stderr || ''} ${err ? text : ''}`;
    if (err?.code === 'ENOENT') return no(new Error('treg isn’t installed on this Mac'));
    if (err?.killed) return no(new Error('the lookup took too long'));
    if (/log ?in|not signed in|unauthori[sz]ed/i.test(said) && err) return no(new Error('treg isn’t signed in on this Mac. Open Terminal and run treg login'));
    if (/daily[_ ]free|free (calls|uses|quota)|used up/i.test(said) && err) return no(new Error('today’s free lookups are used up. They come back tomorrow'));
    try {
      const j = JSON.parse(text.slice(text.indexOf('{')));
      if (j.error) throw new Error(String(j.error.message || j.error).slice(0, 160));
      ok(j);
    } catch (e) { no(err ? new Error('Instagram didn’t answer the lookup') : e instanceof SyntaxError ? new Error('the lookup came back broken') : e); }
  }));
}
