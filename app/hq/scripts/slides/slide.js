// Draws one slide from window.SLIDE = { label, blocks: [[type, text, rule?]], handle, page } and gives HQ its editing hooks
// (server/slidepages.js, src/components/SlideEditor.jsx): hqBlocks, hqEdit, hqRect, hqAt, hqMove.
// In the words, *stars* are the accent (blue, or the blue tag on a "DM me" line) and [brackets] in a text message are the
// blanks to fill in.
// SLIDE.look (a copied trending post) swaps the black and blue for that post's colors, letters and layout, and SLIDE.photo
// puts the owner's picture behind or beside the words, or a marked empty frame until there is one.
(() => {
  const S = window.SLIDE, L = S.look, P = S.photo;
  // The closest letters every Mac has to what trending posts use.
  const FONTS = {
    inter: 'Inter', instagram: '-apple-system, Inter', helvetica: '"Helvetica Neue", Arial', impact: 'Impact, Inter', narrow: '"Avenir Next Condensed", "Arial Narrow", Inter',
    futura: 'Futura, Inter', avenir: '"Avenir Next", Inter', rounded: '"Arial Rounded MT Bold", Inter', serif: 'Georgia, serif', didot: 'Didot, Georgia, serif',
    slab: 'Rockwell, Georgia, serif', typewriter: '"American Typewriter", serif', mono: '"Courier New", monospace', marker: '"Marker Felt", "Chalkboard SE", cursive',
    hand: '"Bradley Hand", "Marker Felt", cursive', chalk: 'Chalkduster, "Chalkboard SE", cursive',
  };
  // Where the words may sit: the whole slide, or the part the photo leaves free.
  const split = P && ['top', 'bottom'].includes(P.place) ? P.place : null, bare = L && L.chrome === false;
  const sheet = L?.sheet, inline = P?.place === 'middle', wide = sheet ? 760 : 900;
  const area = split === 'top' ? [800, bare ? 550 : 415] : split === 'bottom' ? [0, 550] : [0, 1348];
  const room = !L ? 1030 : split ? area[1] - 90 : sheet ? 1040 : bare ? 1150 : 1000;
  const B = [['label', S.label], ...S.blocks, ['handle', S.handle], ['page', S.page]].map(([type, text, rule]) => ({ type, text0: text, rule }));
  const esc = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const html = (b, t) => esc(t).replace(/\*([^*\n]+)\*/g, b.type === 'dm' ? '<em>$1</em>' : '<em class="red">$1</em>')
    .replace(/\[[^\]\n]+\]/g, (m) => (b.type === 'bubble' ? `<u>${m}</u>` : m)).replace(/\n/g, '<br>');
  const mid = Object.assign(document.createElement('div'), { className: 'mid' });
  const dots = Object.assign(document.createElement('div'), { className: 'dots', innerHTML: '<i></i><i></i><i></i>' });
  if (L || P) {
    const root = document.documentElement, set = (k, v) => v != null && v !== '' && root.style.setProperty(k, v);
    root.classList.add('look', `t-${L?.text || 'plain'}`, `a-${S.align || L?.align || 'left'}`, `v-${split ? 'center' : S.valign || L?.valign || 'center'}`);
    if (L?.caps) root.classList.add('caps');
    if (L?.bodyCaps) root.classList.add('body-caps');
    if (bare) root.classList.add('bare');
    if (split) root.classList.add(`s-${split}`);
    if (sheet) {
      // Words on a piece of paper (a flyer, a note, a receipt) lying on a background.
      root.classList.add('sheeted');
      set('--paper', sheet.color); set('--tilt', `${sheet.tilt || 0}deg`); set('--round', `${sheet.radius || 0}px`);
      const el = Object.assign(document.createElement('div'), { className: `sheet${sheet.tape ? ' taped' : ''}` });
      if (sheet.tape) el.append(document.createElement('i'), document.createElement('i'));
      document.body.append(el);
    }
    set('--bg', L?.bg); set('--ink', L?.ink); set('--soft', L?.soft || L?.ink); set('--accent', L?.accent); set('--on', L?.on);
    set('--font', FONTS[L?.font]); set('--font2', FONTS[L?.body]); set('--track', L?.spacing && `${L.spacing}em`); set('--wt', L?.weight); set('--z', L?.size);
    set('--top', `${area[0]}px`); set('--tall', `${area[1]}px`);
  }
  let pictured = Promise.resolve();
  if (P) {
    const ph = Object.assign(document.createElement('div'), { className: `photo ${inline ? 'inline' : split || 'full'}${P.file ? '' : ' empty'}` });
    if (P.file) {
      const img = Object.assign(new Image(), { alt: '' });
      pictured = new Promise((ok) => { img.onload = img.onerror = ok; }); // not decode(): it never answers when Chrome draws the page headless
      img.src = P.file;
      ph.append(img, Object.assign(document.createElement('i'), { style: `opacity:${P.shade || 0}` }));
    } else ph.append(Object.assign(document.createElement('b'), { textContent: 'Your photo goes here' }), Object.assign(document.createElement('span'), { textContent: P.want || '' }));
    if (inline) S.photoEl = ph; else document.body.append(ph);
  }
  document.body.append(dots, mid);
  for (const b of B) {
    b.el = document.createElement('div');
    b.t = Object.assign(document.createElement('span'), { className: 't' });
    b.el.append(b.t);
    if (b.rule) b.el.append(Object.assign(document.createElement('i'), { className: 'rule' }));
    b.off = !b.text0 && ['label', 'handle', 'page'].includes(b.type); // nothing there to edit
    (['label', 'handle', 'page'].includes(b.type) ? document.body : mid).append(b.el);
  }
  if (S.photoEl) { const n = Math.max(0, Math.min(S.blocks.length, P.after ?? 1)); mid.insertBefore(S.photoEl, mid.children[n] || null); } // between the lines, after line n
  const place = (b, dx = 0, dy = 0) => { b.el.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : ''; };
  const draw = (edit) => B.forEach((b, i) => {
    const e = edit?.blocks?.[i] || {}, text = typeof e.text === 'string' ? e.text : b.text0;
    b.text = text;
    b.el.className = `b ${b.type}${b.type === 'big' && text.length > 6 ? ' long' : ''}${/^Swipe/.test(text) ? ' swipe' : ''}`;
    b.el.hidden = !!e.hidden;
    b.el.style.setProperty('--s', e.scale || 1);
    b.t.innerHTML = html(b, text);
    place(b, e.dx, e.dy);
  });
  // Words that grew too long shrink until they fit: a line wider than the slide on its own, the whole middle together when
  // it would run into the label or the footer.
  const fit = () => {
    const inner = (b) => (b.type === 'bubble' ? wide - 96 : wide);
    mid.style.removeProperty('--k');
    for (const b of B) { b.el.style.removeProperty('--w'); const w = b.t.scrollWidth, max = inner(b); if (w > max + 1) b.el.style.setProperty('--w', max / w); }
    const shown = [...mid.children].filter((el) => !el.hidden);
    const tall = () => (shown.length ? shown[shown.length - 1].offsetTop + shown[shown.length - 1].offsetHeight - shown[0].offsetTop : 0);
    for (let k = 1; tall() > room && k > 0.4; ) mid.style.setProperty('--k', (k -= 0.03));
  };
  const settled = () => document.fonts.ready.then(() => new Promise((ok) => setTimeout(ok, 30))).then(fit);
  window.hqBlocks = () => B.map((b, i) => ({ i, text: b.text, text0: b.text0, type: b.type, editable: true, off: b.off }));
  window.hqEdit = (edit) => { draw(edit); return settled(); };
  window.hqRect = (i) => { const r = B[i]?.el.getBoundingClientRect(); return r && r.width ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null; };
  window.hqAt = (x, y) => {
    let best = -1, size = Infinity;
    B.forEach((b, i) => { const r = window.hqRect(i); if (r && x >= r.left - 10 && x <= r.right + 10 && y >= r.top - 10 && y <= r.bottom + 10) { const a = (r.right - r.left) * (r.bottom - r.top); if (a < size) { size = a; best = i; } } });
    return best;
  };
  window.hqMove = (i, dx, dy) => { if (B[i]) place(B[i], dx, dy); };
  let first = {};
  try { first = JSON.parse(new URLSearchParams(location.search).get('o') || '{}'); } catch {}
  draw(first);
  Promise.all([500, 600, 800].map((w) => document.fonts.load(`${w} 40px Inter`))).then(settled).then(() => pictured).then(() => { document.body.dataset.ready = '1'; });
})();
