// Lift: the summary is cleaned, gym days pay Strength once (shared with the gym button), the
// feed hears only about recent workouts and only once, Morning's block, the route and the backup.
// No network. Every routine name and number is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { cleanSummary, strengthRows, feedLine, handleLift, handleLiftDay, liftForDay, liftForMorning, planDay } from '../src/lift.js';
import { readBoard, logGym } from '../src/hiscores.js';

const CODE = 'abcdefgh23456789';
const SUN = Date.parse('2026-10-18T10:00:00Z'); // Sunday 12:00 in Amsterdam
const H = 3600e3, DAY = 24 * H;
const DIR = new URL('../migrations/', import.meta.url);
const MIGRATIONS = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, DIR), 'utf8'));

function memD1() {
  const db = new DatabaseSync(':memory:');
  for (const m of MIGRATIONS) db.exec(m);
  const prepare = (sql) => {
    const st = db.prepare(sql);
    let args = [];
    const o = {
      bind(...a) { args = a; return o; },
      async run() { const r = st.run(...args); return { meta: { changes: Number(r.changes) } }; },
      async all() { return { results: st.all(...args) }; },
      async first() { return st.get(...args) ?? null; },
    };
    return o;
  };
  return { db, prepare, async batch(list) { const out = []; for (const s of list) out.push(await s.run()); return out; } };
}
const memKV = () => {
  const m = new Map();
  return {
    m,
    async get(k, t) { const v = m.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }; },
  };
};
const json = (data, request, status = 200) => Response.json(data, { status });
const env = () => ({ TODO_CODE: CODE, HUB_KV: memKV(), HUB_DB: memD1() });

const w = (id, name, start, mins = 60, volume = 9000, prs = 0) => ({ id, name, start, end: start + mins * 60e3, volume, sets: 18, prs });
const summary = (workouts) => ({
  next: { name: 'Back', items: [{ name: 'Lat Pulldown (Cable)', sets: 4, range: '8–10', kg: 40, up: false }, { name: 'Dumbbell Row', sets: 3, range: '15–20', kg: 34, up: true }] },
  nextDay: '2026-10-18',
  rotation: ['Back', 'Chest', 'Shoulders'],
  days: [true, false, true, false, false, false, true],
  workouts,
});
const call = (e, path, method = 'GET', body) => handleLift(new Request('https://x/api/lift/' + path, { method, body: body && JSON.stringify(body) }), e, path.split('/'), json, SUN);

test('summary is cleaned to known shapes', () => {
  const s = cleanSummary({ next: { name: ' Back ', items: [{ name: 'Row', sets: 3.4, kg: 'heavy', up: 1 }, { name: '' }] }, nextDay: 'soon', days: [1, 0], workouts: [{ id: 'a', start: 'x' }, w('b', 'Chest', SUN - DAY)] });
  assert.deepEqual(s.next, { name: 'Back', items: [{ name: 'Row', sets: 3, range: '', kg: null, up: true }] });
  assert.equal(s.nextDay, null);
  assert.deepEqual(s.days, [true, false, false, false, false, false, false]);
  assert.deepEqual(s.workouts.map((x) => x.id), ['b'], 'a workout without a real start is dropped');
  assert.equal(cleanSummary(null).error, 'summary required');
});

test('one Strength row per gym day, in Amsterdam time', () => {
  const late = Date.parse('2026-10-17T22:30:00Z'); // Sunday 00:30 in Amsterdam
  const rows = strengthRows([w('a', 'Back', late), w('b', 'Back again', late + H), w('c', 'Chest', late - DAY)]);
  assert.deepEqual(rows.map((r) => r.id), ['st:2026-10-18', 'st:2026-10-17']);
  assert.equal(rows[0].what, 'Gym: Back');
  assert.equal(feedLine(w('x', 'Back', SUN, 60, 9840, 2)), 'Back done · 9,840 kg · 2 PRs');
  assert.equal(feedLine(w('x', 'Back', SUN, 60, 0, 1)), 'Back done · 1 PR');
});

