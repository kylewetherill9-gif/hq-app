// Insights (src/views/Insights.jsx): every connected account in one place. Reads only what HQ's sync already stored
// (Instagram for both spaces, the Facebook Page, YouTube, the LinkedIn Page); it never calls a platform itself.
// Each post is scored against its own account's usual (the middle post of the last 12 months), because 300 views means
// something different on a new Page than on a channel with 20 videos. No usual until an account has 5 posts.
import { db, getSetting, listItems } from './db.js';
import { HOUSE } from './config.js';
import { env } from './env.js';
import * as IG from './instagram.js';
import * as FB from './facebook.js';
import * as YT from './youtube.js';
import * as LI from './linkedin.js';
import { listClients } from './clients.js';
import { planSettings } from './plan.js';
import { own } from './ownpics.js';

const DAY = 864e5, YEAR = 365 * DAY, NEEDED = 5;
// Under these a "4 times the usual" is only noise: the least a hit needs, and the least a usual has to be to compare with.
const FLOOR = { views: 100, reactions: 20 }, SOLID = { views: 50, reactions: 5 };
const parse = (t) => { try { return JSON.parse(t || '{}') || {}; } catch { return {}; } };
const n = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);
const all = (sql, ...a) => { try { return db.prepare(sql).all(...a); } catch { return []; } };
const median = (l) => { const v = l.filter((x) => x != null).sort((a, b) => a - b); return v.length ? (v[Math.floor((v.length - 1) / 2)] + v[Math.ceil((v.length - 1) / 2)]) / 2 : null; };
const line = (t) => String(t || '').split('\n').map((x) => x.trim()).find(Boolean)?.slice(0, 160) || '';

// The follower count about 30 days back (or the first reading, when HQ has watched for less), and how many days that is.
function change(rows, now) {
  const v = rows.filter((r) => r.v != null);
  if (now == null || !v.length) return { change: null, over: null };
  const start = v.filter((r) => Date.parse(r.day) <= Date.now() - 30 * DAY).at(-1) || v[0];
  const over = Math.round((Date.now() - Date.parse(start.day)) / DAY);
  return over >= 1 ? { change: now - start.v, over: Math.min(over, 30) } : { change: null, over: null };
}

const igPost = (m, extra) => {
  const i = parse(m.insights);
  const likes = n(i.likes ?? m.like_count), comments = n(i.comments ?? m.comments_count), saves = n(i.saved), shares = n(i.shares);
  return { id: m.id, time: m.timestamp, text: line(m.caption), link: m.permalink, code: m.permalink?.match(/\/(?:p|reel|tv)\/([^/]+)/)?.[1] || null,
    thumb: own(m.media_type === 'VIDEO' ? m.thumbnail_url : m.media_url || m.thumbnail_url),
    kind: m.media_type === 'CAROUSEL_ALBUM' ? 'carousel' : m.media_type === 'VIDEO' ? 'reel' : 'post',
    views: n(i.views), reach: n(i.reach), likes, comments, saves, shares, ...extra };
};

