// The look of 2026-12-28, against a mocked hub: pictures and rings, This evening, Soon by date, the
// Someday tab with the lanes, More, and that everything fits. iPhone engine and Chromium, light and dark.
//   node scripts/look-check.mjs <out dir>   (serves app/ itself on :8136; every value is made up)
//   TASKS=<file with { id: task }> shows another list instead and only takes pictures.
import { chromium, webkit, devices } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
process.env.PORT = '8136'; await import('./serve.mjs');
const O = process.argv[2] || 'screenshots/look', B = 'http://localhost:8136/', C = 'abcdefgh23456789'; let bad = 0; mkdirSync(O, { recursive: true });
setTimeout(() => { console.log('FAIL: took over a minute'); process.exit(1); }, 58000).unref();
const own = process.env.TASKS ? readFileSync(process.env.TASKS, 'utf8') : null;
const ok = (c, w) => { if (own) return; console.log(c ? 'ok:' : 'FAIL:', w); if (!c) bad++; };
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
function world(clear) {
  if (own) return JSON.parse(own);
  const it = {}; let k = 0; const add = (text, section, x = {}) => { const id = 'example' + String(++k).padStart(5, '0'), t = Date.now() - 6e4 * k; it[id] = { id, text, section, done: false, doneAt: null, updatedAt: t, pos: t, ...x }; };
  const d = clear ? { done: true, doneAt: Date.now() - 1000 } : {};
  add(`Pay the plumber · ${day(-1)}`, 'today', d); add('Clean the house', 'today', d); add('Stretches', 'today', { energy: 'drained', skill: 'cooking', ...d }); add('Order salmon, greens, blueberries and a very long list of other things for the whole week', 'today', d);
  add(`Put the bins out · ${day(1)}`, 'soon', { repeat: { every: 'bins', until: null }, cal: day(1) }); add(`Send the hours · ${day(3)}`, 'soon', { repeat: { every: 'week', until: null }, cal: day(3) }); add(`Dentist · ${day(3)} 10:00`, 'soon', { appt: true, cal: day(3) }); add(`Meeting · ${day(40)} 11:30`, 'soon', { appt: true }); add('Coffee with Sam', 'soon'); add('Fix the lamp', 'soon', { skill: 'construction' });
  add('Start investing', 'someday'); add('A new app', 'build'); add('Play a game with Ana', 'fun'); add('Sam: Lend the ladder', 'others');
  return it;
}
async function open(b, opt, { clear, dark } = {}) {
  const ctx = await b.newContext({ ...opt, colorScheme: dark ? 'dark' : 'light', serviceWorkers: 'block' }), it = world(clear), errs = [], sent = [];
  const p = await ctx.newPage(); p.setDefaultTimeout(7000); p.on('pageerror', (e) => errs.push(e.message));
  await ctx.route('http://localhost:8799/**', async (r) => {
    const h = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }, u = new URL(r.request().url()).pathname;
    if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: h });
    if (u.endsWith('/ops')) for (const o of r.request().postDataJSON().ops) { sent.push(o); if (o.op === 'delete') delete it[o.item.id]; else it[o.item.id] = { ...it[o.item.id], ...o.item }; }
    return /^\/api\/todo\/\w+(\/ops)?$/.test(u) ? r.fulfill({ headers: h, json: { items: Object.values(it), rev: 1, updated: '', rejected: [] } }) : r.fulfill({ status: 404, headers: h, json: {} });
  });
  await p.goto(`${B}?c=${C}&noforce&api=http%3A%2F%2Flocalhost%3A8799`); await p.locator('#list .row[data-id], #empty:not([hidden])').first().waitFor(); await p.waitForTimeout(500);
  return { p, errs, sent, it };
}
const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const shot = (p, n, fullPage) => p.screenshot({ path: `${O}/${n}.png`, fullPage });
const row = (p, t) => p.locator('#list .row', { hasText: t });
const [cr, wk] = await Promise.all([chromium.launch(), webkit.launch()]); const phone = devices['iPhone 14'];
const tab = async (p, s) => { await p.locator(`#switcher [data-section=${s}]`).click(); await p.waitForTimeout(450); };
await Promise.all([
  (async () => {
    const { p, errs, sent, it } = await open(wk, phone);
    ok(await p.locator('#list .row .pic use').count() === 4 && await p.locator('#list .skill, #list .tbatt').count() === 0, 'Today: a picture on every task, no skills or batteries');
    ok(/ 4 to do$|, 4 to do$/.test(await p.locator('#dateLine').textContent()), 'the date and what is left under the title');
    if (!own) {
      ok(await p.locator('.row.lead').count() === 1 && (await p.locator('.row.lead').innerText()).includes('Pay the plumber') && await p.evaluate(() => { const h = [...document.querySelectorAll('#list .row')].map((r) => r.offsetHeight); return h[0] > h[1] * 1.5; }), 'the first task leads on a larger card');
      ok(await row(p, 'Pay the plumber').locator('.tdue.late').count() === 1, 'a late task says so');
      await row(p, 'Stretches').locator('.text').tap(); await p.waitForTimeout(600); await shot(p, 'edit');
      ok(await p.locator('#chipRow [data-k=energy]').count() === 0, 'no energy in the edit sheet');
      await p.locator('#chipRow [data-k=eve]').tap(); await p.locator('#editClose').tap(); await p.waitForTimeout(700);
      ok((await p.locator('#list > li').last().textContent()).includes('Stretches') && await p.locator('.sublabel-eve').count() === 1, 'This evening from the edit sheet');
      await p.reload(); await p.locator('.sublabel-eve').waitFor(); ok(true, 'the evening is still there after a reload');
      ok(!sent.some((o) => 'eve' in o.item), 'the hub is not sent a field it does not know');
    }
    await shot(p, 'today'); ok(await fits(p), 'Today fits');
    await p.locator('#moreBtn').tap(); await p.waitForTimeout(350); await shot(p, 'more'); ok(await p.locator('#moreMenu button:visible').count() === 3, 'More: Done, Music, Give me one');
    await p.locator('#moreMenu [data-act=one]').tap(); await p.waitForTimeout(600); await shot(p, 'one'); ok((await p.locator('#pickBody .pick-name').textContent()).length > 3, 'Give me one picks a task'); await p.locator('#pickClose').tap(); await p.waitForTimeout(500);
    await tab(p, 'soon'); await shot(p, 'soon'); if (own) await shot(p, 'soon-full', true);
    ok(await p.locator('.day').count() === 3 && await p.locator('.sublabel-month').count() >= 1 && await p.locator('.rep-fold').count() === 0, 'Soon: one date per day, the month when it changes, nothing folded away'); ok(await fits(p), 'Soon fits');
    if (!own) ok((await row(p, 'Send the hours').innerText()).includes('Every week'), 'a repeat in words');
    if (!own) {
      ok(await p.locator('.pickday').count() === 2 && await p.locator('.sublabel', { hasText: 'Needs a date' }).count() === 1, 'Soon: tasks without a date are asked for one');
      await row(p, 'Coffee with Sam').locator('.pickday').tap(); await p.waitForTimeout(600); await shot(p, 'day'); await p.locator('#retQuick [data-day=tomorrow]').tap(); await p.waitForTimeout(700);
      ok(await p.locator('.pickday').count() === 1 && Object.values(it).length && await row(p, 'Coffee with Sam').locator('.pickday').count() === 0, 'Tomorrow gives it a date');
      await row(p, 'Fix the lamp').locator('.pickday').tap(); await p.waitForTimeout(500); await p.locator('#retSomeday').tap(); await p.waitForTimeout(700); ok(await row(p, 'Fix the lamp').count() === 0, 'or it goes to Someday');
    }
    await tab(p, 'lanes'); await shot(p, 'someday'); ok(await p.locator('#title').textContent() === 'Someday' && (await p.locator('.sublabel-lane').allTextContents()).map((x) => x.replace(/\d/g, '')).join() === 'People,Build,The rest', 'Someday: People, Build, the rest (a task the hub still files under Fun shows there)');
    if (!own) ok((await row(p, 'Lend the ladder').innerText()).includes('Sam') && !(await row(p, 'Lend the ladder').innerText()).includes('Sam:') && await row(p, 'Play a game with Ana').count() === 1, 'People names the person small');
    await p.locator('#fab').tap(); await p.waitForTimeout(500); ok((await p.locator('#capLabel').textContent()).endsWith('Someday'), 'a new task there goes to Someday'); await shot(p, 'add'); await p.locator('#capDone').tap(); await p.waitForTimeout(500);
    await tab(p, 'today'); if (!own) { await p.locator('#list .row .circle').first().tap(); await p.waitForTimeout(250); await shot(p, 'tick'); await p.waitForTimeout(1200); ok(await p.locator('#list .row').count() === 3 && / 3 to do$/.test(await p.locator('#dateLine').textContent()), 'a tick takes it off and the count follows'); }
    await p.locator('#moreBtn').tap(); await p.locator('#moreMenu [data-act=done]').tap(); await p.waitForTimeout(700); await shot(p, 'done');
    ok(own || await p.locator('.drow .skill').count() > 0, 'Done still shows the skills'); ok(!errs.length, 'no errors ' + errs);
  })(),
  (async () => {
    const { p, errs } = await open(wk, phone, { dark: true }); await shot(p, 'today-dark'); await tab(p, 'soon'); await shot(p, 'soon-dark'); await tab(p, 'lanes'); await shot(p, 'someday-dark'); ok(!errs.length, 'dark: no errors ' + errs);
  })(),
  (async () => {
    const { p } = await open(wk, phone, { clear: true }); await shot(p, 'clear');
    const s = await open(wk, { ...phone, viewport: { width: 320, height: 568 } }); ok(await fits(s.p), 'the smallest iPhone'); await shot(s.p, 'small'); await tab(s.p, 'soon'); ok(await fits(s.p), 'the smallest iPhone, Soon'); await shot(s.p, 'small-soon');
  })(),
  (async () => {
    const { p, errs } = await open(cr, { viewport: { width: 1280, height: 860 } }); await shot(p, 'pc'); await p.locator('.nav-item[data-section=soon]').click(); await p.waitForTimeout(500); await shot(p, 'pc-soon'); ok(await fits(p) && !errs.length, 'PC ' + errs);
    if (!own) {
      await p.locator('.nav-item[data-section=today]').click(); await p.waitForTimeout(400); await row(p, 'Clean the house').click({ button: 'right' }); await p.locator('#menu [data-eve]').click(); await p.waitForTimeout(700); ok((await p.locator('#list > li').last().textContent()).includes('Clean'), 'the menu moves a task to This evening');
      await p.locator('#toastUndo').click(); await p.waitForTimeout(600); ok(await p.locator('.sublabel-eve').count() === 0, 'and Undo brings it back');
      await p.locator('.nav-item[data-section=soon]').click(); await p.waitForTimeout(400); await row(p, 'Fix the lamp').click({ button: 'right' }); await p.locator('#menu [data-eve]').click(); await p.waitForTimeout(900); await p.locator('.nav-item[data-section=today]').click(); await p.waitForTimeout(500); ok((await p.locator('#list > li').last().textContent()).includes('Fix the lamp'), 'from Soon straight into This evening');
    }
  })(),
]);
await Promise.all([cr.close(), wk.close()]); process.exit(bad ? 1 : 0);
