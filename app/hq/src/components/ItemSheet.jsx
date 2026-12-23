import { useEffect, useRef, useState } from 'react';
import { Icon, Actor, KindChip, StageChip, Thumb, TrialChip, Loading, useToast, useDialog, why, whyBlocked, StateIcon, beat, Shut } from './ui.jsx';
import { KINDS, STAGES, captionStats, LIMITS, blocking } from '../lib/meta.js';
import { seenOf } from '../lib/rules.js';
import { api, useLive, ago, since, until, mediaUrl, niceTitle, undoStage, useNarrow } from '../lib/api.js';
import { askNext } from './ClaudeEdit.jsx';
import CoverPicker from './CoverPicker.jsx';
import { PostedOn } from './Rows.jsx';
import TemplateStudy from './TemplateStudy.jsx';
import DrawSlides from './DrawSlides.jsx';
import VideoEditor, { VideoEditNote } from './VideoEditor.jsx';
import { trimHeld, wontOpen } from '../lib/cut.js';
import { sendFile } from '../lib/upload.js';
import { cookLocked } from '../lib/platforms.js';
import { useStudio, studioSteps, StepNav, Step, AskClaude, IdeaStep, ScriptStep, FilmStep, CaptionStep, PublishExtras, ResultsStep } from './Studio.jsx';
import { needsFilming } from '../lib/film.js';

const TEXT_FIELDS = ['title', 'hook', 'script', 'notes', 'pillar'];
// In Cook or on its way there (server/cook.js): HQ can't change it any more, Cook can.
const STEPS = ['idea', 'script', 'produce', 'review', 'approved', 'scheduled', 'published'];

