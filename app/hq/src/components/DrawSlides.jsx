// "Draw the slides": a carousel's script becomes slides in the space's own look (server/drawslides.js), under the media in
// the post editor. The slides land on the card, where they can be drawn again with a note, edited, or taken off.
import { useState } from 'react';
import { Icon, useToast } from './ui.jsx';
import { api } from '../lib/api.js';
import { cookLocked } from '../lib/platforms.js';
import PhotoSlots from './PhotoSlots.jsx';
import '../styles/trend.css';

export default function DrawSlides({ item, reload, onSlide, claudeOk }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState('');
  const d = item.meta?.drawn, media = item.media || [], running = d?.status === 'running';
  const mine = media.length > 0 && !!d?.folder && media.every((m) => m.path?.startsWith(`${d.folder}/`));
  const open = ['idea', 'script', 'produce', 'review'].includes(item.stage) && !cookLocked(item);
  if (!['carousel', 'post'].includes(item.kind) || !(running || mine || (!media.length && open && item.script?.trim() && claudeOk))) return null;
  const send = async (key, path, body, done) => {
    setBusy(key);
    try { await api(`/api/items/${item.id}/slides/${path}`, { method: 'POST', body }); if (done) toast(done); setNote(''); await reload(); } catch (e) { toast(e.message, 'err'); }
    setBusy(null);
  };
  const draw = () => send('draw', 'draw', { note });
  const what = item.kind === 'post' ? 'picture' : 'slides';
  return (
    <section className="ts dw">
      {running ? (
        <div className="ts-run" role="status">
          <div className="ts-bar"><i style={{ width: `${Math.round((((d.n || 1) - 0.5) / (d.of || 2)) * 100)}%` }} /></div>
          <span><Icon name="Loader" size={14} className="spin" />{d.step}</span><em>Step {d.n} of {d.of} · about a minute</em>
        </div>
      ) : <>
        {d?.status === 'error' && <p className="ts-err"><Icon name="TriangleAlert" size={14} />{d.error}</p>}
        {mine && <PhotoSlots item={item} reload={reload} onSlide={onSlide} disabled={!!busy || !open} />}
        {open && claudeOk && <>
          {!mine && <p className="ts-note">Claude can draw the {what} from your script, in this space’s look. Nothing goes out until you approve it.</p>}
          <div className="dw-row">
            <input className="input" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !busy) draw(); }}
              placeholder={mine ? 'What to change' : 'Note (optional)'} aria-label="Note for Claude" />
            <button className={mine ? 'btn' : 'btn primary'} onClick={draw} disabled={!!busy}><Icon name={busy === 'draw' ? 'Loader' : 'Sparkles'} size={14} className={busy === 'draw' ? 'spin' : ''} />{mine ? 'Draw again' : d?.status === 'error' ? 'Try again' : `Draw the ${what}`}</button>
          </div>
        </>}
        {open && mine && d.prev && (
          <button className="btn ghost sm dw-undo" disabled={!!busy} onClick={() => send('undo', 'draw/undo', {}, d.prev.media?.length ? 'The last ones are back' : 'Taken off')}>
            <Icon name="Undo2" size={14} />{d.prev.media?.length ? 'Put the last ones back' : `Take the ${what} off`}</button>
        )}
      </>}
    </section>
  );
}
