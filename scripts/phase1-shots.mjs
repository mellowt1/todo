// Phase 1 (2026-12-06): Today, Soon, Lanes and the edit sheet on an iPhone, light and dark, against a
// mocked Worker that has every feature switched on its side (a level set, a running timer with
// "Music for this?", a task passed on 5 times, playlists, a flagged task, Build and Others lanes, Someday
// and Fun empty). Run once before and once after a change to compare what the page shows.
// Screenshots only, plus a few facts printed per screen. Every task and name is made up.
//   PORT=8091 npm run serve, then: APP_URL=http://localhost:8091/ SHOTS=after node scripts/phase1-shots.mjs
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const APP = process.env.APP_URL || 'http://localhost:8091/';
const TAG = process.env.SHOTS || 'after';
const CODE = 'abcdefgh23456789';
const OUT = new URL('../screenshots/phase1/', import.meta.url);
mkdirSync(OUT, { recursive: true });
const file = (n) => fileURLToPath(new URL(n + '.png', OUT));
const ymd = (d) => d.toLocaleDateString('en-CA');

function world() {
  const now = Date.now();
  const inDays = (n) => ymd(new Date(now + n * 864e5));
  let k = 0;
  const t = (id, text, section, extra = {}) => ({ id, text, section, done: false, doneAt: null, updatedAt: now - 1000 * ++k, pos: now - 1000 * k, ...extra });
  const items = Object.fromEntries([
    t('todaylucho01', 'Ticket for Lucho November', 'today', { energy: 'drained', week: true }),
    t('todaylamp001', 'Return the lamp', 'today', { energy: 'normal' }),
    t('todaybike001', 'Pump the bike tyres', 'today', { energyGuess: 'normal' }),
    t('todaymail001', 'Answer the landlord email', 'today', { energy: 'wired' }),
    t('todayboil001', 'Book the boiler service', 'today', { energy: 'normal' }),
    t('soonstamp001', 'Buy stamps', 'soon', { energy: 'drained', week: true }),
    t('soondent0001', 'Dentist · ' + inDays(9) + ' 10:30', 'soon', { energy: 'normal', appt: true }),
    t('soondesk0001', 'Clear the desk drawer', 'soon', { energy: 'normal' }),
    t('soonpass0001', 'Renew the passport photo', 'soon'),
    t('buildwidg001', 'Widget for the morning screen', 'build', { energy: 'wired' }),
    t('buildicon001', 'New icon for Door', 'build', { energy: 'normal' }),
    t('othersnick01', 'Nick: taxes overview', 'others', { energy: 'normal' }),
    t('othersmum001', 'Mum: print the tickets', 'others', { energy: 'drained' }),
  ].map((i) => [i.id, i]));
  const startedAt = new Date(now - 7 * 60e3).toISOString();
  const play = { level: 'drained', title: 'Low tide', url: 'https://open.spotify.com/playlist/37i9dQZF1DX4sWSpwq3LiO', uri: 'spotify:playlist:37i9dQZF1DX4sWSpwq3LiO' };
  return {
    items,
    route(req) {
      const p = new URL(req.url()).pathname;
      if (p === `/api/todo/${CODE}`) return { items: Object.values(items), rev: 1, updated: new Date().toISOString() };
      if (p === `/api/todo/${CODE}/ops`) return { items: Object.values(items), rev: 2, updated: new Date().toISOString(), rejected: [] };
      if (p === `/api/energy/${CODE}`) return { level: 'drained', setAt: new Date(now - 3600e3).toISOString(), until: new Date(now + 3 * 3600e3).toISOString(), source: 'morning', pick: null, play };
      if (p === `/api/energy/${CODE}/pick`) return { level: 'drained', pick: null };
      if (p === `/api/dread/${CODE}`) return { running: { task: 'todaylamp001', name: 'Return the lamp', startedAt, dread: null, source: 'todo', mins: 7, level: 'normal' }, stopped: null, offer: Object.assign({ startedAt }, play) };
      if (p === `/api/archive/${CODE}`) return { due: [{ task: 'todayboil001', name: 'Book the boiler service', section: 'today', skips: 5 }], archived: 2, limit: 5 };
      if (p === `/api/waiting/${CODE}`) {
        const w = (id, who, what, since, due) => ({ id, who, what, since, channel: 'email', chaseDays: 7, nextChase: inDays(1), forWhom: null, source: 'todo', state: 'open', chases: 0, chaseDue: due, chaseTask: null });
        const list = [w('waitgemeente01', 'Gemeente', 'Parking permit', '2026-11-21', true), w('waitaccount001', 'the accountant', 'Tax papers', '2026-11-30', false)];
        return { items: list, open: list.length, due: 1, names: ['Gemeente', 'the accountant'] };
      }
      if (p === `/api/soundtrack/${CODE}`) return { lists: { wired: [], normal: [], drained: [Object.assign({ id: 'lowtide001' }, play)] }, max: 3 };
      if (p === `/api/spotify/${CODE}`) return { configured: true, connected: true, canMake: true };
      if (p === `/api/tidy/${CODE}`) return { text: 'x', changed: false, kind: 'task' };
      if (p === `/api/intake/${CODE}/cards`) return { tasks: [] };
      if (p === `/api/intake/${CODE}`) return { items: [] };
      if (p.startsWith('/api/hiscores/')) return { skills: [] };
      return null;
    },
  };
}

const facts = (page) => page.evaluate(() => {
  const vis = (sel) => { const el = document.querySelector(sel); return !!el && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length); };
  return {
    music: vis('#musicBtn'), energy: vis('#energy'), running: vis('#running'), offer: vis('#runOffer'), fate: vis('#fate'),
    tabs: Array.from(document.querySelectorAll('#switcher button')).filter((b) => b.offsetWidth).map((b) => b.dataset.section).join(' '),
  };
});

const browser = await chromium.launch();
let errs = 0;
const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
for (const scheme of ['light', 'dark']) {
  const w = world();
  const name = TAG + '-' + scheme;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme, userAgent: ua });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/**', async (r) => {
    const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: h });
    const out = w.route(r.request());
    return out ? r.fulfill({ json: out, headers: h }) : r.fulfill({ status: 404, json: { error: 'not found' }, headers: h });
  });
  await page.goto(APP + '?c=' + CODE + '&api=' + encodeURIComponent('http://localhost:8799'));
  await page.waitForSelector('.row[data-id="todaylucho01"]');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: file(name + '-today') });
  console.log(name, 'today', JSON.stringify(await facts(page)));
  await page.click('.row[data-id="todaybike001"] .text');
  await page.waitForSelector('#edit:not([hidden])');
  await page.waitForTimeout(450);
  await page.screenshot({ path: file(name + '-edit') });
  console.log(name, 'edit chips:', (await page.locator('#chipRow .chip').allTextContents()).join(' | '), '· timer button:', await page.isVisible('#editStart'));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(450);
  await page.click('#switcher [data-section="soon"]');
  await page.waitForTimeout(600);
  await page.screenshot({ path: file(name + '-soon') });
  await page.click('#switcher [data-section="lanes"]');
  await page.waitForTimeout(600);
  await page.screenshot({ path: file(name + '-lanes') });
  if (errors.length) { errs++; console.error(name, errors); }
  await ctx.close();
}
await browser.close();
console.log(errs ? 'phase1-shots: page errors' : 'phase1-shots: done');
