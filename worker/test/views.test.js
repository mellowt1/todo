// Views: cleaning a batch, the caps, the route (both codes, a text/plain beacon), usage and the digest
// part. No network; D1 is node:sqlite running every migration. Every name here is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/worker.js';
import { cleanViews, usage, MAX_VIEWS, MAX_N } from '../src/views.js';
import { buildDigest, usageTop, USAGE_TOP } from '../src/digest.js';

const CODE = 'abcdefgh12345678';
const KCODE = 'kitchen123456789';
const NOON = Date.parse('2026-12-07T11:00:00Z'); // Monday, 12:00 in The Hague
const DIR = new URL('../migrations/', import.meta.url);

function memD1() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, DIR), 'utf8'));
  return {
    db,
    prepare(sql) {
      const st = db.prepare(sql);
      let args = [];
      const o = {
        bind(...a) { args = a; return o; },
        async run() { const r = st.run(...args); return { meta: { changes: Number(r.changes) } }; },
        async all() { return { results: st.all(...args) }; },
        async first() { return st.get(...args) ?? null; },
      };
      return o;
    },
  };
}
function memKV() {
  const m = new Map();
  return {
    async get(k, type) { const v = m.get(k); return v === undefined ? null : type === 'json' ? JSON.parse(v) : v; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })) }; },
  };
}
const env = () => ({ HUB_DB: memD1(), HUB_KV: memKV(), TODO_CODE: CODE, KITCHEN_CODE: KCODE });
const rows = (e) => e.HUB_DB.db.prepare('SELECT day, app, view, who, n FROM views ORDER BY day, app, view, who').all().map((r) => ({ ...r }));

async function at(ms, fn) {
  const real = Date.now;
  Date.now = () => ms;
  try { return await fn(); } finally { Date.now = real; }
}
// A beacon: POST with a text/plain body, as navigator.sendBeacon sends it.
const beacon = (e, code, body, ms = NOON) => at(ms, async () => {
  const r = await worker.fetch(new Request('https://hub.example/api/views/' + code, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: typeof body === 'string' ? body : JSON.stringify(body) }), e, {});
  return { status: r.status, body: await r.json() };
});
const get = (e, code, q = '', ms = NOON) => at(ms, async () => {
  const r = await worker.fetch(new Request('https://hub.example/api/views/' + code + q), e, {});
  return { status: r.status, body: await r.json() };
});

test('cleanViews keeps good names and counts, drops the rest', () => {
  const c = cleanViews({ app: 'todo', days: { '2026-12-07': { open: 3, 'sheet:edit': 2, 'Bad Name': 1, zero: 0, huge: 1e9 } } }, '2026-12-07');
  assert.equal(c.app, 'todo');
  assert.equal(c.who, '');
  assert.deepEqual(c.rows, [['2026-12-07', 'open', 3], ['2026-12-07', 'sheet:edit', 2], ['2026-12-07', 'huge', MAX_N]]);
  assert.equal(c.dropped, 2);
});

test('cleanViews: unknown app, bad who and missing days are errors', () => {
  assert.ok(cleanViews({ app: 'nope', days: {} }, '2026-12-07').error);
  assert.ok(cleanViews({ app: 'todo', who: 'Paul Ortiz', days: {} }, '2026-12-07').error);
  assert.ok(cleanViews({ app: 'todo' }, '2026-12-07').error);
  assert.ok(cleanViews(null, '2026-12-07').error);
});

test('cleanViews: days more than 8 back or more than 1 ahead are dropped', () => {
  const c = cleanViews({ app: 'lift', days: { '2026-11-28': { open: 1 }, '2026-11-29': { open: 1 }, '2026-12-08': { open: 1 }, '2026-12-09': { open: 1 }, 'x': { open: 1 } } }, '2026-12-07');
  assert.deepEqual(c.rows.map((r) => r[0]), ['2026-11-29', '2026-12-08']);
  assert.equal(c.dropped, 3);
});

test('a beacon is stored, and a second one adds to the same rows', async () => {
  const e = env();
  const a = await beacon(e, CODE, { app: 'morning', days: { '2026-12-07': { open: 2, 'panel:read': 1 } } });
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, { ok: true, stored: 2, dropped: 0 });
  await beacon(e, CODE, { app: 'morning', days: { '2026-12-07': { open: 1 }, '2026-12-06': { week: 1 } } });
  assert.deepEqual(rows(e), [
    { day: '2026-12-06', app: 'morning', view: 'week', who: '', n: 1 },
    { day: '2026-12-07', app: 'morning', view: 'open', who: '', n: 3 },
    { day: '2026-12-07', app: 'morning', view: 'panel:read', who: '', n: 1 },
  ]);
});

