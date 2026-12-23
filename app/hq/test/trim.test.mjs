// The cut being made in Trim (src/lib/trim.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { newPart, lengthOf, setEdge, splitAt, removePart, movePart, cutTime, changes, same } from '../src/lib/trim.js';

const clips = [{ path: 'a', dur: 10 }, { path: 'b', dur: 5 }];
test('an end stays inside its clip and never crosses the other end', () => {
  const p = newPart('a', 2, 6);
  assert.equal(setEdge([p], p.id, 'start', 9, 10)[0].start, 5.7);
  assert.equal(setEdge([p], p.id, 'end', 99, 10)[0].end, 10);
  assert.equal(setEdge([p], p.id, 'start', -3, 10)[0].start, 0);
});
test('an end is never rounded past its clip', () => { // it hid Trim's end handle on a 36.3667 s reel
  for (const dur of [36.366667, 5.005, 0.57, 12.999, 7]) {
    const p = newPart('a', 0, dur);
    assert.ok(p.end <= dur && dur - p.end < 0.011, `${dur} became ${p.end}`);
    assert.ok(setEdge([p], p.id, 'end', 99, dur)[0].end <= dur);
    assert.equal(changes([p], [{ path: 'a', dur }]), false);
  }
});
test('split twice and delete the middle cuts it out', () => {
  const p = newPart('a', 0, 10);
  let c = splitAt([p], p.id, 3); c = splitAt(c.parts, c.sel, 7);
  assert.equal(c.parts.length, 3);
  c = removePart(c.parts, c.parts[1].id);
  assert.deepEqual(c.parts.map((x) => [x.start, x.end]), [[0, 3], [7, 10]]);
  assert.equal(lengthOf(c.parts), 6);
  assert.equal(cutTime(c.parts, c.parts[1].id, 8), 4);
});
test('too close to an end: no split, and the only part stays', () => {
  const p = newPart('a', 0, 10);
  assert.equal(splitAt([p], p.id, 0.1), null);
  assert.equal(removePart([p], p.id), null);
});
test('moving parts', () => {
  const l = ['a', 'b', 'c'].map((x) => newPart(x, 0, 1));
  assert.deepEqual(movePart(l, l[0].id, 2).map((p) => p.path), ['b', 'c', 'a']);
  assert.equal(movePart(l, l[0].id, 0), l);
});
test('what counts as a change: one whole clip is nothing, two whole clips get joined', () => {
  assert.equal(changes([newPart('a', 0, 10)], clips), false);
  assert.equal(changes([newPart('a', 0, 9)], clips), true);
  assert.equal(changes([newPart('a', 0, 10), newPart('b', 0, 5)], clips), true);
  assert.equal(same([newPart('a', 0, 1)], [newPart('a', 0, 1)]), true);
});
