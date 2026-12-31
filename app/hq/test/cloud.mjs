// Logins and shared spaces, for real: four copies of HQ, each with its own login, against a Supabase running on this
// computer. Not part of `npm test` (it needs Docker). First: supabase start, cloud/schema.sql into it, cloud/account as
// an edge function with verify_jwt off. Then:
//   HQ_CLOUD_URL=http://127.0.0.1:54321 HQ_CLOUD_KEY=… HQ_DB="docker exec -i supabase_db_sb psql -U postgres -At" node test/cloud.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';

const HERE = path.resolve(import.meta.dirname, '../../..'), TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-cloud-'));
const { HQ_CLOUD_URL: CLOUD, HQ_CLOUD_KEY: KEY } = process.env, wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = (q) => cp.execSync(process.env.HQ_DB, { input: q, encoding: 'utf8' }).trim();
const run = Date.now().toString(36);
let passed = 0, failed = 0;
const ok = (name, yes, more = '') => { yes ? passed++ : failed++; console.log(`${yes ? 'PASS' : 'FAIL'}  ${name}${yes ? '' : `   ${typeof more === 'string' ? more : JSON.stringify(more)}`}`); };
const soon = async (name, look, seconds = 25) => { let v; for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(300)) { try { v = await look(); if (v) { ok(name, true); return v; } } catch (e) { v = e.message; } } ok(name, false, v ?? 'nothing'); return null; };

// A stand-in for Cook that counts what it's sent.
const cooked = [];
const cook = http.createServer((q, s) => { let b = ''; q.on('data', (d) => { b += d; }).on('end', () => { cooked.push({ url: q.url, body: b.slice(0, 4000) }); s.setHeader('content-type', 'application/json'); s.end('{}'); }); });
await new Promise((r) => cook.listen(0, '127.0.0.1', r));

// The Mac's own picture tool, which HQ uses there, for a computer that hasn't got it.
const BIN = path.join(TMP, 'bin');
fs.mkdirSync(BIN);
if (process.platform === 'linux') fs.writeFileSync(path.join(BIN, 'sips'), `#!/bin/bash
if [ "$1" = -g ]; then f="\${@: -1}"; ffprobe -v error -show_entries stream=width,height -of csv=p=0 "$f" | awk -F, '{print "pixelWidth: "$1"\\npixelHeight: "$2}'; exit; fi
while [ $# -gt 0 ]; do case "$1" in -s) shift 3;; -Z) shift 2;; --out) out="$2"; shift 2;; *) in="$1"; shift;; esac; done
ffmpeg -y -v error -i "$in" -vf scale=360:-2 -frames:v 1 -f mjpeg "$out"
`, { mode: 0o755 });

