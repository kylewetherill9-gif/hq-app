import { useCallback, useEffect, useState } from 'react';
import { Icon, Loading, useToast, useDialog, CopyBtn, why } from '../components/ui.jsx';
import { api, useLive, since } from '../lib/api.js';
import { appName } from '../lib/config.js';
import { ClientAv } from './Clients.jsx';

// Settings → Account and sharing (server/cloud.js). Signing in is a choice: without it HQ works on this computer alone.
// Every action here asks the cloud, so a button can fail with "can't reach": the toast says why and nothing changes.
const ROLES = [['owner', 'Owner', 'Everything, and who else can get in'], ['manager', 'Manager', 'Edits, approves, schedules and invites'], ['editor', 'Editor', 'Writes and edits posts. Can’t approve or schedule'], ['viewer', 'Viewer', 'Looks, changes nothing']];
const roleName = (r) => ROLES.find(([k]) => k === r)?.[1] || r;
const people = (n) => (n === 1 ? 'only you' : `${n} people`);
const till = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const post = (path, body = {}) => api(`/api/cloud/${path}`, { method: 'POST', body });
const Spin = ({ on, name, size = 14 }) => <Icon name={on ? 'Loader' : name} size={size} className={on ? 'spin' : ''} />;

// One button at a time: which one is busy, and its error as a toast.
function useBusy() {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const run = useCallback(async (key, fn, done) => {
    setBusy(key);
    try { const r = await fn(); if (done) toast(done); return r ?? true; } catch (e) { toast(e.message, 'err'); return null; } finally { setBusy(null); }
  }, [toast]);
  return [busy, run];
}

export default function Sharing({ clients }) {
  const { data: s, error, reload } = useLive('/api/cloud');
  if (!s) return <section className="card pad"><Loading error={error} retry={reload} /></section>;
  if (!s.on) return <section className="card pad"><p className="faint">Logins aren’t set up in this copy of {appName()}.</p></section>;
  if (!s.me) return <SignIn s={s} reload={reload} />;
  return (
    <>
      <Me s={s} reload={reload} />
      <Spaces s={s} clients={clients} reload={reload} />
      {s.me.admin && <Admin me={s.me} />}
    </>
  );
}

const WAYS = [['signin', 'Sign in'], ['signup', 'I have a code'], ['newpassword', 'New password']];
function SignIn({ s, reload }) {
  const [busy, run] = useBusy();
  const [way, setWay] = useState('signin');
  const [f, setF] = useState({ email: s.email || '', name: '', password: '', code: '' });
  const [wrong, setWrong] = useState(null);
  const toast = useToast();
  const put = (k) => (e) => { setWrong(null); setF((x) => ({ ...x, [k]: e.target.value })); };
  const isNew = way !== 'signin';
  const missing = isNew && !f.code.trim() ? 'Type your code first' : way === 'signup' && !f.name.trim() ? 'Type your name first' : !f.email.trim() ? 'Type your email first' : !f.password ? 'Type a password first' : isNew && f.password.length < 10 ? 'A password needs at least 10 characters' : null;
  const go = async (e) => {
    e.preventDefault();
    if (missing) return setWrong(`${missing}.`);
    await run('go', async () => {
      try { const r = await post(way, f); setF({ ...f, password: '', code: '' }); await reload(); toast(`Signed in as ${r.me?.name || f.email}`); if (r.note) toast(r.note, 'err'); } catch (x) { setWrong(x.message); }
    });
  };
  return (
    <section className="card pad">
      <div className="set-l"><b>{s.ended ? 'Your login has ended. Sign in again' : 'Work on a space together'}</b>
        <span>{s.ended ? 'Your posts are still here. Changes in shared spaces wait until you’re signed in.' : `Each person signs in with their own login, on their own computer. You only need this to share. Without it, everything in ${appName()} stays on this computer and works as it does now.`}</span></div>
      <form className="set-form shr-form" onSubmit={go}>
        <div className="seg wide" role="radiogroup" aria-label="How">
          {WAYS.map(([k, l]) => <button type="button" key={k} role="radio" aria-checked={way === k} className={way === k ? 'on' : ''} onClick={() => { setWay(k); setWrong(null); }}>{l}</button>)}
        </div>
        {isNew && <label className="set-f wide"><span>{way === 'signup' ? 'Invite code' : 'Reset code'}</span><input className="input shr-code-in" placeholder="XXXX-XXXX-XXXX-XXXX" value={f.code} onChange={put('code')} autoCapitalize="characters" autoComplete="off" spellCheck={false} /></label>}
        {way === 'signup' && <label className="set-f wide"><span>Your name</span><input className="input" value={f.name} onChange={put('name')} autoComplete="name" /></label>}
        <label className="set-f"><span>Email</span><input className="input" type="email" value={f.email} onChange={put('email')} autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>
        <label className="set-f"><span>{isNew ? 'Pick a password (10 or more characters)' : 'Password'}</span><input className="input" type="password" value={f.password} onChange={put('password')} autoComplete={isNew ? 'new-password' : 'current-password'} /></label>
        {wrong && <p className="shr-wrong wide" role="alert">{wrong}</p>}
        <div className="set-acts wide"><button className="btn primary sm" disabled={busy} {...why(missing)}><Spin on={busy} name="KeyRound" />{way === 'signin' ? 'Sign in' : way === 'signup' ? 'Make my login' : 'Save the new password'}</button></div>
        <p className="lib-help wide">{way === 'signup' ? 'The code comes from the person who shares with you. It works once.' : way === 'newpassword' ? `Ask the person who gave you ${appName()} for a reset code.` : `No login yet? Ask the person who gave you ${appName()} for a code, then press “I have a code”.`}</p>
      </form>
    </section>
  );
}

