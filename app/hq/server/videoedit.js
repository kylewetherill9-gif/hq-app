// Video edits. Two ways in, one way out:
//   Trim and join: the owner picks parts of the post's clips in the editor (startVideoEdit).
//   Edit with Claude: Claude's changes are made into a finished clip first (previewEdit, in data/previews/<id>/); the
//   owner watches it, and Apply (applyPreview) puts that same file on the post.
// Either way the new clip is made from the raw footage by its recipe (server/reelrecipe.js), lands in data/uploads/<id>/
// and takes the place of the clips it was made from. Those stay on disk (meta.videoEdit.from) so "Restore" can put them
// back. Nothing of the owner's is ever deleted.
// meta.videoEdit = { status: 'running'|'done'|'error', at, step, progress 0-100, parts:[{i,start,end}], what:[…], out, from:[media], cover, past, error }
// An edit of an edited clip keeps the first edit's `from`, so Restore always brings back the clips from before any
// edit; the in-between clip moves to _removed. An edit of a different clip keeps the one before it in `past`, so each can
// still be put back. While a clip is being made the last good edit waits in `prev`: a failed, stopped or cut off one
// leaves it as it was (with `error`). `cover` is the picked cover from before: the picked moment moves with the cut.
import fs from 'node:fs';
import path from './platform.js';
import { DATA_DIR } from './env.js';
import crypto from 'node:crypto';
import { probe, grabFrame, UPLOAD_DIR } from './media.js';
import { getItem, listItems, updateItem, log, usedElsewhere } from './db.js';
import { inJob, newJob, STOPPED } from './reelfx.js';
import { removedDir } from './removedbin.js';
import { videoContext, clipsKey } from './videoask.js';
import { slidesOnTop } from './slidepages.js';
import { cookLocked } from '../src/lib/platforms.js';
import { joined, applyOps, render, saveRecipe, recipeOf, recipeFile, lengthOf } from './reelrecipe.js';

const PREVIEWS = path.join(DATA_DIR, 'previews');
const running = new Map(); // items a clip is being made for, each with its job (Stop)
const MAX_PARTS = 20;
const r2 = (n) => Math.round(n * 100) / 100;
const stamp = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().replace(/\D/g, '').slice(0, 14).replace(/(\d{8})/, '$1-'); }; // the Mac's local time

const OUT_ALREADY = 'This post is already out, so its video can’t change';
const WITH_COOK = 'This post is with Cook, so its video stays as it was sent';
const locked = (item) => (['published', 'publishing'].includes(item.stage) ? OUT_ALREADY : cookLocked(item) ? WITH_COOK : null);

function setEdit(id, patch) {
  const cur = getItem(id);
  if (!cur) return null;
  return updateItem(id, { meta: { ...cur.meta, videoEdit: { ...(cur.meta?.videoEdit || {}), ...patch } } });
}
const putEdit = (id, videoEdit) => { const cur = getItem(id); if (cur) updateItem(id, { meta: { ...cur.meta, videoEdit } }); };
const isGood = (v) => v?.status === 'done' && v.out && v.from?.length;
// The edits on the post now, the latest first: [{ out, from, … }]
const chain = (v) => { const out = []; for (let e = isGood(v) ? v : v?.prev; e; e = e.past) out.push(e); return out; };
export const editedFrom = (item) => chain(item.meta?.videoEdit).flatMap((e) => e.from.map((m) => m.path)); // clips an edit stands in for
// A clip HQ made that is no longer on this post: kept in _removed, never deleted. One another card shows stays where it is.
function putAway(file, id) {
  if (!file || !fs.existsSync(file) || usedElsewhere(file, id)) return;
  const bin = removedDir(path.dirname(file));
  fs.mkdirSync(bin, { recursive: true });
  fs.renameSync(file, path.join(bin, path.basename(file)));
}
// A clip that was just made and won't be used after all.
const throwAway = (file) => { for (const f of [file, recipeFile(file)]) fs.rmSync(f, { force: true }); };

// ---- the cover: a picked frame is a moment of the first clip, so it moves with the cut ----
const COVER = ['cover', 'coverFile', 'coverSec', 'coverSource'];
const coverOf = (meta) => (['frame', 'suggested'].includes(meta?.coverSource) && meta.coverSec != null ? Object.fromEntries(COVER.filter((k) => k in meta).map((k) => [k, meta[k]])) : null);
// Where the picked moment is on the timeline of `base` (joined clips), or null when the cover isn't from one of them.
export const coverMark = (item, base) => { const c = coverOf(item.meta), i = item.media.findIndex((m) => m.type === 'video'), o = base.off[i]; return c && o ? o.t0 + Math.min(c.coverSec, o.len) : null; };
async function movedCover(meta, made, mark) {
  const rest = Object.fromEntries(Object.entries(meta).filter(([k]) => !COVER.includes(k)));
  if (mark == null) return { meta: rest, gone: true }; // that moment was cut: back to the first frame
  try {
    const key = crypto.createHash('sha1').update(made.path + (made.mtime || '')).digest('hex').slice(0, 12), f = await grabFrame(made.path, mark, `${key}-${Math.round(mark * 1000)}`);
    return { meta: { ...rest, cover: f.thumb, coverFile: f.full, coverSec: mark, coverSource: meta.coverSource } };
  } catch { return { meta: rest, gone: true }; }
}

