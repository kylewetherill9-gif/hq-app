// Browser only (the server reads cut.js instead). Film mode's helpers: reading a script into shots, and getting clips from this phone to HQ without losing one.
import { useEffect, useState } from 'react';
import { api } from './api.js';
import { onBack } from './net.js';

// ---------- the script as shots ----------
// Scripts are written by hand and by Claude, so this reads what's there and never insists on a format:
// "WHERE: …", "FIXED HEADLINE: …", then lines like `2. 3-8s. (you) Say: "…" On screen: …` or `0-3s. … SAY: "…" TEXT: …`.
const LABEL = /^(where|takes?|props?|prep|how|bring|filmed on|film|fixed headline|headline|shots|end(?: on screen)?|draft outline|archive only|no filming)\b\s*([^:]*?)(?::|$|\.\s)/i;
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
export function readScript(script = '') {
  const out = { where: '', bring: [], headline: '', secs: 0, beats: [], end: '', draft: false, archive: /archive only/i.test(script), notes: [] };
  let on = null;
  for (const raw of String(script || '').replace(/\r/g, '').split('\n')) {
    const line = clean(raw);
    if (!line) { on = null; continue; }
    const beat = line.match(/^(?:(\d+)[.)]\s+)?(?:(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*s(?:ec(?:onds)?)?\b[.:]?\s*)?(.*)$/i);
    if (beat[1] || beat[3]) {
      on = { from: beat[2] ? +beat[2] : null, to: beat[3] ? +beat[3] : null, raw: beat[4] };
      out.beats.push(on);
      continue;
    }
    const lab = line.match(LABEL);
    if (!lab) { if (on) on.raw += ` ${line}`; else out.notes.push(line); continue; }
    on = null;
    const key = lab[1].toLowerCase();
    const secs = line.match(/(\d+)\s*(?:to|-|–)\s*(\d+)\s*s\b/i) || line.match(/(?:about|reel,)\s+(\d+)\s*s\b/i);
    if (secs) out.secs = +(secs[2] || secs[1]);
    const rest = clean(line.replace(/^[^:]*:\s*/, '').replace(/\s*(?:Reel,\s*)?(?:About\s+)?\d+(?:\s*(?:to|-|–)\s*\d+)?\s*s\.?\s*$/i, ''));
    if (key === 'where' || key === 'filmed on' || key === 'film') out.where = [out.where, rest].filter(Boolean).join(' ');
    else if (key.includes('headline')) out.headline = rest;
    else if (key.startsWith('end')) out.end = rest.replace(/^["“]|["”]$/g, '');
    else if (key === 'draft outline') out.draft = true;
    else if (key !== 'shots' && key !== 'archive only' && key !== 'no filming') out.bring.push(rest || line);
  }
  out.beats = out.beats.map(({ from, to, raw }) => {
    let s = clean(raw), who = '';
    const w = s.match(/^\(([^)]{1,40})\)\s*/);
    if (w) { who = w[1]; s = s.slice(w[0].length); }
    let screen = '';
    const at = s.search(/\b(?:[Oo]n screen|TEXT)\s*:/);
    if (at >= 0) { screen = clean(s.slice(at).replace(/^[^:]*:\s*/, '')); s = clean(s.slice(0, at)); }
    let say = '', action = s;
    const sm = s.match(/\bsay\s*:\s*(.*)$/i);
    if (sm && !/^nothing\b/i.test(sm[1])) {
      const quoted = [...sm[1].matchAll(/["“]([^"”]+)["”]/g)].map((q) => q[1]);
      say = quoted.length ? quoted.join(' ') : sm[1];
      action = clean(`${s.slice(0, sm.index)} ${quoted.length ? sm[1].replace(/["“][^"”]+["”]/g, '') : ''}`);
    } else if (sm) action = clean(s.slice(0, sm.index));
    return { from, to, who, say: clean(say), screen, action: action.replace(/^[.,;\s]+/, '') };
  }).filter((b) => b.say || b.screen || b.action);
  if (!out.secs) out.secs = Math.max(0, ...out.beats.map((b) => b.to || 0));
  return out;
}

// Where a reel is filmed, in a couple of words, so everything shot in one spot sits together.
const PLACES = [
  [/truck|cab\b/i, 'Truck cab'], [/driveway/i, 'Driveway'], [/kitchen|porch table/i, 'Kitchen table'], [/garage/i, 'Garage'],
  [/whiteboard/i, 'Whiteboard'],
  [/desk|laptop|office/i, 'Desk'], [/doorway/i, 'Doorway'], [/morning|outside/i, 'Outside'],
];
export function placeOf(sc) {
  if (sc.archive) return 'Clips you already have';
  const text = sc.where || sc.beats[0]?.action || '';
  // the first spot named wins ("driveway or whiteboard" → Driveway)
  const hit = PLACES.map(([re, name]) => ({ name, i: text.search(re) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i)[0];
  return hit?.name || 'Anywhere';
}

export { isFilmable, needsFilming } from './cut.js';

// ---------- clips on their way to HQ ----------
// A clip is saved in this phone's own storage first, then sent. It leaves the phone's storage only once HQ has it, so a
// dropped connection, a closed app or a locked screen never costs a take.
const DB = 'hq-film', STORE = 'clips';
const idb = () => new Promise((ok, no) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const store = async (mode, fn) => {
  const d = await idb();
  try {
    return await new Promise((ok, no) => { const tx = d.transaction(STORE, mode), q = fn(tx.objectStore(STORE)); tx.oncomplete = () => ok(q?.result); tx.onerror = () => no(tx.error); tx.onabort = () => no(tx.error); });
  } finally { d.close(); }
};
// A take you haven't kept yet (state 'take') is saved there too, so a back swipe or a reload can't lose it, but it isn't sent.
let clips = []; // { id, item, title, name, blob, size, sent, state: 'take'|'waiting'|'sending'|'failed', error, kept }
const saving = new Map(); // a take still being written to storage: keeping or dropping it waits for that
let running = false, loaded = false, again = null;
const subs = new Set();
const tell = () => { clips = [...clips]; subs.forEach((f) => f(clips)); };
const set = (id, patch) => { clips = clips.map((c) => (c.id === id ? { ...c, ...patch } : c)); tell(); };

const push = (c) => new Promise((ok, no) => {
  const x = new XMLHttpRequest();
  x.open('POST', `/api/items/${c.item}/media`);
  x.setRequestHeader('x-hq-ui', 'owner');
  x.setRequestHeader('x-filename', encodeURIComponent(c.name));
  x.setRequestHeader('x-clip', c.id); // sent twice (HQ got it, the answer got lost): HQ adds it once
  x.upload.onprogress = (e) => e.lengthComputable && set(c.id, { sent: e.loaded / e.total });
  x.onload = () => {
    let d = {}; try { d = JSON.parse(x.responseText) || {}; } catch {}
    // refused: HQ got it and said no, so sending the same clip again by itself would only say no again
    if (x.status < 300 && d.id) ok(d); else no(Object.assign(new Error(d.error || `HQ answered ${x.status}`), { gone: x.status === 404, refused: x.status !== 404 && x.status !== 408 && x.status !== 429 && x.status < 500 && !!d.error }));
  };
  x.onerror = () => no(new Error('HQ can’t be reached right now.'));
  x.send(c.blob);
});
async function run() {
  if (running) return;
  running = true; clearTimeout(again);
  for (;;) {
    const c = clips.find((x) => x.state === 'waiting');
    if (!c) break;
    set(c.id, { state: 'sending', sent: 0, error: null });
    try {
      await push(c);
      clips = clips.filter((x) => x.id !== c.id); tell();
      if (c.kept) store('readwrite', (s) => s.delete(c.id)).catch(() => {});
    } catch (e) { set(c.id, { state: 'failed', error: e.gone ? 'That post was deleted.' : e.message, gone: e.gone, refused: e.refused }); }
  }
  running = false;
  if (clips.some((x) => x.state === 'failed' && !x.gone && !x.refused)) again = setTimeout(() => retryClips(), 20e3);
}
// all: Send now was tapped, so the clips HQ said no to go again too.
export function retryClips(all = false) {
  const due = (c) => c.state === 'failed' && (all || !(c.refused || c.gone));
  if (!clips.some(due)) return;
  clips = clips.map((c) => (due(c) ? { ...c, state: 'waiting' } : c)); tell(); run();
}
const newId = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
export function holdTake({ item, title, blob, name }) {
  const c = { id: newId(), item, title, name, blob, size: blob.size, sent: 0, state: 'take', kept: false };
  clips = [...clips, c]; tell();
  saving.set(c.id, store('readwrite', (s) => s.put({ id: c.id, item, title, name, blob, size: c.size, take: true })).then(() => set(c.id, { kept: true })).catch(() => {}).finally(() => saving.delete(c.id)));
  return c.id;
}
export async function keepTake(id) {
  set(id, { state: 'saving' });
  await saving.get(id);
  const c = clips.find((x) => x.id === id);
  if (!c) return;
  if (c.kept) await store('readwrite', (s) => s.put({ id, item: c.item, title: c.title, name: c.name, blob: c.blob, size: c.size })).catch(() => {});
  set(id, { state: 'waiting' }); run();
}
export async function sendClip({ item, title, blob, name }) {
  const c = { id: newId(), item, title, name, blob, size: blob.size, sent: 0, state: 'waiting', kept: false };
  clips = [...clips, { ...c, state: 'saving' }]; tell();
  navigator.storage?.persist?.().catch(() => {}); // asks the phone not to clear HQ's storage when it runs low
  try { await store('readwrite', (s) => s.put({ id: c.id, item, title, name, blob, size: c.size })); c.kept = true; } catch {} // storage full or blocked: it still sends from memory
  set(c.id, { state: 'waiting', kept: c.kept }); run();
}
export async function dropClip(id) {
  clips = clips.filter((x) => x.id !== id); tell();
  await saving.get(id);
  await store('readwrite', (s) => s.delete(id)).catch(() => {});
}
// Picks up clips a closed app left behind. Called once when HQ opens.
export async function resumeClips() {
  if (loaded) return;
  loaded = true;
  try {
    const left = (await store('readonly', (s) => s.getAll())) || [];
    const have = new Set(clips.map((c) => c.id));
    clips = [...left.filter((c) => !have.has(c.id)).map(({ take, ...c }) => ({ ...c, sent: 0, state: take ? 'take' : 'waiting', kept: true })), ...clips];
    if (left.length) { tell(); run(); }
  } catch {}
  sendMarks();
}
// ---------- Done on a reel ----------
// Marked as filmed, and the first cut asked for once the clips in `wait` have arrived. With no connection it's written
// down here and told to HQ later, like the clips themselves. { cutting } or { later: true }
const MARKS = 'hq-filmed';
const marks = () => { try { return JSON.parse(localStorage.getItem(MARKS)) || []; } catch { return []; } };
const setMarks = (l) => { try { if (l.length) localStorage.setItem(MARKS, JSON.stringify(l)); else localStorage.removeItem(MARKS); } catch { /* private window */ } };
export const markedHere = () => marks().map((m) => m.item);
async function tellHq({ item, wait }) {
  await api(`/api/items/${item}/meta`, { method: 'POST', body: { set: { filmed: new Date().toLocaleDateString('en-CA') } } });
  // Nothing to cut to without a script: HQ says no, and that's fine.
  return api(`/api/items/${item}/first-cut`, { method: 'POST', body: { wait } }).then((r) => !!r?.ok).catch((e) => { if (e.off) throw e; return false; });
}
export async function markFilmed(item, wait) {
  setMarks([...marks().filter((m) => m.item !== item), { item, wait }]);
  try { const cutting = await tellHq({ item, wait }); setMarks(marks().filter((m) => m.item !== item)); return { cutting }; } catch (e) {
    if (e.off) return { later: true };
    setMarks(marks().filter((m) => m.item !== item));
    throw e;
  }
}
let telling = false;
export async function sendMarks() {
  if (telling) return;
  telling = true;
  for (const m of marks()) {
    try { await tellHq(m); } catch (e) { if (e.off) break; } // a deleted post: nothing to mark
    setMarks(marks().filter((x) => x.item !== m.item));
  }
  telling = false;
}
export function useClips() {
  const [v, setV] = useState(clips);
  useEffect(() => { subs.add(setV); setV(clips); return () => { subs.delete(setV); }; }, []);
  return v;
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => retryClips());
  onBack(() => { retryClips(); return sendMarks(); });
  window.addEventListener('beforeunload', (e) => { if (clips.some((c) => !c.kept)) { e.preventDefault(); e.returnValue = ''; } });
}
