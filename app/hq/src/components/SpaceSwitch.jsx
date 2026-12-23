import { useCallback, useEffect, useState } from 'react';
import { Pick } from './ui.jsx';
import { useNarrow } from '../lib/api.js';
import { houseSlug } from '../lib/config.js';

// Spaces: Business = your own account (house in hq.config.json). Personal = the folder clients/personal, if you have one.
// Every other folder in clients/ is a space under its own name. localStorage 'hq-space' = 'all' | slug.
// Every SpaceSwitch and useSpace() on screen stays in step through one window event.
const KEY = 'hq-space';
const EVT = 'hq-space';
export const PERSONAL = 'personal';
const read = () => { try { return localStorage.getItem(KEY) || 'all'; } catch { return 'all'; } };

export function useSpace() {
  const [space, set] = useState(read);
  useEffect(() => {
    const f = () => set(read());
    window.addEventListener(EVT, f);
    window.addEventListener('storage', f);
    return () => { window.removeEventListener(EVT, f); window.removeEventListener('storage', f); };
  }, []);
  const setSpace = useCallback((v) => {
    try { localStorage.setItem(KEY, v || 'all'); } catch {}
    window.dispatchEvent(new Event(EVT));
  }, []);
  return [space, setSpace];
}

// Your own account first, then Personal, then everyone else by name.
export function spaces(clients) {
  const list = clients || [], house = list.find((c) => c.house);
  return [
    { id: house?.slug || houseSlug(), label: 'Business', name: house?.name || 'Business' },
    ...list.filter((c) => !c.house).sort((a, b) => (b.slug === PERSONAL) - (a.slug === PERSONAL))
      .map((c) => ({ id: c.slug, label: c.slug === PERSONAL ? 'Personal' : c.name, name: c.name })),
  ];
}
// "Business", "Personal", or the client's name for any other slug.
export function spaceLabel(slug, clients) {
  const s = spaces(clients).find((x) => x.id === slug);
  return s ? s.label : (clients || []).find((c) => c.slug === slug)?.name || slug || '';
}

export default function SpaceSwitch({ clients, value, onChange }) {
  const [own, setOwn] = useSpace();
  const space = value ?? own;
  const set = onChange || setOwn;
  const narrow = useNarrow('(max-width: 720px)'), many = spaces(clients).length > 3; // more than fit in a row: a menu
  if (narrow || many) return <Pick label="Space" value={space} onChange={set} options={[['all', 'All spaces'], ...spaces(clients).map((s) => [s.id, s.label])]} />;
  return (
    <div className="seg" role="group" aria-label="Space">
      <button className={space === 'all' ? 'on' : ''} onClick={() => set('all')}>All</button>
      {spaces(clients).map((s) => (
        <button key={s.id} className={space === s.id ? 'on' : ''} title={s.name} onClick={() => set(s.id)}>{s.label}</button>
      ))}
    </div>
  );
}
