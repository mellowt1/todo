// Screenshot baselines for this app's icon-heavy screens (Kit v2 icons). Compares each screen with
// test/icons-baseline/<name>.png and fails on a visible change; --update writes new baselines.
//   node scripts/icons-baseline.mjs            compare
//   node scripts/icons-baseline.mjs --update   accept the current look as the baseline
// Deterministic: fixed clock, mocked data, fonts loaded, animations finished. 390x844 at DPR 3.
// The app is served from app/ (PORT=8131 npm run serve) and APP_URL points at it; the Worker is
// mocked with page.route (as the *-check scripts do), never the real one. Every task is made up.
import { createRequire } from 'node:module';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(resolve(ROOT, 'package.json'));
const tryReq = (m) => { for (const p of [ROOT, resolve(ROOT, '../morning'), resolve(ROOT, '../kitchen'), resolve(ROOT, '../todo'), 'C:/Users/Admin/Desktop/PAUL AGENTS/morning', 'C:/Users/Admin/Desktop/PAUL AGENTS/kitchen']) { try { return createRequire(resolve(p, 'package.json'))(m); } catch {} } throw new Error('cannot find ' + m); };
const { chromium } = tryReq('playwright');
const { PNG } = tryReq('pngjs');
const UPDATE = process.argv.includes('--update');
const DIR = resolve(ROOT, 'test/icons-baseline');
mkdirSync(resolve(DIR, '_diff'), { recursive: true });

// A pixel counts as changed when a channel moves more than 24/255; a screen fails past 0.1 %.
const THRESH = 24, MAX = 0.001;
function compare(name, buf) {
  const file = resolve(DIR, name + '.png');
  if (UPDATE || !existsSync(file)) { writeFileSync(file, buf); return { name, status: UPDATE ? 'updated' : 'new baseline' }; }
  const a = PNG.sync.read(readFileSync(file)), b = PNG.sync.read(buf);
  if (a.width !== b.width || a.height !== b.height) return { name, status: 'FAIL', why: `size ${b.width}x${b.height} vs ${a.width}x${a.height}` };
  const d = new PNG({ width: a.width, height: a.height });
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const diff = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]));
    const hit = diff > THRESH; if (hit) n++;
    d.data[i] = hit ? 255 : b.data[i] * 0.3; d.data[i + 1] = hit ? 0 : b.data[i + 1] * 0.3; d.data[i + 2] = hit ? 80 : b.data[i + 2] * 0.3; d.data[i + 3] = 255;
  }
  const share = n / (a.width * a.height);
  if (share > MAX) { writeFileSync(resolve(DIR, '_diff', name + '.png'), PNG.sync.write(d)); return { name, status: 'FAIL', why: `${(share * 100).toFixed(2)} % of pixels changed (diff in test/icons-baseline/_diff/)` }; }
  return { name, status: 'ok', why: n ? `${n} px within tolerance` : '' };
}

