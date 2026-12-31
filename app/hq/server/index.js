// HQ server: API + UI on http://localhost:<port> (hq.config.json; bound to this Mac only).
import http from 'node:http';
import { removedDir } from './removedbin.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path, { showFile, python, fileName, tidyPath, NIGHTLY_ON } from './platform.js';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { ROOT, DATA_DIR, env, writeEnv } from './env.js';
import { CONFIG, PORT, feature, publicConfig, musicDir, REPO_ROOT, sameApp, hostIsThisMac, contentRoot } from './config.js';
import {
  db, bus, now, log, activity, news, getItem, listItems, createItem, updateItem, deleteItem,
  getSetting, setSetting, allSettings, changed,
  TRASH_DAYS, trashItem, listTrash, restoreItem, purgeTrash, purgeOldTrash, usedElsewhere,
} from './db.js';
import { checkItem, STAGE_ORDER, optionGroups, translatedThumb } from '../src/lib/meta.js';
import * as IG from './instagram.js';
import { probe, THUMB_DIR, UPLOAD_DIR, COVER_DIR, isDataless, freeGB, grabFrame, stripFrames, suggestedFrames, coverFromImage } from './media.js';
import { scanLibrary } from './library.js';
import { publishItem, startScheduler } from './publisher.js';
import * as Cook from './cook.js';
import * as Push from './push.js';
import { backupNow, backupStatus, revealBackups, startBackups } from './backup.js';
import { syncAll, startSync } from './sync.js';
import * as Cloud from './cloud.js';
import { isShared, postsHere, spaceRow, can } from './shared.js';
import { version, updateStatus, lookForUpdate, startUpdate, setAuto, startUpdates } from './update.js';
import * as Inbox from './inbox.js';
import * as FB from './facebook.js';
import * as YT from './youtube.js';
import * as GB from './gbp.js';
import * as LI from './linkedin.js';
import * as SP from './igspaces.js';
import { hostStatus } from './mediahost.js';
import * as EditsApi from './edits.js';
import { preflight, captionStamp } from './preflight.js';
import { changedSince } from '../src/lib/rules.js';
import { listPhotoSets, getPhotoSet, savePicks, photoThumb } from './photos.js';
import { swipeHome, swipePosts, swipePost, swipeAccounts, briefFor, SWIPE_THUMBS, swipeBoard, swipeBoardAccounts, swipeStats } from './swipe.js';
import { tregBalance, refreshState, startRefresh } from './swipestatus.js';
import { makeFromSwipe, nextOpenDay, isPlanning, madeFromSwipe } from './swipemake.js';
import { copyTrend, study, undoStudy, picFile } from './trendcopy.js';
import { drawSlides, undoDraw } from './drawslides.js';
import { own, ownPic, myProfile } from './ownpics.js';
import { results, homeNumbers, resultsFor } from './results.js';
import * as Find from './trendfind.js';
import { videoFile, videoState } from './swipevideo.js';
import { streamCover, trimCovers } from './swipeposter.js';
import { listStylePicks, saveStylePick, stylePickFile, editSlide, fontFile } from './stylepicks.js';
import { listTests, saveTest, labFile, copyPicks } from './videolab.js';
import { listListings, listProjects, getProject, createProject, saveProject, queueRender, cancelRender, renderQueue, markShot, attachClip, useTake, buildVideo, saveToDrive, describePhotos, needLook, reelFile, copyToEdits, startRenderWorker } from './reelmaker.js';
import { formatsBoard, formatDetail, looksBoard, loadLooks, makeFromFormat, tagCard, formatsOfPost } from './formats.js';
import { clientStats } from './clientstats.js';
import { startRemix, remixBuilt, remixYes, remixNo, remixBoard } from './remix.js';
import { slidePages, cardPageFile, editCardSlide, previewSlide, applySlides, dropSlides, restoreSlides, slidePhoto } from './slidepages.js';
import { swapIn, toBench, onBench } from './bench.js';
import { tidyClientWeekly, listClients, parseProfile, scanClient, scanAllClients, clientSummary, addLead, updateLead, writeCaptions, isWriting, syncClientFollowers, profileSections, onboarding, setOnboarding, importPlan, avatarPath, brandPath, setSitecheck, createClient, setClientStatus } from './clients.js';
import { planView, createDay, updateDay, deleteDay, planSettings, patchPlanSettings, moveItem, realDay, nextSlot, bestTimes, evergreen, recycle, repurpose, ruleChecks, catchUp, applyCatchUp, slotOn } from './plan.js';
import { startAssist, stopAssist, claudeStatus } from './assist.js';
import { askFirstCut, dropFirstCut, startFirstCuts } from './firstcut.js';
import { PLATFORM, cookLocked, sentWords } from '../src/lib/platforms.js';
import { FORMS } from '../src/lib/platformRules.js';
const PLATFORM_KEYS = Object.keys(PLATFORM);
import { startVideoEdit, stopVideoEdit, restoreVideo, applyPreview, dropPreview, previewFile } from './videoedit.js';

const DIST = path.join(ROOT, 'dist');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.heic': 'image/heic',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.json': 'application/json', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.webmanifest': 'application/manifest+json' };

// ---------- the built UI ----------
// The files index.html loads, in the same words as lib/net.js thisBuild: a window compares them with its own.
const pageFiles = () => (fs.readFileSync(path.join(DIST, 'index.html'), 'utf8').match(/<(script|link)[^>]*>/g) || []).filter((t) => /<script|rel="stylesheet"/.test(t)).map((t) => t.match(/(?:src|href)="(\/assets\/[^"]+)"/)?.[1]).filter(Boolean).sort().join();

// ---------- helpers ----------
let windows = 0; // HQ windows open right now (their live lines)
const send = (res, code, body) => {
  const head = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, text = JSON.stringify(body) ?? 'null', req = res.req;
  if (code === 200 && req?.method === 'GET') {
    // An open screen asks again every 15 s (lib/api.js useLive) and says which answer it has: the same one isn't sent twice.
    head['x-hq-tag'] = crypto.createHash('sha1').update(text).digest('base64url');
    if (req.headers['x-hq-have'] === head['x-hq-tag']) { res.writeHead(200, { ...head, 'x-hq-same': '1' }); return res.end('{}'); }
  }
  if (text.length > 2000 && /\bgzip\b/.test(req?.headers['accept-encoding'] || '')) {
    return zlib.gzip(text, { level: 5 }, (e, z) => { // most of a post list is text: about a fifth of the size over the phone's connection
      if (e) { res.writeHead(code, head); return res.end(text); }
      res.writeHead(code, { ...head, 'Content-Encoding': 'gzip', 'Content-Length': z.length }); res.end(z);
    });
  }
  res.writeHead(code, head);
  res.end(text);
};
const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});
// A file straight to disk as it arrives: a phone video can be a gigabyte, too much to hold in memory. It lands beside the
// uploads first and moves into place whole, so a dropped connection never leaves half a video on a post.
async function saveBody(req, dest) {
  const tmp = path.join(UPLOAD_DIR, `.${Date.now()}-${Math.round(Math.random() * 1e9)}.part`);
  try {
    await pipeline(req, fs.createWriteStream(tmp));
    const want = +req.headers['content-length'];
    if (want && fs.statSync(tmp).size !== want) throw new Error('The file didn’t arrive whole. Send it again');
    try { fs.renameSync(tmp, dest); } catch { fs.copyFileSync(tmp, dest); }
  } finally { fs.rmSync(tmp, { force: true }); }
}
// Always an object: a request that got garbled on the way is refused in plain words, not with a crash.
const readJson = async (req) => {
  const b = await readBody(req);
  if (!b.length) return {};
  let j; try { j = JSON.parse(b.toString()); } catch { j = null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw Object.assign(new Error('That didn’t reach HQ in one piece. Try again.'), { status: 400 });
  return j;
};

function streamFile(req, res, file, cache = 'no-cache') {
  if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  const size = fs.statSync(file).size;
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range && (range[1] || range[2])) {
    // bytes=a-b, bytes=a- (to the end) and bytes=-n (the last n). A range outside the file gets 416, never a throw.
    let start = range[1] ? +range[1] : Math.max(0, size - +range[2]);
    let end = range[1] && range[2] ? Math.min(+range[2], size - 1) : size - 1;
    if (!(start <= end && start < size)) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': cache });
    return fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': cache });
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

// The app itself (scripts, styles, the page), compressed: about a quarter of the bytes, which matters on an iPhone
// over cellular. Compressed once per file version and kept in memory; media keeps streaming with ranges above.
const ZIPPABLE = new Set(['.js', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt', '.map']);
const zipped = new Map(); // file -> { mtime, br?, gzip? }
function sendUi(req, res, file, cache) {
  const ext = path.extname(file).toLowerCase();
  const accept = String(req.headers['accept-encoding'] || '');
  const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
  if (!enc || !ZIPPABLE.has(ext) || req.headers.range) return streamFile(req, res, file, cache);
  const st = fs.statSync(file);
  let z = zipped.get(file);
  if (!z || z.mtime !== st.mtimeMs) { z = { mtime: st.mtimeMs }; zipped.set(file, z); }
  if (!z[enc]) {
    const raw = fs.readFileSync(file);
    z[enc] = enc === 'br'
      ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } })
      : zlib.gzipSync(raw, { level: 9 });
  }
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Encoding': enc, 'Content-Length': z[enc].length, 'Cache-Control': cache, Vary: 'Accept-Encoding' });
  res.end(req.method === 'HEAD' ? undefined : z[enc]);
}

const startOfWeek = (d = new Date()) => { const x = new Date(d); const wd = (x.getDay() + 6) % 7; x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - wd); return x; };
const parse = (s) => (s ? JSON.parse(s) : null);

function mediaRows() {
  return db.prepare('SELECT * FROM ig_media ORDER BY timestamp DESC').all().map((m) => ({ ...m, insights: parse(m.insights) || {}, children: parse(m.children) }));
}

// ---------- aggregates ----------
// Every platform's comments and DMs, newest first (server/inbox.js): the Inbox screen and the dashboard's counts.
function inboxList() {
  return Inbox.inboxRows();
}

function dashboard() {
  const all = listItems();
  const items = all.filter((i) => i.client === IG.HOUSE);
  const weekStart = startOfWeek();
  const week = (d) => d && Date.parse(d) >= weekStart.getTime();
  const posts = mediaRows();
  const postedThisWeek = IG.connected()
    ? posts.filter((p) => week(p.timestamp) && p.product_type !== 'STORY').length
    : items.filter((i) => i.stage === 'published' && week(i.published_at)).length;
  const banked = items.filter((i) => ['approved', 'scheduled'].includes(i.stage)).length;
  const inbox = inboxList();
  const recent = inbox.filter((x) => Date.parse(x.time) > Date.now() - 7 * 86400e3);
  const replied = recent.filter((x) => !x.needsReply).length;

  const snaps = db.prepare('SELECT * FROM snapshots ORDER BY day DESC LIMIT 60').all().reverse();
  const sum = (arr, k) => arr.reduce((a, s) => a + (s[k] || 0), 0);
  const last7 = posts.filter((p) => Date.parse(p.timestamp) > Date.now() - 7 * 86400e3);
  const prev7 = posts.filter((p) => { const t = Date.parse(p.timestamp); return t <= Date.now() - 7 * 86400e3 && t > Date.now() - 14 * 86400e3; });
  const views = (arr) => arr.reduce((a, p) => a + (p.insights.views || 0), 0);
  const reachSeries = snaps.slice(-30).map((s) => s.reach || 0);

  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(weekStart); d.setDate(d.getDate() + i); return d; });
  const sameDay = (iso, d) => iso && new Date(iso).toDateString() === d.toDateString();
  const weekDays = days.map((d) => ({
    date: d.toISOString(),
    items: items.filter((i) => sameDay(i.scheduled_at, d) || sameDay(i.published_at, d))
      .map((i) => ({ id: i.id, title: i.title, kind: i.kind, stage: i.stage, thumb: (i.meta?.coverSource && i.meta?.cover) || translatedThumb(i) || i.media[0]?.thumb, trial: i.trial })),
    posts: posts.filter((p) => sameDay(p.timestamp, d) && !items.some((i) => i.ig_media_id === p.id))
      .map((p) => ({ id: p.id, thumb: own(p.media_type === 'VIDEO' ? p.thumbnail_url : p.media_url), type: p.product_type, permalink: p.permalink, views: p.insights.views })),
  }));

  const nextUp = items.filter((i) => i.stage === 'scheduled' && i.scheduled_at).sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at))[0]
    || items.filter((i) => i.stage === 'approved')[0] || null;

  return {
    connected: IG.connected(),
    freeGB: +freeGB().toFixed(1),
    profile: myProfile(),
    settings: allSettings(),
    rings: {
      posted: { value: postedThisWeek, goal: getSetting('goal_posts_per_week') },
      banked: { value: banked, goal: getSetting('goal_bank_days') },
      replied: { value: replied, total: recent.length },
    },
    needs: {
      review: all.filter((i) => i.stage === 'review' && !onBench(i)).map(slim), // bench pieces wait on the client page (bench.js)
      failed: all.filter((i) => i.stage === 'failed').map(slim),
      comments: inbox.filter((x) => x.type === 'comment' && x.needsReply).length,
      dms: inbox.filter((x) => x.type === 'dm' && x.needsReply).length,
    },
    nextUp: nextUp && slim(nextUp),
    kpis: {
      followers: { value: snaps.at(-1)?.followers ?? getSetting('profile')?.followers_count ?? null, series: snaps.map((s) => s.followers).filter((x) => x != null) },
      views7: { value: views(last7), prev: views(prev7), series: last7.map((p) => p.insights.views || 0).reverse() },
      reach: { value: sum(snaps.slice(-7), 'reach'), prev: sum(snaps.slice(-14, -7), 'reach'), series: reachSeries },
      engagement: (() => {
        const r = last7.reduce((a, p) => a + (p.insights.reach || 0), 0);
        const i = last7.reduce((a, p) => a + (p.insights.total_interactions || 0), 0);
        const r2 = prev7.reduce((a, p) => a + (p.insights.reach || 0), 0);
        const i2 = prev7.reduce((a, p) => a + (p.insights.total_interactions || 0), 0);
        return { value: r ? i / r : null, prev: r2 ? i2 / r2 : null, series: last7.map((p) => (p.insights.reach ? (p.insights.total_interactions || 0) / p.insights.reach : 0)).reverse() };
      })(),
    },
    pipeline: Object.fromEntries(STAGE_ORDER.map((s) => [s, items.filter((i) => i.stage === s).length])),
    week: weekDays,
    activity: activity({ limit: 40 }), news: news(), numbers: homeNumbers(),
    syncedAt: getSetting('synced_at') || null,
    syncStatus: getSetting('sync_status') || {},
  };
}
const slim = (i) => ({ id: i.id, client: i.client, title: i.title, kind: i.kind, stage: i.stage, thumb: (i.meta?.coverSource && i.meta?.cover) || translatedThumb(i) || i.media[0]?.thumb || (i.media.length ? i.meta?.cover : null), count: i.media.length,
  trial: i.trial, scheduled_at: i.scheduled_at, created_by: i.created_by, error: i.error, duration: i.media[0]?.duration, cover: (i.media.length && i.meta?.cover) || null });

function insights() {
  const posts = mediaRows().map((p) => ({
    id: p.id, type: p.product_type, mediaType: p.media_type, permalink: p.permalink, time: p.timestamp,
    thumb: own(p.media_type === 'VIDEO' ? p.thumbnail_url : p.media_url || p.thumbnail_url), caption: (p.caption || '').slice(0, 140),
    likes: p.like_count, comments: p.comments_count, ...p.insights,
  }));
  return { posts, snapshots: db.prepare('SELECT * FROM snapshots ORDER BY day DESC LIMIT 90').all().reverse(), profile: myProfile() };
}

