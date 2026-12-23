// Edit text on a calendar carousel (post viewer → Edit text): the owner drags a text block, resizes it or rewrites it,
// and HQ renders that slide again, so text placement can be adjusted on any slide of any client's carousel.
// Every slide the carousel renderer makes keeps its page in <card folder>/_pages/
// <slide>.html, photos beside it. Edits live in _pages/edits.json, by slide name, so a rebuild of the carousel applies
// them again. Old images go to _removed/, never deleted; meta.slideFrom remembers each slide's first picture, so
// "Restore originals" can put them all back.
// Edit with Claude on a carousel (previewSlides, applySlides): Claude's changes are drawn into data/previews/<id>/ first;
// the owner looks, and Apply puts those same pictures on the post. For pages that carry their words as window.SLIDE
// (HQ's own, scripts/slides/).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DATA_DIR } from './env.js';
import { getItem, updateItem, log, usedElsewhere } from './db.js';
import { probe, UPLOAD_DIR } from './media.js';
import { removedDir } from './removedbin.js';
import { goOn, track } from './reelfx.js';

const run = promisify(execFile);
const chrome = (args, opts) => { goOn(); const p = run(CHROME, args, opts); track(p.child); return p; }; // Stop ends it
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

const PREVIEWS = path.join(DATA_DIR, 'previews');

const nameOf = (m) => path.parse(m.name || path.basename(m.path)).name;
const pagesOf = (m) => path.join(path.dirname(m.path), '_pages');
const readEdits = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'edits.json'), 'utf8')); } catch { return {}; } };
// A carousel in two languages (meta.translation: an English version beside the French one that posts). The owner edits
// the English only: the English slide opens in the editor, and every move,
// size and delete goes on the card's own slide (the French one that posts) too. New words stay in their language.
const twinOf = (item, m) => (m?.path ? item?.meta?.translation?.media?.find((t) => t.path && path.basename(t.path) === path.basename(m.path)) : null) || null;
const hasPage = (m) => !!m?.path && fs.existsSync(path.join(pagesOf(m), `${nameOf(m)}.html`));
// The words of a slide as its page draws them: [[type, text], …] in the page's own block order, or null.
const wordsOf = (m) => {
  if (!hasPage(m)) return null;
  const S = fs.readFileSync(path.join(pagesOf(m), `${nameOf(m)}.html`), 'utf8').match(/window\.SLIDE = (\{.*\});<\/script>/)?.[1];
  if (!S) return null;
  const { label, blocks, handle, page } = JSON.parse(S);
  return [['label', label], ...blocks, ['handle', handle], ['page', page]];
};
const PLACE = ['dx', 'dy', 'scale', 'hidden'];
const pick = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => keys.includes(k)));

// Which slides of a card can be edited: [{index, page, edit}] (page = the file name inside /cardpages/<id>/<index>/).
export function slidePages(id) {
  const item = getItem(id);
  if (!item) throw Object.assign(new Error('No such post'), { status: 404 });
  const tr = item.meta?.translation;
  return (item.media || []).map((m, index) => {
    if (m.type === 'video' || !m.path) return null;
    const twin = twinOf(item, m);
    const e = hasPage(twin) ? twin : hasPage(m) ? m : null; // the slide the owner edits: the English one when there is one
    if (!e) return null;
    const name = nameOf(e);
    return { index, slot: e === twin ? `t${index}` : `${index}`, page: `${encodeURIComponent(name)}.html`, ask: !twin && !!wordsOf(m), edit: readEdits(pagesOf(e))[name] || null,
      lang: e === twin ? tr.label || 'English' : null, also: e === twin ? tr.baseLabel || 'Français' : null };
  }).filter(Boolean);
}

