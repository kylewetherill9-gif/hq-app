// The cut being made in Trim (components/VideoEditor.jsx), as plain data: parts of clips, in the order they play.
// part = { id, path: the clip's file, start, end } in seconds of that clip. Every change gives a new list.
export const MIN = 0.3; // the shortest part the engine takes (server/videoedit.js)
export const round = (n) => Math.round(n * 100) / 100;
const last = (dur) => Math.floor(dur * 100 + 1e-6) / 100; // a clip's end, never rounded past it (36.3667 is 36.36, not 36.37)
let n = 0;
export const newPart = (path, start, end) => ({ id: `p${++n}`, path, start: round(start), end: last(end) });
export const lengthOf = (parts) => parts.reduce((a, p) => a + p.end - p.start, 0);

// One end of a part, kept inside its clip and never closer than MIN to the other end.
export function setEdge(parts, id, side, to, dur) {
  return parts.map((p) => (p.id !== id ? p : side === 'start' ? { ...p, start: round(Math.max(0, Math.min(to, p.end - MIN))) } : { ...p, end: Math.min(last(dur), round(Math.max(to, p.start + MIN))) }));
}
// Two parts where there was one, or null when a piece would be too short.
export function splitAt(parts, id, t) {
  const k = parts.findIndex((p) => p.id === id), p = parts[k], at = round(t);
  if (!p || at - p.start < MIN || p.end - at < MIN) return null;
  const b = newPart(p.path, at, p.end);
  return { parts: [...parts.slice(0, k), { ...p, end: at }, b, ...parts.slice(k + 1)], sel: b.id };
}
export function removePart(parts, id) {
  if (parts.length < 2) return null;
  const k = parts.findIndex((p) => p.id === id), rest = parts.filter((p) => p.id !== id);
  return { parts: rest, sel: rest[Math.min(k, rest.length - 1)].id };
}
export function movePart(parts, id, to) {
  const from = parts.findIndex((p) => p.id === id), k = Math.max(0, Math.min(parts.length - 1, to));
  if (from < 0 || from === k) return parts;
  const out = [...parts]; out.splice(k, 0, out.splice(from, 1)[0]);
  return out;
}
export const same = (a, b) => a.length === b.length && a.every((p, k) => p.path === b[k].path && p.start === b[k].start && p.end === b[k].end);
// Seconds into the whole cut, for a moment of one part, and back.
export function cutTime(parts, id, t) {
  let s = 0;
  for (const p of parts) { if (p.id === id) return s + Math.max(0, Math.min(t, p.end) - p.start); s += p.end - p.start; }
  return s;
}
// Would saving change anything? One whole clip on its own is the clip itself; two or more whole ones get joined.
export const changes = (parts, clips) => parts.length > 1 || parts.some((p) => { const c = clips.find((x) => x.path === p.path); return !c || p.start > 0.02 || p.end < c.dur - 0.02; });
