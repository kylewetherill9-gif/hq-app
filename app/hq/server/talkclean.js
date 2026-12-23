// Cleaning up talking: the ums, repeated words, false starts and long pauses in a clip, and cuts that never chop a word.
// Rules and numbers from video-editing-skill by Frank Heijdenrijk and charles-skills by Charles Liu (both MIT, see
// third-party/NOTICE.md). Every time is in seconds of the clip as it is now. env = the loudness from server/reelfx.js.
const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'er', 'erm', 'ah', 'hmm']);
const TWICE_OK = new Set(['very', 'really', 'that', 'had', 'is', 'bye', 'no', 'yeah', 'so', 'ha', 'go', 'well', 'many', 'long', 'way', 'super', 'braap']);
const CUES = ['let me start over', 'let me say that again', 'let me try that again', 'let me redo that', 'scratch that', 'take two', 'start over'];
const PACE = { normal: { max: 0.5, mid: 0.3, end: 0.45, min: 0.3 }, tight: { max: 0.3, mid: 0.2, end: 0.25, min: 0.18 } }; // pauses over max shrink to a beat
const LONGEST = 2.5; // a longer stretch with nobody talking is a shot, not a pause
const token = (w) => w.toLowerCase().replace(/[^a-z0-9']/g, '');
const r2 = (n) => Math.round(n * 100) / 100;
export const isFiller = (w) => FILLERS.has(token(w));

// ---------- the sound around a word ----------
const at = (v, t) => { const i = Math.floor(t * 100); return i >= 0 && i < v.length ? v[i] : -120; };
const quiet = (env, t) => at(env.lo, t) < env.loRoom + 6 && at(env.hi, t) < env.hiRoom + 6;
const talking = (env, a, b) => { let n = 0, all = 0; for (let t = a; t < b; t += 0.01) { all++; if (at(env.lo, t) > env.loRoom + 10) n++; } return all ? n / all : 0; };
// Where the sound of a word really stops: 30 ms of quiet in the voice and in the hiss of an s or t.
function endOf(env, t, stop, reach = 0.25) {
  for (let k = t, run = 0; k < Math.min(t + reach, stop); k += 0.01) { run = quiet(env, k) ? run + 1 : 0; if (run >= 3) return Math.min(k + 0.01, stop); }
  return Math.min(t + 0.06, stop);
}
// Silences of 40 ms or more that touch a stretch, whole: [{ s, e }].
function stills(env, a, b) {
  const out = [];
  let t = a;
  while (still(env, t) && t > 0) t -= 0.01;
  for (let s = null; t <= b || s !== null; t += 0.01) {
    const q = still(env, t) && t < env.lo.length / 100;
    if (q && s === null) s = t;
    if (!q && s !== null) { if (t - s >= 0.04 && t > a) out.push({ s, e: t }); s = null; }
  }
  return out;
}
// The seam between two words said in one breath: where voice and hiss both dip, near `want` (the stamp). Moving 0.1 s away
// from the stamp has to win 2 dB, so with no real dip it stays put.
function seam(env, a, b, want) {
  const lvl = (t) => Math.max(at(env.lo, t) - env.loRoom, at(env.hi, t) - env.hiRoom);
  let best = want, low = Infinity;
  for (let t = Math.min(a, b); t <= Math.max(a, b) + 0.001; t += 0.01) { const v = (lvl(t - 0.01) + lvl(t) + lvl(t + 0.01)) / 3 + Math.abs(t - want) * 20; if (v < low) { low = v; best = t; } }
  return best;
}
// The longest silence in a stretch (a click shorter than 40 ms doesn't end it), and how long it is silent from t on.
const still = (env, t) => at(env.lo, t) < env.loRoom + 10 && at(env.hi, t) < env.hiRoom + 20; // room hiss comes and goes; an s is 25 dB or more over it
function silence(env, a, b) {
  let best = null, s = null, loud = 0;
  for (let t = a; t <= b + 0.001; t += 0.01) {
    if (t < b - 0.005 && still(env, t)) { if (s === null) s = t; loud = 0; } else if (s !== null && (++loud > 4 || t >= b - 0.005)) { const e = t - (loud - 1) * 0.01; if (!best || e - s > best.e - best.s) best = { s, e }; s = null; loud = 0; }
  }
  return best;
}
const stillFor = (env, t, dir, most) => { let n = 0; while (n < most - 0.001 && still(env, t + dir * (n + 0.005))) n += 0.01; return n; };
function startOf(env, t, stop, reach = 0.2) {
  for (let k = t, run = 0; k > Math.max(t - reach, stop); k -= 0.01) { run = quiet(env, k) ? run + 1 : 0; if (run >= 3) return Math.max(Math.min(k, t - 0.05), stop); }
  return Math.max(t - 0.06, stop);
}

// ---------- every word, ums included ----------
// `words` is the clean transcript (it leaves ums out and is what captions use); `raw` a second listen that writes down
// every sound but makes some up. The two are lined up: known words take the second listen's tighter times, and an um or a
// doubled word only counts when it sits between two known words, lasts long enough and there is a voice there.
export function everyWord(words, raw, env) {
  const A = words.map((w) => token(w.t)), B = raw.map((w) => token(w.t)), n = A.length, m = B.length;
  const T = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  const same = (i, j) => A[i] && A[i] === B[j] && Math.abs(raw[j].s - words[i].s) < 1.5;
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) T[i][j] = same(i, j) ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]);
  const out = [], real = (w) => w.e - w.s >= 0.08 && talking(env, w.s, w.e) >= 0.4;
  // An um whose stamp is off: the stretch of voice between its neighbors that the stamp covers most, points at, or comes before.
  const heardIn = (h, prev, next) => {
    const S = stills(env, prev, next), L = [prev, ...S.map((q) => q.e)].map((x, k) => ({ s: x, e: S[k]?.s ?? next })).filter((x) => x.e - x.s >= 0.08);
    const over = (x) => Math.min(x.e, h.e) - Math.max(x.s, h.s), most = [...L].sort((x, y) => over(y) - over(x))[0];
    const hit = most && h.e - h.s >= 0.08 && over(most) > 0.03 ? most : L.find((x) => x.s <= h.s + 0.02 && x.e > h.s) || L.find((x) => x.s >= h.s) || L.at(-1);
    return hit && hit.e - hit.s <= 1.2 ? hit : null;
  };
  const place = (list, next) => list.flatMap((h) => {
    if (real(h)) return [h];
    const spot = FILLERS.has(token(h.t)) && heardIn(h, out.at(-1)?.e ?? 0, next);
    return spot ? [{ ...h, ...spot }] : [];
  });
  let i = 0, j = 0, held = [], known = false;
  while (i < n || j < m) {
    if (i < n && j < m && same(i, j)) {
      const x = raw[j], ok = x.e - x.s >= 0.06, w = ok ? { ...words[i], s: x.s, e: x.e } : { ...words[i] };
      if (known && held.length) {
        // Neither the um nor the word after it got a length: their stamps mean nothing, and the um is just before the word.
        const lost = !ok && held.every((h) => h.e - h.s < 0.05), prev = out.at(-1)?.e ?? 0;
        const ums = place(lost ? held.slice(0, 1).map((h) => ({ ...h, s: prev + 0.05, e: prev + 0.05 })) : held, lost ? words[i].s : x.s);
        // The clean transcript stretches a word over the um before it: it starts after the um instead.
        if (!ok && !lost && ums.length) { w.s = ums.at(-1).e + 0.02; w.s = stills(env, w.s, w.s + 0.15).at(-1)?.e ?? w.s; w.e = Math.max(w.s + 0.06, raw[j + 1]?.s ?? x.e); if (w.s > x.s) Object.assign(w, { s: Math.max(ums.at(-1).e, x.s - 0.06), e: x.s }); }
        out.push(...ums);
      }
      out.push(w); held = []; known = true; i++; j++;
    } else if (j >= m || (i < n && T[i + 1][j] >= T[i][j + 1])) { out.push({ ...words[i] }); held = []; known = false; i++; } else {
      const x = raw[j], next = token(raw[j + 1]?.t || ''), prev = B[j - 1];
      if (FILLERS.has(B[j]) || (real(x) && B[j] && (B[j] === next || B[j] === prev))) held.push({ t: x.t, s: x.s, e: x.e, extra: true });
      j++;
    }
  }
  out.sort((a, b) => a.s - b.s);
  // No two words at once: a word stretched over an um gives way to it.
  for (let k = 1; k < out.length; k++) if (out[k].s < out[k - 1].e) { if (out[k].extra && !out[k - 1].extra) out[k - 1].e = Math.max(out[k - 1].s + 0.05, out[k].s); else out[k].s = Math.min(out[k].e - 0.02, out[k - 1].e); }
  return out.filter((w) => w.e > w.s).map((w) => ({ ...w, s: r2(w.s), e: r2(w.e) }));
}

