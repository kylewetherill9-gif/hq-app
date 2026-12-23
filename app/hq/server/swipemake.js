// "Make it for my clients" from the swipe file: click a post, press one button, and Claude starts on that kind of content
// for every client or for the ones picked. One card per client. "claude" mode puts it on the client's next open day
// (no other post moves) and has Claude study the real post and make the same idea for that client (trendcopy.js: words,
// slides in the original's look or a shot list, captions). "idea" mode only saves the brief. Nothing is approved,
// scheduled or posted here.
import { listItems, createItem, log, changed } from './db.js';
import { parseProfile } from './clients.js';
import { briefFor } from './swipe.js';
import { copyTrend, isCopying } from './trendcopy.js';

// A client's profile, or null when its folder or profile.md is missing (never throws).
const profileOf = (slug) => { try { return parseProfile(slug); } catch { return null; } };

export const isPlanning = isCopying;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// First day from `from` on that has no post for this client (the card gets 7 pm, local time). An idea card with nothing
// made yet doesn't take its day (the calendar shows that day empty), otherwise a plan full of ideas pushes the new card
// weeks out. Another Make it card still holds its day, so two swipe posts don't land together.
export function nextOpenDay(slug, from = 2) {
  const holds = (i) => i.client === slug && i.scheduled_at && i.stage !== 'killed' && (i.stage !== 'idea' || i.media?.length || i.meta?.fromSwipe);
  const taken = new Set(listItems().filter(holds).map((i) => ymd(new Date(i.scheduled_at))));
  const d = new Date();
  d.setDate(d.getDate() + from);
  for (let k = 0; k < 120 && taken.has(ymd(d)); k++) d.setDate(d.getDate() + 1);
  d.setHours(19, 0, 0, 0);
  return d;
}

export function makeFromSwipe(code, { clients = [], kind, title, mode = 'claude', note = '' } = {}) {
  const made = [];
  for (const slug of clients) {
    const c = profileOf(slug);
    if (!c?.name) continue;
    const brief = briefFor(code, c.name, slug);
    if (!brief) throw new Error('Not in Trending');
    const k = ['reel', 'carousel', 'post', 'story'].includes(kind) ? kind : brief.post.format === 'image' ? 'post' : (brief.post.format || 'reel').split(' ')[0];
    if (mode === 'claude') {
      const it = copyTrend({ code, client: slug, kind: k, title, note, at: nextOpenDay(slug) });
      if (it?.error) throw new Error(it.error);
      made.push(it);
      continue;
    }
    const item = createItem({
      title: String(title || '').trim() || `Like @${brief.post.username}`, kind: k, stage: 'idea', client: slug,
      notes: [brief.text, note ? `\nOwner's note: ${note}` : ''].join(''), created_by: 'owner',
      meta: { ref: { code, url: brief.post.url, username: brief.post.username, thumb: brief.post.thumb, x: brief.post.x }, fromSwipe: true, swipeMode: mode, swipeNote: note || undefined },
    });
    log('owner', 'created', `From Trending: “${item.title}” for ${c.name} (like @${brief.post.username})`, item.id);
    made.push(item);
  }
  changed('items');
  return made;
}

// Every card made from the swipe file, by reference code, with where it stands (HQ shows it on the row and after Make it).
export function madeFromSwipe() {
  const out = {};
  for (const i of listItems()) {
    if (!i.meta?.fromSwipe || !i.meta?.ref?.code || i.stage === 'killed') continue;
    const status = isCopying(i.id) ? 'planning' : i.meta.plannedBy || i.stage !== 'idea' ? 'planned' : 'idea';
    (out[i.meta.ref.code] ||= []).push({ id: i.id, client: i.client, title: i.title, stage: i.stage, scheduled_at: i.scheduled_at, status, by: i.meta.plannedBy || null });
  }
  return { made: out };
}
