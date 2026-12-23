// Trending's saved keywords and its search of Instagram itself (src/components/TrendFind.jsx):
//   - keywords: words the owner searches again and again, kept per file (For my clients / For me) in hq.db;
//   - searchPosts: Instagram reels about a keyword, through treg's free search (200 a day);
//   - lookup: any business or creator account's profile and newest posts, through the owner's own connected Instagram
//     (Meta's business discovery: read only, by exact handle), each post measured against that account's own usual;
//   - findAccounts: accounts by name, through treg's free search, for when the handle isn't known;
//   - watch / unwatch: a row in swipe/watchlist.md, then a first pull of that account into the library.
// Answers are kept a while in ~/Library/Caches, so going back to one is instant and spends nothing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { REPO } from './env.js';
import { getSetting, setSetting, changed } from './db.js';
import * as IG from './instagram.js';
import { fileKey, open as openSwipe, swipeBoard } from './swipe.js';
import { refreshState } from './swipestatus.js';
import { coverUrl } from './swipeposter.js';
import { VIDEO_DIR } from './swipevideo.js';
import { tregFree } from './treg.js';

const CACHE = path.join(path.dirname(VIDEO_DIR), 'trend-find');
const WATCHLIST = path.join(REPO, 'swipe', 'watchlist.md');
const HOUR = 3600e3;
const s = (v, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : v == null ? '' : String(v).slice(0, max));
const num = (v) => (v == null || v === '' || Number.isNaN(+v) ? null : +v);
const list = (v) => (Array.isArray(v) ? v : []);
// "@name", "name" or a pasted profile link.
const handleOf = (v) => { const h = s(v, 200).replace(/^https?:\/\/(www\.|m\.)?instagram\.com\//i, '').replace(/^@/, '').split(/[/?#]/)[0].trim().toLowerCase(); return /^[a-z0-9._]{1,30}$/.test(h) ? h : null; };

// ---------- answers kept a while ----------
const cacheFile = (kind, q) => path.join(CACHE, `${kind}-${crypto.createHash('sha1').update(q).digest('hex').slice(0, 20)}.json`);
const going = new Map(); // the same question asked twice at once is one call
async function kept(kind, q, maxAge, fresh, ask) {
  const file = cacheFile(kind, q);
  let old = null;
  try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  if (old && !fresh && Date.now() - old.at < maxAge) return old;
  const id = `${kind} ${q}`;
  if (!going.has(id)) going.set(id, ask().then((r) => {
    const out = { ...r, at: Date.now() };
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(out));
    return out;
  }).finally(() => going.delete(id)));
  try { return await going.get(id); } catch (e) { if (old && !e.gone) return { ...old, old: e.message }; throw e; } // an older answer beats none
}

// ---------- saved keywords ----------
const allKeywords = () => { const v = getSetting('trending_keywords') || {}; return { clients: list(v.clients), house: list(v.house) }; };
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const clean = (q) => s(q, 60).replace(/\s+/g, ' ');
export const keywords = (file) => allKeywords()[fileKey(file)].map((q) => ({ q, n: swipeBoard({ file, q, days: 0, limit: 1 })?.total ?? 0 }));
export function saveKeyword({ file, q }) {
  const word = clean(q), all = allKeywords(), k = fileKey(file);
  if (word.replace(/^@/, '').length < 2) return { error: 'Type a word to save' };
  if (all[k].length >= 30) return { error: '30 keywords is the most. Remove one first' };
  if (!all[k].some((x) => same(x, word))) all[k].push(word);
  setSetting('trending_keywords', all);
  changed('swipe');
  return keywords(k);
}
export function dropKeyword({ file, q }) {
  const all = allKeywords(), k = fileKey(file);
  all[k] = all[k].filter((x) => !same(x, clean(q)));
  setSetting('trending_keywords', all);
  changed('swipe');
  return keywords(k);
}

// ---------- posts about a keyword ----------
// known = already in the library, so it opens with its breakdown.
function withLibrary(r) {
  const d = openSwipe(), codes = r.posts.map((p) => p.code);
  let have = new Set();
  if (d) try { if (codes.length) have = new Set(d.prepare(`SELECT code FROM posts WHERE code IN (${codes.map(() => '?').join(',')})`).all(...codes).map((x) => x.code)); } catch {} finally { d.close(); }
  return { ...r, posts: r.posts.map((p) => ({ ...p, known: have.has(p.code) })) };
}
export async function searchPosts(q, { fresh = false } = {}) {
  const word = clean(q).replace(/^#/, '');
  if (word.length < 2) return { error: 'Type a word to search' };
  try {
    return withLibrary(await kept('posts', word.toLowerCase(), 24 * HOUR, fresh, async () => {
      const r = await tregFree('treg.instagram.search.reels', { q: word });
      const posts = list(r.output?.reels).filter((x) => /^[A-Za-z0-9_-]{5,80}$/.test(x.shortcode || '')).map((x) => ({
        code: x.shortcode, url: `https://www.instagram.com/p/${x.shortcode}/`, username: s(x.username, 40), format: 'reel', posted: x.createdUtc ? new Date(x.createdUtc * 1000).toISOString() : null,
        views: num(x.views), likes: num(x.likes), comments: num(x.comments), shares: num(x.reshares), saves: num(x.saves), duration: num(x.durationSeconds), caption: s(x.caption, 2200), thumb: coverUrl(x.shortcode),
      }));
      return { q: word, posts: posts.sort((a, b) => (b.views || 0) - (a.views || 0)) };
    }));
  } catch (e) { return { error: `Couldn’t search Instagram: ${e.message}` }; }
}

// ---------- accounts ----------
const avatars = new Map(); // handle -> Instagram's own link to the profile picture (it only works through HQ, like the covers)
const face = (h, url) => { if (!url) return null; avatars.set(h, url); return `/trend-avatar/${encodeURIComponent(h)}.jpg`; };
const blankComments = (t) => t.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' ')); // same line numbers, examples gone
const rowHandle = (l) => l.match(/^\s*\|\s*@([A-Za-z0-9_.]+)/)?.[1].toLowerCase();
const onList = () => { try { return new Set(blankComments(fs.readFileSync(WATCHLIST, 'utf8')).split('\n').map(rowHandle).filter(Boolean)); } catch { return new Set(); } };

