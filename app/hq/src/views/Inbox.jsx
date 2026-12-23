import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, UserAv, MiniRing, Empty, Loading, useToast, useDialog, why, foldAway, Slide, Roll } from '../components/ui.jsx';
import { api, useLive, ago, until } from '../lib/api.js';
import { PLATFORM } from '../lib/platforms.js';
import { useBack } from '../lib/back.js';

// Inbox: every platform's comments and DMs in one list (server/inbox.js), filtered by the platform chips at the top.
// Three views: Messages (reply, with saved replies and Claude drafts the owner sends), Auto-replies (keyword rules,
// a dry run until the owner switches one live) and Reports (per platform: followers, reach, engagement, top posts,
// best times, reply speed; CSV and print).

const windowColor = (frac) => (frac > 0.5 ? 'var(--text-2)' : frac > 0.2 ? 'var(--warn)' : 'var(--bad)');
const INTENT = { lead: ['Lead', 'var(--good)'], question: ['Question', 'var(--accent-ink, var(--accent))'], praise: ['Praise', 'var(--text-3)'], spam: ['Spam?', 'var(--bad)'] };
const FILTERS = [['need', 'Needs reply'], ['all', 'All'], ['dm', 'DMs'], ['comment', 'Comments'], ['lead', 'Leads'], ['snoozed', 'Snoozed']];
const fill = (t, username) => t.replace(/\{name\}/g, username || 'there').replace(/\{handle\}/g, username ? `@${username}` : '');
const store = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const VIEWS = [['messages', 'Messages', 'MessagesSquare'], ['auto', 'Auto-replies', 'Zap'], ['reports', 'Reports', 'ChartColumn']];

export default function Inbox({ query }) {
  const [view, setView] = useState(() => (VIEWS.some(([k]) => k === query.get('v')) ? query.get('v') : 'messages'));
  const { data: plats } = useLive('/api/inbox/platforms');
  const { data: rows, error, reload } = useLive('/api/inbox');
  const [picked, setPicked] = useState(() => store('hq-inbox-plats', [])); // [] = every platform
  const [pushed, setPushed] = useState(false); // phone: the conversation slides over the list, like Messages
  // Phone: an open conversation is a history step, so the iPhone's Back swipe returns to the list instead of leaving Inbox.
  useBack(pushed && window.matchMedia('(max-width: 720px)').matches, () => setPushed(false));
  const [syncing, setSyncing] = useState(false);
  const toast = useToast();
  useEffect(() => keep('hq-inbox-plats', picked), [picked]);
  // A link or the back button that lands on #/inbox?v=… while the Inbox is open switches the view (query changes per hashchange).
  useEffect(() => { const v = query.get('v'); setView(VIEWS.some(([k]) => k === v) ? v : 'messages'); }, [query]);
  useEffect(() => {
    const h = `#/inbox${view === 'messages' ? '' : `?v=${view}`}`;
    if (location.hash !== h) history.replaceState(history.state, '', h);
  }, [view]);
  const shown = (plats || []).filter((p) => p.live || p.used);
  const on = (id) => !picked.length || picked.includes(id);
  const toggle = (id) => setPicked((cur) => {
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    return next.length >= shown.length ? [] : next;
  });
  const need = useMemo(() => {
    const m = {};
    for (const r of rows || []) if (r.needsReply) m[r.platform] = (m[r.platform] || 0) + 1;
    return m;
  }, [rows]);
  const needAll = Object.values(need).reduce((a, n) => a + n, 0);
  const openShown = Object.entries(need).reduce((a, [p, n]) => a + (on(p) ? n : 0), 0);
  const liveCount = shown.filter((p) => p.live).length;
  const sync = async () => {
    if (syncing) return;
    setSyncing(true);
    try { await api('/api/sync', { method: 'POST' }); toast('Checking your accounts for new messages'); setTimeout(reload, 5000); } catch (e) { toast(e.message, 'err'); }
    setSyncing(false);
  };

  return (
    <div className={`page ib-page ib-v-${view} ${pushed && view === 'messages' ? 'ib-pushed' : ''}`} style={{ maxWidth: 'none', paddingBottom: 20 }}>
      <div className="ph">
        <div>
          <div className="eyebrow">{plats ? `${openShown ? `${openShown} need${openShown === 1 ? 's' : ''} a reply` : 'All caught up'} · ${liveCount} of ${shown.length} platform${shown.length === 1 ? '' : 's'} connected` : 'DMs, comments, auto-replies, reports'}</div>
          <h1>Inbox</h1>
        </div>
        <div className="acts">
          <div className="seg ib-views" role="tablist" aria-label="Inbox view">
            {VIEWS.map(([k, l, ic]) => (
              <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}><Icon name={ic} size={14} /><span>{l}</span></button>
            ))}
          </div>
          <button className="btn icon" title="Check for new messages now" aria-label="Sync now" disabled={syncing} onClick={sync}><Icon name="RefreshCw" size={16} className={syncing ? 'spin' : ''} /></button>
        </div>
      </div>

      {view === 'messages' && shown.length > 1 && (
        <div className="ib-plats" role="group" aria-label="Show platforms">
          <button className={`ib-plat ${!picked.length ? 'on' : ''}`} aria-pressed={!picked.length} onClick={() => setPicked([])}>
            <Icon name="Layers" size={14} />All{needAll ? <b><Roll v={needAll} /></b> : null}
          </button>
          {shown.map((p) => (
            <button key={p.id} className={`ib-plat ${picked.includes(p.id) ? 'on' : ''} ${p.live ? '' : 'off'}`} aria-pressed={picked.includes(p.id)}
              style={{ '--c': PLATFORM[p.id]?.color }} onClick={() => toggle(p.id)} title={p.live ? `${p.label}${p.account ? ` · ${p.account}` : ''}` : `${p.label}: not connected yet`}>
              <Icon name={PLATFORM[p.id]?.icon || 'Circle'} size={14} />{p.label}
              {p.live ? (need[p.id] ? <b><Roll v={need[p.id]} /></b> : null) : <i className="ib-off" aria-label="not connected" />}
            </button>
          ))}
        </div>
      )}

      {view === 'messages' && (!rows || !plats ? <div className="card"><Loading error={error} retry={reload} /></div>
        : <Messages rows={rows} plats={shown} on={on} picked={picked} pushed={pushed} setPushed={setPushed} />)}
      {view === 'auto' && <AutoReplies />}
      {view === 'reports' && (plats ? <Reports plats={shown} picked={picked} /> : <div className="card"><Loading /></div>)}
    </div>
  );
}

// ---------- not connected ----------
function NotConnected({ list }) {
  if (!list.length) return null;
  return (
    <div className="ib-need">
      {list.map((p) => (
        <div key={p.id} className="ib-need-row" style={{ '--c': PLATFORM[p.id]?.color }}>
          <span className="ib-need-ic"><Icon name={PLATFORM[p.id]?.icon || 'Circle'} size={16} /></span>
          <div className="grow"><b>{p.label}</b><div className="faint">{p.need}</div></div>
          {p.id === 'instagram' || p.id === 'facebook' ? <a className="btn sm" href="#/settings/accounts">Accounts</a> : null}
        </div>
      ))}
    </div>
  );
}

// A reply half typed stays with its conversation, on this device, until it's sent or cleared.
const DRAFTS = 'hq-replies';
const drafts = (() => { try { return JSON.parse(localStorage.getItem(DRAFTS)) || {}; } catch { return {}; } })();
const dkey = (r) => `${r.type}:${r.id}`;
const keepDraft = (r, text) => {
  if (text.trim()) drafts[dkey(r)] = text; else delete drafts[dkey(r)];
  try { localStorage.setItem(DRAFTS, JSON.stringify(drafts)); } catch { /* a private window: kept until HQ closes */ }
};

