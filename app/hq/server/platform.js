// What differs between a Mac and a Windows PC, all in one place. The rest of HQ is the same code on both, so it imports
// `path` and everything below from here and never asks which computer it is on.
//   path        on a PC every path reads with forward slashes (C:/Users/…). Windows takes them, and HQ's own rules about
//               folders ("…/01 Weekly/…") then work on both. Only Explorer wants backslashes: showFile() turns them back.
//   tool()      where ffmpeg, yt-dlp, treg and the rest are installed
//   python()    the Python that runs HQ's helpers · BROWSER draws the slides
//   showFile() openWeb()   Finder or Explorer, and the browser
import fs from 'node:fs';
import os from 'node:os';
import node from 'node:path';
import cp from 'node:child_process';

export const WIN = process.platform === 'win32';
export const MAC = process.platform === 'darwin';

// ---------- paths ----------
const fwd = (s) => s.replace(/\\/g, '/');
export const pcPath = { ...node.win32, sep: '/' };
for (const f of ['join', 'resolve', 'normalize', 'dirname', 'relative', 'format']) pcPath[f] = (...a) => fwd(node.win32[f](...a));
pcPath.parse = (p) => { const x = node.win32.parse(p); return { ...x, root: fwd(x.root), dir: fwd(x.dir) }; };
const path = WIN ? pcPath : node;
export default path;

