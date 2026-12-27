// Cook's public API (https://trycook.ai/docs/api-reference): HQ sends the posts the owner approved to Cook itself,
// and Cook posts them. Nothing goes to Cook without the owner's Schedule / Post now in HQ (index.js /publish).
// The key is the owner's own Cook API key (Cook → Settings → Developer → API keys, an account key), pasted in
// HQ → Settings → Accounts → Cook. It lives in .env as COOK_API_KEY and is only ever sent to Cook.
// Which Cook channel each space's platform posts to: cook-accounts.json at the top of the HQ folder
// ({ clients: { <slug>: { accounts: { <platform>: { accountId, clientId, username } } } } }).
import fs from 'node:fs';
import path from './platform.js';
import { env, writeEnv, REPO } from './env.js';
import { getItem, listItems, updateItem, log } from './db.js';
import { isDataless } from './media.js';
import { planSettings } from './plan.js';
import { fullCaption } from '../src/lib/rules.js';
import { PLATFORM } from '../src/lib/platforms.js';
import { postsHere } from './shared.js';

const BASE = () => env('COOK_API_URL', 'https://in.trycook.ai/v1');
const MAP_FILE = path.join(REPO, 'cook-accounts.json');
export const hasKey = () => !!env('COOK_API_KEY');

function explain(status, msg) {
  if (/FEATURE_DISABLED|not enabled for your workspace/i.test(msg)) return 'Cook hasn’t switched social posting on for your workspace yet (it’s on a trial). Ask Cook to turn it on, then press Check again.';
  if (/no time ?zone/i.test(msg)) return 'Cook won’t schedule this yet: the client has no time zone saved in Cook. Once it’s saved there, press Schedule again.';
  if (status === 401) return 'Cook turned the key down: it was revoked, expired or mistyped. Make a new one in Cook and paste it here.';
  if (status === 402) return 'Cook needs a paid plan for this. Your workspace is on a trial.';
  if (status === 403) return `Cook refused it for this key (${msg}).`;
  return `Cook: ${msg}`;
}

export async function call(op, args = {}) {
  const key = env('COOK_API_KEY');
  if (!key) throw new Error('No Cook key yet: paste one in Settings → Accounts → Cook');
  let r;
  try {
    r = await fetch(BASE(), {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ op, args }),
      signal: AbortSignal.timeout(+env('COOK_TIMEOUT_MS', 120e3)),
    });
  } catch (err) {
    const never = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENETDOWN/.test(err?.cause?.code || '');
    const e = new Error(never ? 'HQ can’t reach Cook. Check this computer’s internet, then try again.' : 'Cook didn’t answer in time.');
    e.unsure = !never; // it left this Mac and no answer came back: Cook may have done it
    throw e;
  }
  let j = null;
  try { j = await r.json(); } catch {}
  if (!r.ok || !j?.ok) {
    const raw = String(j?.error?.message || j?.error || `HTTP ${r.status}`);
    const e = new Error(explain(r.status, raw));
    e.status = r.status; e.raw = raw; e.unsure = r.status >= 500;
    throw e;
  }
  // Cook can also turn a request down inside a successful reply: { ok: true, result: { ok: false, posted: 0, error } }.
  // Nothing was scheduled or posted then, so it's a failure here too (the card shows Cook's reason, not “In Cook”).
  if (j.result && j.result.ok === false) {
    const raw = String(j.result.error?.message || j.result.error || 'it didn’t say why');
    const e = new Error(explain(r.status, raw));
    e.status = r.status; e.raw = raw;
    throw e;
  }
  return j.result;
}

// ---------- which Cook channel each space posts to ----------
export function readMap() {
  try { return JSON.parse(fs.readFileSync(MAP_FILE, 'utf8')); } catch { return { clients: {} }; }
}
function writeMap(m) {
  m._note = 'Which Cook channel each space posts to, per platform (Settings → Accounts → Cook). Empty accounts = the owner posts that space by hand.';
  fs.writeFileSync(MAP_FILE, JSON.stringify(m, null, 2) + '\n');
}
const norm = (s) => String(s || '').toLowerCase().replace(/^@/, '').trim();
const slugify = (s) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// Cook's platform names → HQ's
function hqPlatform(p) {
  const x = norm(p).replace(/[^a-z]/g, '');
  if (x.startsWith('google') || x === 'gbp') return 'google';
  if (x === 'twitter') return 'x';
  return x;
}
const list = (r) => (Array.isArray(r) ? r : r?.channels || r?.items || r?.accounts || []);
export async function channels() {
  return list(await call('social.channels')).map((c) => ({
    accountId: String(c.accountId || c.id || ''), platform: hqPlatform(c.platform), username: c.username || c.handle || '',
    clientId: c.clientId || '', client: c.client?.name || c.client || '', timezone: c.timezone || c.client?.timezone || '', active: c.active !== false,
  })).filter((c) => c.accountId);
}

