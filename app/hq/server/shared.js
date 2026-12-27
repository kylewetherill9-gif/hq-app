// Shared spaces, the part every other file may ask about: is this space shared, may this person change that, and does
// this computer post for it? Also what of a post is shared: its words, plan, stage and files, never paths on this
// computer or half-finished work. The talking to the cloud is in cloud.js.
import path from './platform.js';
import os from 'node:os';
import { db, getItem, guard } from './db.js';
import { DATA_DIR } from './env.js';

export const SHARED_DIR = path.join(DATA_DIR, 'shared');
db.exec(`
CREATE TABLE IF NOT EXISTS cloud_spaces (
  id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT, role TEXT, mine INTEGER DEFAULT 0, live INTEGER DEFAULT 1,
  since INTEGER DEFAULT 0, posting_device TEXT, posting_name TEXT, people INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS cloud_posts (
  space TEXT, id TEXT, rev INTEGER DEFAULT 0, base TEXT, seen_at TEXT, stuck TEXT, PRIMARY KEY (space, id)
);
CREATE TABLE IF NOT EXISTS cloud_files (
  space TEXT, path TEXT, mtime REAL, size INTEGER, file TEXT, out TEXT, PRIMARY KEY (space, path)
);`);
// mine: this computer shared it (so its posts stay here whatever happens). live: signed in and in it right now.

