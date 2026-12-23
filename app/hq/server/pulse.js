// Home's Trending row and pills (the file and its route keep their first name, pulse): what's working on the
// watchlist right now, your own last posts, this week's goals, and small nudges about the plan.
// Read-only: data/swipe.db is opened readOnly, hq.db is only queried. Anything missing (no swipe.db, no plan_days
// table yet) gives empty lists instead of an error.
import fs from 'node:fs';
import path from './platform.js';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './env.js';
import { CONFIG, HOUSE } from './config.js';
import { db, listItems, getSetting } from './db.js';
import { SORTS } from './swipe.js';
import { coverUrl } from './swipeposter.js';
import { parseProfile } from './clients.js';
import { results, matchPosts } from './results.js';

const SWIPE_DB = path.join(DATA_DIR, 'swipe.db');
const nameOf = (slug) => { if (slug === HOUSE) return 'Business'; try { return parseProfile(slug).name || slug; } catch { return slug; } };
const TARGETS = { [HOUSE]: 3 };
const BEFORE_REVIEW = ['idea', 'script', 'produce'];
const REVIEW_OR_LATER = ['review', 'approved', 'scheduled', 'publishing', 'published'];
const DAY = 864e5;

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOf = (iso) => (iso ? ymd(new Date(iso)) : null);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const round = (x) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10);
const firstLine = (t, n = 120) => {
  const s = String(t || '').split('\n').map((x) => x.trim()).find((x) => x.length > 2) || '';
  return s.length > n ? s.slice(0, n).replace(/\s\S*$/, '') + '…' : s;
};
// The account's usual: the same rule the swipe file sorts by (views or likes multiple; comments when they count).
const multipleOf = (r) => {
  const x = SORTS.top(r);
  const byComments = (r.comment_score || 0) > (r.score || 0) && x === r.comment_score;
  return { multiple: round(x || 0), metric: byComments ? 'comments' : r.metric || 'views' };
};

function swipePart() {
  const empty = { outliers: [], own: { handle: CONFIG.house?.handle || '', recent: [] } };
  if (!fs.existsSync(SWIPE_DB)) return empty;
  let d;
  try {
    d = new DatabaseSync(SWIPE_DB, { readOnly: true });
    const since = ymd(new Date(Date.now() - 10 * DAY));
    const cols = `p.code, p.username, p.format, p.posted_at, p.caption, p.views, p.likes, p.likes_hidden, p.comments,
      p.score, p.comment_score, p.metric, a.median_comments AS usual_c`;
    const outliers = d.prepare(`SELECT ${cols} FROM posts p JOIN accounts a ON a.username = p.username
        WHERE a.grp IS NOT NULL AND a.grp != 'own' AND COALESCE(p.posted_at, '') >= ?`).all(since)
      .map((r) => ({ r, ...multipleOf(r) }))
      .filter((x) => x.multiple > 1)
      .sort((x, y) => y.multiple - x.multiple || (y.r.views || 0) - (x.r.views || 0))
      .slice(0, 6)
      .map(({ r, multiple, metric }) => ({
        code: r.code, username: r.username, thumb: coverUrl(r.code), views: r.views, multiple, metric,
        caption: firstLine(r.caption), kind: r.format || null, posted: r.posted_at,
      }));
    const ownUser = d.prepare("SELECT username FROM accounts WHERE grp = 'own' ORDER BY followers DESC").get()?.username;
    const handle = CONFIG.house?.handle || ownUser || '';
    const recent = handle ? d.prepare(`SELECT ${cols} FROM posts p LEFT JOIN accounts a ON a.username = p.username
        WHERE p.username = ? ORDER BY p.posted_at DESC LIMIT 6`).all(handle).map((r) => ({
      code: r.code, thumb: coverUrl(r.code), views: r.views, likes: r.likes_hidden ? null : r.likes, ...multipleOf(r),
      caption: firstLine(r.caption), kind: r.format || null, posted: r.posted_at,
    })) : [];
    return { outliers, own: { handle, recent } };
  } catch (e) {
    console.error('pulse swipe', e.message);
    return empty;
  } finally {
    try { d?.close(); } catch {}
  }
}

function planDays() {
  try {
    if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='plan_days'").get()) return [];
    return db.prepare('SELECT id, client, day, kind, title, covers FROM plan_days ORDER BY day').all().map((r) => {
      let covers = [];
      try { covers = JSON.parse(r.covers || '[]'); } catch {}
      return { ...r, covers: Array.isArray(covers) ? covers : [] };
    });
  } catch (e) {
    console.error('pulse plan_days', e.message);
    return [];
  }
}

// A CTA that asks for a DM or a comment with a keyword: 'Comment "GUIDE"', 'DM me INFO'.
const keywordEnding = (i) => {
  const lines = String(i.captions?.instagram || i.caption || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const end = String(i.meta?.ending || lines[lines.length - 1] || '');
  return /\b(dm|comment)\b/i.test(end) && (/["“'‘][^"”'’\s]{2,}["”'’]/.test(end) || /\b[A-Z]{3,}\b/.test(end.replace(/\b(DM|AI)\b/g, '')));
};
const hasResults = (r) => !!r && Object.values(r).some((v) => v !== null && v !== undefined && v !== '');

// This week per space: how many posts are at review or later against the goal, and which are still being made.
function weekGoals(items) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const end = new Date(start); end.setDate(start.getDate() + 7);
  const targets = { ...TARGETS, ...(getSetting('targets') || {}) };
  return Object.entries(targets).filter(([, n]) => +n > 0).map(([slug, target]) => {
    const mine = items.filter((i) => {
      const t = Date.parse((i.stage === 'published' ? i.published_at || i.scheduled_at : i.scheduled_at) || '');
      return i.client === slug && t >= start.getTime() && t < end.getTime();
    }).sort((a, b) => Date.parse(a.scheduled_at || 0) - Date.parse(b.scheduled_at || 0));
    return { slug, label: nameOf(slug), target: +target, done: mine.filter((i) => REVIEW_OR_LATER.includes(i.stage)).length,
      making: mine.filter((i) => BEFORE_REVIEW.includes(i.stage)).map((i) => i.id) };
  });
}

