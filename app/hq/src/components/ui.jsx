import { Component, createContext, useContext, useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as Icons from '../lib/icons.js';
import { KINDS, STAGES, STAGE_PROGRESS, blocking } from '../lib/meta.js';
import { thumbSrc, dur, fmt } from '../lib/api.js';

export const Icon = ({ name, size = 16, strokeWidth = 1.5, ...p }) => {
  if (import.meta.env.DEV && name && !Icons[name]) console.warn(`Icon "${name}" is not in src/lib/icons.js`);
  const C = Icons[name] || Icons.Circle;
  return <C size={size} strokeWidth={strokeWidth} {...p} />;
};

// The signature: a thin line under every post, filled from Idea to Live.
export function ProgressLine({ stage, style }) {
  const p = STAGE_PROGRESS[stage] ?? 0;
  return <span className={`pline ${stage === 'published' ? 'live' : stage === 'failed' ? 'bad' : ''}`} style={style}><i style={{ width: `${p * 100}%` }} /></span>;
}

// Single goal ring, kept for the DM reply window.
export function MiniRing({ value, size = 18, stroke = 2, color = 'var(--text-2)' }) {
  const r = size / 2 - stroke / 2, c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} style={{ transform: 'rotate(-90deg)', flex: 'none' }}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity=".15" strokeWidth={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={`${c * Math.max(0, Math.min(1, value))} ${c}`} />
    </svg>
  );
}

export function Delta({ value, vs }) {
  if (value === null || value === undefined || !isFinite(value)) return null;
  const cls = Math.abs(value) < 0.005 ? '' : value > 0 ? 'up' : 'down';
  return <span className={`delta ${cls}`}>{value > 0 ? '+' : ''}{(value * 100).toFixed(Math.abs(value) < 0.1 ? 1 : 0)}%{vs ? ` vs ${vs}` : ''}</span>;
}

export function KindChip({ kind, sm }) {
  const k = KINDS[kind] || KINDS.post;
  return <span className={`chip ${sm ? 'sm' : ''}`}><Icon name={k.icon} size={12} />{k.label}</span>;
}
export function StageChip({ stage, sm }) {
  const s = STAGES[stage] || STAGES.idea;
  return <span className={`chip ${sm ? 'sm' : ''}`}><span className="dot" style={{ '--c': s.color }} />{s.label}</span>;
}
// One choice as a small button: a tap opens the device's own menu. options: [value, name in the menu, name on the button].
// The first option is "everything" (or the usual), so the button lights up only when it narrows something.
export function Pick({ label, value, options, onChange, base = options[0][0] }) {
  const cur = options.find(([k]) => k === value) || options[0];
  return (
    <label className={`pick ${cur[0] === base ? '' : 'on'}`} title={label}>
      <span>{cur[2] || cur[1]}</span><Icon name="ChevronDown" size={14} />
      <select aria-label={label} value={String(cur[0])} onChange={(e) => onChange(options.find(([k]) => String(k) === e.target.value)[0])}>
        {options.map(([k, l]) => <option key={k} value={String(k)}>{l}</option>)}
      </select>
    </label>
  );
}
export const TrialChip = ({ sm }) => <span className={`chip ${sm ? 'sm' : ''}`}><Icon name="FlaskConical" size={12} />Trial</span>;

export function Thumb({ src, kind, count, duration, trial, stage, style, className = '', children, onClick }) {
  const k = KINDS[kind];
  const s = thumbSrc(src);
  return (
    <div className={`thumb ${s ? '' : 'empty'} ${className}`} style={style} onClick={onClick}>
      {s ? <img src={s} alt="" loading="lazy" draggable={false} /> : <Icon name={k?.icon || 'Image'} size={20} />}
      {k && s && <span className="k"><Icon name={k.icon} size={12} /></span>}
      {count > 1 && <span className="n"><Icon name="Copy" size={10} />{count}</span>}
      {!count && duration ? <span className="n">{dur(duration)}</span> : null}
      {trial && <span className="t">Trial</span>}
      {stage && <ProgressLine stage={stage} />}
      {children}
    </div>
  );
}