// A finished clip goes where the first clip it was made from sits, and those clips leave the list (their files stay
// where they are). The post is read again here: the owner may have added or moved files while the clip was being made.
// edit = { parts?, what?, meta?, mark? }: mark = where the picked cover's moment is in the new clip.
async function swapIn(id, out, used, edit) {
  const made = await probe(out, { force: true });
  let cur = getItem(id);
  if (!cur) return null;
  if (cookLocked(cur)) throw new Error('The post went to Cook while this was being made, so its video stays as it was sent');
  const have = new Set(cur.media.map((m) => m.path));
  if ([...used].some((p) => !have.has(p))) throw new Error('One of the clips was taken off the post while this was being made, so nothing changed. Try again.');
  const first = cur.media.find((m) => m.type === 'video'), was = coverOf(cur.meta);
  const moved = was && used.has(first?.path) ? await movedCover(cur.meta, made, edit.mark ?? null) : null;
  cur = getItem(id); // the cover took a moment
  if (!cur) return null;
  const done = chain(cur.meta?.videoEdit), over = done.filter((e) => used.has(e.out)), past = done.filter((e) => !used.has(e.out)).reduceRight((p, { past: _, prev: __, ...e }) => ({ ...e, ...(p ? { past: p } : {}) }), null);
  const from = [];
  for (const m of cur.media.filter((x) => used.has(x.path)).flatMap((x) => over.find((e) => e.out === x.path)?.from || [x])) if (!from.some((f) => f.path === m.path)) from.push(m);
  const media = [];
  for (const m of cur.media) {
    if (!used.has(m.path)) media.push(m);
    else if (!media.includes(made)) media.push(made);
  }
  const meta = moved ? { ...Object.fromEntries(Object.entries(cur.meta).filter(([k]) => !COVER.includes(k))), ...Object.fromEntries(COVER.filter((k) => k in moved.meta).map((k) => [k, moved.meta[k]])) } : cur.meta;
  const cover = over.find((e) => e.cover)?.cover || (moved ? was : null);
  const item = updateItem(id, { media, meta: { ...meta, ...(edit.meta?.(cur.meta) || {}), videoEdit: { status: 'done', at: new Date().toISOString(), progress: 100, parts: edit.parts || [], what: edit.what || [], out, from,
    ...(cover ? { cover } : {}), ...(moved?.gone ? { coverGone: true } : {}), ...(past ? { past } : {}), error: null } } });
  for (const e of over) putAway(e.out, id); // the in-between clip
  return item;
}

