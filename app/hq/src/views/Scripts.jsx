import { needsFilming } from '../lib/film.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, Empty, Loading, useToast, useDialog, CopyBtn, why } from '../components/ui.jsx';
import { api, inTurn, useLive, ago, niceTitle } from '../lib/api.js';
import { PLATFORM, countFor, sentWords } from '../lib/platforms.js';
import { RULES, FORMS, formOf, isVideo, isLong, variantOf, tagsFor, spokenLines, wordsIn, clock, platformChecks, SCRIPT_TEMPLATES, WPM_PRESETS } from '../lib/platformRules.js';
import { captionUnread, fullCaption } from '../lib/rules.js';
import { STAGES } from '../lib/meta.js';
import SpaceSwitch, { useSpace, spaceLabel } from '../components/SpaceSwitch.jsx';
import { Preview } from '../components/PlatformPanel.jsx';
import { useBack } from '../lib/back.js';

// Scripts: the writing hub for every post that hasn't gone out yet, in the Planner's order. One master script per post
// (item.hook + item.script), then one version per platform it goes to: the caption (item.captions[p]) and, where the
// platform needs them, a title, its own hashtags and its own script (item.meta.variants[p], platformRules.js).
// Claude drafts the master (assist kind "script") and repurposes it for every platform at once (kind "platforms");
// the owner edits anything, and every edit saves itself. Nothing here schedules or posts.

const FORM_ICON = { Reel: 'Clapperboard', 'Long video': 'MonitorPlay', Carousel: 'GalleryHorizontal', Photo: 'Image', 'Text post': 'Type', Story: 'CircleDashed' };
const SHOW = [['todo', 'To do'], ['all', 'All'], ['short', 'Short'], ['long', 'Long'], ['static', 'Static']];
// The length that does best on each platform, in seconds (platformRules.js notes and the research behind them).
const IDEAL = { instagram: [30, 180], facebook: [15, 90], tiktok: [31, 60], youtube: [15, 60], linkedin: [30, 90], linkedin_page: [30, 90], x: [10, 140], threads: [10, 120], pinterest: [6, 60], google: [5, 30] };
const LONG_IDEAL = [480, 900];

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayOf = (iso) => (iso ? ymd(new Date(iso)) : '');
const niceDay = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' }) : 'No date');
const niceTime = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '');
const platformsOf = (item, client) => {
  const own = (item.meta?.accounts || []).filter((p) => PLATFORM[p]);
  return own.length ? own : (client?.platforms || ['instagram']).filter((p) => PLATFORM[p]);
};
const captionOf = (item, p) => String(item.captions?.[p] ?? (p === 'instagram' ? item.caption || '' : ''));
// Where a post stands: the master script, then each platform's version.
function progress(item, client) {
  const plats = platformsOf(item, client);
  const written = plats.filter((p) => captionOf(item, p).trim());
  const errors = plats.some((p) => platformChecks(item, p).some((c) => c.level === 'error'));
  const made = !!item.meta?.filmed || (item.media?.length > 0 && !['idea', 'script'].includes(item.stage)); // filmed or designed already: nothing left to script
  const script = made || !!(item.script || '').trim() || ['Photo', 'Text post'].includes(formOf(item));
  return { plats, written, errors, script, done: script && written.length === plats.length && !errors };
}
function groupOf(item, today) {
  const d = dayOf(item.scheduled_at);
  if (!d) return 'No date';
  if (d < today) return 'Past due';
  if (d === today) return 'Today';
  const diff = Math.round((new Date(`${d}T12:00:00`) - new Date(`${today}T12:00:00`)) / 864e5);
  if (diff === 1) return 'Tomorrow';
  if (diff < 7) return 'This week';
  if (diff < 14) return 'Next week';
  return 'Later';
}

// A text field that saves itself 700 ms after the last key, keeps what you type while saves are on their way and the
// server echoes them back, and saves at once when you leave the field or the post. `reg` (a Set) collects every open
// field's flush, so Claude can be asked only after what's typed is saved.
function useDraft(value, save, key, reg) {
  const [v, setV] = useState(value ?? '');
  const dirty = useRef(false);
  const timer = useRef(null);
  const inflight = useRef(0);
  const last = useRef(v);
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => { if (!dirty.current) { setV(value ?? ''); last.current = value ?? ''; } }, [value, key]);
  const flush = () => {
    if (!timer.current) return Promise.resolve();
    clearTimeout(timer.current);
    timer.current = null;
    inflight.current += 1;
    return Promise.resolve(saveRef.current(last.current)).finally(() => {
      inflight.current -= 1;
      if (!inflight.current && !timer.current) dirty.current = false;
    });
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    if (!reg) return undefined;
    const f = () => flushRef.current();
    reg.add(f);
    return () => { reg.delete(f); };
  }, [reg]);
  useEffect(() => () => { flushRef.current(); }, [key]);
  const change = (nv) => {
    setV(nv);
    last.current = nv;
    dirty.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 700);
  };
  // Put the field back to a value without saving it (a title that can't be empty).
  const reset = (nv) => { clearTimeout(timer.current); timer.current = null; setV(nv ?? ''); last.current = nv ?? ''; dirty.current = false; };
  return [v, change, flush, reset];
}