test('POST pays Strength once a day, shared with the gym button', async () => {
  const e = env();
  await logGym(e, SUN - 2 * H); // the Shortcut already logged today
  const list = [w('t', 'Back', SUN - 2 * H), w('y', 'Shoulders', SUN - DAY), w('o', 'Chest', SUN - 30 * DAY)];
  const first = await (await call(e, CODE, 'POST', { summary: summary(list), backup: { app: 'lift', workouts: [] } })).json();
  assert.equal(first.ok, true);
  assert.equal(first.xp, 2, 'yesterday and a month ago pay; today was paid by the button');
  const again = await (await call(e, CODE, 'POST', { summary: summary(list) })).json();
  assert.equal(again.xp, 0);
  const b = await readBoard(e, SUN);
  assert.equal(b.skills.find((x) => x.id === 'strength').xp, 3000);
});

test('the feed hears about recent workouts once, never about old history', async () => {
  const e = env();
  const list = [w('t', 'Back', SUN - 2 * H, 60, 9840, 2), w('o', 'Chest', SUN - 10 * DAY)];
  assert.equal((await (await call(e, CODE, 'POST', { summary: summary(list) })).json()).feed, 1);
  assert.equal((await (await call(e, CODE, 'POST', { summary: summary(list) })).json()).feed, 0);
  const lines = [...e.HUB_KV.m.entries()].filter(([k]) => k.startsWith('event:')).map(([, v]) => JSON.parse(v));
  assert.deepEqual(lines.map((l) => [l.source, l.kind, l.text]), [['lift', 'workout', 'Back done · 9,840 kg · 2 PRs']]);
});

test('Morning: next routine, today, the week and the last workout', async () => {
  const e = env();
  assert.equal(await liftForMorning(e, SUN), null, 'nothing until Lift has sent once');
  const sat = Date.parse('2026-10-17T17:12:00Z');
  await call(e, CODE, 'POST', { summary: summary([w('s', 'Shoulders', sat, 76, 8200, 1), w('m', 'Chest', Date.parse('2026-10-12T17:00:00Z')), w('old', 'Back', Date.parse('2026-10-08T17:00:00Z'))]) });
  const m = await liftForMorning(e, SUN);
  assert.equal(m.next.name, 'Back');
  assert.equal(m.today, true, 'Sunday is the next gym day and nothing is logged yet');
  assert.deepEqual(m.week, { done: 2, planned: 3 });
  assert.deepEqual(m.last, { name: 'Shoulders', date: '2026-10-17', minutes: 76, volume: 8200, prs: 1 });
  assert.equal(m.doneToday, null);
});

test('planned day: the phone holds until the day passes, then the next ticked weekday', () => {
  const s = { nextDay: '2026-10-18', days: [true, false, true, false, false, false, true], workouts: [] };
  assert.equal(planDay(s, SUN), '2026-10-18');
  const tue = Date.parse('2026-10-20T08:00:00Z');
  assert.equal(planDay(s, tue), '2026-10-21', 'Sunday passed without the phone: Wednesday');
  const wedEve = Date.parse('2026-10-21T19:00:00Z');
  assert.equal(planDay({ ...s, workouts: [w('w', 'Chest', wedEve - H)] }, wedEve), '2026-10-25', 'trained today: next Sunday');
  assert.equal(planDay({ ...s, days: [false, false, false, false, false, false, false] }, tue), null);
});

test('Day reads the plan and two weeks of workouts with its own secret', async () => {
  const e = { ...env(), HUB_SECRET_DAY: 'day-secret' };
  await call(e, CODE, 'POST', { summary: summary([w('t', 'Shoulders', SUN - DAY, 76), w('o', 'Chest', SUN - 20 * DAY)]) });
  const ask = (auth) => handleLiftDay(new Request('https://x/api/hub/lift/day', { headers: auth ? { Authorization: 'Bearer ' + auth } : {} }), e, json, SUN);
  assert.equal((await ask('wrong')).status, 401);
  assert.equal((await ask()).status, 401);
  const got = await (await ask('day-secret')).json();
  assert.deepEqual(got.plan, { name: 'Back', date: '2026-10-18' });
  assert.deepEqual(got.workouts, [{ id: 't', name: 'Shoulders', start: new Date(SUN - DAY).toISOString(), end: new Date(SUN - DAY + 76 * 60e3).toISOString() }]);
  assert.deepEqual(await liftForDay(env(), SUN), { plan: null, workouts: [] });
});

