// End to end check against the local Worker (wrangler dev on :8787) and the local app (npm run serve on :8080).
// Drives the real app in Chromium (or WebKit), asserts each flow, and saves screenshots to screenshots/.
//   npm run check           Chromium
//   npm run check:webkit    WebKit, screenshots in screenshots/webkit/
// APP_URL and API_URL point it at other servers. Uses the dev values in worker/.dev.vars. Never the real code.
import { chromium, webkit } from 'playwright';
import { OFF } from './off.mjs';
import { readFileSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { touch as finger } from './touch.mjs';

const vars = Object.fromEntries(readFileSync(new URL('../worker/.dev.vars', import.meta.url), 'utf8')
  .split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const ENGINE = process.env.ENGINE || (process.argv.includes('--webkit') ? 'webkit' : 'chromium');
if (!['chromium', 'webkit'].includes(ENGINE)) throw new Error('ENGINE must be chromium or webkit');
const API = (process.env.API_URL || 'http://localhost:8787').replace(/\/+$/, '');
const APP = process.env.APP_URL || 'http://localhost:8080/';
// The app finds a Worker on another port through ?api=.
const Q = process.env.API_URL ? '&api=' + encodeURIComponent(API) : '';
const CODE = vars.TODO_CODE;
const SHOTS = new URL(ENGINE === 'chromium' ? '../screenshots/' : '../screenshots/webkit/', import.meta.url);
mkdirSync(SHOTS, { recursive: true });

const results = [];
// A step this engine cannot run says so, with the reason.
function skip(name, why) { results.push(['skip', name, why]); console.log('skip', name, '\n     ', why); }
async function step(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('ok  ', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('FAIL', name, '\n     ', e.message.split('\n')[0]); }
}

/* ---------- API helpers ---------- */
const getList = async () => (await (await fetch(`${API}/api/todo/${CODE}`)).json()).items;
async function postOps(ops) {
  const r = await fetch(`${API}/api/todo/${CODE}/ops`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops }) });
  return r.json();
}
async function resetServer() {
  const items = await getList();
  if (items.length) await postOps(items.map((i) => ({ op: 'delete', item: { id: i.id, updatedAt: Date.now() + 1000 } })));
}
let n = 0;
const nid = () => 'seed' + String(++n).padStart(4, '0') + Math.random().toString(36).slice(2, 10);
function task(text, section = 'today', over = {}) {
  const t = Date.now() - 60000 - n * 1000;
  return { op: 'upsert', item: { id: nid(), text, section, done: false, doneAt: null, updatedAt: t, pos: t, ...over } };
}
const DAY = 86400000;
// Never in the future, so a run before 09:10 still has the task ticked in the test as the newest.
function at(daysAgo, h, m) { const d = new Date(Date.now() - daysAgo * DAY); d.setHours(h, m, 0, 0); return Math.min(d.getTime(), Date.now() - 600000); }
async function until(fn, ms = 6000, msg = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + msg);
    await new Promise((r) => setTimeout(r, 150));
  }
}
const serverHas = (pred, msg) => until(async () => (await getList()).find(pred), 8000, msg);

/* ---------- Browser helpers ---------- */
const browser = await (ENGINE === 'webkit' ? webkit : chromium).launch();
const phone = (scheme) => browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: scheme });
const shot = (page, name) => page.screenshot({ path: fileURLToPath(new URL(name + '.png', SHOTS)) });
const touch = (page) => finger(page, ENGINE);
const row = (page, text) => page.locator('.row', { hasText: text });
// Done sits behind the three dots; the third tab, Someday, holds Someday and the lanes (its key is 'lanes').
const openDone = async (page) => { await page.click('#moreBtn'); await page.click('#moreMenu [data-act="done"]'); };
const openTexts = (page) => page.locator('#list .row .text').allTextContents();

/* ================= Phone, light ================= */
await resetServer();

const ctx = await phone('light');
const page = await ctx.newPage();
page.on('pageerror', (e) => results.push(['FAIL', 'page error', e.message]));