export function Actor({ actor, size = '' }) {
  const glyph = { claude: 'C', owner: 'Y', instagram: null, facebook: null, youtube: null, linkedin_page: null, system: null }[actor];
  return (
    <span className={`av ${size}`} title={{ claude: 'Claude', owner: 'You', instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', linkedin_page: 'LinkedIn', system: 'HQ' }[actor] || 'HQ'}>
      {glyph || <Icon name={actor === 'instagram' ? 'Instagram' : actor === 'facebook' ? 'Facebook' : actor === 'youtube' ? 'Youtube' : actor === 'linkedin_page' ? 'Linkedin' : 'Circle'} size={12} />}
    </span>
  );
}

export function UserAv({ name = '?', size = '', src }) {
  return <span className={`av ${size}`}>{src ? <img src={src} alt="" /> : (name.replace(/[^a-z0-9]/gi, '')[0] || '?').toUpperCase()}</span>;
}

export function Empty({ icon = 'Inbox', title, sub, children }) {
  return (
    <div className="empty">
      <div className="ic"><Icon name={icon} size={20} /></div>
      {title && <b>{title}</b>}
      {sub && <div style={{ maxWidth: 340 }}>{sub}</div>}
      {children}
    </div>
  );
}

// Loading, or, if the request failed, what went wrong and a way to try again (never a spinner that never ends).
// children: extra buttons shown with "Try again" (e.g. Close, for a sheet that would otherwise trap you).
export function Loading({ error, retry, children }) {
  if (!error) return <div className="empty loading"><div className="ic"><Icon name="Loader" size={20} className="spin" /></div></div>;
  return (
    <Empty icon="CloudOff" title="Couldn't load this" sub={error.message || String(error)}>
      <div className="row-acts">
        {retry && <button className="btn" onClick={() => retry()}><Icon name="RotateCw" size={14} /> Try again</button>}
        {children}
      </div>
    </Empty>
  );
}

// A net around each screen, sheet and viewer: something that breaks says so in its own place, and the rest of HQ keeps
// working. `at` changes when you go somewhere else, which clears it. HQ writes what happened to its log.
export class Safe extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err: err || new Error('Unknown') }; }
  componentDidCatch(err, info) {
    const body = JSON.stringify({ at: location.hash, what: String(err?.message || err), where: String(info?.componentStack || err?.stack || '').trim().split('\n').slice(0, 6).map((l) => l.trim()).join(' < ') });
    fetch('/api/oops', { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => {});
  }
  componentDidUpdate(prev) { if (this.state.err && prev.at !== this.props.at) this.setState({ err: null }); }
  render() {
    if (!this.state.err) return this.props.children;
    const { over, onClose } = this.props;
    const card = (
      <Empty icon="TriangleAlert" title="This part of HQ stopped working" sub="Your posts are safe. Try it again, and if it stops again, tell Claude: HQ kept a note of what happened.">
        <div className="row-acts">
          <button className="btn" onClick={() => this.setState({ err: null })}><Icon name="RotateCw" size={14} /> Try again</button>
          {onClose ? <button className="btn ghost" onClick={onClose}>Close</button> : <button className="btn ghost" onClick={() => location.reload()}>Reload HQ</button>}
        </div>
      </Empty>
    );
    return over ? <div className="safe-over" role="alertdialog" aria-label="This part of HQ stopped working"><div className="card">{card}</div></div> : <div className="page" role="alert"><div className="card">{card}</div></div>;
  }
}

export const Num = ({ v }) => <>{fmt(v)}</>;

// A tile that opens something: clickable, and reachable with Tab, opened with Enter or Space.
// <div className="poster" {...tap(() => open(id))}>
export const tap = (fn) => ({
  role: 'button', tabIndex: 0, onClick: fn,
  onKeyDown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); fn(e); } },
});

// ---- small answers, given where you tapped ----
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const beat = (ms = 420) => new Promise((r) => { setTimeout(r, calm() ? 0 : ms); }); // long enough to see the check

