// Film mode: every reel that still needs filming, grouped by where you film it, then one reel at a time, full screen.
// On the phone the words scroll next to the lens while it records. A kept take goes straight onto the post.
// Nothing here approves, schedules or posts. #/film?day=2026-12-27&ids=a,b shows one film day's posts (the Planner's link),
// ?film=<post id> opens one reel.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, Empty, Loading, useToast } from '../components/ui.jsx';
import { useLive, freshen, niceTitle, dur, thumbSrc } from '../lib/api.js';
import { wordsIn } from '../lib/platformRules.js';
import { readScript, placeOf, needsFilming, sendClip, holdTake, keepTake, dropClip, retryClips, useClips, markFilmed, markedHere } from '../lib/film.js';
import FirstCut from '../components/FirstCut.jsx';
import { cutState } from '../lib/cut.js';
import SpaceSwitch, { useSpace, spaceLabel } from '../components/SpaceSwitch.jsx';
import '../styles/film.css';
import { useBack } from '../lib/back.js';

const phone = () => /iPhone|iPad|Android/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
const MIME = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4'];
const mime = () => (typeof MediaRecorder === 'undefined' ? null : MIME.find((m) => MediaRecorder.isTypeSupported(m)) || null);
// The camera with the words is for the phone. (The Mac app has no camera permission, and nobody films a reel on it.)
const canRecord = () => !!(phone() && window.isSecureContext && navigator.mediaDevices?.getUserMedia && mime());
const day = (iso) => new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const clipName = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return `take-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.mp4`; };

