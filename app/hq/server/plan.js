// The planner: film and off days (plan_days), its settings, open slots, weekly goals, moving posts between
// days, best times, evergreen reposts and repurposing. All the logic lives here; server/index.js only wires the routes.
// A day on a post is a plan, not scheduling: only posts before approval (idea, script, make, review) move here.
import { db, getItem, listItems, createItem, updateItem, log, now, newId, changed, getSetting, setSetting } from './db.js';
import { HOUSE } from './config.js';
import { listClients, parseProfile } from './clients.js';
import { results, viewsOf } from './results.js';
import { lint, STUDY, repurposeFor, holidays } from '../src/lib/rules.js';
import { PLATFORM } from '../src/lib/platforms.js';

db.exec(`CREATE TABLE IF NOT EXISTS plan_days (
  id TEXT PRIMARY KEY, client TEXT, day TEXT, kind TEXT, title TEXT, notes TEXT, covers TEXT DEFAULT '[]', created_at TEXT
)`);

const PLANNED = ['idea', 'script', 'produce', 'review'];
const DONE = ['review', 'approved', 'scheduled', 'publishing', 'published']; // "review or later" for the weekly goal
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n) => String(n).padStart(2, '0');
const uniq = (a) => [...new Set(a)];
// The server runs on the owner's local time, so 7 pm stays on its own day.
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOf = (iso) => (iso ? ymd(new Date(iso)) : null);
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const at = (day, time) => new Date(`${day}T${time}:00`).toISOString();
const addDays = (day, n) => { const d = new Date(`${day}T12:00:00`); d.setDate(d.getDate() + n); return ymd(d); };
const weekday = (day) => new Date(`${day}T12:00:00`).getDay();
const monday = (d = new Date()) => { const x = new Date(d); x.setHours(12, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return ymd(x); };
const when = (iso) => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const NOT_PLANNED = { error: 'Only posts that are not approved yet move on the plan. Unschedule it first.' };

// ---------- spaces and their accounts ----------
// A space's accounts are its profile's platforms; these lists only stand in when a space has no profile.md yet.
const FALLBACK = { [HOUSE]: ['instagram', 'facebook'] };
export function spacePlatforms(slug) {
  try { return parseProfile(slug).platforms; } catch { return FALLBACK[slug] || ['instagram']; }
}
export function spaces() {
  let mine = [];
  try { mine = listClients().map((c) => c.slug); } catch {}
  return uniq([...mine, ...Object.keys(FALLBACK)]);
}

// ---------- settings ----------
const KEYS = ['slots', 'targets', 'sets', 'sig', 'utmDomains', 'days', 'accounts'];
const DEF = {
  slots: { [HOUSE]: [1, 3, 5].map((d) => ({ d, t: '18:00' })) }, // a start: change them in Settings → Planner
  targets: { [HOUSE]: 3 },
};
export function planSettings() {
  const stored = getSetting('accounts') || {};
  const accounts = {};
  for (const slug of uniq([...spaces(), ...Object.keys(stored)])) {
    accounts[slug] = {};
    for (const p of uniq([...spacePlatforms(slug), ...Object.keys(stored[slug] || {})])) {
      accounts[slug][p] = { mode: 'manual', handle: '', ...(stored[slug]?.[p] || {}) };
    }
  }
  return {
    slots: { ...DEF.slots, ...(getSetting('slots') || {}) }, targets: { ...DEF.targets, ...(getSetting('targets') || {}) },
    sets: getSetting('sets') || [], sig: getSetting('sig') || {}, utmDomains: getSetting('utmDomains') || '', days: getSetting('days') || [], accounts,
  };
}
// Partial in, full out. slots, targets and sig replace one space at a time; accounts one platform at a time;
// sets, days and utmDomains are replaced whole.
export function patchPlanSettings(b = {}) {
  const obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  for (const k of ['slots', 'targets', 'sig', 'accounts']) if (b[k] !== undefined && !obj(b[k])) return { error: `${k} must be one entry per space` };
  for (const k of ['sets', 'days']) if (b[k] !== undefined && !Array.isArray(b[k])) return { error: `${k} must be a list` };
  if (b.slots) for (const [slug, list] of Object.entries(b.slots)) {
    if (!Array.isArray(list) || list.some((s) => !Number.isInteger(+s?.d) || +s.d < 0 || +s.d > 6 || !TIME.test(s?.t || ''))) return { error: `Slots for ${slug}: each needs a day 0-6 and a time like 19:00` };
  }
  if (b.targets) for (const [slug, n] of Object.entries(b.targets)) if (!(+n >= 0)) return { error: `Target for ${slug} must be a number` };
  if (b.days?.some((d) => !DAY.test(d?.date || '') || !String(d?.name || '').trim())) return { error: 'Each date needs a name and a day (YYYY-MM-DD)' };
  if (b.sets?.some((s) => !['tags', 'text'].includes(s?.kind))) return { error: 'Each saved set is tags or text' };
  if (b.accounts) for (const [slug, ps] of Object.entries(b.accounts)) {
    if (!obj(ps)) return { error: `Accounts for ${slug}: one entry per platform` };
    for (const [p, a] of Object.entries(ps)) if (!obj(a) || (a.mode !== undefined && !['cook', 'manual'].includes(a.mode))) return { error: `${p}: posts through Cook or by hand (cook or manual)` };
  }
  for (const k of KEYS) {
    if (b[k] === undefined) continue;
    if (k === 'slots') setSetting(k, { ...(getSetting(k) || {}), ...Object.fromEntries(Object.entries(b.slots).map(([s, l]) => [s, l.map((x) => ({ d: +x.d, t: x.t }))])) });
    else if (k === 'targets') setSetting(k, { ...(getSetting(k) || {}), ...Object.fromEntries(Object.entries(b.targets).map(([s, n]) => [s, +n])) });
    else if (k === 'sig') setSetting(k, { ...(getSetting(k) || {}), ...b.sig });
    else if (k === 'accounts') {
      const cur = getSetting(k) || {};
      for (const [slug, ps] of Object.entries(b.accounts)) {
        cur[slug] = { ...(cur[slug] || {}) };
        for (const [p, a] of Object.entries(ps)) cur[slug][p] = { ...(cur[slug][p] || {}), ...a };
      }
      setSetting(k, cur);
    } else if (k === 'utmDomains') setSetting(k, String(b[k]));
    else setSetting(k, b[k].map((x) => ({ ...x, id: x.id || newId() })));
  }
  changed('settings');
  return planSettings();
}

// ---------- plan days: film days and days off ----------
const dayRow = (r) => r && { id: r.id, client: r.client, day: r.day, kind: r.kind, title: r.title || '', notes: r.notes || '', covers: JSON.parse(r.covers || '[]') };
const getDay = (id) => dayRow(db.prepare('SELECT * FROM plan_days WHERE id = ?').get(id));
function checkDay(b, cur = {}) {
  const d = { ...cur };
  for (const k of ['client', 'day', 'kind', 'title', 'notes', 'covers']) if (b[k] !== undefined) d[k] = b[k];
  if (!d.client) return { error: 'Pick a space' };
  if (!DAY.test(d.day || '')) return { error: 'Pick a day (YYYY-MM-DD)' };
  if (!['film', 'off'].includes(d.kind)) return { error: 'A plan day is a film day or a day off' };
  return { ...d, title: String(d.title || ''), notes: String(d.notes || ''), covers: Array.isArray(d.covers) ? d.covers.map(String) : [] };
}
export function createDay(b = {}) {
  const d = checkDay(b);
  if (d.error) return d;
  const id = newId();
  db.prepare('INSERT INTO plan_days(id, client, day, kind, title, notes, covers, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, d.client, d.day, d.kind, d.title, d.notes, JSON.stringify(d.covers), now());
  changed('plan');
  return getDay(id);
}
export function updateDay(id, b = {}) {
  const cur = getDay(id);
  if (!cur) return null;
  const d = checkDay(b, cur);
  if (d.error) return d;
  db.prepare('UPDATE plan_days SET client = ?, day = ?, kind = ?, title = ?, notes = ?, covers = ? WHERE id = ?')
    .run(d.client, d.day, d.kind, d.title, d.notes, JSON.stringify(d.covers), id);
  changed('plan');
  return getDay(id);
}
export function deleteDay(id) {
  if (!getDay(id)) return null;
  db.prepare('DELETE FROM plan_days WHERE id = ?').run(id);
  changed('plan');
  return { ok: true };
}

// ---------- open slots ----------
const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
// The space's time for a day: its slot that weekday, else its first slot, else the owner's default time.
function slotTime(slug, day, settings = planSettings()) {
  const slots = settings.slots[slug] || [];
  return slots.find((s) => s.d === weekday(day))?.t || slots[0]?.t || getSetting('default_post_time') || '19:00';
}
// When a post made for a day goes out: that day at the space's own time (New post from an open day).
export const slotOn = (slug, day) => (/^\d{4}-\d\d-\d\d$/.test(day || '') ? at(day, slotTime(slug, day)) : null);
// Future slot times with no post on them yet. Each post that day takes the slot nearest its time; a day off has none.
// A post marked skipped (meta.skipped) won't go out, so it leaves its slot open.
export function openSlots(from, to, slugs, settings = planSettings(), { except } = {}) {
  if (to < from) return [];
  if (addDays(from, 400) < to) to = addDays(from, 400);
  const posts = listItems().filter((i) => i.scheduled_at && i.id !== except && i.stage !== 'killed' && !i.meta?.skipped);
  const off = db.prepare("SELECT client, day FROM plan_days WHERE kind = 'off' AND day BETWEEN ? AND ?").all(from, to);
  const nowMs = Date.now();
  const out = [];
  for (const slug of slugs) {
    const slots = settings.slots[slug] || [];
    if (!slots.length) continue;
    const offDays = new Set(off.filter((o) => o.client === slug).map((o) => o.day));
    const taken = new Map();
    for (const i of posts.filter((x) => x.client === slug)) {
      const d = new Date(i.scheduled_at), k = ymd(d);
      taken.set(k, [...(taken.get(k) || []), d.getHours() * 60 + d.getMinutes()]);
    }
    for (let day = from; day <= to; day = addDays(day, 1)) {
      if (offDays.has(day)) continue;
      const free = slots.filter((s) => s.d === weekday(day)).map((s) => s.t).sort();
      for (const m of taken.get(day) || []) {
        if (!free.length) break;
        let k = 0;
        free.forEach((t, j) => { if (Math.abs(toMin(t) - m) < Math.abs(toMin(free[k]) - m)) k = j; });
        free.splice(k, 1);
      }
      for (const t of free) if (Date.parse(at(day, t)) > nowMs) out.push({ day, client: slug, time: t });
    }
  }
  return out.sort((a, b) => `${a.day} ${a.time}`.localeCompare(`${b.day} ${b.time}`));
}
const firstOpen = (slug, except, settings = planSettings()) => { const from = ymd(new Date()); return openSlots(from, addDays(from, 90), [slug], settings, { except })[0] || null; };

// ---------- goals: this week's posts against the target, and the streak of whole weeks that met it ----------
function goalOf(slug, settings, items) {
  const target = +settings.targets[slug] || 0;
  const days = items.filter((i) => i.client === slug && DONE.includes(i.stage)).map((i) => dayOf(i.published_at || i.scheduled_at)).filter(Boolean);
  const count = (mon) => { const sun = addDays(mon, 6); return days.filter((d) => d >= mon && d <= sun).length; };
  const thisMon = monday();
  let streak = 0;
  if (target > 0) for (let m = addDays(thisMon, -7); streak < 104 && count(m) >= target; m = addDays(m, -7)) streak++;
  return { target, week: count(thisMon), streak };
}

// ---------- GET /api/plan ----------
export function planView({ from, to, space } = {}) {
  from = DAY.test(from || '') ? from : monday();
  to = DAY.test(to || '') ? to : addDays(from, 41);
  if (to < from) return { error: 'The end day comes before the start day' };
  const settings = planSettings();
  const all = !space || space === 'all';
  const slugs = all ? spaces() : [space];
  const days = db.prepare('SELECT * FROM plan_days WHERE day BETWEEN ? AND ? ORDER BY day, created_at').all(from, to)
    .filter((r) => all || r.client === space).map(dayRow);
  const years = [];
  for (let y = +from.slice(0, 4); y <= +to.slice(0, 4); y++) years.push(y);
  const inRange = (d) => d >= from && d <= to;
  const hol = years.flatMap((y) => holidays(y)).filter(([d]) => inRange(d)).map(([day, name]) => ({ day, name }));
  // The owner's own dates; a yearly one repeats on the same month and day (a Feb 29 only in leap years).
  const own = settings.days.flatMap((d) => (d.yearly ? years.map((y) => `${y}${d.date.slice(4)}`) : [d.date])
    .filter((day) => inRange(day) && dayOf(`${day}T12:00:00`) === day).map((day) => ({ day, name: d.name })));
  const items = listItems();
  return {
    days, open: openSlots(from, to, slugs, settings), holidays: hol, own: own.sort((a, b) => a.day.localeCompare(b.day)),
    goals: Object.fromEntries(slugs.map((s) => [s, goalOf(s, settings, items)])),
  };
}

// ---------- moving posts ----------
// A day that exists: 2026-02-31 and 2026-99-99 don't.
export const realDay = (day) => { if (!DAY.test(day || '')) return false; const d = new Date(`${day}T12:00`); return !Number.isNaN(+d) && ymd(d) === day; };
export function moveItem(id, b = {}, actor = 'owner') {
  const item = getItem(id);
  if (!item) return null;
  if (!PLANNED.includes(item.stage)) return NOT_PLANNED;
  if (!realDay(b.day)) return { error: 'Pick a day' };
  if (b.time && !TIME.test(b.time)) return { error: 'Pick a time like 19:00' };
  const time = b.time || (item.scheduled_at ? hhmm(new Date(item.scheduled_at)) : slotTime(item.client, b.day));
  const scheduled_at = at(b.day, time);
  if (scheduled_at === item.scheduled_at) return item;
  const out = updateItem(id, { scheduled_at });
  log(actor, 'scheduled', `“${item.title}” set for ${when(scheduled_at)}`, id);
  return out;
}
export function nextSlot(id) {
  const item = getItem(id);
  if (!item) return null;
  if (!PLANNED.includes(item.stage)) return NOT_PLANNED;
  const s = firstOpen(item.client, id);
  if (!s) return { error: 'No open slot in the next 90 days' };
  return moveItem(id, { day: s.day, time: s.time });
}

// ---------- a week that slipped ----------
// GET /api/plan/catchup: posts that can't go out on their day, and what to do about each. It only proposes: the owner
// sees every move (from, to and why), unticks any, and presses the button (applyCatchUp, with Undo).
//   late    = its day passed before it was approved
//   no file = nothing to post yet, and its day comes before the space's next film day
// A finished post takes the day (a late one first, else the nearest one planned after the film day), and the unfinished
// one goes to that post's old day, so nothing is lost and no day goes empty. With no finished post left it takes the next
// open slot. A post whose words tie it to a date ("in December", "this year") never moves: it's listed to film or skip.
const TIED = /\b(jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)(uary|ruary|ch|il|e|y|ust|ember|ober)?\b|holiday|christmas|new year|thanksgiving|this (year|month|week)|\b20\d\d\b|of[- ]the[- ]season|season('s)? /i;
const REACH = 14; // days ahead that count as "this week and next"
const hasFile = (i) => (i.media || []).some((m) => m.type === 'video' || m.type === 'image');

export function catchUp() {
  const settings = planSettings(), today = ymd(new Date()), nowMs = Date.now(), end = Date.parse(at(addDays(today, REACH), '23:59'));
  const all = listItems().filter((i) => i.scheduled_at && !i.meta?.skipped && i.stage !== 'killed');
  const groups = [], keep = [];
  for (const slug of spaces()) {
    const days = db.prepare('SELECT * FROM plan_days WHERE client = ? AND day >= ? ORDER BY day').all(slug, today).map(dayRow);
    const film = days.find((d) => d.kind === 'film');
    const from = film ? addDays(film.day, 1) : addDays(today, 3); // the first day a post still to be filmed can go out
    const mine = all.filter((i) => i.client === slug), ms = (i) => Date.parse(i.scheduled_at);
    const plan = mine.filter((i) => PLANNED.includes(i.stage)).sort((a, b) => ms(a) - ms(b));
    const stuck = plan.filter((i) => ms(i) <= end && !hasFile(i) && (ms(i) < nowMs || dayOf(i.scheduled_at) < from));
    const tied = (i) => TIED.test(`${i.title} ${i.hook || ''}`);
    for (const i of stuck.filter((x) => tied(x) && ms(x) > nowMs)) keep.push({ ...face(i), client: slug, at: i.scheduled_at, off: days.some((d) => d.kind === 'off' && d.day === dayOf(i.scheduled_at)) });
    const lost = stuck.filter((i) => !tied(i) || ms(i) < nowMs);
    if (!lost.length && !plan.some((i) => hasFile(i) && ms(i) < nowMs)) continue;
    const late = plan.filter((i) => hasFile(i) && ms(i) < nowMs && ms(i) > nowMs - 45 * 864e5);
    const later = plan.filter((i) => hasFile(i) && !tied(i) && dayOf(i.scheduled_at) >= from);
    const covered = new Set(mine.filter((i) => !lost.includes(i) && !late.includes(i)).map((i) => dayOf(i.scheduled_at))); // days that keep a post
    const open = openSlots(today, addDays(today, 90), [slug], settings);
    const take = (min) => { const k = open.findIndex((s) => s.day >= min); return k < 0 ? null : at(open[k].day, open.splice(k, 1)[0].time); };
    const why = (i) => `${i.kind === 'reel' ? 'No video yet' : 'No pictures yet'}${film ? `, next film day is ${day(film.day)}` : ''}`;
    for (const p of lost) {
      const its = dayOf(p.scheduled_at), free = ms(p) > nowMs + 2 * 3600e3 && !covered.has(its);
      const r = free ? late[0] || later[0] : null;
      const wasLate = !!r && ms(r) < nowMs;
      const to = r && !wasLate ? r.scheduled_at : take(from);
      if (!to) continue; // nowhere to put it: leave it where it is
      const moves = [{ ...face(p), from: p.scheduled_at, to, why: why(p), film: film?.id || null }];
      if (r) {
        (wasLate ? late : later).shift();
        covered.add(its);
        moves.unshift({ ...face(r), from: r.scheduled_at, to: p.scheduled_at, why: wasLate ? 'Finished, and its day went by' : 'Already finished' });
      }
      groups.push({ id: p.id, client: slug, moves });
    }
    for (const r of late) { const to = take(today); if (to) groups.push({ id: r.id, client: slug, moves: [{ ...face(r), from: r.scheduled_at, to, why: 'Finished, and its day went by' }] }); }
  }
  return { groups, keep, count: groups.length + keep.length };
}
const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const face = (i) => ({ id: i.id, title: i.title, hook: i.hook || '', kind: i.kind, stage: i.stage, media: (i.media || []).slice(0, 1), ready: hasFile(i) });

// POST /api/plan/catchup { moves: [{ id, from, to, film }] }: only what the owner left ticked. Every post must still be where
// the sheet showed it, or nothing moves. undo: true puts the same posts back (days that already passed included).
export function applyCatchUp(b = {}) {
  const moves = Array.isArray(b.moves) ? b.moves : [];
  if (!moves.length) return { error: 'Nothing picked' };
  const seen = new Set();
  for (const m of moves) {
    const i = getItem(m?.id);
    if (!i || seen.has(i.id)) return { error: 'One of these posts isn’t there any more. Open the plan again.' };
    seen.add(i.id);
    if (!PLANNED.includes(i.stage) || Date.parse(i.scheduled_at) !== Date.parse(m.from)) return { error: `“${i.title}” changed since this opened. Open it again.` };
    if (!Number.isFinite(Date.parse(m.to || ''))) return { error: 'That day isn’t valid' };
    if (!b.undo && Date.parse(m.to) < Date.now()) return { error: `${when(m.to)} has passed. Open it again.` };
  }
  const added = [];
  for (const m of moves) {
    updateItem(m.id, { scheduled_at: new Date(m.to).toISOString() });
    const f = m.film && getDay(m.film); // the next film day now covers it (Undo takes it off again)
    if (f?.kind === 'film') {
      const has = f.covers.includes(m.id);
      if (!b.undo && !has) { updateDay(f.id, { covers: [...f.covers, m.id] }); added.push(m.id); }
      if (b.undo && has && m.added) updateDay(f.id, { covers: f.covers.filter((x) => x !== m.id) });
    }
  }
  log('owner', 'scheduled', b.undo ? `Put ${moves.length} posts back on their old days` : `Fixed the week: moved ${moves.length} post${moves.length === 1 ? '' : 's'}`);
  changed('plan');
  return { ok: true, moved: moves.length, added };
}

// ---------- best times ----------
const fmt = (n) => Math.round(n).toLocaleString('en-US');
export function bestTimes(id) {
  const item = getItem(id);
  if (!item) return null;
  const settings = planSettings();
  const out = [], seen = new Set();
  const add = (x) => { const k = `${x.d} ${x.t}`; if (!seen.has(k)) { seen.add(k); out.push(x); } };
  // Yours: the weekday and hour your own posts did best at, once there are enough of them to mean something.
  const live = listItems().filter((i) => i.client === item.client && (i.published_at || i.scheduled_at) && (i.stage === 'published' || i.meta?.results?.views != null));
  const read = live.length ? results().posts : [];
  const viewsBy = new Map(live.map((i) => [i.id, viewsOf(i, read)]));
  const done = live.filter((i) => viewsBy.get(i.id) != null);
  if (done.length >= 6) {
    const groups = new Map();
    for (const i of done) {
      const d = new Date(i.published_at || i.scheduled_at), k = `${d.getDay()} ${pad(d.getHours())}:00`;
      const g = groups.get(k) || { d: d.getDay(), t: `${pad(d.getHours())}:00`, n: 0, sum: 0 };
      g.n++; g.sum += viewsBy.get(i.id); groups.set(k, g);
    }
    const avg = done.reduce((a, i) => a + viewsBy.get(i.id), 0) / done.length;
    [...groups.values()].sort((a, b) => b.sum / b.n - a.sum / a.n).slice(0, 3).forEach((g) => add({ d: g.d, t: g.t, src: 'yours',
      why: `Your ${g.n} post${g.n > 1 ? 's' : ''} on ${WEEKDAY[g.d]} around ${g.t} average ${fmt(g.sum / g.n)} views (all your posts: ${fmt(avg)})` }));
  }
  for (const s of settings.slots[item.client] || []) add({ d: s.d, t: s.t, src: 'queue', why: 'One of your set posting times' });
  const accounts = item.meta?.accounts?.length ? item.meta.accounts : spacePlatforms(item.client).slice(0, 2);
  for (const p of accounts) {
    for (const [d, t] of STUDY[p === 'linkedin_page' ? 'linkedin' : p] || []) add({ d, t, src: 'study', why: `Buffer 2026 study: a top time on ${PLATFORM[p]?.label || p}` });
  }
  return out;
}

// ---------- evergreen: posts worth running again ----------
// Due = the last time it (or a copy of it) went live + its days (60 unless set). Ready when due, not expired and no
// copy is already waiting to go out.
export function evergreen() {
  const all = listItems();
  const today = ymd(new Date());
  return all.filter((i) => i.meta?.evergreen?.on && !i.meta?.recycledFrom).map((i) => {
    const eg = i.meta.evergreen;
    const copies = all.filter((c) => c.meta?.recycledFrom === i.id && c.stage !== 'killed');
    const last = [i, ...copies].filter((x) => x.stage === 'published' && x.published_at).map((x) => dayOf(x.published_at)).sort().at(-1);
    const due = last ? addDays(last, +eg.days > 0 ? +eg.days : 60) : null;
    const expired = !!eg.expires && eg.expires < today;
    const waiting = copies.some((c) => c.stage !== 'published');
    return { item: i, due, copies: copies.length, ready: !!due && due <= today && !expired && !waiting, expired };
  }).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
}
// A copy of the post in its space's next open slot, waiting in Review for the owner's yes (same files and captions;
// none of the original's posting history). A copy of a copy points at the original.
const CARRY = ['format', 'ending', 'hashtags', 'accounts', 'campaign', 'firstComment', 'link', 'cover', 'coverFile', 'coverSec', 'coverSource', 'music'];
export function recycle(id) {
  const item = getItem(id);
  if (!item) return null;
  const root = (item.meta?.recycledFrom && getItem(item.meta.recycledFrom)) || item;
  const s = firstOpen(root.client);
  if (!s) return { error: 'No open slot in the next 90 days' };
  const meta = { recycledFrom: root.id };
  for (const k of CARRY) if (root.meta?.[k] !== undefined) meta[k] = root.meta[k];
  const copy = createItem({ title: root.title, kind: root.kind, stage: 'review', pillar: root.pillar, hook: root.hook, caption: root.caption,
    captions: root.captions, script: root.script, notes: root.notes, media: root.media, client: root.client, created_by: 'owner',
    scheduled_at: at(s.day, s.time), meta });
  log('owner', 'created', `Running “${root.title}” again on ${when(copy.scheduled_at)}`, copy.id);
  return copy;
}

// ---------- repurpose: follow-on posts from one post (REPURPOSE in rules.js) ----------
const KIND_OF = { 'Text post': 'post', Story: 'story', Carousel: 'carousel', 'Long video': 'reel', Photo: 'post' };
export function repurpose(id, b = {}) {
  const item = getItem(id);
  if (!item) return null;
  const list = repurposeFor(spacePlatforms(item.client)) /* the same list the editor shows (Studio.jsx) */;
  const picks = uniq((Array.isArray(b.picks) ? b.picks : []).map(Number)).filter((k) => Number.isInteger(k) && list[k]);
  if (!picks.length) return { error: list.length ? 'Pick at least one version to make' : 'This space has no repurpose plan' };
  const settings = planSettings();
  const today = ymd(new Date());
  const base = dayOf(item.scheduled_at || item.published_at) || today;
  const made = [];
  for (const k of picks) {
    const r = list[k];
    let day = addDays(base, r.offsetDays);
    if (day < today) day = today; // a teaser for the day before a post that's today goes out today
    const text = r.format === 'Text post';
    const cap = item.captions?.[r.platform] || item.caption || '';
    made.push(createItem({ title: `${item.title} · ${r.label}`, kind: KIND_OF[r.format] || item.kind, stage: 'idea', client: item.client,
      pillar: item.pillar, hook: item.hook, caption: cap, captions: cap ? { [r.platform]: cap } : {}, script: text ? '' : item.script,
      notes: `Repurposed from “${item.title}”: ${r.label}.`, media: text ? [] : item.media, created_by: 'owner',
      scheduled_at: at(day, item.scheduled_at ? hhmm(new Date(item.scheduled_at)) : slotTime(item.client, day, settings)),
      meta: { parent: item.id, format: r.format, accounts: [r.platform], ...(item.meta?.campaign ? { campaign: item.meta.campaign } : {}) } }));
  }
  log('owner', 'created', `Repurposed “${item.title}”: ${picks.map((k) => list[k].label).join(', ')}`, item.id);
  return made;
}

// ---------- the item's check list: brand rules (rules.js lint) and a low score ----------
// Same shape as preflight's checks; the owner's "It's fine" (meta.checksOk) counts as passed here too.
export function ruleChecks(item) {
  const okd = item.meta?.checksOk || {};
  const out = lint(item, item.client).map((l) => ({ id: l.id, ok: false, level: l.level, label: l.label, group: 'Brand rules' }));
  const s = item.meta?.score?.s;
  if (typeof s === 'number' && s <= 50) out.push({ id: 'score-low', ok: false, level: 'warn', label: 'Score 50 or below: replace or rework it', group: 'Brand rules' });
  return out.map((c) => (okd[c.id] ? { ...c, ok: true, overridden: true } : c));
}
