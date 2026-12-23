// Run: npm test. A look in a post's Drive folder must never undo what the owner did in HQ (server/library.js mergeFolder).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.HQ_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-test-')); // never the real HQ
const { mergeFolder } = await import('../server/library.js');

const DIR = '/posts/Dec22 Gutters', f = (n, mtime = 1) => ({ path: `${DIR}/${n}`, name: n, mtime });
const cut = { path: '/uploads/x/edit-1.mp4', name: 'edit-1.mp4', mtime: 5 };
const names = (l) => l.map((m) => m.name).join(' ');

test('a trimmed clip stays, and the clip it was made from does not come back', () => {
  const item = { media: [cut], meta: { videoEdit: { out: cut.path, from: [f('a.mov')] } } };
  assert.equal(names(mergeFolder(item, DIR, [f('a.mov')])), 'edit-1.mp4');
});
test('the edit before the last one counts too', () => {
  const item = { media: [cut], meta: { videoEdit: { from: [f('b.mov')], past: { from: [f('a.mov')] } } } };
  assert.equal(names(mergeFolder(item, DIR, [f('a.mov'), f('b.mov'), f('c.mov')])), 'edit-1.mp4 c.mov');
});
test('the owner’s order stays, new files go last, gone files go, a changed file is read again', () => {
  const item = { media: [f('3.png'), f('1.png'), f('2.png')], meta: {} };
  const out = mergeFolder(item, DIR, [f('1.png'), f('3.png', 9), f('4.png')]);
  assert.equal(names(out), '3.png 1.png 4.png');
  assert.equal(out[0].mtime, 9);
});
test('a slide taken off the card stays off while its file is still there', () => {
  const item = { media: [f('1.png')], meta: { removedSlides: [{ entry: f('2.png') }] } };
  assert.equal(names(mergeFolder(item, DIR, [f('1.png'), f('2.png')])), '1.png');
});