export default function Scripts({ editItem, onNew, clients: clientsProp, routeId }) {
  const { data: items, error, reload } = useLive('/api/items');
  const { data: clientsLive } = useLive(clientsProp?.length ? null : '/api/clients');
  const clients = clientsProp?.length ? clientsProp : clientsLive || [];
  const { data: settings } = useLive('/api/plan/settings');
  const [space] = useSpace();
  const [show, setShow] = useState(() => { try { return localStorage.getItem('hq-scripts-show') || 'all'; } catch { return 'all'; } });
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(routeId || null);
  const [pushed, setPushed] = useState(!!routeId);
  const today = ymd(new Date());
  const clientOf = (slug) => clients.find((c) => c.slug === slug);
  useEffect(() => { try { localStorage.setItem('hq-scripts-show', show); } catch {} }, [show]);
  useEffect(() => { if (routeId && routeId !== sel) { setSel(routeId); setPushed(true); } }, [routeId]);
  // Phone: tapping Scripts in the tab bar (hash back to #/scripts) slides back to the list.
  useEffect(() => {
    const f = () => { if (!/^#\/scripts\/./.test(location.hash)) setPushed(false); };
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);

  const upcoming = useMemo(() => (items || [])
    .filter((i) => !['published', 'publishing'].includes(i.stage) && (space === 'all' || i.client === space))
    .sort((a, b) => (a.scheduled_at ? 0 : 1) - (b.scheduled_at ? 0 : 1) || (a.scheduled_at || '').localeCompare(b.scheduled_at || '') || (b.created_at || '').localeCompare(a.created_at || '')),
  [items, space]);
  const list = upcoming.filter((i) => {
    const f = formOf(i);
    if (show === 'short' && !['Reel', 'Story'].includes(f)) return false;
    if (show === 'long' && f !== 'Long video') return false;
    if (show === 'static' && !['Carousel', 'Photo', 'Text post'].includes(f)) return false;
    if (show === 'todo' && progress(i, clientOf(i.client)).done) return false;
    if (q.trim()) {
      const hay = [i.title, i.hook, i.script, ...Object.values(i.captions || {})].join(' ').toLowerCase();
      if (!q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const counts = useMemo(() => {
    const p = upcoming.map((i) => progress(i, clientOf(i.client)));
    return { total: upcoming.length, todo: p.filter((x) => !x.done).length };
  }, [upcoming, clients]);
  const current = (items || []).find((i) => i.id === sel) || null;
  // Nothing picked (or the pick is gone): the first one on the list.
  useEffect(() => {
    if (!items) return;
    if (!current && list.length) setSel(list[0].id);
  }, [items, show, space, q]);
  // Opened on a post (a link, a reload): bring its row into view once.
  const shown = useRef(false);
  useEffect(() => {
    if (!items || shown.current || !sel) return;
    const el = document.querySelector(`[data-sid="${sel}"]`);
    if (el) { el.scrollIntoView({ block: 'center' }); shown.current = true; }
  }, [items, sel]);
  const pick = (id) => {
    setSel(id); setPushed(true);
    const h = `#/scripts/${id}`;
    // Phone, list → script: a history step, so the iPhone's Back swipe returns to the list instead of leaving Scripts.
    const phone = window.matchMedia('(max-width: 720px)').matches;
    if (location.hash !== h) {
      if (phone && !/^#\/scripts\/./.test(location.hash)) history.pushState({ hqScript: true }, '', h);
      else history.replaceState(history.state, '', h);
    }
  };
  // ↑ / ↓ (or j / k) walk the list when you're not typing.
  useEffect(() => {
    const k = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.isContentEditable || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.dlg, .tp, .sheet, .pvw')) return;
      if (!['ArrowDown', 'ArrowUp', 'j', 'k'].includes(e.key)) return;
      const at = list.findIndex((i) => i.id === sel);
      const next = list[Math.max(0, Math.min(list.length - 1, at + (e.key === 'ArrowDown' || e.key === 'j' ? 1 : -1)))];
      if (next) { e.preventDefault(); pick(next.id); document.querySelector(`[data-sid="${next.id}"]`)?.scrollIntoView({ block: 'nearest' }); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [list, sel]);

  const unread = (items || []).filter((i) => captionUnread(i) && (space === 'all' || i.client === space)).length;
  let lastGroup = null;
  return (
    <div className={`page sh-page ${pushed ? 'sh-pushed' : ''}`} style={{ maxWidth: 'none', paddingBottom: 20 }}>
      <div className="ph">
        <div>
          <div className="eyebrow">{counts.total} upcoming{counts.todo ? ` · ${counts.todo} to write` : ' · all written'}</div>
          <h1>Scripts</h1>
        </div>
        <div className="acts">
          {unread > 0 && <a className="btn" href="#/captions"><Icon name="Captions" size={16} />Read {unread} {unread === 1 ? 'caption' : 'captions'}</a>}
          <SpaceSwitch clients={clients} />
        </div>
      </div>
      {!items ? <div className="card"><Loading error={error} retry={reload} /></div> : (
        <div className={`card sh ${pushed ? 'pushed' : ''}`}>
          <div className="sh-list">
            <div className="sh-list-h">
              <div className="sh-find"><Icon name="Search" size={15} /><input className="input" type="search" placeholder="Search scripts and captions" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search scripts" /></div>
              <div className="seg sh-show">{SHOW.map(([k, l]) => <button key={k} className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => setShow(k)}>{l}</button>)}</div>
            </div>
            <div className="sh-scroll">
              {list.map((i) => {
                const g = groupOf(i, today);
                const head = g !== lastGroup ? (lastGroup = g) : null;
                const pr = progress(i, clientOf(i.client));
                const f = formOf(i);
                return (
                  <div key={i.id}>
                    {head && <div className={`sh-group ${head === 'Past due' ? 'late' : ''}`}>{head}</div>}
                    <button data-sid={i.id} className={`sh-row ${sel === i.id ? 'on' : ''}`} onClick={() => pick(i.id)}>
                      <span className="sh-ic" title={f}><Icon name={FORM_ICON[f] || 'FileText'} size={16} /></span>
                      <span className="sh-mid">
                        <span className="sh-t ellip">{niceTitle(i)}</span>
                        <span className="sh-s ellip">{i.scheduled_at ? `${niceDay(i.scheduled_at)} · ${niceTime(i.scheduled_at)}` : f}{space === 'all' ? ` · ${spaceLabel(i.client, clients)}` : ''}</span>
                      </span>
                      <span className="sh-pl" aria-label={`${pr.written.length} of ${pr.plats.length} platforms written`}>
                        {!pr.script && <span className="sh-need" title="No script yet"><Icon name="PenLine" size={12} /></span>}
                        {pr.plats.map((p) => <i key={p} title={`${PLATFORM[p].label}${captionOf(i, p).trim() ? '' : ': not written'}`} className={captionOf(i, p).trim() ? 'ok' : ''} style={{ '--c': PLATFORM[p].color }} />)}
                      </span>
                    </button>
                  </div>
                );
              })}
              {!list.length && <Empty icon={show === 'todo' && !q ? 'PartyPopper' : 'SearchX'} title={show === 'todo' && !q ? 'Everything is written' : 'Nothing here'}
                sub={show === 'todo' && !q ? 'Every upcoming post has a script and a version for each platform.' : q ? 'Try other words.' : 'Nothing upcoming in this view.'} />}
            </div>
          </div>
          {current ? <Editor key={current.id} item={current} client={clientOf(current.client)} clients={clients} settings={settings} editItem={editItem} onBack={() => { if (history.state?.hqScript) history.back(); else { setPushed(false); history.replaceState(null, '', '#/scripts'); } }} />
            : <div className="sh-ed"><Empty icon="PenLine" title="Pick a post to write" sub="Every post that hasn't gone out yet is on the left, in the Planner's order." /></div>}
        </div>
      )}
    </div>
  );
}

// ---------- one post ----------
function Editor({ item, client, clients, settings, editItem, onBack }) {
  const toast = useToast();
  const dialog = useDialog();
  const plats = platformsOf(item, client);
  const [tab, setTab] = useState('script');
  const [prompter, setPrompter] = useState(false);
  const [saving, setSaving] = useState(0);
  const queue = useRef(Promise.resolve());
  const [reg] = useState(() => new Set()); // every open field's save-now
  useEffect(() => { if (tab !== 'script' && !plats.includes(tab)) setTab('script'); }, [plats.join()]);

  // Saves go one at a time, each on the card as the last save left it, so two quick edits never undo each other.
  const run = (fn) => {
    setSaving((n) => n + 1);
    const p = queue.current.then(fn).then((r) => { if (r?.error) throw new Error(r.error); return r; })
      .catch((e) => toast(e.message, 'err')).finally(() => setSaving((n) => n - 1));
    queue.current = p;
    return p;
  };
  const patch = (body) => run(inTurn(`/api/items/${item.id}`, { method: 'PATCH', body }));
  const setMeta = (set) => run(inTurn(`/api/items/${item.id}/meta`, { method: 'POST', body: { set } }));
  const saveCaption = (p, text) => run(inTurn(`/api/items/${item.id}/caption`, { method: 'POST', body: { platform: p, text } }));
  // Claude reads the post from the server: what's typed but not saved yet goes first.
  const settle = async () => { await Promise.all([...reg].map((f) => f())); await queue.current; };
  const saveVariant = (p, x) => setMeta({ variants: { [p]: x } });

  const assist = item.meta?.assist || {};
  const repurposing = assist.platforms?.status === 'running';
  const ask = async (kind, body = {}) => {
    if (kind === 'platforms' && ['approved', 'scheduled'].includes(item.stage)
      && !(await dialog.confirm({ title: 'Rewrite an approved post?', body: 'Claude’s new versions replace the captions you approved, so the post needs your OK again before it goes out.', ok: 'Rewrite' }))) return;
    try {
      await settle();
      const r = await api(`/api/items/${item.id}/assist`, { method: 'POST', body: { kind, ...body } });
      if (r?.error) throw new Error(r.error);
      toast(kind === 'platforms' ? 'Claude is writing a version for each platform…' : 'Claude is drafting the script…');
    } catch (e) { toast(e.message, 'err'); }
  };
  const P = PLATFORM[tab];

  return (
    <div className="sh-ed">
      <Head item={item} clients={clients} patch={patch} setMeta={setMeta} reg={reg} editItem={editItem} onBack={onBack} saving={saving} onPrompter={() => setPrompter(true)} />
      <div className="sh-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'script'} className={tab === 'script' ? 'on' : ''} onClick={() => setTab('script')}>
          <Icon name="ScrollText" size={15} /><span>Script</span><i className={(item.script || '').trim() ? 'ok' : ''} />
        </button>
        {plats.map((p) => {
          const checks = platformChecks(item, p);
          const st = !captionOf(item, p).trim() ? '' : checks.some((c) => c.level === 'error') ? 'bad' : checks.some((c) => c.level === 'warn') ? 'warn' : 'ok';
          return (
            <button key={p} role="tab" aria-selected={tab === p} className={tab === p ? 'on' : ''} style={{ '--c': PLATFORM[p].color }} onClick={() => setTab(p)} title={PLATFORM[p].label}>
              <Icon name={PLATFORM[p].icon} size={15} /><span>{PLATFORM[p].label}</span><i className={st} />
            </button>
          );
        })}
        <AddPlatform plats={plats} onAdd={(p) => { setMeta({ accounts: [...plats, p] }); setTab(p); }} />
      </div>
      <div className="sh-body" key={tab}>
        {tab === 'script'
          ? <ScriptTab item={item} plats={plats} patch={patch} ask={ask} reg={reg} repurposing={repurposing} setTab={setTab} toast={toast} dialog={dialog} />
          : P ? <PlatformTab key={tab} p={tab} item={item} client={client} plats={plats} settings={settings} saveCaption={saveCaption} saveVariant={saveVariant} setMeta={setMeta} reg={reg}
              ask={ask} repurposing={repurposing} toast={toast} dialog={dialog} onRemoved={() => setTab('script')} /> : null}
      </div>
      {prompter && <Prompter item={item} onClose={() => setPrompter(false)} />}
    </div>
  );
}

function Head({ item, clients, patch, setMeta, reg, editItem, onBack, saving, onPrompter }) {
  const [title, setTitle, flush, resetTitle] = useDraft(item.title, (v) => {
    if (v.trim()) return patch({ title: v.trim() });
    resetTitle(item.title); // a post always has a title
    return null;
  }, item.id, reg);
  const form = formOf(item);
  const video = isVideo(item);
  const st = STAGES[item.stage];
  return (
    <div className="sh-head">
      <button className="ibtn ib-back sh-back" aria-label="Back to the list" onClick={onBack}><Icon name="ChevronLeft" size={22} /></button>
      <div className="grow" style={{ minWidth: 0 }}>
        <input className="sh-title" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={flush} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} aria-label="Title" placeholder="Title" />
        <div className="sh-meta">
          <span><Icon name="CalendarDays" size={13} />{item.scheduled_at ? `${niceDay(item.scheduled_at)}, ${niceTime(item.scheduled_at)}` : 'No date yet'}</span>
          <span>{spaceLabel(item.client, clients)}</span>
          {st && <span className="chip sm"><Icon name={st.icon} size={11} />{st.label}</span>}
          <select className="sh-form" value={form} aria-label="Format" onChange={(e) => setMeta({ format: e.target.value })}>
            {FORMS.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
          {video && <button className={`chip sm sh-filmed ${item.meta?.filmed ? 'on' : ''}`} title={item.meta?.filmed ? 'Filmed: tap to undo' : 'Mark it filmed'}
            onClick={() => setMeta({ filmed: item.meta?.filmed ? null : ymd(new Date()) })}><Icon name={item.meta?.filmed ? 'CircleCheck' : 'Video'} size={11} />{item.meta?.filmed ? 'Filmed' : 'Not filmed'}</button>}
          <span className="sh-saved" aria-live="polite">{saving ? 'Saving…' : 'Saved'}</span>
        </div>
      </div>
      {needsFilming(item) && <a className="btn sm" href={`#/film?film=${item.id}`} title="Shot by shot, with the camera on your phone"><Icon name="Video" size={15} /><span className="hide-sm">Film it</span></a>}
      {video && <button className="btn sm" onClick={onPrompter} title="Read it on camera"><Icon name="MonitorPlay" size={15} /><span className="hide-sm">Teleprompter</span></button>}
      <button className="btn sm ghost" onClick={() => editItem?.(item.id)} title="Open the full post card"><Icon name="PanelRightOpen" size={15} /><span className="hide-sm">Post card</span></button>
    </div>
  );
}

function AddPlatform({ plats, onAdd }) {
  const [open, setOpen] = useState(null); // where the menu goes: under the + button, kept on screen
  const left = Object.keys(PLATFORM).filter((p) => !plats.includes(p) && RULES[p]);
  useEffect(() => {
    if (!open) return;
    const f = (e) => { if (!e.target.closest('.sh-add')) setOpen(null); };
    const k = (e) => e.key === 'Escape' && setOpen(null);
    const away = () => setOpen(null);
    document.addEventListener('pointerdown', f); window.addEventListener('keydown', k); window.addEventListener('resize', away); document.addEventListener('scroll', away, true);
    return () => { document.removeEventListener('pointerdown', f); window.removeEventListener('keydown', k); window.removeEventListener('resize', away); document.removeEventListener('scroll', away, true); };
  }, [open]);
  if (!left.length) return null;
  return (
    <span className="sh-add">
      <button className="sh-addbtn" aria-label="Add a platform" title="Add a platform" aria-expanded={!!open}
        onClick={(e) => { if (open) return setOpen(null); const r = e.currentTarget.getBoundingClientRect(); setOpen({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 216)) }); }}><Icon name="Plus" size={15} /></button>
      {open && <div className="sh-menu" role="menu" style={open}>{left.map((p) => (
        <button key={p} role="menuitem" onClick={() => { setOpen(null); onAdd(p); }}><Icon name={PLATFORM[p].icon} size={15} style={{ color: PLATFORM[p].color }} />{PLATFORM[p].label}</button>
      ))}</div>}
    </span>
  );
}

// ---------- the master script ----------
function ScriptTab({ item, plats, patch, ask, reg, repurposing, setTab, toast, dialog }) {
  const [hook, setHook, flushHook] = useDraft(item.hook, (v) => patch({ hook: v }), item.id, reg);
  const [script, setScript, flushScript] = useDraft(item.script, (v) => patch({ script: v }), item.id, reg);
  const [wpm, setWpm] = useState(() => +(localStorage.getItem('hq-wpm') || 150));
  const [note, setNote] = useState('');
  const long = isLong(item);
  const video = isVideo(item);
  const [tpl, setTpl] = useState(long ? 'long' : 'hpvc');
  const [seen, setSeen] = useState(null);
  const ta = useRef(null);
  useEffect(() => { try { localStorage.setItem('hq-wpm', String(wpm)); } catch {} }, [wpm]);
  const spoken = spokenLines(script);
  const words = wordsIn(spoken.join(' '));
  const secs = Math.round(words / (wpm / 60));
  const chapters = [...script.matchAll(/^##\s*(\d{1,2}:\d{2}(?::\d{2})?)\s+(.+)$/gm)].map((m) => ({ at: m[1], name: m[2].trim() }));
  const hookWords = wordsIn(hook);
  const draft = item.meta?.assist?.script;
  const drafting = draft?.status === 'running';
  const proposal = draft?.status === 'done' && draft.result?.text && draft.result.text !== script && seen !== draft.at ? draft.result.text : null;
  const repurposeInfo = item.meta?.assist?.platforms;
  const open = plats.filter((p) => !sentWords(item, p)); // the ones Cook doesn't have yet

  const insert = (prefix) => {
    const el = ta.current;
    const at = el ? el.selectionStart : script.length;
    const before = script.slice(0, at), after = script.slice(at);
    const lead = before && !before.endsWith('\n') ? '\n' : '';
    const tail = after && !after.startsWith('\n') ? '\n' : '';
    setScript(`${before}${lead}${prefix}${tail}${after}`);
    requestAnimationFrame(() => { if (el) { const pos = before.length + lead.length + prefix.length; el.focus(); el.setSelectionRange(pos, pos); } });
  };
  const useTemplate = async () => {
    const t = SCRIPT_TEMPLATES[tpl];
    if (script.trim() && !(await dialog.confirm({ title: `Start over from “${t.label}”?`, body: 'The script you have now is replaced with the outline.', ok: 'Replace' }))) return;
    setScript(t.scaffold);
  };
  const useDraftText = async () => {
    if (script.trim() && !(await dialog.confirm({ title: 'Use Claude’s draft?', body: 'It replaces the script you have now.', ok: 'Use it' }))) return;
    setScript(draft.result.text); setSeen(draft.at); toast('Claude’s draft is in');
  };
  const fits = video ? plats.filter((p) => IDEAL[p]).map((p) => {
    const [a, b] = long && p === 'youtube' ? LONG_IDEAL : IDEAL[p];
    return { p, a, b, ok: secs >= a * 0.8 && secs <= b * 1.1 };
  }) : [];

  return (
    <div className="sh-grid">
      <div className="sh-main">
        <label className="label" htmlFor="sh-hook">Hook <span className="faint">· the first {long ? '10' : '3'} seconds{hook ? ` · ${hookWords} word${hookWords === 1 ? '' : 's'}` : ''}</span>
          {hook && (hookWords > 16 ? <span className="sh-hint">Long for a hook: aim for 4-14 words</span> : hookWords < 3 ? <span className="sh-hint">Say a little more: aim for 4-14 words</span> : null)}</label>
        <input id="sh-hook" className="input sh-hook" value={hook} onChange={(e) => setHook(e.target.value)} onBlur={flushHook} placeholder="The one line that stops the scroll" />

        <div className="sh-tools">
          <div className="sh-tools-l">
            {[['SAY: ', 'Say', 'Mic'], ['TEXT: ', 'On screen', 'Type'], [long ? 'B-ROLL: ' : 'FILM: ', long ? 'B-roll' : 'Shot', 'Video']].map(([p, l, ic]) => (
              <button key={p} className="btn sm ghost" onClick={() => insert(p)} title={`Add a “${p.trim()}” line`}><Icon name={ic} size={14} />{l}</button>
            ))}
            {long && <button className="btn sm ghost" onClick={() => insert('## 0:00 ')} title="Add a chapter heading"><Icon name="ListOrdered" size={14} />Chapter</button>}
          </div>
          <div className="sh-tools-r">
            <select className="input sh-tpl" value={tpl} onChange={(e) => setTpl(e.target.value)} aria-label="Script shape">
              {Object.entries(SCRIPT_TEMPLATES).filter(([k]) => long || k !== 'long').map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
            </select>
            <button className="btn sm" onClick={useTemplate} title="Drop this shape’s outline into the script"><Icon name="LayoutTemplate" size={14} />Outline</button>
            <button className="btn sm" disabled={drafting} onClick={() => ask('script', { template: tpl, ask: note || undefined })} title="Claude drafts the whole script in this shape, from the title, hook and notes">
              <Icon name={drafting ? 'Loader' : 'Sparkles'} size={14} className={drafting ? 'spin' : ''} />{drafting ? 'Drafting…' : 'Draft with Claude'}</button>
          </div>
        </div>

        {proposal && (
          <div className="sh-proposal">
            <div className="sh-proposal-h"><Icon name="Sparkles" size={14} /><b>Claude’s draft</b><span className="faint">{ago(draft.at)}</span><span className="grow" />
              <button className="btn sm primary" onClick={useDraftText}>Use it</button><button className="btn sm ghost" onClick={() => setSeen(draft.at)}>Dismiss</button></div>
            <pre>{proposal}</pre>
          </div>
        )}
        {draft?.status === 'error' && seen !== draft.at && <div className="sh-err"><Icon name="TriangleAlert" size={14} /><span className="grow">{draft.error}</span><button className="ibtn" aria-label="Dismiss" onClick={() => setSeen(draft.at)}><Icon name="X" size={14} /></button></div>}

        <textarea ref={ta} className="textarea sh-script" value={script} onChange={(e) => setScript(e.target.value)} onBlur={flushScript}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); flushScript(); } }}
          placeholder={long ? '## 0:00 Cold open\nSAY: the result, in one line\n…\n\nPick a shape above and press Outline, or Draft with Claude.' : video ? '0-3s. SAY: the hook  TEXT: the hook on screen\n3-8s. SAY: …\n\nOne line per beat. SAY: is spoken, TEXT: is on screen, FILM: is a note to you.' : 'One line per slide, or the post’s words.'}
          aria-label="Script" spellCheck />
        <div className="sh-stats">
          {video ? <>
            <span><b>{words}</b> spoken words</span>
            <span><b>{clock(secs)}</b> to say it at</span>
            <select className="sh-wpm" value={wpm} onChange={(e) => setWpm(+e.target.value)} aria-label="Speaking pace">{WPM_PRESETS.map(([w, l]) => <option key={w} value={w}>{l} ({w}/min)</option>)}</select>
            {long && <span><b>{chapters.length}</b> chapter{chapters.length === 1 ? '' : 's'}</span>}
          </> : <span><b>{wordsIn(script)}</b> words</span>}
        </div>
      </div>

      <aside className="sh-side">
        <div className="sh-card">
          <div className="sh-card-h"><Icon name="Shuffle" size={15} /><b>Every platform</b></div>
          <p className="faint">{open.length ? `Claude rewrites this for each platform: length, hook, hashtags and the ask${plats.some((p) => RULES[p]?.title) ? ', plus titles' : ''}. Every version stays editable.` : 'Every version is in Cook, as it was sent.'}</p>
          {open.length > 0 && <><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for Claude, like “punchier” (optional)" onKeyDown={(e) => e.key === 'Enter' && !repurposing && ask('platforms', { platforms: open, ask: note || undefined })} />
          <button className="btn primary sh-wide" disabled={repurposing} onClick={() => ask('platforms', { platforms: open, ask: note || undefined })}>
            <Icon name={repurposing ? 'Loader' : 'Sparkles'} size={15} className={repurposing ? 'spin' : ''} />{repurposing ? 'Writing every version…' : open.length < plats.length ? `Write the other ${open.length}` : `Write all ${plats.length} versions`}</button></>}
          {repurposeInfo?.status === 'error' && <div className="sh-err"><Icon name="TriangleAlert" size={14} /><span className="grow">{repurposeInfo.error}</span></div>}
          <div className="sh-plist">
            {plats.map((p) => {
              const checks = platformChecks(item, p);
              const bad = checks.find((c) => c.level === 'error') || checks.find((c) => c.level === 'warn');
              const written = captionOf(item, p).trim();
              return (
                <button key={p} className="sh-pitem" onClick={() => setTab(p)}>
                  <Icon name={PLATFORM[p].icon} size={15} style={{ color: PLATFORM[p].color }} />
                  <span className="grow ellip">{PLATFORM[p].label}</span>
                  <span className={`sh-pst ${!written || sentWords(item, p) ? '' : bad?.level === 'error' ? 'bad' : bad ? 'warn' : 'ok'}`}>{sentWords(item, p) ? 'In Cook' : !written ? 'Not written' : bad?.level === 'error' ? 'Fix' : bad ? 'Check' : 'Ready'}</span>
                </button>
              );
            })}
          </div>
          {item.meta?.variantsPrev && open.length === plats.length && <UndoVersions item={item} toast={toast} />}
        </div>
        {fits.length > 0 && (
          <div className="sh-card">
            <div className="sh-card-h"><Icon name="Timer" size={15} /><b>Length</b><span className="faint grow" style={{ textAlign: 'right' }}>{words ? clock(secs) : '–'}</span></div>
            {fits.map((f) => (
              <div key={f.p} className="sh-fit"><Icon name={PLATFORM[f.p].icon} size={13} style={{ color: PLATFORM[f.p].color }} /><span className="grow">{PLATFORM[f.p].label}</span>
                <span className={words ? (f.ok ? 'ok' : 'warn') : 'faint'}>{clock(f.a)}-{clock(f.b)}</span></div>
            ))}
          </div>
        )}
        {long && chapters.length > 0 && (
          <div className="sh-card">
            <div className="sh-card-h"><Icon name="ListOrdered" size={15} /><b>Chapters</b><span className="grow" /><CopyBtn className="btn sm ghost" size={13} title="Copy them for YouTube" get={() => chapters.map((c) => `${c.at} ${c.name}`).join('\n')}>Copy</CopyBtn></div>
            {chapters.map((c, k) => <div key={k} className="sh-fit"><span className="mono faint">{c.at}</span><span className="grow ellip">{c.name}</span></div>)}
          </div>
        )}
        {item.notes?.trim() && <div className="sh-card"><div className="sh-card-h"><Icon name="StickyNote" size={15} /><b>Notes</b></div><div className="sh-notes">{item.notes}</div></div>}
      </aside>
    </div>
  );
}

function UndoVersions({ item, toast, wide = true }) {
  const [busy, setBusy] = useState(false);
  const plats = Object.keys(item.meta.variantsPrev.captions || {});
  return (
    <button className={`btn sm ghost ${wide ? 'sh-wide' : ''}`} disabled={busy} title={`Put back ${plats.map((p) => PLATFORM[p]?.label).join(', ')} as they were before Claude’s last rewrite`}
      onClick={async () => { setBusy(true); try { const r = await api(`/api/items/${item.id}/variants/undo`, { method: 'POST' }); if (r?.error) throw new Error(r.error); toast('Put back the versions from before'); } catch (e) { toast(e.message, 'err'); } setBusy(false); }}>
      <Icon name="Undo2" size={14} />Undo Claude’s rewrite ({ago(item.meta.variantsPrev.at)})
    </button>
  );
}

// ---------- one platform's version ----------
function PlatformTab({ p, item, client, plats, settings, saveCaption, saveVariant, setMeta, reg, ask, repurposing, toast, dialog, onRemoved }) {
  const P = PLATFORM[p], R = RULES[p];
  const v = variantOf(item, p);
  const [cap, setCap, flushCap] = useDraft(captionOf(item, p), (t) => saveCaption(p, t), `${item.id}:${p}`, reg);
  const [title, setTitle, flushTitle] = useDraft(v.title || '', (t) => saveVariant(p, { title: t }), `${item.id}:${p}:t`, reg);
  // Empty = the post's shared hashtags (the field leaves this platform's version); "None" is its own switch below.
  const [tags, setTags, flushTags] = useDraft(v.hashtags || '', (t) => saveVariant(p, { hashtags: t.trim() ? t : null }), `${item.id}:${p}:h`, reg);
  const [own, setOwn, flushOwn] = useDraft(v.script || '', (t) => saveVariant(p, { script: t }), `${item.id}:${p}:s`, reg);
  const [note, setNote] = useState('');
  const [rules, setRules] = useState(() => localStorage.getItem('hq-sh-rules') !== '0');
  useEffect(() => { try { localStorage.setItem('hq-sh-rules', rules ? '1' : '0'); } catch {} }, [rules]);
  // The checks and the preview see what's typed now, not what the server has yet.
  const noTags = v.hashtags === '';
  const liveV = { ...v, title };
  if (noTags) liveV.hashtags = ''; else if (tags.trim()) liveV.hashtags = tags; else delete liveV.hashtags;
  const live = { ...item, captions: { ...(item.captions || {}), [p]: cap }, meta: { ...item.meta, variants: { ...(item.meta?.variants || {}), [p]: liveV } } };
  const checks = platformChecks(live, p);
  const n = countFor(p, cap);
  const tagList = tagsFor(live, p);
  const shared = String(Array.isArray(item.meta?.hashtags) ? item.meta.hashtags.join(' ') : item.meta?.hashtags || '');
  const tagSets = (settings?.sets || []).filter((s) => s.kind === 'tags' && s.text?.trim());
  const video = isVideo(item);
  const hasOwn = typeof v.script === 'string' && v.script !== '';
  const reason = v.by === 'claude' ? v.why : null;
  const sent = sentWords(item, p); // Cook has these words: they show, and can't change here
  const remove = async () => {
    if (plats.length < 2) { toast('A post needs at least one platform. Add another first.', 'err'); return; }
    if (!(await dialog.confirm({ title: `Stop posting this to ${P.label}?`, body: `${P.label} comes off this post’s platforms. Its caption stays saved if you add it back.`, ok: 'Remove' }))) return;
    await setMeta({ accounts: plats.filter((x) => x !== p) });
    onRemoved();
  };

  return (
    <div className="sh-grid">
      <div className="sh-main">
        {sent && <div className="sh-sent"><Icon name="Lock" size={16} /><span>This went to Cook as it is here. To change it, cancel it in Cook first.</span></div>}
        {!sent && <div className={`sh-rules ${rules ? 'open' : ''}`} style={{ '--c': P.color }}>
          <button className="sh-rules-h" onClick={() => setRules(!rules)} aria-expanded={rules}>
            <Icon name={P.icon} size={15} /><b>What {P.label} wants</b>
            <span className="sh-chips">
              <span>{P.limit.toLocaleString()} max</span><span>{R.fold} before “more”</span>
              <span>{R.tags[0] ? `${R.tags[1]} hashtag${R.tags[1] === 1 ? '' : 's'} (max ${R.tags[0]})` : 'No hashtags'}</span>
            </span>
            <Icon name={rules ? 'ChevronUp' : 'ChevronDown'} size={15} />
          </button>
          {rules && <dl>
            <dt>Hook</dt><dd>{R.hook}</dd>
            <dt>Links</dt><dd>{R.link}</dd>
            <dt>Ask</dt><dd>{R.cta}</dd>
            {video && <><dt>Length</dt><dd>{R.video}</dd></>}
            <dt>Shape</dt><dd>{R.ratio}</dd>
            <dt>Also</dt><dd>{R.notes}</dd>
          </dl>}
        </div>}

        {R.title && <>
          <label className="label" htmlFor={`sh-t-${p}`}>{P.label} title<span className="counters"><span className={[...title].length > R.title ? 'over' : ''}>{[...title].length}/{R.title}</span></span></label>
          <input id={`sh-t-${p}`} className="input" readOnly={sent} value={title} onChange={(e) => setTitle(e.target.value)} onBlur={flushTitle} placeholder={`What they’ll get, search words first (the first ${R.titleFold} characters show)`} />
          {[...title].length > R.titleFold && <div className="sh-fold"><span className="faint">Shows as:</span> {[...title].slice(0, R.titleFold).join('')}…</div>}
        </>}

        <label className="label" htmlFor={`sh-c-${p}`}>{R.title ? 'Description' : 'Caption'}<span className="counters"><span className={n > P.limit ? 'over' : ''}>{n.toLocaleString()}/{P.limit.toLocaleString()}</span></span></label>
        <textarea id={`sh-c-${p}`} className="textarea sh-cap" readOnly={sent} value={cap} onChange={(e) => setCap(e.target.value)} onBlur={flushCap} rows={12}
          placeholder={`${P.label} ${R.title ? 'description' : 'caption'}… or press “Optimize for ${P.label}”`} />
        {p === 'x' && <div className="xbar"><i style={{ width: `${Math.min(100, (n / 280) * 100)}%`, background: n > 280 ? 'var(--bad)' : n > 260 ? 'var(--warn)' : 'var(--accent)' }} /></div>}
        {cap.trim() && R.fold < P.limit && (
          <div className="sh-fold"><span className="faint">Before “more”:</span> {[...cap.replace(/\n+/g, ' ')].slice(0, R.fold).join('')}{[...cap].length > R.fold ? '…' : ''}</div>
        )}

        {R.tags[0] > 0 && <>
          <label className="label" htmlFor={`sh-h-${p}`}>Hashtags for {P.label}
            <span className="counters"><span className={tagList.length > R.tags[0] ? 'over' : ''}>{tagList.length}/{R.tags[0]}</span></span></label>
          {noTags ? <div className="sh-none"><span className="faint">No hashtags on {P.label}.</span>{!sent && <button className="btn sm ghost" onClick={() => saveVariant(p, { hashtags: null })}>Use hashtags</button>}</div> : <div className="sh-tagrow">
            <input id={`sh-h-${p}`} className="input" readOnly={sent} value={tags} onChange={(e) => setTags(e.target.value)} onBlur={flushTags} placeholder={shared ? `Shared: ${shared}` : '#one #two #three'} />
            {tagSets.length > 0 && !sent && <select className="input sh-sets" value="" aria-label="Use a hashtag set" onChange={(e) => { const s = tagSets[+e.target.value]; if (s) { setTags(s.text); saveVariant(p, { hashtags: s.text }); } }}>
              <option value="">Use a set…</option>{tagSets.map((s, k) => <option key={k} value={k}>{s.name || `Set ${k + 1}`}</option>)}</select>}
          </div>}
          {!noTags && !sent && <div className="faint sh-small">{tags.trim() ? `${P.label}’s own hashtags. Clear the box to use the shared ones.` : shared ? 'Empty uses the shared hashtags. Type here to give this platform its own.' : 'No shared hashtags on this post yet.'}
            {' '}<button className="sh-link" onClick={() => { setTags(''); saveVariant(p, { hashtags: '' }); }}>None on {P.label}</button></div>}
        </>}

        {video && !sent && (hasOwn ? <>
          <label className="label" htmlFor={`sh-s-${p}`}>{P.label}’s own script<button className="btn sm ghost" style={{ marginLeft: 'auto' }} onClick={() => { setOwn(''); saveVariant(p, { script: '' }); }}>Use the master script</button></label>
          <textarea id={`sh-s-${p}`} className="textarea sh-script sm" value={own} onChange={(e) => setOwn(e.target.value)} onBlur={flushOwn} rows={8} />
          <div className="faint sh-small">{clock(Math.round(wordsIn(spokenLines(own).join(' ')) / 2.5))} spoken</div>
        </> : (
          <button className="btn sm ghost sh-ownbtn" onClick={() => { const s = item.script?.trim() ? item.script : 'SAY: '; setOwn(s); saveVariant(p, { script: s }); }}><Icon name="GitBranch" size={14} />Give {P.label} its own script</button>
        ))}

        <div className="sh-checks">
          {checks.map((c, k) => <div key={k} className={`sh-check ${c.level}`}><Icon name={c.level === 'ok' ? 'CircleCheck' : c.level === 'error' ? 'CircleX' : 'TriangleAlert'} size={14} />{c.label}</div>)}
        </div>
        {reason && <div className="sh-why"><Icon name="Sparkles" size={13} />{reason}</div>}

        <div className="sh-acts">
          {!sent && <><input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for Claude (optional)" onKeyDown={(e) => e.key === 'Enter' && !repurposing && ask('platforms', { platforms: [p], ask: note || undefined })} />
          <button className="btn primary" disabled={repurposing} onClick={() => ask('platforms', { platforms: [p], ask: note || undefined })}>
            <Icon name={repurposing ? 'Loader' : 'Sparkles'} size={15} className={repurposing ? 'spin' : ''} />{repurposing ? 'Claude is writing…' : `Optimize for ${P.label}`}</button></>}
          <CopyBtn key={p} className="btn" size={15} title="Copy the caption, hashtags included" get={() => fullCaption(live, p, settings || {})} {...why(!cap.trim() && `Write the ${P.label} caption first`)}>Copy</CopyBtn>
          {!sent && item.meta?.variantsPrev?.captions && p in item.meta.variantsPrev.captions && <UndoVersions item={item} toast={toast} wide={false} />}
          {!sent && <button className="btn ghost sh-remove" onClick={remove} aria-label={`Take ${P.label} off this post`} title={`Take ${P.label} off this post`}><Icon name="Trash2" size={15} /></button>}
        </div>
      </div>
      <aside className="sh-side sh-prev">
        <div className="faint sh-small" style={{ marginBottom: 8 }}>Preview</div>
        <Preview platform={p} item={live} client={client} text={cap} />
      </aside>
    </div>
  );
}

// ---------- the teleprompter ----------
// Full screen, the spoken lines big. Space plays and pauses; ↑/↓ change the pace; M mirrors it for a beam-splitter
// glass; +/- change the size; R goes back to the top; Esc closes. The pace starts at the one picked under the script.
function Prompter({ item, onClose }) {
  useBack(true, onClose);
  const lines = spokenLines(item.script);
  const show = lines.length ? lines : String(item.script || '').split('\n').filter((l) => l.trim());
  const [wpm, setWpm] = useState(() => +(localStorage.getItem('hq-wpm') || 150));
  const [play, setPlay] = useState(false);
  const [mirror, setMirror] = useState(false);
  const [size, setSize] = useState(44);
  const [t, setT] = useState(0);
  const box = useRef(null);
  const words = wordsIn(show.join(' '));
  const total = words / (wpm / 60);
  const top = () => { if (box.current) box.current.scrollTop = 0; setT(0); };
  useEffect(() => {
    if (!play) return;
    let raf, prev = performance.now();
    const step = (now) => {
      const el = box.current;
      const dt = (now - prev) / 1000; prev = now;
      if (el) {
        const span = el.scrollHeight - el.clientHeight;
        el.scrollTop += total > 0 ? (span / total) * dt : 0;
        setT((x) => x + dt);
        if (el.scrollTop >= span - 1) { setPlay(false); return; }
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [play, total]);
  useEffect(() => {
    const k = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
      else if (e.key === ' ') { e.preventDefault(); setPlay((x) => !x); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setWpm((w) => Math.min(240, w + 10)); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setWpm((w) => Math.max(80, w - 10)); }
      else if (e.key.toLowerCase() === 'm') setMirror((x) => !x);
      else if (e.key === '=' || e.key === '+') setSize((s) => Math.min(96, s + 4));
      else if (e.key === '-') setSize((s) => Math.max(24, s - 4));
      else if (e.key.toLowerCase() === 'r') top();
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  return (
    <div className="tp" role="dialog" aria-modal="true" aria-label="Teleprompter">
      <div className="tp-bar">
        <b className="ellip">{item.title}</b>
        <span className="grow" />
        <span className="mono">{clock(Math.round(t))} / {clock(Math.round(total))}</span>
        <button className="btn sm" onClick={() => setWpm((w) => Math.max(80, w - 10))} aria-label="Slower"><Icon name="Minus" size={14} /></button>
        <span className="mono">{wpm}/min</span>
        <button className="btn sm" onClick={() => setWpm((w) => Math.min(240, w + 10))} aria-label="Faster"><Icon name="Plus" size={14} /></button>
        <button className={`btn sm ${mirror ? 'primary' : ''}`} onClick={() => setMirror(!mirror)} title="Mirror (M)" aria-label="Mirror"><Icon name="FlipHorizontal2" size={14} /></button>
        <button className="btn sm" onClick={top} title="Back to the top (R)" aria-label="Back to the top"><Icon name="RotateCcw" size={14} /></button>
        <button className="btn sm primary" onClick={() => setPlay(!play)}><Icon name={play ? 'Pause' : 'Play'} size={14} />{play ? 'Pause' : 'Start'}</button>
        <button className="btn sm" onClick={onClose} aria-label="Close teleprompter"><Icon name="X" size={14} /></button>
      </div>
      <div className="tp-b" ref={box} style={{ transform: mirror ? 'scaleX(-1)' : undefined }}>
        <div className="tp-pad" />
        {show.map((l, k) => <p key={k} style={{ fontSize: size }}>{l}</p>)}
        {!show.length && <p style={{ fontSize: 28 }} className="faint">No script yet.</p>}
        <div className="tp-pad" />
      </div>
      <div className="tp-line" aria-hidden="true" />
      <div className="tp-help faint">Space start/pause · ↑↓ pace · +/- size · M mirror · R top · Esc close</div>
    </div>
  );
}
