// The per field merge (2026-11-25): a change made offline survives a hub job that rewrote the
// task in between, and never beats a genuinely newer change to the same field.
// No network; the list is the real Durable Object code in memory. Every name is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { dueCron } from '../src/due.js';
import { cleanOp, applyOps, emptyDoc } from '../src/todo.js';
import { memNamespace } from './mem.js';

const CODE = 'abcdefgh23456789';
const BASE = 'https://paul-hub.example.workers.dev';
const H = 3600e3;
const M = 60e3;
const NOW = Date.now();
const T0 = NOW - 72 * H; // the task as every device last saw it
const T1 = NOW - 2 * H; // the phone, offline
const T2 = NOW - 1 * H; // the hub job, or the desktop
const memKV = () => {
  const m = new Map();
  return { m, async get(k, type) { const v = m.get(k); return v === undefined ? null : type === 'json' ? JSON.parse(v) : v; }, async put(k, v) { m.set(k, v); } };
};
const makeEnv = () => ({ TODO_LIST: memNamespace(), TODO_CODE: CODE, HUB_KV: memKV() });
const post = async (env, ops) => {
  const r = await worker.fetch(new Request(`${BASE}/api/todo/${CODE}/ops`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://mellowt1.github.io' }, body: JSON.stringify({ ops }) }), env);
  assert.equal(r.status, 200);
  return r.json();
};
const byId = (d, id) => d.items.find((i) => i.id === id);
const ID = 'lamp00000001';
const task = (over = {}) => ({ id: ID, text: 'Return the lamp · 2026-01-05', section: 'soon', done: false, doneAt: null, updatedAt: T0, pos: T0, ...over });
// What the app sends: the whole task as it stands on the device, and `ch`, the fields Paul
// changed with the time of each change.
const edit = (base, change, at) => ({ op: 'upsert', item: { ...base, ...change, updatedAt: at }, ch: Object.fromEntries(Object.keys(change).filter((k) => k !== 'doneAt').map((k) => [k, at])) });
// A hub job as the hub writes them: the whole stored task with one thing changed and a fresh time.
const list = (env) => env.TODO_LIST.get('todo:' + CODE);
const stored = async (env) => (await list(env).fetch('https://list/export')).json();
async function hub(env, change, at) {
  const it = (await stored(env)).items[ID];
  const op = cleanOp({ op: 'upsert', item: { ...it, ...change, updatedAt: Math.max(at, it.updatedAt + 1) } }, at);
  await list(env).fetch('https://list/apply', { method: 'POST', body: JSON.stringify({ ops: [op] }) });
}
const start = async (over) => { const env = makeEnv(); await post(env, [{ op: 'upsert', item: task(over) }]); return env; };

test('a tick made offline survives the hub moving the task into Today in between', async () => {
  const env = await start();
  // T1: Paul ticks it on the phone with no signal. T2: its date has come, the hub moves it.
  assert.deepEqual(await dueCron(env, T2), { moved: 1 });
  // T3: the phone is back and sends the tick it made at T1.
  const d = await post(env, [edit(task(), { done: true, doneAt: T1 }, T1)]);
  const it = byId(d, ID);
  assert.equal(it.done, true, 'the tick is kept');
  assert.equal(it.doneAt, T1);
  assert.equal(it.section, 'today', 'and so is the move the hub made');
  assert.equal(d.lost, undefined, 'nothing was lost, so nothing is reported');
});

test('an untick made offline survives a hub rewrite', async () => {
  const env = await start({ done: true, doneAt: T0 });
  await hub(env, { cal: '2026-01-05' }, T2); // Day says it has it on the calendar
  const d = await post(env, [edit(task({ done: true, doneAt: T0 }), { done: false, doneAt: null }, T1)]);
  assert.equal(byId(d, ID).done, false);
  assert.equal(byId(d, ID).doneAt, null);
  assert.equal(byId(d, ID).cal, '2026-01-05', 'the field the hub set stays');
  assert.equal(d.lost, undefined);
});

test('a text edit made offline survives the move by the hub, and the move survives the edit', async () => {
  const env = await start();
  await dueCron(env, T2);
  const d = await post(env, [edit(task(), { text: 'Return the lamp and the shade · 2026-01-05' }, T1)]);
  assert.equal(byId(d, ID).text, 'Return the lamp and the shade · 2026-01-05');
  assert.equal(byId(d, ID).section, 'today');
  assert.ok(byId(d, ID).updatedAt > T2, 'newer than what the hub wrote, so the next hub job builds on it');
  // The next hub job reads the merged task and keeps the edit.
  await hub(env, { skill: 'construction' }, NOW - 30 * M);
  const after = (await stored(env)).items[ID];
  assert.equal(after.text, 'Return the lamp and the shade · 2026-01-05');
  assert.equal(after.skill, 'construction');
});

test('a delete made offline: fields only the hub writes do not stop it, a newer move does and is reported', async () => {
  let env = await start();
  await hub(env, { section: 'today' }, T0 + M); // an older write, which gives the task its field times
  await hub(env, { cal: '2026-01-05', dread: 3, link: 'https://example.com/lamp' }, T2);
  let d = await post(env, [{ op: 'delete', item: { id: ID, updatedAt: T1 } }]);
  assert.equal(byId(d, ID), undefined, 'still the task Paul deleted: it goes');
  assert.equal(d.lost, undefined);
  assert.equal((await stored(env)).tombs[ID], T1);

  env = await start();
  await dueCron(env, T2); // a move is a change Paul could have made himself on another device
  d = await post(env, [{ op: 'delete', item: { id: ID, updatedAt: T1 } }]);
  assert.equal(byId(d, ID).section, 'today', 'the newer task stays');
  assert.deepEqual(d.lost, [0], 'and the app is told');
});

test('two devices, different fields: both changes are kept, whichever arrives first', async () => {
  // The desktop edits the words at T2 and syncs; the phone ticked at T1 and syncs last.
  let env = await start();
  await post(env, [edit(task(), { text: 'Return the lamp to Sam' }, T2)]);
  let d = await post(env, [edit(task(), { done: true, doneAt: T1 }, T1)]);
  assert.equal(byId(d, ID).text, 'Return the lamp to Sam', 'the stale phone does not put the old words back');
  assert.equal(byId(d, ID).done, true);
  assert.equal(d.lost, undefined);
  // The other way round: the desktop ticked at T1 and synced; the phone, which never saw the tick,
  // edits the words at T2. Its copy of the task still says "not done".
  env = await start();
  await post(env, [edit(task(), { done: true, doneAt: T1 }, T1)]);
  d = await post(env, [edit(task(), { text: 'Return the lamp to Sam' }, T2)]);
  assert.equal(byId(d, ID).done, true, 'the newer edit does not untick it');
  assert.equal(byId(d, ID).doneAt, T1);
  assert.equal(byId(d, ID).text, 'Return the lamp to Sam');
});

test('two devices, same field: the newer change wins and the older one is reported lost', async () => {
  const env = await start();
  await post(env, [edit(task(), { text: 'Desktop words' }, T2)]);
  const d = await post(env, [edit(task(), { text: 'Phone words' }, T1)]);
  assert.equal(byId(d, ID).text, 'Desktop words');
  assert.deepEqual(d.lost, [0]);
  // And a newer one still wins afterwards.
  const e = await post(env, [edit(task(), { text: 'Phone words, later' }, T2 + M)]);
  assert.equal(byId(e, ID).text, 'Phone words, later');
  assert.equal(e.lost, undefined);
});

test('two devices: a tick does not come back after a newer untick, even though the value looks untouched', async () => {
  const env = await start();
  await post(env, [edit(task(), { done: true, doneAt: T2 }, T2)]); // desktop ticks
  await post(env, [edit(task({ done: true, doneAt: T2 }), { done: false, doneAt: null }, T2 + M)]); // and unticks
  const d = await post(env, [edit(task(), { done: true, doneAt: T1 }, T1)]); // the older tick from the phone
  assert.equal(byId(d, ID).done, false, 'done is false as it was at T0, but it was set at T2 + 1 min');
  assert.deepEqual(d.lost, [0]);
});

test('two devices: delete against edit keeps the newer of the two', async () => {
  // Phone deletes at T1, desktop edits at T2: the task stays.
  let env = await start();
  await post(env, [edit(task(), { text: 'Still needed' }, T2)]);
  let d = await post(env, [{ op: 'delete', item: { id: ID, updatedAt: T1 } }]);
  assert.equal(byId(d, ID).text, 'Still needed');
  assert.deepEqual(d.lost, [0]);
  // Phone edits at T1, desktop deletes at T2: it stays deleted.
  env = await start();
  await post(env, [{ op: 'delete', item: { id: ID, updatedAt: T2 } }]);
  d = await post(env, [edit(task(), { text: 'Edited on the phone' }, T1)]);
  assert.equal(byId(d, ID), undefined);
  assert.deepEqual(d.lost, [0]);
  // A delete newer than everything still deletes.
  env = await start();
  await post(env, [edit(task(), { text: 'Edited' }, T1)]);
  d = await post(env, [{ op: 'delete', item: { id: ID, updatedAt: T2 } }]);
  assert.equal(byId(d, ID), undefined);
  assert.equal(d.lost, undefined);
});

test('one op, two changes made at different times: each field competes with its own time', async () => {
  const env = await start();
  await post(env, [edit(task(), { text: 'Desktop words' }, T1 + M)]); // between the two changes on the phone
  // The phone edited the words at T1 and ticked at T1 + 2 min; the queue holds one op for both.
  const op = { op: 'upsert', item: { ...task(), text: 'Phone words', done: true, doneAt: T1 + 2 * M, updatedAt: T1 + 2 * M }, ch: { text: T1, done: T1 + 2 * M } };
  const d = await post(env, [op]);
  assert.equal(byId(d, ID).text, 'Desktop words', 'the older edit does not ride in on the newer tick');
  assert.equal(byId(d, ID).done, true);
  assert.deepEqual(d.lost, [0]);
});

test('a resent batch changes nothing: same rev, no write, nothing reported', async () => {
  const env = await start();
  await dueCron(env, T2);
  const writes = () => [...env.TODO_LIST.storages.values()].reduce((n, s) => n + s.writes, 0);
  const batches = [
    [edit(task(), { done: true, doneAt: T1 }, T1)], // merged under the newer write by the hub
    [edit(task(), { text: 'Newer words' }, NOW - 10 * M), { op: 'upsert', item: task({ id: 'new000000001', text: 'A new task', updatedAt: T1 }) }], // newest, and a new task
    [{ op: 'delete', item: { id: 'new000000001', updatedAt: NOW - 5 * M } }],
  ];
  for (const ops of batches) {
    const first = await post(env, ops);
    const w = writes();
    const again = await post(env, ops); // the app timed out and sends the same ops again
    assert.equal(again.rev, first.rev);
    assert.equal(writes(), w);
    assert.equal(again.lost, undefined);
    assert.deepEqual(again.items, first.items);
  }
  // Every earlier batch again, late and out of order, on top of the last state.
  const end = await stored(env);
  for (const ops of batches) await post(env, ops);
  assert.deepEqual(await stored(env), end);
});

test('a resent tick does not undo a newer untick from another device', async () => {
  const env = await start();
  const tick = [edit(task(), { done: true, doneAt: T1 }, T1)];
  await post(env, tick); // lands, but the answer never reaches the phone
  await post(env, [edit(task({ done: true, doneAt: T1 }), { done: false, doneAt: null }, T2)]); // desktop unticks
  const d = await post(env, tick); // the phone tries again
  assert.equal(byId(d, ID).done, false);
});

test('an app that sends no ch (the cached older app) is merged whole, exactly as before', async () => {
  const env = await start();
  await dueCron(env, T2);
  // Older than the stored task: skipped whole.
  let d = await post(env, [{ op: 'upsert', item: { ...task(), done: true, doneAt: T1, updatedAt: T1 } }]);
  assert.equal(byId(d, ID).done, false);
  assert.equal(byId(d, ID).section, 'today');
  // Newer: replaces the whole task, section and all.
  d = await post(env, [{ op: 'upsert', item: { ...task(), done: true, doneAt: NOW - M, updatedAt: NOW - M } }]);
  assert.equal(byId(d, ID).done, true);
  assert.equal(byId(d, ID).section, 'soon');
  assert.equal(byId(d, ID).updatedAt, NOW - M);
  // And a plain answer has the keys it always had.
  d = await post(env, [{ op: 'upsert', item: task({ id: 'plain0000001' }) }]);
  assert.deepEqual(Object.keys(d).sort(), ['items', 'rejected', 'rev', 'updated']);
});

test('with no field times kept (a task not written since the deploy, or a new one) an older change still loses', async () => {
  const env = await start({ updatedAt: T2, pos: T2 }); // made at T2; the tick from the phone claims T1
  const d = await post(env, [edit(task(), { done: true, doneAt: T1 }, T1)]);
  assert.equal(byId(d, ID).done, false);
  assert.deepEqual(d.lost, [0]);
});

test('the field times stay beside the task: no reader sees them, and they go with the task', async () => {
  const env = await start();
  await dueCron(env, T2);
  const d = await post(env, [edit(task(), { done: true, doneAt: T1 }, T1)]);
  const st = env.TODO_LIST.storages.get('todo:' + CODE);
  assert.deepEqual(await st.get('a:' + ID), { text: T0, section: T2, done: T1, pos: T0, energy: T0, energyGuess: T0, repeat: T0, week: T0, appt: T0, skill: T0 });
  const keys = ['created', 'done', 'doneAt', 'id', 'pos', 'section', 'text', 'updatedAt'];
  assert.deepEqual(Object.keys(byId(d, ID)).sort(), keys);
  assert.deepEqual(Object.keys((await stored(env)).items[ID]).sort(), keys);
  const got = await (await worker.fetch(new Request(`${BASE}/api/todo/${CODE}`), env)).json();
  assert.deepEqual(got.items.map((i) => Object.keys(i).sort()), [keys]);
  assert.equal((await st.get('meta')).count, 1);
  await post(env, [{ op: 'delete', item: { id: ID, updatedAt: NOW - M } }]);
  assert.equal(await st.get('a:' + ID), undefined);
  assert.equal(await st.get('i:' + ID), undefined);
});

test('lost names the ops as the app sent them, past a refused one', async () => {
  const env = await start();
  await post(env, [edit(task(), { text: 'Desktop words' }, T2)]);
  const d = await post(env, [
    { op: 'upsert', item: task({ id: 'other0000001', updatedAt: T1 }) },
    { op: 'upsert', item: task({ id: 'bad000000001', section: 'later' }) },
    edit(task(), { text: 'Phone words' }, T1),
  ]);
  assert.deepEqual(d.rejected, [1]);
  assert.deepEqual(d.lost, [2]);
});

test('ch is cleaned: known fields, real times, none later than the op; anything else and the op goes whole', () => {
  const raw = (ch) => ({ op: 'upsert', item: task({ updatedAt: T1 }), ch });
  assert.deepEqual(cleanOp(raw({ done: T1 - 5, text: T1 + H, evil: 1, id: T1, updatedAt: T1 }), NOW).ch, { text: T1, done: T1 - 5 });
  assert.deepEqual(cleanOp(raw({}), NOW).ch, {});
  for (const bad of [undefined, null, 'done', [T1], { done: 'soon' }, { done: 5 }, { text: null }]) {
    const op = cleanOp(raw(bad), NOW);
    assert.ok(op, 'the op itself is still good');
    assert.equal('ch' in op, false);
  }
  assert.equal('ch' in cleanOp({ op: 'delete', item: { id: ID, updatedAt: T1 }, ch: { done: T1 } }, NOW), false);
});

test('applyOps: an op with ch changes only the fields it names; clearing a flag works; ties change nothing', () => {
  const doc = emptyDoc();
  applyOps(doc, [cleanOp({ op: 'upsert', item: task({ week: true, energy: 'wired', link: 'https://example.com/a' }) }, NOW)]);
  // The copy on the phone is stale in every other field; it only took the flag off.
  const op = cleanOp({ op: 'upsert', item: { ...task({ text: 'stale words', section: 'someday', energy: null }), week: null, updatedAt: T1 }, ch: { week: T1 } }, NOW);
  const r = applyOps(doc, [op]);
  assert.equal(r.changed, true);
  assert.deepEqual(r.lost, []);
  assert.deepEqual(doc.items[ID], { ...task({ energy: 'wired', link: 'https://example.com/a' }), created: T0, updatedAt: T1 });
  assert.equal(doc.ats[ID].week, T1);
  assert.equal(doc.ats[ID].text, T0);
  const again = applyOps(doc, [op]);
  assert.equal(again.changed, false);
  assert.deepEqual(again.lost, []);
  // A change at the very time the field last changed: what is stored stays, as with whole tasks.
  const tie = cleanOp({ op: 'upsert', item: { ...task(), week: true, updatedAt: T1 }, ch: { week: T1 } }, NOW);
  assert.equal(applyOps(doc, [tie]).changed, false);
  assert.equal('week' in doc.items[ID], false);
});
