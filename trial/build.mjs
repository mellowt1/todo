// Builds the trial site "To-do A" (2026-12-28): a copy of app/ as a site of its own, so the live app, its
// offline cache and the other trial stay untouched.   node trial/build.mjs [out folder, default ../todo-a-site]
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const here = fileURLToPath(new URL('./', import.meta.url)), app = resolve(here, '../app');
const out = resolve(process.argv[2] || resolve(here, '../../todo-a-site'));
mkdirSync(out, { recursive: true });
const had = readdirSync(out).filter((f) => f !== '.git');
if (had.length && !had.includes('.nojekyll')) throw new Error(out + ' holds something else');
for (const f of had) rmSync(join(out, f), { recursive: true, force: true });
cpSync(app, out, { recursive: true });
const edit = (f, pairs) => { let s = readFileSync(join(out, f), 'utf8').replace(/\r/g, ''); for (const [a, b] of pairs) { if (!s.includes(a)) throw new Error(f + ' has no ' + a); s = s.replaceAll(a, b); } writeFileSync(join(out, f), s); };

const svg = readFileSync(join(here, 'icon.svg'), 'utf8');
for (const [f, w] of [['icon-180', 180], ['icon-192', 192], ['icon-512', 512], ['icon-512-maskable', 512]]) writeFileSync(join(out, 'icons', f + '.png'), new Resvg(svg, { fitTo: { mode: 'width', value: w } }).render().asPng());
const v = '?v=' + createHash('sha256').update(svg).digest('hex').slice(0, 6); // a new logo gets a new address
edit('index.html', [['name="apple-mobile-web-app-title" content="To-do"', 'name="apple-mobile-web-app-title" content="To-do A"'], ['icons/icon-180.png', 'icons/icon-180.png' + v], ['icons/icon-192.png', 'icons/icon-192.png' + v]]);
edit('manifest.webmanifest', [['"name": "To-do"', '"name": "To-do A"'], ['"short_name": "To-do"', '"short_name": "To-do A"'], ...['icon-180', 'icon-192', 'icon-512', 'icon-512-maskable'].map((n) => [n + '.png"', n + '.png' + v + '"'])]);

// The cache is named after what is in it. Its prefix is its own: the live app clears 'todo-', the other trial 'trialtodo-'.
const h = createHash('sha256');
for (const f of readdirSync(out, { recursive: true, withFileTypes: true }).filter((d) => d.isFile() && !d.parentPath.includes('.git')).map((d) => join(d.parentPath, d.name)).sort()) h.update(readFileSync(f));
const id = h.digest('hex').slice(0, 12);
edit('sw.js', [["const CACHE = 'todo-dev';", `const CACHE = 'todoatrial-${id}';`], ["k.startsWith('todo-')", "k.startsWith('todoatrial-')"]]);
writeFileSync(join(out, '.nojekyll'), '');
writeFileSync(join(out, 'README.md'), 'To-do A: a trial of a new To-do, built by trial/build.mjs in the todo repo. Do not edit by hand.\n');
console.log('built', out, id);
