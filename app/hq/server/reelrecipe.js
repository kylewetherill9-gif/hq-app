// How a reel is put together, so it can be changed without starting over: which pieces of raw footage, the words on
// screen, the captions, the zooms and the sound. A clip's recipe sits beside it, in _recipe/<clip name>.json.
//   { v, size:{w,h}, parts:[{file,start,end,speed?,steady?,noise?,mute?,join?}], texts:[…], caps:{…lines}|null, zoom, color, draw, sound, flat }
// parts are in each file's own seconds; every other time is in seconds of the finished clip. The footage itself (speed,
// steadying, transitions) is server/reelfx.js, color is looks.js, drawn things reeldraw.js, ums and pauses talkclean.js.
// A clip without a recipe still works: it becomes a recipe of one part (the clip itself, flat: true). New text,
// captions, zooms and sound can go on it, but words already in its picture are burned in.
// Clips made with .sh + .ass pairs (hq.config.json "reelWork") are read into a recipe the first time.
import fs from 'node:fs';
import os from 'node:os';
import path, { WIN, graph, copyTree } from './platform.js';
import { spawn } from 'node:child_process';
import { DATA_DIR } from './env.js';
import { CONFIG, musicDir } from './config.js';
import { FFMPEG, isDataless } from './media.js';
import { track, goOn, plen, picture, sound, loudness, frames, opens, beatsOf, streamInfo, JOINS, STEADY, NOISE, follow } from './reelfx.js';
import { everyWord, findTalk, talkCuts, without, wholeWords, clipped, isFiller } from './talkclean.js';
import { LOOKS, writeCube, gradeSaid } from './looks.js';
import { drawn } from './reeldraw.js';

const FONT_DIR = path.join(import.meta.dirname, '../assets/fonts');
const FONT_FILE = path.join(FONT_DIR, 'Poppins-Bold.ttf');
const MAX_PARTS = 40; // files open at once
const MAX_SECONDS = 15 * 60;
const r2 = (n) => Math.round(n * 100) / 100, r3 = (n) => Math.round(n * 1000) / 1000;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const num = (v, d) => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? d : +v);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
export const lengthOf = (r) => r2(r.parts.reduce((a, p) => a + plen(p), 0));

// ---------- where a recipe comes from ----------
export const recipeFile = (clip) => path.join(path.dirname(clip), '_recipe', `${path.parse(clip).name}.json`);
export function saveRecipe(clip, recipe) {
  const f = recipeFile(clip);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const { bytes, ...r } = recipe;
  let size; try { size = fs.statSync(clip).size; } catch {} // which file it is for: one saved over it later has another recipe
  fs.writeFileSync(f, JSON.stringify({ ...r, ...(size ? { bytes: size } : {}) }, null, 1));
}

// The output size: long side at most 1920, short side at most 1080, both even (the clip as shown, rotation applied).
function outSize(m) {
  let w = m.w || 1080, h = m.h || 1920;
  const k = Math.min(1, 1920 / Math.max(w, h), 1080 / Math.min(w, h));
  w = Math.round((w * k) / 2) * 2; h = Math.round((h * k) / 2) * 2;
  return { w, h };
}
const flat = (m, why) => ({ v: 1, size: outSize(m), parts: [{ file: m.path, start: 0, end: r2(Number(m.duration) || 0) }], texts: [], caps: null, zoom: null,
  sound: { voice: 1 }, flat: true, ...(why ? { why } : {}) });
const missing = (r) => r.parts.map((p) => p.file).find((f) => !fs.existsSync(f) || isDataless(f));

export function recipeOf(m) {
  let r = null, why;
  try { const { bytes, ...x } = JSON.parse(fs.readFileSync(recipeFile(m.path), 'utf8')); if (!bytes || bytes === fs.statSync(m.path).size) r = x; else why = 'the file was replaced by another version'; } catch {}
  if (!r) { r = fromWork(m); if (r) saveRecipe(m.path, r); }
  if (!r) return flat(m, why);
  const gone = missing(r);
  return gone ? flat(m, `its raw footage (${path.basename(gone)}) isn’t on this computer`) : r;
}

// A reel folder: <name>.sh holds the ffmpeg call (-ss start -t length -i "$F/IMG_1234.MOV" per piece), <name>.ass
// the words. The footage sits in ../Footage. Only used when its length matches the clip.
function fromWork(m) {
  const dir = CONFIG.reelWork ? path.resolve(CONFIG.reelWork.replace(/^~/, os.homedir())) : null;
  if (!dir || !fs.existsSync(dir)) return null;
  const want = path.parse(m.path).name.toLowerCase();
  const sh = fs.readdirSync(dir).find((f) => f.toLowerCase() === `${want}.sh`);
  if (!sh) return null;
  const cmd = fs.readFileSync(path.join(dir, sh), 'utf8');
  const parts = [...cmd.matchAll(/-ss ([\d.]+) -t ([\d.]+) -i "\$F\/([^"/]+)"/g)]
    .map(([, s, t, f]) => ({ file: path.join(dir, '..', 'Footage', f), start: +s, end: r2(+s + +t) }));
  const assName = cmd.match(/ass=([\w.-]+\.ass)/)?.[1];
  const r = { v: 1, size: { w: 1080, h: 1920 }, parts, texts: [], caps: null, zoom: /zoompan=/.test(cmd) ? { every: 2, to: 1.15 } : null,
    sound: { voice: 1, ...(/anoisesrc/.test(cmd) ? { whoosh: true } : {}), ...(/aevalsrc/.test(cmd) ? { pop: true } : {}) }, from: path.join(dir, sh) };
  const total = lengthOf(r);
  if (!parts.length || Math.abs(total - (Number(m.duration) || 0)) > 0.4) return null;
  if (assName && fs.existsSync(path.join(dir, assName))) readAss(fs.readFileSync(path.join(dir, assName), 'utf8'), r, total);
  return r;
}

const COLOR = { orange: '0080FF', gold: '33C8FF', yellow: '0AD6FF', red: '303BFF', green: '59C734', blue: 'FF840A', white: 'FFFFFF', black: '000000' }; // blue-green-red, as .ass writes it
const colorName = (bgr) => Object.keys(COLOR).find((k) => COLOR[k] === bgr.toUpperCase().padStart(6, '0').slice(-6));
function readAss(ass, r, total) {
  const styles = Object.fromEntries([...ass.matchAll(/^Style: (.+)$/gm)].map(([, l]) => { const f = l.split(','); return [f[0], { size: +f[2], box: f[15] === '3', v: +f[21] }]; }));
  const sec = (t) => { const [h, m, s] = t.split(':'); return r2(+h * 3600 + +m * 60 + +s); };
  let accent = null;
  // {\c&H0080FF&}words{\c&H000000&} becomes *words*; every other tag is part of the look and is dropped.
  const plain = (t) => t.replace(/\{\\c&H([0-9A-Fa-f]+)&\}([^{]*)\{\\c&H[0-9A-Fa-f]+&\}/g, (_, c, w) => { accent = colorName(c) || accent; return `*${w}*`; })
    .replace(/\{[^}]*\}/g, '').replace(/\\N/g, '\n').trim();
  for (const [, body] of ass.matchAll(/^Dialogue: (.+)$/gm)) {
    const f = body.split(','), raw = f.slice(9).join(',');
    const st = styles[f[3]] || {}, s = sec(f[1]), e = sec(f[2]);
    accent = null;
    const text = plain(raw);
    if (!text) continue;
    if (f[3] === 'Cap') {
      const y = raw.match(/\\pos\(\d+,(\d+)\)/)?.[1];
      r.caps ||= { look: y ? 'pop' : 'plain', size: st.size || 112, y: y ? +y : null, accent: 'gold', lines: [] };
      if (accent) r.caps.accent = accent;
      r.caps.lines.push({ s, e, t: text });
    } else r.texts.push({ text, start: s, end: s <= 0.05 && e >= total - 0.5 ? null : e, look: st.box ? 'box' : 'outline', size: st.size || 124, y: st.v || 250, accent: accent || 'orange' });
  }
}

// ---------- the words' times ----------
// Captions carry a time per line; cutting or regrouping needs one per word. The words the owner wrote are lined up with the
// words heard in the clip; a word that wasn't heard the same way takes its place between its neighbours.
const token = (w) => w.toLowerCase().replace(/[^a-z0-9]/g, '');
const split = (t) => t.replace(/\n/g, ' ').split(/\s+/).filter(Boolean);
export function wordsOf(lines, heard = []) {
  const words = [];
  lines.forEach((l, k) => {
    const ws = split(l.t), len = ws.map((w) => token(w).length + 1), sum = len.reduce((a, b) => a + b, 0) || 1;
    let at = l.s;
    ws.forEach((w, n) => { const d = ((l.e - l.s) * len[n]) / sum; words.push({ t: w, s: at, e: at + d, k, ls: l.s, le: l.e }); at += d; });
  });
  const A = words.map((w) => token(w.t)), B = heard.map((w) => token(w.t));
  const n = A.length, m = B.length;
  const T = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  const same = (i, j) => A[i] && A[i] === B[j] && heard[j].s > words[i].ls - 1.2 && heard[j].s < words[i].le + 1.2;
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i][j] = same(i, j) ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
  const hit = new Map();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (same(i, j)) { hit.set(i, heard[j]); i++; j++; }
    else if (T[i + 1][j] >= T[i][j + 1]) i++; else j++;
  }
  for (const [i, w] of hit) { words[i].s = w.s; words[i].e = w.e; words[i].heard = true; }
  for (let i = 0; i < n && hit.size; i++) {
    if (hit.has(i)) continue;
    let b = i; while (b < n && !hit.has(b)) b++;
    const from = i ? words[i - 1].e : Math.min(words[i].s, words[b].s), to = b < n ? words[b].s : Math.max(words[n - 1].e, from + 0.2);
    if (to > from) for (let q = i; q < b; q++) { words[q].s = from + ((to - from) * (q - i)) / (b - i); words[q].e = from + ((to - from) * (q - i + 1)) / (b - i); }
    i = b;
  }
  return words;
}

