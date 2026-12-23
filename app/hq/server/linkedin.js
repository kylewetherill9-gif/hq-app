// LinkedIn Page (platform key linkedin_page): your company Page's posts, their comments and the Page's numbers,
// read into HQ's Inbox and Reports (server/inbox.js), plus the owner's replies as the Page.
// LinkedIn gives outside apps no way to read comments on a personal profile (r_member_social is closed to new apps),
// so the personal "linkedin" platform stays unconnected; only the Page is read here.
// Access is LinkedIn's Community Management API, which LinkedIn approves per app. Sign-in is OAuth with the owner's own
// LinkedIn developer app: the Client ID and secret are pasted in Settings → Accounts, the tokens live in app/hq/.env only.
// Budget: the Development tier allows 100 calls per member and 500 per app a day. HQ reads lightly at most once an hour
// (2 calls: the posts, then their counts; comments only for a post whose count changed), fully every 12 hours, and
// stops for the day at LI_DAILY_CAP calls (default 90). Replies and deletes happen only when the owner does them.
import { db, now, getSetting, setSetting, changed, log } from './db.js';
import { env, writeEnv } from './env.js';
import { CONFIG } from './config.js';

const API = 'https://api.linkedin.com/rest';
// Community Management scopes: read the Page's posts and comments, reply as the Page, read the Page's numbers and
// which Pages the owner administers. LI_SCOPES overrides when LinkedIn's Auth tab grants a different set.
const SCOPES = () => (env('LI_SCOPES') || 'r_organization_social w_organization_social r_organization_social_feed w_organization_social_feed rw_organization_admin').trim();
const VERSION = () => env('LI_VERSION') || '202611';
const CAP = () => +(env('LI_DAILY_CAP') || 90);
const LIGHT_EVERY = 60 * 60e3, FULL_EVERY = 12 * 3600e3;
const iso = (ms) => (Number.isFinite(+ms) && +ms > 0 ? new Date(+ms).toISOString() : null);
const n = (v) => (Number.isFinite(+v) ? +v : null);
const enc = encodeURIComponent;

db.exec(`
CREATE TABLE IF NOT EXISTS li_posts (
  urn TEXT PRIMARY KEY, text TEXT, created_time TEXT, permalink TEXT, impressions INTEGER, unique_impressions INTEGER,
  clicks INTEGER, likes INTEGER, comments INTEGER, shares INTEGER, engagement REAL, comments_seen INTEGER, fetched_at TEXT
);
CREATE TABLE IF NOT EXISTS li_comments (
  id TEXT PRIMARY KEY, urn TEXT, post_urn TEXT, parent_id TEXT, name TEXT, from_urn TEXT, text TEXT, created_time TEXT,
  replies INTEGER DEFAULT 0, mine INTEGER DEFAULT 0, answered INTEGER DEFAULT 0, done INTEGER DEFAULT 0, snooze TEXT
);
CREATE TABLE IF NOT EXISTS li_daily (day TEXT PRIMARY KEY, followers INTEGER, impressions INTEGER, unique_impressions INTEGER,
  clicks INTEGER, likes INTEGER, comments INTEGER, shares INTEGER);
`);

export class LIError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code; }
}

// ---------- connection ----------
export const configured = () => !!(env('LI_CLIENT_ID') && env('LI_CLIENT_SECRET'));
export const connected = () => configured() && !!env('LI_ACCESS_TOKEN');
// LinkedIn's approval arrives by email, so HQ can't see it: li_approved records it ({ at, tier, app }).
export const approved = () => configured() || !!getSetting('li_approved');
export const page = () => getSetting('li_page') || null; // { urn, id, name, vanity, followers }
export const live = () => connected() && !!page()?.urn;
export const tokenExpires = () => env('LI_TOKEN_EXPIRES_AT') || null;
export const hasRefresh = () => !!env('LI_REFRESH_TOKEN');

export function saveClient(id, secret) {
  const cid = String(id || '').trim(), sec = String(secret || '').trim();
  if (!/^[A-Za-z0-9]{8,40}$/.test(cid)) return { error: 'That isn’t a LinkedIn Client ID. Copy it from the app’s Auth tab.' };
  if (sec.length < 8 || /\s/.test(sec)) return { error: 'Paste the Primary Client Secret too, from the same Auth tab.' };
  writeEnv({ LI_CLIENT_ID: cid, LI_CLIENT_SECRET: sec, LI_ACCESS_TOKEN: '', LI_TOKEN_EXPIRES_AT: '', LI_REFRESH_TOKEN: '', LI_REFRESH_EXPIRES_AT: '' });
  changed('settings');
  return { ok: true };
}

