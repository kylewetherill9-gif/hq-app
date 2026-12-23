// Words typed on a post are never lost. Each save is written down on this device first and crossed off when HQ has it.
// With no connection they wait here, every screen keeps showing them, and they go in by themselves later. If the post
// was changed somewhere else in the meantime, that newer version stays and these are offered to copy.
import { useEffect, useState } from 'react';
import { reach, onBack, isOff } from './net.js';

// What counts as words, by the name it's kept under: a field of the post, "captions.<platform>",
// "variants.<platform>.<title, hashtags or script>" (the Scripts page's own version for one platform), or an extra (EXTRA).
const KEY = 'hq-words', FIELDS = ['title', 'hook', 'script', 'notes', 'caption', 'pillar'], OWN = ['title', 'hashtags', 'script'];
const EXTRA = ['hashtags', 'ending', 'firstComment', 'format'];
const TAB = Math.random().toString(36).slice(2); // two windows of HQ share one list
let posts = {}; // { [post id]: { title, tab, at, f: { [name]: { v, was } } } }
let lost = []; // [{ key, id, title, why, words: [{ k, v }] }]
let memory = false; // a private window can't write it down: kept until HQ closes
const subs = new Set();
const read = () => {
  if (memory) return;
  try { const s = JSON.parse(localStorage.getItem(KEY)) || {}; posts = s.posts || {}; lost = s.lost || []; } catch { posts = {}; lost = []; }
};
const write = () => {
  try { if (Object.keys(posts).length || lost.length) localStorage.setItem(KEY, JSON.stringify({ posts, lost })); else localStorage.removeItem(KEY); } catch { memory = true; }
  subs.forEach((f) => f());
};
read();
window.addEventListener('storage', (e) => { if (e.key === KEY) { read(); subs.forEach((f) => f()); } });
// Empty and never written are the same words, except for a platform's own version (empty hashtags there = none, not the shared ones).
const same = (a, b, k = '') => (k.startsWith('variants.') ? (a ?? null) === (b ?? null) : (a ?? '') === (b ?? ''));
const get = (i, k) => {
  const [a, b, c] = k.split('.');
  return a === 'captions' ? i?.captions?.[b] : a === 'variants' ? i?.meta?.variants?.[b]?.[c] : EXTRA.includes(k) ? i?.meta?.[k] : i?.[k];
};
const without = (o, k) => { const { [k]: _, ...rest } = o; return rest; };

// What HQ last told this device about each post, and what this device last saved: how a change made elsewhere is noticed.
const known = new Map();
const isList = (path) => /^\/api\/items(\?|$)/.test(path), isPost = (path) => /^\/api\/items\/[\w-]+$/.test(path), isSpace = (path) => /^\/api\/clients\/[\w-]+/.test(path);
export function learn(path, data) {
  const list = isList(path) ? data : isSpace(path) ? data?.items : isPost(path) && data?.id ? [data] : null;
  if (Array.isArray(list)) for (const i of list) known.set(i.id, i);
}