export function results() {
  const settings = planSettings();
  const clients = listClients();
  const has = (slug, p) => !!settings.accounts?.[slug]?.[p];
  // A login HQ holds once belongs to the space that lists that platform; the house when both or neither do.
  const spaceOf = (p) => (has(HOUSE, p) ? HOUSE : clients.find((c) => has(c.slug, p))?.slug || HOUSE);
  const list = [];

  if (IG.connected()) {
    const p = getSetting('profile') || {};
    const rows = all('SELECT day, followers v FROM snapshots ORDER BY day');
    const now = n(p.followers_count) ?? rows.filter((r) => r.v != null).at(-1)?.v ?? null;
    list.push({ id: 'instagram', space: HOUSE, platform: 'instagram', name: p.username ? `@${p.username}` : 'Instagram', followers: now, ...change(rows, now),
      reach: all('SELECT day, reach FROM snapshots WHERE reach IS NOT NULL ORDER BY day DESC LIMIT 30').reverse(),
      posts: all("SELECT * FROM ig_media WHERE COALESCE(product_type,'') != 'STORY'").map((m) => igPost(m)) });
  }
  for (const c of clients.filter((x) => !x.house && IG.connected(x.slug))) {
    const rows = all('SELECT day, followers v FROM client_stats WHERE client = ? ORDER BY day', c.slug);
    const now = rows.filter((r) => r.v != null).at(-1)?.v ?? null;
    const h = env(IG.key('IG_USERNAME', c.slug));
    list.push({ id: `instagram:${c.slug}`, space: c.slug, platform: 'instagram', name: h ? `@${h}` : c.name, followers: now, ...change(rows, now),
      reach: all('SELECT day, reach FROM igs_days WHERE acct = ? ORDER BY day DESC LIMIT 30', c.slug).reverse(),
      posts: all('SELECT * FROM igs_media WHERE acct = ?', c.slug).map((m) => igPost(m)) });
  }
  const page = getSetting('fb_page');
  if (page?.id) {
    const rows = all('SELECT day, followers v FROM fb_snapshots ORDER BY day');
    const now = FB.followers() ?? rows.at(-1)?.v ?? null;
    list.push({ id: 'facebook', space: spaceOf('facebook'), platform: 'facebook', name: page.name || 'Facebook Page', followers: now, ...change(rows, now),
      posts: all('SELECT * FROM fb_posts').map((m) => ({ id: m.id, time: m.created_time, text: line(m.message), link: m.permalink, thumb: own(m.picture),
        kind: /video/i.test(m.type || '') ? 'reel' : 'post', views: null, reach: null, likes: n(m.reactions), comments: n(m.comments), saves: null, shares: n(m.shares) })) });
  }
  const ch = YT.channel();
  if (ch) {
    const rows = all('SELECT day, subscribers v FROM yt_snapshots ORDER BY day');
    const now = n(ch.subscribers) ?? rows.at(-1)?.v ?? null;
    list.push({ id: 'youtube', space: spaceOf('youtube'), platform: 'youtube', name: ch.title || ch.name || 'YouTube', followers: now, ...change(rows, now),
      posts: all('SELECT * FROM yt_videos').map((v) => ({ id: v.id, time: v.published_at, text: line(v.title), link: YT.videoLink(v.id), thumb: v.thumb, kind: 'reel',
        views: n(v.views), reach: null, likes: n(v.likes), comments: n(v.comments), saves: null, shares: null })) });
  }
  const li = LI.page();
  if (li?.id) {
    const rows = all('SELECT day, followers v FROM li_daily ORDER BY day');
    const now = n(li.followers) ?? rows.filter((r) => r.v != null).at(-1)?.v ?? null;
    list.push({ id: 'linkedin_page', space: spaceOf('linkedin_page'), platform: 'linkedin_page', name: li.name || 'LinkedIn Page', followers: now, ...change(rows, now),
      posts: all('SELECT * FROM li_posts').map((m) => ({ id: m.urn, time: m.created_time, text: line(m.text), link: m.permalink, thumb: null, kind: 'post',
        views: n(m.impressions), reach: n(m.unique_impressions), likes: n(m.likes), comments: n(m.comments), saves: null, shares: n(m.shares) })) });
  }

  const posts = [];
  const accounts = list.map(({ posts: raw, ...a }) => {
    const year = raw.filter((p) => Date.parse(p.time) > Date.now() - YEAR);
    // Views where the platform gives them; otherwise what people did (likes, comments, shares).
    const byViews = year.some((p) => p.views != null);
    const main = (p) => (byViews ? p.views : (p.likes || 0) + (p.comments || 0) + (p.shares || 0));
    // A post from the last two days is still collecting views: it doesn't drag the usual down.
    const usual = year.length >= NEEDED ? median(year.filter((p) => Date.parse(p.time) < Date.now() - 2 * DAY).map(main)) : null;
    const by = byViews ? 'views' : 'reactions';
    for (const p of raw) {
      const v = main(p), x = usual >= SOLID[by] && v != null && Date.parse(p.time) > Date.now() - YEAR ? v / usual : null;
      posts.push({ ...p, account: a.id, space: a.space, platform: a.platform, name: a.name, main: v, by, x, hit: x >= 1.5 && v >= FLOOR[by] });
    }
    const month = raw.filter((p) => Date.parse(p.time) > Date.now() - 30 * DAY);
    return { ...a, count: raw.length, year: year.length, month: month.length, usual, by, needs: usual == null ? Math.max(0, NEEDED - year.length) : 0 };
  });
  posts.sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  return { accounts, posts };
}

