import { useMemo, useState } from 'react';
import { Icon, Thumb, Empty, Loading, useToast } from '../components/ui.jsx';
import { KINDS } from '../lib/meta.js';
import { PLATFORM } from '../lib/platforms.js';
import { api, useLive, fmt } from '../lib/api.js';
import SpaceSwitch, { useSpace } from '../components/SpaceSwitch.jsx';
import CopyTemplate from '../components/CopyTemplate.jsx';

// Insights: every connected account (server/results.js). The accounts, the posts that beat their account's usual, what
// format and day do best, and every post. Tapping an account narrows the page to it.
const SORTS = [['time', 'Newest'], ['main', 'Best'], ['likes', 'Likes'], ['comments', 'Comments'], ['saves', 'Saves']];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const PAGE = 24;
const times = (x) => `${x >= 10 ? Math.round(x) : x.toFixed(1).replace(/\.0$/, '')}\u00d7`;
const shortDay = (t) => new Date(t).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', ...(new Date(t).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
const what = (p, n) => (p === 'youtube' ? `subscriber${n === 1 ? '' : 's'}` : `follower${n === 1 ? '' : 's'}`);
const unit = (by, n) => (by === 'views' ? `view${n === 1 ? '' : 's'}` : `reaction${n === 1 ? '' : 's'}`);
// The middle "times the usual" per group, so one runaway post can't carry it; a group needs 3 posts to say anything.
const averages = (posts, key) => {
  const g = new Map();
  for (const p of posts) if (p.x != null) { const k = key(p); g.set(k, [...(g.get(k) || []), p.x]); }
  return [...g].map(([k, v]) => { const s = v.sort((a, b) => a - b); return { k, n: s.length, avg: (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 }; }).filter((x) => x.n > 2);
};

export default function Insights({ dash, clients, editItem }) {
  const { data, error } = useLive('/api/results');
  const [space] = useSpace();
  const [acct, setAcct] = useState(null);
  const [sort, setSort] = useState('time');
  const [shown, setShown] = useState(PAGE);

  const accounts = (data?.accounts || []).filter((a) => space === 'all' || a.space === space);
  const picked = accounts.find((a) => a.id === acct) || null;
  const posts = useMemo(() => (data?.posts || []).filter((p) => (space === 'all' || p.space === space) && (!picked || p.account === picked.id)), [data, space, picked?.id]);
  const hits = useMemo(() => posts.filter((p) => p.hit).sort((a, b) => b.x - a.x).slice(0, 12), [posts]);
  const kinds = averages(posts, (p) => p.kind).sort((a, b) => b.avg - a.avg);
  const days = averages(posts, (p) => new Date(p.time).getDay());
  const sorts = SORTS.filter(([k]) => k === 'time' || posts.some((p) => p[k]));
  const by = sorts.some(([k]) => k === sort) ? sort : 'time';
  const sorted = useMemo(() => [...posts].sort((a, b) => (by === 'time' ? 0 : (b[by] || 0) - (a[by] || 0)) || Date.parse(b.time) - Date.parse(a.time)), [posts, by]);
  const field = by === 'time' ? 'main' : by;
  const max = Math.max(1, ...posts.map((p) => p[field] || 0));
  const reached = accounts.filter((a) => (!picked || a.id === picked.id) && a.reach?.some((d) => d.reach > 0)).sort((a, b) => b.followers - a.followers);

  const head = (
    <div className="ph">
      <div><span className="eyebrow">Every account</span><h1>Insights</h1></div>
      {data?.accounts?.length > 1 && <div className="acts"><SpaceSwitch clients={clients} /></div>}
    </div>
  );
  if (!data) return <div className="page">{head}{error ? <div className="card"><Empty icon="CloudOff" title="Couldn’t load your numbers" sub={error.message} /></div> : <Loading />}</div>;
  if (!data.accounts.length) return (
    <div className="page">{head}
      <div className="card"><Empty icon="ChartNoAxesColumnIncreasing" title="Connect an account to see what’s working" sub="Followers, views and the posts that beat your usual, for every account.">
        <a className="btn primary" href="#/settings/accounts"><Icon name="Plus" size={16} />Connect an account</a>
      </Empty></div>
    </div>
  );
  if (!accounts.length) return <div className="page">{head}<div className="card"><Empty icon="ChartNoAxesColumnIncreasing" title="No accounts here yet" sub="Connect one in Settings, then its numbers show up here." /></div></div>;

  return (
    <div className="page">
      {head}
      <div className="in-accts">
        {accounts.map((a) => (
          <button key={a.id} className={`card in-acct ${picked?.id === a.id ? 'on' : ''}`} aria-pressed={picked?.id === a.id} onClick={() => { setAcct(picked?.id === a.id ? null : a.id); setShown(PAGE); }}>
            <span className="in-who"><Icon name={PLATFORM[a.platform].icon} size={16} /><span className="ellip">{a.name}</span></span>
            <span className="in-n"><b>{fmt(a.followers)}</b> {what(a.platform, a.followers)}</span>
            <span className="in-s">{a.change ? <em className={a.change > 0 ? 'up' : 'down'}>{a.change > 0 ? '+' : '\u2212'}{fmt(Math.abs(a.change))} in {a.over} day{a.over === 1 ? '' : 's'}</em> : a.over >= 7 ? `Same as ${a.over} days ago` : a.month ? `${a.month} post${a.month === 1 ? '' : 's'} in 30 days` : 'No posts in 30 days'}</span>
            <span className="in-s">{a.usual != null ? `Usually ${fmt(Math.round(a.usual))} ${unit(a.by, Math.round(a.usual))} a post` : a.count ? `${a.needs} more post${a.needs === 1 ? '' : 's'} to know your usual` : 'Nothing posted yet'}</span>
          </button>
        ))}
      </div>

      {hits.length > 0 && (
        <section className="in-sec">
          <div className="rowh"><h3>Beat your usual</h3><span className="meta">last 12 months</span></div>
          <div className="in-hits">
            {hits.map((p) => <Hit key={p.account + p.id} p={p} editItem={editItem} />)}
          </div>
        </section>
      )}

      {(kinds.length > 1 || days.length > 3) && (
        <div className="in-two">
          {kinds.length > 1 && (
            <div className="card pad">
              <div className="card-h"><h3>By format</h3><span className="faint in-cap">against your usual</span></div>
              <div className="hbars">
                {kinds.map((b) => (
                  <div className="hbar" key={b.k}>
                    <span className="row" style={{ gap: 8 }}><Icon name={KINDS[b.k].icon} size={16} color="var(--text-3)" />{KINDS[b.k].label}s</span>
                    <span className="tr"><i style={{ width: `${(b.avg / kinds[0].avg) * 100}%` }} /></span>
                    <b title={`${b.n} posts`}>{times(b.avg)}</b>
                  </div>
                ))}
              </div>
            </div>
          )}
          {days.length > 3 && <ByDay days={days} />}
        </div>
      )}

      {reached.map((a) => <Reach key={a.id} a={a} />)}

      <section className="in-sec">
        <div className="rowh in-all"><h3>Every post</h3><span className="meta">{sorted.length}</span>
          {sorts.length > 1 && <div className="seg">{sorts.map(([k, l]) => <button key={k} className={by === k ? 'on' : ''} onClick={() => { setSort(k); setShown(PAGE); }}>{l}</button>)}</div>}
        </div>
        <div className="heat">
          {sorted.slice(0, shown).map((p) => (
            <a key={p.account + p.id} href={p.link || undefined} target="_blank" rel="noreferrer" title={p.text}>
              <Thumb src={p.thumb} kind={p.kind}><span className="in-pl"><Icon name={PLATFORM[p.platform].icon} size={12} /></span></Thumb>
              <span className="hb"><i style={{ width: `${((p[field] || 0) / max) * 100}%` }} /></span>
              <span className="ms"><span>{p[field] == null ? '\u2013' : fmt(p[field])} <i>{by === 'time' || by === 'main' ? unit(p.by, p[field]) : by}</i></span><span className="faint">{shortDay(p.time)}</span></span>
            </a>
          ))}
        </div>
        {!sorted.length && <div className="card"><Empty icon="Images" title="No posts yet" sub="They show up here within 20 minutes of going out." /></div>}
        {sorted.length > shown && <button className="btn in-more" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, sorted.length - shown)} more</button>}
      </section>
    </div>
  );
}