await step('missing code shows the full screen message', async () => {
  await page.goto(APP);
  await page.waitForSelector('#nocode:not([hidden])');
  assert.match(await page.textContent('#nocode'), /This link is missing its code\. Open the private link again\./);
  await shot(page, 'phone-missing-code-light');
});

await step('first open: empty Today with first open copy', async () => {
  await page.goto(APP + '?c=' + CODE + Q);
  await page.waitForSelector('#empty:not([hidden])');
  assert.equal((await page.textContent('#empty p')).trim(), 'Nothing here yet. Tap plus to add a task.');
  await shot(page, 'phone-empty-light');
});

await step('empty state glyph has its circle and sits in the middle', async () => {
  assert.equal(await page.locator('#empty use').evaluate((u) => document.querySelector(u.getAttribute('href')).querySelectorAll('circle').length), 1);
  const y = (await page.locator('#empty svg').boundingBox()).y;
  assert.ok(y > 240 && y < 360, 'glyph top at ' + Math.round(y));
});

const seedToday = ['Buy coffee beans', 'Send the invoice copy to the accountant', 'Renew the museum card', 'Pick up the parcel at the post office', 'Reply to the landlord about the boiler'];
await step('capture: plus opens the sheet, Return saves and keeps it open', async () => {
  await page.click('#fab');
  await page.waitForSelector('#capture:not([hidden])');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'capInput');
  assert.equal(await page.textContent('#capLabel'), 'Adds to Today');
  for (const t of seedToday) { await page.keyboard.type(t); await page.keyboard.press('Enter'); }
  assert.equal(await page.inputValue('#capInput'), '');
  assert.ok(await page.isVisible('#capture'));
  await page.keyboard.type('Book the bike in for a service');
  await shot(page, 'phone-capture-light');
  await page.keyboard.press('Enter');
  await page.click('#capture .scrim', { position: { x: 200, y: 100 } });
  await page.waitForSelector('#capture', { state: 'hidden' });
  const texts = await openTexts(page);
  assert.equal(texts[0], 'Book the bike in for a service');
  assert.equal(texts.length, 6);
});

await step('new tasks reach the Worker', async () => {
  await until(async () => (await getList()).length === 6, 8000, 'six tasks on the server');
});

await step('Today with tasks', async () => {
  await page.waitForTimeout(1200);
  await shot(page, 'phone-today-light');
});

await step('circle tap marks done, toast Undo brings it back', async () => {
  await row(page, 'Buy coffee beans').locator('.circle').click();
  await page.waitForSelector('#toast:not([hidden])');
  assert.equal(await page.textContent('#toastText'), 'Done.');
  await until(async () => !(await openTexts(page)).includes('Buy coffee beans'), 3000, 'row to leave');
  await page.click('#toastUndo');
  await until(async () => (await openTexts(page)).includes('Buy coffee beans'), 3000, 'row back');
  await serverHas((i) => i.text === 'Buy coffee beans' && !i.done && i.updatedAt > Date.now() - 20000, 'undo on server');
});

await step('swipe right: mid swipe, then commit with toast', async () => {
  const t = await touch(page);
  const r = row(page, 'Reply to the landlord about the boiler');
  await t.drag(r, 140, { end: false });
  await page.waitForTimeout(100);
  await shot(page, 'phone-swipe-right-mid-light');
  await t.to(260);
  await t.release();
  await page.waitForSelector('#toast:not([hidden])');
  await until(async () => !(await openTexts(page)).includes('Reply to the landlord about the boiler'), 3000, 'row to leave');
  await shot(page, 'phone-swipe-done-toast-light');
  await serverHas((i) => i.text === 'Reply to the landlord about the boiler' && i.done, 'done on server');
});

