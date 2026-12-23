// Pull from Instagram into the local cache: profile, posts + insights, comments, DMs; and the Facebook Page's comments and
// Messenger chats when the token is the Meta system-user one (server/facebook.js).
// Light loop (comments + DMs) every 3 min, full loop (posts, insights, profile) every 20 min.
import { db, now, setSetting, getSetting, changed, log, listItems, updateItem } from './db.js';
import * as IG from './instagram.js';
import * as FB from './facebook.js';
import * as YT from './youtube.js';
import * as GB from './gbp.js';
import * as LI from './linkedin.js';
import * as SP from './igspaces.js';
import { env } from './env.js';
import { warmPics } from './ownpics.js';

const MEDIA_FIELDS = 'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count,children{media_type,media_url,thumbnail_url}';
const day = (d = new Date()) => d.toISOString().slice(0, 10);

function status(part, ok, msg) {
  const s = getSetting('sync_status') || {};
  s[part] = { ok, at: now(), msg: msg || null };
  setSetting('sync_status', s);
}

export async function syncProfile() {
  const p = await IG.me();
  setSetting('profile', { ...p, fetched_at: now() });
  db.prepare(`INSERT INTO snapshots(day, followers, follows, media_count) VALUES(?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET followers = excluded.followers, follows = excluded.follows, media_count = excluded.media_count`)
    .run(day(), p.followers_count ?? null, p.follows_count ?? null, p.media_count ?? null);
  return p;
}

const METRICS = {
  REELS: ['views', 'reach', 'likes', 'comments', 'saved', 'shares', 'total_interactions', 'ig_reels_avg_watch_time'],
  FEED: ['views', 'reach', 'likes', 'comments', 'saved', 'shares', 'total_interactions', 'profile_visits', 'follows'],
  STORY: ['views', 'reach', 'shares', 'replies', 'total_interactions'],
};

async function mediaInsights(m) {
  const list = METRICS[m.media_product_type] || METRICS.FEED;
  const read = async (metrics) => {
    const r = await IG.ig(`/${m.id}/insights`, { params: { metric: metrics.join(',') } });
    const out = {};
    for (const row of r.data || []) out[row.name] = row.values?.[0]?.value ?? row.total_value?.value ?? null;
    return out;
  };
  try {
    return await read(list);
  } catch {
    // Older posts or unsupported metrics: fall back to the basics one by one.
    const out = {};
    for (const k of ['reach', 'views', 'saved', 'shares']) {
      try { Object.assign(out, await read([k])); } catch {}
    }
    return out;
  }
}

function saveMedia(m, insights) {
  db.prepare(`INSERT INTO ig_media(id, caption, media_type, product_type, media_url, thumbnail_url, permalink, timestamp, like_count, comments_count, insights, children, fetched_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET caption=excluded.caption, media_url=excluded.media_url,
    thumbnail_url=excluded.thumbnail_url, like_count=excluded.like_count, comments_count=excluded.comments_count,
    insights=COALESCE(excluded.insights, ig_media.insights), children=excluded.children, fetched_at=excluded.fetched_at`)
    .run(m.id, m.caption || '', m.media_type ?? null, m.media_product_type ?? null, m.media_url || null, m.thumbnail_url || null, m.permalink ?? null,
      m.timestamp ?? null, m.like_count ?? 0, m.comments_count ?? 0, insights ? JSON.stringify(insights) : null,
      m.children ? JSON.stringify(m.children.data) : null, now());
}

export async function syncMediaOne(id) {
  const m = await IG.ig(`/${id}`, { params: { fields: MEDIA_FIELDS } });
  saveMedia(m, await mediaInsights(m));
  changed('ig');
}