// A check that draws itself.
export const Tick = ({ size = 16, color }) => (
  <svg className="tick" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color || 'currentColor'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12.5 9 17.5 20 6.5" pathLength="1" /></svg>
);
// A button's icon while it works: its own icon, a spinner only if it takes a moment, then the check.
export function StateIcon({ name, busy, done, size = 16 }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!busy) { setSlow(false); return undefined; }
    const t = setTimeout(() => setSlow(true), 250);
    return () => clearTimeout(t);
  }, [busy]);
  return done ? <Tick size={size} /> : busy && slow ? <Icon name="Loader" size={size} className="spin" /> : <Icon name={name} size={size} />;
}

export async function toClipboard(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement('textarea');
    t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(t); t.select();
    const ok = document.execCommand('copy'); t.remove();
    if (!ok) throw new Error('Could not copy');
  }
}
// Copy, answered in the button itself: a check and "Copied" for a moment, then back.
// get: the text, or a function that gives it (nothing back: there was nothing to copy, and it said so itself).
export function CopyBtn({ get, children, size = 14, className = 'btn sm', ...p }) {
  const toast = useToast();
  const [ok, setOk] = useState(false);
  const back = useRef(0);
  useEffect(() => () => clearTimeout(back.current), []);
  const copy = async () => {
    try {
      let text = typeof get === 'function' ? get() : get;
      if (text?.then) text = await text; // only when it has to be fetched: Safari wants the copy right in the tap
      if (!text) return;
      await toClipboard(text);
      clearTimeout(back.current); setOk(true);
      back.current = setTimeout(() => setOk(false), 1400);
    } catch { toast('Could not copy', 'err'); }
  };
  return (
    <button type="button" className={`${className} cp ${ok ? 'ok' : ''}`} onClick={copy} {...p} {...(ok && p['aria-label'] ? { 'aria-label': 'Copied' } : {})}>
      {ok ? <Tick size={size} /> : <Icon name="Copy" size={size} />}
      {children && <span className="cp-l" aria-live="polite"><span className={ok ? 'off' : ''}>{children}</span><span className={ok ? '' : 'off'}>Copied</span></span>}
    </button>
  );
}

// A number that rolls to its new value. At rest it is plain text.
export function Roll({ v }) {
  const text = String(v ?? '–');
  const was = useRef(text);
  const [from, setFrom] = useState(null);
  useLayoutEffect(() => {
    if (was.current === text) return undefined;
    const old = was.current;
    was.current = text;
    if (!/\d/.test(old) || !/\d/.test(text)) { setFrom(null); return undefined; } // "–" to a number: just show it
    setFrom(old);
    const t = setTimeout(() => setFrom(null), 460);
    return () => clearTimeout(t);
  }, [text]);
  if (from === null) return <>{text}</>;
  const up = parseFloat(text.replace(/,/g, '')) >= parseFloat(from.replace(/,/g, ''));
  return (
    <span className="roll" style={{ '--y': up ? 1 : -1 }}>
      {[...text].map((ch, k) => {
        const right = text.length - k, old = from[from.length - right] ?? '';
        return ch === old ? <span key={right}>{ch}</span>
          : <span key={right} className="rc" style={{ '--n': right - 1 }}><i className="in">{ch}</i><i className="out" aria-hidden="true">{old}</i></span>;
      })}
    </span>
  );
}

// A row that's finished folds shut and the list closes the gap. Gives back a way to open it again, for a save that failed.
export function foldAway(el) {
  if (!el?.animate || calm()) return () => {};
  const s = getComputedStyle(el), h = el.offsetHeight;
  const a = el.animate([
    { height: `${h}px`, minHeight: 0, opacity: 1, paddingTop: s.paddingTop, paddingBottom: s.paddingBottom, overflow: 'hidden' },
    { height: 0, minHeight: 0, opacity: 0, paddingTop: 0, paddingBottom: 0, overflow: 'hidden' },
  ], { duration: 220, easing: EASE, fill: 'forwards' });
  const back = () => a.cancel();
  setTimeout(back, 4000); // still on the list after all
  return back;
}

