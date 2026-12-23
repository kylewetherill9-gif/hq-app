// Instagram for the client spaces (every space but your own): comments on its posts and its
// DMs, read into HQ's Inbox (server/inbox.js) next to the house account. Each space has its own IG_*__SLUG keys
// (instagram.js `key`); a space can reuse the house's system-user token. The house account keeps its own ig_* tables;
// these igs_* tables carry an `acct` column (the space's slug), so another space needs no new code.
// Reading runs inside the sync loop (sync.js) and only fetches comments for posts whose comment count moved (every recent
// post on a full pass). Replying, hiding, deleting and DMs happen only when the owner does them in the Inbox (index.js
// routes); auto-reply rules stay on the house account and never read these tables.
import crypto from 'node:crypto';
import { db, now, changed, log, getSetting, setSetting } from './db.js';
import * as IG from './instagram.js';
import { env } from './env.js';
import { listClients } from './clients.js';
import { attachmentText } from './sync.js';
import { own } from './ownpics.js';

db.exec(`
CREATE TABLE IF NOT EXISTS igs_media (
  id TEXT PRIMARY KEY, acct TEXT, caption TEXT, media_type TEXT, media_url TEXT, thumbnail_url TEXT, permalink TEXT,
  timestamp TEXT, comments_count INTEGER, comments_seen INTEGER, fetched_at TEXT
);
CREATE TABLE IF NOT EXISTS igs_comments (
  id TEXT PRIMARY KEY, acct TEXT, media_id TEXT, parent_id TEXT, username TEXT, from_id TEXT, text TEXT, timestamp TEXT,
  like_count INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, mine INTEGER DEFAULT 0, answered INTEGER DEFAULT 0, done INTEGER DEFAULT 0, snooze TEXT
);
CREATE INDEX IF NOT EXISTS igs_comments_parent ON igs_comments(parent_id);
CREATE TABLE IF NOT EXISTS igs_threads (
  id TEXT PRIMARY KEY, acct TEXT, other_id TEXT, other_username TEXT, updated_time TEXT, last_text TEXT,
  last_from_me INTEGER DEFAULT 0, last_inbound TEXT, done INTEGER DEFAULT 0, snooze TEXT
);
CREATE TABLE IF NOT EXISTS igs_messages (
  id TEXT PRIMARY KEY, acct TEXT, thread_id TEXT, from_id TEXT, from_username TEXT, text TEXT, created_time TEXT, mine INTEGER, attachments TEXT
);
CREATE INDEX IF NOT EXISTS igs_messages_thread ON igs_messages(thread_id);
CREATE TABLE IF NOT EXISTS igs_days (acct TEXT, day TEXT, reach INTEGER, PRIMARY KEY (acct, day));
`);
// Likes and each post's own numbers (views, reach, saves, shares), for Insights (server/results.js).
for (const col of ['like_count INTEGER', 'insights TEXT', 'insights_at TEXT']) { try { db.exec(`ALTER TABLE igs_media ADD COLUMN ${col}`); } catch {} }

// ---------- which spaces ----------
const spaces = () => listClients().filter((c) => !c.house && IG.connected(c.slug));
export const any = () => spaces().length > 0;
const handle = (slug) => env(IG.key('IG_USERNAME', slug)) || null;
export const handles = () => spaces().map((c) => handle(c.slug)).filter(Boolean);

// ---------- reading ----------
// Meta's rate-limit errors stop the pass instead of spending more calls; the next pass picks up what this one missed.
const LIMIT_CODES = new Set([4, 17, 32, 613]);
const limited = (e) => LIMIT_CODES.has(e?.code) || (e?.code >= 80000 && e?.code < 80100);
const WEEK = 7 * 864e5;
const MEDIA_FIELDS = 'id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count';
const COMMENT_FIELDS = 'id,text,timestamp,username,like_count,hidden,from,replies{id,text,timestamp,username,from}';