export async function findAccounts(q, { fresh = false } = {}) {
  const word = clean(q).replace(/^@/, '');
  if (word.length < 2) return { error: 'Type a name to search' };
  try {
    const r = await kept('accounts', word.toLowerCase(), 24 * HOUR, fresh, async () => {
      const a = await tregFree('treg.instagram.search.users', { q: word });
      return { q: word, accounts: list(a.output?.users).filter((u) => handleOf(u.username)).slice(0, 24).map((u) => ({
        username: u.username.toLowerCase(), name: s(u.full_name, 80), followers: num(u.follower_count), posts: num(u.media_count), about: s(u.category_name, 60) || s(u.biography, 120).split('\n')[0], locked: !!u.is_private,
      })) };
    });
    const watched = onList();
    return { ...r, accounts: r.accounts.map((a) => ({ ...a, avatar: face(a.username, avatars.get(a.username)), watched: watched.has(a.username) })) };
  } catch (e) { return { error: `Couldn’t search Instagram: ${e.message}` }; }
}

const median = (xs) => { const v = xs.filter((x) => x != null).sort((a, b) => a - b), m = v.length >> 1; return v.length ? (v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2) : null; };
const r1 = (x) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10);
// Each post against the account's own middle post: views for reels, likes for photos and carousels.
function measured(posts) {
  const reels = posts.filter((p) => p.format === 'reel'), rest = posts.filter((p) => p.format !== 'reel');
  const usual = { views: reels.length >= 4 ? median(reels.map((p) => p.views)) : null, likes: median((rest.length >= 4 ? rest : posts).map((p) => p.likes)), comments: median(posts.map((p) => p.comments)) };
  return { usual, posts: posts.map((p) => {
    const metric = p.format === 'reel' && usual.views && p.views != null ? 'views' : 'likes', base = usual[metric];
    const score = base && p[metric] != null ? p[metric] / base : null, cOk = (p.comments || 0) >= 25 && (usual.comments || 0) >= 5, cscore = cOk ? p.comments / usual.comments : null;
    return { ...p, metric, score, cscore, cOk, x: [score >= 1 && `${r1(score)}× ${metric}`, cscore >= 2 && `${r1(cscore)}× comments`].filter(Boolean).join(', ') };
  }) };
}