// On a touch screen the row inside slides left to finish it: the action stretches in behind it and turns green once
// letting go will do it. Let go sooner and it slides back.
export function Slide({ label, icon = 'Check', onDone, children }) {
  const box = useRef(null), from = useRef(null), slid = useRef(false);
  const put = (dx) => { const el = box.current; if (!el) return; el.style.setProperty('--dx', `${dx}px`); el.classList.toggle('far', -dx > el.offsetWidth * 0.3); };
  const start = (e) => { slid.current = false; const t = e.touches[0]; from.current = e.touches.length === 1 ? { x: t.clientX, y: t.clientY, dx: 0, on: false } : null; };
  const move = (e) => {
    const f = from.current;
    if (!f) return;
    const dx = e.touches[0].clientX - f.x, dy = e.touches[0].clientY - f.y;
    if (!f.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { from.current = null; return; } // that's a scroll
      if (dx > -10) return;
      f.on = true; slid.current = true; box.current.classList.add('go');
    }
    f.dx = Math.min(0, dx + 10);
    put(f.dx);
  };
  const end = (e) => {
    const f = from.current, el = box.current;
    from.current = null;
    if (!f?.on) return;
    el.classList.remove('go');
    if (e.type === 'touchcancel' || -f.dx <= el.offsetWidth * 0.3) { put(0); return; }
    put(-el.offsetWidth);
    Promise.resolve(onDone()).finally(() => setTimeout(() => put(0), 400)); // back in its place if it stays on the list
  };
  return (
    <div ref={box} className="sw" onTouchStart={start} onTouchMove={move} onTouchEnd={end} onTouchCancel={end}
      onClickCapture={(e) => { if (slid.current) { slid.current = false; e.preventDefault(); e.stopPropagation(); } }}>
      <span className="sw-act" aria-hidden="true"><Icon name={icon} size={18} />{label}</span>
      {children}
    </div>
  );
}

// A gray button says why. <button {...why(!text && 'Write it first')}>: with a reason it looks switched off, and hovering
// it, tabbing to it or tapping it shows the reason instead of doing anything (WhyTip, below). Plain `disabled` is for the
// moment something is under way.
export const why = (reason) => (reason ? { 'aria-disabled': true, 'aria-description': reason, 'data-why': reason, title: undefined } : {});
// What holds a post back, in one line: the first check that failed, and how many more there are.
export const whyBlocked = (checks) => { const b = blocking(checks || []); return b.length ? `${b[0].label}${b.length > 1 ? ` (and ${b.length - 1} more)` : ''}` : null; };
function WhyTip() {
  const [tip, setTip] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    let at = null, t = 0;
    const hide = () => { clearTimeout(t); if (at) { at = null; setTip(null); } };
    const show = (el, ms) => {
      clearTimeout(t); at = el;
      const r = el.getBoundingClientRect();
      setTip({ text: el.dataset.why, x: r.left + r.width / 2, top: r.top, bottom: r.bottom });
      if (ms) t = setTimeout(hide, ms);
    };
    const find = (e) => e.target.closest?.('[data-why]');
    const over = (e) => { if (e.pointerType === 'touch') return; const el = find(e); if (!el) hide(); else if (el !== at) show(el); };
    const press = (e) => { const el = find(e); if (el) { e.preventDefault(); e.stopImmediatePropagation(); show(el, 2800); } };
    const down = (e) => { if (at && find(e) !== at) hide(); };
    const focus = (e) => { const el = find(e); if (el?.matches(':focus-visible')) show(el); else if (el !== at) hide(); };
    const on = [['pointerover', over], ['click', press], ['pointerdown', down], ['focusin', focus], ['focusout', hide], ['input', hide], ['scroll', hide]];
    on.forEach(([k, f]) => document.addEventListener(k, f, true));
    window.addEventListener('hashchange', hide);
    return () => { on.forEach(([k, f]) => document.removeEventListener(k, f, true)); window.removeEventListener('hashchange', hide); clearTimeout(t); };
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !tip) return;
    const w = el.offsetWidth, h = el.offsetHeight, left = Math.max(8, Math.min(tip.x - w / 2, window.innerWidth - w - 8));
    const under = tip.top - h - 8 < 8;
    el.style.left = `${left}px`; el.style.top = `${under ? tip.bottom + 8 : tip.top - h - 8}px`;
    el.style.setProperty('--ax', `${tip.x - left}px`);
    el.classList.toggle('under', under);
  }, [tip]);
  return tip && <div className="whytip" ref={box} role="tooltip">{tip.text}</div>;
}

