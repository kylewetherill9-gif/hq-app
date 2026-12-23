// The tools behind captions, Edit with Claude and finding the beat, on a PC. Safe to run again: it skips what is already there.
//   powershell -ExecutionPolicy Bypass -File install.ps1 -Editing
// About 500 MB, all in app/hq/data. They run on this PC; no video leaves it. What to fetch, and the exact files HQ was tested
// with, are read from scripts/editing-tools.sh (the Mac's), so the two can't drift apart.
import fs from 'node:fs';
import cp from 'node:child_process';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import path, { tool, venvPython } from '../server/platform.js';
import { ROOT, DATA_DIR } from '../server/env.js';

export function pins() {
  const sh = fs.readFileSync(path.join(ROOT, 'scripts/editing-tools.sh'), 'utf8'), from = sh.match(/^M=(\S+)/m)[1];
  return {
    packages: sh.match(/^uv pip install .*"\$PY" (.*)$/m)[1].replace(/'/g, '').split(/\s+/),
    files: [...sh.matchAll(/^get "\$M\/([^"]+)"\s+"[^"]+"\s+([0-9a-f]{64})/gm)].map(([, name, sha]) => ({ name, sha, url: `${from}/${name}` })),
  };
}
const sha = async (f) => { const h = crypto.createHash('sha256'); await pipeline(fs.createReadStream(f), h); return h.digest('hex'); };
// Downloads a file, and keeps it only when it is exactly the one HQ was tested with.
export async function get(url, file, want) {
  if (fs.existsSync(file) && (await sha(file)) === want) return;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${path.basename(file)} didn’t download (${r.status})`);
  await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(`${file}.part`));
  if ((await sha(`${file}.part`)) !== want) { fs.rmSync(`${file}.part`, { force: true }); throw new Error(`${path.basename(file)} isn’t the file HQ was tested with, so it wasn’t kept`); }
  fs.renameSync(`${file}.part`, file);
}
// Python kept apart from any other on the PC. The Intel one also runs on a PC with an ARM chip, where the speech reader has no own version.
export function makePython(venv) {
  const py = venvPython(venv);
  if (!fs.existsSync(py)) cp.execFileSync(tool('uv'), ['venv', '--quiet', '--python', 'cpython-3.12-windows-x86_64', venv], { stdio: 'inherit' });
  return py;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    const W = path.join(DATA_DIR, 'whisper'), { packages, files } = pins();
    fs.mkdirSync(path.join(W, 'base.en'), { recursive: true });
    console.log('→ Python tools (reads speech, finds the beat, checks pictures)');
    const py = makePython(path.join(W, 'venv'));
    cp.execFileSync(tool('uv'), ['pip', 'install', '--quiet', '--python', py, ...packages], { stdio: 'inherit' });
    console.log('→ Speech model (145 MB)');
    for (const f of files) await get(f.url, path.join(W, 'base.en', f.name), f.sha);
    cp.execFileSync(py, ['-c', 'import faster_whisper, numpy, PIL'], { stdio: 'inherit' });
    console.log('✓ The editing tools are ready');
  } catch (e) { console.log(`✗ ${e.message}`); process.exit(1); }
}
