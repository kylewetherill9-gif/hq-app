// Color for a reel: named looks (film stocks, golden hour, moody…) and plain corrections (brighter, warmer…), both baked
// into one 33-point color table (.cube) that ffmpeg's lut3d applies. Skin is held back from the stronger looks.
// The looks' math is ported from claude-video-editing-skills by Viprasol (MIT, see third-party/NOTICE.md).
import fs from 'node:fs';

const N = 33;
const clip = (x) => Math.min(1, Math.max(0, x));
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const sat = (c, s) => { const l = luma(c); return c.map((x) => l + (x - l) * s); };
const curve = (x0, k, p = 0.5) => { const x = clip(x0), lo = x < p, t = lo ? x / p : (x - p) / (1 - p); return x + ((lo ? -Math.sin(Math.PI * t) * p : Math.sin(Math.PI * t) * (1 - p)) * k) / Math.PI; }; // the original subtracts here, which flattens the picture instead
const scurve = (c, k, p) => c.map((x) => curve(x, k, p)); // k over 0: more contrast
const levels = (c, black = 0, white = 1, gamma = 1) => c.map((x) => black + (white - black) * clip(x) ** gamma);
const shoulder = (c, start = 0.8, k = 0.6) => c.map((v) => { const x = clip(v), u = Math.max(x - start, 0); return x - (k * u * u) / (2 * (1 - start)); });
const tone = (c, sh = [0, 0, 0], hi = [0, 0, 0]) => { const l = clip(luma(c)), ws = (1 - l) ** 2, wh = l ** 2; return c.map((x, i) => x + ws * sh[i] + wh * hi[i]); };
const wb = (c, warm = 0, tint = 0) => [c[0] * (1 + warm), c[1] * (1 + tint), c[2] * (1 - warm)];
function hsv(c0) {
  const [r, g, b] = c0.map(clip), mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
  const h = d < 1e-9 ? 0 : mx === r ? (((g - b) / d) % 6 + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, mx > 1e-9 ? d / mx : 0, mx];
}
function rgb([h0, s0, v]) {
  const h = (((h0 % 360) + 360) % 360) / 60, s = clip(s0), i = Math.floor(h) % 6, f = h - Math.floor(h);
  const p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
  return [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i];
}
const near = (h, center, width) => { const x = clip(1 - Math.abs(((((h - center + 180) % 360) + 360) % 360) - 180) / width); return x * x * (3 - 2 * x); };
const hue = (c, center, width, shift = 0, s = 1, v = 1) => { const a = hsv(c), w = near(a[0], center, width) * clip(a[1] * 4); return rgb([a[0] + shift * w, a[1] * (1 + (s - 1) * w), a[2] * (1 + (v - 1) * w)]); };
const skin = (c) => { const [h, s, v] = hsv(c); return near(h, 22, 30) * clip((s - 0.08) / 0.1) * clip((0.78 - s) / 0.15) * clip((v - 0.12) / 0.15); };
const overlay = (a, b) => (a < 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b));

