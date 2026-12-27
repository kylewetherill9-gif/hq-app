// Logins and shared spaces (the database side is cloud/schema.sql). HQ keeps working on its own database, with or without
// a connection: this file carries changes to the cloud and back.
//   · each field of a post is merged by itself. Two people on the same field: the first to save wins, and the other's
//     words are kept in Updates.
//   · files go up once, by their fingerprint, and come down in the background.
//   · posts go out from the one computer picked for that space. It takes a post in the cloud before it sends it, so two
//     computers can't both send it.
import fs from 'node:fs';
import os from 'node:os';
import path from './platform.js';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ROOT, REPO, DATA_DIR, env, writeEnv } from './env.js';
import { db, bus, getItem, listItems, createItem, updateItem, trashItem, purgeTrash, getSetting, setSetting, log, changed, newId } from './db.js';
import { SHARED_DIR, deviceId, spaceRow, can, flatten, unflatten, same, steady, fromCloud } from './shared.js';
import { probe, FFMPEG, VIDEO_EXT, freeGB } from './media.js';
import { parseProfile, slugify, listClients } from './clients.js';
import { planSettings, patchPlanSettings } from './plan.js';
import * as Cook from './cook.js';

const run = promisify(execFile);
const CLOUD = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'cloud.json'), 'utf8')); } catch { return {}; } })();
const URL_ = process.env.HQ_CLOUD_URL || CLOUD.url, KEY = process.env.HQ_CLOUD_KEY || CLOUD.key;
const MAX = +process.env.HQ_CLOUD_MAX || 48e6; // the cloud takes files up to 50 MB; a longer video goes up as a smaller copy
const FRESH = 14 * 864e5; // files of posts that went out longer ago aren't shared any more
const TOKEN = 'HQ_CLOUD_REFRESH';
let state = { problem: null, at: null, note: null };

// ---------- the connection ----------
class Refused extends Error { constructor(m) { super(m); this.status = 400; this.refused = true; } } // the cloud said no, in words for the owner
class Away extends Error { constructor() { super('HQ can’t reach the cloud right now. Your changes are kept here and go up when it answers.'); this.status = 400; this.away = true; } }
class SignedOut extends Error { constructor() { super('Sign in again: this login has ended.'); this.status = 400; } }