async function syncComments(slug, full) {
  const myId = IG.userId(slug), myName = handle(slug);
  const media = await IG.igAll(`/${myId}/media`, { fields: MEDIA_FIELDS, limit: 25 }, full ? 24 : 12, slug);
  let fresh = 0;
  for (const m of media) {
    const seen = db.prepare('SELECT comments_seen FROM igs_media WHERE id = ?').get(m.id)?.comments_seen;
    db.prepare(`INSERT INTO igs_media(id, acct, caption, media_type, media_url, thumbnail_url, permalink, timestamp, like_count, comments_count, fetched_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET caption=excluded.caption, media_url=excluded.media_url,
      thumbnail_url=excluded.thumbnail_url, permalink=excluded.permalink, like_count=excluded.like_count, comments_count=excluded.comments_count, fetched_at=excluded.fetched_at`)
      .run(m.id, slug, m.caption || '', m.media_type ?? null, m.media_url || null, m.thumbnail_url || null, m.permalink ?? null, m.timestamp ?? null, m.like_count ?? null, m.comments_count ?? 0, now());
    if (!m.comments_count || (!full && seen === m.comments_count)) continue;
    let rows;
    try { rows = await IG.igAll(`/${m.id}/comments`, { fields: COMMENT_FIELDS, limit: 50 }, 200, slug); }
    catch (e) { if (limited(e)) throw e; continue; }
    for (const c of rows) {
      const mine = c.username === myName || c.from?.id === myId;
      const replies = c.replies?.data || [];
      const answered = replies.some((r) => r.username === myName || r.from?.id === myId) ? 1 : 0;
      const existed = !!db.prepare('SELECT 1 FROM igs_comments WHERE id = ?').get(c.id);
      // A comment first seen more than a week old starts as done, so connecting a space doesn't fill the Inbox with its backlog.
      const stale = !existed && Date.now() - Date.parse(c.timestamp || 0) > WEEK ? 1 : 0;
      if (!mine && !existed && !stale) fresh++;
      db.prepare(`INSERT INTO igs_comments(id, acct, media_id, parent_id, username, from_id, text, timestamp, like_count, hidden, mine, answered, done)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text, like_count=excluded.like_count,
        hidden=excluded.hidden, answered=MAX(igs_comments.answered, excluded.answered)`)
        .run(c.id, slug, m.id, null, c.username ?? null, c.from?.id || null, c.text ?? '', c.timestamp ?? null, c.like_count || 0, c.hidden ? 1 : 0, mine ? 1 : 0, answered, stale);
      for (const r of replies) {
        const rMine = r.username === myName || r.from?.id === myId;
        db.prepare(`INSERT INTO igs_comments(id, acct, media_id, parent_id, username, from_id, text, timestamp, mine, answered)
          VALUES(?,?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING`).run(r.id, slug, m.id, c.id, r.username ?? null, r.from?.id || null, r.text ?? '', r.timestamp ?? null, rMine ? 1 : 0);
      }
    }
    db.prepare('UPDATE igs_media SET comments_seen = ? WHERE id = ?').run(m.comments_count, m.id);
  }
  return fresh;
}

// Views, reach, saves and shares, one call per post: every 6 hours while a post is new (two weeks), then once a week, at
// most 12 posts a pass. A post Instagram has no numbers for (posted before the account went professional) is left alone.
async function syncNumbers(slug) {
  const due = db.prepare('SELECT id, timestamp, insights_at FROM igs_media WHERE acct = ? ORDER BY timestamp DESC').all(slug).filter((m) => {
    const read = Date.parse(m.insights_at || 0) || 0, young = Date.now() - Date.parse(m.timestamp) < 2 * WEEK;
    return Date.now() - read > (young ? 6 * 36e5 : WEEK);
  }).slice(0, 12);
  for (const m of due) {
    let out = null;
    try {
      const r = await IG.ig(`/${m.id}/insights`, { acct: slug, params: { metric: 'views,reach,saved,shares,total_interactions' } });
      out = Object.fromEntries((r.data || []).map((d) => [d.name, d.values?.[0]?.value ?? d.total_value?.value ?? null]));
    } catch (e) { if (limited(e)) throw e; }
    db.prepare('UPDATE igs_media SET insights = COALESCE(?, insights), insights_at = ? WHERE id = ?').run(out ? JSON.stringify(out) : null, now(), m.id);
  }
}

// How many accounts the space reached, day by day, for Insights: one call every 3 hours covers the last 30 days. Instagram
// counts a day until midnight in California and stamps it with the moment it ended.
async function syncDays(slug) {
  const key = `igs_days_at:${slug}`, until = Math.floor(Date.now() / 1000);
  if (Date.now() - Date.parse(getSetting(key) || 0) < 3 * 36e5) return;
  setSetting(key, now());
  try {
    const r = await IG.ig(`/${IG.userId(slug)}/insights`, { acct: slug, params: { metric: 'reach', period: 'day', since: until - 29 * 86400, until } });
    const put = db.prepare('INSERT INTO igs_days(acct, day, reach) VALUES(?, ?, ?) ON CONFLICT(acct, day) DO UPDATE SET reach = excluded.reach');
    for (const v of r.data?.[0]?.values || []) {
      const end = Date.parse(v.end_time);
      if (end && Number.isFinite(v.value)) put.run(slug, new Date(end - 6 * 36e5).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }), v.value);
    }
  } catch (e) { if (limited(e)) throw e; console.error('daily reach', slug, e.message); }
}