// ---------- what could go ----------
function sentences(W) {
  const out = [];
  W.forEach((w, i) => { if (!out.length || /[.?!]["”’)]?$/.test(W[i - 1].t) || w.s - W[i - 1].e > 0.8) out.push([i, i]); else out.at(-1)[1] = i; });
  return out;
}
// The numbered list Claude chooses from: { kind, s, e, text, from, to } (from and to are word numbers; a pause has only `to`,
// the word after it). `cuts` are the moments the picture changes.
export function findTalk(W, env, cuts, pace = 'tight') {
  const T = W.map((w) => token(w.t)), out = [], gone = new Set(), P = PACE[pace];
  const add = (kind, from, to, text) => { for (let k = from; k <= to; k++) { if (gone.has(k)) return; } for (let k = from; k <= to; k++) gone.add(k); out.push({ kind, from, to, s: W[from].s, e: W[to].e, text: text || W.slice(from, to + 1).map((w) => w.t).join(' ') }); };
  const S = sentences(W);
  // Start-overs: a spoken cue, or an unfinished start said again the same way.
  for (const cue of CUES) {
    const c = cue.split(' ');
    for (let i = 0; i + c.length <= T.length; i++) {
      if (!c.every((x, k) => T[i + k] === x)) continue;
      const si = S.findIndex(([a, b]) => a <= i && i <= b), before = S[si - 1], after = S.find(([a]) => a > i + c.length - 1);
      const share = before && after ? (() => { const a = new Set(T.slice(before[0], before[1] + 1)), b = new Set(T.slice(after[0], after[1] + 1)); return [...a].filter((x) => b.has(x)).length / a.size; })() : 0;
      add('start-over', share >= 0.5 ? before[0] : S[si][0], i + c.length - 1);
    }
  }
  S.forEach(([a, b], k) => {
    const nx = S[k + 1];
    if (!nx || W[nx[0]].s - W[b].e > 20) return;
    const n = Math.min(3, b - a + 1, nx[1] - nx[0] + 1);
    if (n < 2 || !T.slice(a, a + n).every((x, q) => x === T[nx[0] + q])) return;
    if (!/[.?!]$/.test(W[b].t) && b - a < 8) add('start-over', a, b); else out.push({ kind: 'said twice', s: W[a].s, e: W[b].e, from: a, to: b, text: W.slice(a, b + 1).map((w) => w.t).join(' '), maybe: true });
  });
  T.forEach((x, i) => {
    if (!FILLERS.has(x) || (T[i - 1] === 'mm' && x === 'hmm')) return;
    add('um', i, i);
  });
  for (let i = 0; i + 3 < T.length; i++) if (T[i] && T[i] === T[i + 2] && T[i + 1] === T[i + 3] && !TWICE_OK.has(T[i]) && W[i + 2].s - W[i + 1].e < 0.5) add('repeat', i, i + 1);
  for (let i = 0; i + 1 < T.length; i++) if (T[i] && T[i] === T[i + 1] && !TWICE_OK.has(T[i]) && !/\d/.test(T[i]) && W[i + 1].s - W[i].e < 0.35 && !/[,.?!]$/.test(W[i].t)) add('repeat', i, i);
  for (let i = 1; i < W.length; i++) {
    const a = W[i - 1].e, b = W[i].s;
    if (b - a <= P.max || b - a > LONGEST || cuts.some((t) => t > a && t < b)) continue;
    // The words' stamps run up to 0.3 s off, so a pause is the silence itself, not the gap between two stamps.
    const q = silence(env, a, b);
    if (q && q.e - q.s > P.max) out.push({ kind: 'pause', ...q, to: i, text: '' });
    else if (b - a > 0.9 && talking(env, a + 0.3, b - 0.2) > 0.7) out.push({ kind: 'sound', s: a + 0.25, e: b - 0.15, to: i, text: '', maybe: true }); // something is heard here: a tool, an engine
  }
  return out.sort((a, b) => a.s - b.s).map((f, i) => ({ n: i + 1, ...f, s: r2(f.s), e: r2(f.e) }));
}

// The stretches to take out for these finds: from where the sound of the last kept word stops to where the next one
// starts, with a natural beat left in.
export function talkCuts(W, finds, env, cuts, total, pace = 'normal') {
  const P = PACE[pace] || PACE.normal, why = new Array(W.length).fill(null), gaps = new Map();
  for (const f of finds) if (f.from != null) for (let k = f.from; k <= f.to; k++) why[k] = f.kind; else gaps.set(f.to, f);
  const kept = W.map((_, i) => i).filter((i) => !why[i]), out = [];
  if (!kept.length) return [];
  // Before the first word and after the last, only the ums go, not the shot they are said over.
  const first = kept[0], last = kept.at(-1);
  if (first > 0) out.push({ s: Math.max(0, W[0].s - 0.1), e: startOf(env, W[first].s, W[first - 1].e), kind: why[0] });
  kept.slice(1).forEach((i, k) => {
    const p = kept[k], between = i - p > 1;
    if (!between && !gaps.has(i)) return;
    const gap = between ? null : gaps.get(i);
    let from = gap?.s, to = gap?.e;
    if (between) {
      // Word, um, word: each side ends in a silence when there is one, else at the seam nearest its stamp. A stamp can run on
      // over the silence and the um after its word, or a little into the next word.
      const us = W[p + 1].s, ue = W[i - 1].e, next = W[i].s, S = stills(env, W[p].s + 0.12, next);
      const hush = S.findLast((q) => q.s <= us + 0.15 && q.e < ue - 0.05 && (q.e > W[p].e - 0.05 || (q.e - q.s >= 0.1 && us - q.e < 0.7))), voice = Math.max(us, hush?.e ?? 0); // the silence before the um, and where the um is heard
      from = hush?.s ?? seam(env, W[p].e - 0.05, Math.max(W[p].e, Math.min(us + 0.3, ue)), Math.max(W[p].e, us));
      const on = Math.max(from, S.findLast((q) => q.e <= ue)?.e ?? 0) + 0.1; // past the start of the um's own voice
      to = Math.max(from + 0.02, S.findLast((q) => q.e > ue - 0.2 && q.s > voice + 0.08)?.e ?? seam(env, Math.min(Math.max(on, ue - 0.15), next), next + 0.03, next));
    }
    const beat = Math.min(/[.?!]$/.test(W[p].t) ? P.end : P.mid, Math.max(0, to - from));
    // The beat that stays is silence: next to an um that runs into its neighbors there is none to keep.
    let s = from + (gap ? beat * 0.6 : stillFor(env, from, 1, beat * 0.6)), e = to - (gap ? beat * 0.4 : stillFor(env, to, -1, beat * 0.4));
    if (between && e - s > LONGEST) { s = W[p + 1].s - 0.03; e = W[i - 1].e + 0.05; } // an um inside a long shot: only the um
    if (!between) {
      // A pause right beside a change of shot goes all the way to it: the bit left over would only flash by.
      const next = cuts.find((t) => t > e - 0.001 && t - e < 0.4), prev = cuts.findLast((t) => t < s + 0.001 && s - t < 0.4);
      if ((next && next > W[i].s + 0.05) || (prev && prev < W[p].e - 0.05)) return;
      if (next) e = next; if (prev) s = prev;
    }
    if (e - s < (between ? 0.1 : P.min)) return;
    out.push({ s: r2(s), e: r2(e), kind: between ? why[p + 1] : 'pause' });
  });
  if (last < W.length - 1) out.push({ s: endOf(env, W[last].e, W[last + 1].s), e: Math.min(total, W.at(-1).e + 0.1), kind: why.at(-1) });
  // A piece shorter than 0.4 s between two cuts flickers: the pause beside it stays in.
  for (let k = 1; k < out.length; k++) if (out[k].s - out[k - 1].e < 0.4) { const x = out[k].kind === 'pause' ? k : out[k - 1].kind === 'pause' ? k - 1 : -1; if (x >= 0) { out.splice(x, 1); k--; } }
  return out.filter((c) => c.e - c.s >= 0.08);
}

// wins without the stretches in `out`.
export function without(wins, out) {
  let list = wins.map((w) => ({ ...w }));
  for (const c of out) list = list.flatMap((w) => (c.e <= w.s || c.s >= w.e ? [w] : [{ ...w, e: c.s }, { ...w, s: c.e }].filter((x) => x.e - x.s >= 0.08)));
  return list;
}

// ---------- no chopped words ----------
// Every cut edge that lands in or against a word moves to where that word's sound really starts or stops. A word more
// than half outside stays out. Edges on a change of shot stay where they are.
export function wholeWords(wins, W, env, cuts, total) {
  const fixed = (t) => t <= 0.02 || t >= total - 0.02 || cuts.some((c) => Math.abs(c - t) < 0.06);
  return wins.map((w, k) => {
    let { s, e } = w;
    const inW = (t) => W.find((x) => x.s + 0.01 < t && t < x.e - 0.01), mid = (x) => (x.s + x.e) / 2;
    if (!fixed(e) && !wins.some((o) => o !== w && Math.abs(o.s - e) < 0.02)) {
      const hit = inW(e), i = hit ? W.indexOf(hit) : W.findLastIndex((x) => x.e <= e + 0.01);
      if (hit && mid(hit) >= e) e = Math.max(s + 0.1, startOf(env, hit.s, W[i - 1]?.e ?? 0));
      else if (i >= 0 && W[i].s >= s - 0.05) e = Math.max(e, endOf(env, W[i].e, W[i + 1]?.s ?? total));
      const nx = wins.filter((o) => o !== w && o.s >= w.e - 0.001).map((o) => o.s); // never into the next piece
      if (nx.length) e = Math.min(e, Math.max(w.e, Math.min(...nx)));
    }
    if (!fixed(s) && !wins.some((o) => o !== w && Math.abs(o.e - s) < 0.02)) {
      const hit = inW(s), i = hit ? W.indexOf(hit) : W.findIndex((x) => x.s >= s - 0.01);
      if (hit && mid(hit) < s) s = Math.min(e - 0.1, endOf(env, hit.e, W[i + 1]?.s ?? total));
      else if (i >= 0 && W[i].s < e) s = Math.min(s, startOf(env, W[i].s, W[i - 1]?.e ?? 0));
      const pv = wins.filter((o) => o !== w && o.e <= w.s + 0.001).map((o) => o.e);
      if (pv.length) s = Math.max(s, Math.min(w.s, Math.max(...pv)));
    }
    return { ...w, s: r2(s), e: r2(e) };
  });
}
// After all that, the cuts where a word is still sounding: [{ t (in the new video), word }].
export function clipped(wins, W, env, cuts, total) {
  const out = [];
  let t = 0;
  wins.forEach((w, k) => {
    const joined = wins[k + 1] && Math.abs(wins[k + 1].s - w.e) < 0.02;
    const x = W.findLast((q) => q.s < w.e && q.e > w.e - 0.12);
    if (!joined && x && !x.extra && !isFiller(x.t) && w.e < total - 0.05 && !cuts.some((c) => Math.abs(c - w.e) < 0.06)) {
      const peak = Math.max(...Array.from({ length: 30 }, (_, i) => at(env.lo, w.e - i / 100))), now = Math.max(at(env.lo, w.e - 0.01), at(env.lo, w.e + 0.01)), hiss = Math.max(at(env.hi, w.e - 0.01), at(env.hi, w.e + 0.01));
      if ((now > env.loRoom + 14 && now > peak - 12 && w.e < x.e + 0.02) || hiss > env.hiRoom + 27) out.push({ t: r2(t + w.e - w.s), word: x.t.replace(/[.,;:?!]+$/, '') });
    }
    t += w.e - w.s;
  });
  return out;
}
