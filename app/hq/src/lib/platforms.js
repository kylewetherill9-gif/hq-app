// Per-platform caption rules + brand colours for previews.
export const PLATFORM = {
  instagram: { label: 'Instagram', short: 'IG', color: '#E1306C', icon: 'Instagram', limit: 2200 },
  facebook:  { label: 'Facebook',  short: 'FB', color: '#1877F2', icon: 'Facebook', limit: 63206 },
  linkedin:  { label: 'LinkedIn',  short: 'in', color: '#0A66C2', icon: 'Linkedin', limit: 3000 },
  linkedin_page: { label: 'LinkedIn page', short: 'in', color: '#0A66C2', icon: 'Building2', limit: 3000 },
  google:    { label: 'Google Business', short: 'G', color: '#4285F4', icon: 'MapPin', limit: 1500 },
  x:         { label: 'X',         short: 'X',  color: '#E7E9EA', icon: 'Twitter', limit: 280 },
  threads:   { label: 'Threads',   short: '@',  color: '#C9C9CF', icon: 'AtSign', limit: 500 },
  tiktok:    { label: 'TikTok',    short: 'TT', color: '#25F4EE', icon: 'Music2', limit: 2200 },
  youtube:   { label: 'YouTube',   short: 'YT', color: '#FF0000', icon: 'Youtube', limit: 5000 },
  pinterest: { label: 'Pinterest', short: 'P',  color: '#E60023', icon: 'Pin', limit: 800 },
};

// X counts every URL as 23 and emoji / CJK as 2.
export function xCount(text = '') {
  const noUrls = text.replace(/https?:\/\/\S+/g, '');
  const urls = (text.match(/https?:\/\/\S+/g) || []).length;
  let n = urls * 23;
  for (const ch of noUrls) n += /\p{Extended_Pictographic}|[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u.test(ch) ? 2 : 1;
  return n;
}
export const countFor = (p, text = '') => (p === 'x' ? xCount(text) : [...text].length);

// A post Cook has: it goes out as it was sent, so HQ stops changing its files, words, time and stage. Cancelled in Cook
// (every platform's post gone from its list: cook.back), it is HQ's again.
export const cookLocked = (i) => ['sent', 'sending', 'approve'].includes(i?.meta?.cook?.status) && !i.meta.cook.back && !['failed', 'published', 'publishing'].includes(i.stage);
// Whether Cook already has this platform's words. While it's still being sent, HQ doesn't know which yet: all of them.
export const sentWords = (i, p) => cookLocked(i) && (!i.meta.cook.platforms || i.meta.cook.platforms.includes(p));
