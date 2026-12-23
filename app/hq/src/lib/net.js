// HQ without a connection: whether the Mac can be reached, the last answers kept on this device so the phone can still
// open the plan and the scripts, and HQ's own files (public/sw.js opens them when the Mac can't be reached).
import { useEffect, useState } from 'react';

const SHELL = 'hq-shell', COPIES = 'hq-copies', SEEN = 'hq-seen'; // public/sw.js reads SHELL
const local = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
// On the Mac itself HQ is always one step away, so nothing is kept there. (hq-keep = 1 turns it on for a test.)
export const keeps = () => 'caches' in window && (local('hq-keep') === '1' || !['localhost', '127.0.0.1'].includes(location.hostname));

// ---------- can the Mac be reached? ----------
let state = { off: false, since: 0, at: +local(SEEN) || 0 }; // at = when HQ last answered
let noted = 0;
const subs = new Set(), backs = new Set();
export const isOff = () => state.off;
function reached(ok) {
  if (ok) {
    state.at = Date.now();
    if (state.at - noted > 30e3) { noted = state.at; try { localStorage.setItem(SEEN, String(noted)); } catch { /* private window */ } }
  }
  if (ok !== state.off) return; // nothing new
  state = { ...state, off: !ok, since: Date.now() };
  subs.forEach((f) => f(state));
  if (!ok) look();
  if (ok) backs.forEach((f) => { Promise.resolve().then(f).catch(() => {}); });
}
export const here = () => reached(true); // HQ's own live line spoke up
export const onBack = (f) => { backs.add(f); return () => backs.delete(f); };
export function useNet() {
  const [s, setS] = useState(state);
  useEffect(() => { subs.add(setS); setS(state); return () => { subs.delete(setS); }; }, []);
  return s;
}

export class NoConnection extends Error {
  constructor(msg) { super(msg || 'HQ can’t reach your computer right now. Try again when you’re connected.'); this.off = true; }
}
// fetch that knows the difference between "HQ said no" and "HQ never heard it". ms = give up after this long.
export async function reach(path, opts = {}, ms = 0) {
  let res;
  try { res = await fetch(path, ms && AbortSignal.timeout ? { ...opts, signal: AbortSignal.timeout(ms) } : opts); } catch { reached(false); throw new NoConnection(); }
  if ([502, 503, 504].includes(res.status)) { reached(false); throw new NoConnection(); } // the tailnet answering for an HQ that's down
  reached(true);
  return res;
}

// One small question every few seconds while the Mac is out of reach; an answer brings every screen back (onBack).
let looking = null;
export function look() {
  if (looking || !state.off) return;
  looking = setTimeout(() => {
    if (document.visibilityState !== 'visible') { looking = null; return; } // asked again when HQ is back on screen
    reach('/api/config', {}, 4000).catch(() => {}).finally(() => { looking = null; look(); });
  }, 2500);
}

// ---------- the last answers ----------
// Only the plan and the posts. Messages, comments and leads never stay on the phone.
const KEEP = /^\/api\/(config|items|clients|dashboard|pulse|ig\/media|plan\/settings|plan\?.*|(items|clients)\/[\w-]+)$/;
const kept = (path) => keeps() && KEEP.test(path);
export async function saveCopy(path, data) {
  if (!kept(path)) return;
  try { await (await caches.open(COPIES)).put(path, new Response(JSON.stringify(data), { headers: { 'x-at': String(Date.now()) } })); } catch { /* storage full: HQ works, just not without a connection */ }
}
export async function copyOf(path) {
  if (!kept(path)) return undefined;
  try {
    const c = await caches.open(COPIES), r = await c.match(path);
    if (r) return await r.json();
    // A post never opened on this phone: the list has its words, its files and its plan.
    const id = path.match(/^\/api\/items\/([\w-]+)$/)?.[1], all = id && (await c.match('/api/items'));
    return all ? (await all.json()).find((i) => i.id === id) : undefined;
  } catch { return undefined; }
}

// ---------- HQ's own files ----------
const HQ_FILES = 'script[src^="/assets/"],link[rel="stylesheet"][href^="/assets/"]';
// The build this window runs, read before any other screen's files load.
export const thisBuild = [...document.querySelectorAll(HQ_FILES)].map((e) => e.getAttribute('src') || e.getAttribute('href')).sort().join();
// Puts the newest build on this device, and clears the one before it.
export async function keepShell() {
  const { files } = await (await reach('/api/shell')).json();
  const c = await caches.open(SHELL), have = (await c.keys()).map((r) => new URL(r.url).pathname);
  await Promise.all(files.filter((f) => !have.includes(f)).map(async (f) => { const r = await fetch(f); if (!r.ok) throw new Error(f); await c.put(f, r); }));
  const page = await fetch('/', { cache: 'no-store' });
  if (!page.ok) throw new Error('page');
  await c.put('/', page); // last: a page is only kept once every file it needs is here
  await Promise.all(have.filter((f) => f.startsWith('/assets/') && !files.includes(f)).map((f) => c.delete(f)));
}
// A new build is live. Where HQ can open from this device's copy, that copy is made new first, so the reload can't
// bring the old one back.
export async function takeNew() {
  if (keeps() && navigator.serviceWorker?.controller) await keepShell();
  location.reload();
}
export function startNet() {
  if (!keeps() || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  setTimeout(() => { keepShell().catch(() => {}); clearOld().catch(() => {}); }, 4000); // after the first screen is up
}
// Copies of single posts, spaces and weeks not opened in a while.
async function clearOld() {
  const c = await caches.open(COPIES);
  for (const r of await c.keys()) {
    if (!/\/api\/(items\/|clients\/|plan\?)/.test(r.url)) continue;
    const x = await c.match(r);
    if (Date.now() - (+x?.headers.get('x-at') || 0) > 14 * 864e5) await c.delete(r);
  }
}