// ---- To-do ----
const APP = process.env.APP_URL || 'http://localhost:8131/';
const CODE = 'abcdefgh23456789'; // the checks' made-up code
const T0 = new Date('2026-12-07T09:30:00'); // a Monday morning, local time
const day = (n) => { const d = new Date(T0); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const compact = (d) => d.replace(/-/g, '');
const P = { low: '37i9dQZF1DX4sWSpwq3LiO', rain: '3cEYpjA9oz9GiPac4AsH4n', made: '7aBcDeFgHiJkLmNoPqRsTu' };
const pl = (id, pid, title, extra = {}) => ({ id, title, url: 'https://open.spotify.com/playlist/' + pid, uri: 'spotify:playlist:' + pid, ...extra });
const DRAFT = { at: T0.toISOString(), url: 'https://werk.example/vacature/1', title: 'Planner', organisation: 'Example', cv: 'general', cvLabel: 'General', fit: 7, fitLine: 'Strong planning record, no training background yet.', gaps: ['No course line on the CV, add it', 'Little classroom work, mention the workshops'], asks: ['CV', 'Motivation letter'], deadline: day(25), lang: 'nl', letter: 'Geachte heer/mevrouw,\n\nMet interesse las ik de vacature.\n\nMet vriendelijke groet', examples: 2 };

function world() {
  const now = T0.getTime();
  let k = 0;
  const t = (id, text, section, extra = {}) => ({ id, text, section, done: false, doneAt: null, updatedAt: now - 1000 * ++k, pos: now - 1000 * k, ...extra });
  const list = [
    // Today: a repeat, a flagged one, a level, a link, a plain one.
    t('plants000001', `Water the plants · ${day(0)}`, 'today', { repeat: { every: 'week', until: null } }),
    t('flagtoday001', 'Fix the bike light', 'today', { week: true }),
    t('ticket000001', 'Buy the train tickets', 'today', { energy: 'drained' }),
    t('vacancy00001', 'Read the planner vacancy', 'today', { link: 'https://werk.example/vacature/1', energyGuess: 'normal' }),
    t('bins' + compact(day(1)), `Put the bins out · ${day(0)}`, 'today', { repeat: { every: 'bins', until: null } }),
    t('lamp00000001', 'Return the lamp', 'today', { energy: 'wired' }),
    // Soon: an application with its link, dated and undated tasks, then the two folds.
    t('applyplan001', `Apply: Planner opleidingen (Example) · ${day(25)}`, 'soon', { link: 'https://werk.example/vacature/1' }),
    t('soonhair0001', `Haircut · ${day(2)} 11:00`, 'soon'),
    t('soonplain001', 'Call the bank', 'soon'),
    t('caldent00001', `Dentist · ${day(4)} 14:00`, 'soon', { appt: true, cal: day(4) }),
    t('calhair00002', `Physio · ${day(8)} 09:00`, 'soon', { appt: true, cal: day(8) }),
    t('repclaim0001', `Club claim · ${day(14)}`, 'soon', { repeat: { every: '2weeks', until: null } }),
    t('repmeet00001', `Group evening · ${day(5)}`, 'soon', { repeat: { every: '2weeks', until: day(40) } }),
    // Lanes.
    t('build0000001', 'A shared shopping list app', 'build', { energy: 'wired' }),
    t('build0000002', 'Dark mode for the radio page', 'build'),
    t('others000001', 'Friend: send the photos', 'others', { link: 'https://photos.example/album' }),
    t('others000002', 'Friend: the birthday card', 'others', { energy: 'normal' }),
  ];
  const items = Object.fromEntries(list.map((i) => [i.id, i]));
  const lists = {
    wired: [],
    normal: [pl('rainwind01', P.rain, 'Rain on the window')],
    drained: [pl('madenew001', P.made, 'Drained · rainy Sunday · 4 Nov', { made: true }), pl('lowtide001', P.low, 'Low tide')],
  };
  const state = { level: 'drained', setAt: T0.toISOString(), until: new Date(now + 3 * 3600e3).toISOString(), source: 'todo' };
  let rev = 1;
  return {
    route(req) {
      const p = new URL(req.url()).pathname;
      if (p === `/api/todo/${CODE}`) return { items: Object.values(items), rev, updated: T0.toISOString() };
      if (p === `/api/todo/${CODE}/ops`) return { items: Object.values(items), rev: ++rev, updated: T0.toISOString(), rejected: [] };
      if (p === `/api/energy/${CODE}`) return { ...state, pick: null, play: { level: 'drained', title: lists.drained[0].title, url: lists.drained[0].url, uri: lists.drained[0].uri } };
      if (p === `/api/dread/${CODE}`) return { running: null, stopped: null, offer: null };
      if (p === `/api/spotify/${CODE}`) return { configured: true, connected: true, canMake: true };
      if (p === `/api/spotify/${CODE}/playlists`) return { playlists: [] };
      if (p === `/api/soundtrack/${CODE}`) return { lists, max: 3 };
      if (p === `/api/intake/${CODE}/cards`) return { tasks: [] };
      if (p === `/api/intake/${CODE}`) return { items: [] };
      if (p.startsWith('/api/hiscores/')) return { skills: [] };
      if (p === `/api/waiting/${CODE}`) return { items: [], open: 0, due: 0, names: [] };
      if (p === `/api/archive/${CODE}`) return { due: null };
      if (p.startsWith(`/api/skills/${CODE}/track/`)) return { role: null };
      if (p === `/api/apply/${CODE}/applyplan001`) return { state: 'ready', queuedAt: '2026-12-01T09:15:00Z', folder: 'C:\\Users\\Test\\Applications\\2026-12-01 Example - Planner', draft: DRAFT };
      if (p.startsWith('/api/tidy/')) return { text: 'x', changed: false, kind: 'task' };
      return null;
    },
  };
}

// open(browser) -> page at the app with mocked data and a fixed clock.
async function open(browser, scheme = 'light') {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: scheme,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
  });
  const page = await ctx.newPage();
  await page.clock.install({ time: T0 });
  const w = world();
  await page.route('**/api/**', async (r) => {
    const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: h });
    const out = w.route(r.request());
    return out ? r.fulfill({ json: out, headers: h }) : r.fulfill({ status: 404, json: { error: 'not found' }, headers: h });
  });
  await page.goto(APP + '?c=' + CODE + '&noforce&api=' + encodeURIComponent('http://localhost:8799'));
  await page.waitForSelector('.row[data-id="plants000001"]');
  await page.waitForTimeout(1800); // the playlists and the rest load after the list
  return page;
}
const tab = async (page, s) => { await page.click(`#switcher [data-section="${s}"]`); await page.waitForTimeout(500); };
const sheet = async (page, id) => { await page.waitForSelector(`#${id}:not([hidden])`); await page.waitForTimeout(500); };
// A finger held on a row, as on the iPhone (the long press opens the move menu).
async function longPress(page, sel) {
  const b = await page.locator(sel).boundingBox();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
  await page.waitForTimeout(650);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

// Each screen: a name and how to get there from a fresh page.
const SCREENS = [
  { name: 'today-light', go: async () => {} },
  { name: 'today-dark', scheme: 'dark', go: async () => {} },
  { name: 'edit-sheet', go: async (page) => { await page.click('.row[data-id="vacancy00001"] .text'); await sheet(page, 'edit'); } },
  { name: 'move-menu', go: async (page) => { await longPress(page, '.row[data-id="flagtoday001"] .text'); await page.waitForSelector('#menu:not([hidden])'); } },
  { name: 'music-sheet', go: async (page) => { await page.click('#musicBtn'); await page.waitForSelector('#sound:not([hidden]) .mu-level'); await page.waitForTimeout(500); } },
  { name: 'lanes', go: async (page) => { await tab(page, 'lanes'); } },
  { name: 'soon-folds', go: async (page) => { await tab(page, 'soon'); await page.click('.cal-fold'); await page.waitForTimeout(300); await page.click('.rep-fold:not(.cal-fold)'); await page.waitForTimeout(400); } },
  { name: 'apply-sheet', go: async (page) => {
    await tab(page, 'soon');
    await page.click('.row[data-id="applyplan001"] .text');
    await page.waitForSelector('#editApply:not([hidden])');
    await page.waitForTimeout(300);
    await page.click('#editApply');
    await sheet(page, 'apply');
    await page.waitForFunction(() => !document.querySelector('#apBody .ap-wait'));
  } },
];
// ------------------------------

const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const browser = await chromium.launch();
const results = [];
for (const s of SCREENS) {
  if (only && !only.test(s.name)) continue;
  const page = await open(browser, s.scheme);
  await s.go(page);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(600);
  results.push(compare(s.name, await page.screenshot({ animations: 'disabled', caret: 'hide' })));
  await page.context().close();
}
await browser.close();
for (const r of results) console.log(`${r.status.padEnd(12)} ${r.name} ${r.why || ''}`);
const bad = results.filter((r) => r.status === 'FAIL').length;
console.log(bad ? `${bad} screen(s) changed` : 'icon screens match their baselines');
process.exit(bad ? 1 : 0);
