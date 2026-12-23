// Trending beyond the library (server/trendfind.js): saved keywords, Instagram's posts about a keyword, and any business or
// creator account looked up through the owner's own Instagram. Every post found here can be copied like a library post.
import { useEffect, useRef, useState } from 'react';
import { Icon, Empty, Loading, useToast, tap } from './ui.jsx';
import { api, useLive, since, fmt } from '../lib/api.js';
import { Pic, times, kindOf, isReel, dur, nums, shortDay, ReelPlayer, EmbedPlayer, Caption } from '../views/Swipe.jsx';
import CopyTemplate from './CopyTemplate.jsx';
import '../styles/trend.css';

// One question to Instagram and its answer. Asked once per question (the free searches are 200 a day), never on live updates.
function useAsk(url) {
  const [st, setSt] = useState({ url: null });
  const live = useRef(url);
  live.current = url;
  const ask = (fresh) => {
    setSt((x) => ({ ...(x.url === url ? x : {}), url, busy: true, error: null }));
    api(`${url}${fresh ? '&fresh=1' : ''}`).then((data) => live.current === url && setSt({ url, data }), (error) => live.current === url && setSt((x) => ({ url, data: x.data, error })));
  };
  useEffect(() => { if (url) ask(); }, [url]);
  return { ...(st.url === url ? st : { busy: !!url }), again: () => ask(true) };
}

// ---------- saved keywords ----------
export function KeywordBar({ file, q, onPick }) {
  const toast = useToast();
  const { data, setData } = useLive(`/api/trending/keywords?file=${file}`);
  const keys = Array.isArray(data) ? data : [];
  const word = q.trim(), is = (k) => k.q.toLowerCase() === word.toLowerCase();
  const save = async () => { try { setData(await api('/api/trending/keywords', { method: 'POST', body: { file, q: word } })); } catch (e) { toast(e.message, 'err'); } };
  const drop = async (k) => { try { setData(await api(`/api/trending/keywords?file=${file}&q=${encodeURIComponent(k.q)}`, { method: 'DELETE' })); } catch (e) { toast(e.message, 'err'); } };
  if (!data) return <div className="tf-keys" />;
  return (
    <div className="tf-keys" role="group" aria-label="Saved keywords">
      {word.length > 1 && !keys.some(is) && <button className="btn sm" onClick={save}><Icon name="Bookmark" size={14} />Save “{word}”</button>}
      {keys.map((k) => (
        <span key={k.q} className={`tf-key ${is(k) ? 'on' : ''}`}>
          <button onClick={() => onPick(is(k) ? '' : k.q)} title={`${k.n} in your library`}>{k.q}{k.n > 0 && <i>{fmt(k.n)}</i>}</button>
          <button className="tf-x" onClick={() => drop(k)} aria-label={`Remove ${k.q}`} title="Remove"><Icon name="X" size={12} /></button>
        </span>
      ))}
      {!keys.length && word.length < 2 && <span className="tf-hint">Search, then save it. It stays here.</span>}
    </div>
  );
}

