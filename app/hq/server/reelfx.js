// The footage part of a reel, for server/reelrecipe.js: the pieces joined up frame by frame, with speed changes, steadied
// shots and transitions. A piece is { file, start, end, speed?, steady?, noise?, mute?, join?, shot? }: speed 1 is normal, steady
// is a strength, noise is how far everything but the voice is turned down (dB), join is the transition into it from the piece before, shot marks a new shot inside a finished clip.
// Every piece starts on a whole frame of the finished video, so 40 cuts later the words are still on time.
// Recipes for ffmpeg taken from ffmpeg-skill by kajisho5 (MIT, see third-party/NOTICE.md).
import fs from 'node:fs';
import os from 'node:os';
import path, { WIN, venvPython, graph, EDITING_TOOLS } from './platform.js';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, execFile } from 'node:child_process';
import { DATA_DIR } from './env.js';
import { FFMPEG, FFPROBE, toSdr } from './media.js';

const FPS = 30, RATE = 48000, SPF = RATE / FPS; // sound samples per frame
const CACHE = path.join(DATA_DIR, 'reelfx'); // steadying paths, slow-motion footage and song beats: made again when missing
const PY = venvPython(path.join(DATA_DIR, 'whisper/venv'));
const r3 = (n) => Math.round(n * 1000) / 1000;
export const plen = (p) => (p.end - p.start) / (p.speed || 1);

// name: [ffmpeg's xfade, frames, what the owner reads]
export const JOINS = { whip: ['slideleft', 8, 'Whip'], zoom: ['zoomin', 10, 'Zoom'], flash: ['fadewhite', 8, 'Flash'], fade: ['fade', 14, 'Fade'], black: ['fadeblack', 16, 'Dip to black'] };
export const STEADY = { light: 10, normal: 20, strong: 45 }; // frames of the camera's path averaged on each side

// A long job (making a clip, Claude's edit) and every program it starts, so one Stop ends all of it:
// const j = newJob(); inJob.run(j, work); … j.stop(). Whatever it does next throws STOPPED.
export const inJob = new AsyncLocalStorage();
export const STOPPED = 'Stopped';
export const newJob = () => { const procs = new Set(); return { stopped: false, procs, stop() { this.stopped = true; for (const p of procs) p.kill('SIGKILL'); } }; };
export const goOn = () => { if (inJob.getStore()?.stopped) throw new Error(STOPPED); };
export const track = (p) => { const j = inJob.getStore(); if (j) { j.procs.add(p); p.on('close', () => j.procs.delete(p)); if (j.stopped) p.kill('SIGKILL'); } return p; };

export function sh(cmd, args, { input, cwd, timeout = 600e3 } = {}) {
  goOn();
  return new Promise((resolve, reject) => {
    const p = track(spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] })), out = [];
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-4000)));
    p.stdin.on('error', () => {});
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(Buffer.concat(out)) : reject(new Error((err.trim().split('\n').pop() || `${path.basename(cmd)} stopped (code ${code})`).slice(0, 300))); });
    p.stdin.end(input || '');
  });
}
async function pool(n, jobs) { const q = [...jobs]; await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) await q.shift()(); })); }
const key = (...x) => crypto.createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);
const idOf = (file) => { const s = fs.statSync(file); return `${file}|${s.size}|${s.mtimeMs}`; };
// Made next to its place, then moved in, so a stopped run never leaves half a file behind.
async function cached(name, make) {
  const f = path.join(CACHE, name);
  if (fs.existsSync(f)) { fs.utimesSync(f, new Date(), new Date()); return f; }
  fs.mkdirSync(CACHE, { recursive: true });
  const tmp = path.join(CACHE, `.${process.pid}-${crypto.randomBytes(4).toString('hex')}-${name}`);
  try { await make(tmp); fs.renameSync(tmp, f); } finally { fs.rmSync(tmp, { force: true }); }
  return f;
}
// Nothing here is the owner's: what hasn't been used for two weeks goes.
for (const f of fs.existsSync(CACHE) ? fs.readdirSync(CACHE) : []) { const p = path.join(CACHE, f); if (Date.now() - fs.statSync(p).mtimeMs > (f.startsWith('.') ? 36e5 : 14 * 864e5)) fs.rmSync(p, { recursive: true, force: true }); }

