import fs from 'node:fs';
import path, { WIN, tidyPath } from './platform.js';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './env.js';
import { CONFIG, HOUSE, ownPostsDir } from './config.js';
import { cookLocked, sentWords } from '../src/lib/platforms.js';

fs.mkdirSync(DATA_DIR, { recursive: true });
export const db = new DatabaseSync(path.join(DATA_DIR, 'hq.db'));
export const bus = new EventEmitter(); // 'change' events stream to the UI (SSE)
bus.setMaxListeners(100);

db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'reel', stage TEXT NOT NULL DEFAULT 'idea',
  pillar TEXT DEFAULT '', hook TEXT DEFAULT '', caption TEXT DEFAULT '', script TEXT DEFAULT '', notes TEXT DEFAULT '',
  media TEXT DEFAULT '[]', source_dir TEXT, trial INTEGER DEFAULT 0, trial_strategy TEXT DEFAULT 'MANUAL',
  share_to_feed INTEGER DEFAULT 1, scheduled_at TEXT, published_at TEXT, ig_media_id TEXT, permalink TEXT, error TEXT,
  created_by TEXT DEFAULT 'owner', created_at TEXT, updated_at TEXT, sort REAL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, actor TEXT, verb TEXT, item_id TEXT, text TEXT, meta TEXT
);
CREATE INDEX IF NOT EXISTS activity_ts ON activity(ts);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS ig_media (
  id TEXT PRIMARY KEY, caption TEXT, media_type TEXT, product_type TEXT, media_url TEXT, thumbnail_url TEXT,
  permalink TEXT, timestamp TEXT, like_count INTEGER, comments_count INTEGER, insights TEXT, children TEXT, fetched_at TEXT
);
CREATE TABLE IF NOT EXISTS ig_comments (
  id TEXT PRIMARY KEY, media_id TEXT, parent_id TEXT, username TEXT, from_id TEXT, text TEXT, timestamp TEXT,
  like_count INTEGER, hidden INTEGER DEFAULT 0, mine INTEGER DEFAULT 0, answered INTEGER DEFAULT 0, done INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ig_threads (
  id TEXT PRIMARY KEY, other_id TEXT, other_username TEXT, updated_time TEXT, last_text TEXT,
  last_from_me INTEGER DEFAULT 0, last_inbound TEXT, done INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ig_messages (
  id TEXT PRIMARY KEY, thread_id TEXT, from_id TEXT, from_username TEXT, text TEXT, created_time TEXT, mine INTEGER, attachments TEXT
);
CREATE TABLE IF NOT EXISTS snapshots (
  day TEXT PRIMARY KEY, followers INTEGER, follows INTEGER, media_count INTEGER, reach INTEGER, views INTEGER, interactions INTEGER
);
`);

// v0.2: clients. Every item belongs to a client (your own account is the client CONFIG.house.slug),
// carries one caption per platform, and leads are tracked per client.
const cols = db.prepare("SELECT name FROM pragma_table_info('items')").all().map((c) => c.name);
for (const [c, def] of [['client', `TEXT DEFAULT '${HOUSE.replace(/'/g, '')}'`], ['captions', "TEXT DEFAULT '{}'"], ['meta', "TEXT DEFAULT '{}'"]]) {
  if (!cols.includes(c)) db.exec(`ALTER TABLE items ADD COLUMN ${c} ${def}`);
}
db.exec(`
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY, client TEXT, name TEXT, handle TEXT, source TEXT DEFAULT 'instagram_dm', stage TEXT DEFAULT 'new',
  listing TEXT, note TEXT, created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS client_stats (client TEXT, day TEXT, followers INTEGER, PRIMARY KEY (client, day));
`);

export const now = () => new Date().toISOString();
export const newId = () => crypto.randomBytes(5).toString('hex');
export const changed = (what) => bus.emit('change', what);

