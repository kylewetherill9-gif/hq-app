// What each platform wants from one piece of content (2025-2026 docs and best practice). The Scripts hub shows these
// as counters and checks, and Claude's repurpose ask (server/assist.js, kind "platforms") gets them as its brief.
// limit = hard character limit (in platforms.js); fold = characters shown before "more"; tags = [max, best].
// A platform's own version lives in item.captions[p] (the words posted) and item.meta.variants[p] (title, hashtags,
// a script of its own). Neither one is required: without them the post uses the master script and the shared hashtags.
import { PLATFORM, countFor } from './platforms.js';

export const RULES = {
  instagram: { fold: 125, tags: [5, 3], video: 'Reels up to 20 min, but over 3 min isn’t shown to non-followers; 90 s-3 min reached most (Buffer, Nov 2026)', ratio: '9:16 Reels, 4:5 feed and carousels (up to 20 slides)',
    hook: 'Win the first 1-3 s: the spoken line, the words on screen and the picture all say the hook at once.',
    link: 'Links in captions don’t click: use “comment WORD” for a DM, or the link in bio.',
    cta: 'One ask: save, send to a friend, comment a keyword, or follow.',
    notes: 'Instagram caps hashtags at 5 (rolling out since Dec 2025); 3 is plenty. Keywords in the caption help search more than hashtags. Carousels: slide 1 is the hook, the last slide asks.' },
  facebook: { fold: 477, tags: [3, 1], video: 'Every Facebook video is a Reel now, any length', ratio: '9:16 Reels, 4:5 or 1:1 feed',
    hook: 'First line is a full thought that makes them tap “See more”.',
    link: 'Links work and preview; a link in a Page post can lower its reach.',
    cta: 'Ask a question people can answer in a word or two.',
    notes: 'Warmer, more local and conversational than Instagram. 1-3 short paragraphs, 0-3 hashtags.' },
  tiktok: { fold: 100, tags: [5, 4], video: 'Up to 10 min in the app; 31-60 s gets the most engagement', ratio: '9:16',
    hook: 'Hook in the first 3 s, spoken and on screen. Start mid-action, no intro, and say the search words out loud.',
    link: 'No links in captions: point to the link in bio.',
    cta: 'A comment prompt or “follow for part 2”.',
    notes: 'TikTok caps hashtags at 5. The caption is search text: name the topic in plain words, no #fyp. 2,200 characters when posted through an app.' },
  youtube: { fold: 150, tags: [15, 3], title: 100, titleFold: 60, video: 'Shorts up to 3 min; long videos 8-15 min', ratio: '9:16 Shorts, 16:9 long',
    hook: 'Shorts: the payoff promise in 0-2 s, made to loop. Long: no intro, the result in the first 10 s, the stakes and the plan by 30 s.',
    link: 'Links work in a long video’s description: put the main one in the first line.',
    cta: 'Ask to subscribe after the first payoff, not at the start; end screen in the last 5-20 s.',
    notes: 'Title up to 100 characters, the first ~60 show. The first ~150 characters of the description show in search. Chapters: start at 0:00, at least 3, each at least 10 s. 3 hashtags show above the title.' },
  linkedin: { fold: 210, tags: [5, 3], video: 'Up to 15 min; 30-90 s does best', ratio: '1:1 or 4:5; documents as PDF carousels (8-12 slides)',
    hook: 'First line under 140 characters (that is what phones show), standing alone: a specific claim, a number or a tension.',
    link: 'A link in the post body may cost reach: try the first comment.',
    cta: 'Ask for a specific opinion or experience in the comments.',
    notes: 'Short lines with white space. Story, then the lesson, then a question. 800-1,500 characters reads well. 0-3 hashtags at the end.' },
  linkedin_page: { fold: 210, tags: [5, 3], video: 'Up to 15 min; 30-90 s does best', ratio: '1:1 or 4:5',
    hook: 'First line under 140 characters that names the reader’s problem.',
    link: 'A link in the body may cost reach: try the first comment.',
    cta: 'Point to the next step: the guide, the call, the DM.',
    notes: 'Company voice: “we”, or the owner by name. Shorter than a personal post. 0-3 hashtags.' },
  x: { fold: 280, tags: [2, 1], video: 'Up to 2 min 20 s', ratio: '16:9 or 1:1',
    hook: 'The first post must stand alone: one sharp line, then the payoff.',
    link: 'Link posts get less reach: put the link in a reply.',
    cta: 'A reply prompt, or “more in the thread”.',
    notes: '280 characters (a link counts as 23). A longer idea becomes a thread of 5-10 posts split at sentences, numbered 1/, 2/. 0-1 hashtags.' },
  threads: { fold: 500, tags: [1, 1], video: 'Up to 5 min', ratio: '9:16 or 4:5',
    hook: 'A conversational first line, like you are talking to one person.',
    link: 'Links work (up to 5); one previews.',
    cta: 'End with a real question.',
    notes: '500 characters. One topic tag at most. Casual, no corporate polish.' },
  google: { fold: 80, tags: [0, 0], video: 'Under 30 s', ratio: 'One 4:3 photo',
    hook: 'The offer or service and the town in the first 80 characters.',
    link: 'Use the button (Book, Call, Learn more) for the link. No phone number in the text.',
    cta: 'One button: Call, Book or Learn more.',
    notes: 'Up to 1,500 characters; 150-300 does best. No hashtags. Plain, local and factual.' },
  pinterest: { fold: 50, tags: [5, 2], title: 100, titleFold: 40, video: '4 s-5 min', ratio: '2:3 (1000×1500), video 9:16',
    hook: 'The title says what they will get, with the search words first.',
    link: 'Every pin has its own clickable link: point it at the page.',
    cta: 'Save it for later.',
    notes: 'Write for search: a keyword title and a 2-3 sentence keyword description (up to 800 characters). Few or no hashtags.' },
};

