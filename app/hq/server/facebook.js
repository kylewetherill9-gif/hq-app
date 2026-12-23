// Facebook Page: comments on the Page's posts and its Messenger chats, read into HQ's Inbox and Reports (server/inbox.js).
// It uses the same never-expiring system-user token as Instagram (instagram.js, on graph.facebook.com). The Page
// comes from /me/accounts; its Page token is fetched with it and kept in memory only, never written to disk or logged.
// Reading runs inside the Instagram sync loop (sync.js) and fetches only what changed, to stay far under Meta's Page rate
// limit. Replying, hiding, deleting and Messenger sends happen only when the owner does them in the Inbox (index.js
// routes); auto-reply rules stay Instagram-only and never read these tables.
import crypto from 'node:crypto';
import { db, now, getSetting, setSetting, changed, log } from './db.js';
import * as IG from './instagram.js';
import { own } from './ownpics.js';

const HOST = 'graph.facebook.com';
const iso = (t) => (t && Number.isFinite(Date.parse(t)) ? new Date(t).toISOString() : t || null);

db.exec(`
CREATE TABLE IF NOT EXISTS fb_posts (
  id TEXT PRIMARY KEY, message TEXT, created_time TEXT, permalink TEXT, picture TEXT, type TEXT,
  reactions INTEGER, comments INTEGER, shares INTEGER, fetched_at TEXT
);
CREATE TABLE IF NOT EXISTS fb_comments (
  id TEXT PRIMARY KEY, post_id TEXT, parent_id TEXT, name TEXT, from_id TEXT, text TEXT, created_time TEXT,
  like_count INTEGER, hidden INTEGER DEFAULT 0, mine INTEGER DEFAULT 0, answered INTEGER DEFAULT 0, done INTEGER DEFAULT 0, snooze TEXT
);
CREATE TABLE IF NOT EXISTS fb_threads (
  id TEXT PRIMARY KEY, other_id TEXT, other_name TEXT, updated_time TEXT, last_text TEXT,
  last_from_me INTEGER DEFAULT 0, last_inbound TEXT, done INTEGER DEFAULT 0, snooze TEXT
);
CREATE TABLE IF NOT EXISTS fb_messages (
  id TEXT PRIMARY KEY, thread_id TEXT, from_id TEXT, from_name TEXT, text TEXT, created_time TEXT, mine INTEGER, attachments TEXT
);
CREATE TABLE IF NOT EXISTS fb_snapshots (day TEXT PRIMARY KEY, followers INTEGER);
`);

// ---------- the Page and its token ----------
let page = null; // { id, name, token, at }: memory only
async function getPage(force = false) {
  if (!IG.connected() || !IG.isFacebookHost()) throw new IG.IGError({ message: 'Facebook needs the Meta system-user token in Settings → Accounts' }, 401);
  if (page && !force && Date.now() - page.at < 3600e3) return page;
  const r = await IG.ig('/me/accounts', { host: HOST, params: { fields: 'id,name,access_token', limit: 25 } });
  const want = getSetting('fb_page')?.id;
  const p = (r.data || []).find((x) => x.id === want) || r.data?.[0];
  if (!p?.access_token) throw new IG.IGError({ message: 'The token can’t manage a Facebook Page yet. Give your system user access to the Page in Meta Business Settings.' }, 403);
  page = { id: p.id, name: p.name, token: p.access_token, at: Date.now() };
  return page;
}
async function fb(pathname, opts = {}) {
  const p = await getPage();
  try { return await IG.ig(pathname, { ...opts, host: HOST, tokenOverride: p.token }); }
  catch (e) { if (e.code === 190) page = null; throw e; } // expired or revoked: fetch a fresh Page token next time
}
// Follow `paging.next` up to `max` rows (the next link carries the query; the token stays in the header).
async function fbAll(pathname, params, max = 100) {
  let res = await fb(pathname, { params });
  const rows = [...(res.data || [])];
  while (res.paging?.next && rows.length < max) {
    res = await fb(res.paging.next);
    rows.push(...(res.data || []));
  }
  return rows.slice(0, max);
}

