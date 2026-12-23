import { useEffect, useState } from 'react';
import { Icon, Empty, Loading, useToast, useDialog, CopyBtn, why } from '../components/ui.jsx';
import { api, useLive, since, fmt } from '../lib/api.js';
import { appName, houseName, houseShort, cfg, clientsLabel } from '../lib/config.js';
import { PLATFORM } from '../lib/platforms.js';
import { ClientAv } from './Clients.jsx';
import { spaceLabel } from '../components/SpaceSwitch.jsx';

// Settings → Accounts: one dropdown per space (AccountSpaces), each holding a panel per platform with a status light.
// The house's Instagram panel is InstagramAccount (the connection, the four connect steps, sync health).
// Settings → General: goals, quick replies and where things live. There is no Connect screen any more.
const IG_KEYS = ['token', 'profile', 'media', 'insights', 'comments', 'dms'];
export function InstagramAccount({ dash, query }) {
  const dialog = useDialog();
  const { data: s, error: sErr, reload } = useLive('/api/settings');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const toast = useToast();
  useEffect(() => { if (query?.get('connected')) toast('Instagram connected'); if (query?.get('error')) toast('Instagram sign-in was cancelled', 'err'); }, []);
  if (!s) return <Loading error={sErr} retry={reload} />;

  const p = dash?.profile;
  const app = s.appId ? `https://developers.facebook.com/apps/${s.appId}` : 'https://developers.facebook.com/apps';
  const steps = [
    { t: 'Meta developer account', d: s.hasApp || s.connected ? 'Done. Signed in with your Facebook.' : 'developers.facebook.com → Get Started → sign in with your Facebook and verify your account.', done: s.hasApp || s.connected, link: 'https://developers.facebook.com/apps/' },
    { t: `Your Meta app (“${appName()}”)`, d: s.hasApp || s.connected ? `Created${s.appId ? ` · App ID ${s.appId}` : ''}` : `My Apps → Create App → name it “${appName()}” → use case “Manage messaging & content on Instagram”.`, done: s.hasApp || s.connected, link: `${app}/dashboard/` },
    { t: `Accept the tester invite on ${cfg().house?.handle ? `@${cfg().house.handle}` : 'your Instagram'}`, d: 'Instagram app → Settings → Website permissions → Apps and websites → Tester invites → Accept.', done: s.connected },
    { t: 'Generate the token, paste it here', d: 'Use cases → Instagram → API setup with Unified login → 2. Generate access tokens → Add account. The token stays on this computer.', done: s.connected, link: `${app}/use_cases/customize/?use_case_enum=INSTAGRAM_BUSINESS&selected_tab=Unified-Login-API-Setup` },
  ];

  const saveToken = async () => {
    setBusy(true);
    try { const r = await api('/api/connect/token', { method: 'POST', body: { token } }); setToken(''); setReplacing(false); toast(`Connected @${r.username}`); reload(); }
    catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  steps[3].body = (
    <div className="row" style={{ marginTop: 12 }}>
      <input className="input" type="password" placeholder="Paste access token" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" onKeyDown={(e) => e.key === 'Enter' && token && saveToken()} />
      <button className="btn primary" disabled={busy} {...why(!token && 'Paste the token first')} onClick={saveToken}>{busy ? <Icon name="Loader" size={16} className="spin" /> : 'Connect'}</button>
    </div>
  );
  const days = s.tokenExpires && s.tokenExpires !== 'never' ? Math.round((Date.parse(s.tokenExpires) - Date.now()) / 864e5) : null;

  return (
        <div className="set-stack">
          <div className="card hero-ig">
            <span className="av ig" style={{ width: 72, height: 72 }}>{p?.profile_picture_url ? <img src={p.profile_picture_url} alt="" /> : <Icon name="Instagram" size={30} />}</span>
            <div className="grow">
              <div className="row" style={{ gap: 8 }}><b style={{ fontSize: 20, fontWeight: 500, letterSpacing: '-.01em' }}>@{s.username || s.settings.handle}</b>
                <span className="chip"><span className="dot" style={{ '--c': s.connected ? 'var(--good)' : 'var(--text-3)' }} />{s.connected ? 'Connected' : 'Not connected'}</span></div>
              {s.connected
                ? <div className="muted" style={{ marginTop: 6 }}>{fmt(p?.followers_count)} followers · {fmt(p?.media_count)} {p?.media_count === 1 ? 'post' : 'posts'} · {days === null ? 'token never expires' : `token good for ${days} days`}{s.syncedAt ? ` · synced ${since(s.syncedAt)}` : ''}</div>
                : <div className="muted" style={{ marginTop: 6 }}>Posting, trial reels, DMs, comments, insights</div>}
            </div>
            {s.connected && <div className="col" style={{ gap: 8 }}>
              <button className="btn" onClick={() => setReplacing(!replacing)}><Icon name="KeyRound" size={15} />New token</button>
              <button className="btn ghost sm" onClick={async () => { if (await dialog.confirm({ title: 'Disconnect Instagram?', body: 'The HQ stops syncing posts, messages and numbers until you connect again.', ok: 'Disconnect', danger: true })) { try { await api('/api/connect/disconnect', { method: 'POST' }); reload(); } catch (e) { toast(e.message, 'err'); } } }}>Disconnect</button>
            </div>}
          </div>
          {replacing && (
            <div className="card pad row">
              <Icon name="KeyRound" size={18} color="var(--text-2)" />
              <input className="input" type="password" autoFocus placeholder="Paste the new access token" value={token} onChange={(e) => setToken(e.target.value)} />
              <button className="btn primary" disabled={busy} {...why(!token && 'Paste the token first')} onClick={saveToken}>{busy ? <Icon name="Loader" size={16} className="spin" /> : 'Replace'}</button>
            </div>
          )}

          {!s.connected && <div className="card pad"><Steps title="Connect Instagram" steps={steps} /></div>}

          <div className="card pad">
            <div className="card-h"><span className="eyebrow">Sync health</span></div>
            <div className="kv">
              {/* Instagram's own steps; Facebook, YouTube, LinkedIn and the spaces show theirs in their own panels. */}
              {IG_KEYS.map((k) => {
                const st = s.syncStatus[k];
                return [
                  <span key={k + 'l'} style={{ textTransform: 'capitalize' }}>{k === 'dms' ? 'DMs' : k}</span>,
                  <span key={k + 'v'} className="row" style={{ gap: 8 }}><span className="dot" style={{ '--c': !st ? 'var(--text-3)' : st.ok ? 'var(--good)' : 'var(--bad)' }} />{!st ? 'Waiting' : st.ok ? `OK · ${since(st.at)}` : <span className="ellip" title={st.msg}>{st.msg}</span>}</span>,
                ];
              })}
              <span key="ml">Meta budget</span>
              <span key="mv" className="row" style={{ gap: 8 }} title="Your Meta app's hourly allowance, shared by every Instagram and Facebook account HQ reads. Past 100% Meta refuses calls until the hour rolls over.">
                <span className="dot" style={{ '--c': s.metaUsage >= 100 ? 'var(--bad)' : s.metaUsage >= 75 ? 'var(--warn)' : 'var(--good)' }} />
                {s.metaUsage ? `${Math.round(s.metaUsage)}% used this hour${s.metaUsage >= 75 ? ' · client spaces wait' : ''}` : 'Under 1% this hour'}
              </span>
            </div>
          </div>
        </div>
  );
}

// Settings → Accounts: YouTube (server/youtube.js). The owner's own Google Cloud OAuth client, then a Google sign-in.
// Google refuses sign-in inside app windows, so "Sign in with Google" opens in the browser (target _blank → HQ.swift).
export function YouTubeAccount({ query }) {
  const dialog = useDialog();
  const toast = useToast();
  const { data: s, error: sErr, reload } = useLive('/api/settings');
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const y = query?.get('yt');
    if (y === 'connected') toast('YouTube connected');
    else if (y === 'denied') toast('YouTube sign-in was cancelled', 'err');
    else if (y === 'noclient') toast('Paste the Google Client ID and secret first', 'err');
    else if (y === 'error') toast(query.get('msg') || 'YouTube sign-in failed', 'err');
  }, []);
  if (!s) return sErr ? <Loading error={sErr} retry={reload} /> : null;
  const y = s.youtube || {};
  const ch = y.channel;
  const save = async () => {
    setBusy(true);
    try {
      const r = await api('/api/connect/youtube', { method: 'POST', body: { clientId: id, clientSecret: secret } });
      if (r?.error) toast(r.error, 'err'); else { setId(''); setSecret(''); setEditing(false); toast('Saved. Now sign in with Google.'); reload(); }
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  const signIn = <a className="btn primary sm" href="/auth/youtube/start" target="_blank" rel="noreferrer"><Icon name="Youtube" size={15} />Sign in with Google</a>;
  const steps = [
    { t: 'Google Cloud project with the YouTube Data API', d: 'console.cloud.google.com → new project (call it HQ) → APIs & Services → Library → YouTube Data API v3 → Enable.', done: y.configured, link: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com' },
    { t: 'OAuth client: Client ID and secret, pasted here', d: 'Google Auth Platform → Clients → Create client → Web application → add the redirect URI below. The secret stays on this computer.', done: y.configured, link: 'https://console.cloud.google.com/auth/clients' },
    { t: 'Sign in with Google and pick the channel', d: 'On this computer. It opens in your browser; choose the Google account that owns the channel.', done: y.connected },
  ];
  const clientForm = (
    <div className="col" style={{ gap: 8, marginTop: 10 }}>
      <div className="row" style={{ gap: 8 }}>
        <input className="input mono" readOnly value={y.redirectUri || ''} aria-label="Redirect URI" onFocus={(e) => e.target.select()} />
        <CopyBtn size={13} get={y.redirectUri}>Copy</CopyBtn>
      </div>
      <input className="input" placeholder="Client ID (ends in .apps.googleusercontent.com)" value={id} onChange={(e) => setId(e.target.value)} autoComplete="off" spellCheck={false} />
      <div className="row" style={{ gap: 8 }}>
        <input className="input" type="password" placeholder="Client secret (GOCSPX-…)" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
        <button className="btn primary" disabled={busy} {...why((!id || !secret) && `Paste the client ${!id && !secret ? 'ID and secret' : !id ? 'ID' : 'secret'} first`)} onClick={save}>{busy ? <Icon name="Loader" size={16} className="spin" /> : 'Save'}</button>
      </div>
    </div>
  );
  steps[1].body = !y.configured || editing ? clientForm : <button className="btn ghost sm" style={{ marginTop: 10 }} onClick={() => setEditing(true)}>Replace the client</button>;
  if (y.configured) steps[2].body = <div style={{ marginTop: 10 }}>{signIn}</div>;

  return (
    <div className="set-stack">
      <div className="card hero-ig">
        <span className="av" style={{ width: 72, height: 72, background: '#FF0000', color: '#fff' }}>{ch?.thumb ? <img src={ch.thumb} alt="" /> : <Icon name="Youtube" size={30} />}</span>
        <div className="grow">
          <div className="row" style={{ gap: 8 }}><b style={{ fontSize: 20, fontWeight: 500, letterSpacing: '-.01em' }}>{ch?.title || 'YouTube'}</b>
            <span className="chip"><span className="dot" style={{ '--c': y.connected ? 'var(--good)' : 'var(--text-3)' }} />{y.connected ? 'Connected' : 'Not connected'}</span></div>
          {y.connected && ch
            ? <div className="muted" style={{ marginTop: 6 }}>{ch.subscribers == null ? 'Subscribers hidden' : `${fmt(ch.subscribers)} subscribers`} · {fmt(ch.videos)} videos{ch.handle ? ` · ${ch.handle}` : ''}{s.syncStatus.youtube?.at ? ` · synced ${since(s.syncStatus.youtube.at)}` : ''}</div>
            : <div className="muted" style={{ marginTop: 6 }}>Comments in the Inbox, replies, subscribers and video numbers in Reports</div>}
        </div>
        {y.connected && <div className="col" style={{ gap: 8 }}>
          {signIn}
          <button className="btn ghost sm" onClick={() => setEditing(!editing)}>New app keys</button>
          <button className="btn ghost sm" onClick={async () => { if (await dialog.confirm({ title: 'Disconnect YouTube?', body: 'HQ stops reading comments and asks Google to end its sign-in. You can sign in again any time.', ok: 'Disconnect', danger: true })) { try { await api('/api/connect/youtube/disconnect', { method: 'POST' }); reload(); } catch (e) { toast(e.message, 'err'); } } }}>Disconnect</button>
        </div>}
      </div>
      {y.connected && editing && <div className="card pad">{clientForm}</div>}
      {!y.connected && <div className="card pad"><Steps title="Connect YouTube" steps={steps} /></div>}
    </div>
  );
}

// Settings → Accounts: the LinkedIn Page (server/linkedin.js). LinkedIn must approve the owner's developer app for its
// Community Management API first; then the Client ID and secret, then a LinkedIn sign-in in the browser.
// Personal-profile comments aren't readable by any outside app, so only the Page is offered.
export function LinkedInAccount({ query }) {
  const dialog = useDialog();
  const toast = useToast();
  const { data: s, error: sErr, reload } = useLive('/api/settings');
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const l = query?.get('li');
    if (l === 'connected') toast('LinkedIn connected');
    else if (l === 'denied') toast('LinkedIn sign-in was cancelled', 'err');
    else if (l === 'noclient') toast('Paste the LinkedIn Client ID and secret first', 'err');
    else if (l === 'error') toast(query.get('msg') || 'LinkedIn sign-in failed', 'err');
  }, []);
  if (!s) return sErr ? <Loading error={sErr} retry={reload} /> : null;
  const l = s.linkedin || {};
  const pg = l.page;
  const days = l.tokenExpires ? Math.round((Date.parse(l.tokenExpires) - Date.now()) / 864e5) : null;
  const save = async () => {
    setBusy(true);
    try {
      const r = await api('/api/connect/linkedin', { method: 'POST', body: { clientId: id, clientSecret: secret } });
      if (r?.error) toast(r.error, 'err'); else { setId(''); setSecret(''); setEditing(false); toast('Saved. Now sign in with LinkedIn.'); reload(); }
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  const signIn = <a className="btn primary sm" href="/auth/linkedin/start" target="_blank" rel="noreferrer"><Icon name="Linkedin" size={15} />Sign in with LinkedIn</a>;
  const apps = 'https://www.linkedin.com/developers/apps';
  const steps = [
    { t: 'LinkedIn app, verified by your company Page', d: 'linkedin.com/developers → Create app (call it HQ) on your company Page → Settings → Verify (a Page admin approves).', done: l.approved, link: apps },
    { t: 'LinkedIn approves the Community Management API', d: 'App → Products → Community Management API → Request access, with your work email and your company’s legal name. LinkedIn emails its decision, usually within days.', done: l.approved, link: apps },
    { t: 'Client ID and secret, pasted here', d: 'App → Auth: add the redirect URL below under “Authorized redirect URLs”, then copy the Client ID and Primary Client Secret. The secret stays on this computer.', done: l.configured, link: apps },
    { t: 'Sign in with LinkedIn', d: 'On this computer, after the approval email. It opens in your browser; sign in as an admin of the Page.', done: l.connected },
  ];
  const clientForm = (
    <div className="col" style={{ gap: 8, marginTop: 10 }}>
      <div className="row" style={{ gap: 8 }}>
        <input className="input mono" readOnly value={l.redirectUri || ''} aria-label="Redirect URL" onFocus={(e) => e.target.select()} />
        <CopyBtn size={13} get={l.redirectUri}>Copy</CopyBtn>
      </div>
      <input className="input" placeholder="Client ID" value={id} onChange={(e) => setId(e.target.value)} autoComplete="off" spellCheck={false} />
      <div className="row" style={{ gap: 8 }}>
        <input className="input" type="password" placeholder="Primary Client Secret" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" />
        <button className="btn primary" disabled={busy} {...why((!id || !secret) && `Paste the client ${!id && !secret ? 'ID and secret' : !id ? 'ID' : 'secret'} first`)} onClick={save}>{busy ? <Icon name="Loader" size={16} className="spin" /> : 'Save'}</button>
      </div>
    </div>
  );
  steps[2].body = !l.configured || editing ? clientForm : <button className="btn ghost sm" style={{ marginTop: 10 }} onClick={() => setEditing(true)}>Replace the client</button>;
  if (l.configured) steps[3].body = <div style={{ marginTop: 10 }}>{signIn}</div>;

  return (
    <div className="set-stack">
      <div className="card hero-ig">
        <span className="av" style={{ width: 72, height: 72, background: '#0A66C2', color: '#fff' }}><Icon name="Linkedin" size={30} /></span>
        <div className="grow">
          <div className="row" style={{ gap: 8 }}><b style={{ fontSize: 20, fontWeight: 500, letterSpacing: '-.01em' }}>{pg?.name || 'LinkedIn Page'}</b>
            <span className="chip"><span className="dot" style={{ '--c': l.connected ? 'var(--good)' : 'var(--text-3)' }} />{l.connected ? 'Connected' : 'Not connected'}</span></div>
          {l.connected && pg
            ? <div className="muted" style={{ marginTop: 6 }}>{pg.followers == null ? '' : `${fmt(pg.followers)} followers · `}{days == null ? '' : l.refresh ? 'renews itself' : `sign in again within ${days} days`}{` · ${l.callsToday || 0} of LinkedIn’s daily calls used`}{s.syncStatus.linkedin?.at ? ` · synced ${since(s.syncStatus.linkedin.at)}` : ''}</div>
            : <div className="muted" style={{ marginTop: 6 }}>Page comments in the Inbox, replies as the Page, followers and impressions in Reports. Personal-profile comments: LinkedIn shares them with no outside app.</div>}
        </div>
        {l.connected && <div className="col" style={{ gap: 8 }}>
          {signIn}
          <button className="btn ghost sm" onClick={() => setEditing(!editing)}>New app keys</button>
          <button className="btn ghost sm" onClick={async () => { if (await dialog.confirm({ title: 'Disconnect LinkedIn?', body: 'HQ forgets its LinkedIn sign-in and stops reading the Page. You can sign in again any time.', ok: 'Disconnect', danger: true })) { try { await api('/api/connect/linkedin/disconnect', { method: 'POST' }); reload(); } catch (e) { toast(e.message, 'err'); } } }}>Disconnect</button>
        </div>}
      </div>
      {l.connected && editing && <div className="card pad">{clientForm}</div>}
      {!l.connected && <div className="card pad"><Steps title="Connect the LinkedIn Page" steps={steps} /></div>}
    </div>
  );
}

// ---------- Settings → Accounts, by space ----------
// One dropdown per space (the house first, then each client space), and inside it one panel per platform in that
// space's package (profile.md "Platforms in package", plus any platform already connected). Each panel has a light in
// its top right: green while the connection works and its last sync was OK, red when it isn't set up or its last sync
// failed (the label says which). A panel opens itself while red and closes once green; a click overrides that until the
// light changes. Choices are kept in localStorage (hq.accounts.open).
const ORDER = ['instagram', 'facebook', 'tiktok', 'youtube', 'linkedin_page', 'linkedin', 'google', 'x', 'threads', 'pinterest'];
const OPEN_KEY = 'hq.accounts.open';
const BIZ = 'https://business.facebook.com/latest/settings';

function lightOf(c, p, s, ytHome) {
  const st = s.syncStatus || {};
  const good = (label) => ({ state: 'good', label });
  const bad = (label) => ({ state: 'bad', label });
  const synced = (x) => (x?.at ? `synced ${since(x.at)}` : 'connected');
  if (p === 'instagram') {
    if (c.house) {
      if (!s.connected) return bad('Not connected');
      const f = IG_KEYS.map((k) => st[k]).find((x) => x && !x.ok);
      if (f) return bad(f.msg);
      const at = IG_KEYS.map((k) => st[k]?.at).filter(Boolean).sort().at(-1);
      return good(`@${s.username || c.instagram} · ${synced({ at })}`);
    }
    if (!c.connected) return bad('Not connected');
    if (st.spaces && !st.spaces.ok) return bad(st.spaces.msg);
    return good(`@${c.instagram} · ${synced(st.spaces)}`);
  }
  if (p === 'facebook' && c.house) {
    if (!s.facebook?.live) return bad('Not connected');
    if (st.facebook && !st.facebook.ok) return bad(st.facebook.msg);
    return good(`${s.facebook.page} · ${synced(st.facebook)}`);
  }
  if (p === 'youtube' && c.slug === ytHome) {
    if (!s.youtube?.connected) return bad(s.youtube?.configured ? 'Sign in with Google' : 'Not connected');
    if (st.youtube && !st.youtube.ok) return bad(st.youtube.msg);
    return good(`${s.youtube.channel?.title || 'YouTube'} · ${synced(st.youtube)}`);
  }
  if (p === 'linkedin_page') {
    const l = s.linkedin || {};
    if (!l.connected) return bad(l.configured ? 'Sign in with LinkedIn' : l.approved ? 'Approved: paste the Client ID and secret' : 'Waiting on LinkedIn’s API approval');
    if (st.linkedin && !st.linkedin.ok) return bad(st.linkedin.msg);
    return good(`${l.page?.name || 'LinkedIn Page'} · ${synced(st.linkedin)}`);
  }
  if (p === 'linkedin') return { state: 'none', label: 'No login: LinkedIn shares personal-profile comments with no outside app' };
  if (p === 'google' && c.house) {
    const g = s.google || {};
    if (!g.connected) return bad('Approved: turn on 3 APIs, then sign in');
    if (st.google && !st.google.ok) return bad(st.google.msg);
    if (!g.location) return bad('Signed in, looking for the Business Profile');
    return good(`${g.location.title} · ${synced(st.google)}`);
  }
  return bad('Not set up');
}

function Light({ state, label }) {
  return <span className={`acct-light ${state}`} role="img" aria-label={state === 'good' ? 'Working' : state === 'bad' ? 'Not working' : 'No login'} title={label} />;
}

// The setup guides. Only the step you're on is open; a tap opens another. body: what the step needs you to do right there.
function Steps({ title, steps, children }) {
  const nowIdx = steps.findIndex((x) => !x.done);
  const [pick, setPick] = useState(null);
  const open = pick ?? nowIdx;
  useEffect(() => { setPick(null); }, [nowIdx]);
  return <>
    {title && <div className="card-h"><span className="eyebrow">{title}</span><span className="faint" style={{ fontSize: 12 }}>{steps.filter((x) => x.done).length} of {steps.length}</span></div>}
    <div className="stepper">
      {steps.map((st, i) => (
        <div key={i} className={`step ${st.done ? 'done' : ''} ${i === nowIdx ? 'now' : ''} ${i === open ? 'open' : ''}`}>
          <div className="num">{st.done ? <Icon name="Check" size={16} /> : i + 1}</div>
          <div>
            <button className="step-t" aria-expanded={i === open} onClick={() => setPick(i === open ? -1 : i)}><h4>{st.t}</h4></button>
            {i === open && <div className="step-b">
              <p>{st.d}</p>
              {st.link && !st.done && <a className="btn sm" style={{ marginTop: 10 }} href={st.link} target="_blank" rel="noreferrer">Open<Icon name="ExternalLink" size={13} /></a>}
              {st.body}
              {i === steps.length - 1 && children}
            </div>}
          </div>
        </div>
      ))}
    </div>
  </>;
}

const Note = ({ children }) => <p className="faint" style={{ fontSize: 13, lineHeight: '19px', margin: 0 }}>{children}</p>;

// Settings → Accounts → Cook (server/cook.js): the owner's Cook API key, so HQ sends approved posts to Cook itself,
// and which Cook channel each space's Cook accounts post to. Without a key, approved posts wait for Claude.
export function CookAccount({ clients }) { // clients is null until it arrives
  const dialog = useDialog();
  const toast = useToast();
  const [s, setS] = useState(null);
  const [loadErr, setLoadErr] = useState(null); // a failed first load shows why and Try again, not an empty panel
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const load = async (fresh) => {
    try { setS(await api(`/api/cook/status${fresh ? '?fresh=1' : ''}`)); setLoadErr(null); } catch (e) { setLoadErr(e); toast(e.message, 'err'); }
  };
  useEffect(() => { load(); }, []);
  if (!s) return loadErr ? <Loading error={loadErr} retry={() => load()} /> : null;
  const save = async () => {
    setBusy(true);
    try {
      const r = await api('/api/cook/key', { method: 'POST', body: { key } });
      if (r?.error && !r.key) toast(r.error, 'err');
      else { setKey(''); setReplacing(false); setS(r); toast(r.ok ? 'Cook key works' : r.error, r.ok ? undefined : 'err'); }
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  const pick = async (slug, platform, accountId) => {
    try { const r = await api('/api/cook/channel', { method: 'PUT', body: { slug, platform, accountId } }); if (r?.error) toast(r.error, 'err'); else load(true); } catch (e) { toast(e.message, 'err'); }
  };
  const forget = async () => {
    if (!await dialog.confirm({ title: 'Remove the Cook key?', body: 'HQ stops sending posts to Cook. Approved posts wait for Claude to send them again. The key still works in Cook until you revoke it there.', ok: 'Remove', danger: true })) return;
    try { await api('/api/cook/key/forget', { method: 'POST' }); load(true); } catch (e) { toast(e.message, 'err'); }
  };
  const name = (slug) => (clients || []).find((c) => c.slug === slug)?.name || slug;
  const rows = (s.spaces || []).flatMap((sp) => sp.platforms.map((x) => ({ ...x, slug: sp.slug })));
  const mapped = rows.length > 0 && rows.every((x) => x.accountId);
  const ready = s.key && s.ok && s.social && mapped;
  const label = !s.key ? 'No Cook key: approved posts wait for Claude' : !s.ok ? s.error : !s.social ? s.socialError : !rows.length ? 'No account posts through Cook yet: set them to Cook under posting accounts below' : !mapped ? 'Pick a Cook channel for each account below' : 'HQ sends approved posts to Cook';
  const keyForm = (
    <div className="row" style={{ gap: 8, marginTop: 10 }}>
      <input className="input mono" type="password" placeholder="Cook API key (ck_live_…)" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} onKeyDown={(e) => e.key === 'Enter' && key && save()} />
      <button className="btn primary" disabled={busy} {...why(!key && 'Paste the Cook key first')} onClick={save}>{busy ? <Icon name="Loader" size={16} className="spin" /> : 'Save'}</button>
    </div>
  );
  const steps = [
    { t: 'Make a key in Cook', d: 'Cook → Settings → API keys. Name it HQ, pick the longest expiry, Access: Everything I can do, then Create key. Cook shows it once: copy it.', done: !!s.key, link: 'https://app.trycook.ai/settings?tab=apikeys' },
    { t: 'Paste it here', d: 'It stays on this computer (HQ’s .env) and only goes to Cook.', done: !!(s.key && s.ok), body: (!s.key || !s.ok) && !replacing ? keyForm : null },
    { t: 'Social posting on in Cook', d: s.socialError || 'Cook has to have social posting switched on for your workspace, with your channels connected in Cook.', done: !!s.social },
    { t: 'Pick the channel for each account', d: rows.length ? 'Which Cook channel each space’s Cook accounts post to. HQ picks it when the handle or the Cook client name matches.' : 'First set the accounts that should post through Cook to “Cook” under posting accounts below.', done: mapped },
  ];
  return (
    <div className="card pad" style={{ marginBottom: 16 }}>
      {/* wraps on a phone: the message keeps a readable width and the buttons move to the next line */}
      <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <Light state={ready ? 'good' : 'bad'} label={label} />
        <b style={{ fontSize: 16, fontWeight: 500 }}>Cook</b>
        <span className="faint grow" style={{ fontSize: 13, flex: '1 1 200px', minWidth: 0 }}>{label}</span>
        {s.key && <button className="btn ghost sm" onClick={() => load(true)}>Check again</button>}
        {s.key && <button className="btn ghost sm" onClick={() => setReplacing(!replacing)}>New key</button>}
        {s.key && <button className="btn ghost sm" onClick={forget}>Remove</button>}
      </div>
      {s.key && replacing && keyForm}
      {!ready && <div style={{ marginTop: 12 }}><Steps steps={steps} /></div>}
      {s.key && s.ok && s.social && rows.length > 0 && (
        <div className="col" style={{ gap: 8, marginTop: 12 }}>
          {rows.map((x) => {
            const opts = (s.channels || []).filter((c) => c.platform === (x.p === 'linkedin_page' ? 'linkedin' : x.p));
            return (
              <label key={x.slug + x.p} className="ck-map">
                <span>{name(x.slug)} · {PLATFORM[x.p]?.label || x.p}</span>
                <select className="input" value={x.accountId || ''} onChange={(e) => pick(x.slug, x.p, e.target.value)}>
                  <option value="">{opts.length ? 'Pick a Cook channel' : 'Not connected in Cook'}</option>
                  {opts.map((c) => <option key={c.accountId} value={c.accountId}>@{c.username || c.accountId}{c.client ? ` · ${c.client}` : ''}{c.active ? '' : ' (reconnect in Cook)'}</option>)}
                </select>
              </label>
            );
          })}
          <Note>Only accounts set to “Cook” under posting accounts go to Cook. The rest you post yourself with Copy caption.</Note>
        </div>
      )}
    </div>
  );
}

// A client space's Instagram: connected (Inbox sync, posting) or the four steps, ending in one click that reuses the
// house's token on the server (POST /api/connect/token {reuse}) or a pasted token.
function SpaceInstagram({ c, s }) {
  const toast = useToast();
  const dialog = useDialog();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const st = s.syncStatus.spaces;
  const connect = async (body) => {
    setBusy(true);
    try { const r = await api('/api/connect/token', { method: 'POST', body: { client: c.slug, ...body } }); setToken(''); toast(`Connected @${r.username}`); }
    catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  const disconnect = async () => {
    if (!(await dialog.confirm({ title: `Disconnect ${c.name}'s Instagram?`, body: `${appName()} stops syncing their posts, comments and DMs until you connect it again.`, ok: 'Disconnect', danger: true }))) return;
    try { await api('/api/connect/disconnect', { method: 'POST', body: { client: c.slug } }); toast('Disconnected'); } catch (e) { toast(e.message, 'err'); }
  };
  if (c.connected) return (
    <div className="col" style={{ gap: 14, alignItems: 'flex-start' }}>
      <div className="kv" style={{ width: '100%' }}>
        <span>Account</span><span>@{c.instagram}</span>
        <span>Inbox</span>
        <span className="row" style={{ gap: 8, minWidth: 0 }}><span className="dot" style={{ '--c': !st ? 'var(--text-3)' : st.ok ? 'var(--good)' : 'var(--bad)' }} />
          {!st ? 'Comments and DMs: first sync soon' : st.ok ? `Comments and DMs · synced ${since(st.at)}` : <span className="ellip" title={st.msg}>{st.msg}</span>}</span>
        <span>Posting</span><span className="muted">Posts and trial reels from {appName()}</span>
        <span>Auto-replies</span><span className="muted">{houseName()} only</span>
      </div>
      <button className="btn ghost sm" onClick={disconnect}>Disconnect</button>
    </div>
  );
  return (
    <Steps steps={[
      { t: 'A professional Instagram account', d: 'Instagram → Settings → Account type and tools → Switch to professional account. Creator works.' },
      { t: 'Add it to your Meta business portfolio', d: 'Meta Business settings → Accounts → Instagram accounts → Add. If Chrome is signed in to another Instagram, do this in an Incognito window.', link: BIZ },
      { t: 'Give your system user access', d: 'Business settings → Users → System users → yours → Assign assets → this Instagram: Content, Messages, Community activity, Insights.', link: BIZ },
      { t: 'Connect', d: 'One click reuses the token already on this computer. Or paste a token made for this account.' },
    ]}>
      <div className="col" style={{ gap: 8, marginTop: 10 }}>
        <button className="btn primary sm" style={{ alignSelf: 'flex-start' }} disabled={busy || !s.connected} onClick={() => connect({ reuse: true })}>{busy ? <Icon name="Loader" size={14} className="spin" /> : <Icon name="Link" size={14} />}Connect with the same token</button>
        <div className="row" style={{ gap: 8 }}>
          <input className="input" type="password" placeholder="Or paste an access token" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
          <button className="btn sm" disabled={busy} {...why(!token && 'Paste the token first')} onClick={() => connect({ token })}>Connect</button>
        </div>
      </div>
    </Steps>
  );
}

function FacebookPage({ s }) {
  const f = s.facebook || {};
  const st = s.syncStatus.facebook;
  return (
    <div className="kv">
      <span>Page</span><span>{f.page || 'Not found yet'}</span>
      {f.followers != null && <><span>Followers</span><span>{fmt(f.followers)}</span></>}
      <span>Sync</span>
      <span className="row" style={{ gap: 8, minWidth: 0 }}><span className="dot" style={{ '--c': !st ? 'var(--text-3)' : st.ok ? 'var(--good)' : 'var(--bad)' }} />
        {!st ? 'Waiting' : st.ok ? `Comments and Messenger · synced ${since(st.at)}` : <span className="ellip" title={st.msg}>{st.msg}</span>}</span>
      <span>Login</span><span className="muted">None of its own: it uses the Instagram token</span>
      <span>Reach and views</span><span className="muted">Need Meta’s read_insights permission on a new token</span>
    </div>
  );
}

const GOOGLE_STEPS = [
  { t: 'A verified Business Profile', d: 'Google wants it live for 60+ days with your website on it.', link: 'https://business.google.com/locations' },
  { t: 'A Google Cloud project', d: 'The same one YouTube uses. Its project number is on the project’s Dashboard.', link: 'https://console.cloud.google.com/home/dashboard' },
  { t: 'Ask Google for Business Profile API access', d: 'Send the form with your project number, from the account that owns the profile. Google emails its decision.', link: 'https://support.google.com/business/contact/api_default' },
  { t: 'Turn on 3 APIs in that project', d: 'My Business Account Management API, My Business Business Information API, and Google My Business API. One Enable click each. HQ checks every 5 minutes and starts on its own.', link: 'https://console.cloud.google.com/apis/library?q=my%20business' },
];

// Settings → Accounts → Google (house space): Google's approval, the APIs to switch on, and one sign-in as the profile's
// owner, on YouTube's Google client (server/gbp.js). Signing in before approval is fine: HQ keeps the sign-in and checks
// back on its own until the reviews open. Sign-in opens in the browser, like YouTube's.
function GoogleAccount({ query }) {
  const dialog = useDialog();
  const toast = useToast();
  const { data: s, error: sErr, reload } = useLive('/api/settings');
  useEffect(() => {
    const g = query?.get('gb');
    if (g === 'connected') toast('Signed in to Google Business Profile');
    else if (g === 'denied') toast('Google sign-in was cancelled', 'err');
    else if (g === 'noclient') toast('YouTube’s Google client comes first (the space with YouTube → YouTube)', 'err');
    else if (g === 'error') toast(query.get('msg') || 'Google sign-in failed', 'err');
  }, []);
  if (!s) return sErr ? <Loading error={sErr} retry={reload} /> : null;
  const g = s.google || {};
  const st = s.syncStatus?.google;
  const loc = g.location;
  const steps = [
    ...GOOGLE_STEPS.map((x) => ({ ...x, done: !!loc })),
    { t: 'Sign in with the Google account that owns the profile', d: g.configured
        ? 'Opens in your browser. If Google warns the app isn’t verified: Advanced → Go to your app, same as YouTube. HQ keeps the sign-in.'
        : 'Needs YouTube’s Google client first (the space with YouTube → YouTube).', done: g.connected },
  ];
  const off3 = g.connected && !loc && /Turn on the Business Profile APIs/.test(st?.msg || ''); // signed in, and only the 3 APIs are left
  const signIn = <a className={`btn sm ${off3 ? 'ghost' : 'primary'}`} href="/auth/google/start" target="_blank" rel="noreferrer"><Icon name="MapPin" size={15} />{g.connected ? 'Sign in again' : 'Sign in with Google'}</a>;
  const off = async () => {
    if (!(await dialog.confirm({ title: 'Disconnect Google Business Profile?', body: 'HQ stops reading reviews and asks Google to end its sign-in. You can sign in again any time.', ok: 'Disconnect', danger: true }))) return;
    try { await api('/api/connect/google/disconnect', { method: 'POST' }); toast('Disconnected'); reload(); } catch (e) { toast(e.message, 'err'); }
  };
  return (
    <div className="set-stack">
      {g.connected && (
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <span className="chip"><span className="dot" style={{ '--c': st?.ok && loc ? 'var(--good)' : 'var(--warn)' }} />
            {loc ? `${loc.title}${loc.total != null ? ` · ${fmt(loc.total)} review${loc.total === 1 ? '' : 's'}` : ''}${loc.rating ? ` · ${loc.rating.toFixed(1)}★` : ''}` : 'Signed in'}</span>
          {st && !st.ok && <span className="faint" style={{ fontSize: 13 }}>{off3 ? 'One step left: turn on 3 APIs in your Google Cloud project.' : st.msg}</span>}
          <span className="grow" />
          {off3 && GOOGLE_STEPS[3].link && <a className="btn primary sm" href={GOOGLE_STEPS[3].link} target="_blank" rel="noreferrer">Turn them on</a>}
          {signIn}
          <button className="btn ghost sm" onClick={off}>Disconnect</button>
        </div>
      )}
      <Steps steps={steps}>{!g.connected && g.configured && <div style={{ marginTop: 10 }}>{signIn}</div>}</Steps>
    </div>
  );
}
// TikTok comments come only through the TikTok API for Business (Accounts API); TikTok for Developers has no comment
// scope. Its redirect URL must be https with no port (no localhost), so the plan is a route on HQ's Cloudflare Worker
// that forwards the code to http://localhost:4848 in the same browser.
const TIKTOK_STEPS = [
  { t: 'Become a TikTok developer, as your business', d: 'TikTok for Business → Become a Developer, with your work email and website. TikTok doesn’t take individual developers. Review takes about 3 business days.', link: 'https://business-api.tiktok.com/portal' },
  { t: 'Send the Accounts API access form', d: 'Required before any app can read comments. It’s in the developer portal once step 1 is approved.', link: 'https://business-api.tiktok.com/portal' },
  { t: 'Create the app', d: 'Permissions: TikTok Accounts → Account User, Get Account Media, Account Comment. Redirect URL: an https address Claude adds to HQ’s Cloudflare Worker, which hands the sign-in to this computer (TikTok refuses localhost). Review takes 2–3 business days.' },
  { t: 'Sign in as the TikTok account and approve', d: 'Then Claude builds TikTok comments into the Inbox. Keep the account Personal until then: a Business account only gets the Commercial Music Library.' },
];

function platformBody(c, p, s, ctx) {
  const ytHere = c.slug === ctx.ytHome;
  const label = PLATFORM[p]?.label || p;
  if (p === 'instagram') return c.house ? <InstagramAccount dash={ctx.dash} query={ctx.query} /> : <SpaceInstagram c={c} s={s} />;
  if (p === 'facebook') return c.house ? <FacebookPage s={s} /> : (
    <Steps steps={[
      { t: `A Facebook Page for ${c.name}`, d: 'Apps can read Pages only, not personal profiles. Make a Page or use an existing one.' },
      { t: 'Add the Page to your Meta business portfolio', d: 'Business settings → Accounts → Pages → Add a Page.', link: BIZ },
      { t: 'Give your system user the Page', d: 'System users → yours → Assign assets → the Page: Content, Messages, Community activity.', link: BIZ },
      { t: 'Ask Claude to switch it on', d: `${appName()} reads one Facebook Page today (${s.facebook?.page || 'the house Page'}); a space’s own Page is a small build.` },
    ]} />
  );
  if (p === 'youtube') return ytHere ? <YouTubeAccount query={ctx.query} /> : (
    <Note>{appName()} reads one YouTube channel today{s.youtube?.channel?.title ? ` (${s.youtube.channel.title}, in ${ctx.ytName})` : ''}. A second channel needs a Google sign-in per space, which isn’t built yet. Ask Claude when you want it.</Note>
  );
  if (p === 'linkedin_page') return <LinkedInAccount query={ctx.query} />;
  if (p === 'linkedin') return <Note>LinkedIn shares personal-profile comments and numbers with no outside app, so there is nothing to sign in to here. Posting to your profile goes through Cook.</Note>;
  if (p === 'google') return c.house ? <GoogleAccount query={ctx.query} /> : <Note>{appName()} reads one Google Business Profile today ({s.google?.location?.title || houseName()}). Another space’s profile needs its own sign-in, which isn’t built yet. Ask Claude when you want it.</Note>;
  if (p === 'tiktok') return <Steps steps={TIKTOK_STEPS} />;
  return <Note>{appName()} doesn’t read {label} yet. Posting to it goes through Cook.</Note>;
}

export function AccountSpaces({ dash, query, clients }) {
  const { data: s, error: sErr, reload } = useLive('/api/settings');
  const [picks, setPicks] = useState(() => { try { return JSON.parse(localStorage.getItem(OPEN_KEY)) || {}; } catch { return {}; } });
  if (!s || !clients) return <Loading error={sErr} retry={reload} />;
  // Coming back from a sign-in (?yt= / ?li= / ?connected=): that panel opens so its message shows.
  const back = query?.get('yt') ? 'youtube' : query?.get('gb') ? 'google' : query?.get('li') ? 'linkedin_page' : query?.get('connected') || query?.get('error') ? 'instagram' : null;
  // A space with something red shows its platforms, unless clicked since the light last changed. A platform waits for a
  // tap (several guides open at once made a page of nine screens).
  const isOpen = (k, state, forced, later) => forced || (picks[k] && picks[k].state === state ? picks[k].open : state === 'bad' && !later);
  const toggle = (k, state, open) => setPicks((m) => {
    const next = { ...m, [k]: { open: !open, state } };
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next)); } catch {}
    return next;
  });
  const spaces = [...clients].sort((a, b) => (b.house ? 1 : 0) - (a.house ? 1 : 0) || a.name.localeCompare(b.name));
  // HQ reads one YouTube channel (youtube.js); it shows in the space whose package lists YouTube, the house first.
  const ytOwner = spaces.find((c) => c.house && c.platforms?.includes('youtube')) || spaces.find((c) => c.platforms?.includes('youtube')) || spaces[0];
  const ytHome = ytOwner?.slug, ytName = ytOwner?.name;
  return (
    <div className="acct-spaces">
      {spaces.map((c) => {
        const wanted = new Set(c.platforms || []);
        if (c.house) { wanted.add('instagram'); if (s.facebook?.live) wanted.add('facebook'); if (s.linkedin?.connected) wanted.add('linkedin_page'); }
        else if (c.connected) wanted.add('instagram');
        if (c.slug === ytHome && s.youtube?.connected) wanted.add('youtube');
        const plats = ORDER.filter((p) => wanted.has(p)).map((p) => ({ p, ...lightOf(c, p, s, ytHome) }));
        const counted = plats.filter((x) => x.state !== 'none');
        const working = counted.filter((x) => x.state === 'good').length;
        const todo = counted.filter((x) => x.state !== 'good');
        const spaceState = todo.length ? 'bad' : 'good';
        const sk = c.slug;
        const sOpen = isOpen(sk, spaceState, back && (back === 'youtube' ? c.slug === ytHome : c.house));
        return (
          <section key={c.slug} className={`acct-space ${sOpen ? 'open' : ''}`}>
            <button className="acct-space-h" aria-expanded={sOpen} onClick={() => toggle(sk, spaceState, sOpen)}>
              <ClientAv c={c} size={36} />
              <span className="set-nm"><b className="ellip">{c.name}</b><i className="ellip">{[spaceLabel(c.slug, clients) !== c.name && spaceLabel(c.slug, clients), c.house ? 'home space' : c.instagram && `@${c.instagram}`].filter(Boolean).join(' · ')}</i></span>
              <span className="faint acct-count">{todo.length === 1 ? `${PLATFORM[todo[0].p]?.label} needs a step` : todo.length ? `${todo.length} need a step` : 'All working'}</span>
              <Icon name="ChevronDown" size={16} className="set-chev" />
              <Light state={spaceState} label={spaceState === 'good' ? 'Everything here works' : `${working} of ${counted.length} working`} />
            </button>
            {sOpen && (
              <div className="acct-plats">
                {!plats.length && <Note>No platforms in this space’s package yet. Add them under {clientsLabel()} → Onboarding.</Note>}
                {plats.map(({ p, state, label }) => {
                  const k = `${c.slug}:${p}`;
                  const meta = PLATFORM[p] || { label: p, icon: 'Globe', color: 'var(--text-2)' };
                  const open = isOpen(k, state, back === p && (p === 'youtube' ? c.slug === ytHome : c.house), true);
                  return (
                    <div key={p} className={`acct-plat ${open ? 'open' : ''}`}>
                      <button className="acct-plat-h" aria-expanded={open} onClick={() => toggle(k, state, open)}>
                        <span className="acct-ic" style={{ '--pc': meta.color }}><Icon name={meta.icon} size={16} /></span>
                        <span className="set-nm"><b>{meta.label}</b><i className="ellip" title={label}>{label}</i></span>
                        <Icon name="ChevronDown" size={16} className="set-chev" />
                        <Light state={state} label={label} />
                      </button>
                      {open && <div className="acct-body">{platformBody(c, p, s, { dash, query, ytHome, ytName })}</div>}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function GeneralPrefs() {
  const { data: s, error: sErr, reload } = useLive('/api/settings');
  const toast = useToast();
  if (!s) return <Loading error={sErr} retry={reload} />;
  const at = s.settings.default_post_time;
  const saveTime = async (e) => {
    const v = e.target.value;
    if (!v) { e.target.value = at; return; }
    if (v !== at) await api('/api/settings', { method: 'PATCH', body: { default_post_time: v } }).then(() => { toast('Saved'); reload(); }).catch((x) => toast(x.message, 'err'));
  };
  const used = s.host.lastOk;
  return (
    <>
      <section className="card pad">
        <label className="set-row">
          <span className="set-l"><b>Usual posting time</b><span>For a post that has a day but no time yet.</span></span>
          <input key={at} className="input set-time" type="time" defaultValue={at} onBlur={saveTime} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        </label>
      </section>
      <section className="card pad">
        <div className="set-row">
          <div className="set-l"><b>Saved replies and auto-replies</b><span>These live in the Inbox, next to the conversations.</span></div>
          <a className="btn sm" href="#/inbox">Open the Inbox</a>
        </div>
      </section>
      <section className="card pad">
        <div className="card-h"><span className="eyebrow">Where things live</span></div>
        <div className="kv">
          <span>Post folder</span><span className="wrap-any">{s.settings.library_dir?.replace(/.*CloudStorage\/GoogleDrive-[^/]+\//, 'Drive / ').replace(/\//g, ' / ').replace(/\s+\/\s+/g, ' / ')}</span>
          <span>Media host</span><span className="row" style={{ gap: 8 }}><span className="dot" style={{ '--c': s.host.error && !used ? 'var(--bad)' : used ? 'var(--good)' : 'var(--text-3)' }} />{used ? `Cloudflare · used ${since(used)}` : 'Cloudflare · starts with your first post'}</span>
          <span>Posting</span><span className="muted">You press Schedule, HQ sends the post to Cook, and Cook posts it at its time.</span>
        </div>
      </section>
    </>
  );
}
