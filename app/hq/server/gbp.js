// Google Business Profile: reviews of the house's Business Profile, read into HQ's Inbox, plus the
// owner's replies as the business. Sign-in is Google OAuth with the same Google Cloud client YouTube uses,
// through YouTube's registered redirect URI, so nothing new has to be added in Google Cloud. One scope,
// business.manage. The refresh token lives in app/hq/.env (GBP_REFRESH_TOKEN) only; access tokens stay in memory.
//
// Google grants the Business Profile APIs per project, on request: until it approves every call
// answers with a quota of 0, and the APIs also have to be switched on in the project. HQ says which of those it is
// waiting on and checks back on its own (hourly while the quota is 0, every 5 minutes while the APIs are off). Replies happen only when the owner sends one in the Inbox.
import { db, now, getSetting, setSetting, changed, log } from './db.js';
import { env, writeEnv } from './env.js';
import { CONFIG } from './config.js';

const SCOPE = 'https://www.googleapis.com/auth/business.manage';
const ACCOUNTS = 'https://mybusinessaccountmanagement.googleapis.com/v1';
const INFO = 'https://mybusinessbusinessinformation.googleapis.com/v1';
const V4 = 'https://mybusiness.googleapis.com/v4';
const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
const iso = (t) => (t && Number.isFinite(Date.parse(t)) ? new Date(t).toISOString() : t || null);

db.exec(`
CREATE TABLE IF NOT EXISTS gbp_reviews (
  id TEXT PRIMARY KEY, name TEXT, reviewer TEXT, photo TEXT, stars INTEGER, text TEXT, created_time TEXT, updated_time TEXT,
  reply_text TEXT, reply_time TEXT, answered INTEGER DEFAULT 0, done INTEGER DEFAULT 0, snooze TEXT
);
`);

export class GBError extends Error {
  constructor(message, status, reason) { super(message); this.status = status; this.reason = reason; }
}

// ---------- connection ----------
export const configured = () => !!(env('YT_CLIENT_ID') && env('YT_CLIENT_SECRET'));
export const connected = () => configured() && !!env('GBP_REFRESH_TOKEN');
export const location = () => getSetting('gbp_location') || null;
export const live = () => connected() && !!location()?.name;

let access = null; // { token, until }: memory only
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
  if (!res.ok || data.error) throw new GBError(data.error_description || data.error || `Google sign-in error ${res.status}`, res.status, data.error);
  return data;
}

// The sign-in callback: keep the refresh token, then look for the Business Profile. A sign-in before Google approves the
// API still counts: the token is kept and the first sync says what it is waiting on.
export async function exchangeCode(code, redirect) {
  const t = await tokenCall({ code, redirect_uri: redirect, grant_type: 'authorization_code' });
  if (!String(t.scope || '').includes('business.manage')) throw new GBError('Google sign-in finished without Business Profile access. Sign in again and tick the box.', 400);
  if (!t.refresh_token) throw new GBError('Google didn’t give HQ a lasting sign-in. Remove HQ at myaccount.google.com/permissions, then sign in again.', 400);
  access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
  writeEnv({ GBP_REFRESH_TOKEN: t.refresh_token });
  pausedUntil = 0;
  changed('settings');
  try { return await findLocation(); } catch { return null; }
}

async function accessToken() {
  if (access && Date.now() < access.until) return access.token;
  if (!connected()) throw new GBError('Google Business Profile isn’t connected', 401);
  try {
    const t = await tokenCall({ refresh_token: env('GBP_REFRESH_TOKEN'), grant_type: 'refresh_token' });
    access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
    return access.token;
  } catch (e) {
    if (e.reason === 'invalid_grant') throw new GBError('Google ended HQ’s Business Profile sign-in. Sign in with Google again in Settings → Accounts.', 401, e.reason);
    throw e;
  }
}

// Google's two "not yet" answers, in plain words: the APIs are off in the project, or the project's quota is still 0
// because Google hasn't approved it.
function explain(res, err) {
  const details = err.details || [];
  const reason = details.map((d) => d.reason).find(Boolean) || err.status;
  const limit = details.map((d) => d.metadata?.quota_limit_value).find((v) => v != null);
  if (reason === 'SERVICE_DISABLED' || /has not been used|it is disabled/i.test(err.message || ''))
    return new GBError('Turn on the Business Profile APIs in your Google Cloud project (Settings → Accounts → Google, step 4).', res.status, 'off');
  if (res.status === 429 && (limit === '0' || /quota/i.test(err.message || '')))
    return new GBError(`Waiting on Google’s API approval. Quota is 0 until then.`, res.status, 'waiting');
  if (res.status === 401) access = null;
  return new GBError(String(err.message || `Google error ${res.status}`), res.status, reason);
}