export const live = () => IG.connected() && IG.isFacebookHost() && !!getSetting('fb_page')?.id;
export const pageName = () => getSetting('fb_page')?.name || null;
export const followers = () => getSetting('fb_page')?.followers ?? null;

// ---------- sync ----------
const POST_FIELDS = 'id,message,created_time,permalink_url,full_picture,status_type,shares,reactions.summary(total_count).limit(0),comments.summary(true).limit(0)';
const postType = (s = '') => (/video/.test(s) ? 'Video' : /photo/.test(s) ? 'Photo' : 'Post');
// A comment that is only a GIF, sticker or photo has no text: say what it is instead.
const attachText = (a) => (!a ? '' : /sticker/.test(a.type) ? '😀 Sticker' : /animated|gif/.test(a.type) ? '🎞️ GIF'
  : /photo|image/.test(a.type) ? '📷 Photo' : /video/.test(a.type) ? '🎥 Video' : '📎 Attachment');
// The same for a Messenger message: its text, else its sticker, else what its first attachment is.
const msgText = (m) => {
  if (!m) return '';
  if (m.message) return m.message;
  if (m.sticker) return '😀 Sticker';
  const a = (m.attachments?.data || m.attachments || [])[0];
  return !a ? '' : a.image_data ? '📷 Photo' : a.video_data ? '🎥 Video' : '📎 Attachment';
};
const HIDDEN_MSG = 'A message Facebook doesn’t share with apps. Open it in Messenger to see it.';

// full: every recent post's comments and the follower count; otherwise only posts whose comment count changed.
// After Meta's app-wide rate limit (code 4 and kin), wait 15 minutes before trying again: while throttled, every refused
// call still adds to the hour's usage, so retrying each 3-minute pass only stretches the outage.
let pausedUntil = 0;
const LIMITED = new Set([4, 17, 32, 613]);
export async function syncFacebook({ full = false } = {}) {
  if (Date.now() < pausedUntil) throw new Error(`Waiting out Meta’s rate limit until ${new Date(pausedUntil).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`);
  try { await syncPage(full); }
  catch (e) { if (LIMITED.has(e?.code)) pausedUntil = Date.now() + 15 * 60e3; throw e; }
}
async function syncPage(full) {
  const p = await getPage(full);
  const prev = getSetting('fb_page') || {};
  if (prev.id !== p.id || prev.name !== p.name) setSetting('fb_page', { id: p.id, name: p.name, followers: prev.id === p.id ? prev.followers ?? null : null });
  const fresh = await syncPosts(p, full);
  const dms = await syncMessenger(p);
  if (full || followers() == null) await snapshot(p);
  if (fresh) log('facebook', 'comments', `${fresh} new Facebook comment${fresh > 1 ? 's' : ''}`);
  if (dms) log('facebook', 'dms', `${dms} new Messenger message${dms > 1 ? 's' : ''}`);
  changed('inbox');
}

async function syncPosts(p, full) {
  const posts = (await fb(`/${p.id}/published_posts`, { params: { fields: POST_FIELDS, limit: 25 } })).data || [];
  let fresh = 0;
  for (const x of posts) {
    const count = x.comments?.summary?.total_count ?? 0;
    const old = db.prepare('SELECT comments FROM fb_posts WHERE id = ?').get(x.id);
    db.prepare(`INSERT INTO fb_posts(id, message, created_time, permalink, picture, type, reactions, comments, shares, fetched_at)
      VALUES(?,?,?,?,?,?,?,NULL,?,?) ON CONFLICT(id) DO UPDATE SET message=excluded.message, permalink=excluded.permalink,
      picture=excluded.picture, reactions=excluded.reactions, shares=excluded.shares, fetched_at=excluded.fetched_at`)
      .run(x.id, x.message || '', iso(x.created_time), x.permalink_url || null, x.full_picture || null, postType(x.status_type),
        x.reactions?.summary?.total_count ?? 0, x.shares?.count ?? 0, now());
    // Read its comments when the count moved (or on a full pass), and only then record the count, so a failed read retries.
    if ((full || old?.comments !== count) && (count || old?.comments)) fresh += await syncComments(p, x.id);
    db.prepare('UPDATE fb_posts SET comments = ? WHERE id = ?').run(count, x.id);
  }
  return fresh;
}