test('at most MAX_VIEWS different names a day per app and person; a known name still counts', async () => {
  const e = env();
  const many = Object.fromEntries(Array.from({ length: MAX_VIEWS }, (_, i) => ['v' + i, 1]));
  assert.equal((await beacon(e, CODE, { app: 'todo', days: { '2026-12-07': many } })).body.stored, MAX_VIEWS);
  const r = await beacon(e, CODE, { app: 'todo', days: { '2026-12-07': { v0: 4, fresh: 1 } } });
  assert.deepEqual(r.body, { ok: true, stored: 1, dropped: 1 });
  assert.equal(rows(e).find((x) => x.view === 'v0').n, 5);
  assert.equal(rows(e).some((x) => x.view === 'fresh'), false);
  // Another day, or another app, has its own room.
  assert.equal((await beacon(e, CODE, { app: 'lift', days: { '2026-12-07': { fresh: 1 } } })).body.stored, 1);
});

test('a row never counts past MAX_N', async () => {
  const e = env();
  await beacon(e, CODE, { app: 'door', days: { '2026-12-07': { open: MAX_N - 1 } } });
  await beacon(e, CODE, { app: 'door', days: { '2026-12-07': { open: 50 } } });
  assert.equal(rows(e)[0].n, MAX_N);
});

test("Kitchen's code sends for kitchen only, with who; the to-do code for any app", async () => {
  const e = env();
  assert.equal((await beacon(e, KCODE, { app: 'kitchen', who: 'olivia', days: { '2026-12-07': { week: 1 } } })).status, 200);
  assert.equal((await beacon(e, KCODE, { app: 'todo', days: { '2026-12-07': { open: 1 } } })).status, 404);
  assert.equal((await beacon(e, CODE, { app: 'kitchen', who: 'paul', days: { '2026-12-07': { week: 1 } } })).status, 200);
  assert.deepEqual(rows(e).map((r) => r.who), ['olivia', 'paul']);
});

test('unknown codes, bad JSON and big bodies are refused and store nothing', async () => {
  const e = env();
  assert.equal((await beacon(e, 'zzzzzzzzzzzzzzzz', { app: 'todo', days: { '2026-12-07': { open: 1 } } })).status, 404);
  assert.equal((await beacon(e, 'short', { app: 'todo', days: {} })).status, 404);
  assert.equal((await beacon(e, CODE, '{not json')).status, 400);
  assert.equal((await beacon(e, CODE, JSON.stringify({ app: 'todo', days: {}, pad: 'x'.repeat(17000) }))).status, 413);
  assert.equal(rows(e).length, 0);
});

test('GET answers usage per app, most used first; Kitchen\'s code cannot read', async () => {
  const e = env();
  await beacon(e, CODE, { app: 'todo', days: { '2026-12-06': { open: 2, today: 5 }, '2026-12-07': { open: 1, 'sheet:edit': 3 } } });
  await beacon(e, CODE, { app: 'lift', days: { '2026-11-20': { open: 9 } } });
  const r = await get(e, CODE, '?days=7');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { days: 7, apps: { todo: { days: 2, total: 11, views: [['today', 5], ['open', 3], ['sheet:edit', 3]] } } });
  assert.equal((await get(e, KCODE)).status, 404);
});

test('usage() and usageTop() are pure', () => {
  const u = usage([{ app: 'feeling', day: '2026-12-01', view: 'open', n: 2 }, { app: 'feeling', day: '2026-12-02', view: 'open', n: 1 }], 7);
  assert.deepEqual(u, { days: 7, apps: { feeling: { days: 2, total: 3, views: [['open', 3]] } } });
  const big = usage(Array.from({ length: USAGE_TOP + 5 }, (_, i) => ({ app: 'todo', day: '2026-12-07', view: 'v' + i, n: 1 })), 7);
  assert.equal(usageTop(big).apps.todo.views.length, USAGE_TOP);
  assert.equal(usageTop(big).apps.todo.total, USAGE_TOP + 5);
});

test('the digest carries the week of usage', async () => {
  const e = env();
  await beacon(e, CODE, { app: 'morning', days: { '2026-12-07': { open: 4 } } });
  const d = await buildDigest(e, NOON);
  assert.deepEqual(d.usage, { days: 7, apps: { morning: { days: 1, total: 4, views: [['open', 4]] } } });
});