export async function syncMedia(limit = 36) {
  const rows = await IG.igAll(`/${IG.userId()}/media`, { fields: MEDIA_FIELDS, limit: 25 }, limit);
  for (const m of rows) saveMedia(m, await mediaInsights(m));
  // Link published HQ items to their Instagram posts.
  for (const it of listItems().filter((i) => i.ig_media_id && !i.permalink)) {
    const hit = rows.find((r) => r.id === it.ig_media_id);
    if (hit) updateItem(it.id, { permalink: hit.permalink });
  }
  // Account totals for the last 24h, stored on today's snapshot (builds the trend lines over time).
  try {
    const since = Math.floor(Date.now() / 1000) - 86400;
    const r = await IG.ig(`/${IG.userId()}/insights`, { params: { metric: 'reach,views,total_interactions', period: 'day', metric_type: 'total_value', since, until: Math.floor(Date.now() / 1000) } });
    const v = Object.fromEntries((r.data || []).map((x) => [x.name, x.total_value?.value ?? null]));
    db.prepare('UPDATE snapshots SET reach = ?, views = ?, interactions = ? WHERE day = ?').run(v.reach ?? null, v.views ?? null, v.total_interactions ?? null, day());
    status('insights', true);
  } catch (e) {
    status('insights', false, /permission/i.test(e.message) ? 'Needs a new token with the insights permission (New token)' : e.message);
  }
  // Backfill 30 days of daily reach (time series) if we have no history yet.
  try {
    const have = db.prepare('SELECT COUNT(*) n FROM snapshots WHERE reach IS NOT NULL').get().n;
    if (have < 7) {
      const until = Math.floor(Date.now() / 1000);
      const r = await IG.ig(`/${IG.userId()}/insights`, { params: { metric: 'reach', period: 'day', since: until - 29 * 86400, until } });
      for (const v of r.data?.[0]?.values || []) {
        const d = v.end_time.slice(0, 10);
        db.prepare('INSERT INTO snapshots(day, reach) VALUES(?, ?) ON CONFLICT(day) DO UPDATE SET reach = COALESCE(snapshots.reach, excluded.reach)').run(d, v.value);
      }
    }
  } catch {}
  changed('ig');
  return rows.length;
}

export async function syncComments(posts = 12) {
  const myId = env('IG_USER_ID');
  const myName = (getSetting('profile') || {}).username || env('IG_USERNAME');
  const media = db.prepare('SELECT id FROM ig_media ORDER BY timestamp DESC LIMIT ?').all(posts);
  let fresh = 0;
  for (const { id } of media) {
    let rows = [];
    try {
      rows = await IG.igAll(`/${id}/comments`, { fields: 'id,text,timestamp,username,like_count,hidden,from,replies{id,text,timestamp,username,from}', limit: 50 }, 200);
    } catch { continue; }
    for (const c of rows) {
      const mine = c.username === myName || c.from?.id === myId;
      const replies = c.replies?.data || [];
      const answered = replies.some((r) => r.username === myName || r.from?.id === myId) ? 1 : 0;
      const existed = db.prepare('SELECT 1 FROM ig_comments WHERE id = ?').get(c.id);
      if (!existed && !mine) fresh++;
      db.prepare(`INSERT INTO ig_comments(id, media_id, parent_id, username, from_id, text, timestamp, like_count, hidden, mine, answered)
        VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text, like_count=excluded.like_count,
        hidden=excluded.hidden, answered=MAX(ig_comments.answered, excluded.answered)`)
        .run(c.id, id, null, c.username ?? null, c.from?.id || null, c.text ?? '', c.timestamp ?? null, c.like_count || 0, c.hidden ? 1 : 0, mine ? 1 : 0, answered);
      for (const r of replies) {
        const rMine = r.username === myName || r.from?.id === myId;
        db.prepare(`INSERT INTO ig_comments(id, media_id, parent_id, username, from_id, text, timestamp, mine, answered)
          VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING`).run(r.id, id, c.id, r.username ?? null, r.from?.id || null, r.text ?? '', r.timestamp ?? null, rMine ? 1 : 0);
      }
    }
  }
  if (fresh) log('instagram', 'comments', `${fresh} new comment${fresh > 1 ? 's' : ''}`);
  changed('inbox');
}

// What an attachment says, for the thread list: a button message (generic_template, e.g. a FewChat or ManyChat DM)
// shows its own text; a photo, video, shared post or voice note gets a short label.
export function attachmentText(atts) {
  const list = Array.isArray(atts) ? atts : atts?.data || [];
  for (const a of list) {
    if (a.generic_template?.title) return a.generic_template.title;
    if (a.image_data) return '📷 Photo';
    if (a.video_data) return '🎥 Video';
    if (a.audio_data) return '🎤 Voice message';
    if (a.share || a.link) return '🔗 Shared a post';
  }
  return list.length ? '📎 Attachment' : '';
}

