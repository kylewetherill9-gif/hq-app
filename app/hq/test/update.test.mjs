// Run: npm test. Software Update, on real clones of this folder: what an update may and may not do to someone's copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { newer } from '../server/release.js';

const HERE = path.resolve(import.meta.dirname, '../../..'), TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-up-'));
test.after(() => { for (const p of running) p.kill(); fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
const running = new Set();
const git = (cwd, ...a) => cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...a], { cwd, encoding: 'utf8' }).trim();
const put = (dir, f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); };
const get = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');

// The shop: a repo with today's files as its first version.
const shop = path.join(TMP, 'shop');
fs.mkdirSync(shop);
for (const f of git(HERE, 'ls-files', '-co', '--exclude-standard', '-z').split('\0').filter((x) => x && fs.existsSync(path.join(HERE, x)))) { fs.mkdirSync(path.dirname(path.join(shop, f)), { recursive: true }); fs.copyFileSync(path.join(HERE, f), path.join(shop, f)); }
git(shop, 'init', '-q', '-b', 'main'); git(shop, 'add', '-A'); git(shop, 'commit', '-qm', 'first');
const START = git(shop, 'rev-parse', 'HEAD'), V = JSON.parse(get(shop, 'app/hq/releases.json'))[0].version;
const [A, B] = V.split('.').map(Number), NEXT = `${A}.${B + 1}.0`;