// POST /api/items/:id/video/edit { parts:[{ i: media index, start: s, end: s }] }
export async function startVideoEdit(id, b = {}) {
  const item = getItem(id);
  if (!item) return null;
  if (locked(item)) return { error: locked(item) };
  if (running.has(id)) return { error: 'A clip is already being made for this post' };
  const raw = Array.isArray(b.parts) ? b.parts : [];
  if (!raw.length) return { error: 'Pick at least one part of a clip' };
  if (raw.length > MAX_PARTS) return { error: `Keep it to ${MAX_PARTS} parts or fewer` };
  const { error: _, ...v0 } = item.meta?.videoEdit || {};
  const prev = isGood(v0) ? v0 : null; // the last good edit, if any

  const parts = [];
  for (const [k, p] of raw.entries()) {
    const m = item.media[+p?.i];
    if (!m || m.type !== 'video') return { error: `Part ${k + 1} isn’t one of this post’s video clips` };
    if (!m.path || !fs.existsSync(m.path)) return { error: `The file for “${m.name}” isn’t on this computer` };
    if (m.cloud) return { error: `“${m.name}” is still in the cloud: open it once so it downloads, then try again` };
    const dur = Number(m.duration) || 0;
    const start = Math.max(0, Number(p.start) || 0);
    const end = Math.min(dur || Infinity, Number(p.end));
    if (!Number.isFinite(end) || end - start < 0.3) return { error: `Part ${k + 1} is shorter than 0.3 seconds` };
    parts.push({ i: +p.i, start: r2(start), end: r2(end), m });
  }
  const job = newJob();
  running.set(id, job); // taken from here on, so a second tap can't start another
  const plan = parts.map(({ i, start, end }) => ({ i, start, end }));
  putEdit(id, { status: 'running', at: new Date().toISOString(), progress: 0, parts: plan, ...(prev ? { prev } : {}) });
  const out = path.join(UPLOAD_DIR, id, `edit-${stamp()}.mp4`);
  inJob.run(job, async () => {
    try {
      // Captions move with the cut word by word, which needs to know when each word is said.
      const heard = parts.some((p) => recipeOf(p.m).caps) ? await videoContext(item).catch(() => []) : [];
      // Only the clips they picked parts of, in their order: the first one sets the shape and the sound of the new one.
      const base = joined(item, heard, [...new Set(plan.map((p) => p.i))]);
      const { recipe, mark } = await applyOps(base, { parts: plan }, { exact: true, mark: coverMark(item, base) }); // their own cut: its edges stay where they put them
      await render(recipe, out, { onPct: (progress) => setEdit(id, { progress, step: null }), onStep: (step) => setEdit(id, { step: step || null }) });
      saveRecipe(out, recipe);
      if (job.stopped) throw new Error(STOPPED);
      if (!(await swapIn(id, out, new Set(parts.map((x) => x.m.path)), { parts: plan, mark }))) return throwAway(out);
      log('owner', 'edited', `Made a new ${Math.round(lengthOf(recipe))}s clip for “${item.title}” from ${parts.length} part${parts.length > 1 ? 's' : ''}`, id);
    } catch (e) {
      const error = job.stopped ? null : String(e.message || e);
      throwAway(out);
      putEdit(id, prev ? { ...prev, error } : error ? { status: 'error', at: new Date().toISOString(), parts: plan, error } : undefined);
      if (error) log('system', 'failed', `Video edit failed for “${item.title}”: ${error.slice(0, 200)}`, id);
    } finally { running.delete(id); }
  });
  return { ok: true, running: true };
}

// POST /api/items/:id/video/stop: the owner changed their mind while the clip was being made. The post stays as it was.
export function stopVideoEdit(id) {
  const item = getItem(id), job = running.get(id);
  if (!item) return null;
  if (!job) return { error: 'Nothing is being made for this post' };
  job.stop();
  return { ok: true };
}

// ---------- Edit with Claude: watch it, then Apply ----------
const pendingOf = (item) => { const e = item?.meta?.assist?.video?.result?.edit; return e?.file && fs.existsSync(e.file) ? e : null; };
export const previewFile = (id) => pendingOf(getItem(id))?.file || null;

// The post as the owner sees it: with a new version waiting for Apply, that one stands in for the clips, so a second
// ask ("now make it bigger") builds on what is on screen.
export async function viewOf(item) {
  const e = pendingOf(item);
  if (!e || e.clips !== clipsKey(item)) return { view: item, onTop: null };
  const m = await probe(e.file, { force: true }), at = item.media.findIndex((x) => x.type === 'video');
  return { view: { ...item, media: item.media.map((x, i) => (i === at ? m : x)).filter((x, i) => i === at || x.type !== 'video') }, onTop: e };
}

// Makes Claude's changes into a finished clip in data/previews/<id>/. Returns what the panel shows, or null when
// nothing in the video changed. base = joined(view, clips), after listen(). check = what they should look or listen for.
export async function previewEdit(item, base, ops, onTop, onStep) {
  // Where the picked cover's moment is in this version. A second ask builds on the version on screen, so it starts from there.
  const { recipe, said, check, changed, mark } = await applyOps(base, ops, { mark: onTop ? onTop.mark ?? null : coverMark(item, base) });
  if (!changed) return null;
  const v = stamp(), file = path.join(PREVIEWS, item.id, `edit-${v}.mp4`);
  await render(recipe, file, { onPct: (pct) => onStep(null, pct), onStep: (name) => onStep(name, name ? undefined : 0) });
  saveRecipe(file, recipe);
  for (const f of fs.readdirSync(path.dirname(file))) if (/^edit-.*\.mp4$/.test(f) && f !== path.basename(file)) dropFiles(path.join(path.dirname(file), f)); // the versions this one replaces
  const vids = item.media.filter((m) => m.type === 'video');
  const kept = onTop && onTop.total === lengthOf(recipe) ? (onTop.check || []).filter((n) => n.startsWith('Listen at')) : []; // cuts made in the version under this one, while its times still hold
  return { file, v, what: [...(onTop?.what || []), ...said], check: [...new Set([...kept, ...check])].slice(0, 5), total: lengthOf(recipe), before: r2(vids.reduce((a, m) => a + (Number(m.duration) || 0), 0)),
    song: recipe.sound?.music?.name || null, clips: clipsKey(item), mark, markOf: item.meta?.coverSec ?? null };
}
const dropFiles = (file) => { for (const f of [file, recipeFile(file)]) if (f.startsWith(PREVIEWS + path.sep)) fs.rmSync(f, { force: true }); }; // previews HQ made itself

