// The shadcn redesign (2026-12-22): every main screen on a phone and a PC, light and dark, against a
// mocked Worker. Screenshots only. Every task and name is made up.
//   PORT=8131 npm run serve, then: APP_URL=http://localhost:8131/ OUT=<folder> node scripts/redesign-shots.mjs
// BIG=1.35 also shows the phone with larger system text.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const APP = process.env.APP_URL || 'http://localhost:8131/';
const OUT = process.env.OUT || 'verify-shots/redesign';
const CODE = 'abcdefgh23456789';
mkdirSync(OUT, { recursive: true });
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

function world() {
  const now = Date.now();
  const D = 864e5;
  let k = 0;
  const t = (id, text, section, extra = {}) => ({ id, text, section, done: false, doneAt: null, updatedAt: now - 1000 * ++k, pos: now - 1000 * k, ...extra });
  const done = (id, text, ago, section = 'today') => t(id, text, section, { done: true, doneAt: now - ago });
  const list = [
    t('lettergem0000001', 'Reply to the gemeente about the parking permit · ' + day(-1) + ' [intake]', 'today'),
    t('dentist000000001', 'Dentist check-up · ' + day(0) + ' 14:30', 'today'),
    t('gym' + day(0).replace(/-/g, ''), 'Gym: Upper body', 'today'),
    t('bikepump00000001', 'Pump the bike tyres', 'today'),
    t('landlord00000001', 'Ask the landlord about the draughty window in the kitchen before it freezes', 'today', { pos: now - 23 * D }),
    t('clean' + day(0).replace(/-/g, '') + 'hoover', 'Hoover the living room', 'today'),
    t('a1b2c3d4e5f6a1b2c3d4e5f6', 'Apply: Policy officer (Ministry of Example) · ' + day(9), 'soon', { link: 'https://example.com/vacancy' }),
    t('b1b2c3d4e5f6a1b2c3d4e5f6', 'Apply: Analyst (Example Institute) · ' + day(16), 'soon', { link: 'https://example.com/vacancy2' }),
    t('stamps0000000001', 'Buy stamps', 'soon'),
    t('drawer0000000001', 'Clear the desk drawer', 'soon', { week: true }),
    t('bins' + day(3).replace(/-/g, ''), 'Put the bins out (GFT) · ' + day(3), 'soon', { repeat: { every: 'bins', until: null } }),
    t('water00000000001', 'Water the plants · ' + day(5), 'soon', { repeat: { every: 'week', until: null } }),
    t('sailing000000001', 'Learn to sail', 'someday'),
    t('buildshelf000001', 'Build a shelf for the hall', 'build'),
    t('nicktaxes0000001', 'Nick: taxes overview', 'others'),
    done('donea00000000001', 'Return the lamp', 36e5), done('doneb00000000001', 'Call the bank', 2 * 36e5),
    done('donec00000000001', 'Book the boiler service', D + 36e5), done('doned00000000001', 'Send the CV', D * 2),
  ];
  return (p) => {
    if (p === `/api/todo/${CODE}`) return { items: list, rev: 1, updated: new Date().toISOString() };
    if (p === `/api/todo/${CODE}/ops`) return { items: list, rev: 1, updated: new Date().toISOString(), rejected: [] };
    if (p === `/api/waiting/${CODE}`) return { items: [{ id: 'waitgemeente01', who: 'Gemeente', what: 'Parking permit', since: day(-20), channel: 'email', chaseDays: 7, nextChase: day(-2), forWhom: null, source: 'todo', state: 'open', chases: 0, chaseDue: false, chaseTask: null }], open: 1, due: 0, names: [] };
    if (p === `/api/soundtrack/${CODE}`) return { lists: { wired: [], normal: [], drained: [] }, max: 3 };
    if (p === `/api/spotify/${CODE}`) return { configured: true, connected: true, canMake: true };
    if (p.startsWith('/api/tidy/')) return { text: 'x', changed: false, kind: 'task' };
    if (p === `/api/intake/${CODE}/cards`) return { tasks: [] };
    if (p === `/api/intake/${CODE}`) return { items: [] };
    if (p.startsWith('/api/hiscores/')) return { skills: [] };
    return null;
  };
}

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const browser = await chromium.launch();
let bad = 0;
async function run(name, { phone, scheme, big, width }) {
  const ctx = await browser.newContext({ viewport: phone ? { width: width || 390, height: 844 } : { width: 1280, height: 800 }, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone, colorScheme: scheme, userAgent: phone ? PHONE : undefined });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { bad++; console.error(name, e.message); });
  const w = world();
  await page.route('**/api/**', (r) => {
    const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: h });
    const out = w(new URL(r.request().url()).pathname);
    return out ? r.fulfill({ json: out, headers: h }) : r.fulfill({ status: 404, json: {}, headers: h });
  });
  if (big) await page.addInitScript((f) => addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = 17 * f + 'px'; }), big);
  await page.goto(APP + '?noforce&c=' + CODE + '&api=' + encodeURIComponent('http://localhost:8799'));
  await page.waitForSelector('.row[data-id="bikepump00000001"]');
  await page.waitForTimeout(700);
  const shot = async (n) => {
    await page.screenshot({ path: join(OUT, name + '-' + n + '.png') });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) { bad++; console.error(name, n, 'scrolls sideways by', wide); }
  };
  const go = async (s) => { await page.click(phone ? `#switcher [data-section="${s}"]` : `.nav-item[data-section="${s === 'lanes' ? 'build' : s}"]`); await page.waitForTimeout(450); };
  await shot('today');
  await page.click('.row[data-id="landlord00000001"] .text');
  await page.waitForTimeout(700); await shot('edit');
  await page.keyboard.press('Escape'); await page.waitForTimeout(500);
  if (phone) await page.click('#fab'); else await page.click('#addDesk');
  await page.waitForTimeout(700);
  await page.keyboard.type('Buy oat milk'); await shot('add');
  await page.keyboard.press('Enter'); await page.waitForTimeout(700); await shot('added');
  await page.keyboard.press('Escape'); await page.waitForTimeout(600);
  await page.focus('.row[data-id="bikepump00000001"]');
  await page.keyboard.press('m'); await page.waitForTimeout(350); await shot('move');
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  await page.click('.row[data-id="bikepump00000001"] .circle'); await page.waitForTimeout(420); await shot('tick');
  await page.waitForTimeout(1300);
  await go('soon'); await shot('soon');
  await go('lanes'); await shot('lanes');
  await page.click(phone ? '#historyBtn' : '.nav-done'); await page.waitForTimeout(700); await shot('done');
  await ctx.close();
}
const only = process.env.ONLY && new RegExp(process.env.ONLY);
const all = { 'phone-light': { phone: true, scheme: 'light' }, 'phone-dark': { phone: true, scheme: 'dark' }, 'desk-light': { scheme: 'light' }, 'desk-dark': { scheme: 'dark' } };
if (process.env.BIG) { all['phone-big'] = { phone: true, scheme: 'light', big: +process.env.BIG }; all['phone-small'] = { phone: true, scheme: 'light', width: 320 }; }
await Promise.all(Object.entries(all).filter(([n]) => !only || only.test(n)).map(([n, o]) => run(n, o)));
await browser.close();
console.log(bad ? bad + ' problems' : 'shots in ' + OUT);
process.exit(bad ? 1 : 0);
