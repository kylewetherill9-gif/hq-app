// The check before HQ is built or restarted (vite.config.js and bin/restart.sh run it; by hand: node scripts/check.mjs).
// It reads the code without running it and catches what would otherwise blank a page while the owner is using it:
//   · a name that is used but never declared or imported     · an import the other file doesn't have
//   · an icon missing from src/lib/icons.js                   · an /api address the server doesn't know
//   · a pattern in swipe/formats.json that doesn't work
// Something wrong = nothing is built or restarted, and HQ keeps running the last good version.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(ROOT, 'package.json'));
const { parse } = require('@babel/parser');
const traverse = require('@babel/traverse').default;

// What the browser, Node and JavaScript itself bring along. A real one missing here: add it.
const GLOBALS = new Set([...Object.getOwnPropertyNames(globalThis), ...`window document navigator location history localStorage
  sessionStorage requestAnimationFrame cancelAnimationFrame matchMedia getComputedStyle alert confirm prompt CSS screen devicePixelRatio innerWidth innerHeight
  scrollTo scrollX scrollY open print addEventListener removeEventListener self Notification caches indexedDB visualViewport HashChangeEvent getSelection
  Image Audio FileReader File MutationObserver ResizeObserver IntersectionObserver DOMParser XMLHttpRequest HTMLElement Element Node KeyboardEvent MouseEvent PointerEvent
  ImageData OffscreenCanvas createImageBitmap MediaRecorder MediaStream AudioContext webkitAudioContext ClipboardItem Path2D DOMRect EventSource WebSocket
  undefined arguments`.split(/\s+/)]);

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.jsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
const files = [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'server'))];

// The words an expression can end up as: 'a', x ? 'a' : 'b', x || 'a'.
const words = (n) => (!n ? [] : n.type === 'StringLiteral' ? [n.value] : n.type === 'JSXExpressionContainer' ? words(n.expression)
  : n.type === 'ConditionalExpression' ? [...words(n.consequent), ...words(n.alternate)] : n.type === 'LogicalExpression' ? [...words(n.left), ...words(n.right)] : []);

export function check() {
  const bad = [], exportsOf = new Map(), imports = [], icons = [], calls = [], routes = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f), say = (n, t) => bad.push(`${rel}:${n.loc?.start.line || 1}  ${t}`);
    let ast;
    try { ast = parse(fs.readFileSync(f, 'utf8'), { sourceType: 'module', plugins: ['jsx'] }); } catch (e) { bad.push(`${rel}:${e.loc?.line || 1}  ${e.message}`); continue; }
    const out = new Set(); let all = false;
    traverse(ast, {
      ReferencedIdentifier(p) {
        const n = p.node.name;
        if (p.isJSXIdentifier() && /^[a-z]/.test(n)) return; // an html tag
        if (!p.scope.hasBinding(n, true) && !GLOBALS.has(n)) say(p.node, `“${n}” is used but never declared or imported`);
      },
      ImportDeclaration({ node: n }) {
        if (n.source.value.startsWith('.')) imports.push({ say, n, from: path.resolve(path.dirname(f), n.source.value) });
      },
      ExportAllDeclaration() { all = true; },
      ExportDefaultDeclaration() { out.add('default'); },
      ExportNamedDeclaration({ node: n }) {
        for (const s of n.specifiers) out.add(s.exported.name || s.exported.value);
        const d = n.declaration;
        if (d?.id) out.add(d.id.name);
        for (const v of d?.declarations || []) for (const k of Object.keys(require('@babel/types').getBindingIdentifiers(v.id))) out.add(k);
      },
      JSXOpeningElement({ node: n }) {
        if (n.name.name !== 'Icon') return;
        for (const w of words(n.attributes.find((a) => a.name?.name === 'name')?.value)) icons.push([say, n, w]);
      },
      ObjectProperty({ node: n }) {
        if (['icon', 'ic'].includes(n.key.name) && f.includes(`${path.sep}src${path.sep}`)) for (const w of words(n.value)) if (/^[A-Z]/.test(w)) icons.push([say, n, w]);
      },
      CallExpression({ node: n }) {
        const [a, b] = n.arguments;
        if (n.callee.name === 'on' && b?.type === 'StringLiteral' && b.value.startsWith('/')) routes.push(b.value);
        if (['api', 'useApi'].includes(n.callee.name) && a) {
          const t = a.type === 'StringLiteral' ? a.value : a.type === 'TemplateLiteral' ? a.quasis.map((q) => q.value.cooked).join('\0') : '';
          if (t.startsWith('/api/')) calls.push([say, n, t.split('?')[0]]);
        }
      },
    });
    exportsOf.set(f, all ? null : out);
  }
  for (const { say, n, from } of imports) {
    const f = [from, `${from}.js`, `${from}.jsx`].find((x) => fs.existsSync(x) && fs.statSync(x).isFile());
    if (!f) { say(n, `imports ${n.source.value}, which isn't there`); continue; }
    const has = exportsOf.get(f);
    if (has) for (const s of n.specifiers) {
      const name = s.type === 'ImportDefaultSpecifier' ? 'default' : s.type === 'ImportSpecifier' ? s.imported.name : null;
      if (name && !has.has(name)) say(n, `imports “${name}” from ${n.source.value}, which doesn't have it`);
    }
  }
  const known = exportsOf.get(path.join(ROOT, 'src/lib/icons.js'));
  for (const [say, n, w] of icons) if (known && !known.has(w)) say(n, `icon “${w}” isn't in src/lib/icons.js (it would show a plain circle)`);
  // An address matches a route when each part is the same, or either side fills it in (":id", "${id}").
  const fits = (c, r) => { const x = c.split('/'), y = r.split('/'); return x.length === y.length && x.every((p, i) => p === y[i] || y[i].startsWith(':') || p.includes('\0')); };
  for (const [say, n, c] of calls) {
    const cut = c.endsWith('\0') ? c.slice(0, -1) : c; // `/api/x${qs}`: the last part may be a query
    if (!routes.some((r) => fits(c, r) || fits(cut, r))) say(n, `asks for ${c.replaceAll('\0', '…')}, which the server doesn't answer`);
  }
  try {
    for (const f of JSON.parse(fs.readFileSync(path.resolve(ROOT, '../../swipe/formats.json'), 'utf8')).formats || []) if (f.match) try { new RegExp(f.match, 'iu'); } catch (e) { bad.push(`swipe/formats.json  “${f.id}”: ${e.message}`); }
  } catch (e) { if (e.code !== 'ENOENT') bad.push(`swipe/formats.json  ${e.message}`); }
  return bad;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bad = check();
  console.log(bad.length ? `✗ ${bad.length} to fix:\n  ${bad.join('\n  ')}` : `✓ ${files.length} files check out`);
  process.exit(bad.length ? 1 : 0);
}