// POST /api/items/:id/video/apply: the version the owner just watched goes on the post.
export async function applyPreview(id) {
  const item = getItem(id);
  if (!item) return null;
  if (locked(item)) return { error: locked(item) };
  const e = pendingOf(item);
  if (!e) return { error: 'There is no new version waiting on this post' };
  if (e.clips !== clipsKey(item)) return { error: 'The clips changed since you asked. Ask again.' };
  if (running.has(id)) return { error: 'A clip is already being made for this post' };
  running.set(id, newJob());
  try {
    const out = path.join(UPLOAD_DIR, id, path.basename(e.file));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const recipe = JSON.parse(fs.readFileSync(recipeFile(e.file), 'utf8'));
    fs.renameSync(e.file, out);
    saveRecipe(out, recipe);
    fs.rmSync(recipeFile(e.file), { force: true });
    let done;
    try { done = await swapIn(id, out, new Set(item.media.filter((m) => m.type === 'video').map((m) => m.path)), { what: e.what, mark: e.markOf === (item.meta?.coverSec ?? null) ? e.mark : null,
      meta: (m) => ({ assist: { ...m.assist, video: { ...m.assist.video, result: { ...m.assist.video.result, edit: { ...e, file: null, out, cover: m.coverFile || null } } } } }) }); } catch (err) {
      fs.renameSync(out, e.file); saveRecipe(e.file, recipe); fs.rmSync(recipeFile(out), { force: true }); // still waiting, as before
      throw err;
    }
    log('owner', 'edited', `Put Claude’s new version on “${item.title}”: ${e.what.join(' · ').slice(0, 200)}`, id);
    return done;
  } finally { running.delete(id); }
}

// DELETE /api/items/:id/video/preview: the owner doesn't want it. The answer and the file HQ made for it go.
export function dropPreview(id) {
  const item = getItem(id);
  if (!item) return null;
  if (item.meta?.assist?.video?.status === 'running') return { error: 'Claude is still working on this one' };
  const e = pendingOf(item);
  if (e) dropFiles(e.file);
  const { video, ...assist } = item.meta?.assist || {};
  return updateItem(id, { meta: { ...item.meta, assist } });
}

// POST /api/items/:id/video/restore: the clips from before the last edit come back in its place; the edited clip
// moves to _removed beside it (never deleted).
export async function restoreVideo(id) {
  const item = getItem(id);
  if (!item) return null;
  const ve = item.meta?.videoEdit;
  if (running.has(id)) return { error: 'Wait for the clip being made to finish' };
  if (!isGood(ve)) return { error: 'There is no edit to undo on this post' };
  if (locked(item)) return { error: locked(item) };
  const lost = ve.from.find((m) => !m.path || !fs.existsSync(m.path));
  if (lost) return { error: `“${lost.name}” isn’t on this computer any more, so nothing changed` };
  const back = [];
  for (const m of ve.from) back.push({ ...m, ...(await probe(m.path)) });
  const cur = getItem(id); // reading the clips took a moment
  if (!cur) return null;
  const media = [];
  let placed = false;
  for (const m of cur.media) {
    if (m.path === ve.out) { if (!placed) { media.push(...back); placed = true; } }
    else if (!back.some((b) => b.path === m.path)) media.push(m);
  }
  if (!placed) media.unshift(...back);
  const { videoEdit, ...meta } = cur.meta || {};
  // The cover goes back with the clips, unless the owner picked another since.
  if (ve.cover && meta.coverSource !== 'upload') Object.assign(meta, ve.cover);
  if (ve.past) meta.videoEdit = ve.past;
  log('owner', 'edited', `Put back the clips from before the edit on “${item.title}”`, id);
  const done = updateItem(id, { media, meta });
  putAway(ve.out, id);
  return done;
}

// Previews nobody is waiting on any more (a restart mid-way, a deleted post): HQ's own files, so they go.
for (const d of fs.existsSync(PREVIEWS) ? fs.readdirSync(PREVIEWS) : []) if (!pendingOf(getItem(d)) && !slidesOnTop(getItem(d) || {})) fs.rmSync(path.join(PREVIEWS, d), { recursive: true, force: true });

// An edit still marked running from before a restart will never finish: say so instead of spinning forever. The edit
// before it is still on the post, with its way back.
for (const i of listItems().filter((x) => x.meta?.videoEdit?.status === 'running')) {
  const { prev, out, from, parts } = i.meta.videoEdit, error = 'HQ restarted while the clip was being made. Try again.';
  const last = prev || (out && from?.length ? { status: 'done', at: i.meta.videoEdit.at, progress: 100, parts, out, from } : null);
  updateItem(i.id, { meta: { ...i.meta, videoEdit: last ? { ...last, error } : { status: 'error', parts, error } } });
}