// datetime-local <-> ISO in the Mac's timezone
const toLocal = (iso) => { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const nextSlot = (time = '10:00') => { const [h, m] = time.split(':').map(Number); const d = new Date(); d.setHours(h, m, 0, 0); if (d < new Date()) d.setDate(d.getDate() + 1); return d.toISOString(); };

// A linked post (made from / repurposed into) opens in the same sheet; a new post from outside resets it.
export default function ItemSheet(props) {
  const [jump, setJump] = useState(null);
  useEffect(() => { setJump(null); }, [props.id]);
  return <Sheet {...props} id={jump || props.id} onOpen={setJump} />;
}

function Sheet({ id, onClose, settings, connected: houseConnected, onApproved, queueLeft = 0, onOpen, onView }) {
  const { data: loaded, error: loadErr, reload } = useLive(id ? `/api/items/${id}` : null);
  const item = loaded?.id === id ? loaded : null; // never the previous post's data under a new id while it loads
  const st = useStudio(id, item, reload);
  const [form, setForm] = useState({});
  const dirty = useRef(new Set());
  const saveT = useRef();
  const [idx, setIdx] = useState(0);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const [did, setDid] = useState(null); // the post approved a moment ago: its button shows the check
  const [saving, setSaving] = useState(false);
  const showing = useRef(id);
  useEffect(() => { showing.current = id; return () => { showing.current = null; }; }, [id]);
  const [when, setWhen] = useState('');
  const [trim, setTrim] = useState(false);
  const fileRef = useRef();
  const dragFrom = useRef(null);
  const dialog = useDialog();
  const removing = useRef(false); // files are removed by position: a second tap mid-request would remove the next file too
  const toast = useToast();

  const ver = useRef({}); // how many times each field was typed into: a save clears only what it actually sent
  const whenTouched = useRef(false); // the time box follows the post's time until you change it yourself
  useEffect(() => { setForm({}); dirty.current.clear(); ver.current = {}; whenTouched.current = false; setIdx(0); setArmed(false); setTrim(false); setWhen(''); }, [id]);
  useEffect(() => {
    if (!item) return;
    setForm((f) => { const n = { ...f }; for (const k of TEXT_FIELDS) if (!dirty.current.has(k)) n[k] = item[k] || ''; return n; });
    // Follows the post's time (changed on another device, by Plan or by Claude) until you edit the box here.
    setWhen((w) => (whenTouched.current && w) ? w : toLocal(item.scheduled_at || nextSlot(settings?.default_post_time)));
  }, [item]);
  useEffect(() => {
    // While typing, the first Escape leaves the box (its words save); the next one closes the post.
    const esc = (e) => { if (e.key !== 'Escape' || e.defaultPrevented) return; const a = document.activeElement; if (a?.closest?.('.sheet') && a.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea, [contenteditable=true]')) a.blur(); else onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  // Edits: the HQ asks Edits which project belongs to this post ("Nov 20 - Jo", "Jo Smith – 12 Main St") and opens it.
  const isVideo = item && (item.kind === 'reel' || item.kind === 'story' || item.media?.some((x) => x.type === 'video'));
  const [editsProj, setEditsProj] = useState(null);
  const [editsOn, setEditsOn] = useState(false); // the Edits buttons show only when the Edits app is set up on this Mac
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    setEditsProj(null); setEditsOn(false);
    if (!id || !isVideo) return;
    let live = true;
    api(`/api/items/${id}/edits`).then((r) => { if (!live) return; setEditsProj(r?.project || null); setEditsOn(!!r?.installed); }).catch(() => {});
    return () => { live = false; };
  }, [id, isVideo]);

  const phone = useNarrow('(max-width: 720px)');
  const [sending, setSending] = useState(null); // files on their way in: { of: ' 1 of 3', pct }

  if (!id) return null;
  if (!item) return (<><div className="scrim" onClick={onClose} /><div className="sheet"><Loading error={loadErr} retry={reload}><button className="btn" onClick={onClose}>Close</button></Loading></div></>);

  const patch = async (p, quiet) => {
    try { await api(`/api/items/${id}`, { method: 'PATCH', body: p }); if (!quiet) reload(); }
    catch (e) { toast(e.message, 'err'); }
  };
  const edit = (k, v) => {
    setForm((f) => ({ ...f, [k]: v }));
    dirty.current.add(k);
    clearTimeout(saveT.current);
    ver.current[k] = (ver.current[k] || 0) + 1;
    saveT.current = setTimeout(async () => {
      const body = {}, sent = {};
      for (const f of dirty.current) { body[f] = f === k ? v : form[f]; sent[f] = ver.current[f]; }
      body[k] = v;
      await patch(body, true);
      // Typing that landed while this save was on its way stays marked, so the reload can't put the old text back.
      for (const f of Object.keys(sent)) if (ver.current[f] === sent[f]) dirty.current.delete(f);
    }, 550);
  };
  // Several fields at once (a format, a Claude idea, Use this): saved now with any meta change, in one PATCH,
  // together with text still waiting for the debounce.
  const setFields = (p, m) => {
    clearTimeout(saveT.current);
    const body = {};
    for (const f of dirty.current) body[f] = form[f];
    dirty.current.clear();
    Object.assign(body, p);
    setForm((f) => { const n = { ...f }; for (const k of TEXT_FIELDS) if (k in p) n[k] = p[k] ?? ''; return n; });
    return st.save(body, m);
  };

  const upload = async (files) => {
    if (sending) return toast('Wait for the files on their way, then add more', 'err');
    let n = 0;
    for (const [k, f] of files.entries()) {
      const of = files.length > 1 ? ` ${k + 1} of ${files.length}` : '';
      setSending({ of, pct: 0 });
      try { await sendFile(id, f, (pct) => setSending({ of, pct })); n++; }
      catch (e) { toast(e.message, 'err'); }
    }
    setSending(null);
    if (n) toast(`${n} file${n > 1 ? 's' : ''} added`);
    return reload();
  };
  const reorder = async (from, to) => {
    if (from === to) return;
    const order = item.media.map((_, i) => i);
    order.splice(to, 0, order.splice(from, 1)[0]);
    try { await api(`/api/items/${id}/media/order`, { method: 'POST', body: { paths: order.map((i) => item.media[i].path) } }); setIdx(to); }
    catch (e) { toast(e.message, 'err'); }
    reload();
  };
  const remove = async (i) => {
    if (removing.current) return;
    removing.current = true;
    const f = item.media[i];
    try {
      const r = await api(`/api/items/${id}/media/${i}?path=${encodeURIComponent(f?.path || '')}`, { method: 'DELETE' });
      const g = [...(r.meta?.removedSlides || []), ...(r.meta?.removedFiles || [])].find((x) => x.entry?.path === f?.path);
      toast(f?.type === 'video' ? 'Video removed' : 'Picture removed', 'ok', g && { label: 'Undo', run: async () => {
        try { await api(`/api/items/${id}/slides/restore`, { method: 'POST', body: { key: g.binPath || g.entry.path } }); reload(); } catch (e) { toast(e.message, 'err'); }
      } });
      setIdx(0); await reload();
    } catch (e) { toast(e.message, 'err'); }
    removing.current = false;
  };

  const openEdits = async () => {
    setOpening(true);
    try {
      const r = await api(`/api/items/${id}/edits`, { method: 'POST', body: { mode: 'project' } });
      if (r.project) { setEditsProj(r.project); toast(`Opened “${r.project.name}” in Edits`); }
      else toast(r.reason === 'nomatch' ? 'Edits is open · no project for this post yet' : 'Edits is open');
    } catch (e) { toast(e.message, 'err'); }
    setOpening(false);
  };
  const sendToEdits = async () => {
    try { const r = await api(`/api/items/${id}/edits`, { method: 'POST', body: { mode: 'file' } }); toast(`Sent ${r.file} to Edits`); }
    catch (e) { toast(e.message, 'err'); }
  };
  // A tap on the progress line moves the post at once, so it says where it went and can be taken back. Not offered when a
  // schedule was undone by it: that's set again with Schedule.
  const back = (from) => ((from === 'scheduled' && !item.byHand) || !STEPS.includes(from) ? null : undoStage(id, from, toast, reload));
  const moveTo = async (s) => {
    const from = item.stage;
    if (s === from) return;
    try {
      await api(`/api/items/${id}`, { method: 'PATCH', body: { stage: s, seen: seenOf(item) } });
      const need = s === 'approved' ? blocking(item.checks || [])[0] : null;
      toast(need ? `Marked Ready · ${need.label}` : `Moved to ${STAGES[s].label}`, 'ok', back(from));
      reload();
    } catch (e) { toast(e.message, 'err'); }
  };
  // Approve: in the review queue the next post that needs you slides in (like the next episode).
  const approve = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await api(`/api/items/${id}`, { method: 'PATCH', body: { stage: 'approved', seen: seenOf(item) } });
      setDid(id); await beat(); // the check draws itself in the button, then the next one comes
      const left = item.stage === 'review' && onApproved && showing.current === id ? onApproved(id) : null;
      toast(left ? `Approved · ${left} more to review` : 'Approved', 'ok', back(item.stage));
      if (left === null) reload();
    } catch (e) { toast(e.message, 'err'); }
    setSaving(false); setDid(null);
  };
  const publish = async (at) => {
    if (busy) return;
    // Schedule passes a time (maybe empty): check it. Send now passes nothing: the first tap arms, the second sends.
    if (at !== undefined) { if (!at || Date.parse(at) <= Date.now()) return toast('Pick a time that hasn\u2019t passed', 'err'); }
    else if (!armed) { setArmed(true); setTimeout(() => setArmed(false), 4000); return; }
    setBusy(true);
    try {
      const r = await api(`/api/items/${id}/publish`, { method: 'POST', body: { ...(at ? { at } : {}), seen: seenOf(item) } });
      const direct = r?.meta?.cook?.status === 'sending';
      toast(at ? (direct ? 'Scheduled. HQ is sending it to Cook, and Cook posts it at that time.' : 'Scheduled. Claude sends it to Cook, and Cook posts it at that time.') : (direct ? 'Sending it to Cook to post now.' : 'Approved to post now. Claude sends it to Cook.'));
      reload();
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false); setArmed(false);
  };

  const k = KINDS[item.kind];
  const client = item.clientInfo;
  const connected = client ? client.connected : houseConnected;
  const media = item.media || [];
  const cur = media[Math.min(idx, media.length - 1)];
  const aspect = item.kind === 'reel' || item.kind === 'story' ? '9/16' : cur?.w ? `${cur.w}/${cur.h}` : '4/5';
  const stats = captionStats(form.caption);
  const stageIdx = STEPS.indexOf(item.stage === 'failed' ? 'review' : item.stage === 'publishing' ? 'scheduled' : item.stage);
  const live = item.stage === 'published';
  const publishing = item.stage === 'publishing';
  const locked = live || publishing || cookLocked(item); // out, or in Cook: its files and stage stay as they were sent
  const steps = studioSteps(item, form, st.meta);
  const done = Object.fromEntries(steps.map((s) => [s.id, s.done]));
  const sp = { item, form, edit, setFields, st };
  // On the phone the progress line scrolls away with the page: the step row under it is what stays.
  const stages = (
    <div className="stages" style={{ paddingTop: 10 }}>
      {STEPS.map((s, i) => (
        <button key={s} className={`${i === stageIdx ? 'on' : ''} ${i < stageIdx ? 'past' : ''}`} style={{ '--c': STAGES[s].color }}
          disabled={locked || s === 'published' || s === 'scheduled'}
          onClick={() => moveTo(s)}><i />{STAGES[s].label}</button>
      ))}
    </div>
  );

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="sheet" role="dialog" aria-modal="true" aria-label={`Edit ${niceTitle(item)}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={(e) => e.currentTarget === e.target && setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files.length) { if (locked) toast(live ? 'This post is out, so its files stay as they are' : 'This post is with Cook, so its files stay as they are', 'err'); else upload([...e.dataTransfer.files]); } }}>
        <div className="sheet-h">
          <div className="seg">
            {Object.entries(KINDS).map(([kk, v]) => (
              <button key={kk} className={item.kind === kk ? 'on' : ''} title={v.label} onClick={() => patch({ kind: kk })} disabled={locked}>
                <Icon name={v.icon} size={16} />
              </button>
            ))}
          </div>
          <input className="title" aria-label="Title" placeholder="Untitled" value={form.title ?? ''} onChange={(e) => edit('title', e.target.value)} />
          {client && !client.house && <a className="chip" href={`#/client/${client.slug}`} onClick={onClose}>{client.name}</a>}
          {item.meta?.handPosted && <span className="chip" title="Found in Drive 01 Weekly for a past day, so it was posted by hand">Posted by hand</span>}
          <Actor actor={item.created_by} size="sm" />
          {item.permalink && <a className="btn sm" href={item.permalink} target="_blank" rel="noreferrer" aria-label={/instagram\.com/.test(item.permalink) ? 'View on Instagram' : 'View the post'}><Icon name="ExternalLink" size={14} /><span className="sheet-view">{/instagram\.com/.test(item.permalink) ? 'View on Instagram' : 'View the post'}</span></a>}
          <button className="btn ghost icon" title="Delete" aria-label="Delete post" onClick={async () => {
            // No "are you sure?": it goes to Recently deleted (Settings → Data) for 30 days, and the toast can undo it.
            try {
              await api(`/api/items/${id}`, { method: 'DELETE' });
              onClose();
              toast(`Moved “${niceTitle(item)}” to Recently deleted`, 'ok', { label: 'Undo', run: () => api(`/api/trash/${id}/restore`, { method: 'POST' }).then(() => toast('Restored')).catch((e) => toast(e.message, 'err')) });
            } catch (e) { toast(e.message, 'err'); }
          }}><Icon name="Trash2" size={17} /></button>
          <button className="btn ghost icon" onClick={onClose} aria-label="Close"><Icon name="X" size={19} /></button>
        </div>

        {!phone && stages}

        <div className="sheet-b">
          {phone && stages}
          <div className="sheet-l">
            {cur ? (
              <div className="viewer" style={{ aspectRatio: aspect, maxHeight: 560, margin: '0 auto', width: '100%', background: cur.thumb ? `#000 url(/thumbs/${cur.thumb}) center/contain no-repeat` : '#000' }}>
                {wontOpen(cur) ? <Shut m={cur} /> : cur.type === 'video'
                  ? <video key={cur.path} src={mediaUrl(id, media.indexOf(cur), cur)} controls playsInline poster={cur.thumb ? `/thumbs/${cur.thumb}` : undefined} />
                  : <img src={mediaUrl(id, media.indexOf(cur), cur)} alt="" />}
                {media.length > 1 && <>
                  {idx > 0 && <button className="nav-a" style={{ left: 10 }} onClick={() => setIdx(idx - 1)}><Icon name="ChevronLeft" size={18} /></button>}
                  {idx < media.length - 1 && <button className="nav-a" style={{ right: 10 }} onClick={() => setIdx(idx + 1)}><Icon name="ChevronRight" size={18} /></button>}
                  <div className="dots">{media.map((_, i) => <i key={i} className={i === idx ? 'on' : ''} />)}</div>
                </>}
              </div>
            ) : (
              sending ? <div className="drop-zone" style={{ aspectRatio: '4/5' }}><Sending {...sending} /></div>
              : <div className={`drop-zone ${drag ? 'on' : ''}`} style={{ aspectRatio: '4/5', flexDirection: 'column' }} onClick={() => fileRef.current.click()}>
                <Icon name="ImagePlus" size={30} />
                <span>{matchMedia('(hover: none)').matches ? 'Tap to add' : 'Drop'} {item.kind === 'reel' ? 'the video' : 'slides'}{matchMedia('(hover: none)').matches ? '' : ' here'}</span>
                {needsFilming(item) && <a className="btn sm" href={`#/film?film=${item.id}`} onClick={(e) => e.stopPropagation()}><Icon name="Video" size={14} />Film it</a>}
              </div>
            )}
            {media.length > 0 && (
              <div className="strip">
                {media.map((m, i) => (
                  <div key={m.path + i} draggable={!locked} onDragStart={() => (dragFrom.current = i)} onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); e.stopPropagation(); if (dragFrom.current !== null && !e.dataTransfer.files.length) reorder(dragFrom.current, i); dragFrom.current = null; }}>
                    <Thumb src={m.thumb} className={i === idx ? 'on' : ''} duration={m.type === 'video' ? m.duration : null} onClick={() => setIdx(i)}>
                      {!locked && <button className="x" title="Remove (moves the file to _removed)" onClick={(e) => { e.stopPropagation(); remove(i); }}><Icon name="X" size={12} /></button>}
                    </Thumb>
                  </div>
                ))}
              </div>
            )}
            {!locked && media.length > 0 && (
              sending ? <div className="drop-zone"><Sending {...sending} /></div>
              : <div className={`drop-zone ${drag ? 'on' : ''}`} onClick={() => fileRef.current.click()}><Icon name="Plus" size={16} />Add files</div>
            )}
            <DrawSlides item={item} reload={reload} onSlide={setIdx} claudeOk={st.claudeOk} />
            {!locked && media.some((x) => x.type === 'video') && <button className="btn sm ve-open" {...why(trimHeld(item))} onClick={() => setTrim(true)}><Icon name="Scissors" size={14} />{media.filter((x) => x.type === 'video').length > 1 ? 'Trim and join' : 'Trim'}</button>}
            {trim && !locked && <VideoEditor item={item} reload={reload} onClose={() => setTrim(false)} />}
            <VideoEditNote item={item} reload={reload} live={locked} />
            <input ref={fileRef} type="file" multiple accept="image/*,video/*" hidden onChange={(e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) upload(f); }} />
            {isVideo && editsOn && (
              <div className="edits-row">
                <button className="btn edits" onClick={openEdits} disabled={opening} title={editsProj ? `Open “${editsProj.name}” in Edits` : 'Open Edits'}>
                  <img src="/app-icons/edits.png" alt="" />{opening ? 'Opening…' : 'Open in Edits'}
                </button>
                {editsProj && <span className="edits-proj mono ellip">{editsProj.name}</span>}
                {media.some((x) => x.type === 'video') && <button className="btn ghost sm" onClick={sendToEdits} title="Hand this video file to Edits">Send video to Edits</button>}
              </div>
            )}
            {item.kind === 'reel' && media.some((x) => x.type === 'video') && <CoverPicker item={item} onChange={reload} disabled={locked} />}
            {item.source_dir && <div className="faint" style={{ fontSize: 11.5, display: 'flex', gap: 6, alignItems: 'center' }}><Icon name="FolderOpen" size={13} /><span className="ellip">Drive · {item.source_dir.split('/').slice(-1)[0]}</span></div>}
          </div>

          <div className="sheet-r">
            <StepNav steps={steps} />
            <TemplateStudy item={item} reload={reload} onClose={onClose} onSlide={setIdx} />
            <AskClaude {...sp} toEdit={!locked && onView && media.length ? (text) => { askNext(id, text); onView(id); } : null} />
            <IdeaStep {...sp} done={done.idea} />
            <ScriptStep {...sp} done={done.script} />
            <FilmStep {...sp} reload={reload} onView={onView} done={done.film} />
            <CaptionStep {...sp} reload={reload} done={done.caption} />

            <Step n={5} id="post" title="Approve and post" done={done.post}>
            {/* publish card */}
            <div className="pubcard">
              <div className="row">
                <StageChip stage={item.stage} />
                <KindChip kind={item.kind} />
                {item.trial && <TrialChip />}
                <span className="grow" />
                {item.stage === 'scheduled' && <span className="countdown" style={{ fontSize: 18 }}>{until(item.scheduled_at)}<small>to go</small></span>}
                {live && <span className="faint">Live {since(item.published_at)}</span>}
              </div>
              {(live || item.stage === 'scheduled') && <PostedOn item={item} onChange={reload} />}
              {item.error && <div className="err"><Icon name="TriangleAlert" size={16} style={{ flex: 'none', marginTop: 1 }} />{item.error}</div>}

              {!live && item.kind === 'reel' && (
                <div className="trialbox">
                  <label className="toggle" onClick={() => patch({ trial: !item.trial })}>
                    <span className={`switch ${item.trial ? 'on' : ''}`} />
                    <span className="grow"><b>Trial reel</b><div className="faint" style={{ fontSize: 12 }}>Shows to non-followers first</div></span>
                    <Icon name="FlaskConical" size={18} color="var(--text-3)" />
                  </label>
                  {item.trial && (
                    <div className="seg" style={{ alignSelf: 'flex-start' }}>
                      <button className={item.trial_strategy !== 'SS_PERFORMANCE' ? 'on' : ''} onClick={() => patch({ trial_strategy: 'MANUAL' })}><Icon name="Hand" size={13} />I'll share it</button>
                      <button className={item.trial_strategy === 'SS_PERFORMANCE' ? 'on' : ''} onClick={() => patch({ trial_strategy: 'SS_PERFORMANCE' })}><Icon name="Zap" size={13} />Auto-share if it wins</button>
                    </div>
                  )}
                  {!item.trial && (
                    <label className="toggle" onClick={() => patch({ share_to_feed: !item.share_to_feed })}>
                      <span className={`switch ${item.share_to_feed ? 'on' : ''}`} />
                      <span className="grow" style={{ fontSize: 13 }}>Also show in main feed grid</span>
                    </label>
                  )}
                </div>
              )}

              {!live && (
                <div className="row wrap">
                  {(did === id || ['idea', 'script', 'produce', 'review', 'failed'].includes(item.stage)) && (
                    <button className="btn primary" onClick={approve} aria-busy={saving} {...why(did !== id && whyBlocked(item.checks))}><StateIcon name="Check" busy={saving} done={did === id} />{did === id ? 'Approved' : item.stage === 'review' && queueLeft > 1 ? 'Approve and next' : 'Approve'}</button>
                  )}
                  {!cookLocked(item) && <input type="datetime-local" className="input" style={{ width: 210, height: 36 }} value={when} onChange={(e) => { whenTouched.current = true; setWhen(e.target.value); }} />}
                  {item.byHand && <button className="btn" disabled={busy} {...why(!when ? 'Pick a day and time first' : when === toLocal(item.scheduled_at) ? 'It’s already on that day. Pick another time to move it' : null)} onClick={() => patch({ scheduled_at: new Date(when).toISOString() })}><Icon name="CalendarDays" size={16} />Set the day</button>}
                  {item.byHand && item.stage === 'approved' && <button className="btn primary" onClick={() => onView?.(id)}><Icon name="Hand" size={16} />Post it by hand</button>}
                  {!item.byHand && !cookLocked(item) && <button className="btn" disabled={busy || publishing} {...why(whyBlocked(item.checks))} onClick={() => publish(when && !Number.isNaN(Date.parse(when)) ? new Date(when).toISOString() : '')}>
                    <Icon name="CalendarClock" size={16} />{item.stage === 'scheduled' ? 'Reschedule' : 'Schedule'}
                  </button>}
                  {!item.byHand && !cookLocked(item) && <button className={`btn ${armed ? 'accent' : ''}`} disabled={busy || publishing} {...why(whyBlocked(item.checks))} onClick={() => publish()}>
                    {publishing ? <><Icon name="Loader" size={16} className="spin" />Posting…</> : armed ? <><Icon name="Send" size={16} />Tap again to send</> : <><Icon name="Send" size={16} />Send to Cook now</>}
                  </button>}
                  {item.byHand && <div className="faint" style={{ fontSize: 13, flexBasis: '100%' }}>{item.clientInfo?.name || 'This space'} isn’t in Cook, so you post it by hand. <a href="#/settings/accounts" style={{ color: 'var(--text)', textDecoration: 'underline', textUnderlineOffset: 3 }}>Connect it</a> and HQ can schedule it.</div>}
                  {item.stage === 'scheduled' && !cookLocked(item) && <button className="btn ghost sm" onClick={() => patch({ stage: 'approved' })} title="It stays on its day, approved, and doesn’t go out">Unschedule</button>}
                  {item.stage === 'scheduled' && item.meta?.via === 'cook' && !item.meta.cook?.back && (
                    <div className="faint" style={{ fontSize: 13, flexBasis: '100%' }}>
                      <Icon name={item.meta.cook?.status === 'sent' ? 'CircleCheck' : item.meta.cook?.status === 'sending' ? 'Loader' : 'Clock'} className={item.meta.cook?.status === 'sending' ? 'spin' : undefined} size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} />
                      {{ sent: 'In Cook. It posts on its own.', sending: 'HQ is sending it to Cook…', approve: 'In Cook, waiting for your OK there' }[item.meta.cook?.status] || 'Waiting for Claude to send it to Cook'}{item.meta.cook?.status === 'approve' && item.meta.cook.url && <> · <a href={item.meta.cook.url} target="_blank" rel="noreferrer">Approve in Cook</a></>}
                    </div>
                  )}
                </div>
              )}
              <PublishExtras item={item} st={st} reload={reload} onPickTime={(iso) => { whenTouched.current = true; setWhen(toLocal(iso)); }} />

              <Checks list={item.checks || []} />
            </div>
            </Step>

            <ResultsStep {...sp} onOpen={onOpen} done={done.results} />
            <div>
              <div className="label">Notes</div>
              <textarea className="textarea" rows={3} value={form.notes ?? ''} onChange={(e) => edit('notes', e.target.value)} placeholder="Refs, music, ideas…" />
            </div>
            <div>
              <div className="label">History</div>
              <div className="feed">
                {(item.activity || []).map((a) => (
                  <div className="ev" key={a.id}><Actor actor={a.actor} size="sm" /><div className="tx" style={{ paddingTop: 1 }}>{a.text}</div><time style={{ paddingTop: 2 }}>{ago(a.ts)}</time></div>
                ))}
                {!item.activity?.length && <div className="faint">Nothing yet</div>}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

