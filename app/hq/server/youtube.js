// YouTube: comments on the channel's videos, read into HQ's Inbox and Reports (server/inbox.js), plus the owner's replies.
// Sign-in is Google OAuth with the owner's own Google Cloud client: in Settings → Accounts the owner pastes its Client ID
// and secret, then signs in with Google in the browser and picks the channel. The refresh token lives in app/hq/.env only;
// access tokens stay in memory. One scope, youtube.force-ssl (read comments, reply, hide). Quota: 1 unit per light pass and
// 3 per full pass, far under the 10,000 a day Google gives a project. Replies and hides happen only when the owner does
// them in the Inbox; auto-reply rules stay Instagram-only and never read these tables.
import { db, now, getSetting, setSetting, changed, log } from './db.js';
import { env, writeEnv } from './env.js';

const API = 'https://www.googleapis.com/youtube/v3';
const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const iso = (t) => (t && Number.isFinite(Date.parse(t)) ? new Date(t).toISOString() : t || null);
const n = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);

db.exec(`
CREATE TABLE IF NOT EXISTS yt_videos (
  id TEXT PRIMARY KEY, title TEXT, published_at TEXT, thumb TEXT, duration TEXT, views INTEGER, likes INTEGER, comments INTEGER, fetched_at TEXT
);
CREATE TABLE IF NOT EXISTS yt_comments (
  id TEXT PRIMARY KEY, video_id TEXT, parent_id TEXT, name TEXT, from_id TEXT, text TEXT, created_time TEXT,
  like_count INTEGER, hidden INTEGER DEFAULT 0, mine INTEGER DEFAULT 0, answered INTEGER DEFAULT 0, done INTEGER DEFAULT 0, snooze TEXT
);
CREATE TABLE IF NOT EXISTS yt_snapshots (day TEXT PRIMARY KEY, subscribers INTEGER, views INTEGER, videos INTEGER);
`);

export class YTError extends Error {
  constructor(message, status, reason) { super(message); this.status = status; this.reason = reason; }
}

// ---------- connection ----------
export const configured = () => !!(env('YT_CLIENT_ID') && env('YT_CLIENT_SECRET'));
export const connected = () => configured() && !!env('YT_REFRESH_TOKEN');
export const channel = () => getSetting('yt_channel') || null;
export const live = () => connected() && !!channel()?.id;

let access = null; // { token, until }: memory only
export function saveClient(id, secret) {
  const cid = String(id || '').trim(), sec = String(secret || '').trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(cid)) return { error: 'That isn’t a Google OAuth Client ID. It ends in .apps.googleusercontent.com.' };
  if (sec.length < 10 || /\s/.test(sec)) return { error: 'Paste the client secret too (it starts with GOCSPX-).' };
  writeEnv({ YT_CLIENT_ID: cid, YT_CLIENT_SECRET: sec, YT_REFRESH_TOKEN: '' }); // a new client needs a new sign-in
  access = null;
  changed('settings');
  return { ok: true };
}

export function authorizeUrl(redirect, state) {
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  const q = { client_id: env('YT_CLIENT_ID'), redirect_uri: redirect, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', state };
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return u.toString();
}

async function tokenCall(params) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env('YT_CLIENT_ID'), client_secret: env('YT_CLIENT_SECRET'), ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new YTError(data.error_description || data.error || `Google sign-in error ${res.status}`, res.status, data.error);
  return data;
}

// The sign-in callback: keep the refresh token, then read which channel the owner picked.
export async function exchangeCode(code, redirect) {
  const t = await tokenCall({ code, redirect_uri: redirect, grant_type: 'authorization_code' });
  if (!String(t.scope || '').includes('youtube')) throw new YTError('Google sign-in finished without YouTube access. Sign in again and tick the YouTube box.', 400);
  if (!t.refresh_token) throw new YTError('Google didn’t give HQ a lasting sign-in. Remove HQ at myaccount.google.com/permissions, then sign in again.', 400);
  access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
  writeEnv({ YT_REFRESH_TOKEN: t.refresh_token });
  return refreshChannel();
}

async function accessToken() {
  if (access && Date.now() < access.until) return access.token;
  if (!connected()) throw new YTError('YouTube isn’t connected', 401);
  try {
    const t = await tokenCall({ refresh_token: env('YT_REFRESH_TOKEN'), grant_type: 'refresh_token' });
    access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
    return access.token;
  } catch (e) {
    if (e.reason === 'invalid_grant') throw new YTError('Google ended HQ’s YouTube sign-in. Sign in with Google again in Settings → Accounts.', 401, e.reason);
    throw e;
  }
}

async function yt(pathname, { method = 'GET', params = {}, json } = {}) {
  const url = new URL(API + pathname);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  const init = { method, headers: { Authorization: `Bearer ${await accessToken()}` } };
  if (json) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(json); }
  const res = await fetch(url, init);
  if (res.status === 204) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    if (res.status === 401) access = null;
    const err = data.error || {};
    throw new YTError(String(err.message || `YouTube error ${res.status}`).replace(/<[^>]+>/g, ''), res.status, err.errors?.[0]?.reason);
  }
  return data;
}

