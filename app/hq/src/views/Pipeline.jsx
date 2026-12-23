import { useEffect, useRef, useState } from 'react';
import { Icon, Pick, Thumb, ProgressLine, KindChip, Actor, TrialChip, Empty, useToast } from '../components/ui.jsx';
import { KINDS, STAGES, BOARD_STAGES } from '../lib/meta.js';
import { seenOf } from '../lib/rules.js';
import { api, useLive, useNarrow, until, ago, coverOf, niceTitle, thumbSrc } from '../lib/api.js';
import { hasFiles } from '../lib/upload.js';
import SpaceSwitch, { useSpace } from '../components/SpaceSwitch.jsx';

export default function Pipeline({ openItem, onNew, clients, lockClient }) {
  const { data: items, reload } = useLive('/api/items');
  const [kind, setKind] = useState('all');
  const [space] = useSpace();
  const who = lockClient || space;
  const [q, setQ] = useState('');
  const [over, setOver] = useState(null);
  const [dragId, setDragId] = useState(null);
  const toast = useToast();
  const narrow = useNarrow();

  const recentLive = (i) => i.stage !== 'published' || Date.parse(i.published_at || i.updated_at) > Date.now() - 10 * 864e5;
  const list = (items || []).filter((i) => (kind === 'all' || i.kind === kind) && (who === 'all' || i.client === who) && recentLive(i) && (!q || `${niceTitle(i)} ${i.hook || ''}`.toLowerCase().includes(q.toLowerCase())));
  const cMap = Object.fromEntries((clients || []).map((c) => [c.slug, c]));
  const inCol = (s) => list.filter((i) => i.stage === s || (s === 'review' && i.stage === 'failed') || (s === 'scheduled' && i.stage === 'publishing'));
  // The post due soonest on top (anything overdue first); undated cards keep their order at the end. sort() is stable.
  const due = (i) => (i.scheduled_at ? Date.parse(i.scheduled_at) : Infinity);
  const col = (s) => (['idea', 'published'].includes(s) ? inCol(s) : inCol(s).sort((a, b) => due(a) - due(b) || 0));
  // The day a card is planned for, until it's scheduled; a day that went by says so.
  const dayWords = (i) => { const d = new Date(i.scheduled_at); return `${d < new Date() ? 'Was ' : ''}${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`; };
  const dayChip = (i) => {
    if (!i.scheduled_at || ['scheduled', 'publishing', 'published', 'failed'].includes(i.stage)) return null;
    const d = new Date(i.scheduled_at), gone = d < new Date();
    return <span className="chip sm" title={gone ? 'Its day went by' : 'Planned for'}><Icon name={gone ? 'CalendarClock' : 'CalendarDays'} size={12} />{gone ? 'Was ' : ''}{d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>;
  };

  const drop = async (stage) => {
    setOver(null);
    const it = items.find((i) => i.id === dragId);
    setDragId(null);
    if (!it || it.stage === stage) return;
    if (stage === 'published') return toast('Posts go live from the Post button', 'err');
    if (stage === 'scheduled') { openItem(it.id); return toast('Pick a time to schedule'); }
    try { await api(`/api/items/${it.id}`, { method: 'PATCH', body: { stage, seen: seenOf(it) } }); reload(); }
    catch (e) { toast(e.message, 'err'); }
  };

  return (
    <div className={lockClient ? '' : narrow ? 'page' : 'page pipe'} style={{ maxWidth: 'none' }}>
      {!lockClient && <div className="ph">
        <div><div className="eyebrow">{list.length} post{list.length === 1 ? '' : 's'}</div><h1>Pipeline</h1></div>
      </div>}
      <div className="filters">
        {narrow && !lockClient && <SpaceSwitch clients={clients} />}
        {narrow ? <Pick label="Kind of post" value={kind} onChange={setKind} options={[['all', 'All kinds'], ...Object.entries(KINDS).map(([k, v]) => [k, v.label])]} /> : <div className="seg">
          <button className={kind === 'all' ? 'on' : ''} onClick={() => setKind('all')}>All</button>
          {Object.entries(KINDS).map(([k, v]) => (
            <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}><Icon name={v.icon} size={14} />{v.label}</button>
          ))}
        </div>}
        {!narrow && !lockClient && <SpaceSwitch clients={clients} />}
        <div className="row pl-find">
          <input className="input" placeholder="Filter…" value={q} onChange={(e) => setQ(e.target.value)} style={{ height: 36 }} />
        </div>
      </div>
      {narrow ? <OneStage col={col} ready={!!items} openItem={openItem} onNew={onNew} dayWords={dayWords} who={who} spaces={cMap} /> : <div className="board">
        {BOARD_STAGES.map((s) => {
          const cards = col(s);
          const st = STAGES[s];
          return (
            <div key={s} className={`colm ${over === s ? 'drop' : ''} ${cards.length ? '' : 'slim'}`} style={{ '--c': st.color }} title={cards.length ? '' : `${st.label}: drop here`}
              onDragOver={(e) => { if (hasFiles(e)) return; e.preventDefault(); setOver(s); }} onDragLeave={() => setOver((o) => (o === s ? null : o))} onDrop={(e) => !hasFiles(e) && drop(s)}>
              <div className="colm-h"><Icon name={st.icon} size={16} className="ic" /><b>{st.label}</b><span className={`badge ${s === 'review' && cards.length ? 'hot' : ''}`}>{cards.length}</span></div>
              <div className="colm-bar" />
              <div className="colm-body">
                {cards.map((i) => (
                  <div key={i.id} className={`kcard ${coverOf(i) ? '' : 'nopic'} ${dragId === i.id ? 'dragging' : ''} ${i.stage === 'failed' ? 'failed' : ''}`} draggable
                    onDragStart={() => setDragId(i.id)} onDragEnd={() => setDragId(null)} onClick={() => openItem(i.id)}
                    role="button" tabIndex={0} aria-label={niceTitle(i)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openItem(i.id))}>
                    {coverOf(i) && <Thumb src={coverOf(i)} kind={i.kind} count={i.media.length} duration={i.kind === 'reel' ? i.media[0]?.duration : null} trial={i.trial} stage={i.stage} />}
                    <div className="ti">{niceTitle(i)}</div>
                    <div className="meta">
                      {i.stage === 'failed' ? <span className="chip sm" style={{ color: 'var(--bad)' }}><Icon name="TriangleAlert" size={12} />Failed</span>
                        : i.stage === 'scheduled' ? <span className="chip sm"><Icon name="Clock" size={12} />{until(i.scheduled_at)}</span>
                        : i.stage === 'published' ? <span className="chip sm"><Icon name="Radio" size={12} color="var(--good)" />{ago(i.published_at)}</span>
                        : !(coverOf(i) && i.scheduled_at) && <KindChip kind={i.kind} sm />}
                      {dayChip(i)}
                      {i.trial && <TrialChip sm />}
                      {cMap[i.client] && !cMap[i.client].house && <span className="cav" title={cMap[i.client].name} style={{ '--c': cMap[i.client].color, width: 20, height: 20, fontSize: 8.5, marginLeft: 'auto' }}>{cMap[i.client].name.split(' ').map((w) => w[0]).slice(0, 2).join('')}</span>}
                      <Actor actor={i.created_by} size="sm" />
                    </div>
                    {!coverOf(i) && <ProgressLine stage={i.stage} />}
                  </div>
                ))}
                {!cards.length && <div className="colm-empty">Drop here</div>}
              </div>
              {!cards.length && s === 'idea' && over !== s && <button className="btn ghost sm icon add" title="New idea" onClick={() => onNew('reel', 'idea')}><Icon name="Plus" size={15} /></button>}
            </div>
          );
        })}
      </div>}
    </div>
  );
}

