import { trapTab } from '../lib/trap.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, StageChip, Actor, useToast, CopyBtn, Roll } from './ui.jsx';
import { isVideo, kindOf, mediaOnly, sendFile } from '../lib/upload.js';
import { KINDS, STAGES } from '../lib/meta.js';
import { api, useLive, fmt, ago } from '../lib/api.js';
import { appName, clientsLabel, houseSlug, on as featureOn } from '../lib/config.js';
import { spaces, spaceLabel } from './SpaceSwitch.jsx';
import { canOffer } from './Alerts.jsx';
import { useNet } from '../lib/net.js';
import { useWords, dropLost } from '../lib/words.js';
import { useBack } from '../lib/back.js';
import { keys } from '../lib/keys.js';

// Screens marked with a feature only show when hq.config.json switches it on.
const ALL_NAV = [
  { id: 'today', label: 'Home', icon: 'House' },
  { id: 'pipeline', label: 'Pipeline', icon: 'Columns3', feature: 'pipeline' },
  { id: 'planner', label: 'Planner', icon: 'CalendarDays' },
  { id: 'scripts', label: 'Scripts', icon: 'Mic', feature: 'scripts' },
  { id: 'inbox', label: 'Inbox', icon: 'MessageCircle', feature: 'inbox' },
  { id: 'insights', label: 'Insights', icon: 'ChartNoAxesColumnIncreasing', feature: 'insights' },
  { id: 'swipe', label: 'Trending', icon: 'TrendingUp', feature: 'swipe' },
];
export const navItems = () => ALL_NAV.filter((n) => !n.feature || featureOn(n.feature));

// The logo: the first letter of the app's name (hq.config.json appName).
export const Logo = ({ size = 18, color = 'currentColor' }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true">
    <text x="10" y="15.5" textAnchor="middle" fontSize="17" fontWeight="700" fontFamily="-apple-system, system-ui, sans-serif" fill={color}>{(appName().trim()[0] || 'H').toUpperCase()}</text>
  </svg>
);
export const initials = (n = '') => n.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();

function useClickAway(ref, onAway) {
  useEffect(() => {
    // pointerdown, not mousedown: a tap outside on a phone closes the menu too.
    const f = (e) => ref.current && !ref.current.contains(e.target) && onAway();
    document.addEventListener('pointerdown', f);
    return () => document.removeEventListener('pointerdown', f);
  }, [onAway]);
}

