// Every Trending post shows its cover. HQ keeps a small copy (540 wide, about 50 KB) of each in data/swipe/thumbs:
//  - the nightly refresh saves the covers of new posts (scripts/swipe/treg_pull.py; the links come with the posts)
//  - for any other, /swipe-ig/<code>.jpg asks https://www.instagram.com/p/<code>/media/?size=l (public cover, no login)
//    once, passes the picture on and keeps the copy. A page can't ask Instagram itself: it refuses most of those.
// Six fetches run at a time; a cover Instagram won't send is a 404 and the tile shows the post's kind icon instead.
// The copies are held under 250 MB: past that, the ones not looked at for longest go.
import fs from 'node:fs';
import path from './platform.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from './env.js';
import { FFMPEG } from './media.js';

const run = promisify(execFile);
const DIR = path.join(DATA_DIR, 'swipe', 'thumbs');
fs.mkdirSync(DIR, { recursive: true });
const fileOf = (code) => path.join(DIR, `${code}.jpg`);
async function store(code, buf) {
  const raw = `${fileOf(code)}.${process.pid}.raw`, tmp = `${fileOf(code)}.${process.pid}.jpg`;
  try {
    await fs.promises.writeFile(raw, buf);
    await run(FFMPEG, ['-y', '-v', 'error', '-i', raw, '-frames:v', '1', '-vf', "scale='min(540,iw)':-2", '-q:v', '4', tmp], { timeout: 20e3 });
    await fs.promises.rename(tmp, fileOf(code)); // whole or not at all
  } catch { /* shown this time anyway; the next look asks again */ } finally { for (const f of [raw, tmp]) fs.promises.rm(f, { force: true }).catch(() => {}); }
}
export async function trimCovers(most = 250e6) {
  const all = (await Promise.all((await fs.promises.readdir(DIR)).map(async (n) => { const s = await fs.promises.stat(path.join(DIR, n)).catch(() => null); return s?.isFile() ? { n, size: s.size, at: Math.max(s.atimeMs, s.mtimeMs) } : null; }))).filter(Boolean).sort((a, b) => a.at - b.at);
  let sum = all.reduce((k, x) => k + x.size, 0), gone = 0;
  for (const x of all) { if (sum <= most) break; await fs.promises.rm(path.join(DIR, x.n), { force: true }); sum -= x.size; gone++; }
  return gone;
}

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const okCode = (c) => /^[A-Za-z0-9_-]{5,80}$/.test(String(c || ''));
export const coverUrl = (code) => (okCode(code) ? `/swipe-ig/${encodeURIComponent(code)}.jpg` : null);

const AT_ONCE = 6;
let active = 0;
const waiting = [];
const slot = () => new Promise((r) => { if (active < AT_ONCE) { active++; r(); } else waiting.push(r); });
const free = () => { const n = waiting.shift(); if (n) n(); else active--; };
let pausedUntil = 0; // Instagram said slow down

// Covers just fetched also stay in memory for a day, for when the Mac and the iPhone look at the same time.
const DAY = 864e5, MOST = 64 * 1024 * 1024;
const kept = new Map(); // code -> { buf, type, at }, oldest first
const going = new Map(); // code -> the fetch under way
let bytes = 0, misses = 0;
const drop = (code) => { const k = kept.get(code); if (k) { bytes -= k.buf.length; kept.delete(code); } };
const keep = (code, c) => { drop(code); kept.set(code, c); bytes += c.buf.length; while (bytes > MOST) drop(kept.keys().next().value); };

async function getCover(code) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 15e3);
  try {
    const r = await fetch(`https://www.instagram.com/p/${code}/media/?size=l`, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: ctl.signal });
    const type = String(r.headers.get('content-type') || '');
    if (r.ok && type.startsWith('image/')) { misses = 0; const c = { buf: Buffer.from(await r.arrayBuffer()), type, at: Date.now() }; keep(code, c); store(code, c.buf); return c; }
    r.body?.cancel().catch(() => {});
    // 429, or refusal after refusal: Instagram wants a break.
    misses += 1;
    if (r.status === 429) pausedUntil = Date.now() + 10 * 60e3; else if (misses >= 12) { pausedUntil = Date.now() + 2 * 60e3; misses = 0; }
    return null;
  } catch { return null; } finally { clearTimeout(t); }
}

export async function streamCover(code, res) {
  const say = (c) => {
    if (res.destroyed || res.headersSent) return;
    // A miss is asked for again soon: it's more often Instagram being busy than a post that's gone.
    if (!c) { res.writeHead(404, { 'Cache-Control': 'max-age=60' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': c.type, 'Content-Length': c.buf.length, 'Cache-Control': 'max-age=86400' });
    res.end(c.buf);
  };
  if (!okCode(code)) return say(null);
  const file = fileOf(code), st = await fs.promises.stat(file).catch(() => null);
  if (st?.size) {
    if (res.destroyed) return;
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': st.size, 'Cache-Control': 'max-age=2592000' });
    return fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }
  const have = kept.get(code);
  if (have && Date.now() - have.at < DAY) return say(have);
  if (going.has(code)) return say(await going.get(code));
  if (Date.now() < pausedUntil) return say(have || null);
  await slot();
  try {
    if (res.destroyed) return; // scrolled away before its turn
    if (Date.now() < pausedUntil) return say(have || null);
    if (!going.has(code)) going.set(code, getCover(code).finally(() => going.delete(code)));
    say(await going.get(code) || have || null);
  } finally { free(); }
}