await step('swipe left reveals Today, Soon, Someday; tap moves with toast', async () => {
  const t = await touch(page);
  const r = row(page, 'Pick up the parcel at the post office');
  await t.drag(r, -220);
  await page.waitForTimeout(300);
  assert.ok(await r.evaluate((el) => el.classList.contains('swipe-l')));
  // Someday is empty here: switched off (app.js OFF) it is not offered until it holds a task.
  assert.equal(await r.locator('.swipe-move button[data-move="someday"]').count(), OFF.has('laneSomeday') ? 0 : 1);
  await shot(page, 'phone-move-reveal-light');
  await r.locator('.swipe-move button[data-move="soon"]').click();
  await page.waitForSelector('#ret:not([hidden])'); await page.waitForTimeout(500); await page.click('#retSkip'); await page.waitForSelector('#ret', { state: 'hidden' }); // Soon asks for a day; closed, the task waits under Needs a date
  await until(async () => (await page.textContent('#toastText')) === 'Moved to Soon.', 3000, 'move toast');
  await until(async () => !(await openTexts(page)).includes('Pick up the parcel at the post office'), 3000, 'row to leave');
  await shot(page, 'phone-moved-toast-light');
  await serverHas((i) => i.text === 'Pick up the parcel at the post office' && i.section === 'soon', 'move on server');
});

await step('long press opens the move menu', async () => {
  const t = await touch(page);
  await t.longPress(row(page, 'Renew the museum card'));
  await page.waitForSelector('#menu:not([hidden])');
  await shot(page, 'phone-long-press-menu-light');
  if (OFF.has('laneSomeday')) {
    // Switched off (app.js OFF): an empty Someday is not offered. The task goes there from the hub's
    // side instead (as Tidy may put one there), and from then on Someday shows again.
    assert.equal(await page.locator('#menu button[data-move="someday"]').count(), 0);
    assert.ok(await page.isHidden('#switcher button[data-section="lanes"]'));
    await page.keyboard.press('Escape');
    const it = (await getList()).find((i) => i.text === 'Renew the museum card');
    await postOps([{ op: 'upsert', item: Object.assign({}, it, { section: 'someday', pos: Date.now(), updatedAt: Date.now() }) }]);
    await page.reload();
    await page.waitForSelector('#list .row:not(.skeleton)');
    assert.ok(await page.isVisible('#switcher button[data-section="lanes"]'));
  } else await page.click('#menu button[data-move="someday"]');
  await until(async () => !(await openTexts(page)).includes('Renew the museum card'), 3000, 'row to leave');
  await serverHas((i) => i.text === 'Renew the museum card' && i.section === 'someday', 'move on server');
});

await step('switcher shows Soon, Someday', async () => {
  await page.click('#switcher button[data-section="soon"]');
  assert.deepEqual(await openTexts(page), ['Pick up the parcel at the post office']);
  await page.click('#switcher button[data-section="lanes"]');
  assert.deepEqual(await openTexts(page), ['Renew the museum card']);
  await page.click('#switcher button[data-section="today"]');
});

await step('tap text opens edit sheet; edits autosave', async () => {
  await row(page, 'Send the invoice copy').locator('.text').click();
  await page.waitForSelector('#edit:not([hidden])');
  await page.fill('#editText', 'Send the invoice copy to the accountant and ask about the VAT return');
  await page.waitForTimeout(700);
  await shot(page, 'phone-edit-light');
  await page.click('#editClose');
  await page.waitForSelector('#edit', { state: 'hidden' });
  assert.ok((await openTexts(page)).includes('Send the invoice copy to the accountant and ask about the VAT return'));
  await serverHas((i) => i.text.includes('VAT return'), 'edit on server');
});

await step('edit sheet section control moves the task', async () => {
  await row(page, 'Buy coffee beans').locator('.text').click();
  await page.click('#chipRow [data-k="place"]'); // Edit in one line: the place chip opens its choices
  await page.click('#editSeg button[data-section="soon"]');
  await page.click('#editClose');
  await page.waitForSelector('#ret:not([hidden])'); await page.waitForTimeout(500); await page.click('#retSkip'); await page.waitForSelector('#ret', { state: 'hidden' }); // Soon asks for a day; closed, the task waits under Needs a date
  await page.waitForSelector('#edit', { state: 'hidden' });
  // The row collapses behind the sheet (--dur-move), which can end a frame after the sheet has left (--dur-exit).
  await until(async () => !(await openTexts(page)).includes('Buy coffee beans'), 1000, 'row to leave');
  await serverHas((i) => i.text === 'Buy coffee beans' && i.section === 'soon', 'section change on server');
});