const probed = new Map();
export function streamInfo(file) {
  const k = idOf(file);
  if (!probed.has(k)) probed.set(k, new Promise((res) => execFile(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,color_transfer:format=duration', '-of', 'json', file], { timeout: 20e3 }, (e, out) => {
    let j = {}; try { j = JSON.parse(out); } catch {}
    const sdr = toSdr((j.streams || []).find((s) => s.codec_type === 'video')?.color_transfer);
    res({ audio: (j.streams || []).some((s) => s.codec_type === 'audio'), duration: Number(j.format?.duration) || 0, sdr }); // sdr: what makes HDR footage look right
  })));
  return probed.get(k);
}

// ---------- the timeline ----------
// Where each piece starts, in seconds and in whole frames.
function grid(parts) {
  const at = [0];
  parts.forEach((p, k) => at.push(at[k] + plen(p)));
  return { at, F: at.map((t) => Math.round(t * FPS)) };
}
export const frames = (parts) => grid(parts).F.at(-1);
const slowOf = (p) => (p.speed || 1) < 0.9; // needs in-between frames
// Pieces that one opened file can feed: the same footage going forward with at most a short gap, so 40 "um" cuts don't
// open 40 copies of a 4K file. Steadying then also sees the footage as it was filmed, without the jumps.
function runsOf(parts, apart) {
  const out = [];
  parts.forEach((p, k) => {
    const last = out.at(-1), q = parts[k - 1];
    if (last && !apart(q, p) && p.file === q.file && p.start >= q.end - 0.002 && p.start - q.end < 2) last.to = k;
    else out.push({ from: k, to: k });
  });
  return out;
}

export const opens = (parts) => runsOf(parts, (a, b) => !!b.join).length; // how many files a cut has to open

