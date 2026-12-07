// Renders the app icon (app/icons/icon.svg, Kit v2's mini hero; its source is PAUL AGENTS/kit-icons)
// to the PNG sizes iOS and Android want. Full-bleed squares: iOS rounds them itself.
//   npm run icons
import { Resvg } from '@resvg/resvg-js';
import { readFileSync, writeFileSync } from 'node:fs';

const out = new URL('../app/icons/', import.meta.url);
const svg = readFileSync(new URL('icon.svg', out), 'utf8');
for (const [name, size] of [['icon-180.png', 180], ['icon-192.png', 192], ['icon-512.png', 512], ['icon-512-maskable.png', 512]]) {
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
  writeFileSync(new URL(name, out), png);
  console.log(name, png.length, 'bytes');
}