export function authorizeUrl(redirect, state) {
  return 'https://www.linkedin.com/oauth/v2/authorization?' + new URLSearchParams({
    response_type: 'code', client_id: env('LI_CLIENT_ID'), redirect_uri: redirect, state, scope: SCOPES(),
  });
}

async function tokenCall(params) {
  const res = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env('LI_CLIENT_ID'), client_secret: env('LI_CLIENT_SECRET'), ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new LIError(data.error_description || data.error || `LinkedIn sign-in error ${res.status}`, res.status, data.error);
  return data;
}
function keep(t) {
  const at = (s) => (s ? new Date(Date.now() + s * 1000).toISOString() : '');
  writeEnv({
    LI_ACCESS_TOKEN: t.access_token, LI_TOKEN_EXPIRES_AT: at(t.expires_in),
    ...(t.refresh_token ? { LI_REFRESH_TOKEN: t.refresh_token, LI_REFRESH_EXPIRES_AT: at(t.refresh_token_expires_in) } : {}),
  });
}

// The sign-in callback: keep the tokens, then find the Page the owner administers.
export async function exchangeCode(code, redirect) {
  keep(await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: redirect }));
  return refreshPage();
}

// Access tokens last 60 days. With a refresh token (LinkedIn issues them to some apps) HQ renews a week early;
// without one the owner signs in again, and Settings shows the date.
async function token() {
  const t = env('LI_ACCESS_TOKEN');
  if (!t) throw new LIError('LinkedIn isn’t connected', 401);
  const exp = Date.parse(env('LI_TOKEN_EXPIRES_AT') || '');
  if (Number.isFinite(exp) && exp - Date.now() < 7 * 864e5 && env('LI_REFRESH_TOKEN')) {
    try { keep(await tokenCall({ grant_type: 'refresh_token', refresh_token: env('LI_REFRESH_TOKEN') })); return env('LI_ACCESS_TOKEN'); }
    catch (e) { if (exp < Date.now()) throw new LIError('LinkedIn ended HQ’s sign-in. Sign in with LinkedIn again in Settings → Accounts.', 401); }
  }
  if (Number.isFinite(exp) && exp < Date.now()) throw new LIError('HQ’s LinkedIn sign-in ran out (LinkedIn allows 60 days). Sign in again in Settings → Accounts.', 401);
  return t;
}

// The daily call budget, counted per UTC day like LinkedIn's.
function spend() {
  const day = now().slice(0, 10);
  const c = getSetting('li_calls');
  const used = c?.day === day ? c.n : 0;
  if (used >= CAP()) throw new LIError(`HQ used its ${CAP()} LinkedIn calls for today; it reads again tomorrow.`, 429, 'budget');
  setSetting('li_calls', { day, n: used + 1 });
}
export const callsToday = () => { const c = getSetting('li_calls'); return c?.day === now().slice(0, 10) ? c.n : 0; };

// path is pre-encoded (Rest.li URNs and List(...) need exact encoding, so no URLSearchParams here).
async function li(path, { method = 'GET', json, finder = false } = {}) {
  spend();
  const headers = { Authorization: `Bearer ${await token()}`, 'LinkedIn-Version': VERSION(), 'X-Restli-Protocol-Version': '2.0.0' };
  if (finder) headers['X-RestLi-Method'] = 'FINDER';
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: json ? JSON.stringify(json) : undefined });
  const data = res.status === 204 || res.status === 201 && !res.headers.get('content-length') ? {} : await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.message || `LinkedIn error ${res.status}`;
    throw new LIError(res.status === 403 && /not enough permissions|ACCESS_DENIED/i.test(msg)
      ? `LinkedIn refused (${msg}). The app needs the Community Management API approved, and the sign-in its scopes.` : msg, res.status, data.code || data.serviceErrorCode);
  }
  return { data, id: res.headers.get('x-restli-id') || res.headers.get('x-linkedin-id') || null };
}

export async function forget() {
  writeEnv({ LI_ACCESS_TOKEN: '', LI_TOKEN_EXPIRES_AT: '', LI_REFRESH_TOKEN: '', LI_REFRESH_EXPIRES_AT: '' });
  setSetting('li_page', null);
  changed('settings');
  return { ok: true };
}