// ---- settings (JSON values) ----
const DEFAULTS = {
  goal_posts_per_week: 7,
  goal_bank_days: 7,
  default_post_time: '10:00',
  library_dir: ownPostsDir(),
  handle: CONFIG.house.handle || '',
  quick_replies: ['Thank you! 🙌', 'Sent you a DM 📩', 'Appreciate you! 🙏', 'Great question, DMing you now'],
};
export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : DEFAULTS[key];
}
export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
export function allSettings() {
  const out = { ...DEFAULTS };
  // pf:* is preflight's check cache (about 190 KB): the server reads it with getSetting; the screens never need it,
  // and leaving it in made every 15-second dashboard refresh that much heavier.
  for (const r of db.prepare("SELECT key, value FROM settings WHERE key NOT LIKE 'pf:%'").all()) out[r.key] = JSON.parse(r.value);
  return out;
}

// ---- activity ----
export function log(actor, verb, text, itemId = null, meta = null) {
  db.prepare('INSERT INTO activity(ts, actor, verb, item_id, text, meta) VALUES(?, ?, ?, ?, ?, ?)')
    .run(now(), actor, verb, itemId, text, meta ? JSON.stringify(meta) : null);
  changed('activity');
  bus.emit('log', { actor, verb, item_id: itemId, text }); // phone alerts listen (push.js)
}
export function activity({ limit = 60, itemId } = {}) {
  const rows = itemId
    ? db.prepare('SELECT * FROM activity WHERE item_id = ? ORDER BY id DESC LIMIT ?').all(itemId, limit)
    : db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT ?').all(limit);
  return rows.map((r) => ({ ...r, meta: r.meta ? JSON.parse(r.meta) : null }));
}

// Home's Updates: what's worth telling the owner, not every step. Leaves out the owner's own taps, the steps on the
// way to a result (writing, re-reading slides, moving a card) and test cards; keeps each side's newest line per post, so
// "couldn't send" disappears once it was sent; and folds three or more of the same thing on one day into one line.
const STEPS = new Set(['writing', 'refreshed', 'edited', 'added', 'moved', 'cover', 'undo', 'restored', 'deleted']);
const TEST_CARD = /“ZZ |\((delete me|auto-deleted)\)/;
const FOLDED = { captions: (n) => `Wrote captions for ${n} posts`, assist: (n) => `Helped on ${n} posts`, created: (n) => `Made ${n} new posts`, planned: (n) => `Copied the style of ${n} posts` };
export function news(limit = 20) {
  const rows = activity({ limit: 600 });
  const test = new Set(rows.filter((r) => r.item_id && TEST_CARD.test(r.text || '')).map((r) => r.item_id));
  const seen = new Set(), out = [], folds = new Map();
  for (const r of rows) {
    if (r.actor === 'owner' || STEPS.has(r.verb) || test.has(r.item_id) || TEST_CARD.test(r.text || '')) continue;
    if (r.item_id) { const p = `${r.actor} ${r.item_id}`; if (seen.has(p)) continue; seen.add(p); }
    const k = FOLDED[r.verb] && `${r.actor} ${r.verb} ${new Date(r.ts).toDateString()}`;
    if (k) { if (folds.has(k)) { folds.get(k).rows.push(r); continue; } const f = { fold: true, rows: [r] }; folds.set(k, f); out.push(f); } else out.push(r);
  }
  return out.flatMap((r) => (!r.fold ? [r] : r.rows.length < 3 ? r.rows : [{ ...r.rows[0], item_id: null, text: FOLDED[r.rows[0].verb](r.rows.length) }]))
    .sort((a, b) => b.id - a.id).slice(0, limit);
}

// ---- items ----
// Shared spaces (shared.js) say here who may change a post. Each throws when they may not.
export const guard = { create: null, update: null, trash: null };
const ITEM_FIELDS = ['title', 'kind', 'stage', 'pillar', 'hook', 'caption', 'script', 'notes', 'media', 'source_dir', 'trial',
  'trial_strategy', 'share_to_feed', 'scheduled_at', 'published_at', 'ig_media_id', 'permalink', 'error', 'created_by', 'sort',
  'client', 'captions', 'meta'];

