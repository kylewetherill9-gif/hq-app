// Back closes what's on top: a post, a sheet, the camera. Then what's under it, and only then does it leave the page.
// Each open layer is one step in the browser's history, marked with how deep it is, so the iPhone's back swipe, a mouse's
// back button and the X all end up in the same place.
import { useEffect, useRef } from 'react';

const layers = []; // what's open, bottom to top
const depth = () => history.state?.hqLayer || 0; // how deep the step we're on is
let timer = null, done = null, ours = false; // ours: the step back under way is our own tidying, not a tap on Back
let keep = null; // the address to keep while tidying: the steps below may still say "open this" (?fix=1, ?post=…)

// Steps with nothing open any more (closed with its X, or a link was followed from inside): go past them. After an X
// (stay), go down to the page's own step, give it the address as it is now, and add back a step for whatever is still open.
function settle(stay) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const at = depth();
    if (at <= layers.length) return;
    ours = true; keep = stay ? location.href : null;
    history.go(stay ? -at : layers.length - at);
    clearTimeout(done);
    done = setTimeout(() => { ours = false; keep = null; }, 400);
  }, 40);
}
// One step for each open layer, never two in one.
function mark() {
  try { for (let n = depth() + 1; n <= layers.length; n++) history.pushState({ ...history.state, hqLayer: n }, '', location.href); } catch { /* too many in a row: Back just works the old way */ }
}

window.addEventListener('popstate', () => {
  if (ours) {
    ours = false;
    if (keep) { history.replaceState(history.state, '', keep); keep = null; } // before the page hears the address changed
    mark(); // whatever is still open, or opened while we were tidying, gets its step
    return;
  }
  while (layers.length > depth()) {
    const l = layers.pop();
    if (l.close() === false) { layers.push(l); mark(); break; } // it has something to ask first (unsaved work): it stays, with its step
  }
  if (depth() > layers.length) settle();
});
// Reloaded with something open: it's gone now, and so is its step.
window.addEventListener('load', () => setTimeout(() => settle(true), 300));

// open: is it showing. close: what its X does. It answers false to stay open.
export function useBack(open, close) {
  const now = useRef(close);
  now.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const me = { close: () => now.current?.() };
    layers.push(me); mark();
    return () => { const k = layers.indexOf(me); if (k >= 0) layers.splice(k, 1); settle(true); };
  }, [!!open]);
}