let direct_bad = async () => {};
const all = [];
async function hq(name, { env = {} } = {}) {
  const dir = path.join(TMP, name), app = path.join(dir, 'app/hq'), port = 20000 + Math.floor(Math.random() * 20000);
  fs.mkdirSync(dir);
  for (const f of ['app/hq/server', 'app/hq/src', 'app/hq/package.json', 'app/hq/releases.json', 'app/hq/cloud.json', 'app/hq/bin', 'app/hq/scripts', 'clients', 'swipe']) fs.cpSync(path.join(HERE, f), path.join(dir, f), { recursive: true });
  fs.mkdirSync(path.join(dir, 'clients/biz')); fs.writeFileSync(path.join(dir, 'clients/biz/profile.md'), `# ${name} Co: profile\n\n## Basics\n- **Platforms in package:** Instagram, TikTok\n- **Status:** active\n`);
  fs.writeFileSync(path.join(dir, 'hq.config.json'), JSON.stringify({ port, house: { slug: 'biz', name: `${name} Co` }, contentRoot: path.join(dir, 'content') }));
  if (env.COOK_API_KEY) fs.writeFileSync(path.join(app, '.env'), `COOK_API_KEY=${env.COOK_API_KEY}\n`);
  const me = { name, dir, app, port, email: `${name.toLowerCase()}-${run}@example.com`, pass: `password-${name}-1`, on: null };
  me.start = async () => {
    const log = fs.openSync(path.join(dir, 'log'), 'a');
    me.on = cp.spawn(process.execPath, ['server/index.js'], { cwd: app, stdio: ['ignore', log, log], env: { ...process.env, PATH: `${BIN}:${process.env.PATH}`, HOME: dir, HQ_CLOUD_URL: CLOUD, HQ_CLOUD_KEY: KEY, ...env } });
    for (let n = 0; n < 100; n++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/config`)).ok) return; } catch {} await wait(100); }
    throw new Error(`${name} didn't start: ${fs.readFileSync(path.join(dir, 'log'), 'utf8').slice(-800)}`);
  };
  me.stop = () => new Promise((r) => { if (!me.on) return r(); me.on.once('close', r); me.on.kill(); me.on = null; });
  me.api = async (p, method = 'GET', body, headers = {}) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'x-hq-ui': 'owner', ...headers }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) }); return r.json(); };
  me.post = (id) => me.api(`/api/items/${id}`);
  me.find = async (title) => (await me.api('/api/items')).find((i) => i.title === title);
  me.sync = () => me.api('/api/cloud/sync', 'POST', {});
  await me.start(); all.push(me);
  return me;
}
const png = (n) => { const f = path.join(TMP, `${n}.png`); cp.execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${crypto.createHash('md5').update(String(n)).digest('hex').slice(0, 6)}:s=1080x1350`, '-frames:v', '1', f]); return fs.readFileSync(f); };

try {
  const [ann, bo, cy, dee] = await Promise.all([hq('Ann', { env: { COOK_API_KEY: 'test', COOK_API_URL: `http://127.0.0.1:${cook.address().port}` } }), hq('Bo', { env: { HQ_CLOUD_MAX: '1000000' } }), hq('Cy'), hq('Dee')]);

  console.log('\nLogins');
  const first = 'TEST-' + crypto.randomBytes(6).toString('hex').toUpperCase();
  sql(`insert into hq.codes (hash, kind, makes_admin, expires_at) values (hq.fingerprint('${first}'), 'account', true, now() + interval '1 hour')`);
  ok('a made-up code is refused', /doesn’t work/.test((await ann.api('/api/cloud/signup', 'POST', { code: 'NOPE', email: ann.email, name: 'Ann', password: ann.pass })).error));
  ok('a short password is refused, and the code still works', /10 characters/.test((await ann.api('/api/cloud/signup', 'POST', { code: first, email: ann.email, name: 'Ann', password: 'short' })).error));
  let r = await ann.api('/api/cloud/signup', 'POST', { code: first, email: ann.email, name: 'Ann', password: ann.pass });
  ok('the first account is made with its code and signed in, as admin', r.me?.name === 'Ann' && r.me.admin, r);
  ok('a used code is refused', /doesn’t work/.test((await dee.api('/api/cloud/signup', 'POST', { code: first, email: dee.email, name: 'Dee', password: dee.pass })).error));
  const codeDee = (await ann.api('/api/cloud/admin/code', 'POST', { note: 'Dee' })).code;
  r = await dee.api('/api/cloud/signup', 'POST', { code: codeDee, email: dee.email, name: 'Dee', password: dee.pass });
  ok('a second person makes an account with the admin’s code and isn’t admin', r.me?.name === 'Dee' && !r.me.admin, r);
  ok('someone who isn’t admin can’t make account codes', /admin/.test((await dee.api('/api/cloud/admin/code', 'POST', {})).error));
  ok('a wrong password is refused', /don’t go together/.test((await cy.api('/api/cloud/signin', 'POST', { email: dee.email, password: 'wrong-password' })).error));
  ok('the login key is in .env and nowhere in the database or the answers', /HQ_CLOUD_REFRESH=/.test(fs.readFileSync(path.join(ann.app, '.env'), 'utf8')) && !JSON.stringify(await ann.api('/api/cloud')).includes(fs.readFileSync(path.join(ann.app, '.env'), 'utf8').match(/REFRESH=(.*)/)[1]));
  ok('the password is in no file of HQ', cp.spawnSync('grep', ['-rl', ann.pass, ann.dir]).stdout.toString() === '');

  // Someone who writes to the cloud around HQ can't reach outside their space on other people's computers.
  direct_bad = async () => {
    const id = sql(`select id from hq.spaces order by created_at desc limit 1`), evil = `evil${run}`;
    const tok = (await (await fetch(`${CLOUD}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: KEY }, body: JSON.stringify({ email: bo.email, password: bo.pass }) })).json()).access_token;
    await fetch(`${CLOUD}/rest/v1/rpc/hq_save`, { method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_space: id, p_id: evil, p_base: 0, p_deleted: false, p_device: 'x', p_data: { title: { a: 1 }, stage: 'nonsense', permalink: 'javascript:alert(1)', 'cap:x': 5, 'meta:url': 'javascript:1', 'meta:videoEdit': { out: '/etc/passwd' }, media: [{ file: '../../../../../../etc/passwd', name: 'x.png', type: 'image' }] } }) });
    await ann.sync();
    const i = await ann.post(evil);
    ok('a post made to do harm arrives harmless', i.title === 'Untitled' && i.stage === 'idea' && !i.permalink && !i.media.length && !i.meta.url && !i.meta.videoEdit, i);
    await ann.api(`/api/items/${evil}`, 'DELETE'); await ann.sync(); await bo.sync();
  };

  console.log('\nSharing');
  const p1 = await ann.api('/api/items', 'POST', { title: 'Spring sale', kind: 'carousel', stage: 'review', client: 'biz', caption: 'First words' });
  await ann.api(`/api/items/${p1.id}`, 'PATCH', { captions: { instagram: 'IG words', tiktok: 'TT words' } });
  const picture = png('one');
  await ann.api(`/api/items/${p1.id}/media`, 'POST', picture, { 'x-filename': 'one.png' });
  await ann.api(`/api/items/${p1.id}/media`, 'POST', png('two'), { 'x-filename': 'two.png' });
  const mineOnlyDee = await dee.api('/api/items', 'POST', { title: 'Dee private', client: 'biz' });
  r = await ann.api('/api/cloud/spaces/biz/share', 'POST', {});
  ok('Ann shares her business', r.spaces?.[0]?.role === 'owner' && r.spaces[0].postsHere, r);
  const invite = async (role) => (await ann.api('/api/cloud/spaces/biz/invite', 'POST', { role, note: role })).code;
  r = await bo.api('/api/cloud/signup', 'POST', { code: await invite('editor'), email: bo.email, name: 'Bo', password: bo.pass });
  ok('Bo joins with one code that also makes his account', r.spaces?.[0]?.role === 'editor' && !r.note, r);
  r = await cy.api('/api/cloud/signup', 'POST', { code: await invite('viewer'), email: cy.email, name: 'Cy', password: cy.pass });
  ok('Cy joins as a viewer', r.spaces?.[0]?.role === 'viewer', r);
  const slug = (await bo.api('/api/cloud')).spaces[0].slug;
  ok('it’s a space of its own on Bo’s computer, beside his own business', slug === 'ann-co', slug);
  await soon('Bo gets the post with every caption', async () => { const i = await bo.post(p1.id); return i.title === 'Spring sale' && i.captions.instagram === 'IG words' && i.captions.tiktok === 'TT words' && i.client === slug; });
  await soon('and both pictures, byte for byte, in order', async () => { const i = await bo.post(p1.id); return i.media.length === 2 && i.media.map((m) => m.name).join() === (await ann.post(p1.id)).media.map((m) => m.name).join() && i.media.every((m) => !m.coming && fs.existsSync(m.path)) && fs.readFileSync(i.media[0].path).equals(picture); });
  ok('Bo’s copy opens through HQ', (await fetch(`http://127.0.0.1:${bo.port}/media/${p1.id}/0`)).status === 200);
  ok('Bo has Ann’s platforms and profile', /Instagram, TikTok/.test(fs.readFileSync(path.join(bo.dir, 'clients', slug, 'profile.md'), 'utf8')));
  ok('Dee, who isn’t in it, has only her own posts', (await dee.sync()).spaces.length === 0 && (await dee.api('/api/items')).map((i) => i.id).join() === mineOnlyDee.id);

  console.log('\nWorking together');
  await bo.api(`/api/items/${p1.id}`, 'PATCH', { captions: { instagram: 'IG words by Bo', tiktok: 'TT words' } });
  await soon('Ann sees Bo’s caption', async () => { await ann.sync(); return (await ann.post(p1.id)).captions.instagram === 'IG words by Bo'; });
  const p2 = await bo.api('/api/items', 'POST', { title: 'Bo idea', client: slug });
  await bo.api(`/api/items/${p2.id}/media`, 'POST', png('three'), { 'x-filename': 'three.png' });
  await soon('Ann gets Bo’s new post with its picture, in her own business', async () => { await ann.sync(); const i = await ann.post(p2.id); return i.client === 'biz' && i.media.length === 1 && fs.existsSync(i.media[0].path); });
  const film = path.join(TMP, 'big.mp4');
  cp.execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1080x1920:r=30:d=3,noise=alls=40:allf=t', '-f', 'lavfi', '-i', 'sine=d=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '12M', '-pix_fmt', 'yuv420p', '-shortest', film]);
  const p3 = await bo.api('/api/items', 'POST', { title: 'Big film', kind: 'reel', client: slug });
  await bo.api(`/api/items/${p3.id}/media`, 'POST', fs.readFileSync(film), { 'x-filename': 'big.mp4' });
  await soon('a video over the limit arrives as a smaller copy, same length', async () => { await ann.sync(); const m = (await ann.post(p3.id)).media?.[0]; return m && !m.coming && m.size < 1100000 && fs.statSync(film).size > 2e6 && Math.abs(m.duration - 3) < 0.2 && m.h === 1920; }, 60);
  ok('and Bo keeps his original', fs.statSync((await bo.post(p3.id)).media[0].path).size === fs.statSync(film).size);
  await ann.api(`/api/items/${p3.id}`, 'DELETE'); await ann.sync(); await bo.sync();
  await direct_bad();
  await bo.stop();
  await ann.api(`/api/items/${p2.id}`, 'PATCH', { title: 'Bo idea, better', notes: 'from Ann' });
  await ann.sync(); await bo.start();
  await bo.api(`/api/items/${p2.id}`, 'PATCH', { hook: 'Bo hook' });
  await soon('changes to different fields both stay', async () => { await bo.sync(); await ann.sync(); const [a, b] = [await ann.post(p2.id), await bo.post(p2.id)]; return [a, b].every((i) => i.title === 'Bo idea, better' && i.notes === 'from Ann' && i.hook === 'Bo hook'); });
  await Promise.all([ann.api(`/api/items/${p2.id}`, 'PATCH', { script: 'script A' }), bo.api(`/api/items/${p2.id}`, 'PATCH', { script: 'script B' })]);
  await soon('the same field at once: both end on one version', async () => { await ann.sync(); await bo.sync(); const [a, b] = [(await ann.post(p2.id)).script, (await bo.post(p2.id)).script]; return a && a === b; });
  const news = JSON.stringify([await ann.api('/api/activity'), await bo.api('/api/activity')]), won = (await ann.post(p2.id)).script;
  ok('and the other version is kept in Updates', news.includes(won === 'script A' ? 'Yours was: script B' : 'Yours was: script A'));
  const revs = () => sql(`select sum(rev) from hq.spaces`);
  await Promise.all([ann, bo, cy].map((x) => x.sync())); await wait(2500);
  const before = revs(); for (let n = 0; n < 3; n++) await Promise.all([ann, bo, cy].map((x) => x.sync()));
  ok('with nothing new, nothing goes back and forth', revs() === before, `${before} → ${revs()}`);

  console.log('\nRoles');
  ok('an editor can’t approve', /owner or a manager/.test((await bo.api(`/api/items/${p1.id}`, 'PATCH', { stage: 'approved' })).error || ''));
  ok('an editor can’t schedule', /owner or a manager/.test((await bo.api(`/api/items/${p1.id}/publish`, 'POST', { at: new Date(Date.now() + 864e5).toISOString() })).error || ''));
  ok('a viewer can’t change a post', /look at/.test((await cy.api(`/api/items/${p1.id}`, 'PATCH', { title: 'Cy was here' })).error || ''));
  ok('a viewer can’t add one', /look at/.test((await cy.api('/api/items', 'POST', { title: 'Cy', client: (await cy.api('/api/cloud')).spaces[0].slug })).error || ''));
  await ann.api(`/api/items/${p1.id}`, 'PATCH', { stage: 'approved' });
  await soon('Bo sees it approved', async () => { await ann.sync(); await bo.sync(); return (await bo.post(p1.id)).stage === 'approved'; });
  ok('an editor can’t change or delete an approved post', /owner or a manager/.test((await bo.api(`/api/items/${p1.id}`, 'PATCH', { title: 'x' })).error || '') && /owner or a manager/.test((await bo.api(`/api/items/${p1.id}`, 'DELETE')).error || ''));

  console.log('\nThe cloud itself says no, even to someone who goes around HQ');
  const space = sql(`select id from hq.spaces order by created_at desc limit 1`);
  const direct = async (who, path_, body, method = 'POST') => {
    const t = who ? (await (await fetch(`${CLOUD}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: KEY }, body: JSON.stringify({ email: who.email, password: who.pass }) })).json()).access_token : KEY;
    const q = await fetch(CLOUD + path_, { method, headers: { apikey: KEY, Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: q.status, text: await q.text() };
  };
  const save = (who, id, data, base = 0, device = 'x') => direct(who, '/rest/v1/rpc/hq_save', { p_space: space, p_id: id, p_base: base, p_data: data, p_deleted: false, p_device: device });
  const rev = +sql(`select rev from hq.posts where id = '${p1.id}'`), file = sql(`select file from hq.files where space = '${space}' limit 1`);
  const no = (x) => x.status >= 400;
  ok('viewer saving', no(await save(cy, 'zz1', { stage: 'idea' })));
  ok('editor saving an approved post', no(await save(bo, p1.id, { stage: 'review' }, rev)) && no(await save(bo, 'zz2', { stage: 'scheduled' })));
  ok('editor changing the space or its roles', no(await save(bo, '@space', { name: 'x' })) && no(await direct(bo, '/rest/v1/rpc/hq_set_role', { p_space: space, p_person: sql(`select id from hq.profiles where email = '${bo.email}'`), p_role: 'owner' })) && no(await direct(bo, '/rest/v1/rpc/hq_invite', { p_space: space, p_role: 'editor', p_note: '' })));
  ok('an outsider reading, saving, listing people or files', no(await save(dee, 'zz3', { stage: 'idea' })) && no(await direct(dee, '/rest/v1/rpc/hq_people', { p_space: space })) && no(await direct(dee, `/storage/v1/object/authenticated/hq/${space}/${file}`, undefined, 'GET')) && (await direct(dee, '/storage/v1/object/list/hq', { prefix: space })).text === '[]');
  ok('no login at all', no(await direct(null, '/rest/v1/rpc/hq_sync', { p_since: {} })) && no(await direct(null, `/storage/v1/object/public/hq/${space}/${file}`, undefined, 'GET')));
  ok('the tables aren’t served', no(await direct(ann, '/rest/v1/posts?select=*', undefined, 'GET')) && no(await direct(ann, '/rest/v1/profiles?select=*', undefined, 'GET')));
  ok('the signup-only functions are closed to people', no(await direct(ann, '/rest/v1/rpc/hq_take_code', { p_code: 'x' })) && no(await direct(ann, '/rest/v1/rpc/hq_welcome', { p_id: null, p_person: null, p_name: 'x', p_email: 'x' })) && no(await direct(null, '/rest/v1/rpc/hq_stray_login', { p_email: ann.email })));
  ok('a viewer putting a file in', no(await direct(cy, `/storage/v1/object/hq/${space}/${'a'.repeat(64)}`, {})) && no(await direct(bo, `/storage/v1/object/hq/${space}/${'b'.repeat(64)}`, {})));
  const side = `side-${run}@example.com`;
  await fetch(`${CLOUD}/auth/v1/signup`, { method: 'POST', headers: { apikey: KEY }, body: JSON.stringify({ email: side, password: 'sideways-door' }) });
  const sideways = { email: side, pass: 'sideways-door' };
  ok('a login made without a code can do nothing', no(await direct(sideways, '/rest/v1/rpc/hq_create_space', { p_name: 'x', p_device: 'x', p_device_name: 'x' })) && no(await direct(sideways, '/rest/v1/rpc/hq_me', {})));

  console.log('\nPosting from one computer');
  await ann.api('/api/plan/settings', 'PATCH', { accounts: { biz: { instagram: { mode: 'cook' } } } }).catch(() => {});
  const at = new Date(Date.now() + 864e5).toISOString();
  r = await ann.api('/api/cloud/spaces/biz/role', 'POST', { person: (await ann.api('/api/cloud/spaces/biz/people')).people.find((x) => x.name === 'Bo').id, role: 'manager' });
  ok('Ann makes Bo a manager', r.people?.find((x) => x.name === 'Bo')?.role === 'manager', r);
  await bo.sync();
  await bo.api(`/api/items/${p1.id}`, 'PATCH', { captions: { instagram: 'Ready words. DM me', tiktok: 'Ready words. DM me' } });
  sql(`select 1`);
  r = await bo.api(`/api/items/${p1.id}/publish`, 'POST', { at });
  if (r.error) console.log(`      (Bo’s schedule: ${r.error})`);
  ok('a manager schedules from another computer: it waits for the posting one', r.meta?.cook?.status === 'waiting' && r.stage === 'scheduled', r.error);
  const sent = await soon('Ann’s computer takes it and tries to send it, once', async () => { await bo.sync(); await ann.sync(); const c = (await ann.post(p1.id)).meta?.cook; return c && c.status !== 'waiting' && c; });
  await soon('Bo sees how it went', async () => { await ann.sync(); await bo.sync(); const c = (await bo.post(p1.id)).meta?.cook; return c?.status === (await ann.post(p1.id)).meta.cook.status && c.status !== 'sending'; });
  void sent;
  const took = +sql(`select rev from hq.posts where id = '${p1.id}'`), whole = JSON.parse(sql(`select data from hq.posts where id = '${p1.id}'`));
  ok('the cloud refuses a computer that isn’t the posting one', /Another computer/.test((await save(bo, p1.id, { ...whole, 'meta:cook': { status: 'sending' } }, took, 'not-anns')).text));
  sql(`update hq.posts set data = jsonb_set(data, '{meta:cook}', '{"status":"sent"}') where id = '${p1.id}'`);
  const annDevice = (await ann.api('/api/cloud')).device;
  ok('and refuses to send the same post a second time', /Another computer/.test((await save(ann, p1.id, { ...whole, 'meta:cook': { status: 'sending' } }, took, annDevice)).text));
  sql(`update hq.posts set data = '${JSON.stringify(whole).replaceAll("'", "''")}' where id = '${p1.id}'`);

  console.log('\nDeleting, leaving, signing out');
  await ann.api(`/api/items/${p2.id}`, 'DELETE');
  await soon('a deleted post goes to Bo’s Recently deleted', async () => { await ann.sync(); await bo.sync(); return (await bo.api('/api/trash')).items.some((t) => t.id === p2.id); });
  await bo.api(`/api/trash/${p2.id}/restore`, 'POST', {});
  await soon('Bo restores it: it’s back for Ann, picture included', async () => { await bo.sync(); await ann.sync(); const i = await ann.post(p2.id); return i.title === 'Bo idea, better' && i.media.length === 1 && fs.existsSync(i.media[0].path); });
  r = await cy.api('/api/cloud/signout', 'POST', {});
  ok('signing out takes the shared space off Cy’s computer', !r.me && !(await cy.api('/api/items')).length && !(await cy.api('/api/clients')).some((c) => c.name === 'Ann Co'), r);
  r = await cy.api('/api/cloud/signin', 'POST', { email: cy.email, password: cy.pass });
  await soon('signing in brings it back', async () => (await cy.api('/api/items')).length === 2);
  const codeCy = (await ann.api('/api/cloud/admin/reset', 'POST', { person: (await ann.api('/api/cloud/admin')).people.find((x) => x.email === cy.email).id })).code;
  ok('a reset code only works with its own email', !!(await dee.api('/api/cloud/newpassword', 'POST', { email: dee.email, code: codeCy, password: 'a-new-password-1' })).error);
  r = await cy.api('/api/cloud/newpassword', 'POST', { email: cy.email, code: codeCy, password: 'a-new-password-1' });
  ok('Cy sets a new password with the admin’s code', r.me?.name === 'Cy', r);
  ok('the old password is over', !!(await dee.api('/api/cloud/signin', 'POST', { email: cy.email, password: cy.pass })).error);
  const cyId = (await ann.api('/api/cloud/spaces/biz/people')).people.find((x) => x.name === 'Cy').id;
  await ann.api('/api/cloud/spaces/biz/remove', 'POST', { person: cyId });
  await cy.sync();
  ok('removed by Ann, Cy loses the space and its files', !(await cy.api('/api/items')).length && !(fs.existsSync(path.join(cy.app, 'data/shared')) && fs.readdirSync(path.join(cy.app, 'data/shared')).length));
  r = await ann.api('/api/cloud/signout', 'POST', {});
  ok('signing out leaves Ann her own business', !r.me && (await ann.api('/api/items')).length === 2, r);
  ok('and she can’t post for the shared space while signed out', /Sign in first/.test((await ann.api(`/api/items/${p1.id}/publish`, 'POST', { at })).error || ''));
  await ann.api('/api/cloud/signin', 'POST', { email: ann.email, password: ann.pass });
  ok('signed in again, it’s the same shared space, not a second one', (await ann.api('/api/cloud')).spaces.map((s) => s.slug).join() === 'biz' && (await ann.api('/api/items')).length === 2);
  r = await ann.api('/api/cloud/spaces/biz/unshare', 'POST', {});
  await bo.sync();
  ok('Ann stops sharing: Bo loses it, Ann keeps everything', !r.error && !(await bo.api('/api/items')).length && (await ann.api('/api/items')).length === 2, r);
  ok('nothing of it is left in the cloud', sql(`select (select count(*) from hq.posts where space = '${space}') || ' ' || (select count(*) from storage.objects where bucket_id = 'hq' and name like '${space}%')`) === '0 0');
  for (const x of all) { const bad = fs.readFileSync(path.join(x.dir, 'log'), 'utf8').split('\n').filter((l) => /TypeError|ReferenceError|SQLITE|unhandled/i.test(l)); ok(`no crashes in ${x.name}’s log`, !bad.length, bad.slice(0, 3).join(' | ')); }
} catch (e) { failed++; console.error('STOPPED', e); } finally {
  for (const x of all) await x.stop();
  cook.close();
  if (failed) console.log(`\nlogs: ${TMP}`); else fs.rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
