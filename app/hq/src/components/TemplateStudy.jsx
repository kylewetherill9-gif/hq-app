// A card made from a trending post (server/trendcopy.js), at the top of the post editor: how far Claude is, then what the
// original does (its pictures, exact words, layout, letters, colors, pace) next to what was kept, and the photos the slides
// still wait for. Cards from before HQ looked at the real post get "Copy the original".
import { useState } from 'react';
import { Icon, useToast } from './ui.jsx';
import { api } from '../lib/api.js';
import PhotoSlots from './PhotoSlots.jsx';
import '../styles/trend.css';

const SEEN = { some: 'Some of its slides couldn’t be fetched, so this is from the rest.', cover: 'Only its first picture could be fetched, so this is from that and the caption.' };

export default function TemplateStudy({ item, reload, onClose, onSlide }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(null);
  const [noPic, setNoPic] = useState(null);
  const t = item.meta?.trendcopy, ref = item.meta?.ref || item.meta?.copiedFrom;
  if (!ref?.code) return null;
  const o = t?.original, running = t?.status === 'running', failed = t?.status === 'error';
  const locked = ['approved', 'scheduled', 'publishing', 'published'].includes(item.stage);
  const x = ref.x || (ref.multiple ? `${ref.multiple}x usual` : '');

  const send = async (key, path, done) => {
    setBusy(key);
    try { await api(`/api/items/${item.id}/${path}`, { method: 'POST', body: {} }); if (done) toast(done); await reload(); } catch (e) { toast(e.message, 'err'); }
    setBusy(null);
  };
  const rows = o ? [['Layout', o.layout], ['Letters', o.letters], ['Picture', o.imagery], ['Pace', o.pace], ['Text style', t.reel && [t.reel.text, t.reel.place, t.reel.font].filter(Boolean).join(', ')], ['Cuts', t.reel?.cuts], ['Sound', t.reel?.sound]].filter(([, v]) => v) : [];

  return (
    <section className="ts">
      <div className="ts-h">
        <a className="ts-ref" href={`#/swipe?post=${ref.code}`} onClick={onClose} title="Open the original in Trending">
          {ref.thumb && noPic !== ref.thumb ? <img src={ref.thumb} alt="" onError={() => setNoPic(ref.thumb)} /> : <Icon name="TrendingUp" size={16} />}
          <span><b>{o || running ? 'Copied from' : 'From Trending'}</b><i>@{ref.username}{x ? ` · ${x}` : ''}</i></span>
        </a>
        {!running && !locked && (
          <button className={o ? 'btn ghost sm' : 'btn sm'} disabled={!!busy} onClick={() => send('study', 'trendcopy')}
            title={o ? 'Look at the original again and make a new version. You can put this one back' : 'Claude looks at the real post and makes the same idea for you'}>
            <Icon name={busy === 'study' ? 'Loader' : o || failed ? 'RotateCcw' : 'Copy'} size={14} className={busy === 'study' ? 'spin' : ''} />{failed ? 'Try again' : o ? 'New version' : 'Copy the original'}
          </button>
        )}
      </div>

      {running && (
        <div className="ts-run" role="status">
          <div className="ts-bar"><i style={{ width: `${Math.round((((t.n || 1) - 0.5) / (t.of || 3)) * 100)}%` }} /></div>
          <span><Icon name="Loader" size={14} className="spin" />{t.step}</span><em>Step {t.n} of {t.of} · about 1 to 2 minutes</em>
        </div>
      )}
      {failed && <p className="ts-err"><Icon name="TriangleAlert" size={14} />{t.error}</p>}

      {!running && <PhotoSlots item={item} reload={reload} onSlide={onSlide} disabled={!!busy || locked} />}

      {o && !running && <>
        <p className="ts-idea">{o.idea}</p>
        {t.ours?.same && <p className="ts-same"><b>What yours keeps</b>{t.ours.same}</p>}
        {item.kind === 'reel' && t.ours?.shoot && <p className="ts-same"><b>What to film</b>{t.ours.shoot}</p>}
        <div className="ts-more">
          <button className="btn ghost sm" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={14} />{open ? 'Hide the original' : 'What the original does'}</button>
          {t.prev && !locked && <button className="btn ghost sm" disabled={!!busy} onClick={() => send('undo', 'trendcopy/undo', 'Put back')}><Icon name="Undo2" size={14} />Put back the last version</button>}
        </div>
        {open && (
          <div className="ts-full">
            {t.pics?.length > 0 && <div className="ts-pics">{t.pics.map((p, i) => <img key={p} src={p} alt={`Original, slide ${i + 1}`} loading="lazy" onError={(e) => e.currentTarget.remove()} />)}</div>}
            {o.words?.length > 0 && <dl className="ts-words">{o.words.map((w, i) => <div key={i}><dt>{w.at}</dt><dd>{w.text}</dd></div>)}</dl>}
            <dl className="ts-look">
              {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
              {o.colors?.length > 0 && <div><dt>Colors</dt><dd className="ts-cols">{o.colors.map((c) => <i key={c} style={{ background: c }} title={c} />)}</dd></div>}
            </dl>
            {(SEEN[t.seen] || o.unsure) && <p className="ts-note">{[SEEN[t.seen], o.unsure].filter(Boolean).join(' ')}</p>}
          </div>
        )}
      </>}
    </section>
  );
}
