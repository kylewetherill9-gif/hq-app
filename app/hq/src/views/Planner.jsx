import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, Thumb, Empty, Loading, ProgressLine, StageChip, useToast, useDialog, tap } from '../components/ui.jsx';
import FixWeek, { useCatchUp } from '../components/FixWeek.jsx';
import SpaceSwitch, { useSpace, spaces, spaceLabel } from '../components/SpaceSwitch.jsx';
import { KINDS, STAGES } from '../lib/meta.js';
import { PLATFORM } from '../lib/platforms.js';
import { seenOf } from '../lib/rules.js';
import { needsFilming, isFilmable, readScript, placeOf } from '../lib/film.js';
import { api, useLive, fmt, timeLabel, coverOf, thumbSrc, niceTitle, useNarrow } from '../lib/api.js';
import '../styles/plan.css';
import { useBack } from '../lib/back.js';
import { houseSlug } from '../lib/config.js';
import { hasFiles } from '../lib/upload.js';

// A planned day = scheduled_at while the post is still being made. Those move freely;
// an approved post dragged onto a day is scheduled (the old Planner's behaviour).
const PLANNED = ['idea', 'script', 'produce', 'review'];
const VIEWS = [['month', 'Month'], ['week', 'Week'], ['list', 'List'], ['film', 'Film days']];
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const EMPTY_PLAN = { days: [], open: [], holidays: [], own: [], goals: {} };

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromYmd = (s) => new Date(`${s}T00:00:00`);
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const monday = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const clock = (h, m) => `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
const clockOf = (iso) => { const d = new Date(iso); return clock(d.getHours(), d.getMinutes()); };
const clockHM = (t = '') => { const [h, m] = String(t).split(':').map(Number); return Number.isFinite(h) ? clock(h, m || 0) : t; };
const dayName = (d, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => d.toLocaleDateString('en-CA', opts);
const pLabel = (p) => PLATFORM[p]?.label || { linkedin_page: 'LinkedIn page', google: 'Google Business' }[p] || p;
const pIcon = (p) => PLATFORM[p]?.icon || { linkedin_page: 'Linkedin', google: 'MapPin' }[p] || 'Circle';
// The day a post sits on: live posts on the day they went out, the rest on their planned or scheduled day.
const whenOf = (i) => (i.stage === 'published' ? i.published_at || i.scheduled_at : i.scheduled_at);
const hookOf = (i) => (i.hook || '').trim() || niceTitle(i);
const coversOf = (d) => { if (Array.isArray(d.covers)) return d.covers; try { const v = JSON.parse(d.covers || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const groupBy = (list, key) => list.reduce((m, x) => ((m[key(x)] = m[key(x)] || []).push(x), m), {});


export default function Planner({ dash, openItem, editItem, clients }) {
  const { data: items, reload } = useLive('/api/items');
  const { data: posts } = useLive('/api/ig/media');
  const [space] = useSpace();
  const dialog = useDialog();
  const [view, setViewRaw] = useState(() => { const asked = location.hash.match(/[?&]view=(month|week|list|film)\b/)?.[1]; if (asked) return asked; try { return localStorage.getItem('hq-plan-view') || 'month'; } catch { return 'month'; } });
  const setView = (v) => {
    setViewRaw(v); try { localStorage.setItem('hq-plan-view', v); } catch {}
    // Once another view is picked, the address stops asking for the old one (so the same link works again).
    if (/[?&]view=/.test(location.hash)) history.replaceState(history.state, '', `${location.pathname}${location.search}#/planner`);
  };
  const narrow = useNarrow();
  const shown = narrow && view === 'month' ? 'list' : view; // the month grid is too tight on a phone
  const [anchor, setAnchor] = useState(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; });
  const [past, setPast] = useState(false); // this month opens on this week; the weeks before it are one press away
  const [over, setOver] = useState(null);
  const [dragId, setDragId] = useState(null);
  const [form, setForm] = useState(false);
  const [fixing, setFixing] = useState(() => (/[?&]fix=1/.test(location.hash) ? 'all' : false)); // Home's pill opens it, and counts every space
  const [fixPlan, reloadFix] = useCatchUp(items);
  // A link here while the Planner is already open (a phone alert, a Home pill): show what it asks for.
  useEffect(() => {
    const f = () => {
      const asked = location.hash.match(/^#\/planner\?.*\bview=(month|week|list|film)\b/)?.[1];
      if (asked) setViewRaw(asked);
      if (/^#\/planner\?.*\bfix=1\b/.test(location.hash)) setFixing('all');
    };
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  const toast = useToast();
  const todayKey = ymd(new Date());

  const thisMonth = ymd(anchor).slice(0, 7) === todayKey.slice(0, 7);
  const range = useMemo(() => {
    const span = (start, n) => Array.from({ length: n }, (_, i) => addDays(start, i));
    if (shown === 'month') {
      const first = monday(new Date(anchor.getFullYear(), anchor.getMonth(), 1)), week = monday(fromYmd(todayKey));
      return thisMonth && !past && week > first ? span(week, 35) : span(first, 42);
    }
    if (shown === 'week') return span(monday(anchor), 7);
    if (shown === 'list') return span(fromYmd(todayKey), 56);
    return span(addDays(fromYmd(todayKey), -7), 98); // film days: last week and the next 13
  }, [shown, anchor, todayKey, past]);
  const from = ymd(range[0]), to = ymd(range[range.length - 1]);
  const { data: planData, error: planErr, reload: reloadPlan } = useLive(`/api/plan?from=${from}&to=${to}&space=${encodeURIComponent(space)}`);
  const plan = { ...EMPTY_PLAN, ...(planErr ? {} : planData || {}) };
  const loading = !items || (!planData && !planErr); // say "nothing planned" only once it's known

  const house = (clients || []).find((c) => c.house)?.slug || houseSlug();
  const inSpace = (x) => space === 'all' || x.client === space;
  const all = items || [];
  const mine = all.filter(inSpace);
  const linked = new Set(all.map((i) => i.ig_media_id).filter(Boolean));
  const fix = fixPlan && (fixing === 'all' ? fixPlan : { groups: fixPlan.groups.filter(inSpace), keep: fixPlan.keep.filter(inSpace) });
  const stuck = fix ? fix.groups.length + fix.keep.length : 0;
  const closeFix = () => { setFixing(false); if (/[?&]fix=1/.test(location.hash)) history.replaceState(history.state, '', `${location.pathname}${location.search}#/planner`); };
  useBack(fixing, closeFix);

  // Everything on each day: HQ posts, plus live Instagram posts HQ didn't make (the house account only).
  const byDay = {};
  const put = (k, e) => (byDay[k] = byDay[k] || []).push(e);
  for (const i of mine) {
    const w = whenOf(i);
    if (!w) continue;
    put(ymd(new Date(w)), { key: i.id, kind: i.kind, stage: i.stage, thumb: coverOf(i), text: hookOf(i), title: niceTitle(i), time: w,
      drag: PLANNED.includes(i.stage) ? 'move' : i.stage === 'approved' ? 'publish' : null, open: () => openItem(i.id) });
  }
  if (space === 'all' || space === house) {
    for (const p of posts || []) {
      if (linked.has(p.id) || !p.timestamp) continue;
      const line = (p.caption || '').split('\n').map((l) => l.trim()).find(Boolean) || 'Instagram post';
      put(ymd(new Date(p.timestamp)), { key: p.id, kind: p.media_type === 'CAROUSEL_ALBUM' ? 'carousel' : p.media_type === 'VIDEO' ? 'reel' : 'post', stage: 'published', thumb: p.media_type === 'VIDEO' ? p.thumbnail_url : p.media_url, text: line, title: line,
        time: p.timestamp, drag: null, open: () => window.open(p.permalink) });
    }
  }
  for (const k in byDay) byDay[k].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  const planDays = groupBy((plan.days || []).filter(inSpace), (d) => d.day);
  const openSlots = groupBy((plan.open || []).filter(inSpace), (o) => o.day);
  const dayTags = groupBy([...(plan.holidays || []), ...(plan.own || [])], (t) => t.day);

  // ---- actions ----
  const drop = async (k) => {
    setOver(null);
    const it = all.find((i) => i.id === dragId);
    setDragId(null);
    if (!it) return;
    if (PLANNED.includes(it.stage)) {
      if (it.scheduled_at && ymd(new Date(it.scheduled_at)) === k) return;
      try {
        await api(`/api/items/${it.id}/move`, { method: 'POST', body: { day: k } });
        toast(`Moved to ${dayName(fromYmd(k))}`);
        reload(); reloadPlan();
      } catch (e) { toast(e.message, 'err'); }
      return;
    }
    if (it.stage !== 'approved') return;
    // It keeps its own clock time; with none yet, the usual posting time.
    const own = it.scheduled_at ? new Date(it.scheduled_at) : null;
    const [h, m] = own ? [own.getHours(), own.getMinutes()] : (dash?.settings?.default_post_time || '10:00').split(':').map(Number);
    const at = fromYmd(k); at.setHours(h, m, 0, 0);
    if (own && +own === +at) return;
    if (at < new Date()) return toast('That time has passed', 'err');
    const when = `${dayName(at)} at ${timeLabel(at)}`;
    try {
      // A post on its way out: ask first. A space that isn't in Cook only gets a new day (it's posted by hand).
      const full = await api(`/api/items/${it.id}`);
      if (full?.byHand) {
        await api(`/api/items/${it.id}`, { method: 'PATCH', body: { scheduled_at: at.toISOString() } });
        toast(`Moved to ${when}. You post this one by hand.`);
        reload(); reloadPlan();
        return;
      }
      if (!(await dialog.confirm({ title: `Schedule it for ${when}?`, body: `“${niceTitle(it)}” goes to Cook now and posts by itself. To change it after that, cancel it in Cook first.`, ok: 'Schedule' }))) return;
      const r = await api(`/api/items/${it.id}/publish`, { method: 'POST', body: { at: at.toISOString(), seen: seenOf(it) } });
      toast(`Scheduled for ${when} · ${r?.meta?.cook?.status === 'sending' ? 'HQ is sending it to Cook' : 'Claude sends it to Cook'}`);
      reload(); reloadPlan();
    } catch (e) { toast(e.message, 'err'); }
  };
  const creating = useRef(false); // a double click on an open slot makes one post
  const createAt = async (o) => {
    if (creating.current) return;
    creating.current = true;
    const at = new Date(`${o.day}T${/^\d{2}:\d{2}$/.test(o.time) ? o.time : '19:00'}:00`);
    try {
      const it = await api('/api/items', { method: 'POST', body: { title: 'New post', client: o.client, scheduled_at: at.toISOString(), stage: 'idea' } });
      reload(); reloadPlan();
      editItem?.(it.id);
    } catch (e) { toast(e.message, 'err'); }
    creating.current = false;
  };
  const toggleFilmed = async (i) => {
    try {
      await api(`/api/items/${i.id}/meta`, { method: 'POST', body: { set: { filmed: i.meta?.filmed ? null : ymd(new Date()) } } });
      reload();
    } catch (e) { toast(e.message, 'err'); }
  };

  // ---- pieces ----
  const dropProps = (k) => ({
    onDragOver: (e) => { if (!dragId) return; e.preventDefault(); if (over !== k) setOver(k); },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver((o) => (o === k ? null : o)); },
    onDrop: (e) => { if (hasFiles(e)) return; e.preventDefault(); drop(k); },
    'data-day': k,
  });
  // A post's poster; with no picture yet, its hook (tiny tiles next to the hook show the kind instead).
  const tile = (e, still, small) => (
    <div key={e.key} className={`pl-post ${dragId === e.key ? 'dragging' : ''}`} title={e.title}
      draggable={!still && !!e.drag}
      onDragStart={!still && e.drag ? (ev) => { ev.dataTransfer.setData('text/plain', e.key); ev.dataTransfer.effectAllowed = 'move'; setDragId(e.key); } : undefined}
      onDragEnd={!still && e.drag ? () => { setDragId(null); setOver(null); } : undefined}
      onClick={still ? undefined : e.open}>
      {e.thumb ? <img src={thumbSrc(e.thumb)} alt="" loading="lazy" draggable={false} /> : small ? <span className="ph-ic"><Icon name={KINDS[e.kind]?.icon || 'Image'} size={16} /></span> : <span className="ph-title"><span>{e.text}</span></span>}
      <ProgressLine stage={e.stage} />
    </div>
  );
  const entryOf = (i) => ({ key: i.id, kind: i.kind, stage: i.stage, thumb: coverOf(i), text: hookOf(i), title: niceTitle(i), time: whenOf(i), drag: null, open: () => openItem(i.id) });
  const slotBtn = (o) => (
    <button key={`${o.client}-${o.day}-${o.time}`} className="pl-slot" title={`${spaceLabel(o.client, clients)}: open slot ${clockHM(o.time)}. Click to plan an idea here`}
      onClick={(ev) => { ev.stopPropagation(); createAt(o); }}>
      <Icon name="Plus" size={12} /><span className="tx"><span className="lbl">Open slot </span><span>{clockHM(o.time)}</span>{space === 'all' && <i>{spaceLabel(o.client, clients)}</i>}</span>
    </button>
  );
  const dayChip = (d) => (
    <button type="button" key={d.id} className="chip sm pl-chip" title={[d.kind === 'film' ? 'Film day' : 'Off day', spaceLabel(d.client, clients), d.title, 'Click to change'].filter(Boolean).join(' · ')}
      onClick={(ev) => { ev.stopPropagation(); setForm(d); }}>
      <Icon name={d.kind === 'film' ? 'Video' : 'Moon'} size={12} /><span>{d.kind === 'film' ? 'Film' : 'Off'}</span>{space === 'all' && <span className="sp">{spaceLabel(d.client, clients)}</span>}
    </button>
  );
  const tags = (k) => (dayTags[k] || []).map((t, j) => <span key={j} className="pl-tag" title={t.name}>{t.name}</span>);
  const chips = (k) => (planDays[k]?.length ? <div className="pl-chips">{planDays[k].map(dayChip)}</div> : null);
  const isOff = (k) => (planDays[k] || []).some((d) => d.kind === 'off');

  // ---- header ----
  const byTouch = window.matchMedia?.('(pointer: coarse)').matches || window.innerWidth <= 700; // there's no dragging with a finger
  const step = (n) => setAnchor((a) => (shown === 'week' ? addDays(a, 7 * n) : new Date(a.getFullYear(), a.getMonth() + n, 1)));
  const goToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); setAnchor(d); setPast(false); };
  const wk = monday(anchor);
  const head = {
    month: [byTouch ? 'Tap a post to change its day' : 'Drag a post onto a day', anchor.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' })],
    week: [byTouch ? 'Tap a post to change its day' : 'Drag a post onto a day', `${dayName(wk, { month: 'short', day: 'numeric' })} – ${dayName(addDays(wk, 6), wk.getMonth() === addDays(wk, 6).getMonth() ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}`],
    list: ['The next 8 weeks', 'Upcoming'],
    film: ['What to shoot, and for which posts', 'Film days'],
  }[shown];
  const goalKeys = Object.keys(plan.goals || {}).filter((s) => (space === 'all' ? plan.goals[s]?.target > 0 || plan.goals[s]?.week > 0 : s === space)); // a space with no goal shows only on its own
  const ready = mine.filter((i) => i.stage === 'approved');
  const calendar = shown === 'month' || shown === 'week';

  return (
    <div className="page">
      <div className="ph">
        <div><div className="eyebrow">{head[0]}</div><h1>{head[1]}</h1></div>
        <div className="acts">
          {calendar && <>
            <button className="btn icon" onClick={() => step(-1)} aria-label="Previous"><Icon name="ChevronLeft" size={17} /></button>
            <button className="btn" onClick={goToday}>Today</button>
            <button className="btn icon" onClick={() => step(1)} aria-label="Next"><Icon name="ChevronRight" size={17} /></button>
          </>}
          <button className="btn" onClick={() => setForm(true)}><Icon name="Plus" size={16} />Film or off day</button>
        </div>
      </div>

      <div className="pl-bar">
        <SpaceSwitch clients={clients} />
        <div className="seg" role="group" aria-label="View">
          {VIEWS.map(([id, label]) => (
            <button key={id} className={`${shown === id ? 'on' : ''} ${id === 'month' ? 'pl-view-month' : ''}`} onClick={() => setView(id)}>{label}</button>
          ))}
        </div>
        {planErr && <span className="pl-note">Slots and film days aren't available yet</span>}
      </div>

      {stuck > 0 && (
        <div className="fx-note">
          <Icon name="CalendarClock" size={18} />
          <span><b>{stuck} {stuck === 1 ? 'post' : 'posts'} can’t make {stuck === 1 ? 'its' : 'their'} day.</b> {fix.groups.length ? 'See new days for them before anything moves.' : 'Film or finish them to keep the date.'}</span>
          <button className="btn" onClick={() => setFixing(true)}>Fix the week</button>
        </div>
      )}
      {fixing && createPortal(<FixWeek plan={fix} clients={clients} openItem={openItem} onClose={closeFix} onDone={() => { reload(); reloadPlan(); reloadFix(); }} />, document.body)}

      {goalKeys.length > 0 && (
        <div className="pl-goals">
          {goalKeys.map((s) => {
            const g = plan.goals[s] || {};
            const pct = g.target ? Math.min(100, ((g.week || 0) / g.target) * 100) : 0;
            return (
              <div key={s} className="pl-goal">
                <div className="l"><span>{spaceLabel(s, clients)}</span><span>This week</span></div>
                <div className="v">{g.week ?? 0}<small> / {g.target ?? '–'}</small></div>
                <div className="bar"><i style={{ width: `${pct}%` }} /></div>
                <div className="s">{g.streak ? `${g.streak} week${g.streak === 1 ? '' : 's'} in a row` : 'No streak yet'}</div>
              </div>
            );
          })}
        </div>
      )}

      <div className={shown === 'film' ? '' : 'planner'}>
        <div className="col" style={{ gap: 16, minWidth: 0 }}>
          {calendar && ready.length > 0 && (
            <div className="card pad pl-ready">
              <div className="card-h"><span className="eyebrow">Ready to schedule</span><span className="badge">{ready.length}</span></div>
              <div className="tray">
                {ready.map((i) => (
                  <div key={i.id} className={`kcard ${dragId === i.id ? 'dragging' : ''}`} draggable
                    onDragStart={(ev) => { ev.dataTransfer.setData('text/plain', i.id); setDragId(i.id); }} onDragEnd={() => { setDragId(null); setOver(null); }} onClick={() => openItem(i.id)}>
                    <Thumb src={coverOf(i)} kind={i.kind} count={i.media.length} trial={i.trial} stage={i.stage} />
                    <div className="ti">{niceTitle(i)}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {shown === 'month' && thisMonth && monday(fromYmd(todayKey)) > monday(new Date(anchor.getFullYear(), anchor.getMonth(), 1)) && (
            <button className="btn ghost sm pl-past" onClick={() => setPast(!past)}><Icon name={past ? 'ChevronDown' : 'ChevronUp'} size={14} />{past ? 'Start at this week' : `Earlier in ${anchor.toLocaleDateString('en-US', { month: 'long' })}`}</button>
          )}
          {shown === 'month' && (
            <div className="cal pl-cal">
              {WD.map((d) => <div className="wd" key={d}>{d}</div>)}
              {range.map((d) => {
                const k = ymd(d);
                const es = byDay[k] || [];
                return (
                  <div key={k} className={`cell ${d.getMonth() !== anchor.getMonth() ? 'out' : ''} ${k === todayKey ? 'today' : ''} ${over === k ? 'drop' : ''} ${isOff(k) ? 'off' : ''}`} {...dropProps(k)}>
                    <div className="n"><b>{d.getDate()}</b>{es.length > 0 && <span className="faint">{es.length}</span>}</div>
                    {tags(k)}
                    {chips(k)}
                    {es.length > 0 && <div className="pl-posts">{es.slice(0, 4).map((e) => tile(e))}</div>}
                    {es.length > 4 && <button className="pl-more" onClick={() => { setAnchor(d); setView('week'); }}>+{es.length - 4} more</button>}
                    {(openSlots[k] || []).map(slotBtn)}
                  </div>
                );
              })}
            </div>
          )}

          {shown === 'week' && (
            <div className="pl-week">
              {range.map((d) => {
                const k = ymd(d);
                const es = byDay[k] || [];
                return (
                  <div key={k} className={`pl-wday ${k === todayKey ? 'pl-today' : ''} ${over === k ? 'drop' : ''} ${isOff(k) ? 'off' : ''}`} {...dropProps(k)}>
                    <div className="wd"><span>{dayName(d, { weekday: 'short' })}</span><b>{d.getDate()}</b></div>
                    {tags(k)}
                    {chips(k)}
                    {es.length > 0 && (
                      <div className="pl-wposts">
                        {es.map((e) => (
                          <div key={e.key} className="pl-wpost">
                            {tile(e)}
                            <span className="tm">{clockOf(e.time)}</span>
                            {e.thumb && <span className="wt">{e.title}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                    {(openSlots[k] || []).map(slotBtn)}
                  </div>
                );
              })}
            </div>
          )}

          {shown === 'list' && (() => {
            const startT = fromYmd(todayKey).getTime();
            const upcoming = groupBy(mine.filter((i) => i.scheduled_at && i.stage !== 'published' && Date.parse(i.scheduled_at) >= startT), (i) => ymd(new Date(i.scheduled_at)));
            const slotUntil = ymd(addDays(fromYmd(todayKey), 13)); // open slots only for the next two weeks, so the list stays short
            // Its day went by and it never went out: first in the list, so it can't quietly disappear.
            const late = mine.filter((i) => i.scheduled_at && !['published', 'publishing'].includes(i.stage) && Date.parse(i.scheduled_at) < startT).sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
            const days = range.map(ymd).filter((k) => upcoming[k]?.length || planDays[k]?.length || (k <= slotUntil && openSlots[k]?.length));
            if (loading) return <Loading />;
            if (!days.length && !late.length) return <Empty icon="CalendarDays" title="Nothing planned yet" sub="Open slots and planned posts show here" />;
            const row = (i, past) => {
              const acc = Array.isArray(i.meta?.accounts) && i.meta.accounts.length ? i.meta.accounts : ((clients || []).find((c) => c.slug === i.client)?.platforms || []).slice(0, 2);
              const s = i.meta?.score?.s;
              return (
                <div key={i.id} className="pl-row" {...tap(() => openItem(i.id))}>
                  {tile(entryOf(i), true, true)}
                  <div className="pl-main">
                    <b>{niceTitle(i)}</b>
                    <span>
                      {past ? `${dayName(fromYmd(ymd(new Date(i.scheduled_at))), { weekday: 'short', month: 'short', day: 'numeric' })}, ` : ''}{clockOf(i.scheduled_at)}<span>·</span>{spaceLabel(i.client, clients)}
                      {acc.length > 0 && <span className="pl-acc" title={acc.map(pLabel).join(', ')} aria-label={acc.map(pLabel).join(', ')}>{acc.map((p) => <Icon key={p} name={pIcon(p)} size={13} />)}</span>}
                    </span>
                  </div>
                  <div className="side">
                    <StageChip stage={i.stage} sm />
                    <span className="score" title={i.meta?.score?.why || ''}>{s !== undefined && s !== null ? `Score ${s}` : 'No score'}</span>
                    <button className="btn ghost sm" onClick={(ev) => { ev.stopPropagation(); editItem?.(i.id); }}>Edit</button>
                  </div>
                </div>
              );
            };
            return (
              <div className="pl-list">
                {late.length > 0 && (
                  <section className="pl-day pl-late">
                    <h3>Overdue<span className="badge">{late.length}</span></h3>
                    <div className="pl-rows">{late.map((i) => row(i, true))}</div>
                  </section>
                )}
                {days.map((k) => (
                  <section key={k} className="pl-day">
                    <h3>{k === todayKey ? 'Today' : dayName(fromYmd(k), { weekday: 'long', month: 'short', day: 'numeric' })}{chips(k)}{tags(k)}</h3>
                    <div className="pl-rows">
                      {(upcoming[k] || []).sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at)).map((i) => row(i))}
                    </div>
                    {k <= slotUntil && openSlots[k]?.length > 0 && <div className="pl-slots">{openSlots[k].map(slotBtn)}</div>}
                  </section>
                ))}
              </div>
            );
          })()}

          {shown === 'film' && (() => {
            const films = (plan.days || []).filter((d) => d.kind === 'film' && inSpace(d)).sort((a, b) => a.day.localeCompare(b.day));
            if (loading) return <Loading />;
            if (!films.length) return <Empty icon="Video" title="No film days yet" sub="Add a film day and the posts it covers show here"><button className="btn" onClick={() => setForm(true)}><Icon name="Plus" size={16} />Film day</button></Empty>;
            const covered = (f) => {
              const ids = coversOf(f);
              if (ids.length) return ids.map((id) => all.find((i) => i.id === id)).filter(Boolean);
              const next = films.find((x) => x.client === f.client && x.day > f.day)?.day;
              return all.filter((i) => {
                if (i.client !== f.client || !i.scheduled_at || i.stage === 'published') return false;
                const k = ymd(new Date(i.scheduled_at));
                return k >= f.day && (next ? k < next : k <= to);
              }).sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
            };
            return (
              <div className="pl-film">
                {films.map((f) => {
                  const every = covered(f);
                  const list = every.filter(isFilmable), rest = every.length - list.length;
                  const done = list.filter((i) => i.meta?.filmed || i.media?.length).length;
                  const shoot = list.filter(needsFilming).map((i) => i.id);
                  return (
                    <div key={f.id} className="card pad">
                      <div className="card-h">
                        <div className="grow">
                          <b>{dayName(fromYmd(f.day), { weekday: 'long', month: 'short', day: 'numeric' })}</b>
                          <div className="pl-fcount">{[spaceLabel(f.client, clients), list.length ? `${done} of ${list.length} filmed` : '', f.day < todayKey && done < list.length ? 'its day went by' : ''].filter(Boolean).join(' · ')}</div>
                        </div>
                        {shoot.length > 0 && <a className="btn sm" href={`#/film?day=${f.day}&ids=${shoot.join(',')}`}><Icon name="Video" size={14} />Film {shoot.length}</a>}
                        <button className="ibtn sm" aria-label="Change film day" title="Change or delete" onClick={() => setForm(f)}><Icon name="Pencil" size={15} /></button>
                      </div>
                      {f.title && <div className="pl-fnotes">{f.title}</div>}
                      {f.notes && <div className="pl-fnotes">{f.notes}</div>}
                      {list.map((i) => {
                        const sc = i.script ? readScript(i.script) : null;
                        // The script in two lines (where, how many shots, how it opens); the whole of it is one click away in Film mode.
                        const outline = sc?.beats.length
                          ? [placeOf(sc), `${sc.beats.length} shot${sc.beats.length === 1 ? '' : 's'}`, sc.secs ? `about ${sc.secs} s` : ''].filter(Boolean).join(' · ')
                          : String(i.script || i.notes || '').trim();
                        const opens = sc?.beats[0] && String(sc.beats[0].say || sc.beats[0].screen || '').replace(/\s*\((?:red|green|orange|yellow|white|blue)\)/gi, ''); // the colour notes are for the edit
                        return (
                          <div key={i.id} className="pl-fpost">
                            {tile(entryOf(i), false, true)}
                            <div style={{ minWidth: 0 }}>
                              <div className="hook" onClick={() => openItem(i.id)}>{hookOf(i)}</div>
                              <div className="meta">{[i.scheduled_at ? dayName(new Date(i.scheduled_at)) : null, STAGES[i.stage]?.label].filter(Boolean).join(' · ')}</div>
                              {outline && <div className="out">{outline.length > 240 ? `${outline.slice(0, 238).replace(/\s\S*$/, '')}…` : outline}{opens ? <span className="op">Opens with: {opens}</span> : null}</div>}
                              <div className="acts">
                                <button className="btn sm" aria-pressed={!!i.meta?.filmed} onClick={() => toggleFilmed(i)}>
                                  <Icon name={i.meta?.filmed ? 'CircleCheck' : 'Circle'} size={14} />{i.meta?.filmed ? 'Filmed' : 'Mark filmed'}
                                </button>
                                <button className="btn ghost sm" onClick={() => editItem?.(i.id)}>Edit</button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                      {!list.length && <div className="faint">{rest ? 'Nothing to film: its posts need no camera' : 'No posts planned for this film day yet'}</div>}
                      {list.length > 0 && rest > 0 && <div className="pl-fnotes">{rest} more post{rest === 1 ? '' : 's'} from this stretch need{rest === 1 ? 's' : ''} no filming</div>}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>

        {shown !== 'film' && <PhoneGrid dash={dash} clients={clients} items={all} ready={!!items} posts={posts} space={space} house={house} openItem={openItem} />}
      </div>

      {form && <DayForm key={form === true ? 'new' : form.id} edit={form === true ? null : form} clients={clients} space={space} onClose={() => setForm(false)} onSaved={reloadPlan} />}
    </div>
  );
}

// The phone: the selected space's Instagram grid, planned posts (newest first) on top, then what's live.
function PhoneGrid({ dash, clients, items, ready, posts, space, house, openItem }) {
  const who = space === 'all' ? house : space;
  const isHouse = who === house;
  const c = (clients || []).find((x) => x.slug === who);
  const connected = isHouse && dash?.connected;
  const planned = items.filter((i) => i.client === who && ['scheduled', 'approved'].includes(i.stage) && i.kind !== 'story')
    .sort((a, b) => Date.parse(b.scheduled_at || '2999') - Date.parse(a.scheduled_at || '2999'));
  const livePosts = connected
    ? (posts || []).filter((p) => p.product_type !== 'STORY').map((p) => ({ key: p.id, thumb: p.media_type === 'VIDEO' ? p.thumbnail_url : p.media_url, type: p.media_type }))
    : items.filter((i) => i.client === who && i.stage === 'published').map((i) => ({ key: i.id, thumb: coverOf(i), type: i.kind === 'carousel' ? 'CAROUSEL_ALBUM' : 'IMAGE' }));
  const prof = isHouse ? dash?.profile : null;
  const pic = prof?.profile_picture_url || c?.avatar;
  const handle = isHouse ? prof?.username || dash?.settings?.handle : c?.instagram;
  return (
    <div className="phone">
      <div className="scr">
        <div className="prof">
          <span className="av ig lg" style={{ width: 64, height: 64 }}>{pic ? <img src={pic} alt="" /> : <Icon name="Instagram" size={26} />}</span>
          <div className="stats">
            <div><b>{fmt(prof?.media_count ?? livePosts.length)}</b>posts</div>
            <div><b>{fmt(prof?.followers_count ?? c?.followers)}</b>followers</div>
            <div><b>{fmt(prof?.follows_count)}</b>following</div>
          </div>
        </div>
        <div style={{ padding: '0 16px 12px', fontSize: 13, fontWeight: 500 }}>{handle ? `@${handle}` : spaceLabel(who, clients)}</div>
        <div className="grid3">
          {planned.map((i) => (
            <div key={i.id} className="g plan" style={{ cursor: 'pointer' }} {...tap(() => openItem(i.id))} aria-label={niceTitle(i)}>
              {coverOf(i) ? <img src={thumbSrc(coverOf(i))} alt="" /> : null}
              <span className="clock"><Icon name={i.stage === 'scheduled' ? 'Clock' : 'CircleCheck'} size={10} />{i.stage === 'scheduled' ? new Date(i.scheduled_at).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) : 'Ready'}</span>
            </div>
          ))}
          {livePosts.map((p) => (
            <div key={p.key} className="g">
              {p.thumb ? <img src={thumbSrc(p.thumb)} alt="" /> : null}
              {p.type === 'CAROUSEL_ALBUM' && <Icon name="Copy" size={14} className="ic" />}
              {p.type === 'VIDEO' && <Icon name="Clapperboard" size={14} className="ic" />}
            </div>
          ))}
        </div>
        {ready && !planned.length && !livePosts.length && <Empty icon="Grid3x3" title="Your grid" sub="Planned posts show here before they go live" />}
      </div>
    </div>
  );
}

// A film or off day: one small form to add one, or (edit) change or delete it.
function DayForm({ edit, clients, space, onClose, onSaved }) {
  useBack(true, onClose);
  const sp = spaces(clients);
  const [client, setClient] = useState(edit?.client || (space !== 'all' ? space : sp[0].id));
  const [kind, setKind] = useState(edit?.kind || 'film');
  const [day, setDay] = useState(() => edit?.day || ymd(new Date()));
  const [title, setTitle] = useState(edit?.title || '');
  const [notes, setNotes] = useState(edit?.notes || '');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const dialog = useDialog();
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const save = async () => {
    if (busy) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return toast('Pick a date', 'err');
    setBusy(true);
    try {
      const body = { client, day, kind, title: title.trim(), notes: notes.trim(), covers: edit?.covers || [] };
      await api(edit ? `/api/plan/days/${edit.id}` : '/api/plan/days', { method: edit ? 'PATCH' : 'POST', body });
      toast(edit ? 'Saved' : kind === 'film' ? 'Film day added' : 'Off day added');
      onSaved?.();
      onClose();
    } catch (e) { toast(e.message, 'err'); setBusy(false); }
  };
  const remove = async () => {
    if (busy || !(await dialog.confirm({ title: `Delete this ${edit.kind === 'film' ? 'film' : 'off'} day?`, body: edit.kind === 'film' ? 'The posts it covered stay planned.' : 'Its open slots come back.', ok: 'Delete', danger: true }))) return;
    setBusy(true);
    try { await api(`/api/plan/days/${edit.id}`, { method: 'DELETE' }); toast('Deleted'); onSaved?.(); onClose(); }
    catch (e) { toast(e.message, 'err'); setBusy(false); }
  };
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-label={edit ? 'Change film or off day' : 'New film or off day'}>
        <div className="pl-form">
          <div className="row"><b style={{ fontSize: 16, fontWeight: 500, flex: 1 }}>{edit ? (kind === 'film' ? 'Film day' : 'Off day') : 'New film or off day'}</b><button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="X" size={18} /></button></div>
          <div className="seg" style={{ alignSelf: 'flex-start' }}>
            <button className={kind === 'film' ? 'on' : ''} onClick={() => setKind('film')}><Icon name="Video" size={14} />Film day</button>
            <button className={kind === 'off' ? 'on' : ''} onClick={() => setKind('off')}><Icon name="Moon" size={14} />Off day</button>
          </div>
          <div className="two">
            <label><span className="label">Space</span>
              <select className="input" value={client} onChange={(e) => setClient(e.target.value)}>
                {sp.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
            </label>
            <label><span className="label">Date</span><input type="date" className="input" value={day} onChange={(e) => setDay(e.target.value)} /></label>
          </div>
          <label><span className="label">Title</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'film' ? 'What you are filming' : 'Why you are off'} /></label>
          <label><span className="label">Notes</span><textarea className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={kind === 'film' ? 'Place, gear, people' : ''} /></label>
          <div className="row">
            <span className="faint grow" style={{ fontSize: 13 }}>{kind === 'film' ? "Covers this space's posts until the next film day" : 'No open slots for this space that day'}</span>
            {edit && <button className="btn ghost danger" disabled={busy} onClick={remove}><Icon name="Trash2" size={15} />Delete</button>}
            <button className="btn primary" disabled={busy} onClick={save}>{edit ? 'Save' : 'Add day'}</button>
          </div>
        </div>
      </div>
    </>
  );
}