// Drive folder name for new items: "Nov19 Title"
const folderName = (title) => `${new Date().toLocaleString('en-US', { month: 'short' })}${new Date().getDate()} ${title}`.replace(/[\\/:*?"<>|]/g, '-').slice(0, 80).replace(/[. ]+$/, '');

// ---------- routes ----------
const routes = [];
const on = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

on('GET', '/api/dashboard', () => dashboard());
// The app's name, your own account, the label for clients and which screens are on (hq.config.json; no secrets).
on('GET', '/api/config', () => ({ ...publicConfig(), version: version(), siteCheck: fs.existsSync(path.join(REPO_ROOT, 'scripts', 'listings-check.py')) }));
// Every file of the build, for a phone to keep (it opens HQ with no connection).
on('GET', '/api/shell', () => ({ files: fs.readdirSync(path.join(DIST, 'assets')).map((f) => `/assets/${f}`) }));
// A screen that broke in the app (components/ui.jsx Safe): one line in the log, at most 30 an hour.
let oopsAt = 0, oopsN = 0;
on('POST', '/api/oops', async (_, req) => {
  const b = await readJson(req);
  if (Date.now() - oopsAt > 3600e3) { oopsAt = Date.now(); oopsN = 0; }
  const one = (s, n) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
  if ((oopsN += 1) <= 30) console.error(`[screen] ${new Date().toISOString()} ${one(b.at, 120)}: ${one(b.what, 300)} | ${one(b.where, 600)}`);
  return { ok: true };
});
on('GET', '/api/items', (_, req, url) => { const c = url.searchParams.get('client'); return listItems().filter((i) => !c || i.client === c); });
// Checks = Instagram's own limits (checkItem) + the owner's rules as pre-flight checks (server/preflight.js)
// + each space's brand rules and a low score (plan.js ruleChecks, group 'Brand rules').
const allChecks = async (i, opts) => [...checkItem(i).filter((c) => !['caption', 'caption-len'].includes(c.id)), ...await preflight(i, parseProfile(i.client), opts), ...ruleChecks(i)];
// Clients with no channels in Cook are posted by hand by the owner, so the post viewer shows Approve instead of
// Schedule / Post now.
// Optional: cook-accounts.json at the top of the HQ folder lists which clients post through Cook ({ clients: { <slug>: { accounts: {…} } } }).
const COOK_FILE = path.join(REPO_ROOT, 'cook-accounts.json');
function postsByHand(slug) {
  if (!slug) return false;
  try { return !Object.keys(JSON.parse(fs.readFileSync(COOK_FILE, 'utf8')).clients?.[slug]?.accounts || {}).length; } catch { return false; }
}
on('GET', '/api/items/:id', async ({ id }) => { const i = getItem(id); return i && { ...i, byHand: postsByHand(i.client), checks: await allChecks(i), activity: activity({ itemId: id, limit: 30 }), writing: isWriting(id) || isPlanning(id), clientInfo: parseProfile(i.client) }; });
// hq check: run every check now, reading the files if needed (slower; for Claude before `hq review`).
// ?video=<path> reads another export in place of the card's video, card unchanged (e.g. to re-run the checks on an
// earlier, flawed version against the card it belonged to).
on('GET', '/api/items/:id/checks', async ({ id }, req, url) => {
  let i = getItem(id); if (!i) return null;
  const alt = url.searchParams.get('video');
  if (alt && !fs.existsSync(alt)) return { error: `No such file: ${alt}` };
  if (alt) i = { ...i, media: (i.media || []).map((m) => (m.type === 'video' ? { ...m, path: alt, size: fs.statSync(alt).size } : m)) };
  return { id, title: i.title, checks: await allChecks(i, { wait: url.searchParams.get('wait') === '1', audit: url.searchParams.get('audit') === '1' }) };
});
// The owner's "It's fine" on one failed line: it counts as passed for this post from now on.
on('POST', '/api/items/:id/checks/ok', async ({ id }, req) => {
  const b = await readJson(req); const i = getItem(id); if (!i || !b.check) return null;
  const meta = { ...(i.meta || {}), checksOk: { ...(i.meta?.checksOk || {}), [b.check]: b.ok === false ? undefined : true } };
  updateItem(id, { meta });
  log('owner', 'checked', b.ok === false ? `Unmarked “${b.label || b.check}” on “${i.title}”` : `Marked “${b.label || b.check}” as fine on “${i.title}”`, id);
  return { ok: true };
});
// ---- Open in Edits (Meta's video editor on this Mac) ----
// Edits' own automation server opens the exact project (server/edits.js). Without it: bring Edits forward,
// or pass the post's video file to Edits through macOS.
const EDITS = feature('edits') ? EditsApi.EDITS_APP : '/nonexistent/Edits.app'; // the Edits app integration is off unless features.edits
// Pull the HQ window to a screen (Claude uses this through `hq review` when content is ready).
// Only in-app routes ("#/..."): the window just changes its hash, nothing else happens.
on('POST', '/api/ui/open', async (_, req) => {
  const { hash } = await readJson(req);
  if (!/^#\/[\w\-\/?=&.%]*$/.test(hash || '')) return { error: 'hash must look like #/review' };
  bus.emit('change', `ui:${hash}`);
  return { ok: true, hash };
});
on('GET', '/api/items/:id/edits', async ({ id }) => {
  const item = getItem(id);
  if (!item) return null;
  if (!fs.existsSync(EDITS)) return { installed: false };
  try {
    const p = EditsApi.matchProject(item, parseProfile(item.client), await EditsApi.projects());
    return { installed: true, running: true, project: p && { id: p.id, name: p.name } };
  } catch { return { installed: true, running: false, project: null }; }
});
on('POST', '/api/items/:id/edits', async ({ id }, req) => {
  const { mode } = await readJson(req);
  const item = getItem(id);
  if (!item) return null;
  if (!fs.existsSync(EDITS)) return { error: 'Edits is not installed on this computer' };
  const run = (args) => new Promise((res, rej) => execFile('open', args, (e) => (e ? rej(e) : res())));
  if (mode !== 'file') {
    try {
      const r = await EditsApi.openForItem(item, parseProfile(item.client));
      if (r.project) log('owner', 'edits', `Opened “${r.project.name}” in Edits`, id);
      return { ok: true, ...r };
    } catch (e) { await run(['-a', EDITS]); return { ok: true, project: null, reason: e.message }; }
  }
  if (mode === 'file') {
    const v = item.media.find((m) => m.type === 'video');
    if (!v || !fs.existsSync(v.path)) return { error: 'This post has no video file on this computer' };
    if (isDataless(v.path) && freeGB() < 5) return { error: 'The video is in the cloud and the disk is too full to download it' };
    await run(['-a', EDITS, v.path]);
    log('owner', 'edits', `Sent the video of “${item.title}” to Edits`, id);
    return { ok: true, file: path.basename(v.path) };
  }
});
// The Edits app icon, for the button (converted once from the app bundle; not stored in the repo).
on('GET', '/api/edits/available', () => ({ installed: fs.existsSync(EDITS) }));

on('POST', '/api/items/:id/captions', async ({ id }, req) => { const b = await readJson(req); const it = getItem(id); if (cookLocked(it) && (!b.only?.length || b.only.some((x) => sentWords(it, x)))) return { error: IN_COOK }; writeCaptions(id, b.ask || '', b.only || null); return { ok: true, writing: true }; });

// Planner (server/plan.js): film and off days, open slots, goals, moving posts between days (only before approval),
// best times, evergreen reposts and repurposing.
on('GET', '/api/plan', (_, req, url) => planView({ from: url.searchParams.get('from'), to: url.searchParams.get('to'), space: url.searchParams.get('space') || 'all' }));
on('POST', '/api/plan/days', async (_, req) => createDay(await readJson(req)));
on('PATCH', '/api/plan/days/:id', async ({ id }, req) => updateDay(id, await readJson(req)));
on('DELETE', '/api/plan/days/:id', ({ id }) => deleteDay(id));
on('GET', '/api/plan/settings', () => planSettings());
on('PATCH', '/api/plan/settings', async (_, req) => patchPlanSettings(await readJson(req)));
on('GET', '/api/plan/evergreen', () => evergreen());
on('GET', '/api/plan/catchup', () => catchUp()); // only proposes; the POST moves what the owner left ticked
on('POST', '/api/plan/catchup', async (_, req) => applyCatchUp(await readJson(req)));
on('POST', '/api/items/:id/move', async ({ id }, req) => moveItem(id, await readJson(req)));
on('POST', '/api/items/:id/next-slot', ({ id }) => nextSlot(id));
on('GET', '/api/items/:id/besttimes', ({ id }) => bestTimes(id));
on('POST', '/api/items/:id/recycle', ({ id }) => recycle(id));
on('POST', '/api/items/:id/repurpose', async ({ id }, req) => repurpose(id, await readJson(req)));
// First cut (server/firstcut.js): the filmed clips and the script become a reel to watch. { wait: [clip ids still on the phone] }
on('POST', '/api/items/:id/first-cut', async ({ id }, req) => askFirstCut(id, await readJson(req)));
// The Claude helper (server/assist.js): runs in the background, the answer lands in meta.assist[kind].
on('POST', '/api/items/:id/assist', async ({ id }, req) => {
  const b = await readJson(req);
  const it = getItem(id); // these three write on the post
  if (cookLocked(it) && (['video', 'slides'].includes(b?.kind) || (b?.kind === 'platforms' && (!b.platforms?.length || b.platforms.some((x) => sentWords(it, x)))))) return { error: IN_COOK };
  const r = startAssist(id, b);
  if (b?.kind === 'video' && r?.ok) dropFirstCut(id); // the owner's own ask replaces a first cut still waiting its turn
  return r;
});
on('POST', '/api/items/:id/assist/stop', async ({ id }, req) => stopAssist(id, String((await readJson(req)).kind || '')));
on('GET', '/api/claude/status', () => claudeStatus());
// Trim and join (server/videoedit.js): ffmpeg makes one new clip from parts of the post's clips; restore puts them back.
on('POST', '/api/items/:id/video/edit', async ({ id }, req) => startVideoEdit(id, await readJson(req)));
on('POST', '/api/items/:id/video/stop', ({ id }) => stopVideoEdit(id));
on('POST', '/api/items/:id/video/restore', ({ id }) => restoreVideo(id));
// Edit with Claude: the finished version waiting to be watched (/media/<id>/e), then Apply or Discard.
on('POST', '/api/items/:id/video/apply', ({ id }) => applyPreview(id));
on('DELETE', '/api/items/:id/video/preview', ({ id }) => dropPreview(id));
// Home's Trending row and pills (server/pulse.js) load on first use, so a problem in it can never stop HQ from starting.
on('GET', '/api/pulse', async () => (await import('./pulse.js')).pulse());

// Clients
on('GET', '/api/clients', () => listClients().map((c) => {
  const s = clientSummary(c.slug);
  const items = listItems().filter((i) => i.client === c.slug);
  const next = items.filter((i) => i.scheduled_at && Date.parse(i.scheduled_at) > Date.now()).sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at))[0];
  const last = items.filter((i) => i.stage === 'published').sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0];
  return { ...c, days: s.days, filled: s.filled, leads30: s.leads30, hot30: s.hot30, followers: s.followers, newFollowers: s.newFollowers, followersOver: s.followersOver,
    review: items.filter((i) => i.stage === 'review' && !onBench(i)).length, count: items.length, onboarding: onboarding(c.slug),
    cover: ((next || last)?.meta?.coverSource && (next || last)?.meta?.cover) || translatedThumb(next || last) || (next || last)?.media?.[0]?.thumb || ((next || last)?.media?.length ? (next || last)?.meta?.cover : null) || null, nextAt: next?.scheduled_at || null };
}));
on('GET', '/api/clients/:slug', ({ slug }, req, url) => {
  const client = listClients().find((c) => c.slug === slug);
  if (!client) return null;
  const summary = clientSummary(slug, url.searchParams.get('month'));
  return { client, summary, items: listItems().filter((i) => i.client === slug), brand: profileSections(slug), onboarding: onboarding(slug) };
});
// Settings → Clients: a new client folder from clients/_template/, and the Status line in profile.md.
on('POST', '/api/clients', async (_, req) => createClient(await readJson(req)));
on('PATCH', '/api/clients/:slug', async ({ slug }, req) => setClientStatus(slug, (await readJson(req)).status));
on('PATCH', '/api/clients/:slug/onboarding/:step', async ({ slug, step }, req) => setOnboarding(slug, step, await readJson(req)));
on('POST', '/api/clients/:slug/plan', async ({ slug }, req) => { const b = await readJson(req); return importPlan(slug, b.entries || [], b); });
on('POST', '/api/clients/:slug/scan', ({ slug }) => scanClient(slug));
on('GET', '/api/clients/:slug/scan-preview', ({ slug }) => scanClient(slug, { dryRun: true }));
on('GET', '/api/clients/:slug/stats', ({ slug }) => clientStats(slug));
on('GET', '/api/clients/:slug/stylepicks', ({ slug }) => listStylePicks(slug));
// Video lab (server/videolab.js): AI video models side by side on the same photos
on('GET', '/api/videolab', () => listTests());
on('POST', '/api/videolab/:id', async ({ id }, req) => saveTest(id, await readJson(req)));
on('POST', '/api/videolab/:id/edits', ({ id }) => copyPicks(id));
// Reel maker (server/reelmaker.js, #/make): listing photos → picked shots with a crop and a camera move → AI clips → one video
on('GET', '/api/reelmaker', () => ({ projects: listProjects(), listings: listListings() }));
on('GET', '/api/reelmaker/queue', () => renderQueue());
on('GET', '/api/reelmaker/look', () => needLook());
on('POST', '/api/reelmaker', async (_, req) => createProject(await readJson(req)));
on('GET', '/api/reelmaker/:id', ({ id }) => getProject(id));
on('POST', '/api/reelmaker/:id', async ({ id }, req) => saveProject(id, await readJson(req)));
on('POST', '/api/reelmaker/:id/render', async ({ id }, req) => queueRender(id, await readJson(req)));
on('POST', '/api/reelmaker/:id/look', async ({ id }, req) => describePhotos(id, await readJson(req)));
on('POST', '/api/reelmaker/:id/video', async ({ id }) => buildVideo(id));
on('POST', '/api/reelmaker/:id/drive', ({ id }) => saveToDrive(id));
on('POST', '/api/reelmaker/:id/edits', ({ id }) => copyToEdits(id));
if (feature('reelMaker')) startRenderWorker(); // sends queued shots to the video-model APIs, makes test clips (server/reelproviders.js)
on('POST', '/api/reelmaker/:id/shots/:shot', async ({ id, shot }, req) => markShot(id, shot, await readJson(req)));
on('POST', '/api/reelmaker/:id/shots/:shot/cancel', ({ id, shot }) => cancelRender(id, shot));
on('POST', '/api/reelmaker/:id/shots/:shot/take', async ({ id, shot }, req) => useTake(id, shot, (await readJson(req)).file));
on('POST', '/api/reelmaker/:id/shots/:shot/clip', async ({ id, shot }, req) => {
  let meta = {};
  try { meta = JSON.parse(decodeURIComponent(req.headers['x-meta'] || '{}')); } catch {}
  return attachClip(id, shot, await readBody(req), meta);
});
on('POST', '/api/clients/:slug/stylepicks/:id', async ({ slug, id }, req) => saveStylePick(slug, id, await readJson(req), PORT));
on('POST', '/api/clients/:slug/stylepicks/:id/edit', async ({ slug, id }, req) => editSlide(slug, id, await readJson(req), PORT));
on('POST', '/api/clients/:slug/sitecheck', async ({ slug }, req) => setSitecheck(slug, await readJson(req)));
// "Check now" on a client page: run the website check for that one client (it saves its own result through the route above).
const checking = new Set();
on('POST', '/api/clients/:slug/sitecheck/run', ({ slug }) => {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Bad client');
  if (checking.has(slug)) return { running: true };
  if (!fs.existsSync(path.join(REPO_ROOT, 'scripts', 'listings-check.py'))) return { error: 'No website check is set up (scripts/listings-check.py)' };
  checking.add(slug);
  return new Promise((resolve) => execFile(python(DATA_DIR), [path.join(ROOT, '..', '..', 'scripts', 'listings-check.py'), slug], { cwd: path.join(ROOT, '..', '..'), timeout: 240e3, maxBuffer: 4e6 }, (err, out) => {
    checking.delete(slug);
    resolve({ ok: !err, report: String(out || '').slice(-4000), error: err ? String(err.message).slice(0, 300) : null, sitecheck: parseProfile(slug).sitecheck });
  }));
});
on('POST', '/api/leads', async (_, req) => addLead(await readJson(req)));
on('PATCH', '/api/leads/:id', async ({ id }, req) => updateLead(id, await readJson(req)));
on('DELETE', '/api/leads/:id', ({ id }) => { db.prepare('DELETE FROM leads WHERE id = ?').run(id); changed('clients'); return { ok: true }; });
// A day like 2027-99-99 saved on a card would drop it from every calendar.
const CHANGED = 'This post changed since your screen loaded it. It’s up to date now: look again, then press once more.';
const NO_DAY = 'That day doesn’t exist. Pick another', badTime = (t) => !!t && Number.isNaN(Date.parse(t));
on('POST', '/api/items', async (_, req) => {
  const b = await readJson(req);
  if (badTime(b.scheduled_at) || (b.day && !realDay(b.day))) return { error: NO_DAY };
  // Same rule as PATCH: any named agent (hub, a builder…) is Claude. A card made for a client keeps its client and
  // day (without them, option cards would land on the house calendar with no day).
  const actor = b.actor && b.actor !== 'owner' ? 'claude' : 'owner';
  const item = createItem({ title: b.title || 'Untitled', kind: b.kind || 'reel', stage: b.stage || 'idea', hook: b.hook, caption: b.caption,
    script: b.script, notes: b.notes, pillar: b.pillar, created_by: actor, source_dir: b.source_dir,
    ...(b.client ? { client: b.client } : {}), ...(b.scheduled_at || b.day ? { scheduled_at: b.scheduled_at || slotOn(b.client || IG.HOUSE, b.day) } : {}) });
  if (b.files?.length) {
    const media = [];
    for (const f of b.files) if (fs.existsSync(f)) media.push(await probe(f));
    updateItem(item.id, { media });
  }
  log(actor, 'created', `New ${item.kind}: “${item.title}”`, item.id);
  return getItem(item.id);
});
// Also the keys Claude's jobs and the server's own routes write (scores, reviews, results, per-platform versions and
// their Undo, cut slides, translations): a screen loaded before the job finished must not wipe them on its next save.
const SERVER_META = ['cook', 'via', 'posts', 'postedVia', 'videoEdit', 'editsProject', 'editsName', 'editsRename', 'weekSync', 'planQueued',
  'handPosts', 'score', 'review', 'results', 'variants', 'variantsPrev', 'removedSlides', 'removedFiles', 'slideOrder', 'optionUndo', 'translation', 'compare', 'checksOk', 'slideFrom',
  'trendcopy', 'photoWanted', 'firstCut', 'drawn'];