// ---------- sync ----------
const squash = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const isHouse = (p) => { const h = squash(CONFIG.house.name); return !!h && (squash(p.name).includes(h) || squash(p.vanity).includes(h)); }; // chosen first when the owner administers several Pages
async function refreshPage() {
  const { data } = await li('/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=20', { finder: true });
  const urns = [...new Set((data.elements || []).map((e) => e.organization || e.organizationTarget).filter(Boolean))];
  if (!urns.length) throw new LIError('That LinkedIn account doesn’t administer a Page. Sign in with the account that admins your Page.', 404);
  let pick = null;
  for (const urn of urns.slice(0, 3)) {
    const id = urn.split(':').pop();
    const o = (await li(`/organizations/${id}`).catch(() => ({ data: {} }))).data;
    const p = { urn, id, name: o.localizedName || o.name?.localized?.en_US || 'LinkedIn Page', vanity: o.vanityName || null };
    if (!pick || isHouse(p)) pick = p;
    if (isHouse(p)) break;
  }
  const followers = await li(`/networkSizes/${enc(pick.urn)}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`).then((r) => n(r.data.firstDegreeSize), () => null);
  const pg = { ...pick, followers: followers ?? page()?.followers ?? null };
  setSetting('li_page', pg);
  if (pg.followers != null) db.prepare('INSERT INTO li_daily(day, followers) VALUES(?, ?) ON CONFLICT(day) DO UPDATE SET followers = excluded.followers').run(now().slice(0, 10), pg.followers);
  changed('settings');
  return pg;
}

export async function syncLinkedIn({ full = false } = {}) {
  const last = getSetting('li_sync') || {};
  const t = Date.now();
  const doFull = full && t - (last.full || 0) >= FULL_EVERY || !page()?.urn;
  if (!doFull && t - (last.light || 0) < LIGHT_EVERY) return; // inside the budget window: nothing to do
  setSetting('li_sync', { full: doFull ? t : last.full || 0, light: t });
  let pg = page();
  if (doFull) { pg = await refreshPage(); await syncDaily(pg).catch((e) => console.error('linkedin daily', e.message)); }
  const fresh = await syncPosts(pg, doFull);
  if (fresh) log('linkedin_page', 'comments', `${fresh} new LinkedIn comment${fresh > 1 ? 's' : ''}`);
  changed('inbox');
}

const firstLine = (s = '') => String(s).split('\n').find((l) => l.trim()) || '';
async function syncPosts(pg, full) {
  const { data } = await li(`/posts?author=${enc(pg.urn)}&q=author&count=20&sortBy=LAST_MODIFIED`, { finder: true });
  const posts = (data.elements || []).filter((p) => p.id);
  for (const p of posts) {
    db.prepare(`INSERT INTO li_posts(urn, text, created_time, permalink, fetched_at) VALUES(?,?,?,?,?)
      ON CONFLICT(urn) DO UPDATE SET text = excluded.text, fetched_at = excluded.fetched_at`)
      .run(p.id, p.commentary || '', iso(p.publishedAt || p.createdAt), `https://www.linkedin.com/feed/update/${p.id}/`, now());
  }
  // Each post's counts in one call (a FINDER, which the Development tier allows; BATCH_GET it doesn't).
  const shares = posts.filter((p) => p.id.includes(':share:')).map((p) => enc(p.id));
  const ugc = posts.filter((p) => p.id.includes(':ugcPost:')).map((p) => enc(p.id));
  let counted = false;
  if (shares.length || ugc.length) {
    const q = [shares.length && `shares=List(${shares.join(',')})`, ugc.length && `ugcPosts=List(${ugc.join(',')})`].filter(Boolean).join('&');
    try {
      const st = await li(`/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${enc(pg.urn)}&${q}`, { finder: true });
      for (const e of st.data.elements || []) {
        const urn = e.share || e.ugcPost; const s = e.totalShareStatistics || {};
        if (!urn) continue;
        db.prepare(`UPDATE li_posts SET impressions=?, unique_impressions=?, clicks=?, likes=?, comments=?, shares=?, engagement=? WHERE urn=?`)
          .run(n(s.impressionCount), n(s.uniqueImpressionsCount), n(s.clickCount), n(s.likeCount), n(s.commentCount), n(s.shareCount), n(s.engagement), urn);
      }
      counted = true;
    } catch (e) { console.error('linkedin post stats', e.message); }
  }
  // Comments only where the count moved (or, without counts, the 3 newest posts; on a full pass, every post with any).
  const rows = db.prepare('SELECT urn, comments, comments_seen FROM li_posts ORDER BY created_time DESC LIMIT 20').all();
  const due = counted ? rows.filter((r) => (r.comments || 0) !== (r.comments_seen ?? 0) || (full && r.comments > 0)) : rows.slice(0, 3);
  const first = !db.prepare('SELECT 1 FROM li_comments LIMIT 1').get();
  let fresh = 0;
  for (const r of due.slice(0, 8)) {
    try { fresh += await syncComments(pg, r.urn, first); db.prepare('UPDATE li_posts SET comments_seen = comments WHERE urn = ?').run(r.urn); }
    catch (e) { if (e.code === 'budget') throw e; console.error('linkedin comments', e.message); }
  }
  return fresh;
}

