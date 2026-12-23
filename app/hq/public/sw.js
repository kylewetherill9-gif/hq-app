// Phone alerts (server/push.js), and opening HQ when the Mac can't be reached. HQ's page always comes from the Mac when
// it answers; the copy kept on this phone (src/lib/net.js keepShell) is only for when it doesn't.
const SHELL = 'hq-shell', FONTS = 'hq-fonts';
const FONT_HOSTS = ['api.fontshare.com', 'cdn.fontshare.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

const page = async (req) => {
  const kept = await (await caches.open(SHELL)).match('/');
  if (!kept) return fetch(req);
  try {
    const r = await Promise.race([fetch(req), new Promise((_, no) => { setTimeout(() => no(new Error('slow')), 3000); })]);
    return r.status >= 502 && r.status <= 504 ? kept : r; // the tailnet answering for an HQ that's down
  } catch { return kept; }
};
// Files whose name changes with their content, and fonts: the kept copy is always right.
const keptFirst = async (req, name, keep) => {
  const c = await caches.open(name), hit = await c.match(req, { ignoreVary: true });
  if (hit) return hit;
  const r = await fetch(req);
  if (keep && (r.ok || r.type === 'opaque')) c.put(req, r.clone()).catch(() => {});
  return r;
};
self.addEventListener('fetch', (e) => {
  const { request: req } = e, url = new URL(req.url);
  if (req.method !== 'GET') return;
  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate' && url.pathname === '/') e.respondWith(page(req));
    else if (url.pathname.startsWith('/assets/')) e.respondWith(keptFirst(req, SHELL, false));
  } else if (FONT_HOSTS.includes(url.hostname)) e.respondWith(keptFirst(req, FONTS, true));
});

self.addEventListener('push', (e) => {
  let n = {};
  try { n = e.data.json(); } catch { /* an alert must always show something */ }
  e.waitUntil(self.registration.showNotification(n.title || 'HQ', { body: n.body || '', tag: n.tag, icon: '/icon-256.png', data: { url: n.url || '/#/today' } }));
});

// A tap opens the post in HQ: in the window that's already open, else a new one.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/#/today', self.location.origin);
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))[0];
    if (!open) return self.clients.openWindow(url.href);
    open.postMessage({ hqOpen: url.hash });
    return open.focus();
  })());
});
