import { useEffect, useRef, useState } from 'react';
import { Icon, Empty, Loading, useToast, useDialog, why, foldAway, Tick, beat } from '../components/ui.jsx';
import { api, useLive, useNarrow, since } from '../lib/api.js';
import { PLATFORM } from '../lib/platforms.js';
import { appName, clientsLabel } from '../lib/config.js';
import { PlanPrefs } from './Library.jsx';
import { AccountSpaces, CookAccount, GeneralPrefs } from './Connect.jsx';
import Alerts from '../components/Alerts.jsx';
import { ClientAv } from './Clients.jsx';
import { OnboardingTab } from './Workspace.jsx';
import Updates from './Updates.jsx';
import Sharing from './Sharing.jsx';
import { PERSONAL } from '../components/SpaceSwitch.jsx';
import { FILES } from '../lib/keys.js';

// Settings, laid out like Claude's: the sections on the left, the open one on the right, flat sections with a
// hairline between them. Opened from the gear at the bottom left of the sidebar (or ⌘,). #/settings/<section>.
// Everything here already had a home (Library, Connect, a client's Onboarding tab); it is gathered, not new,
// except adding a client (POST /api/clients: a clients/<slug>/ folder from clients/_template/).
export const SECTIONS = [
  { id: 'general', label: 'General', icon: 'Settings', sub: 'Theme, phone alerts and posting time' },
  { id: 'accounts', label: 'Accounts', icon: 'Link', sub: 'Each space’s logins. Green works, red needs a step' },
  { id: 'clients', get label() { return clientsLabel(); }, icon: 'Building2', sub: 'Your brands and clients' },
  { id: 'planner', label: 'Planner', icon: 'CalendarDays', sub: 'Posting times, your own dates and evergreen posts' },
  { id: 'captions', label: 'Captions', icon: 'Hash', sub: 'Saved hashtags, signatures and link tracking' },
  { id: 'sharing', label: 'Account and sharing', icon: 'Users', sub: 'Your login, and spaces you work on with others' },
  { id: 'data', label: 'Data', icon: 'DatabaseBackup', sub: 'Recently deleted posts, backups and disk space' },
  { id: 'update', label: 'Software Update', icon: 'Download', sub: 'New versions, and what changed' },
];

const Dot = ({ id, isNew }) => (id === 'update' && isNew ? <span className="set-new" title="A new version is ready" aria-label="A new version is ready">1</span> : null);

export default function Settings({ section, dash, query, clients, openItem, editItem, theme, setTheme }) {
  const isNew = !!useLive('/api/update').data?.latest;
  const cur = SECTIONS.find((s) => s.id === section) || SECTIONS[0];
  // On a phone it's a list like the iPhone's own Settings: a tap opens a section, Settings at the top goes back.
  const phone = useNarrow('(max-width: 720px)');
  if (phone && !SECTIONS.some((s) => s.id === section)) return (
    <div className="page set-page">
      <h1 className="set-title">Settings</h1>
      <nav className="set-menu" aria-label="Settings sections">
        {SECTIONS.map((s) => <a key={s.id} href={`#/settings/${s.id}`}><Icon name={s.icon} size={18} /><span className="set-l"><b>{s.label}</b><span>{s.sub}</span></span><Dot id={s.id} isNew={isNew} /><Icon name="ChevronRight" size={16} className="set-chev" /></a>)}
      </nav>
    </div>
  );
  return (
    <div className="page set-page">
      {phone ? <a className="set-back" href="#/settings"><Icon name="ChevronLeft" size={18} />Settings</a> : <h1 className="set-title">Settings</h1>}
      <div className="set">
        {!phone && <nav className="set-nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#/settings/${s.id}`} className={s.id === cur.id ? 'on' : ''} aria-current={s.id === cur.id ? 'page' : undefined}>{s.label}<Dot id={s.id} isNew={isNew} /></a>
          ))}
        </nav>}
        <div className="set-body" key={cur.id}>
          <header className="set-h"><h2>{cur.label}</h2><p>{cur.sub}</p></header>
          {cur.id === 'general' && <><Appearance theme={theme} setTheme={setTheme} /><Alerts /><GeneralPrefs /></>}
          {cur.id === 'accounts' && <>
            <CookAccount clients={clients} />
            <AccountSpaces dash={dash} query={query} clients={clients} />
            <PlanPrefs clients={clients} only={['accounts']} />
          </>}
          {cur.id === 'clients' && <ClientsSettings clients={clients} query={query} />}
          {cur.id === 'planner' && <PlanPrefs clients={clients} openItem={openItem} editItem={editItem} only={['slots', 'dates', 'times', 'evergreen']} />}
          {cur.id === 'captions' && <PlanPrefs clients={clients} only={['sets', 'sig', 'links']} />}
          {cur.id === 'sharing' && <Sharing clients={clients} />}
          {cur.id === 'update' && <Updates />}
          {cur.id === 'data' && <><RecentlyDeleted clients={clients} /><Backups /></>}
        </div>
      </div>
    </div>
  );
}