const FIELDS = 'username,name,biography,website,followers_count,media_count,profile_picture_url,media.limit(48){id,view_count,media_product_type,media_type,permalink,caption,like_count,comments_count,timestamp,children{id}}';
export async function lookup(name, { fresh = false } = {}) {
  const h = handleOf(name);
  if (!h) return { error: 'Type a handle, like @example.account' };
  if (!IG.connected()) return { error: 'Connect your Instagram in Settings first. HQ looks accounts up through it' };
  try {
    const { pic, ...r } = withLibrary(await kept('account', h, HOUR, fresh, async () => {
      if (IG.appUsage() >= 90) throw Object.assign(new Error('Instagram’s hourly limit is nearly used up. Try again in an hour'), { plain: true });
      const b = await IG.ig(`/${IG.userId()}`, { params: { fields: `business_discovery.username(${h}){${FIELDS}}` } })
        .then((d) => d.business_discovery, (e) => { throw Object.assign(e, { gone: e.code === 110 || e.subcode === 2207013 }); });
      const raw = list(b.media?.data).map((m) => {
        const code = s(m.permalink).match(/\/(?:p|reel|tv)\/([A-Za-z0-9_-]{5,80})/)?.[1];
        return code && { code, url: `https://www.instagram.com/p/${code}/`, username: h, format: m.media_product_type === 'REELS' || m.media_type === 'VIDEO' ? 'reel' : m.media_type === 'CAROUSEL_ALBUM' ? 'carousel' : 'image', posted: m.timestamp ? new Date(m.timestamp).toISOString() : null,
          views: num(m.view_count), likes: num(m.like_count), likesHidden: m.like_count == null, comments: num(m.comments_count), slides: list(m.children?.data).length || null, caption: s(m.caption, 2200), thumb: coverUrl(code) };
      }).filter(Boolean);
      const at = raw.map((p) => +new Date(p.posted)), days = raw.length > 1 ? (Math.max(...at) - Math.min(...at)) / 864e5 : 0;
      return { username: h, name: s(b.name, 80), bio: s(b.biography, 400), site: /^https?:\/\//.test(b.website || '') ? b.website : null, followers: num(b.followers_count), total: num(b.media_count), pic: b.profile_picture_url || null,
        perWeek: days >= 3 ? Math.round((raw.length / days) * 70) / 10 : null, ...measured(raw) };
    }));
    return { ...r, avatar: face(h, pic), ...watching(h) };
  } catch (e) {
    if (e.gone) return { missing: h }; // no business or creator account by that name
    if ([4, 17, 32].includes(e.code)) return { error: 'Instagram’s hourly limit is used up. Try again in an hour' };
    if (e.code === 190) return { error: 'Your Instagram login has expired. Connect it again in Settings' };
    return { error: e.plain ? e.message : `Instagram didn’t answer: ${s(e.message, 160)}` };
  }
}

