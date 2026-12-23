// The Claude helper: one ask about one post runs `claude -p` in the background with the space's
// rules (clients/<slug>/profile.md + the hard rules below) and lands in meta.assist[kind] = { status, at, result, error }.
// Kinds: hooks, script, caption, ideas, rescore, review, adjust, results, ask (a free-text request: a reply plus
// proposed new text for any part, which the owner applies or not in the editor), video (the same, plus changes to the
// video itself: the cut, the words on screen, captions, zooms, speed, color, drawings, noise and sound. Claude works from a transcript, shot cuts and
// frames, server/videoask.js; HQ makes the new version with server/reelrecipe.js and the owner watches it in the Review
// screen before it goes on the post, server/videoedit.js), slides (the same for a carousel whose slides HQ can draw:
// the words, size and place of every text box, server/slidepages.js), platforms (the Scripts hub's "repurpose": one version
// of the post per platform, written straight into captions[p] and meta.variants[p], the old ones kept in
// meta.variantsPrev for Undo). Claude never sets a stage, a day, or posts. The only fields it fills itself are
// meta.score (rescore), meta.review (review), meta.results, and the platform versions.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { REPO, env } from './env.js';
import { getItem, listItems, updateItem, log } from './db.js';
import { HOOK_TYPES, score } from '../src/lib/rules.js';
import { PLATFORM } from '../src/lib/platforms.js';
import { RULES, formOf, isVideo, SCRIPT_TEMPLATES } from '../src/lib/platformRules.js';
import { spacePlatforms } from './plan.js';
import { videoContext, describeClips } from './videoask.js';
import { viewOf, previewEdit } from './videoedit.js';
import { describeSlides, slidePages, slidesOnTop, previewSlides } from './slidepages.js';
import { joined, listen, describeEdit, songCount, MUSIC_INDEX } from './reelrecipe.js';
import { LOOKS } from './looks.js';
import { inJob, newJob, track } from './reelfx.js';

const KINDS = ['hooks', 'script', 'caption', 'ideas', 'rescore', 'review', 'adjust', 'results', 'ask', 'video', 'slides', 'platforms'];
const DONE_LOG = { hooks: 'Wrote 5 hooks', script: 'Wrote a shot list', caption: 'Wrote a caption', ideas: 'Gave 3 better ideas',
  rescore: 'Scored', review: 'Reviewed', adjust: 'Rewrote one field', results: 'Read the numbers', ask: 'Answered an ask', video: 'Proposed a video edit', slides: 'Proposed a slide edit', platforms: 'Wrote a version for each platform' };
const SIGNED_OUT = 'Claude Code is not signed in on this Mac. Open Terminal, run `claude`, then type /login once.';
const running = new Map(); // "<id> <kind>" → its job (every program it started: Stop ends them all)