let access = null, until = 0, refreshing = null;
async function reach(url, opts = {}, timeout = 30e3) {
  let r;
  try { r = await fetch(URL_ + url, { ...opts, signal: AbortSignal.timeout(timeout) }); } catch { throw new Away(); }
  if (r.status >= 500) { await r.body?.cancel(); throw new Away(); }
  return r;
}
function keep(s) {
  access = s.access_token; until = Date.now() + (s.expires_in - 60) * 1000;
  writeEnv({ [TOKEN]: s.refresh_token });
}
async function token() {
  if (access && Date.now() < until) return access;
  return (refreshing ||= (async () => {
    const t = env(TOKEN);
    if (!t) throw new SignedOut();
    const r = await reach('/auth/v1/token?grant_type=refresh_token', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: t }) });
    if (r.status === 429) throw new Away();
    if (!r.ok) { access = null; writeEnv({ [TOKEN]: null }); setSetting('cloud_ended', true); changed('cloud'); throw new SignedOut(); }
    keep(await r.json());
    return access;
  })().finally(() => { refreshing = null; }));
}
async function authed(url, opts = {}, timeout) {
  for (let again = false; ; again = true) {
    const r = await reach(url, { ...opts, headers: { apikey: KEY, ...(opts.headers || {}), Authorization: `Bearer ${await token()}` } }, timeout);
    if (r.status !== 401 || again) return r;
    until = 0; // this computer's clock may be off: ask for a new one once
  }
}
async function rpc(name, args = {}) {
  const r = await authed(`/rest/v1/rpc/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  const text = await r.text(), data = text ? JSON.parse(text) : null;
  if (r.ok) return data;
  if (data?.code === 'P0001') throw new Refused(data.message);
  throw new Error(`The cloud answered: ${data?.message || r.status}`);
}
async function account(body) {
  const r = await reach('/functions/v1/account', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch((e) => { throw e.away ? new Refused('HQ can’t reach the cloud. Check the internet connection and try again.') : e; });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Refused(d.error || 'That didn’t work. Try again.');
}

// ---------- signing in and out ----------
export const user = () => getSetting('cloud_user') || null;
const signedIn = () => !!user() && !!env(TOKEN);
if (!deviceId()) setSetting('cloud_device', crypto.randomUUID());
const DEVICE = deviceId();
const deviceName = () => os.hostname().replace(/\.local$/, '').replaceAll('-', ' ').slice(0, 80);

async function password(email, pass) {
  const r = await reach('/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: String(email || '').trim(), password: String(pass || '') }) })
    .catch(() => { throw new Refused('HQ can’t reach the cloud. Check the internet connection and try again.'); });
  if (r.status === 429) throw new Refused('Too many tries. Wait a minute and try again.');
  if (!r.ok) throw new Refused('That email and password don’t go together.');
  return r.json();
}
export async function signIn({ email, password: pass, code } = {}) {
  if (signedIn()) await signOut();
  const s = await password(email, pass);
  const before = user(); // whose login ended here, if it wasn't signed out
  keep(s);
  let me;
  try { me = await rpc('hq_me'); } catch (e) { access = null; writeEnv({ [TOKEN]: null }); throw e.refused ? new Refused('This login has no HQ account. Make one with an invite code.') : e; }
  if (before && before.id !== me.id) for (const x of rows()) letGo(x);
  setSetting('cloud_user', me); setSetting('cloud_ended', false);
  if (code) await join(code).catch((e) => { state.note = e.message; });
  log('owner', 'note', `Signed in as ${me.name}`);
  await cycle();
  changed('cloud');
  return status();
}
export async function signUp(b = {}) {
  await account({ do: 'signup', code: b.code, email: b.email, name: b.name, password: b.password });
  return signIn({ email: b.email, password: b.password }); // the code is used up by now
}
export async function newPassword(b = {}) {
  await account({ do: 'reset', code: b.code, email: b.email, password: b.password });
  return signIn({ email: b.email, password: b.password });
}
// Signing out takes the spaces others shared with you off this computer (they're back when you sign in). Spaces this
// computer shared, and everything that isn't shared, stay.
export async function signOut({ force = false } = {}) {
  if (signedIn()) {
    const left = await cycle().then(() => waiting(), () => waiting());
    if (left && !force) return { error: `${left} change${left === 1 ? ' hasn’t' : 's haven’t'} reached the cloud yet. Wait until HQ is online again, or sign out anyway and lose ${left === 1 ? 'it' : 'them'}.`, waiting: left };
    await authed('/auth/v1/logout?scope=local', { method: 'POST' }).catch(() => {});
  }
  access = null; until = 0;
  writeEnv({ [TOKEN]: null });
  for (const s of rows()) letGo(s);
  setSetting('cloud_user', null); setSetting('cloud_ended', false);
  changed('cloud');
  return status();
}

// ---------- the spaces on this computer ----------
const rows = () => db.prepare('SELECT * FROM cloud_spaces').all();
const liveRows = () => rows().filter((s) => s.live);
const profileFile = (slug) => path.join(REPO, 'clients', slug, 'profile.md');
const known = (space, id) => { const r = db.prepare('SELECT * FROM cloud_posts WHERE space = ? AND id = ?').get(space, id); return r && { ...r, base: r.base ? JSON.parse(r.base) : null }; };
const remember = (space, id, rev, base, seen = null) => db.prepare('INSERT INTO cloud_posts(space, id, rev, base, seen_at, stuck) VALUES(?,?,?,?,?,NULL) ON CONFLICT(space, id) DO UPDATE SET rev = excluded.rev, base = excluded.base, seen_at = excluded.seen_at, stuck = NULL').run(space, id, rev, JSON.stringify(base), seen);
const forget = (space, id) => db.prepare('DELETE FROM cloud_posts WHERE space = ? AND id = ?').run(space, id);

function attach(r) {
  const was = db.prepare('SELECT * FROM cloud_spaces WHERE id = ?').get(r.id);
  const facts = [r.name, r.role, r.posting_device, r.posting_name, r.people];
  if (was) {
    if (!was.live || !same([was.name, was.role, was.posting_device, was.posting_name, was.people], facts)) {
      db.prepare('UPDATE cloud_spaces SET name = ?, role = ?, posting_device = ?, posting_name = ?, people = ?, live = 1 WHERE id = ?').run(...facts, r.id);
      changed('cloud');
    }
    return;
  }
  // New here: it gets a space of its own, never mixed into one that happens to have the same name.
  const taken = new Set([...listClients().map((c) => c.slug), ...rows().map((s) => s.slug), '_template']);
  const first = slugify(r.name) || 'shared';
  let slug = first;
  for (let n = 2; taken.has(slug) || fs.existsSync(path.join(REPO, 'clients', slug)); n++) slug = `${first}-${n}`;
  const dir = path.join(REPO, 'clients', slug);
  fs.cpSync(path.join(REPO, 'clients/_template'), dir, { recursive: true });
  fs.writeFileSync(profileFile(slug), `# ${r.name.replace(/\s*\n\s*/g, ' ')}: profile\n`);
  db.prepare('INSERT INTO cloud_spaces(id, slug, name, role, posting_device, posting_name, people, mine, live, since) VALUES(?,?,?,?,?,?,?,0,1,0)').run(r.id, slug, ...facts);
  log('system', 'note', `“${r.name}” is shared with you. Its posts are on their way`, null, { client: slug });
  changed('clients'); changed('cloud');
}
// No longer in it (or signed out). A space this computer shared keeps its posts; one that came from someone else goes.
function letGo(s, out = false) { // out: it isn't shared with this login any more, so this copy stands on its own again
  if (s.mine) { db.prepare(`UPDATE cloud_spaces SET live = 0${out ? ', posting_device = NULL' : ''} WHERE id = ?`).run(s.id); changed('cloud'); return; }
  fromCloud(() => {
    for (const i of listItems().filter((x) => x.client === s.slug)) { trashItem(i.id); purgeTrash(i.id); }
    for (const t of db.prepare('SELECT id FROM trash WHERE client = ?').all(s.slug)) purgeTrash(t.id);
  });
  db.prepare('DELETE FROM plan_days WHERE client = ?').run(s.slug);
  for (const t of ['cloud_posts', 'cloud_files']) db.prepare(`DELETE FROM ${t} WHERE space = ?`).run(s.id);
  db.prepare('DELETE FROM cloud_spaces WHERE id = ?').run(s.id);
  for (const k of ['accounts', 'slots', 'targets', 'sig']) { const v = getSetting(k); if (v && s.slug in v) { delete v[s.slug]; setSetting(k, v); } }
  fs.rmSync(path.join(SHARED_DIR, s.id), { recursive: true, force: true });
  const dir = path.join(REPO, 'clients', s.slug);
  if (fs.existsSync(dir)) { const to = path.join(DATA_DIR, 'removed', `${s.slug}-${Date.now()}`); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.cpSync(dir, to, { recursive: true }); fs.rmSync(dir, { recursive: true, force: true }); }
  changed('clients'); changed('items'); changed('cloud');
}

// ---------- files ----------
const ext = (name) => (String(name || '').match(/\.[A-Za-z0-9]{2,5}$/)?.[0] || '').toLowerCase();
const inShared = (p) => String(p || '').startsWith(SHARED_DIR + path.sep) || String(p || '').startsWith(`${SHARED_DIR}/`);
const place = (space, out) => path.join(SHARED_DIR, space, out.file + (/^\.(jpe?g|png|heic|webp|tiff?|mp4|mov|m4v)$/.test(ext(out.name)) ? ext(out.name) : ''));
// What the cloud knows this file as, or null when it hasn't gone up (or was changed since).
function fileRow(space, p) {
  const r = db.prepare('SELECT * FROM cloud_files WHERE space = ? AND path = ?').get(space, p);
  if (!r) return null;
  if (!inShared(p)) { const st = fs.statSync(p, { throwIfNoEntry: false }); if (st && (st.mtimeMs !== r.mtime || st.size !== r.size)) return null; }
  return JSON.parse(r.out);
}
const noteFile = (space, p, out, st) => db.prepare('INSERT OR REPLACE INTO cloud_files(space, path, mtime, size, file, out) VALUES(?,?,?,?,?,?)').run(space, p, st?.mtimeMs ?? null, st?.size ?? null, out.file, JSON.stringify(out));
const oldPost = (i) => i.stage === 'published' && i.published_at && Date.now() - Date.parse(i.published_at) > FRESH;
const coverOf = (i) => (i.meta?.coverFile ? { path: i.meta.coverFile, name: path.basename(i.meta.coverFile), type: 'image' } : null);

// A post as this computer has it, ready to compare. Files still to go up: the list as the cloud has it, and wait = true.
function mineOf(space, item, base) {
  const o = flatten(item);
  let wait = false;
  const outs = (item.media || []).map((m) => fileRow(space, m.path)), cover = coverOf(item), cout = cover && fileRow(space, cover.path);
  if (outs.every(Boolean)) { if (outs.length) o.media = outs; } else { wait = true; if (base?.media) o.media = base.media; }
  if (cover) { if (cout) o.cover = cout; else { wait = true; if (base?.cover) o.cover = base.cover; } }
  if (oldPost(item) && wait) wait = false;
  return { o, wait };
}

async function fingerprint(file) {
  const h = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), h);
  return h.digest('hex');
}
// Up to 50 MB goes as it is. A bigger video goes as a 1080p copy that fits; the original stays on this computer.
async function fitting(m, size) {
  if (size <= MAX) return { file: m.path };
  if (!VIDEO_EXT.test(m.path)) throw new Refused(`${m.name} is over 50 MB, so it can’t be shared. Save a smaller copy and add that.`);
  const dur = Math.max(1, m.duration || (await probe(m.path, { force: true })).duration || 60);
  const kbps = Math.min(16000, Math.floor((MAX * 8 * 0.92) / dur / 1000) - 160);
  if (kbps < 900) throw new Refused(`${m.name} is too long to share (it would look bad at 50 MB). Trim it first.`);
  const tmp = path.join(DATA_DIR, 'shared', `.${newId()}.mp4`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  await run(FFMPEG, ['-y', '-v', 'error', '-i', m.path, '-c:v', 'libx264', '-preset', 'medium', '-pix_fmt', 'yuv420p',
    '-vf', "scale='if(gt(iw,ih),min(1920,iw),-2)':'if(gt(iw,ih),-2,min(1920,ih))'", '-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps}k`, '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tmp], { maxBuffer: 1 << 24, timeout: 60 * 60e3 });
  if (fs.statSync(tmp).size > 49.9e6) { fs.rmSync(tmp, { force: true }); throw new Refused(`${m.name} didn’t get small enough to share. Trim it first.`); }
  return { file: tmp, tmp: true };
}
async function sendUp(space, m) {
  const st = fs.statSync(m.path, { throwIfNoEntry: false });
  if (!st) return false; // not here (still coming down, or moved): next time
  const f = await fitting(m, st.size);
  try {
    const file = await fingerprint(f.file), size = fs.statSync(f.file).size;
    if (await rpc('hq_add_file', { p_space: space, p_file: file, p_size: size })) {
      const r = await authed(`/storage/v1/object/hq/${space}/${file}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await fs.openAsBlob(f.file) }, 20 * 60e3);
      const why = r.ok ? '' : await r.text();
      if (!r.ok && !/Duplicate|already exists/i.test(why)) throw new Error(`The cloud didn’t take ${m.name}: ${why.slice(0, 200)}`);
    }
    const now = fs.statSync(m.path, { throwIfNoEntry: false });
    if (!now || now.mtimeMs !== st.mtimeMs) return false; // changed while it went up
    const out = { file, size, name: m.name || path.basename(m.path), type: m.type || 'image' };
    for (const k of ['w', 'h', 'duration']) if (m[k]) out[k] = m[k];
    if (f.tmp) out.copy = true;
    noteFile(space, m.path, out, st);
    return true;
  } finally { if (f.tmp) fs.rmSync(f.file, { force: true }); }
}
const later = new Map(); // a file that didn't come: when to ask again
async function bringDown(space, out) {
  const to = place(space, out);
  if (fs.existsSync(to)) return true;
  if ((later.get(to) || 0) > Date.now()) return false;
  if (freeGB() < 2) { state.note = 'This computer is nearly full, so shared files wait. Free some space.'; return false; }
  const r = await authed(`/storage/v1/object/authenticated/hq/${space}/${out.file}`, {}, 20 * 60e3);
  if (!r.ok) { await r.body?.cancel(); later.set(to, Date.now() + 30 * 60e3); return false; }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const tmp = `${to}.part`;
  try {
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(tmp));
    if ((await fingerprint(tmp)) !== out.file) throw new Error('arrived damaged');
    fs.renameSync(tmp, to);
  } catch (e) { later.set(to, Date.now() + 5 * 60e3); console.error('shared file', out.name, e.message); return false; } finally { fs.rmSync(tmp, { force: true }); }
  return true;
}
const sound = (out) => /^[0-9a-f]{64}$/.test(out?.file) && typeof out.name === 'string' && ['image', 'video'].includes(out.type); // it names a place on this disk
// The files of a post that came from the cloud: the ones this computer has already, else where they will land.
function mediaFrom(space, outs, have) {
  return (Array.isArray(outs) ? outs : []).filter(sound).map((out) => {
    const mine = have.find((m) => m.path && same(fileRow(space, m.path), out));
    if (mine) return mine;
    const p = place(space, out);
    noteFile(space, p, out);
    return { path: p, name: out.name, type: out.type, size: out.size, w: out.w, h: out.h, duration: out.duration, coming: true };
  });
}

let filing = null, busyWith = null;
// Files up and down, one at a time and beside everything else, so a big video never holds up the words.
function files() {
  return (filing ||= (async () => {
    let moved = false;
    for (const s of liveRows()) {
      for (const { id, client } of listItems()) {
        if (client !== s.slug || !signedIn()) continue;
        let item = getItem(id);
        if (!item) continue;
        const parts = [...(item.media || []), coverOf(item)].filter(Boolean);
        for (const m of parts) {
          const row = fileRow(s.id, m.path);
          if (row && inShared(m.path) && !fs.existsSync(m.path)) {
            busyWith = `Getting ${row.name}`;
            if (await bringDown(s.id, row)) moved = true;
          } else if (!row && can(s.role, 'editor') && !oldPost(item) && known(s.id, id)?.stuck !== 'files') {
            busyWith = `Sharing ${m.name}`;
            try { if (await sendUp(s.id, m)) moved = true; } catch (e) {
              if (e.away || !e.refused) throw e;
              db.prepare("UPDATE cloud_posts SET stuck = 'files' WHERE space = ? AND id = ?").run(s.id, id);
              log('system', 'failed', `“${item.title}”: ${e.message}`, id);
            }
          }
        }
        // Everything that landed gets its real size and picture.
        item = getItem(id);
        if (item?.media?.some((m) => m.coming && fs.existsSync(m.path)) || (item?.meta?.coverComing && fs.existsSync(item.meta.coverFile))) {
          const got = new Map();
          for (const m of item.media.filter((x) => x.coming && fs.existsSync(x.path))) got.set(m.path, { ...(await probe(m.path, { force: true })), name: m.name });
          const cov = item.meta?.coverComing && fs.existsSync(item.meta.coverFile) ? (await probe(item.meta.coverFile, { force: true })).thumb : null;
          const cur = getItem(id);
          if (cur) fromCloud(() => { const { coverComing, ...meta } = cur.meta; updateItem(id, { media: cur.media.map((m) => got.get(m.path) || m), ...(cov ? { meta: { ...meta, cover: cov } } : {}) }, { raw: true }); });
          moved = true;
        }
      }
    }
    if (moved) kick();
  })().catch((e) => { if (!e.away) console.error('shared files', e.message); }).finally(() => { filing = null; busyWith = null; changed('cloud'); }));
}

// ---------- merging ----------
const WORDS = /^(title|hook|caption|script|notes|cap:.*|profile)$/;
const NAMED = { title: 'the title', hook: 'the hook', caption: 'the caption', script: 'the script', notes: 'the notes', profile: 'the profile' };
// base = the last version both had. Fields only one side changed come from that side; both: the cloud's wins.
function merge(base, mine, theirs, lost = () => {}) {
  const out = {};
  for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
    const b = base?.[k], m = mine[k], t = theirs[k];
    let v = t;
    if (!same(m, t)) { if (base && same(t, b)) v = m; else if (base && !same(m, b) && WORDS.test(k) && m) lost(k, m); }
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function applyPost(s, r) {
  if (r.id === '@space') return applySpace(s, r);
  const item = getItem(r.id), was = known(s.id, r.id);
  if (item && item.client !== s.slug) return; // it moved to another space here
  if (r.deleted) {
    if (item && was) { fromCloud(() => trashItem(r.id)); log('system', 'deleted', `${r.by || 'Someone'} deleted “${item.title}”. It’s in Recently deleted`, r.id); }
    forget(s.id, r.id);
    return;
  }
  if (!item) {
    const { media, cover, ...rest } = r.data;
    fromCloud(() => {
      db.prepare('DELETE FROM trash WHERE id = ?').run(r.id); // someone brought it back
      const o = unflatten(rest);
      createItem({ ...o, id: r.id, client: s.slug, media: mediaFrom(s.id, media, []), meta: { ...o.meta, ...coverFrom(s.id, cover) } });
    });
    remember(s.id, r.id, r.rev, r.data, getItem(r.id).updated_at);
    return;
  }
  const { o: mine, wait } = mineOf(s.id, item, was?.base);
  const lost = [];
  const m = merge(was?.base, mine, r.data, (k, text) => lost.push([k, text]));
  if (wait && !same(was?.base?.media, r.data.media)) m.media = r.data.media; // sent again once this computer's files are up
  if (!same(m, mine)) {
    const cover = !same(m.cover, mine.cover);
    fromCloud(() => {
      const o = unflatten(m, item);
      if (cover) { for (const k of ['cover', 'coverFile', 'coverComing']) delete o.meta[k]; Object.assign(o.meta, coverFrom(s.id, m.cover)); }
      updateItem(r.id, { ...o, ...(wait || same(m.media, mine.media) ? {} : { media: mediaFrom(s.id, m.media, item.media) }) }, { raw: true });
    });
  }
  for (const [k, text] of lost) log('system', 'edited', `You and ${r.by || 'someone else'} both changed ${NAMED[k] || 'a caption'} of “${item.title}”. Theirs is on the post. Yours was: ${String(text).slice(0, 1500)}`, r.id);
  remember(s.id, r.id, r.rev, r.data, same(m, r.data) && !wait ? getItem(r.id).updated_at : null);
}
function coverFrom(space, out) {
  if (!sound(out)) return {};
  const p = place(space, out);
  noteFile(space, p, out);
  return { coverFile: p, coverComing: true };
}

// The space itself: its profile, account list, posting slots and film days, kept as one more "post" called @space.
function spaceNow(s) {
  const o = { name: s.name }, set = planSettings();
  try { o.profile = fs.readFileSync(profileFile(s.slug), 'utf8'); o.name = parseProfile(s.slug).name; } catch {}
  for (const [p, a] of Object.entries(set.accounts[s.slug] || {})) o[`acc:${p}`] = { mode: a.mode, handle: a.handle || '' };
  if (set.slots[s.slug]) o.slots = set.slots[s.slug];
  if (set.targets[s.slug] !== undefined) o.target = set.targets[s.slug];
  if (set.sig[s.slug]) o.sig = set.sig[s.slug];
  for (const d of db.prepare('SELECT * FROM plan_days WHERE client = ?').all(s.slug)) o[`day:${d.id}`] = { day: d.day, kind: d.kind, title: d.title || '', notes: d.notes || '', covers: JSON.parse(d.covers || '[]') };
  return o;
}
function writeSpace(s, m, mine) {
  if (m.profile !== undefined && m.profile !== mine.profile) { fs.mkdirSync(path.dirname(profileFile(s.slug)), { recursive: true }); fs.writeFileSync(profileFile(s.slug), m.profile); changed('clients'); }
  const patch = {}, acc = Object.fromEntries(Object.entries(m).filter(([k, v]) => k.startsWith('acc:') && !same(v, mine[k])).map(([k, v]) => [k.slice(4), v]));
  if (Object.keys(acc).length) patch.accounts = { [s.slug]: acc };
  if (m.slots && !same(m.slots, mine.slots)) patch.slots = { [s.slug]: m.slots };
  if (m.target !== undefined && !same(m.target, mine.target)) patch.targets = { [s.slug]: m.target };
  if (m.sig && !same(m.sig, mine.sig)) patch.sig = { [s.slug]: m.sig };
  if (Object.keys(patch).length) { const r = patchPlanSettings(patch); if (r.error) console.error('shared settings', r.error); }
  for (const k of new Set([...Object.keys(m), ...Object.keys(mine)])) {
    if (!k.startsWith('day:') || same(m[k], mine[k])) continue;
    const id = k.slice(4), d = m[k];
    if (!d) db.prepare('DELETE FROM plan_days WHERE id = ? AND client = ?').run(id, s.slug);
    else db.prepare('INSERT OR REPLACE INTO plan_days(id, client, day, kind, title, notes, covers, created_at) VALUES(?,?,?,?,?,?,?,?)').run(id, s.slug, d.day, d.kind, d.title, d.notes, JSON.stringify(d.covers || []), new Date().toISOString());
    changed('plan');
  }
}
function applySpace(s, r) {
  const mine = spaceNow(s), was = known(s.id, '@space');
  // Accounts only differ by which ones exist: a platform the other side doesn't list isn't taken away.
  const m = merge(was?.base, mine, r.data, (k, text) => {
    if (k === 'profile') { const f = path.join(REPO, 'clients', s.slug, `profile-mine-${new Date().toISOString().slice(0, 10)}.md`); fs.writeFileSync(f, text); log('system', 'edited', `You and ${r.by || 'someone else'} both changed the profile of ${s.name}. Theirs is in place; yours is in clients/${s.slug}/${path.basename(f)}`); }
  });
  writeSpace(s, m, mine);
  remember(s.id, '@space', r.rev, r.data);
}

// ---------- sending changes ----------
async function save(s, id, rev, data, deleted = false) {
  return rpc('hq_save', { p_space: s.id, p_id: id, p_base: rev, p_data: data, p_deleted: deleted, p_device: DEVICE });
}
// Sends one change; a newer version in the cloud is merged in first and ours goes again (at most a few times).
async function push(s, id, make) {
  for (let n = 0; n < 4; n++) {
    const was = known(s.id, id), data = make(was);
    if (!data || (was && same(data, was.base))) return true;
    let r;
    try { r = await save(s, id, was?.rev || 0, data); } catch (e) {
      if (!e.refused) throw e;
      refused(s, id, was, e.message);
      return false;
    }
    if (!r.clash) { remember(s.id, id, r.rev, data); return true; }
    if (r.deleted && !was) { // deleted before, and brought back here
      const again = await save(s, id, r.rev, data).catch((e) => { if (!e.refused) throw e; return null; });
      if (again && !again.clash) { remember(s.id, id, again.rev, data); return true; }
      return false;
    }
    applyPost(s, r);
  }
  return false;
}
// The cloud said no: the post goes back to what everyone else sees, and the owner hears why.
function refused(s, id, was, why) {
  const item = id === '@space' ? null : getItem(id);
  if (was?.base && !/too big|full/i.test(why)) {
    if (item) fromCloud(() => updateItem(id, { ...unflatten(was.base, item), media: mediaFrom(s.id, was.base.media, item.media) }, { raw: true }));
    else if (id === '@space') writeSpace(s, was.base, spaceNow(s));
    if (item) remember(s.id, id, was.rev, was.base, getItem(id).updated_at);
  } else if (item) db.prepare('INSERT INTO cloud_posts(space, id, rev, base, stuck) VALUES(?,?,?,?,?) ON CONFLICT(space, id) DO UPDATE SET stuck = excluded.stuck').run(s.id, id, was?.rev || 0, was?.base ? JSON.stringify(was.base) : null, item.updated_at);
  log('system', 'failed', `${item ? `“${item.title}”` : s.name} wasn’t shared: ${why}`, item ? id : null);
}
const mineIn = (s) => listItems().filter((i) => i.client === s.slug);
async function pushSpace(s) {
  if (!can(s.role, 'editor')) return;
  if (can(s.role, 'manager')) await push(s, '@space', (was) => merge(null, spaceNow(s), Object.fromEntries(Object.entries(was?.base || {}).filter(([k]) => k.startsWith('acc:') && !(k in spaceNow(s))))) && { ...Object.fromEntries(Object.entries(was?.base || {}).filter(([k]) => k.startsWith('acc:'))), ...spaceNow(s) });
  const items = mineIn(s), here = new Set(items.map((i) => i.id));
  for (const i of items) {
    const was = known(s.id, i.id);
    if (was && (was.seen_at === i.updated_at || was.stuck === i.updated_at)) continue;
    let wait = false;
    const ok = await push(s, i.id, (w) => { const cur = getItem(i.id); if (!cur || cur.client !== s.slug) return null; const r = mineOf(s.id, cur, w?.base); wait = r.wait; return r.o; });
    const cur = getItem(i.id), k = known(s.id, i.id);
    if (ok && cur && k && !wait && same(mineOf(s.id, cur, k.base).o, k.base)) db.prepare('UPDATE cloud_posts SET seen_at = ? WHERE space = ? AND id = ?').run(cur.updated_at, s.id, i.id);
  }
  for (const { id } of db.prepare("SELECT id FROM cloud_posts WHERE space = ? AND id != '@space'").all(s.id)) {
    if (here.has(id)) continue;
    const was = known(s.id, id);
    if (!was.base) { forget(s.id, id); continue; }
    try {
      const r = await save(s, id, was.rev, was.base, true);
      if (r.clash) { forget(s.id, id); if (!r.deleted) { applyPost(s, r); log('system', 'edited', `“${r.data.title}” is back: ${r.by || 'someone'} changed it while you deleted it`, id); } } else forget(s.id, id);
    } catch (e) {
      if (!e.refused) throw e;
      forget(s.id, id); applyPost(s, { id, rev: was.rev, data: was.base }); // not allowed: it comes back
      log('system', 'failed', `“${was.base.title}” wasn’t deleted: ${e.message}`, id);
    }
  }
}

// ---------- posting ----------
let coverFor = async () => null; // index.js brings its own (the owner's pick, else the opening frame)
const LATE = 6 * 3600e3;
// This computer posts for the space: posts someone scheduled, here or on another computer, go to Cook from here.
async function sendWaiting(s) {
  if (s.posting_device !== DEVICE || !Cook.hasKey()) return;
  for (const i of mineIn(s)) {
    const cook = i.meta?.cook;
    if (i.stage !== 'scheduled' || cook?.status !== 'waiting') continue;
    if (i.media.some((m) => m.coming || !fs.existsSync(m.path)) || i.meta.coverComing) continue; // its files are still on their way
    const was = known(s.id, i.id), { o, wait } = mineOf(s.id, i, was?.base);
    if (!was || wait || !same(o, was.base)) continue; // the cloud has to have it as it is here
    const due = cook.now ? Date.parse(cook.asked) : Date.parse(i.scheduled_at);
    const next = Date.now() - due > LATE ? { ...cook, status: 'failed', error: 'late' } : { ...cook, status: 'sending', device: deviceName() };
    const data = { ...o, 'meta:cook': next, ...(next.error ? { stage: 'failed', error: 'The computer that posts for this space was off when this was due. Pick a new time.' } : {}) };
    let r;
    try { r = await save(s, i.id, was.rev, data); } catch (e) { if (!e.refused) throw e; continue; } // another computer has it
    if (r.clash) { applyPost(s, r); continue; }
    fromCloud(() => updateItem(i.id, { meta: { ...i.meta, cook: next }, ...(next.error ? { stage: 'failed', error: data.error } : {}) }, { raw: true }));
    remember(s.id, i.id, r.rev, data, getItem(i.id).updated_at);
    if (next.status === 'sending') Cook.send(i.id, { coverFile: coverFor }).catch(() => {}).finally(kick);
  }
}

// ---------- the round: get, merge, send ----------
let going = null, again = false;
export function cycle() {
  if (going) { again = true; return going; }
  if (!signedIn()) return Promise.resolve();
  going = (async () => {
    do {
      again = false;
      for (let more = true; more;) {
        const since = Object.fromEntries(rows().map((s) => [s.id, s.since]));
        const r = await rpc('hq_sync', { p_since: since });
        if (!signedIn()) return;
        if (!same(user(), r.me)) { setSetting('cloud_user', r.me); changed('cloud'); }
        const there = new Set(r.spaces.map((s) => s.id));
        for (const s of liveRows()) if (!there.has(s.id)) { log('system', 'note', `“${s.name}” isn’t shared with you any more`); letGo(s, true); }
        more = false;
        for (const x of r.spaces) {
          attach(x);
          const s = db.prepare('SELECT * FROM cloud_spaces WHERE id = ?').get(x.id);
          for (const p of x.posts) {
            const was = known(s.id, p.id);
            // (else it's this computer's own change coming round)
            if (!was || was.rev < p.rev) try { applyPost(s, p); } catch (e) { console.error('shared post', p.id, e); }
          }
          if (x.posts.length) db.prepare('UPDATE cloud_spaces SET since = ? WHERE id = ?').run(x.posts.at(-1).rev, s.id);
          if (x.posts.length >= 200) more = true;
        }
      }
      for (const s of liveRows()) { await pushSpace(s); await sendWaiting(s); }
      state = { ...state, problem: null, at: new Date().toISOString() };
    } while (again);
    files();
  })().catch((e) => {
    if (state.problem !== e.message) { state.problem = e.message; changed('cloud'); }
    if (!e.away && !(e instanceof SignedOut)) console.error('cloud', e);
    throw e;
  }).finally(() => { going = null; });
  return going;
}
// How many changes on this computer the cloud doesn't have yet.
function waiting() {
  let n = 0;
  for (const s of liveRows()) {
    if (!can(s.role, 'editor')) continue;
    const items = mineIn(s), here = new Set(items.map((i) => i.id));
    for (const i of items) { const was = known(s.id, i.id); if (!was?.base) { n++; continue; } if (was.seen_at === i.updated_at) continue; const { o, wait } = mineOf(s.id, i, was.base); if (wait || !same(o, was.base)) n++; }
    n += db.prepare("SELECT id FROM cloud_posts WHERE space = ? AND id != '@space'").all(s.id).filter((r) => !here.has(r.id)).length;
  }
  return n;
}
let soon = null;
export function kick() { if (soon || !signedIn()) return; soon = setTimeout(() => { soon = null; cycle().catch(() => {}); }, 700); }

async function clearOld() {
  for (const s of liveRows().filter((x) => can(x.role, 'manager'))) {
    const old = await rpc('hq_old_files', { p_space: s.id });
    if (old.length) await clear(s.id, old);
  }
}
async function clear(space, list) {
  for (let i = 0; i < list.length; i += 100) {
    const part = list.slice(i, i + 100);
    const r = await authed('/storage/v1/object/hq', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: part.map((f) => `${space}/${f}`) }) });
    await r.body?.cancel();
    if (r.ok) await rpc('hq_drop_files', { p_space: space, p_files: part });
  }
}

export function start({ windows = () => 0, cover } = {}) {
  if (cover) coverFor = cover;
  fs.rmSync(path.join(SHARED_DIR, '.tmp'), { recursive: true, force: true });
  bus.on('change', (w) => { if (['items', 'settings', 'clients', 'plan'].includes(w)) kick(); });
  let last = 0;
  setInterval(() => { if (signedIn() && Date.now() - last > (windows() ? 15e3 : 60e3)) { last = Date.now(); cycle().catch(() => {}); } }, 5e3);
  setTimeout(() => cycle().catch(() => {}), 1500);
  setInterval(() => { if (signedIn()) clearOld().catch(() => {}); }, 12 * 3600e3);
}

// ---------- what the screens ask for ----------
export function status() {
  const me = signedIn() ? user() : null;
  return {
    on: !!URL_, me, ended: !me && !!getSetting('cloud_ended'), email: user()?.email || null, device: DEVICE, deviceName: deviceName(),
    problem: me ? state.problem : null, note: state.note, at: state.at, busy: busyWith, waiting: me ? waiting() : 0,
    spaces: me ? liveRows().map((s) => ({ id: s.id, slug: s.slug, name: s.name, role: s.role, people: s.people, mine: !!s.mine, postsHere: s.posting_device === DEVICE, postsOn: s.posting_name, canPost: Cook.hasKey() })) : [],
  };
}
const need = (slug) => { const s = spaceRow(slug); if (!s?.live) throw new Refused('This space isn’t shared'); return s; };
export async function share(slug) {
  if (!signedIn()) throw new SignedOut();
  if (spaceRow(slug)?.live) return status();
  const c = listClients().find((x) => x.slug === slug);
  if (!c) throw new Refused('No such space');
  const old = spaceRow(slug);
  if (old) for (const t of ['cloud_posts', 'cloud_files', 'cloud_spaces']) db.prepare(`DELETE FROM ${t} WHERE ${t === 'cloud_spaces' ? 'id' : 'space'} = ?`).run(old.id);
  // Not during a round: one that started before would find a space it doesn't know and make a second one here.
  await going?.catch(() => {});
  const id = await rpc('hq_create_space', { p_name: c.name, p_device: DEVICE, p_device_name: deviceName() });
  db.prepare('INSERT INTO cloud_spaces(id, slug, name, role, mine, live, posting_device, posting_name) VALUES(?,?,?,?,1,1,?,?) ON CONFLICT(id) DO UPDATE SET slug = excluded.slug, mine = 1').run(id, slug, c.name, 'owner', DEVICE, deviceName());
  log('owner', 'note', `Shared ${c.name}`, null, { client: slug });
  changed('cloud');
  kick();
  return status();
}
// Stop sharing: everyone else loses it, this computer keeps its posts. Its files leave the cloud first.
export async function unshare(slug) {
  const s = need(slug);
  if (s.role !== 'owner') throw new Refused('Only the owner can stop sharing');
  if (waitingFiles(s)) throw new Refused('Some files are still on their way to this computer. Try again in a few minutes, so nothing is lost.');
  await cycle();
  for (let n = 0; n < 50; n++) {
    const r = await authed('/storage/v1/object/list/hq', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: s.id, limit: 100 }) });
    const list = r.ok ? await r.json() : [];
    if (!list.length) break;
    await clear(s.id, list.map((f) => f.name));
  }
  await rpc('hq_delete_space', { p_space: s.id });
  for (const t of ['cloud_posts', 'cloud_files']) db.prepare(`DELETE FROM ${t} WHERE space = ?`).run(s.id);
  db.prepare('DELETE FROM cloud_spaces WHERE id = ?').run(s.id);
  log('owner', 'note', `Stopped sharing ${s.name}. Its posts stay on this computer`, null, { client: slug });
  changed('cloud'); changed('items');
  return status();
}
const waitingFiles = (s) => mineIn(s).some((i) => i.media.some((m) => m.coming) || i.meta?.coverComing);
export async function join(code) { const id = await rpc('hq_join', { p_code: String(code || '') }); await cycle(); state.note = null; changed('cloud'); return { ...status(), joined: id }; }
export const people = (slug) => rpc('hq_people', { p_space: need(slug).id });
export const invite = async (slug, b) => ({ code: await rpc('hq_invite', { p_space: need(slug).id, p_role: b.role, p_note: b.note || '' }) });
export const setRole = async (slug, b) => { await rpc('hq_set_role', { p_space: need(slug).id, p_person: b.person, p_role: b.role }); await cycle(); return people(slug); };
export async function remove(slug, b) {
  const s = need(slug), me = b.person === user().id;
  if (me && s.mine) throw new Refused('This computer shared it. Use Stop sharing instead.');
  if (me) await cycle(); // your last changes go up first
  await rpc('hq_remove', { p_space: s.id, p_person: b.person });
  if (me) { letGo(s, true); return { ok: true }; }
  return people(slug);
}
export async function postFromHere(slug) {
  const s = need(slug);
  await rpc('hq_set_posting', { p_space: s.id, p_device: DEVICE, p_device_name: deviceName() });
  await cycle();
  return status();
}
export const cancelCode = async (id) => { await rpc('hq_cancel_code', { p_id: id }); return { ok: true }; };
export const setName = async (name) => { await rpc('hq_set_name', { p_name: name }); await cycle(); return status(); };
export const admin = () => rpc('hq_admin');
export const accountCode = async (b) => ({ code: await rpc('hq_account_code', { p_note: b.note || '', p_uses: +b.uses || 1 }) });
export const resetCode = async (person) => ({ code: await rpc('hq_reset_code', { p_person: person }) });