// The platforms each space sends to Cook (Plan settings: mode 'cook'), with the channel picked for each.
function cookPlatforms() {
  const acc = planSettings().accounts || {};
  const out = {};
  for (const [slug, ps] of Object.entries(acc)) {
    const want = Object.entries(ps).filter(([, a]) => a?.mode === 'cook').map(([p, a]) => ({ p, handle: norm(a.handle) }));
    if (want.length) out[slug] = want;
  }
  return out;
}

// Picks a channel only when it's certain: the handle in Plan settings, or the Cook client named like the space.
function autoMatch(chs) {
  const m = readMap();
  m.clients ||= {};
  let changed = false;
  for (const [slug, want] of Object.entries(cookPlatforms())) {
    const cur = (m.clients[slug] ||= { accounts: {} }).accounts ||= {};
    for (const { p, handle } of want) {
      if (cur[p]?.accountId && chs.some((c) => c.accountId === cur[p].accountId)) continue;
      const same = chs.filter((c) => c.platform === (p === 'linkedin_page' ? 'linkedin' : p));
      const hit = (handle && same.filter((c) => norm(c.username) === handle)) || [];
      const byClient = same.filter((c) => slugify(c.client) === slug);
      const pick = hit.length === 1 ? hit[0] : !handle && byClient.length === 1 ? byClient[0] : null;
      if (pick) { cur[p] = { accountId: pick.accountId, clientId: pick.clientId, username: pick.username }; changed = true; }
    }
  }
  if (changed) writeMap(m);
  return m;
}

export function setChannel(slug, platform, accountId, chs = []) {
  if (!slug || !platform) return { error: 'Which space and platform?' };
  const m = readMap();
  m.clients ||= {};
  const cur = (m.clients[slug] ||= { accounts: {} }).accounts ||= {};
  if (!accountId) delete cur[platform];
  else {
    const c = chs.find((x) => x.accountId === accountId);
    if (!c) return { error: 'That channel isn’t in Cook any more: reload' };
    cur[platform] = { accountId, clientId: c.clientId, username: c.username };
  }
  writeMap(m);
  cache = null;
  return { ok: true };
}

// ---------- status for Settings → Accounts → Cook ----------
let cache = null; // { at, v }
export async function status({ fresh = false } = {}) {
  if (!hasKey()) return { key: false, spaces: spacesView(readMap(), []) };
  if (!fresh && cache && Date.now() - cache.at < 5 * 60e3) return cache.v;
  const v = { key: true, checked: new Date().toISOString() };
  try {
    const c = await call('auth.context');
    Object.assign(v, { ok: true, role: c?.role || null, accountKey: c?.scopeKind === 'user', scopes: c?.scopes || null });
  } catch (e) {
    Object.assign(v, { ok: false, error: e.message, spaces: spacesView(readMap(), []) });
    cache = { at: Date.now(), v };
    return v;
  }
  let chs = [];
  try { chs = await channels(); v.social = true; } catch (e) { v.social = false; v.socialError = e.message; }
  v.channels = chs;
  v.spaces = spacesView(v.social ? autoMatch(chs) : readMap(), chs);
  cache = { at: Date.now(), v };
  return v;
}
function spacesView(m, chs) {
  return Object.entries(cookPlatforms()).map(([slug, want]) => ({
    slug,
    platforms: want.map(({ p }) => {
      const a = m.clients?.[slug]?.accounts?.[p];
      const c = a && chs.find((x) => x.accountId === a.accountId);
      return { p, accountId: a?.accountId || null, username: c?.username || a?.username || null, active: c ? c.active : null };
    }),
  }));
}