let names = true; // LinkedIn may refuse the actor~ name decoration on this tier: then names fall back
const idOf = (c) => `li-${String(c.object || c.commentUrn || '').replace(/\D+/g, '').slice(-24)}-${c.id}`;
async function fetchComments(target) {
  const base = `/socialActions/${enc(target)}/comments?count=50`;
  if (names) {
    try { return (await li(`${base}&projection=(elements*(*,actor~(localizedFirstName,localizedLastName,localizedName)))`)).data.elements || []; }
    catch (e) { if (e.code === 'budget') throw e; names = false; }
  }
  return (await li(base)).data.elements || [];
}
const nameOf = (c, pg) => {
  const a = c['actor~'] || {};
  if (c.actor === pg.urn) return pg.name;
  return a.localizedName || [a.localizedFirstName, a.localizedLastName].filter(Boolean).join(' ') || (String(c.actor).includes(':organization:') ? 'A LinkedIn Page' : 'LinkedIn member');
};
async function syncComments(pg, postUrn, first) {
  let fresh = 0;
  for (const c of await fetchComments(postUrn)) {
    if (!c.id) continue;
    const id = idOf(c);
    const mine = c.actor === pg.urn ? 1 : 0;
    const replies = n(c.commentsSummary?.totalFirstLevelComments ?? c.commentsSummary?.aggregatedTotalComments) || 0;
    const prev = db.prepare('SELECT replies FROM li_comments WHERE id = ?').get(id);
    if (!prev && !mine && !first) fresh++;
    db.prepare(`INSERT INTO li_comments(id, urn, post_urn, parent_id, name, from_urn, text, created_time, replies, mine) VALUES(?,?,?,NULL,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET text = excluded.text, name = excluded.name, replies = excluded.replies`)
      .run(id, c.commentUrn || null, postUrn, nameOf(c, pg), c.actor || null, c.message?.text || '', iso(c.created?.time), replies, mine);
    // Replies under it, only when their number changed: did the Page answer?
    if (replies && c.commentUrn && replies !== (prev?.replies ?? 0)) {
      for (const r of await fetchComments(c.commentUrn).catch((e) => { if (e.code === 'budget') throw e; return []; })) {
        if (!r.id) continue;
        const rMine = r.actor === pg.urn ? 1 : 0;
        db.prepare(`INSERT INTO li_comments(id, urn, post_urn, parent_id, name, from_urn, text, created_time, mine, answered) VALUES(?,?,?,?,?,?,?,?,?,1)
          ON CONFLICT(id) DO NOTHING`).run(idOf(r), r.commentUrn || null, postUrn, id, nameOf(r, pg), r.actor || null, r.message?.text || '', iso(r.created?.time), rMine);
        if (rMine) db.prepare('UPDATE li_comments SET answered = 1 WHERE id = ?').run(id);
      }
    }
  }
  return fresh;
}

// The Page's numbers by day, last 90 days (1 call): impressions, unique impressions, clicks, reactions, comments, reposts.
async function syncDaily(pg) {
  const end = Date.now(), start = end - 90 * 864e5;
  const ti = `(timeRange:(start:${start},end:${end}),timeGranularityType:DAY)`;
  const { data } = await li(`/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${enc(pg.urn)}&timeIntervals=${ti}`, { finder: true });
  for (const e of data.elements || []) {
    const day = iso(e.timeRange?.start)?.slice(0, 10); const s = e.totalShareStatistics || {};
    if (!day) continue;
    db.prepare(`INSERT INTO li_daily(day, impressions, unique_impressions, clicks, likes, comments, shares) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(day) DO UPDATE SET impressions=excluded.impressions, unique_impressions=excluded.unique_impressions, clicks=excluded.clicks,
      likes=excluded.likes, comments=excluded.comments, shares=excluded.shares`)
      .run(day, n(s.impressionCount), n(s.uniqueImpressionsCount), n(s.clickCount), n(s.likeCount), n(s.commentCount), n(s.shareCount));
  }
}