function Me({ s, reload }) {
  const dialog = useDialog();
  const toast = useToast();
  const [busy, run] = useBusy();
  const rename = async () => {
    const name = await dialog.prompt({ title: 'Your name', body: 'Shown to the people you share with.', value: s.me.name, ok: 'Save' });
    if (name && name.trim() && name.trim() !== s.me.name) run('name', async () => { await post('name', { name: name.trim() }); await reload(); }, 'Saved');
  };
  const leave = async () => {
    const theirs = s.spaces.filter((x) => !x.mine).map((x) => x.name);
    if (!await dialog.confirm({ title: 'Sign out?', body: `${theirs.length ? `${theirs.join(', ')} will leave this computer until you sign in again. ` : ''}Your own posts stay here.`, ok: 'Sign out' })) return;
    await run('out', async () => {
      try { await post('signout'); } catch (e) {
        if (!await dialog.confirm({ title: 'Not everything has gone up yet', body: e.message, ok: 'Sign out anyway', danger: true })) return;
        await post('signout', { force: true });
      }
      await reload(); toast('Signed out');
    });
  };
  const says = s.problem ? s.problem : s.busy ? `${s.busy}…` : s.waiting ? `${s.waiting} change${s.waiting === 1 ? '' : 's'} on the way up` : s.at ? `Up to date, ${since(s.at)}` : 'Connecting';
  return (
    <section className="card pad">
      <div className="set-row">
        <div className="set-l"><b>{s.me.name}</b><span>{s.me.email}</span>
          {s.spaces.length > 0 && <span className={s.problem ? 'shr-bad' : ''} aria-live="polite">{says}</span>}</div>
        <div className="set-acts">
          <button className="btn ghost sm" disabled={!!busy} onClick={rename}>Change name</button>
          <button className="btn sm" disabled={!!busy} onClick={leave}>{busy === 'out' && <Icon name="Loader" size={14} className="spin" />}Sign out</button>
        </div>
      </div>
      {s.note && <p className="up-say warn">{s.note}</p>}
    </section>
  );
}

