// One picture file into another: a JPEG or PNG, smaller if asked. A Mac does it with its own sips. A PC does it with ffmpeg,
// which also opens HEIC photos from an iPhone, turns them the right way up, and keeps their colors.
//   q: JPEG quality, 1–100 · max: longest side · width: exact width · srgb: colors every screen and app shows the same
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path, { MAC, FFMPEG } from './platform.js';

const run = promisify(execFile);
const png = (f) => /\.png$/i.test(f);

export async function bySips(src, out, { q = 92, max, width, srgb } = {}) {
  await run('sips', ['-s', 'format', png(out) ? 'png' : 'jpeg', ...(png(out) ? [] : ['-s', 'formatOptions', String(q)]), ...(srgb ? ['-m', '/System/Library/ColorSync/Profiles/sRGB Profile.icc'] : []),
    ...(max ? ['-Z', String(max)] : []), ...(width ? ['--resampleWidth', String(width)] : []), src, '--out', out]);
}

// iPhone photos are in Display P3. Read as ordinary colors they look washed out, so their numbers are worked out again.
const P3 = Buffer.from('Display P3', 'utf16le').swap16();
const FROM_P3 = 'format=gbrp,zscale=pin=smpte432:tin=iec61966-2-1:min=gbr:rin=full:p=bt709:t=iec61966-2-1:m=gbr:r=full,format=gbrp,sidedata=mode=delete:type=ICC_PROFILE';
// A HEIC photo is kept in tiles, and ffmpeg can only put them together in a step of its own.
async function asOne(src, dir, work) {
  if (!/\.hei[cf]$/i.test(src)) return work(src);
  const tmp = path.join(dir, `.${process.pid}-${crypto.randomBytes(4).toString('hex')}.png`);
  try { await run(FFMPEG, ['-y', '-v', 'error', '-i', src, '-frames:v', '1', tmp]); return await work(tmp); } finally { fs.rmSync(tmp, { force: true }); }
}
export async function byFfmpeg(src, out, { q = 92, max, width } = {}) {
  await asOne(src, path.dirname(out), (one) => run(FFMPEG, ['-y', '-v', 'error', '-i', one, '-frames:v', '1', '-vf', [
    fs.readFileSync(src).includes(P3) && FROM_P3,
    max && `scale=${max}:${max}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`, width && `scale=${width}:-2:flags=lanczos`,
    png(out) ? 'format=rgb24' : 'format=yuvj420p'].filter(Boolean).join(','), ...(png(out) ? [] : ['-qmin', '1', '-q:v', q >= 90 ? '1' : q >= 80 ? '3' : '4']), out]));
}
export const convert = MAC ? bySips : byFfmpeg;

export async function sizeBySips(file) {
  const { stdout } = await run('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', file]);
  return { w: +stdout.match(/pixelWidth: (\d+)/)?.[1], h: +stdout.match(/pixelHeight: (\d+)/)?.[1] };
}
export const sizeByFfmpeg = (file) => asOne(file, path.dirname(file), async (one) => {
  const { stderr } = await run(FFMPEG, ['-hide_banner', '-nostdin', '-i', one, '-frames:v', '1', '-vf', 'showinfo', '-f', 'null', '-']);
  const [, w, h] = stderr.match(/ s:(\d+)x(\d+)/) || [];
  return { w: +w, h: +h };
});
export const sizeOf = MAC ? sizeBySips : sizeByFfmpeg;
