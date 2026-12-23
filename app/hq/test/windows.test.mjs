// What a PC needs. These run on a Mac too, so a change made there can't quietly break the PC version.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import cp from 'node:child_process';
import node from 'node:path';

process.env.HQ_DATA_DIR ||= fs.mkdtempSync(node.join(os.tmpdir(), 'hq-test-'));
const { default: path, pcPath, MAC, WIN, FFMPEG } = await import('../server/platform.js');
const { byFfmpeg, sizeByFfmpeg, convert, sizeOf } = await import('../server/pictures.js');
const { REPO, DATA_DIR } = await import('../server/env.js');
const { nightlyDue } = await import('../windows/nightly.mjs');
const { pins } = await import('../windows/editing-tools.mjs');
const { icoFile } = await import('../windows/icon.mjs');
const { command } = await import('../windows/install.mjs');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');

test('a PC path reads with forward slashes', () => {
  assert.equal(pcPath.join('C:\\Users\\Kyle', 'HQ Content', '01 Weekly'), 'C:/Users/Kyle/HQ Content/01 Weekly');
  assert.equal(pcPath.dirname('C:\\a\\b\\c.mp4'), 'C:/a/b');
  assert.equal(pcPath.basename('C:/a/b\\c.mp4'), 'c.mp4');
  assert.equal(pcPath.relative('C:\\a', 'C:\\a\\b\\c'), 'b/c');
  assert.equal(pcPath.isAbsolute('G:/My Drive'), true);
  assert.equal(pcPath.sep, '/');
  if (WIN) assert.equal(path.resolve('C:\\a', '..\\b'), 'C:/b');
});

test('pictures: the right size, the right way up, not bigger than asked', async () => {
  const png = path.join(DATA_DIR, 'p.png'), jpg = path.join(DATA_DIR, 'p.jpg');
  cp.execFileSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1600x1200:rate=1', '-frames:v', '1', png]);
  for (const make of new Set([byFfmpeg, convert])) {
    await make(png, jpg, { q: 78, max: 720 });
    assert.deepEqual([await sizeByFfmpeg(jpg), await sizeOf(jpg)], [{ w: 720, h: 540 }, { w: 720, h: 540 }]);
    await make(png, jpg, { width: 800, srgb: true });
    assert.deepEqual(await sizeOf(jpg), { w: 800, h: 600 });
  }
  fs.writeFileSync(path.join(DATA_DIR, 'no.jpg'), 'not a picture');
  await assert.rejects(byFfmpeg(path.join(DATA_DIR, 'no.jpg'), jpg));
});

test('the refresh does the same steps on both computers', () => {
  const mac = read('scripts/swipe/daily.sh').replace(/^\s*#.*$|^S=.*$/gm, ''), pc = read('scripts/swipe/daily.mjs');
  const macSteps = [...mac.matchAll(/(?:\$S (\w+)|python3 scripts\/swipe\/(\w+\.py))/g)].map((m) => m[1] || m[2]);
  const pcSteps = [...pc.matchAll(/step\('(\w+\.py)'(?:, '(\w+)')?|for \(const s of \[([^\]]+)\]/g)].flatMap((m) => (m[3] ? m[3].match(/\w+/g) : m[1] === 'swipe.py' ? m[2] || [] : [m[1]]));
  assert.deepEqual(pcSteps, macSteps);
  const opts = (s) => s.match(/--pages'?,? '?1'?,? '?--reel-pages'?,? '?1'?,? '?--covers'?,? '?24/) != null;
  assert.ok(opts(mac) && opts(pc));
});

test('the nightly refresh: once a day, from 4:30, also when the PC wakes up later', () => {
  const at = (h, m) => new Date(2026, 11, 23, h, m), on = { on: true, last: '2026-12-22' };
  assert.equal(nightlyDue(at(4, 29), on), false);
  assert.equal(nightlyDue(at(4, 30), on), true);
  assert.equal(nightlyDue(at(9, 5), on), true);
  assert.equal(nightlyDue(at(9, 5), { on: true, last: '2026-12-23' }), false);
  assert.equal(nightlyDue(at(9, 5), { on: false }), false);
  assert.equal(nightlyDue(at(9, 5), null), false);
});

test('the editing tools are the exact ones the Mac gets', () => {
  const { packages, files } = pins();
  assert.deepEqual(packages.map((p) => p.split('==')[0]), ['faster-whisper', 'numpy', 'pillow']);
  assert.match(packages[0], /==\d/);
  assert.deepEqual(files.map((f) => f.name), ['config.json', 'tokenizer.json', 'vocabulary.txt', 'model.bin']);
  for (const f of files) assert.match(f.url, /^https:\/\/huggingface\.co\/\S+\/resolve\/[0-9a-f]{40}\//);
});

test('an icon file holds its pictures', () => {
  const a = Buffer.from('first'), b = Buffer.from('second!'), ico = icoFile([{ size: 256, data: a }, { size: 16, data: b }]);
  assert.deepEqual([ico.readUInt16LE(2), ico.readUInt16LE(4), ico[6], ico[22]], [1, 2, 0, 16]);
  assert.equal(ico.subarray(ico.readUInt32LE(18), ico.readUInt32LE(18) + a.length).toString(), 'first');
  assert.equal(ico.subarray(ico.readUInt32LE(34)).toString(), 'second!');
});

test('what Windows reads in its own old alphabet is plain ASCII', () => {
  for (const text of [read('install.ps1'), read('uninstall.ps1'), ...Object.values(command)]) assert.doesNotMatch(text, /[^\x00-\x7f]/);
});

test('no Mac program is called without asking which computer this is', { skip: !MAC }, () => {
  const dir = path.join(REPO, 'app/hq/server'), macOnly = /'(?:sips|osascript|pbcopy|defaults|launchctl|iconutil)'|\/usr\/bin\/|\/bin\/(?:bash|ps)\b|\/opt\/homebrew|\/Applications\/Google/;
  const bad = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !['platform.js', 'pictures.js'].includes(f)).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n')
    .map((l, i) => [`${f}:${i + 1}`, l]).filter(([, l]) => !/^\s*\/\//.test(l) && macOnly.test(l) && !/\bWIN\b|sandbox-exec|BaselMac|icns/.test(l)).map(([w]) => w));
  assert.deepEqual(bad, []);
});