// /cardpages/<id>/<index>/<file…>: the slide's page and its photos, only from inside that slide's _pages folder.
export function cardPageFile(p) {
  const [, , id, idx, ...rest] = p.split('/');
  const item = getItem(decodeURIComponent(id || ''));
  const t = /^t\d+$/.test(idx || ''); // t3: the English twin of slide 3
  const m = t ? twinOf(item, item?.media?.[+idx.slice(1)]) : item?.media?.[+idx];
  if (!m?.path || !rest.length) return null;
  const dir = pagesOf(m);
  const f = path.resolve(dir, ...rest.map(decodeURIComponent));
  return f.startsWith(dir + path.sep) ? f : null;
}

// A slide drawn before its photo arrived ends in rows of the page's plain background (#111): look at the last rows.
async function whole(png) {
  try {
    const { stdout } = await run('ffmpeg', ['-nostdin', '-v', 'error', '-i', png, '-vf', 'crop=iw:6:0:ih-6', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
      { encoding: 'buffer', maxBuffer: 1 << 26 });
    if (!stdout.length) return true;
    let flat = 0;
    for (const v of stdout) if (Math.abs(v - 17) <= 2) flat++;
    return flat / stdout.length < 0.98;
  } catch { return true; }
}

function clean(blocks) {
  const out = {};
  for (const [k, e] of Object.entries(blocks || {}).slice(0, 30)) {
    if (!/^\d+$/.test(k) || !e) continue;
    const o = {};
    if (Math.round(+e.dx || 0)) o.dx = Math.round(+e.dx);
    if (Math.round(+e.dy || 0)) o.dy = Math.round(+e.dy);
    if (+e.scale && Math.abs(+e.scale - 1) > 0.005) o.scale = Math.min(Math.max(+e.scale, 0.4), 2.5);
    if (typeof e.text === 'string') o.text = e.text.slice(0, 600);
    if (e.hidden) o.hidden = true; // the box is deleted from the slide
    if (Object.keys(o).length) out[k] = o;
  }
  return out;
}

// Draw one slide from its page with these edits, into `png`. m = { path, w, h }: where the picture goes, its page in _pages/ beside it.
export async function draw(m, edit, png) {
  const dir = pagesOf(m), name = nameOf(m);
  const w = 1080, h = m.w && m.h ? Math.round(1080 * m.h / m.w) : 1350;
  // A page with no photos (<html data-plain>) can't come out half drawn, and its plain dark end would look like it did.
  const plain = /<html[^>]*data-plain/.test(fs.readFileSync(path.join(dir, `${name}.html`), 'utf8').slice(0, 300));
  // From the file, like the build script: over http a big photo can still be arriving when Chrome takes the picture,
  // and the slide can come out with a black strip at the bottom. Checked, and retried.
  const url = `file://${encodeURI(path.join(dir, `${name}.html`))}?o=${encodeURIComponent(JSON.stringify(edit || {}))}`;
  // Once in a while Chrome takes the picture before it finished drawing (a black strip, a missing footer). The same page
  // always gives the same file, so a slide counts as drawn when two pictures match; one that never does keeps the old check.
  const seen = new Set();
  for (let tries = 1; ; tries++) {
    await chrome(['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=2', `--window-size=${w},${h}`,
      '--virtual-time-budget=10000', '--allow-file-access-from-files', `--screenshot=${png}`, url], { timeout: 120e3 });
    const sum = crypto.createHash('md5').update(fs.readFileSync(png)).digest('hex'), same = seen.has(sum);
    seen.add(sum);
    if ((same || tries >= 4) && (plain || await whole(png))) break;
    if (tries >= 5) throw new Error('The slide didn\'t draw completely (a photo was missing): not changed, try Save again');
  }
}

// Draw one slide again (or take `ready`, already drawn with these edits), put the new picture in place (old one to
// _removed/), and write the edits beside the page so a rebuild keeps them. Returns the slide's fresh media info.
async function redraw(m, edit, tmp, tag, ready) {
  const dir = pagesOf(m), name = nameOf(m);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const png = ready || path.join(tmp, `${tag}.png`);
  if (!ready) await draw(m, edit, png);
  const ext = path.extname(m.path).toLowerCase();
  let fresh = png;
  if (ext === '.jpg' || ext === '.jpeg') { fresh = path.join(tmp, `${tag}.jpg`); await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', png, '--out', fresh]); }
  const bin = removedDir(path.dirname(m.path));
  fs.mkdirSync(bin, { recursive: true });
  const was = path.join(bin, `${name} ${stamp}${ext}`);
  if (fs.existsSync(m.path)) fs.renameSync(m.path, was);
  fs.copyFileSync(fresh, m.path);
  const edits = readEdits(dir);
  if (edit?.blocks && Object.keys(edit.blocks).length) edits[name] = edit; else delete edits[name];
  fs.writeFileSync(path.join(dir, 'edits.json'), JSON.stringify(edits, null, 2));
  return { png, fresh, ext, stamp, was, info: await probe(m.path, { force: true }) };
}

// The post's Drive folder holds the same slides as 1, 2, 3…: replace this one (old copy to the week's _removed/<post>/)
async function toDrive(item, n, file, ext, png, stamp) {
  const folder = item.meta?.driveFolder;
  const dst = folder && fs.existsSync(folder) ? [ext, '.png', '.jpg'].map((e) => path.join(folder, `${n + 1}${e}`)).find((f) => fs.existsSync(f)) : null;
  if (!dst) return null;
  const b = path.join(removedDir(path.dirname(folder)), path.basename(folder));
  fs.mkdirSync(b, { recursive: true });
  fs.renameSync(dst, path.join(b, `${n + 1} ${stamp}${path.extname(dst)}`));
  if (path.extname(dst).toLowerCase() === ext.replace('.jpeg', '.jpg')) fs.copyFileSync(file, dst);
  else await run('sips', ['-s', 'format', path.extname(dst) === '.png' ? 'png' : 'jpeg', png, '--out', dst]);
  return dst;
}

// A recycled or repurposed copy shows the same picture files as the post it came from. Before one of its slides changes,
// it gets files of its own (pictures and pages, in data/uploads/<id>/), so the other post stays as it is.
async function ownSlides(id) {
  const item = getItem(id), tr = item?.meta?.translation;
  const all = [...(item?.media || []), ...(tr?.media || [])].filter((m) => m.type !== 'video' && m.path);
  if (!all.some((m) => usedElsewhere(m.path, id))) return item;
  const root = path.join(UPLOAD_DIR, id, `slides-${Date.now()}`), to = new Map(); // old path → its copy
  for (const [n, dir] of [...new Set(all.map((m) => path.dirname(m.path)))].entries()) {
    const own = path.join(root, `${n + 1}`), pages = path.join(dir, '_pages');
    fs.mkdirSync(own, { recursive: true });
    for (const m of all.filter((x) => path.dirname(x.path) === dir)) if (fs.existsSync(m.path)) { fs.copyFileSync(m.path, path.join(own, path.basename(m.path))); to.set(m.path, path.join(own, path.basename(m.path))); }
    if (fs.existsSync(pages)) fs.cpSync(pages, path.join(own, '_pages'), { recursive: true });
  }
  const moved = async (list) => Promise.all(list.map(async (m) => (to.has(m.path) ? { ...m, ...(await probe(to.get(m.path), { force: true })) } : m)));
  const media = await moved(item.media), twins = tr && await moved(tr.media), now = getItem(id);
  // A new version of Claude's waiting for Apply was made from these same pictures: it still fits.
  const a = now.meta.assist, e = a?.slides?.result?.edit;
  const assist = e?.slides && e.clips === slidesKey(item) ? { ...a, slides: { ...a.slides, result: { ...a.slides.result, edit: { ...e, clips: slidesKey({ media }) } } } } : a;
  // Slides HQ drew itself still count as its own (server/drawslides.js, trendcopy.js), so they can be drawn again.
  const made = Object.fromEntries(['drawn', 'trendcopy'].filter((k) => now.meta[k]?.folder && item.media.every((m) => m.path?.startsWith(now.meta[k].folder + path.sep))).map((k) => [k, { ...now.meta[k], folder: root }]));
  return updateItem(id, { media, meta: { ...now.meta, ...made, assist, ...(twins ? { translation: { ...tr, media: twins } } : {}), ...(now.meta.slideOrder ? { slideOrder: now.meta.slideOrder.map((p) => to.get(p) || p) } : {}) } });
}

export async function editCardSlide(id, index, body, port, ready) {
  const item = await ownSlides(id);
  if (!item) throw Object.assign(new Error('No such post'), { status: 404 });
  if (item.stage === 'published') throw new Error('This post is already live');
  const media = item.media || [];
  const n = +index, old = media[n];
  if (!old?.path) throw new Error('No such slide');
  const twin = twinOf(item, old);
  const two = hasPage(twin);
  if (!two && !hasPage(old)) throw new Error('This slide can\'t be edited: ask Claude to rebuild it');
  const blocks = clean(body?.blocks);
  const at = new Date().toISOString();
  // Two languages: the English edit as the owner made it; the French slide takes its moves, sizes and deletes, and keeps
  // its own words (a French text change Claude made stays).
  let baseEdit = { blocks, at };
  if (two) {
    const before = readEdits(pagesOf(old))[nameOf(old)]?.blocks || {};
    const mirrored = {};
    for (const k of new Set([...Object.keys(blocks), ...Object.keys(before)])) {
      const o = { ...pick(before[k], ['text']), ...pick(blocks[k], PLACE) };
      if (Object.keys(o).length) mirrored[k] = o;
    }
    baseEdit = { blocks: mirrored, at, from: 'english' };
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-slide-'));
  try {
    const tw = two ? await redraw(twin, { blocks, at }, tmp, 'en') : null;
    const { png, fresh, ext, stamp, was, info } = hasPage(old) ? await redraw(old, baseEdit, tmp, 'base', ready) : {};
    // Read again: the post may have changed while the slide was drawn.
    const now = getItem(id), patch = {};
    if (info) {
      patch.media = now.media.map((x) => (x.path === old.path ? { ...x, ...info } : x));
      patch.meta = { ...now.meta, slideFrom: { [nameOf(old)]: was, ...now.meta?.slideFrom } }; // the first one stays
    }
    if (tw) {
      const tr = now.meta.translation;
      patch.meta = { ...(patch.meta || now.meta), translation: { ...tr, media: tr.media.map((x) => (x.path === twin.path ? { ...x, ...tw.info } : x)) } };
    }
    updateItem(id, patch);
    const drive = info ? await toDrive(item, n, fresh, ext, png, stamp) : null;
    const tr = item.meta?.translation;
    const words = two && Object.values(blocks).some((b) => typeof b.text === 'string');
    log('owner', 'edited', `Slide ${n + 1} of “${item.title}”: text ${Object.keys(blocks).length ? 'moved or changed' : 'back to how Claude made it'}${two ? ` (${tr.label || 'English'}, placement copied to ${tr.baseLabel || 'Français'}${words ? `; new ${tr.label || 'English'} words still need the ${tr.baseLabel || 'Français'} version` : ''})` : ''}`, id);
    const cook = item.meta?.cook?.status;
    return { slide: n + 1, drive, both: two ? [tr.label || 'English', tr.baseLabel || 'Français'] : null, words,
      warn: cook && cook !== 'waiting' ? 'Already sent to Cook: Claude has to replace it there too' : null };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// A slide that waits for the owner's own picture (SLIDE.photo, made by server/trendcopy.js): put it in the page and draw the
// slide again with the same words. The old picture goes to _removed/.
export async function slidePhoto(id, index, name, body) {
  let item = getItem(id), old = item?.media?.[+index];
  if (!old?.path || !hasPage(old)) return { error: 'This slide has no place for a photo' };
  if (['published', 'publishing'].includes(item.stage)) return { error: 'This post is already out, so its slides can’t change' };
  item = await ownSlides(id); old = item.media[+index];
  const page = path.join(pagesOf(old), `${nameOf(old)}.html`), html = fs.readFileSync(page, 'utf8');
  const S = JSON.parse(html.match(/window\.SLIDE = (\{.*\});<\/script>/)?.[1] || 'null');
  if (!S?.photo) return { error: 'This slide has no place for a photo' };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-photo-'));
  try {
    const raw = path.join(tmp, `in${(path.extname(name || '').match(/^\.(jpe?g|png|heic|webp|tiff?)$/i) || ['.jpg'])[0].toLowerCase()}`);
    fs.writeFileSync(raw, body);
    const file = `photo-${nameOf(old)}-${Date.now()}.jpg`;
    try { await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', '-Z', '2700', raw, '--out', path.join(pagesOf(old), file)]); }
    catch { return { error: 'That file isn’t a picture HQ can open. Use a JPG, PNG or HEIC' }; }
    const next = JSON.stringify({ ...S, photo: { ...S.photo, file } }).replace(/</g, '\\u003c');
    fs.writeFileSync(page, html.replace(/window\.SLIDE = \{.*\};<\/script>/, () => `window.SLIDE = ${next};</script>`));
    let info;
    const edit = readEdits(pagesOf(old))[nameOf(old)], { [nameOf(old)]: first, ...others } = item.meta?.slideFrom || {};
    let start = null; // with words changed too, "Restore originals" goes back to this photo and the first words, never to the empty frame
    try {
      if (first && edit?.blocks && Object.keys(edit.blocks).length) {
        const png = path.join(tmp, 'start.png'), ext = path.extname(old.path).toLowerCase(), bin = removedDir(path.dirname(old.path));
        await draw(old, {}, png);
        fs.mkdirSync(bin, { recursive: true });
        start = path.join(bin, `${nameOf(old)} start ${Date.now()}${ext}`);
        if (ext === '.jpg' || ext === '.jpeg') await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', png, '--out', start]); else fs.copyFileSync(png, start);
      }
      ({ info } = await redraw(old, edit, tmp, 'photo'));
    } catch (e) { fs.writeFileSync(page, html); throw e; } // the slide stays as it was
    const now = getItem(id), { [nameOf(old)]: done, ...left } = now.meta?.photoWanted || {};
    log('owner', 'added', `Added your photo to slide ${+index + 1} of “${item.title}”`, id);
    return updateItem(id, { media: now.media.map((x) => (x.path === old.path ? { ...x, ...info } : x)), meta: { ...now.meta, photoWanted: left, slideFrom: start ? { ...others, [nameOf(old)]: start } : Object.keys(others).length ? others : undefined },
      ...(now.stage === 'produce' && now.meta?.trendcopy && !Object.keys(left).length ? { stage: 'review' } : {}) }); // the last photo is in: ready to look at
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// Every edited slide back to the picture it had before any edit. The edited ones go to _removed/.
export async function restoreSlides(id) {
  let item = getItem(id);
  if (!item) return null;
  const from = item.meta?.slideFrom || {};
  if (['published', 'publishing'].includes(item.stage)) return { error: 'This post is already out, so its slides can’t change' };
  if (Object.keys(from).length) item = await ownSlides(id);
  const back = item.media.map((m, n) => ({ m, n, old: m.path && from[nameOf(m)] })).filter((x) => x.old);
  if (!back.length) return { error: 'There is no slide edit to undo on this post' };
  const lost = back.find((x) => !fs.existsSync(x.old));
  if (lost) return { error: `The first picture of slide ${lost.n + 1} isn’t in _removed any more, so nothing changed` };
  const fresh = new Map();
  for (const { m, n, old } of back) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-'), ext = path.extname(m.path);
    if (fs.existsSync(m.path)) fs.renameSync(m.path, path.join(removedDir(path.dirname(m.path)), `${nameOf(m)} ${stamp}${ext}`));
    fs.copyFileSync(old, m.path);
    const edits = readEdits(pagesOf(m));
    delete edits[nameOf(m)];
    fs.writeFileSync(path.join(pagesOf(m), 'edits.json'), JSON.stringify(edits, null, 2));
    await toDrive(item, n, m.path, ext.toLowerCase(), m.path, stamp);
    fresh.set(m.path, await probe(m.path, { force: true }));
  }
  const now = getItem(id), { slideFrom, ...meta } = now.meta || {};
  if (meta.assist?.slides?.result?.edit?.applied) meta.assist = { ...meta.assist, slides: { ...meta.assist.slides, result: { ...meta.assist.slides.result, edit: null } } };
  log('owner', 'edited', `Put back the original slides of “${item.title}”`, id);
  return updateItem(id, { media: now.media.map((m) => (fresh.has(m.path) ? { ...m, ...fresh.get(m.path) } : m)), meta });
}

// ---------- Edit with Claude: look at it, then Apply ----------
// Same as src/components/ClaudeEdit.jsx slidesKey: the pictures Claude was looking at.
const slidesKey = (item) => (item.media || []).filter((m) => m.type !== 'video').map((m) => `${m.path}@${m.mtime || ''}`).join('|');
const pendingOf = (item) => { const e = item?.meta?.assist?.slides?.result?.edit; return e && !e.applied && Object.values(e.slides || {}).every((x) => fs.existsSync(x.file)) ? e : null; };
export const previewSlide = (id, name) => pendingOf(getItem(id))?.slides[name]?.file || null;
// The new version waiting for Apply, when the slides are still the ones it was made from: the next ask builds on it.
export const slidesOnTop = (item) => { const e = pendingOf(item); return e && e.clips === slidesKey(item) ? e : null; };

// What Claude reads: every slide's picture and text boxes as they are now (or as they are in the version on screen).
export function describeSlides(item, onTop) {
  return item.media.map((m, n) => {
    const W = wordsOf(m);
    if (!W) return null;
    const top = onTop?.slides[nameOf(m)], B = top?.blocks || readEdits(pagesOf(m))[nameOf(m)]?.blocks || {};
    return { slide: n + 1, picture: top?.file || m.path, blocks: W.map(([type, text], i) => { const e = B[i] || {}; return { i, type, text: e.text ?? text, ...(e.scale ? { scale: e.scale } : {}), ...(e.dx ? { dx: e.dx } : {}), ...(e.dy ? { dy: e.dy } : {}), ...(e.hidden ? { hidden: true } : {}) }; }) };
  }).filter(Boolean);
}

// Draws Claude's changes. asks = [{ slide, blocks: [{ i, text?, scale?, dx?, dy?, hidden? }] }]. Returns what the panel
// shows, or null when nothing changed. Throws a plain sentence when an ask doesn't fit.
export async function previewSlides(item, asks, onTop) {
  const what = [...(onTop?.what || [])], next = {}, v = String(Date.now());
  for (const a of asks) {
    const n = +a?.slide - 1, m = item.media[n], W = m && wordsOf(m);
    if (!W) throw new Error('Claude pointed at a slide this post doesn’t have. Ask again.');
    const name = nameOf(m), was = clean((next[name] || onTop?.slides[name] || readEdits(pagesOf(m))[name])?.blocks), now = structuredClone(was);
    for (const c of Array.isArray(a.blocks) ? a.blocks : []) {
      if (!W[c?.i]) throw new Error(`Claude pointed at a text box slide ${n + 1} doesn’t have. Ask again.`);
      const e = now[c.i] = { ...now[c.i] };
      for (const k of ['dx', 'dy', 'scale']) if (c[k] != null) e[k] = +c[k];
      if (c.hidden != null) e.hidden = !!c.hidden;
      if (typeof c.text === 'string' && c.text.trim()) { if (c.text === W[c.i][1]) delete e.text; else e.text = c.text; }
    }
    const done = clean(now);
    for (const i of W.keys()) {
      const x = was[i] || {}, y = done[i] || {}, t = (e) => (e.text ?? W[i][1]).replace(/\s*\n\s*/g, ' ').replace(/\*/g, '');
      if (JSON.stringify(x) === JSON.stringify(y)) continue;
      const short = t(y).length > 60 ? `${t(y).slice(0, 58)}…` : t(y);
      what.push(`Slide ${n + 1}: ${!!x.hidden !== !!y.hidden ? `“${short}” ${y.hidden ? 'taken off' : 'back on'}` : t(x) !== t(y) || (x.text ?? '') !== (y.text ?? '') ? `“${short}”`
        : `“${short}” ${(y.scale || 1) !== (x.scale || 1) ? ((y.scale || 1) > (x.scale || 1) ? 'bigger' : 'smaller') : 'moved'}`}`);
    }
    if (JSON.stringify(done) !== JSON.stringify(was)) next[name] = { blocks: done, m };
  }
  if (!Object.keys(next).length) return null;
  const dir = path.join(PREVIEWS, item.id);
  fs.mkdirSync(dir, { recursive: true });
  const slides = { ...onTop?.slides }, drop = [];
  const todo = Object.entries(next);
  // Four browsers at a time: quick, without loading the Mac.
  await Promise.all([0, 1, 2, 3].map(async () => {
    for (let job; (job = todo.shift());) {
      const [name, { blocks, m }] = job, file = path.join(dir, `${name}-${v}.png`);
      await draw(m, { blocks }, file);
      if (slides[name]) drop.push(slides[name].file);
      slides[name] = { blocks, file };
    }
  }));
  drop.forEach(dropFile);
  return { v, slides, what, clips: slidesKey(item) };
}
const dropFile = (f) => { if (f?.startsWith(PREVIEWS + path.sep)) fs.rmSync(f, { force: true }); }; // previews HQ drew itself

// POST /api/items/:id/slides/apply: the pictures the owner just looked at go on the post.
const applying = new Set();
export async function applySlides(id, port) {
  const item = getItem(id);
  if (!item) return null;
  if (['published', 'publishing'].includes(item.stage)) return { error: 'This post is already out, so its slides can’t change' };
  const e = pendingOf(item);
  if (!e) return { error: 'There is no new version waiting on this post' };
  if (e.clips !== slidesKey(item)) return { error: 'The slides changed since you asked. Ask again.' };
  if (applying.has(id)) return { error: 'These slides are already going on the post' };
  applying.add(id);
  try {
    let warn = null;
    for (const [n, m] of item.media.entries()) {
      const s = m.path && e.slides[nameOf(m)];
      if (!s) continue;
      const r = await editCardSlide(id, n, { blocks: s.blocks }, port, s.file);
      if (r?.error) throw new Error(`Slide ${n + 1}: ${r.error}`);
      warn = r?.warn || warn;
      // This one is on. If a later one fails, the rest still wait for Apply instead of being lost.
      const now = getItem(id), a = now.meta.assist, x = a?.slides?.result?.edit;
      if (x?.slides) { const { [nameOf(m)]: on, ...left } = x.slides; updateItem(id, { meta: { ...now.meta, assist: { ...a, slides: { ...a.slides, result: { ...a.slides.result, edit: { ...x, slides: left, clips: slidesKey(now) } } } } } }); dropFile(s.file); }
    }
    const now = getItem(id), a = now.meta.assist;
    return { ...updateItem(id, { meta: { ...now.meta, assist: { ...a, slides: { ...a.slides, result: { ...a.slides.result, edit: { ...e, slides: {}, applied: true } } } } } }), warn };
  } finally { applying.delete(id); }
}

// DELETE /api/items/:id/slides/preview: the owner doesn't want it.
export function dropSlides(id) {
  const item = getItem(id);
  if (!item) return null;
  if (item.meta?.assist?.slides?.status === 'running') return { error: 'Claude is still working on this one' };
  Object.values(pendingOf(item)?.slides || {}).forEach((x) => dropFile(x.file));
  const { slides, ...assist } = item.meta?.assist || {};
  return updateItem(id, { meta: { ...item.meta, assist } });
}
