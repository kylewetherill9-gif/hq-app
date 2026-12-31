// Phone alerts (Web Push) to the owner's own devices, and nobody else: a post went live or didn't go out, and a short plan
// each morning. Off until a device turns them on (Settings → General → Phone alerts).
// The words are encrypted here for that one device (RFC 8291), so the phone maker's push service that carries an alert
// can't read it. Keys and devices live in data/push.json on this Mac; the private key never leaves it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from './platform.js';
import { DATA_DIR } from './env.js';
import { bus, db, getItem, listItems } from './db.js';
import { onBench } from './bench.js';
import { postsHere } from './shared.js';
import { needsFilming } from '../src/lib/cut.js';

const FILE = path.join(DATA_DIR, 'push.json');
const PREFS = { posts: true, morning: true, at: '08:00' };
// Only the browser makers' own push services: a device's address comes from the page, so it is checked, not trusted.
const HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const b64 = (b) => Buffer.from(b).toString('base64url');
const raw = (s) => Buffer.from(String(s || ''), 'base64url');

let state = null;
function load() {
  if (state) return state;
  try { state = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { state = {}; }
  state.devices ||= []; state.prefs = { ...PREFS, ...state.prefs };
  return state;
}
function save() {
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}
function keys() {
  const s = load();
  if (!s.keys) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const j = publicKey.export({ format: 'jwk' });
    s.keys = { jwk: privateKey.export({ format: 'jwk' }), pub: b64(Buffer.concat([Buffer.from([4]), raw(j.x), raw(j.y)])) };
    save();
  }
  return s.keys;
}