async function gb(url, { method = 'GET', params = {}, json } = {}) {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
  const init = { method, headers: { Authorization: `Bearer ${await accessToken()}` } };
  if (json) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(json); }
  const res = await fetch(u, init);
  if (res.status === 204) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw explain(res, data.error || {});
  return data;
}

// Sign out: forget the refresh token here and ask Google to revoke it.
export async function forget() {
  const t = env('GBP_REFRESH_TOKEN');
  writeEnv({ GBP_REFRESH_TOKEN: '' });
  access = null;
  setSetting('gbp_location', null);
  changed('settings');
  if (t) await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t }) }).catch(() => {});
  return { ok: true };
}

// ---------- sync ----------
// Every account the signed-in Google user can see (their own, plus location groups), then the location named like the
// house (hq.config.json), or the first one.
async function findLocation() {
  const accounts = (await gb(`${ACCOUNTS}/accounts`, { params: { pageSize: 20 } })).accounts || [];
  const found = [];
  for (const a of accounts) {
    const r = await gb(`${INFO}/${a.name}/locations`, { params: { readMask: 'name,title,metadata', pageSize: 100 } });
    for (const l of r.locations || []) found.push({ account: a.name, name: `${a.name}/${l.name}`, title: l.title || 'Business Profile', maps: l.metadata?.mapsUri || null, review: l.metadata?.newReviewUri || null });
  }
  if (!found.length) throw new GBError('That Google account manages no Business Profile. Sign in with the account that owns it.', 404);
  const loc = found.find((l) => l.title.toLowerCase().includes(CONFIG.house.name.toLowerCase())) || found[0];
  const prev = location() || {};
  setSetting('gbp_location', { ...loc, rating: prev.name === loc.name ? prev.rating ?? null : null, total: prev.name === loc.name ? prev.total ?? null : null });
  changed('settings');
  return loc;
}

let pausedUntil = 0, pausedMsg = '';
const clock = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
export async function syncGoogle({ full = false } = {}) {
  if (Date.now() < pausedUntil) throw new Error(`${pausedMsg} Next check ${clock(pausedUntil)}.`);
  try {
    let loc = location();
    if (full || !loc?.name) loc = await findLocation();
    const fresh = await syncReviews(loc);
    if (fresh) log('google', 'reviews', `${fresh} new Google review${fresh > 1 ? 's' : ''}`);
    changed('inbox');
  } catch (e) {
    // Quota still 0: check back hourly. The APIs are off: every 5 minutes, so
    // reviews start soon after the owner switches them on.
    if (e.reason === 'waiting' || e.reason === 'off') { pausedUntil = Date.now() + (e.reason === 'off' ? 5 : 60) * 60e3; pausedMsg = e.message; }
    throw e;
  }
}

async function syncReviews(loc) {
  const first = !db.prepare('SELECT 1 FROM gbp_reviews LIMIT 1').get(); // the first read is history, not news
  const r = await gb(`${V4}/${loc.name}/reviews`, { params: { pageSize: 50, orderBy: 'updateTime desc' } });
  setSetting('gbp_location', { ...loc, rating: r.averageRating ?? null, total: r.totalReviewCount ?? 0 });
  let fresh = 0;
  for (const v of r.reviews || []) {
    const id = v.reviewId || String(v.name || '').split('/').pop();
    if (!id) continue;
    if (!first && !db.prepare('SELECT 1 FROM gbp_reviews WHERE id = ?').get(id)) fresh++;
    const reply = v.reviewReply || null;
    db.prepare(`INSERT INTO gbp_reviews(id, name, reviewer, photo, stars, text, created_time, updated_time, reply_text, reply_time, answered)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, reviewer=excluded.reviewer, photo=excluded.photo,
      stars=excluded.stars, text=excluded.text, updated_time=excluded.updated_time, reply_text=excluded.reply_text, reply_time=excluded.reply_time,
      answered=excluded.answered`)
      .run(id, v.name ?? null, v.reviewer?.isAnonymous ? null : v.reviewer?.displayName ?? null, v.reviewer?.profilePhotoUrl ?? null,
        STARS[v.starRating] ?? null, v.comment ?? '', iso(v.createTime), iso(v.updateTime), reply?.comment ?? null, iso(reply?.updateTime), reply ? 1 : 0);
  }
  return fresh;
}

