// Draw the slides: a carousel's (or photo post's) script becomes finished slides in the space's own look, drawn with
// scripts/slides, so the words stay editable (Edit text, Edit with Claude). A slide that needs the owner's picture
// shows a marked empty frame and the post can't be approved until it has one (slidePhoto in slidepages.js).
// Only ever fills a card that has no pictures, or replaces slides it drew itself; the last set can be put back.
// Nothing is approved, scheduled or posted. meta.drawn = { status, step, n, of, at, error, folder, look, prev }.
import path from './platform.js';
import { HOUSE } from './config.js';
import { getItem, listItems, updateItem, log } from './db.js';
import { cookLocked } from '../src/lib/platforms.js';
import { HARD } from './assist.js';
import { readFirst } from './swipe.js';
import { askClaude, lookOf, slidesOf, drawDeck, nameOf, FONTS, BLOCK_LIST } from './trendcopy.js';

// The house has HQ's black and blue (null = slide.css as it is; change the accent there). Another space keeps its own look
// from deck to deck.
const LOOKS = {
  [HOUSE]: null,
};
const lookFor = (slug) => (slug in LOOKS ? LOOKS[slug]
  : listItems().filter((i) => i.client === slug && i.meta?.drawn?.look).sort((a, b) => b.meta.drawn.at.localeCompare(a.meta.drawn.at))[0]?.meta.drawn.look);
const EARLY = ['idea', 'script', 'produce', 'review'];
const STEPS = ['Claude is laying out the slides', 'Drawing them'];
const busy = new Set();
let line = Promise.resolve(); // one at a time: Claude, then four browsers

const own = (item) => { const f = item.meta?.drawn?.folder; return item.media.every((m) => f && m.path?.startsWith(f + path.sep)); };
const mark = (id, patch) => { const cur = getItem(id); if (cur) updateItem(id, { meta: { ...cur.meta, drawn: { ...cur.meta?.drawn, ...patch } } }); };

function blocked(item) {
  if (!['carousel', 'post'].includes(item.kind)) return 'Only carousels and photo posts have slides to draw';
  if (!EARLY.includes(item.stage) || cookLocked(item)) return 'This post is already approved. Move it back to Review first';
  if (!own(item)) return 'This post already has its own pictures. Take them off first';
  return null;
}

function promptFor(item, look, note) {
  const slug = item.client, one = item.kind === 'post', docs = readFirst(slug);
  return [
    `You are in this HQ folder (a content calendar). Lay out the ${one ? 'picture' : 'slides'} for this Instagram ${one ? 'post' : 'carousel'} by ${nameOf(slug)}. HQ draws them at 1080x1350 from your answer.`,
    docs.length ? `First read ${docs.join(', ')} for the voice, the audience and the rules.` : '',
    HARD[slug] ? `Hard rules, always:\n${HARD[slug].map((r) => `- ${r}`).join('\n')}` : '',
    `The post:\nTitle: ${item.title}\nHook: ${item.hook || ''}\nScript:\n"""\n${String(item.script).slice(0, 6000)}\n"""${item.meta?.ending ? `\nLast line: ${item.meta.ending}` : ''}`,
    'The script is the source. Put its slides on the slides, in its order, in its words: shorten a line so it reads in two seconds, never add a fact, a number, a name or a promise that isn\'t in it. Lines that are notes to the owner (DRAFT OUTLINE, NO FILMING, FILMED ON, how it should look, reminders) are not slide text.',
    note ? `The owner's note for this version, which comes first: ${note}` : '',
    look === null ? 'The look is fixed: black, white and red. "label" is a small line at the top, the same 2 to 4 words on every slide.'
      : look ? 'The look is fixed: short bold lines on small white boxes over a photo. Leave "label" empty.'
        : `Choose a look that fits this brand's profile: "look": { "font" and "body" one of ${FONTS.join(', ')}, "weight" 400 to 900, "caps": false, "bg", "ink", "soft", "accent", "on" as hex colors with strong contrast, "align": "left|center|right", "valign": "top|center|bottom", "text": "plain|outline|box", "chrome": true }. "label" is a small line at the top, or empty.`,
    `"slides": ${one ? 'exactly one' : '2 to 10'}, each { "label": "", "blocks": [["type", "text", true?], …], "photo": null }. Block types and their size in px: ${BLOCK_LIST}. num = a small number above a heading ("01"), big = one huge number, h1 = the cover line, h2 = a slide's heading, sub or lead = the smaller line under it, save = "Save this.", dm = a line like "DM me *WORD*", bubble = a text message to copy with [blanks], note = small print. One idea per slide: a heading of up to 9 words and at most one smaller line of up to 16. true after a heading puts the accent line under it. *stars* around one or two words make them the accent color. Break a cover line with \\n where it reads best.`,
    look === null ? '"photo" stays null unless the script itself asks for a picture on that slide.'
      : 'When the script calls for a picture or shows something real (a person, a product, a tool, a place), give that slide "photo": { "want": "exactly what the owner should photograph: what, where, the angle", "place": "full", "after": 1, "shade": 0 }. The owner adds it later; never describe a picture as if it exists.',
    'No em or en dashes, no emoji, no hashtags on the slides.',
    `Reply with ONLY this JSON object, no fences:\n${JSON.stringify({ ...(look === undefined ? { look: {} } : {}), slides: [{ label: '', blocks: [['h1', 'Cover line', true], ['sub', 'One smaller line']], photo: null }] })}`,
  ].filter(Boolean).join('\n\n');
}

