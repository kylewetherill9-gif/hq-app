// "First cut" on a filmed reel: HQ picks the best takes, cuts them to the script and adds the words (server/firstcut.js).
// One line that says where it stands, with the one thing to do about it. onWatch opens the post big, where the new
// version plays next to Apply and Discard.
import { useState } from 'react';
import { Icon, useToast } from './ui.jsx';
import { api } from '../lib/api.js';
import { cutState, newVersion } from '../lib/cut.js';

const secs = (n) => `${Math.floor(n / 60)}:${String(Math.round(n % 60)).padStart(2, '0')}`;

export default function FirstCut({ item, reload, onWatch }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const state = cutState(item);
  if (!state) return null;
  const a = item.meta?.assist?.video;
  const make = async () => {
    setBusy(true);
    try { await api(`/api/items/${item.id}/first-cut`, { method: 'POST', body: {} }); await reload?.(); } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  const missing = (item.meta?.firstCut?.wait || []).filter((c) => !(item.media || []).some((m) => m.clip === c)).length;
  const say = {
    can: ['Scissors', 'First cut', 'HQ picks your best takes, follows the script, and adds the headline and captions. You watch it before anything changes.'],
    waiting: ['Clock', 'First cut is next', missing ? `Waiting for ${missing} ${missing === 1 ? 'clip' : 'clips'} to arrive` : 'It starts when the one before it is done'],
    running: ['Loader', 'Making the first cut', `${a?.step || 'Starting'}${a?.progress != null ? `, ${a.progress}%` : ''}`],
    ready: ['CircleCheck', 'First cut is ready', `${newVersion(item) ? secs(newVersion(item).total) : ''} long. Nothing changes until you apply it.`],
    error: ['CircleX', 'The first cut didn’t work', a?.error],
  }[state];
  return (
    <div className={`fcut ${state}`} role="status">
      <Icon name={say[0]} size={18} className={state === 'running' ? 'spin' : ''} />
      <span className="tx"><b>{say[1]}</b><i>{say[2]}</i></span>
      {state === 'can' && <button className="btn sm" onClick={make} disabled={busy}>Make it</button>}
      {state === 'waiting' && missing > 0 && (item.media || []).some((m) => m.type === 'video') && <button className="btn sm" onClick={make} disabled={busy} title="Use the clips that are here">Start now</button>}
      {state === 'running' && <button className="btn sm ghost" onClick={() => api(`/api/items/${item.id}/assist/stop`, { method: 'POST', body: { kind: 'video' } }).then(() => reload?.()).catch((e) => toast(e.message, 'err'))}>Stop</button>}
      {state === 'error' && <button className="btn sm" onClick={make} disabled={busy}>Try again</button>}
      {state === 'ready' && onWatch && <button className="btn sm primary" onClick={() => onWatch(item.id)}><Icon name="Play" size={14} />Watch</button>}
    </div>
  );
}