on('PATCH', '/api/items/:id', async ({ id }, req) => {
  const b = await readJson(req);
  const before = getItem(id);
  if (!before) return null;
  if (badTime(b.scheduled_at)) return { error: NO_DAY };
  // A screen sends every caption it shows. captionsWas = how they were on that screen: one it didn't touch stays as it is
  // here, so a phone that was asleep can't put back what the Mac or Claude changed meanwhile.
  const { captionsWas: was, seen } = b, unseen = [];
  delete b.captionsWas; delete b.seen;
  if (seen && b.stage && b.stage !== before.stage && ['approved', 'scheduled'].includes(b.stage) && changedSince(before, seen)) return { error: CHANGED, changed: true };
  if (b.captions && was && typeof was === 'object') {
    const have = { ...(before.captions || {}), ...(before.captions?.instagram === undefined && before.caption ? { instagram: before.caption } : {}) };
    for (const p of new Set([...Object.keys(have), ...Object.keys(b.captions)])) {
      const news = (have[p] || '') !== (was[p] || ''), left = b.captions[p] === undefined; // left out = not touched there
      if (!left && (!news || (b.captions[p] || '') !== (was[p] || ''))) continue;
      if (before.captions?.[p] !== undefined) b.captions[p] = before.captions[p]; else delete b.captions[p];
      if (news) unseen.push(p);
    }
  }
  // Cook posts it as it was sent: a change here would only make HQ show something that isn't what goes out.
  if (cookLocked(before)) {
    const other = (a, z) => JSON.stringify(a ?? null) !== JSON.stringify(z ?? null), sent = before.meta.cook.platforms || [];
    if (['stage', 'kind', 'client', 'media', 'trial', 'trial_strategy', 'share_to_feed'].some((k) => k in b && other(b[k], before[k]))
      || ('scheduled_at' in b && (!b.actor || b.actor === 'owner') && other(b.scheduled_at, before.scheduled_at))
      || (b.captions && sent.some((x) => (b.captions[x] || '') !== (before.captions?.[x] || '')))
      || (b.caption !== undefined && sent.includes('instagram') && other(b.caption, before.caption))) return { error: IN_COOK };
  }
  // The owner's own edits come from the HQ app with no actor. Anything that names itself (claude, content-checker,
  // a builder, spec…) is an agent, so an agent's caption fix is never recorded as the owner's edit (meta.edited) and the
  // meta it sends (hook options) is kept.
  const actor = b.actor && b.actor !== 'owner' ? 'claude' : 'owner';
  delete b.actor;
  // A screen sends back the whole meta it loaded earlier. Keys only the server and its jobs write (the Cook hand-off,
  // posted links, video edits, the Edits project, Drive sync) keep their current values, so a save from a stale
  // screen can never undo a hand-off (e.g. put cook.status back to 'waiting' and send the post twice).
  if (actor === 'owner' && b.meta && typeof b.meta === 'object') {
    for (const k of SERVER_META) {
      if (before.meta && k in before.meta) b.meta[k] = before.meta[k];
      else delete b.meta[k];
    }
    // Claude's new video or slides (meta.assist.video, .slides) belong to the server too: "Apply all" puts the new version
    // on and then saves the words from a screen that still holds the old answer.
    for (const k of ['video', 'slides']) {
      const { [k]: old, ...rest } = b.meta.assist || {}, now = before.meta?.assist?.[k];
      if (old || now) b.meta.assist = now ? { ...rest, [k]: now } : rest;
    }
  }
  // Words and extras in one save: { set } holds only the keys that change (withSet), so nothing else on the card is touched.
  if (b.set) {
    const r = withSet(before, b.set);
    if (r.error) return r;
    b.meta = r.meta;
  }
  delete b.set;
  if (b.captions && actor === 'owner') b.meta = { ...before.meta, ...(b.meta || {}), edited: true };
  if (b.captions?.instagram !== undefined) b.caption = b.captions.instagram;
  if (b.stage === 'published' || b.stage === 'publishing') delete b.stage; // only the publisher sets these
  if (b.stage === 'scheduled' && !b.scheduled_at && !before.scheduled_at) return { error: 'Pick a time first' };
  // Rule 2 for captions (preflight.js approvedCaptionsCheck): the owner approving or scheduling a card, or editing a caption
  // on one they approved, stamps the captions they saw; any other stage move clears the stamp.
  const okStage = (s) => ['approved', 'scheduled'].includes(s);
  // Unschedule (scheduled → approved, nothing shown to OK) keeps the stamp it had.
  const newOk = b.stage && b.stage !== before.stage && okStage(b.stage) && !(okStage(before.stage) && before.meta?.approvedCaptions && !seen);
  if (actor === 'owner' && (newOk || (b.captions && !b.stage && okStage(before.stage)))) {
    const h = captionStamp(b.captions || before.captions), saw = captionStamp(was);
    for (const p of unseen) if (saw[p]) h[p] = saw[p]; else delete h[p]; // their OK is for the words on their screen
    b.meta = { ...(b.meta || before.meta || {}), approvedCaptions: { at: new Date().toISOString(), h } };
  } else if (b.stage && b.stage !== before.stage && (b.meta || before.meta)?.approvedCaptions && !(okStage(b.stage) && okStage(before.stage))) {
    const { approvedCaptions, ...rest } = b.meta || before.meta;
    b.meta = rest;
  }
  // Unschedule (or moved back) before Claude sent it to Cook: off the queue.
  if (actor === 'owner' && b.stage && b.stage !== 'scheduled' && (['waiting', 'failed'].includes(before.meta?.cook?.status) || before.meta?.cook?.back)) {
    const { cook, via, ...rest } = b.meta || before.meta || {};
    b.meta = rest; // taken back before Claude sent it: off the queue
  }
  const item = updateItem(id, b);
  if (b.stage && b.stage !== before.stage) log(actor, 'moved', `“${item.title}” → ${b.stage}`, id, { from: before.stage, to: b.stage });
  // Approved: its files appear in the client's Drive week folder; un-approved: they leave it (weekfolders.js).
  if (b.stage && b.stage !== before.stage && item.client) setTimeout(() => { try { tidyClientWeekly(item.client); } catch (e) { console.error('weekly', e.message); } }, 0);
  else if (b.scheduled_at && b.scheduled_at !== before.scheduled_at) log(actor, 'scheduled', `“${item.title}” set for ${new Date(b.scheduled_at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, id);
  if (feature('edits') && b.scheduled_at && b.scheduled_at !== before.scheduled_at && item.kind === 'reel') renameEditsProject(before, item);
  return { ...item, checks: checkItem(item) };
});
// The reel's Edits project follows its card's day (edits.js renameForMove). Edits closed: the rename waits on the card.
async function renameEditsProject(before, item) {
  const client = listClients().find((c) => c.slug === item.client);
  try {
    const r = await EditsApi.renameForMove(before, item, client);
    const { editsRename, ...meta } = getItem(item.id).meta || {};
    if (r.project?.id) updateItem(item.id, { meta: { ...meta, editsProject: r.project.id, editsName: r.project.name || r.project.from } });
    else if (editsRename) updateItem(item.id, { meta });
    if (r.project?.from) log('claude', 'renamed', `Edits project “${r.project.from}” → “${r.project.name}”`, item.id);
  } catch (e) {
    if (e.code === 'down' || e.code === 'nosetup') {
      const cur = getItem(item.id);
      updateItem(item.id, { meta: { ...cur.meta, editsRename: { from: cur.meta?.editsRename?.from || before.scheduled_at, to: item.scheduled_at } } });
    }
  }
}
async function retryEditsRenames() {
  for (const i of listItems().filter((x) => x.meta?.editsRename)) {
    await renameEditsProject({ ...i, scheduled_at: i.meta.editsRename.from }, i);
  }
}

// A post that went out through Cook (Claude published it on the owner's go-ahead): record it as posted, with its live links.
// The PATCH route never sets 'published' (only a real publish may); this does, and only for a post the owner approved or scheduled.
// The Scripts hub saves one meta key at a time, merged here on the card as it is now, so a save never sends back a stale
// meta (and never undoes Claude's work or a hand-off). variants merge per platform and per field: null removes one
// platform's version, or one field of it (hashtags: null = back to the shared hashtags).
const str = (n) => (v) => (typeof v === 'string' ? v.slice(0, n) : undefined);
const VARIANT_FIELDS = { title: str(100), hashtags: str(500), script: str(20000) };
const text = (n) => (v) => (v === null ? null : typeof v === 'string' ? v.slice(0, n) : undefined);
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const few = (v) => (Array.isArray(v) && v.length <= 40 && JSON.stringify(v).length < 60000 ? v : undefined);
const RESULT_KEYS = ['views', 'likes', 'comments', 'shares', 'saves', 'follows'];
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);
// What one key may hold: the value to keep, null to remove it, undefined to ignore it. old = what the card holds now.
const HUB_META = {
  ending: text(500),
  firstComment: text(2200),
  captionsBy: (v) => (v === 'read' ? v : undefined),
  edited: (v) => (v === true ? true : undefined),
  hookVariants: few,
  hookOptions: few,
  hookUsed: (v) => (plain(v) && typeof v.hook === 'string' ? { hook: v.hook.slice(0, 500), type: String(v.type || '').slice(0, 60), at: v.at } : undefined),
  // An idea of Claude's brings its score along.
  score: (v) => (plain(v) && Number.isFinite(v.s) ? { s: Math.max(0, Math.min(100, v.s)), why: String(v.why || '').slice(0, 1000), fix: String(v.fix || '').slice(0, 1000), by: 'claude', at: v.at } : undefined),
  // Numbers typed by hand land on top of the ones that are there; an emptied box takes its number away.
  results: (v, old) => {
    if (!plain(v)) return undefined;
    const next = { ...(old || {}) };
    for (const k of RESULT_KEYS) if (k in v) { if (v[k] === null) delete next[k]; else if (Number.isFinite(v[k]) && v[k] >= 0) next[k] = v[k]; }
    return Object.keys(next).length ? next : null;
  },
  evergreen: (v) => (plain(v) ? { on: !!v.on, days: Number.isFinite(v.days) && v.days >= 1 ? Math.round(v.days) : null, expires: isDay(v.expires) ? v.expires.slice(0, 10) : null } : undefined),
  // Claude's answers are only ever put away from a screen, one by one, never written.
  assist: (v, old) => (plain(v) ? Object.fromEntries(Object.entries(old || {}).filter(([k]) => v[k] !== null)) : undefined),
  accounts: (v) => (Array.isArray(v) ? [...new Set(v.filter((p) => PLATFORM_KEYS.includes(p)))] : undefined),
  format: text(80),
  hashtags: text(4000),
  filmed: (v) => (v === null || v === '' ? null : isDay(v) ? v.slice(0, 10) : undefined),
};
function withSet(cur, given) {
  const set = plain(given) ? given : {};
  // Titles, hashtags and the platforms themselves went to Cook with the post.
  if (cookLocked(cur) && ('hashtags' in set || Object.entries(set.variants || {}).some(([p, x]) => sentWords(cur, p) && (!x || 'title' in x || 'hashtags' in x))
    || (Array.isArray(set.accounts) && (cur.meta.cook.platforms || []).some((p) => !set.accounts.includes(p))))) return { error: IN_COOK };
  const meta = { ...(cur.meta || {}) };
  let n = 0;
  for (const [k, v] of Object.entries(set)) {
    if (k === 'variants') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const next = { ...(meta.variants || {}) };
      for (const [p, x] of Object.entries(v)) {
        if (!PLATFORM_KEYS.includes(p)) continue;
        if (x === null) { delete next[p]; n++; continue; }
        if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
        const one = { ...(next[p] || {}) };
        for (const [f, val] of Object.entries(x)) {
          if (!VARIANT_FIELDS[f]) continue;
          if (val === null) delete one[f];
          else { const ok = VARIANT_FIELDS[f](val); if (ok === undefined) continue; one[f] = ok; }
          n++;
        }
        next[p] = { ...one, by: 'owner', at: now() };
      }
      meta.variants = next;
    } else if (HUB_META[k]) {
      const ok = HUB_META[k](v, meta[k]);
      if (ok === undefined) continue;
      if (ok === null) delete meta[k]; else meta[k] = ok;
      n++;
    }
  }
  return n ? { meta } : { error: 'Nothing to save' };
}
on('POST', '/api/items/:id/meta', async ({ id }, req) => {
  const b = (await readJson(req)) || {};
  const cur = getItem(id);
  if (!cur) return null;
  const r = withSet(cur, b.set);
  return r.error ? r : updateItem(id, { meta: r.meta });
});
// One platform's caption from the Scripts hub, merged into the captions as they are now (never a stale copy of the
// others). An approved post stays approved only if what the owner approved was still what was there: after Claude
// rewrote it, the owner's edit to one platform doesn't quietly approve Claude's text on the rest.
on('POST', '/api/items/:id/caption', async ({ id }, req) => {
  const b = (await readJson(req)) || {};
  const cur = getItem(id);
  if (!cur) return null;
  if (!PLATFORM_KEYS.includes(b.platform) || typeof b.text !== 'string') return { error: 'Say which platform, and the caption' };
  if (['published', 'publishing'].includes(cur.stage)) return { error: 'This post is already out, so its words can’t change' };
  if (sentWords(cur, b.platform)) return { error: IN_COOK };
  const text = b.text.slice(0, 70000);
  // was = the words the edit started from. If they changed meanwhile (Claude, another screen), the answer carries what this
  // save replaced, so the screen can offer it back.
  const had = cur.captions?.[b.platform] ?? (b.platform === 'instagram' ? cur.caption : '') ?? '';
  const replaced = typeof b.was === 'string' && had && had !== b.was && had !== text ? had : undefined;
  const captions = { ...(cur.captions || {}), [b.platform]: text };
  const meta = { ...(cur.meta || {}), edited: true };
  const ap = cur.meta?.approvedCaptions;
  if (ap?.h) { // the owner's own words are approved as they write them; another platform's stay as they were
    const { [b.platform]: _, ...rest } = ap.h, mine = captionStamp({ [b.platform]: text });
    meta.approvedCaptions = { at: now(), h: { ...rest, ...mine } };
  }
  const it = updateItem(id, { captions, ...(b.platform === 'instagram' ? { caption: text } : {}), meta });
  return replaced ? { ...it, replaced } : it;
});
// Undo Claude's last "versions for each platform": the captions and versions from before it go back, for each platform
// the owner hasn't changed since (a caption edited after Claude's rewrite stays as the owner left it).
on('POST', '/api/items/:id/variants/undo', ({ id }) => {
  const cur = getItem(id);
  const prev = cur?.meta?.variantsPrev;
  if (!prev) return { error: 'Nothing to undo' };
  if (['published', 'publishing'].includes(cur.stage)) return { error: 'This post is already out, so its words can’t change' };
  const captions = { ...(cur.captions || {}) };
  const variants = { ...(cur.meta?.variants || {}) };
  const kept = [];
  for (const p of Object.keys(prev.captions || {})) {
    if (prev.wrote && p in prev.wrote && (cur.captions?.[p] ?? null) !== prev.wrote[p]) { kept.push(p); continue; }
    const c = prev.captions[p], v = prev.variants?.[p];
    if (c == null) delete captions[p]; else captions[p] = c;
    if (v == null) delete variants[p]; else variants[p] = v;
  }
  const { variantsPrev, ...meta } = cur.meta;
  log('owner', 'undo', `Put back the platform versions of “${cur.title}”${kept.length ? ` (kept your edits on ${kept.map((p) => PLATFORM[p]?.label || p).join(', ')})` : ''}`, id);
  return { ...updateItem(id, { captions, caption: captions.instagram ?? cur.caption, meta: { ...meta, variants } }), kept };
});

// The bench (server/bench.js): a finished piece with no day swaps onto one; a dated post goes back to the bench.
on('POST', '/api/items/:id/swap', async ({ id }, req) => {
  const b = await readJson(req);
  const before = getItem(id);
  const r = swapIn(id, { day: b.day, replace: b.replace, actor: b.actor && b.actor !== 'owner' ? 'claude' : 'owner' });
  if (r?.item && before?.kind === 'reel') renameEditsProject(before, r.item);
  return r;
});
on('POST', '/api/items/:id/bench', async ({ id }, req) => toBench(id, { actor: ((await readJson(req)).actor || 'owner') === 'owner' ? 'owner' : 'claude' }));
on('POST', '/api/items/:id/posted', async ({ id }, req) => {
  const b = await readJson(req);
  const item = getItem(id);
  if (!item) return null;
  if (!['approved', 'scheduled', 'publishing'].includes(item.stage)) return { error: 'Only a post you approved or scheduled can be marked posted' };
  const posts = b.posts || {};
  if (!Object.keys(posts).length) return { error: 'Give the live links: {"posts": {"instagram": "https://…"}}' };
  const meta = { ...(item.meta || {}), posts: { ...(item.meta?.posts || {}), ...posts }, postedVia: b.via || 'Cook' };
  if (meta.cook) meta.cook = { ...meta.cook, status: 'sent' };
  const at = b.at || new Date().toISOString();
  const updated = updateItem(id, { stage: 'published', published_at: at, permalink: posts.instagram || Object.values(posts)[0], meta, error: null });
  log('claude', 'published', `Posted “${item.title}” on ${Object.keys(posts).join(', ')}`, id);
  return updated;
});
// Show a post's files in Finder (the viewer on this Mac, for posting by hand). Only files the card lists.
on('POST', '/api/items/:id/reveal', ({ id }, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  const f = (getItem(id).media || []).map((m) => m.path).find((x) => x && fs.existsSync(x));
  if (!f) return { error: 'This post’s files aren’t on this computer' };
  showFile(f);
  return { ok: true };
});
// Posting by hand (a space with nothing in Cook): the owner marks each platform posted from the viewer, with the live
// link when they have it. Once every platform is marked the post is published; Undo on a platform takes it back.
// body: { platform, link?, undo?, all?: [platforms] } (all marks every platform listed at once).
on('POST', '/api/items/:id/hand-posted', async ({ id }, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  const b = await readJson(req);
  const item = getItem(id);
  const wanted = Array.isArray(b.all) ? b.all : b.platform ? [b.platform] : [];
  if (!wanted.length || wanted.some((p) => !/^[a-z_]{2,24}$/.test(String(p)))) return { error: 'Which platform?' };
  const handLive = item.stage === 'published' && item.meta?.postedVia === 'hand';
  if (!['approved', 'scheduled'].includes(item.stage) && !handLive) return { error: 'Approve it first, then mark it posted' };
  const link = typeof b.link === 'string' && /^https?:\/\/\S+$/.test(b.link.trim()) ? b.link.trim() : null;
  const marks = { ...(item.meta?.handPosts || {}) };
  const posts = { ...(item.meta?.posts || {}) };
  const now = new Date().toISOString();
  for (const p of wanted) {
    if (b.undo) { delete marks[p]; if (item.meta?.handPosts?.[p]?.link && posts[p] === item.meta.handPosts[p].link) delete posts[p]; }
    else { marks[p] = { at: marks[p]?.at || now, link: link || marks[p]?.link || null }; if (marks[p].link) posts[p] = marks[p].link; }
  }
  const plats = Array.isArray(b.platforms) && b.platforms.length ? b.platforms : wanted;
  const allDone = plats.every((p) => marks[p]);
  const meta = { ...(item.meta || {}), handPosts: marks, posts };
  const patch = { meta };
  if (allDone && !handLive) {
    const first = Object.values(marks).map((m) => m.at).sort()[0] || now;
    Object.assign(patch, { stage: 'published', published_at: first, permalink: posts.instagram || Object.values(posts)[0] || null, error: null });
    meta.postedVia = 'hand';
    log('owner', 'published', `Posted “${item.title}” by hand on ${Object.keys(marks).join(', ')}`, id);
  } else if (b.undo && !allDone && handLive) {
    // An Undo after everything was marked: back to Approved, still waiting to be posted.
    Object.assign(patch, { stage: 'approved', published_at: null, permalink: null });
    delete meta.postedVia;
    log('owner', 'edited', `“${item.title}” is back to Approved: ${wanted.join(', ')} not posted yet`, id);
  } else if (handLive) { // already live: only a link was added
    patch.permalink = posts.instagram || Object.values(posts)[0] || item.permalink || null;
    if (link) log('owner', 'edited', `Added the ${wanted.join(', ')} link to “${item.title}”`, id);
  } else if (!b.undo) log('owner', 'edited', `Marked “${item.title}” posted on ${wanted.join(', ')}`, id);
  return updateItem(id, patch);
});
// Delete = move to Recently deleted (db.js trash) for TRASH_DAYS; Restore brings it back under the same id.
on('DELETE', '/api/items/:id', ({ id }) => {
  const i = trashItem(id);
  if (i) log('owner', 'deleted', `Moved “${i.title}” to Recently deleted`, id);
  return { ok: true, trashed: !!i, days: TRASH_DAYS };
});
on('GET', '/api/trash', () => ({ days: TRASH_DAYS, items: listTrash() }));
on('POST', '/api/trash/:id/restore', ({ id }, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  const i = restoreItem(id);
  log('owner', 'restored', `Restored “${i.title}” from Recently deleted`, id);
  return i;
});
on('DELETE', '/api/trash/:id', ({ id }, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  const t = purgeTrash(id);
  if (t) log('owner', 'deleted', `Deleted “${t.title}” for good`);
  return { ok: true };
});
on('DELETE', '/api/trash', (_, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  const gone = listTrash().map((t) => purgeTrash(t.id)).filter(Boolean);
  if (gone.length) log('owner', 'deleted', `Emptied Recently deleted (${gone.length} post${gone.length === 1 ? '' : 's'})`);
  return { ok: true, count: gone.length };
});

// ---- reel cover: Suggested · Choose frame · Upload image ----
const coverVideo = (item) => item?.media?.find((m) => m.type === 'video');
const setCover = (item, c) => {
  const meta = { ...item.meta };
  for (const k of ['cover', 'coverFile', 'coverSec', 'coverSource']) delete meta[k];
  return updateItem(item.id, { meta: c ? { ...meta, ...c } : meta });
};
// A carousel's second language (meta.translation, src/lib/meta.js `translated`): every image in `dir`, matched to the
// card's own slides by file name. { dir: null } takes it off.
on('POST', '/api/items/:id/translation', async ({ id }, req) => {
  const b = await readJson(req); const item = getItem(id);
  if (!item) return null;
  const meta = { ...item.meta };
  if (!b.dir) { delete meta.translation; return updateItem(id, { meta }); }
  if (!fs.existsSync(b.dir)) return { error: `No folder ${b.dir}` };
  const files = fs.readdirSync(b.dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f) && !f.startsWith('.')).sort();
  const media = [];
  for (const f of files) media.push(await probe(path.join(b.dir, f)));
  const missing = item.media.filter((m) => m.type === 'image' && !media.some((t) => t.name === m.name)).map((m) => m.name);
  meta.translation = { label: b.label || 'English', baseLabel: b.baseLabel || 'Français', dir: tidyPath(b.dir), media };
  log('claude', 'edited', `${meta.translation.label} version beside “${item.title}” (${media.length} slides${missing.length ? `, ${missing.length} with no match: ${missing.join(', ')}` : ''})`, id);
  return updateItem(id, { meta });
});
on('GET', '/api/items/:id/cover/suggested', async ({ id }) => {
  const item = getItem(id); const v = coverVideo(item);
  if (!v) return { error: 'This post has no video' };
  if (isDataless(v.path)) return { error: 'The video is still downloading from Drive. Try again in a minute.' };
  return { frames: await suggestedFrames(v.path, v.duration) };
});
// Pictures along one clip, for the strip in Trim
on('GET', '/api/items/:id/frames/:n', async ({ id, n }) => {
  const v = getItem(id)?.media[+n];
  if (v?.type !== 'video' || !fs.existsSync(v.path)) return { error: 'This post has no such clip' };
  if (isDataless(v.path)) return { error: 'The video is still downloading from Drive. Try again in a minute.' };
  return { frames: await stripFrames(v.path, v.duration) };
});
on('POST', '/api/items/:id/cover', async ({ id }, req) => {
  const item = getItem(id); const v = coverVideo(item);
  const b = await readJson(req);
  if (!v) return { error: 'This post has no video' };
  const sec = Math.min(Math.max(0, +b.sec || 0), (v.duration || 1) - 0.05);
  const key = crypto.createHash('sha1').update(v.path + (v.mtime || '')).digest('hex').slice(0, 12);
  const f = await grabFrame(v.path, sec, `${key}-${Math.round(sec * 1000)}`);
  log('owner', 'cover', `Cover for “${item.title}”: frame at ${sec.toFixed(1)} s`, id);
  return setCover(item, { cover: f.thumb, coverFile: f.full, coverSec: +sec.toFixed(3), coverSource: b.source === 'suggested' ? 'suggested' : 'frame' });
});
on('POST', '/api/items/:id/cover/upload', async ({ id }, req) => {
  const item = getItem(id);
  const name = fileName(path.basename(decodeURIComponent(req.headers['x-filename'] || 'cover.jpg')));
  const src = path.join(COVER_DIR, `${id}-upload-${Date.now()}-${name}`);
  if (!item) return null;
  let f;
  try { fs.writeFileSync(src, await readBody(req)); f = await coverFromImage(src, `${id}-upload-${Date.now()}`); }
  catch { return { error: `HQ can’t open “${name}” as a picture. Send a JPG, PNG or HEIC.` }; } finally { fs.rmSync(src, { force: true }); }
  log('owner', 'cover', `Cover for “${item.title}”: uploaded image`, id);
  return setCover(item, { cover: f.thumb, coverFile: f.full, coverSource: 'upload' });
});
on('DELETE', '/api/items/:id/cover', ({ id }) => setCover(getItem(id), null));
// The ONE cover image to send to Cook / Instagram / Facebook / TikTok (`hq cover <id>`).
// The owner's pick (meta.coverSource) if there is one; otherwise the exact frame HQ shows on the card
// (the video at min(1 s, a third of the way in), the same time as media.js thumbnail()).
// meta.cover on its own is never used: on old cards it was a stale frame from an earlier draft
// (a post once went out with one). ?video=<path> grabs that frame from the posting copy instead.
on('GET', '/api/items/:id/cover/post', async ({ id }, req) => postCover(getItem(id), new URL(req.url, 'http://x').searchParams.get('video')));
// Also used by cook.js send() for the cover it sends with a video.
async function postCover(item, alt) {
  const v = coverVideo(item);
  if (!item) return { error: 'No such post' };
  if (!v) return { error: 'This post has no video' };
  const m = item.meta || {};
  const file = alt || v.path;
  if (alt && !fs.existsSync(alt)) return { error: `No such file: ${alt}` };
  if (m.coverSource === 'upload') {
    if (!m.coverFile || !fs.existsSync(m.coverFile)) return { error: 'A cover was uploaded but its file is missing: upload it again in HQ' };
    return { file: m.coverFile, thumb: m.cover, source: 'The owner uploaded this cover in HQ' };
  }
  const picked = m.coverSource && m.coverSec != null;
  // No pick = the opening frame, the very first frame. It used to be 1 s, which on a fast cut is already shot 2.
  const sec = picked ? m.coverSec : 0;
  if (picked && !alt && m.coverFile && fs.existsSync(m.coverFile)) return { file: m.coverFile, thumb: m.cover, sec, source: `The owner picked the frame at ${sec.toFixed(1)} s in HQ` };
  if (isDataless(file)) return { error: 'The video is cloud-only in Drive: pass --video <the local posting copy>' };
  const st = fs.statSync(file);
  const key = crypto.createHash('sha1').update(file + st.mtimeMs).digest('hex').slice(0, 12);
  const f = await grabFrame(file, sec, `${key}-${Math.round(sec * 1000)}`);
  return { file: f.full, thumb: f.thumb, sec, source: picked ? `The owner picked the frame at ${sec.toFixed(1)} s in HQ` : `no cover picked: the opening frame at ${sec.toFixed(1)} s, the same one HQ shows on the card` };
}

// Edit text on a carousel slide (post viewer → Edit text): server/slidepages.js
on('GET', '/api/items/:id/pages', async ({ id }) => slidePages(id));
on('POST', '/api/items/:id/slides/:idx/edit', async ({ id, idx }, req) => editCardSlide(id, idx, await readJson(req), PORT));
// Edit with Claude on a carousel: the new slides waiting to be looked at (/media/<id>/e/<slide>), then Apply or Discard.
on('POST', '/api/items/:id/slides/apply', ({ id }) => applySlides(id, PORT));
on('DELETE', '/api/items/:id/slides/preview', ({ id }) => dropSlides(id));
on('POST', '/api/items/:id/slides/original', ({ id }) => restoreSlides(id));
// The owner's own picture on a slide that waits for one (a copied template).
on('POST', '/api/items/:id/slides/:idx/photo', async ({ id, idx }, req) => slidePhoto(id, idx, decodeURIComponent(req.headers['x-filename'] || 'photo.jpg'), await readBody(req)));

on('POST', '/api/items/:id/media', async ({ id }, req) => {
  let item = getItem(id);
  if (!item) { for await (const _ of req); return null; }
  const clip = String(req.headers['x-clip'] || '').slice(0, 60); // Film mode sends a clip again when the answer got lost
  const name = fileName(path.basename(decodeURIComponent(req.headers['x-filename'] || 'upload.bin')));
  let dir = item.source_dir && fs.existsSync(item.source_dir) && fs.statSync(item.source_dir).isDirectory() ? item.source_dir : null;
  const lib = getSetting('library_dir');
  // The house account's own posts get a folder in its Drive library folder; client posts keep attachments in the HQ's
  // uploads folder (their Drive 01 Weekly is imported by date, so files there would create a second post).
  if (!dir && item.client === IG.HOUSE && lib && fs.existsSync(lib)) {
    // Always a folder of its own: two posts with one title used to share a folder, and then each other's files.
    for (let n = 1; ; n++) { dir = path.join(lib, folderName(item.title) + (n > 1 ? ` ${n}` : '')); if (!fs.existsSync(dir)) break; }
    fs.mkdirSync(dir, { recursive: true });
    item = updateItem(id, { source_dir: dir });
  }
  if (!dir) { dir = path.join(UPLOAD_DIR, id); fs.mkdirSync(dir, { recursive: true }); }
  let dest = path.join(dir, name);
  if (fs.existsSync(dest)) dest = path.join(dir, `${Date.now()}-${name}`);
  await saveBody(req, dest);
  const m = await probe(dest);
  // Not a picture or video this Mac can open (an empty or half-saved file, a kind HQ doesn't know): refused, so a post never
  // carries a blank. A take filmed in HQ is kept whatever happens.
  if (!clip && !m.cloud && !(m.w > 0) && !m.thumb) { fs.rmSync(dest, { force: true }); return { error: `HQ can’t open “${name}”. Send a photo (JPG, PNG, HEIC) or a video (MP4, MOV).` }; }
  item = getItem(id); // the post as it is now: another file may have landed while this one was arriving
  if (!item) { fs.rmSync(dest, { force: true }); return null; }
  if (clip && item.media.some((x) => x.clip === clip)) { fs.rmSync(dest, { force: true }); return item; }
  if (clip) m.clip = clip;
  const media = [...item.media, m];
  const kind = item.media.length === 0 && item.stage === 'idea' ? (m.type === 'video' ? 'reel' : item.kind) : item.kind;
  log('owner', 'added', `Added ${m.type} to “${item.title}”`, id);
  return updateItem(id, { media, kind });
});
// A build re-rendered its slides in place (same paths): read every file again so the card's thumbnails, sizes and
// cache keys follow, English beside it too (meta.translation). Nothing is added or reordered.
// {files:[paths]}: the rebuild changed the slide list itself (a slide added or renamed): those files, in that order.
on('POST', '/api/items/:id/media/refresh', async ({ id }, req) => {
  const item = getItem(id);
  if (!item) return null;
  const files = (await readJson(req)).files?.map?.(tidyPath);
  const media = [];
  if (files?.length) {
    const gone = files.filter((f) => !fs.existsSync(f));
    if (gone.length) return { error: `Not on this computer: ${gone.map((f) => path.basename(f)).join(', ')}. Nothing changed.` }; // a missing file must never empty a card
    for (const f of files) media.push(await probe(f));
  }
  else for (const m of item.media) media.push(m.path && fs.existsSync(m.path) ? { ...m, ...(await probe(m.path)) } : m);
  const tr = item.meta?.translation;
  const patch = { media };
  if (tr?.media?.length) {
    const tmedia = [];
    for (const m of tr.media) tmedia.push(m.path && fs.existsSync(m.path) ? { ...m, ...(await probe(m.path)) } : m);
    patch.meta = { ...item.meta, translation: { ...tr, media: tmedia } };
  }
  log('claude', 'refreshed', `Read the slides of “${item.title}” again`, id);
  return updateItem(id, patch);
});
on('POST', '/api/items/:id/media/order', async ({ id }, req) => {
  const { order, paths } = await readJson(req);
  const item = getItem(id);
  if (!item) return null;
  // By file, not position: a slide added or removed on another screen meanwhile stays (at the end) or stays gone.
  const list = Array.isArray(paths) ? paths.map((x) => item.media.find((m) => m.path === x)) : Array.isArray(order) ? order.map((i) => item.media[i]) : null;
  if (!list) return { error: 'Send the slides in their new order' };
  const media = [...new Set(list.filter(Boolean))];
  return updateItem(id, { media: [...media, ...item.media.filter((m) => !media.includes(m))] });
});
// Keep one option slide (a cover, an end) and move the others in its group to _removed (never deleted); {undo: true}
// puts the last pick back, so approving options is quick.
on('POST', '/api/items/:id/media/pick', async ({ id }, req) => {
  const b = await readJson(req);
  const item = getItem(id);
  const meta = { ...(item.meta || {}) };
  const undo = [...(meta.optionUndo || [])];
  if (b.undo) {
    const last = undo.pop();
    if (!last) return { error: 'Nothing to undo' };
    const media = [...item.media];
    for (const r of [...last.removed].sort((a, z) => a.index - z.index)) {
      if (fs.existsSync(r.binPath) && !fs.existsSync(r.entry.path)) fs.renameSync(r.binPath, r.entry.path);
      media.splice(Math.min(r.index, media.length), 0, r.entry);
    }
    if (meta.coverOptions && last.coverOptions) meta.coverOptions = last.coverOptions;
    meta.optionUndo = undo;
    log('owner', 'edited', `Brought back the other options on “${item.title}”`, id);
    return updateItem(id, { media, meta });
  }
  const keep = +b.keep;
  const g = optionGroups(item.media).get(keep);
  if (!g) return { error: 'That slide has no other options' };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const removed = [];
  for (const i of g.members.filter((i) => i !== keep)) {
    const m = item.media[i];
    let binPath = null;
    if (m && fs.existsSync(m.path)) {
      const bin = removedDir(path.dirname(m.path));
      fs.mkdirSync(bin, { recursive: true });
      binPath = path.join(bin, fs.existsSync(path.join(bin, m.name)) ? `${path.parse(m.name).name} ${stamp}${path.extname(m.name)}` : m.name);
      fs.renameSync(m.path, binPath);
    }
    removed.push({ index: i, entry: m, binPath });
  }
  const kept = item.media[keep];
  const coverOptions = meta.coverOptions;
  if (coverOptions && g.label === 'Cover') meta.coverOptions = coverOptions.map((o) => ({ ...o, current: o.file === kept.name }));
  undo.push({ at: new Date().toISOString(), keep: kept.path, label: g.label, letter: g.letter, removed, coverOptions });
  meta.optionUndo = undo.slice(-10);
  log('owner', 'picked', `${g.label} option ${g.letter} kept on “${item.title}”`, id);
  return updateItem(id, { media: item.media.filter((_, i) => !removed.some((r) => r.index === i)), meta });
});
on('DELETE', '/api/items/:id/media/:idx', ({ id, idx }, req, url) => {
  const item = getItem(id);
  if (!item) return null;
  // The file the screen meant, wherever it is now: another device may have moved or removed one before it.
  const want = url.searchParams.get('path');
  if (want) idx = item.media.findIndex((x) => x.path === want);
  if (!item.media[+idx]) return { error: 'That file is already gone from this post' };
  if (['published', 'publishing'].includes(item.stage)) return { error: 'This post is already live' };
  const m = item.media[+idx];
  // Never delete the owner's files: move them to a _removed folder (outside a client's shared Drive folder: removedbin.js),
  // with a time stamp so an earlier removed file of the same name is never replaced. A file another card still uses
  // (a recycled or repurposed copy) stays where it is; it only leaves this card's list.
  let binPath = null;
  if (m && fs.existsSync(m.path) && !usedElsewhere(m.path, id)) {
    const bin = removedDir(path.dirname(m.path));
    fs.mkdirSync(bin, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    binPath = path.join(bin, `${path.parse(m.path).name} ${stamp}${path.extname(m.path)}`);
    fs.renameSync(m.path, binPath);
  }
  return updateItem(id, { media: item.media.filter((_, i) => i !== +idx), meta: goneMeta(item, +idx, binPath) });
});

// Cut slides from a carousel right in the post viewer, and bring them back. The file moves to _removed (never
// deleted); meta.removedSlides remembers where it sat. meta.xImages counts slides by number, so it follows every cut.
// The carousel's order as built: kept from the first cut on, so a slide put back lands in its own place.
const slideOrder = (item) => {
  const known = item.meta?.slideOrder || [];
  const gone = [...(item.meta?.removedSlides || []), ...(item.meta?.removedFiles || [])].map((r) => r.entry?.path).filter(Boolean);
  const all = known.length ? [...known] : [...item.media.map((x) => x.path)];
  // a slide added since: after the slide before it on the card
  item.media.forEach((x, k) => { if (!all.includes(x.path)) { const prev = item.media[k - 1]?.path; all.splice(prev ? all.indexOf(prev) + 1 : 0, 0, x.path); } });
  for (const g of gone) if (!all.includes(g)) all.push(g);
  return all;
};
const shiftX = (xi, from, by) => (Array.isArray(xi) ? xi.map((x) => (+x >= from ? +x + by : +x)) : xi);
// What the card remembers when file i leaves it, so it can come back to its place: pictures in removedSlides (the viewer
// shows those), videos in removedFiles (for Undo).
const goneMeta = (item, i, binPath) => {
  const meta = { ...(item.meta || {}) }, m = item.media[i], n = i + 1, xi = meta.xImages, inX = Array.isArray(xi) && xi.some((x) => +x === n);
  const row = { entry: m, binPath, index: i, after: item.media[i - 1]?.path || null, inX, at: new Date().toISOString() };
  meta.slideOrder = slideOrder(item);
  if (Array.isArray(xi)) meta.xImages = shiftX(xi.filter((x) => +x !== n), n + 1, -1);
  if (m.type === 'image') meta.removedSlides = [...(meta.removedSlides || []), row].slice(-40);
  else meta.removedFiles = [...(meta.removedFiles || []), row].slice(-10);
  return meta;
};
on('POST', '/api/items/:id/slides/remove', async ({ id }, req) => {
  const { index, path: want } = await readJson(req);
  const item = getItem(id);
  if (item.stage === 'published') return { error: 'This post is already live' };
  // By the slide's file, not only its position: a second quick tap must never cut the slide that moved into that place
  const i = want ? item.media.findIndex((x) => x.path === want) : +index, m = item.media[i];
  if (want && i < 0) return { error: 'That slide is already removed' };
  if (!m || m.type !== 'image') return { error: 'No such slide' };
  if (item.media.filter((x) => x.type === 'image').length < 2) return { error: 'That is the last slide' };
  let binPath = null;
  if (fs.existsSync(m.path) && !usedElsewhere(m.path, id)) { // a recycled copy still shows this slide: leave the file
    const bin = removedDir(path.dirname(m.path));
    fs.mkdirSync(bin, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    binPath = path.join(bin, `${path.parse(m.name || m.path).name} ${stamp}${path.extname(m.path)}`);
    fs.renameSync(m.path, binPath);
  }
  const meta = goneMeta(item, i, binPath);
  log('owner', 'edited', `Removed slide ${i + 1} from “${item.title}”`, id);
  return updateItem(id, { media: item.media.filter((_, k) => k !== i), meta });
});
on('POST', '/api/items/:id/slides/restore', async ({ id }, req) => {
  const { n, key } = await readJson(req);
  const item = getItem(id);
  if (item.stage === 'published') return { error: 'This post is already live' };
  const meta = { ...(item.meta || {}) };
  const from = key && (meta.removedFiles || []).some((x) => (x.binPath || x.entry?.path) === key) ? 'removedFiles' : 'removedSlides';
  const list = [...(meta[from] || [])];
  // By the removed file (key), not its place in the list: the list shifts after every put-back, so a quick second tap
  // could bring back a different slide
  const k = key ? list.findIndex((x) => (x.binPath || x.entry?.path) === key) : +n;
  const r = list[k];
  if (!r) return { error: key ? 'That slide is already back' : 'Nothing to bring back' };
  if (item.media.some((x) => x.path === r.entry.path)) { list.splice(k, 1); meta[from] = list; updateItem(id, { meta }); return { error: 'That slide is already in the post' }; }
  if (r.binPath && fs.existsSync(r.binPath) && !fs.existsSync(r.entry.path)) fs.renameSync(r.binPath, r.entry.path);
  if (!fs.existsSync(r.entry.path)) return { error: `The file is gone: ${r.binPath || r.entry.path}` };
  // Fresh size and time, so its picture address is its own (a slide added without them showed another slide's image)
  const fresh = await probe(r.entry.path, { force: true }).catch(() => null);
  if (fresh) r.entry = { ...r.entry, size: fresh.size, mtime: fresh.mtime, w: fresh.w || r.entry.w, h: fresh.h || r.entry.h };
  const media = [...item.media];
  // Back where it was in the carousel as built, even when the slide before it was cut too (otherwise a slide could
  // come back after the one that followed it)
  const order = slideOrder(item);
  const rank = (x) => { const k = order.indexOf(x.path); return k < 0 ? Infinity : k; };
  const mine = rank(r.entry);
  let at = mine === Infinity ? Math.min(r.index, media.length) : media.findIndex((x) => rank(x) > mine);
  if (at < 0) at = media.length;
  media.splice(at, 0, r.entry);
  meta.slideOrder = order;
  if (Array.isArray(meta.xImages)) {
    meta.xImages = shiftX(meta.xImages, at + 1, 1);
    if (r.inX) meta.xImages = [...meta.xImages, at + 1].sort((x, z) => x - z);
  }
  list.splice(k, 1);
  meta[from] = list;
  log('owner', 'edited', from === 'removedFiles' ? `Brought the video back on “${item.title}”` : `Brought slide ${at + 1} back on “${item.title}”`, id);
  return updateItem(id, { media, meta });
});

on('POST', '/api/items/:id/publish', async ({ id }, req) => {
  // Posting goes through Cook. With the owner's Cook API key pasted (Settings → Accounts → Cook), HQ sends it to Cook
  // itself (cook.js send: upload → public link → social.schedule / social.publish): meta.cook.status 'sending', then
  // 'sent' (or 'approve' when Cook wants its own OK, or 'failed' with Cook's reason). Without a key, Schedule / Post now
  // mark it 'waiting' and Claude sends it to Cook (`hq queue`, then social_schedule / social_publish), then sets 'sent'.
  // HQ's own Instagram-API publisher (publisher.js) only runs for meta.via === 'instagram', which nothing sets now.
  const b = await readJson(req);
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Publishing only happens from the HQ app, by the owner.' };
  if (getItem(id).meta?.videoEdit?.status === 'running') return { error: 'A new clip is still being made for this post. Schedule it when that’s done.' };
  const red = (await allChecks(getItem(id))).filter((c) => !c.ok && c.level === 'error');
  const item = getItem(id); // the checks took a moment: a second press, or an edit, may have landed meanwhile
  if (changedSince(item, b.seen)) return { error: CHANGED, changed: true };
  if (red.length) return { error: `Fix first: ${red.map((c) => c.label).join(' · ')}` };
  const shared = isShared(item.client), here = postsHere(item.client);
  if (!shared && !here) return { error: 'This space is shared. Sign in first (Settings → Account and sharing), so its posts don’t go out twice.' };
  if (shared && !can(spaceRow(item.client).role, 'manager')) return { error: 'Only the owner or a manager of this shared space can schedule posts.' };
  if (shared && !spaceRow(item.client).posting_device) return { error: 'No computer posts for this shared space yet. Its owner picks one in Settings → Account and sharing.' };
  if (here && postsByHand(item.client)) return { error: `${parseProfile(item.client)?.name || 'This space'} isn’t in Cook, so you post it by hand. Connect its accounts in Cook, then pick them in Settings → Accounts → Cook.` };
  const at = b.at || new Date().toISOString();
  // Whatever stage the card shows now, once Cook has it, sending again would post it twice.
  if (['sending', 'sent', 'approve'].includes(item.meta?.cook?.status) && !item.meta.cook.back) return { error: 'It’s already in Cook: change or cancel it there' };
  // A shared space: the computer that posts for it takes the post in the cloud first, then sends it (cloud.js sendWaiting).
  const direct = !shared && Cook.hasKey();
  const meta = { ...(item.meta || {}), via: 'cook', cook: { status: direct ? 'sending' : 'waiting', now: !b.at, asked: new Date().toISOString() }, approvedCaptions: { at: new Date().toISOString(), h: captionStamp(item.captions) } };
  updateItem(id, { stage: 'scheduled', scheduled_at: at, error: null, meta });
  const when = new Date(at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const how = shared ? `goes out from ${here ? 'this computer' : spaceRow(item.client).posting_name}` : direct ? 'HQ is sending it to Cook' : 'waiting for Claude to send it to Cook';
  log('owner', 'scheduled', b.at ? `Approved + scheduled “${item.title}” for ${when} · ${how}` : `Approved “${item.title}” to post now · ${how}`, id);
  if (shared) Cloud.kick();
  if (direct) Cook.send(id, { coverFile: async (it) => (await postCover(it))?.file || null }).catch(() => {});
  return getItem(id);
});

// "Check again" on a post in Cook: one read of Cook's list now, instead of at the next look (cook.js watchPosts).
on('POST', '/api/items/:id/cook/check', async ({ id }) => {
  try { await Cook.checkPosts(); } catch (e) { return { error: `Cook didn’t answer: ${e.message}` }; }
  return getItem(id);
});

on('GET', '/api/activity', (_, req, url) => activity({ limit: +(url.searchParams.get('limit') || 80) }));
on('POST', '/api/activity', async (_, req) => {
  const b = await readJson(req);
  if (typeof b.text !== 'string' || !b.text.trim()) return { error: 'Say what happened (text)' };
  log(String(b.actor || 'claude'), String(b.verb || 'note'), b.text, b.item_id ? String(b.item_id) : null, b.meta || null);
  return { ok: true };
});

// Inbox
on('GET', '/api/inbox', () => inboxList());
// The Inbox's own tools (server/inbox.js): platforms, bulk done, snooze, saved replies, Claude drafts, auto-reply rules
// (dry run until the owner switches one live), and reports.
on('GET', '/api/inbox/platforms', () => Inbox.inboxPlatforms());
on('POST', '/api/inbox/bulk', async (_, req) => { const b = (await readJson(req)) || {}; return Inbox.setDone(b.items, !!b.done); });
on('GET', '/api/inbox/replies', () => Inbox.savedReplies());
on('PUT', '/api/inbox/replies', async (_, req) => Inbox.setSavedReplies((await readJson(req))?.replies));
on('GET', '/api/inbox/rules', () => ({ rules: Inbox.listRules(), log: Inbox.autoLog(150) }));
on('POST', '/api/inbox/rules', async (_, req) => Inbox.saveRule(await readJson(req)));
on('POST', '/api/inbox/rules/try', async (_, req) => { const b = (await readJson(req)) || {}; return Inbox.tryRule(b.rule, String(b.text || ''), b.username); });
on('POST', '/api/inbox/rules/preview', async (_, req) => Inbox.previewRule((await readJson(req))?.rule));
on('PATCH', '/api/inbox/rules/:id', async ({ id }, req) => Inbox.saveRule(await readJson(req), id));
on('DELETE', '/api/inbox/rules/:id', ({ id }) => Inbox.deleteRule(id));
on('POST', '/api/inbox/rules/:id/live', async ({ id }, req) => Inbox.setLive(id, !!(await readJson(req))?.live, req));
on('GET', '/api/inbox/report', (_, req, url) => Inbox.report(url.searchParams.get('platform') || 'instagram', +(url.searchParams.get('days') || 30)));
on('POST', '/api/inbox/:type/:id/snooze', async ({ type, id }, req) => Inbox.setSnooze(type, id, (await readJson(req))?.until || null));
on('POST', '/api/inbox/:type/:id/draft', async ({ type, id }, req) => {
  try { return await Inbox.draftReply(type, id, (await readJson(req))?.ask); } catch (e) { return { error: e.message }; }
});
// Each conversation route serves Facebook rows from server/facebook.js (FB.owns), YouTube rows from server/youtube.js
// (YT.owns), LinkedIn Page rows from server/linkedin.js (LI.owns), client spaces' Instagram rows from server/igspaces.js
// (SP.owns) and the house Instagram rows as before.
on('GET', '/api/inbox/dm/:id', ({ id }) => FB.owns('dm', id) ? FB.thread(id) : SP.owns('dm', id) ? SP.thread(id) : ({
  thread: db.prepare('SELECT * FROM ig_threads WHERE id = ?').get(id),
  messages: db.prepare('SELECT * FROM ig_messages WHERE thread_id = ? ORDER BY created_time ASC').all(id).map((m) => ({ ...m, attachments: parse(m.attachments) })),
}));
on('GET', '/api/inbox/comment/:id', ({ id }) => FB.owns('comment', id) ? FB.comment(id) : YT.owns('comment', id) ? YT.comment(id) : GB.owns('comment', id) ? GB.comment(id) : LI.owns('comment', id) ? LI.comment(id) : SP.owns('comment', id) ? SP.comment(id) : ({
  comment: db.prepare('SELECT * FROM ig_comments WHERE id = ?').get(id),
  replies: db.prepare('SELECT * FROM ig_comments WHERE parent_id = ? ORDER BY timestamp ASC').all(id),
}));
on('POST', '/api/inbox/comment/:id/reply', async ({ id }, req) => {
  const { text } = await readJson(req);
  if (FB.owns('comment', id)) return FB.reply(id, text);
  if (YT.owns('comment', id)) return YT.reply(id, text);
  if (GB.owns('comment', id)) return GB.reply(id, text);
  if (LI.owns('comment', id)) return LI.reply(id, text);
  if (SP.owns('comment', id)) return SP.reply(id, text);
  const r = await IG.replyToComment(id, text);
  const c = db.prepare('SELECT * FROM ig_comments WHERE id = ?').get(id);
  db.prepare('INSERT OR IGNORE INTO ig_comments(id, media_id, parent_id, username, text, timestamp, mine, answered) VALUES(?,?,?,?,?,?,1,1)')
    .run(r.id, c?.media_id, id, getSetting('profile')?.username || 'me', text, now());
  db.prepare('UPDATE ig_comments SET answered = 1 WHERE id = ?').run(id);
  log('owner', 'replied', `Replied to @${c?.username}: “${text.slice(0, 60)}”`);
  changed('inbox');
  return { ok: true };
});
on('POST', '/api/inbox/comment/:id/hide', async ({ id }, req) => {
  const { hide } = await readJson(req);
  if (FB.owns('comment', id)) return FB.hide(id, !!hide);
  if (YT.owns('comment', id)) return YT.hide(id, !!hide);
  if (GB.owns('comment', id)) return GB.hide();
  if (LI.owns('comment', id)) return LI.hide();
  if (SP.owns('comment', id)) return SP.hide(id, !!hide);
  await IG.hideComment(id, !!hide);
  db.prepare('UPDATE ig_comments SET hidden = ? WHERE id = ?').run(hide ? 1 : 0, id);
  changed('inbox');
  return { ok: true };
});
on('DELETE', '/api/inbox/comment/:id', async ({ id }) => {
  if (FB.owns('comment', id)) return FB.remove(id);
  if (YT.owns('comment', id)) return YT.remove(id);
  if (GB.owns('comment', id)) return GB.remove();
  if (LI.owns('comment', id)) return LI.remove(id);
  if (SP.owns('comment', id)) return SP.remove(id);
  await IG.deleteComment(id);
  db.prepare('DELETE FROM ig_comments WHERE id = ? OR parent_id = ?').run(id, id);
  log('owner', 'deleted', 'Deleted a comment');
  changed('inbox');
  return { ok: true };
});
on('POST', '/api/inbox/:type/:id/done', async ({ type, id }, req) => {
  const { done } = await readJson(req);
  return Inbox.setDone([{ type, id }], !!done);
});
on('POST', '/api/inbox/dm/:id/send', async ({ id }, req) => {
  const { text } = await readJson(req);
  if (FB.owns('dm', id)) return FB.send(id, text);
  if (SP.owns('dm', id)) return SP.send(id, text);
  const t = db.prepare('SELECT * FROM ig_threads WHERE id = ?').get(id);
  const r = await IG.sendMessage(t.other_id, text);
  db.prepare('INSERT OR IGNORE INTO ig_messages(id, thread_id, from_id, text, created_time, mine) VALUES(?,?,?,?,?,1)').run(r.message_id || crypto.randomUUID(), id, env('IG_USER_ID'), text, now());
  db.prepare('UPDATE ig_threads SET last_text = ?, last_from_me = 1, updated_time = ? WHERE id = ?').run(text, now(), id);
  log('owner', 'replied', `DM to @${t.other_username}: “${text.slice(0, 60)}”`);
  changed('inbox');
  return { ok: true };
});

// Photo picks for new posts (server/photos.js, #/photos): Claude picks first, the owner taps yes/no.
on('GET', '/api/photos', () => listPhotoSets());
on('GET', '/api/photos/:id', ({ id }) => getPhotoSet(id));
on('POST', '/api/photos/:id/picks', async ({ id }, req) => savePicks(id, await readJson(req)));

// Swipe file (read-only library from scripts/swipe/) + "Make it like this"
on('GET', '/api/swipe', () => swipeHome());
on('GET', '/api/swipe/posts', (_, req, url) => swipePosts({ view: url.searchParams.get('view') || 'saves', q: url.searchParams.get('q') || '',
  group: url.searchParams.get('group') || '', by: url.searchParams.get('by') || '' }));
on('GET', '/api/swipe/accounts', () => swipeAccounts());
on('GET', '/api/swipe/post/:code', ({ code }) => swipePost(code) || { error: 'Not in Trending' });
on('GET', '/api/swipe/board', (_, req, url) => {
  const g = (k, d = '') => url.searchParams.get(k) ?? d;
  const b = swipeBoard({ file: g('file', 'clients'), sort: g('sort', 'top'), format: g('format'), days: +g('days', '365'), fit: g('fit'), group: g('group'),
    saved: g('saved') === '1', q: g('q'), hits: g('hits'), offset: +g('offset', '0'), limit: Math.min(+g('limit', '60'), 200) });
  for (const p of b.posts || []) p.formats = formatsOfPost(g('file', 'clients'), p.code);
  return b;
});
on('GET', '/api/swipe/made', () => madeFromSwipe());
// Copy this template (trendcopy.js): the card comes back at once and fills in as Claude studies the real post.
// {code, client, note?, post?}; post = {username, format, caption, thumb, x} for a post that isn't in the library.
on('POST', '/api/trending/copy', async (_, req) => { const b = await readJson(req); return copyTrend({ code: b.code, client: b.client, note: b.note, post: b.post, at: nextOpenDay(b.client || IG.HOUSE) }); });
// Saved keywords, and Instagram itself: posts about a keyword, any business account by handle, accounts by name (trendfind.js).
on('GET', '/api/trending/keywords', (_, req, url) => Find.keywords(url.searchParams.get('file')));
on('POST', '/api/trending/keywords', async (_, req) => Find.saveKeyword(await readJson(req)));
on('DELETE', '/api/trending/keywords', (_, req, url) => Find.dropKeyword({ file: url.searchParams.get('file'), q: url.searchParams.get('q') }));
on('GET', '/api/trending/posts', (_, req, url) => Find.searchPosts(url.searchParams.get('q'), { fresh: url.searchParams.get('fresh') === '1' }));
on('GET', '/api/trending/accounts', (_, req, url) => Find.findAccounts(url.searchParams.get('q'), { fresh: url.searchParams.get('fresh') === '1' }));
on('GET', '/api/trending/account', (_, req, url) => Find.lookup(url.searchParams.get('handle'), { fresh: url.searchParams.get('fresh') === '1' }));
on('GET', '/api/trending/watching', (_, req, url) => Find.watching(url.searchParams.get('handle')));
on('POST', '/api/trending/watch', async (_, req) => Find.watch(await readJson(req)));
on('POST', '/api/trending/unwatch', async (_, req) => Find.unwatch(await readJson(req)));
on('POST', '/api/items/:id/trendcopy', async ({ id }, req) => study(id, { note: String((await readJson(req)).note || '').slice(0, 1000) }));
on('POST', '/api/items/:id/trendcopy/undo', ({ id }) => undoStudy(id));
// Draw a carousel's slides from its script, in the space's own look (drawslides.js), and take them off again.
on('POST', '/api/items/:id/slides/draw', async ({ id }, req) => drawSlides(id, { note: (await readJson(req)).note }));
on('POST', '/api/items/:id/slides/draw/undo', ({ id }) => undoDraw(id));
// Formats and Looks (formats.js): the swipe file's repeatable ideas and visual styles, with our cards in each.
on('GET', '/api/swipe/formats', (_, req, url) => formatsBoard({ file: url.searchParams.get('file') || 'clients', clients: listClients() }));
on('GET', '/api/swipe/formats/:id', ({ id }, req, url) => formatDetail(id, { file: url.searchParams.get('file') || 'clients', clients: listClients(), kind: url.searchParams.get('kind') || '' }));
on('POST', '/api/swipe/formats/:id/make', async ({ id }, req) => { const b = await readJson(req); return makeFromFormat(id, { clients: b.clients || [], kind: b.kind || '', file: b.file || '', all: listClients() }); });
on('GET', '/api/remix', () => remixBoard(listClients()));
on('POST', '/api/remix/start', async (_, req) => { const b = await readJson(req); return startRemix(String(b.code || ''), { clients: b.clients || [], run: b.run, kind: b.kind, why: b.why }); });
on('POST', '/api/remix/:id/built', async ({ id }, req) => remixBuilt(id, await readJson(req)));
on('POST', '/api/remix/:id/yes', ({ id }) => remixYes(id));
on('POST', '/api/remix/:id/no', async ({ id }, req) => remixNo(id, (await readJson(req)).reason));
on('GET', '/api/swipe/looks', (_, req, url) => looksBoard({ clients: listClients(), client: url.searchParams.get('client') || '' }));
on('POST', '/api/items/:id/tag', async ({ id }, req) => tagCard(id, await readJson(req)));
// The numbers, the live treg balance and the Refresh button's state (swipestatus.js).
on('GET', '/api/swipe/stats', async (_, req, url) => ({
  ...swipeStats(url.searchParams.get('file') || 'clients'),
  treg: await tregBalance({ fresh: url.searchParams.get('fresh') === '1' }), refresh: await refreshState(), nightlyOn: NIGHTLY_ON, looks: loadLooks().length,
}));
on('POST', '/api/swipe/refresh', async () => { const r = await startRefresh(); return { refresh: r, treg: await tregBalance({ fresh: true }) }; });
// A reel plays inside HQ: download it once (swipevideo.js), then /swipe-videos/<code>.mp4 streams it.
on('POST', '/api/swipe/post/:code/video', ({ code }, _req, url) => videoState(code, { now: url.searchParams.get('now') === '1' }));
on('GET', '/api/swipe/board/accounts', (_, req, url) => swipeBoardAccounts({ file: url.searchParams.get('file') || 'clients', fit: url.searchParams.get('fit') || '' }));
// Make it for one or more clients: {clients: [...], kind, title, mode: 'claude' | 'idea', note}
on('POST', '/api/swipe/post/:code/make-many', async ({ code }, req) => {
  const b = await readJson(req);
  const known = new Set(listClients().map((x) => x.slug));
  const clients = (b.clients || []).filter((s) => known.has(s));
  if (!clients.length) return { error: 'Pick at least one client' };
  const made = makeFromSwipe(code, { clients, kind: b.kind, title: b.title, mode: b.mode === 'idea' ? 'idea' : 'claude', note: String(b.note || '').slice(0, 1000) });
  return { made: made.map((i) => ({ id: i.id, client: i.client, title: i.title, scheduled_at: i.scheduled_at })) };
});
on('POST', '/api/swipe/post/:code/make', async ({ code }, req) => {
  const b = await readJson(req);
  const c = listClients().find((x) => x.slug === b.client);
  if (!c) return { error: 'Pick a client' };
  const brief = briefFor(code, c.name, c.slug);
  if (!brief) return { error: 'Not in Trending' };
  const kind = ['reel', 'carousel', 'post', 'story'].includes(b.kind) ? b.kind : brief.post.format === 'image' ? 'post' : brief.post.format;
  const item = createItem({ title: String(b.title || '').trim() || `Like @${brief.post.username}`, kind, stage: 'idea', client: c.slug,
    notes: brief.text, created_by: 'owner', meta: { ref: { code, url: brief.post.url, username: brief.post.username, thumb: brief.post.thumb, x: brief.post.x } } });
  log('owner', 'created', `New idea from Trending: “${item.title}” (like @${brief.post.username})`, item.id);
  return item;
});

// Insights + Instagram feed
on('GET', '/api/insights', () => insights());
on('GET', '/api/items/:id/results', ({ id }) => { const item = getItem(id); return item ? resultsFor(item) : { error: 'That post is gone' }; });
on('GET', '/api/results', () => results()); // every account and post, for Insights
on('GET', '/api/ig/media', () => mediaRows().map((m) => ({ ...m, thumbnail_url: own(m.thumbnail_url), media_url: m.media_type === 'VIDEO' ? m.media_url : own(m.media_url) })));
on('GET', '/api/ig/limit', () => IG.publishingLimit());

// Sync + library
on('POST', '/api/sync', () => { syncAll({ full: true }); return { ok: true }; });
on('POST', '/api/library/scan', async () => scanLibrary());

// Settings + connection
on('GET', '/api/disk', () => ({ freeGB: +freeGB().toFixed(1) }));
// Song library (Drive, names only, nothing downloaded) + an optional ranking file (rankFile below).
on('GET', '/api/music', () => {
  const dir = musicDir();
  if (!dir) return { library: [], top: [], unknown: [], updated: null };
  const library = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.(mp3|m4a|wav|aac)$/i.test(f) && !/dryrun|hook-/i.test(f))
    .map((f) => f.replace(/\.(mp3|m4a|wav|aac)$/i, '').replace(/\s*\((Official|Lyric|Lyrics|Remaster|From|from|feat)[^)]*\)/g, '').replace(/\s+\d$/, '').replace(/_/g, ':').trim()).sort() : [];
  const rankFile = path.join(ROOT, '..', '..', 'docs', 'music-library.json');
  const rank = fs.existsSync(rankFile) ? JSON.parse(fs.readFileSync(rankFile, 'utf8')) : {};
  return { library, top: rank.top || [], unknown: rank.unknown_top || [], updated: rank.updated || null };
});
on('GET', '/api/settings', async () => ({
  settings: allSettings(), connected: IG.connected(), username: env('IG_USERNAME') || null,
  tokenExpires: env('IG_TOKEN_EXPIRES_AT') || null, hasApp: !!env('IG_APP_ID'),
  appId: env('IG_APP_ID') || null, host: await hostStatus(), redirectUri: `http://localhost:${PORT}/auth/instagram/callback`,
  syncStatus: getSetting('sync_status') || {}, syncedAt: getSetting('synced_at') || null,
  youtube: { configured: YT.configured(), connected: YT.connected(), channel: YT.channel(), redirectUri: `http://localhost:${PORT}/auth/youtube/callback` },
  // Google Business Profile reviews (server/gbp.js): YouTube's Google client, its own sign-in.
  google: { configured: GB.configured(), connected: GB.connected(), location: GB.location() },
  linkedin: { approved: LI.approved(), configured: LI.configured(), connected: LI.connected(), page: LI.page(), tokenExpires: LI.tokenExpires(), refresh: LI.hasRefresh(),
    callsToday: LI.callsToday(), redirectUri: `http://localhost:${PORT}/auth/linkedin/callback` },
  // The Page HQ reads with the house token (facebook.js), and Meta's app-wide budget (Settings → Accounts lights).
  facebook: { live: FB.live(), page: FB.pageName(), followers: FB.followers() },
  metaUsage: IG.appUsage(),
}));
// Phone alerts: this device's own switch, what they say, and one to try (push.js).
on('GET', '/api/push', () => Push.pushState());
on('POST', '/api/push', async (_, req) => Push.addDevice(await readJson(req)));
on('PATCH', '/api/push', async (_, req) => Push.setPrefs(await readJson(req)));
on('DELETE', '/api/push/:id', ({ id }) => Push.dropDevice(id));
on('POST', '/api/push/:id/test', ({ id }) => Push.testDevice(id));
on('PATCH', '/api/settings', async (_, req) => {
  const b = await readJson(req);
  const allowed = ['goal_posts_per_week', 'goal_bank_days', 'default_post_time', 'library_dir', 'handle', 'quick_replies'];
  for (const [k, v] of Object.entries(b)) if (allowed.includes(k)) setSetting(k, v);
  changed('settings');
  return allSettings();
});
on('POST', '/api/connect/token', async (_, req) => {
  const { token, client, reuse } = await readJson(req);
  const acct = client || IG.HOUSE;
  // One token can cover several Instagram accounts: pick the one that belongs to this client.
  const want = acct === IG.HOUSE ? getSetting('handle') : (listClients().find((c) => c.slug === acct)?.instagram || undefined);
  // `reuse`: a space whose Instagram the house's system-user token already manages connects with that token,
  // copied on the server; the page never sees it. Only for a client space and a graph.facebook.com house token.
  let t = String(token || '').trim();
  if (reuse) {
    if (acct === IG.HOUSE || !IG.isFacebookHost()) throw new Error('Reuse works for a client space when the house uses a system-user token');
    t = IG.token();
  }
  const profile = await IG.saveToken(t, null, acct, want);
  log('owner', 'connected', `Instagram connected: @${profile.username}${acct === IG.HOUSE ? '' : ` (${acct})`}`);
  if (acct === IG.HOUSE) syncAll({ full: true }); else syncClientFollowers();
  return { ok: true, username: profile.username };
});
on('POST', '/api/connect/app', async (_, req) => {
  const { appId, appSecret } = await readJson(req);
  writeEnv({ IG_APP_ID: String(appId || '').trim(), IG_APP_SECRET: String(appSecret || '').trim() });
  return { ok: true };
});
// YouTube: the owner's own Google Cloud OAuth client. The secret goes to .env and never back out.
on('POST', '/api/connect/youtube', async (_, req) => {
  const { clientId, clientSecret } = await readJson(req);
  return YT.saveClient(clientId, clientSecret);
});
// LinkedIn: the owner's own LinkedIn developer app (Community Management API). The secret goes to .env and never back out.
on('POST', '/api/connect/linkedin', async (_, req) => {
  const { clientId, clientSecret } = await readJson(req);
  return LI.saveClient(clientId, clientSecret);
});
on('POST', '/api/connect/linkedin/disconnect', async () => {
  const r = await LI.forget();
  log('owner', 'disconnected', 'LinkedIn disconnected');
  return r;
});
on('POST', '/api/connect/google/disconnect', async () => {
  const r = await GB.forget();
  log('owner', 'disconnected', 'Google Business Profile disconnected');
  return r;
});
// Backups (server/backup.js): a daily copy of hq.db and the config files in data/backups, newest 14 kept.
// Software Update (server/update.js). Only the owner's screen or `hq update` starts one.
on('GET', '/api/update', () => updateStatus());
on('POST', '/api/update/check', async () => { await lookForUpdate(); return updateStatus(); });
on('POST', '/api/update', (_, req) => startUpdate(req.headers['x-hq-ui'] === 'owner' ? 'owner' : 'claude'));
on('PATCH', '/api/update', async (_, req) => setAuto((await readJson(req)).auto));

