// The rules that protect the owner's posts. Run: npm test (reads nothing from the real HQ: it brings its own empty data folder).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.HQ_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-test-'));
const { seenOf, changedSince, fullCaption } = await import('../src/lib/rules.js');
const { cookLocked } = await import('../src/lib/platforms.js');
const { matchPosts, viewsOf } = await import('../server/results.js');
const { createItem, updateItem, getItem } = await import('../server/db.js');

const post = (o = {}) => ({ title: 'T', captions: { instagram: 'a', youtube: 'y' }, media: [{ name: 'v.mp4', size: 5 }], ...o, meta: { hashtags: '#a', ...(o.meta || {}) } });

test('an OK is only for what was on screen', () => {
  const seen = seenOf(post());
  assert.equal(changedSince(post(), seen), null);
  assert.equal(changedSince(post({ captions: { instagram: 'b', youtube: 'y' } }), seen), 'words');
  assert.equal(changedSince(post({ meta: { hashtags: '#b' } }), seen), 'words');
  assert.equal(changedSince(post({ title: 'Z' }), seen), 'words'); // it's the YouTube title
  assert.equal(changedSince(post({ media: [{ name: 'w.mp4', size: 9 }] }), seen), 'pictures');
  assert.equal(changedSince(post({ meta: { coverSource: 'frame', coverSec: 2 } }), seen), 'pictures');
});
test('words just typed on the same device count as seen', () => {
  const seen = { ...seenOf(post()), typed: { instagram: 'b' }, typedExtra: { hashtags: '#b' } };
  assert.equal(changedSince(post({ captions: { instagram: 'b', youtube: 'y' }, meta: { hashtags: '#b' } }), seen), null);
  assert.equal(changedSince(post({ captions: { instagram: 'c', youtube: 'y' } }), seen), 'words');
});

const day = (n, h = 20) => new Date(Date.UTC(2026, 11, n, h)).toISOString();
const live = (o) => ({ stage: 'published', client: 'personal', captions: { instagram: 'Two old chairs out. One new one in.' }, meta: {}, ...o });
const real = (n, o = {}) => ({ platform: 'instagram', space: 'personal', id: `p${n}`, time: day(n), text: 'Two old chairs out. One new one in.', link: `https://www.instagram.com/p/code${n}/`, views: n * 10, ...o });
test('a live post finds its own numbers, never a twin’s', () => {
  const ids = (item, posts) => matchPosts(item, posts).map((p) => p.id).join();
  assert.equal(ids(live({ published_at: day(18) }), [real(13), real(18)]), 'p18');
  assert.equal(ids(live({ published_at: day(18) }), [real(13)]), '');
  assert.equal(ids(live({ scheduled_at: day(18), published_at: day(20) }), [real(18)]), 'p18'); // ticked off two days late
  assert.equal(ids(live({ published_at: day(18), client: 'other' }), [real(18)]), '');
  assert.equal(ids(live({ published_at: day(1), meta: { posts: { instagram: 'https://instagram.com/reel/code18/?igsh=x' } } }), [real(18)]), 'p18');
  assert.equal(ids({ ...live({ scheduled_at: day(18) }), stage: 'approved' }, [real(18)]), '');
  assert.equal(viewsOf(live({ published_at: day(18), meta: { results: { views: 7 } } }), [real(18)]), 7); // typed numbers win
});

test('a post Cook has keeps the words that were sent', () => {
  const { id } = createItem({ title: 'ZZ', client: 'biz', stage: 'scheduled', captions: { instagram: 'sent', linkedin: 'mine' }, meta: { via: 'cook', cook: { status: 'sent', platforms: ['instagram'] } } });
  assert.ok(cookLocked(getItem(id)));
  const i = updateItem(id, { captions: { instagram: 'changed', linkedin: 'new' } });
  assert.deepEqual(i.captions, { instagram: 'sent', linkedin: 'new' });
});
test('a title is one line, and never endless', () => {
  assert.equal(createItem({ title: 'one\n two' }).title, 'one two');
  assert.equal(createItem({ title: 'z'.repeat(5000) }).title.length, 1000);
});
test('the full caption: words, sign-off, then hashtags that aren’t there yet', () => {
  assert.equal(fullCaption({ client: 'biz', captions: { instagram: 'Hi #a' }, meta: { hashtags: '#a #b' } }, 'instagram', { sig: { biz: { instagram: 'Sam' } } }), 'Hi #a\n\nSam\n\n#b');
});

test('slides from Claude are cleaned before HQ draws them', async () => {
  const { slidesOf, lookOf } = await import('../server/trendcopy.js');
  const [a, b, ...rest] = slidesOf([{ label: 'x', blocks: [['h1', 'One — two', true], ['script', 'no'], ['sub', '']] }, { photo: { want: 'the van', place: 'moon', shade: 9 } }, {}], 'carousel', false);
  assert.deepEqual(a.blocks, [['h1', 'One, two', true]]);
  assert.equal(a.label, '');
  assert.deepEqual([b.photo.place, b.photo.shade, rest.length], ['full', 0.6, 0]);
  assert.equal(slidesOf(Array(14).fill({ blocks: [['h2', 'a']] }), 'carousel', true).length, 10);
  assert.throws(() => slidesOf(null, 'post', true), /no slides/);
  assert.equal(lookOf({ bg: 'red; }', font: 'comic' }).bg, '#0f0f0f');
});
