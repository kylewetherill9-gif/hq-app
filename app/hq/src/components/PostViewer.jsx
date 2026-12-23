import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, Loading, useToast, useDialog, why, whyBlocked, StateIcon, CopyBtn, toClipboard, beat, Shut } from './ui.jsx';
import { KINDS, STAGES, blocking, optionGroups, translated } from '../lib/meta.js';
import { PLATFORM, countFor, cookLocked, sentWords } from '../lib/platforms.js';
import { api, useLive, seenCaps, thumbSrc, coverOf, isPlanned, niceTitle, dur, mediaUrl, undoStage } from '../lib/api.js';
import CoverPicker from './CoverPicker.jsx';
import { PostedOn, Numbers, useNumbers, numbersLine } from './Rows.jsx';
import SlideEditor from './SlideEditor.jsx';
import VideoEditor from './VideoEditor.jsx';
import { trimHeld, wontOpen } from '../lib/cut.js';
import ClaudeEdit, { isNext, newSlides, newVersion, slideName } from './ClaudeEdit.jsx';
import { on as featureOn } from '../lib/config.js';
import { fullCaption, seenOf } from '../lib/rules.js';
import { FILES } from '../lib/keys.js';

// Where the last click landed, so the post grows out of the picture you tapped.
const tap = { x: 0.5, y: 0.5 };
window.addEventListener('pointerdown', (e) => { tap.x = e.clientX / window.innerWidth; tap.y = e.clientY / window.innerHeight; }, true);

const titleOf = (i) => i.meta?.listing || niceTitle(i).split(' · ')[0];
const capOf = (i, p) => i.captions?.[p] || (p === 'instagram' ? i.caption : '') || '';