// The left side, like Notion: the screens, then one tab per client with their Instagram photo.
export function SideBar({ route, routeId, dash, clients, open, setOpen, theme, setTheme, onSearch, onNew }) {
  const [menu, setMenu] = useState(false);
  const wrap = useRef();
  useClickAway(wrap, () => setMenu(false));
  const inbox = (dash?.needs?.comments || 0) + (dash?.needs?.dms || 0);
  const update = useLive('/api/update').data?.latest; // a dot on the gear when a new version is ready
  const p = dash?.profile;
  const list = [...(clients || [])].sort((x, y) => (y.house ? 1 : 0) - (x.house ? 1 : 0) || x.name.localeCompare(y.name));
  const house = list.filter((c) => c.house); const others = list.filter((c) => !c.house && c.status !== 'prospect');
  // Prospects sit under their own fold, closed unless you open it or are on one.
  const prospects = list.filter((c) => !c.house && c.status === 'prospect');
  const onProspect = route === 'client' && prospects.some((c) => c.slug === routeId);
  const [showP, setShowP] = useState(() => localStorage.getItem('hq:prospects') === '1');
  const toggleP = () => { localStorage.setItem('hq:prospects', showP ? '0' : '1'); setShowP(!showP); };
  const Tab = ({ c }) => (
    <a href={`#/client/${c.slug}`} title={c.name} className={`sclient ${route === 'client' && routeId === c.slug ? 'on' : ''}`} aria-current={route === 'client' && routeId === c.slug ? 'page' : undefined}>
      <span className="sav">{c.avatar ? <img src={c.avatar} alt="" /> : initials(c.name)}</span>
      <span className="snm"><b className="ellip">{c.name}</b>{c.instagram && <i className="ellip">@{c.instagram}</i>}</span>
      {c.review > 0 && <span className="scount" title={`${c.review} to review`}>{c.review}</span>}
    </a>
  );
  return (
    <aside className="hqside" aria-label="Main">
      <div className="side-h">
        <a href="#/today" className="wordmark"><Logo /><span>{appName()}</span></a>
        <button className="ibtn sm" onClick={() => setOpen(!open)} title={`${open ? 'Hide' : 'Show'} names  ${keys('⌘\\')}`} aria-label={open ? 'Hide names' : 'Show names'}><Icon name="PanelLeft" size={18} /></button>
      </div>
      <nav className="snav">
        <button onClick={onSearch} title={`Search  ${keys('⌘K')}`}><Icon name="Search" size={18} /><span>Search</span><kbd className="kbd">{keys('⌘K')}</kbd></button>
        {navItems().map((n) => (
          <a key={n.id} href={`#/${n.id}`} title={n.label} className={route === n.id ? 'on' : ''}>
            <Icon name={n.icon} size={18} /><span>{n.label}</span>{n.id === 'inbox' && inbox > 0 && <span className="scount"><Roll v={inbox} /></span>}
          </a>
        ))}
      </nav>
      <div className="slabel"><a href="#/clients" title={`All ${clientsLabel().toLowerCase()}`}>{clientsLabel()}</a></div>
      <div className="slist">
        {others.map((c) => <Tab key={c.slug} c={c} />)}
        {house.length > 0 && <div className="sdiv" />}
        {house.map((c) => <Tab key={c.slug} c={c} />)}
        {prospects.length > 0 && (
          <>
            <button className={`sfold ${showP || onProspect ? 'open' : ''}`} onClick={toggleP} title={`${prospects.length} prospects`} aria-expanded={showP || onProspect}>
              <Icon name="ChevronRight" size={14} /><span>Prospects</span><i className="mono">{prospects.length}</i>
            </button>
            {(showP || onProspect) && prospects.map((c) => <Tab key={c.slug} c={c} />)}
          </>
        )}
      </div>
      {/* Bottom left, like Claude: your account (a menu) and the gear for Settings. */}
      <div className="side-f drop" ref={wrap}>
        <button className="sme" onClick={() => setMenu(!menu)} title="Account" aria-haspopup="menu" aria-expanded={menu}>
          <span className="sav">{p?.profile_picture_url ? <img src={p.profile_picture_url} alt="" /> : <Logo size={14} />}</span>
          <span className="snm"><b className="ellip">@{p?.username || dash?.settings?.handle || 'not connected'}</b><i>{dash?.connected ? `${fmt(p?.followers_count)} followers` : 'Not connected'}</i></span>
        </button>
        <a href="#/settings" className={`ibtn sm sgear ${['settings', 'library', 'connect'].includes(route) ? 'on' : ''}`} title={update ? `Settings: version ${update.version} is ready` : `Settings  ${keys('⌘,')}`} aria-label={update ? 'Settings, a new version is ready' : 'Settings'}
          aria-current={route === 'settings' ? 'page' : undefined}><Icon name="Settings" size={18} />{update && <span className="sgear-new" />}</a>
        {menu && (
          <div className="menu up" role="menu">
            <a href="#/settings" role="menuitem" onClick={() => setMenu(false)}><Icon name="Settings" size={16} />Settings<span className="meta">{keys('⌘,')}</span></a>
            <a href="#/settings/accounts" role="menuitem" onClick={() => setMenu(false)}><Icon name="Instagram" size={16} />Accounts and Instagram</a>
            <a href="#/settings/clients" role="menuitem" onClick={() => setMenu(false)}><Icon name="UserPlus" size={16} />Add a space</a>
            <a href="#/settings/sharing" role="menuitem" onClick={() => setMenu(false)}><Icon name="Users" size={16} />Account and sharing</a>
            <a href="#/settings/update" role="menuitem" onClick={() => setMenu(false)}><Icon name="Download" size={16} />Software Update{update && <span className="meta">{update.version}</span>}</a>
            <div className="sep" />
            <button role="menuitem" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><Icon name={theme === 'dark' ? 'Sun' : 'Moon'} size={16} />{theme === 'dark' ? 'Light theme' : 'Dark theme'}</button>
          </div>
        )}
      </div>
    </aside>
  );
}