function hydrate(r) {
  if (!r) return null;
  return { ...r, media: JSON.parse(r.media || '[]'), captions: JSON.parse(r.captions || '{}'), meta: JSON.parse(r.meta || '{}'),
    client: r.client || HOUSE, trial: !!r.trial, share_to_feed: !!r.share_to_feed };
}
export const getItem = (id) => hydrate(db.prepare('SELECT * FROM items WHERE id = ?').get(id));
export const listItems = () => db.prepare('SELECT * FROM items ORDER BY sort DESC, updated_at DESC').all().map(hydrate);

// A title is one line. A whole script pasted into it by mistake stays readable, and nothing endless reaches the screens.
const oneLine = (t) => String(t ?? '').replace(/\s*\n\s*/g, ' ').slice(0, 1000);
export function createItem(data) {
  const id = data.id || newId();
  if (data.title) data = { ...data, title: oneLine(data.title) };
  const row = { title: 'Untitled', kind: 'reel', stage: 'idea', media: [], created_by: 'owner', sort: Date.now(), client: HOUSE, ...data };
  guard.create?.(row);
  const cols = ['id', 'created_at', 'updated_at', ...ITEM_FIELDS.filter((f) => row[f] !== undefined)];
  const vals = [id, now(), now(), ...ITEM_FIELDS.filter((f) => row[f] !== undefined).map((f) => encode(f, row[f]))];
  db.prepare(`INSERT INTO items(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...vals);
  changed('items');
  return getItem(id);
}
// Words Cook already has stay as they were sent, whoever writes: a job that finishes late (Claude's captions, the week
// files) must not make HQ show something that isn't what goes out. The routes say no first; this is the last stop.
function asSent(id, patch) {
  if (!('captions' in patch) && !('caption' in patch)) return patch;
  const cur = getItem(id);
  if (!cookLocked(cur)) return patch;
  const out = { ...patch };
  if (out.captions) out.captions = Object.fromEntries([...new Set([...Object.keys(out.captions), ...Object.keys(cur.captions || {})])]
    .map((p) => [p, sentWords(cur, p) ? cur.captions?.[p] : out.captions[p]]).filter(([, v]) => v !== undefined));
  if ('caption' in out && sentWords(cur, 'instagram')) delete out.caption;
  return out;
}
// raw: from the cloud, where the words were checked already on the computer that changed them.
export function updateItem(id, given, { raw = false } = {}) {
  guard.update?.(id, given);
  const patch = raw ? { ...given } : asSent(id, given);
  if (typeof patch.title === 'string') patch.title = oneLine(patch.title);
  const keys = Object.keys(patch).filter((k) => ITEM_FIELDS.includes(k));
  if (!keys.length) return getItem(id);
  db.prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...keys.map((k) => encode(k, patch[k])), now(), id);
  changed('items');
  return getItem(id);
}
export function deleteItem(id) {
  guard.trash?.(id);
  db.prepare('DELETE FROM items WHERE id = ?').run(id);
  changed('items');
}

// ---- Recently deleted ----
// Deleting a post moves its whole row (as JSON) to `trash`; restoring puts it back under the same id. After
// TRASH_DAYS the row goes for good, with the files HQ itself made for it (data/uploads/<id>/, data/covers/<id>-*).
// Footage in Drive or the content folders is never touched.
export const TRASH_DAYS = 30;
db.exec(`CREATE TABLE IF NOT EXISTS trash (
  id TEXT PRIMARY KEY, title TEXT, client TEXT, kind TEXT, stage TEXT, scheduled_at TEXT, row TEXT NOT NULL, deleted_at TEXT NOT NULL
)`);
const itemCols = () => db.prepare('PRAGMA table_info(items)').all().map((c) => c.name);

export function trashItem(id) {
  const raw = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!raw) return null;
  guard.trash?.(id);
  db.exec('BEGIN');
  try {
    db.prepare('INSERT OR REPLACE INTO trash(id, title, client, kind, stage, scheduled_at, row, deleted_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(id, raw.title, raw.client || HOUSE, raw.kind, raw.stage, raw.scheduled_at, JSON.stringify(raw), now());
    db.prepare('DELETE FROM items WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  changed('items');
  return hydrate(raw);
}

export function listTrash() {
  return db.prepare('SELECT id, title, client, kind, stage, scheduled_at, deleted_at FROM trash ORDER BY deleted_at DESC').all()
    .map((r) => ({ ...r, client: r.client || HOUSE, purgeAt: new Date(Date.parse(r.deleted_at) + TRASH_DAYS * 864e5).toISOString() }));
}

export function restoreItem(id) {
  const t = db.prepare('SELECT * FROM trash WHERE id = ?').get(id);
  if (!t) { const e = new Error('It’s no longer in Recently deleted.'); e.status = 404; throw e; }
  if (db.prepare('SELECT 1 FROM items WHERE id = ?').get(id)) { const e = new Error('A post with the same id is already back.'); e.status = 409; throw e; }
  const row = JSON.parse(t.row);
  guard.create?.(row);
  const cols = itemCols().filter((c) => c in row);
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO items(${cols.join(',')}) VALUES(${cols.map(() => '?').join(',')})`).run(...cols.map((c) => row[c]));
    db.prepare('DELETE FROM trash WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  changed('items');
  return getItem(id);
}

// Does anything else on the calendar (or in Recently deleted) still name this file: another card's pictures, the clips a
// trim can bring back, a cover? Then it must not be moved, changed or deleted for this card alone.
export function usedElsewhere(file, id) {
  const j = JSON.stringify(file).slice(1, -1);
  return !!db.prepare("SELECT 1 FROM items WHERE id != ? AND (instr(media, ?) OR instr(meta, ?)) LIMIT 1").get(id, j, j)
    || !!db.prepare('SELECT 1 FROM trash WHERE id != ? AND instr(row, ?) LIMIT 1').get(id, j);
}

// Gone for good: the row and HQ's own files for it, unless a recycled or repurposed copy still uses them. Only ids HQ makes (hex) reach the file paths.
export function purgeTrash(id) {
  const t = db.prepare('SELECT id, title FROM trash WHERE id = ?').get(id);
  if (!t) return null;
  db.prepare('DELETE FROM trash WHERE id = ?').run(id);
  if (/^[0-9a-f]{6,32}$/.test(id)) {
    const own = path.join(DATA_DIR, 'uploads', id);
    if (!usedElsewhere(own + path.sep, id)) fs.rmSync(own, { recursive: true, force: true });
    const covers = path.join(DATA_DIR, 'covers');
    if (fs.existsSync(covers)) for (const f of fs.readdirSync(covers)) if (f.startsWith(`${id}-`) && !usedElsewhere(f, id)) fs.rmSync(path.join(covers, f), { force: true });
  }
  changed('items');
  return t;
}

export function purgeOldTrash() {
  const cut = new Date(Date.now() - TRASH_DAYS * 864e5).toISOString();
  return db.prepare('SELECT id FROM trash WHERE deleted_at < ?').all(cut).map((r) => purgeTrash(r.id)).filter(Boolean);
}
function encode(field, v) {
  if (WIN && field === 'source_dir') v = tidyPath(v);
  if (WIN && field === 'media') v = (v || []).map((m) => (m?.path ? { ...m, path: tidyPath(m.path) } : m));
  if (WIN && field === 'meta' && v) v = { ...v, ...(v.driveFile ? { driveFile: tidyPath(v.driveFile) } : {}), ...(v.driveFolder ? { driveFolder: tidyPath(v.driveFolder) } : {}) };
  if (field === 'media') return JSON.stringify(v || []);
  if (field === 'captions' || field === 'meta') return JSON.stringify(v || {});
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v ?? null;
}
