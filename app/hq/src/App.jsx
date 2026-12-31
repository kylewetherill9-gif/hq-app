import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import UpdatePop from './components/UpdatePop.jsx';
import { SideBar, TopBar, NetNote, TabBar, CommandK, NewItem } from './components/Shell.jsx';
import ItemSheet from './components/ItemSheet.jsx';
import PostViewer from './components/PostViewer.jsx';
import { ToastProvider, Loading, Safe } from './components/ui.jsx';
import DropFiles from './components/DropFiles.jsx';
import { useLive, useMinute, useNarrow, onBench } from './lib/api.js';
import Home from './views/Home.jsx';
import Pipeline from './views/Pipeline.jsx';
import Planner from './views/Planner.jsx';

// Screens a visit may never open come in their own files, so Home is up sooner (most of all on an iPhone over
// cellular). They're fetched in the background right after start, so switching to one doesn't wait.
// After a rebuild an open page may ask for a file that's gone: it reloads once to pick up the new build.
const once = (f) => () => f().catch((e) => {
  let last = 0; try { last = +sessionStorage.getItem('hq-chunk-reload') || 0; } catch {}
  if (Date.now() - last > 30e3) { try { sessionStorage.setItem('hq-chunk-reload', String(Date.now())); } catch {} location.reload(); return new Promise(() => {}); }
  throw e;
});
const screens = {
  inbox: once(() => import('./views/Inbox.jsx')),
  insights: once(() => import('./views/Insights.jsx')),
  settings: once(() => import('./views/Settings.jsx')),
  swipe: once(() => import('./views/Swipe.jsx')),
  scripts: once(() => import('./views/Scripts.jsx')),
  film: once(() => import('./views/Film.jsx')),
  captions: once(() => import('./views/Captions.jsx')),
  clients: once(() => import('./views/Clients.jsx')),
  workspace: once(() => import('./views/Workspace.jsx')),
};
const Inbox = lazy(screens.inbox);
const Insights = lazy(screens.insights);
const Settings = lazy(screens.settings);
const Swipe = lazy(screens.swipe);
const Scripts = lazy(screens.scripts);
const Film = lazy(screens.film);
const Captions = lazy(screens.captions);
const ClientsGrid = lazy(() => screens.clients().then((m) => ({ default: m.ClientsGrid })));
const ClientPage = lazy(() => screens.clients().then((m) => ({ default: m.ClientPage })));
const PresentMode = lazy(() => screens.workspace().then((m) => ({ default: m.PresentMode })));
const ScreenLoading = () => <div className="page"><Loading /></div>;
import { on as featureOn } from './lib/config.js';
import { useBack } from './lib/back.js';
import { resumeClips } from './lib/film.js';

const FEAT_KEYS = { pipeline: 'pipeline', inbox: 'inbox', insights: 'insights', swipe: 'swipe' }; // the planner is always on