// What's left of the top bar: the bell and New, floating over the billboard.
// The bell: what happened while you were away (server/db.js news). The number is what's new since you last opened it here.
function Bell({ news = [], onOpenItem }) {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(() => { try { return +localStorage.getItem('hq-seen-news') || 0; } catch { return 0; } });
  const [mark, setMark] = useState(0); // what was new when it was opened, so the dots stay while you read
  const wrap = useRef();
  useClickAway(wrap, () => setOpen(false));
  useBack(open, () => setOpen(false));
  useEffect(() => {
    if (!open) return;
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    window.addEventListener('keydown', esc, true);
    return () => window.removeEventListener('keydown', esc, true);
  }, [open]);
  const isNew = (a, since) => (since ? a.id > since : Date.now() - Date.parse(a.ts) < 864e5); // never opened here: the last day
  const count = news.filter((a) => isNew(a, seen)).length;
  const toggle = () => {
    if (!open && news.length) {
      setMark(seen);
      const last = Math.max(...news.map((a) => a.id));
      setSeen(last);
      try { localStorage.setItem('hq-seen-news', String(last)); } catch { /* private window */ }
    }
    setOpen(!open);
  };
  const go = (a) => { setOpen(false); if (a.item_id) onOpenItem(a.item_id); else if (['dms', 'comments'].includes(a.verb)) location.hash = '#/inbox'; };
  return (
    <div className="drop" ref={wrap}>
      <button className="ibtn" onClick={toggle} title="News" aria-label={count ? `News, ${count} new` : 'News'} aria-expanded={open}><Icon name="Bell" size={18} />{count > 0 && <span className="pip">{count}</span>}</button>
      {open && (
        <div className="menu bell" role="dialog" aria-label="News">
          <div className="bell-h">News</div>
          <div className="bell-l">
            {news.slice(0, 15).map((a) => {
              const goes = a.item_id || ['dms', 'comments'].includes(a.verb);
              return (
                <button key={a.id} onClick={() => go(a)} disabled={!goes}>
                  <Actor actor={a.actor} size="sm" />
                  <span className="tx">{a.verb === 'failed' && <Icon name="CircleAlert" size={14} color="var(--bad)" />}{a.text}</span>
                  <time>{ago(a.ts)}</time>
                  <i className={isNew(a, mark) ? 'dot' : ''} />
                </button>
              );
            })}
            {!news.length && <p>Nothing yet. Replies, posts going live and what Claude finishes show up here.</p>}
          </div>
          {canOffer() && <a className="bell-f" href="#/settings/general" onClick={() => setOpen(false)}><Icon name="Bell" size={14} />Get these on your phone</a>}
        </div>
      )}
    </div>
  );
}

export function TopBar({ dash, solid, onNew, onSearch, onOpenItem }) {
  const review = dash?.needs?.review?.length || 0;
  return (
    <header className={`topbar ${solid ? 'solid' : ''}`}>
      <a href="#/today" className="wordmark only-sm"><Logo />{appName()}</a>
      <div className="tright">
        <button className="ibtn only-sm" title="Search" onClick={onSearch}><Icon name="Search" size={18} /></button>
        {review > 0 && <a className="btn primary sm" href="#/review" title="Review today's posts one by one (R)"><Icon name="CheckCheck" size={16} /><span>Review <Roll v={review} /></span></a>}
        <Bell news={dash?.news || []} onOpenItem={onOpenItem} />
        <button className="btn sm hide-sm" onClick={() => onNew()}><Icon name="Plus" size={16} />New</button>
      </div>
    </header>
  );
}