// ---------- the posts ----------
function FindTile({ p, onOpen }) {
  const t = times(p), k = kindOf(p), reel = isReel(p);
  return (
    <div className="sb-tile" {...tap(() => onOpen(p))}>
      <div className="sb-poster">
        <Pic src={p.thumb} icon={k.icon} />
        <span className="sb-k"><Icon name={k.icon} size={12} />{p.format === 'carousel' && p.slides > 1 ? p.slides : reel && p.duration ? dur(p.duration) : ''}</span>
        {t && <span className={`sb-xb ${t.hot ? 'hot' : t.warm ? 'warm' : ''}`} title={`${t.text} this account’s usual ${t.k}`}>{t.text}<i>{t.k}</i></span>}
        <span className="sb-pl"><Icon name={reel ? 'Play' : 'GalleryHorizontal'} size={22} /></span>
      </div>
      <div className="sb-info">
        <div className="sb-u"><b>@{p.username}</b><span>{shortDay(p.posted)}</span></div>
        <div className="sb-st">{nums(p).filter((n) => n.k !== 'reach' && n.k !== 'saves').map((n) => <span key={n.k} title={n.k}><Icon name={n.ic} size={12} />{n.hidden ? 'hidden' : fmt(n.v)}</span>)}</div>
      </div>
    </div>
  );
}
const Grid = ({ posts, onOpen }) => <div className="sb-grid">{posts.map((p) => <FindTile key={p.code} p={p} onOpen={(x) => onOpen(x, posts)} />)}</div>;
const Asked = ({ st, children }) => (
  <div className="tf-asked"><span>{children}</span>{st.data?.at && <span title={st.data.old || ''}>Checked {since(new Date(st.data.at).toISOString())}{st.data.old ? ', couldn’t check again' : ''}</span>}
    <button className="btn ghost sm" disabled={st.busy} onClick={st.again}><Icon name="RefreshCw" size={13} className={st.busy ? 'spin' : ''} />Check again</button></div>
);
const Failed = ({ st }) => <div className="card"><Empty icon="CircleAlert" title={st.error.message}><button className="btn sm" onClick={st.again}>Try again</button></Empty></div>;

export function InstagramPosts({ q, onOpen }) {
  const st = useAsk(q.length > 1 ? `/api/trending/posts?q=${encodeURIComponent(q)}` : null);
  if (q.length < 2) return <div className="card"><Empty icon="Search" title="Search all of Instagram" sub="Type a topic above, like “morning routine”, or tap a saved keyword." /></div>;
  if (st.error && !st.data) return <Failed st={st} />;
  if (!st.data) return <div className="card"><Loading /></div>;
  if (!st.data.posts.length) return <div className="card"><Empty icon="SearchX" title={`Instagram has no reels for “${q}”`} sub="Try fewer or simpler words." /></div>;
  return <>
    <Asked st={st}>{st.data.posts.length} reels about “{q}”, most views first</Asked>
    <Grid posts={st.data.posts} onOpen={onOpen} />
  </>;
}

// ---------- accounts ----------
export function AccountFind({ q, file, groups, onPick, onOpen }) {
  const exact = q.startsWith('@') || /instagram\.com\//i.test(q);
  if (q.replace('@', '').length < 2) return <div className="card"><Empty icon="AtSign" title="Look up any account" sub="Type an @handle for its best recent posts, or a name to find the handle. It goes through your own Instagram, and nobody is told." /></div>;
  return exact ? <Profile q={q} file={file} groups={groups} onPick={onPick} onOpen={onOpen} /> : <People q={q} onPick={onPick} />;
}

function People({ q, onPick, title }) {
  const st = useAsk(`/api/trending/accounts?q=${encodeURIComponent(q)}`);
  if (st.error && !st.data) return <Failed st={st} />;
  if (!st.data) return <div className="card"><Loading /></div>;
  if (!st.data.accounts.length) return <div className="card"><Empty icon="SearchX" title={`No accounts found for “${q}”`} sub="Try the exact @handle." /></div>;
  return <>
    <Asked st={st}>{title || `Accounts matching “${q}”`}</Asked>
    <div className="card tf-people">
      {st.data.accounts.map((a) => (
        <button key={a.username} className="tf-person" disabled={a.locked} onClick={() => onPick(`@${a.username}`)} title={a.locked ? 'This account is private' : `See @${a.username}’s posts`}>
          <Face a={a} />
          <span className="tf-who"><b>@{a.username}</b><i>{[a.name, a.about].filter(Boolean).join(' · ')}</i></span>
          {a.watched && <span className="chip sm"><Icon name="Eye" size={11} />Watching</span>}
          <span className="tf-n"><b>{fmt(a.followers)}</b><i>followers</i></span>
          <Icon name={a.locked ? 'Lock' : 'ChevronRight'} size={16} />
        </button>
      ))}
    </div>
  </>;
}
const Face = ({ a, size = 40 }) => {
  const [bad, setBad] = useState(false);
  return <span className="tf-face" style={{ width: size, height: size }}>{a.avatar && !bad ? <img src={a.avatar} alt="" onError={() => setBad(true)} /> : (a.name || a.username)[0].toUpperCase()}</span>;
};

