import { cutState } from '../lib/cut.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, Actor, Empty, Loading, MiniRing, ProgressLine, useToast, tap, Roll, StateIcon, beat } from '../components/ui.jsx';
import { Row, Poster, PeekProvider } from '../components/Rows.jsx';
import { useCatchUp } from '../components/FixWeek.jsx';
import CopyTemplate from '../components/CopyTemplate.jsx';
import { KINDS, STAGES, ACTORS, blocking } from '../lib/meta.js';
import { api, useLive, useMinute, useNarrow, ago, since, fmt, thumbSrc, dur, niceTitle, titleFromCaption, coverOf, mediaUrl, onBench, undoStage } from '../lib/api.js';
import { PLATFORM } from '../lib/platforms.js';
import { captionUnread, seenOf } from '../lib/rules.js';
import { houseName, on as featureOn } from '../lib/config.js';
import { needsFilming, readScript, placeOf } from '../lib/film.js';
import '../styles/plan.css';
import '../styles/home.css';

const t = (iso) => (iso ? Date.parse(iso) : 0);
const bySoonest = (a, b) => (t(a.scheduled_at) || 9e15) - (t(b.scheduled_at) || 9e15);
const recentIds = () => { try { return JSON.parse(localStorage.getItem('hq-recent') || '[]'); } catch { return []; } };
const dayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`; };
const shortDay = (iso) => new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const shortTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const goTo = (hash) => { location.hash = hash; };

// The work, in the order it matters. Each kind is a pill at the top and a stretch of the "Do next" card.
const WORK = [
  { id: 'failed', pill: () => "didn't post", icon: 'CircleX', tone: 'bad', why: "It didn't go out", go: 'See why' },
  { id: 'late', pill: () => 'past the time', icon: 'Clock', tone: 'need', why: 'Its time went by. Posted it? Tick it off', go: 'Open' },
  { id: 'cut', pill: (n) => (n === 1 ? 'first cut ready' : 'first cuts ready'), icon: 'Scissors', tone: 'need', why: 'The first cut is ready to watch', go: 'Watch it' },
  { id: 'review', pill: () => 'to review', icon: 'CheckCheck', tone: 'need', why: 'Waiting for your OK', go: 'Review' },
  { id: 'slipped', pill: () => 'slipped', icon: 'CalendarClock', tone: 'need', why: 'Its day went by before it was ready', go: 'Open', edit: true },
  { id: 'finish', pill: () => 'to finish this week', icon: 'PenLine', why: 'Still being made', go: 'Keep working', edit: true },
  { id: 'results', pill: (n) => (n === 1 ? 'needs results' : 'need results'), icon: 'ChartColumn', why: 'Live 3 days or more. Add how it did', go: 'Add results', edit: true },
];
const WORK_BY = Object.fromEntries(WORK.map((w) => [w.id, w]));

export default function Home({ dash, openItem, editItem, onNew, clients, dashErr, reloadDash }) {
  const { data: items, error: itemsErr, reload: reloadItems } = useLive('/api/items');
  const { data: trend } = useLive('/api/pulse'); // goals, nudges and trending posts; Home still works without it
  const [fixPlan] = useCatchUp(items); // posts that can't make their day (the Planner's Fix the week)
  const [only, setOnly] = useState(null); // the pill that's switched on
  const [at, setAt] = useState(0);
  const card = useRef(null);
  const minute = useMinute(); // the day strip and "coming up" move with the clock

  const rows = useMemo(() => {
    const all = items || [];
    const byId = Object.fromEntries(all.map((i) => [i.id, i]));
    const notLive = (i) => !['published', 'publishing'].includes(i.stage);
    const from = (id) => (trend?.nudges || []).find((n) => n.id === id)?.itemIds || [];
    const list = {
      failed: all.filter((i) => i.stage === 'failed').sort(bySoonest),
      late: from('past-due').map((id) => byId[id]),
      cut: all.filter((i) => cutState(i) === 'ready').sort(bySoonest),
      review: all.filter((i) => i.stage === 'review' && !onBench(i)).sort(bySoonest),
      slipped: from('slipped').map((id) => byId[id]),
      finish: (trend?.goals || []).flatMap((g) => g.making).map((id) => byId[id]).filter(Boolean).sort(bySoonest),
      results: from('results').map((id) => byId[id]),
    };
    const seen = new Set();
    const tasks = WORK.flatMap((w) => list[w.id].filter((i) => i && !seen.has(i.id) && seen.add(i.id)).map((item) => ({ kind: w.id, item })));
    const now = Date.now();
    const pickup = recentIds().map((id) => byId[id]).filter((i) => i && notLive(i)).slice(0, 12);
    const ready = all.filter((i) => ['approved', 'scheduled'].includes(i.stage) && t(i.scheduled_at) > now).sort(bySoonest);
    const ideas = all.filter((i) => ['idea', 'script'].includes(i.stage) && !i.scheduled_at);
    const live = all.filter((i) => i.stage === 'published').sort((a, b) => t(b.published_at) - t(a.published_at)).slice(0, 24);
    const days = Array.from({ length: 7 }, (_, n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return { date: d, key: dayKey(d), items: [] }; });
    for (const i of all) {
      const when = i.stage === 'published' ? i.published_at || i.scheduled_at : i.scheduled_at;
      if (when) days.find((d) => d.key === dayKey(when))?.items.push({ i, when });
    }
    days.forEach((d) => d.items.sort((a, b) => t(a.when) - t(b.when)));
    const film = all.filter((i) => needsFilming(i) && t(i.scheduled_at) && t(i.scheduled_at) < now + 7 * 864e5).length;
    const read = all.filter(captionUnread).length;
    return { tasks, pickup, ready, ideas, live, days, film, read };
  }, [items, trend, minute]);

  // Either request failing shows what went wrong and Try again (a failed dashboard used to spin forever).
  if (!dash || !items) return <div className="page"><Loading error={itemsErr || (!dash && dashErr)} retry={() => { reloadItems(); reloadDash?.(); }} /></div>;
  const cmap = Object.fromEntries((clients || []).map((c) => [c.slug, c]));
  const count = (id) => rows.tasks.filter((x) => x.kind === id).length;
  const filter = only && count(only) ? only : null; // the last one of a kind done: back to everything
  const queue = filter ? rows.tasks.filter((x) => x.kind === filter) : rows.tasks;
  const idx = Math.min(at, Math.max(0, queue.length - 1));
  const edit = editItem || openItem;
  const choose = (id) => {
    setOnly(filter === id ? null : id); setAt(0);
    const box = card.current?.firstElementChild?.getBoundingClientRect(); // on a phone the pills can push the card down
    if (box && box.top > window.innerHeight * 0.45) card.current.firstElementChild.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <PeekProvider openItem={openItem} clients={clients}>
      <div className="home hm">
        <header className="hm-head">
          <h1>Today</h1>
          <span>{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</span>
        </header>

        <Pills dash={dash} trend={trend} count={count} film={rows.film} read={rows.read} stuck={fixPlan?.count || 0} filter={filter} choose={choose} next={rows.ready[0]} openItem={openItem} clear={!rows.tasks.length} />

        <div className="hm-grid">
          <div className="hm-col">
            <div ref={card} className="hm-anchor">
              <DoNext queue={queue} idx={idx} setIdx={setAt} cmap={cmap} openItem={openItem} edit={edit} onNew={onNew} goals={trend?.goals || []} hasTrending={!!trend?.outliers?.length} />
            </div>
            <Numbers dash={dash} />
          </div>
          <div className="hm-col">
            <Week days={rows.days} spaceName={(slug) => trend?.goals?.find((g) => g.slug === slug)?.label || cmap[slug]?.name || ''} openItem={openItem} onNew={onNew} />
            <Updates news={dash.news} activity={dash.activity} openItem={openItem} />
          </div>
        </div>

        <div className="rows hm-rows">
          <TrendingRow data={trend} edit={edit} />
          <Row title="Pick up where you left off" count={rows.pickup.length}>
            {rows.pickup.map((i) => <Poster key={i.id} item={i} client={cmap[i.client]} onOpen={openItem} />)}
          </Row>
          <Row title="Ideas" meta={`${rows.ideas.length}`} count={rows.ideas.length + 1}>
            <button className="add-tile" onClick={() => onNew('reel', 'idea')} title="New idea" aria-label="New idea"><Icon name="Plus" size={24} /></button>
            {rows.ideas.map((i) => <Poster key={i.id} item={i} client={cmap[i.client]} onOpen={openItem} />)}
          </Row>
          <Row title="Live" meta="last posts" count={rows.live.length}>
            {rows.live.map((i) => <Poster key={i.id} item={i} client={cmap[i.client]} onOpen={openItem} />)}
          </Row>
        </div>
      </div>
    </PeekProvider>
  );
}

// The pills: what needs you first (left), then what's coming, then how the week is going. A work pill narrows the
// Do next card to that kind; the others open their place.
// " this week" goes on the phone, so the pills fit three rows and Do next starts on the first screen.
const soft = (t) => (t.endsWith(' this week') ? <span>{t.slice(0, -10)}<span className="hm-wide"> this week</span></span> : t);
function Pills({ dash, trend, count, film, read, stuck, filter, choose, next, openItem, clear }) {
  const waiting = (dash.needs?.comments || 0) + (dash.needs?.dms || 0);
  const notes = (trend?.nudges || []).filter((n) => /^film-/.test(n.id) || n.id === 'keywords');
  const live = dash.numbers?.last; // the newest post of the last week, with its numbers so far
  return (
    <nav className="hm-pills" aria-label="What needs you">
      {clear && <span className="hm-pill quiet"><Icon name="CircleCheck" size={16} color="var(--good)" />Nothing waiting on you</span>}
      {WORK.filter((w) => count(w.id)).map((w) => (
        <button key={w.id} className={`hm-pill first ${w.tone || ''} ${filter === w.id ? 'on' : ''}`} aria-pressed={filter === w.id} onClick={() => choose(w.id)}>
          <Icon name={w.icon} size={16} /><b><Roll v={count(w.id)} /></b>{soft(w.pill(count(w.id)))}
        </button>
      ))}
      {stuck > 0 && <a className="hm-pill" href="#/planner?fix=1"><Icon name="CalendarClock" size={16} /><b><Roll v={stuck} /></b><span className="hm-wide">can’t make {stuck === 1 ? 'its' : 'their'} day</span><span className="hm-thin">need{stuck === 1 ? 's' : ''} a new day</span></a>}
      {film > 0 && <a className="hm-pill second" href="#/film"><Icon name="Video" size={16} /><b><Roll v={film} /></b>{soft('to film this week')}</a>}
      {waiting > 0 && featureOn('inbox') && <a className="hm-pill need" href="#/inbox"><Icon name="MessageCircle" size={16} /><b><Roll v={waiting} /></b>{waiting === 1 ? 'reply waiting' : 'replies waiting'}</a>}
      <span className="hm-soon">
      {next ? (
        <button className="hm-pill" onClick={() => openItem(next.id)} title={niceTitle(next)}><Icon name="Send" size={16} /><span>Next<span className="hm-wide"> post</span></span> <b>{dayKey(next.scheduled_at) === dayKey(Date.now()) ? 'today' : shortDay(next.scheduled_at)}, {shortTime(next.scheduled_at)}</b></button>
      ) : <a className="hm-pill" href="#/planner"><Icon name="CalendarPlus" size={16} />Nothing scheduled yet</a>}
      {live && (
        <button className="hm-pill" onClick={() => openItem(live.id)} title={`Went live ${since(live.at)}`}>
          <Icon name="Radio" size={16} color="var(--good)" /><span>Last post</span> <b>{live.value != null ? `${fmt(live.value)} ${live.value === 1 ? live.by.slice(0, -1) : live.by}` : 'is live'}</b>{live.x ? <span className="hm-wide">{Math.round(live.x * 10) / 10}× usual</span> : null}
        </button>
      )}
      {(trend?.goals || []).map((g) => (
        <a key={g.slug} className="hm-pill" href="#/planner" title={`${g.label}: ${g.done} of ${g.target} posts ready or live this week`}>
          <MiniRing value={g.done / g.target} size={16} stroke={2.5} color={g.done >= g.target ? 'var(--good)' : 'var(--text)'} />{g.label} <b><Roll v={g.done} /> of {g.target}</b>
        </a>
      ))}
      {read > 0 && <a className="hm-pill hm-wide" href="#/captions" title="Claude drafted these. Read them one by one"><Icon name="Captions" size={16} /><b><Roll v={read} /></b>{read === 1 ? 'caption' : 'captions'} to read</a>}
      {notes.map((n) => (
        <button key={n.id} className="hm-pill" onClick={() => (n.itemIds?.[0] ? openItem(n.itemIds[0]) : goTo('#/planner'))}><Icon name={n.id === 'keywords' ? 'Hash' : 'Clapperboard'} size={16} />{n.text}</button>
      ))}
      </span>
    </nav>
  );
}

// One thing at a time: the post that matters most, the one button that moves it, and the rest of the line underneath.
function DoNext({ queue, idx, setIdx, cmap, openItem, edit, onNew, goals, hasTrending }) {
  const toast = useToast();
  const [play, setPlay] = useState(false);
  const [seen, setSeen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [did, setDid] = useState(null); // approved a moment ago: it stays up while its check draws, then the next one comes
  const strip = useRef(null);
  const task = did || queue[idx];
  const item = task?.item;
  useEffect(() => {
    setPlay(false); setSeen(false);
    if (!item || item.media?.[0]?.type !== 'video') return;
    const tm = setTimeout(() => setPlay(true), 1600); // a reel starts on its own, muted, like a trailer
    return () => clearTimeout(tm);
  }, [item?.id]);
  useEffect(() => {
    const on = strip.current?.querySelector('.on');
    if (on) strip.current.scrollTo({ left: on.offsetLeft - 80, behavior: 'smooth' });
  }, [item?.id]);

  if (!item) {
    const behind = goals.filter((g) => g.done < g.target);
    return (
      <section className="hm-card hm-do clear">
        <Icon name="CircleCheck" size={28} color="var(--good)" />
        <h2>You're caught up</h2>
        <p>{behind.length ? behind.map((g) => `${g.label} needs ${g.target - g.done} more this week`).join('. ') + '.' : 'Every post for this week is ready.'}</p>
        <div className="hm-acts">
          <button className="btn primary" onClick={() => onNew()}><Icon name="Plus" size={16} />New post</button>
          {hasTrending && <button className="btn" onClick={() => document.getElementById('trending')?.scrollIntoView({ behavior: 'smooth' })}><Icon name="TrendingUp" size={16} />Copy a trending post</button>}
        </div>
      </section>
    );
  }
  const w = WORK_BY[task.kind];
  const m = item.media?.[0];
  const cover = coverOf(item);
  const k = KINDS[item.kind];
  const c = cmap[item.client];
  const lines = (item.captions?.instagram || item.caption || item.hook || item.script || item.notes || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const text = (titleFromCaption(item) ? lines.slice(1) : lines).slice(0, 4).join('\n');
  const vertical = item.kind === 'reel' || item.kind === 'story' || (m?.h && m?.w && m.h / m.w > 1.5);
  const canApprove = item.stage === 'review' && !blocking(item.checks || []).length;
  const open = () => (w.edit ? edit(item.id) : openItem(item.id));
  const shoot = ['slipped', 'finish'].includes(task.kind) && needsFilming(item) ? readScript(item.script) : null;
  const approve = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api(`/api/items/${item.id}`, { method: 'PATCH', body: { stage: 'approved', seen: seenOf(item) } });
      setDid(task); await beat();
      const after = queue[idx + 1] || queue[idx - 1];
      toast(after ? `Approved. Next: ${niceTitle(after.item)}` : 'Approved. Nothing left here', 'ok', undoStage(item.id, 'review', toast));
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false); setDid(null);
  };
  return (
    <section className="hm-card hm-do" aria-label="Do next">
      <div className="hm-card-h">
        <h3>Do next</h3>
        {queue.length > 1 && <>
          <span className="mono">{idx + 1} of {queue.length}</span>
          <button className="ibtn" onClick={() => setIdx((idx - 1 + queue.length) % queue.length)} aria-label="Previous"><Icon name="ChevronLeft" size={18} /></button>
          <button className="ibtn" onClick={() => setIdx((idx + 1) % queue.length)} aria-label="Next"><Icon name="ChevronRight" size={18} /></button>
        </>}
      </div>
      <div className="hm-do-b" key={item.id}>
        <div className={`hm-frame ${vertical ? 'v' : ''}`} {...tap(open)} aria-label={`Open ${niceTitle(item)}`}>
          {cover ? <img src={thumbSrc(cover)} alt="" /> : shoot ? <span className="ph-ic hm-shot"><Icon name="Video" size={28} /><b>{placeOf(shoot)}</b><i>{[shoot.beats.length ? `${shoot.beats.length} ${shoot.beats.length === 1 ? 'shot' : 'shots'}` : null, shoot.secs ? `about ${shoot.secs} s` : null].filter(Boolean).join(', ')}</i></span>
            : <span className="ph-ic"><Icon name={k?.icon || 'Image'} size={28} /></span>}
          {play && <video src={mediaUrl(item.id, 0, m)} muted loop playsInline autoPlay className={seen ? 'on' : ''} onCanPlay={() => setSeen(true)} />}
          {item.media?.length > 1 ? <span className="tag"><Icon name="Copy" size={11} />{item.media.length}</span> : m?.duration ? <span className="tag">{dur(m.duration)}</span> : null}
        </div>
        <div className="hm-do-t">
          <div className={`hm-why ${w.tone || ''}`}><Icon name={w.icon} size={16} />{task.kind === 'review' && t(item.scheduled_at) && t(item.scheduled_at) < Date.now() ? 'Waiting for your OK, and its day went by' : w.why}</div>
          <h2>{niceTitle(item)}</h2>
          <div className="hm-meta">{[c && !c.house ? c.name : houseName(), k?.label, item.scheduled_at ? `${shortDay(item.scheduled_at)}, ${shortTime(item.scheduled_at)}` : 'No day yet'].filter(Boolean).join(' · ')}</div>
          <p>{text || 'No caption yet'}</p>
        </div>
        <div className="hm-do-f">
          <div className="hm-acts">
            {shoot && <a className="btn primary" href={`#/film?film=${item.id}`}><Icon name="Video" size={16} />Film it</a>}
            <button className={`btn ${shoot ? '' : 'primary'}`} onClick={open}>{shoot ? 'Open' : w.go}</button>
            {canApprove && <button className="btn" aria-busy={busy} onClick={approve}><StateIcon name="Check" busy={busy} done={!!did} />{did ? 'Approved' : 'Approve'}</button>}
            {queue.length > 1 && <button className="btn ghost" onClick={() => setIdx((idx + 1) % queue.length)}>Skip</button>}
          </div>
          <div className="hm-stage"><ProgressLine stage={item.stage} /><span>{STAGES[item.stage]?.label}</span></div>
        </div>
      </div>
      {queue.length > 1 && (
        <div className="hm-strip" ref={strip}>
          {queue.map((x, n) => (
            <button key={x.item.id} className={n === idx ? 'on' : ''} onClick={() => setIdx(n)} title={`${niceTitle(x.item)} · ${WORK_BY[x.kind].why}`} aria-label={niceTitle(x.item)}>
              {coverOf(x.item) ? <img src={thumbSrc(coverOf(x.item))} alt="" loading="lazy" /> : <Icon name={KINDS[x.item.kind]?.icon || 'Image'} size={16} />}
              {x.kind === 'failed' && <i className="bad" />}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

// The next seven days, both spaces together: what goes out when, and which days are open.
function Week({ days, spaceName, openItem, onNew }) {
  return (
    <section className="hm-card hm-week" aria-label="Next 7 days">
      <div className="hm-card-h"><h3>Next 7 days</h3><a className="hm-more" href="#/planner">Planner<Icon name="ChevronRight" size={14} /></a></div>
      <ol className="hm-days">
        {days.map((d, n) => (
          <li key={d.key} className={n === 0 ? 'today' : ''}>
            <span className="d"><i>{n === 0 ? 'Today' : d.date.toLocaleDateString('en-US', { weekday: 'short' })}</i><b>{d.date.getDate()}</b></span>
            <div className="hm-dayposts">
              {d.items.map(({ i, when }) => (
                <button key={i.id} onClick={() => openItem(i.id)} title={`${niceTitle(i)} · ${STAGES[i.stage]?.label}`}>
                  <span className="im">{coverOf(i) ? <img src={thumbSrc(coverOf(i))} alt="" loading="lazy" /> : <Icon name={KINDS[i.kind]?.icon || 'Image'} size={14} />}</span>
                  <span className="tx"><b className="ellip">{niceTitle(i)}</b><i>{[shortTime(when), spaceName(i.client)].filter(Boolean).join(' · ')}</i></span>
                  <ProgressLine stage={i.stage} />
                </button>
              ))}
              {!d.items.length && <button className="open" onClick={() => onNew(undefined, undefined, { day: d.date.toLocaleDateString('en-CA') })}><Icon name="Plus" size={14} />Open day</button>}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

// The news (server/db.js news): replies, sent and failed posts, what Claude finished. "Everything" is the full log.
function Updates({ news, activity, openItem }) {
  const [all, setAll] = useState(false);
  const [more, setMore] = useState(false);
  const narrow = useNarrow();
  const every = (all ? activity : news) || [];
  // On the phone the page scrolls, not a small box inside it: five, then the rest on a tap.
  const list = narrow && !more ? every.slice(0, 5) : every;
  return (
    <section className="hm-card hm-upd" aria-label="Updates">
      <div className="hm-card-h">
        <h3>Updates</h3>
        <select className="hm-who" value={all ? 'all' : 'news'} onChange={(e) => setAll(e.target.value === 'all')} aria-label="Which updates">
          <option value="news">News</option>
          <option value="all">Everything</option>
        </select>
      </div>
      <div className="feed">
        {list.map((a) => (
          <div className="ev" key={a.id} {...(a.item_id ? tap(() => openItem(a.item_id)) : ['dms', 'comments'].includes(a.verb) ? tap(() => { location.hash = '#/inbox'; }) : {})} style={{ cursor: a.item_id || ['dms', 'comments'].includes(a.verb) ? 'pointer' : 'default' }}>
            <Actor actor={a.actor} size="sm" />
            <div className="tx">{a.verb === 'failed' && <Icon name="CircleAlert" size={14} color="var(--bad)" style={{ verticalAlign: '-2px', marginRight: 4 }} />}<b>{a.actor === 'owner' ? 'You' : ACTORS[a.actor]?.label}</b> {a.text}</div>
            <time>{ago(a.ts)}</time>
          </div>
        ))}
        {!list.length && <Empty icon="Activity" title="Nothing new" sub="Replies, posts going out and what Claude finishes show up here" />}
      </div>
      {narrow && every.length > 5 && <button className="hm-allup" aria-expanded={more} onClick={() => setMore((m) => !m)}>{more ? 'Show fewer' : `Show ${every.length - 5} more`}</button>}
    </section>
  );
}

function Numbers({ dash }) {
  const { rings, numbers: n } = dash;
  const f = n?.followers;
  const rate = rings.replied.total ? Math.round((rings.replied.value / rings.replied.total) * 100) : 100;
  return (
    <a className="hm-card hm-nums" href={featureOn('insights') ? '#/insights' : undefined} aria-label="Your numbers">
      <Num label="Followers" v={fmt(f?.value)} up={f?.change > 0} c={!f ? 'connect an account' : f.change ? `${f.change > 0 ? '+' : ''}${fmt(f.change)} in ${f.over} days` : f.accounts > 1 ? `${f.accounts} accounts, ${f.top.name} ${fmt(f.top.value)}` : f.top.name} />
      <Num label="Best post, 30 days" v={n?.best ? fmt(n.best.value) : '–'} up={n?.best?.x >= 1.5} c={n?.best ? `views, ${n.best.x >= 1.5 ? `${n.best.x.toFixed(1)}× usual, ` : ''}${n.best.name}` : 'nothing posted yet'} />
      <Num label="Posted, 30 days" v={fmt(n?.posted?.value || 0)} c={(n?.posted?.by || []).map((x) => `${PLATFORM[x.platform]?.label || x.platform} ${x.value}`).join(', ') || 'nothing yet'} />
      <Num label="Replied, 7 days" v={`${rate}%`} c={rings.replied.total ? `${rings.replied.value} of ${rings.replied.total}` : 'nothing waiting'} />
    </a>
  );
}
function Num({ label, v, c, up }) {
  return (
    <div>
      <span className="l">{label}</span>
      <b><Roll v={v} /></b>
      <span className={`c ${up ? 'up' : ''}`} title={typeof c === 'string' ? c : undefined}>{c}</span>
    </div>
  );
}

// What's beating its account's usual on the watchlist. Copy this template has Claude look at the real post and write
// the same idea for you (server/trendcopy.js). Quietly hidden when there's nothing to show.
function TrendingRow({ data, edit }) {
  const [bad, setBad] = useState({});
  const posts = Array.isArray(data?.outliers) ? data.outliers : [];
  if (!posts.length) return null;
  return (
    <div id="trending" className="hm-anchor">
      <Row title="Trending" meta="last 10 days" href={featureOn('swipe') ? '#/swipe' : undefined} count={posts.length}>
        {posts.map((o) => (
          <div key={o.code} className="tr-post">
            <a className="poster" href={`#/swipe?post=${encodeURIComponent(o.code)}`} title={o.caption || `@${o.username}`}>
              {o.thumb && !bad[o.code] ? <img src={o.thumb} alt="" loading="lazy" draggable={false} onError={() => setBad((b) => ({ ...b, [o.code]: true }))} />
                : <span className="ph-ic"><Icon name={KINDS[o.kind === 'image' ? 'post' : o.kind]?.icon || 'Image'} size={28} /></span>}
              <div className="tr"><span className="tag" title={`${o.multiple} times their usual ${o.metric === 'likes' || o.metric === 'comments' ? o.metric : 'views'}`}>{o.multiple}x usual</span></div>
              <div className="shade" />
              <div className="cap"><b>{o.caption || `@${o.username}`}</b><span className="ellip">@{o.username}</span></div>
            </a>
            <CopyTemplate code={o.code} onOpen={edit} />
          </div>
        ))}
      </Row>
    </div>
  );
}
