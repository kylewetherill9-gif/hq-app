// Installs HQ on a PC, once install.ps1 has seen that Node, ffmpeg, uv and a browser are there. Safe to run again any time.
//   1. the app's parts and the screens    2. the icon    3. the service: HQ runs from sign-in on, without a window
//   4. shortcuts on the desktop, in the Start menu and in the Startup folder    5. the hq command
// Nothing here needs an admin. node app/hq/windows/install.mjs --uninstall takes it all off again; your files stay.
import fs from 'node:fs';
import os from 'node:os';
import cp from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path, { python } from '../server/platform.js';
import { CONFIG_FILE } from '../server/config.js';
import { NAME, FILE_NAME, URL_, REPO_ROOT, ROOT, DATA_DIR, ICON, SERVE, LOG, BROWSER, powershell, stopService, startService, answers, openWindow, buildScreens } from './names.mjs';
import { drawIcon } from './icon.mjs';
import { makePython } from './editing-tools.mjs';

const BIN = path.join(os.homedir(), '.local/bin'), HQ = path.join(ROOT, 'bin/hq.mjs');
// The hq command, for PowerShell and cmd (hq.cmd) and for Git Bash (hq). Both only start hq-start.mjs beside them, which
// holds the folder's address: a .cmd file can't carry a letter like é.
export const command = {
  'hq.cmd': '@node "%~dp0hq-start.mjs" %*\r\n',
  hq: '#!/bin/sh\nexec node "$(cygpath -m "$(dirname "$0")")/hq-start.mjs" "$@"\n',
  'hq-start.mjs': `import ${JSON.stringify(pathToFileURL(HQ).href)};\n`,
};
const ours = () => { try { return fs.readFileSync(path.join(BIN, 'hq-start.mjs'), 'utf8') === command['hq-start.mjs']; } catch { return false; } };

// Desktop may live in OneDrive, so Windows itself says where the folders are.
const PLACES = "$at = @{ Desktop = [Environment]::GetFolderPath('Desktop'); Menu = [Environment]::GetFolderPath('Programs'); Startup = [Environment]::GetFolderPath('Startup') };";
function shortcut(where, name, target, args, { icon = '', minimized = false } = {}) {
  powershell(`${PLACES} $s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $at[$env:HQ_WHERE] ($env:HQ_LNK + '.lnk')));
    $s.TargetPath = $env:HQ_TARGET; $s.Arguments = $env:HQ_ARGS; $s.WorkingDirectory = $env:HQ_DIR; if ($env:HQ_ICON) { $s.IconLocation = $env:HQ_ICON + ',0' }; if ($env:HQ_MIN) { $s.WindowStyle = 7 }; $s.Save()`,
  { HQ_WHERE: where, HQ_LNK: name, HQ_TARGET: target.replaceAll('/', '\\'), HQ_ARGS: args, HQ_DIR: ROOT.replaceAll('/', '\\'), HQ_ICON: icon.replaceAll('/', '\\'), HQ_MIN: minimized ? '1' : '' });
}
const removeShortcuts = () => powershell(`${PLACES} foreach ($p in @((Join-Path $at.Desktop ($env:HQ_LNK + '.lnk')), (Join-Path $at.Menu ($env:HQ_LNK + '.lnk')), (Join-Path $at.Startup ($env:HQ_LNK + ' server.lnk')))) { if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p } }`, { HQ_LNK: FILE_NAME });

async function install() {
  if (!fs.existsSync(CONFIG_FILE)) throw new Error('Write hq.config.json first (SETUP.md step 4).');
  try { JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\ufeff/, '')); } catch (e) { throw new Error(`hq.config.json can’t be read: ${e.message}. Folders need forward slashes, like C:/Users/Sam/HQ Content.`); }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  console.log('→ Installing the app’s parts');
  await stopService(); // a running server holds on to files npm wants to replace
  const npm = path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), args = ['install', '--no-audit', '--no-fund', '--silent'];
  if (fs.existsSync(npm)) cp.execFileSync(process.execPath, [npm, ...args], { cwd: ROOT, stdio: 'inherit' });
  else cp.execSync(`npm ${args.join(' ')}`, { cwd: ROOT, stdio: 'inherit' });
  try { cp.execFileSync(python(DATA_DIR), ['--version'], { stdio: 'ignore' }); } catch { makePython(path.join(DATA_DIR, 'python')); }
  console.log('→ Icon and screens');
  drawIcon(NAME, ICON, path.join(ROOT, 'public'));
  buildScreens();
  console.log('→ Server');
  if (!(await startService()) || !(await answers())) {
    const said = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').slice(-3000) : '';
    throw new Error(/EACCES|EADDRINUSE/.test(said) ? 'Another program, or Windows itself, uses HQ’s port. Put another number in hq.config.json ("port": 4900), then run this again.' : 'The server isn’t answering yet. Look at app/hq/data/server.log');
  }
  console.log('→ Shortcuts');
  if (process.env.HQ_NO_SHORTCUTS) console.log('  skipped (HQ_NO_SHORTCUTS)');
  else {
    for (const where of ['Desktop', 'Menu']) shortcut(where, FILE_NAME, BROWSER, `--app=${URL_}/`, { icon: ICON });
    shortcut('Startup', `${FILE_NAME} server`, process.execPath, `"${SERVE.replaceAll('/', '\\')}" --start`, { icon: ICON, minimized: true });
  }
  console.log('→ The hq command');
  if (process.env.HQ_NO_CLI) console.log('  skipped (HQ_NO_CLI)');
  else {
    fs.mkdirSync(BIN, { recursive: true });
    for (const [f, text] of Object.entries(command)) fs.writeFileSync(path.join(BIN, f), text);
    // Your PATH gets this folder at the end, and stays as it was otherwise. The last call only tells open programs to read it again.
    powershell(`$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true); $now = [string]$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames');
      if (($now -split ';' | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') }) -notcontains $env:HQ_BIN) { $k.SetValue('Path', ($now.TrimEnd(';') + ';' + $env:HQ_BIN).TrimStart(';'), 'ExpandString'); [Environment]::SetEnvironmentVariable('HQ_NONE', $null, 'User') }; $k.Close()`, { HQ_BIN: BIN.replaceAll('/', '\\') });
  }
  console.log(`✓ ${NAME} is running at ${URL_}`);
  if (!process.env.HQ_NO_OPEN) await openWindow();
}
async function uninstall() {
  await stopService();
  removeShortcuts();
  if (ours()) for (const f of Object.keys(command)) fs.rmSync(path.join(BIN, f), { force: true });
  console.log(`✓ ${NAME} is off this PC. Your files in ${REPO_ROOT} and your content folder are still here.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try { await (process.argv.includes('--uninstall') ? uninstall : install)(); } catch (e) { console.log(`✗ ${e.message}`); process.exit(1); }
}