// Above every screen, only when there is something to say: the Mac can't be reached (a restart takes a second or two, so
// it waits a moment), or words typed here couldn't go in because the post was changed somewhere else.
export function NetNote() {
  const net = useNet();
  const { waiting, lost } = useWords();
  const [off, setOff] = useState(false);
  useEffect(() => {
    if (!net.off) { setOff(false); return undefined; }
    const t = setTimeout(() => setOff(true), 4000);
    return () => clearTimeout(t);
  }, [net.off]);
  if (!off && !lost.length) return null;
  const at = net.at && new Date(net.at), today = at && at.toDateString() === new Date().toDateString();
  const when = at && at.toLocaleString('en-US', { ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
  return (
    <div className="netnote" role="status">
      {off && <div><Icon name="CloudOff" size={18} /><span><b>No connection to your computer.</b> {when ? `This is HQ from ${when}.` : ''} {waiting ? 'What you typed is safe here and goes in when you’re back.' : 'You can read everything, and film.'}</span></div>}
      {lost.map((l) => (
        <div key={l.key}><Icon name="CircleAlert" size={18} /><span>“{l.title}” {l.why}, so what you typed isn’t in it.</span>
          <span className="acts"><CopyBtn get={() => l.words.map((w) => w.v).join('\n\n')}>Copy mine</CopyBtn><button className="btn sm ghost" onClick={() => dropLost(l)}>Done</button></span></div>
      ))}
    </div>
  );
}

// The phone's tab bar: Home, Planner, New in the middle, Inbox, and More for every other screen.
export function TabBar({ route, routeId, dash, clients, onNew }) {
  const [more, setMore] = useState(false);
  const n = (dash?.needs?.comments || 0) + (dash?.needs?.dms || 0);
  const nav = (id) => ALL_NAV.find((t) => t.id === id);
  const third = featureOn('inbox') ? nav('inbox') : nav('scripts');
  const main = ['today', 'planner', third.id];
  const Tab = ({ t }) => (
    <a href={`#/${t.id}`} className={route === t.id && !more ? 'on' : ''} aria-current={route === t.id ? 'page' : undefined} onClick={() => setMore(false)}>
      <Icon name={t.icon} size={20} />{t.label}
      {t.id === 'inbox' && n > 0 && <span className="badge">{n}</span>}
    </a>
  );
  return (
    <>
      <nav className="tabbar" aria-label="Main">
        <Tab t={nav('today')} />
        <Tab t={nav('planner')} />
        <button className="tab-new" aria-label="New post" onClick={() => { setMore(false); onNew(); }}><span><Icon name="Plus" size={22} /></span></button>
        <Tab t={third} />
        <button className={more || !main.includes(route) ? 'on' : ''} aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(!more)}><Icon name="Ellipsis" size={20} />More</button>
      </nav>
      {more && <MoreSheet route={route} routeId={routeId} clients={clients} shown={main} onClose={() => setMore(false)} />}
    </>
  );
}

// Everything the tab bar doesn't show: the spaces, then the other screens. Pull it down, tap outside or press Esc to close.
function MoreSheet({ route, routeId, clients, shown, onClose }) {
  const box = useRef();
  const from = useRef(null);
  const [pull, setPull] = useState(0);
  useBack(true, onClose);
  useEffect(() => {
    box.current?.focus();
    const k = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    window.addEventListener('hashchange', onClose);
    return () => { window.removeEventListener('keydown', k, true); window.removeEventListener('hashchange', onClose); };
  }, []);
  const list = (clients || []).filter((c) => c.status !== 'prospect').sort((x, y) => (y.house ? 1 : 0) - (x.house ? 1 : 0));
  const screens = [...navItems().filter((t) => !shown.includes(t.id)), { id: 'film', label: 'Film', icon: 'Video' }, { id: 'settings', label: 'Settings', icon: 'Settings' }];
  const end = () => { if (pull > 80) onClose(); setPull(0); from.current = null; };
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="more-sheet" role="dialog" aria-modal="true" aria-label="More" tabIndex={-1} ref={box} style={pull ? { transform: `translateY(${pull}px)`, transition: 'none' } : undefined}
        onTouchStart={(e) => { from.current = e.touches[0].clientY; }} onTouchMove={(e) => from.current != null && setPull(Math.max(0, e.touches[0].clientY - from.current))} onTouchEnd={end} onTouchCancel={end}>
        <i className="more-grab" />
        <div className="more-spaces">
          {list.map((c) => (
            <a key={c.slug} href={`#/client/${c.slug}`} className={route === 'client' && routeId === c.slug ? 'on' : ''} onClick={onClose}>
              <span className="sav">{c.avatar ? <img src={c.avatar} alt="" /> : initials(c.name)}</span>
              <span className="tx"><b className="ellip">{c.name}</b><i>{spaceLabel(c.slug, clients) !== c.name ? spaceLabel(c.slug, clients) : 'Client'}</i></span>
              {c.review > 0 && <span className="scount" title={`${c.review} to review`}>{c.review}</span>}
            </a>
          ))}
        </div>
        <div className="more-grid">
          {screens.map((t) => <a key={t.id} href={`#/${t.id}`} className={route === t.id ? 'on' : ''} onClick={onClose}><Icon name={t.icon} size={22} />{t.label}</a>)}
        </div>
      </div>
    </>
  );
}

