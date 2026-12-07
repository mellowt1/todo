// Lift's Ask: a gym question comes back as a short answer and a few exercises. No network: the asker is swapped.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { _setAsker, cleanAsk, cleanAnswer, cleanRoutine, splitPick } from '../src/lift-ask.js';

const CODE = 'abcdefgh23456789';
const memKV = () => { const m = new Map(); return { m, async get(k, t) { return m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null; }, async put(k, v) { m.set(k, v); } }; };
const env = (over = {}) => ({ TODO_CODE: CODE, HUB_KV: memKV(), ANTHROPIC_API_KEY: 'k', ...over });
const post = (e, path, body) => worker.fetch(new Request('https://hub.example/api/' + path, { method: 'POST', body: JSON.stringify(body) }), e);

afterEach(() => _setAsker(null));

test('cleanAsk: question required, lists trimmed and capped', () => {
  assert.deepEqual(cleanAsk({ question: '  ' }), { error: 'question required' });
  const out = cleanAsk({
    question: ' good  hamstring\n moves? ',
    library: ['Lying Leg Curl (Machine)', 'Lying Leg Curl (Machine)', '', 5],
    recent: [{ name: 'Bench Press (Barbell)', muscle: 'Chest', sets: 12.4 }, { name: '' }],
    routines: [{ name: 'Back', items: ['Pull-up', ''] }, { items: [] }],
    more: ['Dead Bug', 'dead bug', 'Lying Leg Curl (Machine)', ''],
  });
  assert.deepEqual(out, {
    question: 'good hamstring moves?',
    library: ['Lying Leg Curl (Machine)'],
    more: ['Dead Bug'],
    recent: [{ name: 'Bench Press (Barbell)', muscle: 'Chest', sets: 12 }],
    routines: [{ name: 'Back', items: ['Pull-up'] }],
  });
});

test('cleanAnswer: empty and repeated picks go', () => {
  const out = cleanAnswer({ answer: ' Hit them twice a week. ', picks: [{ name: 'Romanian Deadlift (Barbell)', why: '3 x 8' }, { name: 'romanian deadlift (barbell)', why: 'again' }, { name: ' ', why: 'x' }] });
  assert.deepEqual(out, { answer: 'Hit them twice a week.', picks: [{ name: 'Romanian Deadlift (Barbell)', why: '3 x 8' }] });
});

test('cleanAnswer: a bundled pick becomes single picks; known and one-word-tail names stay whole', () => {
  const known = new Set(['plank', 'crunch', 'rowing, stationary']);
  const out = cleanAnswer({ answer: 'Core.', picks: [
    { name: 'Side Plank, Ab Wheel', why: '3 x 10' },
    { name: 'Plank; Crunch + Side Plank', why: 'again' },
    { name: 'Rowing, Stationary', why: '10 min' },
    { name: 'Jogging, Treadmill', why: '10 min' },
  ] }, known);
  assert.deepEqual(out.picks, [
    { name: 'Side Plank', why: '3 x 10' }, { name: 'Ab Wheel', why: '3 x 10' },
    { name: 'Plank', why: 'again' }, { name: 'Crunch', why: 'again' },
    { name: 'Rowing, Stationary', why: '10 min' }, { name: 'Jogging, Treadmill', why: '10 min' },
  ]);
});

test('splitPick: a comma inside brackets never splits, one between bracketed names does', () => {
  assert.deepEqual(splitPick('Hip Thrust (Barbell, Single Leg)'), ['Hip Thrust (Barbell, Single Leg)']);
  assert.deepEqual(splitPick('Side Plank (Bodyweight), Ab Wheel (Bodyweight)'), ['Side Plank (Bodyweight)', 'Ab Wheel (Bodyweight)']);
  assert.deepEqual(splitPick('Pallof Press (Cable; Half Kneeling) + Dead Bug'), ['Pallof Press (Cable; Half Kneeling)', 'Dead Bug']);
});