// ---- toasts ----
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);

// ---- dialogs: the app's own confirm and prompt (never the browser's pop-ups) ----
// const dialog = useDialog();
// if (!(await dialog.confirm({ title, body, ok: 'Delete', danger: true }))) return;
// const name = await dialog.prompt({ title, placeholder, value }); // null when cancelled
const DialogCtx = createContext({ confirm: async () => false, prompt: async () => null });
export const useDialog = () => useContext(DialogCtx);
function Dialog({ d, close }) {
  const [v, setV] = useState(d.value || '');
  const val = useRef(v);
  val.current = v;
  const inRef = useRef(null);
  const okRef = useRef(null);
  useEffect(() => {
    if (inRef.current) { inRef.current.focus(); inRef.current.select(); } else okRef.current?.focus();
    // Capture phase, so Escape and Enter answer the dialog and never reach the sheet or viewer underneath.
    const k = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(false); }
      else if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault(); e.stopImmediatePropagation();
        // Enter answers with the focused button (Cancel stays Cancel); from the field or anywhere else it means OK.
        const f = document.activeElement;
        const onCancel = f && f.tagName === 'BUTTON' && f !== okRef.current && f.closest('.dlg');
        close(!onCancel, val.current);
      }
      else if (e.key === 'Tab') { // keep focus inside the dialog
        const els = [...document.querySelectorAll('.dlg input, .dlg button')];
        if (!els.length) return;
        const i = els.indexOf(document.activeElement);
        const next = els[(i + (e.shiftKey ? -1 : 1) + els.length) % els.length];
        e.preventDefault(); e.stopImmediatePropagation(); next.focus();
      }
      else if (!inRef.current || document.activeElement !== inRef.current) e.stopImmediatePropagation(); // no app shortcuts behind the dialog
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  return (
    <>
      <div className="dlg-scrim" onClick={() => close(false)} />
      <div className="dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t" aria-describedby={d.body ? 'dlg-b' : undefined}>
        <b id="dlg-t">{d.title}</b>
        {d.body && <p id="dlg-b">{d.body}</p>}
        {d.kind === 'prompt' && <input ref={inRef} className="input" value={v} placeholder={d.placeholder || ''} onChange={(e) => setV(e.target.value)} />}
        <div className="dlg-acts">
          <button className="btn" onClick={() => close(false)}>{d.cancel || 'Cancel'}</button>
          <button ref={okRef} className={`btn ${d.danger ? 'dlg-danger' : 'primary'}`} {...why(d.kind === 'prompt' && !v.trim() && 'Type something first')} onClick={() => close(true, v)}>{d.ok || 'OK'}</button>
        </div>
      </div>
    </>
  );
}