function Appearance({ theme, setTheme }) {
  return (
    <section className="card pad">
      <div className="set-row">
        <div className="set-l"><b>Theme</b><span>Auto follows this device’s own setting.</span></div>
        <div className="seg" role="radiogroup" aria-label="Theme">
          {[['auto', 'Auto', 'Monitor'], ['light', 'Light', 'Sun'], ['dark', 'Dark', 'Moon']].map(([k, l, ic]) => (
            <button key={k} role="radio" aria-checked={theme === k} className={theme === k ? 'on' : ''} onClick={() => setTheme(k)}><Icon name={ic} size={14} />{l}</button>
          ))}
        </div>
      </div>
    </section>
  );
}

const mb = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(0.1, n / 1e6).toFixed(1)} MB`);

const daysLeft = (iso) => { const d = Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 864e5)); return d === 1 ? '1 day left' : `${d} days left`; };

// Recently deleted (db.js trash): deleted posts wait here for 30 days. Restore puts one back as it was.
function RecentlyDeleted({ clients }) {
  const toast = useToast();
  const dialog = useDialog();
  const { data, error, reload } = useLive('/api/trash');
  const [busy, setBusy] = useState(null);
  const [all, setAll] = useState(false);
  if (!data) return <section className="card pad"><Loading error={error} retry={reload} /></section>;
  const items = data.items || [];
  const space = (slug) => (clients || []).find((c) => c.slug === slug)?.name || slug;
  const run = async (id, fn) => { setBusy(id); try { await fn(); const row = document.querySelector(`[data-trash="${id}"]`); if (row) { foldAway(row); await beat(220); } await reload(); } catch (e) { toast(e.message, 'err'); } finally { setBusy(null); } };
  const restore = (t) => run(t.id, async () => { await api(`/api/trash/${t.id}/restore`, { method: 'POST' }); toast(`Restored “${t.title}”`); });
  const purge = async (t) => {
    if (await dialog.confirm({ title: `Delete “${t.title}” for good?`, body: 'It can’t be restored after this. Footage in Drive is never touched.', ok: 'Delete', danger: true })) run(t.id, () => api(`/api/trash/${t.id}`, { method: 'DELETE' }));
  };
  const empty = async () => {
    if (await dialog.confirm({ title: `Delete all ${items.length} for good?`, body: 'They can’t be restored after this. Footage in Drive is never touched.', ok: 'Delete all', danger: true })) run('all', () => api('/api/trash', { method: 'DELETE' }));
  };
  return (
    <section className="card pad">
      <div className="set-row">
        <div className="set-l"><b>Recently deleted</b><span>Deleted posts wait here for {data.days} days, then go for good. Restore puts a post back where it was.</span></div>
        {items.length > 0 && <button className="btn ghost sm" disabled={!!busy} onClick={empty}>Empty the trash</button>}
      </div>
      {items.length === 0 ? <p className="trash-none">Nothing deleted lately.</p> : (
        <div className="trash-list">
          {(all ? items : items.slice(0, 5)).map((t) => (
            <div className="trash-row" key={t.id} data-trash={t.id}>
              <div className="set-l"><b className="ellip">{t.title}</b><span title={`Deleted ${since(t.deleted_at)}`}>{space(t.client)} · {daysLeft(t.purgeAt)}</span></div>
              <div className="set-acts">
                <button className="btn sm" disabled={!!busy} onClick={() => restore(t)}>{busy === t.id ? <Icon name="Loader" size={14} className="spin" /> : <Icon name="ArchiveRestore" size={14} />}Restore</button>
                <button className="btn ghost sm icon" disabled={!!busy} title="Delete for good" aria-label={`Delete “${t.title}” for good`} onClick={() => purge(t)}><Icon name="Trash2" size={14} /></button>
              </div>
            </div>
          ))}
          {items.length > 5 && <button className="btn ghost sm trash-all" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show the newest 5' : `Show all ${items.length}`}</button>}
        </div>
      )}
    </section>
  );
}

// Backups (server/backup.js): a daily copy of the database and config files in data/backups, the newest 14 kept.
function Backups() {
  const toast = useToast();
  const { data: s, error, reload } = useLive('/api/backups');
  const [busy, setBusy] = useState(false);
  if (!s) return <section className="card pad"><Loading error={error} retry={reload} /></section>;
  const backUp = async () => {
    setBusy(true);
    try { await api('/api/backups', { method: 'POST' }); await reload(); toast('Backed up'); }
    catch (e) { toast(e.message, 'err'); }
    finally { setBusy(false); }
  };
  const reveal = () => api('/api/backups/reveal', { method: 'POST' }).catch((e) => toast(e.message, 'err'));
  return (
    <>
      <section className="card pad">
        <div className="set-row">
          <div className="set-l">
            <b>Backups</b>
            <span>{s.last ? `Last backup ${since(s.last.at)}. ${s.count} kept, ${mb(s.bytes)} in all.` : 'No backup yet. The first one runs a minute after HQ starts.'} Posts, scripts, settings and the inbox are copied once a day; the newest {s.keep} stay on this computer. Secrets are never copied.</span>
          </div>
          <div className="set-acts">
            <button className="btn ghost sm" onClick={reveal} title={`Opens ${FILES} on the computer HQ runs on`}><Icon name="FolderOpen" size={14} />Show in {FILES}</button>
            <button className="btn sm" disabled={busy} onClick={backUp}>{busy ? <Icon name="Loader" size={14} className="spin" /> : <Icon name="DatabaseBackup" size={14} />}Back up now</button>
          </div>
        </div>
      </section>
      <section className="card pad">
        <div className="set-row">
          <div className="set-l">
            <b>Disk space</b>
            <span>{s.freeGB} GB free on this computer.{s.lowDisk ? ' That’s low: videos need room to render and upload, and everything slows down when the disk is nearly full. Empty the trash or move old footage off this computer.' : ' Plenty of room.'}</span>
          </div>
          <span className={`chip sm ${s.lowDisk ? 'warn' : ''}`}><Icon name={s.lowDisk ? 'TriangleAlert' : 'HardDrive'} size={12} />{s.lowDisk ? 'Low' : 'OK'}</span>
        </div>
      </section>
    </>
  );
}

const STATUS = [['prospect', 'Prospect'], ['onboarding', 'Onboarding'], ['active', 'Active'], ['paused', 'Paused']];
const ORDER = ['instagram', 'facebook', 'tiktok', 'youtube', 'linkedin', 'linkedin_page', 'google', 'x', 'threads', 'pinterest'];
const BLANK = { name: '', instagram: '', business: '', city: '', sells: '', website: '', platforms: ['instagram', 'facebook'], postsPerWeek: '', status: 'onboarding' };

// Onboarding: add a client (their folder and profile.md), set where they are, tick off the onboarding steps.
function ClientsSettings({ clients, query }) {
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState(BLANK);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(() => query?.get('c') || null);
  const opened = useRef(!!open);
  const list = [...(clients || [])].sort((a, b) => (a.house ? 1 : 0) - (b.house ? 1 : 0) || a.name.localeCompare(b.name));
  // The first time the list arrives, open the client who is mid-onboarding (once: closing it keeps it closed).
  useEffect(() => {
    if (opened.current || !clients) return;
    opened.current = true;
    setOpen(list.find((c) => c.status === 'onboarding')?.slug || null);
  }, [clients]);
  const put = (patch) => setF((x) => ({ ...x, ...patch }));
  const togglePlatform = (p) => put({ platforms: f.platforms.includes(p) ? f.platforms.filter((x) => x !== p) : [...f.platforms, p] });

  const create = async (e) => {
    e?.preventDefault();
    if (!f.name.trim()) return toast('Give it a name', 'err');
    setBusy(true);
    try {
      const c = await api('/api/clients', { method: 'POST', body: f });
      toast(`${c.name} added`);
      setF(BLANK); setAdding(false); setOpen(c.slug);
    } catch (err) { toast(err.message, 'err'); }
    setBusy(false);
  };
  const setStatus = (c, status) => api(`/api/clients/${c.slug}`, { method: 'PATCH', body: { status } })
    .then(() => toast(`${c.name}: ${STATUS.find(([k]) => k === status)[1].toLowerCase()}`)).catch((e) => toast(e.message, 'err'));

  return (
    <>
      <section className="card pad">
        <div className="set-row">
          <div className="set-l"><b>New space</b><span>Makes their folder and profile in {appName()}, with an onboarding checklist. Nothing is sent to them.</span></div>
          {!adding && <button className="btn primary sm" onClick={() => setAdding(true)}><Icon name="UserPlus" size={15} />Add a space</button>}
        </div>
        {adding && (
          <form className="set-form" onSubmit={create}>
            <label className="set-f wide"><span>Name</span><input className="input" autoFocus required placeholder="Demo Bakery" value={f.name} onChange={(e) => put({ name: e.target.value })} /></label>
            <label className="set-f"><span>Instagram</span><input className="input" placeholder="@handle" value={f.instagram} onChange={(e) => put({ instagram: e.target.value })} autoCapitalize="none" autoCorrect="off" spellCheck={false} /></label>
            <label className="set-f"><span>Website</span><input className="input" placeholder="example.com" value={f.website} onChange={(e) => put({ website: e.target.value })} autoCapitalize="none" spellCheck={false} /></label>
            <label className="set-f"><span>Business name on posts</span><input className="input" placeholder="Same as the name" value={f.business} onChange={(e) => put({ business: e.target.value })} /></label>
            <label className="set-f"><span>City or area</span><input className="input" placeholder="Denver" value={f.city} onChange={(e) => put({ city: e.target.value })} /></label>
            <label className="set-f wide"><span>What they sell, to whom</span><input className="input" placeholder="Wedding cakes for couples" value={f.sells} onChange={(e) => put({ sells: e.target.value })} /></label>
            <div className="set-f wide"><span>Platforms</span>
              <div className="set-chips">
                {ORDER.map((p) => (
                  <button type="button" key={p} className={`set-chip ${f.platforms.includes(p) ? 'on' : ''}`} aria-pressed={f.platforms.includes(p)} onClick={() => togglePlatform(p)}>
                    {f.platforms.includes(p) ? <Tick size={14} /> : <Icon name={PLATFORM[p].icon} size={14} />}{PLATFORM[p].label}
                  </button>
                ))}
              </div>
            </div>
            <label className="set-f"><span>Posts a week</span><input className="input" type="number" min="0" max="28" inputMode="numeric" placeholder="5" value={f.postsPerWeek} onChange={(e) => put({ postsPerWeek: e.target.value })} /></label>
            <div className="set-f"><span>Where they are</span>
              <div className="seg">{STATUS.slice(0, 3).map(([k, l]) => <button type="button" key={k} className={f.status === k ? 'on' : ''} onClick={() => put({ status: k })}>{l}</button>)}</div>
            </div>
            <div className="set-acts wide">
              <button type="button" className="btn ghost sm" onClick={() => { setAdding(false); setF(BLANK); }}>Cancel</button>
              <button type="submit" className="btn primary sm" disabled={busy} {...why(!f.name.trim() && 'Give it a name first')}>{busy ? <Icon name="Loader" size={15} className="spin" /> : <Icon name="Check" size={15} />}Add space</button>
            </div>
            <p className="lib-help wide">Fill in the rest of their profile (voice, rules, calls to action) in clients/&lt;name&gt;/profile.md, or ask Claude to.</p>
          </form>
        )}
      </section>

      <section className="card pad">
        <div className="card-h"><span className="eyebrow">Your {clientsLabel().toLowerCase()}</span><span className="mono faint">{list.length}</span></div>
        {!clients ? <Empty icon="Loader" title="Loading" /> : !list.length ? <div className="faint">None yet</div> : (
          <div className="set-list">
            {list.map((c) => {
              const steps = c.onboarding || [];
              const done = steps.filter((s) => s.done).length;
              const isOpen = open === c.slug;
              // The owner's own brands have nothing to onboard: one tap opens the space.
              if ((c.house || c.slug === PERSONAL) && !done) return (
                <a key={c.slug} className="set-cl-btn set-own" href={`#/client/${c.slug}`}>
                  <ClientAv c={c} size={32} />
                  <span className="set-nm"><b className="ellip">{c.name}</b><i className="ellip">{[c.house ? 'Business' : 'Personal', c.instagram && `@${c.instagram}`].filter(Boolean).join(' · ')}</i></span>
                  <Icon name="ChevronRight" size={16} className="set-chev" />
                </a>
              );
              return (
                <div key={c.slug} className={`set-cl ${isOpen ? 'open' : ''}`}>
                  <div className="set-cl-h">
                    <button className="set-cl-btn" onClick={() => setOpen(isOpen ? null : c.slug)} aria-expanded={isOpen}>
                      <ClientAv c={c} size={32} />
                      <span className="set-nm"><b className="ellip">{c.name}</b><i className="ellip">{c.house ? 'Your own account' : c.instagram ? `@${c.instagram}` : 'No Instagram yet'}</i></span>
                      {steps.length > 0 && <span className="mono faint set-prog">{done} of {steps.length}</span>}
                      <Icon name="ChevronDown" size={16} className="set-chev" />
                    </button>
                    {!c.house && (
                      <select className="input set-status" value={c.status} aria-label={`${c.name} status`} onChange={(e) => setStatus(c, e.target.value)}>
                        {STATUS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                      </select>
                    )}
                    {c.house && <span className="set-status set-status-house faint">Your account</span>}
                  </div>
                  {isOpen && (
                    <div className="set-cl-b">
                      <OnboardingTab client={c} steps={steps} />
                      <a className="btn ghost sm" href={`#/client/${c.slug}`}><Icon name="ArrowUpRight" size={14} />Open {c.name}</a>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