// ---------- the picture ----------
// Adds the inputs and filters that end in [cv]. g = { args, f, next, tmp, w, h }.
export async function picture(g, r, { onStep = () => {} } = {}) {
  const { w, h } = r.size, P = r.parts, { at, F } = grid(P);
  const runs = runsOf(P, (a, b) => !!b.join || (a.steady || 0) !== (b.steady || 0) || (b.steady && b.shot) || slowOf(a) !== slowOf(b));
  for (const [i, run] of runs.entries()) {
    const a = P[run.from], b = P[run.to], n = F[run.to + 1] - F[run.from], dur = (await streamInfo(a.file)).duration || Infinity;
    // A transition overlaps the two shots, so each lends it a few frames from beyond its cut. Footage that runs straight
    // on across the cut (or a finished clip, where another shot may be waiting there) holds its last frame instead.
    const half = (j) => (JOINS[j?.type] ? Math.min(Math.floor(JOINS[j.type][1] / 2), Math.floor(n / 2)) : 0);
    const nextRun = P[run.to + 1];
    Object.assign(run, { n, pre: i ? half(a.join) : 0, post: half(nextRun?.join) });
    if (i && a.join) { const m = Math.min(run.pre, runs[i - 1].post); run.pre = m; runs[i - 1].post = m; }
    run.lendPre = run.pre && !a.join.hold ? Math.min(run.pre, Math.floor((a.start / (a.speed || 1)) * FPS)) : 0;
    run.lendPost = run.post && !nextRun.join.hold;
    run.ss = Math.max(0, a.start - (run.lendPre / FPS) * (a.speed || 1));
    run.t = Math.min(dur, b.end + (run.lendPost ? (run.post / FPS) * (b.speed || 1) : 0) + 0.12) - run.ss;
    run.file = a.file; run.k = 1; run.sdr = (await streamInfo(a.file)).sdr;
  }
  // Slow motion: 30 frames a second have to become 60 or more, worked out from how things move between two frames.
  const slow = runs.filter((x) => slowOf(P[x.from]));
  if (slow.length && slow.reduce((s, x) => s + x.t, 0) <= 20) {
    onStep('Making the slow motion');
    for (const run of slow) {
      run.k = Math.min(4, Math.ceil(1 / Math.min(...P.slice(run.from, run.to + 1).map((p) => p.speed || 1)) - 0.01));
      run.file = await inBetween(run, w, h);
      run.sdr = ''; // done on the way
      run.ssFile = 0;
    }
  }
  const steady = runs.filter((x) => P[x.from].steady);
  if (steady.length) {
    onStep('Steadying the shots');
    await pool(4, steady.map((run) => async () => { run.path = await cameraPath(run, w, h); }));
    steady.forEach((run, i) => { run.trf = `path${i}.trf`; fs.copyFileSync(run.path, path.join(g.tmp, run.trf)); });
  }
  const threads = runs.length > 6 ? ['-threads', '2'] : []; // many 4K files open at once eat memory
  for (const [i, run] of runs.entries()) {
    g.args.push(...threads, '-ss', String(r3(run.ssFile ?? run.ss)), '-t', String(r3(run.t)), '-i', run.file);
    const parts = P.slice(run.from, run.to + 1), lead = run.pre / FPS;
    // Source seconds to seconds of this run, piece by piece. The first and last piece also carry the lent frames.
    const seg = parts.map((p, m) => ({ a: p.start - run.ss, b: p.end - run.ss, v: p.speed || 1, out: at[run.from + m] - F[run.from] / FPS + lead }));
    const last = seg.length - 1, only = seg.length === 1;
    const ge = (T, x) => `gte(${T},${(x - 0.001).toFixed(4)})`, lt = (T, x) => `lt(${T},${(x - 0.001).toFixed(4)})`; // select calls the time t, setpts T
    const when = (s, m) => [m || (run.pre && !run.lendPre) ? ge('t', s.a) : '', m < last || (run.post && !run.lendPost) ? lt('t', s.b) : ''].filter(Boolean).join('*');
    const gaps = seg.some((s, m) => m && s.a - seg[m - 1].b > 0.002) || (run.pre && !run.lendPre) || (run.post && !run.lendPost);
    const time = seg.map((s, m) => { const v = `(${s.out.toFixed(5)}+(T-${s.a.toFixed(5)})/${s.v.toFixed(5)})`, c = only ? '' : [m ? ge('T', s.a) : '', m < last ? lt('T', seg[m + 1].a) : ''].filter(Boolean).join('*'); return c ? `${c}*${v}` : v; }).join('+');
    const total = run.n + run.pre + run.post, short = run.pre - run.lendPre;
    g.f.push(`[${g.next++}:v:0]scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2${run.sdr ? `,${run.sdr}` : ''}${run.trf ? `,format=yuv420p,vidstabtransform=input=${run.trf}:smoothing=${Math.round(parts[0].steady * run.k)}:optzoom=1:zoom=0:interpol=bilinear` : ''}`
      + `,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p${gaps ? `,select='${seg.map((s, m) => when(s, m) || '1').join('+')}'` : ''}`
      + `,setpts='(${time})/TB',fps=${FPS}:start_time=${short ? r3(short / FPS) : 0},tpad=start=${short}:start_mode=clone:stop=45:stop_mode=clone,trim=end_frame=${total},setpts=N/(${FPS}*TB)[r${i}]`);
  }
  // Runs that meet at a plain cut are joined; groups on either side of a transition are laid over each other.
  const groups = [];
  runs.forEach((run, i) => { if (i && P[run.from].join) groups.push([i]); else if (groups.length) groups.at(-1).push(i); else groups.push([i]); });
  const norm = `fps=${FPS},settb=1/${FPS},setpts=N`;
  let cur = '', len = 0;
  const marks = [];
  groups.forEach((G, k) => {
    const out = `[g${k}]`, long = G.reduce((s, i) => s + runs[i].n + runs[i].pre + runs[i].post, 0);
    g.f.push(G.length > 1 ? `${G.map((i) => `[r${i}]`).join('')}concat=n=${G.length}:v=1:a=0,${norm}${out}` : `[r${G[0]}]${norm}${out}`);
    if (!k) { cur = out; len = long; return; }
    const run = runs[G[0]], type = P[run.from].join.type, D = run.pre * 2;
    if (!D) { g.f.push(`${cur}${out}concat=n=2:v=1:a=0,${norm}[x${k}]`); cur = `[x${k}]`; len += long; return; }
    g.f.push(`${cur}${out}xfade=transition=${JOINS[type][0]}:duration=${(D / FPS).toFixed(6)}:offset=${((len - D) / FPS - 0.001).toFixed(6)},${norm}[x${k}]`);
    marks.push({ type, s: (len - D) / FPS, e: len / FPS });
    cur = `[x${k}]`; len += long - D;
  });
  // A whip is a slide with the blur a fast camera leaves.
  const blur = marks.filter((m) => m.type === 'whip').flatMap((m) => { const q = (m.e - m.s) / 4; return [`gblur=sigma=22:sigmaV=0.1:enable='between(t,${r3(m.s)},${r3(m.e)})'`, `gblur=sigma=60:sigmaV=0.1:enable='between(t,${r3(m.s + q)},${r3(m.e - q)})'`]; });
  g.f.push(`${cur}${blur.length ? blur.join(',') : 'null'}[cv]`);
  return { joins: marks.map((m) => ({ type: m.type, t: (m.s + m.e) / 2 })) };
}