export default function Film({ clients, editItem, openItem, query }) {
  const { data: items, error, reload } = useLive('/api/items');
  const [space] = useSpace();
  const [span, setSpan] = useState(null); // 'week' | 'all'
  const [run, setRun] = useState(null); // { ids, at }
  const [done, setDone] = useState(markedHere); // filmed in this sitting (or with no connection): they stay on the list, ticked
  const qday = /^\d{4}-\d\d-\d\d$/.test(query?.get('day') || '') ? query.get('day') : null;
  const want = query?.get('film');

  const reels = useMemo(() => (items || []).filter((i) => (needsFilming(i) || done.includes(i.id)) && (qday || space === 'all' || i.client === space))
    .map((i) => { const sc = readScript(i.script); return { i, sc, place: placeOf(sc) }; })
    .sort((a, b) => (Date.parse(a.i.scheduled_at) || 9e15) - (Date.parse(b.i.scheduled_at) || 9e15)), [items, space, done, qday]);
  const soon = reels.filter((r) => Date.parse(r.i.scheduled_at) < Date.now() + 7 * 864e5);
  const covers = qday ? (query.get('ids') || '').split(',') : null;
  const show = span || (soon.length ? 'week' : 'all');
  const list = covers ? reels.filter((r) => covers.includes(r.i.id)) : show === 'week' ? soon : reels;
  const groups = useMemo(() => { const m = new Map(); list.forEach((r) => m.set(r.place, [...(m.get(r.place) || []), r])); return [...m]; }, [list]);
  const left = list.filter((r) => !done.includes(r.i.id));
  const order = groups.flatMap(([, rs]) => rs).filter((r) => !done.includes(r.i.id)).map((r) => r.i.id);

  // A link from a post ("Film it"): straight to that reel, once.
  const opened = useRef(null);
  useEffect(() => { if (want && items && opened.current !== want) { opened.current = want; if (items.some((i) => i.id === want)) setRun({ ids: [want], at: 0 }); } }, [want, items]);

  if (!items) return <div className="page"><Loading error={error} retry={reload} /></div>;
  const start = (ids, id) => setRun({ ids, at: Math.max(0, ids.indexOf(id)) });
  const total = left.reduce((n, r) => n + (r.sc.secs || 30), 0);
  return (
    <div className="page">
      <div className="ph">
        <div><span className="eyebrow">{qday ? `Film day, ${day(`${qday}T12:00:00`)}` : 'Everything filmed in one spot, together'}</span><h1>Film</h1></div>
        <div className="acts">{qday ? <a className="btn" href="#/film">See every reel</a> : <SpaceSwitch clients={clients} />}</div>
      </div>
      <Sending />
      <Cuts items={items.filter((i) => space === 'all' || i.client === space)} openItem={openItem} reload={reload} />
      {!list.length ? <div className="card"><Empty icon="CircleCheck" title={qday ? 'Nothing left to film for this day' : 'Nothing left to film'} sub="Reels with a script and no video show up here." /></div> : <>
        <div className="fm-top">
          {!covers && soon.length > 0 && soon.length < reels.length && (
            <div className="seg" role="group" aria-label="Which reels">
              <button className={show === 'week' ? 'on' : ''} onClick={() => setSpan('week')}>Next 7 days</button>
              <button className={show === 'all' ? 'on' : ''} onClick={() => setSpan('all')}>All {reels.length}</button>
            </div>
          )}
          <span className="fm-sum grow">{left.length ? `${left.length} ${left.length === 1 ? 'reel' : 'reels'} to film, about ${Math.max(1, Math.round(total / 60))} min on camera` : 'All filmed'}</span>
          {left.length > 0 && <button className="btn primary" onClick={() => start(order, order[0])}><Icon name="Video" size={16} />Start filming</button>}
        </div>
        <div className="fm-groups">
          {groups.map(([place, rs]) => {
            const ids = rs.filter((r) => !done.includes(r.i.id)).map((r) => r.i.id);
            return (
              <section key={place} className="card fm-group">
                <div className="fm-gh"><h2>{place}</h2><span>{rs.length} {rs.length === 1 ? 'reel' : 'reels'}</span>
                  {ids.length > 1 && groups.length > 1 && <button className="btn sm" onClick={() => start(ids, ids[0])}>Film these</button>}
                </div>
                {rs.map(({ i, sc }) => {
                  const ok = done.includes(i.id);
                  return (
                    <button key={i.id} className={`fm-reel ${ok ? 'done' : ''}`} onClick={() => (ok ? editItem?.(i.id) : start(order, i.id))}>
                      <Icon name={ok ? 'CircleCheck' : 'Circle'} size={18} />
                      <span className="tx"><b>{niceTitle(i)}</b><i>{[ok ? 'Filmed' : i.scheduled_at ? `For ${day(i.scheduled_at)}` : 'No day yet', space === 'all' || qday ? spaceLabel(i.client, clients) : null].filter(Boolean).join(' · ')}</i></span>
                      {sc.secs > 0 && <span className="len">{sc.secs} s</span>}
                    </button>
                  );
                })}
              </section>
            );
          })}
        </div>
      </>}
      {run && createPortal(<FilmRun ids={run.ids} at={run.at} items={items} onGo={(at, from) => setRun((r) => (r && (from === undefined || r.at === from) ? { ...r, at } : r))} onDone={(id) => setDone((d) => [...new Set([...d, id])])}
        onClose={() => { setRun(null); reload(); if (want) history.replaceState(history.state, '', `${location.pathname}${location.search}#/film`); }} />, document.body)}
    </div>
  );
}

// Filmed reels on their way to a finished video: the first cut being made, or ready to watch.
function Cuts({ items, openItem, reload }) {
  const list = items.filter((i) => cutState(i)).sort((a, b) => (Date.parse(a.scheduled_at) || 9e15) - (Date.parse(b.scheduled_at) || 9e15));
  if (!list.length) return null;
  return (
    <section className="fm-cuts" aria-label="Filmed">
      <h2>Filmed</h2>
      {list.map((i) => (
        <div className="card fm-cut" key={i.id}>
          <button className="fm-cut-t" onClick={() => openItem?.(i.id)} aria-label={`Open ${niceTitle(i)}`}>
            {i.media?.find((m) => m.thumb) ? <img src={thumbSrc(i.media.find((m) => m.thumb).thumb)} alt="" loading="lazy" /> : <Icon name="Video" size={18} />}
            <b>{niceTitle(i)}</b>
          </button>
          <FirstCut item={i} reload={reload} onWatch={openItem} />
        </div>
      ))}
    </section>
  );
}

