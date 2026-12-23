// After install.ps1 on a PC: is everything where it should be, and does HQ come back when its server stops? With "gone",
// after uninstall.ps1: is it all off again?
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from '../server/platform.js';
import { FILE_NAME, ICON, BROWSER, tell, answers, powershell, wait } from '../windows/names.mjs';

const gone = process.argv[2] === 'gone';
const read = (where, name) => JSON.parse(powershell(`$f = Join-Path ([Environment]::GetFolderPath($env:HQ_WHERE)) ($env:HQ_LNK + '.lnk'); if (Test-Path -LiteralPath $f) { $s = (New-Object -ComObject WScript.Shell).CreateShortcut($f); @{ target = $s.TargetPath; args = $s.Arguments; icon = $s.IconLocation } | ConvertTo-Json -Compress } else { 'null' }`, { HQ_WHERE: where, HQ_LNK: name }));
const same = (a, b) => assert.equal(path.normalize(a).toLowerCase(), path.normalize(b).toLowerCase());
const links = [['Desktop', FILE_NAME], ['Programs', FILE_NAME], ['Startup', `${FILE_NAME} server`]];
const command = ['hq', 'hq.cmd', 'hq-start.mjs'].map((f) => path.join(os.homedir(), '.local/bin', f));

for (const [where, name] of links) {
  const s = read(where, name);
  console.log(where, JSON.stringify(s));
  if (gone) { assert.equal(s, null, where); continue; }
  assert.ok(s, `no shortcut in ${where}`);
  same(s.target, where === 'Startup' ? process.execPath : BROWSER);
  same(s.icon.replace(/,0$/, ''), ICON);
  if (where === 'Startup') assert.ok(fs.existsSync(s.args.match(/^"(.+)" --start$/)[1]));
}
for (const f of command) assert.equal(fs.existsSync(f), !gone, f);
const s = await tell('status');
if (gone) { assert.equal(s, null); assert.equal(await answers(2), false); console.log('✓ HQ is off this PC'); process.exit(0); }
assert.ok(s?.server, JSON.stringify(s));
assert.ok(powershell(`[string][Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment').GetValue('Path')`).toLowerCase().includes('.local\\bin'), 'the hq command is not on the PATH');
process.kill(s.server); // the server stops by accident
let back; for (let n = 0; n < 80; n++) { back = await tell('status'); if (back?.server && back.server !== s.server) break; await wait(250); }
assert.ok(back?.server && back.server !== s.server, 'the server did not come back');
assert.ok(await answers());
console.log('✓ Installed, and back on its feet after a stop');