// On the phone: one stage at a time. Side-by-side columns there are a page as tall as the longest one, mostly empty.
let last = null; // the stage you were on, while the app is open
function OneStage({ col, ready, openItem, onNew, dayWords, who, spaces }) {
  const [picked, setPicked] = useState(last);
  const bar = useRef();
  const counts = Object.fromEntries(BOARD_STAGES.map((s) => [s, col(s).length]));
  // Opens on what needs you: posts waiting for a review, else the first stage with something in it.
  const stage = picked || (counts.review ? 'review' : BOARD_STAGES.find((s) => counts[s])) || 'idea';
  const cards = col(stage);
  useEffect(() => { const on = bar.current?.querySelector('.on'); if (on) bar.current.scrollTo({ left: on.offsetLeft - 60 }); }, [stage, ready]);
  const when = (i) => (i.stage === 'failed' ? <span className="os-bad">Didn’t post</span> : i.stage === 'published' ? <span>Live {ago(i.published_at)}</span>
    : i.stage === 'scheduled' ? <span>{until(i.scheduled_at)}</span> : <span>{i.scheduled_at ? dayWords(i) : 'No day yet'}</span>);
  return (
    <>
      <div className="os-bar" ref={bar} role="tablist" aria-label="Stage">
        {BOARD_STAGES.map((s) => (
          <button key={s} role="tab" aria-selected={s === stage} className={s === stage ? 'on' : ''} onClick={() => { last = s; setPicked(s); }}>
            {STAGES[s].label}<span className={s === 'review' && counts[s] ? 'hot' : ''}>{counts[s]}</span>
          </button>
        ))}
      </div>
      <div className="pl-rows os-rows" role="tabpanel" aria-label={STAGES[stage].label}>
        {cards.map((i) => (
          <div key={i.id} className="pl-row" role="button" tabIndex={0} aria-label={niceTitle(i)} onClick={() => openItem(i.id)}
            onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), openItem(i.id))}>
            <div className="pl-post">
              {coverOf(i) ? <img src={thumbSrc(coverOf(i))} alt="" loading="lazy" /> : <span className="ph-ic"><Icon name={KINDS[i.kind]?.icon || 'Image'} size={16} /></span>}
              <ProgressLine stage={i.stage} />
            </div>
            <div className="os-t">
              <b>{niceTitle(i)}</b>
              <span>{when(i)}<i>·</i>{KINDS[i.kind]?.label || i.kind}{who === 'all' && spaces[i.client] && <><i>·</i>{spaces[i.client].name}</>}</span>
            </div>
          </div>
        ))}
        {ready && !cards.length && <Empty icon={STAGES[stage].icon} title={`Nothing in ${STAGES[stage].label}`} sub={stage === 'idea' ? 'Start one and it waits here.' : 'Posts show up here as they move along.'}>
          {stage === 'idea' && <button className="btn" onClick={() => onNew('reel', 'idea')}><Icon name="Plus" size={16} />New idea</button>}
        </Empty>}
      </div>
    </>
  );
}
