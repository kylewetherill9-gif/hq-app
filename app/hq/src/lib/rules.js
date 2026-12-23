// Shared rules for the planner: hook types, the rules-only score, brand lint, best times,
// holidays, repurpose plans and the full caption. Plain JS (no JSX) so the server and the UI use the very same rules.

export const HOOK_TYPES = [
  { id: 'number', label: 'Number' }, { id: 'question', label: 'Question' }, { id: 'contrast', label: 'Wrong vs right' },
  { id: 'story', label: 'Story' }, { id: 'claim', label: 'Bold claim' }, { id: 'mistake', label: 'Mistake callout' },
];

const str = (s) => (typeof s === 'string' ? s : '');
const words = (s) => str(s).trim().split(/\s+/).filter(Boolean);
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const TAG = /(^|\s)#[\p{L}\p{N}_]+/gu;
const tagsIn = (s) => (str(s).match(TAG) || []).map((t) => t.trim().toLowerCase());
// meta.hashtags is free text: "#a #b", "a, b" or "a b" all mean the same tags.
const hashtagList = (h) => str(h).split(/[\s,]+/).filter(Boolean).map((t) => (t.startsWith('#') ? t : `#${t}`));
const uniq = (a) => [...new Set(a)];
const mainCaption = (item) => str(item.caption) || Object.values(item.captions || {}).find((c) => str(c).trim()) || '';

