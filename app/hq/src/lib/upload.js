// Files on their way into HQ: which ones it takes, what kind of post they make, and sending one with its progress.
let inside = false; // a drag that started in HQ itself (a post, a picture): never treated as files from the Mac
window.addEventListener('dragstart', () => { inside = true; }, true);
for (const e of ['dragend', 'drop']) window.addEventListener(e, () => setTimeout(() => { inside = false; }), true);
export const hasFiles = (e) => !inside && [...(e.dataTransfer?.types || [])].includes('Files');

const isVideo = (f) => /^video\//.test(f.type) || /\.(mov|mp4|m4v|webm)$/i.test(f.name);
const isImage = (f) => (/^image\//.test(f.type) && !/svg/.test(f.type)) || /\.(jpe?g|png|heic|heif|webp)$/i.test(f.name);
export const mediaOnly = (list) => [...list].filter((f) => isVideo(f) || isImage(f));
export const kindOf = (files) => (files.some(isVideo) ? 'reel' : files.length > 1 ? 'carousel' : 'post');
export { isVideo };

export const sendFile = (id, file, onPct) => new Promise((ok, no) => {
  const x = new XMLHttpRequest();
  x.open('POST', `/api/items/${id}/media`);
  x.setRequestHeader('x-hq-ui', 'owner');
  x.setRequestHeader('x-filename', encodeURIComponent(file.name));
  x.upload.onprogress = (e) => e.lengthComputable && onPct(Math.round((e.loaded / e.total) * 100));
  x.onload = () => {
    let d = {}; try { d = JSON.parse(x.responseText) || {}; } catch {}
    if (x.status < 300 && !d.error) ok(d); else no(new Error(d.error || `HQ answered ${x.status}`));
  };
  x.onerror = () => no(new Error('HQ can’t be reached right now.'));
  x.send(file);
});