await step('Escape in the capture sheet adds the typed task once', async () => {
  await page.click('#fab');
  await page.keyboard.type('Escape test task');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#capture', { state: 'hidden' });
  await page.waitForTimeout(300);
  assert.equal((await openTexts(page)).filter((t) => t === 'Escape test task').length, 1);
  await serverHas((i) => i.text === 'Escape test task', 'escape task on server');
  await page.waitForTimeout(300);
  assert.equal((await getList()).filter((i) => i.text === 'Escape test task').length, 1);
  await row(page, 'Escape test task').locator('.text').click();
  await page.keyboard.press('Escape'); // edit sheet closes once, no error
  await page.waitForSelector('#edit', { state: 'hidden' });
});

await step('a rejected op is dropped alone: no ghost row, banner shows, the rest syncs', async () => {
  // Plant a bad op (unknown section) next to a good one in the stored queue, as an old app version might.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('todo.v1.'));
    const st = JSON.parse(localStorage.getItem(key));
    const t = Date.now();
    st.queue.push({ op: 'upsert', item: { id: 'ghost0000000000a', text: 'Ghost task', section: 'later', done: false, doneAt: null, pos: t, updatedAt: t } });
    st.queue.push({ op: 'upsert', item: { id: 'good00000000000a', text: 'Good task next to a bad one', section: 'today', done: false, doneAt: null, pos: t, updatedAt: t } });
    localStorage.setItem(key, JSON.stringify(st));
  });
  await page.reload();
  await serverHas((i) => i.text === 'Good task next to a bad one', 'good op on server');
  await until(async () => page.locator('#banner').isVisible(), 5000, 'banner after rejection');
  const queued = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('todo.v1.')))).queue.length);
  assert.equal(queued, 0);
  assert.ok(!(await getList()).some((i) => i.id === 'ghost0000000000a'));
  assert.ok(!(await page.locator('#list').textContent()).includes('Ghost task'));
  await page.click('#retry');
  await until(async () => page.locator('#banner').isHidden(), 5000, 'banner to clear');
  // Tidy up so the later screenshots show only the design's test tasks.
  const extra = (await getList()).filter((i) => i.text === 'Good task next to a bad one' || i.text === 'Escape test task');
  await postOps(extra.map((i) => ({ op: 'delete', item: { id: i.id, updatedAt: Date.now() } })));
  await page.reload();
  await until(async () => !(await openTexts(page)).includes('Escape test task'), 5000, 'tidy up');
});

await step('two devices posting at the same moment both land (serialised writes)', async () => {
  const t = Date.now();
  const mk = (id, text) => ({ op: 'upsert', item: { id, text, section: 'someday', done: false, doneAt: null, pos: t, updatedAt: t } });
  const before = (await (await fetch(`${API}/api/todo/${CODE}`)).json()).rev;
  const posts = Array.from({ length: 12 }, (_, i) => postOps([mk('race' + String(i).padStart(8, '0'), 'Race ' + i)]));
  await Promise.all(posts);
  const d = await (await fetch(`${API}/api/todo/${CODE}`)).json();
  assert.equal(d.items.filter((i) => i.text.startsWith('Race ')).length, 12);
  assert.equal(d.rev, before + 12);
  await postOps(d.items.filter((i) => i.text.startsWith('Race ')).map((i) => ({ op: 'delete', item: { id: i.id, updatedAt: Date.now() } })));
});

await step('delete asks once, then removes (tombstone on server)', async () => {
  await page.click('#fab');
  await page.keyboard.type('Temporary task to delete');
  await page.keyboard.press('Enter');
  await page.click('#capture .scrim', { position: { x: 200, y: 100 } });
  await page.waitForSelector('#capture', { state: 'hidden' });
  await row(page, 'Temporary task to delete').locator('.text').click();
  await page.click('#editDelete');
  await page.waitForSelector('#confirm:not([hidden])');
  assert.equal(await page.textContent('#confirmText'), 'Delete this task? It will not go to Done.');
  await shot(page, 'phone-delete-confirm-light');
  await page.click('#confirmDelete');
  await until(async () => !(await openTexts(page)).includes('Temporary task to delete'), 3000, 'row gone');
  await page.waitForTimeout(1800);
  const exp = await (await fetch(`${API}/api/admin/todo/export`, { headers: { Authorization: 'Bearer ' + vars.ADMIN_TOKEN } })).json();
  assert.ok(!Object.values(exp.items).some((i) => i.text === 'Temporary task to delete'));
  assert.ok(Object.keys(exp.tombs).length >= 1);
});