// ---------- the Inbox ----------
const snoozed = (s) => !!s && Date.parse(s) > Date.now();
const starLine = (n) => (n ? `${'★'.repeat(n)}${'☆'.repeat(5 - n)}` : '');
const textOf = (r) => [starLine(r.stars), r.text || '(rating only, no written review)'].filter(Boolean).join(' ');

export function rows(intentOf) {
  const loc = location();
  return db.prepare('SELECT * FROM gbp_reviews ORDER BY created_time DESC LIMIT 500').all().map((r) => ({
    platform: 'google', account: loc?.title || null, type: 'comment', id: r.id, username: r.reviewer || 'Google user', text: textOf(r), time: r.created_time,
    hidden: false, likes: null, intent: intentOf(r.text), snooze: snoozed(r.snooze) ? r.snooze : null,
    needsReply: !r.answered && !r.done && !snoozed(r.snooze), done: !!r.done, answered: !!r.answered,
    post: { id: loc?.name || null, thumb: r.photo || null, permalink: loc?.maps || null, caption: `${r.stars ? `${r.stars}-star ` : ''}Google review` },
  }));
}

export function tableOf(type, id) {
  if (type !== 'comment' || typeof id !== 'string') return null;
  return db.prepare('SELECT 1 FROM gbp_reviews WHERE id = ?').get(id) ? 'gbp_reviews' : null;
}
export const owns = (type, id) => !!tableOf(type, id);

export function comment(id) {
  const r = db.prepare('SELECT * FROM gbp_reviews WHERE id = ?').get(id);
  if (!r) return { comment: null, replies: [] };
  const us = location()?.title || 'You';
  return {
    comment: { ...r, username: r.reviewer || 'Google user', text: textOf(r), timestamp: r.created_time },
    replies: r.reply_text ? [{ id: `${r.id}-reply`, username: us, name: us, text: r.reply_text, timestamp: r.reply_time, created_time: r.reply_time, mine: 1 }] : [],
  };
}

// What Claude sees to draft a reply (inbox.js draftReply). The owner sends it, or not.
export function draftContext(type, id) {
  if (type !== 'comment') return null;
  const r = db.prepare('SELECT * FROM gbp_reviews WHERE id = ?').get(id);
  if (!r) return null;
  const who = r.reviewer || 'the reviewer';
  return { who, about: `A public ${r.stars ? `${r.stars}-star ` : ''}Google review of our business, ${location()?.title || CONFIG.house.name}. Our reply shows under it on Google Maps and Search.`,
    convo: [`${who}: ${textOf(r)}`, ...(r.reply_text ? [`Us: ${r.reply_text}`] : [])].join('\n') };
}

// ---------- the owner's own actions (Inbox buttons; never called by Claude or a rule) ----------
// Google keeps one reply per review: sending again replaces it.
export async function reply(id, text) {
  const t = String(text || '').trim();
  if (!t) return { error: 'Write a reply first' };
  if (t.length > 4096) return { error: 'Google caps a review reply at 4,096 characters' };
  const r = db.prepare('SELECT * FROM gbp_reviews WHERE id = ?').get(id);
  if (!r?.name) return { error: 'That review is gone' };
  const out = await gb(`${V4}/${r.name}/reply`, { method: 'PUT', json: { comment: t } });
  db.prepare('UPDATE gbp_reviews SET reply_text = ?, reply_time = ?, answered = 1 WHERE id = ?').run(out.comment || t, iso(out.updateTime) || now(), id);
  log('owner', 'replied', `Replied on Google to ${r.reviewer || 'a reviewer'}: “${t.slice(0, 60)}”`);
  changed('inbox');
  return { ok: true };
}
export const hide = () => ({ error: 'Google doesn’t let a business hide a review. If it breaks Google’s rules, report it in Business Profile.' });
export const remove = () => ({ error: 'Google doesn’t let a business delete a review. If it breaks Google’s rules, report it in Business Profile.' });