// The words in a save, or null when it has none. only = it is nothing but words, so it's done once they are written down.
export function wordsOf(path, method, body) {
  if (!body || typeof body !== 'object') return null;
  const [, id, tail] = path.match(/^\/api\/items\/([\w-]+)(\/caption|\/meta)?$/) || [];
  if (!id) return null;
  const f = {};
  let only = true;
  if (tail === '/caption' && method === 'POST' && typeof body.text === 'string') f[`captions.${body.platform}`] = body.text;
  if ((tail === '/meta' && method === 'POST') || (!tail && method === 'PATCH')) {
    for (const [k, v] of Object.entries(body.set || {})) {
      if (EXTRA.includes(k) && typeof v === 'string') f[k] = v;
      else if (k !== 'variants' || !v) only = false;
      else for (const [p, x] of Object.entries(v)) for (const [n, w] of Object.entries(x || { all: 0 })) if (OWN.includes(n) && (w === null || typeof w === 'string')) f[`variants.${p}.${n}`] = w; else only = false;
    }
  }
  if (!tail && method === 'PATCH') {
    for (const k of FIELDS) if (typeof body[k] === 'string') f[k] = body[k];
    // The whole set of captions comes along: only the ones that changed (or are waiting here) are words of this save.
    const now = body.captionsWas ? { captions: body.captionsWas } : known.get(id), here = posts[id]?.f || {};
    for (const [p, v] of Object.entries(body.captions || {})) if (typeof v === 'string' && (!now || !same(now.captions?.[p], v) || here[`captions.${p}`])) f[`captions.${p}`] = v;
    only = only && Object.keys(body).every((k) => FIELDS.includes(k) || k === 'captions' || k === 'captionsWas' || k === 'set');
  }
  return Object.keys(f).length ? { id, f, only } : null;
}
// The captions typed on this device. Approve sends them along with what the screen showed: words just typed here are
// words the owner has seen, even when the screen hasn't reloaded yet.
const typed = new Map(), typedExtra = new Map(); // captions by platform; hashtags and titles by field
export const withTyped = (path, seen) => { const id = path.match(/^\/api\/items\/([\w-]+)/)?.[1], mine = typed.get(id), more = typedExtra.get(id); return { ...seen, ...(mine ? { typed: mine } : {}), ...(more ? { typedExtra: more } : {}) }; };
const busy = new Map(); // post id -> saves on their way
// Written down at once. careful = older words of this post still wait here, so these go in with them, the checked way
// (sendWords), never straight over what HQ has.
export function hold(w) {
  read();
  const now = known.get(w.id), e = posts[w.id], f = { ...e?.f };
  w.careful = !!e && !busy.has(w.id);
  const caps = Object.entries(w.f).filter(([k]) => k.startsWith('captions.') || k === 'caption').map(([k, v]) => [k === 'caption' ? 'instagram' : k.slice(9), v]);
  if (caps.length) typed.set(w.id, { ...typed.get(w.id), ...Object.fromEntries(caps) });
  const more = Object.entries(w.f).filter(([k]) => k === 'hashtags' || k === 'title' || k.startsWith('variants.'));
  if (more.length) typedExtra.set(w.id, { ...typedExtra.get(w.id), ...Object.fromEntries(more) });
  for (const [k, v] of Object.entries(w.f)) f[k] = { v, was: f[k] ? f[k].was : now ? get(now, k) ?? null : undefined }; // undefined = not known
  posts = { ...posts, [w.id]: { title: now?.title || e?.title || '', tab: TAB, at: Date.now(), f } };
  if (!w.careful) busy.set(w.id, (busy.get(w.id) || 0) + 1);
  write();
}
// Crosses off what HQ has (or refused). Something newer typed meanwhile stays, and was typed over this.
function done(id, sent, saved) {
  read();
  if (!posts[id]) return;
  const f = { ...posts[id].f };
  for (const [k, v] of Object.entries(sent)) if (f[k]?.v === v) delete f[k]; else if (f[k] && saved) f[k] = { ...f[k], was: v };
  posts = Object.keys(f).length ? { ...posts, [id]: { ...posts[id], f } } : without(posts, id);
}
// how: 'in' = HQ has them · 'no' = HQ refused them (the screen says why) · 'off' = never arrived, they wait
export function settle(w, how, item) {
  const n = busy.get(w.id) - 1;
  if (n > 0) busy.set(w.id, n); else busy.delete(w.id);
  if (how === 'off') return;
  if (item?.id) known.set(item.id, item);
  done(w.id, w.f, how === 'in');
  write();
}

// A post as this device should show it: with the words still waiting here.
const over = (i) => {
  const e = posts[i?.id];
  if (!e) return i;
  const out = { ...i };
  for (const [k, { v }] of Object.entries(e.f)) {
    const [a, b, c] = k.split('.');
    if (a === 'captions') { out.captions = { ...(out.captions || {}), [b]: v }; if (b === 'instagram') out.caption = v; } else if (a === 'variants') {
      const all = out.meta?.variants || {}, one = v === null ? without(all[b] || {}, c) : { ...(all[b] || {}), [c]: v };
      out.meta = { ...(out.meta || {}), variants: { ...all, [b]: one } };
    } else if (EXTRA.includes(k)) out.meta = { ...(out.meta || {}), [k]: v }; else out[k] = v;
  }
  return out;
};
export function withWords(path, data) {
  if (!Object.keys(posts).length) return data;
  if (isList(path) && Array.isArray(data)) return data.map(over);
  if (isSpace(path) && Array.isArray(data?.items)) return { ...data, items: data.items.map(over) };
  return isPost(path) && data?.id ? over(data) : data;
}