// Logins and shared spaces (server/cloud.js). Reading is open to `hq`; everything that changes who's in is the owner's, from the app.
const mineOnly = (fn) => async (g, req) => (req.headers['x-hq-ui'] !== 'owner' ? { error: 'Only from the HQ app, by the owner.' } : fn(g, req.method === 'GET' ? {} : await readJson(req)));
on('GET', '/api/cloud', () => Cloud.status());
on('POST', '/api/cloud/signin', mineOnly((_, b) => Cloud.signIn(b)));
on('POST', '/api/cloud/signup', mineOnly((_, b) => Cloud.signUp(b)));
on('POST', '/api/cloud/newpassword', mineOnly((_, b) => Cloud.newPassword(b)));
on('POST', '/api/cloud/signout', mineOnly((_, b) => Cloud.signOut(b)));
on('POST', '/api/cloud/name', mineOnly((_, b) => Cloud.setName(b.name)));
on('POST', '/api/cloud/sync', async () => { await Cloud.cycle(); return Cloud.status(); });
on('POST', '/api/cloud/join', mineOnly((_, b) => Cloud.join(b.code)));
on('GET', '/api/cloud/admin', mineOnly(() => Cloud.admin()));
on('POST', '/api/cloud/admin/code', mineOnly((_, b) => Cloud.accountCode(b)));
on('POST', '/api/cloud/admin/reset', mineOnly((_, b) => Cloud.resetCode(b.person)));
on('DELETE', '/api/cloud/codes/:code', mineOnly((g) => Cloud.cancelCode(g.code)));
on('POST', '/api/cloud/spaces/:slug/share', mineOnly((g) => Cloud.share(g.slug)));
on('POST', '/api/cloud/spaces/:slug/unshare', mineOnly((g) => Cloud.unshare(g.slug)));
on('POST', '/api/cloud/spaces/:slug/posting', mineOnly((g) => Cloud.postFromHere(g.slug)));
on('GET', '/api/cloud/spaces/:slug/people', mineOnly((g) => Cloud.people(g.slug)));
on('POST', '/api/cloud/spaces/:slug/invite', mineOnly((g, b) => Cloud.invite(g.slug, b)));
on('POST', '/api/cloud/spaces/:slug/role', mineOnly((g, b) => Cloud.setRole(g.slug, b)));
on('POST', '/api/cloud/spaces/:slug/remove', mineOnly((g, b) => Cloud.remove(g.slug, b)));