// Sign out: forget the refresh token here and ask Google to revoke it.
export async function forget() {
  const t = env('YT_REFRESH_TOKEN');
  writeEnv({ YT_REFRESH_TOKEN: '' });
  access = null;
  setSetting('yt_channel', null);
  changed('settings');
  if (t) await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t }) }).catch(() => {});
  return { ok: true };
}

// ---------- sync ----------
async function refreshChannel() {
  const r = await yt('/channels', { params: { part: 'snippet,statistics,contentDetails', mine: true } });
  const c = r.items?.[0];
  if (!c) throw new YTError('That Google account has no YouTube channel. Sign in again and pick the channel’s account.', 404);
  const ch = {
    id: c.id, title: c.snippet?.title || 'YouTube', handle: c.snippet?.customUrl || null, thumb: c.snippet?.thumbnails?.default?.url || null,
    uploads: c.contentDetails?.relatedPlaylists?.uploads || null,
    subscribers: c.statistics?.hiddenSubscriberCount ? null : n(c.statistics?.subscriberCount), views: n(c.statistics?.viewCount), videos: n(c.statistics?.videoCount),
  };
  setSetting('yt_channel', ch);
  db.prepare(`INSERT INTO yt_snapshots(day, subscribers, views, videos) VALUES(?,?,?,?) ON CONFLICT(day) DO UPDATE SET
    subscribers = excluded.subscribers, views = excluded.views, videos = excluded.videos`).run(now().slice(0, 10), ch.subscribers, ch.views, ch.videos);
  changed('settings');
  return ch;
}

// full: the channel numbers and the last 50 uploads too; otherwise only the newest comment threads (1 quota unit).
export async function syncYouTube({ full = false } = {}) {
  let ch = channel();
  if (full || !ch?.id) ch = await refreshChannel();
  if (full) await syncVideos(ch);
  const fresh = await syncComments(ch);
  if (fresh) log('youtube', 'comments', `${fresh} new YouTube comment${fresh > 1 ? 's' : ''}`);
  changed('inbox');
}

async function syncVideos(ch) {
  if (!ch.uploads) return;
  const list = await yt('/playlistItems', { params: { part: 'contentDetails', playlistId: ch.uploads, maxResults: 50 } });
  const ids = (list.items || []).map((x) => x.contentDetails?.videoId).filter(Boolean);
  if (!ids.length) return;
  const v = await yt('/videos', { params: { part: 'snippet,statistics,contentDetails', id: ids.join(','), maxResults: 50 } });
  for (const x of v.items || []) {
    db.prepare(`INSERT INTO yt_videos(id, title, published_at, thumb, duration, views, likes, comments, fetched_at) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, thumb=excluded.thumb, duration=excluded.duration, views=excluded.views,
      likes=excluded.likes, comments=excluded.comments, fetched_at=excluded.fetched_at`)
      .run(x.id, x.snippet?.title || '', iso(x.snippet?.publishedAt), x.snippet?.thumbnails?.medium?.url || null, x.contentDetails?.duration || null,
        n(x.statistics?.viewCount) ?? 0, n(x.statistics?.likeCount), n(x.statistics?.commentCount) ?? 0, now());
  }
}

async function syncComments(ch) {
  const first = !db.prepare('SELECT 1 FROM yt_comments LIMIT 1').get(); // the first read is history, not news
  const r = await yt('/commentThreads', { params: { part: 'snippet,replies', allThreadsRelatedToChannelId: ch.id, maxResults: 50, order: 'time', textFormat: 'plainText' } });
  let fresh = 0;
  for (const t of r.items || []) {
    const top = t.snippet?.topLevelComment;
    if (!top?.id) continue;
    const s = top.snippet || {};
    const mine = s.authorChannelId?.value === ch.id;
    const replies = t.replies?.comments || []; // YouTube includes up to 5 replies per thread
    const answered = replies.some((c) => c.snippet?.authorChannelId?.value === ch.id) ? 1 : 0;
    if (!mine && !first && !db.prepare('SELECT 1 FROM yt_comments WHERE id = ?').get(top.id)) fresh++;
    db.prepare(`INSERT INTO yt_comments(id, video_id, parent_id, name, from_id, text, created_time, like_count, mine, answered)
      VALUES(?,?,NULL,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text, name=excluded.name, like_count=excluded.like_count,
      answered=MAX(yt_comments.answered, excluded.answered)`)
      .run(top.id, t.snippet?.videoId || s.videoId || null, s.authorDisplayName || null, s.authorChannelId?.value || null,
        s.textOriginal || s.textDisplay || '', iso(s.publishedAt), s.likeCount || 0, mine ? 1 : 0, answered);
    for (const c of replies) {
      const rs = c.snippet || {};
      db.prepare(`INSERT INTO yt_comments(id, video_id, parent_id, name, from_id, text, created_time, mine, answered)
        VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING`)
        .run(c.id, t.snippet?.videoId || null, top.id, rs.authorDisplayName || null, rs.authorChannelId?.value || null,
          rs.textOriginal || rs.textDisplay || '', iso(rs.publishedAt), rs.authorChannelId?.value === ch.id ? 1 : 0);
    }
  }
  return fresh;
}