// Clips still leaving this device.
function Sending() {
  const every = useClips();
  const [look, setLook] = useState(null); // the take being watched
  const [sure, setSure] = useState(null); // throwing a clip away takes a second tap
  const held = every.filter((c) => c.state === 'take'), lost = every.filter((c) => c.gone || c.refused), clips = every.filter((c) => c.state !== 'take' && !c.gone && !c.refused);
  const seen = held.find((c) => c.id === look);
  useBack(seen, () => setLook(null));
  return <>
    {held.map((c) => (
      <div className="card fm-send" key={c.id}>
        <Icon name="Film" size={18} /><span>You filmed “{c.title}” and didn’t keep it yet. It’s safe on this device.</span>
        <div className="acts"><button className="btn sm" onClick={() => setLook(c.id)}>Watch it</button></div>
      </div>
    ))}
    {lost.map((c) => (
      <div className="card fm-send" key={c.id}>
        <Icon name="CloudOff" size={18} /><span>{c.gone ? `“${c.title}” was deleted, and its clip is still on this device. To send it, put the post back in Settings, Data.` : `HQ couldn’t take the clip for “${c.title}”. ${c.error} It’s still on this device.`}</span>
        <div className="acts"><button className="btn sm ghost" onClick={() => (sure === c.id ? dropClip(c.id) : setSure(c.id))}>{sure === c.id ? 'Delete the clip?' : 'Throw away'}</button>
        <button className="btn sm" disabled={c.state === 'sending' || c.state === 'waiting'} onClick={() => retryClips(true)}>Send again</button></div>
      </div>
    ))}
    {clips.length > 0 && <OnTheWay clips={clips} />}
    {seen && createPortal(<TakeCheck blob={seen.blob} no="Throw away" noIcon="Trash2" onNo={() => { dropClip(seen.id); setLook(null); }} onKeep={() => { keepTake(seen.id); setLook(null); }} onBack={() => setLook(null)} />, document.body)}
  </>;
}
// A take, full screen: keep it or not.
function TakeCheck({ blob, no, noIcon, onNo, onKeep, onBack }) {
  const url = useMemo(() => URL.createObjectURL(blob), [blob]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <div className="fr" role="dialog" aria-modal="true" aria-label="Check the take">
      <div className="fc-check"><video src={url} controls playsInline autoPlay loop /></div>
      <div className="fr-f">
        {onBack && <button className="btn icon" onClick={onBack} aria-label="Back"><Icon name="ChevronLeft" size={18} /></button>}
        <button className="btn" onClick={onNo}><Icon name={noIcon} size={18} />{no}</button>
        <button className="btn primary" onClick={onKeep}><Icon name="Check" size={18} />Keep it</button>
      </div>
    </div>
  );
}
function OnTheWay({ clips }) {
  const bad = clips.filter((c) => c.state === 'failed');
  const all = clips.reduce((n, c) => n + c.size, 0), sent = clips.reduce((n, c) => n + c.size * (c.sent || 0), 0);
  return (
    <div className="card fm-send" role="status">
      <Icon name={bad.length ? 'CloudOff' : 'Upload'} size={18} />
      <span>{bad.length ? `${clips.length} ${clips.length === 1 ? 'clip is' : 'clips are'} waiting on this device. ${bad[0].error}` : `Sending ${clips.length} ${clips.length === 1 ? 'clip' : 'clips'} to HQ`}</span>
      {bad.length ? <div className="acts"><button className="btn sm" onClick={() => retryClips(true)}>Send now</button></div> : <span className="bar"><i style={{ width: `${(sent / Math.max(1, all)) * 100}%` }} /></span>}
    </div>
  );
}