await step('done history grouped by day, reopen with toast', async () => {
  const hist = [
    ['Water the plants', 0, 9, 10, 'today'], ['Pay the phone bill', 1, 12, 3, 'today'], ['Return the library books', 1, 18, 45, 'soon'],
    ['Clean the bike chain', 1, 8, 20, 'someday'], ['Book a haircut', 2, 17, 55, 'today'], ['Order new printer ink', 2, 11, 40, 'soon'],
    ['Back up the laptop', 2, 10, 2, 'today'], ['Fix the kitchen tap', 3, 16, 30, 'soon'], ['Call the dentist', 4, 9, 45, 'today'],
  ];
  await postOps(hist.map(([text, d, h, m, s]) => task(text, s, { done: true, doneAt: at(d, h, m), updatedAt: Date.now() - 5000 })));
  await openDone(page);
  await page.waitForSelector('body.view-done');
  await until(async () => (await page.locator('.drow').count()) >= 10, 12000, 'history rows after poll');
  const heads = await page.locator('.dhead').allTextContents();
  assert.equal(heads[0], 'Today');
  assert.equal(heads[1], 'Yesterday');
  assert.match(heads[2], /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2} (Jan|Feb|Mar|Apr|May|June|July|Aug|Sept|Oct|Nov|Dec)$/);
  const firstText = await page.locator('.drow .dtext').first().textContent();
  assert.equal(firstText, 'Reply to the landlord about the boiler'); // newest first
  assert.match(await page.locator('.drow .dtime').first().textContent(), /^\d\d:\d\d$/);
  await shot(page, 'phone-done-history-light');
  await page.locator('.drow', { hasText: 'Water the plants' }).click();
  await page.waitForSelector('#toast:not([hidden])');
  assert.equal(await page.textContent('#toastText'), 'Reopened in Today.');
  await shot(page, 'phone-reopen-toast-light');
  await page.click('#closeDone');
  assert.ok((await openTexts(page)).includes('Water the plants'));
  await serverHas((i) => i.text === 'Water the plants' && !i.done, 'reopen on server');
});

await step('offline: changes queue with the pill, then sync on reconnect', async () => {
  await ctx.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.click('#fab');
  await page.keyboard.type('Offline task one'); await page.keyboard.press('Enter');
  await page.keyboard.type('Offline task two'); await page.keyboard.press('Enter');
  await page.click('#capture .scrim', { position: { x: 200, y: 100 } });
  await page.waitForSelector('#capture', { state: 'hidden' });
  await row(page, 'Water the plants').locator('.circle').click();
  await page.waitForTimeout(1600);
  assert.equal(await page.textContent('#pill span'), 'Offline. 3 changes waiting');
  await page.evaluate(() => document.getElementById('toast').hidden = true);
  await shot(page, 'phone-offline-light');
  await page.reload().catch(() => {}); // no network: the page cannot reload, the queue must survive in storage anyway
  await ctx.setOffline(false);
  await page.goto(APP + '?c=' + CODE + Q);
  await serverHas((i) => i.text === 'Offline task two', 'offline task on server');
  await serverHas((i) => i.text === 'Water the plants' && i.done, 'offline done on server');
});

await step('sync pill: Syncing then Synced after coming back', async () => {
  await ctx.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.click('#fab');
  await page.keyboard.type('Task made on the train'); await page.keyboard.press('Enter');
  await page.click('#capture .scrim', { position: { x: 200, y: 100 } });
  await page.waitForTimeout(1500);
  await ctx.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await until(async () => (await page.textContent('#pill span')) === 'Synced', 5000, 'Synced pill');
  await until(async () => page.locator('#pill').isHidden(), 5000, 'pill to fade');
  await serverHas((i) => i.text === 'Task made on the train', 'train task on server');
});

