// Phase 3 (2026-12-06): To-do on the shared kit. Today, Soon, Lanes, the edit sheet and the capture sheet
// on an iPhone (light and dark) and on a 1440 desktop, against a mocked Worker; then frame strips of a tick
// (0, 150, 600, 900 ms after the tap) and of the edit sheet opening (0, 150, 450 ms), once with motion and
// once with reduced motion. Run once before and once after a change to compare. Every task and name is
// made up.
//   PORT=8091 npm run serve, then: APP_URL=http://localhost:8091/ SHOTS=after node scripts/phase3-shots.mjs
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP = process.env.APP_URL || 'http://localhost:8091/';
const TAG = process.env.SHOTS || 'after';
const CODE = 'abcdefgh23456789';
const OUT = new URL('../screenshots/phase3/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const file = (n) => fileURLToPath(new URL(n + '.png', OUT));
const ymd = (d) => d.toLocaleDateString('en-CA');

function world() {
  const now = Date.now();
  const inDays = (n) => ymd(new Date(now + n * 864e5));
  let k = 0;
  const t = (id, text, section, extra = {}) => ({ id, text, section, done: false, doneAt: null, updatedAt: now - 1000 * ++k, pos: now - 1000 * k, ...extra });
  const items = Object.fromEntries([
    t('todaylamp001', 'Return the lamp', 'today'),
    t('todayplum001', 'Chase the plumber about the leaking tap', 'today', { energy: 'drained', waiting: 'waitplumb001' }),
    t('todaybike001', 'Pump the bike tyres', 'today'),
    t('todayperm001', 'Renew the parking permit · ' + inDays(-1), 'today'),
    t('todaybins001', 'Put the bins out · ' + inDays(0), 'today', { repeat: { every: 'week', until: null } }),
    t('todaygift001', 'Birthday card for Olivia · ' + inDays(-3), 'today'),
    t('todayboil001', 'Book the boiler service', 'today'),
    t('soonstamp001', 'Buy stamps', 'soon'),
    t('soondent0001', 'Dentist · ' + inDays(9) + ' 10:30', 'soon', { appt: true }),
    t('soondesk0001', 'Clear the desk drawer', 'soon'),
    t('soonpass0001', 'Renew the passport photo · ' + inDays(4), 'soon'),
    t('buildwidg001', 'Widget for the morning screen', 'build'),
    t('buildicon001', 'New icon for Door', 'build'),
    t('othersnick01', 'Nick: taxes overview', 'others'),
    t('othersmum001', 'Mum: print the tickets', 'others'),
    t('donecoff0001', 'Buy coffee beans', 'today', { done: true, doneAt: now - 3600e3 }),
  ].map((i) => [i.id, i]));
  let rev = 1;
  const waiting = [
    { id: 'waitplumb001', who: 'the plumber', what: 'the leaking tap', since: inDays(-4), channel: 'phone', chaseDays: 3, nextChase: inDays(0), forWhom: null, source: 'todo', state: 'open', chases: 1, chaseDue: true, chaseTask: 'todayplum001' },
    { id: 'waitaccount1', who: 'the accountant', what: 'Tax papers', since: inDays(-2), channel: 'email', chaseDays: 7, nextChase: inDays(5), forWhom: null, source: 'todo', state: 'open', chases: 0, chaseDue: false, chaseTask: null },
  ];
  return {
    route(req) {
      const p = new URL(req.url()).pathname;
      const list = () => ({ items: Object.values(items), rev, updated: new Date().toISOString() });
      if (p === `/api/todo/${CODE}`) return list();
      if (p === `/api/todo/${CODE}/ops`) {
        for (const o of req.postDataJSON().ops) { if (o.op === 'upsert') items[o.item.id] = Object.assign({}, items[o.item.id], o.item); else delete items[o.item.id]; }
        rev++;
        return Object.assign(list(), { rejected: [] });
      }
      if (p === `/api/waiting/${CODE}`) return { items: waiting, open: waiting.length, due: waiting.filter((w) => w.chaseDue).length, names: ['the plumber', 'the accountant'] };
      if (p.startsWith(`/api/waiting/${CODE}/`)) {
        const w = waiting.find((x) => x.id === p.split('/').pop());
        if (w) { w.chaseDue = false; w.nextChase = inDays(3); if (w.chaseTask) { delete items[w.chaseTask]; rev++; } w.chaseTask = null; }
        return { item: w || null };
      }
      if (p === `/api/soundtrack/${CODE}`) return { lists: { wired: [], normal: [], drained: [] }, max: 3 };
      if (p === `/api/spotify/${CODE}`) return { configured: false, connected: false, canMake: false };
      if (p === `/api/energy/${CODE}`) return { level: null, setAt: null, until: null, source: null, pick: null, play: null };
      if (p === `/api/dread/${CODE}`) return { running: null, stopped: null, offer: null };
      if (p === `/api/archive/${CODE}`) return { due: [], archived: 0, limit: 5 };
      if (p === `/api/tidy/${CODE}`) return { text: 'x', changed: false, kind: 'task' };
      if (p === `/api/intake/${CODE}/cards`) return { tasks: [] };
      if (p === `/api/intake/${CODE}`) return { items: [] };
      if (p.startsWith('/api/hiscores/')) return { skills: [] };
      return null;
    },
  };
}

const browser = await chromium.launch();
let errs = 0;
const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const URL_ = APP + '?c=' + CODE + '&noforce&api=' + encodeURIComponent('http://localhost:8799');

async function open(opts) {
  const w = world();
  const ctx = await browser.newContext(Object.assign({ deviceScaleFactor: 2 }, opts));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/**', async (r) => {
    const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: h });
    const out = w.route(r.request());
    return out ? r.fulfill({ json: out, headers: h }) : r.fulfill({ status: 404, json: { error: 'not found' }, headers: h });
  });
  // No first-use nudge, so every run starts the same.
  await page.addInitScript(() => { try { localStorage.setItem('todo.ui', JSON.stringify({ section: 'today', nudged: true, installOff: true })); } catch (e) { /* */ } });
  await page.goto(URL_);
  await page.waitForSelector('.row[data-id="todaylamp001"]');
  await page.waitForTimeout(2200); // the waiting list and the rest load after the list
  return { ctx, page, errors };
}
const phoneOpts = (scheme, reduce) => ({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: scheme, userAgent: ua, reducedMotion: reduce ? 'reduce' : 'no-preference' });

