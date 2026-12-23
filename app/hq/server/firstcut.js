// First cut: the clips filmed for a script become a finished reel on their own. Film mode asks for it when the owner
// taps Done, or the owner presses "Make the first cut" on a post with clips. It is Edit with Claude (assist.js, kind
// "video") with a set request, so the reel waits as a new version: nothing on the post changes until the owner applies it.
// meta.firstCut = { at, wait: [clip ids still leaving the phone] } while it waits its turn. One at a time: each one
// listens to every take and renders a video, which is all this Mac should do at once.
import { bus, getItem, listItems, updateItem } from './db.js';
import { startAssist } from './assist.js';
import { cookLocked } from '../src/lib/platforms.js';

const EARLY = ['idea', 'script', 'produce'];
const TOO_LONG = 24 * 3600e3; // a clip that never arrives (phone lost, HQ never opened again)
const working = (i) => i.meta?.assist?.video?.status === 'running';
let open = listItems().some((i) => i.meta?.firstCut), soon = null;

export function askFirstCut(id, { wait = [] } = {}) {
  const item = getItem(id);
  if (!item) return null;
  if (!String(item.script || '').trim()) return { error: 'Write the script first. The first cut follows it.' };
  if (!EARLY.includes(item.stage) || cookLocked(item)) return { error: 'This reel is past the editing step. Use Edit with Claude to change it.' };
  if (!wait.length && !item.media.some((m) => m.type === 'video')) return { error: 'Add the clips you filmed first' };
  if (working(item)) return { error: 'Claude is already working on this video' };
  updateItem(id, { meta: { ...item.meta, firstCut: { at: new Date().toISOString(), wait: (Array.isArray(wait) ? wait : []).map(String).slice(0, 60) } } });
  open = true;
  later();
  return { ok: true };
}
export function dropFirstCut(id) {
  const item = getItem(id);
  if (!item) return null;
  const { firstCut, ...meta } = item.meta || {};
  return firstCut ? updateItem(id, { meta }) : item;
}

export function next() {
  const all = listItems(), queue = all.filter((i) => i.meta?.firstCut).sort((a, b) => a.meta.firstCut.at.localeCompare(b.meta.firstCut.at));
  open = queue.length > 0;
  // A clip that arrived is off the list for good: throwing it away later must not look like it's still on its way.
  for (const i of queue) {
    const have = new Set(i.media.map((m) => m.clip)), wait = i.meta.firstCut.wait.filter((c) => !have.has(c));
    if (wait.length < i.meta.firstCut.wait.length) { i.meta = { ...i.meta, firstCut: { ...i.meta.firstCut, wait } }; updateItem(i.id, { meta: { ...getItem(i.id).meta, firstCut: i.meta.firstCut } }); }
  }
  if (!open || all.some(working)) return null;
  for (const i of queue) {
    const { at, wait } = i.meta.firstCut;
    if (wait.length && Date.now() - Date.parse(at) < TOO_LONG) continue;
    dropFirstCut(i.id);
    if (!EARLY.includes(i.stage) || !i.media.some((m) => m.type === 'video')) continue;
    const r = startAssist(i.id, { kind: 'video', first: true, ask: 'Make the first cut from my script' });
    if (r?.ok) return i.id;
    // It couldn't start (Claude isn't on this Mac right now): the card says so, with Try again.
    const now = getItem(i.id);
    updateItem(i.id, { meta: { ...now.meta, assist: { ...now.meta?.assist, video: { ...now.meta?.assist?.video, status: 'error', first: true, at: new Date().toISOString(), error: r?.error || 'The first cut couldn’t start' } } } });
  }
  return null;
}
// A clip arrived, or the one before it finished: look again a moment later (one look for a burst of changes).
function later() {
  if (!open || soon) return;
  soon = setTimeout(() => { soon = null; try { next(); } catch (e) { console.error('first cut', e.message); } }, 1500);
}
export function startFirstCuts() {
  bus.on('change', later);
  setInterval(later, 60e3).unref();
}