// ---------- sending what waited ----------
const H = { 'x-hq-ui': 'owner', 'Content-Type': 'application/json' };
let going = null, told = () => {};
export const onSent = (f) => { told = f; }; // the screens look again
export const sending = () => going || Promise.resolve();
// Another window's words are its own to send while it's open. Each window holds a lock with its name for as long as it lives.
const LOCK = 'hq-words ';
try { navigator.locks.request(LOCK + TAB, () => new Promise(() => {})).catch(() => {}); } catch { /* no locks here: half a minute is waited instead */ }
const windows = async () => { try { return new Set((await navigator.locks.query()).held.map((l) => l.name)); } catch { return null; } };
const ready = (id, now, open) => posts[id] && !busy.has(id)
  && (id === now || posts[id].tab === TAB || (open ? !open.has(LOCK + posts[id].tab) : Date.now() - posts[id].at > 30e3));
// id = this post's words, now. Answers 'in', 'waiting' (HQ can't be reached) or 'clash' (changed elsewhere: kept in `lost`).
export async function sendWords(id) {
  const before = lost.filter((l) => l.id === id).length;
  const open = await windows();
  while (going) await going;
  read();
  if (Object.keys(posts).some((x) => ready(x, id, open))) going = send(id, open).catch(() => {}).finally(() => { going = null; told(); });
  await going;
  return posts[id] ? 'waiting' : lost.filter((l) => l.id === id).length > before ? 'clash' : 'in';
}
// true = HQ took it, false = HQ said no
async function put(path, method, body) {
  const r = await reach(path, { method, headers: H, body: JSON.stringify(body) }, 30e3), d = await r.json().catch(() => ({}));
  if (r.status >= 500) throw new Error('later');
  if (d.id) known.set(d.id, d);
  return r.ok && !(d.error && !(d.id && d.stage));
}
async function send(first, open) {
  for (const id of Object.keys(posts)) {
    read();
    if (!ready(id, first, open)) continue;
    const e = posts[id], url = `/api/items/${id}`, r = await reach(url, { headers: H }, 20e3), now = r.ok ? await r.json() : null;
    if (!now && r.status !== 404) continue; // HQ stumbled: next time
    const sent = {}, left = [], fields = [], captions = [], own = [];
    for (const [k, { v, was }] of Object.entries(e.f)) {
      sent[k] = v;
      if (now && same(get(now, k), v, k)) continue; // it had arrived after all
      if (was !== undefined && same(v, was, k)) continue; // typed and taken back: nothing to save
      if (!now || (was !== undefined && !same(get(now, k), was, k))) left.push({ k, v });
      else (k.startsWith('captions.') ? captions : EXTRA.includes(k) || k.startsWith('variants.') ? own : fields).push([k, v]);
    }
    let why = now ? 'was changed somewhere else while this device was away' : 'was deleted';
    const no = (list) => { why = 'can’t be changed any more'; for (const [k, v] of list) if (v) left.push({ k, v }); }; // it went to Cook, or out, meanwhile
    if (fields.length && !(await put(url, 'PATCH', Object.fromEntries(fields)))) no(fields);
    // One caption at a time: that route keeps an approval honest when Claude rewrote another platform's caption meanwhile.
    for (const [k, v] of captions) if (!(await put(`${url}/caption`, 'POST', { platform: k.slice(9), text: v }))) no([[k, v]]);
    for (const [k, v] of own) {
      const [, p, n] = k.split('.');
      if (!(await put(`${url}/meta`, 'POST', { set: EXTRA.includes(k) ? { [k]: v } : { variants: { [p]: { [n]: v } } } }))) no([[k, v]]);
    }
    done(id, sent, true);
    if (left.length) lost = [...lost, { key: `${id}${Date.now()}`, id, title: now?.title || e.title || 'A post', why, words: left }];
    write();
  }
}
export const dropLost = (x) => { read(); lost = lost.filter((l) => l.key !== x.key); write(); };
export function useWords() {
  const now = () => ({ waiting: Object.keys(posts).length, lost });
  const [s, setS] = useState(now);
  useEffect(() => { const f = () => setS(now()); subs.add(f); f(); return () => { subs.delete(f); }; }, []);
  return s;
}
onBack(() => sendWords());
for (const ms of [0, 1500, 4000]) setTimeout(() => sendWords(), ms); // left behind by a closed app (its lock can take a moment to go)
setInterval(() => { if (!isOff()) sendWords(); }, 15e3); // or by a save that never arrived
