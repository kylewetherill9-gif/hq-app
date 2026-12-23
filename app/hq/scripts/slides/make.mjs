// Makes a carousel's slides editable in HQ: writes one page per slide into <card folder>/_pages/ from a slides.json.
//   node scripts/slides/make.mjs <folder with slide-1.png…> <slides.json>
// slides.json = { handle, look?, slides: [{ label, blocks: [[type, text, rule?], …], photo? }] }; types: num, big, h1, h2,
// save, dm, sub, lead, bubble, note (slide.css). true after the text puts the colored line under it. The pictures themselves
// are not touched.
// Without a look the slides are black and blue. With one (server/trendcopy.js, a copied trending post) they take
// that post's colors, letters and layout: { font, body, bodyCaps, spacing, bg, ink, soft, accent, align, valign, caps, weight, text, size, chrome,
// sheet: { color, tape, tilt, radius } }.
// photo = { want, place: full|top|bottom|middle, after, shade, file? }: a slide that needs the owner's picture shows a marked empty frame until it has one.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const here = import.meta.dirname;

export const pageHtml = (S, title) => `<!doctype html>\n<html data-plain>\n<meta charset="utf-8">\n<title>${title}</title>\n<link rel="stylesheet" href="slide.css">\n<body>\n<script>window.SLIDE = ${JSON.stringify(S).replace(/</g, '\\u003c')};</script>\n<script src="slide.js"></script>\n`;

export function makePages(dir, { handle, look = null, slides }) {
  const out = path.join(dir, '_pages');
  fs.mkdirSync(out, { recursive: true });
  for (const f of ['slide.css', 'slide.js']) fs.copyFileSync(path.join(here, f), path.join(out, f));
  const font = [path.join(here, 'Inter.woff2'), path.join(here, '../../data/fonts/Inter.woff2')].find((f) => fs.existsSync(f));
  if (font) fs.copyFileSync(font, path.join(out, 'Inter.woff2')); // without it the slides use the Mac's own letters
  fs.writeFileSync(path.join(out, 'slides.json'), JSON.stringify({ handle, ...(look ? { look } : {}), slides }, null, 1));
  slides.forEach((s, i) => {
    const S = { ...s, ...(look ? { look } : {}), handle, page: slides.length < 2 ? '' : i ? `${i + 1} / ${slides.length}` : 'Swipe →' };
    fs.writeFileSync(path.join(out, `slide-${i + 1}.html`), pageHtml(S, i + 1));
  });
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [dir, json] = process.argv.slice(2);
  const spec = JSON.parse(fs.readFileSync(json, 'utf8'));
  console.log(`${spec.slides.length} pages in ${makePages(dir, spec)}`);
}