await step('sync error banner with Retry', async () => {
  await page.route('**/api/todo/**', (r) => r.abort());
  await page.click('#switcher button[data-section="lanes"]');
  await row(page, 'Renew the museum card').locator('.circle').click();
  await page.waitForTimeout(400);
  await page.evaluate(() => document.getElementById('toast').hidden = true);
  await until(async () => page.locator('#banner').isVisible(), 6000, 'banner');
  assert.equal((await page.textContent('#banner span')).trim(), 'Could not sync. Your changes are saved on this device.');
  await shot(page, 'phone-sync-error-empty-light');
  await page.unroute('**/api/todo/**');
  await page.click('#retry');
  await until(async () => page.locator('#banner').isHidden(), 5000, 'banner to go');
  await serverHas((i) => i.text === 'Renew the museum card' && i.done, 'retried op on server');
  assert.equal((await page.textContent('#empty p')).trim(), 'Nothing for someday.');
});

await step('two devices editing different tasks both keep their change', async () => {
  const other = await (await phone('light')).newPage();
  await other.goto(APP + '?c=' + CODE + Q);
  await other.waitForSelector('#list .row');
  await row(other, 'Book the bike in for a service').locator('.text').click();
  await other.fill('#editText', 'Book the bike in for a service on Friday');
  await other.click('#editClose');
  await page.click('#switcher button[data-section="today"]');
  await row(page, 'Offline task one').locator('.circle').click();
  await serverHas((i) => i.text === 'Book the bike in for a service on Friday', 'device B edit');
  await serverHas((i) => i.text === 'Offline task one' && i.done, 'device A done');
  await until(async () => (await openTexts(page)).includes('Book the bike in for a service on Friday'), 15000, 'poll to bring B edit to A');
  await other.context().close();
});

await ctx.close();

/* ================= Phone, dark ================= */
{
  // A clean Today for the dark screenshots.
  const dctx = await phone('dark');
  const p = await dctx.newPage();
  await step('dark: Today, Done history, empty section', async () => {
    await p.goto(APP + '?c=' + CODE + Q);
    await p.waitForSelector('#list .row:not(.skeleton)');
    await p.waitForTimeout(500);
    await shot(p, 'phone-today-dark');
    await p.click('#fab');
    await p.keyboard.type('Call the bike shop about the brakes');
    await shot(p, 'phone-capture-dark');
    await p.keyboard.press('Escape');
    await p.waitForTimeout(300);
    await openDone(p);
    await p.waitForSelector('.drow');
    await shot(p, 'phone-done-history-dark');
    await p.click('#closeDone');
    if (OFF.has('laneSomeday')) {
      // Switched off (app.js OFF): Someday is empty now, so it is not a tab. Lanes shows its empty state instead.
      assert.ok(await p.isHidden('#switcher button[data-section="lanes"]'));
      await p.click('#switcher button[data-section="lanes"]');
      await shot(p, 'phone-empty-lanes-dark');
    } else {
      await p.click('#switcher button[data-section="lanes"]');
      await shot(p, 'phone-empty-someday-dark');
    }
  });
  await dctx.close();
}

