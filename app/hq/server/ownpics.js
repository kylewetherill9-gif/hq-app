// Small copies of the pictures on the owner's own posts, for Insights, the Planner and the Inbox. Instagram and Facebook
// only hand out full-size pictures on links that expire; HQ fetches each one once, keeps it at phone size in data/thumbs,
// and shows that. If a picture can't be fetched, the screen is sent on to the original link.
import fs from 'node:fs';
import path from './platform.js';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { db, getSetting } from './db.js';
import { FFMPEG, THUMB_DIR } from './media.js';

const run = promisify(execFile);
const HOSTS = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/;
const from = new Map(); // own-….jpg -> the link it comes from
// The part of the link that stays the same between syncs names the file, so a new cover is a new picture.
export function own(link) {
  if (typeof link !== 'string' || !link.startsWith('https:')) return link ?? null;
  let u; try { u = new URL(link); } catch { return link; }
  if (!HOSTS.test(u.hostname)) return link; // YouTube's are small already, and don't expire
  const name = `own-${crypto.createHash('sha1').update(u.pathname).digest('hex').slice(0, 16)}.jpg`;
  from.set(name, link);
  return `/pics/${name}`;
}
// The house account's profile, with its photo as a small copy: every screen shows it.
export const myProfile = () => { const p = getSetting('profile'); return p ? { ...p, profile_picture_url: own(p.profile_picture_url) } : null; };
const picOf = (m) => (m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url || m.thumbnail_url);
const every = (sql) => { try { return db.prepare(sql).all(); } catch { return []; } }; // an account that was never connected has no table
function all() {
  myProfile();
  for (const t of ['ig_media', 'igs_media']) for (const m of every(`SELECT media_type, media_url, thumbnail_url FROM ${t} ORDER BY timestamp DESC`)) own(picOf(m));
  for (const m of every('SELECT picture FROM fb_posts')) own(m.picture);
  return [...from.keys()];
}
// The link behind one of our addresses (for a copy of the post, which starts from the original).
export function sourceOf(p) {
  const name = path.basename(String(p || ''));
  if (!from.has(name)) all();
  return from.get(name) || null;
}

const going = new Map(), failed = new Map(); // one fetch per picture, however many screens ask
let busy = 0; const line = [];
const turn = () => new Promise((ok) => { if (busy < 4) { busy++; ok(); } else line.push(ok); });
const next = () => { const f = line.shift(); if (f) f(); else busy--; };
async function make(name) {
  const out = path.join(THUMB_DIR, name), link = sourceOf(name);
  if (!link || Date.now() - (failed.get(name) || 0) < 10 * 60e3) return null;
  await turn();
  const raw = `${out}.${process.pid}.raw`, tmp = `${out}.${process.pid}.jpg`;
  try {
    const r = await fetch(link, { signal: AbortSignal.timeout(20e3) });
    if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) throw new Error(`HTTP ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length > 20e6) throw new Error('too big');
    await fs.promises.writeFile(raw, b);
    await run(FFMPEG, ['-y', '-v', 'error', '-i', raw, '-frames:v', '1', '-vf', "scale='min(540,iw)':-2", '-q:v', '4', tmp], { timeout: 20e3 });
    await fs.promises.rename(tmp, out); // whole or not at all
    failed.delete(name);
    return out;
  } catch { failed.set(name, Date.now()); return null; } finally {
    next();
    for (const f of [raw, tmp]) fs.promises.rm(f, { force: true }).catch(() => {});
  }
}
export async function ownPic(p) {
  const name = path.basename(p);
  if (!/^own-[0-9a-f]{16}\.jpg$/.test(name)) return { file: null };
  const file = path.join(THUMB_DIR, name);
  if (fs.existsSync(file)) return { file };
  if (!going.has(name)) going.set(name, make(name).finally(() => going.delete(name)));
  return { file: await going.get(name), link: from.get(name) || null };
}
// After a sync: whatever is new is fetched quietly, one by one, so a page never waits for it.
let warming = false;
export async function warmPics() {
  if (warming) return; warming = true;
  try { for (const name of all()) if (!fs.existsSync(path.join(THUMB_DIR, name))) await ownPic(name); } finally { warming = false; }
}
