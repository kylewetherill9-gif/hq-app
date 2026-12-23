// Edit with Claude, in the Review screen (PostViewer): the owner types what to change about the video or the words.
// Claude hears the video (transcript, shots, frames: server/videoask.js) and answers with changes to the cut, the words
// on screen, captions, zooms, speed, color, drawings and sound, plus new text for any part of the post (assist kind "video", server/assist.js).
// HQ makes the new version right away and the viewer plays it (New / Now). Nothing on the post changes until the owner
// taps Apply, and Restore originals puts the clips back (server/videoedit.js).
// On a carousel (kind "slides") it is the same with the words, size and place of the text on every slide
// (server/slidepages.js).
import { useEffect, useRef, useState } from 'react';
import { Icon, useDialog, useToast } from './ui.jsx';
import { api, seenCaps } from '../lib/api.js';
import { PLATFORM } from '../lib/platforms.js';
import { clipsKey, newVersion } from '../lib/cut.js';
import { fmtTime, VideoEditNote } from './VideoEditor.jsx';
import FirstCut from './FirstCut.jsx';
import '../styles/studio.css';

const META_KEYS = ['ending', 'hashtags', 'firstComment'];
const LABEL = { title: 'Title', hook: 'Hook', ending: 'Ending', pillar: 'Pillar', hashtags: 'Hashtags', firstComment: 'First comment', script: 'Script', notes: 'Notes' };
const TEXT = {
  video: { step: 'Listening to the video', like: 'Like “slow-mo the jump” or “circle the crack”', on: 'Video', stale: 'The clips changed since you asked. Ask again.',
    tries: ['Use my Instagram style', 'Clean up my talking', 'Make the hook punchier', 'Steady the shaky shots', 'Trim it to 20 seconds'] },
  slides: { step: 'Claude is working', like: 'Like “slide 1 should say…”, “bigger number on slide 4” or “fewer words”', on: 'Slides', stale: 'The slides changed since you asked. Ask again.',
    tries: ['Make the hook punchier', 'Use fewer words', 'Make slide 1 bigger', 'Stronger last slide'] },
};
const labelOf = (key) => (key.startsWith('caption:') ? `${PLATFORM[key.slice(8)]?.label || key.slice(8)} caption` : LABEL[key] || key);
const nowOf = (item, key) => (key.startsWith('caption:') ? item.captions?.[key.slice(8)] || item.caption || ''
  : META_KEYS.includes(key) ? [item.meta?.[key] || ''].flat().join(' ') : item[key] || '');
// Same as server/slidepages.js slidesKey and nameOf.
const slidesKey = (item) => (item.media || []).filter((m) => m.type !== 'video').map((m) => `${m.path}@${m.mtime || ''}`).join('|');
export const slideName = (m) => (m?.path || '').split('/').pop().replace(/\.[^.]+$/, '');
export const newSlides = (item) => { const e = item?.meta?.assist?.slides?.result?.edit; return e?.slides && !e.applied && e.clips === slidesKey(item) ? e : null; };
export { newVersion };

// A request typed somewhere else (Ask Claude on the post page) opens the viewer with this panel up and the words in it.
const next = { id: null, ask: '' };
export const askNext = (id, ask = '') => { next.id = id; next.ask = ask; };
export const isNext = (id) => !!id && next.id === id;
const takeNext = (id) => { if (!isNext(id)) return ''; const { ask } = next; askNext(null); return ask; };