// Script shapes for the master script: the brief goes to Claude, the scaffold drops into an empty script.
export const SCRIPT_TEMPLATES = {
  hpvc: { label: 'Hook · Problem · Value · Ask', brief: 'Hook (0-3 s), the problem it names, the value or answer in 1-3 beats, one call to action.',
    scaffold: '0-3s. SAY: [hook] TEXT: [hook on screen]\n3-8s. SAY: [the problem, in their words]\n8-20s. SAY: [the answer, beat 1]\n20-30s. SAY: [beat 2 or the proof]\n30-35s. SAY: [one ask] TEXT: [the ask]' },
  pas: { label: 'Problem · Agitate · Solve', brief: 'Name the problem, make it sting with a real consequence, then the fix and one ask.',
    scaffold: '0-3s. SAY: [the problem, as a hook]\n3-12s. SAY: [what it costs them, made concrete]\n12-25s. SAY: [the fix, step by step]\n25-30s. SAY: [one ask]' },
  aida: { label: 'Attention · Interest · Desire · Action', brief: 'Grab attention, build interest with a fact or story, make them want the result, then one action.',
    scaffold: '0-3s. SAY: [attention]\n3-10s. SAY: [interest: a fact or a moment]\n10-22s. SAY: [desire: the result, pictured]\n22-28s. SAY: [action]' },
  story: { label: 'Story · Lesson', brief: 'Open mid-story, set up the stakes, the turn, the lesson, then the ask.',
    scaffold: '0-3s. SAY: [open in the middle of the moment]\n3-10s. SAY: [the setup and what was at stake]\n10-20s. SAY: [the turn]\n20-28s. SAY: [the lesson]\n28-32s. SAY: [one ask]' },
  list: { label: 'List of tips', brief: 'Hook that promises a number of tips, 3-5 quick tips with a new visual each, a bonus tip, one ask.',
    scaffold: '0-3s. SAY: [3 things that …] TEXT: [3 things that …]\n3-9s. SAY: [tip 1]\n9-15s. SAY: [tip 2]\n15-21s. SAY: [tip 3]\n21-26s. SAY: [bonus tip]\n26-30s. SAY: [one ask]' },
  tutorial: { label: 'Result first · Steps', brief: 'Show the finished result first, then the steps, the common mistake, and one ask.',
    scaffold: '0-3s. SAY: [the result, shown] FILM: [the finished thing]\n3-10s. SAY: [step 1]\n10-17s. SAY: [step 2]\n17-24s. SAY: [step 3]\n24-29s. SAY: [the mistake most people make]\n29-33s. SAY: [one ask]' },
  long: { label: 'Long video · Chapters', brief: 'Cold open with the result in 10 s, stakes and roadmap by 30 s, then chapters of mini-hook, point, proof and a tease of the next, a re-hook every 60-90 s, payoff, one ask.',
    scaffold: '## 0:00 Cold open\nSAY: [the result, in one line]\nSAY: [what is at stake and what is coming]\nB-ROLL: [the payoff shot]\n\n## 0:30 [Chapter 1]\nSAY: [mini-hook]\nSAY: [the point]\nSAY: [the proof]\nSAY: [tease of the next chapter]\n\n## 3:00 [Chapter 2]\nSAY: …\n\n## 6:00 [Chapter 3]\nSAY: …\n\n## 9:00 Wrap-up\nSAY: [the payoff]\nSAY: [one ask]' },
};
export const WPM_PRESETS = [[130, 'Relaxed'], [150, 'Natural'], [170, 'Fast']];

// Formats: what the piece is. Short and long decide the script's shape.
export const FORMS = ['Reel', 'Long video', 'Carousel', 'Photo', 'Text post', 'Story'];
export const formOf = (item = {}) => {
  const f = String(item.meta?.format || '').replace(/\s*\(pin\)\s*$/i, '');
  if (FORMS.includes(f)) return f;
  return { reel: 'Reel', carousel: 'Carousel', post: 'Photo', story: 'Story' }[item.kind] || 'Reel';
};
export const isVideo = (item) => ['Reel', 'Long video', 'Story'].includes(formOf(item));
export const isLong = (item) => formOf(item) === 'Long video';

export const variantOf = (item = {}, p) => item.meta?.variants?.[p] || {};