// ---------- the claude binary ----------
// CLAUDE_BIN (app/hq/.env or the environment), the usual install places, else the Claude desktop app's own copy
// (…/claude-code/<version>/<build>/claude.app/Contents/MacOS/claude), newest version first.
export function claudeBin() {
  const fixed = [env('CLAUDE_BIN'), path.join(os.homedir(), '.local/bin/claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude'];
  const hit = fixed.find((p) => p && fs.existsSync(p));
  if (hit) return hit;
  const root = path.join(os.homedir(), 'Library/Application Support/Claude/claude-code');
  const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
  return ls(root).flatMap((v) => ls(path.join(root, v)).map((b) => ({ v, p: path.join(root, v, b, 'claude.app/Contents/MacOS/claude') })))
    .filter((x) => fs.existsSync(x.p))
    .sort((a, b) => b.v.localeCompare(a.v, undefined, { numeric: true }) || mtime(b.p) - mtime(a.p))[0]?.p || null;
}
export function claudeStatus() {
  const bin = claudeBin();
  if (!bin) return { ok: false, bin: null, error: 'Claude Code is not on this Mac. Install it, or set CLAUDE_BIN in app/hq/.env.' };
  return new Promise((resolve) => execFile(bin, ['--version'], { timeout: 15e3 }, (e) =>
    resolve(e ? { ok: false, bin, error: `Claude Code didn't start: ${String(e.message).slice(0, 200)}` } : { ok: true, bin, error: null })));
}

// ---------- the prompt ----------
// Rules Claude must never break, per space: { '<slug>': ['No prices.', 'Say "in my experience" for claims.'] }. Most rules
// belong in clients/<slug>/profile.md (Voice, Posting rules), which Claude reads first; these are for the hard limits.
export const HARD = {}; // also read by server/inbox.js (reply drafts)
const FIELDS = { hook: (i) => i.hook, caption: (i) => i.caption, script: (i) => i.script, title: (i) => i.title, notes: (i) => i.notes,
  ending: (i) => i.meta?.ending, firstComment: (i) => i.meta?.firstComment };
const current = (item, field) => (FIELDS[field] ? FIELDS[field](item) : PLATFORM[field] ? item.captions?.[field] : '') || '';

// What Edit with Claude can change on this post, if anything: a reel's video, or slides HQ drew itself.
const editable = (item) => (item.kind === 'reel' && item.media.some((m) => m.type === 'video') ? 'video' : slidePages(item.id).some((p) => p.ask) ? 'slides' : null);
// "Ask Claude" (kind ask): the parts of a post Claude may propose new text for, keyed the way the editor applies them.
// Each account's caption is what that account posts now: its own caption, else the main one.
const accountsFor = (item) => (item.meta?.accounts?.length ? item.meta.accounts : spacePlatforms(item.client).slice(0, 2)).filter((p) => PLATFORM[p]);
export function askParts(item) {
  return {
    title: item.title || '', hook: item.hook || '', ending: item.meta?.ending || '', pillar: item.pillar || '',
    ...Object.fromEntries(accountsFor(item).map((p) => [`caption:${p}`, item.captions?.[p] || item.caption || ''])),
    hashtags: [item.meta?.hashtags || ''].flat().join(' '), firstComment: item.meta?.firstComment || '', script: item.script || '', notes: item.notes || '',
  };
}

// The request behind "Make the first cut" (server/firstcut.js): raw takes and a script in, a whole reel out.
const FIRST_CUT = [
  'They just filmed this post. The clips below are the raw takes, mistakes and all, and the script in the post says what they meant to say. Make the first cut of the whole reel, so all they have to do is watch it:',
  '- Follow the script\'s shots in order. For each line, find every place it is said, in any clip, and use the best take: whole, clear, no stumble, close to the script. They repeat a line until it works, so of two good takes use the later one. Each line goes in once. Keep their own wording where it means the same.',
  '- Leave out false starts, "let me do that again", anything said to himself or to someone else, walking to and from the camera, and dead air at the start and end.',
  '- A shot where nothing is said (action, a screen, a product): open the frames to find it, and give it about the seconds the script gives it. Two shots of the same thing: use the steadier one.',
  '- A line or shot that is not in the clips: leave it out and name it in "reply", so they can film it. Never make up a replacement.',
  '- Give the cut as edit.parts, and with it edit.clean {"ums":true,"repeats":true,"pauses":"tight"}.',
  '- edit.texts: the script\'s fixed headline (or the hook, if it has none) from start 0 to end null, look "outline", y 250, one short phrase in *stars*. Then each "On screen" or TEXT line of the script while its line is said: "i" and times from the piece you used, look "outline", y 1330, size 88, two lines at most. Leave one out when it only repeats what the captions already say.',
  '- edit.captions {"look":"pop","per":3,"lower":true}, with "replace" for misheard words and for numbers, prices and names, written the way the script writes them. Leave "y" out: its usual place is under the headline and below their face. Leave captions out when nobody talks.',
  '- edit.zoom {"every":2,"to":1.15} when they talk to the camera, none on action shots. edit.sound {"whoosh":true,"pop":true} when they talk.',
  '- Do what the script\'s EDIT notes ask where you can. No music, color, transitions, speed or noise changes unless the script asks for them.',
  '- Aim for the script\'s length. Don\'t change the post\'s own words: leave "changes" empty.',
  '- In "reply" say in one or two lines what they will see and which takes you used where there was a choice. Then name anything missing.'].join('\n');

function promptFor(item, kind, b) {
  const slug = item.client;
  const post = { title: item.title, kind: item.kind, stage: item.stage, pillar: item.pillar, format: item.meta?.format, hook: item.hook,
    ending: item.meta?.ending, caption: item.caption, captions: item.captions, hashtags: item.meta?.hashtags, script: item.script,
    notes: item.notes, day: item.scheduled_at ? new Date(item.scheduled_at).toLocaleDateString('en-CA') : null,
    accounts: item.meta?.accounts?.length ? item.meta.accounts : spacePlatforms(slug).slice(0, 2) };
  const platform = PLATFORM[b.field] ? b.field : post.accounts[0] || 'instagram';
  const rules = HARD[slug] || [];
  const task = {
    hooks: [`Write 5 new hooks for this post, each from a different angle, using 5 of these 6: ${HOOK_TYPES.map((t) => `${t.id} (${t.label})`).join(', ')}. One hook per angle, 4 to 14 words each, made to stop the scroll for this space's audience.`,
      '{"hooks":[{"hook":"…","type":"<angle id>","why":"one short line"}]}'],
    script: [formOf(item) === 'Long video'
      ? `Write the full script for this long video (YouTube, 8-20 min). Open with a cold open: the hook and the title's promise in the first 15-30 seconds, then what is coming. Then chapters, each starting with a line "## m:ss Chapter name", made of spoken lines (SAY: …), on-screen words (TEXT: …) and B-roll notes (B-ROLL: …). Put a small payoff or a question every 60-90 seconds to keep people watching. End with the ending line and one call to action.${b.template && SCRIPT_TEMPLATES[b.template] ? ` Shape it as: ${SCRIPT_TEMPLATES[b.template].brief}` : ''}`
      : `Write a timed shot list for this ${formOf(item).toLowerCase()}: one line per shot, starting with its seconds ("0-3s."), saying what to film, the spoken words (SAY: …) and the on-screen words (TEXT: …). Open on the hook and end on the ending line. For a carousel, one line per slide instead.${b.template && SCRIPT_TEMPLATES[b.template] ? ` Shape it as: ${SCRIPT_TEMPLATES[b.template].brief}` : ''}`,
      '{"text":"…"}'],
    caption: [`Write the ${PLATFORM[platform]?.label || platform} caption for this post: a first line that earns the next, one clear payoff, and the ending line (or a call to action that fits). At most ${PLATFORM[platform]?.limit || 2200} characters. Put 3 to 5 hashtags in "hashtags", not in the text.`,
      '{"text":"…","hashtags":"#one #two #three"}'],
    ideas: ['Give 3 ideas that would do better for this space than this post. Each: a stronger hook, the format (Reel, Carousel, Text post…), the ending line, a short outline, your 0-100 score, and why it beats this one.',
      '{"ideas":[{"hook":"…","format":"…","ending":"…","outline":"…","score":0,"why":"…"}]}'],
    rescore: [`Score this post 0 to 100 for how well it will do with this space's audience (hook, payoff, fit, rules, call to action). HQ's rules-only estimate is ${score(item).s}/100. Give one line on why and the single most useful fix.`,
      '{"s":0,"why":"…","fix":"…"}'],
    review: ['Review this post like a strict editor. APPROVE only if all five hold: 1. the hook stops the scroll, 2. one clear payoff, 3. it fits this space\'s audience, 4. it follows every rule above, 5. the call to action fits. Flat or generic means REVISE. REJECT when edits can\'t save it (the idea is wrong for this audience, or it breaks a hard rule at its core). List the fixes that would get it to APPROVE.',
      '{"verdict":"APPROVE|REVISE|REJECT","why":"…","fixes":["…"]}'],
    adjust: [`Rewrite only the ${b.field} of this post. The owner's ask: ${b.ask}\nThe ${b.field} now: ${b.text ?? current(item, b.field)}`,
      `{"field":${JSON.stringify(b.field)},"text":"…"}`],
    ask: [[`The owner typed this request about the post: ${b.ask}`,
      `The parts you may change, by key, with their text now: ${JSON.stringify(askParts(item))}`,
      'If the request asks for changes, rewrite only the parts it needs, give each one its full new text under its key, and leave every other part out. Keep the voice and the facts already in the post.',
      `Caption limits: ${accountsFor(item).map((p) => `${PLATFORM[p].label} ${PLATFORM[p].limit}`).join(', ')} characters. Hashtags go under "hashtags", never inside a caption.`,
      'If it is a question or asks for your opinion, answer it in "reply" and change nothing unless it also asks for a change.',
      editable(item) ? `HQ can also change the ${editable(item) === 'video' ? 'video itself: cuts, trims, repeated words, pauses, the text and captions on screen, zooms, sound, music, color and speed' : 'slides themselves: the words on them, their size and where they sit'}. That happens in "Edit with Claude", not here. If any part of the request is about that, set "where":"${editable(item)}": HQ then shows a button that takes the request there. Never say it can't be done, and never tell them to do it by hand; say in "reply" that the button below does that part. Otherwise "where" is null.` : '',
      '"reply" is one to three short lines to the owner: what you changed and why, or your answer.'].filter(Boolean).join('\n'),
      '{"reply":"…","changes":[{"key":"hook","text":"…"}],"where":null}'],
    video: [[b.first ? FIRST_CUT : `The owner typed this request about the post's video and words: ${b.ask}`,
      `The words you may change, by key, with their text now: ${JSON.stringify(askParts(item))}`,
      `The video. The post's media list holds these clips (i is the clip's place in that list):\n${describeClips(b.clips || [])}`,
      'Gaps between words are pauses. The transcript is machine-made, so a word or name in it may be misheard: never copy a name from it into the text.',
      `How the video is put together:\n${b.base ? describeEdit(b.base) : ''}`,
      b.onTop ? `The owner is looking at a new version you made that isn't on the post yet, and everything above describes that version. What you already did: ${b.onTop.what.join('; ')}. ${b.asked} Build on it.` : '',
      'To change the video, give "edit" with only the parts that change. Anything you leave out stays exactly as it is. Every time in it is in seconds of the clip described above, before any cut you make now: HQ moves the text, captions and zooms to match the cut. HQ makes the new version and the owner watches it before it goes on the post.',
      'edit.parts is the cut: the whole new video as an ordered list of pieces taken from these clips, each {"i": clip, "start": seconds, "end": seconds} in that clip\'s own time. Whatever is not in a piece is cut out. Pieces can come from any clip in any order, so you can trim the ends, cut out the middle, reorder and join. Start a piece about 0.1 s before its first word and end it about 0.2 s after its last word (or on a shot cut), so no word is chopped. Each piece at least 0.4 s, at most 40.',
      'edit.cut is the easy way to only take things out: [{"i":0,"start":4.2,"end":6.0}] are the stretches that go, and the rest stays in order. Use it instead of edit.parts unless pieces change places.',
      'edit.clean tidies the talking from the numbered list above: {"ums":true,"repeats":true,"pauses":"tight","keep":[],"also":[]}. Use it, not edit.parts, when they ask to clean up the talking, cut the ums, or cut the pauses. "pauses": "tight", "normal" (more room to breathe) or "off". Read each find in its sentence first: put the number of one that belongs there (a word said twice on purpose, a pause before a punchline) in "keep", and put a "said twice" or "sound" in "also" only when it should go. HQ finds the exact edges, leaves a natural beat, and hides the jumps with small zooms. It can go together with edit.cut. If they only asked for ums, set repeats false and pauses "off".',
      'edit.texts is the on-screen text other than captions, as the whole new list: repeat the ones that stay, and [] takes all of it off. Each {"i","text","start","end","look","y","size","accent"}, "i" being the clip its times are in. "\\n" is a line break, *stars* go around the words in the accent color. start 0 with end null keeps it up the whole video. look: "outline" (white letters, black outline) or "box" (black letters on a white box). y is the top edge of the text on a frame 1920 high: 250 is the usual place for a hook; stay between 220 and 1480 and clear of the captions. size 124 is normal. accent: orange, gold, yellow, red, green, blue or white. Two to seven words a line, three lines at most, no emojis.',
      'edit.captions is the spoken words on screen. {"on":false} takes them off; {"on":true} adds them to a video that has none, from what was heard. "per": the most words at a time, 1 to 8. "lower": true for all lowercase. "look": "pop" (big, mid-frame, each group pops in) or "plain". "y": the middle of the line, 1180 is normal. "size", "accent". "fix":[{"n": line number, "text":"…"}] rewords one numbered line, or drops it with "". "replace":[{"from":"…","to":"…"}] corrects misheard words everywhere. Leave "per" and "lower" out to keep the lines as they are.',
      'edit.zoom: {"every":2,"to":1.15} punches in and out about every 2 seconds; {"list":[{"start":3,"end":5,"to":1.2,"x":0.5,"y":0.4,"slow":false}]} zooms at moments you pick, x and y (0 to 1) being where to aim and "slow":true easing in over the whole stretch; "none" takes the zooms off.',
      `edit.sound: {"voice":1,"whoosh":true,"pop":true,"music":{"id":12,"level":0.14,"at":0}}, with only what changes. voice 0 mutes, 1 is normal, 2 is the most. whoosh plays on punch-ins, pop when text appears. music comes from the owner's own ${b.songs || 0} songs: search ${MUSIC_INDEX} with Grep, one numbered line per song, and give that number as "id". level 0.14 sits under a voice, 0.3 is loud, 1 is for a video with no voice. "at" is the second of the song to start from; you can't hear songs, so only set it when they say where. "music":"none" takes it off. Add music only when they ask for it.`,
      'edit.speed: [{"i":0,"start":3.0,"end":4.5,"speed":0.5,"ramp":true,"mute":true}] slows (0.25 to 1) or speeds up (1 to 8) stretches; "normal" undoes it all. 0.5 is a good slow motion; under 0.4 looks smeared. "ramp" eases in and out. "mute" silences the footage there, right for slow motion where nobody talks. Voices keep their pitch. Never slow down or speed up talking unless they ask for that.',
      'edit.steady smooths shaky, handheld or action-camera footage: "light", "normal" or "strong" for all of it, {"list":[{"i":0,"start":3,"end":8,"level":"normal"}]} for some shots, "none" to undo. It crops in a little, more so on "strong".',
      'edit.noise takes wind, hiss, hum and echoey room noise out from behind the voice: "light", "normal" or "strong" for all of it, {"list":[{"i":0,"start":3,"end":8,"level":"strong"}]} for some stretches ("none" there leaves one as filmed), "none" to undo. "normal" suits a garage or a breeze, "strong" is for real wind. It keeps only voices, so an engine, music or a crowd in the footage goes too: when that sound is the point of a shot, cut the noise only where they talk and leave the rest as filmed, and say so in your reply. Use it only when they ask about wind, noise or bad sound.',
      'edit.transitions: {"list":[{"i":0,"at":4.6,"type":"whip"}]} puts one on the cut nearest that second, {"all":"whip"} on every change of shot, "none" takes them off. Types: whip, zoom, flash, fade, black (dips to black). They only go where one shot meets another. One or two in a short reel is plenty.',
      `edit.color: {"look":"golden-hour","strength":0.7,"bright":0,"contrast":0,"color":1,"warm":0}, with only what they asked for, or "none" for as filmed. Looks: ${Object.entries(LOOKS).map(([k, l]) => `${k} (${l[3]})`).join(', ')}. strength 0.1 to 1. bright in stops, -2 to 2 (0.3 is a visible lift). contrast and warm -1 to 1. color 0 is black and white, 1 as filmed, 1.3 strong. For part of the video: {"list":[{"i":0,"start":0,"end":3,"look":"moody"}]}. If they just want it to look better, open two frames and pick "clean" or "natural" with a small bright or warm fix for what you see.`,
      'edit.draw is what is drawn on the picture, as the whole new list like edit.texts; [] takes all of it off. {"type":"count","start":0.5,"end":3.5,"to":"120","after":" hours","text":""} counts a big number up from "from" (0) to "to"; "before" is for a sign like $, "after" for a unit, "text" for a line under it, "y" its middle (800). {"type":"circle","start":2,"end":4.5,"frame":3.1,"x":0.42,"y":0.55,"w":0.3,"h":0.15,"text":""} draws a circle by hand around something, and {"type":"arrow","start":2,"end":4.5,"frame":3.1,"x":0.42,"y":0.55,"side":"left","text":"look here"} an arrow whose tip is at x, y and whose tail comes from left, right, above or below. Before a circle or an arrow, open the frame nearest that moment: x, y (the middle, or the tip), w and h are 0 to 1 of that frame, and "frame" is the second it was taken. They follow what they point at while the camera moves and go when it leaves the picture, so point at something with a clear edge or shape that stays in view for a second or more. {"type":"name","start":0.5,"end":4,"text":"Name","sub":"who they are"} is a name tag, "y" its top (900). "accent" as in edit.texts. Keep numbers, names and labels clear of the other text, and never put up a number that isn\'t said in the video or written in the post.',
      'edit.beat: true moves the cuts, and a steady punch-in, onto the beat of the song in the video (or of the one you add in the same edit). It leaves a cut alone when moving it would chop a word. false takes the zooms off the beat.',
      '"highlight":true in edit.captions lights each word up as it is said, in the captions\' "accent" color (gold unless it was changed). "safe":true there keeps the captions clear of Instagram\'s like and comment buttons, which cover the right edge from the middle of the screen down.',
      'HQ can\'t add stickers, pictures or footage that aren\'t in this post, blur or remove things in the picture, or change the background: if they ask for one, say so in "reply" and do the part you can.',
      'When the request is about the hook, or about making the video better, test the first 3 seconds: would a stranger scrolling past have a reason to stay? If the strongest line or shot comes later, move it to the front or tell them.',
      'The house reel style, for anything you add or restyle, unless this space has its own look on file: white bold letters with a black outline, never a white box; one short accent phrase in orange; captions of 1 to 3 words, lowercase, look "pop"; a punch-in about every 2 seconds; 20 to 30 seconds long. Don\'t restyle what they didn\'t ask about. "My style" or "my Instagram style" means all of it: every text in look "outline", captions {"look":"pop","per":3,"lower":true}, zoom {"every":2,"to":1.15}, sound {"whoosh":true,"pop":true}.',
      'When they say "the hook" they mean the words on screen and the post\'s hook: change both so they say the same thing. When they say "captions" about the video they mean the spoken words on screen, not the text under the post.',
      'Leave "edit" null when the video should stay as it is. If the request also needs changes to the post\'s own words, rewrite only the parts it needs under "changes", full new text under each key, and leave every other part out. Keep the voice and the facts already in the post.',
      `Caption limits: ${accountsFor(item).map((p) => `${PLATFORM[p].label} ${PLATFORM[p].limit}`).join(', ')} characters. Hashtags go under "hashtags", never inside a caption.`,
      'Open a frame only when the request is about what is seen on screen.',
      '"reply" is one to three short lines to the owner: what you changed and why (with the new length in seconds if you cut it; when edit.clean does the cutting, leave the length out, HQ shows it), or your answer. Talk about what they will see and hear, never about keys or numbers in this format.'].filter(Boolean).join('\n'),
      '{"reply":"…","changes":[{"key":"hook","text":"…"}],"edit":{"parts":[{"i":0,"start":0.0,"end":4.6}],"texts":[{"text":"…","start":0,"end":null,"look":"outline","y":250,"size":124,"accent":"orange"}],"captions":{"look":"pop","per":3,"lower":true},"zoom":{"every":2,"to":1.15},"sound":{"whoosh":true}}}'],
    slides: [[`The owner typed this request about the post's slides and words: ${b.ask}`,
      `The words you may change, by key, with their text now: ${JSON.stringify(askParts(item))}`,
      `The carousel's slides, 1080 by 1350 each, with every text box on them. "picture" is the slide as it looks; open the ones the request is about with Read before you change how anything looks. Slides: ${JSON.stringify(b.slides || [])}`,
      b.onTop ? `The owner is looking at a new version you made that isn't on the post yet, and the slides above are that version. What you already did: ${b.onTop.what.join('; ')}. ${b.asked} Build on it.` : '',
      'To change slides, give "slides" with only the slides and boxes that change, each box by its "i": {"i":1,"text":"…","scale":1.1,"dx":0,"dy":-40,"hidden":false}, with only what changes in it. text is the full new text of the box ("\\n" is a line break). scale 1 is the designed size (0.4 to 2.5). dx and dy move it in pixels from its designed place, right and down. hidden true takes it off, false brings it back. HQ draws the new slides and the owner looks at them before they go on the post.',
      'Keep each box doing its own job: "h1" and "h2" are headlines, "big" is one number, "num" the step number, "sub" and "lead" the line under a headline, "bubble" a text message to send, "note" a small remark, "dm" the call to action. "*stars*" go around the words in the accent color (the colored tag in a "dm" box). "[brackets]" in a bubble are blanks the reader fills in. Text that gets too long shrinks to fit, so keep it as short as what is there. Leave "handle" and "page" alone unless they ask.',
      'You can\'t add, remove or reorder slides, add a box, or change colors, fonts or backgrounds here: if they ask for one, say so in "reply" and do the part you can. (Removing a slide: the X on it in the strip under the post.)',
      'When they say "the hook" they mean slide 1 and the post\'s hook: change both so they say the same thing.',
      `Caption limits: ${accountsFor(item).map((p) => `${PLATFORM[p].label} ${PLATFORM[p].limit}`).join(', ')} characters. Hashtags go under "hashtags", never inside a caption.`,
      'If the request also needs changes to the post\'s own words, give only those parts under "changes", full new text under each key. If it is a question, answer it in "reply" and change nothing. Keep the voice and the facts already in the post.',
      '"reply" is one to three short lines to the owner: what you changed and why, or your answer. Say "slide 2" and quote the words, never box numbers or keys.'].filter(Boolean).join('\n'),
      '{"reply":"…","changes":[{"key":"hook","text":"…"}],"slides":[{"slide":1,"blocks":[{"i":1,"text":"…"}]}]}'],
    platforms: [[
      'Repurpose this post for each platform below. The hook, the master script and the notes are the source: keep their facts, voice and ending line, and change the shape, length and call to action to fit each platform. Do not copy one caption to every platform.',
      `What each platform wants:\n${(b.platforms || []).map((p) => { const R = RULES[p] || {}; return `- ${p} (${PLATFORM[p].label}): at most ${PLATFORM[p].limit} characters; the first ${R.fold} show before "more", so the hook goes there. Hashtags: ${R.tags?.[1]} is best, ${R.tags?.[0]} at most. Hook: ${R.hook} Links: ${R.link} Call to action: ${R.cta} ${R.notes}${R.title ? ` It needs a title: at most ${R.title} characters, the first ${R.titleFold} show.` : ''}`; }).join('\n')}`,
      `For each platform give "caption" (the words posted, with no hashtags in it), "hashtags" (space separated, empty for none)${(b.platforms || []).some((p) => RULES[p]?.title) ? ', "title" (only for platforms that need one)' : ''}${isVideo(item) ? ', "script" only when that platform needs its own spoken version (another hook, length or call to action; leave it out to keep the master script)' : ''}, and "why": one short line on what you changed for it.`,
      formOf(item) === 'Long video' ? "This is a long video. On YouTube write the description with chapters (0:00 …) taken from the script's sections. On the short platforms write a teaser that points to the full video." : '',
    ].filter(Boolean).join('\n'), '{"variants":{"<platform>":{"caption":"…","hashtags":"#one #two","title":"…","script":"…","why":"…"}}}'],
    results: [`The owner pasted this post's insights below. Pull out the numbers: views, likes, comments, shares, saves, follows. Only numbers the text states; null for any that isn't there. Never guess.\n\nPasted insights:\n${String(b.text || '').slice(0, 6000)}`,
      '{"views":0,"likes":0,"comments":0,"shares":0,"saves":0,"follows":0}'],
  }[kind];
  return [
    `You are helping the owner with one post in HQ, their content app. You are in their HQ folder and can only read files.`,
    kind === 'results' ? '' : `First read clients/${slug}/profile.md (and clients/${slug}/examples.md if it exists): its voice and every rule in it apply.`,
    kind === 'results' || !rules.length ? '' : `Hard rules for this space, above everything else:\n${rules.map((r) => `- ${r}`).join('\n')}`,
    'Never invent facts, numbers or results. Leave a detail out if the files or the post don\'t state it.',
    `The post: ${JSON.stringify(post)}`,
    item.meta?.trendcopy?.original && kind !== 'results' ? `This post copies the template of a trending post by @${item.meta.ref?.username}. What that post does (study it, and match its style when the owner asks for "the original" or "the template"): ${JSON.stringify({ ...item.meta.trendcopy.original, video: item.meta.trendcopy.reel })}` : '',
    b.ask && !['adjust', 'ask', 'video', 'slides'].includes(kind) ? `The owner's note: ${b.ask}` : '',
    task[0],
    `Reply with ONLY a JSON object shaped like ${task[1]}. No markdown fences, no commentary.`,
  ].filter(Boolean).join('\n\n');
}

// ---------- the answer, checked and trimmed to the shape the UI reads ----------
const s = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));
const num = (v) => (v == null || v === '' || !Number.isFinite(+String(v).replace(/,/g, '')) ? null : +String(v).replace(/,/g, ''));
function shape(kind, j, b, item) {
  const need = (ok, what) => { if (!ok) throw new Error(`Claude's answer had no ${what}`); };
  if (kind === 'hooks') {
    const hooks = (Array.isArray(j.hooks) ? j.hooks : []).filter((h) => s(h?.hook)).slice(0, 5).map((h) => ({ hook: s(h.hook), type: s(h.type), why: s(h.why) }));
    need(hooks.length, 'hooks');
    return { hooks };
  }
  if (kind === 'script') { need(s(j.text), 'script'); return { text: s(j.text) }; }
  if (kind === 'caption') { need(s(j.text), 'caption'); return { text: s(j.text), hashtags: s(j.hashtags) }; }
  if (kind === 'ideas') {
    const ideas = (Array.isArray(j.ideas) ? j.ideas : []).filter((x) => s(x?.hook)).slice(0, 3)
      .map((x) => ({ hook: s(x.hook), format: s(x.format), ending: s(x.ending), outline: s(x.outline), score: num(x.score), why: s(x.why) }));
    need(ideas.length, 'ideas');
    return { ideas };
  }
  if (kind === 'rescore') { need(num(j.s) != null, 'score'); return { s: Math.max(0, Math.min(100, Math.round(num(j.s)))), why: s(j.why), fix: s(j.fix) }; }
  if (kind === 'review') {
    const verdict = s(j.verdict).toUpperCase();
    need(['APPROVE', 'REVISE', 'REJECT'].includes(verdict), 'verdict');
    return { verdict, why: s(j.why), fixes: (Array.isArray(j.fixes) ? j.fixes : []).map(s).filter(Boolean) };
  }
  if (kind === 'adjust') { need(s(j.text), 'rewrite'); return { field: b.field, text: s(j.text) }; }
  if (kind === 'ask' || kind === 'video' || kind === 'slides') {
    // Only keys the post has, one change per key, and only text that differs from what is there now.
    const now = askParts(item);
    const seen = new Set();
    const changes = (Array.isArray(j.changes) ? j.changes : [])
      .map((c) => ({ key: s(c?.key ?? c?.field), text: s(c?.text) }))
      .filter((c) => c.key in now && c.text && c.text !== s(now[c.key]) && !seen.has(c.key) && seen.add(c.key));
    if (kind === 'ask') {
      need(s(j.reply) || changes.length, 'answer');
      return { ask: s(b.ask), reply: s(j.reply), changes, where: j.where && j.where === editable(item) ? j.where : null };
    }
    // What changes in the video or the slides is checked where it is made (applyOps in server/reelrecipe.js, previewSlides in
    // server/slidepages.js).
    const edit = kind === 'slides' ? (Array.isArray(j.slides) && j.slides.length ? j.slides.slice(0, 20) : null)
      : j.edit && typeof j.edit === 'object' && Object.keys(j.edit).length ? j.edit : null;
    need(s(j.reply) || changes.length || edit, 'answer');
    return { ask: s(b.ask), reply: s(j.reply), changes, edit };
  }
  if (kind === 'results') return Object.fromEntries(['views', 'likes', 'comments', 'shares', 'saves', 'follows'].map((k) => [k, num(j[k])]));
  if (kind === 'platforms') {
    const want = new Set(b.platforms || []);
    const variants = {};
    for (const [p, x] of Object.entries(j.variants && typeof j.variants === 'object' ? j.variants : {})) {
      if (!want.has(p) || !s(x?.caption)) continue;
      const R = RULES[p] || {};
      variants[p] = { caption: s(x.caption).slice(0, PLATFORM[p].limit), hashtags: R.tags?.[0] === 0 ? '' : s(x.hashtags).split(/\s+/).filter(Boolean).slice(0, R.tags?.[0] ?? 5).join(' '),
        title: R.title ? s(x.title).slice(0, R.title) : '', script: isVideo(item) ? s(x.script) : '', why: s(x.why) };
    }
    need(Object.keys(variants).length, 'platform versions');
    return { variants };
  }
}