export function ToastProvider({ children }) {
  const [list, setList] = useState([]);
  const [wide, setWide] = useState(false); // the pile is fanned out: pointer over it, tapped, or tabbed into
  const pile = useRef(null), over = useRef(false);
  const drop = useCallback((id) => {
    setList((l) => l.map((t) => (t.id === id ? { ...t, out: true } : t)));
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), 160);
  }, []);
  // toast(text, kind?, action?): action = { label: 'Undo', run: () => … } adds a button and keeps the toast up 6 s.
  // While the pointer is on them they stay.
  const push = useCallback((text, kind = 'ok', action = null) => {
    const id = Math.random();
    setList((l) => [...l, { id, text, kind, action }]);
    const end = () => (over.current ? setTimeout(end, 1200) : drop(id));
    setTimeout(end, kind === 'err' || action ? 6000 : 2800);
  }, [drop]);
  const act = (t) => { drop(t.id); t.action.run(); };
  const up = list.filter((t) => !t.out);
  useLayoutEffect(() => {
    if (up.length < 2) { setWide(false); if (!up.length) over.current = false; }
    const els = [...(pile.current?.querySelectorAll('.toast:not(.out)') || [])], front = els.at(-1);
    if (!front) return;
    pile.current.style.setProperty('--w', `${front.offsetWidth}px`); pile.current.style.setProperty('--h', `${front.offsetHeight}px`);
    let y = 0;
    for (const el of els.reverse()) { el.style.setProperty('--up', `${-y}px`); y += el.offsetHeight + 8; }
  }, [list, wide]);
  // Asked of the page, not of the toasts: one that goes away under the pointer never says the pointer left.
  const many = up.length > 1;
  useEffect(() => {
    const see = (on) => { if (over.current !== on) { over.current = on; setWide(on && many); } };
    const move = (e) => { if (e.pointerType === 'mouse') see(!!pile.current?.contains(e.target)); };
    const gone = () => see(false);
    const away = (e) => { if (!pile.current?.contains(e.target)) setWide(false); }; // a tap anywhere else closes the fan
    if (over.current) setWide(many); // another one arrived while you're on them
    document.addEventListener('pointerover', move); document.addEventListener('pointerdown', away, true); document.documentElement.addEventListener('mouseleave', gone);
    return () => { document.removeEventListener('pointerover', move); document.removeEventListener('pointerdown', away, true); document.documentElement.removeEventListener('mouseleave', gone); };
  }, [many]);
  const [dlg, setDlg] = useState(null);
  const open = useCallback((kind, o) => new Promise((resolve) => setDlg({ ...(typeof o === 'string' ? { title: o } : o), kind, resolve, key: Math.random() })), []);
  const dialogs = useMemo(() => ({ confirm: (o) => open('confirm', o), prompt: (o) => open('prompt', o) }), [open]);
  const close = (ok, value) => {
    setDlg((d) => {
      if (d) d.resolve(d.kind === 'prompt' ? (ok && String(value || '').trim() ? String(value).trim() : null) : !!ok);
      return null;
    });
  };
  return (
    <ToastCtx.Provider value={push}>
    <DialogCtx.Provider value={dialogs}>
      {children}
      {dlg && <Dialog key={dlg.key} d={dlg} close={close} />}
      <WhyTip />
      <div className={`toasts ${wide ? 'wide' : ''}`} role="status" aria-live="polite" ref={pile}
        onFocus={() => setWide(many)} onBlur={() => !over.current && setWide(false)}>
        {list.map((t) => {
          const d = up.filter((x) => x !== t && list.indexOf(x) > list.indexOf(t)).length; // how many newer ones are in front of it
          return (
          <div className={`toast ${t.out ? 'out' : d ? 'back' : ''} ${d > 2 ? 'deep' : ''}`} key={t.id} style={{ '--d': t.out ? 0 : d }} onClick={() => !over.current && setWide((w) => !w && many)}>
            {t.kind === 'err' ? <Icon name="CircleX" size={16} color="var(--bad)" /> : <Tick size={16} color="var(--text-2)" />}
            <span>{t.text}</span>
            {t.action && <button className="toast-act" onClick={(e) => { e.stopPropagation(); act(t); }}>{t.action.label}</button>}
          </div>
          );
        })}
      </div>
    </DialogCtx.Provider>
    </ToastCtx.Provider>
  );
}

// In the place of a video or photo that won't open, so a black box never leaves you guessing.
export const Shut = ({ m }) => <div className="shut" role="note"><Icon name="CircleX" size={24} /><b>This {m.type === 'video' ? 'video' : 'photo'} won’t open</b><span>{m.type === 'video' ? 'Film it again, or add the file again.' : 'Add the file again.'}</span></div>;