function Profile({ q, file, groups, onPick, onOpen }) {
  const [sort, setSort] = useState('best');
  const st = useAsk(`/api/trending/account?handle=${encodeURIComponent(q)}`);
  if (st.error && !st.data) return <Failed st={st} />;
  const a = st.data;
  if (!a) return <div className="card"><Loading /></div>;
  if (a.missing) return <>
    <p className="tf-asked"><span>@{a.missing} isn’t a business or creator account, or it’s spelled differently. Instagram only lets apps look those up.</span></p>
    <People q={a.missing} onPick={onPick} title="Close matches" />
  </>;
  const best = (p) => Math.max(p.score || 0, p.cOk ? p.cscore || 0 : 0);
  const posts = [...a.posts].sort((x, y) => (sort === 'best' ? best(y) - best(x) : +new Date(y.posted) - +new Date(x.posted)));
  const top = Math.max(0, ...a.posts.map((p) => p.views || 0));
  const facts = [['followers', a.followers], a.usual.views != null && ['usual views', a.usual.views], ['usual likes', a.usual.likes], top > 0 && ['best views', top], a.perWeek != null && ['posts a week', a.perWeek]].filter(Boolean);
  return <>
    <section className="card tf-acct">
      <div className="tf-acct-h">
        <Face key={a.username} a={a} size={64} />
        <div className="tf-who"><h2>{a.name || `@${a.username}`}</h2><p>@{a.username}</p></div>
        <WatchButton key={`w${a.username}`} a={a} file={file} groups={groups} />
        <a className="btn ghost icon" href={`https://www.instagram.com/${a.username}/`} target="_blank" rel="noreferrer" title="Open on Instagram" aria-label="Open on Instagram"><Icon name="ArrowUpRight" size={16} /></a>
      </div>
      {a.bio && <p className="tf-bio">{a.bio}</p>}
      <div className="sb-nums">{facts.map(([k, v]) => <span key={k}><b>{v != null && v < 100 ? Math.round(v * 10) / 10 : fmt(v)}</b><i>{k}</i></span>)}</div>
    </section>
    {!a.posts.length ? <div className="card"><Empty icon="Images" title="No posts yet" /></div> : <>
      <div className="tf-bar">
        <div className="seg">{[['best', 'Beat their usual'], ['new', 'Newest']].map(([k, l]) => <button key={k} className={sort === k ? 'on' : ''} onClick={() => setSort(k)}>{l}</button>)}</div>
        <Asked st={st}>Last {a.posts.length} posts</Asked>
      </div>
      <Grid posts={posts} onOpen={onOpen} />
    </>}
  </>;
}

