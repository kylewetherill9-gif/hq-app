import { useEffect, useState } from 'react';
import { Icon, useToast } from './ui.jsx';
import { api, useLive } from '../lib/api.js';
import { appName } from '../lib/config.js';

// "Software Update available", bottom left: opening HQ looks for a new version, and says so until you update or press
// Later (then it waits until HQ is opened again, or a day). The version is the one for this computer: Mac or Windows.
const KEY = 'hq:update-later', DAY = 864e5;
const later = () => { try { return JSON.parse(sessionStorage.getItem(KEY)) || {}; } catch { return {}; } };

export default function UpdatePop({ here }) {
  const toast = useToast();
  const { data: s, reload } = useLive('/api/update');
  const [put, setPut] = useState(later);
  const [busy, setBusy] = useState(false);
  const known = !!s;
  useEffect(() => { // once per opening; the server looks by itself every 3 hours after that
    if (known && s.clone && !(Date.now() - Date.parse(s.checkedAt) < 10 * 60e3)) api('/api/update/check', { method: 'POST' }).then(reload, () => {});
  }, [known]);
  const next = s?.latest;
  // On the Software Update screen itself, while it installs, or after one that failed (the screen says why): no pop-up.
  if (!next || here || s.status === 'running' || s.failure || (put.version === next.version && Date.now() - put.at < DAY)) return null;
  const wait = () => { const v = { version: next.version, at: Date.now() }; try { sessionStorage.setItem(KEY, JSON.stringify(v)); } catch { /* private window */ } setPut(v); };
  const install = async () => {
    setBusy(true);
    try { await api('/api/update', { method: 'POST' }); location.hash = '#/settings/update'; } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  return (
    <section className="upop" role="status" aria-label="Software Update available">
      <a className="upop-t" href="#/settings/update">
        <span className="up-ic new"><Icon name="Download" size={20} /></span>
        <span><b>Software Update available</b><span>{appName()} {next.version} for {s.system}: {next.releases[0].title}</span></span>
      </a>
      <div className="upop-a">
        <button className="btn ghost sm" onClick={wait}>Later</button>
        <button className="btn primary sm" disabled={busy} onClick={install}>Update now</button>
      </div>
    </section>
  );
}