/* ================= Desktop ================= */
for (const scheme of ['light', 'dark']) {
  const dctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: scheme });
  const p = await dctx.newPage();
  p.on('pageerror', (e) => results.push(['FAIL', 'page error desktop', e.message]));
  await step(`desktop ${scheme}: sidebar, keyboard, inline add`, async () => {
    await p.goto(APP + '?c=' + CODE + Q);
    await p.waitForSelector('#list .row:not(.skeleton)');
    assert.ok(await p.isVisible('.sidebar'));
    assert.ok(await p.isHidden('#fab'));
    if (scheme === 'light') {
      await p.keyboard.press('n');
      assert.ok(await p.isVisible('#inlineAdd'));
      await p.keyboard.type('Plan the weekend ride');
      await p.keyboard.press('Enter');
      assert.equal((await openTexts(p))[0], 'Plan the weekend ride');
      await p.keyboard.press('Escape');
      await p.keyboard.press('2');
      assert.equal(await p.textContent('#title'), 'Soon');
      await p.keyboard.press('1');
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('ArrowDown');
      const focused = await p.evaluate(() => document.activeElement.querySelector('.text').textContent);
      await p.keyboard.press(' ');
      await until(async () => !(await openTexts(p)).includes(focused), 3000, 'space to mark done');
      await p.waitForTimeout(4200); // let the toast go
      await p.keyboard.press('ArrowDown');
      await p.keyboard.press('Enter');
      assert.ok(await p.isVisible('#edit'));
      await shot(p, 'desktop-edit-light');
      await p.keyboard.press('Escape');
      await p.keyboard.press('n');
      await p.keyboard.type('New task being typed');
    }
    await p.locator('#list .row').nth(1).hover();
    await p.waitForTimeout(200);
    await shot(p, `desktop-today-${scheme}`);
    if (scheme === 'light') {
      await p.click('.nav-done');
      await p.waitForSelector('.drow');
      await shot(p, 'desktop-done-history-light');
    }
  });
  await dctx.close();
}

/* ================= Service worker: opens with no signal ================= */
if (ENGINE === 'webkit') {
  await step('service worker takes control and caches the shell', async () => {
    const sctx = await phone('light');
    const p = await sctx.newPage();
    await p.goto(APP + '?sw=1&c=' + CODE + Q);
    await p.waitForSelector('#list .row:not(.skeleton)');
    await p.evaluate(() => navigator.serviceWorker.ready);
    await p.reload();
    await until(() => p.evaluate(() => !!navigator.serviceWorker.controller), 5000, 'controller');
    const cached = await p.evaluate(async () => Promise.all(['./app.js', './app.css', './index.html?todo-dev'].map(async (f) => !!(await caches.match(f)))));
    assert.deepEqual(cached, [true, true, true]);
    await sctx.close();
  });
  skip('app opens offline with the local list', 'Playwright WebKit on Windows fails every navigation while the context is offline, even one the service worker controls ("WebKit encountered an internal error")');
} else await step('service worker caches the shell; app opens offline with the local list', async () => {
  const sctx = await phone('light');
  const p = await sctx.newPage();
  await p.goto(APP + '?sw=1&c=' + CODE + Q);
  await p.waitForSelector('#list .row:not(.skeleton)');
  await p.evaluate(() => navigator.serviceWorker.ready);
  await p.reload();
  await until(() => p.evaluate(() => !!navigator.serviceWorker.controller), 5000, 'controller');
  await sctx.setOffline(true);
  await p.reload();
  await p.waitForSelector('#list .row:not(.skeleton)');
  assert.ok((await openTexts(p)).length > 0);
  assert.equal(await p.textContent('#pill span'), 'Offline');
  await sctx.close();
});

/* ================= Odysseus read route ================= */
await step('read route: 401 without token, open tasks only with token', async () => {
  assert.equal((await fetch(`${API}/api/todo/open`)).status, 401);
  assert.equal((await fetch(`${API}/api/todo/open`, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  const r = await fetch(`${API}/api/todo/open`, { headers: { Authorization: 'Bearer ' + vars.TODO_READ_TOKEN } });
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.ok(d.items.length > 0);
  for (const i of d.items) assert.deepEqual(Object.keys(i).sort(), ['section', 'text']);
  const done = (await getList()).filter((i) => i.done).map((i) => i.text);
  assert.ok(!d.items.some((i) => done.includes(i.text)));
});

await browser.close();
const fails = results.filter((r) => r[0] === 'FAIL');
const skips = results.filter((r) => r[0] === 'skip');
console.log(`\n${ENGINE}: ${results.length - fails.length - skips.length} passed, ${fails.length} failed, ${skips.length} skipped`);
for (const k of skips) console.log('  skip', k[1], ':', k[2]);
for (const f of fails) console.log(' ', f[1], ':', f[2]);
process.exit(fails.length ? 1 : 0);
