// The settings that make this HQ yours: its name, port, your own account, your content folder and which screens
// are switched on. They live in hq.config.json at the top of the HQ folder (written by the setup, never committed).
// hq.config.example.json shows every field. Change a value, then run `hq restart`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname);
export const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
export const CONFIG_FILE = path.join(REPO_ROOT, 'hq.config.json');

const DEFAULTS = {
  appName: 'My HQ',
  appId: 'myhq',
  port: 4848,
  owner: { name: '', email: '', phone: '' },
  house: { slug: 'my-brand', name: 'My Brand', handle: '' },
  niche: '',
  clientsLabel: 'Clients',
  contentRoot: '~/HQ Content',
  ownPostsFolder: 'My Posts',
  clientsFolder: 'Clients',
  internalFolder: 'Internal (not shared)',
  musicFolder: '',
  reelWork: '', // the folder with each reel's <name>.sh + <name>.ass, so Edit with Claude can rebuild it (server/reelrecipe.js)
  // Kept simple on purpose: Home, Scripts, Inbox and the Swipe file. Switch any other screen on with true.
  features: {
    swipe: true, scripts: true, inbox: true,
    pipeline: false, planner: false, insights: false,
    edits: false, reelMaker: false, videoLab: false, stylePicks: false, photos: false, bench: false, remix: false,
  },
};

const tilde = (p) => (p && p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);

function read() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch {}
  return {
    ...DEFAULTS, ...c,
    owner: { ...DEFAULTS.owner, ...(c.owner || {}) },
    house: { ...DEFAULTS.house, ...(c.house || {}) },
    features: { ...DEFAULTS.features, ...(c.features || {}) },
  };
}

export const CONFIG = read();
export const HOUSE = CONFIG.house.slug;
export const PORT = +(process.env.HQ_PORT || CONFIG.port);
export const feature = (name) => !!CONFIG.features[name];

// Is this request addressed to this Mac? The Host must be this Mac (localhost, its .local or Tailscale name, a
// tailnet/LAN IP), never another site's domain: that blocks DNS rebinding, where a web page's domain is pointed at
// 127.0.0.1 so the page can read HQ as if it were its own site. The server checks this on every path.
export function hostIsThisMac(req) {
  const name = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return ['localhost', '127.0.0.1', '::1'].includes(name) || name.endsWith('.ts.net') || name.endsWith('.local')
    || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(name) || /^(10|192\.168)\./.test(name) || name === os.hostname().toLowerCase();
}
// …and sent by HQ's own pages: if the browser sent an Origin, it must be that same host, so other sites can't call
// the API. The server checks this on every /api path.
export function sameApp(req) {
  if (!hostIsThisMac(req)) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host.toLowerCase() === String(req.headers.host).toLowerCase(); } catch { return false; }
}

// Folders. Your content folder holds one folder per client (<Clients>/<Client name>/01 Weekly/…), your own posts
// (<My Posts>/<one folder per post>/) and drafts that clients shouldn't see (<Internal>/<Clients>/<Client name>/…).
export const contentRoot = () => path.resolve(tilde(CONFIG.contentRoot));
export const clientsRoot = () => path.join(contentRoot(), CONFIG.clientsFolder);
export const ownPostsDir = () => path.join(contentRoot(), CONFIG.ownPostsFolder);
export const internalClientsRoot = () => path.join(contentRoot(), CONFIG.internalFolder, CONFIG.clientsFolder);
export const musicDir = () => (CONFIG.musicFolder ? path.resolve(contentRoot(), tilde(CONFIG.musicFolder)) : null);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A path inside a client's shared folder → { root: contentRoot, rest: "<Client name>/…" }, else null.
export function splitClientPath(p) {
  const m = String(p || '').match(new RegExp(`^(.*)/${esc(CONFIG.clientsFolder)}/(.+)$`));
  if (!m || !path.resolve(m[1]).startsWith(contentRoot())) return null;
  return { root: m[1], rest: m[2] };
}
// The same place in the not-shared folder.
export const internalOf = (p) => { const s = splitClientPath(p); return s ? path.join(s.root, CONFIG.internalFolder, CONFIG.clientsFolder, s.rest) : null; };
// What the screens may know (no secrets here: those live in app/hq/.env).
export const publicConfig = () => ({
  appName: CONFIG.appName, owner: CONFIG.owner, house: CONFIG.house, niche: CONFIG.niche,
  clientsLabel: CONFIG.clientsLabel, features: CONFIG.features, contentRoot: contentRoot(),
});
