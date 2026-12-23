import { useCallback, useEffect, useRef, useState } from 'react';
import { translatedThumb } from './meta.js';
import { reach, here, look, onBack, isOff, NoConnection, saveCopy, copyOf, thisBuild, takeNew } from './net.js';
import { wordsOf, hold, settle, sending, sendWords, onSent, learn, withWords, withTyped } from './words.js';

// For a screen that sends its saves one after another: the words are written down now, the save goes when it's its turn.
export function inTurn(path, opts) {
  const words = wordsOf(path, opts.method, opts.body);
  if (words) hold(words);
  return () => api(path, { ...opts, words });
}
export async function api(path, { method = 'GET', body, headers = {}, words: held } = {}) {
  const isFile = body instanceof Blob;
  let words = held || (isFile ? null : wordsOf(path, method, body)); // typed words are kept on this device until HQ has them (words.js)
  if (words && !held) hold(words);
  if (words?.careful) { // older words of this post still wait here: these go in with them, checked against what HQ has now
    const how = isOff() ? 'waiting' : await sendWords(words.id);
    refreshAll();
    if (words.only) return { ok: true, waiting: true };
    if (how === 'waiting') throw new NoConnection(KEPT);
    if (how === 'clash') throw new Error('This post was changed somewhere else meanwhile. Look at it again first.');
    words = null;
  } else if (words) await sending();
  if (body?.seen) body = { ...body, seen: withTyped(path, body.seen) }; // Approve and Schedule: what the owner has seen (rules.js changedSince)
  let res;
  try {
    res = await reach(path, {
      method,
      headers: { 'x-hq-ui': 'owner', ...(isFile ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
    }, words?.only ? 10000 : 0); // words are safe here: a line that hangs isn't waited out
  } catch (e) {
    if (!words) throw e;
    settle(words, 'off');
    refreshAll(); // every screen shows the waiting words
    if (words.only) return { ok: true, waiting: true };
    throw new NoConnection(KEPT);
  }
  const data = await res.json().catch(() => ({}));
  // A post keeps why it failed in its own `error` field: still a post, so the screen can show the reason.
  const no = !res.ok || (data?.error && !(data.id && data.stage));
  if (words) settle(words, no ? 'no' : 'in', data);
  if (data?.changed) refreshAll(); // show the post as it is now
  if (no) throw new Error(data?.error || res.statusText);
  return data;
}

const KEPT = 'HQ can’t reach your computer right now. Your words are kept here and go in when you’re connected.';

// Live updates: the server pushes a "change" event whenever anything happens (Claude logs work, a sync lands...).
const subs = new Set();
let timer = null;
let es = null;
let retry = null; // a pending reconnect
// A new build waits until filming is over; one that can't be fetched yet is tried again on the next beat.
let renewing = false;
export function freshen() {
  if (!window.__hqStale || window.__hqFilming || renewing) return;
  renewing = true;
  takeNew().catch(() => {}).finally(() => { renewing = false; });
}
// Catch up: reload every live view now (after a dropped connection, when the window comes back, and as a safety net).
const refreshAll = () => { clearTimeout(timer); timer = setTimeout(() => subs.forEach((f) => f()), 60); };
onSent(refreshAll);
onBack(() => {
  if (es && es.readyState !== 1) { es.close(); clearTimeout(retry); retry = null; connect(); } // a stream still waiting on the old connection
  refreshAll();
});
function connect() {
  es = new EventSource('/api/events');
  es.onmessage = (e) => {
    here();
    // "ui:#/review" = Claude asked the window to open a screen (hq review).
    try {
      const d = JSON.parse(e.data);
      if (typeof d.what === 'string' && d.what.startsWith('ui:#/')) { location.hash = d.what.slice(3); return; }
      // A new HQ build went live (rebuild + restart): reload so the window never runs old code.
      // Every (re)connect says hello: a new build reloads the page; the same build means we may have missed changes, so catch up.
      if (d.what === 'hello') {
        // A window opened from this device's own copy (no connection a moment ago) can be a build behind from the start.
        const newer = thisBuild && d.files ? d.files !== thisBuild : window.__hqBuild && window.__hqBuild !== d.build;
        if (newer) { window.__hqStale = true; freshen(); } else refreshAll();
        window.__hqBuild = d.build;
        return;
      }
    } catch {}
    clearTimeout(timer);
    timer = setTimeout(() => subs.forEach((f) => f()), 180);
  };
  es.onerror = () => { es.close(); if (!isOff()) refreshAll(); if (!retry) retry = setTimeout(() => { retry = null; connect(); }, 3000); };
}
connect();
// macOS pauses background windows and can drop the event stream: catch up when the window is back,
// reconnect a dead stream, and refresh every 15 s while it's on screen.
const wake = () => { if (document.visibilityState !== 'visible') return; if (!retry && (!es || es.readyState === 2)) connect(); refreshAll(); };
document.addEventListener('visibilitychange', wake);
window.addEventListener('focus', wake);
window.addEventListener('pageshow', wake);
// A page left behind lets go of its live line: the browser keeps the page for "back" and only allows 6 lines to HQ.
window.addEventListener('pagehide', () => { clearTimeout(retry); retry = null; es?.close(); });
setInterval(() => { if (document.visibilityState === 'visible') { if (!retry && (!es || es.readyState === 2)) connect(); refreshAll(); freshen(); } }, 15000);

// The last answer to each live view. Asked again with its tag, HQ says "same" when nothing changed: nothing is sent, and
// the screen keeps the very same data (so nothing is worked out again either).
const last = new Map(); // path -> { tag, data }
const asked = new Set(), LATE = {};
async function live(path) {
  const had = last.get(path), old = had ? had.data : await copyOf(path);
  // The Mac is known to be out of reach: show what's here at once, and look for it in the background.
  if (isOff()) {
    look();
    if (old === undefined) throw new NoConnection('This page needs a connection to your computer.');
    learn(path, old);
    return withWords(path, old);
  }
  const now = ask(path, had, old), first = !asked.has(path);
  asked.add(path);
  if (!first || old === undefined) return now;
  // The first look since HQ was opened, and the Mac takes its time: the kept copy now, its answer when it's here.
  const got = await Promise.race([now, new Promise((r) => { setTimeout(r, 700, LATE); })]);
  if (got !== LATE) return got;
  now.catch(() => {}).then(refreshAll);
  learn(path, old);
  return withWords(path, old);
}
async function ask(path, had, old) {
  let res;
  // Something to show already: a connection that hangs isn't waited out. (Nothing yet: it takes as long as it takes.)
  try { res = await reach(path, { headers: { 'x-hq-ui': 'owner', ...(had ? { 'x-hq-have': had.tag } : {}) } }, old === undefined ? 0 : had ? 10000 : 4000); } catch (e) {
    if (old === undefined) throw e;
    learn(path, old);
    return withWords(path, old);
  }
  if (had && res.ok && res.headers.get('x-hq-same')) return withWords(path, had.data);
  // A download cut off half way is an error, never an empty answer: it would be kept as the real one.
  const data = res.ok ? await res.json() : await res.json().catch(() => ({}));
  if (!res.ok || (data?.error && !(data.id && data.stage))) throw new Error(data?.error || res.statusText);
  const tag = res.headers.get('x-hq-tag');
  last.delete(path);
  if (tag) { last.set(path, { tag, data }); if (last.size > 40) last.delete(last.keys().next().value); }
  learn(path, data);
  saveCopy(path, data);
  return withWords(path, data);
}
export function useLive(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const pathRef = useRef(path);
  pathRef.current = path;
  useEffect(() => {
    const f = () => setTick((t) => t + 1);
    subs.add(f);
    return () => subs.delete(f);
  }, []);
  const load = useCallback(() => {
    if (!path) return Promise.resolve();
    // A late answer for a path this screen has left (data or error) is dropped.
    return live(path).then((d) => { if (pathRef.current === path) { setData(d); setError(null); } }).catch((e) => { if (pathRef.current === path) setError(e); });
  }, [path]);
  useEffect(() => { load(); }, [load, tick]);
  return { data, error, reload: load, setData };
}

// A number that changes every minute, for screens that show "3m ago" or today's list: an answer that didn't change no
// longer redraws them.
export function useMinute() {
  const now = () => Math.floor(Date.now() / 60e3);
  const [m, setM] = useState(now);
  useEffect(() => {
    const f = () => setM(now());
    const t = setInterval(f, 20e3);
    document.addEventListener('visibilitychange', f);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', f); };
  }, []);
  return m;
}

// ---- formatting ----
export function ago(iso) {
  if (!iso) return '';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 0) return until(iso);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
}
export const since = (iso) => { const a = ago(iso); return a === 'now' ? 'just now' : /^\d+[mhd]$/.test(a) ? `${a} ago` : `on ${a}`; };
export function until(iso) {
  const s = (Date.parse(iso) - Date.now()) / 1000;
  if (s <= 0) return 'now';
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}
export const fmt = (n) => {
  if (n === null || n === undefined || Number.isNaN(n)) return '–';
  if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'K';
  return Math.round(n).toLocaleString('en-CA');
};
export const pct = (n) => (n === null || n === undefined ? '–' : `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`);
export const delta = (v, prev) => (prev ? (v - prev) / prev : null);
export const dayLabel = (iso, opts = { weekday: 'short' }) => new Date(iso).toLocaleDateString('en-CA', opts);
export const timeLabel = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
// Every caption as this screen has it. Goes along with a save of captions, so HQ knows which ones were touched here.
export const seenCaps = (i) => ({ ...(i?.captions || {}), ...(i?.captions?.instagram === undefined && i?.caption ? { instagram: i.caption } : {}) });
export const thumbSrc = (t) => (!t ? null : /^(https?:|\/)/.test(t) ? t : `/thumbs/${t}`);
export const dur = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '');