function useRoute() {
  const read = () => {
    const [p, q] = (location.hash.replace(/^#\/?/, '') || 'today').split('?');
    const [route, id] = p.split('/');
    return { route, id, query: new URLSearchParams(q || '') };
  };
  const [r, setR] = useState(read);
  useEffect(() => { const f = () => setR(read()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  return r;
}

// "Pick up where you left off": the last posts opened on this Mac.
const remember = (id) => {
  try {
    const list = JSON.parse(localStorage.getItem('hq-recent') || '[]').filter((x) => x !== id);
    localStorage.setItem('hq-recent', JSON.stringify([id, ...list].slice(0, 12)));
  } catch {}
};

export default function App() {
  const { route, id: routeId, query } = useRoute();
  const { data: clients } = useLive('/api/clients');
  const { data: dash, error: dashErr, reload: reloadDash } = useLive('/api/dashboard');
  const { data: items } = useLive('/api/items');
  useMinute(); // redraws "3m ago" and "today" on whichever screen is open
  const [itemId, setItemIdRaw] = useState(null);
  const [viewId, setViewId] = useState(null); // the post open big in the middle
  const [side, setSide] = useState(() => { try { const v = localStorage.getItem('hq-side'); return v ? v === 'open' : window.innerWidth >= 1180; } catch { return true; } });
  const [cmd, setCmd] = useState(false);
  const [newOpen, setNewOpen] = useState(null);
  const [solid, setSolid] = useState(false);
  const main = useRef();
  // Dark, light, or auto (follows this device). theme is what shows, themePick is the choice.
  const [themePick, setTheme] = useState(() => { try { return localStorage.getItem('hq-theme') || 'dark'; } catch { return 'dark'; } });
  const sysDark = useNarrow('(prefers-color-scheme: dark)');
  const shown = (t) => (t === 'auto' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t);
  const theme = themePick === 'auto' ? (sysDark ? 'dark' : 'light') : themePick;
  const setItemId = useCallback((id) => { if (id) remember(id); setItemIdRaw(id); }, []);
  const view = useCallback((id) => { if (id) remember(id); setViewId(id); }, []);
  useEffect(() => { try { localStorage.setItem('hq-side', side ? 'open' : 'rail'); } catch {} }, [side]);
  // Fetch the other screens' files once the first screen is up, so opening one later is instant.
  useEffect(() => { resumeClips(); }, []); // clips a closed app left behind keep sending
  useEffect(() => { const t = setTimeout(() => Object.values(screens).forEach((f) => f().catch(() => {})), 1200); return () => clearTimeout(t); }, []);
  // Back closes an open post; going somewhere else (a link, ⌘K, Claude) closes it too.
  useBack(viewId || itemId, () => { setViewId(null); setItemIdRaw(null); });
  useEffect(() => { setViewId(null); setItemIdRaw(null); }, [route, routeId]);
  useEffect(() => { setCmd(false); }, [route, routeId, itemId]); // ⌘K closes when you go somewhere or open a post
  // A link with ?item=<id> (from inside HQ or `hq open`) opens that post, then leaves the address, so the same link works again.
  const linkItem = query.get('item');
  useEffect(() => {
    if (!linkItem) return;
    if (query.get('view')) view(linkItem); else setItemId(linkItem); // view=1: the big viewer (a phone alert's Time to post)
    const [base, q] = location.hash.split('?');
    const rest = new URLSearchParams(q || '');
    rest.delete('item'); rest.delete('view');
    history.replaceState(null, '', `${location.pathname}${location.search}${base}${rest.toString() ? `?${rest}` : ''}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }, [linkItem]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'light' ? '#fafafa' : '#141415'); // the bar above HQ on a phone
    try { localStorage.setItem('hq-theme', themePick); } catch {}
  }, [theme, themePick]);
  // The new theme opens out from where you clicked. Browsers that can't, and Reduce Motion, just switch.
  const point = useRef([0, 0]);
  useEffect(() => { const f = (e) => { point.current = [e.clientX, e.clientY]; }; window.addEventListener('pointerdown', f, true); return () => window.removeEventListener('pointerdown', f, true); }, []);
  const wipeTheme = useCallback((next) => {
    if (shown(next) === document.documentElement.dataset.theme || !document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setTheme(next); return; }
    const by = document.activeElement?.matches?.(':focus-visible') ? document.activeElement.getBoundingClientRect() : null; // from the keyboard: the button itself
    const [x, y] = by ? [by.left + by.width / 2, by.top + by.height / 2] : point.current;
    const r = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    document.startViewTransition(() => { document.documentElement.dataset.theme = shown(next); flushSync(() => setTheme(next)); }).ready
      .then(() => document.documentElement.animate({ clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] }, { duration: 480, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }))
      .catch(() => {});
  }, []);
  // Back returns to where you were on that screen; a link opens it at the top. Every step in the browser's history gets a
  // name (hqAt; back.js carries it along), and each name remembers how far down it was.
  const spots = useRef(new Map()), spot = useRef(null), coming = useRef(false);
  useLayoutEffect(() => {
    const el = main.current, known = history.state?.hqAt;
    const name = known || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    if (!known) try { history.replaceState({ ...history.state, hqAt: name }, '', location.href); } catch { /* too many in a row: this step opens at the top */ }
    spot.current = name;
    const want = spots.current.get(name) || 0;
    el?.scrollTo(0, 0); setSolid(false);
    if (!el || !want) return undefined;
    // The screen is still loading: hold the place until it's tall enough and has settled, or until you move it yourself.
    let raf = 0, end = performance.now() + 3000, there = false;
    const own = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    const stop = () => { cancelAnimationFrame(raf); coming.current = false; own.forEach((k) => window.removeEventListener(k, stop, true)); };
    const go = () => {
      el.scrollTo(0, want);
      if (!there && Math.abs(el.scrollTop - want) < 2) { there = true; end = Math.min(end, performance.now() + 700); }
      if (performance.now() > end) stop(); else raf = requestAnimationFrame(go);
    };
    coming.current = true;
    own.forEach((k) => window.addEventListener(k, stop, true));
    go();
    return stop;
  }, [route, routeId]);
  // Inside the Mac app: tell the window which top-bar spots are buttons, so every other spot drags the window.
  useEffect(() => {
    const bridge = window.webkit?.messageHandlers?.hqBar;
    if (!bridge) return;
    let raf = 0;
    const report = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const rects = [...document.querySelectorAll('.hqside a, .hqside button, .topbar a, .topbar button, .topbar input, .menu, .pbar a, .pbar button, .pvw-h button')]
          .map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.top < 80)
          .map((r) => [r.left, r.top, r.width, r.height]);
        const enabled = !document.querySelector('body > div .scrim, .sheet, .modal');
        bridge.postMessage({ rects, enabled });
      });
    };
    report();
    const mo = new MutationObserver(report);
    mo.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', report);
    return () => { mo.disconnect(); window.removeEventListener('resize', report); cancelAnimationFrame(raf); };
  }, []);
  useEffect(() => {
    const k = (e) => {
      // ⌘K over the full-screen viewer would open the palette behind it, with its input taking your typing.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!document.querySelector('.pvw')) setCmd((c) => !c); }
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); setSide((v) => !v); }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') { e.preventDefault(); location.hash = '#/settings'; } // like every Mac app, and Claude
      const typing = /input|textarea|select/i.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
      // Behind a dialog, a sheet or the teleprompter the keys are theirs.
      if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && !itemId && !viewId && !cmd && !newOpen && !document.querySelector('[role=dialog], [role=alertdialog], .pvw')) {
        const map = { '1': 'today', '2': 'pipeline', '3': 'planner', '4': 'inbox', '5': 'insights', '6': 'swipe', r: 'review' };
        if (e.key === 'r' && route === 'inbox') return; // writes a reply there
        if (map[e.key] && (!FEAT_KEYS[map[e.key]] || featureOn(FEAT_KEYS[map[e.key]]))) location.hash = `#/${map[e.key]}`;
        if (e.key === 'n') { e.preventDefault(); setNewOpen({}); }
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [itemId, viewId, cmd, newOpen, route]);
  // The Mac app's menus (File → New Post, Go → …) work from anywhere: what's open closes first.
  useEffect(() => {
    const menu = ({ detail: d = {} }) => {
      document.activeElement?.blur();
      setViewId(null); setItemIdRaw(null); setCmd(false);
      if (d.go) { setNewOpen(null); location.hash = `#/${d.go}`; return; }
      if (route === 'review') location.hash = '#/today'; // its full-screen viewer would cover the window
      setNewOpen({});
    };
    window.addEventListener('hq-menu', menu);
    return () => window.removeEventListener('hq-menu', menu);
  }, [route]);

  // Review queue: after approving, the next post that needs you slides in. Posting never happens on its own.
  const reviewQueue = (items || []).filter((i) => i.stage === 'review' && !onBench(i)).map((i) => i.id);
  const onApproved = (id) => {
    const rest = reviewQueue.filter((x) => x !== id);
    if (rest.length) setItemId(rest[0]); else setItemIdRaw(null);
    return rest.length;
  };
  const onViewApproved = (id) => {
    const rest = reviewQueue.filter((x) => x !== id);
    if (rest.length) view(rest[0]); else setViewId(null);
    return rest.length;
  };
  // #/review (opened by `hq review` or the Review button): today's posts that need you, one after another.
  // The list is fixed when review opens, so approving one doesn't reshuffle the rest. ?day=YYYY-MM-DD and ?client=slug narrow it.
  const [rvList, setRvList] = useState(null);
  const [rvId, setRvId] = useState(null);
  const rvKey = route === 'review' ? location.hash : '';
  useEffect(() => { setRvList(null); setRvId(null); }, [rvKey]);
  useEffect(() => {
    if (route !== 'review' || !items || rvList) return;
    const local = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
    const day = query.get('day') || local(new Date());
    const who = query.get('client');
    const open = items.filter((i) => i.stage === 'review' && !onBench(i) && (!who || i.client === who));
    const dayOnes = open.filter((i) => i.scheduled_at && local(i.scheduled_at) === day);
    const list = (dayOnes.length ? dayOnes : open)
      .sort((a, b) => (a.client || '').localeCompare(b.client || '') || Date.parse(a.scheduled_at || 0) - Date.parse(b.scheduled_at || 0))
      .map((i) => i.id);
    setRvList(list); setRvId(list[0] || null);
    if (!list.length) location.hash = '#/today';
  }, [route, items, rvList]);
  const onReviewApproved = (id) => {
    const k = rvList.indexOf(id);
    const next = rvList.slice(k + 1)[0];
    if (next) { setRvId(next); return rvList.length - k - 1; }
    location.hash = '#/today';
    return 0;
  };
  // Left and right in the viewer walk the same client's days, in order.
  const viewing = (items || []).find((i) => i.id === viewId);
  const dayIds = viewing ? (items || []).filter((i) => i.client === viewing.client && (i.scheduled_at || i.published_at)).sort((a, b) => Date.parse(a.scheduled_at || a.published_at) - Date.parse(b.scheduled_at || b.published_at)).map((i) => i.id) : [];

  // more: { day } from an open day. On a space's own page a new post belongs to that space.
  // New on the Scripts page starts at the script.
  const onNew = (kind, stage = route === 'scripts' ? 'script' : undefined, more) => setNewOpen({ kind, stage, client: route === 'client' ? routeId : undefined, ...more });
  const props = { dash, openItem: view, editItem: setItemId, onNew, query, clients, routeId };
  const isHome = route === 'today' || !['pipeline', 'planner', 'library', 'scripts', 'captions', 'film', 'inbox', 'insights', 'swipe', 'connect', 'settings', 'clients', 'client', 'present'].includes(route);
  if (route === 'present') return <ToastProvider><div className="app"><main className="main" ref={main}><Safe at={routeId}><Suspense fallback={<ScreenLoading />}><PresentMode slug={routeId} /></Suspense></Safe></main></div></ToastProvider>;
  // A screen that's switched off in hq.config.json opens Home instead.
  const FEAT = { pipeline: 'pipeline', scripts: 'scripts', inbox: 'inbox', insights: 'insights', swipe: 'swipe' };
  const View = FEAT[route] && !featureOn(FEAT[route]) ? Home
    : { pipeline: Pipeline, planner: Planner, scripts: Scripts, captions: Captions, film: Film, inbox: Inbox, insights: Insights, swipe: Swipe, clients: ClientsGrid }[route];
  // Settings took over the Library tab and the Connect screen: their old links open the matching section.
  const setSection = route === 'library' ? 'planner' : route === 'connect' ? 'accounts' : routeId;
  const onSettings = route === 'settings' || route === 'library' || route === 'connect';
  const navRoute = isHome ? 'today' : route === 'film' ? 'planner' : route === 'captions' ? 'scripts' : route; // Film mode belongs to the Planner in the menus

  return (
    <ToastProvider>
      <div className={`app ${side ? '' : 'rail'}`}>
        <SideBar route={navRoute} routeId={routeId} dash={dash} clients={clients} open={side} setOpen={setSide} theme={theme} setTheme={wipeTheme} onSearch={() => setCmd(true)} onNew={onNew} />
        <main className="main" ref={main} onScroll={(e) => { const y = e.currentTarget.scrollTop; setSolid(y > 24); if (!coming.current) spots.current.set(spot.current, y); }}>
          <TopBar route={navRoute} routeId={routeId} dash={dash} clients={clients} solid={solid || !isHome}
            onSearch={() => setCmd(true)} onNew={onNew} onOpenItem={setItemId} theme={theme} setTheme={wipeTheme} />
          <NetNote />
          <Safe at={`${route}/${routeId || ''}`}><Suspense fallback={<ScreenLoading />}>
          {isHome ? <Home {...props} dashErr={dashErr} reloadDash={reloadDash} />
            : route === 'client' ? <div className="enter" key={routeId}><ClientPage slug={routeId} {...props} /></div>
            : onSettings ? <div className="enter" key="settings"><Settings {...props} section={setSection} theme={themePick} setTheme={wipeTheme} /></div>
            : <div className="enter" key={route}><View {...props} /></div>}
          </Suspense></Safe>
        </main>
        <UpdatePop here={onSettings && routeId === 'update'} />
        <TabBar route={navRoute} routeId={routeId} dash={dash} clients={clients} onNew={onNew} />
      </div>
      {route === 'review' && rvId && !viewId && !itemId && <Safe over at={rvId} onClose={() => { location.hash = '#/today'; }}><PostViewer id={rvId} ids={rvList || []} review onGo={setRvId} onClose={() => { location.hash = '#/today'; }} onEdit={(id) => setItemId(id)} onApproved={onReviewApproved} /></Safe>}
      {viewId && <Safe over at={viewId} onClose={() => setViewId(null)}><PostViewer id={viewId} ids={dayIds} onGo={view} onClose={() => setViewId(null)} onEdit={(id) => { setViewId(null); setItemId(id); }} onApproved={onViewApproved} /></Safe>}
      {itemId && <Safe over at={itemId} onClose={() => setItemIdRaw(null)}><ItemSheet id={itemId} onClose={() => setItemIdRaw(null)} onView={(id) => { setItemIdRaw(null); view(id); }} settings={dash?.settings} connected={dash?.connected} onApproved={onApproved} queueLeft={reviewQueue.length} /></Safe>}
      <CommandK open={cmd} onClose={() => setCmd(false)} items={items || []} clients={clients || []} onOpenItem={view} onNew={onNew} />
      <DropFiles adding={!!newOpen} onFiles={(files, day) => setNewOpen((v) => (v ? { ...v, files } : { files, day, client: route === 'client' ? routeId : undefined }))} />
      <NewItem open={!!newOpen} init={newOpen} clients={clients} onClose={() => setNewOpen(null)} onCreated={setItemId} />
    </ToastProvider>
  );
}