export async function syncInbox() {
  const myId = env('IG_USER_ID');
  const q = { platform: 'instagram', fields: 'id,updated_time,participants', limit: 25 };
  let threads;
  try { threads = await IG.igAll(`/${myId}/conversations`, q, 50); }
  catch (e) { threads = await IG.igAll('/me/conversations', q, 50); }
  let fresh = 0;
  for (const t of threads) {
    const other = (t.participants?.data || []).find((p) => p.id !== myId) || {};
    const known = db.prepare('SELECT updated_time FROM ig_threads WHERE id = ?').get(t.id);
    if (known && known.updated_time === t.updated_time) continue;
    let msgs = [];
    try {
      const r = await IG.ig(`/${t.id}`, { params: { fields: 'messages.limit(20){id,created_time,from,to,message,attachments}' } });
      msgs = r.messages?.data || [];
    } catch (e) {
      // Skip this thread (it's read again next pass). Writing it with no messages would blank it and reopen it.
      if ([4, 17, 32, 613].includes(e?.code) || (e?.code >= 80000 && e?.code < 80100) || /limit/i.test(e?.message || '')) throw e;
      continue;
    }
    for (const m of msgs) {
      const mine = m.from?.id === myId ? 1 : 0;
      const isNew = !db.prepare('SELECT 1 FROM ig_messages WHERE id = ?').get(m.id);
      if (isNew && !mine && known) fresh++;
      db.prepare(`INSERT INTO ig_messages(id, thread_id, from_id, from_username, text, created_time, mine, attachments)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
        .run(m.id, t.id, m.from?.id ?? null, m.from?.username ?? null, m.message || '', m.created_time ?? null, mine, m.attachments ? JSON.stringify(m.attachments.data || m.attachments) : null);
    }
    const last = msgs[0];
    const lastIn = msgs.find((m) => m.from?.id !== myId);
    db.prepare(`INSERT INTO ig_threads(id, other_id, other_username, updated_time, last_text, last_from_me, last_inbound, done)
      VALUES(?,?,?,?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET other_username=excluded.other_username, updated_time=excluded.updated_time,
      last_text=excluded.last_text, last_from_me=excluded.last_from_me, last_inbound=excluded.last_inbound,
      done=CASE WHEN excluded.last_from_me = 0 THEN 0 ELSE ig_threads.done END,
      snooze=CASE WHEN excluded.last_from_me = 0 THEN NULL ELSE ig_threads.snooze END`)
      .run(t.id, other.id ?? null, other.username ?? null, t.updated_time ?? null, last?.message || attachmentText(last?.attachments) || '', last?.from?.id === myId ? 1 : 0, lastIn?.created_time || null);
  }
  if (fresh) log('instagram', 'dms', `${fresh} new DM${fresh > 1 ? 's' : ''}`);
  changed('inbox');
}

let busy = false;
export async function syncAll({ full = true } = {}) {
  const ig = IG.connected();
  if (busy || (!ig && !YT.connected() && !GB.connected() && !LI.connected() && !SP.any())) return;
  busy = true;
  try {
    const steps = [];
    if (ig) {
      await IG.refreshTokenIfDue().then(() => status('token', true), (e) => status('token', false, e.message));
      steps.push(...(full
        ? [['profile', syncProfile], ['media', () => syncMedia()], ['comments', () => syncComments()], ['dms', syncInbox]]
        : [['comments', () => syncComments(6)], ['dms', syncInbox]]));
      // The Facebook Page (comments + Messenger) rides on the same Meta system-user token (server/facebook.js).
      if (IG.isFacebookHost()) steps.push(['facebook', () => FB.syncFacebook({ full })]);
    }
    // Client spaces' Instagram accounts: their comments and DMs, into the same Inbox (server/igspaces.js).
    if (SP.any()) steps.push(['spaces', () => SP.syncSpaces({ full })]);
    // YouTube has its own Google sign-in (server/youtube.js), so it syncs whether or not Instagram is connected.
    if (YT.connected()) steps.push(['youtube', () => YT.syncYouTube({ full })]);
    // Google Business Profile reviews (server/gbp.js): hourly checks while Google's approval is pending.
    if (GB.connected()) steps.push(['google', () => GB.syncGoogle({ full })]);
    // The LinkedIn Page (server/linkedin.js) reads on its own clock: at most hourly, inside LinkedIn's daily call budget.
    if (LI.connected()) steps.push(['linkedin', () => LI.syncLinkedIn({ full })]);
    for (const [name, fn] of steps) {
      try { await fn(); status(name, true); } catch (e) { status(name, false, e.message); }
    }
    if (ig) setSetting('synced_at', now());
    if (full) warmPics();
    changed('sync');
  } finally {
    busy = false;
  }
}

export function startSync() {
  setTimeout(() => syncAll({ full: true }), 4000);
  setInterval(() => syncAll({ full: false }), 3 * 60e3);
  setInterval(() => syncAll({ full: true }), 20 * 60e3);
}