// One post, big, in the middle. The video or the slides are the whole show; captions wait underneath.
// client mode (Present) hides status, approve and edit.
// review mode (#/review): today's posts one by one, Approve moves on, Edits opens the reel's project in Edits.
export default function PostViewer({ id, item: given, ids = [], onGo, onClose, onEdit, onApproved, clientMode = false, clientInfo, review = false }) {
  const { data, error: loadErr, reload, setData } = useLive(id ? `/api/items/${id}` : null);
  const { data: settings } = useLive(clientMode ? null : '/api/plan/settings'); // signatures and link tags
  // Never the previous post under the new id (left/right, Approve and next): its data or the one passed in, or nothing yet.
  const item = data && data.id === id ? data : given && given.id === id ? given : null;
  const [slide, setSlide] = useState(0);
  const [tab, setTab] = useState(null);
  const [coverOpen, setCoverOpen] = useState(false);
  const [did, setDid] = useState(null); // the post approved a moment ago: its button shows the check
  const showing = useRef(id); // still open? (closed or moved on while it saved: don't bring up the next one)
  useEffect(() => { showing.current = id; return () => { showing.current = null; }; }, [id]);
  // Phone: the thumbnail picker takes the big video's place (it has its own), so the big one stops while it's hidden.
  useEffect(() => {
    if (!coverOpen || !window.matchMedia('(max-width: 720px)').matches) return undefined;
    const v = box.current?.querySelector('.pvw-media video');
    if (!v || v.paused) return undefined;
    v.pause();
    return () => { if (v.isConnected) v.play().catch(() => {}); }; // closed with the post: it stays quiet
  }, [coverOpen]);
  const [ceOpen, setCeOpen] = useState(() => isNext(id)); // Edit with Claude (ClaudeEdit.jsx)
  const [ceNow, setCeNow] = useState(false); // with a new version waiting: showing the one on the post instead
  const [leaving, setLeaving] = useState(false);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [at, setAt] = useState(0);
  const [trim, setTrim] = useState(false); // Trim is open, over the viewer
  const [ed, setEd] = useState(null); // the caption being edited: { id, p: platform, text, was }. Leaving it any way but Cancel saves it
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false); // Post now needs a second tap
  const [picking, setPicking] = useState(null); // the Date being chosen for Schedule
  const vid = useRef(); const box = useRef(); const caps = useRef();
  const busyRef = useRef(false); // slide cut / put back: a double tap waits for the first (state updates too late to stop it)
  const toast = useToast();
  const origin = useMemo(() => `${tap.x * 100}% ${tap.y * 100}%`, []);

  const close = () => { setLeaving(true); setTimeout(onClose, 180); };
  // Next, back, closed or a click elsewhere with a caption still open: its words are saved, not dropped.
  const keepWords = async (e) => {
    if (e.text === e.was) return false;
    const put = (text, was) => api(`/api/items/${e.id}/caption`, { method: 'POST', body: { platform: e.p, text, was } });
    const { replaced } = (await put(e.text, e.was)) || {};
    if (replaced) toast(`${PLATFORM[e.p].label} caption saved. It had changed while you wrote`, 'ok', { label: 'Use the other one', run: () => put(replaced).catch((x) => toast(x.message, 'err')) });
    else toast(`${PLATFORM[e.p].label} caption saved`);
    return true;
  };
  const edNow = useRef(null); edNow.current = ed;
  useEffect(() => () => { if (edNow.current) keepWords(edNow.current).catch((x) => toast(x.message, 'err')); }, [id]);
  const k = ids.indexOf(id);
  const go = (d) => { const n = ids[k + d]; if (n) onGo(n); };
  // A finger on the post: sideways turns the slide (or goes to the next post when there is none), down closes it.
  const touch = useRef(null);
  const swipe = {
    onTouchStart: (e) => { touch.current = e.touches.length === 1 && !e.target.closest('button, .pvw-bar, .pvw-opt') ? { x: e.touches[0].clientX, y: e.touches[0].clientY, top: box.current?.scrollTop || 0 } : null; },
    onTouchEnd: (e) => {
      const from = touch.current; touch.current = null;
      if (!from || e.touches.length) return;
      const dx = e.changedTouches[0].clientX - from.x, dy = e.changedTouches[0].clientY - from.y;
      if (Math.abs(dx) > 56 && Math.abs(dx) > 1.6 * Math.abs(dy)) {
        const d = dx < 0 ? 1 : -1, last = Math.min(slide, Math.max(0, media.length - 1));
        if (!isVid && media.length > 1 && last + d >= 0 && last + d < media.length) setSlide(last + d);
        else if (!ceOpen && !coverOpen) go(d);
      } else if (dy > 120 && dy > 1.6 * Math.abs(dx) && from.top <= 0) close(); // only when it was at the top already, not on the way back up
    },
  };
  const media = item?.media || [];
  const groups = useMemo(() => optionGroups(media), [item?.media]);
  // Slides whose text the owner can move (Edit text): server/slidepages.js
  const [pages, setPages] = useState([]);
  const [editText, setEditText] = useState(null); // the slide page being edited
  const mediaKey = media.map((m) => `${m.path}@${m.mtime || ''}`).join('|');
  useEffect(() => {
    if (clientMode || !id || !media.some((m) => m.type !== 'video')) { setPages([]); return; }
    api(`/api/items/${id}/pages`).then(setPages).catch(() => setPages([]));
  }, [id, mediaKey, clientMode]);
  const [optBusy, setOptBusy] = useState(false);
  const [peek, setPeek] = useState(null); // a removed slide shown big (its binPath), to look at before putting it back
  const cur = media[Math.min(slide, Math.max(0, media.length - 1))];
  const isVid = cur?.type === 'video';
  // Claude's new version plays here until it is applied or discarded; New / Now switches at the same moment of the video.
  // A new version nobody has looked at yet: Edit with Claude opens by itself, so it plays as soon as the post is opened.
  const shownNew = useRef(null);
  useEffect(() => {
    const e = !clientMode && item?.kind === 'reel' && !['published', 'publishing'].includes(item.stage) ? newVersion(item) : null;
    if (e && shownNew.current !== e.v) { shownNew.current = e.v; setCeOpen(true); }
  }, [item?.id, item?.meta?.assist?.video?.result?.edit?.v]);
  const nv = isVid && ceOpen && !clientMode && item.kind === 'reel' ? newVersion(item) : null;
  const showNv = nv && !ceNow ? nv : null;
  const keepAt = useRef(null);
  const flip = (now) => { keepAt.current = vid.current?.currentTime ?? null; setCeNow(now); };
  // On a phone the post sits under the panel: bring it into view when the version they asked for is ready.
  const showNew = (arrived) => { setCeNow(false); if (arrived && window.matchMedia('(max-width: 1000px)').matches) setTimeout(() => box.current?.querySelector('.pvw-media')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60); };
  // A second creative on the same card (meta.extraMedia), e.g. the carousel for Instagram + Facebook and the video for
  // X + LinkedIn. Both show: the carousel on the left to click through, the video on the right, playing.
  const extra = item?.meta?.extraMedia;
  // Either way round: a carousel card with the video in extraMedia, or a reel card with the carousel in extraMedia. The slides
  // always sit on the left and the video on the right.
  const xImgs = (extra?.media || []).filter((m) => m.type === 'image');
  const swap = isVid && xImgs.length > 0; // the card is the video, its slides are the extra creative
  const xv = swap ? cur : extra?.media?.find((m) => m.type === 'video');
  const slides = swap ? xImgs : media;
  const shown = slides[Math.min(slide, Math.max(0, slides.length - 1))];
  const slideUrl = (m) => (swap ? `/media/${id}/x/${extra.media.indexOf(m)}?v=${Math.round(m.mtime || 0)}-${m.size || 0}` : mediaUrl(id, media.indexOf(m), m));
  const xvUrl = xv && (swap ? mediaUrl(id, media.indexOf(xv), xv) : `/media/${id}/x/${extra.media.indexOf(xv)}?v=${Math.round(xv.mtime || 0)}-${xv.size || 0}`);
  const dual = swap || (!!xv && media.length > 0 && !isVid);
  // Edit with Claude on a carousel HQ can draw (server/slidepages.js): the slides Claude changed show new, each with its New / Now.
  const askSlides = !!cur && !isVid && !dual && !clientMode && !['published', 'publishing'].includes(item?.stage) && pages.some((p) => p.ask);
  const ns = askSlides && ceOpen ? newSlides(item) : null;
  const nsUrl = (m) => (ns?.slides[slideName(m)] ? `/media/${id}/e/${encodeURIComponent(slideName(m))}?v=${ns.v}` : null);
  const picUrl = (m) => (!ceNow && nsUrl(m)) || mediaUrl(id, media.indexOf(m), m);
  // Two versions of one reel side by side (meta.compare = { media, label, baseLabel }), playing in sync, the left with
  // sound.
  const cmp = isVid && !clientMode ? item?.meta?.compare : null;
  const vid2 = useRef();
  // More than one other version (meta.compare.list = [{ media, label }]): every one at full reel size in a row that
  // scrolls sideways, all playing together, at normal size.
  const many = Array.isArray(cmp?.list) && cmp.list.length ? cmp.list : null;
  const vids = useRef([]);
  // Keep the right video with the left one. Both play untouched: a seek restarts the HEVC decoder from a keyframe and a
  // speed change stalls WebKit's player, so syncing on every tick made the right one very laggy. They start together and line up on pause, a seek or a loop; while playing, a gap over a quarter
  // second gets one quiet correction at most every 3 seconds.
  const fixAt = useRef(0);
  const follow = (hard) => {
    const a = vid.current, b = vid2.current; if (!a || !b) return;
    const len = a.duration || 0;
    let d = b.currentTime - a.currentTime;
    if (len && Math.abs(d) > len / 2) d -= Math.sign(d) * len; // one of them has just looped: not a real gap
    if (a.paused !== b.paused) { if (a.paused) b.pause(); else b.play().catch(() => {}); }
    const late = !hard && !a.paused && Math.abs(d) > 0.25 && performance.now() - fixAt.current > 3000;
    if ((hard || a.paused) && Math.abs(d) > 0.1 || late) { b.currentTime = a.currentTime; fixAt.current = performance.now(); }
  };
  const playable = isVid || dual;
  const toggle = () => { const v = vid.current; if (!v) return; const all = vids.current.filter(Boolean); if (v.paused) { v.play().catch(() => {}); vid2.current?.play().catch(() => {}); all.forEach((x) => x.play().catch(() => {})); } else { v.pause(); all.forEach((x) => x.pause()); } };

  useEffect(() => { setSlide(0); setPeek(null); setAt(0); setEd(null); setTrim(false); setPicking(null); setArmed(false); setCeNow(false); box.current?.scrollTo(0, 0); }, [id]);
  // Start with sound, but only when the window is on screen and in use: a hidden or background window
  // (opened by `hq review`, a test tab) stays paused so nothing plays out loud by itself. Hidden → pause.
  useEffect(() => {
    const v = vid.current; if (!v || !playable) return;
    v.muted = muted;
    if (document.visibilityState !== 'visible' || !document.hasFocus()) { v.pause(); return; }
    v.play().catch(() => { v.muted = true; setMuted(true); v.play().catch(() => {}); });
  }, [id, dual ? xv?.path : cur?.path, showNv?.v]);
  useEffect(() => {
    const hide = () => { if (document.visibilityState !== 'visible') vid.current?.pause(); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useEffect(() => {
    const f = (e) => {
      if (editText || trim || e.metaKey || e.ctrlKey || e.altKey) return; // the text editor has the keys; ⌘A, ⌘S and the like are the Mac's
      if (/input|textarea|select/i.test(document.activeElement?.tagName)) return;
      if (e.key === 'Escape' && item && peekR) { e.stopImmediatePropagation(); setPeek(null); }
      else if (item && peekR && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); const j = goneOrder.indexOf(peekK) + (e.key === 'ArrowRight' ? 1 : -1); if (goneOrder[j] !== undefined) setPeek(keyOf(gone[goneOrder[j]])); }
      else if (item && peekR && e.key === 'Enter') { e.preventDefault(); restoreSlide(peekK); }
      else if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); }
      else if ((e.key === ' ' || e.key === 'Enter') && document.activeElement?.matches?.('.pvw button:focus-visible, .pvw a:focus-visible')) return; // Tab got here: the key presses that button
      else if (e.key === ' ' && playable) { e.preventDefault(); toggle(); }
      else if (e.key === 'ArrowRight') { if (slides.length > 1 && slide < slides.length - 1) setSlide(slide + 1); else go(1); }
      else if (e.key === 'ArrowLeft') { if (slides.length > 1 && slide > 0) setSlide(slide - 1); else go(-1); }
      else if (review && item && (e.key === 's' || e.key === 'S') && canPost && !blocked && !item.byHand) { e.preventDefault(); openPicker(); }
      else if (item?.byHand && (e.key === 'a' || e.key === 'A') && canPost && !blocked && item.stage !== 'approved') { e.preventDefault(); setStage('approved'); }
      else if (review && (e.key === 'e' || e.key === 'E') && item?.kind === 'reel' && featureOn('edits')) { e.preventDefault(); openEdits(); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && item && !peekR && cutBtn) { e.preventDefault(); cutSlide(media.indexOf(dual ? shown : cur)); }
    };
    window.addEventListener('keydown', f, true);
    return () => window.removeEventListener('keydown', f, true);
  });

  if (!item) return <div className="pvw"><div className="pvw-load">{loadErr ? <Loading error={loadErr} retry={reload}><button className="btn" onClick={onClose}>Close</button></Loading> : <Icon name="Loader" className="spin" size={24} />}</div></div>;

  const c = clientInfo || item.clientInfo || {};
  const plats = c.platforms?.length ? c.platforms : ['instagram'];
  const t = plats.includes(tab) ? tab : plats[0];
  const text = capOf(item, t);
  // What Copy (and Cook) really puts under the post: the caption, then the signature and hashtags. Shown under it, so nothing is a surprise.
  const added = text && !clientMode ? fullCaption(item, t, { ...(settings || {}), utmDomains: '' }).slice(text.trim().length).trim() : '';
  const when = item.scheduled_at || item.published_at;
  const cover = thumbSrc(coverOf(item));
  const ratio = dual ? (shown?.w ? shown.w / shown.h : 4 / 5) : item.kind === 'reel' || item.kind === 'story' ? 9 / 16 : cur?.w ? cur.w / cur.h : 4 / 5;
  const xratio = xv?.w ? xv.w / xv.h : 9 / 16;
  const cratio = many ? many.reduce((n, c) => n + (c.media?.w ? c.media.w / c.media.h : 9 / 16), 0) : cmp?.media?.w ? cmp.media.w / cmp.media.h : 9 / 16;
  // A carousel in two languages (meta.translation): the English slide on the left, the card's own slide (the one that
  // posts) on the right, moving together.
  const tr = !dual && !cmp && !isVid ? item?.meta?.translation : null;
  const trCur = tr && cur ? translated(item, cur) : null;
  const bi = !!trCur;
  const trUrl = (m) => `/media/${id}/t/${tr.media.indexOf(m)}?v=${Math.round(m.mtime || 0)}-${m.size || 0}-${encodeURIComponent(m.name || '')}`;
  const stageRatio = dual ? ratio + xratio + 0.08 : cmp ? ratio + cratio + 0.08 : bi ? ratio * 2 + 0.08 : ratio; // the side buttons sit outside both creatives
  const labelOf = (ps) => ps.map((p) => PLATFORM[p]?.label || p).join(' · ');
  const blocked = blocking(item.checks || []).length > 0;
  // The owner decides here, in two buttons:
  // Schedule = post at the day and time on the calendar; Post now = right away (second tap confirms).
  // Either one queues the post for Claude, who sends it through Cook (server /publish, `hq queue`).
  const canPost = !clientMode && media.length > 0 && !['published', 'publishing'].includes(item.stage);
  const cook = item.meta?.cook?.status; // 'waiting' (Claude still has to send it) | 'sending' (HQ is) | 'sent' (it's in Cook) | 'approve' (Cook wants its own OK)
  const inCook = cookLocked(item);
  const queued = item.stage === 'scheduled' && !!cook;
  const fmtWhen = (d) => new Date(d).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(/\./g, '');
  const whenLabel = item.scheduled_at ? fmtWhen(item.scheduled_at) : null;
  const openPicker = () => {
    const base = item.scheduled_at && Date.parse(item.scheduled_at) > Date.now() ? item.scheduled_at : (() => { const d = new Date(Date.now() + 36e5); d.setMinutes(0, 0, 0); return d; })();
    setPicking(new Date(base));
  };
  const post = async (at) => {
    if (!at && !armed) { setArmed(true); setTimeout(() => setArmed(false), 4000); return; }
    if (!(await saveCaption())) return; // words still being typed go with it, or it doesn't go
    if (at && Date.parse(at) <= Date.now()) return toast('Pick a time that hasn\u2019t passed', 'err');
    setBusy(true);
    try {
      const r = await api(`/api/items/${id}/publish`, { method: 'POST', body: { ...(at ? { at: new Date(at).toISOString() } : {}), seen: seenOf(item) } });
      const sender = r?.meta?.cook?.status === 'sending' ? 'HQ is sending it to Cook' : 'Claude sends it to Cook';
      setPicking(null);
      const left = review && onApproved ? onApproved(id) : null;
      toast(!at ? `Posting now · ${sender}` : `Scheduled for ${fmtWhen(at)} · ${sender}${left ? ` · ${left} more` : ''}`);
      if (left === null) reload();
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false); setArmed(false);
  };
  // A client with nothing in Cook: Approve here, and the owner posts it by hand
  const setStage = async (stage) => {
    if (busy || !(await saveCaption())) return;
    setBusy(true);
    try {
      await api(`/api/items/${id}`, { method: 'PATCH', body: { stage, seen: seenOf(item) } });
      if (stage === 'approved') { setDid(id); await beat(); } // the check draws itself in the button, then the next one comes
      const left = stage === 'approved' && review && onApproved && showing.current === id ? onApproved(id) : null;
      toast(stage === 'approved' ? `Approved · post it by hand${left ? ` · ${left} more` : ''}` : 'Back in Review', 'ok', stage === 'approved' && item?.stage === 'review' ? undoStage(id, 'review', toast, reload) : null);
      if (left === null) reload();
    } catch (e) { toast(e.message, 'err'); }
    setBusy(false); setDid(null);
  };
  const unschedule = async () => {
    try { await api(`/api/items/${id}`, { method: 'PATCH', body: { stage: 'approved' } }); toast('Unscheduled'); reload(); }
    catch (e) { toast(e.message, 'err'); }
  };
  // Edits: open this reel's project in the Edits app (matched by name, or meta.editsProject).
  const openEdits = async () => {
    if (busy) return; setBusy(true); toast('Opening Edits…');
    try {
      const r = await api(`/api/items/${id}/edits`, { method: 'POST', body: { mode: 'project' } });
      toast(r.project ? `Opened “${r.project.name}” in Edits` : r.reason === 'nomatch' ? 'Edits is open · no project found for this post' : 'Edits is open');
    } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); }
  };
  // Quick caption fix without leaving the viewer. Marks the card edited so Drive scans never overwrite it.
  const saveCaption = async () => {
    if (!ed) return true;
    try { if (await keepWords(ed)) reload(); setEd(null); return true; } catch (e) { toast(e.message, 'err'); return false; }
  };
  const editing = ed ? ed.text : null;
  const rv = item.meta?.review;
  // The owner only sees what needs their decision: items with an `ask`
  // that isn't answered yet. Everything else is the maker's job and stays in meta.review for the log.
  // A post that already went out has nothing left to ask.
  const hasHooks = Array.isArray(item.meta?.hookOptions) && item.meta.hookOptions.length > 1;
  // A hook question is answered by the Hook picker below it, so it isn't asked twice.
  // A "Cover A or B?" question is answered once only one cover is left (the owner kept one here or told Claude in chat):
  // with no option slides on the card it isn't asked any more, so the alerts stay up to date.
  const optionAsk = (q) => /\b(cover|end slide|end)\b[^?]*\b(option|[A-C])\b/i.test(q);
  const asks = item.stage === 'published' ? [] : (rv?.items || []).filter((x) => x.ask && !/^(fixed|done|answered|not a fault|kept)/i.test(x.resolution || '') && !(hasHooks && /\bhook\b/i.test(x.ask)) && !(groups.size === 0 && optionAsk(x.ask)));
  // Hook options (meta.hookOptions: [{id, text, current, recommended}]), shown in the app. Picking one swaps the current hook for it in every caption that carries it.
  const hooks = Array.isArray(item.meta?.hookOptions) ? item.meta.hookOptions.filter((h) => h?.text) : [];
  const curHook = hooks.find((h) => h.current) || hooks.find((h) => Object.values(item.captions || {}).some((c) => (c || '').includes(h.text)));
  // The line in the captions that holds the current hook. Word for word first; if a caption was edited after the
  // options were written (e.g. a year dropped from hook A, so picking hook C changed nothing), the
  // caption line that shares most of the hook's words (at least 60%) stands in for it.
  const hookLine = (() => {
    if (!curHook) return null;
    const all = Object.values(item.captions || {}).join('\n');
    if (all.includes(curHook.text)) return curHook.text;
    const words = (t) => new Set((t.toLowerCase().match(/[a-z0-9']+/g) || []));
    const want = words(curHook.text);
    let best = null, score = 0;
    for (const line of new Set(all.split('\n').map((l) => l.trim()).filter(Boolean))) {
      const got = words(line);
      const both = [...want].filter((w) => got.has(w)).length;
      const s = both / Math.max(want.size, got.size, 1);
      if (s > score) { score = s; best = line; }
    }
    return score >= 0.6 ? best : null;
  })();
  const pickHook = async (h) => {
    if (!curHook || h.text === curHook.text || item.stage === 'published') return;
    const from = hookLine || curHook.text;
    const swap = (c) => (c || '').split(from).join(h.text);
    const caps = Object.fromEntries(Object.entries(item.captions || {}).map(([p, c]) => [p, swap(c)]));
    const hit = Object.entries(item.captions || {}).filter(([, c]) => (c || '').includes(from)).length;
    // Keep the old option's text in step with what the captions said, so switching back finds it word for word.
    const hookOptions = item.meta.hookOptions.map((o) => ({ ...o, ...(o.text === curHook.text && hookLine ? { text: hookLine } : {}), current: o.text === h.text }));
    try {
      await api(`/api/items/${id}`, { method: 'PATCH', body: { captions: caps, captionsWas: seenCaps(item), ...(item.caption ? { caption: swap(item.caption) } : {}), set: { hookOptions, edited: true } } });
      reload(); toast(hit ? `Hook ${h.id || ''} is in ${hit} caption${hit > 1 ? 's' : ''}` : `Hook ${h.id || ''} picked · the captions didn't carry the old hook word for word, so check them`);
    } catch (e) { toast(e.message, 'err'); }
  };
  // Option slides (cover A/B, end A/B): keep one with a tap, the rest go to Removed; Undo on the kept slide brings them back.
  const og = !clientMode && cur && !isVid && item?.stage !== 'published' ? groups.get(media.indexOf(cur)) : null;
  const lastPick = item?.meta?.optionUndo?.slice(-1)[0];
  const ownPick = !clientMode && !og && cur && lastPick?.keep === cur.path && item?.stage !== 'published';
  const pg = !og && cur && !isVid && item?.stage !== 'published' ? pages.find((p) => p.index === media.indexOf(cur)) : null;
  const pickOption = async () => {
    const at = media.indexOf(cur);
    setOptBusy(true);
    try {
      await api(`/api/items/${id}/media/pick`, { method: 'POST', body: { keep: at } });
      setSlide(at - og.members.filter((i) => i < at).length);
      reload();
      toast(`${og.label} ${og.letter} kept · the other${og.members.length > 2 ? 's' : ''} moved to Removed`);
    } catch (e) { toast(e.message, 'err'); }
    setOptBusy(false);
  };
  const undoPick = async () => {
    setOptBusy(true);
    try { await api(`/api/items/${id}/media/pick`, { method: 'POST', body: { undo: true } }); reload(); toast(`${lastPick.label} options are back`); }
    catch (e) { toast(e.message, 'err'); }
    setOptBusy(false);
  };
  // Cut slides from the strip under the carousel; Removed keeps them one tap from coming back.
  const imgCount = media.filter((m) => m.type === 'image').length;
  const gone = item?.meta?.removedSlides || [];
  const keyOf = (r) => r?.binPath || r?.entry?.path;
  // Removed slides in the carousel's own order (as built), not the order they were cut
  const built = item?.meta?.slideOrder || [];
  const goneOrder = gone.map((_, k) => k).sort((a, z) => {
    const ra = built.indexOf(gone[a].entry?.path), rz = built.indexOf(gone[z].entry?.path);
    return (ra < 0 ? 1e9 : ra) - (rz < 0 ? 1e9 : rz) || a - z;
  });
  const peekK = peek ? gone.findIndex((r) => keyOf(r) === peek) : -1;
  const peekR = peekK >= 0 && !isVid ? gone[peekK] : null;
  const goneUrl = (k) => `/media/${id}/r/${k}?v=${encodeURIComponent(keyOf(gone[k]) || '')}`;
  const strip = !clientMode && !swap && !isVid && !cmp && item?.stage !== 'published' && (imgCount > 1 || gone.length > 0);
  const over = imgCount - 10; // hq check: Instagram and Facebook take 10 slides at most (server/preflight.js)
  const cutSlide = async (n) => {
    if (busyRef.current || imgCount < 2) return;
    busyRef.current = true;
    setOptBusy(true);
    try {
      const r = await api(`/api/items/${id}/slides/remove`, { method: 'POST', body: { index: n, path: media[n]?.path } });
      if (r?.media) setData((d) => (d ? { ...d, media: r.media, meta: r.meta } : d));
      setPeek(null);
      if (n < slide || slide >= imgCount - 1) setSlide(Math.max(0, slide - 1));
      reload();
      const left = imgCount - 1 - 10;
      toast(`Slide ${n + 1} removed${left > 0 ? ` · ${left} more to cut` : left === 0 ? ' · 10 slides now' : ''}`);
    } catch (e) { toast(e.message, 'err'); reload(); }
    busyRef.current = false;
    setOptBusy(false);
  };
  const restoreSlide = async (k) => {
    if (busyRef.current || !gone[k]) return;
    busyRef.current = true;
    setOptBusy(true);
    try {
      const path = gone[k]?.entry?.path;
      const r = await api(`/api/items/${id}/slides/restore`, { method: 'POST', body: { key: keyOf(gone[k]) } });
      const at = (r.media || []).findIndex((m) => m.path === path);
      if (r?.media) setData((d) => (d ? { ...d, media: r.media, meta: r.meta } : d));
      setPeek(null);
      if (at >= 0) setSlide(at);
      reload();
      toast(at >= 0 ? `Back in as slide ${at + 1}` : 'Slide is back');
    }
    catch (e) { toast(e.message, 'err'); reload(); }
    busyRef.current = false;
    setOptBusy(false);
  };
  const cutBtn = peekR ? (
    <button className="pvw-go pvw-textbtn" onClick={() => restoreSlide(peekK)} disabled={optBusy} title="Put this slide back in its place (Enter)"><Icon name="Undo2" size={18} />Put this slide back</button>
  ) : strip && imgCount > 1 && cur?.type === 'image' && !og && (
    <button className="pvw-go alt pvw-textbtn pvw-cut" onClick={() => cutSlide(media.indexOf(dual ? shown : cur))} disabled={optBusy} title="Remove this slide (Delete). It goes to Removed under the slides, one tap from coming back"><Icon name="Trash2" size={18} />Remove slide {slide + 1}</button>
  );

  return (
    <div className={`pvw ${leaving ? 'out' : ''}`} ref={box} role="dialog" aria-label={titleOf(item)} onScroll={(e) => e.currentTarget.classList.toggle('down', e.currentTarget.scrollTop > 8)}>
      {cover && <img className="pvw-amb" src={cover} alt="" />}
      <header className="pvw-h">
        {c.avatar && <img className="pvw-av" src={c.avatar} alt="" />}
        <div className="pvw-t">
          <b className="ellip">{titleOf(item)}</b>
          <span className="ellip">{review && k >= 0 && ids.length > 1 && <i className="pvw-kn">{k + 1} of {ids.length} · </i>}{[item.meta?.place, when && new Date(when).toLocaleDateString('en-CA', { weekday: 'long', month: 'long', day: 'numeric' })].filter(Boolean).join(' · ')}</span>
        </div>
        <span className="grow" />
        {review && k >= 0 && <span className="pvw-st">{k + 1} of {ids.length} to review</span>}
        {!review && !clientMode && <span className="pvw-st">{isPlanned(item) ? 'Planned' : STAGES[item.stage]?.label}{item.stage === 'published' ? '' : { waiting: ' · waiting for Cook', sending: ' · sending to Cook', sent: ' · in Cook', approve: ' · approve it in Cook', failed: ' · Cook refused it' }[cook] || ''}</span>}
        <button className="pvw-x" onClick={close} aria-label="Close"><Icon name="X" size={20} /></button>
      </header>

      <div className={`pvw-stage ${dual || cmp || bi ? 'dual' : ''} ${many ? 'many' : ''} ${strip && gone.length && !dual ? 'gone' : ''} ${ceOpen && !clientMode && (askSlides || isVid && item.kind === 'reel') ? 'ce' : ''}`} style={{ '--r': stageRatio, '--sum': bi ? ratio * 2 : ratio + (cmp ? cratio : xratio) }} onClick={(e) => e.target === e.currentTarget && close()}>
        {/* Left of the video: the reel's own tools. Right: the decision, big. */}
        {!clientMode && item.kind === 'reel' && (
          <div className="pvw-side l">
            {isVid && item.stage !== 'published' && <button className={`pvw-tool ${ceOpen ? 'on' : ''}`} onClick={() => { setCeOpen((o) => !o); setCoverOpen(false); }} title="Ask Claude to change the video: text, captions, cuts, zooms, sound. Or the words of the post"><Icon name="Sparkles" size={18} />Edit with Claude</button>}
            {isVid && !['published', 'publishing'].includes(item.stage) && !inCook && <button className="pvw-tool" {...why(trimHeld(item))} onClick={() => setTrim(true)} title="Trim the ends, cut out the middle, join clips"><Icon name="Scissors" size={18} />Trim</button>}
            {isVid && item.stage !== 'published' && <button className={`pvw-tool ${coverOpen ? 'on' : ''}`} onClick={() => { setCoverOpen((o) => !o); setCeOpen(false); }} title="Pick the cover: Suggested, Choose frame or Upload image"><Icon name="Image" size={18} />Thumbnail</button>}
            {onEdit && <button className="pvw-tool" onClick={() => onEdit(id)} title="Open the full post: script, captions, files"><Icon name="Pencil" size={18} />Edit post</button>}
            {featureOn('edits') && <button className="pvw-tool" onClick={openEdits} disabled={busy} title="Open this reel in Edits (E)"><img src="/app-icons/edits.png" alt="" />Open in Edits</button>}
            {coverOpen && isVid && <div className="pvw-cover"><CoverPicker item={item} onChange={reload} disabled={item.stage === 'published'} /></div>}
            {ceOpen && isVid && <ClaudeEdit item={item} reload={reload} onNew={(arrived) => { keepAt.current = null; showNew(arrived); }} openCover={() => { setCeOpen(false); setCoverOpen(true); }} />}
          </div>
        )}
        {askSlides && item.kind !== 'reel' && (
          <div className="pvw-side l">
            <button className={`pvw-tool ${ceOpen ? 'on' : ''}`} onClick={() => setCeOpen((o) => !o)} title="Ask Claude to change the slides: the words, how big they are, where they sit. Or the words of the post"><Icon name="Sparkles" size={18} />Edit with Claude</button>
            {onEdit && <button className="pvw-tool" onClick={() => onEdit(id)} title="Open the full post: captions, hook, notes"><Icon name="Pencil" size={18} />Edit post</button>}
            {ceOpen && <ClaudeEdit item={item} kind="slides" reload={reload} onNew={(arrived) => { showNew(arrived); setPeek(null); const e = newSlides(item); if (e && !e.slides[slideName(cur)]) setSlide(Math.max(0, media.findIndex((m) => e.slides[slideName(m)]))); }} />}
          </div>
        )}
        {!clientMode && item.stage === 'published' && (item.meta?.cook?.live || item.meta?.firstComment || item.meta?.postedVia === 'hand') && (
          <div className="pvw-side r">
            <div className="pvw-pick">
              <span className="pvw-when"><Icon name="CircleCheck" size={18} />It’s live</span>
              {item.meta?.postedVia === 'hand' ? <HandPost item={item} plats={plats} reload={reload} /> : <><PostedOn item={item} /><Numbers item={item} /><FirstComment item={item} /></>}
            </div>
          </div>
        )}
        {canPost && (
          <div className="pvw-side r">
            {item.byHand ? (
              <>
                {item.stage === 'approved' && did !== id ? (
                  <div className="pvw-pick">
                    <span className="pvw-when"><Icon name="CircleCheck" size={18} />Approved</span>
                    <span className="pvw-sub">{c.name || 'This space'} isn't in Cook, so this one is yours to post.</span>
                    <HandPost item={item} plats={plats} reload={reload} />
                    {!Object.keys(item.meta?.handPosts || {}).length && <button className="pvw-ghost" onClick={() => setStage('review')} disabled={busy}>Undo approve</button>}
                  </div>
                ) : (
                  <>
                    <button className="pvw-go" onClick={() => setStage('approved')} aria-busy={busy} title="Approve (A)" {...why(did !== id && whyBlocked(item.checks))}><StateIcon name="Check" busy={busy} done={did === id} size={20} />{did === id ? 'Approved' : 'Approve'}</button>
                    <span className="pvw-sub">{c.name || 'This space'} isn't in Cook, so you post it by hand. Approve it and the files and captions are ready here.{whenLabel ? (Date.parse(item.scheduled_at) < Date.now() ? ` Its day went by (${whenLabel}).` : ` Planned for ${whenLabel}.`) : ''}</span>
                  </>
                )}
                {pg && !peekR && <button className="pvw-go alt pvw-textbtn" onClick={() => setEditText(pg)} title="Move, resize or rewrite this slide's text"><Icon name="Move" size={18} />Edit text · slide {slide + 1}</button>}
                {cutBtn}
              </>
            ) : picking !== null ? (
              <div className="pvw-pick">
                <b>When should it post?</b>
                <DateTimePick value={picking} onChange={setPicking} />
                <button className="pvw-go" onClick={() => post(picking)} disabled={busy || !picking} {...why(whyBlocked(item.checks))}><StateIcon name="CalendarClock" busy={busy} size={20} />Schedule it</button>
                <span className="pvw-sub">{fmtWhen(picking)}{picking.getFullYear() !== new Date().getFullYear() ? `, ${picking.getFullYear()}` : ''}</span>
                <button className="pvw-ghost" onClick={() => setPicking(null)}>Cancel</button>
              </div>
            ) : queued ? (
              <div className="pvw-pick">
                <span className="pvw-when"><Icon name={cook === 'sent' ? 'CircleCheck' : cook === 'sending' ? 'Loader' : 'Clock'} className={cook === 'sending' ? 'spin' : undefined} size={18} />{whenLabel}</span>
                {(inCook || item.meta?.cook?.back) && <PostedOn item={item} />}
                <span className="pvw-sub">{{ sent: 'In Cook. It posts on its own.', sending: 'HQ is sending it to Cook…', approve: 'In Cook. Approve it there and it posts on its own.' }[inCook ? cook : 'back'] || (item.meta?.cook?.back ? 'Not going out yet.' : 'Scheduled. Claude is sending it to Cook.')}</span>
                {cook === 'approve' && item.meta?.cook?.url && <a className="pvw-ghost" href={item.meta.cook.url} target="_blank" rel="noreferrer">Approve in Cook</a>}
                {!inCook && <button className="pvw-ghost" onClick={openPicker}>Change time</button>}
                {!inCook && <button className="pvw-ghost" onClick={unschedule}>Unschedule</button>}
              </div>
            ) : (
              <>
                {cook === 'failed' && item.error && <span className="pvw-sub pvw-err">{item.error}</span>}
                <button className="pvw-go" onClick={openPicker} disabled={busy} title="Choose the day and time (S)" {...why(whyBlocked(item.checks))}><Icon name="CalendarClock" size={20} />Schedule</button>
                <button className={`pvw-go alt ${armed ? 'armed' : ''}`} onClick={() => post(null)} disabled={busy} {...why(whyBlocked(item.checks))}><StateIcon name="Send" busy={busy} size={19} />{armed ? 'Tap again to send' : 'Send to Cook now'}</button>
                {whenLabel && <span className="pvw-sub">On the calendar for {whenLabel}</span>}
                {/* Edit text sits with the buttons, never over the slide */}
                {pg && !peekR && <button className="pvw-go alt pvw-textbtn" onClick={() => setEditText(pg)} title="Move, resize or rewrite this slide's text"><Icon name="Move" size={18} />Edit text · slide {slide + 1}</button>}
                {cutBtn}
              </>
            )}
          </div>
        )}
        {dual ? (
          <div key={id} className="pvw-pair">
            <div className="pvw-media" style={{ '--r': ratio, transformOrigin: origin }}>
              <img key={shown.path} src={slideUrl(shown)} alt="" style={shown.thumb ? { background: `url(${thumbSrc(shown.thumb)}) center / contain no-repeat` } : undefined} />
              {slides.length > 1 && <>
                {slide > 0 && <button className="pvw-sl l" onClick={() => setSlide(slide - 1)} aria-label="Previous slide"><Icon name="ChevronLeft" size={20} /></button>}
                {slide < slides.length - 1 && <button className="pvw-sl r" onClick={() => setSlide(slide + 1)} aria-label="Next slide"><Icon name="ChevronRight" size={20} /></button>}
                <div className="pvw-dots">{slides.map((_, n) => <i key={n} className={n === slide ? 'on' : ''} />)}</div>
                <span className="pvw-num">{Math.min(slide, slides.length - 1) + 1} / {slides.length}</span>
              </>}
              <span className="pvw-lbl">{swap ? (extra.label || labelOf(extra.platforms || [])) : labelOf(extra.basePlatforms || plats.filter((p) => !(extra.platforms || []).includes(p)))}</span>
            </div>
            <div className="pvw-media" style={{ '--r': xratio, transformOrigin: origin }}>
                <video ref={vid} src={xvUrl} poster={xv.thumb ? thumbSrc(xv.thumb) : undefined} playsInline loop preload="auto" onClick={toggle}
                    onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)} />
                  {paused && <button className="pvw-play" onClick={toggle} aria-label="Play"><Icon name="Play" size={34} fill="currentColor" /></button>}
                  <div className="pvw-bar" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); if (vid.current?.duration) vid.current.currentTime = ((e.clientX - r.left) / r.width) * vid.current.duration; }}><i style={{ width: `${xv.duration ? (at / xv.duration) * 100 : 0}%` }} /></div>
                  <button className="pvw-snd" onClick={() => { const v = vid.current; v.muted = !v.muted; setMuted(v.muted); }} aria-label={muted ? 'Turn sound on' : 'Turn sound off'}><Icon name={muted ? 'VolumeX' : 'Volume2'} size={18} /></button>
              <span className="pvw-lbl">{swap ? labelOf(extra.basePlatforms || plats.filter((p) => !(extra.platforms || []).includes(p))) : (extra.label || labelOf(extra.platforms || []))}</span>
            </div>
          </div>
        ) : cmp ? (
          <div key={id} className={`pvw-pair ${many ? 'many' : ''}`}>
            <div className="pvw-media" style={{ '--r': ratio, transformOrigin: origin }}>
              <video ref={vid} src={mediaUrl(id, media.indexOf(cur), cur)} poster={cover || undefined} playsInline loop preload="auto" onClick={toggle}
                onPlay={() => { setPaused(false); follow(false); }} onPause={() => { setPaused(true); follow(true); }} onSeeked={() => follow(true)} onTimeUpdate={(e) => { setAt(e.currentTarget.currentTime); follow(false); }} />
              {paused && <button className="pvw-play" onClick={toggle} aria-label="Play"><Icon name="Play" size={34} fill="currentColor" /></button>}
              <div className="pvw-bar" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); if (vid.current?.duration) vid.current.currentTime = ((e.clientX - r.left) / r.width) * vid.current.duration; }}><i style={{ width: `${cur.duration ? (at / cur.duration) * 100 : 0}%` }} /></div>
              <button className="pvw-snd" onClick={() => { const v = vid.current; v.muted = !v.muted; setMuted(v.muted); }} aria-label={muted ? 'Turn sound on' : 'Turn sound off'}><Icon name={muted ? 'VolumeX' : 'Volume2'} size={18} /></button>
              <span className="pvw-lbl">{cmp.baseLabel || 'On the card now'}</span>
            </div>
            {many ? many.map((c, n) => (
              <div key={n} className="pvw-media" style={{ '--r': c.media?.w ? c.media.w / c.media.h : 9 / 16, transformOrigin: origin }}>
                <video ref={(el) => { vids.current[n] = el; }} src={`/media/${id}/c/${n}?v=${Math.round(c.media?.mtime || 0)}-${c.media?.size || 0}`} muted playsInline loop preload="auto" autoPlay onClick={toggle} />
                {paused && <button className="pvw-play" onClick={toggle} aria-label="Play"><Icon name="Play" size={34} fill="currentColor" /></button>}
                <span className="pvw-lbl">{c.label}</span>
              </div>
            )) : (
            <div className="pvw-media" style={{ '--r': cratio, transformOrigin: origin }}>
              <video ref={vid2} src={`/media/${id}/c?v=${Math.round(cmp.media.mtime || 0)}-${cmp.media.size || 0}`} muted playsInline loop preload="auto" onClick={toggle} onLoadedData={() => follow(true)} />
              {paused && <button className="pvw-play" onClick={toggle} aria-label="Play"><Icon name="Play" size={34} fill="currentColor" /></button>}
              <span className="pvw-lbl">{cmp.label || 'Other version'}</span>
            </div>
            )}
          </div>
        ) : (
        <div key={id} className={bi && !peekR ? 'pvw-pair' : 'pvw-solo'}>
        {bi && !peekR && (
          <div className="pvw-media" style={{ '--r': trCur.w ? trCur.w / trCur.h : ratio, transformOrigin: origin }}>
            <img key={trCur.path} src={trUrl(trCur)} alt="" style={trCur.thumb ? { background: `url(${thumbSrc(trCur.thumb)}) center / contain no-repeat` } : undefined} />
            {media.length > 1 && <span className="pvw-num">{Math.min(slide, media.length - 1) + 1} / {media.length}</span>}
            <span className="pvw-lbl">{tr.label || 'English'}</span>
          </div>
        )}
        <div className="pvw-media" style={{ '--r': ratio, transformOrigin: origin }} {...swipe}>
          {bi && !peekR && <span className="pvw-lbl">{tr.baseLabel || 'Français'} · posts</span>}
          {wontOpen(cur) && !nv && <Shut m={cur} />}
          {isVid ? (
            <>
              {nv && <div className="seg pvw-nv v"><button className={showNv ? 'on' : ''} onClick={() => showNv || flip(false)}>New</button><button className={showNv ? '' : 'on'} onClick={() => showNv && flip(true)}>Now</button></div>}
              <video ref={vid} src={showNv ? `/media/${id}/e?v=${showNv.v}` : mediaUrl(id, media.indexOf(cur), cur)} poster={showNv ? undefined : cover || undefined} playsInline loop preload="auto" onClick={toggle}
                onLoadedMetadata={(e) => { if (keepAt.current != null) { e.currentTarget.currentTime = Math.min(keepAt.current, Math.max(0, e.currentTarget.duration - 0.2)); keepAt.current = null; } }}
                onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)} />
              {paused && <button className="pvw-play" onClick={toggle} aria-label="Play"><Icon name="Play" size={34} fill="currentColor" /></button>}
              <div className="pvw-bar" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); if (vid.current?.duration) vid.current.currentTime = ((e.clientX - r.left) / r.width) * vid.current.duration; }}><i style={{ width: `${cur.duration ? (at / (showNv?.total || cur.duration)) * 100 : 0}%` }} /></div>
              <button className="pvw-snd" onClick={() => { const v = vid.current; v.muted = !v.muted; setMuted(v.muted); }} aria-label={muted ? 'Turn sound on' : 'Turn sound off'}><Icon name={muted ? 'VolumeX' : 'Volume2'} size={18} /></button>
            </>
          ) : peekR ? (
            <>
              <img key={peek} src={goneUrl(peekK)} alt="" />
              {goneOrder.indexOf(peekK) > 0 && <button className="pvw-sl l" onClick={() => setPeek(keyOf(gone[goneOrder[goneOrder.indexOf(peekK) - 1]]))} aria-label="Previous removed slide"><Icon name="ChevronLeft" size={20} /></button>}
              {goneOrder.indexOf(peekK) < goneOrder.length - 1 && <button className="pvw-sl r" onClick={() => setPeek(keyOf(gone[goneOrder[goneOrder.indexOf(peekK) + 1]]))} aria-label="Next removed slide"><Icon name="ChevronRight" size={20} /></button>}
              <div className="pvw-opt">
                <span>Removed</span>
                <button onClick={() => restoreSlide(peekK)} disabled={optBusy}>Put it back</button>
                <button className="ghost" onClick={() => setPeek(null)} title="Back to the post (Esc)" aria-label="Back to the post"><Icon name="X" size={14} /></button>
              </div>
            </>
          ) : cur ? (
            <>
              {nsUrl(cur) && <div className="seg pvw-nv"><button className={ceNow ? '' : 'on'} onClick={() => setCeNow(false)}>New</button><button className={ceNow ? 'on' : ''} onClick={() => setCeNow(true)}>Now</button></div>}
              <img key={cur.path} src={picUrl(cur)} alt="" style={cur.thumb ? { background: `url(${thumbSrc(cur.thumb)}) center / contain no-repeat` } : undefined} />
              {media.length > 1 && <>
                {slide > 0 && <button className="pvw-sl l" onClick={() => setSlide(slide - 1)} aria-label="Previous slide"><Icon name="ChevronLeft" size={20} /></button>}
                {slide < media.length - 1 && <button className="pvw-sl r" onClick={() => setSlide(slide + 1)} aria-label="Next slide"><Icon name="ChevronRight" size={20} /></button>}
                <div className="pvw-dots">{media.map((_, n) => <i key={n} className={n === slide ? 'on' : ''} />)}</div>
                <span className="pvw-num">{Math.min(slide, media.length - 1) + 1} / {media.length}</span>
              </>}
              {og && (
                <div className="pvw-opt">
                  <span>{og.label} · option {og.letter} of {og.members.length}{og.desc ? ` · ${og.desc}` : ''}</span>
                  <button onClick={pickOption} disabled={optBusy}>Use this one</button>
                </div>
              )}
              {ownPick && (
                <div className="pvw-opt">
                  <span>Your pick · {lastPick.label} {lastPick.letter}</span>
                  <button className="ghost" onClick={undoPick} disabled={optBusy}>Undo</button>
                </div>
              )}
            </>
          ) : cover ? <><img src={cover} alt="" /><span className="pvw-soon">{KINDS[item.kind]?.label} coming</span></>
            : <span className="pvw-none"><Icon name={KINDS[item.kind]?.icon} size={32} />{titleOf(item)}</span>}
        </div>
        </div>
        )}
        {k > 0 && <button className="pvw-nav l" onClick={() => go(-1)} aria-label="Previous post"><Icon name="ChevronLeft" size={26} /></button>}
        {k >= 0 && k < ids.length - 1 && <button className="pvw-nav r" onClick={() => go(1)} aria-label="Next post"><Icon name="ChevronRight" size={26} /></button>}
      </div>

      {strip && (
        <div className="pvw-strip">
          <span className={`pvw-strip-n ${over > 0 ? 'over' : ''}`}>{imgCount} slide{imgCount === 1 ? '' : 's'}{over > 0 ? ` · cut ${over} to get to 10` : ''}</span>
          <div className="pvw-strip-row">
            {media.map((m, n) => m.type === 'image' && (
              <div key={m.path} className={`pvw-th ${n === slide && !peekR ? 'on' : ''} ${nsUrl(m) ? 'new' : ''}`}>
                <button className="pvw-th-img" onClick={() => { setPeek(null); setSlide(n); }} title={`Slide ${n + 1}`}>
                  <img src={picUrl(m)} alt="" /><i>{n + 1}</i>
                </button>
                {imgCount > 1 && <button className="pvw-th-x" onClick={() => cutSlide(n)} disabled={optBusy} title={`Remove slide ${n + 1}`} aria-label={`Remove slide ${n + 1}`}><Icon name="X" size={13} /></button>}
              </div>
            ))}
          </div>
          {gone.length > 0 && (
            <div className="pvw-strip-row gone">
              <span className="pvw-strip-sep">Removed · tap to look, ↺ to put back</span>
              {goneOrder.map((k) => (
                <div key={keyOf(gone[k]) || k} className={`pvw-th gone ${peekK === k ? 'on' : ''}`}>
                  <button className="pvw-th-img" onClick={() => setPeek(keyOf(gone[k]))} title="Look at this removed slide">
                    <img src={goneUrl(k)} alt="" />
                  </button>
                  <button className="pvw-th-x back" onClick={() => restoreSlide(k)} disabled={optBusy} title="Put this slide back" aria-label="Put this slide back"><Icon name="Undo2" size={12} /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <section className="pvw-caps" ref={caps}>
        {!clientMode && asks.length > 0 && (
          <div className="pvw-rv warn">
            <b>Question for you</b>
            {asks.map((x, n) => <p key={n}><Icon name="HelpCircle" size={15} />{x.ask}</p>)}
          </div>
        )}
        {!clientMode && hooks.length > 1 && (
          <div className="pvw-hooks">
            <b>Hook</b>
            {hooks.map((h) => {
              const on = curHook && h.text === curHook.text;
              return (
                <button key={h.id || h.text} className={`pvw-hook ${on ? 'on' : ''}`} onClick={() => pickHook(h)} disabled={on || item.stage === 'published'} title={on ? 'In the captions now' : 'Use this hook in every caption'}>
                  <i>{h.id}</i><span>{h.text}</span>{on ? <em>In use</em> : h.recommended ? <em className="rec">Recommended</em> : null}
                </button>
              );
            })}
          </div>
        )}
        {!clientMode && item.stage !== 'published' && <Checks item={item} onChange={reload} />}
        <div className="pvw-tabs" role="tablist">
          {plats.map((p) => (
            <button key={p} role="tab" aria-selected={t === p} className={`${t === p ? 'on' : ''} ${capOf(item, p) ? '' : 'none'}`}
              onClick={async () => { if (p !== t && !(await saveCaption())) return; setTab(p); caps.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }}>
              <Icon name={PLATFORM[p].icon} size={18} />{PLATFORM[p].label}
            </button>
          ))}
        </div>
        <div className="pvw-cap" key={t}>
          {editing !== null
            ? <textarea className="pvw-edit" value={editing} onChange={(e) => setEd({ ...ed, text: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) saveCaption(); }} aria-label={`${PLATFORM[ed.p].label} caption`} rows={Math.min(18, editing.split('\n').length + 2)} autoFocus />
            : text ? <><p>{text}</p>{added && <p className="pvw-added" title="Added when it's copied or posted">{added}</p>}</> : <p className="none">{item.writing ? 'Claude is writing this one…' : `No ${PLATFORM[t].label} caption yet`}</p>}
          <div className="pvw-cf">
            {editing !== null ? <>
              <button className="btn primary sm" onClick={saveCaption}><Icon name="Check" size={14} />Save</button>
              <button className="btn ghost sm" onClick={() => setEd(null)}>Cancel</button>
            </> : <>
              {text && <CopyBtn key={t} className="btn ghost sm" get={() => (clientMode ? text : fullCaption(item, t, settings || {}))}>Copy</CopyBtn>}
              {!clientMode && !['published', 'publishing'].includes(item.stage) && <button className="btn ghost sm" {...why(sentWords(item, t) && 'Cook has these words already. Cancel it in Cook to change them')} onClick={() => setEd({ id, p: t, text, was: text })}><Icon name="Pencil" size={14} />Edit caption</button>}
            </>}
            {text && !clientMode && <span className="mono">{countFor(t, [editing ?? text, added].filter(Boolean).join('\n\n'))} / {PLATFORM[t].limit}</span>}
            <span className="grow" />
            {item.meta?.music && item.kind === 'reel' && <span className="pvw-m"><Icon name="Music2" size={14} />{item.meta.music}</span>}
            {isVid && cur.duration && <span className="mono">{dur(cur.duration)}</span>}
          </div>
        </div>
      </section>
      {trim && <VideoEditor item={item} reload={reload} onClose={() => setTrim(false)} />}
      {editText && (
        <SlideEditor id={id} index={editText.index} slot={editText.slot} lang={editText.lang} also={editText.also} page={editText.page} edit={editText.edit}
          ratio={media[editText.index]?.w && media[editText.index]?.h ? media[editText.index].w / media[editText.index].h : 0.8}
          onClose={() => setEditText(null)}
          onSaved={() => { setEditText(null); reload(); }} />
      )}
    </div>
  );
}

// Pre-flight (server/preflight.js): only the answer. "All clear" with when the website was checked,
// or one short line per problem. Red blocks Schedule; amber doesn't. "It's fine" clears a line for this post.
function Checks({ item, onChange }) {
  const toast = useToast();
  const all = item.checks || [];
  const pending = all.some((c) => c.pending);
  const fails = all.filter((c) => !c.ok && c.level !== 'info').sort((a, b) => (a.level === 'error' ? -1 : 1) - (b.level === 'error' ? -1 : 1));
  const site = all.find((c) => c.id === 'listing' && c.ok);
  const fine = async (c) => {
    try { await api(`/api/items/${item.id}/checks/ok`, { method: 'POST', body: { check: c.id, label: c.label } }); onChange?.(); }
    catch (e) { toast(e.message, 'err'); }
  };
  if (!fails.length) {
    return (
      <div className="pvw-rv ok mini">
        <Icon name={pending ? 'Loader' : 'CircleCheck'} size={14} className={pending ? 'spin' : ''} />
        {pending ? 'Checking the video and slides…' : 'All clear'}
        {site && <span className="pvw-ck-site">· {site.label}</span>}
      </div>
    );
  }
  const red = fails.some((c) => c.level === 'error');
  return (
    <div className={`pvw-rv pvw-ck ${red ? 'bad' : 'warn'}`}>
      <b><Icon name={red ? 'OctagonAlert' : 'TriangleAlert'} size={15} />{red ? 'Fix before posting' : 'Have a look'}{pending && <span className="mono"> · still checking</span>}</b>
      {fails.map((c) => (
        <p key={c.id} className={c.level}>
          <i className="pvw-ck-dot" />
          <span className="grow">{c.label}</span>
          {!c.must && <button className="pvw-ck-ok" onClick={() => fine(c)} title="Mark this as fine for this post">It’s fine</button>}
        </p>
      ))}
    </div>
  );
}

// Month names, not numbers ("Nov" instead of 11), in the owner's preferred spelling.
const MONTHS = ['Jan', 'Feb', 'March', 'April', 'May', 'June', 'July', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function DateTimePick({ value, onChange }) {
  const d = value;
  const set = (fn) => { const x = new Date(d); fn(x); onChange(x); };
  const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();
  // No year box: the year is this year, or next year when the month and day have already passed.
  const place = (x, m, day) => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let y = today.getFullYear();
    const at = (yy) => new Date(yy, m, Math.min(day, daysIn(yy, m)));
    if (at(y) < today) y += 1;
    x.setFullYear(y, m, Math.min(day, daysIn(y, m)));
  };
  const setMonth = (m) => set((x) => place(x, m, x.getDate()));
  const setDay = (day) => set((x) => place(x, x.getMonth(), day));
  const h12 = d.getHours() % 12 || 12;
  const pm = d.getHours() >= 12;
  const setHour = (h, isPm) => set((x) => x.setHours((h % 12) + (isPm ? 12 : 0)));
  const mins = [...new Set([...Array.from({ length: 12 }, (_, i) => i * 5), d.getMinutes()])].sort((a, b) => a - b);
  return (
    <div className="pvw-dtp">
      <div className="pvw-dt">
        <select value={d.getMonth()} onChange={(e) => setMonth(+e.target.value)} aria-label="Month">{MONTHS.map((m, i) => <option key={m} value={i}>{m}</option>)}</select>
        <select value={d.getDate()} onChange={(e) => setDay(+e.target.value)} aria-label="Day">{Array.from({ length: daysIn(d.getFullYear(), d.getMonth()) }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select>
      </div>
      <div className="pvw-dt">
        <select value={h12} onChange={(e) => setHour(+e.target.value, pm)} aria-label="Hour">{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select>
        <select value={d.getMinutes()} onChange={(e) => set((x) => x.setMinutes(+e.target.value))} aria-label="Minute">{mins.map((m) => <option key={m} value={m}>{String(m).padStart(2, '0')}</option>)}</select>
        <select value={pm ? 'pm' : 'am'} onChange={(e) => setHour(h12, e.target.value === 'pm')} aria-label="AM or PM"><option value="am">AM</option><option value="pm">PM</option></select>
      </div>
    </div>
  );
}

// Posting by hand, from the viewer. On an iPhone: Get the files, then Share opens the share sheet (Save Video, or
// straight into Instagram). Two taps because iOS refuses a share that starts after a long download. On this Mac: Show
// in Finder. Elsewhere: download. Then copy each platform's caption and mark it posted; the last mark publishes the
// post (Undo in the toast takes it back).
// On a phone the files come by themselves once the day is here, so Share is one tap; an app's row copies its caption and
// opens the app.
const APPS = {
  instagram: ['instagram://app', 'https://www.instagram.com/'], facebook: ['fb://', 'https://www.facebook.com/'], tiktok: ['tiktok://', 'https://www.tiktok.com/tiktokstudio/upload'],
  youtube: ['youtube://', 'https://studio.youtube.com/'], linkedin: ['linkedin://', 'https://www.linkedin.com/feed/'], linkedin_page: ['linkedin://', 'https://www.linkedin.com/feed/'],
};
const HOSTS = { instagram: /instagram\.com/i, facebook: /facebook\.com|fb\.(com|watch|me)/i, tiktok: /tiktok\.com/i, youtube: /youtu\.?be/i, linkedin: /linkedin\.com|lnkd\.in/i, linkedin_page: /linkedin\.com|lnkd\.in/i };
// Nothing sends the first comment (Cook posts the caption only), so it's here to copy at the moment it's needed.
function FirstComment({ item }) {
  const toast = useToast();
  const text = (item.meta?.firstComment || '').trim();
  if (!text) return null;
  return (
    <div className="hp-list">
      <div className="hp-row"><button className="hp-open" onClick={() => toClipboard(text).then(() => toast('First comment copied'), (e) => toast(e.message, 'err'))} title={text}>
        <Icon name="MessageCircle" size={16} /><span className="hp-name">Copy the first comment<i className="hp-clip">{text}</i></span></button></div>
    </div>
  );
}

function HandPost({ item, plats, reload }) {
  const toast = useToast();
  const dialog = useDialog();
  const [files, setFiles] = useState(null);
  const [getting, setGetting] = useState(false);
  const [busy, setBusy] = useState(null);
  const [went, setWent] = useState(null); // the app just opened: its circle is the next tap
  const marks = item.meta?.handPosts || {};
  const live = item.stage === 'published'; // posted everywhere: only the links are left to add
  const read = useNumbers(item); // HQ often finds the post itself, link and numbers
  const found = (p) => read?.rows?.find((r) => r.platform === p);
  const { data: settings } = useLive('/api/plan/settings');
  const media = item.media || [];
  const filesKey = `${item.id} ${media.map((m) => `${m.path}@${m.mtime || ''}`).join()}`; // a new cut is a new file: Share never sends the old one
  const touch = window.matchMedia?.('(pointer: coarse)').matches;
  const onThisMac = ['localhost', '127.0.0.1'].includes(location.hostname) || !!window.webkit?.messageHandlers?.hqBar;
  const call = (body) => api(`/api/items/${item.id}/hand-posted`, { method: 'POST', body: { platforms: plats, ...body } }).then((r) => { if (r?.error) throw new Error(r.error); return r; });

  const mine = useRef(null); // which files are being fetched: an answer for older ones is dropped
  const get = async () => {
    const forFiles = filesKey; mine.current = forFiles;
    if (onThisMac && !touch) {
      try { const r = await api(`/api/items/${item.id}/reveal`, { method: 'POST' }); if (r?.error) throw new Error(r.error); } catch (e) { toast(e.message, 'err'); }
      return;
    }
    setGetting(true);
    try {
      const base = niceTitle(item).slice(0, 40).replace(/[^\w\- ]+/g, '').trim() || 'post';
      const list = [];
      for (let i = 0; i < media.length; i++) {
        const m = media[i];
        const r = await fetch(mediaUrl(item.id, i, m));
        if (!r.ok) throw new Error(`Couldn't get ${m.name || `file ${i + 1}`}`);
        const blob = await r.blob();
        const ext = (m.name || m.path || '').match(/\.[a-z0-9]+$/i)?.[0] || (m.type === 'video' ? '.mp4' : '.jpg');
        list.push(new File([blob], `${base}${media.length > 1 ? ` ${i + 1}` : ''}${ext}`, { type: blob.type || (m.type === 'video' ? 'video/mp4' : 'image/jpeg') }));
      }
      if (mine.current !== forFiles) return; // the post got a new version meanwhile: that one is on its way
      if (navigator.canShare?.({ files: list })) setFiles(list);
      else {
        for (const f of list) { const u = URL.createObjectURL(f); const a = document.createElement('a'); a.href = u; a.download = f.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60e3); }
        toast(`Downloaded ${list.length} file${list.length > 1 ? 's' : ''}`);
      }
    } catch (e) { if (mine.current === forFiles) toast(e.message, 'err'); }
    if (mine.current === forFiles) setGetting(false);
  };
  useEffect(() => {
    setFiles(null); setWent(null); setGetting(false); mine.current = null;
    if (touch && media.length && item.scheduled_at && Date.parse(item.scheduled_at) - Date.now() < 12 * 3600e3 && Object.keys(marks).length < plats.length) get();
  }, [filesKey]);
  const share = async () => {
    try { await navigator.share({ files }); } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'err'); }
  };
  const words = (p) => {
    const text = fullCaption(item, p, settings || {}); // the same words Cook sends: with the signature, hashtags and link tags
    const label = PLATFORM[p]?.label || p;
    if (!text || !(capOf(item, p) || item.caption)) { toast(`No ${label} caption yet`, 'err'); return null; } // hashtags alone aren't a caption
    if (!capOf(item, p)) toast(`No ${label} caption yet, so the Instagram one is copied`);
    return text;
  };
  const copy = async (p) => {
    const text = words(p);
    if (!text) return;
    try { await toClipboard(text); } catch (e) { toast(e.message, 'err'); return; } // the app still opens
    if (capOf(item, p)) toast(`${PLATFORM[p]?.label || p} caption copied`);
  };
  const open = async (p) => {
    const text = (capOf(item, p) || item.caption) && fullCaption(item, p, settings || {}), to = APPS[p]; // no caption: copy() says so, and the app stays closed
    await copy(p);
    if (!text || !to) return;
    setWent(p);
    if (touch) location.href = to[0]; else window.open(to[1], '_blank', 'noopener');
  };
  const mark = async (p) => {
    setBusy(p);
    try {
      const r = await call({ platform: p });
      if (r.stage === 'published') toast('Posted everywhere · it’s live', 'ok', { label: 'Undo', run: () => call({ platform: p, undo: true }).then(() => { toast('Back to Approved'); reload(); }).catch((e) => toast(e.message, 'err')) });
      reload();
    } catch (e) { toast(e.message, 'err'); }
    setBusy(null);
  };
  const unmark = async (p) => { setBusy(p); try { await call({ platform: p, undo: true }); reload(); } catch (e) { toast(e.message, 'err'); } setBusy(null); };
  const addLink = async (p) => {
    const link = await dialog.prompt({ title: `Link to the ${PLATFORM[p]?.label || p} post`, body: 'Paste it so Results can find this post later. Optional.', placeholder: 'https://', value: marks[p]?.link || '', ok: 'Save link' });
    if (!link) return;
    if (!/^https?:\/\/\S+$/.test(link.trim())) { toast('That doesn’t look like a link', 'err'); return; }
    if (HOSTS[p] && !HOSTS[p].test(link.trim())) { toast(`That link isn’t from ${PLATFORM[p]?.label || p}`, 'err'); return; }
    setBusy(p);
    try { await call({ platform: p, link: link.trim() }); reload(); toast('Link saved'); } catch (e) { toast(e.message, 'err'); }
    setBusy(null);
  };
  const left = plats.filter((p) => !marks[p]);

  return (
    <div className="hp">
      {!live && media.length > 0 && (files
        ? <button className="pvw-go" onClick={share}><Icon name="Share" size={18} />Share {files.length > 1 ? `${files.length} files` : media[0].type === 'video' ? 'the video' : 'the photo'}</button>
        : <button className="pvw-go alt" onClick={get} disabled={getting}>
            <Icon name={getting ? 'Loader' : onThisMac && !touch ? 'FolderOpen' : 'Download'} size={18} className={getting ? 'spin' : ''} />
            {getting ? 'Getting the files…' : onThisMac && !touch ? `Show in ${FILES}` : touch ? 'Save to this phone' : 'Download the files'}
          </button>)}
      <div className="hp-list">
        {plats.map((p) => {
          const done = marks[p];
          const label = PLATFORM[p]?.label || p;
          return (
            <div key={p} className={`hp-row ${done ? 'done' : ''} ${done && live ? 'live' : ''}`}>
              {done && live && (done.link || found(p)?.link) ? <a className="hp-open" href={done.link || found(p).link} target="_blank" rel="noreferrer"><Icon name={PLATFORM[p]?.icon || 'Globe'} size={16} /><span className="hp-name">{label}<i>{found(p) ? numbersLine(found(p), 2) : 'See the post'}</i></span></a>
                : done && live ? <button className="hp-open" onClick={() => addLink(p)} disabled={busy === p}><Icon name={PLATFORM[p]?.icon || 'Globe'} size={16} /><span className="hp-name">{label}<i>Add its link</i></span></button>
                : done ? <><Icon name={PLATFORM[p]?.icon || 'Globe'} size={16} /><span className="hp-name">{label}</span></>
                : <button className="hp-open" onClick={() => open(p)}><Icon name={PLATFORM[p]?.icon || 'Globe'} size={16} /><span className="hp-name">{label}<i>{went === p ? 'Posted? Tick it' : APPS[p] ? 'Copy and open' : 'Copy caption'}</i></span></button>}
              {done && live && !done.link ? null : done
                ? <button className={`hp-ic ${done.link ? 'on' : ''}`} onClick={() => addLink(p)} disabled={busy === p} aria-label={done.link ? `Change the ${label} link` : `Add the ${label} link`} title={done.link || 'Add the live link'}><Icon name="Link2" size={15} /></button>
                : <CopyBtn className="hp-ic" size={15} get={() => words(p)} aria-label={`Copy the ${label} caption`} title="Copy caption only" />}
              <button className={`hp-check ${done ? 'on' : went === p ? 'next' : ''}`} onClick={() => (done ? unmark(p) : mark(p))} disabled={busy === p} aria-pressed={!!done}
                aria-label={done ? `Posted on ${label}. Tap if it isn't` : `Mark posted on ${label}`} title={done ? 'Posted · tap to undo' : 'Mark posted'}>
                {done && <Icon name="Check" size={14} />}
              </button>
            </div>
          );
        })}
      </div>
      <FirstComment item={item} />
      {left.length > 0 && <span className="pvw-sub">{media.length ? 'Save it, then tap an app: its caption is copied, ready to paste. ' : ''}{left.length === plats.length ? 'It goes live in HQ once every circle is ticked.' : `${left.length} to go.`}</span>}
    </div>
  );
}

