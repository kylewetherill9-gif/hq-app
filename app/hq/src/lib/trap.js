// Tab stays inside a full-screen editor. Give it the editor's element and the key event; true when it was Tab.
export function trapTab(root, e) {
  if (e.key !== 'Tab') return false;
  const els = [...root.querySelectorAll('button:not(:disabled), input, textarea, select, [tabindex="0"]')].filter((x) => x.offsetParent), a = document.activeElement;
  if (els.length && (e.shiftKey ? a === els[0] || a === root : a === els.at(-1) || !root.contains(a))) { e.preventDefault(); (e.shiftKey ? els.at(-1) : els[0]).focus(); }
  e.stopPropagation();
  return true;
}
