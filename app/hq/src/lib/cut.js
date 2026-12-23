// A reel's way from script to first cut, for the screens and the server: which ones need filming, and where its first cut stands (server/firstcut.js), read from the post itself. null when there is nothing to say.
import { cookLocked } from './platforms.js';

// A post you film: a reel, unless its script says it needs no filming.
export const isFilmable = (i) => i.kind === 'reel' && !/^\s*no filming/i.test(i.script || '');
// A reel with a script and nothing filmed yet.
export const needsFilming = (i) => isFilmable(i) && ['script', 'produce'].includes(i.stage) && !i.meta?.filmed && !i.media?.length && !!String(i.script || '').trim();

// Same as server/videoask.js clipsKey: the clips Claude was looking at.
export const clipsKey = (item) => (item?.media || []).filter((m) => m.type === 'video').map((m) => `${m.path}@${m.mtime || ''}`).join('|');
// The finished new version waiting for Apply, if there is one and it was made from the clips the post has now.
export const newVersion = (item) => { const e = item?.meta?.assist?.video?.result?.edit; return e?.file && e.clips === clipsKey(item) ? e : null; };

const EARLY = ['idea', 'script', 'produce'];
// 'waiting' for clips or its turn · 'running' · 'ready' to watch · 'error' · 'can' be made
export function cutState(item) {
  if (item?.kind !== 'reel' || !EARLY.includes(item.stage) || !String(item.script || '').trim() || cookLocked(item)) return null;
  const a = item.meta?.assist?.video, clips = (item.media || []).some((m) => m.type === 'video');
  if (item.meta?.firstCut) return 'waiting';
  if (a?.status === 'running') return a.first ? 'running' : null;
  if (newVersion(item)) return 'ready';
  if (!clips) return null;
  if (a?.status === 'error' && a.first) return 'error';
  return item.meta?.videoEdit ? null : 'can'; // an edit on the post already: from here on it's Edit with Claude
}
// A video or photo on the post that can't be opened, like a take cut off half way.
export const wontOpen = (m) => !!m?.error && !(m.w > 0) && !m.cloud;
// Why Trim waits, or null: a version from Claude, on its way or waiting for Apply, is made from the clips as they are now.
export const trimHeld = (item) => ((item?.media || []).some((m) => m.type === 'video' && wontOpen(m)) ? 'This video won’t open. Film it again, or add the file again' : item?.meta?.assist?.video?.status === 'running' ? 'Claude is making a new version. Stop it, or wait for it' : newVersion(item) ? 'Apply or discard Claude’s new version first' : null);