// ---------- the Inbox ----------
const snoozed = (s) => !!s && Date.parse(s) > Date.now();
const thumbOf = (videoId, v) => v?.thumb || (videoId ? `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg` : null);
export const videoLink = (videoId, commentId) => (videoId ? `https://www.youtube.com/watch?v=${videoId}${commentId ? `&lc=${commentId}` : ''}` : null);

export function rows(intentOf) {
  const account = channel()?.title || null;
  const videos = new Map(db.prepare('SELECT id, title, thumb FROM yt_videos').all().map((v) => [v.id, v]));
  return db.prepare('SELECT * FROM yt_comments WHERE parent_id IS NULL AND mine = 0 ORDER BY created_time DESC LIMIT 500').all().map((c) => {
    const v = videos.get(c.video_id);
    return { platform: 'youtube', account, type: 'comment', id: c.id, username: c.name || 'YouTube user', text: c.text, time: c.created_time, hidden: !!c.hidden,
      likes: c.like_count, intent: intentOf(c.text), snooze: snoozed(c.snooze) ? c.snooze : null,
      needsReply: !c.answered && !c.done && !c.hidden && !snoozed(c.snooze), done: !!c.done, answered: !!c.answered,
      post: { id: c.video_id, thumb: thumbOf(c.video_id, v), permalink: videoLink(c.video_id, c.id), caption: (v?.title || '').slice(0, 90) } };
  });
}

export function tableOf(type, id) {
  if (type !== 'comment' || typeof id !== 'string') return null;
  return db.prepare('SELECT 1 FROM yt_comments WHERE id = ?').get(id) ? 'yt_comments' : null;
}
export const owns = (type, id) => !!tableOf(type, id);

export function comment(id) {
  const c = db.prepare('SELECT * FROM yt_comments WHERE id = ?').get(id);
  const shape = (x) => ({ ...x, username: x.name || 'YouTube user', timestamp: x.created_time });
  return {
    comment: c ? shape(c) : null,
    replies: db.prepare('SELECT * FROM yt_comments WHERE parent_id = ? ORDER BY created_time ASC').all(id).map(shape),
  };
}

// What Claude sees to draft a reply (inbox.js draftReply). The owner sends it, or not.
export function draftContext(type, id) {
  if (type !== 'comment') return null;
  const c = db.prepare('SELECT * FROM yt_comments WHERE id = ?').get(id);
  if (!c) return null;
  const v = db.prepare('SELECT title FROM yt_videos WHERE id = ?').get(c.video_id);
  const replies = db.prepare('SELECT name, text, mine FROM yt_comments WHERE parent_id = ? ORDER BY created_time ASC').all(id);
  const who = c.name || 'them';
  return { who, about: `A public comment on our YouTube video${v?.title ? ` “${v.title.slice(0, 200)}”` : ''}.`,
    convo: [`${who}: ${c.text}`, ...replies.map((r) => `${r.mine ? 'Us' : r.name || 'Someone'}: ${r.text}`)].join('\n') };
}

// ---------- the owner's own actions (Inbox buttons; never called by Claude or a rule) ----------
export async function reply(id, text) {
  const t = String(text || '').trim();
  if (!t) return { error: 'Write a reply first' };
  const c = db.prepare('SELECT * FROM yt_comments WHERE id = ?').get(id);
  if (!c) return { error: 'That comment is gone' };
  const ch = channel();
  const r = await yt('/comments', { method: 'POST', params: { part: 'snippet' }, json: { snippet: { parentId: id, textOriginal: t } } });
  db.prepare('INSERT OR IGNORE INTO yt_comments(id, video_id, parent_id, name, from_id, text, created_time, mine, answered) VALUES(?,?,?,?,?,?,?,1,1)')
    .run(r.id || `local-${Date.now()}`, c.video_id, id, ch?.title || 'You', ch?.id || null, t, now());
  db.prepare('UPDATE yt_comments SET answered = 1 WHERE id = ?').run(id);
  log('owner', 'replied', `Replied on YouTube to ${c.name || 'a viewer'}: “${t.slice(0, 60)}”`);
  changed('inbox');
  return { ok: true };
}
// YouTube's "hide" is moderation: rejected takes it off the video; published puts it back.
export async function hide(id, on) {
  await yt('/comments/setModerationStatus', { method: 'POST', params: { id, moderationStatus: on ? 'rejected' : 'published' } });
  db.prepare('UPDATE yt_comments SET hidden = ? WHERE id = ?').run(on ? 1 : 0, id);
  changed('inbox');
  return { ok: true };
}
export const remove = () => ({ error: 'YouTube lets a channel hide someone’s comment, not delete it. Use Hide.' });