const tagRe = /(^|\s)#[\p{L}\p{N}_]+/gu;
export const tagsIn = (text = '') => [...String(text).matchAll(tagRe)].map((m) => m[0].trim().toLowerCase());
const listTags = (v) => (Array.isArray(v) ? v : String(v || '').split(/[\s,]+/)).map((t) => t.trim()).filter(Boolean).map((t) => (t.startsWith('#') ? t : `#${t}`).toLowerCase());
// The hashtags that go out on this platform: its own list if it has one, else the shared one, plus any in the caption.
export function tagsFor(item, p) {
  const own = variantOf(item, p).hashtags;
  return [...new Set([...tagsIn(item.captions?.[p] || ''), ...listTags(own != null ? own : item.meta?.hashtags)])];
}

// Spoken words at about 2.5 per second (150 a minute), the usual read-aloud pace.
export const WPS = 2.5;
// The words said out loud in a script: quoted text after "Say:", "SAY:" lines, else every line that isn't a note.
export function spokenLines(script = '') {
  const out = [];
  const lines = String(script).replace(/\r/g, '').split('\n');
  let sayFound = false;
  for (const raw of lines) {
    const line = raw.trim();
    const m = line.match(/\b(?:say|says|vo|voiceover)\s*:\s*(.+)$/i);
    if (!m) continue;
    sayFound = true;
    const quoted = [...m[1].matchAll(/["“]([^"”]+)["”]/g)].map((q) => q[1]);
    out.push(...(quoted.length ? quoted : [m[1].replace(/\s+(on screen|text)\s*:.*$/i, '')]).map((s) => s.trim()).filter(Boolean));
  }
  if (sayFound) return out;
  return lines.map((l) => l.trim()).filter((l) => l && !/^(where|takes?|film|how|note|b-?roll|shot|cut|on screen|text|music|cover|chapter|\[)/i.test(l) && !/^[A-Z][A-Z ]{2,}:/.test(l));
}
export const wordsIn = (s = '') => String(s).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
export const spokenSeconds = (script = '') => Math.round(wordsIn(spokenLines(script).join(' ')) / WPS);
export const clock = (sec) => (sec >= 60 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : `${sec} s`);

// One platform's checks for one post: [{ level: 'error'|'warn'|'ok', label }].
export function platformChecks(item = {}, p) {
  const R = RULES[p], P = PLATFORM[p];
  if (!R || !P) return [];
  const text = String(item.captions?.[p] ?? (p === 'instagram' ? item.caption : '') ?? '');
  const out = [];
  const add = (level, label) => out.push({ level, label });
  if (!text.trim()) { add('warn', `No ${P.label} caption yet`); return out; }
  const n = countFor(p, text);
  if (n > P.limit) add('error', `${n.toLocaleString()} characters: ${P.label} allows ${P.limit.toLocaleString()}`);
  const first = text.split('\n').find((l) => l.trim()) || '';
  if ([...first].length > R.fold && R.fold < P.limit) add('warn', `First line runs past the “more” cut (${R.fold} characters): put the hook before it`);
  const tags = tagsFor(item, p);
  if (R.tags[0] === 0 && tags.length) add('warn', `${P.label} doesn’t use hashtags: drop the ${tags.length}`);
  else if (tags.length > R.tags[0]) add('warn', `${tags.length} hashtags: ${['instagram', 'tiktok'].includes(p) ? `${P.label} allows ${R.tags[0]}` : `keep it to ${R.tags[0]}`}, ${R.tags[1]} is best`);
  const links = text.match(/https?:\/\/\S+|\bwww\.\S+/g) || [];
  if (links.length && ['instagram', 'tiktok'].includes(p)) add('warn', `Has a link: it won’t click on ${P.label}. Say “link in bio” or a DM keyword`);
  if (links.length && ['linkedin', 'linkedin_page', 'x'].includes(p)) add('warn', `Link in the post body costs reach on ${P.label}: put it in the first comment or a reply`);
  const v = variantOf(item, p);
  if (R.title && !String(v.title || '').trim()) add('warn', `No ${P.label} title yet`);
  if (R.title && [...String(v.title || '')].length > R.title) add('error', `Title is ${[...v.title].length} characters: ${R.title} at most`);
  if (p === 'google' && [...text].length > 300) add('warn', 'Over 300 characters: Google updates read best at 150-300');
  if (p === 'google' && /(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/.test(text)) add('warn', 'Has a phone number: Google rejects those in updates. Use the Call button');
  if (p === 'youtube' && isLong(item)) {
    const ch = (text.match(/^\s*\(?\d{1,2}:\d{2}(?::\d{2})?\)?\s+\S/gm) || []).length;
    if (!/^\s*\(?0?0:00/m.test(text)) add('warn', 'No chapters: start a line with 0:00, then at least 2 more times');
    else if (ch < 3) add('warn', `${ch} chapter${ch === 1 ? '' : 's'}: YouTube needs at least 3`);
  }
  if (!out.length) add('ok', `Ready for ${P.label}`);
  return out;
}