async function syncComments(p, postId) {
  const rows = await fbAll(`/${postId}/comments`, { fields: 'id,message,attachment{type},created_time,from,like_count,is_hidden,comments.limit(25){id,message,attachment{type},created_time,from}', filter: 'toplevel', limit: 50 }, 200);
  let fresh = 0;
  for (const c of rows) {
    // Facebook leaves out who commented unless they allow apps to see it: those show as "Facebook user".
    const mine = c.from?.id === p.id;
    const replies = c.comments?.data || [];
    const answered = replies.some((r) => r.from?.id === p.id) ? 1 : 0;
    if (!mine && !db.prepare('SELECT 1 FROM fb_comments WHERE id = ?').get(c.id)) fresh++;
    db.prepare(`INSERT INTO fb_comments(id, post_id, parent_id, name, from_id, text, created_time, like_count, hidden, mine, answered)
      VALUES(?,?,NULL,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text, name=COALESCE(excluded.name, fb_comments.name),
      like_count=excluded.like_count, hidden=excluded.hidden, answered=MAX(fb_comments.answered, excluded.answered)`)
      .run(c.id, postId, c.from?.name || null, c.from?.id || null, c.message || attachText(c.attachment), iso(c.created_time), c.like_count || 0, c.is_hidden ? 1 : 0, mine ? 1 : 0, answered);
    for (const r of replies) {
      db.prepare(`INSERT INTO fb_comments(id, post_id, parent_id, name, from_id, text, created_time, mine, answered)
        VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING`)
        .run(r.id, postId, c.id, r.from?.name || null, r.from?.id || null, r.message || attachText(r.attachment), iso(r.created_time), r.from?.id === p.id ? 1 : 0);
    }
  }
  return fresh;
}

