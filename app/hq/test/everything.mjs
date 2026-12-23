// Tries the parts that lean on the computer itself, for real: photos from a phone, covers, slides drawn in the browser, and a
// clip with every kind of edit on it. It uses an empty HQ of its own in a temporary folder, takes about a minute, and is the
// quickest way to see whether HQ works on a computer it hasn't run on before.
//   node test/everything.mjs [folder to keep what it made in]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import cp from 'node:child_process';
import node from 'node:path';

const keep = process.argv[2] && node.resolve(process.argv[2]);
process.env.HQ_DATA_DIR = fs.mkdtempSync(node.join(os.tmpdir(), 'hq-try-'));
process.env.HQ_PORT ||= '4897';
const { default: path, WIN, FFMPEG, FFPROBE } = await import('../server/platform.js');
const { byFfmpeg, sizeByFfmpeg, convert, sizeOf } = await import('../server/pictures.js');
const { DATA_DIR } = await import('../server/env.js');
const { joined, applyOps, render } = await import('../server/reelrecipe.js');
const { loudness } = await import('../server/reelfx.js');
const { probe } = await import('../server/media.js');
const { makePages } = await import('../scripts/slides/make.mjs');

const TMP = path.join(DATA_DIR, 'made in the test'), BASE = `http://127.0.0.1:${process.env.HQ_PORT}`; // a folder with spaces, like most real ones
fs.mkdirSync(TMP, { recursive: true });
const ff = (...a) => cp.execFileSync(FFMPEG, ['-y', '-v', 'error', ...a]);
const info = (f) => JSON.parse(cp.execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,duration', '-of', 'json', f]));
const pixels = (f) => [...cp.execFileSync(FFMPEG, ['-v', 'error', '-i', f, '-vf', 'scale=4:3:flags=area,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-'])];
const near = (a, b, by) => assert.ok(a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= by), `${a} is not ${b}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, method = 'GET', body, headers = {}) => {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: Buffer.isBuffer(body) ? body : body && JSON.stringify(body) });
  const d = await r.json(); if (!r.ok || typeof d?.error === 'string') throw new Error(`${p}: ${d.error || r.status}`); return d;
};
const got = async (p) => { const r = await fetch(BASE + p); assert.equal(r.status, 200, p); return Buffer.from(await r.arrayBuffer()); };
const upload = (id, f, name = path.basename(f), to = 'media') => api(`/api/items/${id}/${to}`, 'POST', fs.readFileSync(f), { 'Content-Type': 'application/octet-stream', 'x-filename': encodeURIComponent(name) });

// What a Mac makes of p3.heic, in 4 by 3 dots.
const P3 = [92, 106, 0, 195, 209, 70, 31, 45, 156, 115, 129, 240, 93, 102, 0, 199, 208, 71, 31, 44, 153, 115, 128, 237, 93, 102, 0, 199, 208, 71, 24, 59, 153, 107, 142, 236];
const EDIT = {
  parts: [{ i: 0, start: 0.2, end: 1.6 }, { i: 1, start: 0.5, end: 2.5 }, { i: 0, start: 2, end: 3.6 }],
  texts: [{ text: 'Demo *Painting* Co.\nit’s 100% done: yes', start: 0, end: null, look: 'outline', y: 250 }, { text: 'boxed', start: 0.5, end: 1.4, look: 'box', y: 700 }],
  captions: { on: true, look: 'pop', per: 2, lower: true, highlight: true },
  zoom: { every: 1.5, to: 1.15 }, speed: [{ i: 0, start: 2, end: 3, speed: 0.5, ramp: true }], steady: 'light', transitions: { all: 'whip' },
  color: { look: 'golden-hour', strength: 0.7, bright: 0.1 }, sound: { voice: 1, whoosh: true, pop: true },
  draw: [{ type: 'count', start: 0.3, end: 1.3, to: '120', after: ' hours' }, { type: 'circle', start: 0.3, end: 1.3, frame: 0.6, x: 0.4, y: 0.5, w: 0.3, h: 0.15 }],
  ...(WIN ? { noise: 'normal' } : {}), // a Mac needs the editing tools for this one
};

let bad = 0;
async function check(name, fn) {
  const t = Date.now();
  try { await fn(); console.log(`✓ ${name}  (${((Date.now() - t) / 1000).toFixed(1)} s)`); } catch (e) { bad++; console.log(`✗ ${name}\n    ${String(e.stack || e).split('\n').slice(0, 6).join('\n    ')}`); }
}

// Two short clips that move and talk (a tone stands in for a voice), the second one lying down.
const [a, b] = [path.join(TMP, 'clip one.mp4'), path.join(TMP, 'clip two.mp4')];
await Promise.all([[a, '720x1280', 300], [b, '1280x720', 500]].map(([f, s, hz]) => new Promise((ok, no) => cp.execFile(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${s}:rate=30:duration=4`, '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=4:sample_rate=48000`,
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f], (e) => (e ? no(e) : ok())))));

