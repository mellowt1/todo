// Kit v2 icons: drift check. One source, kit-icons/icons.svg; this repo holds generated blocks of it.
//   node scripts/icons-check.mjs          check (exit 1 on drift or a glyph that isn't the kit's)
//   node scripts/icons-check.mjs --fix    rewrite the generated blocks from the source
// Config: icons.config.json at the repo root:
//   { "source": "../kit-icons/icons.svg",                  where the one source is (KIT_ICONS overrides)
//     "blocks": [ { "file": "app/index.html", "format": "sprite", "ids": { "i-clock": "clock" } },
//                 { "file": "app/app.js", "format": "js", "names": ["bins"] },
//                 { "file": "src/kitIcons.tsx", "format": "tsx", "names": ["mic"] } ],
//     "scan": ["app/index.html", "app/app.js"] }            files that may hold no glyph of their own
// A block sits between the lines holding "kit:begin" and "kit:end" (any comment style); the check
// regenerates it from the source and compares. Outside the blocks, a drawing tag (path, circle, rect,
// line, polyline, polygon, ellipse) is allowed only inside an element whose opening tag carries
// data-art (scene art, app icons, charts, data marks): anything else is a glyph that isn't the kit's.
// Text characters used as icons can't be seen statically: the inventory (kit-icons/audit) covers them.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = process.argv.includes('--fix');
const cfg = JSON.parse(readFileSync(resolve(ROOT, 'icons.config.json'), 'utf8'));
const srcPath = process.env.KIT_ICONS || resolve(ROOT, cfg.source || '../kit-icons/icons.svg');
let fails = 0;
const fail = (m) => { console.log('FAIL ' + m); fails++; };

const kit = {};
if (existsSync(srcPath)) {
  for (const m of readFileSync(srcPath, 'utf8').matchAll(/<symbol id="k-([^"]+)"[^>]*>([\s\S]*?)<\/symbol>/g)) kit[m[1]] = m[2].trim();
} else {
  // On a machine without the source (the Mac, CI) the blocks can't be compared; the stray-glyph scan still runs.
  console.log(`note: source not found at ${srcPath}; blocks not compared`);
}
const have = Object.keys(kit).length > 0;

const gen = (b, eol) => {
  const body = (k) => { if (!kit[k]) throw new Error(`${b.file}: "${k}" is not in the kit`); return kit[k]; };
  if (b.format === 'sprite') return Object.entries(b.ids).map(([id, k]) => `<symbol id="${id}" data-k="${k}" viewBox="0 0 24 24">${body(k)}</symbol>`).join(eol);
  if (b.format === 'js') return b.names.map((k) => `  '${k}': '${body(k).replace(/'/g, "\\'")}',`).join(eol);
  if (b.format === 'tsx') return b.names.map((k) => `  '${k}': <>${body(k)}</>,`).join(eol);
  throw new Error('format ' + b.format);
};

for (const b of cfg.blocks || []) {
  const file = resolve(ROOT, b.file);
  const text = readFileSync(file, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(eol);
  // A marker line is a comment line naming one marker (<!-- kit:begin … -->, // kit:end); a line that
  // names both (prose about the block) is not one.
  const other = { begin: 'kit:end', end: 'kit:begin' };
  const isMarker = (l, w) => /^\s*(<!--|\/\/|\/\*|\{\/\*)/.test(l) && l.includes('kit:' + w) && !l.includes(other[w]);
  const marker = (w) => ({ test: (l) => isMarker(l, w) });
  const i = lines.findIndex((l) => marker('begin').test(l)), j = lines.findIndex((l) => marker('end').test(l));
  if (i < 0 || j < i) { fail(`${b.file}: no kit:begin / kit:end block`); continue; }
  const indent = (lines[i].match(/^\s*/) || [''])[0];
  if (!have) continue;
  const want = gen(b, eol).split(eol).map((l) => indent + l);
  const now = lines.slice(i + 1, j);
  if (want.join('\n') === now.join('\n')) { console.log(`ok   ${b.file}: ${want.length} glyphs match the source`); continue; }
  if (FIX) {
    writeFileSync(file, [...lines.slice(0, i + 1), ...want, ...lines.slice(j)].join(eol));
    console.log(`fix  ${b.file}: block rewritten from the source (${want.length} glyphs)`);
  } else {
    const diff = want.filter((l, k) => l !== now[k]).slice(0, 3).map((l) => l.trim().slice(0, 90));
    fail(`${b.file}: block drifted from the source (${now.length} lines here, ${want.length} expected). First differences:\n     ${diff.join('\n     ')}\n     run: node scripts/icons-check.mjs --fix`);
  }
}

// Stray glyphs: drawing tags outside a kit block and outside a data-art element.
const SHAPE = /<(path|circle|rect|line|polyline|polygon|ellipse)\b/g;
for (const f of cfg.scan || []) {
  const text = readFileSync(resolve(ROOT, f), 'utf8');
  const skip = [];
  // kit blocks
  const lineAt = (re) => { const m = text.match(re); return m ? m.index : -1; };
  const bi = lineAt(/^[ \t]*(<!--|\/\/|\/\*|\{\/\*)(?!.*kit:end).*kit:begin.*$/m), bj = lineAt(/^[ \t]*(<!--|\/\/|\/\*|\{\/\*)(?!.*kit:begin).*kit:end.*$/m);
  if (bi >= 0 && bj > bi) skip.push([bi, bj]);
  // data-art elements, to their matching close tag
  for (const m of text.matchAll(/<(svg|symbol|g|defs|div|section|span)\b[^>]*\bdata-art\b[^>]*>/g)) {
    const tag = m[1];
    let depth = 0, k = m.index;
    const re = new RegExp(`<${tag}\\b[^>]*?(/?)>|</${tag}>`, 'g');
    re.lastIndex = m.index;
    let t;
    while ((t = re.exec(text))) {
      if (t[0].startsWith('</')) depth--; else if (t[1] !== '/') depth++;
      if (depth === 0) { k = re.lastIndex; break; }
    }
    skip.push([m.index, k]);
  }
  let strays = 0;
  for (const m of text.matchAll(SHAPE)) {
    if (skip.some(([a, z]) => m.index > a && m.index < z)) continue;
    const line = text.slice(0, m.index).split('\n').length;
    const snip = text.slice(m.index, m.index + 70).replace(/\s+/g, ' ');
    fail(`${f}:${line}: a glyph that isn't the kit's: ${snip}`);
    strays++;
  }
  if (!strays) console.log(`ok   ${f}: no glyph outside the kit`);
}
console.log(fails ? `${fails} problem(s)` : 'icons: one source, no drift');
process.exit(fails ? 1 : 0);