test('route: code, methods, backup', async () => {
  const e = env();
  assert.equal((await call(e, 'wrongcode1234567')).status, 404);
  assert.equal((await call(e, 'short')).status, 400);
  assert.equal((await call(e, CODE + '/backup')).status, 404, 'no backup yet');
  assert.equal((await call(e, CODE, 'POST', { nope: 1 })).status, 400);
  assert.equal((await call(e, CODE, 'PUT')).status, 405);
  await call(e, CODE, 'POST', { summary: summary([]), backup: { app: 'lift', workouts: [{ id: 'z' }] } });
  const got = await (await call(e, CODE)).json();
  assert.equal(got.summary.next.name, 'Back');
  assert.ok(got.backupSize > 0);
  const back = await (await call(e, CODE + '/backup')).json();
  assert.deepEqual(back.data, { app: 'lift', workouts: [{ id: 'z' }] });
});

// The backup guard (2026-11-25): an empty phone must not overwrite the real backup.
const post = (e, body, query = '') => handleLift(new Request('https://x/api/lift/' + CODE + query, { method: 'POST', body: JSON.stringify(body) }), e, [CODE], json, SUN);
const bk = (n, tag = 'x') => ({ app: 'lift', workouts: Array.from({ length: n }, (_, i) => ({ id: tag + i })) });
const slot = (e, k) => { const v = e.HUB_KV.m.get(k); return v === undefined ? null : JSON.parse(v).data; };

test('backup guard: fewer workouts than the stored backup is refused with 409, the backup untouched', async () => {
  const e = env();
  assert.equal((await post(e, { summary: summary([]), backup: bk(3) })).status, 200);
  const before = e.HUB_KV.m.get('lift:backup');
  for (const small of [bk(2), bk(0), { app: 'lift' }, { app: 'lift', workouts: 'none' }]) {
    const r = await post(e, { summary: summary([]), backup: small });
    assert.equal(r.status, 409);
    assert.deepEqual(await r.json(), { error: 'smaller_backup', stored: 3, sent: Array.isArray(small.workouts) ? small.workouts.length : 0 });
  }
  assert.equal(e.HUB_KV.m.get('lift:backup'), before, 'the real backup is still there, byte for byte');
  assert.equal(e.HUB_KV.m.has('lift:backup:prev'), false, 'nothing was replaced, so nothing moved to prev');
  assert.deepEqual((await (await call(e, CODE + '/backup')).json()).data, bk(3));
});

test('backup guard: equal or larger backups go through as before, the one before kept in :prev', async () => {
  const e = env();
  const first = await post(e, { summary: summary([]), backup: bk(2, 'a') });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).ok, true);
  assert.equal(e.HUB_KV.m.has('lift:backup:prev'), false, 'the first backup replaces nothing');
  assert.equal((await post(e, { summary: summary([]), backup: bk(2, 'b') })).status, 200, 'equal');
  assert.deepEqual(slot(e, 'lift:backup'), bk(2, 'b'));
  assert.deepEqual(slot(e, 'lift:backup:prev'), bk(2, 'a'));
  assert.equal((await post(e, { summary: summary([]), backup: bk(5, 'c') })).status, 200, 'larger');
  assert.deepEqual(slot(e, 'lift:backup'), bk(5, 'c'));
  assert.deepEqual(slot(e, 'lift:backup:prev'), bk(2, 'b'));
  // A post with no backup at all (a plain summary) changes neither slot.
  assert.equal((await post(e, { summary: summary([]) })).status, 200);
  assert.deepEqual(slot(e, 'lift:backup'), bk(5, 'c'));
  assert.deepEqual(slot(e, 'lift:backup:prev'), bk(2, 'b'));
});

test('backup guard: force replaces a larger backup, and the larger one is kept in :prev', async () => {
  const e = env();
  await post(e, { summary: summary([]), backup: bk(4, 'real') });
  assert.equal((await post(e, { summary: summary([]), backup: bk(1, 'new') }, '?force=0')).status, 409);
  const r = await post(e, { summary: summary([]), backup: bk(1, 'new') }, '?force=1');
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
  assert.deepEqual(slot(e, 'lift:backup'), bk(1, 'new'));
  assert.deepEqual(slot(e, 'lift:backup:prev'), bk(4, 'real'), 'the real one can still be had back');
  // force: true in the body works the same.
  await post(e, { summary: summary([]), backup: bk(6, 'big') });
  assert.equal((await post(e, { summary: summary([]), backup: bk(0), force: true })).status, 200);
  assert.deepEqual(slot(e, 'lift:backup:prev'), bk(6, 'big'));
});

