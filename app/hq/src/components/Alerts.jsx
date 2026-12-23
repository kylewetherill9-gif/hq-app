import { useEffect, useState } from 'react';
import { Icon, useToast } from './ui.jsx';
import { api, useLive } from '../lib/api.js';

// Phone alerts (server/push.js). Each device turns them on for itself; what they say is one choice for all of them.
const can = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const onIos = () => /iPhone|iPad/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
const deviceName = () => (/iPhone/i.test(navigator.userAgent) ? 'iPhone' : onIos() ? 'iPad' : /Android/i.test(navigator.userAgent) ? 'Android phone' : 'Computer');
const keyBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const MINE = 'hq-push-id'; // this device's own id, so its row can say "on" here
const mine = () => { try { return localStorage.getItem(MINE); } catch { return null; } };
const keep = (id) => { try { if (id) localStorage.setItem(MINE, id); else localStorage.removeItem(MINE); } catch { /* private window */ } };
const subNow = async () => (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription();

// Whether to offer them on this device: it's an iPhone or iPad that can, and nobody has answered yet.
export const canOffer = () => can() && onIos() && Notification.permission === 'default';

async function turnOn(key) {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Alerts are blocked on this device. Allow them in Settings, Notifications, HQ.');
  await navigator.serviceWorker.register('/sw.js');
  const reg = await navigator.serviceWorker.ready;
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  keep((await api('/api/push', { method: 'POST', body: { sub: sub.toJSON(), name: deviceName() } })).id);
}

// On every open: a tap on an alert lands on its post, and a device whose address changed tells HQ the new one.
export function startAlerts() {
  if (!can()) return;
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.hqOpen) location.hash = e.data.hqOpen; });
  if (!mine() || Notification.permission !== 'granted') return;
  (async () => {
    const sub = await subNow();
    if (sub) keep((await api('/api/push', { method: 'POST', body: { sub: sub.toJSON(), name: deviceName() } })).id);
  })().catch(() => {});
}

export default function Alerts() {
  const toast = useToast();
  const { data, reload } = useLive('/api/push');
  const [busy, setBusy] = useState(false);
  const [id, setId] = useState(mine);
  useEffect(() => { if (data && !busy && id && !data.devices.some((d) => d.id === id)) { keep(null); setId(null); } }, [data, id, busy]);
  if (!data) return null;
  const here = data.devices.find((d) => d.id === id);
  const others = data.devices.filter((d) => d.id !== id);
  const run = async (fn, done) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); await reload(); setId(mine()); if (done) toast(done); } catch (e) { toast(e.message, 'err'); await reload(); } finally { setBusy(false); }
  };
  const set = (patch) => run(() => api('/api/push', { method: 'PATCH', body: patch }));
  const off = () => run(async () => {
    await (await subNow())?.unsubscribe();
    await api(`/api/push/${id}`, { method: 'DELETE' });
    keep(null);
  }, 'Alerts are off on this device');
  const how = can() && Notification.permission !== 'denied' ? null : can() && onIos() ? 'Blocked on this device. Allow them in Settings, Notifications, HQ.'
    : onIos() ? 'In Safari, tap Share, then Add to Home Screen. Open HQ from there and come back here.' : 'Turn these on from HQ on your iPhone.';
  const says = here ? `On for this ${here.name}${others.length ? ` and ${others.length} more` : ''}`
    : others.length ? `On for ${others.map((d) => d.name).join(', ')}` : how || 'HQ can tell you when a post goes live or needs you';
  const row = (k, title, sub) => (
    <button className="set-row al-row" role="switch" aria-checked={data.prefs[k]} disabled={busy} onClick={() => set({ [k]: !data.prefs[k] })}>
      <span className="set-l"><b>{title}</b><span>{sub}</span></span><span className={`switch ${data.prefs[k] ? 'on' : ''}`} />
    </button>
  );
  return (
    <section className="card pad al">
      <div className="set-row">
        <div className="set-l"><b>Phone alerts</b><span>{says}</span></div>
        {here ? (
          <div className="set-acts">
            <button className="btn sm" disabled={busy} onClick={() => run(() => api(`/api/push/${id}/test`, { method: 'POST' }), 'Sent. It shows in a few seconds')}>Try it</button>
            <button className="btn ghost sm" disabled={busy} onClick={off}>Turn off</button>
          </div>
        ) : !how && <button className="btn primary sm" disabled={busy} onClick={() => run(() => turnOn(data.key), 'Alerts are on')}><Icon name={busy ? 'Loader' : 'Bell'} size={14} className={busy ? 'spin' : ''} />Turn on</button>}
      </div>
      {here?.error && <p className="al-err"><Icon name="CircleAlert" size={14} />The last alert didn’t go out: {here.error}</p>}
      {data.devices.length > 0 && <>
        {row('posts', 'Posts', 'When one goes live, is yours to post, or didn’t go out')}
        {row('morning', 'Morning plan', 'What to film, what goes out and what needs your OK')}
        {data.prefs.morning && <label className="set-row al-row"><span className="set-l"><b>Morning plan time</b></span><input key={data.prefs.at} className="input" type="time" defaultValue={data.prefs.at} onBlur={(e) => { if (!e.target.value) e.target.value = data.prefs.at; else if (e.target.value !== data.prefs.at) set({ at: e.target.value }); }} /></label>}
      </>}
    </section>
  );
}