on('GET', '/api/backups', () => backupStatus());
on('POST', '/api/backups', async (_, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  await backupNow('manual');
  return backupStatus();
});
// The Inbox report as a file. The Mac app has no downloads of its own, so HQ writes it next to the owner's posts and
// shows it in Finder. A second report from the same day gets its own name.
on('POST', '/api/reports/save', async (_, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  const b = await readJson(req), base = String(b.name || '').replace(/\.csv$/i, '').replace(/[^\w .-]+/g, '-').slice(0, 80).trim();
  if (!base || typeof b.text !== 'string' || !b.text.trim() || b.text.length > 5e6) return { error: 'That report is empty' };
  const dir = path.join(contentRoot(), 'Reports');
  fs.mkdirSync(dir, { recursive: true });
  let file = path.join(dir, `${base}.csv`);
  for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base} (${n}).csv`);
  fs.writeFileSync(file, b.text, { flag: 'wx' });
  if (b.show !== false) showFile(file);
  return { ok: true, file: path.basename(file) };
});
on('POST', '/api/backups/reveal', (_, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  return revealBackups();
});
// Cook: the owner's own Cook API key (server/cook.js). The key goes to .env and never back out.
on('GET', '/api/cook/status', (_, req, url) => Cook.status({ fresh: url.searchParams.get('fresh') === '1' }));
on('POST', '/api/cook/key', async (_, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  const r = Cook.saveKey((await readJson(req))?.key);
  if (r.error) return r;
  const s = await Cook.status({ fresh: true });
  log('owner', 'connected', s.ok ? 'Cook key saved: HQ sends approved posts to Cook itself' : `Cook key saved, but Cook turned it down: ${s.error}`);
  return s;
});
on('POST', '/api/cook/key/forget', (_, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  log('owner', 'disconnected', 'Cook key removed: approved posts wait for Claude to send them to Cook');
  return Cook.forgetKey();
});
on('PUT', '/api/cook/channel', async (_, req) => {
  if (req.headers['x-hq-ui'] !== 'owner') return { error: 'Only from the HQ app, by the owner.' };
  const b = (await readJson(req)) || {};
  let chs = [];
  if (b.accountId) { try { chs = await Cook.channels(); } catch (e) { return { error: e.message }; } }
  return Cook.setChannel(b.slug, b.platform, b.accountId || null, chs);
});
on('POST', '/api/connect/youtube/disconnect', async () => {
  const r = await YT.forget();
  log('owner', 'disconnected', 'YouTube disconnected');
  return r;
});
on('POST', '/api/connect/disconnect', async (_, req) => {
  const { client } = await readJson(req);
  IG.forget(client || IG.HOUSE);
  log('owner', 'disconnected', `Instagram disconnected${client && client !== IG.HOUSE ? ` (${client})` : ''}`);
  changed('settings');
  return { ok: true };
});

// ---------- server ----------
let oauthState = null;
// A post Cook has goes out as it was sent (platforms.js cookLocked): these change its files or words, or drop it from HQ.
const IN_COOK = 'It’s in Cook and will post as it is. Cancel it in Cook first, then change it here.';
const SENT_AS_IS = /^(DELETE \/api\/items\/[^/]+$|(POST|DELETE) \/api\/items\/[^/]+\/(media|cover|swap|bench|variants\/undo|video\/(edit|restore|apply)|slides\/(apply|original|remove|restore|\d+\/(edit|photo)))(\/|$))/;
let ytState = null;
let gbState = null; // Google Business Profile sign-in, which comes back on YouTube's registered redirect URI
let liState = null;
const server = http.createServer(async (req, res) => {
  let p = req.url;
  try {
    // Only the path and query are read from the URL; the Host is checked below and never used to build it.
    const url = new URL(req.url, 'http://localhost');
    try { p = decodeURIComponent(url.pathname); } catch { return send(res, 400, { error: 'That link isn’t valid' }); }
    // DNS rebinding / cross-site guard (config.js): every path answers only requests addressed to this Mac, and the
    // API only HQ's own pages, so a web page whose domain points at 127.0.0.1, or a form on another site, gets nothing.
    if (p.startsWith('/api/') ? !sameApp(req) : !hostIsThisMac(req)) return send(res, 403, { error: 'HQ only answers its own app, on this computer or your tailnet.' });
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      // Tell the window which UI build is live; after a rebuild + restart it sees a new one and reloads itself.
      try { res.write(`data: ${JSON.stringify({ what: 'hello', build: String(fs.statSync(path.join(DIST, 'index.html')).mtimeMs), files: pageFiles() })}\n\n`); } catch {}
      const fn = (what) => res.write(`data: ${JSON.stringify({ what, at: now() })}\n\n`);
      bus.on('change', fn); windows++;
      const ping = setInterval(() => res.write(': ping\n\n'), 25e3);
      req.on('close', () => { bus.off('change', fn); windows--; clearInterval(ping); });
      return;
    }
    if (p === '/auth/instagram/start') {
      oauthState = crypto.randomBytes(12).toString('hex');
      res.writeHead(302, { Location: IG.authorizeUrl(`http://localhost:${PORT}/auth/instagram/callback`, oauthState) });
      return res.end();
    }
    // YouTube sign-in. Google refuses sign-in inside app windows, so the Settings button opens this in the browser.
    if (p === '/auth/youtube/start') {
      if (!YT.configured()) { res.writeHead(302, { Location: '/#/settings/accounts?yt=noclient' }); return res.end(); }
      ytState = crypto.randomBytes(12).toString('hex');
      res.writeHead(302, { Location: YT.authorizeUrl(`http://localhost:${PORT}/auth/youtube/callback`, ytState) });
      return res.end();
    }
    // Google Business Profile sign-in. It reuses YouTube's Google client and redirect URI (the state says which).
    if (p === '/auth/google/start') {
      if (!GB.configured()) { res.writeHead(302, { Location: '/#/settings/accounts?gb=noclient' }); return res.end(); }
      gbState = crypto.randomBytes(12).toString('hex');
      res.writeHead(302, { Location: GB.authorizeUrl(`http://localhost:${PORT}/auth/youtube/callback`, gbState) });
      return res.end();
    }
    if (p === '/auth/youtube/callback' && gbState && url.searchParams.get('state') === gbState) {
      const code = url.searchParams.get('code');
      gbState = null;
      if (!code) { res.writeHead(302, { Location: '/#/settings/accounts?gb=denied' }); return res.end(); }
      try {
        const loc = await GB.exchangeCode(code, `http://localhost:${PORT}/auth/youtube/callback`);
        log('owner', 'connected', `Google Business Profile connected${loc?.title ? `: ${loc.title}` : ''}`);
        syncAll({ full: true });
        res.writeHead(302, { Location: '/#/settings/accounts?gb=connected' });
      } catch (e) {
        res.writeHead(302, { Location: `/#/settings/accounts?gb=error&msg=${encodeURIComponent(e.message.slice(0, 200))}` });
      }
      return res.end();
    }
    if (p === '/auth/youtube/callback') {
      const code = url.searchParams.get('code');
      const ok = code && ytState && url.searchParams.get('state') === ytState;
      ytState = null;
      if (!ok) { res.writeHead(302, { Location: '/#/settings/accounts?yt=denied' }); return res.end(); }
      try {
        const ch = await YT.exchangeCode(code, `http://localhost:${PORT}/auth/youtube/callback`);
        log('owner', 'connected', `YouTube connected: ${ch.title}`);
        syncAll({ full: true });
        res.writeHead(302, { Location: '/#/settings/accounts?yt=connected' });
      } catch (e) {
        res.writeHead(302, { Location: `/#/settings/accounts?yt=error&msg=${encodeURIComponent(e.message.slice(0, 200))}` });
      }
      return res.end();
    }
    // LinkedIn sign-in, in the browser like YouTube's.
    if (p === '/auth/linkedin/start') {
      if (!LI.configured()) { res.writeHead(302, { Location: '/#/settings/accounts?li=noclient' }); return res.end(); }
      liState = crypto.randomBytes(12).toString('hex');
      res.writeHead(302, { Location: LI.authorizeUrl(`http://localhost:${PORT}/auth/linkedin/callback`, liState) });
      return res.end();
    }
    if (p === '/auth/linkedin/callback') {
      const code = url.searchParams.get('code');
      const ok = code && liState && url.searchParams.get('state') === liState;
      const why = url.searchParams.get('error_description') || url.searchParams.get('error');
      liState = null;
      if (!ok) { res.writeHead(302, { Location: `/#/settings/accounts?li=${why ? `error&msg=${encodeURIComponent(why.slice(0, 200))}` : 'denied'}` }); return res.end(); }
      try {
        const pg = await LI.exchangeCode(code, `http://localhost:${PORT}/auth/linkedin/callback`);
        log('owner', 'connected', `LinkedIn connected: ${pg.name}`);
        syncAll({ full: true });
        res.writeHead(302, { Location: '/#/settings/accounts?li=connected' });
      } catch (e) {
        res.writeHead(302, { Location: `/#/settings/accounts?li=error&msg=${encodeURIComponent(e.message.slice(0, 200))}` });
      }
      return res.end();
    }
    if (p === '/auth/instagram/callback') {
      const code = url.searchParams.get('code');
      if (!code || url.searchParams.get('state') !== oauthState) { res.writeHead(302, { Location: '/#/settings/accounts?error=denied' }); return res.end(); }
      const profile = await IG.exchangeCode(code, `http://localhost:${PORT}/auth/instagram/callback`);
      log('owner', 'connected', `Instagram connected: @${profile.username}`);
      syncAll({ full: true });
      res.writeHead(302, { Location: '/#/settings/accounts?connected=1' });
      return res.end();
    }
    // The card's second creative (meta.extraMedia: e.g. a video for X + LinkedIn beside the carousel).
    // A version to compare against (meta.compare: e.g. a reel at saturation −20 beside the current export, side by side).
    const cm = p.match(/^\/media\/([^/]+)\/c$/);
    if (cm) return streamFile(req, res, getItem(cm[1])?.meta?.compare?.media?.path);
    const cn = p.match(/^\/media\/([^/]+)\/c\/(\d+)$/); // one of several versions (meta.compare.list)
    if (cn) return streamFile(req, res, getItem(cn[1])?.meta?.compare?.list?.[+cn[2]]?.media?.path);
    // A slide the owner cut from a carousel (meta.removedSlides[k]), to look at it big before putting it back
    const rm = p.match(/^\/media\/([^/]+)\/r\/(\d+)$/);
    if (rm) { const r = getItem(rm[1])?.meta?.removedSlides?.[+rm[2]]; return streamFile(req, res, r?.binPath && fs.existsSync(r.binPath) ? r.binPath : r?.entry?.path); }
    // The same slide in the other language (meta.translation.media[n]: the English beside the French)
    const tm = p.match(/^\/media\/([^/]+)\/t\/(\d+)$/);
    if (tm) return streamFile(req, res, getItem(tm[1])?.meta?.translation?.media?.[+tm[2]]?.path);
    const xm = p.match(/^\/media\/([^/]+)\/x\/(\d+)$/);
    if (xm) return streamFile(req, res, getItem(xm[1])?.meta?.extraMedia?.media?.[+xm[2]]?.path);
    // The new version Claude made, before Apply (server/videoedit.js)
    const em = p.match(/^\/media\/([^/]+)\/e$/);
    if (em) return streamFile(req, res, previewFile(em[1]));
    const es = p.match(/^\/media\/([^/]+)\/e\/([\w-]+)$/);
    if (es) return streamFile(req, res, previewSlide(es[1], es[2]));
    const media = p.match(/^\/media\/([^/]+)\/(\d+)$/);
    if (media) {
      const f = getItem(media[1])?.media[+media[2]]?.path;
      if (f && isDataless(f) && freeGB() < 5) { res.writeHead(507); return res.end(); }
      return streamFile(req, res, f);
    }
    if (p.startsWith('/pics/')) { // a post's own picture (ownpics.js), or on to where it came from
      const { file, link } = await ownPic(p);
      if (file) return streamFile(req, res, file, 'max-age=31536000, immutable');
      res.writeHead(link ? 302 : 404, { 'Cache-Control': 'no-store', ...(link ? { Location: link } : {}) });
      return res.end();
    }
    if (p.startsWith('/thumbs/')) return streamFile(req, res, path.join(THUMB_DIR, path.basename(p)), 'max-age=31536000, immutable');
    if (p.startsWith('/avatars/')) return streamFile(req, res, avatarPath(p), 'no-cache');
    if (p.startsWith('/brand/')) return streamFile(req, res, brandPath(p), 'no-cache');
    if (p.startsWith('/photo-thumbs/')) return streamFile(req, res, photoThumb(p), 'max-age=86400');
    if (p.startsWith('/stylepicks/')) return streamFile(req, res, stylePickFile(p), 'no-cache');
    if (p.startsWith('/videolab/')) return streamFile(req, res, labFile(p), 'no-cache');
    if (p.startsWith('/reelmaker/')) return streamFile(req, res, reelFile(p), 'no-cache');
    if (p.startsWith('/fonts/')) return streamFile(req, res, fontFile(p), 'max-age=86400');
    if (p.startsWith('/cardpages/')) return streamFile(req, res, cardPageFile(p), 'no-cache');
    if (p.startsWith('/swipe-thumbs/')) return streamFile(req, res, path.join(SWIPE_THUMBS, path.basename(p)), 'no-cache');
    if (p.startsWith('/swipe-ig/')) return streamCover(path.basename(decodeURIComponent(p), '.jpg'), res);
    if (p.startsWith('/trend-avatar/')) return Find.streamAvatar(path.basename(decodeURIComponent(p), '.jpg'), res);
    if (p.startsWith('/trend-pics/')) return streamFile(req, res, picFile(p), 'max-age=3600');
    if (p.startsWith('/swipe-videos/')) return streamFile(req, res, videoFile(path.basename(decodeURIComponent(p), '.mp4')), 'max-age=86400');
    if (p === '/app-icons/edits.png') {
      const out = path.join(ROOT, 'data', 'edits-icon.png');
      if (!fs.existsSync(out) && fs.existsSync(EDITS)) {
        const icns = path.join(EDITS, 'Contents/Resources/BaselMacAppIcon.icns');
        await new Promise((r) => execFile('sips', ['-s', 'format', 'png', '-Z', '128', icns, '--out', out], () => r()));
      }
      return streamFile(req, res, out, 'max-age=86400');
    }

    if (p.startsWith('/api/')) {
      for (const r of routes) {
        const m = r.method === req.method && p.match(r.re);
        if (!m) continue;
        // Every /api/items/:id/… route needs the post: a stale screen (post deleted elsewhere) gets a clear 404, not a crash.
        if (m.groups?.id && /^\/api\/items\/[^/]+\/./.test(p) && !getItem(m.groups.id)) return send(res, 404, { error: 'This post isn’t in HQ any more. It may have been deleted (see Settings → Data → Recently deleted).' });
        if (m.groups?.id && req.method !== 'GET' && SENT_AS_IS.test(`${req.method} ${p}`) && cookLocked(getItem(m.groups.id))) return send(res, 400, { error: IN_COOK });
        const out = await r.fn(m.groups || {}, req, url);
        if (out === null || out === undefined) return send(res, 404, { error: 'Not found' });
        // A post keeps why it failed in its own `error` field: that's a post to show, not a request that went wrong.
        return send(res, out.error && !(out.id && out.stage) ? 400 : 200, out);
      }
      return send(res, 404, { error: 'No such endpoint' });
    }

    // UI
    let file = path.join(DIST, p === '/' ? 'index.html' : p);
    // A build file that isn't there is a 404, never the page (which the browser would keep for a year as that file).
    if (p.startsWith('/assets/') && (!file.startsWith(DIST) || !fs.existsSync(file))) { res.writeHead(404, { 'Cache-Control': 'no-store' }); return res.end(); }
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    if (!fs.existsSync(file)) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('Run `npm run build` in app/hq first.'); }
    return sendUi(req, res, file, p.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache');
  } catch (e) {
    console.error(p, e);
    if (res.headersSent) { res.destroy(); return; } // a stream already started: answering again would throw
    // HQ's own slip (not something it says on purpose): the reason goes to the log, plain words to the screen.
    const slip = e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError || e.code === 'ERR_INVALID_ARG_TYPE' || e.code === 'ERR_SQLITE_ERROR';
    const said = slip ? 'Something went wrong in HQ, so that didn’t go through. Try again.' : e.code === 'ENOSPC' ? 'Your computer’s disk is full, so HQ couldn’t save that. Free some space and try again.'
      : e.code === 'ENOENT' ? 'A file this needs isn’t where it was. Look at the post again.' : e.message;
    send(res, e.status && e.status < 500 ? 400 : 500, { error: said, code: e.code || null });
  }
});