// Hue from a username, for avatar circles.
export const hue = (s = '') => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);

// Posts imported from Drive without a title ("Reel · Nov 19") read better as their caption's first line.
const PLAIN = /^(Reel|Carousel|Post|Story) · /;
const firstLine = (i) => (i.captions?.instagram || i.caption || '').split('\n').map((l) => l.trim()).find((l) => l.replace(/[^\p{L}\p{N}]/gu, '').length > 8) || '';
export function niceTitle(i) {
  if (!i) return '';
  const t = (i.title || '').trim();
  // A copied post whose first line is only emoji: say whose it is instead of "🤣🤣🤣" three times over.
  if (i.meta?.copiedFrom?.username && !/[\p{L}\p{N}]/u.test(t)) return `Copy of @${i.meta.copiedFrom.username}`;
  if (t && !PLAIN.test(t)) return i.title;
  const l = firstLine(i).replace(/\s+[\p{Extended_Pictographic}\uFE0F]+$/u, '');
  return l ? (l.length > 64 ? l.slice(0, 62).replace(/\s\S*$/, '') + '…' : l) : t || 'Untitled';
}
export const titleFromCaption = (i) => PLAIN.test(i?.title || '') && !!firstLine(i);

// A post's picture: its first file, or for a planned post (no files yet) the still picked for it.
// The cover the owner picked (Suggested, a frame or an upload) wins; else the video's own first thumbnail.
// A picture only for posts that exist: a planned post's placeholder cover (from the month plan) stays hidden until the post has files.
export const coverOf = (i) => (i?.meta?.coverSource && i?.meta?.cover) || translatedThumb(i) || i?.media?.[0]?.thumb || (i?.media?.length ? i?.meta?.cover : null) || null;
// "Planned" = a dated idea that isn't made yet.
export const isPlanned = (i) => i?.stage === 'idea' && !!i?.scheduled_at;

// Media address with a version stamp (file time + size), so a replaced video or slide never plays from the cache.
// The file name is in it too: a slide put back moves the others along, and without it an image the browser already
// holds at that position (the end slide) showed in its place, duplicating it.
export function mediaUrl(id, i = 0, m) {
  const v = m ? `${Math.round(m.mtime || 0)}-${m.size || 0}-${encodeURIComponent(m.name || (m.path || '').split('/').pop() || '')}` : '';
  return `/media/${id}/${i}${v ? `?v=${v}` : ''}`;
}

// A nightly bench piece (server/bench.js): finished, no day. The owner judges these on the client page's Bench, so they stay
// out of the Review queue and Home's "needs you" until one is swapped onto a day.
export const onBench = (i) => !i.scheduled_at && !!i.meta?.bench;

// The Undo button on "Approved" and "Moved to …" messages: puts the post back where it was.
export const undoStage = (id, stage, toast, after) => ({ label: 'Undo', run: async () => {
  try { await api(`/api/items/${id}`, { method: 'PATCH', body: { stage } }); after?.(); } catch (e) { toast(e.message, 'err'); }
} });

// A small window (the phone), kept right when it's turned or resized.
export function useNarrow(q = '(max-width: 700px)') {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [q]);
  return m;
}
