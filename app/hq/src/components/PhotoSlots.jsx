// Slides HQ drew that wait for the owner's own picture (meta.photoWanted): what to photograph on each. Tap one to add its
// photo, or add them all at once: they fill the waiting slides in the order they were picked.
import { useRef, useState } from 'react';
import { Icon, useToast } from './ui.jsx';
import '../styles/trend.css';

const nameOf = (m) => (m?.path || '').split('/').pop().replace(/\.[^.]+$/, '');
export const photoSlots = (item) => (item.media || []).map((m, i) => ({ i, text: item.meta?.photoWanted?.[nameOf(m)] })).filter((w) => w.text);

export default function PhotoSlots({ item, reload, onSlide, disabled }) {
  const toast = useToast();
  const [busy, setBusy] = useState(null); // the slide being filled
  const pickFile = useRef(null), slots = useRef([]);
  const want = photoSlots(item);
  const add = async (files) => {
    const todo = slots.current.slice(0, files.length);
    let n = 0;
    try {
      for (const i of todo) {
        setBusy(i);
        const file = files[n];
        const r = await fetch(`/api/items/${item.id}/slides/${i}/photo`, { method: 'POST', headers: { 'X-Filename': encodeURIComponent(file.name) }, body: file });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || j.error) throw new Error(j.error || 'The photo didn’t arrive. Try again');
        n++;
        onSlide?.(i);
        await reload();
      }
      if (n) toast(n === 1 ? `Your photo is on slide ${todo[0] + 1}` : `${n} photos are on their slides`);
    } catch (e) { toast(n ? `${n} of ${todo.length} are in. ${e.message}` : e.message, 'err'); }
    setBusy(null);
  };
  const ask = (list) => { slots.current = list; pickFile.current.multiple = list.length > 1; pickFile.current.value = ''; pickFile.current.click(); };
  if (!want.length) return null;
  const off = busy !== null || disabled;
  return (
    <div className="ps">
      <div className="ps-h">
        <b>{want.length === 1 ? 'One slide needs' : `${want.length} slides need`} your photo</b>
        {want.length > 1 && <button className="btn sm" disabled={off} onClick={() => ask(want.map((w) => w.i))} title="They go on in the order you pick them"><Icon name="Images" size={14} />Add all, in order</button>}
      </div>
      {want.map((w) => (
        <button key={w.i} className="ps-row" disabled={off} onClick={() => ask([w.i])} aria-label={`Add the photo for slide ${w.i + 1}`}>
          <span className="ps-n mono">{w.i + 1}</span><span className="ps-t">{w.text}</span>
          <Icon name={busy === w.i ? 'Loader' : 'ImagePlus'} size={16} className={busy === w.i ? 'spin' : ''} />
        </button>
      ))}
      <input ref={pickFile} type="file" accept="image/*" hidden onChange={(e) => add([...e.target.files])} />
    </div>
  );
}