test('backup guard: a refused backup still saves the summary, pays Strength and writes no expiry', async () => {
  const e = env();
  const puts = [];
  const put = e.HUB_KV.put;
  e.HUB_KV.put = async (k, v, opts) => { puts.push([k, opts]); return put(k, v); };
  await post(e, { summary: summary([]), backup: bk(3) });
  const r = await post(e, { summary: summary([w('y', 'Shoulders', SUN - DAY)]), backup: bk(0) });
  assert.equal(r.status, 409);
  assert.deepEqual((await (await call(e, CODE)).json()).summary.workouts.map((x) => x.id), ['y']);
  assert.equal((await readBoard(e, SUN)).skills.find((x) => x.id === 'strength').xp, 1000);
  await post(e, { summary: summary([]), backup: bk(3, 'z') });
  assert.deepEqual(puts.filter(([k]) => k.startsWith('lift:backup')), [['lift:backup', undefined], ['lift:backup:prev', undefined], ['lift:backup', undefined]], 'same rule as the main slot: no expiry');
  // An unreadable stored backup counts as empty and is replaced (and kept in :prev as it was).
  e.HUB_KV.m.set('lift:backup', 'not json');
  assert.equal((await post(e, { summary: summary([]), backup: bk(1) })).status, 200);
  assert.equal(e.HUB_KV.m.get('lift:backup:prev'), 'not json');
});

test('changes: Claude Desktop puts them in, the phone takes them and answers once', async () => {
  const e = env();
  await call(e, CODE, 'POST', { summary: summary([w('a', 'Back', SUN - DAY)]) });
  const add = { op: 'add', routine: 'r1', item: { exId: 'face-pull', sets: 3, lo: 12, hi: 15, junk: 1 }, after: 'db:Pullups' };
  const made = { op: 'new', routine: 'r9', name: 'Legs', items: [{ exId: 'c-x', sets: 3, target: '40 s' }], make: [{ id: 'c-x', name: 'Wall Sit', muscle: 'Quads', equip: 'Bodyweight', kind: 't' }] };
  const put = await (await call(e, CODE + '/changes', 'POST', { changes: [add, made] })).json();
  assert.equal(put.ids.length, 2);
  let got = await (await call(e, CODE + '/changes')).json();
  assert.deepEqual(got.waiting.map((c) => [c.id, c.op]), [[put.ids[0], 'add'], [put.ids[1], 'new']], 'oldest first');
  assert.deepEqual(got.waiting[0].item, { exId: 'face-pull', sets: 3, lo: 12, hi: 15 });
  assert.equal(got.latest, SUN - DAY);
  const say = (state, note) => call(e, CODE + '/changes', 'POST', { answers: [{ id: put.ids[0], state, note }] });
  await say('done');
  await say('failed', 'too late');
  got = await (await call(e, CODE + '/changes')).json();
  assert.deepEqual([got.waiting.length, got.recent[0].state], [1, 'done'], 'the first answer stands');
  await say('undone');
  got = await (await call(e, CODE + '/changes')).json();
  assert.equal(got.recent[0].state, 'undone');
});

test('changes: only known shapes, only with the code', async () => {
  const e = env();
  const bad = [
    { op: 'wipe', routine: 'r1' }, { op: 'add', routine: 'r1' }, { op: 'add', routine: 'r1', item: { exId: 'x', sets: 99 } },
    { op: 'add', routine: 'r1', item: { exId: 'x', sets: 3, lo: 12, hi: 8 } }, { op: 'add', routine: 'r1', item: { exId: '<b>', sets: 3 } },
    { op: 'edit', routine: 'r1', exId: 'x' }, { op: 'new', routine: 'r1', name: 'Legs', items: [] },
    { op: 'add', routine: 'r1', item: { exId: 'x', sets: 3 }, make: [{ id: 'bench-bb', name: 'Mine', muscle: 'Chest', equip: 'Barbell', kind: 'wr' }] },
  ];
  for (const c of bad) assert.equal((await call(e, CODE + '/changes', 'POST', { changes: [c] })).status, 400, JSON.stringify(c));
  assert.equal((await call(e, CODE + '/changes', 'POST', { changes: Array(21).fill({ op: 'remove', routine: 'r1', exId: 'x' }) })).status, 400);
  assert.equal((await call(e, 'zzzzzzzz23456789/changes')).status, 404);
  assert.deepEqual((await (await call(e, CODE + '/changes')).json()).waiting, []);
});