// Last line of defence: a stray rejection in a background job is logged instead of taking the whole app down.
process.on('unhandledRejection', (e) => { console.error('unhandled rejection', e); try { log('system', 'failed', `Background job error: ${String(e?.message || e).slice(0, 200)}`); } catch {} });

if (process.send) process.on('disconnect', () => process.exit(0)); // on a PC windows/serve.mjs runs HQ: when that ends, HQ does too
server.requestTimeout = 0; // a long take over a slow connection takes more than Node's 5 minutes; only this Mac and the tailnet can reach HQ
server.listen(PORT, '127.0.0.1', async () => {
  console.log(`${CONFIG.appName} → http://localhost:${PORT}`);
  if (process.env.HQ_TRIAL) return; // the updater's trial start (scripts/update.mjs): it only has to answer
  setSetting('server_started', now());
  // Recover anything stuck mid-publish from a previous run.
  for (const i of listItems().filter((x) => x.stage === 'publishing' && postsHere(x.client))) updateItem(i.id, { stage: 'failed', error: 'HQ restarted while publishing. Check Instagram before retrying.' });
  // A send to Cook runs in the background; if HQ stopped mid-send, the card would say "Sending to Cook" forever.
  for (const i of listItems().filter((x) => x.meta?.cook?.status === 'sending' && postsHere(x.client))) {
    updateItem(i.id, { stage: 'failed', error: 'HQ restarted while sending this to Cook. Check Cook before you schedule it again.', meta: { ...i.meta, cook: { ...i.meta.cook, status: 'failed', error: 'HQ restarted while sending' } } });
    log('system', 'failed', `HQ restarted while sending “${i.title}” to Cook: check Cook, then schedule it again`, i.id);
  }
  scanLibrary().catch((e) => console.error('library', e.message));
  scanAllClients().catch((e) => console.error('clients', e.message));
  setInterval(() => scanLibrary().catch(() => {}), 5 * 60e3);
  if (feature('edits')) setInterval(() => retryEditsRenames().catch(() => {}), 10 * 60e3);
  setInterval(() => scanAllClients().catch(() => {}), 10 * 60e3);
  setTimeout(() => syncClientFollowers().catch((e) => console.error('followers', e.message)), 8000);
  setInterval(() => syncClientFollowers().catch((e) => console.error('followers', e.message)), 60 * 60e3);
  startScheduler();
  startSync();
  Push.start({ byHand: postsByHand });
  startFirstCuts();
  // Posts in Cook: read how each one went and move its card to Live or Failed; then pull the new post's numbers.
  Cook.watchPosts(() => syncAll({ full: true }).catch(() => {}));
  // Inbox: auto-reply rules check new comments and DMs every minute (dry runs only log); the account snapshot runs
  // shortly after start and every 6 hours.
  setInterval(() => Inbox.runAutoRules().catch((e) => console.error('auto-replies', e.message)), 60e3);
  setTimeout(() => Inbox.snapshotAccount().catch(() => {}), 30e3);
  setInterval(() => Inbox.snapshotAccount().catch(() => {}), 6 * 3600e3);
  startUpdates(() => windows);
  Cloud.start({ windows: () => windows, cover: async (it) => (await postCover(it))?.file || null });
  startBackups((e) => { if (e) { console.error('backup', e.message); log('system', 'failed', `Daily backup failed: ${e.message}`); } });
  // Recently deleted: posts older than TRASH_DAYS go for good (with HQ's own copies of their files).
  const purge = () => { trimCovers().catch(() => {}); try { const g = purgeOldTrash(); if (g.length) log('system', 'deleted', `Cleared ${g.length} post${g.length === 1 ? '' : 's'} deleted over ${TRASH_DAYS} days ago`); } catch (e) { console.error('trash', e.message); } };
  setTimeout(purge, 90e3);
  setInterval(purge, 6 * 3600e3);
});