test('cleanRoutine: reps or seconds, known muscles, no repeats; nothing usable is null', () => {
  assert.deepEqual(cleanRoutine({ name: ' Home abs ', items: [
    { name: 'Dead Bug', muscle: 'Core', equip: 'Bodyweight', sets: 3, lo: 10, hi: 12, seconds: null },
    { name: 'Plank', muscle: 'Core', equip: 'Bodyweight', sets: 3, lo: null, hi: null, seconds: 40 },
    { name: 'dead bug', muscle: 'Core', equip: 'Bodyweight', sets: 3, lo: 8, hi: 8, seconds: null },
    { name: 'Hollow Body Hold', muscle: 'Abs', equip: 'Mat', sets: 20, lo: 15, hi: 9, seconds: null },
    { name: ' ', muscle: 'Core', equip: 'Bodyweight', sets: 3, lo: 1, hi: 1, seconds: null },
  ] }), { name: 'Home abs', items: [
    { name: 'Dead Bug', muscle: 'Core', equip: 'Bodyweight', sets: 3, lo: 10, hi: 12 },
    { name: 'Plank', muscle: 'Core', equip: 'Bodyweight', sets: 3, seconds: 40 },
    { name: 'Hollow Body Hold', muscle: 'Other', equip: 'Other', sets: 8, lo: 15, hi: 15 },
  ] });
  assert.equal(cleanRoutine(null), null);
  assert.equal(cleanRoutine({ name: 'x', items: [] }), null);
});

test('a routine answer comes through with no picks', async () => {
  const e = env();
  _setAsker(async () => ({ out: { answer: 'Twenty minutes, no kit.', picks: [], routine: { name: 'Home abs', items: [{ name: 'Plank', muscle: 'Core', equip: 'Bodyweight', sets: 3, lo: null, hi: null, seconds: 45 }] } }, usage: null }));
  const res = await post(e, `lift/${CODE}/ask`, { question: 'ab routine at home' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { answer: 'Twenty minutes, no kit.', picks: [], routine: { name: 'Home abs', items: [{ name: 'Plank', muscle: 'Core', equip: 'Bodyweight', sets: 3, seconds: 45 }] } });
});

test('POST /api/lift/:code/ask answers, counts tokens, refuses bad input', async () => {
  const e = env();
  let seen;
  _setAsker(async (_e, input) => { seen = input; return { out: { answer: 'Add curls.', picks: [{ name: 'Lying Leg Curl (Machine)', why: '3 x 10-15' }] }, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } }; });
  const res = await post(e, `lift/${CODE}/ask`, { question: 'hamstrings?', library: ['Lying Leg Curl (Machine)'] });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { answer: 'Add curls.', picks: [{ name: 'Lying Leg Curl (Machine)', why: '3 x 10-15' }] });
  assert.equal(seen.question, 'hamstrings?');
  _setAsker(async () => ({ out: { answer: 'Abs.', picks: [{ name: 'Dead Bug, Russian Twist', why: '3 x 12' }] }, usage: null }));
  const split = await (await post(e, `lift/${CODE}/ask`, { question: 'abs?', more: ['Dead Bug'] })).json();
  assert.deepEqual(split.picks.map((p) => p.name), ['Dead Bug', 'Russian Twist']);
  assert.ok([...e.HUB_KV.m.keys()].some((k) => k.startsWith('lift-ask:usage:')));

  assert.equal((await post(e, `lift/${CODE}/ask`, { question: '' })).status, 400);
  assert.equal((await post(e, 'lift/zzzzzzzzzzzzzzzz/ask', { question: 'x' })).status, 404);
  assert.equal((await post(env({ ANTHROPIC_API_KEY: '' }), `lift/${CODE}/ask`, { question: 'x' })).status, 503);
  _setAsker(async () => ({ usage: null }));
  assert.equal((await post(e, `lift/${CODE}/ask`, { question: 'x' })).status, 502);
  _setAsker(async () => { throw new Error('down'); });
  assert.equal((await post(e, `lift/${CODE}/ask`, { question: 'x' })).status, 502);
});