// Screens.
for (const scheme of ['light', 'dark']) {
  const { ctx, page, errors } = await open(phoneOpts(scheme));
  const name = TAG + '-phone-' + scheme;
  await page.screenshot({ path: file(name + '-today') });
  await page.click('.row[data-id="todaybike001"] .text');
  await page.waitForSelector('#edit:not([hidden])');
  await page.waitForTimeout(700);
  await page.screenshot({ path: file(name + '-edit') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await page.click('#fab');
  await page.waitForSelector('#capture:not([hidden])');
  await page.keyboard.type('Call the bike shop');
  await page.waitForTimeout(700);
  await page.screenshot({ path: file(name + '-capture') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  await page.click('#switcher [data-section="soon"]');
  await page.waitForTimeout(700);
  await page.screenshot({ path: file(name + '-soon') });
  await page.click('#switcher [data-section="lanes"]');
  await page.waitForTimeout(700);
  await page.screenshot({ path: file(name + '-lanes') });
  if (errors.length) { errs++; console.error(name, errors); }
  await ctx.close();
}
{
  const { ctx, page, errors } = await open({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const name = TAG + '-desk-light';
  await page.screenshot({ path: file(name + '-today') });
  await page.click('.row[data-id="todaybike001"] .text');
  await page.waitForSelector('#edit:not([hidden])');
  await page.waitForTimeout(600);
  await page.screenshot({ path: file(name + '-edit') });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  await page.keyboard.press('n');
  await page.keyboard.type('Call the bike shop');
  await page.waitForTimeout(500);
  await page.screenshot({ path: file(name + '-capture') });
  await page.keyboard.press('Escape');
  await page.click('.nav-item[data-section="soon"]');
  await page.waitForTimeout(600);
  await page.screenshot({ path: file(name + '-soon') });
  await page.click('.nav-item[data-section="build"]');
  await page.waitForTimeout(600);
  await page.screenshot({ path: file(name + '-lanes') });
  if (errors.length) { errs++; console.error(name, errors); }
  await ctx.close();
}

// QUICK=1 skips the strips. Frame strips: each frame on a fresh page, so the wait before it is the only timing in it.
async function strip(label, times, reduce, act, clip) {
  const frames = [];
  for (const ms of times) {
    const { ctx, page, errors } = await open(phoneOpts('light', reduce));
    const t0 = await act(page);
    if (ms) await page.waitForTimeout(Math.max(0, ms - (Date.now() - t0)));
    const real = Date.now() - t0;
    const buf = await page.screenshot(clip ? { clip: await clip(page) } : {});
    frames.push({ ms, real, src: 'data:image/png;base64,' + buf.toString('base64') });
    if (errors.length) { errs++; console.error(label, errors); }
    await ctx.close();
  }
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await page.setContent('<body style="margin:0;padding:16px;background:#ddd;font:14px system-ui;display:flex;gap:12px;align-items:flex-start;width:max-content">' +
    frames.map((f) => '<figure style="margin:0;display:flex;flex-direction:column;gap:6px"><img src="' + f.src + '" style="width:' + (clip ? 360 : 300) + 'px;border:1px solid #bbb;background:#fff"><figcaption>' + f.ms + ' ms (shot at ' + f.real + ' ms)</figcaption></figure>').join('') + '</body>');
  await page.waitForTimeout(200);
  await page.screenshot({ path: file(label), fullPage: true });
  await ctx.close();
  console.log(label, frames.map((f) => f.ms + '~' + f.real).join(' '));
}
const listClip = async (page) => { const b = await page.locator('#list').boundingBox(); return { x: 0, y: Math.max(0, b.y - 8), width: 390, height: 360 }; };
const tick = async (page) => { const t0 = Date.now(); await page.locator('.row[data-id="todaybike001"] .circle').dispatchEvent('click'); return t0; };
const sheet = async (page) => { const t0 = Date.now(); await page.locator('.row[data-id="todaybike001"] .text').dispatchEvent('click'); return t0; };
for (const reduce of process.env.QUICK ? [] : [false, true]) {
  const tag = TAG + (reduce ? '-reduced' : '');
  await strip(tag + '-tick-strip', [0, 150, 600, 900], reduce, tick, listClip);
  await strip(tag + '-sheet-strip', [0, 150, 450], reduce, sheet, null);
}
{
  const { ctx, page, errors } = await open(phoneOpts('light', true));
  await page.screenshot({ path: file(TAG + '-reduced-phone-light-today') });
  if (errors.length) { errs++; console.error('reduced', errors); }
  await ctx.close();
}
await browser.close();
console.log(errs ? 'phase3-shots: page errors' : 'phase3-shots: done');