// People reached each day, with the best day named: that's the day to look back at.
function Reach({ a }) {
  const day = (d) => shortDay(`${d.day}T12:00`), best = a.reach.reduce((x, d) => (d.reach > x.reach ? d : x));
  return (
    <div className="card pad in-sec">
      <div className="card-h"><h3>Daily reach</h3><span className="faint in-cap">{a.name}, last {a.reach.length} days</span></div>
      <div className="bars in-reach" role="img" aria-label={`People reached each day. Best: ${fmt(best.reach)} on ${day(best)}`}>
        {a.reach.map((d) => <div key={d.day} className={d === best ? 'best' : ''} data-v={`${day(d)} \u00b7 ${fmt(d.reach)}`} style={{ height: `${Math.max(1, (d.reach / best.reach) * 100)}%` }} />)}
      </div>
      <div className="in-ends"><span>{day(a.reach[0])}</span><span>Best: <b>{fmt(best.reach)}</b> on {day(best)}</span><span>{day(a.reach.at(-1))}</span></div>
    </div>
  );
}

// A post that did well, and one tap to do it again: Claude studies an Instagram post and drafts a follow-up; anything else
// becomes an idea card with the numbers and the link.
function Hit({ p, editItem }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const label = 'Do it again';
  const idea = async () => {
    setBusy(true);
    try {
      const it = await api('/api/items', { method: 'POST', body: { title: `Again: ${p.text || 'a post that did well'}`.slice(0, 90), kind: p.kind, client: p.space, stage: 'idea',
        notes: `${times(p.x)} your usual on ${PLATFORM[p.platform].label}: ${fmt(p.main)} ${unit(p.by, p.main)} (${shortDay(p.time)}).\n${p.link || ''}` } });
      toast('Added to your ideas');
      editItem?.(it.id);
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  return (
    <div className="in-hit">
      <a href={p.link || undefined} target="_blank" rel="noreferrer" className="in-pic" title={p.text}>
        <Thumb src={p.thumb} kind={p.kind} />
        <span className="in-x">{times(p.x)}</span>
      </a>
      <b className="in-t">{p.text || 'No caption'}</b>
      <span className="in-s"><Icon name={PLATFORM[p.platform].icon} size={12} />{fmt(p.main)} {unit(p.by, p.main)} · {shortDay(p.time)}</span>
      {p.code
        ? <CopyTemplate code={p.code} client={p.space} label={label} className="btn sm" onOpen={editItem}
            note="This is our own post and it did much better than usual. Make a follow-up to it: the same format, pace and kind of hook, with a new angle. Do not repeat its words."
            post={{ username: p.name.replace(/^@/, ''), format: p.kind === 'post' ? 'image' : p.kind, caption: p.text, thumb: p.thumb, x: times(p.x) }} />
        : <button className="btn sm" disabled={busy} onClick={idea}><Icon name={busy ? 'Loader' : 'Copy'} size={14} className={busy ? 'spin' : ''} />{label}</button>}
    </div>
  );
}

function ByDay({ days }) {
  const top = Math.max(...days.map((d) => d.avg));
  const best = top >= 1.3 ? days.find((d) => d.avg === top) : null; // under that, the days are about the same
  return (
    <div className="card pad">
      <div className="card-h"><h3>By day</h3><span className="faint in-cap">{best ? `${DAYS[best.k]} does best, ${times(best.avg)} your usual` : 'No day stands out yet'}</span></div>
      <div className="in-days">
        {[1, 2, 3, 4, 5, 6, 0].map((k) => {
          const d = days.find((x) => x.k === k);
          return (
            <div key={k} className={d && d === best ? 'on' : ''} title={d ? `${d.n} posts` : 'Not enough posts'}>
              <span className="v">{d ? times(d.avg) : ''}</span>
              <i style={{ height: `${d ? Math.max(4, (d.avg / top) * 72) : 2}px` }} />
              <span>{DAYS[k]}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
