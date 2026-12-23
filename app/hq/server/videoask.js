// What Claude needs to edit a post's video (assist kind "video", Edit with Claude in the Review screen): for each
// video clip, what is said with word times (server/transcribe.py, faster-whisper on this Mac), where the shots cut,
// where it goes quiet, and small frames (one per shot, more in a long one) that Claude can open with Read. Cached in data/videoask/<key>/
// by file, size and date, so asking again about the same clips is instant. Nothing leaves the Mac.
import fs from 'node:fs';
import path, { venvPython } from './platform.js';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { DATA_DIR } from './env.js';
import { FFMPEG, isDataless, still } from './media.js';
import { streamInfo, track, goOn } from './reelfx.js';

const HERE = import.meta.dirname;
const DIR = path.join(DATA_DIR, 'videoask');
const WHISPER = path.join(DATA_DIR, 'whisper');
const PY = venvPython(path.join(WHISPER, 'venv'));
const MODEL = path.join(WHISPER, 'base.en');
const MAX_FRAMES = 20; // per post
const r2 = (n) => Math.round(n * 100) / 100;

// The same key the editor uses to tell whether the clips changed since Claude was asked.
export const clipsKey = (item) => (item.media || []).filter((m) => m.type === 'video').map((m) => `${m.path}@${m.mtime || ''}`).join('|');

function sh(cmd, args, { input, timeout = 300e3 } = {}) {
  goOn();
  return new Promise((resolve, reject) => {
    const p = track(spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] }));
    let out = '', err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err = (err + d).slice(-200_000)));
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
    p.stdin.end(input || '');
  });
}