// How the camera moved in one run (vidstab's first look). Read through the same filters as the real pass, or the two
// would disagree about which frame is which.
async function cameraPath(run, w, h) {
  const ss = run.ssFile ?? run.ss;
  return cached(`${key('path', idOf(run.file), r3(ss), r3(run.t), w, h)}.trf`, async (tmp) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-path-'));
    try {
      await sh(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', String(r3(ss)), '-t', String(r3(run.t)), '-i', run.file, '-an',
        '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p,vidstabdetect=shakiness=6:accuracy=12:result=a.trf`, '-f', 'null', '-'], { cwd: dir });
      fs.copyFileSync(path.join(dir, 'a.trf'), tmp);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}

// The run's footage with k frames for every one filmed. Worked on in half-second pieces side by side (each sees a few
// frames of its neighbors), at three quarters of the size: 3 s of footage takes about 10 s on this Mac instead of a minute.
async function inBetween(run, w, h) {
  const out = await cached(`${key('slow', idOf(run.file), r3(run.ss), r3(run.t), run.k, w, h)}.mp4`, async (tmp) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-slow-'));
    try {
      const n = Math.floor(run.t * FPS), size = 15, pad = 5, list = [], hz = FPS * run.k;
      const sw = Math.round((w * 0.75) / 2) * 2, sh2 = Math.round((h * 0.75) / 2) * 2;
      for (let a = 0; a < n; a += size) list.push([a, Math.min(n, a + size)]);
      await pool(Math.max(2, Math.min(8, os.cpus().length / 2 - 2)), list.map(([a, b], i) => () => {
        const from = Math.max(0, a - pad), lead = a - from;
        return sh(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-threads', '2', '-ss', String(r3(run.ss + from / FPS)), '-t', String(r3((b - from + pad) / FPS)), '-i', run.file, '-an',
          '-vf', `fps=${FPS}:start_time=0,scale=${sw}:${sh2}:force_original_aspect_ratio=decrease:force_divisible_by=2${run.sdr ? `,${run.sdr}` : ''},setsar=1,format=yuv420p,tpad=stop=${pad + 3}:stop_mode=clone,minterpolate=fps=${hz}:mi_mode=mci:mc_mode=obmc:me_mode=bilat:me=epzs:vsbmc=0,`
          + `fps=${hz}:start_time=0,trim=start_frame=${lead * run.k}:end_frame=${(b - from) * run.k},setpts=N/(${hz}*TB),scale=${w}:${h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`,
          '-r', String(hz), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', '-bf', '0', path.join(dir, `${String(i).padStart(4, '0')}.mp4`)]);
      }));
      fs.writeFileSync(path.join(dir, 'list.txt'), list.map((_, i) => `file '${String(i).padStart(4, '0')}.mp4'`).join('\n'));
      await sh(FFMPEG, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', '-f', 'mp4', path.join(dir, 'all.mp4')], { cwd: dir });
      fs.copyFileSync(path.join(dir, 'all.mp4'), tmp);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  return out;
}

// ---------- the sound of the footage ----------
// Adds the inputs and filters that end in [ca]: every piece exactly as long as its picture, a 4 ms fade on each cut so it
// can't click, and the pitch kept when the speed changes.
// Wind, hiss and hum: DeepFilterNet keeps the voice and turns the rest down (third-party/NOTICE.md). It is a ready-made
// program, so HQ runs only the exact file it was tested with, shut in: no internet, no reading the owner's files, no
// writing outside its own folder, and none of HQ's settings.
// A PC has no such shut-in room, so there ffmpeg's own noise filter does it: steady hiss and hum go, gusts less so. It hands
// everything back 25 ms late, which is cut off again.
export const pcNoise = (limit) => `highpass=f=80,afftdn=nr=${limit}:nf=-25:tn=1,atrim=start=0.025,asetpts=PTS-STARTPTS`;
export const NOISE = { light: 10, normal: 20, strong: 45 }; // the most it may turn the rest down, in dB
const FILTER = path.join(DATA_DIR, 'deepfilter/deep-filter'), FILTER_IS = process.arch === 'arm64' // Apple chip, or Intel
  ? '4601e7f4e4c03e59a4c5b5000216ef3add3e808799cfccd95e14e83ea4611081' : 'd3be84003acb7c23e738ad7f70a158ec779a8d233a82e7fa3e717d112eb5b50f';
let filterOk = false;
function checkFilter() {
  if (filterOk) return;
  if (!fs.existsSync(FILTER)) throw new Error(`Cutting wind and noise needs HQ’s editing tools. Ask Claude Code to run: ${EDITING_TOOLS}`);
  if (crypto.createHash('sha256').update(fs.readFileSync(FILTER)).digest('hex') !== FILTER_IS) throw new Error('The DeepFilterNet file on this computer isn’t the one HQ was tested with, so HQ won’t run it.');
  filterOk = true;
}
// Gives each feed { wav: { file, from } }: its footage's sound with only the voice left, starting at second `from`.
async function voices(feeds) {
  if (!WIN) checkFilter();
  const jobs = new Map();
  for (const f of feeds) {
    const from = Math.max(0, Math.floor((f.start - 0.5) / 5) * 5), to = Math.ceil((f.end + 0.2) / 5) * 5, name = `${key('voice', idOf(f.file), f.noise, from, to)}.wav`;
    if (!jobs.has(name)) jobs.set(name, cachedVoice.bind(null, name, f.file, from, to, f.noise));
    f.wav = { file: path.join(CACHE, name), from };
  }
  await pool(4, [...jobs.values()]);
}
const cachedVoice = (name, file, from, to, limit) => cached(name, async (out) => {
  if (WIN) return sh(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', String(from), '-t', String(to - from), '-i', file, '-map', '0:a:0', '-af', `aresample=${RATE}:async=1:first_pts=0,aformat=channel_layouts=stereo,apad=pad_dur=0.2,${pcNoise(limit)}`, '-c:a', 'pcm_s16le', out]);
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hq-voice-'))), tool = fs.realpathSync(FILTER);
  try {
    // A little silence after the end, since the filter gives back 30 ms less than it gets.
    await sh(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-ss', String(from), '-t', String(to - from), '-i', file, '-map', '0:a:0', '-af', `aresample=${RATE}:async=1:first_pts=0,aformat=channel_layouts=stereo,apad=pad_dur=0.2`, '-c:a', 'pcm_s16le', path.join(tmp, 'in.wav')]);
    const q = JSON.stringify, box = `(version 1)(allow default)(deny network*)(deny process-exec*)(allow process-exec* (literal ${q(tool)}))(deny file-read-data (subpath "/Users"))(allow file-read-data (literal ${q(tool)}))(deny file-write*)(allow file-write* (subpath ${q(tmp)}))`;
    await sh('/usr/bin/env', ['-i', '/usr/bin/sandbox-exec', '-p', box, tool, '-D', '-a', String(limit), '-o', path.join(tmp, 'out'), path.join(tmp, 'in.wav')], { cwd: tmp });
    fs.copyFileSync(path.join(tmp, 'out/in.wav'), out);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

export async function sound(g, r, { onStep = () => {} } = {}) {
  const P = r.parts, { F } = grid(P), out = [];
  const straight = (a, b) => a.file === b.file && !a.mute === !b.mute && (a.noise || 0) === (b.noise || 0) && !b.join && Math.abs(b.start - a.end) < 0.002; // a speed ramp is one sound
  const runs = [];
  P.forEach((p, k) => { if (k && straight(P[k - 1], p)) runs.at(-1).to = k; else runs.push({ from: k, to: k }); });
  // One opened file feeds the runs that follow each other closely in the same footage.
  const feeds = [];
  for (const run of runs) {
    const a = P[run.from], b = P[run.to], last = feeds.at(-1);
    if (last && last.file === a.file && last.noise === (a.noise || 0) && a.start >= last.end - 0.002 && a.start - last.end < 2) { last.runs.push(run); last.end = b.end; } else feeds.push({ file: a.file, noise: a.noise || 0, mute: a.mute, start: a.start, end: b.end, runs: [run] });
  }
  const noisy = [];
  for (const f of feeds) if (f.noise && !f.mute && r.sound?.voice !== 0 && (await streamInfo(f.file)).audio) noisy.push(f);
  if (noisy.length) { onStep('Cutting the noise'); await voices(noisy); }
  let n = 0;
  for (const feed of feeds) {
    const has = (await streamInfo(feed.file)).audio, ids = feed.runs.map(() => n++);
    let from = [];
    if (has) {
      g.args.push('-ss', String(r3(feed.start - (feed.wav?.from || 0))), '-t', String(r3(feed.end - feed.start + 0.1)), '-i', feed.wav?.file || feed.file);
      g.f.push(`[${g.next++}:a:0]aresample=${RATE}:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo${feed.runs.length > 1 ? `,asplit=${feed.runs.length}${ids.map((i) => `[f${i}]`).join('')}` : `[f${ids[0]}]`}`);
      from = ids.map((i) => `[f${i}]`);
    }
    feed.runs.forEach((run, m) => {
      const parts = P.slice(run.from, run.to + 1), samples = (F[run.to + 1] - F[run.from]) * SPF, secs = samples / RATE, id = ids[m];
      out.push(`[s${id}]`);
      if (!has) { g.f.push(`anullsrc=channel_layout=stereo:sample_rate=${RATE},atrim=end_sample=${samples},asetpts=N/SR/TB[s${id}]`); return; }
      const a0 = parts[0].start, v0 = parts[0].speed || 1, deep = parts.some((p) => (p.speed || 1) < 0.5), one = (v) => (deep ? Math.sqrt(v) : v).toFixed(4);
      const names = deep ? [`t${id}a`, `t${id}b`] : [`t${id}a`];
      const turns = parts.slice(1).map((p) => `${r3(p.start - a0)} ${names.map((x) => `atempo@${x} tempo ${one(p.speed || 1)}`).join(', ')}`);
      const tempo = parts.every((p) => (p.speed || 1) === 1) ? '' : `${turns.length ? `,asendcmd=c='${turns.join(';')}'` : ''},${names.map((x) => `atempo@${x}=${one(v0)}`).join(',')}`;
      g.f.push(`${from[m]}atrim=start=${r3(a0 - feed.start)}:end=${r3(parts.at(-1).end - feed.start)},asetpts=PTS-STARTPTS${tempo},asetpts=N/SR/TB,apad,atrim=end_sample=${samples},afade=t=in:d=0.004,afade=t=out:st=${(secs - 0.004).toFixed(4)}:d=0.004${parts[0].mute ? ',volume=0' : ''}[s${id}]`);
    });
  }
  g.f.push(`${out.join('')}${out.length > 1 ? `concat=n=${out.length}:v=0:a=1` : 'anull'}[ca]`);
}

// How loud the footage is every 10 ms, in two bands: the voice, and the hiss above 4 kHz where an s, t or f lives.
export async function loudness(parts) {
  const g = { args: ['-hide_banner', '-nostdin', '-loglevel', 'error'], f: [], next: 0 };
  await sound(g, { parts: parts.map(({ noise, ...p }) => p) }); // as filmed, so pauses are judged the same with or without the noise
  const hz = 32000, step = hz / 100;
  g.f.push(`[ca]aresample=${hz},pan=mono|c0=0.5*c0+0.5*c1,asplit=2[lo][hi]`, '[lo]highpass=f=110,lowpass=f=3400[l]', '[hi]highpass=f=4000,highpass=f=4000[h]', '[l][h]amerge=inputs=2[o]');
  const raw = await sh(FFMPEG, [...g.args, '-filter_complex', g.f.join(';'), '-map', '[o]', '-f', 'f32le', '-']);
  const x = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength - (raw.byteLength % 4)));
  const n = Math.floor(x.length / 2 / step), lo = new Float32Array(n), hi = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let a = 0, b = 0;
    for (let j = 0; j < step; j++) { const q = 2 * (i * step + j); a += x[q] * x[q]; b += x[q + 1] * x[q + 1]; }
    lo[i] = 10 * Math.log10(a / step + 1e-12); hi[i] = 10 * Math.log10(b / step + 1e-12);
  }
  const floor = (v) => { const s = [...v].filter((d) => d > -100).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 10)] : -60; };
  return { lo, hi, loRoom: floor(lo), hiRoom: floor(hi) };
}

// ---------- the beats of a song ----------
export async function beatsOf(file) {
  if (!fs.existsSync(PY)) throw new Error(`Finding the beat needs HQ’s editing tools. Ask Claude Code to run: ${EDITING_TOOLS}`);
  const f = await cached(`${key('beats', idOf(file))}.json`, async (tmp) => fs.writeFileSync(tmp, await sh(PY, ['-I', path.join(import.meta.dirname, 'beats.py')], { input: JSON.stringify({ file, ffmpeg: FFMPEG }), timeout: 120e3 })));
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}

// Circles and arrows stay on what they point at while the camera moves, and go when it leaves the picture. One per drawing:
// { s, e, path } in seconds of the finished video with a place for each frame, or null for one that stays put.
export async function follow(r) {
  const D = r.draw || [], at = D.map((d, i) => i).filter((i) => D[i].type === 'circle' || D[i].type === 'arrow'), none = D.map(() => null);
  if (!at.length || !fs.existsSync(PY)) return none;
  const F = grid(r.parts).F, total = F.at(-1), fr = (t) => Math.min(total - 1, Math.max(0, Math.round(t * FPS)));
  const marks = at.map((i) => { const d = D[i], a = fr(d.start), z = Math.max(a, fr(d.end) - 1); return { a, z, pin: fr(d.pin ?? (d.start + d.end) / 2), x: d.x, y: d.y, bw: d.w || 0.2, bh: d.h || 0.11 }; });
  // Only the shots they are on, unless steadying or slow motion needs its whole run of footage.
  const lo = Math.min(...marks.map((m) => Math.min(m.a, m.pin))), hi = Math.max(...marks.map((m) => Math.max(m.z, m.pin)));
  let k0 = F.findLastIndex((f) => f <= lo), k1 = F.findIndex((f) => f > hi);
  if (r.parts.slice(k0, k1).some((p) => p.steady || slowOf(p) || p.join)) { k0 = 0; k1 = r.parts.length; }
  const parts = r.parts.slice(k0, k1), off = F[k0], w = 270, h = Math.round((270 * r.size.h) / r.size.w / 2) * 2;
  const file = await cached(`${key('follow', 3, parts, parts.map((p) => idOf(p.file)), r.size, r.flat, marks)}.json`, async (out) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-follow-'));
    try {
      const g = { args: [], f: [], next: 0, tmp }, raw = path.join(tmp, 'gray');
      await picture(g, { ...r, parts });
      await sh(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...g.args, ...graph(`${g.f.join(';')};[cv]trim=start_frame=${lo - off}:end_frame=${hi - off + 1},setpts=PTS-STARTPTS,scale=${w}:${h}:flags=area,format=gray[v]`, tmp), '-map', '[v]', '-fps_mode', 'passthrough', '-f', 'rawvideo', raw], { cwd: tmp });
      fs.writeFileSync(out, await sh(PY, ['-I', path.join(import.meta.dirname, 'follow.py')], { input: JSON.stringify({ file: raw, w, h, marks: marks.map((m) => ({ ...m, a: m.a - lo, z: m.z - lo, pin: m.pin - lo })) }), timeout: 120e3 }));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
  JSON.parse(fs.readFileSync(file, 'utf8')).forEach((m, k) => { if (m) none[at[k]] = { s: (m.a + lo) / FPS, e: (m.z + lo + 1) / FPS, path: m.path }; });
  return none;
}