// Files on their way in. At 100% HQ has the file and is reading it.
const Sending = ({ of, pct }) => <div className="ve-note run" role="status" style={{ width: '100%', maxWidth: 260 }}><Icon name="Loader" size={14} className="spin" /><span className="grow">{pct < 100 ? 'Adding' : 'Reading'} file{of}…{pct < 100 ? ` ${pct}%` : ''}</span><i className="ve-note-bar" style={{ width: `${pct}%` }} /></div>;

// What needs a look first; everything that passed folds into one line.
function Checks({ list }) {
  const rank = (c) => (c.ok ? 2 : c.level === 'error' ? 0 : 1);
  const row = (c) => <div key={c.id}><Icon name={c.ok ? 'CircleCheck' : c.level === 'error' ? 'CircleX' : 'CircleAlert'} size={16} color={c.ok ? 'var(--text-3)' : c.level === 'error' ? 'var(--bad)' : 'var(--warn)'} />{c.label}</div>;
  const look = list.filter((c) => !c.ok).sort((a, b) => rank(a) - rank(b)), good = list.filter((c) => c.ok);
  return (
    <>
      {look.length > 0 && <div className="checks look">{look.map(row)}</div>}
      {good.length > 0 && (
        <details className="ck-good">
          <summary><Icon name="CircleCheck" size={16} color="var(--text-3)" />{good.length} check{good.length > 1 ? 's' : ''} passed<Icon name="ChevronDown" size={14} /></summary>
          <div className="checks">{good.map(row)}</div>
        </details>
      )}
    </>
  );
}
