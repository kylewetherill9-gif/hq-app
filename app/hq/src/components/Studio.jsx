// The post editor's steps: idea and hook, script and shots, film and clips, caption and accounts,
// approve and post extras, results and reuse. ItemSheet lays them out; the media column and the publish card stay its own.
import FirstCut from './FirstCut.jsx';
import { useEffect, useRef, useState } from 'react';
import { Icon, KindChip, StageChip, useToast, useDialog, CopyBtn, why } from './ui.jsx';
import { captionStats } from '../lib/meta.js';
import { PLATFORM, countFor, cookLocked } from '../lib/platforms.js';
import { api, useLive, mediaUrl, seenCaps } from '../lib/api.js';
import { TEMPLATES } from '../lib/templates.js';
import { Numbers, useNumbers } from './Rows.jsx';
import { captionUnread, HOOK_TYPES, score, lint, repurposeFor, fullCaption } from '../lib/rules.js';
import { newVersion } from './ClaudeEdit.jsx';
import PlatformPanel from './PlatformPanel.jsx';
import '../styles/studio.css';

const PLANNED = ['idea', 'script', 'produce', 'review'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const RESULTS = [['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], ['shares', 'Shares'], ['saves', 'Saves'], ['follows', 'Follows']];
const hm = (t = '') => { const [h, m] = t.split(':').map(Number); return new Date(2000, 0, 1, h || 0, m || 0).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); };
const ymd = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const without = (o, k) => { const { [k]: _, ...rest } = o || {}; return rest; };
export const tagsOf = (s = '') => (Array.isArray(s) ? s.join(' ') : String(s || '')).split(/\s+/).filter(Boolean);
const joinTags = (...lists) => [...new Set(lists.flatMap((l) => tagsOf(l)))].join(' ');

// The accounts this post goes to: meta.accounts, else the space's first two platforms.
export const accountsOf = (item, meta = item?.meta || {}) => {
  const all = item?.clientInfo?.platforms?.length ? item.clientInfo.platforms : ['instagram'];
  const picked = (meta.accounts || []).filter((p) => PLATFORM[p]);
  return picked.length ? picked : all.slice(0, 2).filter((p) => PLATFORM[p]);
};

function useGet(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = () => (path ? api(path).then((d) => { setData(d); setError(null); return d; }).catch((e) => setError(e)) : Promise.resolve());
  useEffect(() => { load(); }, [path]);
  return { data, error, setData, reload: load };
}

// Shared state for every step. Meta edits: PATCH replaces meta whole, so each save sends the newest meta we know
// (server meta + edits not yet reloaded). Claude helpers: their output arrives on meta.assist[kind] through the live item.
export function useStudio(id, item, reload) {
  const toast = useToast();
  const [local, setLocal] = useState({});
  const localRef = useRef(local); localRef.current = local;
  const itemRef = useRef(item); itemRef.current = item;
  const pend = useRef({});
  const flying = useRef({});
  const t = useRef();
  const [sent, setSent] = useState({});
  const [undo, setUndo] = useState(null);
  const claude = useGet(id ? '/api/claude/status' : null);
  const plan = useGet(id ? '/api/plan/settings' : null);

  const send = async (fields = {}) => {
    clearTimeout(t.current);
    const cur = itemRef.current;
    if (!cur) return null;
    const p = pend.current; pend.current = {};
    const keys = Object.keys(p);
    // Only what changed goes along, key by key: the server puts it on the card as it is now (index.js withSet), so this
    // screen can't undo what Claude or another device did meanwhile. An answer of Claude's that's put away goes as null.
    const set = {};
    for (const k of keys) set[k] = k !== 'assist' ? p[k] ?? null : Object.fromEntries(Object.keys(cur.meta?.assist || {}).filter((a) => !(a in (p.assist || {}))).map((a) => [a, null]));
    if (set.assist && !Object.keys(set.assist).length) delete set.assist;
    if (set.score === null) delete set.score; // an idea without a score leaves the one that's there
    // captions can be a change, (now) => next: made on the post as it is at this moment, so an Undo tapped later never
    // brings back another account's old caption.
    if (fields.captions) fields = { ...fields, captions: typeof fields.captions === 'function' ? fields.captions({ ...(cur.captions || {}) }, cur) : fields.captions, captionsWas: seenCaps(cur) };
    const extra = Object.keys(set).length > 0, alone = !Object.keys(fields).length;
    if (!extra && alone) return null;
    keys.forEach((k) => (flying.current[k] = (flying.current[k] || 0) + 1));
    let out = null;
    try { out = await api(`/api/items/${cur.id}${alone ? '/meta' : ''}`, alone ? { method: 'POST', body: { set } } : { method: 'PATCH', body: extra ? { ...fields, set } : fields }); }
    catch (e) { toast(e.message, 'err'); }
    keys.forEach((k) => (flying.current[k] -= 1));
    await reload();
    return out;
  };
  // Leaving the post (closing or switching) saves what is still waiting for the debounce.
  useEffect(() => () => { if (Object.keys(pend.current).length && itemRef.current?.id === id) send(); }, [id]);
  useEffect(() => { setLocal({}); pend.current = {}; flying.current = {}; setSent({}); setUndo(null); }, [id]);
  // A fresh item from the server: drop local copies that are saved (keep the ones still waiting or in flight).
  useEffect(() => {
    setLocal((l) => {
      const keep = Object.keys(l).filter((k) => k in pend.current || flying.current[k] > 0);
      return keep.length === Object.keys(l).length ? l : Object.fromEntries(keep.map((k) => [k, l[k]]));
    });
    setSent((s) => {
      let ch = false; const n = { ...s };
      for (const k in s) if (JSON.stringify(item?.meta?.assist?.[k] || null) !== s[k]) { delete n[k]; ch = true; }
      return ch ? n : s;
    });
  }, [item]);

  const meta = { ...(item?.meta || {}), ...local };
  const setMeta = (p, wait = 0) => {
    setLocal((l) => ({ ...l, ...p }));
    Object.assign(pend.current, p);
    clearTimeout(t.current);
    if (wait) { t.current = setTimeout(() => send(), wait); return Promise.resolve(null); }
    return send();
  };
  // Top-level fields and extras in one save (ItemSheet's setFields uses this).
  const save = (fields = {}, m) => {
    if (m) { setLocal((l) => ({ ...l, ...m })); Object.assign(pend.current, m); }
    return send(fields);
  };

  const assist = async (kind, body = {}) => {
    setSent((s) => ({ ...s, [kind]: JSON.stringify(itemRef.current?.meta?.assist?.[kind] || null) }));
    try { await api(`/api/items/${id}/assist`, { method: 'POST', body: { kind, ...body } }); reload(); }
    catch (e) { setSent((s) => without(s, kind)); toast(e.message, 'err'); }
  };
  const job = (kind) => {
    const a = meta.assist?.[kind];
    const waiting = kind in sent && sent[kind] === JSON.stringify(item?.meta?.assist?.[kind] || null);
    return {
      running: waiting || a?.status === 'running',
      error: !waiting && a?.status === 'error' ? a.error || 'Claude could not finish this' : null,
      result: !waiting && a?.status === 'done' ? a.result || {} : null,
    };
  };
  const dismiss = (kind) => setMeta({ assist: without(meta.assist, kind) });
  const stop = (kind) => api(`/api/items/${id}/assist/stop`, { method: 'POST', body: { kind } }).then(() => reload()).catch((e) => { toast(e.message, 'err'); reload(); });

  const settings = plan.data || {};
  const saveSettings = async (p) => {
    try { const full = await api('/api/plan/settings', { method: 'PATCH', body: p }); plan.setData(full); return full; }
    catch (e) { toast(e.message, 'err'); return null; }
  };
  const full = (it, p) => fullCaption(it, p, settings);
  const modeOf = (p) => settings.accounts?.[item?.client]?.[p]?.mode || null;
  const claudeMsg = claude.error ? claude.error.message : claude.data && !claude.data.ok ? claude.data.error || 'Claude is not set up on this computer' : null;
  const undoable = (text, fn) => setUndo({ text, fn, at: Date.now() });

  return { meta, setMeta, save, assist, job, dismiss, stop, settings, saveSettings, full, modeOf,
    claudeOk: !!claude.data?.ok, claudeMsg, toast, undo, setUndo, undoable };
}

// Which steps are done, for the ticks in the step nav.
const FILM_TITLE = { carousel: 'Slides', post: 'Picture' };
export function studioSteps(item, form, meta) {
  const caps = item.captions || {};
  const res = meta.results || {};
  return [
    { id: 'idea', n: 1, short: 'Idea', title: 'Idea and hook', done: !!(form.hook ?? item.hook ?? '').trim() },
    { id: 'script', n: 2, short: 'Script', title: 'Script and shots', done: !!(form.script ?? item.script ?? '').trim() || !!meta.filmed },
    { id: 'film', n: 3, short: item.kind === 'carousel' ? 'Slides' : item.kind === 'post' ? 'Picture' : 'Film', title: FILM_TITLE[item.kind] || 'Film and clips', done: (item.media || []).length > 0 },
    { id: 'caption', n: 4, short: 'Caption', title: 'Caption and accounts', done: accountsOf(item, meta).every((p) => (caps[p] || item.caption || '').trim()) },
    { id: 'post', n: 5, short: 'Post', title: 'Approve and post', done: ['approved', 'scheduled', 'publishing', 'published'].includes(item.stage) },
    { id: 'results', n: 6, short: 'Results', title: 'Results and reuse', done: RESULTS.some(([k]) => Number(res[k]) > 0) },
  ];
}

export function StepNav({ steps }) {
  const go = (id) => document.getElementById(`st-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return (
    <nav className="st-nav">
      {steps.map((s) => (
        <button key={s.id} className={s.done ? 'done' : ''} onClick={() => go(s.id)} title={s.title}>
          <span className="st-n">{s.done ? <Icon name="Check" size={12} strokeWidth={2} /> : s.n}</span>
          <span className="st-nl">{s.short}</span>
        </button>
      ))}
    </nav>
  );
}

export function Step({ n, id, title, done, children }) {
  return (
    <section className="st-step" id={`st-${id}`}>
      <h3 className="st-h"><span className={`st-n ${done ? 'done' : ''}`}>{done ? <Icon name="Check" size={12} strokeWidth={2} /> : n}</span>{title}</h3>
      {children}
    </section>
  );
}

// ---- small shared pieces ----
function Working({ onStop }) { return <div className="st-quiet"><Icon name="Loader" size={14} className="spin" />Claude is working…{onStop && <button className="btn sm ghost" onClick={onStop}>Stop</button>}</div>; }
function Failed({ text }) { return <div className="st-quiet bad"><Icon name="CircleX" size={14} />{text}</div>; }
function ClaudeOff({ st }) { return st.claudeMsg ? <div className="st-quiet"><Icon name="CloudOff" size={14} />Claude helpers are off: {st.claudeMsg}</div> : null; }
export function JobState({ st, kind }) {
  const j = st.job(kind);
  if (j.running) return <Working onStop={() => st.stop(kind)} />;
  if (j.error) return <Failed text={j.error} />;
  return null;
}
export function ResultCard({ title, children, onUse, useLabel = 'Use this', onDiscard, discardLabel = 'Discard' }) {
  return (
    <div className="st-card">
      {title && <div className="st-card-h"><Icon name="Sparkles" size={14} />{title}</div>}
      {children}
      <div className="row wrap">
        {onUse && <button className="btn sm" onClick={onUse}><Icon name="Check" size={14} />{useLabel}</button>}
        {onDiscard && <button className="btn sm ghost" onClick={onDiscard}>{discardLabel}</button>}
      </div>
    </div>
  );
}

function Gauge({ s }) {
  const size = 56, stroke = 4, r = size / 2 - stroke, c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, Number(s) || 0));
  return (
    <div className={`st-gauge ${v <= 50 ? 'low' : ''}`}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeOpacity=".12" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={`${(c * v) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <b>{Math.round(v)}</b>
    </div>
  );
}

// ---- Ask Claude: a free-text request about this post. Claude replies and proposes new text for any part;
// nothing changes until the owner applies it (one part or all). Keys match server/assist.js askParts. ----
const ASK_META = ['ending', 'hashtags', 'firstComment'];
const ASK_LABEL = { title: 'Title', hook: 'Hook', ending: 'Ending', pillar: 'Pillar', hashtags: 'Hashtags', firstComment: 'First comment', script: 'Script', notes: 'Notes' };
const ASK_TRY = ['Make the hook punchier', 'Shorten the captions', 'Check it against my rules'];
const askLabel = (key) => (key.startsWith('caption:') ? `${PLATFORM[key.slice(8)]?.label || key.slice(8)} caption` : ASK_LABEL[key] || key);
function askNow(item, form, meta, key) {
  if (key.startsWith('caption:')) return item.captions?.[key.slice(8)] || item.caption || '';
  if (ASK_META.includes(key)) return [meta[key] || ''].flat().join(' ');
  return form[key] ?? item[key] ?? '';
}
// The new rule warnings a change would bring (warnings the post already has are left out).
function askWarns(item, form, meta, c) {
  const draft = { ...item, hook: form.hook ?? item.hook, captions: { ...(item.captions || {}) }, meta: { ...meta } };
  const had = new Set((lint(draft, item.client) || []).map((w) => w.id));
  if (c.key.startsWith('caption:')) draft.captions[c.key.slice(8)] = c.text;
  else if (ASK_META.includes(c.key)) draft.meta[c.key] = c.text;
  else draft[c.key] = c.text;
  return (lint(draft, item.client) || []).filter((w) => !had.has(w.id));
}

export function AskClaude({ item, form, setFields, st, toEdit }) {
  const reel = item.kind === 'reel' && (item.media || []).some((m) => m.type === 'video');
  const { meta } = st;
  const [ask, setAsk] = useState('');
  const box = useRef();
  const j = st.job('ask');
  const r = j.result;
  const live = item.stage === 'published' || item.stage === 'publishing';
  const made = reel && !live && newVersion(item); // a version Claude made is waiting for an OK
  // The request (or part of it) is about the picture itself: Edit with Claude does that. Answers from before HQ could do
  // it said it can't, so those get the button too.
  const toVideo = !live && toEdit && r && (r.where || (reel && /\bcan.t (cut|edit|change|trim|touch)\b[^.]*\b(video|clip|reel|footage)/i.test(r.reply || '') && !(r.changes || []).length));
  const send = () => {
    const a = ask.trim();
    if (!a || j.running) return;
    st.assist('ask', { ask: a });
    setAsk('');
  };
  const isOn = (c) => askNow(item, form, meta, c.key).trim() === c.text.trim();
  const apply = (list, quiet) => {
    const p = {}, m = {}, caps = {};
    const before = list.map((c) => ({ key: c.key, text: askNow(item, form, meta, c.key) }));
    for (const c of list) {
      if (c.key.startsWith('caption:')) { caps[c.key.slice(8)] = c.text; p.captions = (now) => ({ ...now, ...caps }); }
      else if (ASK_META.includes(c.key)) m[c.key] = c.text;
      else p[c.key] = c.text;
    }
    setFields(p, Object.keys(m).length ? m : undefined);
    if (!quiet) st.undoable(`Applied ${list.length === 1 ? askLabel(list[0].key).toLowerCase() : `${list.length} changes`}`, () => apply(before, true));
  };
  const open = (r?.changes || []).filter((c) => !isOn(c));

  if (!st.claudeOk) return <ClaudeOff st={st} />;
  return (
    <section className="st-askc">
      <div className="st-askc-h"><Icon name="Sparkles" size={15} />Ask Claude about this post</div>
      <div className="st-askc-in">
        <textarea ref={box} className="textarea" rows={2} value={ask} disabled={live}
          onChange={(e) => setAsk(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && (window.matchMedia?.('(pointer: fine)').matches ?? true)) { e.preventDefault(); send(); } }}
          placeholder={live ? 'This post is live, so Claude can only help on posts still being made' : 'Like “make the hook punchier and the LinkedIn caption shorter” or “is this on brand?”'} />
        <button className="btn" onClick={send} disabled={live || !ask.trim() || j.running}><Icon name="Send" size={14} />Ask</button>
      </div>
      {!ask && !r && !j.running && !live && (
        <div className="row wrap">
          {ASK_TRY.map((t) => <button key={t} className="chip st-try" onClick={() => { setAsk(t); box.current?.focus(); }}>{t}</button>)}
          {toEdit && reel && <button className="chip st-try" onClick={() => toEdit('')}><Icon name="Clapperboard" size={12} />Change the video</button>}
        </div>
      )}
      <JobState st={st} kind="ask" />
      {r && (
        <div className="st-card">
          {r.ask && <div className="st-askc-you"><span className="faint">You asked</span> {r.ask}</div>}
          {r.reply && !(toVideo && !r.where) && <div className="st-askc-reply">{r.reply}</div>}
          {toVideo && !r.where && <div className="st-askc-reply">{made ? 'Claude made a new version of the video. Nothing changes until you say so.' : 'HQ can change the video for you now. This takes your request there, and you see the new version before it goes on the post.'}</div>}
          {toVideo && <button className="btn sm st-tovid" onClick={() => toEdit(made ? '' : r.ask)}><Icon name={made ? 'Eye' : 'Clapperboard'} size={14} />{r.where === 'slides' ? 'Change the slides' : made ? 'See the new version' : 'Change the video'}</button>}
          {(r.changes || []).map((c) => {
            const on = isOn(c);
            const warns = on ? [] : askWarns(item, form, meta, c);
            const now = askNow(item, form, meta, c.key);
            return (
              <div key={c.key} className={`st-change ${on ? 'on' : ''}`}>
                <div className="st-change-h">
                  <b className="grow">{askLabel(c.key)}</b>
                  {on ? <span className="chip sm"><Icon name="Check" size={12} />Applied</span>
                    : <button className="btn sm" onClick={() => apply([c])}><Icon name="Check" size={14} />Apply</button>}
                </div>
                {!on && now.trim() && <div className="st-change-now"><span>Now</span>{now}</div>}
                <div className={`st-pre st-change-new${c.key === 'script' ? ' code' : ''}`}>{c.text}</div>
                {warns.length > 0 && (
                  <div className="st-lint">
                    {warns.map((w) => <div key={w.id} className={w.level === 'error' ? 'bad' : 'warn'}><Icon name={w.level === 'error' ? 'CircleX' : 'CircleAlert'} size={14} />{w.label}</div>)}
                  </div>
                )}
              </div>
            );
          })}
          <div className="row wrap">
            {open.length > 1 && <button className="btn sm" onClick={() => apply(open)}><Icon name="CheckCheck" size={14} />Apply all {open.length}</button>}
            <button className="btn sm ghost" onClick={() => st.dismiss('ask')}>{open.length ? 'Discard' : 'Done'}</button>
          </div>
        </div>
      )}
    </section>
  );
}

// ---- 1 Idea and hook ----
export function IdeaStep({ item, form, edit, setFields, st, done }) {
  const { meta } = st;
  const live = item.stage === 'published';
  const templates = TEMPLATES;
  const draft = { ...item, hook: form.hook ?? item.hook, script: form.script ?? item.script, pillar: form.pillar ?? item.pillar, meta };
  const rules = score(draft);
  const byClaude = meta.score?.by === 'claude' ? meta.score : null;
  const s = byClaude ? byClaude.s : rules.s;
  const parts = rules.parts || [];
  const why = byClaude ? byClaude.why : `${parts.filter((p) => p.got >= p.max).length} of ${parts.length} checks met`;
  const fixes = byClaude ? [byClaude.fix].filter(Boolean) : parts.filter((p) => p.got < p.max && p.tip).sort((a, b) => (b.max - b.got) - (a.max - a.got)).slice(0, 3).map((p) => p.tip);
  const warns = lint(draft, item.client) || [];
  const hooks = st.job('hooks');
  const ideas = st.job('ideas');
  const review = st.job('review');
  const rv = review.result || null;

  const pickFormat = async (i) => {
    const t = templates[i];
    if (!t) return;
    const before = { kind: item.kind, script: form.script ?? item.script ?? '', format: meta.format, ending: meta.ending };
    const old = (before.script || '').trim();
    await setFields({ kind: t.kind, script: old ? `${t.script}\n\nEARLIER OUTLINE:\n${old}` : t.script },
      { format: t.format, ...((meta.ending || '').trim() ? {} : { ending: t.ending }) });
    st.undoable(`Started from “${t.name}”`, () => setFields({ kind: before.kind, script: before.script }, { format: before.format, ending: before.ending }));
  };
  const useIdea = (x) => {
    const oldHook = (form.hook ?? item.hook ?? '').trim();
    const notes = (form.notes ?? item.notes ?? '').trimEnd();
    const sc = typeof x.score === 'number' ? { s: x.score, why: x.why || '', fix: '', by: 'claude', at: new Date().toISOString() } : undefined;
    setFields({ hook: x.hook || '', script: x.outline || '', ...(oldHook ? { notes: `${notes}${notes ? '\n\n' : ''}EARLIER HOOK: ${oldHook}` } : {}) },
      { format: x.format || meta.format, ending: x.ending || meta.ending, score: sc, assist: without(meta.assist, 'ideas') });
  };
  const useHook = (h) => setFields({ hook: h.hook }, { hookVariants: hooks.result?.hooks || [], hookUsed: { hook: h.hook, type: h.type, at: new Date().toISOString() } });

  return (
    <Step n={1} id="idea" title="Idea and hook" done={done}>
      <div>
        <div className="label">Hook</div>
        <input className="input" value={form.hook ?? ''} onChange={(e) => edit('hook', e.target.value)} placeholder="First line / first second on screen" />
        {warns.length > 0 && (
          <div className="st-lint">
            {warns.map((w) => <div key={w.id} className={w.level === 'error' ? 'bad' : 'warn'}><Icon name={w.level === 'error' ? 'CircleX' : 'CircleAlert'} size={14} />{w.label}</div>)}
          </div>
        )}
      </div>

      {st.claudeOk && (
        <div className="row wrap">
          <button className="btn sm" onClick={() => st.assist('hooks')} disabled={hooks.running}><Icon name="Sparkles" size={14} />5 more hooks</button>
          <button className="btn sm" onClick={() => st.assist('review')} disabled={review.running}><Icon name="ListChecks" size={14} />Review it</button>
        </div>
      )}
      <JobState st={st} kind="hooks" />
      {hooks.result?.hooks?.length > 0 && (
        <div className="st-card">
          <div className="st-card-h"><Icon name="Sparkles" size={14} />Hooks to try</div>
          {hooks.result.hooks.map((h, i) => {
            const on = (form.hook ?? '').trim() === (h.hook || '').trim();
            return (
              <div key={i} className="st-hook">
                <span className="chip sm">{HOOK_TYPES.find((x) => x.id === h.type)?.label || h.type || 'Hook'}</span>
                <div className="grow"><div>{h.hook}</div>{h.why && <div className="faint st-small">{h.why}</div>}</div>
                <button className="btn sm" disabled={on} onClick={() => useHook(h)}>{on ? 'In use' : 'Use'}</button>
              </div>
            );
          })}
          <div className="row"><button className="btn sm ghost" onClick={() => st.dismiss('hooks')}>Discard</button></div>
        </div>
      )}
      <JobState st={st} kind="review" />
      {rv?.verdict && (
        <ResultCard onDiscard={() => st.dismiss('review')}>
          <div className={`st-verdict ${rv.verdict === 'REJECT' ? 'bad' : rv.verdict === 'REVISE' ? 'warn' : ''}`}>
            <Icon name={rv.verdict === 'APPROVE' ? 'CircleCheck' : rv.verdict === 'REJECT' ? 'CircleX' : 'CircleAlert'} size={16} />{rv.verdict}
          </div>
          {rv.why && <div className="st-small">{rv.why}</div>}
          {rv.fixes?.length > 0 && <ul className="st-list">{rv.fixes.map((f, i) => <li key={i}>{f}</li>)}</ul>}
        </ResultCard>
      )}

      <div className="st-two">
        <div>
          <div className="label">Ending or call to action</div>
          <input className="input" value={meta.ending ?? ''} onChange={(e) => st.setMeta({ ending: e.target.value }, 550)} placeholder="Comment GUIDE and I will send it" />
        </div>
        <div>
          <div className="label">Pillar</div>
          <input className="input" value={form.pillar ?? ''} onChange={(e) => edit('pillar', e.target.value)} placeholder="What it is about" />
        </div>
      </div>
      <div>
        <div className="label">Start from a format{meta.format && <span className="faint st-small">Now: {meta.format}</span>}</div>
        <select className="input" value="" disabled={live || !templates.length} onChange={(e) => e.target.value !== '' && pickFormat(+e.target.value)}>
          <option value="">{templates.length ? 'Pick a format' : 'No formats saved for this space'}</option>
          {templates.map((t, i) => <option key={i} value={i}>{t.name}</option>)}
        </select>
      </div>

      <div className="st-score">
        <Gauge s={s} />
        <div className="grow">
          <div className="st-small"><b>{byClaude ? "Claude's score" : 'Rules estimate'}</b>{why ? ` · ${why}` : ''}</div>
          {fixes.length > 0 && <ul className="st-list">{fixes.map((f, i) => <li key={i}>{f}</li>)}</ul>}
          {st.claudeOk && (
            <div className="row wrap" style={{ marginTop: 8 }}>
              <button className="btn sm" onClick={() => st.assist('rescore')} disabled={st.job('rescore').running}><Icon name="Gauge" size={14} />Rescore with Claude</button>
              {s <= 50 && <button className="btn sm" onClick={() => st.assist('ideas')} disabled={ideas.running}><Icon name="Lightbulb" size={14} />Give me 3 better ideas</button>}
            </div>
          )}
        </div>
      </div>
      <JobState st={st} kind="rescore" />
      <JobState st={st} kind="ideas" />
      {ideas.result?.ideas?.length > 0 && ideas.result.ideas.map((x, i) => (
        <ResultCard key={i} title={`Idea ${i + 1}${typeof x.score === 'number' ? ` · ${x.score}` : ''}${x.format ? ` · ${x.format}` : ''}`} onUse={() => useIdea(x)}
          onDiscard={i === ideas.result.ideas.length - 1 ? () => st.dismiss('ideas') : null} discardLabel="Discard all">
          <div><b>{x.hook}</b></div>
          {x.ending && <div className="st-small">Ends: {x.ending}</div>}
          {x.outline && <pre className="st-pre">{x.outline}</pre>}
          {x.why && <div className="faint st-small">{x.why}</div>}
        </ResultCard>
      ))}
      <ClaudeOff st={st} />
      <UndoToast st={st} />
    </Step>
  );
}

function UndoToast({ st }) {
  const u = st.undo;
  useEffect(() => { if (!u) return; const t = setTimeout(() => st.setUndo(null), 8000); return () => clearTimeout(t); }, [u?.at]);
  if (!u) return null;
  return (
    <div className="toasts st-undo">
      <div className="toast"><Icon name="Check" size={16} color="var(--text-2)" />{u.text}
        <button className="btn sm ghost" onClick={() => { u.fn(); st.setUndo(null); }}><Icon name="Undo2" size={14} />Undo</button>
      </div>
    </div>
  );
}

// ---- 2 Script and shots ----
export function ScriptStep({ item, form, edit, setFields, st, done }) {
  const { meta } = st;
  const [ask, setAsk] = useState('');
  const sj = st.job('script');
  const aj = st.job('adjust');
  const change = () => { if (!ask.trim()) return; st.assist('adjust', { field: 'script', ask: ask.trim() }); setAsk(''); };
  return (
    <Step n={2} id="script" title="Script and shots" done={done}>
      <textarea className="textarea st-mono" rows={8} value={form.script ?? ''} onChange={(e) => edit('script', e.target.value)} placeholder={'0:00  Hook on screen\n0:02  Shot…'} />
      {st.claudeOk && (
        <div className="st-ask">
          <button className="btn sm" onClick={() => st.assist('script')} disabled={sj.running}><Icon name="Clapperboard" size={14} />Write the shot list</button>
          <input className="input" value={ask} onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && change()} placeholder="Change it, like “shorter” or “open on the result”" />
          <button className="btn sm" onClick={change} disabled={!ask.trim() || aj.running}><Icon name="Wand" size={14} />Change it</button>
        </div>
      )}
      <JobState st={st} kind="script" />
      {sj.result?.text && (
        <ResultCard title="Shot list" onUse={() => setFields({ script: sj.result.text }, { assist: without(meta.assist, 'script') })} onDiscard={() => st.dismiss('script')}>
          <pre className="st-pre">{sj.result.text}</pre>
        </ResultCard>
      )}
      <JobState st={st} kind="adjust" />
      {aj.result?.text && (
        <ResultCard title={`Changed ${aj.result.field || 'script'}`} useLabel="Apply" onUse={() => setFields({ [aj.result.field || 'script']: aj.result.text }, { assist: without(meta.assist, 'adjust') })} onDiscard={() => st.dismiss('adjust')}>
          <pre className="st-pre">{aj.result.text}</pre>
        </ResultCard>
      )}
      <ClaudeOff st={st} />
      <label className="toggle" onClick={() => st.setMeta({ filmed: meta.filmed ? null : ymd(new Date()) })}>
        <span className={`switch ${meta.filmed ? 'on' : ''}`} />
        <span className="grow">Filmed</span>
      </label>
    </Step>
  );
}

// ---- 3 Film and clips ----
export function FilmStep({ item, st, done, reload, onView }) {
  const n = (item.media || []).length;
  return (
    <Step n={3} id="film" title={FILM_TITLE[item.kind] || 'Film and clips'} done={done}>
      <div className="st-small faint"><Icon name="Images" size={14} style={{ verticalAlign: '-2px', marginRight: 6 }} />
        {item.kind === 'carousel' ? 'Slides go' : item.kind === 'post' ? 'The picture goes' : 'Clips and photos go'} in the media panel{n ? ` · ${n} file${n > 1 ? 's' : ''} in` : ' · nothing added yet'}.
      </div>
      <FirstCut item={item} reload={reload} onWatch={onView} />
      <div className="st-two">
        <div>
          <div className="label">Type</div>
          <KindChip kind={item.kind} />
        </div>
        <div>
          <div className="label">Format</div>
          <input className="input" value={st.meta.format ?? ''} onChange={(e) => st.setMeta({ format: e.target.value }, 550)} placeholder="Reel (pin), Text post, Long video…" />
        </div>
      </div>
    </Step>
  );
}

// ---- 4 Caption and accounts ----
export function CaptionStep({ item, st, reload, done }) {
  const { meta } = st;
  const dialog = useDialog();
  const all = item.clientInfo?.platforms?.length ? item.clientInfo.platforms.filter((p) => PLATFORM[p]) : ['instagram'];
  const accounts = accountsOf(item, meta);
  const sets = st.settings.sets || [];
  const tagSets = sets.filter((x) => x.kind === 'tags');
  const textSets = sets.filter((x) => x.kind !== 'tags');
  const cj = st.job('caption');
  // The panel's tabs follow the accounts ticked here (the default two when none are saved yet).
  const view = { ...item, meta: { ...meta, accounts } };

  const toggle = (p) => {
    const on = accounts.includes(p);
    if (on && accounts.length === 1) return st.toast('Keep at least one account', 'err');
    const next = all.filter((x) => (x === p ? !on : accounts.includes(x)));
    st.setMeta({ accounts: next });
  };
  const saveSet = async () => {
    const tags = (meta.hashtags || '').trim();
    if (!tags) return;
    const name = await dialog.prompt({ title: 'Name this hashtag set', placeholder: 'e.g. Interior jobs', ok: 'Save' });
    if (!name?.trim()) return;
    const ok = await st.saveSettings({ sets: [...sets, { id: `s${Date.now().toString(36)}`, name: name.trim(), kind: 'tags', text: tags }] });
    if (ok) st.toast(`Saved “${name.trim()}”`);
  };
  const insertText = (txt) => {
    st.save({ captions: (caps, it) => {
      for (const p of accounts) { const cur = (caps[p] || it.caption || '').trimEnd(); caps[p] = cur ? `${cur}\n\n${txt}` : txt; }
      return caps;
    } });
    st.toast(`Added to ${accounts.length} caption${accounts.length > 1 ? 's' : ''}`);
  };
  const useCaption = async (r) => {
    const has = accounts.filter((p) => (item.captions?.[p] || '').trim());
    if (has.length && !(await dialog.confirm({ title: `Replace the caption on ${has.length} account${has.length > 1 ? 's' : ''}?`, body: 'The caption you have now is replaced with this one.', ok: 'Replace' }))) return;
    const tags = tagsOf(r.hashtags).join(' ');
    st.save({ captions: (now) => ({ ...now, ...Object.fromEntries(accounts.map((p) => [p, r.text])) }) }, { ...(tags ? { hashtags: tags } : {}), assist: without(meta.assist, 'caption') });
  };

  return (
    <Step n={4} id="caption" title="Caption and accounts" done={done}>
      <div>
        <div className="label">Accounts</div>
        <div className="st-accs">
          {all.map((p) => {
            const mode = st.modeOf(p);
            const on = accounts.includes(p);
            return (
              <label key={p} className={`st-acc ${on ? 'on' : ''}`}>
                <input type="checkbox" checked={on} disabled={cookLocked(item) && !!item.meta.cook.platforms?.includes(p)} onChange={() => toggle(p)} />
                <Icon name={PLATFORM[p].icon} size={15} />
                <span className="grow ellip">{PLATFORM[p].label}</span>
                {mode && <span className="chip sm">{mode === 'cook' ? 'Cook' : 'You post'}</span>}
              </label>
            );
          })}
        </div>
      </div>

      {/* Words Claude wrote and nobody has read yet: gone once the owner edits, says it's fine, or approves the post. */}
      {captionUnread({ ...item, meta }) && (
        <div className="st-drafted">
          <Icon name="Sparkles" size={14} />
          <span className="grow">Claude drafted this from your script. Change any line that isn't true.</span>
          <button className="btn sm ghost" onClick={() => st.setMeta({ captionsBy: 'read' })}>Looks good</button>
        </div>
      )}
      <PlatformPanel item={view} client={item.clientInfo} onSaved={reload} settings={st.settings} />

      {st.claudeOk && (
        <div className="row wrap">
          <button className="btn sm" onClick={() => st.assist('caption')} disabled={cj.running}><Icon name="PenLine" size={14} />Write the caption</button>
        </div>
      )}
      <JobState st={st} kind="caption" />
      {cj.result?.text && (
        <ResultCard title="Caption" onUse={() => useCaption(cj.result)} onDiscard={() => st.dismiss('caption')}>
          <div className="st-pre">{cj.result.text}</div>
          {cj.result.hashtags && <div className="faint st-small">{tagsOf(cj.result.hashtags).join(' ')}</div>}
        </ResultCard>
      )}
      <ClaudeOff st={st} />

      <div>
        <div className="label">Hashtags</div>
        <input className="input" value={meta.hashtags ?? ''} onChange={(e) => st.setMeta({ hashtags: e.target.value }, 550)} placeholder="#one #two #three" />
        <div className="row wrap" style={{ marginTop: 8 }}>
          <select className="input st-pick" value="" disabled={!tagSets.length} onChange={(e) => { const x = tagSets.find((y) => y.id === e.target.value); if (x) st.setMeta({ hashtags: joinTags(meta.hashtags, x.text) }); }}>
            <option value="">{tagSets.length ? 'Insert hashtag set' : 'No hashtag sets yet'}</option>
            {tagSets.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <button className="btn sm ghost" onClick={saveSet} {...why(!(meta.hashtags || '').trim() && 'Type some hashtags above first')}><Icon name="Hash" size={14} />Save as set</button>
          <select className="input st-pick" value="" disabled={!textSets.length} onChange={(e) => { const x = textSets.find((y) => y.id === e.target.value); if (x) insertText(x.text); }}>
            <option value="">{textSets.length ? 'Insert saved text' : 'No saved text yet'}</option>
            {textSets.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        </div>
      </div>

      <div>
        <div className="label">First comment<span className="grow" />
          <CopyBtn className="btn sm ghost" size={13} get={meta.firstComment} {...why(!(meta.firstComment || '').trim() && 'Write the first comment below, then copy it')}>Copy</CopyBtn>
        </div>
        <textarea className="textarea" rows={2} value={meta.firstComment ?? ''} onChange={(e) => st.setMeta({ firstComment: e.target.value }, 550)} placeholder="Yours to paste under the post once it’s live" />
      </div>

      <div className="st-prev">
        {accounts.map((p) => <PreviewCard key={p} p={p} text={st.full(view, p)} mode={st.modeOf(p)} />)}
      </div>
    </Step>
  );
}

function PreviewCard({ p, text = '', mode }) {
  const [open, setOpen] = useState(false);
  const P = PLATFORM[p];
  const n = countFor(p, text);
  const tags = captionStats(text).hashtags;
  const title = (text.split('\n').find((l) => l.trim()) || '').trim();
  const warns = [];
  if (n > P.limit) warns.push(`Over the ${P.limit.toLocaleString('en-CA')} limit by ${(n - P.limit).toLocaleString('en-CA')}`);
  if (p === 'instagram' && tags > 5) warns.push(`${tags} hashtags, keep it to 5`);
  if (p === 'youtube' && [...title].length > 100) warns.push(`Title is ${[...title].length} characters, keep it under 100`);
  const long = text.length > 125;
  const cut = long ? text.slice(0, 125).replace(/\s+\S*$/, '') : text;
  return (
    <div className="st-pcard">
      <div className="st-pcard-h"><Icon name={P.icon} size={14} /><b className="grow ellip">{P.label}</b>
        {mode && <span className="chip sm">{mode === 'cook' ? 'Cook' : 'You post'}</span>}<span className="mono faint">{n}/{P.limit}</span>
      </div>
      <div className="st-pcard-b">
        {text ? <>{open ? text : cut}{long && !open && <button className="st-more" onClick={() => setOpen(true)}>… more</button>}</> : <span className="faint">No caption yet</span>}
      </div>
      {warns.map((w) => <div key={w} className="st-warn"><Icon name="CircleAlert" size={13} />{w}</div>)}
    </div>
  );
}

// ---- 5 Approve and post: extras inside the publish card ----
export function PublishExtras({ item, st, reload, onPickTime }) {
  const [times, setTimes] = useState([]);
  const toast = st.toast;
  const live = item.stage === 'published' || item.stage === 'publishing';
  const planned = PLANNED.includes(item.stage);
  const inCook = cookLocked(item); // its time is changed in Cook now
  const view = { ...item, meta: st.meta };
  const manual = accountsOf(item, st.meta).filter((p) => st.modeOf(p) === 'manual');
  const media = item.media || [];
  const clip = media.find((m) => m.type === 'video') || media[0];
  useEffect(() => {
    let on = true;
    setTimes([]);
    if (item.id && !live) api(`/api/items/${item.id}/besttimes`).then((r) => on && setTimes(Array.isArray(r) ? r : [])).catch(() => {});
    return () => { on = false; };
  }, [item.id, live]);

  // Next weekday d at t: inside the week the post is planned for (if that is still ahead), else from today.
  const when = (d, t) => {
    const [h, m] = t.split(':').map(Number);
    const now = new Date();
    let base = new Date(now);
    if (item.scheduled_at) { const w = new Date(item.scheduled_at); w.setDate(w.getDate() - w.getDay()); w.setHours(0, 0, 0, 0); if (w > base) base = w; }
    const x = new Date(base); x.setHours(h, m, 0, 0);
    x.setDate(x.getDate() + ((d - x.getDay() + 7) % 7));
    if (x <= now) x.setDate(x.getDate() + 7);
    return x;
  };
  const pick = async (b) => {
    const x = when(b.d, b.t);
    if (planned) {
      try { await api(`/api/items/${item.id}/move`, { method: 'POST', body: { day: ymd(x), time: b.t } }); toast(`Planned for ${x.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`); reload(); }
      catch (e) { toast(e.message, 'err'); }
    } else { onPickTime(x.toISOString()); toast('Time set. Tap Schedule to keep it.'); }
  };
  const [allTimes, setAllTimes] = useState(false);
  const nextSlot = async () => {
    try {
      const r = await api(`/api/items/${item.id}/next-slot`, { method: 'POST' });
      if (r?.scheduled_at) {
        toast(`Next open slot: ${new Date(r.scheduled_at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`);
      }
      reload();
    } catch (e) { toast(e.message, 'err'); }
  };

  return (
    <>
      {!live && !inCook && (times.length > 0 || planned) && (
        <div className="st-times">
          <span className="faint st-small">Best times</span>
          {(allTimes ? times : times.slice(0, 4)).map((b, i) => (
            <button key={i} className="chip st-time" title={b.why || ''} onClick={() => pick(b)}>
              {DAYS[b.d]} {hm(b.t)}<i>{b.src === 'yours' ? 'did best' : b.src === 'queue' ? 'your slot' : 'study'}</i>
            </button>
          ))}
          {!allTimes && times.length > 4 && <button className="btn sm ghost" onClick={() => setAllTimes(true)}>{times.length - 4} more</button>}
          {planned && <button className="btn sm ghost" onClick={nextSlot}><Icon name="CalendarPlus" size={14} />Next open slot</button>}
        </div>
      )}
      {!live && manual.length > 0 && (
        <div className="st-manual">
          {manual.map((p) => (
            <div key={p} className="st-mrow">
              <Icon name={PLATFORM[p].icon} size={15} />
              <span className="grow ellip"><b>{PLATFORM[p].label}</b> <span className="faint">· You post this</span></span>
              <CopyBtn size={13} get={() => {
                const text = st.full(view, p), own = view.captions?.[p] || (p === 'instagram' && view.caption);
                if (!text || !(own || view.caption)) { toast(`No ${PLATFORM[p].label} caption yet`, 'err'); return null; }
                if (!own) toast(`No ${PLATFORM[p].label} caption yet, so the Instagram one is copied`);
                return text;
              }}>Copy caption</CopyBtn>
              {clip && <a className="btn sm ghost" href={mediaUrl(item.id, media.indexOf(clip), clip)} target="_blank" rel="noreferrer"><Icon name="ExternalLink" size={13} />Open clip</a>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ---- 6 Results and reuse ----
export function ResultsStep({ item, st, onOpen, done }) {
  const { meta } = st;
  const res = meta.results || {};
  const ev = meta.evergreen || {};
  const [paste, setPaste] = useState(null);
  const read = useNumbers(item); // from the connected accounts, so there's nothing to type
  const typed = Object.values(res).some((v) => v != null && v !== '');
  const [hand, setHand] = useState(false);
  const byHand = hand || typed || paste !== null || !(read?.rows?.length || read?.waiting?.length);
  const [picks, setPicks] = useState([]);
  const [making, setMaking] = useState(false);
  const opts = repurposeFor(item.clientInfo?.platforms || []);
  const { data: list } = useLive(item.client ? `/api/items?client=${encodeURIComponent(item.client)}` : null);
  const kids = (list || []).filter((x) => x.meta?.parent === item.id);
  const parent = meta.parent ? (list || []).find((x) => x.id === meta.parent) : null;
  const rj = st.job('results');
  useEffect(() => { setPicks([]); setPaste(null); setHand(false); }, [item.id]);

  const setNum = (k, v) => st.setMeta({ results: { ...res, [k]: v === '' ? null : Math.max(0, Number(v)) } }, 550);
  const setEv = (p, wait = 0) => st.setMeta({ evergreen: { on: !!ev.on, days: ev.days ?? 60, expires: ev.expires ?? null, ...p } }, wait);
  const make = async () => {
    setMaking(true);
    try {
      const r = await api(`/api/items/${item.id}/repurpose`, { method: 'POST', body: { picks } });
      const n = Array.isArray(r) ? r.length : 0;
      st.toast(`Made ${n} post${n === 1 ? '' : 's'}`);
      setPicks([]);
    } catch (e) { st.toast(e.message, 'err'); }
    setMaking(false);
  };

  return (
    <Step n={6} id="results" title="Results and reuse" done={done}>
      <div>
        <div className="label">Results<span className="grow" />
          {!byHand && <button className="btn sm ghost" onClick={() => setHand(true)}>Type more in</button>}
          {byHand && st.claudeOk && <button className="btn sm ghost" onClick={() => setPaste(paste === null ? '' : null)}>{paste === null ? 'Paste stats instead' : 'Type them in'}</button>}
        </div>
        <Numbers item={item} />
        {!byHand ? null : paste === null ? (
          <div className="st-results">
            {RESULTS.map(([k, label]) => (
              <label key={k}><span>{label}</span>
                <input className="input mono" type="number" min="0" inputMode="numeric" value={res[k] ?? ''} onChange={(e) => setNum(k, e.target.value)} />
              </label>
            ))}
          </div>
        ) : (
          <div className="st-col">
            <textarea className="textarea" rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Paste the insights text from the app" />
            <div className="row"><button className="btn sm" disabled={!paste.trim() || rj.running} onClick={() => { st.assist('results', { text: paste }); setPaste(null); }}><Icon name="Sparkles" size={14} />Read the stats</button></div>
          </div>
        )}
        <JobState st={st} kind="results" />
        <ClaudeOff st={st} />
      </div>

      <div className="st-col">
        <label className="toggle" onClick={() => setEv({ on: !ev.on })}>
          <span className={`switch ${ev.on ? 'on' : ''}`} />
          <span className="grow"><b>Evergreen</b><div className="faint st-small">Post it again later</div></span>
          <Icon name="Recycle" size={18} color="var(--text-3)" />
        </label>
        {ev.on && (
          <div className="st-two">
            <div>
              <div className="label">Repost after (days)</div>
              <input className="input mono" type="number" min="1" inputMode="numeric" value={ev.days ?? 60} onChange={(e) => setEv({ days: e.target.value === '' ? null : Math.max(1, Number(e.target.value)) }, 550)} />
            </div>
            <div>
              <div className="label">Stop on</div>
              <input className="input" type="date" value={ev.expires || ''} onChange={(e) => setEv({ expires: e.target.value || null })} />
            </div>
          </div>
        )}
      </div>

      {opts.length > 0 && (
        <div>
          <div className="label">Repurpose</div>
          <div className="st-accs">
            {opts.map((o, i) => (
              <label key={i} className={`st-acc ${picks.includes(i) ? 'on' : ''}`}>
                <input type="checkbox" checked={picks.includes(i)} onChange={() => setPicks((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]))} />
                {PLATFORM[o.platform] && <Icon name={PLATFORM[o.platform].icon} size={15} />}
                <span className="grow">{o.label}</span>
              </label>
            ))}
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn sm" disabled={!picks.length || making} onClick={make}><Icon name="Copy" size={14} />{making ? 'Making…' : `Make ${picks.length || ''} post${picks.length === 1 ? '' : 's'}`.replace('  ', ' ')}</button>
          </div>
        </div>
      )}

      {(parent || meta.parent || kids.length > 0) && (
        <div className="st-linked">
          {meta.parent && (
            <button className="st-link" onClick={() => onOpen(meta.parent)}>
              <Icon name="CornerUpLeft" size={14} /><span className="grow ellip">Made from {parent ? `“${parent.title}”` : 'another post'}</span><Icon name="ChevronRight" size={14} />
            </button>
          )}
          {kids.map((x) => (
            <button key={x.id} className="st-link" onClick={() => onOpen(x.id)}>
              <Icon name="Link2" size={14} /><span className="grow ellip">{x.title}{x.meta?.format ? ` · ${x.meta.format}` : ''}</span>
              <StageChip stage={x.stage} sm /><Icon name="ChevronRight" size={14} />
            </button>
          ))}
        </div>
      )}
    </Step>
  );
}