async function syncDms(slug) {
  const myId = IG.userId(slug);
  // The 10 most recent conversations: one page. Reading a conversation is slow on Meta's side (3–8 s) and counts against
  // your Meta app's hourly time budget, so a thread is read again only when it changed, one quiet for a week is never
  // read (the list is newest first, so the loop stops there; Instagram only allows a reply within 24 hours anyway, and a
  // new message brings it back), and a thread that fails to read is left for the next pass.
  const threads = (await IG.ig(`/${myId}/conversations`, { acct: slug, params: { platform: 'instagram', fields: 'id,updated_time,participants', limit: 10 } })).data || [];
  let fresh = 0;
  for (const t of threads) {
    if (Date.now() - Date.parse(t.updated_time || 0) > WEEK) break;
    const other = (t.participants?.data || []).find((p) => p.id !== myId) || {};
    const known = db.prepare('SELECT updated_time FROM igs_threads WHERE id = ?').get(t.id);
    if (known && known.updated_time === t.updated_time) continue;
    let msgs;
    try {
      const r = await IG.ig(`/${t.id}`, { acct: slug, params: { fields: 'messages.limit(20){id,created_time,from,to,message,attachments}' } });
      msgs = r.messages?.data || [];
    } catch (e) { if (limited(e)) throw e; continue; }
    for (const m of msgs) {
      const mine = m.from?.id === myId ? 1 : 0;
      if (!mine && known && !db.prepare('SELECT 1 FROM igs_messages WHERE id = ?').get(m.id)) fresh++;
      db.prepare(`INSERT INTO igs_messages(id, acct, thread_id, from_id, from_username, text, created_time, mine, attachments)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
        .run(m.id, slug, t.id, m.from?.id ?? null, m.from?.username ?? null, m.message || '', m.created_time ?? null, mine, m.attachments ? JSON.stringify(m.attachments.data || m.attachments) : null);
    }
    const last = msgs[0];
    const lastIn = msgs.find((m) => m.from?.id !== myId);
    // A conversation first seen with nothing from them in the last week starts as done: Instagram only lets the account
    // reply for 24 hours after their last message, so an old one can't be answered from HQ anyway.
    const stale = !known && (!lastIn?.created_time || Date.now() - Date.parse(lastIn.created_time) > WEEK) ? 1 : 0;
    db.prepare(`INSERT INTO igs_threads(id, acct, other_id, other_username, updated_time, last_text, last_from_me, last_inbound, done)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET other_username=excluded.other_username, updated_time=excluded.updated_time,
      last_text=excluded.last_text, last_from_me=excluded.last_from_me, last_inbound=excluded.last_inbound,
      done=CASE WHEN excluded.last_from_me = 0 THEN 0 ELSE igs_threads.done END,
      snooze=CASE WHEN excluded.last_from_me = 0 THEN NULL ELSE igs_threads.snooze END`)
      .run(t.id, slug, other.id ?? null, other.username ?? null, t.updated_time ?? null, last?.message || attachmentText(last?.attachments), last?.from?.id === myId ? 1 : 0, lastIn?.created_time || null, stale);
  }
  return fresh;
}

// One step of syncAll. A space that fails (say, its DMs aren't shared with apps) reports it without stopping the others.
// The spaces share the house app's Meta call budget, so they read at most every 10 minutes (every full pass, and a
// light pass only when 10 minutes have gone by), and after a rate-limit error they wait 30 minutes.
let lastRun = 0, pausedUntil = 0;
const clock = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export async function syncSpaces({ full = false } = {}) {
  if (Date.now() < pausedUntil) throw new Error(`Waiting out Meta’s rate limit until ${clock(pausedUntil)}`);
  if (!full && Date.now() - lastRun < 10 * 60e3) return;
  lastRun = Date.now();
  const errors = [];
  const note = (what, e) => { errors.push(`${what}: ${e.message}`); if (limited(e)) pausedUntil = Date.now() + 30 * 60e3; };
  // DMs hold off while Meta's app budget runs high (the house's Facebook Page shares it); comments and posts don't count
  // against it, so they keep syncing.
  const used = IG.appUsage();
  const dmsWait = used >= 75 ? `paused while Meta’s app budget is at ${Math.round(used)}%` : null;
  for (const c of spaces()) {
    if (Date.now() < pausedUntil) break;
    let comments = 0, dms = 0;
    try { comments = await syncComments(c.slug, full); } catch (e) { note(`${c.name} comments`, e); }
    if (Date.now() < pausedUntil) break;
    try { await syncNumbers(c.slug); if (full) await syncDays(c.slug); } catch (e) { note(`${c.name} post numbers`, e); }
    if (Date.now() < pausedUntil) break;
    // DMs only on the full pass (every 20 min): reading conversations is what counts against Meta's app budget, and one
    // DM read takes 3–8 s of it.
    // A pause is only a problem once the last good DM read is over an hour old (settings.igs_dms_ok, per space).
    const okAt = Date.parse((getSetting('igs_dms_ok') || {})[c.slug] || 0);
    if (full && dmsWait) { if (Date.now() - okAt > 60 * 60e3) errors.push(`${c.name} DMs ${dmsWait}`); }
    else if (full) {
      try { dms = await syncDms(c.slug); setSetting('igs_dms_ok', { ...(getSetting('igs_dms_ok') || {}), [c.slug]: now() }); }
      catch (e) { note(`${c.name} DMs`, e); }
    }
    if (comments) log('instagram', 'comments', `${comments} new comment${comments > 1 ? 's' : ''} on @${handle(c.slug)}`);
    if (dms) log('instagram', 'dms', `${dms} new DM${dms > 1 ? 's' : ''} to @${handle(c.slug)}`);
  }
  changed('inbox');
  if (errors.length) throw new Error(errors.join(' · '));
}

// ---------- the Inbox ----------
const snoozed = (s) => !!s && Date.parse(s) > Date.now();
export function rows(intentOf) {
  const names = new Map(spaces().map((c) => [c.slug, { account: handle(c.slug) ? `@${handle(c.slug)}` : c.name, spaceName: c.name }]));
  if (!names.size) return [];
  const media = new Map(db.prepare('SELECT id, thumbnail_url, media_url, media_type, permalink, caption FROM igs_media').all().map((m) => [m.id, m]));
  const comments = db.prepare('SELECT * FROM igs_comments WHERE parent_id IS NULL AND mine = 0 ORDER BY timestamp DESC LIMIT 500').all().filter((c) => names.has(c.acct)).map((c) => {
    const m = media.get(c.media_id) || {};
    return { platform: 'instagram', ...names.get(c.acct), space: c.acct, type: 'comment', id: c.id, username: c.username, text: c.text, time: c.timestamp, hidden: !!c.hidden,
      likes: c.like_count, intent: intentOf(c.text), snooze: snoozed(c.snooze) ? c.snooze : null,
      needsReply: !c.answered && !c.done && !c.hidden && !snoozed(c.snooze), done: !!c.done, answered: !!c.answered,
      post: { id: c.media_id, thumb: own(m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url || m.thumbnail_url), permalink: m.permalink, caption: (m.caption || '').slice(0, 90) } };
  });
  const dms = db.prepare('SELECT * FROM igs_threads ORDER BY updated_time DESC LIMIT 200').all().filter((t) => names.has(t.acct)).map((t) => ({
    platform: 'instagram', ...names.get(t.acct), space: t.acct, type: 'dm', id: t.id, username: t.other_username || 'Instagram user', text: t.last_text, time: t.updated_time,
    intent: t.last_from_me ? null : intentOf(t.last_text), snooze: snoozed(t.snooze) ? t.snooze : null,
    needsReply: !t.last_from_me && !t.done && !snoozed(t.snooze), done: !!t.done, lastFromMe: !!t.last_from_me,
    windowEnds: t.last_inbound ? new Date(Date.parse(t.last_inbound) + 24 * 3600e3).toISOString() : null,
  }));
  return [...dms, ...comments];
}

// Which table holds this Inbox row, when it belongs to a space (null otherwise).
export function tableOf(type, id) {
  if (typeof id !== 'string') return null;
  if (type === 'dm') return db.prepare('SELECT 1 FROM igs_threads WHERE id = ?').get(id) ? 'igs_threads' : null;
  if (type === 'comment') return db.prepare('SELECT 1 FROM igs_comments WHERE id = ?').get(id) ? 'igs_comments' : null;
  return null;
}
export const owns = (type, id) => !!tableOf(type, id);

const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
export function thread(id) {
  return {
    thread: db.prepare('SELECT * FROM igs_threads WHERE id = ?').get(id),
    messages: db.prepare('SELECT * FROM igs_messages WHERE thread_id = ? ORDER BY created_time ASC').all(id).map((m) => ({ ...m, attachments: parse(m.attachments) })),
  };
}
export function comment(id) {
  return {
    comment: db.prepare('SELECT * FROM igs_comments WHERE id = ?').get(id),
    replies: db.prepare('SELECT * FROM igs_comments WHERE parent_id = ? ORDER BY timestamp ASC').all(id),
  };
}

// What Claude sees to draft a reply (inbox.js draftReply), with the space's slug so the draft uses that space's profile
// and rules, not the house's. The owner sends it, or not.
export function draftContext(type, id) {
  if (type === 'comment') {
    const c = db.prepare('SELECT * FROM igs_comments WHERE id = ?').get(id);
    if (!c) return null;
    const m = db.prepare('SELECT caption FROM igs_media WHERE id = ?').get(c.media_id);
    const replies = db.prepare('SELECT username, text, mine FROM igs_comments WHERE parent_id = ? ORDER BY timestamp ASC').all(id);
    return { slug: c.acct, who: c.username, about: `A public comment on this Instagram post of ours (@${handle(c.acct)}):\n"""${(m?.caption || '').slice(0, 800)}"""`,
      convo: [`@${c.username}: ${c.text}`, ...replies.map((r) => `${r.mine ? 'Us' : '@' + r.username}: ${r.text}`)].join('\n') };
  }
  if (type === 'dm') {
    const t = db.prepare('SELECT * FROM igs_threads WHERE id = ?').get(id);
    if (!t) return null;
    const who = t.other_username || 'them';
    const msgs = db.prepare('SELECT text, mine FROM igs_messages WHERE thread_id = ? ORDER BY created_time DESC LIMIT 12').all(id).reverse();
    return { slug: t.acct, who, about: `An Instagram direct message conversation with our account @${handle(t.acct)}.`,
      convo: msgs.map((m) => `${m.mine ? 'Us' : '@' + who}: ${m.text || '(an attachment)'}`).join('\n') };
  }
  return null;
}

// ---------- the owner's own actions (Inbox buttons; never called by Claude or a rule) ----------
const clean = (text) => String(text || '').trim();
export async function reply(id, text) {
  const t = clean(text);
  if (!t) return { error: 'Write a reply first' };
  const c = db.prepare('SELECT * FROM igs_comments WHERE id = ?').get(id);
  if (!c) return { error: 'That comment is gone' };
  const r = await IG.replyToComment(id, t, c.acct);
  db.prepare('INSERT OR IGNORE INTO igs_comments(id, acct, media_id, parent_id, username, from_id, text, timestamp, mine, answered) VALUES(?,?,?,?,?,?,?,?,1,1)')
    .run(r.id || crypto.randomUUID(), c.acct, c.media_id, id, handle(c.acct) || 'me', IG.userId(c.acct), t, now());
  db.prepare('UPDATE igs_comments SET answered = 1 WHERE id = ?').run(id);
  log('owner', 'replied', `Replied as @${handle(c.acct)} to @${c.username}: “${t.slice(0, 60)}”`);
  changed('inbox');
  return { ok: true };
}
export async function hide(id, on) {
  const c = db.prepare('SELECT acct FROM igs_comments WHERE id = ?').get(id);
  if (!c) return { error: 'That comment is gone' };
  await IG.hideComment(id, !!on, c.acct);
  db.prepare('UPDATE igs_comments SET hidden = ? WHERE id = ?').run(on ? 1 : 0, id);
  changed('inbox');
  return { ok: true };
}
export async function remove(id) {
  const c = db.prepare('SELECT acct FROM igs_comments WHERE id = ?').get(id);
  if (!c) return { error: 'That comment is gone' };
  await IG.deleteComment(id, c.acct);
  db.prepare('DELETE FROM igs_comments WHERE id = ? OR parent_id = ?').run(id, id);
  log('owner', 'deleted', `Deleted a comment on @${handle(c.acct)}`);
  changed('inbox');
  return { ok: true };
}
export async function send(id, text) {
  const t = clean(text);
  if (!t) return { error: 'Write a message first' };
  const th = db.prepare('SELECT * FROM igs_threads WHERE id = ?').get(id);
  if (!th?.other_id) return { error: 'That conversation is gone' };
  const r = await IG.sendMessage(th.other_id, t, th.acct);
  db.prepare('INSERT OR IGNORE INTO igs_messages(id, acct, thread_id, from_id, text, created_time, mine) VALUES(?,?,?,?,?,?,1)')
    .run(r.message_id || crypto.randomUUID(), th.acct, id, IG.userId(th.acct), t, now());
  db.prepare('UPDATE igs_threads SET last_text = ?, last_from_me = 1, updated_time = ? WHERE id = ?').run(t, now(), id);
  log('owner', 'replied', `DM as @${handle(th.acct)} to @${th.other_username}: “${t.slice(0, 60)}”`);
  changed('inbox');
  return { ok: true };
}
