// Read what Claude drafted: one post's caption per screen, soonest first. "Looks good" takes the drafted mark off
// (meta.captionsBy = 'read') and shows the next one. Nothing here approves, moves or schedules a post.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, Empty, Loading } from '../components/ui.jsx';
import { useLive, niceTitle, thumbSrc, useNarrow, timeLabel } from '../lib/api.js';
import { captionUnread } from '../lib/rules.js';
import { PLATFORM, countFor } from '../lib/platforms.js';
import { KINDS } from '../lib/meta.js';
import { accountsOf, useStudio, JobState, ResultCard, tagsOf } from '../components/Studio.jsx';
import SpaceSwitch, { useSpace, spaceLabel } from '../components/SpaceSwitch.jsx';
import { keys } from '../lib/keys.js';

const when = (iso) => `${new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}, ${timeLabel(iso)}`;
const list = (xs) => (xs.length < 2 ? xs[0] : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

export default function Captions({ clients, editItem }) {
  const { data: items, error, reload } = useLive('/api/items');
  const [space] = useSpace();
  const [ids, setIds] = useState(null); // fixed when the page opens, so a read one doesn't move the rest
  const [at, setAt] = useState(0);
  const [read, setRead] = useState([]);
  useEffect(() => {
    if (!items) return;
    setIds(items.filter((i) => captionUnread(i) && (space === 'all' || i.client === space))
      .sort((a, b) => (Date.parse(a.scheduled_at) || 9e15) - (Date.parse(b.scheduled_at) || 9e15)).map((i) => i.id));
    setAt(0); setRead([]);
  }, [!!items, space]);

  if (!items || !ids) return <div className="page"><Loading error={error} retry={reload} /></div>;
  const item = items.find((i) => i.id === ids[at]);
  const left = ids.filter((id) => !read.includes(id)).length;
  const go = (n) => { setAt(Math.max(0, Math.min(ids.length, n))); document.querySelector('.main')?.scrollTo({ top: 0 }); };
  return (
    <div className="page cr">
      <div className="ph">
        <div><span className="eyebrow">Claude drafted these from your scripts</span><h1>Captions to read</h1></div>
        <div className="acts"><SpaceSwitch clients={clients} /></div>
      </div>
      {!item ? (
        <div className="card">
          <Empty icon="CircleCheck" title={!ids.length || !left ? 'Every caption is read' : `${read.length} read, ${left} skipped`}
            sub={!ids.length ? 'Captions Claude writes for you show up here until you’ve read them.' : 'Each post still waits for your OK before it goes anywhere.'}>
            {left > 0 && ids.length > 0 ? <button className="btn primary" onClick={() => { setIds(ids.filter((id) => !read.includes(id))); setRead([]); go(0); }}>Read the skipped ones</button>
              : <a className="btn" href="#/planner">Open the Planner</a>}
          </Empty>
        </div>
      ) : (
        <One key={item.id} item={item} clients={clients} reload={reload} n={at + 1} of={ids.length} done={read.includes(item.id)}
          onBack={at > 0 ? () => go(at - 1) : null} onSkip={() => go(at + 1)} onOpen={() => editItem(item.id)}
          onRead={() => { setRead((r) => [...new Set([...r, item.id])]); go(at + 1); }} />
      )}
    </div>
  );
}

function One({ item, clients, reload, n, of, done, onBack, onSkip, onOpen, onRead }) {
  const st = useStudio(item.id, item, reload);
  const narrow = useNarrow();
  const [script, setScript] = useState(false);
  const accounts = accountsOf(item, st.meta);
  const textOf = (p) => item.captions?.[p] || (p === 'instagram' ? item.caption : '') || '';
  // Accounts with the same words share one box, and a change goes to all of them. Fixed while the post is open.
  const groups = useMemo(() => {
    const m = new Map();
    for (const p of accounts) if (textOf(p).trim()) m.set(textOf(p), [...(m.get(textOf(p)) || []), p]);
    return [...m.values()];
  }, [item.id]);
  const boxes = useRef({}); // what each box still has to save
  const finish = async () => { await Promise.all(Object.values(boxes.current).map((f) => f())); st.setMeta({ captionsBy: 'read' }); onRead(); };
  const fin = useRef(finish); fin.current = finish;
  useEffect(() => {
    const k = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !document.querySelector('.sheet, .pvw, .dlg')) { e.preventDefault(); fin.current(); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const cj = st.job('caption');
  const use = (r) => {
    const tags = tagsOf(r.hashtags).join(' '), { caption: _, ...rest } = st.meta.assist || {};
    st.save({ captions: (now) => ({ ...now, ...Object.fromEntries(accounts.map((p) => [p, r.text])) }) }, { ...(tags ? { hashtags: tags } : {}), assist: rest });
  };
  const thumb = (item.meta?.coverSource && item.meta?.cover) || item.media?.[0]?.thumb;
  const words = (item.script || '').trim();
  return (
    <div className="cr-one">
      <div className="card cr-main">
        <div className="cr-top">
          <span className="cr-pic">{thumb ? <img src={thumbSrc(thumb)} alt="" /> : <Icon name={KINDS[item.kind]?.icon} size={18} />}</span>
          <div className="cr-who">
            <b>{niceTitle(item)}</b>
            <span>{[item.scheduled_at && when(item.scheduled_at), spaceLabel(item.client, clients)].filter(Boolean).join(' · ')}</span>
          </div>
          <div className="cr-nav">
            <button className="ibtn" onClick={onBack || undefined} disabled={!onBack} aria-label="The one before"><Icon name="ChevronLeft" size={18} /></button>
            <span className="mono">{n} of {of}</span>
            <button className="ibtn" onClick={onSkip} aria-label="The next one"><Icon name="ChevronRight" size={18} /></button>
          </div>
        </div>
        {groups.map((ps) => <Box key={ps[0]} ps={ps} text={textOf(ps[0])} all={groups.length === 1 && ps.length === accounts.length} st={st} reg={boxes} />)}
        <label className="cr-tags"><span className="label">Hashtags</span>
          <input className="input" value={st.meta.hashtags ?? ''} onChange={(e) => st.setMeta({ hashtags: e.target.value }, 550)} placeholder="None" /></label>
        <JobState st={st} kind="caption" />
        {cj.result?.text && (
          <ResultCard title="Another version" onUse={() => use(cj.result)} onDiscard={() => st.dismiss('caption')}>
            <div className="st-pre">{cj.result.text}</div>
            {cj.result.hashtags && <div className="faint st-small">{tagsOf(cj.result.hashtags).join(' ')}</div>}
          </ResultCard>
        )}
        <div className="cr-acts">
          <button className="btn primary" onClick={finish} title={keys('Looks good  ⌘↩')}><Icon name="Check" size={16} />{done ? 'Still good' : 'Looks good'}</button>
          <button className="btn" onClick={onSkip}>Skip</button>
          <span className="grow" />
          {st.claudeOk && !cj.result?.text && <button className="btn ghost" onClick={() => st.assist('caption')} disabled={cj.running}><Icon name="Sparkles" size={16} />Another version</button>}
          <button className="btn ghost" onClick={onOpen}>Open post</button>
        </div>
      </div>
      {words && (
        <div className="card cr-script">
          <button className="cr-sh" onClick={() => setScript(!script)} aria-expanded={!narrow || script} disabled={!narrow}>
            <b>The script it came from</b>{narrow && <Icon name={script ? 'ChevronUp' : 'ChevronDown'} size={16} />}
          </button>
          {(!narrow || script) && <div className="cr-words">{words}</div>}
        </div>
      )}
    </div>
  );
}

// One text for one or more accounts. It grows with its words, and saves by itself a moment after typing stops.
function Box({ ps, text, all, st, reg }) {
  const [v, setV] = useState(text);
  const el = useRef(), t = useRef(), left = useRef(null); // left: typed and not sent yet
  useEffect(() => { if (left.current === null) setV(text); }, [text]);
  useEffect(() => { const e = el.current; e.style.height = 'auto'; e.style.height = `${e.scrollHeight + 2}px`; }, [v]);
  const send = async () => {
    clearTimeout(t.current);
    const x = left.current;
    if (x === null) return;
    await st.save({ captions: (now) => ({ ...now, ...Object.fromEntries(ps.map((p) => [p, x])) }) });
    if (left.current === x) left.current = null;
  };
  const last = useRef(send); last.current = send;
  useEffect(() => { reg.current[ps[0]] = () => last.current(); return () => { delete reg.current[ps[0]]; last.current(); }; }, []);
  const tight = ps.map((p) => ({ p, n: countFor(p, v), max: PLATFORM[p].limit })).sort((a, b) => a.max - a.n - (b.max - b.n))[0];
  return (
    <div className="cr-box">
      <div className="cr-for">
        {ps.map((p) => <Icon key={p} name={PLATFORM[p].icon} size={15} style={{ color: PLATFORM[p].color }} />)}
        <span className="grow">{all && ps.length > 2 ? `Same words on all ${ps.length}` : all && ps.length > 1 ? `Same words on ${list(ps.map((p) => PLATFORM[p].label))}` : list(ps.map((p) => PLATFORM[p].label))}</span>
        {tight.n > tight.max && <span className="st-warn"><Icon name="CircleAlert" size={13} />{tight.n - tight.max} over on {PLATFORM[tight.p].label}</span>}
      </div>
      <textarea ref={el} className="textarea" rows={4} value={v} aria-label={`Caption for ${list(ps.map((p) => PLATFORM[p].label))}`}
        onChange={(e) => { setV(e.target.value); left.current = e.target.value; clearTimeout(t.current); t.current = setTimeout(() => last.current(), 600); }} />
    </div>
  );
}