export function saveKey(key) {
  const k = String(key || '').trim();
  if (!k) return { error: 'Paste the key' };
  if (/\s/.test(k) || k.length < 20) return { error: 'That doesn’t look like a Cook key (they start with ck_)' };
  writeEnv({ COOK_API_KEY: k });
  cache = null;
  return { ok: true };
}
export function forgetKey() {
  writeEnv({ COOK_API_KEY: '' });
  cache = null;
  return { ok: true };
}

// ---------- sending a post ----------
const TYPES = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };

// One local file → Cook's drive → a public link the platforms can fetch (HQ itself is only on the tailnet).
async function upload(file, folder, title, clientId) {
  const name = path.basename(file);
  if (!fs.existsSync(file)) throw new Error(`The file ${name} is missing`);
  if (isDataless(file)) throw new Error(`${name} is only in the cloud in Drive: open it once so Drive downloads it, then try again`);
  const contentType = TYPES[path.extname(file).toLowerCase()];
  if (!contentType) throw new Error(`Cook can’t post a ${path.extname(file) || 'file without a type'} (${name})`);
  const buf = await fs.promises.readFile(file);
  const up = await call('drive.uploadStart', { name: name.replace(/[^\w.-]+/g, '-'), contentType, size: buf.length, folder });
  const put = await fetch(up.uploadUrl, { method: up.method || 'PUT', headers: up.headers || { 'content-type': contentType }, body: buf, signal: AbortSignal.timeout(20 * 60e3) });
  if (!put.ok) throw new Error(`Uploading ${name} to Cook failed (${put.status})`);
  await call('drive.uploadFinish', { path: up.path, size: buf.length, library: { title, type: 'content', ...(clientId ? { clientId } : {}) } });
  let st;
  try { st = await call('drive.stage', { drivePath: up.path }); } catch { st = await call('drive.stage', { drivePath: `/${up.path.replace(/^\//, '')}` }); }
  const url = typeof st === 'string' ? st : st?.url || st?.publicUrl || st?.mediaUrl || String(st?.text || '').match(/https:\/\/[^\s"'<>)]+/)?.[0];
  if (!url || !/^https:\/\//.test(url)) throw new Error(`Cook gave no public link for ${name}`);
  return url;
}

const sending = new Set();

// Called right after the owner's Schedule / Post now (index.js /publish). Runs in the background: the card shows
// “Sending to Cook” until it's in Cook, then “In Cook”, or “Failed” with Cook's reason.
// coverFile(item) → the one cover image (the owner's pick, else the card's opening frame), or null.
export async function send(id, { coverFile } = {}) {
  if (sending.has(id)) return;
  sending.add(id);
  const item = getItem(id);
  const done = (cook, extra = {}) => updateItem(id, { ...extra, meta: { ...(getItem(id).meta || {}), cook: { ...(getItem(id).meta?.cook || {}), ...cook } } });
  try {
    if (!item) throw new Error('No such post');
    if (!postsHere(item.client)) throw new Error('Another computer posts for this shared space');
    const settings = planSettings();
    const acc = settings.accounts?.[item.client] || {};
    const plats = (item.meta?.accounts?.length ? item.meta.accounts : Object.keys(acc)).filter((p) => acc[p]?.mode === 'cook');
    if (!plats.length) throw new Error('None of this post’s accounts post through Cook (Plan settings → accounts)');
    const map = readMap().clients?.[item.client]?.accounts || {};
    const missing = plats.filter((p) => !map[p]?.accountId);
    if (missing.length) throw new Error(`Pick the Cook channel for ${missing.join(', ')} in Settings → Accounts → Cook`);

    const media = (item.media || []).filter((m) => m.type === 'video' || m.type === 'image');
    if (!media.length) throw new Error('This post has no video or pictures');
    const video = media.find((m) => m.type === 'video');
    const files = video ? [video] : media.slice(0, 10);
    const folder = `hq-posts/${id}`;
    const owner = map[plats[0]].clientId;
    const urls = [];
    for (const f of files) urls.push(await upload(f.path, folder, item.title || id, owner));
    let coverUrl = null;
    if (video && coverFile) {
      try { const cf = await coverFile(item); if (cf) coverUrl = await upload(cf, folder, `${item.title || id} cover`, owner); } catch {}
    }

    const at = item.scheduled_at ? Date.parse(item.scheduled_at) : 0;
    const now = !!item.meta?.cook?.now || !at || at < Date.now() + 3 * 60e3;
    const byClient = {};
    for (const p of plats) {
      const ch = map[p];
      const post = { content: fullCaption(item, p, settings), accountIds: [ch.accountId], mediaUrls: urls };
      if (!now) post.scheduledFor = new Date(at).toISOString();
      if (['instagram', 'facebook'].includes(p)) post.format = video ? 'reel' : 'post';
      if (video && coverUrl && ['instagram', 'facebook', 'tiktok'].includes(p)) post.coverUrl = coverUrl;
      if (p === 'youtube') post.title = String(item.meta?.variants?.youtube?.title || item.title || '').slice(0, 100);
      (byClient[ch.clientId] ||= []).push(post);
    }
    const results = [];
    for (const [clientId, posts] of Object.entries(byClient)) {
      const from = Date.now();
      try { results.push(await call(now ? 'social.publish' : 'social.schedule', { clientId, posts })); }
      catch (e) {
        if (!e.unsure) throw e;
        // No answer: look in Cook's own list before calling it failed, or Schedule again would post it twice.
        const there = await arrived(item, plats.filter((p) => map[p].clientId === clientId), map, settings, from);
        if (there === null) throw new Error('Cook didn’t answer, so this may already be in there. Look in Cook before you press Schedule again.');
        if (!there.length) throw new Error('Cook didn’t answer, and this post isn’t in its list. Press Schedule to try again.');
        results.push({ postIds: there.map((r) => r.postId).filter(Boolean), status: there[0].status });
      }
    }

    const pending = results.some((r) => r?.pendingApproval || r?.approvalId || /approv/i.test(String(r?.status || '')));
    const postIds = results.flatMap((r) => r?.postIds || (r?.postId ? [r.postId] : []));
    const url = results.map((r) => r?.url).find(Boolean) || null;
    done({ status: pending ? 'approve' : 'sent', platforms: plats, postIds, url, sent: new Date().toISOString(), by: 'hq', error: null }, { error: null });
    const when = now ? 'to post now' : `for ${new Date(at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
    log('system', 'scheduled', `Sent “${item.title}” to Cook ${when} (${plats.map((p) => PLATFORM[p]?.label || p).join(', ')})${pending ? ' · approve it in Cook' : ''}`, id);
  } catch (e) {
    const msg = e.message || String(e);
    try { done({ status: 'failed', error: msg, tried: new Date().toISOString() }, { stage: 'failed', error: msg }); } catch {}
    log('system', 'failed', `Couldn’t send “${item?.title || id}” to Cook: ${msg}`, id);
  } finally {
    sending.delete(id);
  }
}

// Cook took too long to answer: is the post in its list? Its rows for this post, [] when it isn't there, null when HQ can't tell.
async function arrived(item, plats, map, settings, from) {
  const mine = { ...item, meta: { ...item.meta, cook: { ...(item.meta?.cook || {}), ids: {}, sent: new Date(from).toISOString() } } };
  let looked = false;
  for (const wait of env('COOK_TIMEOUT_MS') ? [50, 50] : [5e3, 15e3, 30e3]) {
    await new Promise((r) => setTimeout(r, wait));
    try {
      const rows = list(await call('social.posts', { limit: 50 })).filter((r) => ms(r.createdAt) >= from - 60e3 && !/cancel|delet|archiv/i.test(r.status || ''));
      looked = true;
      const found = plats.map((p) => rowFor(mine, p, rows, String(map[p].accountId), settings)).filter(Boolean);
      if (found.length) return found;
    } catch { /* still not answering */ }
  }
  return looked ? [] : null;
}

// ---------- did it post? ----------
// Cook keeps the outcome of every post (social.posts, read only): each channel goes pending → published or failed, with
// its live link. HQ reads that list and moves the card itself: Live with every platform's link, or Failed with the
// reason. It only ever reads here: nothing is posted, moved or cancelled in Cook.
// meta.cook.ids = { <platform>: Cook's post id }; meta.cook.live = { <platform>: { status: 'waiting'|'posted'|'failed', url, error } }.
const words = (s) => String(s || '').replace(/(…|\.\.\.)\s*$/, '').replace(/\s+/g, ' ').trim();
const POSTED = /^(published|posted|success|succeeded|live|completed?|done)$/i;
const FAILED = /fail|error|reject/i;
const ms = (v) => (typeof v === 'number' ? v : Date.parse(v || 0) || 0);
const WAIT_MS = 20 * 60e3; // one platform is out and another still hasn't answered: the card goes Live, the rest is still followed

// Cook's row for one platform of this post: by id once known, else the row made as HQ sent it, on that channel, with those words.
function rowFor(item, p, rows, accountId, settings) {
  const id = item.meta.cook.ids?.[p];
  if (id) return rows.find((r) => r.postId === id) || null;
  const sent = ms(item.meta.cook.sent || item.meta.cook.asked);
  const mine = words(fullCaption(item, p, settings));
  return rows
    .filter((r) => (r.platforms || []).some((x) => String(x.accountId) === accountId) && Math.abs(ms(r.createdAt) - sent) < 10 * 60e3)
    .filter((r) => { const c = words(r.content); return c ? mine.startsWith(c) : !mine; })
    .sort((a, b) => Math.abs(ms(a.createdAt) - sent) - Math.abs(ms(b.createdAt) - sent))[0] || null;
}
function outcome(row, accountId) {
  const x = (row.platforms || []).find((y) => String(y.accountId) === accountId) || {};
  const st = String(x.status || row.status || '');
  const status = POSTED.test(st) ? 'posted' : FAILED.test(st) ? 'failed' : 'waiting';
  const why = x.error?.message || x.error || x.errorMessage || row.error?.message || row.error || null;
  return { status, url: /^https?:\/\//.test(x.url || '') ? x.url : null, ref: x.platformPostId ? String(x.platformPostId) : null,
    ...(status === 'failed' ? { error: String(why || 'Cook didn’t say why').slice(0, 300) } : {}) };
}

// The posts to ask about: in Cook and not live yet, or live with a platform still to answer (for two days).
export function watched(items = listItems()) {
  return items.filter((i) => postsHere(i.client) && ['sent', 'approve'].includes(i.meta?.cook?.status) && i.meta.cook.platforms?.length && (
    i.stage === 'scheduled'
    || (i.stage === 'published' && i.published_at && Date.now() - Date.parse(i.published_at) < 48 * 3600e3
      && Object.values(i.meta.cook.live || {}).some((x) => x.status === 'waiting'))));
}

// One read of Cook's list, applied to every watched post. Returns the ids that went live just now.
export async function checkPosts() {
  const items = watched();
  if (!items.length || !hasKey()) return [];
  const rows = list(await call('social.posts', { limit: 50 }));
  const settings = planSettings();
  const map = readMap().clients || {};
  const went = [];
  // A post that isn't in the list is gone only if the list goes back far enough to have held it (newest first, 50 at most).
  const oldest = Math.min(...rows.map((r) => ms(r.createdAt) || Infinity));
  const covers = (t) => rows.length < 50 || oldest < t;
  for (const { id } of items) {
    const item = getItem(id); // as it is now, the call took a moment
    if (!item || !watched([item]).length) continue;
    const cook = item.meta.cook, plats = cook.platforms;
    const ids = { ...(cook.ids || {}) }, live = { ...(cook.live || {}) };
    let row = null, gone = 0, unlisted = 0, waitsOk = false;
    for (const p of plats) {
      const accountId = String(map[item.client]?.accounts?.[p]?.accountId || '');
      if (!accountId || ['posted', 'failed'].includes(live[p]?.status)) continue;
      const r = rowFor(item, p, rows, accountId, settings);
      if (!r || /cancel|delet|archiv/i.test(r.status || '')) { if (r) gone++; else if (ids[p] && covers(ms(cook.sent))) { gone++; unlisted++; } continue; }
      row ||= r;
      if (/draft|approv/i.test(r.status || '')) waitsOk = true;
      ids[p] = r.postId;
      live[p] = outcome(r, accountId);
    }
    const all = plats.map((p) => live[p] || { status: 'waiting' });
    const posted = plats.filter((p) => live[p]?.status === 'posted'), failed = plats.filter((p) => live[p]?.status === 'failed');
    const settled = posted.length + failed.length === plats.length;
    const next = { ...cook, ids, live, missing: gone ? cook.missing || new Date().toISOString() : undefined,
      // Cancelled there on every platform: HQ's to change again. Missing without a word from Cook counts from the second
      // look on, and never from an empty list: unlocked by mistake, the post could be sent twice.
      back: item.stage === 'scheduled' && gone === plats.length && (!unlisted || (rows.length > 0 && !!cook.missing)) ? true : undefined };
    if (cook.status === 'approve' && row && !waitsOk) next.status = 'sent'; // the owner said yes in Cook
    const patch = {};
    const meta = { ...item.meta, cook: next };
    const due = cook.now ? Date.parse(cook.sent) : Date.parse(item.scheduled_at);
    const label = (ps) => ps.map((p) => PLATFORM[p]?.label || p).join(', ');
    if (item.stage === 'scheduled' && posted.length && (settled || Date.now() - due > WAIT_MS)) {
      meta.posts = { ...(item.meta.posts || {}), ...Object.fromEntries(posted.filter((p) => live[p].url).map((p) => [p, live[p].url])) };
      meta.postedVia = 'Cook';
      const ref = live.instagram?.ref;
      Object.assign(patch, { stage: 'published', published_at: new Date(Math.min(due, Date.now())).toISOString(), permalink: meta.posts.instagram || Object.values(meta.posts)[0] || null,
        ...(ref && /^\d{10,}$/.test(ref) ? { ig_media_id: ref } : {}), error: null });
      went.push(id);
    } else if (item.stage === 'scheduled' && settled && failed.length) {
      const why = live[failed[0]].error;
      next.status = 'failed'; next.error = why;
      Object.assign(patch, { stage: 'failed', error: `It didn’t post. Cook says: ${why}` });
    } else if (item.stage === 'published' && posted.length) {
      meta.posts = { ...(item.meta.posts || {}), ...Object.fromEntries(posted.filter((p) => live[p].url).map((p) => [p, live[p].url])) };
      if (!item.permalink && Object.keys(meta.posts).length) patch.permalink = meta.posts.instagram || Object.values(meta.posts)[0];
    } else if (item.stage === 'scheduled' && row?.scheduledFor && !cook.now && all.every((x) => x.status === 'waiting') && Math.abs(Date.parse(row.scheduledFor) - Date.parse(item.scheduled_at)) >= 60e3) {
      patch.scheduled_at = new Date(row.scheduledFor).toISOString(); // moved in Cook: HQ's calendar follows
      log('system', 'scheduled', `“${item.title}” was moved in Cook to ${new Date(row.scheduledFor).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, id);
    }
    if (!Object.keys(patch).length && JSON.stringify(meta) === JSON.stringify(item.meta)) continue;
    updateItem(id, { ...patch, meta });
    if (patch.stage === 'published') log('system', 'published', `“${item.title}” is live on ${label(posted)}`, id, { permalink: patch.permalink });
    if (patch.stage === 'failed') log('system', 'failed', `“${item.title}” didn’t post: ${next.error}`, id);
    const late = failed.filter((p) => cook.live?.[p]?.status !== 'failed');
    if (patch.stage !== 'failed' && late.length) log('system', 'failed', `“${item.title}” didn’t post on ${label(late)}: ${live[late[0]].error}`, id);
  }
  return went;
}

// Every minute around a post's time, every 15 minutes for the rest of its day, every half hour while it waits.
let askedAt = 0, asking = false;
export function watchPosts(onLive = () => {}) {
  const tick = async () => {
    if (asking || !hasKey()) return;
    const items = watched();
    if (!items.length) return;
    const gaps = items.map((i) => {
      const late = Date.now() - (i.meta.cook.now ? Date.parse(i.meta.cook.sent) : Date.parse(i.scheduled_at));
      if (!Object.keys(i.meta.cook.ids || {}).length && Date.now() - Date.parse(i.meta.cook.sent) < 10 * 60e3) return 0; // just sent: learn its ids
      return late > -60e3 && late < 3 * 3600e3 ? 0 : late >= 3 * 3600e3 ? 15 : 30;
    });
    if (Date.now() - askedAt < Math.min(...gaps) * 60e3) return;
    asking = true; askedAt = Date.now();
    try { const went = await checkPosts(); if (went.length) onLive(went); }
    catch (e) { console.error('cook posts', e.message); }
    finally { asking = false; }
  };
  setTimeout(tick, 20e3);
  setInterval(tick, 60e3);
}