// Adds the account to the watched ones (swipe/watchlist.md): its new posts then land in Trending every night.
function WatchButton({ a, file, groups }) {
  const toast = useToast();
  const { data, reload } = useLive(`/api/trending/watching?handle=${encodeURIComponent(a.username)}`);
  const [pick, setPick] = useState(false), [busy, setBusy] = useState(false);
  const w = data || a, real = groups.filter((g) => g.id !== 'own');
  const send = async (path, body, said) => {
    setBusy(true); setPick(false);
    try { await api(`/api/trending/${path}`, { method: 'POST', body: { handle: a.username, file, ...body } }); toast(said); await reload(); } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  const add = (g) => send('watch', { group: g?.label, about: (a.bio || a.name || '').split('\n')[0] }, `Watching @${a.username}. Its posts are coming into Trending`);
  if (w.pulling) return <button className="btn" disabled><Icon name="Loader" size={14} className="spin" />Getting its posts</button>;
  if (w.watched) return <button className="btn" disabled={busy} onClick={() => send('unwatch', {}, `Stopped watching @${a.username}`)} title="Tap to stop watching. The posts already collected stay"><Icon name="Check" size={14} />Watching</button>;
  if (pick) return <div className="tf-groups" role="group" aria-label="Which group?"><span>Add to</span>{real.map((g) => <button key={g.id} className="btn sm" onClick={() => add(g)}>{g.label}</button>)}<button className="btn ghost sm icon" aria-label="Cancel" onClick={() => setPick(false)}><Icon name="X" size={14} /></button></div>;
  return <button className="btn" disabled={busy} onClick={() => (real.length > 1 ? setPick(true) : add(real[0]))} title="Its new posts land in Trending every night (about half a cent of treg credit each time)"><Icon name={busy ? 'Loader' : 'Eye'} size={14} className={busy ? 'spin' : ''} />Watch this account</button>;
}

// ---------- one found post, big ----------
export function FindViewer({ p, list, spaces, onGo, onClose, onAccount, editItem }) {
  const i = list.findIndex((x) => x.code === p.code), prev = list[i - 1], next = list[i + 1];
  const [picked, setSpace] = useState(null);
  const space = picked || (spaces.find((c) => c.house) || spaces[0])?.slug;
  useEffect(() => {
    const k = (e) => { if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return; if (e.key === 'Escape') onClose(); else if (e.key === 'ArrowLeft' && prev) onGo(prev); else if (e.key === 'ArrowRight' && next) onGo(next); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [prev, next]);
  const reel = isReel(p), t = times(p);
  return (
    <>
      <div className="scrim sb-scrim" onClick={onClose} />
      {prev && <button className="sb-nav l" onClick={() => onGo(prev)} aria-label="Previous post"><Icon name="ChevronLeft" size={22} /></button>}
      {next && <button className="sb-nav r" onClick={() => onGo(next)} aria-label="Next post"><Icon name="ChevronRight" size={22} /></button>}
      <div className="sb-view" role="dialog" aria-label={`Post by @${p.username}`}>
        <div className={`sb-media ${reel ? 'reel' : 'embed'}`}>{reel ? <ReelPlayer key={p.code} p={p} /> : <EmbedPlayer key={p.code} p={p} />}</div>
        <div className="sb-side">
          <div className="sb-side-h">
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="row sw-hrow" style={{ gap: 8 }}>
                <button className="sb-user tf-user" onClick={() => onAccount(`@${p.username}`)} title="See this account’s posts">@{p.username}</button>
                {t && <span className={`sb-xchip ${t.hot ? 'hot' : t.warm ? 'warm' : ''}`}>{t.text} their usual {t.k}</span>}
              </div>
              <div className="faint" style={{ fontSize: 13, marginTop: 2 }}>{[kindOf(p).label, p.slides > 1 ? `${p.slides} slides` : null, reel && p.duration ? dur(p.duration) : null, shortDay(p.posted)].filter(Boolean).join(' · ')}</div>
            </div>
            <a className="btn sm ghost icon" href={p.url} target="_blank" rel="noreferrer" title="Open on Instagram" aria-label="Open on Instagram"><Icon name="ArrowUpRight" size={16} /></a>
            <button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="X" size={18} /></button>
          </div>
          <div className="sb-side-b">
            <div className="sb-makebar">
              {spaces.length > 1 && <div className="sb-mb-h"><b>Copy it for</b><div className="seg sm">{spaces.map((c) => <button key={c.slug} className={space === c.slug ? 'on' : ''} onClick={() => setSpace(c.slug)}>{c.name}</button>)}</div></div>}
              <CopyTemplate key={p.code} code={p.code} client={space} className="btn primary tf-copy" onOpen={editItem} post={{ username: p.username, format: p.format, caption: p.caption, thumb: p.thumb, x: p.x }} />
              <div className="sb-mb-f">Claude studies the real post, then makes the same idea in the same style. It goes on the next open day. Nothing is approved, scheduled or posted.</div>
            </div>
            <div className="sb-nums">{nums(p).map((n) => <span key={n.k}><b className="mono">{n.hidden ? 'hidden' : fmt(n.v)}</b><i>{n.k}</i></span>)}</div>
            {p.caption && <Caption p={p} />}
          </div>
        </div>
      </div>
    </>
  );
}