// ---- ⌘K command bar ----
// Typed the way it's typed: a phone's curly quotes, accents and capitals make no difference.
const flat = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[‘’ʼ]/g, '\'').replace(/[“”]/g, '"').toLowerCase();
export function CommandK({ open, onClose, items = [], clients = [], onOpenItem, onNew }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const toast = useToast();
  const inputRef = useRef(), listRef = useRef();
  useBack(open, onClose);
  useEffect(() => { if (open) { setQ(''); setSel(0); setTimeout(() => inputRef.current?.focus(), 10); } }, [open]);
  // Esc closes the palette only, wherever focus is (capture phase), never the post sheet open under it.
  useEffect(() => {
    if (!open) return;
    const k = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [open, onClose]);

  const actions = useMemo(() => {
    const go = (id, label, icon) => ({ sec: 'Go to', label, icon, run: () => (location.hash = `#/${id}`) });
    const list = [
      ...Object.entries(KINDS).map(([k, v]) => ({ sec: 'Create', label: `New ${v.label.toLowerCase()}`, icon: v.icon, run: () => onNew(k) })),
      { sec: 'Create', label: 'New idea', icon: 'Lightbulb', run: () => onNew('reel', 'idea') },
      ...navItems().map((n) => go(n.id, n.label, n.icon)),
      ...(clients || []).map((c) => go(`client/${c.slug}`, c.name, 'Users')),
      go('review', 'Review what’s waiting', 'CheckCheck'),
      go('planner?fix=1', 'Fix the week', 'CalendarClock'),
      go('film', 'Film your reels', 'Video'),
      go('captions', 'Read the captions Claude drafted', 'Captions'),
      go('clients', clientsLabel(), 'Users'),
      go('settings', 'Settings', 'Settings'),
      go('settings/accounts', 'Accounts and Instagram', 'Instagram'),
      go('settings/clients', 'Add a space', 'UserPlus'),
      go('settings/planner', 'Posting slots and dates', 'CalendarClock'),
      go('settings/sharing', 'Account and sharing', 'Users'),
      go('settings/update', 'Software Update', 'Download'),
      go('settings/captions', 'Saved hashtags and signatures', 'Hash'),
      { sec: 'Do', label: 'Sync Instagram now', icon: 'RefreshCw', run: () => api('/api/sync', { method: 'POST' }).then(() => toast('Syncing Instagram'), (e) => toast(e.message, 'err')) },
      { sec: 'Do', label: 'Check Drive for new posts', icon: 'FolderSync', run: () => api('/api/library/scan', { method: 'POST' }).then((r) => toast(`Drive checked: ${r.added} new`), (e) => toast(e.message, 'err')) },
      ...items.map((i) => ({ sec: 'Posts', label: i.title, icon: KINDS[i.kind]?.icon, stage: i.stage, run: () => onOpenItem(i.id),
        // Searchable by what's in the post too: the hook, every caption, the script and the notes.
        texts: [i.hook, i.caption, ...Object.values(i.captions || {}), i.script, i.notes].filter((t) => typeof t === 'string' && t.trim()) })),
    ];
    const s = flat(q.trim());
    if (!s) return list.filter((a) => a.sec !== 'Posts').concat(list.filter((a) => a.sec === 'Posts').slice(0, 6));
    // Every word must appear (in any order). Posts whose title matches come first; the rest show where they matched.
    const words = s.split(/\s+/);
    const inLabel = (a) => words.every((w) => flat(a.label).includes(w));
    const out = [];
    for (const a of list) {
      if (inLabel(a)) { out.push(a); continue; }
      if (a.sec !== 'Posts' || !a.texts?.length) continue;
      const all = flat(`${a.label} ${a.texts.join(' ')}`);
      if (!words.every((w) => all.includes(w))) continue;
      const t = a.texts.find((x) => flat(x).includes(words[0])) || a.texts[0];
      const at = Math.max(0, flat(t).indexOf(words[0]) - 24);
      out.push({ ...a, snip: `${at ? '…' : ''}${t.slice(at, at + 70).replace(/\s+/g, ' ').trim()}` });
    }
    const posts = out.filter((a) => a.sec === 'Posts');
    return out.filter((a) => a.sec !== 'Posts').concat(posts.filter((a) => !a.snip), posts.filter((a) => a.snip)).slice(0, 60);
  }, [q, items, clients]);

  if (!open) return null;
  const run = (a) => { onClose(); a.run(); };
  const key = (e) => {
    const to = e.key === 'ArrowDown' ? Math.min(actions.length - 1, sel + 1) : e.key === 'ArrowUp' ? Math.max(0, sel - 1) : null;
    if (to !== null) { e.preventDefault(); setSel(to); listRef.current?.querySelectorAll('.cmd-it')[to]?.scrollIntoView({ block: to ? 'nearest' : 'center' }); }
    if (e.key === 'Enter' && actions[sel]) run(actions[sel]);
  };
  let lastSec = null;
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true" aria-label="Search">
        <div className="cmd-in"><Icon name="Search" size={18} color="var(--text-3)" /><input ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setSel(0); }} onKeyDown={key} placeholder="Search" /><span className="kbd">esc</span><button className="cmd-x" onClick={onClose} aria-label="Close search"><Icon name="X" size={18} /></button></div>
        <div className="cmd-list" ref={listRef}>
          {actions.map((a, i) => {
            const head = a.sec !== lastSec ? <div className="cmd-sec">{a.sec}</div> : null;
            lastSec = a.sec;
            return (
              <div key={i}>
                {head}
                <button className={`cmd-it ${i === sel ? 'on' : ''}`} onMouseMove={() => i !== sel && setSel(i)} onClick={() => run(a)}>
                  <span className="ic"><Icon name={a.icon} size={16} /></span>
                  <span className="grow ellip">{a.label}{a.snip && <span className="faint cmd-snip">{a.snip}</span>}</span>
                  {a.stage && <StageChip stage={a.stage} sm />}
                </button>
              </div>
            );
          })}
          {!actions.length && <div className="empty" style={{ padding: 32 }}>Nothing found</div>}
        </div>
      </div>
    </>
  );
}

