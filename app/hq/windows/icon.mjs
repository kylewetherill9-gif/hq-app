// Draws the app icon for a PC, the same one as macos/icon.swift: the first letter of the app's name in white on a black
// rounded square. The browser draws it once, ffmpeg makes the sizes, and an .ico file is only those pictures in a row.
import fs from 'node:fs';
import os from 'node:os';
import cp from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path, { FFMPEG, BROWSER, browserArgs } from '../server/platform.js';

export function icoFile(pictures) { // [{ size, data }] of PNG files
  const head = Buffer.alloc(6 + 16 * pictures.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(pictures.length, 4);
  let at = head.length;
  pictures.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    head[e] = head[e + 1] = size % 256; // 256 is written as 0
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6); head.writeUInt32LE(data.length, e + 8); head.writeUInt32LE(at, e + 12);
    at += data.length;
  });
  return Buffer.concat([head, ...pictures.map((p) => p.data)]);
}

export function drawIcon(name, ico, publicDir) {
  const letter = (name.trim()[0] || 'H').toUpperCase(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-icon-'));
  try {
    const page = path.join(tmp, 'icon.html'), png = path.join(tmp, 'icon.png');
    // Centered by the letter itself, not by the line box around it.
    fs.writeFileSync(page, `<!doctype html><meta charset="utf-8"><body style="margin:0"><canvas id="c" width="1024" height="1024" style="display:block"></canvas><script>
const g = document.getElementById('c').getContext('2d'), t = ${JSON.stringify(letter).replace(/</g, '\\u003c')};
g.fillStyle = '#0a0a0a'; g.beginPath(); g.roundRect(60, 60, 904, 904, 200); g.fill();
g.fillStyle = '#fff'; g.font = '700 620px "Segoe UI", -apple-system, Arial, sans-serif';
const m = g.measureText(t);
g.fillText(t, 512 + (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2, 512 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
</script>`);
    cp.execFileSync(BROWSER, [...browserArgs(png), '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1024,1024', '--default-background-color=00000000', `--screenshot=${png}`, pathToFileURL(page).href], { stdio: 'ignore', timeout: 60e3 });
    const size = (n, to = path.join(tmp, `${n}.png`)) => { cp.execFileSync(FFMPEG, ['-y', '-v', 'error', '-i', png, '-vf', `scale=${n}:${n}:flags=lanczos,format=rgba`, '-frames:v', '1', to]); return to; };
    fs.writeFileSync(ico, icoFile([256, 128, 64, 48, 32, 24, 16].map((n) => ({ size: n, data: fs.readFileSync(size(n)) }))));
    for (const [n, f] of [[256, 'icon-256.png'], [512, 'icon-512.png'], [180, 'apple-touch-icon.png']]) size(n, path.join(publicDir, f));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