// ---------- score: a rules-only estimate out of 100 ----------
const OPEN_LOOP = /\b(but|instead|vs\.?|versus|wrong|stop|never|why|secrets?|nobody|mistakes?|until|truth|actually|here['’]?s|what happens|the real reason)\b/i;

export function score(item = {}) {
  const hook = str(item.hook).trim();
  const n = words(hook).length;
  const cap = [...mainCaption(item)].length;
  const tags = uniq([...tagsIn(mainCaption(item)), ...hashtagList(item.meta?.hashtags).map((t) => t.toLowerCase())]).length;
  const scripted = ['reel', 'story'].includes(item.kind);
  const parts = [
    { label: 'Hook of 4 to 14 words', got: n >= 4 && n <= 14 ? 20 : 0, max: 20, tip: !n ? 'Write a hook' : n < 4 ? 'Make the hook at least 4 words' : 'Cut the hook to 14 words or fewer' },
    { label: 'A number in the hook', got: /\d/.test(hook) ? 10 : 0, max: 10, tip: 'Put a number in the hook (3 mistakes, 10 minutes)' },
    { label: 'Talks to "you" or asks a question', got: /\byou(r|rs|['’]re)?\b|\?/i.test(hook) ? 10 : 0, max: 10, tip: 'Talk to "you" or ask a question' },
    { label: 'Opens a loop or sets up a contrast', got: OPEN_LOOP.test(hook) ? 10 : 0, max: 10, tip: 'Open a loop or set up a contrast (but, instead, vs, why)' },
    { label: 'Ending line set', got: str(item.meta?.ending).trim() ? 10 : 0, max: 10, tip: 'Add an ending line (the call to action)' },
    { label: 'Format reach', got: item.kind === 'reel' ? 15 : item.kind === 'carousel' ? 10 : 5, max: 15, tip: 'Reels reach the most people, carousels next' },
    { label: 'Caption of 80 to 1200 characters', got: cap >= 80 && cap <= 1200 ? 10 : 0, max: 10, tip: cap > 1200 ? 'Cut the caption to 1200 characters' : 'Write a caption of at least 80 characters' },
    { label: '3 to 5 hashtags', got: tags >= 3 && tags <= 5 ? 5 : 0, max: 5, tip: tags > 5 ? 'Cut to 5 hashtags' : 'Add 3 to 5 hashtags' },
    { label: 'Planned time', got: item.scheduled_at ? 5 : 0, max: 5, tip: 'Put it on a day' },
    // Only reels and stories need a script; other formats get these points so their best score is still reachable.
    { label: scripted ? 'Script written' : 'Script (reels and stories only)', got: !scripted || str(item.script).trim() ? 5 : 0, max: 5, tip: 'Write the script' },
  ].map((p) => ({ ...p, tip: p.got >= p.max ? null : p.tip }));
  return { s: Math.min(100, parts.reduce((a, p) => a + p.got, 0)), parts };
}

// ---------- lint: each space's hard rules over the words that get posted ----------
const BANNED = ['as an AI', 'delve into', 'leverage', 'it’s important to note', 'in today’s digital landscape', 'game-changer', 'revolutionary', 'groundbreaking'];
const bannedRe = (p) => new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/’/g, "['’]").replace(/-/g, '[- ]').replace(/^leverage$/, '\\bleverag(e|es|ed|ing)\\b'), 'i');
export function lint(item = {}, slug = item.client) {
  const text = [item.hook, item.caption, ...Object.values(item.captions || {}), item.meta?.ending, item.meta?.firstComment]
    .filter((s) => str(s).trim()).join('\n');
  const out = [];
  const add = (id, level, label) => out.push({ id: `rule-${id}`, level, label });
  // Your own rules go here, for one space (slug) or all of them. An 'error' blocks Approve, a 'warn' is a reminder:
  //   if (slug === 'my-business' && /\bguarantee/i.test(text)) add('guarantee', 'error', 'Promises a guarantee');
  // Words to never use and lines every post must carry need no code: they live in clients/<slug>/profile.md.
  const ig = uniq([...tagsIn(str(item.captions?.instagram) || str(item.caption)), ...hashtagList(item.meta?.hashtags).map((t) => t.toLowerCase())]).length;
  if (ig > 5) add('hashtags', 'warn', `${ig} hashtags on Instagram: keep it to 5 or fewer`);
  for (const p of BANNED) if (bannedRe(p).test(text)) add(`phrase-${slugify(p)}`, 'warn', `Says “${p}”: cut it`);
  return out;
}

// ---------- best times: Buffer 2026 study, local time, day 0 = Sunday ----------
export const STUDY = {
  instagram: [[4, '09:00'], [3, '09:00'], [3, '18:00']],
  facebook: [[4, '09:00'], [3, '09:00'], [2, '10:00']],
  tiktok: [[0, '09:00'], [1, '13:00'], [0, '13:00']],
  linkedin: [[3, '16:00'], [5, '16:00'], [5, '15:00']],
};

// ---------- holidays (US) ----------
const iso = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const nth = (y, m, wd, n) => 1 + ((wd - new Date(Date.UTC(y, m, 1)).getUTCDay() + 7) % 7) + (n - 1) * 7; // nth weekday of a month
const lastWd = (y, m, wd) => { const e = new Date(Date.UTC(y, m + 1, 0)); return e.getUTCDate() - ((e.getUTCDay() - wd + 7) % 7); };
// Equinoxes and solstices: Meeus' mean formulas (within the hour), shown on this device's local day.
const SEASONS = [[2451623.80984, 365242.37404, 0.05169, -0.00411, -0.00057], [2451716.56767, 365241.62603, 0.00325, 0.00888, -0.0003],
  [2451810.21715, 365242.01767, -0.11575, 0.00337, 0.00078], [2451900.05952, 365242.74049, -0.06223, -0.00823, 0.00032]];
const season = (y, k) => { const Y = (y - 2000) / 1000, c = SEASONS[k]; return ymd(new Date((c[0] + c[1] * Y + c[2] * Y ** 2 + c[3] * Y ** 3 + c[4] * Y ** 4 - 2440587.5) * 864e5)); };

export function holidays(year) {
  const y = +year;
  const tg = nth(y, 10, 4, 4);
  const tax = new Date(Date.UTC(y, 3, 15)).getUTCDay(); // Apr 15 on a weekend moves to Monday
  return [
    [iso(y, 0, 1), "New Year's Day"], [iso(y, 0, nth(y, 0, 1, 3)), 'MLK Day'], [iso(y, 1, 14), "Valentine's Day"],
    [iso(y, 1, nth(y, 1, 1, 3)), "Presidents' Day"], [iso(y, 2, 17), "St. Patrick's Day"], [season(y, 0), 'First day of spring'],
    [iso(y, 3, 15 + (tax === 6 ? 2 : tax === 0 ? 1 : 0)), 'Tax day'], [iso(y, 4, nth(y, 4, 0, 2)), "Mother's Day"],
    [iso(y, 4, lastWd(y, 4, 1)), 'Memorial Day'], [season(y, 1), 'First day of summer'], [iso(y, 5, nth(y, 5, 0, 3)), "Father's Day"],
    [iso(y, 6, 4), 'Independence Day'], [iso(y, 8, nth(y, 8, 1, 1)), 'Labor Day'], [season(y, 2), 'First day of fall'],
    [iso(y, 9, 31), 'Halloween'], [iso(y, 10, 11), 'Veterans Day'], [iso(y, 10, tg), 'Thanksgiving'], [iso(y, 10, tg + 1), 'Black Friday'],
    [iso(y, 10, tg + 2), 'Small Business Saturday'], [season(y, 3), 'First day of winter'], [iso(y, 11, 24), 'Christmas Eve'],
    [iso(y, 11, 25), 'Christmas'], [iso(y, 11, 31), "New Year's Eve"],
  ].sort((a, b) => a[0].localeCompare(b[0]));
}

// ---------- repurpose: the follow-on posts one post can become ----------
const REPURPOSE = [
  { platform: 'instagram', format: 'Story', label: 'Instagram story teaser (day before)', offsetDays: -1 },
  { platform: 'instagram', format: 'Carousel', label: 'Carousel version (a week later)', offsetDays: 7 },
  { platform: 'facebook', format: 'Text post', label: 'Facebook text post (same day)', offsetDays: 0 },
  { platform: 'linkedin', format: 'Text post', label: 'LinkedIn text post', offsetDays: 0 },
  { platform: 'linkedin_page', format: 'Text post', label: 'LinkedIn page post', offsetDays: 1 },
  { platform: 'google', format: 'Text post', label: 'Google Business update', offsetDays: 1 },
  { platform: 'youtube', format: 'Long video', label: 'YouTube long version (a week later)', offsetDays: 7 },
];
// Only for the platforms this space is on.
export const repurposeFor = (platforms = []) => REPURPOSE.filter((r) => platforms.includes(r.platform));

// ---------- what a screen showed when Approve or Schedule was pressed ----------
// An OK is for the words and pictures on that screen. The server compares it with the post as it is now, so a phone that
// slept through a change can't approve or send something the owner never saw.
export const seenOf = (i) => ({
  captions: Object.fromEntries(Object.entries({ ...(i?.caption ? { instagram: i.caption } : {}), ...(i?.captions || {}) }).map(([p, t]) => [p, str(t).trim()]).filter(([, t]) => t)),
  media: (i?.media || []).map((m) => `${m.name || ''} ${m.size || 0}`),
  // The rest of what goes out with them: hashtags, the YouTube title (the post's own when it has none) and a chosen cover.
  extra: Object.fromEntries([['hashtags', i?.meta?.hashtags], ['title', i?.captions?.youtube ? i.title : null],
    ...Object.entries(i?.meta?.variants || {}).flatMap(([p, x]) => [[`variants.${p}.hashtags`, x?.hashtags], ...(p === 'youtube' ? [['variants.youtube.title', x?.title]] : [])])]
    .filter(([, v]) => v != null).map(([k, v]) => [k, str(v).trim()])),
  cover: i?.meta?.coverSource ? [i.meta.coverSource, i.meta.coverSec ?? '', i.meta.cover || ''].join(' ') : '',
});
export function changedSince(item, seen) {
  if (!seen || typeof seen !== 'object') return null;
  const now = seenOf(item), was = seen.captions || {}, typed = seen.typed || {}; // typed: on that same device, a moment ago
  if ([...new Set([...Object.keys(now.captions), ...Object.keys(was)])].some((p) => (now.captions[p] || '') !== (was[p] || '') && (now.captions[p] || '') !== (typed[p] === undefined ? null : str(typed[p]).trim()))) return 'words';
  const ex = seen.extra, own = seen.typedExtra || {}, t = (v) => (v == null ? null : str(v).trim());
  if (ex && [...new Set([...Object.keys(now.extra), ...Object.keys(ex)])].some((k) => t(now.extra[k]) !== t(ex[k]) && !(k in own && t(now.extra[k]) === t(own[k])))) return 'words';
  if (typeof seen.cover === 'string' && seen.cover !== now.cover) return 'pictures';
  return Array.isArray(seen.media) && seen.media.join('\n') !== now.media.join('\n') ? 'pictures' : null;
}

// Captions Claude wrote that the owner hasn't read: over once they edit one, say it's fine, or approve the post.
export const captionUnread = (i) => i?.meta?.captionsBy === 'claude' && !i.meta.edited && !['approved', 'scheduled', 'publishing', 'published'].includes(i.stage)
  && !!(str(i.caption).trim() || Object.values(i.captions || {}).some((t) => str(t).trim()));

// ---------- the full caption for one platform (Copy caption, and what Claude sends to Cook) ----------
// The platform's caption (else the main one), then the space's sign-off for that platform, then the card's hashtags,
// with UTM tags on links to the owner's own sites (settings.utmDomains) so the visits show up by platform.
export function fullCaption(item = {}, platform = 'instagram', settings = {}) {
  const base = str(item.captions?.[platform] || item.caption).trim();
  const sig = str(settings.sig?.[item.client]?.[platform]).trim();
  const have = new Set(tagsIn(`${base}\n${sig}`));
  const own = item.meta?.variants?.[platform]?.hashtags; // the Scripts hub's per-platform hashtags, '' = none on this platform
  const tags = uniq(hashtagList(own != null ? own : item.meta?.hashtags)).filter((t) => !have.has(t.toLowerCase()));
  const text = [base, sig && !base.includes(sig) ? sig : '', tags.join(' ')].filter(Boolean).join('\n\n');
  const hosts = str(settings.utmDomains).split(/[\s,]+/).map((d) => d.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')).filter(Boolean);
  if (!hosts.length) return text;
  const tagsUtm = { utm_source: platform, utm_medium: 'social', utm_campaign: slugify(item.meta?.campaign || item.pillar || 'content') || 'content' };
  if (item.scheduled_at) tagsUtm.utm_content = ymd(new Date(item.scheduled_at));
  return text.replace(/https?:\/\/[^\s<>"'()[\]]+/g, (raw) => {
    const [, link, tail] = raw.match(/^(.*?)([.,;:!?]*)$/); // a full stop after a link is not part of it
    let u;
    try { u = new URL(link); } catch { return raw; }
    const h = u.hostname.toLowerCase().replace(/^www\./, '');
    if (!hosts.some((d) => h === d || h.endsWith(`.${d}`))) return raw;
    for (const [k, v] of Object.entries(tagsUtm)) if (!u.searchParams.has(k)) u.searchParams.set(k, v);
    return u.toString() + tail;
  });
}