// ---------- messages ----------
function Messages({ rows, plats, on, picked, pushed, setPushed }) {
  const toast = useToast();
  const dialog = useDialog();
  const [filter, setFilter] = useState('need');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(null);
  const { data: replies, reload: reloadReplies } = useLive('/api/inbox/replies');
  const [editing, setEditing] = useState(false);
  const findRef = useRef(null);
  const composer = useRef(null);
  const liveOn = plats.filter((p) => p.live && on(p.id));
  const offOn = plats.filter((p) => !p.live && on(p.id));

  const inPlat = rows.filter((r) => on(r.platform));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const list = inPlat.filter((r) => {
    if (filter === 'need' && !r.needsReply) return false;
    if (filter === 'dm' && r.type !== 'dm') return false;
    if (filter === 'comment' && r.type !== 'comment') return false;
    if (filter === 'lead' && r.intent !== 'lead') return false;
    if (filter === 'snoozed' && !r.snooze) return false;
    if (words.length) { const hay = `${r.username} ${r.text || ''} ${r.post?.caption || ''}`.toLowerCase(); if (!words.every((w) => hay.includes(w))) return false; }
    return true;
  });
  const counts = {
    need: inPlat.filter((r) => r.needsReply).length, dm: inPlat.filter((r) => r.type === 'dm').length, comment: inPlat.filter((r) => r.type === 'comment').length,
    lead: inPlat.filter((r) => r.intent === 'lead').length, snoozed: inPlat.filter((r) => r.snooze).length,
  };
  const current = rows.find((r) => r.id === sel) || null;
  useEffect(() => {
    if (pushed) return;
    if (current && composer.current && (drafts[dkey(current)] || document.activeElement === composer.current)) return; // a reply is being written: stay on it
    if ((!current || !list.some((r) => r.id === current.id)) && list.length) setSel(list[0].id);
  }, [rows, filter, q, picked.join()]);

  // Done under "Needs reply": the row folds shut as it leaves the list. Undo brings it back.
  const done = async (r, v = !r.done) => {
    const row = v && filter === 'need' ? document.querySelector(`[data-rid="${CSS.escape(r.id)}"]`) : null;
    const back = row && foldAway(row.closest('.sw') || row);
    try {
      await api(`/api/inbox/${r.type}/${r.id}/done`, { method: 'POST', body: { done: v } });
      if (v) toast(`Done with ${r.username}`, 'ok', { label: 'Undo', run: () => done(r, false) });
    } catch (e) { back?.(); toast(e.message, 'err'); }
  };
  const doneAll = async () => {
    const open = list.filter((r) => r.needsReply);
    if (!open.length) return;
    if (!(await dialog.confirm({ title: `Mark ${open.length} as done?`, body: 'They leave “Needs reply”. Nothing is sent. A new message brings a DM back.', ok: 'Mark done' }))) return;
    const r = await api('/api/inbox/bulk', { method: 'POST', body: { items: open.map((x) => ({ type: x.type, id: x.id })), done: true } }).catch((e) => ({ error: e.message }));
    if (r?.error) toast(r.error, 'err'); else toast(`${r.n} marked done`);
  };
  // j / k move, e marks done, r writes a reply, / searches; only when not typing and no dialog is open.
  useEffect(() => {
    const k = (e) => {
      if (e.target.closest?.('input, textarea, select, [contenteditable=true]') || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.dlg, .ib-sheet, [role=dialog]')) return;
      const at = list.findIndex((r) => r.id === sel);
      if (e.key === 'j' || e.key === 'k') {
        const next = list[Math.max(0, Math.min(list.length - 1, at + (e.key === 'j' ? 1 : -1)))];
        if (next) { e.preventDefault(); setSel(next.id); document.querySelector(`[data-rid="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' }); }
      } else if (e.key === 'e' && current) { e.preventDefault(); done(current); }
      else if (e.key === 'r' && current) { e.preventDefault(); composer.current?.focus(); }
      else if (e.key === '/') { e.preventDefault(); findRef.current?.focus(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [list, sel, current]);

  if (!liveOn.length) {
    return <div className="card ib-empty"><Empty icon="MessagesSquare" title={picked.length ? 'None of these platforms is connected yet' : 'Connect a platform to see its comments and DMs'}
      sub="Here’s what each one needs. Instagram is the quickest." /><NotConnected list={offOn.length ? offOn : plats.filter((p) => !p.live)} /></div>;
  }
  return (
    <div className={`card inbox ${pushed ? 'pushed' : ''}`}>
      <div className="list">
        <div className="ib-list-h">
          <div className="ib-find">
            <Icon name="Search" size={15} />
            <input ref={findRef} type="search" placeholder="Search people and messages" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (setQ(''), e.currentTarget.blur())} aria-label="Search the inbox" />
            {!q && <kbd>/</kbd>}
          </div>
          <div className="ib-filters" role="tablist" aria-label="Filter">
            {FILTERS.filter(([k]) => k !== 'snoozed' || counts.snoozed || filter === 'snoozed').map(([k, l]) => (
              <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
                {l}{k !== 'all' && counts[k] ? <span className={k === 'need' ? 'hot' : ''}><Roll v={counts[k]} /></span> : null}
              </button>
            ))}
          </div>
        </div>
        <div className="scroll">
          {list.map((r) => {
            const frac = r.windowEnds ? (Date.parse(r.windowEnds) - Date.now()) / 864e5 : 0;
            const P = PLATFORM[r.platform];
            const open = (
              <button key={r.type + r.id} data-rid={r.id} className={`msg-row ${current?.id === r.id ? 'on' : ''} ${r.needsReply ? 'need' : ''}`} onClick={() => { setSel(r.id); setPushed(true); }}>
                <span className="av-wrap">
                  <UserAv name={r.username} size="lg" />
                  <span className="ty" style={{ color: P?.color }} title={`${P?.label} ${r.type === 'dm' ? 'DM' : 'comment'}`}><Icon name={r.type === 'dm' ? 'Send' : P?.icon || 'MessageSquareText'} size={9} /></span>
                </span>
                <span style={{ minWidth: 0 }}>
                  <span className="who"><span className="ellip">{r.username}</span>
                    {r.space && <span className="faint" style={{ fontSize: 11, flexShrink: 0 }} title={`To ${r.account}`}>· {r.spaceName}</span>}
                    {r.needsReply && <span className="dot" style={{ '--c': 'var(--accent)' }} />}
                    {r.intent && r.intent !== 'praise' && INTENT[r.intent] && <span className="ib-intent" style={{ '--c': INTENT[r.intent][1] }}>{INTENT[r.intent][0]}</span>}
                    {r.hidden && <Icon name="EyeOff" size={12} color="var(--text-3)" />}{r.snooze && <Icon name="AlarmClock" size={12} color="var(--text-3)" />}</span>
                  <span className="sn ellip" style={{ display: 'block' }}>{drafts[dkey(r)] && current?.id !== r.id ? <><b className="ib-draft">Draft</b> {drafts[dkey(r)]}</> : <>{r.lastFromMe ? 'You: ' : ''}{r.text || 'Sent an attachment'}</>}</span>
                </span>
                <span className="rt">
                  {ago(r.time)}
                  {r.type === 'dm' && r.needsReply && frac > 0 && <MiniRing value={frac} color={windowColor(frac)} />}
                  {r.type === 'comment' && r.post?.thumb && <img className="pt" src={r.post.thumb} alt="" />}
                </span>
              </button>
            );
            return r.needsReply ? <Slide key={r.type + r.id} label="Done" onDone={() => done(r, true)}>{open}</Slide> : open;
          })}
          {!list.length && <Empty icon={filter === 'need' && !q ? 'PartyPopper' : 'SearchX'} title={filter === 'need' && !q ? 'Inbox zero' : 'Nothing here'}
            sub={filter === 'need' && !q ? 'Every DM and comment has a reply.' : q ? 'Try other words.' : ''} />}
          {offOn.length > 0 && <details className="ib-more"><summary>{offOn.length} platform{offOn.length === 1 ? '' : 's'} not connected yet</summary><NotConnected list={offOn} /></details>}
        </div>
        {filter !== 'snoozed' && list.filter((r) => r.needsReply).length > 1 && (
          <div className="ib-list-f"><span className="faint">{list.filter((r) => r.needsReply).length} waiting</span><button className="btn sm ghost" onClick={doneAll}><Icon name="CheckCheck" size={14} />Mark all done</button></div>
        )}
      </div>
      {current
        ? <Thread key={current.type + current.id} row={current} replies={replies || []} onEditReplies={() => setEditing(true)} composer={composer} onBack={() => setPushed(false)} onDone={() => done(current)} />
        : <div className="thread"><Empty icon="MousePointerClick" title="Pick a conversation" sub="j / k to move · e done · r reply · / search" /></div>}
      {editing && <RepliesSheet replies={replies || []} onClose={() => { setEditing(false); reloadReplies(); }} />}
    </div>
  );
}

const Back = ({ onBack }) => <button className="ibtn ib-back" aria-label="Back to Inbox" onClick={onBack}><Icon name="ChevronLeft" size={22} /></button>;

// Closes a small menu on a click outside it or Escape.
function useOutside(open, setOpen, sel) {
  useEffect(() => {
    if (!open) return undefined;
    const f = (e) => { if (!e.target.closest(sel)) setOpen(false); };
    const k = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('pointerdown', f);
    window.addEventListener('keydown', k, true);
    return () => { document.removeEventListener('pointerdown', f); window.removeEventListener('keydown', k, true); };
  }, [open]);
}

function SnoozeMenu({ row }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  useOutside(open, setOpen, '.ib-snooze');
  const at = (hours, days, hour) => {
    const d = new Date();
    if (days != null) { d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); } else d.setTime(d.getTime() + hours * 3600e3);
    return d.toISOString();
  };
  const set = (until) => {
    setOpen(false);
    api(`/api/inbox/${row.type}/${row.id}/snooze`, { method: 'POST', body: { until } })
      .then((r) => { if (r?.error) throw new Error(r.error); toast(until ? `Snoozed until ${new Date(until).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Back in the inbox'); })
      .catch((e) => toast(e.message, 'err'));
  };
  const monday = ((8 - new Date().getDay()) % 7) || 7;
  return (
    <span className="ib-snooze">
      <button className="btn sm" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen(!open)} title="Bring it back later"><Icon name="AlarmClock" size={14} /><span className="hide-sm">{row.snooze ? 'Snoozed' : 'Snooze'}</span></button>
      {open && <div className="menu" style={{ right: 0, minWidth: 200 }} role="menu">
        {[['In 1 hour', at(1)], ['In 3 hours', at(3)], ['Tomorrow, 9 AM', at(0, 1, 9)], ['Monday, 9 AM', at(0, monday, 9)]].map(([l, u]) => <button key={l} role="menuitem" onClick={() => set(u)}>{l}</button>)}
        {row.snooze && <><div className="sep" /><button role="menuitem" onClick={() => set(null)}>Unsnooze</button></>}
      </div>}
    </span>
  );
}

function Thread({ row, replies, onEditReplies, composer, onBack, onDone }) {
  const isDm = row.type === 'dm';
  const { data } = useLive(`/api/inbox/${isDm ? 'dm' : 'comment'}/${encodeURIComponent(row.id)}`);
  const toast = useToast();
  const dialog = useDialog();
  const end = useRef();
  useEffect(() => { if (isDm) end.current?.scrollIntoView({ block: 'end' }); }, [data]);
  const left = row.windowEnds ? Date.parse(row.windowEnds) - Date.now() : -1;
  const frac = left / 864e5;
  const P = PLATFORM[row.platform];
  const closed = isDm && row.windowEnds && left <= 0;
  return (
    <div className="thread">
      <div className="thread-h">
        <Back onBack={onBack} />
        <UserAv name={row.username} size="lg" />
        <div className="grow"><b className="ellip" style={{ display: 'block' }}>{row.username}</b><div className="faint ellip" style={{ fontSize: 12 }}>
          <span style={{ color: P?.color }}>{P?.label}</span> {isDm ? 'DM' : 'comment'}{row.space ? ` ${isDm ? 'to' : 'on'} ${row.account}` : ''} · {ago(row.time)}{row.likes ? ` · ♥ ${row.likes}` : ''}{row.intent && INTENT[row.intent] ? ` · ${INTENT[row.intent][0]}` : ''}</div></div>
        {isDm && row.windowEnds && (left > 0
          ? <span className="wring" style={{ color: windowColor(frac) }}><MiniRing value={frac} size={22} color={windowColor(frac)} />{until(row.windowEnds)} to reply</span>
          : <span className="wring" style={{ color: 'var(--text-3)' }}><Icon name="Clock" size={15} />Window closed</span>)}
        {!isDm && row.platform !== 'linkedin_page' && <button className="btn sm" title={row.hidden ? 'Unhide' : 'Hide from everyone else'} onClick={() => api(`/api/inbox/comment/${row.id}/hide`, { method: 'POST', body: { hide: !row.hidden } }).catch((e) => toast(e.message, 'err'))}>
          <Icon name={row.hidden ? 'Eye' : 'EyeOff'} size={14} /><span className="hide-sm">{row.hidden ? 'Unhide' : 'Hide'}</span></button>}
        {!isDm && row.platform !== 'youtube' && <button className="btn sm danger" aria-label="Delete comment" title="Delete comment" onClick={async () => (await dialog.confirm({ title: `Delete this comment on ${P?.label || 'Instagram'}?`, body: 'This can’t be undone.', ok: 'Delete', danger: true })) && api(`/api/inbox/comment/${row.id}`, { method: 'DELETE' }).catch((e) => toast(e.message, 'err'))}><Icon name="Trash2" size={14} /></button>}
        <SnoozeMenu row={row} />
        <button className="btn sm" onClick={onDone} title="Done (e)"><Icon name={row.done ? 'RotateCcw' : 'Check'} size={14} />{row.done ? 'Reopen' : 'Done'}</button>
      </div>
      <div className="thread-b">
        {!isDm && row.post && (
          <a className="postref" href={row.post.permalink} target="_blank" rel="noreferrer">
            {row.post.thumb && <img src={row.post.thumb} alt="" />}
            <div className="grow muted ellip" style={{ fontSize: 13 }}>{row.post.caption || 'Your post'}</div>
            <Icon name="ExternalLink" size={15} color="var(--text-3)" />
          </a>
        )}
        {isDm ? <>
          {foldHidden(data?.messages || []).map((m) => <div key={m.id} className={`bub ${m.mine ? 'me' : 'them'} ${m.hidden ? 'gone' : ''}`}>{m.hidden
            ? `${m.hidden > 1 ? `${m.hidden} shared reels, stories or photos` : 'A shared reel, story or photo'}. Only ${row.platform === 'facebook' ? 'Messenger' : 'Instagram'} shows ${m.hidden > 1 ? 'them' : 'it'}.`
            : m.text || <Attachments list={m.attachments} />}</div>)}
          {data?.messages?.length ? <div className={`bub-t ${data.messages.at(-1).mine ? 'me' : ''}`}>{ago(data.messages.at(-1).created_time)}</div> : null}
        </> : <>
          <div className="bub them" style={{ opacity: row.hidden ? 0.5 : 1 }}>{row.text}</div>
          {(data?.replies || []).map((r) => <div key={r.id} className={`bub ${r.mine ? 'me' : 'them'}`}>{!r.mine && <b style={{ display: 'block', fontSize: 12 }}>{r.username}</b>}{r.text}</div>)}
        </>}
        <div ref={end} />
      </div>
      <Composer row={row} replies={replies} onEditReplies={onEditReplies} inputRef={composer} disabled={closed}
        placeholder={closed ? `Reply window closed (${P?.label || 'Instagram'} allows 24h)` : isDm ? 'Message…' : `Reply to ${row.platform === 'instagram' ? '@' : ''}${row.username}…`}
        onSend={(text) => api(isDm ? `/api/inbox/dm/${row.id}/send` : `/api/inbox/comment/${row.id}/reply`, { method: 'POST', body: { text } }).then((r) => { if (r?.error) throw new Error(r.error); return r; })} />
    </div>
  );
}

function Composer({ row, replies, onEditReplies, inputRef, onSend, placeholder, disabled }) {
  const [text, setText] = useState(() => drafts[dkey(row)] || '');
  useEffect(() => keepDraft(row, text), [text]);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [note, setNote] = useState(''); // why Claude drafted it this way
  const [menu, setMenu] = useState(false);
  const [rq, setRq] = useState('');
  const typed = useRef(''); typed.current = text;
  const sending = useRef(false); // set at once, so a second Enter while sending never sends twice
  const toast = useToast();
  useOutside(menu, setMenu, '.ib-replies');
  const send = async () => {
    if (!text.trim() || sending.current) return;
    sending.current = true; setBusy(true);
    try { await onSend(text.trim()); keepDraft(row, ''); setText(''); setNote(''); } catch (e) { toast(e.message, 'err'); }
    sending.current = false; setBusy(false);
  };
  const draft = async () => {
    setDrafting(true);
    try {
      const r = await api(`/api/inbox/${row.type}/${row.id}/draft`, { method: 'POST', body: {} });
      if (r?.error) throw new Error(r.error);
      if (!r.reply) { setNote(r.why || 'Claude thinks this one doesn’t need a reply.'); toast('Claude suggests no reply'); }
      else {
        const mine = typed.current; // your own words, if there were any, are one tap away
        setText(r.reply); setNote(r.why || ''); inputRef.current?.focus();
        if (mine.trim() && mine !== r.reply) toast('Claude’s draft replaced yours', 'ok', { label: 'Undo', run: () => setText(mine) });
      }
    } catch (e) { toast(e.message, 'err'); }
    setDrafting(false);
  };
  const found = replies.filter((r) => !rq || `${r.title} ${r.text}`.toLowerCase().includes(rq.toLowerCase()));
  return (
    <div className="composer">
      {!disabled && (
        <div className="ib-tools">
          <span className="ib-replies">
            <button className="btn sm ghost" aria-expanded={menu} aria-haspopup="menu" onClick={() => { setMenu(!menu); setRq(''); }}><Icon name="BookmarkCheck" size={14} />Saved replies</button>
            {menu && <div className="menu ib-rmenu" role="menu">
              <input className="input" autoFocus placeholder="Find a reply" value={rq} onChange={(e) => setRq(e.target.value)} aria-label="Find a saved reply" />
              <div className="ib-rlist">{found.map((r) => (
                <button key={r.id} role="menuitem" onClick={() => { setText((t) => (t.trim() ? `${t.trimEnd()} ` : '') + fill(r.text, row.username)); setMenu(false); inputRef.current?.focus(); }}>
                  <b className="ellip">{r.title}</b><span className="ellip faint">{fill(r.text, row.username)}</span></button>))}
                {!found.length && <div className="faint" style={{ padding: 8, fontSize: 13 }}>{replies.length ? 'No saved reply matches.' : 'No saved replies yet.'}</div>}</div>
              <div className="sep" /><button role="menuitem" onClick={() => { setMenu(false); onEditReplies(); }}><Icon name="Pencil" size={14} />Edit saved replies</button>
            </div>}
          </span>
          <button className="btn sm ghost" disabled={drafting} onClick={draft} title="Claude writes a reply in your voice. You edit it and send it, or not."><Icon name={drafting ? 'Loader' : 'Sparkles'} size={14} className={drafting ? 'spin' : ''} />{drafting ? 'Writing…' : 'Draft with Claude'}</button>
          {note && <span className="ib-why faint ellip" title={note}>{note}</span>}
        </div>
      )}
      <div className="compose-row">
        <textarea ref={inputRef} className="textarea" rows={text.length > 90 || text.includes('\n') ? 3 : 1} value={text} disabled={disabled} readOnly={busy} placeholder={placeholder} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (window.matchMedia?.('(pointer: fine)').matches ?? true)) { e.preventDefault(); send(); } if (e.key === 'Escape') e.currentTarget.blur(); }} aria-label="Your reply" />
        <button className="btn primary icon" style={{ height: 42, width: 42 }} onClick={send} disabled={busy} aria-label="Send" {...why(disabled ? placeholder : !text.trim() && 'Write a reply first')}><Icon name={busy ? 'Loader' : 'ArrowUp'} size={18} className={busy ? 'spin' : ''} /></button>
      </div>
    </div>
  );
}

// Button messages (FewChat / ManyChat DMs) arrive as a generic_template: show the text and its buttons like Instagram does.
// Messages with no words and no attachment: shared reels, stories and disappearing photos, which Instagram doesn't hand to
// apps. Said in one quiet line per run, not as empty bubbles.
function foldHidden(list) {
  const out = [];
  for (const m of list) {
    const a = Array.isArray(m.attachments) ? m.attachments : m.attachments?.data || [];
    const hidden = !m.text && !a.length, last = out.at(-1);
    if (hidden && last?.hidden && !!last.mine === !!m.mine) last.hidden++;
    else out.push(hidden ? { ...m, hidden: 1 } : m);
  }
  return out;
}
function Attachments({ list }) {
  const items = Array.isArray(list) ? list : list?.data || [];
  if (!items.length) return null;
  return items.map((a, i) => {
    const t = a.generic_template;
    if (t) return (
      <div key={i}>
        {t.title}{t.subtitle ? `\n${t.subtitle}` : ''}
        {(t.cta || []).length > 0 && <div className="bub-btns">{t.cta.map((b, j) => b.url
          ? <a key={j} className="bub-btn" href={b.url} target="_blank" rel="noreferrer">{b.title}</a>
          : <span key={j} className="bub-btn">{b.title}</span>)}</div>}
      </div>
    );
    const label = a.image_data ? '📷 Photo' : a.video_data ? '🎥 Video' : a.audio_data ? '🎤 Voice message' : a.share || a.link ? '🔗 Shared a post' : '📎 Attachment';
    const url = a.image_data?.url || a.video_data?.url || a.share?.link || a.link;
    return <div key={i}>{url ? <a href={url} target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>{label}</a> : label}</div>;
  });
}

// Saved replies: the owner's own short answers, with {name} for their handle.
function RepliesSheet({ replies, onClose }) {
  const toast = useToast();
  const dialog = useDialog();
  const [list, setList] = useState(() => replies.map((r) => ({ ...r })));
  const first = useRef(JSON.stringify(list));
  const [busy, setBusy] = useState(false);
  const close = async () => {
    if (JSON.stringify(list) !== first.current && !(await dialog.confirm({ title: 'Close without saving?', body: 'What you changed in your saved replies goes away.', ok: 'Don’t save', cancel: 'Keep editing', danger: true }))) return;
    onClose();
  };
  const closeNow = useRef(close); closeNow.current = close;
  useBack(true, () => { closeNow.current(); return JSON.stringify(list) === first.current; });
  useEffect(() => {
    const k = (e) => { if (e.key !== 'Escape' || e.defaultPrevented) return; if (/input|textarea/i.test(document.activeElement?.tagName)) document.activeElement.blur(); else closeNow.current(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const set = (i, k, v) => setList((l) => l.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const save = async () => {
    setBusy(true);
    try { const r = await api('/api/inbox/replies', { method: 'PUT', body: { replies: list } }); if (r?.error) throw new Error(r.error); toast('Saved replies updated'); onClose(); } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  return (
    <div className="ib-sheet-wrap" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="ib-sheet" role="dialog" aria-modal="true" aria-label="Saved replies">
        <div className="ib-sheet-h"><b>Saved replies</b><span className="faint">{'{name}'} becomes their handle</span><span className="grow" /><button className="ibtn" aria-label="Close" onClick={close}><Icon name="X" size={18} /></button></div>
        <div className="ib-sheet-b">
          {list.map((r, i) => (
            <div key={i} className="ib-reply-ed">
              <input className="input" value={r.title} placeholder="Short name" onChange={(e) => set(i, 'title', e.target.value)} aria-label="Reply name" />
              <textarea className="textarea" rows={2} value={r.text} placeholder="The reply" onChange={(e) => set(i, 'text', e.target.value)} aria-label="Reply text" />
              <button className="ibtn" aria-label="Remove this reply" onClick={() => setList((l) => l.filter((_, j) => j !== i))}><Icon name="Trash2" size={15} /></button>
            </div>
          ))}
          {!list.length && <div className="faint" style={{ fontSize: 13 }}>No saved replies. Add the answers you type most.</div>}
          <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setList((l) => [...l, { id: '', title: '', text: '' }])}><Icon name="Plus" size={14} />Add a reply</button>
        </div>
        <div className="ib-sheet-f"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>Save</button></div>
      </div>
    </div>
  );
}

// ---------- auto-replies ----------
const TEMPLATES = [
  { name: 'Comment a keyword, get the link by DM', icon: 'KeyRound', rule: { trigger: 'comment', keywords: ['GUIDE'], match: 'any', reply: 'Sent you a DM {name}\n---\nCheck your DMs {name}\n---\nJust sent it over {name}', dm: 'Here it is, as promised. Reply here with any question and I’ll get back to you.', cap: 30, quiet: null } },
  { name: 'Move price questions to DM', icon: 'MessageCircleQuestion', rule: { trigger: 'comment', keywords: ['price', 'cost', 'how much', 'pricing'], match: 'any', reply: 'Good question {name}. Sending you a DM.', dm: 'Thanks for asking. Every job is different, so it’s easiest to talk it through. What’s a good time for a quick call this week?', cap: 20, quiet: { from: '22:00', to: '07:00' } } },
  { name: 'Hide spam comments', icon: 'ShieldOff', rule: { trigger: 'comment', keywords: ['promo', 'collab', 'check my bio', 'crypto', 'followers'], match: 'any', reply: '', dm: '', hide: true, cap: 100, quiet: null } },
  { name: 'Answer a DM keyword', icon: 'Send', rule: { trigger: 'dm', keywords: ['info'], match: 'any', dm: 'Thanks for reaching out. What are you working on? I’ll get back to you soon.', cap: 30, quiet: null } },
];
const blank = () => ({ name: '', on: false, trigger: 'comment', keywords: [], match: 'any', reply: '', dm: '', hide: false, cap: 20, quiet: null });

// What a rule does, as one string: two rules with the same key are the same rule
const words = (k) => (Array.isArray(k) ? k : String(k || '').split(',')).map((x) => x.trim()).filter(Boolean);
const ruleKey = (r) => JSON.stringify([r.name, r.trigger, r.match, r.posts ?? null, r.reply || '', r.dm || '', !!r.hide, +r.cap, r.quiet ?? null, words(r.keywords)]);
const sameTemplate = (d) => !d.id && TEMPLATES.some((t) => ruleKey({ ...blank(), ...t.rule, name: t.name }) === ruleKey(d));

let kept = null; // the rule being written, so a look at another page or tab doesn't lose it
function AutoReplies() {
  const { data, error, reload } = useLive('/api/inbox/rules');
  const [sel, setSel] = useState(kept?.sel ?? null); // a rule id, or 'new'
  const [draft, setDraft] = useState(kept?.draft ?? null);
  kept = draft ? { sel, draft } : null;
  const rules = data?.rules || [];
  useEffect(() => { if (data && !sel && rules.length) { setSel(rules[0].id); setDraft({ ...rules[0] }); } }, [data]);
  // Another rule, or a new one, with words here not saved yet: asked first.
  const dialog = useDialog();
  const leave = async () => {
    const was = sel === 'new' ? null : rules.find((r) => r.id === draft?.id);
    const same = !draft || (sel === 'new' ? !draft.name && !draft.reply && !draft.dm && !draft.keywords?.length : !was || ruleKey(was) === ruleKey(draft));
    return same || sameTemplate(draft) || dialog.confirm({ title: `Leave “${draft.name || 'New rule'}” without saving?`, body: 'What you changed in it goes away.', ok: 'Don’t save', cancel: 'Keep editing', danger: true });
  };
  const open = async (r) => { if (r.id !== sel && await leave()) { setSel(r.id); setDraft({ ...r }); } };
  const fresh = async (t) => { if (await leave()) { setSel('new'); setDraft({ ...blank(), ...(t?.rule || {}), name: t?.name || '' }); } };
  if (!data) return <div className="card"><Loading error={error} retry={reload} /></div>;
  const counts = (id) => (data.log || []).filter((l) => l.rule_id === id).reduce((a, l) => ({ ...a, [l.status]: (a[l.status] || 0) + 1 }), {});
  return (
    <div className="ar">
      <div className="card ar-list">
        <div className="ar-list-h"><b>Rules</b><span className="grow" /><button className="btn sm" onClick={() => fresh()}><Icon name="Plus" size={14} />New rule</button></div>
        {rules.map((r) => {
          const c = counts(r.id);
          return (
            <button key={r.id} className={`ar-row ${sel === r.id ? 'on' : ''}`} onClick={() => open(r)}>
              <Icon name={r.trigger === 'dm' ? 'Send' : r.hide && !r.reply && !r.dm ? 'ShieldOff' : 'MessageSquareText'} size={16} />
              <span className="grow" style={{ minWidth: 0 }}><span className="ellip" style={{ display: 'block' }}>{r.name}</span>
                <span className="faint ellip" style={{ display: 'block', fontSize: 12 }}>{r.keywords.join(', ')}{c.would ? ` · ${c.would} would send` : ''}{c.sent ? ` · ${c.sent} sent` : ''}</span></span>
              <span className={`ar-pill ${!r.on ? '' : r.live ? 'live' : 'dry'}`}>{!r.on ? 'Off' : r.live ? 'Live' : 'Dry run'}</span>
            </button>
          );
        })}
        {sel === 'new' && <div className="ar-row on"><Icon name="Plus" size={16} /><span className="grow ellip">{draft?.name || 'New rule'}</span><span className="ar-pill">Unsaved</span></div>}
        <div className="ar-tpls-h faint">{rules.length ? 'Start from a template' : 'No rules yet. Start from one of these:'}</div>
        <div className="ar-tpls">
          {TEMPLATES.map((t) => <button key={t.name} className="ar-tpl" onClick={() => fresh(t)}><Icon name={t.icon} size={15} /><span>{t.name}</span></button>)}
        </div>
        <div className="ar-safety"><Icon name="ShieldCheck" size={15} /><span>A rule only logs what it would do until you switch it live. Each rule answers a person once per post, stays under its daily cap, and leaves alone your own comments, anything you already answered and anything over 2 days old.</span></div>
      </div>
      {draft ? <RuleEditor key={sel} draft={draft} saved={rules.find((r) => r.id === draft.id)} setDraft={setDraft} isNew={sel === 'new'} onSaved={(r) => { setSel(r.id); setDraft({ ...r }); reload(); }} onChanged={reload} onDeleted={() => { setSel(null); setDraft(null); reload(); }} />
        : <div className="card ar-ed"><Empty icon="Zap" title="Auto-replies" sub="Reply to keyword comments, send the DM people ask for, hide spam. Pick a template to start." /></div>}
      <AutoLog log={data.log || []} rules={rules} />
    </div>
  );
}

function RuleEditor({ draft, saved, setDraft, isNew, onSaved, onChanged, onDeleted }) {
  const toast = useToast();
  const dialog = useDialog();
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState('');
  const [tried, setTried] = useState(null);
  const [preview, setPreview] = useState(null);
  const set = (k, v) => setDraft((d) => ({ ...d, [k]: v }));
  const kw = Array.isArray(draft.keywords) ? draft.keywords.join(', ') : draft.keywords || '';
  const ruleBody = (extra = {}) => ({ ...draft, ...extra, keywords: kw.split(',').map((x) => x.trim()).filter(Boolean) });
  const save = async (extra = {}) => {
    setBusy(true);
    try {
      const r = await api(isNew ? '/api/inbox/rules' : `/api/inbox/rules/${draft.id}`, { method: isNew ? 'POST' : 'PATCH', body: ruleBody(extra) });
      if (r?.error) throw new Error(r.error);
      toast(isNew ? 'Rule saved. It’s off until you switch it on.' : r.backToDry ? 'Saved. What it does changed, so it’s back to a dry run.' : extra.on === true ? 'On, as a dry run' : extra.on === false ? 'Rule off' : 'Rule saved');
      onSaved(r);
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  // On and Off change only that, on the rule as it's saved: words being edited here stay unsaved, and stay here.
  const flip = async (on) => {
    setBusy(true);
    try {
      const r = await api(`/api/inbox/rules/${draft.id}`, { method: 'PATCH', body: { ...(saved || draft), on } });
      if (r?.error) throw new Error(r.error);
      toast(on ? 'On, as a dry run' : 'Rule off');
      if (dirty) { setDraft((d) => ({ ...d, on: r.on, live: r.live })); onChanged(); } else onSaved(r);
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  // Unsaved edits: going live is blocked until they're saved, so the confirm always describes the rule the server runs.
  const dirty = !!saved && ruleKey(draft) !== ruleKey(saved);
  const live = async (v) => {
    const R = saved || draft;
    const what = [R.reply && 'replies in public', R.dm && 'sends a DM', R.hide && 'hides the comment'].filter(Boolean).join(', ');
    if (v && !(await dialog.confirm({ title: `Let “${R.name}” send for real?`, danger: true, ok: 'Go live',
      body: `From now on, when a ${R.trigger === 'dm' ? 'DM' : 'comment'} with ${(R.keywords || []).map((k) => `“${k}”`).join(R.match === 'all' ? ' and ' : ' or ')} arrives, HQ ${what} on Instagram as you, up to ${R.cap} a day. Messages from before now are left alone. You can switch back to a dry run any time.` }))) return;
    const r = await api(`/api/inbox/rules/${draft.id}/live`, { method: 'POST', body: { live: v } }).catch((e) => ({ error: e.message }));
    if (r?.error) toast(r.error, 'err'); else { toast(v ? 'The rule is live' : 'Back to a dry run'); onSaved(r); }
  };
  const remove = async () => {
    if (!(await dialog.confirm({ title: `Delete “${draft.name}”?`, body: 'Its activity log stays.', ok: 'Delete', danger: true }))) return;
    await api(`/api/inbox/rules/${draft.id}`, { method: 'DELETE' }).catch(() => {});
    onDeleted();
  };
  const tryIt = async () => { if (test.trim()) setTried(await api('/api/inbox/rules/try', { method: 'POST', body: { rule: ruleBody(), text: test, username: 'demo_painting_co' } }).catch((e) => ({ error: e.message }))); };
  const scan = async () => { setPreview(await api('/api/inbox/rules/preview', { method: 'POST', body: { rule: ruleBody() } }).catch((e) => ({ error: e.message }))); };
  const isDm = draft.trigger === 'dm';
  return (
    <div className="card ar-ed">
      <div className="ar-ed-h">
        <input className="ar-name" value={draft.name} placeholder="Name this rule" onChange={(e) => set('name', e.target.value)} aria-label="Rule name" />
        {!isNew && <button className="toggle ar-on" role="switch" aria-checked={!!draft.on} disabled={busy} onClick={() => flip(!draft.on)}><span className={`switch ${draft.on ? 'on' : ''}`} /><span>{draft.on ? 'On' : 'Off'}</span></button>}
      </div>
      {!isNew && draft.on && (
        <div className={`ar-mode ${draft.live ? 'live' : ''}`}>
          <Icon name={draft.live ? 'Radio' : 'FlaskConical'} size={16} />
          <div className="grow">{draft.live ? <><b>Live.</b> It sends for real on new matches, within the limits below.{dirty && ' Saving a change to what it does puts it back in a dry run.'}</> : <><b>Dry run.</b> It logs what it would send. Nothing goes out.{dirty && ' Save your changes before going live.'}</>}</div>
          <button className={`btn sm ${draft.live ? '' : 'danger'}`} disabled={!draft.live && dirty} title={!draft.live && dirty ? 'Save your changes first' : undefined} onClick={() => live(!draft.live)}>{draft.live ? 'Back to dry run' : 'Go live…'}</button>
        </div>
      )}
      <div className="ar-grid">
        <span className="label">When someone</span>
        <div className="seg">{[['comment', 'Comments'], ['dm', 'DMs you']].map(([k, l]) => <button key={k} className={draft.trigger === k ? 'on' : ''} aria-pressed={draft.trigger === k} onClick={() => set('trigger', k)}>{l}</button>)}</div>
        <label className="label" htmlFor="ar-kw">with</label>
        <div className="ar-kw">
          <select className="input" value={draft.match} onChange={(e) => set('match', e.target.value)} aria-label="How the words match">
            <option value="any">any of these words</option><option value="all">all of these words</option><option value="exact">only this word</option>
          </select>
          <input id="ar-kw" className="input" value={kw} placeholder="GUIDE, info, price" onChange={(e) => set('keywords', e.target.value)} />
        </div>
        {!isDm && <>
          <label className="label" htmlFor="ar-reply">Reply in public</label>
          <div><textarea id="ar-reply" className="textarea" rows={3} value={draft.reply} onChange={(e) => set('reply', e.target.value)} placeholder="Sent you a DM {name}" />
            <div className="faint ar-hint">A line of --- between versions: HQ picks one at random, so replies don’t all look alike. {'{name}'} is their handle.</div></div>
        </>}
        <label className="label" htmlFor="ar-dm">{isDm ? 'Reply with' : 'And DM them'}</label>
        <div><textarea id="ar-dm" className="textarea" rows={3} value={draft.dm} onChange={(e) => set('dm', e.target.value)} placeholder={isDm ? 'Thanks for reaching out…' : 'Optional. Instagram allows one private reply per comment.'} /></div>
        {!isDm && <>
          <span className="label">Also</span>
          <button className="toggle" role="switch" aria-checked={!!draft.hide} onClick={() => set('hide', !draft.hide)}><span className={`switch ${draft.hide ? 'on' : ''}`} /><span>Hide the comment</span></button>
        </>}
        <label className="label" htmlFor="ar-cap">Limits</label>
        <div className="ar-limits">
          <span>At most</span><input id="ar-cap" className="input" type="number" min="1" max="200" value={draft.cap} onChange={(e) => set('cap', e.target.value)} /><span>a day</span>
          <button className="toggle" role="switch" aria-checked={!!draft.quiet} onClick={() => set('quiet', draft.quiet ? null : { from: '22:00', to: '07:00' })}><span className={`switch ${draft.quiet ? 'on' : ''}`} /><span>Quiet hours</span></button>
          {draft.quiet && <span className="ar-quiet"><input className="input" type="time" value={draft.quiet.from} onChange={(e) => set('quiet', { ...draft.quiet, from: e.target.value })} aria-label="Quiet from" /><span>to</span>
            <input className="input" type="time" value={draft.quiet.to} onChange={(e) => set('quiet', { ...draft.quiet, to: e.target.value })} aria-label="Quiet until" /></span>}
        </div>
      </div>
      <div className="ar-acts">
        <button className="btn primary" disabled={busy} onClick={() => save()}>{isNew ? 'Save rule' : 'Save changes'}</button>
        {isNew && <span className="faint ar-hint">Saved rules start off. Then switch one on: it runs as a dry run first.</span>}
        <span className="grow" />
        {!isNew && <button className="btn ghost" onClick={remove} aria-label="Delete rule" title="Delete rule"><Icon name="Trash2" size={15} /></button>}
      </div>
      <div className="ar-test">
        <div className="ar-test-h"><Icon name="FlaskConical" size={15} /><b>Try it</b><span className="faint">Nothing is sent</span></div>
        <div className="ar-kw"><input className="input" value={test} placeholder={`A ${isDm ? 'DM' : 'comment'} someone might write`} onChange={(e) => { setTest(e.target.value); setTried(null); }} onKeyDown={(e) => e.key === 'Enter' && tryIt()} aria-label="Sample message" />
          <button className="btn sm" onClick={tryIt} disabled={!test.trim()}>Test</button><button className="btn sm ghost" onClick={scan} title={`Check your last 30 days of ${isDm ? 'DMs' : 'comments'}`}>Last 30 days</button></div>
        {tried && (tried.error ? <div className="ar-err">{tried.error}</div> : !tried.match ? <div className="faint ar-hint">No match. This rule would do nothing.</div> : (
          <div className="ar-out">
            {tried.reply && <div><span className="faint">Public reply:</span> {tried.reply}</div>}
            {tried.dm && <div><span className="faint">DM:</span> {tried.dm}</div>}
            {tried.hide && <div><span className="faint">Then:</span> hides the comment</div>}
          </div>))}
        {preview && (preview.error ? <div className="ar-err">{preview.error}</div> : <div className="ar-out">
          <div className="faint">{preview.checked ? `${preview.hits.length} of your last ${preview.checked} ${isDm ? 'DMs' : 'comments'} would match.` : `No ${isDm ? 'DMs' : 'comments'} in the last 30 days to check.`}</div>
          {preview.hits.slice(0, 8).map((h) => <div key={h.id} className="ellip">@{h.username}: {h.text}</div>)}
        </div>)}
      </div>
    </div>
  );
}

function AutoLog({ log, rules }) {
  const [rule, setRule] = useState('');
  const list = log.filter((l) => !rule || l.rule_id === rule);
  const label = { would: 'Would send', sent: 'Sent', failed: 'Failed', skipped: 'Skipped' };
  return (
    <div className="card ar-log">
      <div className="ar-list-h"><b>Activity</b><span className="faint hide-sm">What the rules did, or would have done</span><span className="grow" />
        {rules.length > 1 && <select className="input ar-sel" value={rule} onChange={(e) => setRule(e.target.value)} aria-label="Show one rule">
          <option value="">Every rule</option>{rules.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}</div>
      {list.length ? <div className="ar-log-b">{list.map((l) => (
        <div key={l.id} className="ar-log-row">
          <span className={`ar-pill ${l.status === 'sent' ? 'live' : l.status === 'would' ? 'dry' : l.status === 'failed' ? 'bad' : ''}`}>{label[l.status] || l.status}</span>
          <span className="grow" style={{ minWidth: 0 }}><span className="ellip" style={{ display: 'block' }}><b>@{l.username}</b> {l.text}</span>
            <span className="faint ellip" style={{ display: 'block', fontSize: 12 }}>{l.rule_name}{l.reply ? ` → ${l.reply}` : ''}{l.note ? ` · ${l.note}` : ''}</span></span>
          <span className="faint mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{ago(l.ts)}</span>
        </div>))}</div>
        : <Empty icon="ScrollText" title="Nothing yet" sub="When a rule that’s on sees a matching comment or DM, it shows here." />}
    </div>
  );
}

// ---------- reports ----------
const fmtN = (v) => (v == null ? '–' : Math.abs(v) >= 1e4 ? `${(v / 1e3).toFixed(1)}k` : Math.round(v).toLocaleString());
const pctS = (v) => (v == null ? '–' : `${v.toFixed(1)}%`);
const mins = (m) => (m == null ? '–' : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} d`);
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const best = (a, b) => (a == null ? b : Math.max(a, b || 0));

function Bars({ series, k, color = 'var(--accent)', h = 96, empty = 'No readings yet. HQ records one each day.' }) {
  const vals = series.map((s) => s[k]);
  if (!vals.some((v) => v != null)) return <div className="rp-nodata faint">{empty}</div>;
  const max = Math.max(1, ...vals.map((v) => v || 0));
  const w = 100 / Math.max(1, vals.length);
  return (
    <div className="rp-chart">
      <svg className="rp-bars" viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" role="img" aria-label={`${k} by day`} style={{ height: h }}>
        {vals.map((v, i) => (v == null ? null : <rect key={i} x={i * w + w * 0.15} width={w * 0.7} y={h - (v / max) * (h - 4)} height={Math.max(0.5, (v / max) * (h - 4))} fill={color}><title>{series[i].day}: {v}</title></rect>))}
      </svg>
      <div className="rp-axis faint"><span>{series[0]?.day?.slice(5)}</span><span>max {fmtN(max)}</span><span>{series.at(-1)?.day?.slice(5)}</span></div>
    </div>
  );
}

function Reports({ plats, picked }) {
  const live = plats.filter((p) => p.live);
  const [platform, setPlatform] = useState(() => picked.find((p) => live.some((x) => x.id === p)) || live[0]?.id || plats[0]?.id || 'instagram');
  const [days, setDays] = useState(() => store('hq-report-days', 30));
  useEffect(() => keep('hq-report-days', days), [days]);
  const { data, error, reload } = useLive(`/api/inbox/report?platform=${platform}&days=${days}`);
  const toast = useToast();
  const ready = data?.live && data.platform === platform;
  const csv = async () => {
    if (!ready) return;
    const esc = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const lines = [
      [`${data.label} report`, data.handle || '', `Last ${data.days} days`, new Date(data.from).toLocaleDateString('en-CA'), new Date(data.to).toLocaleDateString('en-CA')],
      [],
      ['Metric', 'Value'],
      ['Followers', data.followers.now], ['Follower change', data.followers.change], ['New followers', data.followers.gained],
      ['Reach (daily readings added up)', data.account.reach], ['Views', data.account.views], ['Interactions', data.account.interactions], ['Profile views', data.account.profileViews], ['Accounts engaged', data.account.engaged],
      ['Posts', data.posts.count], ['Engagement rate by reach (%)', data.posts.er?.toFixed(2)], ['Engagement rate by followers (%)', data.posts.erFollowers?.toFixed(2)],
      ['Comments received', data.inbox.comments], ['Comments replied', data.inbox.repliedComments], ['DM conversations', data.inbox.dms], ['DM conversations replied', data.inbox.repliedDms],
      ['Median reply time, comments (min)', data.inbox.medianCommentMin?.toFixed(0)], ['Median reply time, DMs (min)', data.inbox.medianDmMin?.toFixed(0)],
      [],
      ['Day', 'Followers', 'New followers', 'Reach', 'Views', 'Interactions', 'Profile views'],
      ...data.account.series.map((s) => [s.day, s.followers, s.newFollowers, s.reach, s.views, s.interactions, s.profileViews]),
      [],
      ['Posted', 'Type', 'Caption', 'Views', 'Reach', 'Likes', 'Comments', 'Saves', 'Shares', 'Interactions', 'Engagement rate (%)', 'Link'],
      ...data.posts.top.map((p) => [p.at, p.type, p.caption, p.views, p.reach, p.likes, p.comments, p.saves, p.shares, p.interactions, p.er?.toFixed(2), p.permalink]),
    ];
    const text = '\ufeff' + lines.map((r) => r.map(esc).join(',')).join('\n'), name = `${data.platform}-report-${data.days}d-${new Date().toISOString().slice(0, 10)}.csv`;
    if (document.documentElement.classList.contains('in-mac-app')) { // no downloads in there: HQ saves it and shows it in Finder
      try { await api('/api/reports/save', { method: 'POST', body: { name, text } }); toast('Report saved in HQ Content, Reports'); } catch (e) { toast(e.message, 'err'); }
      return;
    }
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Report saved as a CSV in Downloads');
  };
  const erDelta = ready && data.posts.er != null && data.posts.prevEr != null ? data.posts.er - data.posts.prevEr : null;
  // A number this platform's token can't read (the Facebook report lists them in `unavailable`), versus one still tracking.
  const na = (k) => !!data?.unavailable?.includes(k);
  const NA = 'needs another Meta permission';
  return (
    <div className="rp">
      <div className="rp-bar">
        <div className="seg rp-plats">{plats.map((p) => (
          <button key={p.id} className={platform === p.id ? 'on' : ''} aria-pressed={platform === p.id} onClick={() => setPlatform(p.id)} title={p.live ? p.label : `${p.label}: not connected yet`}>
            <Icon name={PLATFORM[p.id]?.icon || 'Circle'} size={14} /><span className="hide-sm">{p.label}</span>{!p.live && <i className="ib-off" />}
          </button>))}</div>
        <span className="grow" />
        <div className="seg">{[7, 30, 90].map((d) => <button key={d} className={days === d ? 'on' : ''} aria-pressed={days === d} onClick={() => setDays(d)}>{d}<span className="hide-sm">&nbsp;days</span></button>)}</div>
        <button className="btn sm" onClick={csv} disabled={!ready}><Icon name="Download" size={14} />CSV</button>
        <button className="btn sm" onClick={() => window.print()} disabled={!ready}><Icon name="Printer" size={14} /><span className="hide-sm">Print</span></button>
      </div>
      {!data || data.platform !== platform ? <div className="card"><Loading error={error} retry={reload} /></div>
        : !data.live ? <div className="card ib-empty"><Empty icon="PlugZap" title={`${data.label} isn’t connected yet`} sub="Its report fills in once HQ can read it." /><NotConnected list={plats.filter((p) => p.id === platform)} /></div>
        : <>
          <div className="rp-print-h"><b>{data.label} report · {data.handle}</b> · last {data.days} days · {new Date(data.from).toLocaleDateString('en-CA')} to {new Date(data.to).toLocaleDateString('en-CA')}</div>
          <div className="card rp-kpis">
            {[
              ['Followers', fmtN(data.followers.now), data.followers.change != null ? `${data.followers.change >= 0 ? '+' : ''}${data.followers.change} in ${data.days} days` : data.followers.gained != null ? `+${data.followers.gained} new` : 'tracking', data.followers.change > 0 ? 'up' : data.followers.change < 0 ? 'down' : ''],
              // Instagram's account totals lag behind its post numbers on new accounts: show whichever is larger.
              ['Reach', fmtN(best(data.account.reach, data.posts.reach)), na('reach') ? NA : (data.account.reach ?? -1) >= data.posts.reach ? 'daily readings added up' : 'from your posts'],
              ['Views', fmtN(best(data.account.views, data.posts.views)), na('views') ? NA : (data.account.views ?? -1) >= data.posts.views ? 'account' : 'from your posts'],
              ['Interactions', fmtN(best(data.account.interactions, data.posts.interactions)), `${data.posts.count} post${data.posts.count === 1 ? '' : 's'} in range`],
              ['Engagement rate', pctS(data.posts.er), na('er') ? NA : erDelta != null ? `${erDelta >= 0 ? '+' : ''}${erDelta.toFixed(1)} pts vs the ${data.days} days before` : 'interactions ÷ reach', erDelta > 0 ? 'up' : erDelta < 0 ? 'down' : ''],
              ['Profile views', fmtN(data.account.profileViews), na('profileViews') ? NA : data.account.engaged != null ? `${fmtN(data.account.engaged)} accounts engaged` : 'tracking'],
            ].map(([l, v, c, cls]) => <div key={l} className="stat"><span className="l">{l}</span><span className="v">{v}</span><span className={`c ${cls || ''}`}>{c}</span></div>)}
          </div>
          <div className="rp-grid">
            <div className="card pad">
              {na('reach') ? <>
                {/* Facebook: no reach without read_insights, so chart the follower count HQ records each day instead. */}
                <div className="rp-h"><b>Followers by day</b></div>
                <Bars series={data.account.series.length > 1 ? data.account.series : []} k="followers" color="var(--good)" empty="HQ records the follower count once a day. The chart fills in from the second day." />
              </> : <>
                <div className="rp-h"><b>Reach by day</b></div>
                <Bars series={data.account.series} k="reach" />
                <div className="rp-h" style={{ marginTop: 18 }}><b>New followers by day</b></div>
                <Bars series={data.account.series} k="newFollowers" color="var(--good)" h={56} empty="Instagram shares new followers once the account has 100 followers." />
              </>}
            </div>
            <div className="card pad">
              <div className="rp-h"><b>Replies</b><span className="faint">how fast you answer</span></div>
              <div className="rp-mini">
                <div><span className="faint">Comments</span><b>{data.inbox.comments}</b><span>{data.inbox.comments ? `${Math.round((data.inbox.repliedComments / data.inbox.comments) * 100)}% replied` : 'none yet'}</span></div>
                <div><span className="faint">DM conversations</span><b>{data.inbox.dms}</b><span>{data.inbox.dms ? `${Math.round((data.inbox.repliedDms / data.inbox.dms) * 100)}% replied` : 'none yet'}</span></div>
                <div><span className="faint">Typical reply, comments</span><b>{mins(data.inbox.medianCommentMin)}</b><span>median</span></div>
                <div><span className="faint">Typical reply, DMs</span><b>{mins(data.inbox.medianDmMin)}</b><span>median</span></div>
                <div><span className="faint">Waiting now</span><b>{data.inbox.open}</b><span>need a reply</span></div>
                {data.inbox.auto
                  ? <div><span className="faint">Auto-replies</span><b>{(data.inbox.auto.sent || 0) + (data.inbox.auto.would || 0)}</b><span>{data.inbox.auto.sent || 0} sent · {data.inbox.auto.would || 0} dry run</span></div>
                  : <div><span className="faint">Auto-replies</span><b>–</b><span>Instagram only</span></div>}
              </div>
            </div>
          </div>
          <div className="card pad">
            <div className="rp-h"><b>Top posts</b><span className="faint">by interactions, posted in these {data.days} days</span></div>
            {data.posts.top.length ? <div className="rp-table" role="table" aria-label="Top posts">
              <div className="rp-tr rp-th" role="row"><span role="columnheader">Post</span><span role="columnheader">Views</span><span role="columnheader">Reach</span><span role="columnheader">Likes</span><span role="columnheader">Comments</span><span role="columnheader">Saves</span><span role="columnheader">Shares</span><span role="columnheader">Eng. rate</span></div>
              {data.posts.top.map((p) => (
                <a key={p.id} className="rp-tr" role="row" href={p.permalink} target="_blank" rel="noreferrer">
                  <span className="rp-post" role="cell">{p.thumb ? <img src={p.thumb} alt="" /> : <i />}<span style={{ minWidth: 0 }}><span className="ellip" style={{ display: 'block' }}>{p.caption || p.type}</span><span className="faint" style={{ fontSize: 12 }}>{p.type} · {new Date(p.at).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' })}</span></span></span>
                  <span role="cell">{fmtN(p.views)}</span><span role="cell">{fmtN(p.reach)}</span><span role="cell">{fmtN(p.likes)}</span><span role="cell">{fmtN(p.comments)}</span><span role="cell">{fmtN(p.saves)}</span><span role="cell">{fmtN(p.shares)}</span><span role="cell">{pctS(p.er)}</span>
                </a>))}
            </div> : <Empty icon="ImageOff" title="No posts in this range" sub={days < 90 ? 'Try a longer range.' : ''} />}
          </div>
          <div className="card pad">
            <div className="rp-h"><b>When your posts do best</b><span className="faint">average interactions per post, from your last {data.best.posts}</span></div>
            {data.best.posts < 8 && <div className="faint ar-hint" style={{ marginBottom: 10 }}>This firms up after about 8 posts. For now it’s a hint, not a rule.</div>}
            <div className="rp-days">{data.best.byDay.map((v, i) => {
              const max = Math.max(1, ...data.best.byDay.map((x) => x || 0));
              return <div key={i} className="rp-day" title={v == null ? `${DAYS[i]}: no posts` : `${DAYS[i]}: ${v.toFixed(1)} average`}><i style={{ height: `${v == null ? 3 : Math.max(6, (v / max) * 100)}%`, opacity: v == null ? 0.25 : 1 }} /><span>{DAYS[i]}</span></div>;
            })}</div>
            <div className="rp-hours" role="img" aria-label="Average interactions by hour posted">{data.best.byHour.map((v, h) => {
              const max = Math.max(1, ...data.best.byHour.map((x) => x || 0));
              return <i key={h} title={`${h}:00 · ${v == null ? 'no posts' : `${v.toFixed(1)} average`}`} style={{ opacity: v == null ? 0.1 : 0.3 + 0.7 * (v / max) }} />;
            })}</div>
            <div className="rp-hours-l faint"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>11 PM</span></div>
          </div>
          <div className="faint ar-hint rp-note">{data.note}</div>
        </>}
    </div>
  );
}