// ---- New post ----
// The space the switch is on, or Business.
const lastSpace = () => { try { const v = localStorage.getItem('hq-space'); return v && v !== 'all' ? v : houseSlug(); } catch { return houseSlug(); } };
function FileThumb({ file }) {
  const [url, setUrl] = useState(null);
  useEffect(() => { const u = URL.createObjectURL(file); setUrl(u); return () => URL.revokeObjectURL(u); }, [file]);
  return <span className="new-file" title={file.name}><Icon name={isVideo(file) ? 'Film' : 'Image'} size={16} />{url && (isVideo(file) ? <video src={`${url}#t=0.1`} muted playsInline preload="metadata" /> : <img src={url} alt="" />)}</span>;
}
let half = null; // a post begun and closed before Create: its words and files are there when New opens again
export function NewItem({ open, init, clients, onClose, onCreated }) {
  const root = useRef(null);
  const [kind, setKind] = useState('reel');
  const [title, setTitle] = useState('');
  const [stage, setStage] = useState('idea');
  const [client, setClient] = useState(houseSlug);
  const [files, setFiles] = useState([]); // photos and videos that go on the new post (dropped on HQ, or picked here)
  const [sending, setSending] = useState(null); // { n, of, pct }
  const pick = useRef(), kindSet = useRef(false), run = useRef(0);
  const making = useRef(false); // Enter twice never makes two posts
  useBack(open, onClose);
  const toast = useToast();
  useEffect(() => { if (open) { setKind(init?.kind || 'reel'); setStage(init?.stage || 'idea'); setTitle(half?.title || ''); setClient(init?.client || lastSpace()); setFiles(half?.files || []); setSending(null); kindSet.current = false; making.current = false; } run.current++; }, [open]);
  useEffect(() => { if (open && !making.current) half = title.trim() || files.length ? { title, files } : null; }, [title, files]);
  const add = (list) => setFiles((had) => [...had, ...list.filter((f) => !had.some((x) => x.name === f.name && x.size === f.size))]);
  useEffect(() => { if (open && init?.files) add(init.files); }, [open, init?.files]);
  // What the files are says what kind of post it is, and it's past the idea; both can still be changed.
  useEffect(() => { if (!files.length) return; if (!kindSet.current) setKind(kindOf(files)); setStage((s) => (['idea', 'script'].includes(s) ? 'produce' : s)); }, [files]);
  // Esc closes this modal only (capture phase, like the app's dialogs), never a post sheet open under it.
  useEffect(() => {
    if (!open) return;
    const k = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); onClose(); } else trapTab(root.current, e); };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [open, onClose]);
  if (!open) return null;
  const create = async () => {
    if (making.current) return;
    making.current = true;
    try {
      const item = await api('/api/items', { method: 'POST', body: { title: title.trim() || `New ${KINDS[kind].label.toLowerCase()}`, kind, stage, client, day: init?.day } });
      half = null;
      const mine = run.current; let sent = 0;
      for (const [n, f] of files.entries()) {
        const say = (pct) => { if (run.current === mine) setSending({ n: n + 1, of: files.length, pct }); };
        say(0);
        try { await sendFile(item.id, f, say); sent++; } catch (e) { toast(e.message, 'err'); }
      }
      if (run.current !== mine) return toast(`${sent} file${sent === 1 ? '' : 's'} added to “${item.title}”`); // the window was closed while they went up
      onClose();
      onCreated(item.id);
    } catch (e) { making.current = false; toast(e.message, 'err'); }
  };
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" style={{ padding: 20 }} role="dialog" aria-modal="true" aria-label="New post" ref={root}>
        <div className="row" style={{ marginBottom: 16 }}><b style={{ fontSize: 16, fontWeight: 500, flex: 1 }}>New post{init?.day && <span className="faint" style={{ fontWeight: 400 }}> for {new Date(`${init.day}T12:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span>}</b><button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="X" size={18} /></button></div>
        <div className="seg new-space" role="group" aria-label="Space">
          {(spaces(clients).some((x) => x.id === client) ? spaces(clients) : [...spaces(clients), { id: client, label: spaceLabel(client, clients) }]).map((x) => (
            <button key={x.id} className={client === x.id ? 'on' : ''} title={x.name} onClick={() => setClient(x.id)}>{x.label}</button>
          ))}
        </div>
        <div className="kinds">
          {Object.entries(KINDS).map(([k, v]) => (
            <button key={k} className={kind === k ? 'on' : ''} onClick={() => { kindSet.current = true; setKind(k); }}>
              <span className="ic"><Icon name={v.icon} size={20} /></span>{v.label}
            </button>
          ))}
        </div>
        <input className="input" style={{ marginTop: 16, height: 44, fontSize: 16 }} autoFocus placeholder="What’s it about" aria-label="What it’s about" value={title}
          onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
        <div className="new-files">
          {files.slice(0, 5).map((f) => <FileThumb key={f.name + f.size} file={f} />)}
          {files.length > 5 && <span className="faint">+{files.length - 5}</span>}
          {sending ? <div className="grow"><div className="faint">Adding {sending.of > 1 ? `${sending.n} of ${sending.of}` : 'it'}… {sending.pct}%</div><div className="ve-bar"><i style={{ width: `${sending.pct}%` }} /></div></div>
            : <button className="btn ghost sm" onClick={() => pick.current.click()}><Icon name="ImagePlus" size={16} />{files.length ? 'Add more' : 'Add photos or a video'}</button>}
          {files.length > 0 && !sending && <button className="ibtn sm" onClick={() => setFiles([])} title="Take the files off" aria-label="Take the files off"><Icon name="X" size={16} /></button>}
          <input ref={pick} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => { add(mediaOnly(e.target.files)); e.target.value = ''; }} />
        </div>
        <div className="row new-foot" style={{ marginTop: 16 }}>
          <div className="seg">
            {['idea', 'script', 'produce', 'review'].map((s) => (
              <button key={s} className={stage === s ? 'on' : ''} onClick={() => setStage(s)}>{STAGES[s].label}</button>
            ))}
          </div>
          <button className="btn primary" style={{ marginLeft: 'auto' }} onClick={create} disabled={!!sending}>Create</button>
        </div>
      </div>
    </>
  );
}
