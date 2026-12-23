import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, ProgressLine, useToast, tap } from './ui.jsx';
import { KINDS, STAGES, blocking } from '../lib/meta.js';
import { api, useLive, thumbSrc, dur, niceTitle, coverOf, isPlanned, undoStage, fmt } from '../lib/api.js';
import { initials } from './Shell.jsx';
import { appName, houseName, houseShort, cfg } from '../lib/config.js';
import { PLATFORM } from '../lib/platforms.js';
import { seenOf } from '../lib/rules.js';

// ---- one horizontal row, like a Netflix shelf ----
export function Row({ title, meta, href, children, count }) {
  const track = useRef();
  const scroll = (d) => track.current?.scrollBy({ left: d * track.current.clientWidth * 0.8, behavior: 'smooth' });
  if (!count) return null;
  return (
    <section className="rowblock">
      <div className="rowh">
        <h3>{title}</h3>
        {meta && <span className="meta">{meta}</span>}
        {href && <a className="more" href={href}>See all<Icon name="ChevronRight" size={14} /></a>}
      </div>
      <button className="paddle l" aria-label="Scroll left" onClick={() => scroll(-1)}><Icon name="ChevronLeft" size={24} /></button>
      <div className="track" ref={track}>{children}</div>
      <button className="paddle r" aria-label="Scroll right" onClick={() => scroll(1)}><Icon name="ChevronRight" size={24} /></button>
    </section>
  );
}

// ---- hover preview, shared by every poster on the page ----
const PeekCtx = createContext(null);
export function PeekProvider({ children, openItem, clients }) {
  const [peek, setPeek] = useState(null);
  const timer = useRef();
  const inside = useRef(false);
  const api_ = {
    hover(el, item) {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setPeek({ item, rect: el.getBoundingClientRect() }), 420);
    },
    leave() {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => { if (!inside.current) setPeek(null); }, 140);
    },
    close() { clearTimeout(timer.current); setPeek(null); },
  };
  useEffect(() => {
    const f = () => setPeek(null);
    window.addEventListener('wheel', f, { passive: true });
    window.addEventListener('hashchange', f);
    return () => { window.removeEventListener('wheel', f); window.removeEventListener('hashchange', f); };
  }, []);
  return (
    <PeekCtx.Provider value={api_}>
      {children}
      {peek && createPortal(
        <Peek peek={peek} clients={clients} openItem={(id) => { setPeek(null); openItem(id); }}
          onEnter={() => (inside.current = true)} onLeave={() => { inside.current = false; setPeek(null); }} />,
        document.body,
      )}
    </PeekCtx.Provider>
  );
}

function Peek({ peek, clients, openItem, onEnter, onLeave }) {
  const { item, rect } = peek;
  const [i, setI] = useState(0);
  const toast = useToast();
  const shots = item.media.filter((m) => m.thumb).length ? item.media.filter((m) => m.thumb) : coverOf(item) ? [{ thumb: coverOf(item) }] : [];
  useEffect(() => {
    if (shots.length < 2) return;
    const t = setInterval(() => setI((x) => (x + 1) % shots.length), 1100);
    return () => clearInterval(t);
  }, [item.id]);
  const W = 300;
  const left = Math.max(16, Math.min(window.innerWidth - W - 16, rect.left + rect.width / 2 - W / 2));
  const top = Math.max(72, Math.min(window.innerHeight - 520, rect.top - 48));
  const c = clients?.find((x) => x.slug === item.client);
  const k = KINDS[item.kind];
  const when = item.scheduled_at || item.published_at;
  const approve = async (e) => {
    e.stopPropagation();
    await api(`/api/items/${item.id}`, { method: 'PATCH', body: { stage: 'approved', seen: seenOf(item) } }).then(() => toast(`Approved: ${niceTitle(item)}`, 'ok', undoStage(item.id, item.stage, toast))).catch((er) => toast(er.message, 'err'));
    onLeave();
  };
  return (
    <div className="peek" style={{ left, top }} onMouseEnter={onEnter} onMouseLeave={onLeave} onClick={() => openItem(item.id)}>
      <div className="pv-img">
        {shots[i] ? <img src={thumbSrc(shots[i].thumb)} alt="" /> : <div className="empty" style={{ height: '100%' }}><Icon name={k?.icon} size={24} /></div>}
        {shots.length > 1 && <div className="dots">{shots.slice(0, 10).map((_, j) => <i key={j} className={j === i ? 'on' : ''} />)}</div>}
      </div>
      <div className="body">
        <div className="acts">
          <button className="cbtn primary" title="Open" onClick={(e) => { e.stopPropagation(); openItem(item.id); }}><Icon name="Play" size={16} fill="currentColor" /></button>
          {item.stage === 'review' && !blocking(item.checks || []).length && <button className="cbtn" title="Approve" onClick={approve}><Icon name="Check" size={16} /></button>}
          {item.permalink && <a className="cbtn" title="View the live post" href={item.permalink} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}><Icon name="ArrowUpRight" size={16} /></a>}
          {c && !c.house && <a className="cbtn" title={`${c.name}'s month`} href={`#/client/${c.slug}`} onClick={(e) => e.stopPropagation()}><Icon name="CalendarRange" size={16} /></a>}
        </div>
        <div>
          <div className="t">{niceTitle(item)}</div>
          <div className="m" style={{ marginTop: 4, display: 'block' }}>
            {[c ? c.name : houseName(), k?.label, item.media.length > 1 ? `${item.media.length} slides` : item.media[0]?.duration ? dur(item.media[0].duration) : null,
              when ? new Date(when).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) : null].filter(Boolean).join(' · ')}
          </div>
        </div>
        <div className="row" style={{ gap: 12 }}>
          <ProgressLine stage={item.stage} style={{ flex: 1 }} />
          <span className="m">{isPlanned(item) ? 'Planned' : STAGES[item.stage]?.label}</span>
        </div>
      </div>
    </div>
  );
}