// ---------- the Inbox ----------
const snoozed = (s) => !!s && Date.parse(s) > Date.now();
export function rows(intentOf) {
  const account = page()?.name || null;
  const posts = new Map(db.prepare('SELECT urn, text, permalink FROM li_posts').all().map((p) => [p.urn, p]));
  return db.prepare('SELECT * FROM li_comments WHERE parent_id IS NULL AND mine = 0 ORDER BY created_time DESC LIMIT 500').all().map((c) => {
    const p = posts.get(c.post_urn);
    return { platform: 'linkedin_page', account, type: 'comment', id: c.id, username: c.name || 'LinkedIn member', text: c.text, time: c.created_time,
      hidden: false, likes: null, intent: intentOf(c.text), snooze: snoozed(c.snooze) ? c.snooze : null,
      needsReply: !c.answered && !c.done && !snoozed(c.snooze), done: !!c.done, answered: !!c.answered,
      post: { id: c.post_urn, thumb: null, permalink: p?.permalink || null, caption: firstLine(p?.text).slice(0, 90) } };
  });
}
export function tableOf(type, id) {
  if (type !== 'comment' || typeof id !== 'string' || !id.startsWith('li-')) return null;
  return db.prepare('SELECT 1 FROM li_comments WHERE id = ?').get(id) ? 'li_comments' : null;
}
export const owns = (type, id) => !!tableOf(type, id);
export function comment(id) {
  const c = db.prepare('SELECT * FROM li_comments WHERE id = ?').get(id);
  const shape = (x) => ({ ...x, username: x.name || 'LinkedIn member', timestamp: x.created_time });
  return { comment: c ? shape(c) : null, replies: db.prepare('SELECT * FROM li_comments WHERE parent_id = ? ORDER BY created_time ASC').all(id).map(shape) };
}
export function draftContext(type, id) {
  if (type !== 'comment' || !owns(type, id)) return null;
  const c = db.prepare('SELECT * FROM li_comments WHERE id = ?').get(id);
  const p = db.prepare('SELECT text FROM li_posts WHERE urn = ?').get(c.post_urn);
  const replies = db.prepare('SELECT name, text, mine FROM li_comments WHERE parent_id = ? ORDER BY created_time ASC').all(id);
  const who = c.name || 'them';
  return { who, about: `A public comment on our LinkedIn Page post${p?.text ? ` “${firstLine(p.text).slice(0, 200)}”` : ''}.`,
    convo: [`${who}: ${c.text}`, ...replies.map((r) => `${r.mine ? 'Us' : r.name || 'Someone'}: ${r.text}`)].join('\n') };
}

// ---------- the owner's own actions (Inbox buttons; never called by Claude or a rule) ----------
export async function reply(id, text) {
  const t = String(text || '').trim();
  if (!t) return { error: 'Write a reply first' };
  const c = db.prepare('SELECT * FROM li_comments WHERE id = ?').get(id);
  if (!c?.urn) return { error: 'That comment is gone' };
  const pg = page();
  const r = await li(`/socialActions/${enc(c.urn)}/comments`, { method: 'POST', json: { actor: pg.urn, object: c.post_urn, parentComment: c.urn, message: { text: t } } });
  db.prepare('INSERT OR IGNORE INTO li_comments(id, urn, post_urn, parent_id, name, from_urn, text, created_time, mine, answered) VALUES(?,?,?,?,?,?,?,?,1,1)')
    .run(`li-mine-${r.id || Date.now()}`, null, c.post_urn, id, pg.name, pg.urn, t, now());
  db.prepare('UPDATE li_comments SET answered = 1, replies = replies + 1 WHERE id = ?').run(id);
  log('owner', 'replied', `Replied on LinkedIn to ${c.name || 'a member'}: “${t.slice(0, 60)}”`);
  changed('inbox');
  return { ok: true };
}
export const hide = () => ({ error: 'LinkedIn has no hide for comments. Delete it instead, or leave it.' });
export async function remove(id) {
  const c = db.prepare('SELECT * FROM li_comments WHERE id = ?').get(id);
  if (!c?.urn) return { error: 'That comment is gone' };
  const cid = c.urn.match(/,(\d+)\)$/)?.[1];
  await li(`/socialActions/${enc(c.post_urn)}/comments/${cid}?actor=${enc(page().urn)}`, { method: 'DELETE' });
  db.prepare('DELETE FROM li_comments WHERE id = ? OR parent_id = ?').run(id, id);
  log('owner', 'deleted', 'Deleted a LinkedIn comment');
  changed('inbox');
  return { ok: true };
}
