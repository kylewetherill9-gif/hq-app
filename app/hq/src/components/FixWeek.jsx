import { useEffect, useMemo, useState } from 'react';
import { Icon, Loading, useToast } from './ui.jsx';
import { KINDS } from '../lib/meta.js';
import { api, coverOf, niceTitle, thumbSrc } from '../lib/api.js';
import { spaceLabel } from './SpaceSwitch.jsx';

// "Fix the week": the posts that can't go out on their day, and a plan for each (server/plan.js catchUp). Every move shows
// where it was and where it goes, any of them can be unticked, and nothing changes until the button is pressed.
const dayOf = (iso) => new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const timeOf = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

export function useCatchUp(items) {
  const [plan, setPlan] = useState(null);
  // The posts decide the plan, so it is asked again whenever one of them moves, gets its video or changes stage.
  const key = useMemo(() => (items || []).map((i) => `${i.id}${i.scheduled_at}${i.stage}${i.media?.length || 0}`).join(), [items]);
  const load = () => api('/api/plan/catchup').then(setPlan).catch(() => setPlan({ groups: [], keep: [], count: 0 }));
  useEffect(() => { if (items) load(); }, [key]);
  return [plan, load];
}

function Face({ post }) {
  const src = thumbSrc(coverOf(post));
  return <span className="fx-pic">{src ? <img src={src} alt="" loading="lazy" /> : <Icon name={KINDS[post.kind]?.icon || 'Image'} size={16} />}</span>;
}

export default function FixWeek({ plan, clients, openItem, onClose, onDone }) {
  const [off, setOff] = useState(() => new Set()); // the ones unticked
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => {
    const k = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const groups = plan?.groups || [], keep = plan?.keep || [];
  const picked = groups.filter((g) => !off.has(g.id));
  const moves = picked.flatMap((g) => g.moves);
  const flip = (id) => setOff((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const go = async () => {
    if (busy || !moves.length) return;
    setBusy(true);
    try {
      const send = moves.map((m) => ({ id: m.id, from: m.from, to: m.to, film: m.film || null }));
      const r = await api('/api/plan/catchup', { method: 'POST', body: { moves: send } });
      const undo = send.map((m) => ({ ...m, from: m.to, to: m.from, added: (r.added || []).includes(m.id) }));
      toast(`Moved ${send.length} post${send.length === 1 ? '' : 's'}`, 'ok', { label: 'Undo', run: () => api('/api/plan/catchup', { method: 'POST', body: { moves: undo, undo: true } }).then(() => { toast('Back on their old days'); onDone?.(); }).catch((e) => toast(e.message, 'err')) });
      onDone?.();
      onClose();
    } catch (e) { toast(e.message, 'err'); setBusy(false); onDone?.(); }
  };
  const slugs = [...new Set([...groups, ...keep].map((x) => x.client))];

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal fx" role="dialog" aria-label="Fix the week">
        <div className="fx-h">
          <div className="grow"><h2>Fix the week</h2><p>Finished posts take the days that have nothing ready. Untick any you don’t want.</p></div>
          <button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="X" size={18} /></button>
        </div>
        <div className="fx-body">
          {!plan && <Loading />}
          {plan && !slugs.length && <p className="fx-none"><Icon name="CircleCheck" size={18} color="var(--good)" />Every post can make its day.</p>}
          {slugs.map((s) => (
            <section key={s}>
              <h3>{spaceLabel(s, clients)}</h3>
              {groups.filter((g) => g.client === s).map((g) => (
                <label key={g.id} className={`fx-row ${off.has(g.id) ? 'off' : ''}`}>
                  <input type="checkbox" checked={!off.has(g.id)} onChange={() => flip(g.id)} aria-label={`Move ${g.moves.map(niceTitle).join(' and ')}`} />
                  <span className="fx-moves">
                    {g.moves.map((m) => (
                      <span key={m.id} className="fx-move">
                        <Face post={m} />
                        <span className="fx-tx">
                          <b>{niceTitle(m)}</b>
                          <span className="fx-when"><s>{dayOf(m.from)}</s><Icon name="ArrowRight" size={13} /><em>{dayOf(m.to)}, {timeOf(m.to)}</em></span>
                          <span className="fx-why">{m.why}</span>
                        </span>
                      </span>
                    ))}
                  </span>
                </label>
              ))}
              {keep.filter((k) => k.client === s).map((k) => (
                <div key={k.id} className="fx-row keep">
                  <span className="fx-move">
                    <Face post={k} />
                    <span className="fx-tx">
                      <b>{niceTitle(k)}</b>
                      <span className="fx-why">{dayOf(k.at)}{k.off ? ', a day off' : ''}. Its words fit that date, so it stays.</span>
                    </span>
                    {k.kind === 'reel' ? <a className="btn sm" href={`#/film?film=${k.id}`} onClick={onClose}><Icon name="Video" size={14} />Film it</a>
                      : <button className="btn sm" onClick={() => { onClose(); openItem(k.id); }}>Open</button>}
                  </span>
                </div>
              ))}
            </section>
          ))}
        </div>
        {groups.length > 0 && (
          <div className="fx-f">
            <span>Only the days change. You still approve each post.</span>
            <button className="btn primary" disabled={busy || !moves.length} onClick={go}>{busy && <Icon name="Loader" size={16} className="spin" />}Move {moves.length} post{moves.length === 1 ? '' : 's'}</button>
          </div>
        )}
      </div>
    </>
  );
}