// name: [the look, how much skin is held back, what it is called on screen, when it fits]
export const LOOKS = {
  'golden-hour': [(c) => sat(scurve(tone(wb(c, 0.07), [0.01, 0, -0.01], [0.06, 0.03, -0.04]), 0.1), 1.1), 0.3, 'Golden hour', 'warm low sun on daylight footage'],
  sunset: [(c) => sat(scurve(tone(c, [0.03, -0.01, 0.04], [0.08, 0.02, -0.04]), 0.15), 1.2), 0.3, 'Sunset', 'stronger, warm and pink'],
  'movie-print': [(c) => levels(sat(shoulder(tone(scurve(c, 0.38, 0.45), [-0.025, 0.004, 0.022], [0.035, 0.012, -0.035]), 0.8), 1.02), 0.012, 0.98), 0.25, 'Movie print', 'cinema contrast'],
  'teal-orange': [(c) => scurve(tone(hue(hue(hue(c, 200, 70, -15, 1.1), 120, 45, 45, 0.7), 30, 30, 0, 1.15), [-0.03, 0.01, 0.03], [0.04, 0.01, -0.03]), 0.2), 0.7, 'Teal and orange', 'action movie'],
  'soft-film': [(c) => sat(tone(scurve(shoulder(levels(c, 0.03, 0.97), 0.75), -0.08), [-0.012, 0.008, 0.016], [0.03, 0.015, -0.02]), 0.9), 0.3, 'Soft film', 'gentle, good on faces'],
  kodachrome: [(c) => hue(hue(hue(sat(wb(scurve(c, 0.35, 0.47), 0.02), 1.2), 0, 25, 0, 1.15), 220, 40, 0, 1.15, 0.92), 110, 40, -8, 0.95, 0.9), 0.35, 'Kodachrome', 'rich old slide film'],
  vivid: [(c) => tone(hue(sat(scurve(c, 0.35), 1.45), 120, 50, 0, 1.15, 0.95), [0.01, -0.01, 0.02]), 0.5, 'Vivid', 'dirt, trees and sky pop'],
  moody: [(c) => sat(tone(scurve(levels(c, 0.03, 0.97, 1.18), 0.25), [-0.02, 0.01, 0.025]), 0.7), 0.4, 'Moody', 'dark and muted'],
  gritty: [(c) => { const l = luma(c); return sat(scurve(c.map((x) => overlay(x, l) * 0.6 + x * 0.4), 0.3), 0.45); }, 0, 'Gritty', 'hard contrast, little color'],
  'cool-dusk': [(c) => sat(levels(tone(wb(c, -0.08), [-0.01, 0, 0.05], [0.02, 0, 0.03]), 0, 1, 1.08), 0.95), 0.3, 'Cool dusk', 'blue and calm'],
  'vintage-70s': [(c) => sat(tone(levels(hue(wb(c, 0.05), 110, 50, -18, 0.8), 0.05, 0.95), [0.02, 0.01, -0.01], [0.02, 0.015, -0.02]), 0.85), 0.3, 'Vintage 70s', 'faded and warm'],
  camcorder: [(c) => sat(scurve(wb(levels(c, 0.04, 1).map((x) => x * 1.06), -0.015, 0.01), -0.05), 1.15), 0.2, '90s camcorder', 'home video'],
  dreamy: [(c) => sat(tone(scurve(levels(c, 0.06, 0.98), -0.12), [0, 0, 0], [0.03, 0, 0.02]), 0.85), 0.3, 'Dreamy', 'soft and light'],
  clean: [(c) => sat(scurve(levels(c, 0, 1, 0.95), 0.15), 1.08), 0.3, 'Clean', 'bright and neutral, for tips and products'],
  natural: [(c) => sat(wb(scurve(c, 0.08), 0.01), 0.95), 0.3, 'Natural', 'barely there'],
};

// g = { look, strength 0-1, bright (stops), contrast -1..1, color (1 = as filmed, 0 = black and white), warm -1..1 }
export function gradeOf(g) {
  const L = LOOKS[g.look], k = g.strength ?? 0.8;
  const { bright = 0, contrast = 0, color = 1, warm = 0 } = g;
  return (c0) => {
    let c = c0;
    if (bright) { const f = 2 ** bright; c = c.map((x) => { const y = (clip(x) ** 2.2 * f) ** (1 / 2.2); return bright > 0 && y > 0.8 ? 0.8 + 0.2 * (1 - Math.exp(-(y - 0.8) / 0.2)) / (1 - Math.exp(-(f ** (1 / 2.2) - 0.8) / 0.2)) : y; }); } // whites roll off, never clip
    if (warm) c = wb(c, warm * 0.12);
    if (contrast) c = scurve(c, contrast * 0.8);
    if (color !== 1) c = sat(c, color);
    c = c.map(clip);
    if (L) { const made = L[0](c).map(clip), w = L[1] * skin(c); c = c.map((x, i) => x + (made[i] * (1 - w) + x * w - x) * k); }
    return c.map(clip);
  };
}
export function writeCube(file, g) {
  const f = gradeOf(g), out = [`LUT_3D_SIZE ${N}`];
  for (let b = 0; b < N; b++) for (let gr = 0; gr < N; gr++) for (let r = 0; r < N; r++) out.push(f([r / (N - 1), gr / (N - 1), b / (N - 1)]).map((x) => x.toFixed(5)).join(' '));
  fs.writeFileSync(file, `${out.join('\n')}\n`);
}
export function gradeSaid(g) {
  const bits = [];
  if (LOOKS[g.look]) bits.push(`${LOOKS[g.look][2]} look at ${Math.round((g.strength ?? 0.8) * 100)}%`);
  if (g.bright) bits.push(g.bright > 0 ? 'brighter' : 'darker');
  if (g.contrast) bits.push(g.contrast > 0 ? 'more contrast' : 'softer contrast');
  if (g.color != null && g.color !== 1) bits.push(g.color === 0 ? 'black and white' : g.color > 1 ? 'stronger color' : 'less color');
  if (g.warm) bits.push(g.warm > 0 ? 'warmer' : 'cooler');
  return bits.join(', ');
}
