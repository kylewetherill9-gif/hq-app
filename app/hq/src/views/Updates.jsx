import { useState } from 'react';
import { Icon, Loading, useToast, CopyBtn } from '../components/ui.jsx';
import { api, useLive, since } from '../lib/api.js';
import { appName } from '../lib/config.js';

// Settings → Software Update (server/update.js does the looking, scripts/update.mjs the installing). While it installs, HQ
// restarts; the window waits for it and reloads itself when the new version answers (api.js "hello").
const Notes = ({ r }) => <ul className="up-notes">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>;
const day = (d) => new Date(`${d}T12:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

export default function Updates() {
  const toast = useToast();
  const { data: s, error, reload } = useLive('/api/update');
  const [busy, setBusy] = useState(null);
  const [old, setOld] = useState(false);
  if (!s) return <section className="card pad"><Loading error={error} retry={reload} /></section>;
  const run = async (what, fn) => { setBusy(what); try { await fn(); await reload(); } catch (e) { toast(e.message, 'err'); } setBusy(null); };
  const running = s.status === 'running' || busy === 'install', next = s.latest;
  const look = () => run('look', () => api('/api/update/check', { method: 'POST' }));
  const install = () => run('install', () => api('/api/update', { method: 'POST' }));
  const looking = s.looking || busy === 'look';
  const patch = s.done?.patch;

  return (
    <>
      <section className="card pad" aria-live="polite">
        <div className="set-row">
          <div className="up-now">
            <span className={`up-ic ${next || running ? 'new' : ''}`}><Icon name={running ? 'Loader' : next ? 'Download' : 'CircleCheck'} size={22} className={running ? 'spin' : ''} /></span>
            <div className="set-l">
              <b>{running ? 'Updating' : next ? `${appName()} ${next.version} for ${s.system} is ready` : `${appName()} is up to date`}</b>
              <span>{running ? `${s.step || 'Starting'}. This takes a few minutes. ${appName()} closes and opens again by itself.`
                : next ? `You have ${s.version}. Your posts, clients and settings stay as they are.`
                  : `Version ${s.version}${s.checkedAt ? `, checked ${since(s.checkedAt)}` : ''}`}</span>
            </div>
          </div>
          {!running && <div className="set-acts">
            <button className={`btn sm ${next ? 'ghost' : ''}`} disabled={looking} onClick={look}><Icon name={looking ? 'Loader' : 'RefreshCw'} size={14} className={looking ? 'spin' : ''} />Check now</button>
            {next && <button className="btn primary sm" disabled={!!busy} onClick={install}><Icon name="Download" size={14} />Update now</button>}
          </div>}
        </div>
        {!s.clone && <p className="up-say warn">This copy was downloaded as a folder, so it can’t update itself. Ask whoever gave you {appName()} for the setup link.</p>}
        {s.failure && !running && <p className="up-say warn"><b>The last update didn’t go in.</b> {appName()} is as it was. {s.failure}</p>}
        {s.lookError && !running && <p className="up-say">Couldn’t look for a new version: {s.lookError}</p>}
        {s.done && !next && !running && <p className="up-say good">Updated {since(s.done.at)}.</p>}
        {s.done?.clashed?.length > 0 && <div className="up-say warn">
          <b>You had changed parts of {appName()} that this version changes too.</b> Where both changed the same lines, the new version’s are in place ({s.done.clashed.join(', ')}). Your own are kept in a file, so Claude can put them back.
          {patch && <CopyBtn className="btn sm" get={`My HQ was updated and some of my own changes to its code were set aside in ${patch}. Look at that file, put my changes back so they work with the new version, then run hq restart.`}>Copy a message for Claude</CopyBtn>}
        </div>}
        {next && next.releases.map((r) => <div className="up-rel" key={r.version}><b>{r.title}</b><span>{r.version} · {day(r.date)}</span><Notes r={r} /></div>)}
      </section>

      <section className="card pad">
        <button className="set-row up-auto" role="switch" aria-checked={s.auto} disabled={!s.clone} onClick={() => run('auto', () => api('/api/update', { method: 'PATCH', body: { auto: !s.auto } }))}>
          <span className="set-l"><b>Update by itself</b><span>Installs new versions between 2 and 5 at night, or once {appName()} has been closed for 20 minutes.</span></span>
          <span className={`switch ${s.auto ? 'on' : ''}`} />
        </button>
      </section>

      {s.history.length > 0 && <section className="card pad">
        <div className="set-row">
          <div className="set-l"><b>What’s new</b><span>What changed in each version you have.</span></div>
          <button className="btn ghost sm" aria-expanded={old} onClick={() => setOld(!old)}>{old ? 'Hide' : 'Show'}</button>
        </div>
        {old && s.history.map((r) => <div className="up-rel" key={r.version}><b>{r.title}</b><span>{r.version} · {day(r.date)}</span><Notes r={r} /></div>)}
      </section>}
    </>
  );
}