// The platforms kind writes its versions straight onto the card (the owner reviews them in the Scripts hub, and nothing
// posts without approval). What was there before is kept in meta.variantsPrev so one tap puts it back.
function applyPlatforms(id, result, at) {
  const cur = getItem(id);
  if (!cur) return;
  const captions = { ...(cur.captions || {}) };
  const variants = { ...(cur.meta?.variants || {}) };
  const prev = { captions: {}, variants: {}, wrote: {}, at }; // wrote: what Claude put in, so Undo leaves the owner's later edits alone
  for (const [p, v] of Object.entries(result.variants)) {
    prev.captions[p] = cur.captions?.[p] ?? null;
    prev.variants[p] = cur.meta?.variants?.[p] ?? null;
    captions[p] = v.caption;
    prev.wrote[p] = v.caption;
    const { script: _s, title: _t, ...keep } = variants[p] || {};
    variants[p] = { ...keep, ...(variants[p]?.script && !v.script ? { script: variants[p].script } : {}), ...(v.script ? { script: v.script } : {}),
      ...(v.title ? { title: v.title } : variants[p]?.title ? { title: variants[p].title } : {}), hashtags: v.hashtags, why: v.why, by: 'claude', at };
  }
  updateItem(id, { captions, caption: captions.instagram ?? cur.caption,
    meta: { ...cur.meta, variants, variantsPrev: prev, edited: false, captionsBy: 'claude',
      assist: { ...(cur.meta?.assist || {}), platforms: { status: 'done', at, result: { platforms: Object.keys(result.variants), why: Object.fromEntries(Object.entries(result.variants).map(([p, v]) => [p, v.why])) } } } } });
}

