// Edit text on a carousel slide (post viewer → Edit text), full screen like Trim. The slide's own page sits in a frame:
// tap a text to pick it, drag it anywhere (arrow keys nudge, Shift for bigger steps), change its words or its size, or
// delete it. Save draws the slide again on the post and in its Drive folder (server/slidepages.js).
// A two-language carousel: the English slide opens here (slot t<index>), and Save puts every move, size and delete on
// the other language's slide too, so only the English version needs editing.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, useToast, useDialog, why } from './ui.jsx';
import { api } from '../lib/api.js';
import { useBack } from '../lib/back.js';
import { trapTab } from '../lib/trap.js';
import '../styles/trim.css';
import '../styles/slide.css';
import { keys } from '../lib/keys.js';

const W = 1080;
export default function SlideEditor({ id, index, slot, lang, also, page, edit, ratio, onClose, onSaved }) {
  const toast = useToast();
  const dialog = useDialog();
  const root = useRef(null), stage = useRef(null), frame = useRef(null), side = useRef(null);
  const H = Math.round(W / (ratio || 0.8));
  const [scale, setScale] = useState(0.3);
  const [list, setList] = useState(null); // [{ i, text, text0, editable, off }]
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [B, setB] = useState(() => edit?.blocks || {}); // { i: { dx, dy, scale, text, hidden } }
  const now = useRef(B);
  const [past, setPast] = useState([]);
  const [next, setNext] = useState([]);
  const [sel, setSel] = useState(null);
  const [mid, setMid] = useState(false); // the text in hand sits in the middle of the slide
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const drag = useRef(null);
  const src = useRef(`/cardpages/${id}/${slot ?? index}/${page}?o=${encodeURIComponent(JSON.stringify({ blocks: edit?.blocks || {} }))}`).current;
  const win = () => frame.current?.contentWindow;

  // What Save sends: only what differs from the slide as it was made.
  const payload = (b) => {
    const out = {};
    for (const [k, e] of Object.entries(b)) {
      const o = {};
      if (e.dx) o.dx = Math.round(e.dx);
      if (e.dy) o.dy = Math.round(e.dy);
      if (e.scale && Math.abs(e.scale - 1) > 0.005) o.scale = e.scale;
      if (typeof e.text === 'string' && e.text !== list?.[k]?.text0) o.text = e.text;
      if (e.hidden) o.hidden = true;
      if (Object.keys(o).length) out[k] = o;
    }
    return out;
  };
  const mine = payload(B);
  const dirty = !!list && JSON.stringify(mine) !== JSON.stringify(payload(edit?.blocks || {}));

  // ---- changes, with undo ----
  const redraw = useRef(null);
  const live = (b, ms = 120) => { clearTimeout(redraw.current); redraw.current = setTimeout(() => win()?.hqEdit?.({ blocks: payload(b) })?.then(() => { settle(b); tick((x) => x + 1); }), ms); };
  // Bigger or longer words can push a moved text over the edge: it's pulled back on, as part of the same change, and goes
  // back to where it was put when the words get smaller again (home).
  const home = useRef({});
  const settle = (b) => {
    if (b !== now.current) return; // changed again meanwhile: the next redraw looks
    const into = (a, z, max) => (z - a > max ? 0 : a < 0 ? -a : z > max ? max - z : 0);
    let to = null;
    for (const [i, e] of Object.entries(b)) {
      const r = !e.hidden && (e.dx || e.dy) && win()?.hqRect(i), h = home.current[i] || { dx: e.dx || 0, dy: e.dy || 0 };
      if (!r) continue;
      const x = h.dx - (e.dx || 0), y = h.dy - (e.dy || 0);
      const dx = Math.round(h.dx + into(r.left + x, r.right + x, W)), dy = Math.round(h.dy + into(r.top + y, r.bottom + y, H));
      if (dx === (e.dx || 0) && dy === (e.dy || 0)) continue;
      home.current[i] = h; to = { ...(to || b), [i]: { ...e, dx, dy } }; win().hqMove(i, dx, dy);
    }
    if (to) put(to, false);
  };
  useEffect(() => () => clearTimeout(redraw.current), []);
  const last = useRef({});
  const keep = (key) => { // typing and size changes in one go are one step back
    const t = Date.now(), same = last.current.key === key && (key.startsWith('drag') || t - last.current.at < 900);
    last.current = { key, at: t };
    if (same) return;
    home.current = {};
    const b = now.current; setPast((h) => [...h.slice(-60), b]); setNext([]);
  };
  const put = (b, draw = true) => { now.current = b; setB(b); if (draw) live(b); };
  const setBlock = (i, patch, key, draw = true) => { keep(key); put({ ...now.current, [i]: { ...(now.current[i] || {}), ...patch } }, draw); };
  const undo = () => { if (!past.length || busy) return; const b = now.current; setNext((h) => [b, ...h]); setPast((h) => h.slice(0, -1)); last.current = {}; home.current = {}; put(past.at(-1)); };
  const redo = () => { if (!next.length || busy) return; const b = now.current; setPast((h) => [...h, b]); setNext((h) => h.slice(1)); last.current = {}; home.current = {}; put(next[0]); };

  // ---- the slide in its frame ----
  useLayoutEffect(() => {
    const fit = () => { const el = stage.current; if (el) setScale(Math.max(0.1, Math.min(el.clientWidth / W, el.clientHeight / H))); };
    const ro = new ResizeObserver(fit);
    ro.observe(stage.current); fit();
    return () => ro.disconnect();
  }, [H]);
  useEffect(() => { // ready once its fonts are in; a page that isn't there says so instead of loading for ever
    setFailed(false);
    let n = 0;
    const t = setInterval(() => {
      let ok = false;
      try { ok = !!(frame.current?.contentDocument?.body?.dataset.ready && win()?.hqBlocks); } catch { /* not ours */ }
      if (ok) { clearInterval(t); setList(win().hqBlocks()); } else if (++n > 120) { clearInterval(t); setFailed(true); }
    }, 100);
    return () => clearInterval(t);
  }, [tries]);

  // Keep a text on the slide, and let it settle in the middle when it's close.
  const moveTo = (i, dx, dy, key, snap) => {
    const r = win()?.hqRect(i), e = now.current[i] || {};
    let middle = false;
    if (r) {
      const L = r.left - (e.dx || 0), R = r.right - (e.dx || 0), T = r.top - (e.dy || 0), D = r.bottom - (e.dy || 0);
      if (snap) { const off = (L + R) / 2 + dx - W / 2; if (Math.abs(off) < 12) { dx -= off; middle = true; } }
      dx = Math.round(Math.min(Math.max(dx, -L), W - R)); dy = Math.round(Math.min(Math.max(dy, -T), H - D));
    }
    if (snap) setMid(middle);
    if (dx === (e.dx || 0) && dy === (e.dy || 0)) return;
    win()?.hqMove(i, dx, dy); setBlock(i, { dx, dy }, key, false);
  };
  const at = (e) => { const r = e.currentTarget.getBoundingClientRect(); return [(e.clientX - r.left) / scale, (e.clientY - r.top) / scale]; };
  useEffect(() => { side.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  useEffect(() => { const back = document.activeElement; root.current?.focus(); return () => back?.focus?.({ preventScroll: true }); }, []);

  // ---- leaving and saving ----
  const ask = async () => {
    if (busy) return;
    if (dirty && !(await dialog.confirm({ title: 'Discard your changes?', body: 'The slide stays as it was.', ok: 'Discard', cancel: 'Keep editing', danger: true }))) return;
    onClose();
  };
  const leave = useRef(ask); leave.current = ask;
  useBack(true, () => { leave.current(); return !(dirty || busy); });
  const save = async () => {
    setBusy(true);
    try {
      const r = await api(`/api/items/${id}/slides/${index}/edit`, { method: 'POST', body: { blocks: payload(now.current) } });
      toast(`Slide ${r.slide} saved${r.both ? ` in ${r.both.join(' and ')}` : ''}${r.words ? `. Claude writes the new ${r.both[1]} words` : ''}${r.warn ? `. ${r.warn}` : ''}`);
      onSaved();
    } catch (e) { toast(e.message, 'err'); setBusy(false); }
  };

  const keys = useRef(null);
  keys.current = (e) => {
    if (document.querySelector('.dlg') || trapTab(root.current, e)) return;
    const typing = /^(TEXTAREA|INPUT)$/.test(e.target?.tagName || ''), cmd = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    const go = (f) => { e.preventDefault(); e.stopImmediatePropagation(); f(); };
    if (e.key === 'Escape') return go(() => (typing ? e.target.blur() : ask()));
    if (cmd && key === 's') return go(() => dirty && !busy && save());
    if (typing || busy) { e.stopPropagation(); return; }
    if (cmd && key === 'z') return go(e.shiftKey ? redo : undo);
    const k = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key], cur = now.current[sel] || {};
    if (k && sel != null) return go(() => moveTo(sel, (cur.dx || 0) + k[0] * (e.shiftKey ? 40 : 4), (cur.dy || 0) + k[1] * (e.shiftKey ? 40 : 4), `nudge-${sel}`));
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel != null && !cur.hidden) return go(() => setBlock(sel, { hidden: true }, `del-${sel}-${Date.now()}`));
    e.stopPropagation();
  };
  useEffect(() => { const f = (e) => keys.current(e); window.addEventListener('keydown', f, true); return () => window.removeEventListener('keydown', f, true); }, []);

  const rect = sel != null && !B[sel]?.hidden ? win()?.hqRect?.(sel) : null;
  const name = (b) => (B[b.i]?.text ?? b.text0 ?? '').split('\n').filter(Boolean).join(' ') || 'Empty text';
  const shown = list?.filter((b) => !b.off) || []; // an empty label, handle or page number stays out of the list
  const sized = (i, v, key) => setBlock(i, { scale: Math.round(Math.max(0.4, Math.min(2.5, v)) * 100) / 100 }, key);
  const touch = window.matchMedia?.('(hover: none)').matches;

  return createPortal(
    <div className="sle" role="dialog" aria-modal="true" aria-label={`Edit the text on slide ${index + 1}`} ref={root} tabIndex={-1}>
      <header className="trim-h">
        <button className="btn ghost" onClick={ask} disabled={busy}>Cancel</button>
        <b className="ellip">Slide {index + 1}{lang ? ` · ${lang}` : ''}</b>
        <button className="btn primary" onClick={save} disabled={busy} {...why(!busy && !dirty && 'Change something on the slide first')}>{busy ? <><Icon name="Loader" size={16} className="spin" />Saving</> : 'Save'}</button>
      </header>

      <div className="sle-stage" onPointerDown={(e) => e.target === e.currentTarget && setSel(null)}>
        <div className="sle-fit" ref={stage} onPointerDown={(e) => e.target === e.currentTarget && setSel(null)}>
          <div className="sle-slide" style={{ width: W * scale, height: H * scale }} data-busy={busy || undefined}>
            <iframe key={tries} ref={frame} src={src} title={`Slide ${index + 1}`} tabIndex={-1} style={{ width: W, height: H, transform: `scale(${scale})` }} />
            <div className="sle-grab"
              onPointerDown={(e) => {
                if (!list || busy || e.button) return;
                const [x, y] = at(e), i = win()?.hqAt(x, y);
                if (document.activeElement?.tagName === 'TEXTAREA') document.activeElement.blur();
                if (i == null || i < 0) { setSel(null); return; }
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { x, y, i, again: sel === i, dx: now.current[i]?.dx || 0, dy: now.current[i]?.dy || 0, key: `drag-${Date.now()}` };
                setSel(i);
              }}
              onPointerMove={(e) => {
                const d = drag.current; if (!d) return;
                const [x, y] = at(e);
                if (!d.going && Math.hypot(x - d.x, y - d.y) * scale < 4) return; // a tap, not a drag
                d.going = true; moveTo(d.i, d.dx + x - d.x, d.dy + y - d.y, d.key, true);
              }}
              onPointerUp={() => { const d = drag.current; drag.current = null; setMid(false); if (d && !d.going && d.again) side.current?.querySelector('.on textarea')?.focus(); }}
              onPointerCancel={() => { drag.current = null; setMid(false); }} />
            {mid && <i className="sle-mid" />}
            {rect && <div className="sle-sel" style={{ left: rect.left * scale - 5, top: rect.top * scale - 5, width: (rect.right - rect.left) * scale + 10, height: (rect.bottom - rect.top) * scale + 10 }} />}
            {!list && <div className="sle-wait">{failed ? <><span>This slide didn’t load.</span><button className="btn sm" onClick={() => setTries((n) => n + 1)}>Try again</button></> : <Icon name="Loader" size={20} className="spin" />}</div>}
          </div>
        </div>
      </div>

      <aside className={`sle-side ${sel != null ? 'has' : ''}`} ref={side}>
        <div className="sle-tools">
          <button className="trim-tool" onClick={undo} disabled={busy || !past.length} title={keys('Undo (⌘Z)')}><Icon name="Undo2" size={18} /><span>Undo</span></button>
          <button className="trim-tool" onClick={redo} disabled={busy || !next.length} title={keys('Redo (⇧⌘Z)')}><Icon name="Redo2" size={18} /><span>Redo</span></button>
          <span className="grow" />
          {Object.keys(mine).length > 0 && <button className="trim-tool" onClick={() => { keep(`reset-${Date.now()}`); put({}); }} disabled={busy} title="Every text back to how Claude made it"><span>Reset all</span></button>}
          {sel != null && <button className="trim-tool sle-back" onClick={() => setSel(null)}><span>Done</span></button>}
        </div>
        <p className="sle-hint">{touch ? 'Tap any text to change it, or drag it to move it.' : 'Click any text to change it, or drag it to move it. Arrow keys nudge it.'}</p>
        <div className="sle-list">
          {shown.map((b) => {
            const e = B[b.i] || {}, on = sel === b.i, changed = !!mine[b.i];
            if (!on) return <button key={b.i} className={`sle-row ${e.hidden ? 'gone' : ''}`} onClick={() => setSel(b.i)} disabled={busy}><span className="ellip">{name(b)}</span>{changed && <span className="sle-dot">{e.hidden ? 'Deleted' : 'Changed'}</span>}</button>;
            return (
              <div key={b.i} className="sle-box on">
                {b.editable
                  ? <textarea className="textarea" aria-label="The words" rows={Math.min(6, Math.max(2, (e.text ?? b.text0).split('\n').length))} value={e.text ?? b.text0} disabled={busy || e.hidden} onChange={(ev) => setBlock(b.i, { text: ev.target.value }, `text-${b.i}`)} />
                  : <p className="sle-fixed">{name(b)}<span>These words have more than one style in them. Ask Claude to change them.</span></p>}
                <div className="sle-size">
                  <span>Size</span>
                  <button className="btn sm ghost icon" onClick={() => sized(b.i, (e.scale || 1) - 0.05, `size-${b.i}`)} disabled={busy || e.hidden} aria-label="Smaller"><Icon name="Minus" size={16} /></button>
                  <input className="range" type="range" min={0.5} max={1.8} step={0.01} value={e.scale || 1} disabled={busy || e.hidden} aria-label="Size" aria-valuetext={`${Math.round((e.scale || 1) * 100)}%`} onChange={(ev) => sized(b.i, +ev.target.value, `size-${b.i}`)} />
                  <button className="btn sm ghost icon" onClick={() => sized(b.i, (e.scale || 1) + 0.05, `size-${b.i}`)} disabled={busy || e.hidden} aria-label="Bigger"><Icon name="Plus" size={16} /></button>
                  <span className="mono">{Math.round((e.scale || 1) * 100)}%</span>
                </div>
                <div className="sle-acts">
                  <button className="btn sm ghost" onClick={() => setBlock(b.i, { hidden: !e.hidden }, `del-${b.i}-${Date.now()}`)} disabled={busy}><Icon name={e.hidden ? 'Undo2' : 'Trash2'} size={14} />{e.hidden ? 'Bring it back' : 'Delete'}</button>
                  {changed && !e.hidden && <button className="btn sm ghost" onClick={() => { keep(`back-${Date.now()}`); const n = { ...now.current }; delete n[b.i]; put(n); }} disabled={busy}>Reset this text</button>}
                </div>
              </div>
            );
          })}
          {also && list && <p className="sle-also"><Icon name="Languages" size={14} />Moves, sizes and deletes go on the {also} slide too. New words change the {lang} only, and Claude writes the {also}.</p>}
        </div>
      </aside>
    </div>, document.body);
}