function Spaces({ s, clients, reload }) {
  const [busy, run] = useBusy();
  const dialog = useDialog();
  const [open, setOpen] = useState(null);
  const [pick, setPick] = useState('');
  const [code, setCode] = useState('');
  const shared = new Set(s.spaces.map((x) => x.slug)), rest = (clients || []).filter((c) => !shared.has(c.slug));
  const share = async () => {
    const c = rest.find((x) => x.slug === pick);
    if (!c || !await dialog.confirm({ title: `Share ${c.name}?`, body: `Its posts, their photos and videos, the brand profile and the account list go to the cloud, for the people you invite. Messages, leads and account passwords stay on this computer. This computer keeps doing the posting.`, ok: 'Share' })) return;
    if (await run('share', async () => { await post(`spaces/${pick}/share`); await reload(); }, `${c.name} is shared. Now invite someone`)) { setOpen(pick); setPick(''); }
  };
  const join = async (e) => {
    e.preventDefault();
    if (code.trim() && await run('join', async () => { await post('join', { code }); await reload(); }, 'You’re in. The posts are on their way')) setCode('');
  };
  return (
    <section className="card pad">
      <div className="card-h"><span className="eyebrow">Shared spaces</span>{s.spaces.length > 0 && <span className="mono faint">{s.spaces.length}</span>}</div>
      {s.spaces.length === 0 && <p className="faint shr-none">Nothing is shared yet. Share one of yours, or join one with a code.</p>}
      <div className="set-list">
        {s.spaces.map((x) => {
          const c = (clients || []).find((k) => k.slug === x.slug) || { name: x.name }, isOpen = open === x.slug;
          return (
            <div key={x.id} className={`set-cl ${isOpen ? 'open' : ''}`}>
              <div className="set-cl-h">
                <button className="set-cl-btn" onClick={() => setOpen(isOpen ? null : x.slug)} aria-expanded={isOpen}>
                  <ClientAv c={c} size={32} />
                  <span className="set-nm"><b className="ellip">{x.name}</b><i className="ellip">{roleName(x.role)} · {people(x.people)}</i></span>
                  <Icon name="ChevronDown" size={16} className="set-chev" />
                </button>
              </div>
              {isOpen && <SpaceDetail x={x} me={s.me} reload={reload} close={() => setOpen(null)} />}
            </div>
          );
        })}
      </div>
      <div className="shr-add">
        {rest.length > 0 && <div className="set-f"><span>Share a space</span><div className="shr-line">
          <select className="input" value={pick} aria-label="Space to share" onChange={(e) => setPick(e.target.value)}><option value="">Pick one</option>{rest.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}</select>
          <button className="btn sm" disabled={!!busy} {...why(!pick && 'Pick a space first')} onClick={() => pick && share()}><Spin on={busy === 'share'} name="Share" />Share</button></div></div>}
        <form className="set-f" onSubmit={join}><span>Join with a code</span><div className="shr-line">
          <input className="input shr-code-in" placeholder="XXXX-XXXX-XXXX-XXXX" value={code} aria-label="Code" onChange={(e) => setCode(e.target.value)} autoCapitalize="characters" autoComplete="off" spellCheck={false} />
          <button className="btn sm" disabled={!!busy} {...why(!code.trim() && 'Type the code first')}><Spin on={busy === 'join'} name="ArrowRight" />Join</button></div></form>
      </div>
    </section>
  );
}

// The code, shown once (the cloud keeps only its fingerprint), with a message ready to send.
const Code = ({ code, text, note }) => (
  <div className="shr-code" role="status">
    <b className="mono">{code}</b>
    <span className="set-acts"><CopyBtn className="btn sm" get={code}>Copy code</CopyBtn><CopyBtn className="btn primary sm" get={text}>Copy message</CopyBtn></span>
    <span>{note}</span>
  </div>
);

