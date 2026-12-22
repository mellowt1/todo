// Design F "Spines" (2026-12-22): the closed lists around the open one, the state of a task, Done today, the settings in New task, the open task as a
// page (phone) or a panel beside the list (PC). Mocked Worker; every task is made up.
//   PORT=8133 node scripts/serve.mjs, then: APP_URL=http://localhost:8133/ node scripts/spines-check.mjs
import { chromium } from 'playwright';

const APP = process.env.APP_URL || 'http://localhost:8131/';
const CODE = 'abcdefgh23456789';
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
let failed = 0;
const check = (ok, what) => { if (!ok) failed++; console.log((ok ? 'ok: ' : 'FAIL: ') + what); };
const browser = await chromium.launch();

async function run(phone) {
  const n = phone ? 'phone' : 'desk';
  const t0 = Date.now();
  let k = 0;
  const items = {};
  const put = (id, text, section, extra = {}) => { items[id] = { id, text, section, done: false, doneAt: null, updatedAt: t0 - 1e6 - ++k, pos: t0 - 1000 * k, ...extra }; };
  put('linelate0001', 'Pay the bill · ' + day(-1), 'today');
  put('linenow00001', 'Phone call · ' + day(0) + ' 23:50', 'today');
  put('lineopen0001', 'Pump the tyres', 'today');
  put('lineopen0002', 'Oil the chain', 'today');
  put('lineold00001', 'Fix the draughty window', 'today', { pos: t0 - 23 * 864e5 });
  put('linedone0001', 'Return the lamp', 'today', { done: true, doneAt: t0 - 1000 });
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, isMobile: phone, hasTouch: phone });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, n + ': page error ' + e.message));
  await page.route('**/api/**', (r) => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' };
    const q = r.request();
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
    const p = new URL(q.url()).pathname;
    if (p === `/api/todo/${CODE}/ops`) for (const o of q.postDataJSON().ops || []) { if (o.op === 'delete' || o.type === 'delete') delete items[o.id || o.item.id]; else if (o.item) items[o.item.id] = o.item; }
    if (p.startsWith(`/api/todo/${CODE}`)) return r.fulfill({ json: { items: Object.values(items), rev: ++k, updated: new Date().toISOString(), rejected: [] }, headers });
    if (p.startsWith('/api/tidy/')) return r.fulfill({ json: { text: q.postDataJSON().text, changed: false, kind: 'task', section: 'build' }, headers });
    return r.fulfill({ status: 404, json: {}, headers });
  });
  await page.goto(APP + '?noforce&c=' + CODE + '&api=' + encodeURIComponent('http://localhost:8799'));
  await page.waitForSelector('.row[data-id="lineopen0001"]');
  await page.waitForTimeout(500);
  const wait = (ms) => page.waitForTimeout(ms);
  // Changes go to the hub a moment later, so what it holds is waited for.
  const until = async (fn) => { for (let i = 0; i < 40; i++) { if (fn()) return true; await wait(100); } return false; };
  const find = (text) => Object.values(items).find((i) => i.text.startsWith(text));
  const state = (id) => page.getAttribute(`.row[data-id="${id}"]`, 'class');
  check((await state('linelate0001')).includes('is-late') && (await state('linenow00001')).includes('is-now') && (await state('lineold00001')).includes('is-old') && (await state('lineopen0001')).trim() === 'row', n + ': the dash says late, today, waiting for weeks, open');
  check((await page.textContent('#progress')).replace(/\s+/g, ' ').includes('1 of 6'), n + ': the header counts 1 of 6 ' + await page.textContent('#progress'));

  // Spines: the open list has none; the ones before it stand above (PC: left), the rest below (right).
  put('linesoon0001', 'Buy stamps', 'soon'); put('linebuild001', 'Build a shelf', 'build');
  await page.reload(); await page.waitForSelector('.row[data-id="lineopen0001"]'); await wait(600);
  const spines = () => page.evaluate(() => { const c = document.querySelector('.col').getBoundingClientRect(); const v = [...document.querySelectorAll('.spine')].filter((b) => b.getClientRects().length); const t = document.querySelector('.title-row').getBoundingClientRect();
    return { side: v.map((b) => { const q = b.getBoundingClientRect(); return b.dataset.section + (innerWidth < 900 ? (q.bottom <= t.top + 1 ? ':above' : q.top >= t.bottom ? ':below' : ':OVER') : (q.right <= c.left + 1 ? ':above' : q.left >= c.right - 1 ? ':below' : ':OVER')); }).join(' '),
      small: v.some((b) => { const q = b.getBoundingClientRect(); return q.width < 44 || q.height < 44; }), peek: v.map((b) => (b.querySelector('.peek') || {}).textContent) }; });
  const end = phone ? '' : ' done:below';
  let sp = await spines();
  check(sp.side === 'soon:below build:below others:below' + end && sp.peek[0] === 'Buy stamps' && !sp.small, n + ': Today is open, the others closed with their next task ' + JSON.stringify(sp));
  await page.locator('[data-section="build"]:visible').first().click(); await wait(600);
  sp = await spines();
  check(sp.side === 'today:above soon:above others:below' + end && await page.textContent('#title') === 'Build', n + ': Build opens between them ' + JSON.stringify(sp));
  if (!phone) { await page.click('.nav-done'); await wait(600); sp = await spines(); check(sp.side === 'today:above soon:above build:above others:above' && await page.isVisible('.drow'), n + ': Done opens last ' + sp.side); }
  await page.locator('[data-section="today"]:visible').first().click(); await wait(600);

  // Done today: fold, unfold, reopen, Undo
  check(await page.locator('.dt-row').count() === 1, n + ': what was done today sits under the list');
  await page.click('.dt-head'); await wait(100);
  check(await page.locator('.dt-row').count() === 0 && await page.getAttribute('.dt-head', 'aria-expanded') === 'false', n + ': its head folds it');
  await page.click('.dt-head'); await wait(100);
  await page.click('.dt-check'); await until(() => !items.linedone0001.done);
  check(items.linedone0001.done === false && await page.isVisible('.row[data-id="linedone0001"]') && await page.isHidden('#doneToday'), n + ': its check reopens the task');

  // New task with settings (the phone's sheet)
  if (phone) {
    await page.click('#fab'); await wait(500);
    await page.fill('#capInput', 'Water the plants');
    await page.click('#capPlace'); await page.click('#capOpts [data-v="soon"]');
    await page.click('#capRepeat'); await page.click('#capOpts [data-v="week"]');
    check(await page.evaluate(() => document.activeElement.id) === 'capInput', n + ': the field keeps the keyboard while a setting is picked');
    await page.click('#capAdd'); await until(() => find('Water the plants'));
    const w = find('Water the plants');
    check(w && w.section === 'soon' && w.repeat && w.repeat.every === 'week' && w.text.includes(day(0)), n + ': a list and a repeat go with the task, from today ' + JSON.stringify(w));
    check(await page.getAttribute('#capPlace', 'aria-label') === 'List: Soon. Change' && (await page.textContent('#capRepeat')) === 'Repeat', n + ': the list stays for the next line, the repeat does not');
    await page.keyboard.press('Escape'); await wait(500);
    await page.click('#fab'); await wait(500);
    await page.fill('#capInput', 'Visit the museum');
    await page.fill('#capDate', day(4)); await wait(100);
    check((await page.textContent('#capPlace')) === 'Soon', n + ': a later day points the task at Soon');
    await page.click('#capAdd'); await until(() => find('Visit the museum'));
    const m = find('Visit the museum');
    check(m && m.section === 'soon' && m.text.includes(day(4)), n + ': and it lands there with its day ' + JSON.stringify(m));
    await page.fill('#capInput', 'Sweep the hall'); await page.click('#capAdd'); await until(() => find('Sweep the hall'));
    const s = find('Sweep the hall');
    check(s && !/\d{4}-/.test(s.text), n + ': the next line starts without a day ' + JSON.stringify(s));
    await page.keyboard.press('Escape'); await wait(500);
  }

  // The open task
  await page.click('.row[data-id="lineopen0001"] .text'); await wait(500);
  check(await page.isVisible('#edit'), n + ': a tap opens the task');
  await page.fill('#editDate', day(0)); await until(() => items.lineopen0001.text.includes(day(0)));
  check(items.lineopen0001.text.includes(day(0)) && (await page.textContent('#editDueVal')) === 'Today', n + ': Due sets the day');
  await page.fill('#editDate', ''); await until(() => !items.lineopen0001.text.includes(day(0)));
  check(!/\d{4}-/.test(items.lineopen0001.text) && (await page.textContent('#editDueVal')) === 'No date', n + ': and clears it ' + items.lineopen0001.text);
  await page.click('#chipRow [data-k="place"]'); await wait(150);
  const under = await page.evaluate(() => { const a = document.querySelector('#chipRow [data-k="place"]').getBoundingClientRect(); const b = document.querySelector('.chip-opts[data-k="place"]').getBoundingClientRect(); return Math.abs(b.top - a.bottom) < 2; });
  check(under, n + ': the choices open right under their line');
  await page.click('#chipRow [data-k="place"]'); await wait(150);
  check(await page.isHidden('.chip-opts[data-k="place"]'), n + ': a second tap folds them');
  if (!phone) {
    const a = await page.evaluate(() => ({ inert: document.querySelector('main').inert, l: document.querySelector('#list').getBoundingClientRect().right, e: document.querySelector('#edit').getBoundingClientRect().left }));
    check(!a.inert && a.l <= a.e + 1, n + ': the list stays in use beside the open task ' + JSON.stringify(a));
    await page.fill('#editText', 'Pump both tyres');
    await page.click('.row[data-id="lineopen0002"] .text'); await until(() => items.lineopen0001.text === 'Pump both tyres');
    check(items.lineopen0001.text === 'Pump both tyres' && await page.inputValue('#editText') === 'Oil the chain', n + ': another row saves this one and takes its place');
    check(await page.locator('.row.sel').getAttribute('data-id') === 'lineopen0002', n + ': its row is lit');
    await page.keyboard.press(' '); await wait(1700);
    check(items.lineopen0002.done === true && await page.isHidden('#edit'), n + ': Space ticks it and the panel closes');
    await page.click('.row[data-id="lineopen0001"] .text'); await wait(300);
    await page.click('.nav-item[data-section="soon"]'); await wait(500);
    check(await page.isHidden('#edit') && !(await page.evaluate(() => document.body.classList.contains('has-detail'))), n + ': another list closes the panel');
    await page.click('.nav-item[data-section="today"]'); await wait(400);
    await page.click('.row[data-id="lineopen0001"] .text'); await wait(400);
  }
  await page.click('#editDone'); await wait(1900);
  check(items.lineopen0001.done === true && await page.isHidden('#edit') && await page.isVisible('.dt-row[data-id="lineopen0001"]'), n + ': Mark done ticks it into Done');
  await page.click('.row[data-id="lineold00001"] .text'); await wait(500);
  await page.click('#editDelete'); await wait(900);
  check(!(await page.locator('.row[data-id="lineold00001"]').count()) && await page.isHidden('#edit') && await page.isVisible('#toastUndo'), n + ': the bin deletes it, with Undo');
  await page.click('#toastUndo'); await wait(700);
  check(await page.isVisible('.row[data-id="lineold00001"]'), n + ': Undo brings it back');
  await ctx.close();
}
await Promise.all([run(true), run(false)]);
await browser.close();
console.log(failed ? 'spines-check: FAILED ' + failed : 'spines-check: ok');
process.exit(failed ? 1 : 0);