// Profile pictures, passed straight through like the covers (swipeposter.js); nothing is saved.
export async function streamAvatar(handle, res) {
  try {
    const u = new URL(avatars.get(handle));
    if (u.protocol !== 'https:' || !/(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(u.hostname)) throw 0;
    const r = await fetch(u, { signal: AbortSignal.timeout(12e3) });
    if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) throw 0;
    const buf = Buffer.from(await r.arrayBuffer());
    res.writeHead(200, { 'Content-Type': r.headers.get('content-type'), 'Content-Length': buf.length, 'Cache-Control': 'max-age=86400' });
    res.end(buf);
  } catch { if (!res.headersSent) res.writeHead(404); res.end(); }
}

// ---------- watch an account ----------
const pulls = new Set(); // accounts being pulled for the first time
const cell = (v) => s(v, 140).replace(/<!--|-->/g, '').replace(/[|\r\n]+/g, ' ').trim();
const write = (text) => { const tmp = `${WATCHLIST}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, WATCHLIST); };
const py = (...args) => new Promise((ok) => {
  const p = spawn('/usr/bin/env', ['python3', ...args], { cwd: REPO, stdio: 'ignore', env: { ...process.env, PATH: `${process.env.HOME}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin` } });
  p.on('exit', (c) => ok(c === 0)); p.on('error', () => ok(false));
});

// The last table row of that group (or of the file's first group), read the way swipe.py reads the headings.
function lastRow(text, file, label) {
  let part = null, group = null, want = label.toLowerCase(), spot = -1;
  for (const [i, l] of blankComments(text).split('\n').entries()) {
    if (/^# /.test(l)) { part = /client/i.test(l) ? 'clients' : /\bfor me\b/i.test(l) ? 'house' : null; group = null; }
    else if (/^## /.test(l)) group = l.slice(3).replace(/\(weekly\)/i, '').trim().toLowerCase();
    else if (part === file && group && /^\s*\|/.test(l) && (!want || group === want)) { want = group; spot = i; }
  }
  return spot;
}
export const watching = (handle) => { const h = handleOf(handle); return { watched: onList().has(h), pulling: pulls.has(h) }; };
export function watch({ handle, file, group, about }) {
  const h = handleOf(handle), k = fileKey(file);
  if (!h) return { error: 'Which account?' };
  if (onList().has(h)) return { ok: true, already: true };
  let text;
  try { text = fs.readFileSync(WATCHLIST, 'utf8'); } catch { return { error: 'swipe/watchlist.md is missing' }; }
  const at = lastRow(text, k, s(group, 120));
  if (at < 0) return { error: `Add a group under “${k === 'house' ? 'For me' : 'For my clients'}” in swipe/watchlist.md first` };
  const lines = text.split('\n');
  lines.splice(at + 1, 0, `| @${h} | ${cell(about) || 'Instagram account'} | Added in HQ, ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} |`);
  write(lines.join('\n'));
  firstPull(h);
  return { ok: true, pulling: true };
}
// Its newest posts now, not at the next nightly run (about half a cent of treg credit, like every watched account).
let line = Promise.resolve(); // one account at a time: they all write the same library
function firstPull(h) {
  pulls.add(h); changed('swipe');
  line = line.then(async () => { try {
    if (!await py('scripts/swipe/swipe.py', 'watchlist')) return;
    if ((await refreshState()).running) return; // the run already going, or tonight's, picks it up
    await py('scripts/swipe/treg_pull.py', '--handles', h, '--pages', '1', '--reel-pages', '1', '--covers', '0');
    await py('scripts/swipe/swipe.py', 'analyse');
  } finally { pulls.delete(h); changed('swipe'); } }).catch(() => {});
}
// Takes the row out again; the posts already collected stay.
export async function unwatch({ handle }) {
  const h = handleOf(handle);
  if (!h) return { error: 'Which account?' };
  const text = fs.readFileSync(WATCHLIST, 'utf8'), seen = blankComments(text).split('\n');
  write(text.split('\n').filter((_, i) => rowHandle(seen[i]) !== h).join('\n'));
  await py('scripts/swipe/swipe.py', 'watchlist');
  changed('swipe');
  return { ok: true };
}