// ---- a poster ----
export function Poster({ item, client, onOpen, wide }) {
  const peek = useContext(PeekCtx);
  const ref = useRef();
  const k = KINDS[item.kind];
  const src = thumbSrc(coverOf(item));
  const says = src && item.kind === 'carousel'; // its first slide is the title already
  const when = item.scheduled_at || item.published_at;
  const sub = [client && !client.house ? client.name : null, when ? new Date(when).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' }) : STAGES[item.stage]?.label].filter(Boolean).join(' · ');
  return (
    <div className={`poster ${wide ? 'wide' : ''}`} ref={ref} {...tap(() => { peek?.close(); onOpen(item.id); })} aria-label={niceTitle(item)}
      onMouseEnter={() => peek?.hover(ref.current, item)} onMouseLeave={() => peek?.leave()}>
      {src ? <img src={src} alt="" loading="lazy" draggable={false} /> : <span className="ph-ic"><Icon name={k?.icon || 'Image'} size={28} /></span>}
      <div className="tl">
        {client && !client.house && <span className="mono-av" title={client.name}>{initials(client.name)}</span>}
        {item.trial && <span className="tag">Trial</span>}
      </div>
      <div className="tr">
        {item.media?.length > 1 ? <span className="tag"><Icon name="Copy" size={11} />{item.media.length}</span> : item.kind === 'reel' ? <span className="tag"><Icon name="Play" size={10} fill="currentColor" />{item.media?.[0]?.duration ? dur(item.media[0].duration) : ''}</span> : null}
      </div>
      <div className={`shade ${says ? 'low' : ''}`} />
      <div className="cap">{!says && <b>{niceTitle(item)}</b>}<span>{sub}</span></div>
      <ProgressLine stage={item.stage} />
    </div>
  );
}

// ---- a live post's own numbers, read from the connected accounts (server/results.js resultsFor) ----
export const useNumbers = (item) => useLive(item?.stage === 'published' ? `/api/items/${item.id}/results` : null).data || null;
const many = (n, one) => `${fmt(n)} ${one}${n === 1 ? '' : 's'}`;
export function numbersLine(r, most = 5) {
  const said = r.views != null ? [many(r.views, 'view')] : [];
  if (r.likes || r.views == null) said.push(many(r.likes || 0, r.platform === 'facebook' ? 'reaction' : 'like'));
  if (r.comments) said.push(many(r.comments, 'comment'));
  if (r.saves) said.push(many(r.saves, 'save'));
  if (r.shares) said.push(many(r.shares, 'share'));
  return said.slice(0, most).join(' · ');
}
// A post still collecting views isn't compared with finished ones, unless it already beats them.
const againstUsual = (r) => (r.x == null ? '' : r.x >= 1 || Date.now() - Date.parse(r.time) > 2 * 864e5 ? `${r.x >= 10 ? Math.round(r.x) : r.x.toFixed(1)}× your usual` : 'Early days');
export function Numbers({ item }) {
  const d = useNumbers(item);
  if (!d || (!d.rows?.length && !d.waiting?.length)) return null;
  const name = (p) => PLATFORM[p]?.label || p;
  return (
    <div className="po nums">
      {(d.rows || []).map((r) => (
        <a key={r.platform} className="po-row posted" href={r.link || undefined} target="_blank" rel="noreferrer">
          <Icon name={PLATFORM[r.platform]?.icon || 'Send'} size={16} />
          <span className="grow">{numbersLine(r)}<i>{name(r.platform)}{againstUsual(r) && ` · ${againstUsual(r)}`}</i></span>
          {r.link && <Icon name="ExternalLink" size={14} />}
        </a>
      ))}
      {d.waiting?.length > 0 && <div className="po-note"><span>{d.waiting.map(name).join(' and ')}: HQ fills the numbers in by itself, usually within 20 minutes of posting.</span></div>}
    </div>
  );
}

// ---- where a post in Cook stands, one line per platform (server/cook.js checkPosts reads it from Cook) ----
// waiting = Cook hasn't posted it yet · posted = live, with its link · failed = Cook's reason.
export function PostedOn({ item, onChange }) {
  const cook = item.meta?.cook;
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const check = async () => {
    setAsking(true);
    try { const r = await api(`/api/items/${item.id}/cook/check`, { method: 'POST' }); toast(r?.meta?.cook?.back ? 'It’s out of Cook. You can change it now.' : r?.stage === 'published' ? 'It’s live' : 'Still in Cook'); onChange?.(); }
    catch (e) { toast(e.message, 'err'); }
    setAsking(false);
  };
  const plats = cook?.platforms || [];
  const hand = item.meta?.postedVia === 'hand' && item.stage === 'published' ? Object.entries(item.meta.handPosts || {}) : [];
  if (hand.length) return (
    <div className="po">
      {hand.map(([p, x]) => (
        <div key={p} className="po-row posted"><Icon name={PLATFORM[p]?.icon || 'Send'} size={16} /><span className="grow">{PLATFORM[p]?.label || p}</span>
          {x.link ? <a href={x.link} target="_blank" rel="noreferrer">Live · View<Icon name="ExternalLink" size={14} /></a> : <span className="po-s">Live</span>}</div>
      ))}
    </div>
  );
  if (!plats.length || !['sent', 'approve', 'failed'].includes(cook.status)) return null;
  const due = cook.now ? cook.sent : item.scheduled_at;
  const late = item.stage === 'scheduled' && due && Date.now() - Date.parse(due) > 15 * 60e3;
  const at = item.scheduled_at && new Date(item.scheduled_at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return (
    <div className="po">
      {plats.map((p) => {
        const x = cook.live?.[p] || {}, link = x.url || item.meta?.posts?.[p];
        const P = PLATFORM[p] || { label: p, icon: 'Send' };
        return (
          <div key={p} className={`po-row ${x.status || 'waiting'}`}>
            <Icon name={P.icon} size={16} />
            <span className="grow">{P.label}</span>
            {x.status === 'posted'
              ? link ? <a href={link} target="_blank" rel="noreferrer">Live · View<Icon name="ExternalLink" size={14} /></a> : <span className="po-s">Live</span>
              : x.status === 'failed' ? <span className="po-s">Didn’t post</span>
              : <span className="po-s">{cook.back ? 'Cancelled' : late ? 'Not up yet' : cook.now ? 'Posting…' : at ? `Posts at ${at}` : 'In Cook'}</span>}
            {x.status === 'failed' && x.error && <span className="po-why">{x.error}</span>}
          </div>
        );
      })}
      {item.stage === 'scheduled' && (cook.back ? <div className="po-note">It was cancelled in Cook. Change what you like, then schedule it again.</div> : (
        <div className="po-note">
          <span>{cook.missing ? 'Cook doesn’t list it on every platform any more.' : late ? 'It’s past its time and Cook hasn’t posted it.' : 'To change it, cancel it in Cook first.'}</span>
          {cook.url && <a href={cook.url} target="_blank" rel="noreferrer">Open Cook</a>}
          <button onClick={check} disabled={asking}>{asking ? 'Checking…' : 'Check again'}</button>
        </div>
      ))}
    </div>
  );
}