function SpaceDetail({ x, me, reload, close }) {
  const dialog = useDialog();
  const [busy, run] = useBusy();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [role, setRole] = useState('editor');
  const [who, setWho] = useState('');
  const [made, setMade] = useState(null);
  const base = `spaces/${x.slug}`, owner = x.role === 'owner', boss = owner || x.role === 'manager';
  const load = useCallback(() => api(`/api/cloud/${base}/people`).then((r) => { setD(r); setErr(null); }, setErr), [base]);
  useEffect(() => { load(); }, [load, x.people, x.role]);
  const invite = (e) => {
    e.preventDefault();
    run('invite', async () => { const { code } = await post(`${base}/invite`, { role, note: who.trim() }); setMade({ code, role, who: who.trim() }); setWho(''); await load(); });
  };
  const change = async (p, r) => {
    if (r === 'owner' && !await dialog.confirm({ title: `Make ${p.name} an owner?`, body: 'Owners can remove people, you included, and stop sharing.', ok: 'Make owner' })) return;
    run(p.id, async () => { setD(await post(`${base}/role`, { person: p.id, role: r })); await reload(); }, `${p.name} is now ${roleName(r).toLowerCase()}`);
  };
  const remove = async (p) => {
    if (await dialog.confirm({ title: `Remove ${p.name}?`, body: `${x.name} leaves their computer the next time their ${appName()} is online.`, ok: 'Remove', danger: true })) run(p.id, async () => { setD(await post(`${base}/remove`, { person: p.id })); await reload(); }, `${p.name} is out`);
  };
  const leave = async () => {
    if (await dialog.confirm({ title: `Leave ${x.name}?`, body: 'It goes from this computer. You need a new code to come back.', ok: 'Leave', danger: true })) run('leave', async () => { await post(`${base}/remove`, { person: me.id }); close(); await reload(); }, `You left ${x.name}`);
  };
  const stop = async () => {
    if (await dialog.confirm({ title: `Stop sharing ${x.name}?`, body: 'Everyone else loses it, and it leaves the cloud. This computer keeps all its posts.', ok: 'Stop sharing', danger: true })) run('stop', async () => { await post(`${base}/unshare`); close(); await reload(); }, `${x.name} is only here now`);
  };
  const postHere = async () => {
    if (await dialog.confirm({ title: 'Post from this computer?', body: `${x.postsOn ? `${x.postsOn} stops posting for ${x.name}, and this one takes over.` : `This computer posts for ${x.name}.`} It needs to be on when a post is due, with ${x.name}’s accounts connected.`, ok: 'Post from here' })) run('post', async () => { await post(`${base}/posting`); await reload(); }, 'This computer posts now');
  };
  if (!d) return <div className="set-cl-b shr-b"><Loading error={err} retry={load} /></div>;
  const mayDrop = (p) => !p.you && (owner || (boss && !['owner', 'manager'].includes(p.role)));
  return (
    <div className="set-cl-b shr-b">
      <div className="shr-people">
        {d.people.map((p) => (
          <div className="shr-p" key={p.id}>
            <ClientAv c={{ name: p.name }} size={28} />
            <span className="set-nm"><b className="ellip">{p.name}{p.you && ' (you)'}</b><i className="ellip">{p.email}{p.seen && !p.you ? ` · here ${since(p.seen)}` : ''}</i></span>
            {owner && !p.you ? <select className="input set-status" value={p.role} disabled={!!busy} aria-label={`${p.name}’s role`} onChange={(e) => change(p, e.target.value)}>{ROLES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select> : <span className="faint shr-role">{roleName(p.role)}</span>}
            {mayDrop(p) && <button className="btn ghost sm icon" disabled={!!busy} title="Remove" aria-label={`Remove ${p.name}`} onClick={() => remove(p)}><Icon name="X" size={14} /></button>}
          </div>
        ))}
        {d.codes.map((c) => (
          <div className="shr-p" key={c.id}>
            <span className="cav shr-wait"><Icon name="KeyRound" size={14} /></span>
            <span className="set-nm"><b className="ellip">{c.note || 'Invite'}</b><i className="ellip">Code not used yet, works until {till(c.expires)}</i></span>
            <span className="faint shr-role">{roleName(c.role)}</span>
            {(owner || c.role !== 'manager') && <button className="btn ghost sm icon" disabled={!!busy} title="Cancel this code" aria-label={`Cancel the code for ${c.note || 'an invite'}`} onClick={() => run(c.id, async () => { await api(`/api/cloud/codes/${c.id}`, { method: 'DELETE' }); await load(); }, 'Code cancelled')}><Icon name="X" size={14} /></button>}
          </div>
        ))}
      </div>
      {boss && (made ? (
        <><Code code={made.code} note="Shown once. Works one time, for 14 days."
          text={`${made.who ? `Hi ${made.who}, ` : ''}I’ve shared ${x.name} with you in ${appName()}. Open ${appName()}, go to Settings → Account and sharing, press “I have a code” and use this one: ${made.code}\n(Already signed in there? Use “Join with a code” instead. The code works once.)`} />
        <button className="btn ghost sm" onClick={() => setMade(null)}>Invite someone else</button></>
      ) : (
        <form className="shr-inv" onSubmit={invite}>
          <label className="set-f"><span>Invite someone</span><input className="input" placeholder="Their name" value={who} onChange={(e) => setWho(e.target.value)} maxLength={80} /></label>
          <label className="set-f"><span>They can</span><select className="input" value={role} onChange={(e) => setRole(e.target.value)}>{ROLES.filter(([k]) => k !== 'owner' && (owner || k !== 'manager')).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <button className="btn primary sm" disabled={!!busy}><Spin on={busy === 'invite'} name="UserPlus" />Get a code</button>
          <p className="lib-help">{ROLES.find(([k]) => k === role)[2]}.</p>
        </form>
      ))}
      <div className="set-row shr-end">
        <div className="set-l"><b>Posts go out from {x.postsHere ? 'this computer' : x.postsOn || 'no computer yet'}</b>
          <span className={x.postsHere && !x.canPost ? 'shr-bad' : ''}>{x.postsHere && !x.canPost ? 'Its posting connection isn’t set up yet (Settings → Accounts), so nothing can go out.' : 'One computer posts for everyone, so nothing goes out twice. It needs to be on when a post is due.'}</span></div>
        {owner && !x.postsHere && <button className="btn sm" disabled={!!busy} onClick={postHere}><Spin on={busy === 'post'} name="Monitor" />Post from here</button>}
      </div>
      <div className="set-acts">
        {!x.mine && <button className="btn ghost sm" disabled={!!busy} onClick={leave}>{busy === 'leave' && <Icon name="Loader" size={14} className="spin" />}Leave this space</button>}
        {owner && <button className="btn ghost sm danger" disabled={!!busy} onClick={stop}>{busy === 'stop' && <Icon name="Loader" size={14} className="spin" />}Stop sharing</button>}
      </div>
    </div>
  );
}

// Only for the person who sends HQ out: codes for new logins, and a reset code for someone who forgot their password.
function Admin({ me }) {
  const dialog = useDialog();
  const [busy, run] = useBusy();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [who, setWho] = useState('');
  const [made, setMade] = useState(null);
  const load = useCallback(() => api('/api/cloud/admin').then((r) => { setD(r); setErr(null); }, setErr), []);
  useEffect(() => { load(); }, [load]);
  const give = (e) => {
    e.preventDefault();
    run('give', async () => {
      const { code } = await post('admin/code', { note: who.trim() });
      setMade({ code, note: 'Shown once. Makes one login, within 30 days.', text: `${who.trim() ? `Hi ${who.trim()}, ` : ''}here’s your code for a login in ${appName()}: ${code}\nOpen ${appName()}, go to Settings → Account and sharing, press “I have a code”, then pick your own email and password. The code works once.` });
      setWho(''); await load();
    });
  };
  const reset = async (p) => {
    if (!await dialog.confirm({ title: `Reset code for ${p.name}?`, body: 'They use it to pick a new password. Their old one works until they do.', ok: 'Get a code' })) return;
    run(p.id, async () => { const { code } = await post('admin/reset', { person: p.id }); setMade({ code, note: `For ${p.name}. Shown once, works for 2 days.`, text: `Hi ${p.name}, here’s your code for a new ${appName()} password: ${code}\nOpen Settings → Account and sharing, press “New password”, and use the email ${p.email}. The code works once.` }); });
  };
  return (
    <section className="card pad">
      <div className="card-h"><span className="eyebrow">Everyone’s logins</span>{d && <span className="mono faint">{d.people.length}</span>}</div>
      {!d ? <Loading error={err} retry={load} /> : <div className="shr-b">
        <p className="faint shr-none">Only you see this part. {(d.bytes / 1e6).toFixed(0)} of 900 MB of shared files used.</p>
        <div className="shr-people">
          {d.people.map((p) => (
            <div className="shr-p" key={p.id}>
              <ClientAv c={{ name: p.name }} size={28} />
              <span className="set-nm"><b className="ellip">{p.name}{p.id === me.id && ' (you)'}</b><i className="ellip">{p.email}{p.seen ? ` · here ${since(p.seen)}` : ''}</i></span>
              {p.id !== me.id && <button className="btn ghost sm" disabled={!!busy} onClick={() => reset(p)}>Reset password</button>}
            </div>
          ))}
          {d.codes.map((c) => (
            <div className="shr-p" key={c.id}>
              <span className="cav shr-wait"><Icon name="KeyRound" size={14} /></span>
              <span className="set-nm"><b className="ellip">{c.note || 'Login code'}</b><i className="ellip">Code not used yet, works until {till(c.expires)}</i></span>
              <button className="btn ghost sm icon" disabled={!!busy} title="Cancel this code" aria-label={`Cancel the code for ${c.note || 'a login'}`} onClick={() => run(c.id, async () => { await api(`/api/cloud/codes/${c.id}`, { method: 'DELETE' }); await load(); }, 'Code cancelled')}><Icon name="X" size={14} /></button>
            </div>
          ))}
        </div>
        {made ? <><Code {...made} /><button className="btn ghost sm" onClick={() => setMade(null)}>Close</button></> : (
          <form className="shr-inv two" onSubmit={give}>
            <label className="set-f"><span>Give someone a login</span><input className="input" placeholder="Their name" value={who} onChange={(e) => setWho(e.target.value)} maxLength={80} /></label>
            <button className="btn sm" disabled={!!busy}><Spin on={busy === 'give'} name="KeyRound" />Get a code</button>
            <p className="lib-help">To share a space with them right away, invite them from the space instead. That code makes their login too.</p>
          </form>
        )}
      </div>}
    </section>
  );
}