// A live card's own post on each account: its link first, else the same opening line within a few days on the same
// space's account. Pure, so it can be tested without the accounts. One row per platform.
const words = (t) => line(t).toLowerCase().replace(/https?:\S+/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const idIn = (url) => String(url || '').match(/(?:\/(?:p|reel|reels|tv|shorts|videos|posts)\/|[?&]v=|youtu\.be\/|story_fbid=)([\w-]+)/)?.[1] || String(url || '').match(/urn:li:\w+:\d+/)?.[0] || null;
const sameLine = (a, b) => a.length >= 8 && b.length >= 8 && (a === b || (Math.min(a.length, b.length) >= 24 && (a.startsWith(b) || b.startsWith(a))));
export function matchPosts(item, posts) {
  if (item?.stage !== 'published') return [];
  const at = Date.parse(item.published_at || item.scheduled_at || '');
  const out = [];
  for (const p of [...new Set(posts.map((x) => x.platform))]) {
    const mine = posts.filter((x) => x.platform === p && x.space === item.client);
    const link = item.meta?.posts?.[p] || item.meta?.handPosts?.[p]?.link || (p === 'instagram' ? item.permalink : null);
    const id = idIn(link);
    let hit = link && mine.find((x) => x.link === link || (id && (x.code === id || x.id === id || idIn(x.link) === id)));
    if (!hit && Number.isFinite(at)) {
      const says = [item.captions?.[p], item.caption, p === 'youtube' && (item.meta?.variants?.youtube?.title || item.title)].filter(Boolean).map(words);
      // From a day before its slot (or before it was marked posted, whichever is first: a post can be ticked off days later)
      // to 3 days after; an older post with the same opening line is another post.
      const from = Math.min(at, Date.parse(item.scheduled_at || '') || at) - DAY;
      hit = mine.filter((x) => Date.parse(x.time) > from && Date.parse(x.time) < at + 3 * DAY && says.some((w) => sameLine(w, words(x.text))))
        .sort((a, b) => Math.abs(Date.parse(a.time) - at) - Math.abs(Date.parse(b.time) - at))[0];
    }
    if (hit) out.push(hit);
  }
  return out;
}
// For the card (Studio.jsx ResultsStep) and the viewer: what HQ found, and which connected accounts don't show it yet.
export function resultsFor(item) {
  const { accounts, posts } = results();
  const rows = matchPosts(item, posts);
  const cook = Object.entries(item.meta?.cook?.live || {});
  const on = cook.length ? cook.filter(([, x]) => x?.status === 'posted').map(([p]) => p) : Object.keys(item.meta?.handPosts || {});
  const read = accounts.filter((a) => a.space === item.client).map((a) => a.platform);
  return { rows: rows.map(({ thumb, text, code, ...r }) => ({ ...r, usual: accounts.find((a) => a.id === r.account)?.usual ?? null })),
    waiting: on.filter((p) => read.includes(p) && !rows.some((r) => r.platform === p)), unread: on.filter((p) => !read.includes(p)) };
}
// Views for the planner's best times: typed on the card, else read from the accounts (the biggest one).
export const viewsOf = (item, posts) => {
  const typed = item.meta?.results?.views;
  if (typed != null && typed !== '' && Number.isFinite(+typed)) return +typed;
  const v = matchPosts(item, posts).map((x) => x.views).filter((x) => x != null);
  return v.length ? Math.max(...v) : null;
};

// The newest post HQ sent out in the last week, with what it did so far (its best account). For Home's pill.
export function lastLive(posts, items = listItems()) {
  const live = items.filter((i) => i.stage === 'published' && Date.parse(i.published_at) > Date.now() - 7 * DAY && Date.parse(i.published_at) <= Date.now())
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0];
  if (!live) return null;
  const top = matchPosts(live, posts).sort((a, b) => (b.by === 'views') - (a.by === 'views') || (b.main || 0) - (a.main || 0))[0];
  return { id: live.id, at: live.published_at, platform: top?.platform || null, value: top?.main ?? null, by: top?.by || null, x: top?.hit ? top.x : null };
}
// Home's strip: every account added up, for the last 30 days.
export function homeNumbers() {
  const { accounts, posts } = results();
  const known = accounts.filter((a) => a.followers != null);
  const top = [...known].sort((a, b) => b.followers - a.followers)[0];
  const month = posts.filter((p) => Date.parse(p.time) > Date.now() - 30 * DAY);
  const seen = month.filter((p) => p.by === 'views' && p.main > 0).sort((a, b) => b.main - a.main);
  const best = seen[0];
  return {
    last: lastLive(posts),
    followers: known.length ? { value: known.reduce((n, a) => n + a.followers, 0), change: known.reduce((n, a) => n + (a.change || 0), 0), over: Math.max(0, ...known.map((a) => a.over || 0)), accounts: known.length, top: top && { name: top.name, value: top.followers } } : null,
    posted: { value: month.length, by: [...new Set(month.map((p) => p.platform))].map((k) => ({ platform: k, value: month.filter((p) => p.platform === k).length })).sort((a, b) => b.value - a.value) },
    best: best ? { value: best.main, x: best.x, name: best.name, platform: best.platform, kind: best.kind } : null,
  };
}