// What is said, with word times. null when speech-to-text isn't set up on this Mac.
// every: the second listen that writes the ums down too (server/talkclean.js sorts out which are real).
async function transcript(file, dir, every = false) {
  const f = path.join(dir, every ? 'every.json' : 'transcript.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!(await streamInfo(file)).audio) return { lang: 'en', segments: [] }; // a screen recording, a muted export
  if (!fs.existsSync(PY) || !fs.existsSync(MODEL)) return null;
  const r = await sh(PY, [path.join(HERE, 'transcribe.py')], { input: JSON.stringify({ file, model: MODEL, ffmpeg: FFMPEG, every }) });
  if (r.code !== 0) throw new Error(`Couldn't hear the video: ${(r.err.trim().split('\n').pop() || '').slice(0, 200)}`);
  const tx = JSON.parse(r.out);
  fs.writeFileSync(f, JSON.stringify(tx));
  return tx;
}

// Shot cuts (scene change over 0.30, as in preflight) and quiet stretches (under -38 dB for 0.6 s or more), one pass.
async function shotsAndQuiet(file, dur, dir) {
  const f = path.join(dir, 'shots.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  const r = await sh(FFMPEG, ['-hide_banner', '-nostdin', '-nostats', '-i', file,
    '-vf', "scale=240:-2,select='gt(scene,0.30)',showinfo", '-af', 'silencedetect=noise=-38dB:d=0.6', '-f', 'null', '-']);
  if (r.code !== 0) throw new Error(`Couldn't read the video: ${(r.err.trim().split('\n').pop() || '').slice(0, 200)}`);
  const cuts = [...r.err.matchAll(/Parsed_showinfo[^\n]*pts_time:([\d.]+)/g)].map((x) => r2(+x[1])).filter((t) => t > 0.2 && t < dur - 0.2);
  const edges = [0, ...cuts, r2(dur)];
  const shots = edges.slice(0, -1).map((s, k) => ({ start: s, end: edges[k + 1] }));
  const quiet = [];
  for (const m of r.err.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (m[1] === 'start') quiet.push({ start: r2(Math.max(0, +m[2])), end: r2(dur) });
    else if (quiet.length) quiet[quiet.length - 1].end = r2(+m[2]);
  }
  const out = { shots, quiet: quiet.filter((q) => q.end - q.start >= 0.6), hasAudio: /Stream #\d+:\d+[^\n]*Audio/.test(r.err) };
  fs.writeFileSync(f, JSON.stringify(out));
  return out;
}

// One small frame at `sec`.
async function frame(file, sec, dir) {
  const out = path.join(dir, `m-${sec.toFixed(2)}.jpg`);
  if (!fs.existsSync(out)) await still(file, sec, out, { scale: 'scale=480:-2', q: 5, timeout: 60e3 }).catch(() => {}); // Claude works without the odd frame
  return fs.existsSync(out) ? out : null;
}

// The context for every video clip in the post, in media order: [{ i, name, duration, w, h, hasAudio, shots, quiet,
// segments, frames:[{ at, file }] }]. Throws a plain sentence when a clip can't be read.
export async function videoContext(item) {
  const vids = (item.media || []).map((m, i) => ({ m, i })).filter(({ m }) => m.type === 'video');
  if (!vids.length) throw new Error('This post has no video clip');
  const clips = [];
  for (const { m, i } of vids) {
    if (!m.path || !fs.existsSync(m.path)) throw new Error(`The file for “${m.name}” isn’t on this computer`);
    if (m.cloud || isDataless(m.path)) throw new Error(`“${m.name}” is still in the cloud: open it once so it downloads, then ask again`);
    const st = fs.statSync(m.path);
    const dir = path.join(DIR, crypto.createHash('sha1').update(`${m.path}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 16));
    fs.mkdirSync(dir, { recursive: true });
    const dur = Number(m.duration) || 0;
    const [sq, tx, all] = await Promise.all([shotsAndQuiet(m.path, dur, dir), transcript(m.path, dir), transcript(m.path, dir, true).catch(() => null)]);
    clips.push({ i, name: m.name, file: m.path, dir, duration: r2(dur), w: m.w, h: m.h, ...sq, segments: tx ? tx.segments : null, every: (all?.segments || []).flatMap((s) => s.words), frames: [] });
  }
  // Frames: one per shot and about every 4 s inside a long one, spread evenly when there are more than MAX_FRAMES.
  const all = clips.flatMap((c) => c.shots.filter((s) => s.end - s.start >= 0.4).flatMap((s) => { const n = Math.max(1, Math.round((s.end - s.start) / 4)); return Array.from({ length: n }, (_, k) => ({ c, at: r2(s.start + ((s.end - s.start) * (k + 0.5)) / n) })); }));
  const pick = all.length <= MAX_FRAMES ? all : Array.from({ length: MAX_FRAMES }, (_, k) => all[Math.floor((k * all.length) / MAX_FRAMES)]);
  for (const { c, at } of pick) {
    const file = await frame(c.file, at, c.dir);
    if (file) c.frames.push({ at, file });
  }
  return clips;
}

// The clips as Claude reads them in the prompt.
export function describeClips(clips) {
  return clips.map((c) => {
    const words = c.segments
      ? c.segments.map((s) => `  ${s.s}-${s.e}s: ${s.words?.length ? s.words.map((w) => `${w[0]}|${w[2]}`).join(' ') : s.t}`).join('\n') || '  (nothing said)'
      : '  (no transcript: speech-to-text is not set up on this computer)';
    return [
      `Clip i=${c.i} “${c.name}”: ${c.duration} s, ${c.w}x${c.h}, ${c.hasAudio ? 'has sound' : 'no sound'}.`,
      `Shots (start-end s): ${c.shots.map((s) => `${s.start}-${s.end}`).join(', ')}`,
      `Quiet stretches (s): ${c.quiet.length ? c.quiet.map((q) => `${q.start}-${q.end}`).join(', ') : 'none'}`,
      `What is said, each word as start|word (seconds into this clip):\n${words}`,
      `Frames you can open with Read: ${c.frames.map((f) => `${f.file} (at ${f.at} s)`).join(', ') || 'none'}`,
    ].join('\n');
  }).join('\n\n');
}