// One write per change, on the card as it is now (the owner may have edited it while Claude worked).
function save(id, kind, entry, extra = (m) => ({})) {
  const cur = getItem(id);
  if (!cur) return; // deleted meanwhile
  updateItem(id, { meta: { ...cur.meta, ...extra(cur.meta || {}), assist: { ...(cur.meta?.assist || {}), [kind]: entry } } });
}

// ---------- POST /api/items/:id/assist ----------
export function startAssist(id, b = {}) {
  const item = getItem(id);
  if (!item) return null;
  const kind = b.kind;
  if (!KINDS.includes(kind)) return { error: `Ask for one of: ${KINDS.join(', ')}` };
  if (kind === 'adjust' && !(s(b.field) && s(b.ask))) return { error: 'Say which part to rewrite and how' };
  if (kind === 'adjust' && !FIELDS[b.field] && !PLATFORM[b.field]) return { error: `Can't rewrite “${b.field}”` };
  if (kind === 'results' && !s(b.text)) return { error: 'Paste the insights first' };
  if (['ask', 'video', 'slides'].includes(kind) && !s(b.ask)) return { error: 'Type what you want Claude to do first' };
  if (['ask', 'video', 'slides'].includes(kind) && s(b.ask).length > 2000) return { error: 'Keep the ask under 2,000 characters' };
  if (kind === 'video' && !(item.media || []).some((m) => m.type === 'video')) return { error: 'This post has no video clip' };
  if (kind === 'video' && ['published', 'publishing'].includes(item.stage)) return { error: 'This post is already out, so its video can’t change' };
  if (kind === 'slides' && !describeSlides(item).length) return { error: 'These slides are flat pictures, so HQ can’t change them. Ask Claude Code to rebuild them as pages' };
  if (kind === 'slides' && ['published', 'publishing'].includes(item.stage)) return { error: 'This post is already out, so its slides can’t change' };
  if (kind === 'platforms') {
    if (['published', 'publishing'].includes(item.stage)) return { error: 'This post is already out, so its words can’t change' };
    const list = [...new Set((Array.isArray(b.platforms) && b.platforms.length ? b.platforms : accountsFor(item)).filter((p) => PLATFORM[p] && RULES[p]))];
    if (!list.length) return { error: 'Pick at least one platform' };
    if (!s(item.script) && !s(item.hook) && !s(item.notes) && !s(item.caption)) return { error: 'Write the hook or the script first: Claude repurposes from it' };
    b = { ...b, platforms: list };
  }
  const key = `${id} ${kind}`;
  if (running.has(key)) return { ok: true, running: true };
  const bin = claudeBin();
  if (!bin) return { error: 'Claude Code is not on this Mac. Install it, or set CLAUDE_BIN in app/hq/.env.' };
  const job = newJob();
  running.set(key, job); // taken from here on: a second tap while the video is read doesn't start another
  // A new version waiting for Apply stays while the next ask runs, and is still there if that ask fails.
  const makes = kind === 'video' || kind === 'slides'; // these two make a new version from the answer
  const first = kind === 'video' && !!b.first; // the first cut starts from the clips, whatever was made before
  const last = makes ? item.meta?.assist?.[kind]?.result : null, keep = { ...(last ? { result: last } : {}), ...(first ? { first } : {}) };
  // Without this, the same request sent twice was done twice: "say it once, not twice" cut the second one too.
  const asked = last?.ask && !first ? `That was their request: "${last.ask}", and you told them: "${last.reply}" If the new request asks for the same thing, it is already done: say so in "reply" and change nothing.` : '';
  const step = (name, progress) => save(id, kind, { status: 'running', at: new Date().toISOString(), step: name, progress, ...keep });
  if (makes) step(kind === 'video' ? 'Listening to the video' : 'Claude is working'); else save(id, kind, { status: 'running', at: new Date().toISOString() });
  const fail = (e) => {
    running.delete(key);
    if (job.stopped) return stopped(id, kind, keep.result);
    const error = String(e.message || e).slice(0, 400);
    save(id, kind, { status: 'error', at: new Date().toISOString(), error, ...keep });
    log('system', 'failed', `Claude helper (${kind}) failed for “${item.title}”: ${error.slice(0, 200)}`, id);
  };
  // The video kind reads the clips first (transcript, shots, frames: a few seconds, cached after the first time).
  const prep = inJob.run(job, () => (kind === 'video'
    ? (first ? Promise.resolve({ view: item, onTop: null }) : viewOf(item)).then(async ({ view, onTop }) => {
      const clips = await videoContext(view), base = await listen(joined(view, clips), clips), songs = songCount();
      step('Claude is working');
      return { ...b, clips, base, onTop, asked, songs };
    })
    : kind === 'slides' ? Promise.resolve().then(() => { const onTop = slidesOnTop(item); return { ...b, onTop, asked, slides: describeSlides(item, onTop) }; })
    : Promise.resolve(b)));
  prep.then((bb) => { if (job.stopped) throw new Error('Stopped'); return ask(bb); }).catch(fail); // .catch also covers a throw inside ask(), which would otherwise crash the server

  function ask(bb) {
    // Without CLAUDECODE: a server started from a Claude Code session would otherwise be refused as a nested session.
    const { CLAUDECODE, ...childEnv } = process.env;
    const p = inJob.run(job, () => track(spawn(bin, ['-p', promptFor(item, kind, bb), '--output-format', 'json', '--allowedTools', 'Read,Glob,Grep'], { cwd: REPO, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] })));
    let out = '', err = '', late = false, failed = null;
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => (failed = e));
    const mins = first ? 8 : 4, timer = setTimeout(() => { late = true; p.kill('SIGTERM'); }, mins * 60e3);
    p.on('close', (code) => inJob.run(job, async () => {
      clearTimeout(timer);
      if (job.stopped) return fail(new Error('Stopped'));
      if (!makes) running.delete(key); // the new version is still to be made
      const at = new Date().toISOString();
      try {
        if (late) throw new Error(`Claude took more than ${mins} minutes. Ask again.`);
        if (failed) throw failed;
        if (!out.trim()) throw new Error(err.trim() || `Claude stopped (code ${code})`);
        const res = JSON.parse(out);
        if (res.is_error) throw new Error(/not logged in|\/login/i.test(res.result || '') ? SIGNED_OUT : String(res.result || 'Claude error'));
        const text = String(res.result || '');
        const result = shape(kind, JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)), bb, item);
        const extra = kind === 'rescore' ? () => ({ score: { ...result, by: 'claude', at } })
          : kind === 'review' ? () => ({ review: { ...result, at } })
          : kind === 'results' ? (m) => ({ results: { ...(m.results || {}), ...Object.fromEntries(Object.entries(result).filter(([, v]) => v != null)) } })
          : undefined;
        if (makes) {
          const ops = result.edit;
          result.edit = null;
          if (first) { result.first = true; result.changes = []; if (!ops) throw new Error(result.reply || 'Claude found nothing to cut in these clips'); }
          // Words proposed with the version they are building on are still waiting for their Apply.
          if (bb.onTop) result.changes.push(...(last?.changes || []).filter((c) => !result.changes.some((x) => x.key === c.key)));
          if (ops) {
            step(kind === 'video' ? 'Making the new version' : 'Drawing the new slides', kind === 'video' ? 0 : undefined);
            result.edit = kind === 'slides' ? await previewSlides(item, ops, bb.onTop) : await previewEdit(item, bb.base, ops, bb.onTop, (name, pct) => step(name || 'Making the new version', pct));
          }
          if (!result.edit && bb.onTop) result.edit = bb.onTop;
          running.delete(key);
          save(id, kind, { status: 'done', at: new Date().toISOString(), result });
        } else if (kind === 'platforms') applyPlatforms(id, result, at);
        else save(id, kind, { status: 'done', at, result }, extra);
        log('claude', 'assist', `${first ? 'Made the first cut' : DONE_LOG[kind]} for “${item.title}”`, id);
      } catch (e) { fail(e); }
    }));
  }
  return { ok: true, running: true };
}

// POST /api/items/:id/assist/stop { kind }: the owner changed their mind. An answer from before this ask is back.
export function stopAssist(id, kind) {
  const job = running.get(`${id} ${kind}`);
  if (!getItem(id)) return null;
  if (!job) return { error: 'Claude isn’t working on this any more' };
  job.stop();
  return { ok: true };
}
function stopped(id, kind, result) {
  const cur = getItem(id);
  if (!cur) return;
  const { [kind]: _, ...rest } = cur.meta?.assist || {};
  updateItem(id, { meta: { ...cur.meta, assist: result ? { ...rest, [kind]: { status: 'done', at: new Date().toISOString(), result } } : rest } });
}

// A helper still marked running from before a restart will never finish: say so instead of spinning forever.
for (const i of listItems().filter((x) => Object.values(x.meta?.assist || {}).some((a) => a?.status === 'running'))) {
  const assist = Object.fromEntries(Object.entries(i.meta.assist).map(([k, a]) => [k, a?.status === 'running' ? { ...a, status: 'error', error: 'HQ restarted while Claude was working. Ask again.' } : a]));
  updateItem(i.id, { meta: { ...i.meta, assist } });
}
