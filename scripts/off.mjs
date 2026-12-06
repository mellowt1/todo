// Phase 1 (2026-12-06): what app.js switches off (its OFF list), for the checks. A check of a feature
// that is off says so and stops; take the name out of OFF in app.js and the check runs again.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../app/app.js', import.meta.url), 'utf8');
const m = src.match(/const OFF = new Set\(\[([^\]]*)\]\)/);
export const OFF = new Set(m ? Array.from(m[1].matchAll(/'([^']+)'/g), (x) => x[1]) : []);

export function skipIfOff(name, what) {
  if (!OFF.has(name)) return;
  console.log(`skip: ${what} is switched off in app.js (OFF has '${name}', Phase 1, 2026-12-06). Take it out of OFF to run this check.`);
  process.exit(0);
}