async function syncMessenger(p) {
  const threads = await fbAll(`/${p.id}/conversations`, { platform: 'messenger', fields: 'id,updated_time,participants', limit: 25 }, 50);
  let fresh = 0;
  for (const t of threads) {
    const updated = iso(t.updated_time);
    const known = db.prepare('SELECT updated_time FROM fb_threads WHERE id = ?').get(t.id);
    if (known && known.updated_time === updated) continue;
    const other = (t.participants?.data || []).find((x) => x.id !== p.id) || {}; // name and id only: the email is never stored
    let msgs;
    try { msgs = (await fb(`/${t.id}`, { params: { fields: 'messages.limit(20){id,created_time,from,message,sticker,attachments}' } })).messages?.data || []; }
    catch (e) { if ([4, 17, 32, 613].includes(e?.code) || /limit/i.test(e?.message || '')) throw e; continue; } // one bad chat must not stop the rest
    for (const m of msgs) {
      const mine = m.from?.id === p.id ? 1 : 0;
      if (!mine && known && !db.prepare('SELECT 1 FROM fb_messages WHERE id = ?').get(m.id)) fresh++;
      db.prepare(`INSERT INTO fb_messages(id, thread_id, from_id, from_name, text, created_time, mine, attachments)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
        .run(m.id, t.id, m.from?.id || null, m.from?.name || null, m.message || (m.sticker ? '😀 Sticker' : ''), iso(m.created_time), mine, m.attachments ? JSON.stringify(m.attachments.data || m.attachments) : null);
    }
    const last = msgs[0]; // newest first
    const lastIn = msgs.find((m) => m.from?.id !== p.id);
    const lastText = msgText(last);
    db.prepare(`INSERT INTO fb_threads(id, other_id, other_name, updated_time, last_text, last_from_me, last_inbound, done)
      VALUES(?,?,?,?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET other_name=excluded.other_name, updated_time=excluded.updated_time,
      last_text=excluded.last_text, last_from_me=excluded.last_from_me, last_inbound=excluded.last_inbound,
      done=CASE WHEN excluded.last_from_me = 0 THEN 0 ELSE fb_threads.done END,
      snooze=CASE WHEN excluded.last_from_me = 0 THEN NULL ELSE fb_threads.snooze END`)
      .run(t.id, other.id || null, other.name || null, updated, lastText, last?.from?.id === p.id ? 1 : 0, iso(lastIn?.created_time));
  }
  return fresh;
}

async function snapshot(p) {
  const f = await fb(`/${p.id}`, { params: { fields: 'followers_count,fan_count' } });
  const n = f.followers_count ?? f.fan_count ?? null;
  setSetting('fb_page', { id: p.id, name: p.name, followers: n });
  if (n != null) db.prepare('INSERT INTO fb_snapshots(day, followers) VALUES(?, ?) ON CONFLICT(day) DO UPDATE SET followers = excluded.followers').run(now().slice(0, 10), n);
}

// ---------- the Inbox ----------
const snoozed = (s) => !!s && Date.parse(s) > Date.now();
export function rows(intentOf) {
  const account = pageName();
  const posts = new Map(db.prepare('SELECT id, message, permalink, picture FROM fb_posts').all().map((x) => [x.id, x]));
  const comments = db.prepare('SELECT * FROM fb_comments WHERE parent_id IS NULL AND mine = 0 ORDER BY created_time DESC LIMIT 500').all().map((c) => {
    const m = posts.get(c.post_id) || {};
    return { platform: 'facebook', account, type: 'comment', id: c.id, username: c.name || 'Facebook user', text: c.text, time: c.created_time, hidden: !!c.hidden,
      likes: c.like_count, intent: intentOf(c.text), snooze: snoozed(c.snooze) ? c.snooze : null,
      needsReply: !c.answered && !c.done && !c.hidden && !snoozed(c.snooze), done: !!c.done, answered: !!c.answered,
      post: { id: c.post_id, thumb: own(m.picture), permalink: m.permalink || null, caption: (m.message || '').slice(0, 90) } };
  });
  const dms = db.prepare('SELECT * FROM fb_threads ORDER BY updated_time DESC LIMIT 200').all().map((t) => ({
    platform: 'facebook', account, type: 'dm', id: t.id, username: t.other_name || 'Messenger user', text: t.last_text || (t.last_from_me ? '' : HIDDEN_MSG), time: t.updated_time,
    intent: t.last_from_me ? null : intentOf(t.last_text), snooze: snoozed(t.snooze) ? t.snooze : null,
    needsReply: !t.last_from_me && !t.done && !snoozed(t.snooze), done: !!t.done, lastFromMe: !!t.last_from_me,
    // Messenger, like Instagram, lets a Page reply for 24 hours after the person's last message.
    windowEnds: t.last_inbound ? new Date(Date.parse(t.last_inbound) + 24 * 3600e3).toISOString() : null,
  }));
  return [...dms, ...comments];
}

// Which table holds this Inbox row, when it is a Facebook one (null otherwise: then it is Instagram's).
export function tableOf(type, id) {
  if (typeof id !== 'string') return null;
  if (type === 'dm') return db.prepare('SELECT 1 FROM fb_threads WHERE id = ?').get(id) ? 'fb_threads' : null;
  if (type === 'comment') return db.prepare('SELECT 1 FROM fb_comments WHERE id = ?').get(id) ? 'fb_comments' : null;
  return null;
}
export const owns = (type, id) => !!tableOf(type, id);

export function thread(id) {
  return {
    thread: db.prepare('SELECT * FROM fb_threads WHERE id = ?').get(id),
    messages: db.prepare('SELECT * FROM fb_messages WHERE thread_id = ? ORDER BY created_time ASC').all(id).map((m) => {
      let attachments = null;
      try { attachments = m.attachments ? JSON.parse(m.attachments) : null; } catch {}
      return { ...m, text: m.text || (attachments ? '' : HIDDEN_MSG), attachments };
    }),
  };
}
export function comment(id) {
  const c = db.prepare('SELECT * FROM fb_comments WHERE id = ?').get(id);
  return {
    comment: c ? { ...c, username: c.name || 'Facebook user', timestamp: c.created_time } : null,
    replies: db.prepare('SELECT * FROM fb_comments WHERE parent_id = ? ORDER BY created_time ASC').all(id).map((r) => ({ ...r, username: r.name || 'Facebook user', timestamp: r.created_time })),
  };
}

// What Claude sees to draft a reply (inbox.js draftReply). The owner sends it, or not.
export function draftContext(type, id) {
  if (type === 'comment') {
    const c = db.prepare('SELECT * FROM fb_comments WHERE id = ?').get(id);
    if (!c) return null;
    const m = db.prepare('SELECT message FROM fb_posts WHERE id = ?').get(c.post_id);
    const replies = db.prepare('SELECT name, text, mine FROM fb_comments WHERE parent_id = ? ORDER BY created_time ASC').all(id);
    const who = c.name || 'them';
    return { who, about: `A public comment on this post on our Facebook Page:\n"""${(m?.message || '').slice(0, 800)}"""`,
      convo: [`${who}: ${c.text}`, ...replies.map((r) => `${r.mine ? 'Us' : r.name || 'Someone'}: ${r.text}`)].join('\n') };
  }
  if (type === 'dm') {
    const t = db.prepare('SELECT * FROM fb_threads WHERE id = ?').get(id);
    if (!t) return null;
    const who = t.other_name || 'them';
    const msgs = db.prepare('SELECT text, mine FROM fb_messages WHERE thread_id = ? ORDER BY created_time DESC LIMIT 12').all(id).reverse();
    return { who, about: 'A Facebook Messenger conversation with our Page.', convo: msgs.map((m) => `${m.mine ? 'Us' : who}: ${m.text || '(an attachment)'}`).join('\n') };
  }
  return null;
}

// ---------- the owner's own actions (Inbox buttons; never called by Claude or a rule) ----------
const clean = (text) => String(text || '').trim();
export async function reply(id, text) {
  const t = clean(text);
  if (!t) return { error: 'Write a reply first' };
  const c = db.prepare('SELECT * FROM fb_comments WHERE id = ?').get(id);
  if (!c) return { error: 'That comment is gone' };
  const p = await getPage();
  const r = await fb(`/${id}/comments`, { method: 'POST', params: { message: t } });
  db.prepare('INSERT OR IGNORE INTO fb_comments(id, post_id, parent_id, name, from_id, text, created_time, mine, answered) VALUES(?,?,?,?,?,?,?,1,1)')
    .run(r.id || crypto.randomUUID(), c.post_id, id, p.name, p.id, t, now());
  db.prepare('UPDATE fb_comments SET answered = 1 WHERE id = ?').run(id);
  log('owner', 'replied', `Replied on Facebook to ${c.name || 'a Facebook user'}: “${t.slice(0, 60)}”`);
  changed('inbox');
  return { ok: true };
}
export async function hide(id, on) {
  await fb(`/${id}`, { method: 'POST', params: { is_hidden: !!on } });
  db.prepare('UPDATE fb_comments SET hidden = ? WHERE id = ?').run(on ? 1 : 0, id);
  changed('inbox');
  return { ok: true };
}
export async function remove(id) {
  await fb(`/${id}`, { method: 'DELETE' });
  db.prepare('DELETE FROM fb_comments WHERE id = ? OR parent_id = ?').run(id, id);
  log('owner', 'deleted', 'Deleted a Facebook comment');
  changed('inbox');
  return { ok: true };
}
export async function send(id, text) {
  const t = clean(text);
  if (!t) return { error: 'Write a message first' };
  const th = db.prepare('SELECT * FROM fb_threads WHERE id = ?').get(id);
  if (!th?.other_id) return { error: 'That conversation is gone' };
  const p = await getPage();
  const r = await fb(`/${p.id}/messages`, { method: 'POST', params: { recipient: { id: th.other_id }, messaging_type: 'RESPONSE', message: { text: t } } });
  db.prepare('INSERT OR IGNORE INTO fb_messages(id, thread_id, from_id, from_name, text, created_time, mine) VALUES(?,?,?,?,?,?,1)')
    .run(r.message_id || crypto.randomUUID(), id, p.id, p.name, t, now());
  db.prepare('UPDATE fb_threads SET last_text = ?, last_from_me = 1, updated_time = ? WHERE id = ?').run(t, now(), id);
  log('owner', 'replied', `Messenger to ${th.other_name || 'a Messenger user'}: “${t.slice(0, 60)}”`);
  changed('inbox');
  return { ok: true };
}