// Short lines from single words: up to `per` words, broken at a pause, at the end of a sentence and when a line gets long.
function regroup(words, { per = 3, lower = true }) {
  const ends = (w) => /[.?!]["”’)]?$/.test(w);
  const names = new Set(words.filter((w, i) => i && !ends(words[i - 1].t) && /^[A-Z]/.test(w.t) && !/^I(['’]|$|[,.])/.test(w.t)).map((w) => token(w.t)));
  const keep = (w) => /\d/.test(w) || /^[A-Z]{2,}/.test(w.replace(/[^A-Za-z]/g, '')) || names.has(token(w));
  const show = (w) => { const t = lower ? w.replace(/[.,;:]+$/, '') : w; return lower && !keep(t) ? t.toLowerCase() : t; };
  const out = [];
  let cur = [];
  const push = () => { if (cur.length) out.push({ s: cur[0].s, e: cur[cur.length - 1].e, t: cur.map((w) => show(w.t)).join(' ') }); cur = []; };
  words.forEach((w, i) => {
    const prev = words[i - 1];
    if (cur.length && (cur.length >= per || w.s - prev.e > 0.35 || ends(prev.t) || cur.map((x) => x.t).join(' ').length + w.t.length + 1 > 22)) push();
    cur.push(w);
  });
  push();
  // Each line stays up until the next one starts when the gap is short, and never overlaps it.
  return out.map((l, i) => {
    const next = out[i + 1]?.s ?? Infinity;
    return { ...l, e: Math.min(next, Math.max(next - l.e < 0.45 ? next : l.e + 0.2, l.s + 0.12)) };
  }).filter((l) => l.e > l.s && l.t);
}

// ---------- one timeline for the whole post ----------
// Every clip of the post, one after the other. off[i] = where clip i starts on that timeline. order = only these clips, by
// their place in the post: the first one sets the shape, the zooms and the sound.
export function joined(item, heard = [], order = null) {
  const all = (item.media || []).map((m, i) => ({ m, i })).filter(({ m }) => m.type === 'video');
  const vids = order ? order.map((i) => all.find((x) => x.i === i)).filter(Boolean) : all;
  const off = {}, R = [];
  let at = 0;
  for (const { m, i } of vids) { const r = recipeOf(m), len = lengthOf(r); off[i] = { t0: at, len, flat: !!r.flat }; R.push([r, at, len]); at += len; }
  const [first] = R[0], only = R.length === 1;
  const capped = R.find(([r]) => r.caps)?.[0].caps;
  const recipe = { ...first, parts: R.flatMap(([r]) => r.parts),
    texts: only ? first.texts : R.flatMap(([r, t0, len]) => r.texts.map((t) => ({ ...t, start: t.start + t0, end: (t.end ?? len) + t0 }))),
    caps: capped ? { ...capped, lines: R.flatMap(([r, t0]) => (r.caps?.lines || []).map((l) => ({ ...l, s: l.s + t0, e: l.e + t0 }))) } : null,
    zoom: only || !first.zoom?.list ? first.zoom : null, color: only ? first.color : R.flatMap(([r, t0, len]) => (r.color || []).map((c) => ({ ...c, s: (c.s ?? 0) + t0, e: (c.e ?? len) + t0 }))),
    draw: R.flatMap(([r, t0, len]) => (r.draw || []).map((d) => ({ ...d, start: d.start + t0, end: (d.end ?? len) + t0, ...(d.pin != null ? { pin: d.pin + t0 } : {}) }))), flat: R.some(([r]) => r.flat), why: R.map(([r]) => r.why).find(Boolean) };
  const words = heard.filter((c) => off[c.i]).flatMap((c) => (c.segments || []).flatMap((s) => (s.words || []).map(([s0, e0, t]) => ({ t, s: s0 + off[c.i].t0, e: e0 + off[c.i].t0 }))));
  return { recipe, off, words, total: lengthOf(recipe) };
}

// Listens closely to the clip as it is now: how loud it is every 10 ms, where the picture changes, every word with its
// ums, and what could be cleaned up. Claude reads the list (describeEdit) and every cut is checked against the sound.
export async function listen(base, clips) {
  const P = base.recipe.parts, cuts = [];
  P.reduce((t, p, k) => { if (k && !(P[k - 1].file === p.file && Math.abs(p.start - P[k - 1].end) < 0.02 && !p.shot)) cuts.push(t); return t + plen(p); }, 0);
  for (const c of clips) if (base.off[c.i]?.flat) cuts.push(...c.shots.slice(1).map((s) => base.off[c.i].t0 + s.start));
  base.cuts = [...new Set(cuts.map(r3))].sort((a, b) => a - b);
  base.env = await loudness(P);
  const raw = clips.flatMap((c) => (c.every || []).map(([s, e, t]) => ({ t, s: s + base.off[c.i].t0, e: e + base.off[c.i].t0 })));
  base.talk = everyWord(base.words, raw, base.env);
  base.words = base.talk.filter((w) => !w.extra && !isFiller(w.t));
  base.finds = findTalk(base.talk, base.env, base.cuts);
  return base;
}

// ---------- what Claude may ask for ----------
// ops = { parts, cut, clean, texts, captions, zoom, speed, steady, noise, transitions, color, draw, beat, sound }, every time in
// seconds of the clip as it is now. Anything left out stays. Returns the new recipe, a plain line per change and what to
// look at (`check`); throws a plain sentence when an ask doesn't fit. exact: the owner set the cut by hand, so its edges stay.
// mark: a moment of the clip as it is now (the cover's); it comes back as `mark`, where that moment is after the change, or null when it was cut.
export async function applyOps(base, ops = {}, { exact = false, mark = null } = {}) {
  const b = base.recipe, total = base.total;
  const r = structuredClone(b);
  delete r.why;
  const said = [];
  const firstI = Number(Object.keys(base.off)[0]);
  const at = (i, t) => { const o = base.off[num(i, firstI)]; if (!o) throw new Error('Claude pointed at a clip this post doesn’t have. Ask again.'); return o.t0 + clamp(num(t, 0), 0, o.len); };

  // The words on screen: the whole new list.
  if (Array.isArray(ops.texts)) {
    if (ops.texts.length > 12) throw new Error('That’s more than 12 pieces of on-screen text. Ask for fewer.');
    r.texts = ops.texts.filter((t) => str(t?.text)).map((t) => {
      const start = at(t.i, t.start), whole = t.end == null && start <= 0.05;
      const end = whole ? null : t.end == null ? total : at(t.i, t.end);
      if (end !== null && end - start < 0.2) throw new Error('Claude put a piece of text on for less than 0.2 seconds. Ask again.');
      const look = t.look === 'box' ? 'box' : 'outline';
      return { text: str(t.text).slice(0, 200), start, end, look, size: clamp(num(t.size, 124), 48, 200), y: clamp(num(t.y, 250), 150, 1500),
        accent: COLOR[t.accent] ? t.accent : 'orange', ...(t.pop || (look === 'outline' && start > 0.05) ? { pop: true } : {}) };
    }).map((t) => (b.texts.some((o) => !o.safe && o.text === t.text && o.y === t.y && o.size === t.size) ? t : { ...t, safe: true })); // new words stay clear of Instagram's buttons
    const was = b.texts.map((t) => t.text), now = r.texts.map((t) => t.text);
    if (!now.length && was.length) said.push('On-screen text taken off');
    for (const t of now) if (!was.includes(t)) said.push(`Text: “${t.replace(/\*/g, '').replace(/\n/g, ' ')}”`);
    if (now.length && now.every((t) => was.includes(t)) && JSON.stringify(b.texts) !== JSON.stringify(r.texts)) said.push('On-screen text: new look, place or timing');
  }

  // Captions.
  const c = ops.captions;
  let regrouped = null;
  if (c && typeof c === 'object') {
    if (c.on === false) { if (r.caps) said.push('Captions off'); r.caps = null; } else {
      const fresh = !r.caps;
      if (fresh && !base.words.length) throw new Error('No speech was heard in this video, so there is nothing to caption.');
      r.caps ||= { look: 'pop', size: 118, y: 1180, accent: 'gold', lines: base.words.map((w) => ({ s: w.s, e: w.e, t: w.t })) };
      const cap = r.caps;
      for (const f of Array.isArray(c.fix) && !fresh ? c.fix : []) {
        const l = cap.lines[f?.n - 1];
        if (!l) continue;
        l.t = str(f.text);
        said.push(l.t ? `Caption ${f.n}: “${l.t.replace(/\*/g, '')}”` : `Caption ${f.n} taken out`);
      }
      cap.lines = cap.lines.filter((l) => l.t);
      if (Array.isArray(c.replace) && c.replace.length) { for (const x of c.replace) replaceWords(cap.lines, str(x?.from), str(x?.to)); cap.lines = cap.lines.filter((l) => l.t); if (!fresh) said.push('Caption words corrected'); }
      if (c.look === 'pop' && cap.look !== 'pop') Object.assign(cap, { look: 'pop', size: 118, y: 1180 });
      if (c.look === 'plain' && cap.look !== 'plain') Object.assign(cap, { look: 'plain', size: 112, y: null });
      if (c.y != null) cap.y = clamp(num(c.y, 1180), 300, 1420);
      if (c.size != null) cap.size = clamp(num(c.size, 118), 48, 180);
      if (COLOR[c.accent]) cap.accent = c.accent;
      if (c.highlight != null) { cap.highlight = !!c.highlight; if (cap.highlight !== !!b.caps?.highlight) said.push(cap.highlight ? 'Captions light up word by word' : 'Word-by-word highlight off'); }
      if (fresh || c.safe || c.look || c.y != null || c.size != null || c.per != null) cap.safe = true;
      if (fresh || c.per != null || c.lower != null) {
        regrouped = { per: clamp(Math.round(num(c.per, cap.look === 'pop' ? 3 : 4)), 1, 8), lower: c.lower ?? cap.look === 'pop' };
        said.push(`Captions${fresh ? ' added' : ''}: up to ${regrouped.per} word${regrouped.per > 1 ? 's' : ''} at a time`);
      } else if (JSON.stringify({ ...cap, lines: 0, highlight: 0, safe: 0 }) !== JSON.stringify({ ...b.caps, lines: 0, highlight: 0, safe: 0 })) said.push('Captions: new look or place');
      else if (cap.safe && !b.caps?.safe && said.length === 0) said.push('Captions kept clear of Instagram’s buttons');
    }
  }

  // Zooms: a steady punch-in, or moments picked by time.
  const z = ops.zoom;
  if (z === 'none' || z === false) { if (r.zoom) said.push('Zooms off'); r.zoom = null; }
  else if (z && Array.isArray(z.list)) {
    r.zoom = { list: z.list.slice(0, 40).map((x) => ({ s: at(x.i, x.start), e: at(x.i, x.end), to: clamp(num(x.to, 1.15), 1, 2), x: clamp(num(x.x, 0.5), 0, 1), y: clamp(num(x.y, 0.5), 0, 1), ...(x.slow ? { slow: true } : {}) }))
      .filter((x) => x.e - x.s >= 0.1).sort((p, q) => p.s - q.s) };
    if (!r.zoom.list.length) throw new Error('Claude’s zooms had no length. Ask again.');
    // Two zooms never run at once: the later one starts where the earlier one ends.
    r.zoom.list.forEach((x, k, L) => { if (k && x.s < L[k - 1].e) L[k - 1].e = x.s; });
    said.push(`${r.zoom.list.length} zoom${r.zoom.list.length > 1 ? 's' : ''}`);
  } else if (z && z.every != null) { r.zoom = { every: clamp(num(z.every, 2), 0.8, 10), to: clamp(num(z.to, 1.15), 1.02, 2) }; said.push(`Punch-in zoom about every ${r.zoom.every} s`); }

  // Sound.
  const s = ops.sound;
  if (s && typeof s === 'object') {
    const was = r.sound || { voice: 1 }, n = r.sound = { ...was };
    if (s.voice != null) { n.voice = clamp(num(s.voice, 1), 0, 2); if (n.voice !== (was.voice ?? 1)) said.push(n.voice === 0 ? 'Voice muted' : `Voice at ${Math.round(n.voice * 100)}%`); }
    if (s.whoosh != null) { n.whoosh = !!s.whoosh; if (n.whoosh !== !!was.whoosh) said.push(n.whoosh ? 'Whoosh on the zooms' : 'Whooshes off'); }
    if (s.pop != null) { n.pop = !!s.pop; if (n.pop !== !!was.pop) said.push(n.pop ? 'Pop when text appears' : 'Pops off'); }
    if (s.music === 'none' || s.music === false) { if (n.music) said.push('Music off'); delete n.music; }
    else if (s.music) {
      const song = s.music.id == null && n.music ? n.music : songAt(s.music.id ?? s.music);
      if (!song) throw new Error('Claude picked a song that isn’t in your Music folder. Ask again and name the song.');
      if (!fs.existsSync(song.file) || isDataless(song.file)) throw new Error(`“${song.name}” is still in the cloud: play it once in Music so it downloads, then ask again.`);
      n.music = { file: song.file, name: song.name, level: clamp(num(s.music.level, n.music?.level ?? (n.voice === 0 ? 1 : 0.14)), 0.02, 1), at: Math.max(0, num(s.music.at, n.music?.at ?? 0)) };
      said.push(`Music: ${song.name}, ${Math.round(n.music.level * 100)}% volume`);
    }
  }

  // Color: one grade for the whole video, or one per stretch.
  const col = ops.color;
  if (col === 'none' || col === false) { if (r.color?.length) said.push('Color back to how it was filmed'); r.color = null; }
  else if (col && typeof col === 'object') {
    const pick = (x, was = {}) => {
      if (x.look != null && x.look !== 'none' && !LOOKS[x.look]) throw new Error(`HQ has no “${x.look}” look. It has: ${Object.values(LOOKS).map((l) => l[2]).join(', ')}.`);
      const g = { ...was, ...(x.look != null ? { look: x.look === 'none' ? null : x.look } : {}) };
      for (const [k, a, z] of [['strength', 0.1, 1], ['bright', -2, 2], ['contrast', -1, 1], ['color', 0, 2], ['warm', -1, 1]]) if (x[k] != null) g[k] = clamp(num(x[k], k === 'color' ? 1 : 0), a, z);
      return g;
    };
    const whole = (r.color || []).find((g) => g.s == null);
    const parts = Array.isArray(col.list) ? col.list.map((x) => ({ ...pick(x), s: at(x.i, x.start), e: at(x.i, num(x.end, 1e9)) })).filter((x) => x.e - x.s > 0.1) : (r.color || []).filter((g) => g.s != null);
    const all = ['look', 'strength', 'bright', 'contrast', 'color', 'warm'].some((k) => col[k] != null) ? pick(col, whole) : whole;
    r.color = [...(all ? [all] : []), ...parts].filter((g) => gradeSaid(g)).slice(0, 12);
    for (const g of r.color) if (!(b.color || []).some((o) => JSON.stringify(o) === JSON.stringify(g))) said.push(`Color${g.s != null ? ` at ${mmss(g.s)}` : ''}: ${gradeSaid(g)}`);
  }

  // Things drawn on the picture: the whole new list, like the text.
  if (Array.isArray(ops.draw)) {
    const NAME = { count: 'Count-up', circle: 'Circle', arrow: 'Arrow', name: 'Name tag' };
    if (ops.draw.length > 12) throw new Error('That’s more than 12 drawings. Ask for fewer.');
    r.draw = ops.draw.map((d) => {
      if (!NAME[d?.type]) throw new Error('Claude asked for a drawing HQ can’t make. HQ can count a number up, draw a circle or an arrow, and show a name tag.');
      const start = at(d.i, d.start), end = d.end == null ? Math.min(total, start + (d.type === 'name' ? 3.5 : 3)) : at(d.i, d.end);
      if (end - start < 0.5) throw new Error('Claude put a drawing on for less than half a second. Ask again.');
      const o = { type: d.type, start, end, accent: COLOR[d.accent] ? d.accent : 'orange', ...(str(d.text) ? { text: str(d.text).slice(0, 60) } : {}) };
      if (d.type === 'count') {
        const to = str(String(d.to ?? '')).replace(/[^\d.,-]/g, '');
        if (!Number.isFinite(+to.replace(/,/g, '')) || !/\d/.test(to)) throw new Error('Claude didn’t say which number to count up to. Ask again.');
        return { ...o, to, from: num(String(d.from ?? 0).replace(/,/g, ''), 0), before: String(d.before ?? '').slice(0, 6), after: String(d.after ?? '').slice(0, 30), y: clamp(num(d.y, 800), 300, 1400), size: clamp(num(d.size, 400), 150, 600) };
      }
      if (d.type === 'name') { if (!o.text) throw new Error('Claude made a name tag with no name. Ask again.'); return { ...o, sub: str(d.sub).slice(0, 60), y: clamp(num(d.y, 900), 250, 1450) }; }
      if (d.kept) return { ...o, ...Object.fromEntries(['x', 'y', 'w', 'h', 'side', 'pin'].filter((k) => d[k] != null).map((k) => [k, d[k]])) };
      // Where Claude saw it, in the frame they looked at, turned into a place on the picture itself, so a zoom carries it along.
      const seen = d.frame == null ? (start + end) / 2 : at(d.i, d.frame), z = zoomsOf(b).find((q) => seen >= q.s && seen < q.e);
      const k = z ? 1 + (z.to - 1) * (z.slow ? (seen - z.s) / (z.e - z.s) : 1) : 1, back = (v, aim) => clamp((k - 1) * aim / k + clamp(num(v, 0.5), 0, 1) / k, 0, 1);
      return { ...o, pin: r2(seen), x: r3(back(d.x, z?.x ?? 0.5)), y: r3(back(d.y, z?.y ?? 0.5)), ...(d.type === 'circle' ? { w: r3(clamp(num(d.w, 0.25), 0.06, 1) / k), h: r3(clamp(num(d.h, 0.14), 0.04, 1) / k) } : { side: str(d.side) }) };
    });
    const line = (d) => `${NAME[d.type]}${d.type === 'count' ? ` to ${d.before}${d.to}${d.after}` : d.text ? `: “${d.text}”` : ''}`, sig = (d) => JSON.stringify({ ...d, start: r2(d.start), end: r2(d.end) });
    const was = (b.draw || []).map(sig);
    for (const d of r.draw) if (!was.includes(sig(d))) said.push(line(d));
    if (r.draw.length < was.length) said.push('A drawing taken off');
  }

  // The cut: everything above is placed on the clip as it is now, and moves with the footage it sits on.
  const W = base.talk || base.words, cuts = base.cuts || [], env = base.env, check = [], hush = exact || r.sound?.voice === 0; // hush: no word to protect
  let wins = Array.isArray(ops.parts) && ops.parts.length ? ops.parts.map((p) => ({ s: at(p?.i, p?.start), e: at(p?.i, num(p?.end, NaN)) })) : [{ s: 0, e: total }];
  if (wins.some((w) => !(w.e - w.s >= 0.3))) throw new Error('Claude proposed a cut that doesn’t fit the clips. Ask again.');
  const gone = (Array.isArray(ops.cut) ? ops.cut : []).map((x) => ({ s: at(x?.i, x?.start), e: at(x?.i, num(x?.end, NaN)) })).filter((x) => x.e - x.s >= 0.05);
  wins = without(wins, gone);
  if (env && W.length && !hush && (ops.parts || gone.length)) wins = wholeWords(wins, W, env, cuts, total);
  let took = [];
  const cl = ops.clean === true ? {} : ops.clean;
  if (cl && typeof cl === 'object' && env) {
    const pace = cl.pauses === 'normal' ? 'normal' : 'tight', skip = new Set([cl.keep].flat().map(Number)), also = new Set([cl.also].flat().map(Number));
    const on = { um: cl.ums !== false, repeat: cl.repeats !== false, 'start-over': cl.repeats !== false, pause: cl.pauses !== false && cl.pauses !== 'off' };
    took = talkCuts(W, base.finds.filter((f) => !skip.has(f.n) && (f.maybe ? also.has(f.n) : on[f.kind])), env, cuts, total, pace);
    const n = (k) => took.filter((x) => k.includes(x.kind)).length, bits = [[n(['um']), 'um'], [n(['repeat', 'start-over', 'said twice']), 'repeat'], [n(['pause', 'sound']), 'pause']].filter(([x]) => x).map(([x, w]) => `${x} ${w}${x > 1 ? 's' : ''}`);
    if (bits.length) said.push(`Talking cleaned up: ${bits.join(', ')} out`);
    wins = without(wins, took);
  }
  if (!wins.length || wins.reduce((a, w) => a + w.e - w.s, 0) < 0.3) throw new Error('That would cut the whole video. Ask again.');
  const cut = !(wins.length === 1 && wins[0].s <= 0.05 && wins[0].e >= total - 0.05);
  if (r.caps && (cut || regrouped)) {
    const words = wordsOf(r.caps.lines, base.words);
    r.caps.lines = regrouped ? regroup(cut ? cutWords(words, wins) : words, regrouped) : cutLines(r.caps.lines, words, wins);
  }
  let heard = base.words; // the words where they are now said
  const move = (f) => { // f(start, end) gives the places a stretch now covers
    if (mark !== null) mark = f(mark, mark + 0.08)[0]?.[0] ?? null;
    r.texts = r.texts.flatMap((t) => (t.end === null ? [t] : f(t.start, t.end).map(([start, end]) => ({ ...t, start, end }))));
    if (r.zoom?.list) r.zoom = { list: r.zoom.list.flatMap((x) => f(x.s, x.e).map(([s0, e0]) => ({ ...x, s: s0, e: e0 }))).sort((p, q) => p.s - q.s) };
    if (r.zoom?.list && !r.zoom.list.length) r.zoom = null;
    if (r.color) r.color = r.color.flatMap((g) => (g.s == null ? [g] : f(g.s, g.e).map(([s0, e0]) => ({ ...g, s: s0, e: e0 }))));
    if (r.draw) r.draw = r.draw.flatMap((d) => f(d.start, d.end).slice(0, 1).map(([start, end]) => { const pin = d.pin == null ? null : f(d.pin, d.pin + 0.04)[0]?.[0]; return { ...d, start, end, pin: pin ?? undefined }; }));
  };
  if (cut) {
    r.parts = wins.flatMap((w) => slice(b.parts, w));
    move((s0, e0) => spans(s0, e0, wins));
    heard = cutWords(heard, wins);
    if (env && W.length && !hush) check.push(...clipped(wins, W, env, cuts, total));
    // Cleaned-up talking jumps where something was taken out: a small punch-in on every other jump hides it.
    if (took.length && cl.zoom !== false && !r.zoom) {
      const jumps = [];
      wins.reduce((t, w, k) => { const p = wins[k - 1], off = p ? w.s - p.e : 0; if (p && off > 0.05 && !cuts.some((c) => c > p.e - 0.05 && c < w.s + 0.05)) jumps.push([t, off]); return t + w.e - w.s; }, 0);
      const list = [], len = lengthOf(r);
      let from = null, last = 0;
      for (const [t, off] of jumps) if (off >= 1 || t - last >= 2.5) { if (from === null) from = t; else { list.push({ s: from, e: t, to: 1.1, x: 0.5, y: 0.4 }); from = null; } last = t; }
      if (from !== null && len - from > 0.4) list.push({ s: from, e: len, to: 1.1, x: 0.5, y: 0.4 });
      if (list.length) { r.zoom = { list }; said.push('Small zooms hide the cuts'); }
    }
  }
  const now = (t) => { let at0 = 0; for (const w of wins) { if (t > w.s + 0.02 && t < w.e - 0.02) return at0 + t - w.s; at0 += w.e - w.s; } return null; };
  // Shots inside a finished clip become pieces of their own when something has to happen between them.
  const shots = () => { r.parts = splitAt(r.parts, cuts.map(now).filter((t) => t !== null).map((t) => t - 0.01)); };

  // Transitions sit on a cut: the new pieces' edges, or where the picture already changed.
  const tr = ops.transitions;
  if (tr === 'none' || tr === false) { if (r.parts.some((p) => p.join)) said.push('Transitions off'); r.parts.forEach((p) => delete p.join); }
  else if (tr && typeof tr === 'object') {
    if (r.flat) shots();
    const edges = [];
    r.parts.reduce((t, p, k) => { if (k) { const q = r.parts[k - 1], run = q.file === p.file && Math.abs(p.start - q.end) < 0.02; if (!run || p.shot) edges.push({ k, t, run, big: p.shot || q.file !== p.file || Math.abs(p.start - q.end) > 2 }); } return t + plen(p); }, 0);
    let at0 = 0;
    const old = wins.map((w, k) => { const o = { t: at0, s: w.s, before: wins[k - 1]?.e }; at0 += w.e - w.s; return o; });
    for (const e of edges) { const w = old.findLast((o) => o.t <= e.t + 0.02); e.was = [w.s + e.t - w.t, ...(Math.abs(w.t - e.t) < 0.02 && w.before != null ? [w.before] : [])]; }
    const put = (e, type) => { r.parts[e.k].join = { type, ...(r.flat || e.run ? { hold: true } : {}) }; };
    const kind = (x) => { if (!JOINS[x]) throw new Error(`HQ’s transitions are ${Object.values(JOINS).map((j) => j[2].toLowerCase()).join(', ')}. Ask for one of those.`); return x; };
    let n = 0;
    if (tr.all) for (const e of edges.filter((x) => x.big)) { put(e, kind(tr.all)); n++; }
    for (const x of Array.isArray(tr.list) ? tr.list : []) {
      const t = at(x.i, x.at), far = (e) => Math.min(...e.was.map((q) => Math.abs(q - t))), e = [...edges].sort((p, q) => far(p) - far(q))[0];
      if (e && far(e) <= 0.5) { put(e, kind(x.type)); n++; }
    }
    if (!n) throw new Error('There is no cut there to put a transition on.');
    const names = [...new Set(r.parts.filter((p) => p.join).map((p) => JOINS[p.join.type][2].toLowerCase()))];
    said.push(`${n} transition${n > 1 ? 's' : ''}: ${names.join(', ')}`);
  }

  // Steadying works on whole shots: a shot steadied halfway would jump.
  const st = ops.steady;
  if (st === 'none' || st === false || st === 'off') { if (r.parts.some((p) => p.steady)) said.push('Steadying off'); r.parts.forEach((p) => delete p.steady); }
  else if (st) {
    if (r.flat) shots();
    const list = Array.isArray(st.list) ? st.list.flatMap((x) => spans(at(x.i, x.start), at(x.i, num(x.end, 1e9)), wins).map(([s0, e0]) => ({ s: s0, e: e0, level: x.level }))) : [{ s: 0, e: 1e9, level: typeof st === 'string' ? st : st.level }];
    let n = 0;
    r.parts.reduce((t, p) => { const e = t + plen(p), x = list.find((q) => Math.min(e, q.e) - Math.max(t, q.s) > Math.min(0.3, (e - t) / 2)); if (x) { p.steady = STEADY[x.level] || STEADY.normal; n++; } return e; }, 0);
    if (n) said.push(n === r.parts.length ? 'Shaky footage steadied' : `${n} shot${n > 1 ? 's' : ''} steadied`);
    if (n && r.flat) check.push({ note: 'The words are part of the picture in this clip, so steadying it moves them a little too. Look at them before you apply it.' });
  }

  // Wind and background noise: all of it, or only some stretches, since other sounds go with the wind.
  const no = ops.noise;
  if (no === 'none' || no === false || no === 'off') { if (r.parts.some((p) => p.noise)) said.push('Background noise back in'); r.parts.forEach((p) => delete p.noise); }
  else if (no) {
    if (!(await Promise.all(r.parts.map((p) => streamInfo(p.file)))).some((x) => x.audio)) throw new Error('This video has no sound to clean up.');
    const level = (x) => (x === 'none' || x === 'off' ? 0 : NOISE[x] || NOISE.normal);
    const list = Array.isArray(no.list) ? no.list.flatMap((x) => spans(at(x.i, x.start), at(x.i, num(x.end, 1e9)), wins).map(([s0, e0]) => ({ s: s0, e: e0, noise: level(x.level) }))) : [{ s: 0, e: 1e9, noise: level(typeof no === 'string' ? no : no.level) }];
    const was = JSON.stringify(r.parts);
    r.parts = noised(r.parts, list);
    const quiet = r.parts.filter((p) => p.noise), name = (n) => Object.keys(NOISE).find((k) => NOISE[k] === n);
    if (JSON.stringify(r.parts) !== was) said.push(!quiet.length ? 'Background noise back in' : `Wind and background noise cut${quiet.length === r.parts.length ? '' : ` from ${list.filter((x) => x.noise).map((x) => `${mmss(x.s)} to ${mmss(Math.min(x.e, lengthOf(r)))}`).join(', ')}`} (${[...new Set(quiet.map((p) => name(p.noise)))].join(', ')})`);
    if (quiet.length && r.sound?.voice === 0) check.push({ note: 'The sound of this video is muted, so you won’t hear a difference from cutting the noise.' });
  }

  // Speed: what sits on the footage stretches with it.
  let warp = (t) => t;
  if (ops.speed != null) {
    const list = (ops.speed === 'normal' ? [{ speed: 1 }] : [ops.speed].flat()).flatMap((x) => {
      if (typeof x !== 'object') x = { speed: x };
      const v = clamp(num(x.speed, 1), 0.25, 8), s0 = x.start == null ? 0 : at(x.i, x.start), e0 = x.end == null ? total : at(x.i, x.end);
      return spans(s0, e0, wins).map(([p, q]) => ({ s: p, e: q, v, ramp: !!x.ramp, mute: x.mute }));
    }).filter((x) => x.e - x.s >= 0.1);
    const from = lengthOf(r), made = respeed(r.parts, list, from);
    r.parts = made.parts; warp = made.map;
    move((p, q) => [[warp(p), warp(q)]]);
    if (r.caps) r.caps.lines = r.caps.lines.map((l) => ({ ...l, s: warp(l.s), e: warp(l.e) }));
    heard = heard.map((w) => ({ ...w, s: warp(w.s), e: warp(w.e) }));
    for (const x of list) said.push(`${x.v === 1 ? 'Normal speed' : x.v < 1 ? `Slow motion (${Math.round(x.v * 100)}%)` : `${r2(x.v)}x speed`}${x.e - x.s > from - 0.1 ? '' : ` at ${mmss(warp(x.s))}`}${x.ramp ? ', eased in and out' : ''}`);
    if (r.parts.filter((p) => (p.speed || 1) < 0.9).reduce((a, p) => a + p.end - p.start, 0) > 19) check.push({ note: 'Over 20 seconds of slow motion: HQ repeats frames instead of drawing new ones, so it looks less smooth.' });
  }
  const lines = check.map((x) => x.note || `Listen at ${mmss(warp(x.t))}: “${x.word}” may be cut short.`);

  // Cuts on the beat: each cut moves to the nearest beat by lending or taking a moment of footage at the end of a shot.
  if (ops.beat === false || ops.beat === 'none') { if (r.zoom?.beats) { delete r.zoom.beats; said.push('Zooms off the beat'); } }
  else if (ops.beat) {
    const song = r.sound?.music;
    if (!song) throw new Error('There is no song in this video to cut to. Name one from your Music folder and ask again.');
    const { beats, bpm } = await beatsOf(song.file), on = beats.map((t) => t - (song.at || 0)).filter((t) => t >= 0.2), gap = bpm ? 60 / bpm : 0.5;
    if (on.length < 4) throw new Error(`HQ couldn’t find a steady beat in “${song.name}”.`);
    let hits = 0, all = 0, t = 0, moved = 0;
    const knots = [[0, 0]], len = r.parts.length;
    for (let k = 0; k < len; k++) {
      const p = r.parts[k], q = r.parts[k + 1], L = plen(p), v = p.speed || 1, end = t + L; // before this cut moves
      if (q && !(p.file === q.file && Math.abs(q.start - p.end) < 0.02 && !q.shot)) {
        all++;
        const room = ((await streamInfo(p.file)).duration || 0) - p.end, here = end + moved, still = r.sound?.voice === 0 || p.mute;
        // With no voice a cut goes to the beat nearest its own place, so the length holds. With one, it only gives up silence.
        const fits = (x) => { const d = x - here; return L + d >= 0.4 && (d <= 0 || (!r.flat && room >= d * v)) && (still ? Math.abs(x - end) <= gap * 0.6 : d <= 0.1 && d >= -0.4 && !heard.some((w) => w.s < end + 0.05 && w.e > end + Math.min(d, 0) - 0.08)); };
        const best = on.filter(fits).sort((x, y) => Math.abs(x - (still ? end : here)) - Math.abs(y - (still ? end : here)))[0];
        if (best !== undefined) {
          const d = best - here;
          p.end = r3(p.end + d * v); knots.push([end + Math.min(0, d), end + Math.min(0, d) + moved]); moved += d; knots.push([end + 0.001, end + moved]); hits++;
        }
      }
      t = end;
    }
    const f = through(knots, moved);
    move((p, q) => [[f(p), f(q)]]);
    if (r.caps) r.caps.lines = r.caps.lines.map((l) => ({ ...l, s: f(l.s), e: f(l.e) }));
    heard = heard.map((w) => ({ ...w, s: f(w.s), e: f(w.e) }));
    if (r.zoom && !r.zoom.list) { r.zoom.beats = on.filter((x) => x < lengthOf(r)).map(r2); }
    if (!hits && !r.zoom?.beats) throw new Error(all ? 'None of the cuts could move to a beat without chopping a word.' : 'This video has no cuts to put on the beat. Ask for a few quick cuts first.');
    said.push(`${hits ? `${hits} of ${all} cut${all > 1 ? 's' : ''}${r.zoom?.beats ? ' and the zooms' : ''}` : 'Zooms'} on the beat (${Math.round(bpm)} bpm)`);
  }

  const len = lengthOf(r);
  if (cut || len !== r2(total)) said.unshift(`${len < total ? 'Cut' : 'Now runs'} from ${mmss(total)} to ${mmss(len)}`);
  if (opens(r.parts) > MAX_PARTS || r.parts.length > 400) throw new Error(`That cut jumps around ${opens(r.parts)} pieces of footage; ${MAX_PARTS} is the most. Ask for fewer cuts.`);
  r.parts = r.parts.map((p) => ({ ...p, start: r3(p.start), end: r3(p.end) }));
  if (len > MAX_SECONDS) throw new Error('The new clip would be over 15 minutes');
  if (r.caps) {
    r.caps.lines = r.caps.lines.filter((l) => l.s < len).map(({ w, ...l }) => ({ ...l, s: r2(l.s), e: r2(Math.min(l.e, len)) }));
    if (r.caps.highlight) { const ws = wordsOf(r.caps.lines, heard); r.caps.lines.forEach((l, k) => { l.w = ws.filter((x) => x.k === k).map((x) => r2(clamp(x.s, l.s, l.e))); }); }
    const under = r.caps.safe ? 0 : hidden(r);
    if (under) lines.push(`${under} caption${under > 1 ? 's run' : ' runs'} under Instagram’s like and comment buttons. Say “keep the captions clear of the buttons” to fix it.`);
  }
  r.texts = r.texts.map((t) => ({ ...t, start: r2(t.start), end: t.end === null ? null : r2(Math.min(t.end, len)) }));
  if (r.draw) r.draw = r.draw.map((d) => ({ ...d, start: r2(d.start), end: r2(Math.min(d.end, len)), ...(d.pin != null ? { pin: r2(d.pin) } : {}) })).filter((d) => d.end - d.start >= 0.3);
  (await follow(r)).forEach((go, k) => {
    const d = r.draw[k], on = go ? go.e - go.s : 9, it = `The ${d.type}${d.text ? ` “${d.text}”` : ''}`;
    if (on < 0.3) lines.push(`${it} isn’t shown: what it points at is hardly in the picture then.`);
    else if (on < 1.2 && on < d.end - d.start - 0.3) lines.push(`${it} is up for only ${r2(on).toFixed(1)} seconds, as long as the camera stays on it. Ask for slow-mo there to hold it longer.`);
  });
  if (r.color) r.color = r.color.map((g) => (g.s == null ? g : { ...g, s: r2(g.s), e: r2(g.e) }));
  for (const k of ['color', 'draw']) if (!r[k]?.length) delete r[k];
  return { recipe: r, said, check: lines, mark: mark === null ? null : r3(Math.min(mark, len - 0.05)), changed: JSON.stringify(strip(r)) !== JSON.stringify(strip({ ...b, ...(b.color?.length ? {} : { color: undefined }), ...(b.draw?.length ? {} : { draw: undefined }) })) };
}
const strip = ({ why, from, ...r }) => r;
const mmss = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

// "from" anywhere in the captions, even across two lines, becomes "to" (names the transcript got wrong).
function replaceWords(lines, from, to) {
  const F = split(from).map(token).filter(Boolean), T = split(to);
  if (!F.length || !T.length) return;
  const all = lines.flatMap((l, k) => split(l.t).map((t) => ({ t, k })));
  for (let i = 0; i + F.length <= all.length; i++) {
    if (!F.every((f, j) => token(all[i + j].t) === f)) continue;
    const tail = /[.,;:?!]$/.test(to) ? '' : all[i + F.length - 1].t.match(/[.,;:?!]+$/)?.[0] || '';
    F.forEach((_, j) => { all[i + j].t = j < F.length - 1 ? T[j] || '' : T.slice(j).join(' '); });
    const last = F.map((_, j) => all[i + j]).findLast((w) => w.t);
    last.t += tail;
    i += F.length - 1;
  }
  lines.forEach((l, k) => { l.t = all.filter((w) => w.k === k && w.t).map((w) => w.t).join(' '); });
}

// The footage under one stretch of the finished clip.
function slice(parts, w) {
  const out = [];
  let t = 0;
  for (const p of parts) {
    const len = plen(p), v = p.speed || 1, s = Math.max(w.s, t), e = Math.min(w.e, t + len);
    if (e - s > 0.04) {
      const { join, shot, ...q } = p, whole = s - t < 0.02; // a transition stays with the start of its piece
      out.push({ ...q, ...(whole && join && t > 0.02 ? { join } : {}), ...(whole && shot ? { shot } : {}), start: p.start + (s - t) * v, end: p.start + (e - t) * v });
    }
    t += len;
  }
  return out;
}
function splitAt(parts, times) {
  let t = 0;
  return parts.flatMap((p) => {
    const v = p.speed || 1, a = t, marks = times.filter((x) => x > a + 0.1 && x < a + plen(p) - 0.1).sort((x, y) => x - y);
    t += plen(p);
    const edges = [p.start, ...marks.map((x) => p.start + (x - a) * v), p.end], { join, ...q } = p;
    return edges.slice(0, -1).map((s, k) => (k ? { ...q, start: s, end: edges[k + 1], shot: true } : { ...p, start: s, end: edges[1] }));
  });
}
// How far the noise is turned down in stretches of the timeline: { s, e, noise }, 0 for as filmed.
function noised(parts, list) {
  let t = 0;
  return parts.flatMap((p) => {
    const v = p.speed || 1, a = t, z = (t += plen(p)), marks = [...new Set(list.flatMap((x) => [x.s, x.e]))].filter((x) => x > a + 0.05 && x < z - 0.05).sort((x, y) => x - y), edges = [a, ...marks, z];
    return edges.slice(0, -1).map((s, k) => {
      const x = list.findLast((y) => y.s <= (s + edges[k + 1]) / 2 && (s + edges[k + 1]) / 2 < y.e), { join, shot, noise, ...q } = p, n = x ? x.noise : noise;
      return { ...q, ...(k ? {} : { ...(join ? { join } : {}), ...(shot ? { shot } : {}) }), start: p.start + (s - a) * v, end: k + 2 === edges.length ? p.end : p.start + (edges[k + 1] - a) * v, ...(n ? { noise: n } : {}) };
    });
  });
}
// A time from before to after, straight between the known points and `tail` later past the last one.
const through = (knots, tail = 0) => (t) => {
  const i = knots.findIndex(([a]) => a >= t);
  if (i === 0) return t;
  if (i < 0) return t + tail;
  const [a, x] = knots[i - 1], [b, y] = knots[i];
  return b - a < 1e-6 ? y : x + ((t - a) / (b - a)) * (y - x);
};
// New speeds for stretches of the timeline: { s, e, v, ramp, mute }. A ramp eases into and out of the new speed in small steps.
function respeed(parts, list, total) {
  const spd = (t) => { let x = 0; for (const p of parts) { x += plen(p); if (t < x) return p.speed || 1; } return 1; };
  const steps = list.flatMap(({ s, e, v, ramp, mute }) => {
    if (!ramp) return [{ s, e, v, mute }];
    const R = Math.min(0.6, (e - s) * 0.35), N = 6, ease = (u) => u * u * (3 - 2 * u), out = [{ s, e, v, mute }];
    const side = (from, dir) => { const v0 = spd(from - dir * 0.02); for (let k = 0; k < N; k++) { const a = from + (dir * R * k) / N, b = from + (dir * R * (k + 1)) / N; out.push({ s: Math.min(a, b), e: Math.max(a, b), v: v0 * (v / v0) ** ease((k + 0.5) / N), mute }); } };
    if (s > 0.05) side(s, 1);
    if (e < total - 0.05) side(e, -1);
    return out;
  });
  const marks = [...new Set(steps.flatMap((x) => [r3(x.s), r3(x.e)]))].sort((a, b) => a - b), out = [], knots = [[0, 0]];
  let t = 0, n = 0;
  for (const p of parts) {
    const L = plen(p), q = p.speed || 1, edges = [t, ...marks.filter((x) => x > t + 0.03 && x < t + L - 0.03), t + L];
    for (let k = 0; k + 1 < edges.length; k++) {
      const [a, b] = [edges[k], edges[k + 1]], x = steps.findLast((y) => y.s <= (a + b) / 2 && (a + b) / 2 < y.e), v = x ? Math.round(x.v * 1e4) / 1e4 : q;
      const { join, shot, speed, mute, ...rest } = p, last = out.at(-1), quiet = x?.mute ?? mute;
      const piece = { ...rest, ...(k ? {} : { ...(join ? { join } : {}), ...(shot ? { shot } : {}) }), start: p.start + (a - t) * q, end: p.start + (b - t) * q, ...(v === 1 ? {} : { speed: v }), ...(quiet ? { mute: true } : {}) };
      if (k && (last.speed || 1) === v && !last.mute === !piece.mute) last.end = piece.end; else out.push(piece);
      n += ((b - a) * q) / v; knots.push([b, n]);
    }
    t += L;
  }
  return { parts: out, map: through(knots) };
}
// Where a stretch of the old clip lands in the new one (more than one place when the cut splits it).
function spans(s, e, wins) {
  const out = [];
  let t = 0;
  for (const w of wins) {
    const a = Math.max(s, w.s), z = Math.min(e, w.e);
    if (z - a > 0.05) { const from = t + a - w.s, to = t + z - w.s, last = out[out.length - 1]; if (last && from - last[1] < 0.05) last[1] = to; else out.push([from, to]); }
    t += w.e - w.s;
  }
  return out;
}
const inside = (x, w) => (x.s + x.e) / 2 >= w.s && (x.s + x.e) / 2 < w.e;
function cutWords(words, wins) {
  const out = [];
  let t = 0;
  for (const w of wins) {
    for (const x of words) if (inside(x, w)) out.push({ ...x, s: t + Math.max(x.s, w.s) - w.s, e: t + Math.min(x.e, w.e) - w.s });
    t += w.e - w.s;
  }
  return out;
}
// Lines keep their own times when the cut leaves them whole. A line the cut runs through goes by when its words are
// said (only the words still in), and so do the lines right after it until the two agree again.
function cutLines(lines, words, wins) {
  const out = [];
  let t = 0;
  for (const w of wins) {
    let loose = false;
    lines.forEach((l, k) => {
      const mine = words.filter((x) => x.k === k), kept = mine.filter((x) => inside(x, w));
      if (!kept.length) return;
      const ws = Math.max(w.s, kept[0].s), we = kept[kept.length - 1].e;
      loose = kept.length < mine.length || l.s < w.s - 0.05 || l.e > w.e + 0.05 || (loose && !!kept[0].heard && Math.abs(l.s - ws) > 0.15);
      out.push({ s: t + (loose ? ws : l.s) - w.s, e: t + Math.min(w.e, loose ? we + 0.15 : l.e) - w.s, t: kept.length === mine.length ? l.t : kept.map((x) => x.t).join(' '), loose });
    });
    t += w.e - w.s;
  }
  out.sort((a, b) => a.s - b.s);
  return out.map(({ loose, ...l }, i) => { const next = out[i + 1]?.s ?? Infinity; return { ...l, e: loose && next - l.e < 0.45 ? next : Math.min(l.e, next) }; }).filter((l) => l.e - l.s > 0.1);
}

// ---------- the clip as Claude reads it ----------
export function describeEdit(base) {
  const { recipe: r, off, total } = base;
  const multi = Object.keys(off).length > 1;
  const from = (t) => { const i = Object.keys(off).findLast((k) => off[k].t0 <= t + 0.001); return multi ? `clip ${i} at ${r2(t - off[i].t0)}` : `${r2(t)}`; };
  const s = r.sound || {};
  return [
    r.flat ? `This video can take new text, captions, zooms and sound, but any words already in its picture are burned in: they can’t be changed or taken off${r.why ? ` (${r.why})` : ''}. Open a frame before adding text, so it doesn’t land on top of them.`
      : 'This video is built from its raw footage, so every word on screen, the captions, the zooms and the sound can change.',
    `Length now: ${r2(total)} s.`,
    `On-screen text now: ${r.texts.length ? r.texts.map((t) => `${JSON.stringify(t.text)} (${t.end === null ? 'start 0, end null: the whole video' : `${from(t.start)} to ${from(t.end)}`}, look ${t.look}, y ${t.y}, size ${t.size}, accent ${t.accent})`).join('; ') : 'none that can be changed'}.`,
    r.caps ? `On-screen captions now: look ${r.caps.look}, y ${r.caps.y ?? 1300}, size ${r.caps.size}. Numbered lines, with the second each one starts:\n${r.caps.lines.map((l, i) => `${i + 1}. [${from(l.s)}] ${l.t}`).join('\n')}` : 'On-screen captions now: none that can be changed.',
    `Cuts now (where one shot meets the next): ${(base.cuts || []).length ? base.cuts.map(from).join(', ') : 'none'}.`,
    ...(() => {
      let t = 0;
      const spots = r.parts.map((p, k) => { const x = { p, k, t }; t += plen(p); return x; }), odd = spots.filter((x) => (x.p.speed || 1) !== 1), joins = spots.filter((x) => x.p.join), held = spots.filter((x) => x.p.steady);
      return [
        `Speed now: ${odd.length ? odd.map((x) => `${r2(x.p.speed)}x from ${from(x.t)} to ${from(x.t + plen(x.p))}`).join(', ') : 'normal'}. Transitions now: ${joins.length ? joins.map((x) => `${x.p.join.type} at ${from(x.t)}`).join(', ') : 'none'}. Steadied: ${held.length === r.parts.length ? 'all of it' : held.length ? held.map((x) => `the shot at ${from(x.t)}`).join(', ') : 'nothing'}.`,
        `Wind and background noise: ${(() => { const q = spots.filter((x) => x.p.noise); return !q.length ? 'as filmed' : `${q.length === spots.length ? 'cut in all of it' : `cut from ${q.map((x) => `${from(x.t)} to ${from(x.t + plen(x.p))}`).join(', ')}`} (${[...new Set(q.map((x) => Object.keys(NOISE).find((k) => NOISE[k] === x.p.noise)))].join(', ')})`; })()}.`,
        `Color now: ${r.color?.length ? r.color.map((g) => `${g.s != null ? `${from(g.s)} to ${from(g.e)}: ` : ''}${gradeSaid(g)}`).join('; ') : 'as filmed'}.`,
        r.draw?.length ? `Drawings now, as edit.draw entries (repeat the ones that stay exactly as they are here, "kept" included): ${JSON.stringify(r.draw.map((d) => ({ ...d, ...(d.x != null ? { kept: true } : {}) })))}` : 'Drawings now: none.',
      ];
    })(),
    base.finds ? `What could be cleaned out of the talking (n, what, from-to in seconds):\n${base.finds.length ? base.finds.map((f) => `${f.n}. ${f.kind}${f.maybe ? ' (only if you list it in "also")' : ''} ${from(f.s)}-${from(f.e)}${f.text ? ` "${f.text}"` : f.kind === 'pause' ? ` ${r2(f.e - f.s)} s` : ' nobody talks, but something is heard'}`).join('\n') : 'nothing found'}` : '',
    `Zooms now: ${r.zoom ? (r.zoom.list ? JSON.stringify(r.zoom.list) : `a punch-in to ${r.zoom.to} about every ${r.zoom.every} s`) : 'none'}.`,
    `Sound now: voice at ${Math.round((s.voice ?? 1) * 100)}%, whooshes ${s.whoosh ? 'on' : 'off'}, pops ${s.pop ? 'on' : 'off'}, music ${s.music ? `${s.music.name} at level ${s.music.level}, from second ${s.music.at}` : 'none'}.`,
  ].filter(Boolean).join('\n');
}

// ---------- the songs ----------
// Every song in the Music app's folder (and hq.config.json's music folder), one numbered line each in
// data/music-index.txt, which Claude searches. Names come from the folders (Artist/Album/01 Title.mp3), read once a day.
export const MUSIC_INDEX = path.join(DATA_DIR, 'music-index.txt');
let songs = null, songsAt = 0;
function allSongs() {
  if (songs && Date.now() - songsAt < 24 * 3600e3) return songs;
  const list = [];
  const walk = (dir, up) => {
    let d = [];
    try { d = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of d) {
      if (e.name.startsWith('.')) continue;
      if (e.isDirectory()) { if (e.name !== 'Audio Hijack' && !/\.(musiclibrary|app|band|logicx)$/i.test(e.name)) walk(path.join(dir, e.name), [...up, e.name]); continue; }
      if (!/\.(mp3|m4a|wav|aac|aif|aiff|flac)$/i.test(e.name)) continue;
      const title = path.parse(e.name).name.replace(/^(\d-)?\d\d[\s.-]+/, '').replace(/_/g, ' ').trim();
      const artist = up[up.length - 2] || '';
      const known = artist && !/^(unknown artist|compilations|music.*|media\.localized)$/i.test(artist);
      list.push({ file: path.join(dir, e.name), title, name: known ? `${artist} – ${title}` : title, album: up[up.length - 1] || '' });
    }
  };
  for (const root of new Set([path.join(os.homedir(), 'Music'), musicDir()].filter(Boolean))) walk(root, []);
  songs = list.sort((a, b) => a.name.localeCompare(b.name) || a.file.localeCompare(b.file));
  songsAt = Date.now();
  fs.writeFileSync(MUSIC_INDEX, songs.map((x, i) => `${i + 1}. ${x.name} (${x.album})`).join('\n'));
  return songs;
}
export const songCount = () => allSongs().length;
const songAt = (id) => {
  const L = allSongs(), q = String(id).toLowerCase();
  if (/^\d+$/.test(q)) return L[+q - 1] || null;
  return L.find((x) => x.name.toLowerCase() === q) || L.find((x) => x.title.toLowerCase() === q) || null;
};

// ---------- the .ass file: every word on screen ----------
// Poppins Bold's letter widths (space to ~), in thousandths of an em, to know what fits before drawing. libass sets a
// font's size by its full line height, 1.762 em for Poppins, so a line of size 124 is 124 px tall.
const ADV = [212, 392, 411, 904, 658, 870, 798, 221, 477, 477, 534, 628, 287, 580, 282, 453, 652, 376, 571, 605, 677, 650, 637, 535, 648, 615, 284, 347, 551, 696, 541, 538, 1080, 737, 659, 762, 727, 541, 547, 762, 731, 295, 578, 697, 477, 918, 752, 786, 624, 788, 652, 615, 591, 705, 730, 1052, 715, 671, 596, 510, 802, 510, 709, 780, 291, 679, 679, 605, 679, 616, 360, 679, 674, 295, 294, 618, 295, 1059, 674, 637, 679, 679, 428, 558, 406, 674, 626, 866, 588, 632, 496, 499, 291, 499, 636];
const wide = (t, size) => ([...t].reduce((a, ch) => a + (ADV[ch.charCodeAt(0) - 32] ?? 700), 0) * size) / 1762;
// The size at which a text takes at most `max` lines and no word is wider than the frame.
export function fit(text, size, room, max = 4) {
  const lines = text.replace(/\*/g, '').split('\n');
  for (let s = size; ; s -= 4) {
    let n = 0, big = false;
    for (const l of lines) {
      let x = 0; n++;
      for (const w of l.split(/\s+/).filter(Boolean)) {
        const ww = wide(w, s);
        if (ww > room) big = true;
        if (x && x + wide(' ', s) + ww > room) { n++; x = ww; } else x += (x ? wide(' ', s) : 0) + ww;
      }
    }
    if ((n <= max && !big) || s <= 48) return { size: s, lines: n };
  }
}
const assTime = (t) => { const c = Math.round(Math.max(0, t) * 100); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`; };
const paint = (t, accent, base) => t.replace(/[{}\\]/g, '').replace(/\r/g, '').replace(/\*([^*]+)\*/g, `{\\c&H${COLOR[accent] || COLOR.orange}&}$1{\\c&H${COLOR[base]}&}`).replace(/\*/g, '').replace(/\n/g, '\\N');
const POP = '\\fscx88\\fscy88\\t(0,90,\\fscx100\\fscy100)';

export function assOf(r, where) {
  const { w, h } = r.size, total = lengthOf(r);
  const k = Math.min(w, h) / 1080, v = h / 1920; // sizes follow the short side, places follow the height
  const px = (n) => Math.round(n * k);
  const styles = [], ev = [];
  r.texts.forEach((t, i) => {
    const low = t.safe && t.y + t.size * 2 > BUTTONS.top, f = fit(t.text, px(t.size), low ? px(740) : w - px(180)), box = t.look === 'box', m = px(low ? 170 : 90);
    const y = Math.max(0, Math.min(Math.round(t.y * v), Math.round(1480 * v) - f.lines * f.size)); // never under Instagram's buttons
    styles.push(`Style: T${i},Poppins,${f.size},${box ? '&H00000000,&H00000000,&H00FFFFFF,&H00FFFFFF' : '&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000'},-1,0,0,0,100,100,0,0,${box ? `3,${px(30)},0` : `1,${px(8)},${px(6)}`},8,${m},${m},${y},1`);
    ev.push(`Dialogue: 1,${assTime(t.start)},${assTime(t.end ?? total)},T${i},,0,0,0,,${t.pop ? `{${POP}}` : ''}${paint(t.text, t.accent, box ? 'black' : 'white')}`);
  });
  if (r.caps) {
    const c = r.caps, pop = c.look === 'pop', side = px(c.safe && (c.y ?? 1300) + c.size / 2 > BUTTONS.top ? 170 : pop ? 60 : 100);
    styles.push(`Style: Cap,Poppins,${px(c.size)},&H00FFFFFF,&H00FFFFFF,&H00000000,${pop ? '&H96000000' : '&H64000000'},-1,0,0,0,100,100,0,0,1,${px(pop ? 7 : 9)},${px(pop ? 5 : 3)},${c.y == null ? 2 : 5},${side},${side},${c.y == null ? Math.round(560 * v) : 0},1`);
    const place = (first) => (c.y == null ? (pop && first ? `{${POP}}` : '') : `{\\pos(${Math.round(w / 2)},${Math.round(c.y * v)})${pop && first ? POP : ''}}`);
    for (const l of c.lines) {
      const ws = split(l.t.replace(/\*/g, '')), lit = c.highlight && l.w?.length === ws.length && ws.length > 1;
      if (!lit) { ev.push(`Dialogue: 0,${assTime(l.s)},${assTime(l.e)},Cap,,0,0,0,,${place(true)}${paint(l.t, c.accent, 'white')}`); continue; }
      ws.forEach((_, i) => { const a = i ? l.w[i] : l.s, z = i + 1 < ws.length ? l.w[i + 1] : l.e; if (z - a > 0.01) ev.push(`Dialogue: 0,${assTime(a)},${assTime(z)},Cap,,0,0,0,,${place(!i)}${paint(ws.map((x, q) => (q === i ? `*${x}*` : x)).join(' '), c.accent, 'white')}`); });
    }
  }
  const D = drawn(r, total, { wide, time: assTime, pop: POP, color: (a, d) => COLOR[a] || COLOR[d], clean: (t) => paint(t, 'white', 'white') }, where);
  const file = (st, lines) => (lines.length ? `[Script Info]\nScriptType: v4.00+\nPlayResX: ${w}\nPlayResY: ${h}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n${st.join('\n')}\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${lines.join('\n')}\n` : null);
  return { words: file([...styles, ...D.styles], [...ev, ...D.over]), marks: file(D.styles, D.under) }; // marks go under the zoom
}
// Where Instagram's own buttons sit on a 1080 by 1920 reel: right of `left` from `top` down (charles-skills' map, MIT).
const BUTTONS = { left: 910, top: 840 };
const hidden = (r) => { const c = r.caps, y = c.y ?? 1300; return y + c.size / 2 < BUTTONS.top ? 0 : c.lines.filter((l) => l.t.replace(/\*/g, '').split('\n').some((x) => { const n = wide(x, c.size), room = c.look === 'pop' ? 960 : 880; return n <= room && 540 + n / 2 > BUTTONS.left + 10; })).length; };

// ---------- the zooms ----------
// A steady punch-in goes in and out in turn, each jump landing on the nearest new caption or cut so it never feels random.
function zoomsOf(r) {
  if (!r.zoom) return [];
  if (r.zoom.list) return r.zoom.list;
  const total = lengthOf(r), { every, to } = r.zoom;
  const marks = [...(r.caps?.lines || []).map((l) => l.s), ...r.texts.map((t) => t.start)];
  r.parts.reduce((t, p, k) => { const q = r.parts[k - 1]; if (!(q && q.file === p.file && Math.abs(p.start - q.end) < 0.002 && !p.shot)) marks.push(t); return t + plen(p); }, 0);
  const edges = [];
  if (r.zoom.beats) { for (const t of r.zoom.beats) if (t < total - 0.3 && t - (edges.at(-1) ?? 0) >= every * 0.8) edges.push(t); }
  else for (let t = every; t < total - 0.3; t += every) {
    const near = marks.filter((x) => Math.abs(x - t) <= Math.min(0.6, every * 0.35)).sort((a, b) => Math.abs(a - t) - Math.abs(b - t))[0];
    edges.push(r2(near ?? t));
  }
  const out = [];
  for (let i = 0; i < edges.length; i += 2) if ((edges[i + 1] ?? total) - edges[i] > 0.2) out.push({ s: edges[i], e: edges[i + 1] ?? total, to, x: 0.5, y: 0.5 });
  return out;
}

// ---------- making the clip ----------
const STUCK = 5 * 60e3; // no new picture for this long: it won't finish
// What went wrong, in words that help; ffmpeg's last line ("Conversion failed!") never does.
export const plainError = (err) => {
  if (/No space left/i.test(err)) return 'This computer’s disk is full, so the clip couldn’t be saved. Free some space and try again.';
  if (/moov atom not found|Invalid data found/i.test(err)) return 'One of the clips can’t be read. It may be damaged or only partly downloaded.';
  if (/Permission denied|Operation not permitted/i.test(err)) return 'HQ isn’t allowed to read or save one of the files.';
  const lines = err.trim().split('\n').filter((l) => /error|invalid|fail/i.test(l) && !/^Conversion failed/i.test(l));
  return (lines.at(-1) || '').replace(/^\[[^\]]*\]\s*/, '').slice(0, 200);
};
// Renders the recipe to `out`. onPct(0-99) as it goes. Throws a plain sentence.
export async function render(r, out, { onPct = () => {}, onStep = () => {} } = {}) {
  const { w, h } = r.size, total = frames(r.parts) / 30;
  const gone = missing(r);
  if (gone) throw new Error(`The footage “${path.basename(gone)}” isn’t on this computer`);
  if ((r.texts.length || r.caps || r.draw?.length) && !fs.existsSync(FONT_FILE)) throw new Error('The Poppins font is missing from HQ (app/hq/assets/fonts/Poppins-Bold.ttf)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-reel-'));
  try { await make(); } catch (e) {
    if (fs.existsSync(out)) fs.rmSync(out); // a half-written file of our own
    throw e;
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  async function make() {
    const args = ['-hide_banner', '-nostdin', '-y'], f = [], g = { args, f, next: 0, tmp };
    const { joins } = await picture(g, r, { onStep });
    await sound(g, r, { onStep });
    onStep(null);
    let next = g.next;

    // Picture: color, then circles and arrows (they move with what they point at), zooms, and the words on top.
    const Z = zoomsOf(r), pic = [], ass = assOf(r, await follow(r));
    if (r.color?.length) {
      // 16 bits a channel on the way through: at 8 the trip to RGB and back alone shifts the picture.
      r.color.forEach((c, i) => writeCube(path.join(tmp, `color${i}.cube`), c));
      pic.push('scale=in_color_matrix=bt709', 'format=gbrp16le', ...r.color.map((c, i) => `lut3d=color${i}.cube:interp=tetrahedral${c.s != null ? `:enable='gte(t,${c.s})*lt(t,${c.e})'` : ''}`), 'scale=out_color_matrix=bt709:out_range=tv', 'format=yuv420p');
    }
    if (ass.words || ass.marks) (WIN ? copyTree : fs.symlinkSync)(FONT_DIR, path.join(tmp, 'fonts')); // a PC lets only an admin make links
    const write = (name, text) => { if (text) { fs.writeFileSync(path.join(tmp, `${name}.ass`), text); pic.push(`ass=${name}.ass:fontsdir=fonts`); } };
    write('marks', ass.marks);
    if (Z.length) {
      // A slow zoom moves by less than a pixel a frame, and zoompan's whole-pixel steps make that shake: perspective places
      // it exactly. Punch-ins jump, so they use zoompan.
      const slow = Z.some((z) => z.slow), T = slow ? '(in/30)' : 'it';
      const on = (z) => `gte(${T},${z.s.toFixed(3)})*lt(${T},${z.e.toFixed(3)})`;
      const zoom = `1${Z.map((z) => `+${on(z)}*${(z.to - 1).toFixed(3)}${z.slow ? `*(${T}-${z.s.toFixed(3)})/${(z.e - z.s).toFixed(3)}` : ''}`).join('')}`;
      const aim = (ax) => `0.5${Z.filter((z) => z[ax] !== 0.5).map((z) => `+${on(z)}*(${(z[ax] - 0.5).toFixed(3)})`).join('')}`;
      if (slow) {
        const left = `(W-W/(${zoom}))*(${aim('x')})`, top = `(H-H/(${zoom}))*(${aim('y')})`, right = `${left}+W/(${zoom})`, bottom = `${top}+H/(${zoom})`;
        pic.push(`perspective=x0='${left}':y0='${top}':x1='${right}':y1='${top}':x2='${left}':y2='${bottom}':x3='${right}':y3='${bottom}':interpolation=cubic:sense=source:eval=frame`);
      } else pic.push(`zoompan=z='${zoom}':x='(iw-iw/zoom)*(${aim('x')})':y='(ih-ih/zoom)*(${aim('y')})':d=1:s=${w}x${h}:fps=30`);
    }
    write('words', ass.words);
    f.push(`[cv]${pic.length ? pic.join(',') : 'null'}[vo]`);

    // Sound: the voice at -14 LUFS, then the effects and the song under it.
    const S = r.sound || { voice: 1 }, mute = S.voice === 0, song = S.music || null;
    const whoosh = S.whoosh ? [...Z.filter((z) => !z.slow).map((z) => z.s), ...joins.filter((j) => j.type === 'whip' || j.type === 'zoom').map((j) => j.t + 0.05)].sort((a, b) => a - b).filter((t, i, L) => !i || t - L[i - 1] > 0.25).map((t) => Math.max(0, t - 0.2)) : [];
    const pops = S.pop ? r.texts.map((t) => t.start) : [];
    // Leveling needs 3 seconds to listen to: a shorter clip gets silence behind it first. (Under 3 s of pure silence it even gave back nonsense, and the clip failed.)
    const voice = mute ? 'volume=0' : `${total < 4 ? 'apad=whole_dur=4,' : ''}loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000${total < 4 ? `,atrim=end=${total},asetpts=PTS-STARTPTS` : ''}${S.voice && S.voice !== 1 ? `,volume=${S.voice}` : ''}`;
    if (!song && !whoosh.length && !pops.length) f.push(`[ca]${voice}[ao]`);
    else {
      const duck = song && !mute, mix = ['[voice]'];
      f.push(`[ca]${voice}${duck ? ',asplit=2[voice][key]' : '[voice]'}`);
      const place = (src, times, tag) => {
        f.push(`${src},asplit=${times.length}${times.map((_, i) => `[${tag}${i}]`).join('')}`);
        times.forEach((t, i) => { const ms = Math.round(t * 1000); f.push(`[${tag}${i}]adelay=${ms}|${ms}[${tag}d${i}]`); mix.push(`[${tag}d${i}]`); });
      };
      if (pops.length) { args.push('-f', 'lavfi', '-t', '0.08', '-i', 'aevalsrc=0.6*sin(2*PI*(1400-6000*t)*t)*exp(-60*t):s=48000:c=stereo'); place(`[${next++}:a]volume=0.35`, pops, 'p'); }
      if (whoosh.length) { args.push('-f', 'lavfi', '-t', '0.30', '-i', 'anoisesrc=color=pink:amplitude=0.5:sample_rate=48000,aformat=channel_layouts=stereo'); place(`[${next++}:a]highpass=f=600,lowpass=f=5000,afade=t=in:d=0.18,afade=t=out:st=0.18:d=0.12,volume=0.175`, whoosh, 'w'); }
      if (song) {
        if (!fs.existsSync(song.file)) throw new Error(`The song “${song.name}” isn’t on this computer any more`);
        args.push('-stream_loop', '-1', '-ss', String(song.at || 0), '-i', song.file);
        f.push(`[${next++}:a:0]atrim=0:${total},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,volume=${song.level},afade=t=in:d=0.3,afade=t=out:st=${r2(Math.max(0, total - 1.2))}:d=1.2${duck ? '[m0];[m0][key]sidechaincompress=threshold=0.05:ratio=3:attack=20:release=400[m]' : '[m]'}`);
        mix.push('[m]');
      }
      f.push(`${mix.join('')}amix=inputs=${mix.length}:normalize=0:duration=first,alimiter=limit=0.84:level=false[ao]`);
    }

    args.push(...graph(f.join(';'), tmp), '-map', '[vo]', '-map', '[ao]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-maxrate', '8M', '-bufsize', '16M',
      '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', out);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    goOn();
    await new Promise((ok, no) => {
      const p = track(spawn(FFMPEG, args, { cwd: tmp, stdio: ['ignore', 'pipe', 'pipe'] }));
      let err = '', last = 0, lastAt = 0, at = 0, seen = Date.now(), stuck = false;
      const watch = setInterval(() => { if (Date.now() - seen > STUCK) { stuck = true; p.kill('SIGKILL'); } }, 5e3);
      p.stdout.on('data', (d) => {
        const us = [...String(d).matchAll(/out_time_us=(\d+)/g)].pop()?.[1];
        const pct = us ? Math.min(99, Math.floor((+us / 1e6 / total) * 100)) : 0;
        if (us && +us !== at) { at = +us; seen = Date.now(); }
        if (pct > last && Date.now() - lastAt > 1500) { last = pct; lastAt = Date.now(); onPct(pct); }
      });
      p.stderr.on('data', (d) => (err = (err + d).slice(-4000)));
      p.on('error', (e) => { clearInterval(watch); no(e); });
      p.on('close', (code) => { clearInterval(watch); if (code === 0 && fs.existsSync(out)) ok(); else no(new Error(stuck ? 'Making the clip got stuck, so HQ stopped it. Try again.' : plainError(err) || `The video tool stopped (code ${code}). Try again.`)); });
    });
  }
}