// ---------- one alert, encrypted for one device ----------
// `fixed` (a set salt and sending key) is only for checking this against the standard's worked example.
export function encrypt(sub, text, fixed = {}) {
  const theirs = raw(sub.keys.p256dh), auth = raw(sub.keys.auth);
  const mine = crypto.createECDH('prime256v1');
  if (fixed.key) mine.setPrivateKey(fixed.key); else mine.generateKeys();
  const pub = mine.getPublicKey(), salt = fixed.salt || crypto.randomBytes(16);
  const h = (ikm, s, info, n) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, n));
  const ikm = h(mine.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), theirs, pub]), 32);
  const c = crypto.createCipheriv('aes-128-gcm', h(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16), h(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([pub.length]), pub, c.update(Buffer.from(text)), c.update(Buffer.from([2])), c.final(), c.getAuthTag()]);
}
// The note that says who is sending. Its contact is a stand-in: the push services want one, and yours stays private.
function pass(origin) {
  const k = keys();
  const body = [{ typ: 'JWT', alg: 'ES256' }, { aud: origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:hq@example.com' }].map((x) => b64(JSON.stringify(x))).join('.');
  const sig = crypto.sign('sha256', Buffer.from(body), { key: crypto.createPrivateKey({ key: k.jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${body}.${b64(sig)}, k=${k.pub}`;
}

async function sendOne(d, note, ttl) {
  let error = null, gone = false;
  try {
    const r = await fetch(d.sub.endpoint, {
      method: 'POST', body: encrypt(d.sub, JSON.stringify(note)), signal: AbortSignal.timeout(15e3), redirect: 'error',
      headers: { Authorization: pass(new URL(d.sub.endpoint).origin), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(ttl), Urgency: 'high' },
    });
    gone = r.status === 404 || r.status === 410; // turned off on the phone, or HQ was taken off it
    if (!r.ok) error = `${r.status} ${(await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120)}`.trim();
  } catch (e) { error = e.name === 'TimeoutError' ? 'The push service didn’t answer' : e.cause?.code || e.message; }
  const s = load();
  if (gone) s.devices = s.devices.filter((x) => x.id !== d.id);
  else Object.assign(s.devices.find((x) => x.id === d.id) || {}, error ? { error, errorAt: new Date().toISOString() } : { ok: new Date().toISOString(), error: null });
  save();
  return { ok: !error, error, gone };
}
// note: { title, body, url }. ttl: how long the push service keeps trying a phone that's off, in seconds.
export async function alertAll(note, ttl = 12 * 3600) {
  const out = await Promise.all(load().devices.map((d) => sendOne(d, note, ttl)));
  const bad = out.filter((x) => x.error && !x.gone);
  if (bad.length) console.error('phone alert', bad[0].error);
  return out;
}

// ---------- devices and choices ----------
const idOf = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 12);
export const pushState = () => { const s = load(); return { key: keys().pub, prefs: s.prefs, devices: s.devices.map(({ sub, ...d }) => d) }; };
export function addDevice({ sub, name } = {}) {
  let host = '';
  try { const u = new URL(sub.endpoint); if (u.protocol === 'https:') host = u.hostname; } catch { /* checked below */ }
  if (!HOSTS.some((h) => h.test(host)) || raw(sub?.keys?.p256dh).length !== 65 || raw(sub?.keys?.auth).length !== 16) return { error: 'This device didn’t give HQ a way to reach it. Turn alerts on again.' };
  const s = load(), id = idOf(sub.endpoint), had = s.devices.find((d) => d.id === id);
  const d = { ...(had || { at: new Date().toISOString() }), id, name: String(name || had?.name || 'This device').slice(0, 40), sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } } };
  s.devices = [...s.devices.filter((x) => x.id !== id), d].slice(-8);
  save();
  return { ...pushState(), id };
}
export function dropDevice(id) { const s = load(); s.devices = s.devices.filter((d) => d.id !== id); save(); return pushState(); }
export function setPrefs(b = {}) {
  const s = load();
  for (const k of ['posts', 'morning']) if (typeof b[k] === 'boolean') s.prefs[k] = b[k];
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(b.at || '')) s.prefs.at = b.at;
  save();
  return pushState();
}
export async function testDevice(id) {
  const d = load().devices.find((x) => x.id === id);
  if (!d) return { error: 'Alerts are off on this device' };
  const r = await sendOne(d, { title: 'Alerts work', body: 'HQ will tell you here when a post goes live or needs you.', url: '/#/today' }, 600);
  if (r.gone) return { error: 'This device stopped taking alerts. Turn them on again.' };
  return r.ok ? pushState() : { error: `The alert didn’t go out: ${r.error}` };
}

// ---------- what gets said ----------
const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const n = (c, one, many = `${one}s`) => `${c} ${c === 1 ? one : many}`;
const short = (t) => (t.length > 60 ? `${t.slice(0, 57).trimEnd()}…` : t);

// The morning plan: filming, what goes out, what still isn't ready for today, what waits for an OK. Nothing to say → null.
export function morningNote(at = new Date()) {
  const today = ymd(at), all = listItems();
  const mine = (i) => i.scheduled_at && ymd(new Date(i.scheduled_at)) === today && Date.parse(i.scheduled_at) > at.getTime();
  const out = all.filter((i) => i.stage === 'scheduled' && mine(i)).sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
  const hand = all.filter((i) => i.stage === 'approved' && mine(i));
  const open = all.filter((i) => ['idea', 'script', 'produce'].includes(i.stage) && mine(i));
  const review = all.filter((i) => i.stage === 'review' && !onBench(i)); // the number on HQ's Review button
  const filmDay = db.prepare("SELECT 1 FROM plan_days WHERE kind = 'film' AND day = ?").get(today);
  const film = filmDay ? all.filter((i) => needsFilming(i) && i.scheduled_at && Date.parse(i.scheduled_at) > at.getTime()).length : 0;
  const lines = [
    film && `Film day: ${n(film, 'reel')} to film`,
    out.length && (out.length === 1 ? `Goes out at ${time(out[0].scheduled_at)}: ${short(out[0].title)}` : `${out.length} posts go out, first at ${time(out[0].scheduled_at)}`),
    hand.length && `${n(hand.length, 'post')} to post yourself`,
    open.length && `${n(open.length, 'post')} planned for today ${open.length === 1 ? 'isn’t' : 'aren’t'} ready`,
    review.length && `${review.length} to review`,
  ].filter(Boolean);
  if (!lines.length) return null;
  return { title: 'Today', body: lines.slice(0, 4).join('\n'), url: film ? '/#/planner?view=film' : '/#/today', tag: `morning-${today}` };
}
// A space that isn't in Cook posts by hand: at its time, the phone says so and opens the post with its files and captions.
// In a shared space only the computer that posts for it does, so two people don't both post it.
export function handDue(byHand, at = new Date()) {
  const told = load().told || {}, t = at.getTime();
  return listItems().filter((i) => i.stage === 'approved' && i.scheduled_at && !/^ZZ /.test(i.title) && t >= Date.parse(i.scheduled_at) && t - Date.parse(i.scheduled_at) < 45 * 60e3
    && told[i.id] !== i.scheduled_at && !Object.keys(i.meta?.handPosts || {}).length && byHand(i.client) && postsHere(i.client));
}
async function yours(byHand) {
  const s = load();
  if (!s.devices.length || !s.prefs.posts) return;
  for (const i of handDue(byHand)) {
    s.told = Object.fromEntries([...Object.entries(s.told || {}).filter(([k]) => k !== i.id).slice(-60), [i.id, i.scheduled_at]]); save(); // before sending: never twice
    await alertAll({ title: 'Time to post', body: i.title, url: `/#/plan?item=${i.id}&view=1`, tag: `post-${i.id}` }, 6 * 3600);
  }
}
async function morning() {
  const s = load();
  if (!s.devices.length || !s.prefs.morning) return;
  const at = new Date(), today = ymd(at), [h, m] = s.prefs.at.split(':').map(Number);
  const late = at.getHours() * 60 + at.getMinutes() - (h * 60 + m);
  if (s.lastMorning === today || late < 0 || late > 180) return; // asleep past it by 3 hours: tomorrow, not at night
  s.lastMorning = today; save(); // before sending: never twice
  const note = morningNote(at);
  if (note) await alertAll(note, 3 * 3600);
}

// A post went live, or one that was due didn't go out. Every other failure (a caption, a video edit) can wait for Home.
export function postNote(a) {
  const item = a.item_id && getItem(a.item_id);
  if (!item || /^ZZ /.test(item.title)) return null;
  const url = `/#/plan?item=${item.id}`, tag = `post-${item.id}`;
  if (a.verb === 'assist' && /^Made the first cut/.test(a.text)) return { title: 'Your first cut is ready', body: item.title, url: `${url}&view=1`, tag: `cut-${item.id}` };
  if (a.verb === 'published' && a.actor !== 'owner') return { title: 'It’s live', body: a.text, url, tag };
  if (a.verb === 'failed' && (item.stage === 'failed' || /didn’t post on/.test(a.text))) return { title: 'A post didn’t go out', body: a.text, url, tag };
  return null;
}

export function start({ byHand = () => false } = {}) {
  bus.on('log', (a) => {
    try {
      const s = load();
      if (!s.devices.length || !s.prefs.posts || !['published', 'failed', 'assist'].includes(a.verb)) return;
      const note = postNote(a);
      if (note) alertAll(note).catch((e) => console.error('phone alert', e.message));
    } catch (e) { console.error('phone alert', e.message); } // an alert never gets in the way of the post itself
  });
  setInterval(() => {
    morning().catch((e) => console.error('morning alert', e.message));
    yours(byHand).catch((e) => console.error('phone alert', e.message));
  }, 60e3);
}
