import { useRef, useState } from 'react';
import { Icon, Empty, Loading, ProgressLine, Tick, useToast, useDialog, why } from '../components/ui.jsx';
import { spaces } from '../components/SpaceSwitch.jsx';
import { KINDS } from '../lib/meta.js';
import { PLATFORM } from '../lib/platforms.js';
import { STUDY } from '../lib/rules.js';
import { api, useLive, coverOf, thumbSrc, niceTitle } from '../lib/api.js';
import '../styles/plan.css';

// The planner's settings: posting slots and weekly goals, how each account posts, saved sets,
// signatures, UTM domains, your own dates. Plus evergreen posts to run again and the best-time research.
// What's on screen is always what HQ has; a row keeps its own draft only while it's being edited, and saves only that.
// There is no Library tab any more: Settings (views/Settings.jsx) shows these sections, a few per settings page,
// through `only` (slots, accounts, sets, sig, dates, links, times, evergreen).
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDER = [1, 2, 3, 4, 5, 6, 0]; // Monday first
const TIME = /^\d{2}:\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, '0');
const clockHM = (t = '') => { const [h, m] = String(t).split(':').map(Number); return Number.isFinite(h) ? `${((h + 11) % 12) + 1}:${pad(m || 0)} ${h < 12 ? 'AM' : 'PM'}` : t; };
const dateLabel = (s) => (s ? new Date(`${s}T00:00:00`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const pLabel = (p) => PLATFORM[p]?.label || { linkedin_page: 'LinkedIn page', google: 'Google Business' }[p] || p;
const pIcon = (p) => PLATFORM[p]?.icon || { linkedin_page: 'Linkedin', google: 'MapPin' }[p] || 'Circle';
const sortSlots = (list) => [...list].sort((a, b) => ((a.d + 6) % 7) - ((b.d + 6) % 7) || String(a.t).localeCompare(String(b.t)));
const rid = () => Math.random().toString(36).slice(2, 12);

// A text box that saves when you leave it, and only when it changed. Escape puts back what was there.
function Field({ value, onSave, area, className = '', ...rest }) {
  const [draft, setDraft] = useState(null); // null: not being edited, shows what HQ has
  const El = area ? 'textarea' : 'input';
  const done = async () => { if (draft === null) return; if (draft !== value) await onSave(draft); setDraft(null); };
  return <El className={`${area ? 'textarea' : 'input'} ${className}`} value={draft ?? value} onChange={(e) => setDraft(e.target.value)} onBlur={done}
    onKeyDown={(e) => { if (e.key === 'Escape' && draft !== null) { e.stopPropagation(); setDraft(null); } else if (e.key === 'Enter' && !area) e.currentTarget.blur(); }} {...rest} />;
}
// − 5 +
function Stepper({ value, min = 0, max = 28, label, onSave }) {
  const [n, setN] = useState(null);
  const t = useRef(null), v = n ?? value ?? 0;
  const go = (d) => {
    const next = Math.max(min, Math.min(max, v + d)); setN(next); clearTimeout(t.current);
    t.current = setTimeout(async () => { await onSave(next); setN(null); }, 500); // a few quick taps save once
  };
  return (
    <span className="stepn" role="group" aria-label={label}>
      <button onClick={() => go(-1)} disabled={v <= min} aria-label="One fewer"><Icon name="Minus" size={14} /></button>
      <b aria-live="polite">{v}</b>
      <button onClick={() => go(1)} disabled={v >= max} aria-label="One more"><Icon name="Plus" size={14} /></button>
    </span>
  );
}

// A space's posting times as a week: a tap on a time changes it, + adds one to that day.
function Week({ list, label, onSave }) {
  const toast = useToast();
  const [open, setOpen] = useState(null); // { d, was: the time being changed or null, t }
  const box = useRef(null);
  const same = (x, d, t) => x.d === d && x.t === t;
  const commit = async () => {
    const o = open; if (!o) return;
    setOpen(null);
    if (!TIME.test(o.t) || o.t === o.was) return;
    if (list.some((x) => same(x, o.d, o.t))) { toast(`${DAYS[o.d]} already has ${clockHM(o.t)}`, 'err'); return; }
    await onSave(sortSlots([...list.filter((x) => !(o.was && same(x, o.d, o.was))), { d: o.d, t: o.t }]));
  };
  const drop = async () => {
    const o = open; setOpen(null);
    if (!o.was) return;
    await onSave(list.filter((x) => !same(x, o.d, o.was)));
    toast(`${DAYS[o.d]} ${clockHM(o.was)} removed`, 'ok', { label: 'Undo', run: () => onSave(list) });
  };
  const edit = (
    <span className="wk-edit" ref={box} onBlur={(e) => { if (!box.current?.contains(e.relatedTarget)) commit(); }}>
      <input className="input" type="time" autoFocus aria-label="Time" value={open?.t || ''} onChange={(e) => setOpen((o) => ({ ...o, t: e.target.value }))}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape') { e.stopPropagation(); setOpen(null); } }} />
      <button className="btn primary sm icon" onClick={commit} aria-label="Save this time"><Icon name="Check" size={14} /></button>
      <button className="btn ghost sm icon" onClick={drop} aria-label={open?.was ? 'Remove this time' : 'Cancel'}><Icon name={open?.was ? 'Trash2' : 'X'} size={14} /></button>
    </span>
  );
  return (
    <div className="wk" role="group" aria-label={`Posting times for ${label}`}>
      {ORDER.map((d) => {
        const times = list.filter((x) => x.d === d).sort((a, b) => a.t.localeCompare(b.t));
        return (
          <div className="wk-day" key={d}>
            <span className={times.length ? '' : 'off'}>{DAYS[d]}</span>
            <div>
              {times.map((x) => (open?.d === d && open.was === x.t ? <span key={x.t}>{edit}</span>
                : <button key={x.t} className="wk-t mono" onClick={() => setOpen({ d, was: x.t, t: x.t })} aria-label={`${DAYS[d]} ${clockHM(x.t)}, change`}>{clockHM(x.t)}</button>))}
              {open?.d === d && !open.was ? edit
                : <button className="wk-add" onClick={() => setOpen({ d, was: null, t: list.at(-1)?.t || '19:00' })} aria-label={`Add a time on ${DAYS[d]}`} title="Add a time"><Icon name="Plus" size={14} /></button>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// One row that opens to be edited: a signature, a saved set.
function Fold({ icon, name, sub, empty, open, onOpen, children }) {
  return (
    <div className={`fold ${open ? 'open' : ''}`}>
      <button className="fold-h" onClick={onOpen} aria-expanded={open}>
        <Icon name={icon} size={16} /><span className="nm ellip">{name}</span><span className={`sub ellip ${empty ? 'none' : ''}`}>{sub}</span><Icon name="ChevronDown" size={16} className="chev" />
      </button>
      {open && <div className="fold-b">{children}</div>}
    </div>
  );
}

export function PlanPrefs({ clients, openItem, editItem, only = [] }) {
  const show = (k) => only.includes(k);
  const { data: s, error, reload, setData } = useLive('/api/plan/settings');
  const { data: ever, error: everErr, reload: reloadEver } = useLive('/api/plan/evergreen');
  const [open, setOpen] = useState(null); // the signature or set being edited
  const [fresh, setFresh] = useState(null); // a set or date being added, not saved yet
  const [busy, setBusy] = useState(null);
  const now = useRef(null); now.current = s;
  const toast = useToast();
  const dialog = useDialog();
  const sp = spaces(clients);

  // PATCH merges slots, targets and signatures per space and accounts per platform; sets and dates go as whole lists.
  const save = async (body) => {
    try { const full = await api('/api/plan/settings', { method: 'PATCH', body }); now.current = full; setData(full); return true; }
    catch (e) { toast(e.message, 'err'); return false; }
  };
  if (!s) return <Loading error={error} retry={reload} />;

  const platformsOf = (slug) => Object.keys(s.accounts?.[slug] || {});
  const setAccount = (slug, p, patch) => save({ accounts: { [slug]: { [p]: patch } } });
  const saveSig = (slug, p, text) => save({ sig: { [slug]: { ...(now.current.sig?.[slug] || {}), [p]: text } } });
  // ---- saved sets and your own dates: one entry changes, the rest go back as HQ has them ----
  const sets = s.sets || [], days = s.days || [];
  const putSet = (x) => { const list = now.current.sets || []; return save({ sets: list.some((y) => y.id === x.id) ? list.map((y) => (y.id === x.id ? x : y)) : [...list, x] }); };
  const dropSet = async (x) => {
    if (!(await dialog.confirm({ title: `Delete “${x.name}”?`, body: 'Posts that already use it keep their text.', ok: 'Delete', danger: true }))) return;
    if (await save({ sets: now.current.sets.filter((y) => y.id !== x.id) })) setOpen(null);
  };
  const putDay = (d) => { const list = now.current.days || []; return save({ days: list.some((y) => y.id === d.id) ? list.map((y) => (y.id === d.id ? d : y)) : [...list, d] }); };
  const dropDay = async (d) => {
    const was = now.current.days;
    if (await save({ days: was.filter((y) => y.id !== d.id) })) toast(`${d.name} removed`, 'ok', { label: 'Undo', run: () => putDay(d) });
  };
  // ---- evergreen ----
  const recycle = async (it) => {
    setBusy(it.id);
    try {
      const copy = await api(`/api/items/${it.id}/recycle`, { method: 'POST' });
      toast(copy?.scheduled_at ? `Running it again on ${new Date(copy.scheduled_at).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' })} · in Review` : 'Copy made · in Review');
      reloadEver();
    } catch (e) { toast(e.message, 'err'); }
    setBusy(null);
  };

  return (
      <div className="lib one">
        {show('slots') && <section className="card pad">
          <div className="card-h"><span className="eyebrow">Posting times</span></div>
          {sp.map(({ id, label }) => (
            <div key={id} className="lib-sp">
              <div className="lib-sp-h"><b>{label}</b><span className="goal">Posts a week<Stepper label={`Posts a week, ${label}`} value={s.targets?.[id] ?? 0} onSave={(n) => save({ targets: { [id]: n } })} /></span></div>
              <Week label={label} list={s.slots?.[id] || []} onSave={(list) => save({ slots: { [id]: list } })} />
            </div>
          ))}
          <div className="lib-help">These are the open slots on the Planner. Posts a week is the goal it counts toward.</div>
        </section>}

        {show('accounts') && <section className="card pad">
          <div className="card-h"><span className="eyebrow">How each account posts</span></div>
          {sp.map(({ id, label }) => (
            <div key={id} className="lib-sp">
              <div className="lib-sp-h"><b>{label}</b></div>
              <div className="lib-rows">
                {platformsOf(id).map((p) => {
                  const a = s.accounts[id][p] || {};
                  return (
                    <div key={p} className="lib-acc">
                      <span className="nm"><Icon name={pIcon(p)} size={16} /><span className="ellip">{pLabel(p)}</span></span>
                      <div className="seg" role="radiogroup" aria-label={`How ${pLabel(p)} posts`}>
                        <button role="radio" aria-checked={a.mode === 'cook'} className={a.mode === 'cook' ? 'on' : ''} onClick={() => a.mode !== 'cook' && setAccount(id, p, { mode: 'cook' })}>Cook</button>
                        <button role="radio" aria-checked={a.mode !== 'cook'} className={a.mode !== 'cook' ? 'on' : ''} onClick={() => a.mode === 'cook' && setAccount(id, p, { mode: 'manual' })}>You post</button>
                      </div>
                      <Field placeholder="Handle" value={a.handle || ''} aria-label={`${pLabel(p)} handle, ${label}`} autoCapitalize="none" autoCorrect="off" spellCheck={false} onSave={(v) => setAccount(id, p, { handle: v.trim() })} />
                    </div>
                  );
                })}
                {!platformsOf(id).length && <div className="faint" style={{ fontSize: 13 }}>No accounts listed for this space yet</div>}
              </div>
            </div>
          ))}
          <div className="lib-help">Cook: when you tap Schedule or Send now, HQ sends it to Cook and Cook posts it. You post: the post gets a Copy caption button.</div>
        </section>}

        {show('sets') && <section className="card pad">
          <div className="card-h">
            <span className="eyebrow">Saved hashtags and text</span>
            <button className="btn ghost sm" {...why(fresh?.set && 'Finish the new one first')} onClick={() => { const x = { id: rid(), name: '', kind: 'tags', text: '' }; setFresh({ set: x }); setOpen(x.id); }}><Icon name="Plus" size={14} />Add</button>
          </div>
          <div className="folds">
            {[...sets, ...(fresh?.set ? [fresh.set] : [])].map((x) => (
              <Fold key={x.id} icon={x.kind === 'tags' ? 'Hash' : 'Type'} name={x.name || 'New'} sub={x.text || (x.kind === 'tags' ? 'No hashtags yet' : 'No text yet')} empty={!x.text} open={open === x.id} onOpen={() => { setOpen(open === x.id ? null : x.id); if (fresh?.set?.id === x.id) setFresh(null); }}>
                <SetEdit x={x} isNew={fresh?.set?.id === x.id} onSave={async (v) => { if (await putSet(v)) { setFresh(null); setOpen(null); toast('Saved'); } }} onCancel={() => { setFresh(null); setOpen(null); }} onDelete={() => dropSet(x)} />
              </Fold>
            ))}
            {!sets.length && !fresh?.set && <div className="faint" style={{ fontSize: 13 }}>Hashtag groups and lines you reuse, ready to drop into a caption</div>}
          </div>
        </section>}

        {show('sig') && <section className="card pad">
          <div className="card-h"><span className="eyebrow">Signatures</span></div>
          <p className="lib-lead">Added after the caption when you copy it or HQ sends it.</p>
          {sp.map(({ id, label }) => (
            <div key={id} className="lib-sp">
              <div className="lib-sp-h"><b>{label}</b></div>
              <div className="folds">
                {platformsOf(id).map((p) => {
                  const k = `sig:${id}:${p}`, text = s.sig?.[id]?.[p] || '';
                  return (
                    <Fold key={p} icon={pIcon(p)} name={pLabel(p)} sub={text.split('\n').filter(Boolean).join(' · ') || 'None'} empty={!text} open={open === k} onOpen={() => setOpen(open === k ? null : k)}>
                      <SigEdit text={text} label={pLabel(p)} onSave={async (v) => { if (await saveSig(id, p, v)) { setOpen(null); toast(v ? 'Signature saved' : 'Signature removed'); } }} onCancel={() => setOpen(null)} />
                    </Fold>
                  );
                })}
              </div>
            </div>
          ))}
        </section>}

        {show('dates') && <section className="card pad">
          <div className="card-h">
            <span className="eyebrow">Your own dates</span>
            <button className="btn ghost sm" {...why(fresh?.day && 'Finish the new one first')} onClick={() => setFresh({ day: { id: rid(), name: '', date: '', yearly: true } })}><Icon name="Plus" size={14} />Add</button>
          </div>
          <div className="lib-rows">
            {days.map((d) => (
              <div key={d.id} className="lib-date">
                <Field placeholder="Name" aria-label="Name" value={d.name} onSave={(v) => (v.trim() ? putDay({ ...d, name: v.trim() }) : toast('A date needs a name', 'err'))} />
                <Field type="date" aria-label={`${d.name}, date`} value={d.date} onSave={(v) => (DATE.test(v) ? putDay({ ...d, date: v }) : null)} />
                <label><input type="checkbox" checked={!!d.yearly} onChange={(e) => putDay({ ...d, yearly: e.target.checked })} />Every year</label>
                <button className="btn ghost icon" aria-label={`Remove ${d.name}`} title="Remove" onClick={() => dropDay(d)}><Icon name="Trash2" size={16} /></button>
              </div>
            ))}
            {fresh?.day && <NewDay d={fresh.day} onSave={async (d) => { if (await putDay(d)) setFresh(null); }} onCancel={() => setFresh(null)} />}
            {!days.length && !fresh?.day && <div className="faint" style={{ fontSize: 13 }}>Dates that matter to you show on the planner next to the holidays</div>}
          </div>
        </section>}

        {show('links') && <section className="card pad">
          <div className="card-h"><span className="eyebrow">Link tracking</span></div>
          <label className="lib-lead" htmlFor="lib-utm">Links to these sites get tags that show which post a visitor came from.</label>
          <Field id="lib-utm" placeholder="yourwebsite.com, yourshop.com" value={s.utmDomains || ''} autoCapitalize="none" autoCorrect="off" spellCheck={false} onSave={(v) => save({ utmDomains: v.trim() })} />
          <div className="lib-help">Separate sites with commas. The tags go on when you copy a caption.</div>
        </section>}

        {show('times') && <section className="card pad">
          <div className="card-h"><span className="eyebrow">Best times to post</span></div>
          <table className="lib-table">
            <thead><tr><th>Platform</th><th>Best</th><th>Next</th><th>Next</th></tr></thead>
            <tbody>
              {Object.entries(STUDY || {}).map(([p, list]) => (
                <tr key={p}>
                  <td><span className="row" style={{ gap: 6 }}><Icon name={pIcon(p)} size={14} />{pLabel(p)}</span></td>
                  {[0, 1, 2].map((k) => <td key={k} className="t">{list[k] ? `${DAYS[list[k][0]].slice(0, 3)} ${clockHM(list[k][1]).replace(':00', '')}` : '–'}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="lib-help">Buffer 2026 study, in your local time.</div>
        </section>}

        {show('evergreen') && <section className="card pad wide">
          <div className="card-h"><span className="eyebrow">Evergreen posts</span>{ever?.length > 0 && <span className="badge">{ever.length}</span>}</div>
          {everErr && !ever ? <div className="faint" style={{ fontSize: 13 }}>Evergreen posts aren't available yet</div>
            : !ever ? <div className="faint" style={{ fontSize: 13 }}>Loading</div>
            : !ever.length ? <div className="faint" style={{ fontSize: 13 }}>Turn on evergreen in a post and it shows here when it's due to run again</div>
            : ever.map(({ item, due, copies, ready, expired }) => (
              <div key={item.id} className="lib-ev">
                <div className="pl-post" onClick={() => openItem?.(item.id)} title={niceTitle(item)}>
                  {coverOf(item) ? <img src={thumbSrc(coverOf(item))} alt="" loading="lazy" /> : <span className="ph-ic"><Icon name={KINDS[item.kind]?.icon || 'Image'} size={16} /></span>}
                  <ProgressLine stage={item.stage} />
                </div>
                <div className="pl-main">
                  <b onClick={() => openItem?.(item.id)}>{niceTitle(item)}</b>
                  <span>{[expired ? 'Expired' : ready ? 'Ready to run again' : due ? `Due ${dateLabel(due)}` : 'Not live yet', copies ? `${copies} cop${copies === 1 ? 'y' : 'ies'}` : null].filter(Boolean).join(' · ')}</span>
                </div>
                <button className="btn ghost sm" onClick={() => editItem?.(item.id)}>Edit</button>
                <button className="btn sm" disabled={expired || busy === item.id} onClick={() => recycle(item)}><Icon name="Recycle" size={14} />Recycle</button>
              </div>
            ))}
        </section>}
      </div>
  );
}

// ---- the open rows. Each keeps its own draft; Save sends it, Cancel leaves everything as it was. ----
function SigEdit({ text, label, onSave, onCancel }) {
  const [v, setV] = useState(text);
  return <>
    <textarea className="textarea" autoFocus aria-label={`${label} signature`} placeholder="DM me GUIDE and I’ll send it over" value={v} onChange={(e) => setV(e.target.value)} />
    <div className="set-acts"><button className="btn ghost sm" onClick={onCancel}>Cancel</button><button className="btn primary sm" {...why(v.trim() === text.trim() && 'Nothing changed yet')} onClick={() => onSave(v.trim())}>Save</button></div>
  </>;
}
function SetEdit({ x, isNew, onSave, onCancel, onDelete }) {
  const [v, setV] = useState(x);
  const put = (p) => setV((y) => ({ ...y, ...p }));
  const need = !v.name.trim() ? 'Give it a name first' : !v.text.trim() ? (v.kind === 'tags' ? 'Add a hashtag first' : 'Add the text first') : v.name === x.name && v.text === x.text && v.kind === x.kind ? 'Nothing changed yet' : null;
  return <>
    <div className="fold-row">
      <input className="input" autoFocus={isNew} placeholder="Name" aria-label="Name" value={v.name} onChange={(e) => put({ name: e.target.value })} />
      <div className="seg" role="radiogroup" aria-label="Kind">
        {[['tags', 'Hashtags'], ['text', 'Text']].map(([k, l]) => <button key={k} role="radio" aria-checked={v.kind === k} className={v.kind === k ? 'on' : ''} onClick={() => put({ kind: k })}>{l}</button>)}
      </div>
    </div>
    <textarea className="textarea" aria-label={v.kind === 'tags' ? 'Hashtags' : 'Text'} placeholder={v.kind === 'tags' ? '#one #two #three' : 'Text you reuse in captions'} value={v.text} onChange={(e) => put({ text: e.target.value })} />
    <div className="set-acts">
      {!isNew && <button className="btn ghost sm fold-del" onClick={onDelete}><Icon name="Trash2" size={14} />Delete</button>}
      <button className="btn ghost sm" onClick={onCancel}>Cancel</button><button className="btn primary sm" {...why(need)} onClick={() => onSave({ ...v, name: v.name.trim() })}>Save</button>
    </div>
  </>;
}
function NewDay({ d, onSave, onCancel }) {
  const [v, setV] = useState(d);
  const need = !v.name.trim() ? 'Give it a name first' : !DATE.test(v.date) ? 'Pick the day first' : null;
  return (
    <div className="fold open new-day"><div className="fold-b">
      <div className="fold-row">
        <input className="input" autoFocus placeholder="Name, like Company birthday" aria-label="Name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
        <input className="input" type="date" aria-label="Date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />
      </div>
      <div className="set-acts">
        <button className="btn ghost sm fold-del" role="checkbox" aria-checked={v.yearly} onClick={() => setV({ ...v, yearly: !v.yearly })}>{v.yearly ? <Tick size={14} /> : <span className="cbox-off" />}Every year</button>
        <button className="btn ghost sm" onClick={onCancel}>Cancel</button><button className="btn primary sm" {...why(need)} onClick={() => onSave({ ...v, name: v.name.trim() })}>Add</button>
      </div>
    </div></div>
  );
}