const server = cp.spawn(process.execPath, [path.join(import.meta.dirname, '../server/index.js')], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
try {
  for (let n = 0; ; n++) { try { await api('/api/config'); break; } catch (e) { if (n > 60) throw e; await wait(250); } }

  await check('an iPhone photo: upright, and with its own colors', async () => {
    const here = (f) => path.join(import.meta.dirname, f), out = path.join(TMP, 'photo.jpg');
    for (const [make, size] of [[byFfmpeg, sizeByFfmpeg], [convert, sizeOf]]) {
      await make(here('p3.heic'), out, { srgb: true });
      near(pixels(out), P3, 6);
      assert.deepEqual(await size(out), { w: 640, h: 480 });
    }
    await byFfmpeg(here('turned.heic'), out, { max: 720 });
    assert.deepEqual(await sizeByFfmpeg(out), { w: 540, h: 720 });
  });

  await check('a photo and a video on a post, with thumbnails and covers', async () => {
    const { id } = await api('/api/items', 'POST', { title: 'Try: "photo" & video?', kind: 'reel' });
    await upload(id, path.join(import.meta.dirname, 'p3.heic'), 'IMG_1.HEIC');
    const it = await upload(id, a);
    assert.deepEqual(it.media.map((m) => m.type), ['image', 'video']);
    assert.ok(Math.abs(it.media[1].duration - 4) < 0.2);
    for (const m of it.media) { assert.ok(m.thumb && m.w > 0, JSON.stringify(m)); assert.ok((await got(m.thumb.startsWith('/') ? m.thumb : `/thumbs/${m.thumb}`)).length > 500); }
    assert.ok((await got(`/media/${id}/1`)).length > 1000);
    const c = await api(`/api/items/${id}/cover`, 'POST', { sec: 1.5 }); assert.ok(c.meta.cover);
    const u = await upload(id, path.join(import.meta.dirname, 'turned.heic'), 'my cover?.heic', 'cover/upload'); assert.notEqual(u.meta.cover, c.meta.cover);
  });

  await check('slides: drawn in the browser, words changed, drawn again', async () => {
    const dir = path.join(TMP, 'slides'); fs.mkdirSync(dir);
    ff('-f', 'lavfi', '-i', 'color=0x111111:size=1080x1350', '-frames:v', '1', path.join(dir, 'slide-1.png'));
    fs.copyFileSync(path.join(dir, 'slide-1.png'), path.join(dir, 'slide-2.png'));
    makePages(dir, { handle: '@demo', slides: [{ label: 'One', blocks: [['h1', 'Demo Painting Co.'], ['sub', 'Crème, 50% off']] }, { label: 'Two', blocks: [['h1', 'Second']] }] });
    const { id, media } = await api('/api/items', 'POST', { title: 'Try slides', kind: 'carousel', files: [path.join(dir, 'slide-1.png'), path.join(dir, 'slide-2.png')] });
    await api(`/api/items/${id}/slides/0/edit`, 'POST', { blocks: { 0: { text: 'New words' }, 1: { dy: 40, scale: 1.2 } } });
    const now = (await api(`/api/items/${id}`)).media[0];
    assert.notEqual(`${now.path}@${now.mtime}`, `${media[0].path}@${media[0].mtime}`);
    assert.ok(now.w >= 1080);
    if (keep) fs.copyFileSync(now.path, path.join(DATA_DIR, 'slide.png'));
  });

  await check('a clip with every kind of edit on it', async () => {
    const item = { id: 'try', media: [await probe(a), await probe(b)], meta: {} };
    const base = joined(item, []);
    base.words = ['We', 'painted', 'the', 'whole', 'kitchen'].map((t, i) => ({ t, s: 0.3 + i * 0.4, e: 0.6 + i * 0.4 }));
    base.env = await loudness(base.recipe.parts);
    const { recipe } = await applyOps(base, EDIT);
    const out = path.join(TMP, 'all edits.mp4');
    await render(recipe, out, {});
    const s = info(out).streams, v = s.find((x) => x.codec_type === 'video'), au = s.find((x) => x.codec_type === 'audio');
    assert.deepEqual([v.width, v.height], [720, 1280]);
    assert.ok(Math.abs(v.duration - au.duration) < 0.1 && v.duration > 4, JSON.stringify(s));
    if (keep) fs.copyFileSync(out, path.join(DATA_DIR, 'all edits.mp4'));
  });

  await check('the owner’s own cut, through HQ', async () => {
    const { id } = await api('/api/items', 'POST', { title: 'Try a cut', kind: 'reel', files: [a, b] });
    await api(`/api/items/${id}/video/edit`, 'POST', { parts: [{ i: 0, start: 0.5, end: 1.5 }, { i: 1, start: 1, end: 2 }] });
    let it; for (let n = 0; n < 240; n++) { it = await api(`/api/items/${id}`); if (it.meta?.videoEdit?.status !== 'running') break; await wait(250); }
    assert.equal(it.media.length, 1, JSON.stringify(it.meta?.videoEdit)); assert.ok(Math.abs(it.media[0].duration - 2) < 0.15);
  });
} finally {
  await new Promise((r) => { server.once('close', r); server.kill(); });
  if (keep) { fs.mkdirSync(keep, { recursive: true }); for (const f of ['slide.png', 'all edits.mp4']) if (fs.existsSync(path.join(DATA_DIR, f))) fs.copyFileSync(path.join(DATA_DIR, f), path.join(keep, f)); }
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
}
console.log(bad ? `${bad} went wrong` : 'Everything works on this computer');
process.exit(bad ? 1 : 0);