export const deviceId = () => db.prepare("SELECT value FROM settings WHERE key = 'cloud_device'").get()?.value?.replace(/"/g, '') || null;
export const spaceRow = (slug) => db.prepare('SELECT * FROM cloud_spaces WHERE slug = ?').get(slug) || null;
export const isShared = (slug) => !!spaceRow(slug)?.live;
// One computer posts for a shared space. A different one picked, or signed out on this one: it doesn't.
export function postsHere(slug) {
  const s = spaceRow(slug);
  return !s || (s.live ? s.posting_device === deviceId() : !s.posting_device);
}

const RANK = { owner: 4, manager: 3, editor: 2, viewer: 1 };
export const can = (role, least) => (RANK[role] || 0) >= RANK[least];
export const HELD = ['approved', 'scheduled', 'publishing', 'published', 'failed'];

// ---------- a post as it is shared: one flat list of fields, so two people can change different ones ----------
const TEXT = ['title', 'kind', 'stage', 'pillar', 'hook', 'caption', 'script', 'notes', 'scheduled_at', 'published_at', 'ig_media_id', 'permalink', 'error', 'created_by', 'sort'];
const DEFAULT = { trial_strategy: 'MANUAL' };
const META = ['accounts', 'cook', 'via', 'posts', 'postedVia', 'handPosts', 'handPosted', 'confirmed', 'approvedCaptions', 'hashtags', 'firstComment', 'coverSec', 'coverSource',
  'coverReuseOk', 'format', 'url', 'link', 'ref', 'fromSwipe', 'talking', 'scriptDay', 'score', 'review', 'results', 'variants', 'evergreen', 'xImages', 'music', 'edited', 'parent',
  'listing', 'campaign', 'credit', 'ending', 'onScreen', 'pillar', 'backToBack', 'checksOk', 'captionsBy', 'compare'];
const HOME = os.homedir();
const PLACES = [HOME, DATA_DIR].flatMap((p) => [p, p.replaceAll('\\', '/'), p.replaceAll('\\', '\\\\')]); // on a PC a path is written three ways
const local = (text) => PLACES.some((p) => text.includes(p)) || text.includes('"path"');
const empty = (v) => v === null || v === undefined || v === '' || v === false || (typeof v === 'object' && !Object.keys(v).length);

// The same value whatever order its keys are in (the cloud keeps its own order).
export const steady = (v) => JSON.stringify(v ?? null, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
export const same = (a, b) => steady(a) === steady(b);

export function flatten(item) {
  const o = {};
  for (const k of TEXT) if (!empty(item[k])) o[k] = item[k];
  if (item.trial) o.trial = true;
  if (item.trial_strategy && item.trial_strategy !== DEFAULT.trial_strategy) o.trial_strategy = item.trial_strategy;
  if (item.share_to_feed === false) o.keep_off_feed = true;
  for (const [p, t] of Object.entries(item.captions || {})) if (!empty(t)) o[`cap:${p}`] = t;
  for (const k of META) { const v = item.meta?.[k]; if (!empty(v) && !local(JSON.stringify(v))) o[`meta:${k}`] = v; }
  return o;
}
// What someone else sent is checked before it goes in: known stages and kinds, words where words belong, no links that run code.
const STAGES = ['idea', 'script', 'produce', 'review', ...HELD], KINDS = ['reel', 'carousel', 'post', 'story'];
function tidy(o) {
  return Object.fromEntries(Object.entries(o).filter(([k, v]) => {
    if (/"\s*(javascript|data|vbscript):/i.test(JSON.stringify(v) || '')) return false;
    if (k === 'stage') return STAGES.includes(v);
    if (k === 'kind') return KINDS.includes(v);
    if (k === 'sort') return typeof v === 'number';
    if (k === 'scheduled_at' || k === 'published_at') return typeof v === 'string' && !Number.isNaN(Date.parse(v));
    return TEXT.includes(k) || k.startsWith('cap:') ? typeof v === 'string' : true;
  }));
}
// Back into an item: what's shared is replaced, what's only this computer's (thumbnails, work in progress) stays.
export function unflatten(given, item = null) {
  const out = {}, o = tidy(given);
  for (const k of TEXT) out[k] = o[k] ?? (['title', 'kind', 'stage'].includes(k) ? { title: 'Untitled', kind: 'reel', stage: 'idea' }[k] : ['scheduled_at', 'published_at', 'ig_media_id', 'permalink', 'error'].includes(k) ? null : k === 'sort' ? item?.sort ?? Date.now() : '');
  out.trial = !!o.trial; out.trial_strategy = o.trial_strategy || DEFAULT.trial_strategy; out.share_to_feed = !o.keep_off_feed;
  out.captions = Object.fromEntries(Object.entries(o).filter(([k]) => k.startsWith('cap:')).map(([k, v]) => [k.slice(4), v]));
  const meta = { ...(item?.meta || {}) };
  for (const k of META) { const v = meta[k]; if (o[`meta:${k}`] !== undefined) meta[k] = o[`meta:${k}`]; else if (v !== undefined && !empty(v) && !local(JSON.stringify(v))) delete meta[k]; }
  out.meta = meta;
  return out;
}

// ---------- who may change what ----------
const no = (msg) => { throw Object.assign(new Error(msg), { status: 403 }); };
let open = 0; // cloud.js is writing what came from the cloud
export function fromCloud(fn) { open++; try { return fn(); } finally { open--; } }
const HELD_MSG = 'Only the owner or a manager of this shared space can approve, schedule or change an approved post.';
const VIEW_MSG = 'You can look at this shared space but not change it. Ask its owner to make you an editor.';

guard.create = (data) => {
  const s = !open && spaceRow(data.client);
  if (!s?.live) return;
  if (!can(s.role, 'editor')) no(VIEW_MSG);
  if (!can(s.role, 'manager') && HELD.includes(data.stage)) no(HELD_MSG);
};
guard.update = (id, patch) => {
  if (open) return;
  const cur = getItem(id), s = cur && spaceRow(cur.client);
  if (patch.client && cur && patch.client !== cur.client) guard.create({ ...cur, ...patch });
  if (!s?.live || can(s.role, 'manager')) return;
  const next = { ...cur, ...patch };
  if (same(flatten(cur), flatten(next)) && next.client === cur.client && same(cur.media?.map((m) => m.path), next.media?.map((m) => m.path))) return; // only this computer's own bits
  if (!can(s.role, 'editor')) no(VIEW_MSG);
  if (HELD.includes(cur.stage) || HELD.includes(next.stage)) no(HELD_MSG);
};
guard.trash = (id) => {
  if (open) return;
  const cur = getItem(id), s = cur && spaceRow(cur.client);
  if (!s?.live || can(s.role, 'manager')) return;
  if (!can(s.role, 'editor')) no(VIEW_MSG);
  if (HELD.includes(cur.stage)) no(HELD_MSG);
};