let port = 24000 + Math.floor(Math.random() * 9000);
// Someone's copy, set up and with one post in it. `change(shop)` is what the new version changes.
async function copy(name, change) {
  git(shop, 'reset', '-q', '--hard', START);
  const dir = path.join(TMP, name);
  git(TMP, 'clone', '-q', shop, dir);
  change(shop);
  const rel = path.join(shop, 'app/hq/releases.json');
  fs.writeFileSync(rel, JSON.stringify([{ version: NEXT, date: '2027-01-01', title: 'Next', notes: ['New'] }, ...JSON.parse(fs.readFileSync(rel, 'utf8'))]));
  git(shop, 'add', '-A'); git(shop, 'commit', '-qm', 'ship');
  put(shop, 'NOT-SHIPPED.md', 'later'); git(shop, 'add', '-A'); git(shop, 'commit', '-qm', 'work in progress');
  const app = path.join(dir, 'app/hq'), at = port++;
  fs.symlinkSync(path.join(HERE, 'app/hq/node_modules'), path.join(app, 'node_modules'), 'dir');
  put(dir, 'hq.config.json', JSON.stringify({ port: at, contentRoot: path.join(TMP, `${name}-content`) }));
  put(app, 'dist/index.html', 'old screens');
  put(app, '.env', 'SECRET=1\n');
  const data = path.join(app, 'data'), flag = path.join(TMP, `${name}.js`);
  // Stands in for restart.sh: ends the server and starts the one in the folder now.
  fs.writeFileSync(flag, `const fs=require('fs'),cp=require('child_process'),f=${JSON.stringify(path.join(TMP, `${name}.pid`))};
try{process.kill(+fs.readFileSync(f,'utf8'))}catch{}
setTimeout(()=>{const p=cp.spawn(process.execPath,['server/index.js'],{cwd:${JSON.stringify(app)},detached:true,stdio:'ignore',env:{...process.env,HQ_TRIAL:''}});fs.writeFileSync(f,String(p.pid));p.unref()},300)`);
  const stop = { kill: () => { try { process.kill(+fs.readFileSync(path.join(TMP, `${name}.pid`), 'utf8')); } catch {} } };
  running.add(stop);
  cp.execFileSync(process.execPath, [flag]);
  const url = `http://127.0.0.1:${at}`;
  for (let n = 0; n < 100; n++) { try { if ((await fetch(`${url}/api/config`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  const post = await (await fetch(`${url}/api/items`, { method: 'POST', body: JSON.stringify({ title: 'My post' }) })).json();
  const update = () => new Promise((done) => {
    const p = cp.spawn(process.execPath, ['scripts/update.mjs'], { cwd: app, env: { ...process.env, HQ_UPDATE_REPO: shop, HQ_UPDATE_BRANCH: 'main', HQ_RESTART: flag } });
    let said = ''; p.stdout.on('data', (d) => { said += d; }); p.stderr.on('data', (d) => { said += d; });
    p.on('close', (code) => done({ code, said, state: JSON.parse(get(data, 'update/state.json')) }));
  });
  const running_ = async () => (await (await fetch(`${url}/api/config`)).json()).version;
  const posts = async () => (await (await fetch(`${url}/api/items`)).json()).map((i) => i.title);
  return { dir, app, data, post, update, version: running_, posts, stop };
}

test('1.10 is newer than 1.9', () => { assert.ok(newer('1.10.0', '1.9.9')); assert.ok(!newer('1.1.0', '1.1.0')); assert.ok(!newer('1.0.9', '1.1.0')); });

test('your own changes, posts and secrets stay; the new version runs; unshipped work waits', async () => {
  const c = await copy('kept', (s) => { put(s, 'app/hq/server/added.js', 'export const x = 1;\n'); fs.appendFileSync(path.join(s, 'swipe/watchlist.md'), '\nfrom the update\n'); });
  put(c.dir, 'swipe/watchlist.md', 'my own accounts\n'); // the same file the update changes: yours wins
  put(c.dir, 'clients/bakery/profile.md', '# Bakery\n');
  fs.appendFileSync(path.join(c.app, 'README.md'), '\nmy line\n');
  const r = await c.update();
  assert.equal(r.code, 0, r.said);
  assert.equal(await c.version(), NEXT);
  assert.deepEqual(await c.posts(), ['My post']);
  assert.equal(get(c.dir, 'swipe/watchlist.md'), 'my own accounts\n');
  assert.equal(get(c.dir, 'clients/bakery/profile.md'), '# Bakery\n');
  assert.match(get(c.app, 'README.md'), /my line/);
  assert.equal(get(c.app, '.env'), 'SECRET=1\n');
  assert.ok(fs.existsSync(path.join(c.app, 'server/added.js')));
  assert.ok(!fs.existsSync(path.join(c.dir, 'NOT-SHIPPED.md')));
  assert.notEqual(get(c.app, 'dist/index.html'), 'old screens');
  assert.equal(git(c.dir, 'stash', 'list'), '');
  assert.ok(fs.readdirSync(path.join(c.data, 'backups')).length >= 1);
  assert.deepEqual(r.state.clashed, []);
  const again = await c.update();
  assert.match(again.said, /newest version/);
  c.stop.kill();
});

test('the same lines changed on both sides: the new version runs and your lines are kept in a file', async () => {
  const c = await copy('clash', (s) => put(s, 'app/hq/DESIGN.md', 'new\n'));
  put(c.dir, 'app/hq/DESIGN.md', 'mine\n');
  git(c.dir, 'commit', '-qam', 'my change'); // one saved in git…
  fs.appendFileSync(path.join(c.dir, 'app/hq/DESIGN.md'), 'and more\n'); // …and one not
  const r = await c.update();
  assert.equal(r.code, 0, r.said);
  assert.equal(get(c.dir, 'app/hq/DESIGN.md'), 'new\n');
  assert.deepEqual(r.state.clashed, ['app/hq/DESIGN.md']);
  assert.match(fs.readFileSync(r.state.patch, 'utf8'), /\+mine\n\+and more/);
  assert.equal(git(c.dir, 'diff', '--name-only', '--diff-filter=U'), '');
  c.stop.kill();
});

test('only the lines that clash take the new version: the rest of your changes in that file stay', async () => {
  const file = 'app/hq/server/plan.js', first = '// The top line, changed in the new version\n';
  const swap = (dir, top, end) => { const l = get(dir, file).split('\n'); l[0] = top.trim(); put(dir, file, `${l.join('\n')}${end}`); };
  const c = await copy('mixed', (s) => swap(s, first, ''));
  swap(c.dir, '// My top line', '\nexport const myRule = 1;\n');
  git(c.dir, 'commit', '-qam', 'my change');
  const r = await c.update();
  assert.equal(r.code, 0, r.said);
  assert.ok(get(c.dir, file).startsWith(first));
  assert.match(get(c.dir, file), /export const myRule = 1;/);
  assert.doesNotMatch(get(c.dir, file), /<<<<<<<|My top line/);
  assert.deepEqual(r.state.clashed, [file]);
  assert.match(fs.readFileSync(r.state.patch, 'utf8'), /\+\/\/ My top line/);
  c.stop.kill();
});

test('a new version can’t be sent out from someone’s own HQ', () => {
  const dir = path.join(TMP, 'private');
  git(TMP, 'clone', '-q', shop, dir);
  git(dir, 'remote', 'set-url', 'origin', 'https://github.com/someone/their-hq.git');
  const r = cp.spawnSync(process.execPath, ['app/hq/bin/ship.mjs', '--title', 'x', '--note', 'y', '--dry'], { cwd: dir, encoding: 'utf8', env: { ...process.env, HQ_UPDATE_REPO: '' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /can’t send versions out/);
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

for (const [name, what, change] of [
  ['nobuild', 'a version that doesn’t build', (s) => fs.appendFileSync(path.join(s, 'app/hq/src/main.jsx'), '\nconst = ;\n')],
  ['nostart', 'a version whose server doesn’t start', (s) => fs.appendFileSync(path.join(s, 'app/hq/server/plan.js'), "\nthrow new Error('broken on purpose');\n")],
]) test(`${what} is taken off again`, async () => {
  const c = await copy(name, change);
  fs.appendFileSync(path.join(c.app, 'README.md'), '\nmy line\n');
  const head = git(c.dir, 'rev-parse', 'HEAD');
  const r = await c.update();
  assert.equal(r.code, 1);
  assert.equal(r.state.status, 'failed');
  assert.equal(git(c.dir, 'rev-parse', 'HEAD'), head);
  assert.match(get(c.app, 'README.md'), /my line/);
  assert.equal(get(c.app, 'dist/index.html'), 'old screens');
  assert.equal(await c.version(), V);
  assert.deepEqual(await c.posts(), ['My post']);
  assert.equal(git(c.dir, 'stash', 'list'), '');
  c.stop.kill();
});