export default function ClaudeEdit({ item, kind = 'video', reload, onNew, openCover }) {
  const toast = useToast();
  const T = TEXT[kind], isSlides = kind === 'slides';
  const [ask, setAsk] = useState(() => takeNext(item.id));
  const [sent, setSent] = useState(null); // meta.assist[kind] as it was when we asked, until the server answers
  const [undo, setUndo] = useState(null); // [{ key, text }] from before the last text Apply
  const [busy, setBusy] = useState(false);
  const once = useRef(false); // a double click sends one Apply or Discard
  const box = useRef();
  const a = item.meta?.assist?.[kind];
  const aKey = JSON.stringify(a || null);
  useEffect(() => { if (sent !== null && sent !== aKey) setSent(null); }, [aKey]);
  const waiting = sent !== null && sent === aKey;
  const running = waiting || a?.status === 'running';
  const ran = useRef(false); // asked while this panel is open: the new version then scrolls into view on a phone
  if (running) ran.current = true;
  const err = !waiting && a?.status === 'error' ? a.error : null;
  const r = running ? null : a?.result || null; // after a failed ask, the answer from before it is still here
  const live = ['published', 'publishing'].includes(item.stage);
  const edit = r?.edit;
  const waitingEdit = isSlides ? !!edit && !edit.applied : !!edit?.file; // made, not on the post yet
  const fresh = !!(isSlides ? newSlides(item) : newVersion(item)) && !live;
  const editOn = isSlides ? !!edit?.applied && !!item.meta?.slideFrom : !!edit?.out && item.media.some((m) => m.path === edit.out);
  // The card's picture is a frame picked before this edit: it can still show the old words.
  const oldCover = !isSlides && editOn && ['frame', 'suggested'].includes(item.meta?.coverSource) && item.meta.coverFile === edit.cover;

  const send = async (again) => {
    const q = (typeof again === 'string' ? again : ask).trim();
    if (!q || running) return;
    setSent(aKey);
    try { await api(`/api/items/${item.id}/assist`, { method: 'POST', body: { kind, ask: q } }); setAsk(''); reload(); }
    catch (e) { setSent(null); toast(e.message, 'err'); }
  };
  const patch = (body) => api(`/api/items/${item.id}`, { method: 'PATCH', body });
  const halt = () => api(`/api/items/${item.id}/assist/stop`, { method: 'POST', body: { kind } }).then(() => { toast('Stopped. Your post is as it was'); reload(); }).catch((e) => { toast(e.message, 'err'); reload(); });
  const dismiss = async () => {
    if (once.current) return;
    once.current = true; setBusy(true);
    try { await api(`/api/items/${item.id}/${kind}/preview`, { method: 'DELETE' }); setUndo(null); await reload(); } catch (e) { toast(e.message, 'err'); }
    once.current = false; setBusy(false);
  };

  // ---- the words ----
  const isOn = (c) => nowOf(item, c.key).trim() === c.text.trim();
  const applyText = async (list, back) => {
    const body = {}, m = {}, caps = { ...(item.captions || {}) };
    const before = list.map((c) => ({ key: c.key, text: nowOf(item, c.key) }));
    for (const c of list) {
      if (c.key.startsWith('caption:')) { caps[c.key.slice(8)] = c.text; body.captions = caps; body.captionsWas = seenCaps(item); }
      else if (META_KEYS.includes(c.key)) m[c.key] = c.text;
      else body[c.key] = c.text;
    }
    try {
      await patch({ ...body, set: { ...m, edited: true } });
      reload();
      if (back) { setUndo(null); toast('Put back'); }
      else { setUndo(before); toast(`Applied ${list.length === 1 ? labelOf(list[0].key).toLowerCase() : `${list.length} changes`}`); }
    } catch (e) { toast(e.message, 'err'); }
  };
  const open = (r?.changes || []).filter((c) => !isOn(c));

  // ---- the video or the slides ----
  const applyNew = async () => {
    if (once.current) return false;
    once.current = true; setBusy(true);
    let ok = false;
    try { const d = await api(`/api/items/${item.id}/${kind}/apply`, { method: 'POST' }); if (d?.warn) toast(d.warn, 'err'); await reload(); ok = true; }
    catch (e) { toast(e.message, 'err'); }
    once.current = false; setBusy(false);
    return ok;
  };
  // The new version first: if it can't go on, the words that go with it wait too.
  const applyAll = async () => { if (fresh && !(await applyNew())) return; if (open.length) await applyText(open); else toast('The new version is on the post'); };
  useEffect(() => { setUndo(null); }, [item.id]);
  useEffect(() => { if (edit?.v && fresh) { onNew(ran.current); ran.current = false; } }, [edit?.v, fresh]);
  const both = open.length + (fresh ? 1 : 0);

  return (
    <div className="pvw-ce">
      <div className="st-askc-h"><Icon name="Sparkles" size={15} />Edit with Claude</div>
      {!isSlides && !running && !fresh && <FirstCut item={item} reload={reload} />}
      <div className="st-askc-in">
        <textarea ref={box} className="textarea" rows={2} value={ask} disabled={live || running}
          onChange={(e) => setAsk(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && (window.matchMedia?.('(pointer: fine)').matches ?? true)) { e.preventDefault(); send(); } }}
          placeholder={live ? 'This post is out, so it can’t change' : fresh ? 'Anything else? Like “make the text bigger”' : T.like} />
        <button className="btn" onClick={send} disabled={live || running || !ask.trim()} aria-label="Ask Claude"><Icon name="Send" size={14} /><span className="ce-send">Ask Claude</span></button>
      </div>
      {!ask && !r && !running && !live && (
        <div className="row wrap">{(item.meta?.trendcopy?.original ? ['Match the original’s style', ...T.tries.slice(0, 4)] : T.tries).map((t) => <button key={t} className="chip st-try" onClick={() => { setAsk(t); box.current?.focus(); }}>{t}</button>)}</div>
      )}
      {running && (
        <div className="ve-note run">
          <Icon name="Loader" size={14} className="spin" /><span className="grow">{(!waiting && a?.step) || T.step}…{!waiting && a?.progress != null ? ` ${a.progress}%` : ''}</span>
          <button className="btn sm ghost" onClick={halt} disabled={waiting}>Stop</button>
          {!waiting && a?.progress != null && <i className="ve-note-bar" style={{ width: `${a.progress}%` }} />}
        </div>
      )}
      {err && <div className="st-quiet bad"><Icon name="CircleX" size={14} />{err}</div>}

      {r && (
        <div className="pvw-ce-res">
          {r.ask && !r.first && <div className="st-askc-you"><span className="faint">You asked</span> {r.ask}</div>}
          {r.reply && <div className="st-askc-reply">{r.reply}</div>}

          {edit && (waitingEdit || editOn) && (
            <div className={`st-change ${editOn ? 'on' : ''}`}>
              <div className="st-change-h">
                <b className="grow">{editOn ? T.on : 'New version'}{isSlides ? '' : ` · ${fmtTime(edit.total)}`}</b>
                {editOn ? <span className="chip sm"><Icon name="Check" size={12} />Applied</span>
                  : fresh && both > 1 && <button className="btn sm" onClick={applyNew} disabled={busy}><Icon name="Check" size={14} />Apply</button>}
              </div>
              <ul className="pvw-ce-what">{edit.what.map((w, k) => <li key={k}>{w}</li>)}</ul>
              {waitingEdit && (edit.check || []).map((c) => <div key={c} className="pvw-ce-note look"><Icon name="CircleAlert" size={14} /><span>{c}</span></div>)}
              {edit.song && <div className="pvw-ce-note"><Icon name="Music" size={14} /><span>Instagram can mute a reel with a released song in it, more often on a business account. The safe way: post without it and add the song in the Instagram app.</span></div>}
              {waitingEdit && !fresh && !live && <div className="st-quiet"><Icon name="CircleAlert" size={14} />{T.stale}</div>}
              {oldCover && <div className="pvw-ce-note"><Icon name="Image" size={14} /><span>The cover is from before this edit. <button className="linkish" onClick={openCover}>Pick a new one</button></span></div>}
            </div>
          )}
          {/* An answer from before HQ could make the new version itself */}
          {r.cut && !edit && r.ask && !live && <div className="row wrap"><button className="btn sm" onClick={() => send(r.ask)}><Icon name="RefreshCw" size={14} />Ask again to see it</button></div>}

          {(r.changes || []).map((c) => {
            const on = isOn(c);
            const now = nowOf(item, c.key);
            return (
              <div key={c.key} className={`st-change ${on ? 'on' : ''}`}>
                <div className="st-change-h">
                  <b className="grow">{labelOf(c.key)}</b>
                  {on ? <span className="chip sm"><Icon name="Check" size={12} />Applied</span>
                    : !live && <button className="btn sm" onClick={() => applyText([c])}><Icon name="Check" size={14} />Apply</button>}
                </div>
                {!on && now.trim() && <div className="st-change-now"><span>Now</span>{now}</div>}
                <div className={`st-pre st-change-new${c.key === 'script' ? ' code' : ''}`}>{c.text}</div>
              </div>
            );
          })}

          <div className="row wrap pvw-ce-act">
            {!live && fresh && both === 1 && <button className="btn sm primary" onClick={applyAll} disabled={busy}><Icon name="Check" size={14} />Apply</button>}
            {!live && both > 1 && <button className="btn sm primary" onClick={applyAll} disabled={busy}><Icon name="CheckCheck" size={14} />Apply all {both}</button>}
            {undo && <button className="btn sm ghost" onClick={() => applyText(undo, true)}><Icon name="Undo2" size={13} />Undo text</button>}
            <button className="btn sm ghost" onClick={dismiss} disabled={busy}>{open.length || waitingEdit ? 'Discard' : 'Done'}</button>
          </div>
        </div>
      )}
      {isSlides ? <SlideEditNote item={item} reload={reload} live={live} /> : <VideoEditNote item={item} reload={reload} live={live} />}
    </div>
  );
}

// Once a slide was edited (here or with Edit text): every slide back to its first picture.
function SlideEditNote({ item, reload, live }) {
  const toast = useToast();
  const dialog = useDialog();
  const [busy, setBusy] = useState(false);
  const n = (item.media || []).filter((m) => item.meta?.slideFrom?.[slideName(m)]).length;
  if (live || !n) return null;
  const restore = async () => {
    if (!(await dialog.confirm({ title: 'Put back the original slides?', body: 'Every slide goes back to how it was before any edit. The edited ones move to a _removed folder. Nothing is deleted.', ok: 'Put back' }))) return;
    setBusy(true);
    try { await api(`/api/items/${item.id}/slides/original`, { method: 'POST' }); await reload(); toast('Original slides are back'); }
    catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  return (
    <div className="ve-note">
      <Icon name="Pencil" size={13} />
      <span className="grow">{n} slide{n > 1 ? 's' : ''} edited</span>
      <button className="btn sm ghost" onClick={restore} disabled={busy}><Icon name="Undo2" size={13} />Restore originals</button>
    </div>
  );
}