// ---------- one reel ----------
function FilmRun({ ids, at, items, onGo, onDone, onClose }) {
  useBack(true, onClose); // a take that's waiting stays on the Film page
  const toast = useToast();
  const id = ids[at];
  const item = items.find((i) => i.id === id);
  const sc = useMemo(() => readScript(item?.script), [item?.script]);
  const every = useClips(), clips = every.filter((c) => c.item === id && c.state !== 'take');
  const [cam, setCam] = useState(false);
  const [take, setTake] = useState(null); // { id, blob }: it's in this phone's storage from the start (lib/film.js holdTake)
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState({}); // takes kept per reel in this sitting (before the list catches up)
  const pick = useRef(null), shoot = useRef(null), body = useRef(null);
  const rec = canRecord(), onPhone = phone();
  useEffect(() => { setCam(false); body.current?.scrollTo(0, 0); }, [id]);
  // A new version of HQ waits until filming is over.
  useEffect(() => {
    window.__hqFilming = true;
    return () => { window.__hqFilming = false; setTimeout(freshen, 5000); };
  }, []);
  useEffect(() => {
    const k = (e) => { if (e.key !== 'Escape') return; e.stopPropagation(); if (take) return; if (cam) setCam(false); else onClose(); };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [cam, take, onClose]);
  // The phone's screen stays on while filming (where the browser can hold it).
  useEffect(() => {
    let lock = null, off = false;
    const hold = () => { if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').then((l) => { if (off) l.release(); else lock = l; }).catch(() => {}); };
    hold(); document.addEventListener('visibilitychange', hold);
    return () => { off = true; lock?.release?.().catch(() => {}); document.removeEventListener('visibilitychange', hold); };
  }, []);
  const going = useRef(0); going.current = every.filter((c) => c.state !== 'take' && !c.gone).length;
  if (!item) return null;

  const keep = (files) => {
    // iPhone names every camera clip "trim.….MOV" or "IMG_0001.MOV"; a name with the time keeps takes apart.
    for (const f of files) sendClip({ item: id, title: niceTitle(item), blob: f, name: f.name && !/^(trim\.|image\.|video\.)/i.test(f.name) ? f.name : clipName().replace(/mp4$/, /quicktime/.test(f.type) ? 'mov' : 'mp4') });
    setKept((k) => ({ ...k, [id]: (k[id] || 0) + files.length }));
  };
  const choose = (e) => {
    const all = [...e.target.files], ok = all.filter((f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v)$/i.test(f.name));
    e.target.value = '';
    if (ok.length) keep(ok); else if (all.length) toast('That isn’t a video', 'err');
  };
  const finish = async () => {
    setBusy(true);
    try {
      // HQ starts on the first cut once every clip kept for this reel has arrived.
      const wait = every.filter((c) => c.item === id && c.state !== 'take' && !c.gone).map((c) => c.id);
      const { cutting, later } = await markFilmed(id, wait);
      onDone(id);
      if (at + 1 < ids.length) onGo(at + 1, at);
      else {
        toast(later ? 'Filmed. The clips are safe on this phone and go to HQ when you’re connected' : going.current ? `Filmed. Keep HQ open until the clips are sent${cutting ? ', then the first cut starts' : ''}` : cutting ? 'Filmed. HQ is making the first cut' : ids.length > 1 ? 'All filmed. Every clip is on its post' : 'Filmed. The clip is on its post');
        onClose();
      }
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false);
  };
  const has = (item.media?.length || 0) + clips.length + (kept[id] || 0) > 0;

  if (take) return <TakeCheck blob={take.blob} no="Again" noIcon="RotateCcw" onNo={() => { dropClip(take.id); setTake(null); setCam(true); }}
    onKeep={() => { keepTake(take.id); setKept((k) => ({ ...k, [id]: (k[id] || 0) + 1 })); setTake(null); }} />;
  // left = the camera closed while it was still recording (a back swipe): what was filmed waits on the Film page.
  if (cam) return <Camera sc={sc} onTake={(blob, left) => { const tid = holdTake({ item: id, title: niceTitle(item), blob, name: clipName() }); if (!left) { setCam(false); setTake({ id: tid, blob }); } }} onClose={() => setCam(false)} />;

  const go = () => (rec && !sc.archive ? setCam(true) : onPhone && !sc.archive ? shoot.current.click() : pick.current.click());
  const choosing = sc.archive || !onPhone;
  return (
    <div className="fr" role="dialog" aria-modal="true" aria-label={`Film: ${niceTitle(item)}`}>
      <div className="fr-bar">
        <button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="X" size={20} /></button>
        <div className="mid"><b>{niceTitle(item)}</b><i>{[ids.length > 1 ? `${at + 1} of ${ids.length}` : placeOf(sc), sc.secs ? `about ${sc.secs} s` : null].filter(Boolean).join(' · ')}</i></div>
        {ids.length > 1 && <>
          <button className="btn ghost icon" disabled={at === 0} onClick={() => onGo(at - 1)} aria-label="Previous reel"><Icon name="ChevronLeft" size={20} /></button>
          <button className="btn ghost icon" disabled={at + 1 >= ids.length} onClick={() => onGo(at + 1)} aria-label="Next reel"><Icon name="ChevronRight" size={20} /></button>
        </>}
      </div>
      <div className="fr-b" ref={body}>
        <div className="fr-in" key={id}>
          {(item.media?.length > 0 || clips.length > 0) && <div className="fr-clips">
            {(item.media || []).map((m, n) => <div key={m.path + n} className="fr-clip">{m.thumb ? <img src={thumbSrc(m.thumb)} alt={`Clip ${n + 1}`} /> : <Icon name="Video" size={20} />}{m.duration > 0 && <span className="tag">{dur(m.duration)}</span>}</div>)}
            {clips.map((c) => <div key={c.id} className="fr-clip" title={c.error || 'Sending'}><Icon name={c.state === 'failed' ? 'CloudOff' : 'Upload'} size={20} /><span className="pc"><i style={{ width: `${(c.sent || 0) * 100}%` }} /></span></div>)}
          </div>}
          {clips.some((c) => c.state === 'failed') && <div className="fr-wait"><span>{clips.find((c) => c.state === 'failed').error} The clip is safe on this {onPhone ? 'phone' : 'computer'}{clips.some((c) => c.state === 'failed' && !c.refused) ? ' and keeps trying' : ''}.</span><button className="btn sm" onClick={() => retryClips(true)}>Send now</button></div>}
          {(sc.where || sc.bring.length > 0 || sc.headline) && (
            <dl className="fr-set">
              {sc.where && <><dt>Where</dt><dd>{cap(sc.where)}</dd></>}
              {sc.bring.length > 0 && <><dt>Set up</dt><dd>{sc.bring.map(cap).join(' ')}</dd></>}
              {sc.headline && <><dt>Headline</dt><dd>{sc.headline} <em>Goes on after, not while filming.</em></dd></>}
            </dl>
          )}
          <ol className="fr-beats">
            {sc.beats.map((b, n) => (
              <li key={n}>
                <span className="t">{b.to ? `${b.from}-${b.to}s` : n + 1}</span>
                <div>
                  {b.who && <div className="who">{cap(b.who)}</div>}
                  {b.action && <div className="do">{b.action}</div>}
                  {b.say && <div className="say">{b.say}</div>}
                  {b.screen && <div className="scr"><Icon name="Type" size={14} />{b.screen}</div>}
                </div>
              </li>
            ))}
          </ol>
          {!sc.beats.length && <div className="fr-say">{item.script}</div>}
          {sc.end && <div className="fr-note">End with: {sc.end}</div>}
          {sc.draft && <div className="fr-note">This script is a draft. Say it your way, and skip any line that isn’t true for you.</div>}
          {onPhone && !rec && <div className="fr-note">The words can scroll beside the lens when HQ is opened from its https address. Your phone’s own camera works here.</div>}
        </div>
      </div>
      <div className="fr-f">
        <input ref={pick} type="file" accept="video/*" multiple hidden onChange={choose} />
        <input ref={shoot} type="file" accept="video/*" capture="user" hidden onChange={choose} />
        {onPhone && !choosing && <button className="btn icon" onClick={() => pick.current.click()} aria-label="Add clips you already have"><Icon name="Images" size={20} /></button>}
        {rec && !choosing && <button className="btn icon" onClick={() => shoot.current.click()} aria-label="Use the phone’s own camera"><Icon name="Camera" size={20} /></button>}
        {has && <button className="btn" onClick={go}><Icon name="Plus" size={18} />{onPhone ? 'Clip' : 'Another clip'}</button>}
        {has ? <button className="btn primary" disabled={busy} onClick={finish}><Icon name="Check" size={18} />{at + 1 < ids.length ? 'Done, next' : 'Done'}</button>
          : <button className="btn primary" onClick={go}><Icon name={choosing ? 'Images' : 'Video'} size={18} />{choosing ? 'Choose clips' : 'Film it'}</button>}
      </div>
    </div>
  );
}

// ---------- the camera ----------
function Camera({ sc, onTake, onClose }) {
  useBack(true, onClose);
  const [face, setFace] = useState('user');
  const [err, setErr] = useState(null);
  const [ready, setReady] = useState(false);
  const [count, setCount] = useState(0);
  const [on, setOn] = useState(false);
  const [t, setT] = useState(0);
  const [tries, setTries] = useState(0); // asks for the camera again when the phone took it away
  const [wpm, setWpm] = useState(() => +(localStorage.getItem('hq-wpm') || 150));
  const [size, setSize] = useState(() => +(localStorage.getItem('hq-film-size') || 26));
  const vid = useRef(null), stream = useRef(null), recorder = useRef(null), words = useRef(null), live = useRef(true);
  const lines = useMemo(() => sc.beats.flatMap((b) => [b.action && !b.say ? { cue: true, x: b.action } : b.who ? { cue: true, x: cap(b.who) } : null, b.say ? { x: b.say } : null]).filter(Boolean), [sc]);
  const said = wordsIn(lines.filter((l) => !l.cue).map((l) => l.x).join(' '));
  const total = Math.max(3, said ? said / (wpm / 60) : sc.secs || 15);

  const dead = () => !!stream.current && stream.current.getTracks().some((k) => k.readyState === 'ended');
  const stopAll = () => { stream.current?.getTracks().forEach((k) => k.stop()); stream.current = null; };
  useEffect(() => {
    let gone = false;
    setReady(false); setErr(null);
    stopAll();
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: face, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
    }).then((s) => {
      if (gone) { s.getTracks().forEach((k) => k.stop()); return; }
      stream.current = s;
      vid.current.srcObject = s;
      vid.current.play().catch(() => {});
      setReady(true);
    }).catch((e) => {
      if (!gone) setErr(e.name === 'NotAllowedError' ? 'HQ isn’t allowed to use the camera yet. Allow the camera and microphone, then try again.' : e.name === 'NotFoundError' ? 'There’s no camera on this device.' : `The camera didn’t start (${e.message}).`);
    });
    return () => { gone = true; };
  }, [face, tries]);
  useEffect(() => { live.current = true; return () => { live.current = false; if (recorder.current?.state === 'recording') recorder.current.stop(); stopAll(); }; }, []);
  // A call or the lock screen ends the camera: what was recorded so far is kept.
  useEffect(() => {
    const f = () => {
      if (document.visibilityState === 'hidden') { if (recorder.current?.state === 'recording') recorder.current.stop(); return; }
      if (dead()) setTries((n) => n + 1); else vid.current?.play().catch(() => {}); // back from the lock screen
    };
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, []);
  // The words scroll at your pace from the moment it records.
  useEffect(() => {
    if (!on) return;
    let raf, prev = performance.now(), y = 0;
    const step = (now) => {
      const el = words.current, dt = (now - prev) / 1000; prev = now;
      setT((x) => x + dt);
      if (el) { const far = Math.max(0, el.scrollHeight - el.clientHeight * 1.6); y = Math.min(far, y + (far / total) * dt); el.scrollTop = y; }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [on, total]);

  const begin = async () => {
    if (!ready || count || on) return;
    for (let n = 3; n > 0; n--) { setCount(n); await new Promise((r) => setTimeout(r, 1000)); if (!live.current) return; }
    setCount(0);
    if (!stream.current) return;
    if (dead()) { setTries((n) => n + 1); return; }
    const parts = [];
    let r;
    try { r = new MediaRecorder(stream.current, { mimeType: mime(), videoBitsPerSecond: 14e6, audioBitsPerSecond: 160e3 }); } catch (e) { setErr(`Recording didn’t start (${e.message}).`); return; }
    recorder.current = r;
    r.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    r.onstop = () => { const left = !live.current; if (!left) setOn(false); if (parts.length) onTake(new Blob(parts, { type: 'video/mp4' }), left); };
    try { r.start(1000); } catch { setTries((n) => n + 1); return; }
    if (words.current) words.current.scrollTop = 0;
    setT(0); setOn(true);
  };
  const stop = () => { if (recorder.current?.state === 'recording') recorder.current.stop(); };
  const pace = (d) => { const n = Math.min(240, Math.max(80, wpm + d)); localStorage.setItem('hq-wpm', String(n)); setWpm(n); };
  const bigger = () => { const n = size >= 38 ? 20 : size + 6; localStorage.setItem('hq-film-size', String(n)); setSize(n); };

  return (
    <div className="fr" role="dialog" aria-modal="true" aria-label="Camera">
      <div className="fc">
        <video ref={vid} className={face === 'user' ? 'me' : ''} muted playsInline autoPlay />
        {err ? <div className="fc-msg"><Icon name="CameraOff" size={28} /><span>{err}</span><button className="btn" onClick={onClose}>Back to the script</button></div> : <>
          <div className="fc-top">
            {!on && <button className="btn" onClick={onClose} aria-label="Back to the script"><Icon name="ChevronLeft" size={20} /></button>}
            <span className="fc-time">{on ? <><i />{dur(Math.max(1, t))}</> : said ? `${wpm} words a minute` : null}</span>
            {!on && <button className="btn" onClick={() => setFace(face === 'user' ? 'environment' : 'user')} aria-label="Switch camera"><Icon name="RefreshCw" size={18} /></button>}
          </div>
          {lines.length > 0 && <div className="fc-words" ref={words} style={{ fontSize: size }}><div className="pad" />{lines.map((l, n) => <p key={n} className={l.cue ? 'cue' : ''}>{l.x}</p>)}<div className="pad end" /></div>}
          {count > 0 && <div className="fc-count">{count}</div>}
          <div className="fc-ctl">
            <div className="l">{!on && said > 0 && <><button className="btn" onClick={() => pace(-10)} aria-label="Slower words"><Icon name="Minus" size={18} /></button><button className="btn" onClick={() => pace(10)} aria-label="Faster words"><Icon name="Plus" size={18} /></button></>}</div>
            <button className={`fc-rec ${on ? 'on' : ''}`} onClick={on ? stop : begin} disabled={!ready || count > 0} aria-label={on ? 'Stop' : 'Record'}><i /></button>
            <div className="r">{!on && lines.length > 0 && <button className="btn" onClick={bigger} aria-label="Text size"><Icon name="Type" size={18} /></button>}</div>
          </div>
        </>}
      </div>
    </div>
  );
}
