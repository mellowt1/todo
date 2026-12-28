// Renders the app icon (app/icons/icon.svg; drawn by PAUL AGENTS/handoffs/todo-icon/build.mjs)
// to the PNG sizes iOS and Android want. Full-bleed squares: iOS rounds them itself.
// Android may cut the maskable one to a circle, so its art is drawn smaller.
//   npm run icons
import { Resvg } from '@resvg/resvg-js';
import { readFileSync, writeFileSync } from 'node:fs';

const out = new URL('../app/icons/', import.meta.url);
const svg = readFileSync(new URL('icon.svg', out), 'utf8');
for (const [name, size] of [['icon-180.png', 180], ['icon-192.png', 192], ['icon-512.png', 512], ['icon-512-maskable.png', 512]]) {
  const art = name.includes('maskable') ? svg.replace('<g id="art">', '<g id="art" transform="translate(256 256) scale(.76) translate(-256 -256)">') : svg;
  const png = new Resvg(art, { fitTo: { mode: 'width', value: size } }).render().asPng();
  writeFileSync(new URL(name, out), png);
  console.log(name, png.length, 'bytes');
}
