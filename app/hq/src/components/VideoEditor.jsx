// Trim (server/videoedit.js), full screen, the way Photos does it: the clip as a strip of pictures with an end to drag on
// each side. Split and Delete cut out the middle, the parts under the strip can be reordered, and Play shows the cut
// exactly as it will be. Save has HQ make one clip from it, which takes the place of the clips it was made from; those
// stay on disk, and "Restore originals" puts them back.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, useToast, useDialog, why } from './ui.jsx';
import { api, mediaUrl, thumbSrc } from '../lib/api.js';
import { useBack } from '../lib/back.js';
import { trapTab } from '../lib/trap.js';
import { sendFile, isVideo } from '../lib/upload.js';
import { MIN, newPart, lengthOf, setEdge, splitAt, removePart, movePart, same, cutTime, changes } from '../lib/trim.js';
import '../styles/trim.css';
import { keys } from '../lib/keys.js';

export const fmtTime = (s = 0) => { s = Math.round(Math.max(0, Number(s) || 0) * 10) / 10; const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`; };
const FRAME = 1 / 30;
const running = (ve) => ve?.status === 'running';
const undoEdit = (id, toast, reload) => ({ label: 'Undo', run: () => api(`/api/items/${id}/video/restore`, { method: 'POST' }).then(() => { toast('Your clips are back'); reload?.(); }).catch((e) => toast(e.message, 'err')) });

export default function VideoEditor({ item, reload, onClose }) {
  const toast = useToast();
  const dialog = useDialog();
  const ve = item.meta?.videoEdit;
  const clips = useMemo(() => item.media.map((m, i) => ({ m, i, path: m.path, dur: Number(m.duration) || 0, src: mediaUrl(item.id, i, m) })).filter((c) => c.m.type === 'video' && c.dur >= MIN), [item.media]);
  const clipOf = (path) => clips.find((c) => c.path === path);
  const whole = () => clips.map((c) => newPart(c.path, 0, c.dur));
  const [cut, setCut] = useState(() => { const parts = whole(); return { parts, sel: parts[0]?.id }; });
  const [past, setPast] = useState([]);
  const [next, setNext] = useState([]);
  const first = useRef(cut.parts);
  const [t, setT] = useState(0); // the playhead, in seconds of the clip the chosen part is from
  const [playing, setPlaying] = useState(false);
  const [sending, setSending] = useState(false);
  const [frames, setFrames] = useState({}); // clip path -> [{ sec, thumb }]
  const [adding, setAdding] = useState(null); // null, 'menu', or how much of a new file is in (%)
  const root = useRef(null);
  const fileRef = useRef(null);
  const vids = useRef({}); // clip path -> its <video>
  const { parts, sel } = cut;
  const k = Math.max(0, parts.findIndex((p) => p.id === sel)), p = parts[k], clip = p && clipOf(p.path);
  const total = lengthOf(parts);
  const busy = sending || running(ve);
  const dirty = !same(parts, first.current);
  const unused = clips.filter((c) => !parts.some((x) => x.path === c.path)).length;

  // ---- the cut, with undo ----
  const now = useRef(cut); now.current = cut;
  const change = (to, from = now.current) => { setPast((h) => [...h.slice(-60), from]); setNext([]); setCut(to); };
  const goTo = (c) => { stop(); setCut(c); const q = c.parts.find((x) => x.id === c.sel) || c.parts[0]; show(q, q.start); };
  const undo = () => { if (!past.length || busy) return; setNext((h) => [now.current, ...h]); setPast((h) => h.slice(0, -1)); goTo(past.at(-1)); };
  const redo = () => { if (!next.length || busy) return; setPast((h) => [...h, now.current]); setNext((h) => h.slice(1)); goTo(next[0]); };

  // ---- the picture: every clip has its own <video>, the chosen one shows ----
  const want = useRef({}); // where a video should go once it has caught up with the last jump
  const seek = (path, s) => { const v = vids.current[path]; if (!v) return; if (v.readyState < 1 || v.seeking) want.current[path] = s; else v.currentTime = s; };
  const caughtUp = (path) => { const s = want.current[path], v = vids.current[path]; if (s == null || !v) return; delete want.current[path]; if (Math.abs(v.currentTime - s) > 0.01) v.currentTime = s; };
  const show = (q, s) => { setT(s); seek(q.path, s); };
  const pick = (id, s) => { const q = now.current.parts.find((x) => x.id === id); if (!q) return; stop(); setCut((c) => ({ ...c, sel: id })); show(q, s ?? q.start); };
  const stop = useCallback(() => { setPlaying(false); Object.values(vids.current).forEach((v) => v?.pause()); }, []);
  const play = () => {
    if (!p) return;
    const end = k === parts.length - 1 && t >= p.end - 0.06, q = end ? parts[0] : p, at = end || t < p.start || t >= p.end - 0.02 ? q.start : t;
    if (end) setCut((c) => ({ ...c, sel: q.id }));
    const v = vids.current[q.path]; if (!v) return;
    if (Math.abs(v.currentTime - at) > 0.04) { delete want.current[q.path]; v.currentTime = at; }
    setT(at); setPlaying(true);
    v.play().catch(() => setPlaying(false));
  };
  // Playing: follows the video, and at the end of a part goes on with the next one.
  useEffect(() => {
    if (!playing) return undefined;
    let raf;
    const step = () => {
      raf = requestAnimationFrame(step);
      const c = now.current, j = c.parts.findIndex((x) => x.id === c.sel), q = c.parts[j], v = q && vids.current[q.path];
      if (!v || v.seeking) return;
      if (v.currentTime < q.end - 0.015 && !v.ended) { setT(v.currentTime); return; }
      const n = c.parts[j + 1];
      if (!n) { stop(); show(q, q.end); return; }
      const w = vids.current[n.path];
      if (!(w === v && Math.abs(n.start - v.currentTime) < 0.05)) { if (w !== v) v.pause(); w.currentTime = n.start; } // right after each other: just goes on
      if (w.paused) w.play().catch(() => {});
      now.current = { ...c, sel: n.id }; setCut(now.current); setT(n.start);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
  useEffect(() => {
    document.querySelectorAll('video').forEach((v) => { if (!root.current?.contains(v)) v.pause(); }); // the post behind it goes quiet
    const back = document.activeElement;
    root.current?.focus();
    return () => back?.focus?.({ preventScroll: true });
  }, []);

  // ---- pictures for the strip ----
  useEffect(() => {
    for (const c of clips) if (!frames[c.path]) api(`/api/items/${item.id}/frames/${c.i}`).then((r) => r?.frames && setFrames((f) => ({ ...f, [c.path]: r.frames }))).catch(() => {});
  }, [clips]);

  // The post's clips changed: a file added here joins the end, one taken off somewhere else leaves the cut.
  const known = useRef(new Set(clips.map((c) => c.path)));
  useEffect(() => {
    if (running(ve)) return;
    const added = clips.filter((c) => !known.current.has(c.path)), gone = parts.some((x) => !clipOf(x.path));
    known.current = new Set(clips.map((c) => c.path));
    if (!added.length && !gone) return;
    const list = [...parts.filter((x) => clipOf(x.path)), ...added.map((c) => newPart(c.path, 0, c.dur))];
    if (list.length) goTo({ parts: list, sel: added.length ? list.at(-1).id : list[0].id });
  }, [clips]);

  // ---- saving ----
  const was = useRef({ status: ve?.status, out: running(ve) ? ve.prev?.out : ve?.out });
  const [err, setErr] = useState(null);
  useEffect(() => {
    const before = was.current;
    if (running(ve)) { was.current = { ...before, status: 'running' }; return; }
    if (before.status !== 'running') return;
    was.current = { status: ve?.status, out: ve?.out };
    if (ve?.error) { setErr(ve.error); return; }
    if (ve?.status !== 'done' || ve.out === before.out) { toast('Stopped. Your post is as it was'); return; }
    toast('Your new clip is on the post', 'ok', undoEdit(item.id, toast, reload));
    onClose();
  }, [ve]);
  const can = changes(parts, clips);
  const save = async () => {
    stop(); setErr(null); setSending(true);
    try {
      await api(`/api/items/${item.id}/video/edit`, { method: 'POST', body: { parts: parts.map((x) => ({ i: clipOf(x.path).i, start: x.start, end: x.end })) } });
      was.current = { status: 'running', out: ve?.out };
      await reload();
    } catch (e) { setErr(e.message); }
    setSending(false);
  };
  const halt = () => api(`/api/items/${item.id}/video/stop`, { method: 'POST' }).then(() => reload()).catch((e) => toast(e.message, 'err'));

  // ---- leaving ----
  const ask = async () => {
    if (dirty && !busy && !(await dialog.confirm({ title: 'Discard this cut?', body: 'Your clips stay as they are.', ok: 'Discard', cancel: 'Keep editing', danger: true }))) return;
    onClose();
  };
  const leave = useRef(ask); leave.current = ask;
  useBack(true, () => { leave.current(); return !(dirty && !busy); });

  // ---- tools ----
  const split = () => {
    const r = splitAt(parts, p.id, t);
    if (!r) return toast('Move the line further into the part, then split', 'err');
    stop(); change({ parts: r.parts, sel: r.sel }); return null;
  };
  const drop = () => { const r = removePart(parts, p.id); if (r) { change(r); stop(); const q = r.parts.find((x) => x.id === r.sel); show(q, q.start); } };
  const edge = (side, to) => { const list = setEdge(parts, p.id, side, to, clip.dur), q = list[k]; if (q[side] !== p[side]) { stop(); change({ ...cut, parts: list }); } show(q, q[side]); };
  const nudge = (d) => { stop(); show(p, Math.max(p.start, Math.min(p.end, t + d))); };
  const add = (c) => { const q = newPart(c.path, 0, c.dur); setAdding(null); stop(); change({ parts: [...parts, q], sel: q.id }); show(q, 0); };
  const addFile = async (f) => {
    if (!f) return;
    setAdding(0);
    try { await sendFile(item.id, f, (pct) => setAdding(pct)); await reload(); } catch (e) { toast(e.message, 'err'); }
    setAdding(null);
  };

  // ---- keys: Space plays, S splits, I and O set the ends, ← → one frame, ⌘Z undoes ----
  const keys = useRef(null);
  keys.current = (e) => {
    if (document.querySelector('.dlg')) return;
    const typing = /^(input|select|textarea)$/i.test(e.target?.tagName || ''), cmd = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    if (trapTab(root.current, e)) return;
    if (typing) return;
    const go = (f) => { e.preventDefault(); e.stopImmediatePropagation(); f(); };
    if (e.key === 'Escape') return go(() => (adding === 'menu' ? setAdding(null) : ask()));
    if (busy || !p) { e.stopPropagation(); return; }
    if (cmd && key === 'z') return go(e.shiftKey ? redo : undo);
    if (cmd || e.altKey) return;
    if (document.activeElement?.matches?.('button:focus-visible') && (e.key === ' ' || e.key === 'Enter')) { e.stopPropagation(); return; }
    if (e.key === ' ') return go(playing ? stop : play);
    if (key === 's') return go(split);
    if (key === 'i') return go(() => edge('start', t));
    if (key === 'o') return go(() => edge('end', t));
    if (e.key === 'Delete' || e.key === 'Backspace') return go(drop);
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target?.closest?.('[role=slider], .trim-part')) return go(() => nudge((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : FRAME)));
    e.stopPropagation();
  };
  useEffect(() => { const f = (e) => keys.current(e); window.addEventListener('keydown', f, true); return () => window.removeEventListener('keydown', f, true); }, []);

  if (!p || !clip) return createPortal(<div className="trim" role="dialog" aria-modal="true" aria-label="Trim"><div className="trim-none"><p>HQ can’t read this clip’s length yet. If it’s still downloading from Drive, try again in a minute.</p><button className="btn" onClick={onClose}>Close</button></div></div>, document.body);

  const at = cutTime(parts, p.id, t);
  const splitOk = t - p.start >= MIN && p.end - t >= MIN;
  const pct = ve?.progress || 0;
  return createPortal(
    <div className="trim" role="dialog" aria-modal="true" aria-label="Trim" ref={root} tabIndex={-1} data-busy={busy || undefined}>
      <header className="trim-h">
        <button className="btn ghost" onClick={ask}>{busy ? 'Close' : 'Cancel'}</button>
        <b className="ellip">{clips.length > 1 ? 'Trim and join' : 'Trim'}</b>
        <button className="btn primary" disabled={busy} {...why(!can && 'Drag an end or split the clip first')} onClick={save}>Save</button>
      </header>

      <div className="trim-stage" onClick={() => !busy && (playing ? stop() : play())}>
        {clips.map((c) => (
          <video key={c.path} ref={(v) => { if (v) vids.current[c.path] = v; else delete vids.current[c.path]; }} className={c.path === p.path ? 'on' : ''} src={c.src} playsInline
            preload={c.path === p.path || parts.length > 1 ? 'auto' : 'metadata'} poster={c.m.thumb ? thumbSrc(c.m.thumb) : undefined}
            onLoadedMetadata={() => { if (want.current[c.path] == null) want.current[c.path] = c.path === p.path ? t : 0.01; caughtUp(c.path); }} onSeeked={() => caughtUp(c.path)} />
        ))}
        {!playing && !busy && <span className="trim-big" aria-hidden="true"><Icon name="Play" size={28} /></span>}
        {busy && (
          <div className="trim-busy" onClick={(e) => e.stopPropagation()} role="status">
            <Ring pct={pct} />
            <b>{ve?.step ? `${ve.step}…` : 'Making your clip…'}</b>
            <span>You can close this and keep working.</span>
            <button className="btn sm" onClick={halt} disabled={!running(ve)}>Stop</button>
          </div>
        )}
      </div>

      <div className="trim-time mono" aria-live="off"><b>{fmtTime(at)}</b> / {fmtTime(total)}</div>

      <Strip clip={clip} parts={parts} part={p} t={t} frames={frames[p.path]} disabled={busy}
        onScrub={(s, id) => { if (playing) stop(); if (id && id !== p.id) pick(id, s); else show(p, s); }}
        onEdge={(side, s) => { stop(); setCut((c) => ({ ...c, parts: setEdge(c.parts, p.id, side, s, clip.dur) })); show(p, s); }}
        onEdgeDone={(from) => { if (!same(from.parts, now.current.parts)) { setPast((h) => [...h.slice(-60), from]); setNext([]); } }}
        cut={now} nudge={(side, d) => edge(side, p[side] + d)} />

      {(parts.length > 1 || clips.length > 1) && (
        <Parts parts={parts} sel={p.id} frames={frames} clipOf={clipOf} disabled={busy} onPick={(id) => pick(id)}
          onMove={(id, to) => change({ parts: movePart(now.current.parts, id, to), sel: id })} />
      )}

      <div className="trim-tools">
        <div className="trim-side">
          <Tool icon="Undo2" label="Undo" title={keys('Undo (⌘Z)')} onClick={undo} disabled={busy || !past.length} />
          <Tool icon="Redo2" label="Redo" title={keys('Redo (⇧⌘Z)')} onClick={redo} disabled={busy || !next.length} />
        </div>
        <button className="trim-play" onClick={playing ? stop : play} disabled={busy} aria-label={playing ? 'Pause' : 'Play the cut'} title={playing ? 'Pause (Space)' : 'Play the cut (Space)'}><Icon name={playing ? 'Pause' : 'Play'} size={22} /></button>
        <div className="trim-side r">
          <Tool icon="Scissors" label="Split" title="Split at the line (S)" onClick={split} disabled={busy} reason={!splitOk && 'Move the line into the part first'} />
          <Tool icon="Trash2" label="Delete" title="Delete this part (⌫)" onClick={drop} disabled={busy} reason={parts.length < 2 && 'This is the only part. Split it first'} />
          <span className="trim-add">
            <Tool icon="Plus" label={typeof adding === 'number' ? `${adding}%` : 'Add'} title="Add a clip to the end" onClick={() => (clips.length > 1 || parts.length > 1 ? setAdding(adding === 'menu' ? null : 'menu') : fileRef.current.click())} disabled={busy || typeof adding === 'number'} expanded={adding === 'menu'} />
            {adding === 'menu' && <>
              <div className="trim-shade" onClick={() => setAdding(null)} />
              <div className="menu" role="menu">
                {clips.map((c, j) => <button key={c.path} role="menuitem" onClick={() => add(c)}>{c.m.thumb ? <img src={thumbSrc(c.m.thumb)} alt="" /> : <Icon name="Film" size={16} />}<span className="ellip">Clip {j + 1}</span><span className="mono faint">{fmtTime(c.dur)}</span></button>)}
                <div className="sep" />
                <button role="menuitem" onClick={() => { setAdding(null); fileRef.current.click(); }}><Icon name="Upload" size={16} />Another video…</button>
              </div>
            </>}
          </span>
          <input ref={fileRef} type="file" accept="video/*,.mov,.mp4,.m4v" hidden onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f && !isVideo(f)) toast('Pick a video file', 'err'); else addFile(f); }} />
        </div>
      </div>

      <p className={`trim-note ${err ? 'bad' : ''}`} role={err ? 'alert' : undefined}>
        {err ? <><Icon name="CircleAlert" size={14} />{err}</>
          : unused ? `${unused} clip${unused > 1 ? 's aren’t' : ' isn’t'} in this cut and stay${unused > 1 ? '' : 's'} on the post as ${unused > 1 ? 'they are' : 'it is'}`
            : dirty ? 'Your original clips are kept. You can put them back any time' : 'Drag the ends to trim. To cut out the middle, split twice and delete the part between'}
      </p>
    </div>, document.body);
}

const Tool = ({ icon, label, title, onClick, disabled, reason, expanded }) => (
  <button className="trim-tool" onClick={onClick} disabled={disabled} title={title} aria-expanded={expanded} {...why(reason)}><Icon name={icon} size={18} /><span>{label}</span></button>
);
const Ring = ({ pct }) => (
  <svg className="trim-ring" viewBox="0 0 44 44" width="56" height="56" role="img" aria-label={`${pct}% done`}>
    <circle cx="22" cy="22" r="19" /><circle className="on" cx="22" cy="22" r="19" pathLength="100" strokeDasharray={`${Math.max(2, pct)} 100`} />
    <text x="22" y="22" textAnchor="middle" dominantBaseline="central">{pct}%</text>
  </svg>
);

// The chosen part's whole clip as pictures. Bright = in the cut. Drag an end to trim; hold it still and the strip zooms
// in for a finer cut. A tap or a drag in the middle moves the line; a tap on another bright stretch picks that part.
function Strip({ clip, parts, part, t, frames, disabled, onScrub, onEdge, onEdgeDone, cut, nudge }) {
  const box = useRef(null);
  const [w, setW] = useState(0);
  const [win, setWin] = useState(null); // zoomed in: [from, to] in seconds
  const drag = useRef(null);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => setW(box.current?.clientWidth || 0));
    ro.observe(box.current); setW(box.current.clientWidth);
    return () => ro.disconnect();
  }, []);
  const [a, b] = win || [0, clip.dur], span = b - a || 1;
  const x = (s) => `${((s - a) / span) * 100}%`;
  const secAt = (cx) => { const r = box.current.getBoundingClientRect(); return a + ((cx - r.left) / r.width) * span; };
  const ratio = clip.m.w && clip.m.h ? clip.m.w / clip.m.h : 9 / 16;
  const tile = Math.max(26, 56 * ratio), tiles = Math.max(1, Math.ceil(w / tile));

  const hold = (cx, v) => {
    clearTimeout(drag.current.timer);
    drag.current.timer = setTimeout(() => { // held still: zoom in around the finger
      const d = drag.current; if (!d || d.zoomed) return;
      const len = Math.max(2, clip.dur / 10); if (len > span * 0.6) return;
      const r = box.current.getBoundingClientRect(), f = (cx - r.left) / r.width, from = Math.max(0, Math.min(clip.dur - len, v - f * len));
      Object.assign(d, { zoomed: true, x0: cx, v0: v, per: len / r.width }); setWin([from, from + len]);
      navigator.vibrate?.(8);
    }, 450);
  };
  const grab = (side) => (e) => {
    if (disabled || e.button) return;
    e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.focus({ preventScroll: true });
    drag.current = { side, x0: e.clientX, v0: part[side], per: span / box.current.getBoundingClientRect().width, from: cut.current, head: t };
    onEdge(side, part[side]); hold(e.clientX, part[side]);
  };
  const pull = (e) => {
    const d = drag.current; if (!d?.side) return;
    let v = d.v0 + (e.clientX - d.x0) * d.per;
    if (!d.zoomed && Math.abs(v - d.head) < 5 * d.per) v = d.head; // sticks to where the line was
    v = d.side === 'start' ? Math.max(0, Math.min(v, part.end - MIN)) : Math.min(clip.dur, Math.max(v, part.start + MIN));
    if (Math.abs(e.clientX - (d.last ?? d.x0)) > 3) { d.last = e.clientX; hold(e.clientX, v); }
    onEdge(d.side, v);
  };
  const drop = () => { const d = drag.current; if (!d?.side) return; clearTimeout(d.timer); drag.current = null; setWin(null); onEdgeDone(d.from); };
  const scrub = (e, start) => {
    const s = secAt(e.clientX), other = start && parts.find((q) => q.path === part.path && q.id !== part.id && s >= q.start && s <= q.end);
    if (other) { drag.current = null; onScrub(s, other.id); return; }
    onScrub(Math.max(part.start, Math.min(part.end, s)));
  };
  const inside = (s) => s >= a - 0.02 && s <= b + 0.02; // zoomed in, the other end is often out of sight
  const handle = (side) => inside(part[side]) && (
    <span className={`trim-end ${side}`} style={{ left: x(part[side]) }} role="slider" tabIndex={disabled ? -1 : 0} aria-label={side === 'start' ? 'Start of this part' : 'End of this part'}
      aria-valuemin={0} aria-valuemax={clip.dur} aria-valuenow={part[side]} aria-valuetext={fmtTime(part[side])}
      onPointerDown={grab(side)} onPointerMove={pull} onPointerUp={drop} onPointerCancel={drop}
      onKeyDown={(e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d && !disabled) { e.preventDefault(); nudge(side, d * (e.shiftKey ? 1 : 0.1)); } }}><i /></span>
  );
  return (
    <div className={`trim-strip ${win ? 'zoom' : ''}`} ref={box} data-off={disabled || undefined}
      onPointerDown={(e) => { if (disabled || e.button) return; drag.current = { scrub: true }; e.currentTarget.setPointerCapture(e.pointerId); scrub(e, true); }}
      onPointerMove={(e) => { if (drag.current?.scrub) scrub(e); }} onPointerUp={() => { if (drag.current?.scrub) drag.current = null; }} onPointerCancel={() => { if (drag.current?.scrub) drag.current = null; }}>
      <div className="trim-film">
        {Array.from({ length: tiles }, (_, j) => {
          const s = a + ((j + 0.5) / tiles) * span, f = frames?.reduce((m, q) => (Math.abs(q.sec - s) < Math.abs(m.sec - s) ? q : m));
          return f ? <img key={j} src={thumbSrc(f.thumb)} alt="" draggable={false} /> : clip.m.thumb ? <img key={j} className="soon" src={thumbSrc(clip.m.thumb)} alt="" draggable={false} /> : <span key={j} />;
        })}
      </div>
      <Shades parts={parts.filter((q) => q.path === part.path)} part={part} a={a} b={b} />
      <div className="trim-sel" style={{ left: x(Math.max(a, part.start)), width: `${(Math.max(0, Math.min(b, part.end) - Math.max(a, part.start)) / span) * 100}%` }} />
      <i className="trim-line" style={{ left: x(Math.max(part.start, Math.min(part.end, t))) }} />
      {handle('start')}{handle('end')}
    </div>
  );
}
// What isn't in the cut is dark.
function Shades({ parts, part, a, b }) {
  const span = b - a || 1, list = [...parts].sort((p, q) => p.start - q.start), out = [];
  let at = a;
  for (const p of list) { if (p.start > at) out.push([at, p.start]); at = Math.max(at, p.end); }
  if (at < b) out.push([at, b]);
  return <>
    {out.map(([s, e], j) => <i key={j} className="trim-shadow" style={{ left: `${((Math.max(s, a) - a) / span) * 100}%`, width: `${Math.max(0, ((Math.min(e, b) - Math.max(s, a)) / span) * 100)}%` }} />)}
    {list.filter((p) => p.id !== part.id && p.end > a && p.start < b).map((p) => <i key={p.id} className="trim-other" style={{ left: `${((p.start - a) / span) * 100}%`, width: `${((p.end - p.start) / span) * 100}%` }} />)}
  </>;
}

// The parts in the order they play. Drag one to move it (hold it first on a phone), or Option with ← →.
function Parts({ parts, sel, frames, clipOf, disabled, onPick, onMove }) {
  const row = useRef(null);
  const [lift, setLift] = useState(null); // { id, dx, to }
  const d = useRef(null);
  useEffect(() => { row.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }, [sel, parts.length]);
  useEffect(() => { // while a part is in hand, the row doesn't scroll away under the finger
    const el = row.current, f = (e) => { if (d.current?.up) e.preventDefault(); };
    el.addEventListener('touchmove', f, { passive: false });
    return () => el.removeEventListener('touchmove', f);
  }, []);
  const up = () => { d.current.up = true; setLift({ id: d.current.id, dx: 0, to: d.current.k }); navigator.vibrate?.(8); };
  const down = (id, k) => (e) => {
    if (disabled || e.button) return;
    const r = e.currentTarget.getBoundingClientRect();
    d.current = { id, k, x: e.clientX, w: r.width + 6, el: e.currentTarget, ptr: e.pointerId, touch: e.pointerType === 'touch' };
    if (d.current.touch && parts.length > 1) d.current.timer = setTimeout(up, 300);
  };
  const move = (e) => {
    const c = d.current; if (!c) return;
    const dx = e.clientX - c.x;
    if (!c.up) {
      if (Math.abs(dx) < 6) return;
      if (c.touch || parts.length < 2) { clearTimeout(c.timer); d.current = null; return; } // a swipe along the row
      up();
    }
    c.el.setPointerCapture?.(c.ptr);
    setLift({ id: c.id, dx, to: Math.max(0, Math.min(parts.length - 1, c.k + Math.round(dx / c.w))) });
  };
  const end = (ok) => () => {
    const c = d.current; d.current = null; if (!c) return;
    clearTimeout(c.timer); setLift(null);
    if (!c.up) { if (ok) onPick(c.id); } else if (ok && lift && lift.to !== c.k) onMove(c.id, lift.to);
  };
  return (
    <div className={`trim-parts ${lift ? 'lifting' : ''}`} ref={row} role="listbox" aria-label="Parts, in the order they play" aria-orientation="horizontal">
      {parts.map((p, k) => {
        const from = lift ? parts.findIndex((q) => q.id === lift.id) : -1, mine = lift?.id === p.id;
        const shift = !lift || mine ? 0 : k > from && k <= lift.to ? -1 : k < from && k >= lift.to ? 1 : 0;
        const f = frames[p.path]?.reduce((m, q) => (Math.abs(q.sec - p.start) < Math.abs(m.sec - p.start) ? q : m)), pic = f?.thumb || clipOf(p.path)?.m.thumb;
        return (
          <button key={p.id} className={`trim-part ${p.id === sel ? 'on' : ''} ${mine ? 'up' : ''}`} role="option" aria-selected={p.id === sel} disabled={disabled}
            aria-label={`Part ${k + 1} of ${parts.length}, ${(p.end - p.start).toFixed(1)} seconds`} title={parts.length > 1 ? 'Drag to move it' : undefined}
            style={{ transform: mine ? `translateX(${lift.dx}px) scale(1.06)` : shift ? `translateX(${shift * 70}px)` : undefined }}
            onPointerDown={down(p.id, k)} onPointerMove={move} onPointerUp={end(true)} onPointerCancel={end(false)} onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => { const s = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (s) { e.preventDefault(); if (e.altKey) onMove(p.id, k + s); else if (parts[k + s]) { onPick(parts[k + s].id); e.currentTarget.parentNode.children[k + s]?.focus(); } } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick(p.id); } }}>
            {pic ? <img src={thumbSrc(pic)} alt="" draggable={false} /> : null}<span className="mono">{(p.end - p.start).toFixed(1)}s</span>
          </button>
        );
      })}
    </div>
  );
}

// Under the clips and in Edit with Claude: a clip being made (with Stop), what went wrong, or what the last edit did
// with a way back to the clips from before it.
export function VideoEditNote({ item, reload, live }) {
  const toast = useToast();
  const dialog = useDialog();
  const [busy, setBusy] = useState(false);
  const ve = item.meta?.videoEdit;
  if (live || !ve) return null;
  if (running(ve)) {
    const pct = ve.progress || 0;
    return (
      <div className="ve-note run">
        <Icon name="Loader" size={14} className="spin" /><span className="grow">{ve.step ? `${ve.step}…` : `Making your new clip… ${pct}%`}</span>
        <button className="btn sm ghost" onClick={() => api(`/api/items/${item.id}/video/stop`, { method: 'POST' }).then(() => { toast('Stopped. Your post is as it was'); reload?.(); }).catch((e) => toast(e.message, 'err'))}>Stop</button>
        <i className="ve-note-bar" style={{ width: `${pct}%` }} />
      </div>
    );
  }
  const n = ve.parts?.length || 1;
  const restore = async () => {
    if (!(await dialog.confirm(ve.past ? { title: 'Undo the last edit?', body: 'The clips from before it come back. The edit before that one stays.', ok: 'Undo it' }
      : { title: 'Put back the original clips?', body: 'The edited clip moves to a _removed folder. Nothing is deleted.', ok: 'Put back' }))) return;
    setBusy(true);
    try { await api(`/api/items/${item.id}/video/restore`, { method: 'POST' }); toast('Your clips are back'); await reload?.(); }
    catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  const done = ve.status === 'done' && ve.from?.length;
  return <>
    {ve.error && <div className="ve-note bad" role="alert"><Icon name="CircleAlert" size={14} /><span className="grow">The last edit didn’t work, so nothing changed: {ve.error}</span></div>}
    {done && (
      <div className="ve-note">
        <Icon name={ve.what?.length ? 'Sparkles' : 'Scissors'} size={14} />
        <span className="grow">{ve.what?.length ? 'Edited with Claude' : n > 1 ? `Made from ${n} parts` : 'Trimmed'}{ve.coverGone ? '. The moment you picked as the cover was cut, so it’s the first frame now' : ''}</span>
        <button className="btn sm ghost" onClick={restore} disabled={busy}><Icon name="Undo2" size={14} />{ve.past ? 'Undo last edit' : 'Restore original'}{!ve.past && ve.from.length > 1 ? 's' : ''}</button>
      </div>
    )}
  </>;
}