function nudges(items, days) {
  const out = [];
  const now = new Date();
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const todayKey = ymd(today);
  const weekStart = new Date(today); weekStart.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const weekEnd = new Date(weekStart); weekEnd.setDate(weekStart.getDate() + 7);
  const inWeek = (iso) => { const t = iso ? Date.parse(iso) : NaN; return t >= weekStart.getTime() && t < weekEnd.getTime(); };
  const when = (i) => (i.stage === 'published' ? i.published_at || i.scheduled_at : i.scheduled_at);

  // 0. Approved posts whose time went by a few hours ago: posted by hand and not ticked yet, or still waiting to go up.
  // Opening one shows the post-by-hand kit in the viewer (save the files, copy captions, tick each platform).
  const pastDue = items.filter((i) => i.stage === 'approved' && i.scheduled_at && Date.parse(i.scheduled_at) < now.getTime() - 3 * 3600e3)
    .sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
  if (pastDue.length) out.push({ id: 'past-due', text: `${plural(pastDue.length, 'approved post')} ${pastDue.length === 1 ? 'is' : 'are'} past ${pastDue.length === 1 ? 'its' : 'their'} time: posted? Tick ${pastDue.length === 1 ? 'it' : 'them'} off`, itemIds: pastDue.map((i) => i.id) });

  // 1. Planned days that went by while the post was still being made.
  const slipped = items.filter((i) => BEFORE_REVIEW.includes(i.stage) && i.scheduled_at && Date.parse(i.scheduled_at) < today.getTime());
  if (slipped.length) out.push({ id: 'slipped', text: `${plural(slipped.length, 'planned post')} slipped`, itemIds: slipped.map((i) => i.id) });

  // 2. Live 3+ days (within the last 30), with no results typed in and none HQ can read from the accounts itself.
  let read = null;
  const noResults = items.filter((i) => {
    if (i.stage !== 'published' || !i.published_at) return false;
    const age = now - Date.parse(i.published_at);
    return age >= 3 * DAY && age <= 30 * DAY && !hasResults(i.meta?.results) && !matchPosts(i, read ||= results().posts).length;
  });
  if (noResults.length) out.push({ id: 'results', text: `${plural(noResults.length, 'live post')} ${noResults.length === 1 ? 'has' : 'have'} no results yet`, itemIds: noResults.map((i) => i.id) });

  // 3. Film days in the next 3 days with posts that have no script.
  const soon = ymd(new Date(today.getTime() + 3 * DAY));
  const film = days.filter((d) => d.kind === 'film');
  for (const f of film.filter((d) => d.day >= todayKey && d.day <= soon)) {
    const next = film.find((d) => d.client === f.client && d.day > f.day)?.day;
    const covered = f.covers.length
      ? items.filter((i) => f.covers.includes(i.id))
      : items.filter((i) => i.client === f.client && i.scheduled_at && dayOf(i.scheduled_at) >= f.day && (!next || dayOf(i.scheduled_at) < next));
    const bare = covered.filter((i) => BEFORE_REVIEW.includes(i.stage) && !String(i.script || '').trim());
    if (bare.length) {
      const label = new Date(`${f.day}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' });
      out.push({ id: `film-${f.id}`, text: `Film day ${label}: ${plural(bare.length, 'post')} not scripted`, itemIds: bare.map((i) => i.id) });
    }
  }

  // 4. This week against the weekly goal, per space (only when behind).
  const targets = { ...TARGETS, ...(getSetting('targets') || {}) };
  for (const [slug, target] of Object.entries(targets)) {
    if (!(+target > 0)) continue;
    const mine = items.filter((i) => i.client === slug && inWeek(when(i)));
    const done = mine.filter((i) => REVIEW_OR_LATER.includes(i.stage)).length;
    if (done < +target) {
      out.push({ id: `week-${slug}`, text: `${nameOf(slug)}: ${done} of ${target} posts this week`, itemIds: mine.filter((i) => BEFORE_REVIEW.includes(i.stage)).map((i) => i.id) });
    }
  }

  // 5. Too many Business posts this week ending on the same kind of ask.
  const kw = items.filter((i) => i.client === HOUSE && i.stage !== 'failed' && inWeek(when(i)) && keywordEnding(i));
  if (kw.length > 2) out.push({ id: 'keywords', text: `${kw.length} Business posts this week end on a DM or comment keyword`, itemIds: kw.map((i) => i.id) });

  return out;
}

export function pulse() {
  const { outliers, own } = swipePart();
  let list = [], goals = [];
  try {
    const items = listItems();
    goals = weekGoals(items);
    list = nudges(items, planDays());
  } catch (e) {
    console.error('pulse nudges', e.message);
  }
  return { outliers, own, nudges: list, goals };
}
