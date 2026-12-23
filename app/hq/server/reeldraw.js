// Things drawn on a reel, as .ass events for server/reelrecipe.js: a number that counts up, a hand-drawn circle or arrow,
// a name tag. r.draw = [{ type, start, end, … }], times in seconds of the finished video.
//   count  { to, from, before, after, text, y, size, accent }      circle { x, y, w, h, text, accent }
//   arrow  { x, y (the tip), side, text, accent }                  name   { text, sub, y, accent }
// x, y, w and h of a circle or arrow are 0 to 1 of the picture, before any zoom, as seen at `pin`. `where` (reelfx.js follow)
// says where the thing goes from there, so they stay on it.
// Shapes and timing follow HyperFrames' count-up, hw-callout-circle, hw-arrow and lower-third by HeyGen (Apache 2.0, see
// third-party/NOTICE.md), redrawn here for libass: no browser, no extra step.
const F = 30;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const hash = (n, seed) => { const x = Math.sin(n * 127.1 + seed * 311.7) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; };
const inOut = (p) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);
const out3 = (p) => 1 - (1 - p) ** 3;

// A pen line through these points as a filled shape: a little thicker mid-stroke, round at both ends.
function pen(pts, width) {
  if (pts.length < 2) return '';
  const L = [], R = [], n = pts.length;
  const dir = (i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; };
  pts.forEach(([x, y], i) => { const [dx, dy] = dir(i), h = (width / 2) * (0.82 + 0.3 * Math.sin((Math.PI * i) / (n - 1))); L.push([x - dy * h, y + dx * h]); R.push([x + dy * h, y - dx * h]); });
  const cap = (i, from) => { const [x, y] = pts[i], h = (width / 2) * 0.82; return Array.from({ length: 5 }, (_, k) => { const a = from - (Math.PI * (k + 1)) / 6; return [x + Math.cos(a) * h, y + Math.sin(a) * h]; }); };
  const [ex, ey] = dir(n - 1), [sx, sy] = dir(0);
  const ring = [...L, ...cap(n - 1, Math.atan2(ex, -ey)), ...R.reverse(), ...cap(0, Math.atan2(-sx, sy))];
  const q = ([x, y]) => `${Math.round(x * 8)} ${Math.round(y * 8)}`; // \p4: eighths of a pixel
  return `m ${q(ring[0])} l ${ring.slice(1).map(q).join(' ')}`;
}
function ring(cx, cy, rx, ry, seed, pose) {
  const N = 72, from = -2.3, turn = Math.PI * 2 * 1.07, K = 14;
  const wob = (a) => { const u = (((a / (Math.PI * 2)) % 1) + 1) % 1 * K, i = Math.floor(u), f = (1 - Math.cos((u - i) * Math.PI)) / 2, h = (k) => hash((k % K) * 13 + 5, seed) * 0.03 + hash((k % K) * 7 + 3, seed + 10 + pose) * 0.007; return h(i) * (1 - f) + h(i + 1) * f; };
  return Array.from({ length: N + 1 }, (_, i) => { const u = i / N, a = from + turn * u, k = 1 + wob(a) + (u - 0.5) * 0.07; return [cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]; });
}
function swoop([x0, y0], [x1, y1], seed, pose) {
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1, bend = L * 0.24 * (dx >= 0 ? -1 : 1), nx = (-dy / L) * bend, ny = (dx / L) * bend, j = (n) => hash(n, seed + pose * 3) * 3;
  const c1 = [x0 + dx * 0.3 + nx + j(5), y0 + dy * 0.3 + ny + j(6)], c2 = [x0 + dx * 0.72 + nx * 0.8 + j(7), y0 + dy * 0.72 + ny * 0.8 + j(8)];
  return Array.from({ length: 31 }, (_, i) => { const t = i / 30, u = 1 - t; return [0, 1].map((k) => u ** 3 * [x0, y0][k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t ** 3 * [x1, y1][k]); });
}

// T = { wide, color, time, pop } from reelrecipe.js. Returns { styles, under, over }: `under` moves with the zooms.
export function drawn(r, total, T, where = []) {
  const { w, h } = r.size, k = Math.min(w, h) / 1080, styles = [], under = [], over = [];
  (r.draw || []).forEach((d, i) => {
    const go = where[i], s = go ? go.s : d.start, e = Math.min((go ? go.e : d.end) ?? total, total), main = T.color(d.accent, 'orange'), frames = Math.round((e - s) * F);
    if (frames < 4) return;
    const line = (list, a, b, style, body) => { if (b - a > 0.004) list.push(`Dialogue: 2,${T.time(a)},${T.time(b)},${style},,0,0,0,,${body}`); };
    const at = (f) => s + f / F;
    const label = (list, style, x, y, text, a) => line(list, a, e, style, `{\\an5\\pos(${Math.round(x)},${Math.round(y)})${T.pop}\\fad(0,150)}${T.clean(text)}`);
    if (d.type === 'circle' || d.type === 'arrow') {
      const thick = 13 * k, size = Math.round(84 * k), seed = 4 + i;
      styles.push(`Style: D${i},Poppins,20,&H00${main},&H00${main},&H00000000,&H78000000,0,0,0,0,100,100,0,0,1,${(3.5 * k).toFixed(1)},${(3 * k).toFixed(1)},7,0,0,0,1`,
        `Style: DL${i},Poppins,${size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,${Math.round(7 * k)},${Math.round(5 * k)},5,0,0,0,1`);
      const tip = [d.x * w, d.y * h], half = T.wide(d.text || '', size) / 2;
      let shapes, place, drawF;
      if (d.type === 'circle') {
        const rx = Math.max(46 * k, (d.w * w) / 2), ry = Math.max(46 * k, (d.h * h) / 2);
        shapes = (p, pose) => [pen(ring(tip[0], tip[1], rx, ry, seed, pose).slice(0, Math.max(2, Math.round(73 * p))), thick)];
        place = [tip[0], tip[1] - ry - size * 0.75 > h * 0.14 ? tip[1] - ry - size * 0.75 : tip[1] + ry + size * 0.75];
        drawF = 16;
      } else {
        const side = ['left', 'right', 'above', 'below'].includes(d.side) ? d.side : d.x > 0.5 ? 'left' : 'right', reach = 300 * k;
        const off = { left: [-1, -0.45], right: [1, -0.45], above: [0.25, -1], below: [-0.25, 1] }[side], tail = [clamp(tip[0] + off[0] * reach, 60 * k, w - 60 * k), clamp(tip[1] + off[1] * reach, 60 * k, h - 60 * k)];
        const L = Math.hypot(tail[0] - tip[0], tail[1] - tip[1]) || 1, end = [tip[0] + ((tail[0] - tip[0]) / L) * 16 * k, tip[1] + ((tail[1] - tip[1]) / L) * 16 * k];
        shapes = (p, pose) => {
          const line0 = swoop(tail, end, seed, pose), q = Math.min(1, p / 0.75), [a, b] = [line0[27], line0[30]], ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
          const head = p > 0.75 ? [0.52, -0.52].map((x) => { const l = 62 * k * Math.min(1, (p - 0.75) / 0.25), z = ang + Math.PI + x; return pen([0, 0.5, 1].map((u) => [b[0] + Math.cos(z) * l * u, b[1] + Math.sin(z) * l * u]), thick); }) : [];
          return [pen(line0.slice(0, Math.max(2, Math.round(31 * q))), thick), ...head];
        };
        place = [tail[0], tail[1] + (off[1] <= 0 ? -1 : 1) * size * 0.62];
        drawF = 15;
      }
      const by = (f) => { const p = go?.path[Math.min(Math.max(0, f), go.path.length - 1)]; return p ? [(p[0] - d.x) * w, (p[1] - d.y) * h] : [0, 0]; };
      const put = (a, b, p, pose, extra = '', f = 0) => { const [dx, dy] = by(f); for (const m of shapes(p, pose)) line(under, a, b, `D${i}`, `{\\an7\\pos(${dx.toFixed(1)},${dy.toFixed(1)})\\p4${extra}}${m}`); };
      const dim = (f) => (frames - f <= 5 ? `\\alpha&H${Math.round(255 * (1 - (frames - f) / 6)).toString(16).padStart(2, '0')}&` : '');
      drawF = Math.max(2, Math.min(drawF, frames - 2, Math.round(frames * 0.45)));
      for (let f = 0; f < drawF; f++) put(at(f), at(f + 1), inOut((f + 1) / drawF), 0, '', f);
      // Held, it breathes a little, the way a drawing redrawn by hand does.
      if (go) for (let f = drawF; f < frames; f++) put(at(f), f + 1 >= frames ? e : at(f + 1), 1, Math.floor((f - drawF) / 5 + 1) % 3, dim(f), f);
      else for (let f = drawF, pose = 1; f < frames; f += 5, pose = (pose + 1) % 3) put(at(f), f + 5 >= frames ? e : at(f + 5), 1, pose, f + 5 >= frames ? '\\fad(0,150)' : '');
      if (d.text) { const y = place[1], right = y > h * 0.4375 ? 910 * k : w - 60 * k; const px = (x) => clamp(x, 60 * k + half, Math.max(60 * k + half, right - half));
        if (!go) label(under, `DL${i}`, px(place[0]), y, d.text, at(drawF - 3));
        else for (let f = Math.max(0, drawF - 3), n = 0; f < frames; f++, n++) { const [dx, dy] = by(f), z = [82, 98, 106, 103][n] || 100; line(under, at(f), f + 1 >= frames ? e : at(f + 1), `DL${i}`, `{\\an5\\pos(${px(place[0] + dx).toFixed(1)},${(y + dy).toFixed(1)})\\fscx${z}\\fscy${z}${dim(f)}}${T.clean(d.text)}`); }
      }
    } else if (d.type === 'count') {
      const plain = String(d.to).replace(/,/g, ''), dec = (plain.split('.')[1] || '').length, commas = /,/.test(String(d.to)) || Math.abs(+plain) >= 10000, from = Number(String(d.from ?? 0).replace(/,/g, '')) || 0;
      const show = (v) => { const [a, b] = Math.abs(v).toFixed(dec).split('.'); return `${v < 0 ? '-' : ''}${commas ? a.replace(/\B(?=(\d{3})+$)/g, ',') : a}${b ? `.${b}` : ''}`; };
      const long = (d.after || '').trim().length > 3, tail = long ? '' : d.after || '', under2 = [long ? d.after.trim() : '', d.text || ''].filter(Boolean).join(' ');
      // Digits sit in equal cells so the number doesn't wobble while it runs.
      const cell = T.wide('4', 1), cells = (str, z) => [...str].map((ch) => [ch, /\d/.test(ch) ? cell * z : T.wide(ch, z), z]);
      const row = (v, z) => [...cells(d.before || '', z * 0.62), ...cells(show(v), z), ...cells(tail, z * 0.55)];
      let size = Math.round((d.size || 400) * k);
      const span = (z) => row(+plain, z).reduce((a, c) => a + c[1], 0);
      size = Math.min(size, Math.floor((size * 800 * k) / span(size)) || size);
      const small = Math.min(Math.round(size * 0.36), Math.floor((Math.round(size * 0.36) * 740 * k) / (T.wide(under2, Math.round(size * 0.36)) || 1)));
      styles.push(`Style: D${i},Poppins,${size},&H00${main},&H00${main},&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,${Math.round(11 * k)},${Math.round(8 * k)},2,0,0,0,1`,
        `Style: DL${i},Poppins,${small},&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,${Math.round(7 * k)},${Math.round(5 * k)},5,0,0,0,1`);
      const cy = (d.y / 1920) * h, base = cy + size * 0.2; // where the digits stand
      const put = (a, b, v, scale = 1, alpha = 0, extra = '') => {
        const z = size * scale, R = row(v, z);
        let x = w / 2 - R.reduce((q, c) => q + c[1], 0) / 2;
        for (const [ch, width, zz] of R) { if (ch !== ' ') line(over, a, b, `D${i}`, `{\\an2\\pos(${(x + width / 2).toFixed(1)},${(base + zz * 0.356 + (size * (scale - 1)) * 0.2).toFixed(1)})\\fs${zz.toFixed(1)}${alpha ? `\\alpha&H${Math.round(alpha * 255).toString(16).padStart(2, '0')}&` : ''}${extra}}${T.clean(ch)}`); x += width; }
      };
      const run = Math.max(2, Math.min(Math.round(1.5 * F), Math.round(frames * 0.65))), land = Math.min(10, Math.max(0, frames - run - 2));
      for (let f = 0; f < run; f++) { const a = Math.min(1, (f + 1) / 8); put(at(f), at(f + 1), from + (+plain - from) * ((1 - Math.cos((Math.PI * f) / (run - 1))) / 2), 0.9 + 0.1 * out3(a), 1 - a); }
      for (let f = 0; f < land; f++) { const u = (f + 1) / land; put(at(run + f), at(run + f + 1), +plain, 1 + 0.08 * Math.sin(Math.PI * Math.min(1, u))); }
      put(at(run + land), e, +plain, 1, 0, '\\fad(0,150)');
      if (under2) label(over, `DL${i}`, w / 2, base + small * 0.85, under2, at(6));
    } else if (d.type === 'name') {
      const size = Math.round(96 * k), small = Math.round(62 * k), x = Math.round(96 * k), y = Math.round((d.y / 1920) * h), fits = (t, z) => Math.min(z, Math.floor((z * 740 * k) / (T.wide(t, z) || 1)));
      styles.push(`Style: D${i},Poppins,${fits(d.text, size)},&H00FFFFFF,&H00FFFFFF,&H00141414,&H00${main},-1,0,0,0,100,100,0,0,3,${Math.round(16 * k)},${Math.round(9 * k)},7,0,0,0,1`,
        `Style: DL${i},Poppins,${fits(d.sub || '', small)},&H00141414,&H00141414,&H00${main},&H00${main},-1,0,0,0,100,100,0,0,3,${Math.round(12 * k)},0,7,0,0,0,1`);
      const rows = [[`D${i}`, d.text, y, 0], ...(d.sub ? [[`DL${i}`, d.sub, y + size + Math.round(42 * k), 3]] : [])];
      for (const [style, text, top, wait] of rows) {
        const far = w * 0.95, inF = Math.min(10, frames - wait - 2);
        for (let f = 0; f < inF; f++) line(over, at(wait + f), at(wait + f + 1), style, `{\\pos(${Math.round(x - far * (1 - out3((f + 1) / inF)))},${top})}${T.clean(text)}`);
        line(over, at(wait + inF), e, style, `{\\pos(${x},${top})\\fad(0,150)}${T.clean(text)}`);
      }
    }
  });
  return { styles, under, over };
}