const HOME = os.homedir();
const dirs = (d) => { try { return fs.readdirSync(d).map((n) => path.join(d, n)); } catch { return []; } };
const found = (list) => list.find((p) => p && fs.existsSync(p)) || null;
const LOCAL = WIN && (process.env.LOCALAPPDATA || path.join(HOME, 'AppData/Local')), ROAMING = WIN && (process.env.APPDATA || path.join(HOME, 'AppData/Roaming'));
const PROGRAMS = WIN ? [process.env.ProgramFiles || 'C:/Program Files', process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', LOCAL] : [];

// Where programs live. On a PC winget puts them in its Links folder, or (without Developer Mode) deep in its Packages
// folder, and adds that to PATH only for programs started afterwards, so HQ looks there itself.
const packages = () => dirs(path.join(LOCAL, 'Microsoft/WinGet/Packages')).filter((d) => /ffmpeg|yt-dlp|astral-sh\.uv/i.test(path.basename(d)))
  .flatMap((d) => [d, ...dirs(d).flatMap((x) => [path.join(x, 'bin')])]).filter((d) => fs.existsSync(d));
export const TOOL_DIRS = WIN
  ? [path.join(HOME, '.local/bin'), path.join(LOCAL, 'Microsoft/WinGet/Links'), ...packages(), path.join(PROGRAMS[0], 'WinGet/Links'), path.join(PROGRAMS[0], 'nodejs')]
  : [path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
export const TOOL_PATH = [...TOOL_DIRS, ...(WIN ? [process.env.PATH || ''] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'])].join(node.delimiter);
export const tool = (name) => found(TOOL_DIRS.map((d) => path.join(d, WIN ? `${name}.exe` : name))) || name;
export const FFMPEG = tool('ffmpeg');
export const FFPROBE = tool('ffprobe');

// Python inside a venv, and the plain one. On a PC HQ's own copy comes first (the editing tools', else data/python, which
// windows/install.mjs makes): "python3" there is often only a stub that opens the Microsoft Store.
export const venvPython = (venv) => path.join(venv, WIN ? 'Scripts/python.exe' : 'bin/python');
let plain;
export function python(data) {
  if (!WIN) return 'python3';
  return found([venvPython(path.join(data, 'whisper/venv')), venvPython(path.join(data, 'python'))]) || (plain ??= found([
    ...[path.join(LOCAL, 'Programs/Python'), PROGRAMS[0]].flatMap(dirs).filter((d) => /Python3\d+$/.test(d)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((d) => path.join(d, 'python.exe')),
    path.join(LOCAL, 'Python/bin/python.exe')]) || 'python');
}

// The browser that draws the slides (never shown). A PC always has Edge, which draws them the same way.
export const BROWSER = WIN
  ? found([...PROGRAMS.map((d) => path.join(d, 'Google/Chrome/Application/chrome.exe')), ...PROGRAMS.map((d) => path.join(d, 'Microsoft/Edge/Application/msedge.exe'))]) || 'msedge.exe'
  : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// On a PC an open Chrome would take the job over and draw nothing, so the drawing gets a profile of its own.
export const browserArgs = (png) => (WIN ? [`--user-data-dir=${png}.browser`, '--no-first-run'] : []);

// Claude Code: where its installer puts it, else the copy inside the Claude desktop app, newest version first
// (Mac: …/claude-code/<version>/<build>/claude.app/Contents/MacOS/claude).
export function claudePlaces() {
  const fixed = WIN
    ? [path.join(HOME, '.local/bin/claude.exe'), path.join(LOCAL, 'Microsoft/WinGet/Links/claude.exe'), path.join(ROAMING, 'npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe')]
    : [path.join(HOME, '.local/bin/claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude'];
  const inside = WIN ? 'claude.exe' : 'claude.app/Contents/MacOS/claude';
  const roots = WIN
    ? [path.join(ROAMING, 'Claude/claude-code'), ...dirs(path.join(LOCAL, 'Packages')).filter((d) => /^Claude_/i.test(path.basename(d))).map((d) => path.join(d, 'LocalCache/Roaming/Claude/claude-code'))]
    : [path.join(HOME, 'Library/Application Support/Claude/claude-code')];
  const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
  const app = roots.flatMap(dirs).flatMap((v) => [v, ...dirs(v)].map((d) => ({ v: path.basename(v), p: path.join(d, inside) }))).filter((x) => fs.existsSync(x.p))
    .sort((a, b) => b.v.localeCompare(a.v, undefined, { numeric: true }) || mtime(b.p) - mtime(a.p));
  return [...fixed, ...app.map((x) => x.p)];
}

// What to type on this computer, for the messages that say so.
export const TERMINAL = WIN ? 'PowerShell' : 'Terminal';
export const EDITING_TOOLS = WIN ? 'powershell -ExecutionPolicy Bypass -File install.ps1 -Editing' : 'bash install.sh --editing';
export const NIGHTLY_ON = WIN ? 'node app/hq/windows/nightly.mjs on' : 'bash scripts/swipe/install-nightly.sh';

// HQ's own folders outside its own: things it can fetch again, and extra tools.
export const CACHES = WIN ? path.join(LOCAL, 'HQ Caches') : path.join(HOME, 'Library/Caches');
export const APP_SUPPORT = WIN ? LOCAL : path.join(HOME, 'Library/Application Support');

// ---------- the computer's own windows ----------
const back = (p) => p.replace(/\//g, '\\');
// A path or a file name that came from outside HQ (Claude, a phone), the way this computer can keep it.
export const tidyPath = (p) => (WIN && typeof p === 'string' ? fwd(p) : p);
export const fileName = (n) => (WIN ? n.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '') || 'file' : n);
const start = (cmd, args, o = {}) => new Promise((done) => { cp.spawn(cmd, args, { stdio: 'ignore', show: true, ...o }).on('error', () => done(false)).on('close', () => done(true)); });
// A folder opens; a file shows in its folder, picked out.
export function showFile(p) {
  const folder = fs.existsSync(p) && fs.statSync(p).isDirectory();
  if (!WIN) return start('/usr/bin/open', folder ? [p] : ['-R', p]);
  return start('explorer.exe', [folder ? `"${back(p)}"` : `/select,"${back(p)}"`], { windowsVerbatimArguments: true });
}
export const openWeb = (url) => (WIN ? start('rundll32.exe', ['url.dll,FileProtocolHandler', url]) : start('/usr/bin/open', [url]));

// ---------- starting programs ----------
// Claude Code, asked once. What to do goes in through stdin: a PC's command line ends at 32,000 characters.
export function startClaude(bin, prompt, args, o) {
  const p = cp.spawn(bin, ['-p', ...args], { ...o, stdio: ['pipe', 'pipe', 'pipe'] });
  p.stdin.on('error', () => {}); // it stopped before reading: its own message says why
  p.stdin.end(prompt);
  return p;
}
// What ffmpeg should do to a clip, for the same reason in a file on a PC.
export function graph(text, dir) {
  if (!WIN) return ['-filter_complex', text];
  const f = path.join(dir, 'graph.txt');
  fs.writeFileSync(f, text);
  return ['-/filter_complex', f];
}
// npx, without the .cmd file Node won't start by itself on a PC.
export function npx(args, o) {
  const cli = WIN && path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npx-cli.js');
  return cli && fs.existsSync(cli) ? cp.spawn(process.execPath, [cli, ...args], o) : cp.spawn('npx', args, { ...o, shell: WIN });
}
export function copyTree(from, to) {
  if (!fs.statSync(from).isDirectory()) return fs.copyFileSync(from, to);
  fs.mkdirSync(to, { recursive: true });
  for (const n of fs.readdirSync(from)) copyTree(path.join(from, n), path.join(to, n));
}

// ---------- what a PC needs before anything else runs ----------
if (WIN) {
  process.env.PATH = TOOL_PATH;
  process.env.PYTHONUTF8 = '1'; // Python would read and print in the PC's old code page
  // HQ runs without a window; every program it starts would open a black one of its own.
  const spawn = cp.ChildProcess.prototype.spawn;
  cp.ChildProcess.prototype.spawn = function hidden(o) { return spawn.call(this, { ...o, windowsHide: !o.show }); };
  // Windows won't move or remove a file while something looks at it (a virus scan, a player): wait a moment, try again.
  // And a synced drive (G:) is a disk of its own, where a move is a copy and then a delete.
  const { renameSync, rmSync } = fs, nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  fs.renameSync = (from, to) => {
    for (let n = 0; ; n++) {
      try { return renameSync(from, to); } catch (e) {
        if (e.code === 'EXDEV') { copyTree(from, to); return fs.rmSync(from, { recursive: true, force: true }); }
        if (n >= 12 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
        nap(10 * (n + 1));
      }
    }
  };
  fs.rmSync = (p, o = {}) => {
    try { return rmSync(p, { ...(o.recursive ? { maxRetries: 8, retryDelay: 50 } : {}), ...o }); } catch (e) {
      if (!fwd(String(p)).startsWith(`${fwd(os.tmpdir())}/`)) throw e; // left in Windows' own temp folder: not worth failing over
    }
  };
}