export function drawSlides(id, { note = '' } = {}) {
  const item = getItem(id);
  if (!item) return null;
  if (busy.has(id)) return item;
  const no = blocked(item) || (!String(item.script || '').trim() && 'Write the script first. The slides follow it.');
  if (no) return { error: no };
  busy.add(id);
  mark(id, { status: 'running', step: STEPS[0], n: 1, of: 2, at: new Date().toISOString(), error: null });
  line = line.then(() => run(id, String(note || '').trim().slice(0, 1000))).catch((e) => {
    const cur = getItem(id), error = String(e.message || e).slice(0, 300);
    mark(id, { status: 'error', error, at: new Date().toISOString() });
    if (cur) log('system', 'failed', `Drawing the slides failed for “${cur.title}”: ${error.slice(0, 200)}`, id);
  }).finally(() => busy.delete(id));
  return getItem(id);
}

async function run(id, note) {
  const item = getItem(id);
  if (!item) return;
  const look = lookFor(item.client), j = await askClaude(promptFor(item, look, note));
  const l = look === undefined ? lookOf(j.look) : look;
  const slides = slidesOf(j.slides, item.kind, l === null || l.chrome);
  mark(id, { step: STEPS[1], n: 2 });
  const { folder, media, wanted } = await drawDeck(id, item.client, l, slides);
  const cur = getItem(id);
  if (!cur) return;
  const no = blocked(cur); // approved, or pictures added, while Claude worked: the owner's own wins
  if (no) throw new Error(no);
  updateItem(id, { media, meta: { ...cur.meta, photoWanted: wanted, slideFrom: undefined,
    drawn: { status: 'done', at: new Date().toISOString(), folder, look: l, prev: { media: cur.media, photoWanted: cur.meta?.photoWanted, slideFrom: cur.meta?.slideFrom, folder: cur.meta?.drawn?.folder } } } });
  log('claude', 'made', `Drew ${media.length} ${media.length === 1 ? 'slide' : 'slides'} for “${cur.title}”${Object.keys(wanted).length ? `, ${Object.keys(wanted).length} waiting for a photo` : ''}`, id);
}

// Back to what the card had before the last drawing: the version before it, or no slides at all. The files stay on disk.
export function undoDraw(id) {
  const item = getItem(id), p = item?.meta?.drawn?.prev;
  if (!item) return null;
  if (busy.has(id)) return { error: 'Claude is still drawing this one' };
  if (!p) return { error: 'There is nothing to put back' };
  const no = blocked(item);
  if (no) return { error: no };
  log('owner', 'edited', p.media.length ? `Put the last slides back on “${item.title}”` : `Took the drawn slides off “${item.title}”`, id);
  return updateItem(id, { media: p.media, meta: { ...item.meta, photoWanted: p.photoWanted, slideFrom: p.slideFrom, drawn: p.media.length ? { ...item.meta.drawn, status: 'done', folder: p.folder, prev: { media: [] } } : undefined } });
}

// A drawing cut off by a restart will never finish: say so instead of spinning forever.
for (const i of listItems().filter((x) => x.meta?.drawn?.status === 'running')) mark(i.id, { status: 'error', error: 'HQ restarted while Claude was drawing. Try again.' });
