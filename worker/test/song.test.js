// Today's song: picking (no repeats, artists apart), the routes, and never touching other music.
// Spotify is mocked: no network. Every id, token and name here is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import { songsFrom, pick, pickHype, NEW_EVERY, KEEP_DAYS, DAYS_KEY, HYPE_KEY, NEW_KEY } from '../src/song.js';
import { seal, SCOPES, PLAY_SCOPES } from '../src/spotify.js';
import { addDays } from '../src/morning.js';

const CODE = 'abcdefgh12345678';
const NOW = Date.parse('2026-12-22T07:00:00Z');
const id = (n) => 'track' + String(n).padStart(17, '0');
const track = (n, over = {}) => ({ type: 'track', id: id(n), uri: 'spotify:track:' + id(n), name: 'Song ' + n, duration_ms: 200000, artists: [{ name: 'Artist ' + n }], album: { images: [{ url: 'https://i.scdn.co/image/small' + n, width: 64 }, { url: 'https://i.scdn.co/image/big' + n, width: 640 }] }, ...over });
const song = (n, artist = 'Artist ' + n) => ({ uri: 'spotify:track:' + id(n), title: 'Song ' + n, artist });

function memKV() {
  const m = new Map();
  return { m, async get(k, t) { const v = m.get(k); return v === undefined ? null : t === 'json' ? JSON.parse(v) : v; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); }, async list() { return { keys: [] }; } };
}
async function env(scope = SCOPES) {
  const e = { HUB_KV: memKV(), TODO_CODE: CODE, SPOTIFY_CLIENT_ID: 'a', SPOTIFY_CLIENT_SECRET: 'b', SPOTIFY_KEY: Buffer.alloc(32, 7).toString('base64') };
  if (scope) await e.HUB_KV.put('spotify:login', await seal(e, { refresh: 'r', access: 'tok', expiresAt: NOW + 48 * 3600000, scope }));
  return e;
}
const sp = { calls: [], player: null };
globalThis.fetch = async (url, init = {}) => {
  const u = String(url).replace('https://api.spotify.com/v1', '');
  sp.calls.push({ u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
  if (u.startsWith('/me/top/tracks')) return Response.json({ items: [track(1), track(2)] });
  if (u.startsWith('/me/tracks')) return Response.json({ total: 200, items: [{ track: track(u.includes('offset') ? 4 : 3) }] });
  if (u === '/me/player/devices') return Response.json({ devices: [{ id: 'pc', type: 'Computer', name: 'PC', is_active: true }] });
  if (u === '/me/player') return sp.player ? Response.json(sp.player) : new Response(null, { status: 204 });
  if (u.startsWith('/me/player/')) return new Response(null, { status: 204 });
  throw new Error('no such call: ' + u);
};
async function call(e, path, body, ms = NOW, method = body ? 'POST' : 'GET') {
  const real = Date.now; Date.now = () => ms; sp.calls = [];
  try { const r = await worker.fetch(new Request('https://hub.test/api/song/' + path, { method, body: body ? JSON.stringify(body) : undefined }), e, { waitUntil() {} }); return { status: r.status, d: await r.json() }; } finally { Date.now = real; }
}

test('songsFrom: once each, biggest cover, leaves out what cannot be played', () => {
  const s = songsFrom([{ items: [track(1), track(1), track(2, { is_local: true }), track(3, { duration_ms: 20000 }), track(4, { duration_ms: 3e6 }), null] }, null, { items: [{ track: track(5, { album: { images: [{ url: 'http://evil.test/x' }] } }) }] }]);
  assert.deepEqual(s.map((x) => x.title), ['Song 1', 'Song 5']);
  assert.equal(s[0].cover, 'https://i.scdn.co/image/big1');
  assert.equal(s[1].cover, null);
});

test('pick: no song twice within the rest, then the one from longest ago', () => {
  const songs = Array.from({ length: KEEP_DAYS + 20 }, (_, i) => song(i));
  let days = [], date = '2026-01-01';
  for (let i = 0; i < KEEP_DAYS + 20; i++) { days = [{ date, song: pick(songs, days, date) }, ...days]; date = addDays(date, 1); }
  for (let i = 0; i + KEEP_DAYS <= days.length; i++) assert.equal(new Set(days.slice(i, i + KEEP_DAYS).map((d) => d.song.uri)).size, KEEP_DAYS);
  assert.equal(pick([song(1), song(2)], [{ date: '2026-12-21', song: song(1) }, { date: '2026-12-20', song: song(2) }], '2026-12-22').title, 'Song 2');
  assert.equal(pick([], [], '2026-12-22'), null);
});

test('pick: an artist of this week waits when there is another', () => {
  const days = [{ date: '2026-12-21', song: song(9, 'Same') }];
  assert.equal(pick([song(1, 'Same'), song(2, 'Same'), song(3, 'Other')], days, '2026-12-22').title, 'Song 3');
  assert.ok(pick([song(1, 'Same')], days, '2026-12-22'));
});

test('GET: the same song all day, another the next day; the code is checked', async () => {
  const e = await env();
  const a = await call(e, CODE);
  assert.ok(a.d.song.title);
  const b = await call(e, CODE, null, NOW + 8 * 3600000);
  assert.deepEqual(b.d, a.d);
  assert.equal(sp.calls.length, 0);
  assert.notEqual((await call(e, CODE, null, NOW + 24 * 3600000)).d.song.uri, a.d.song.uri);
  assert.equal((await e.HUB_KV.get(DAYS_KEY, 'json')).days.length, 2);
  assert.equal((await call(e, 'zzzzzzzz12345678')).status, 404);
  assert.equal((await call(e, 'nope')).status, 400);
  assert.equal((await call(e, CODE + '/play')).status, 405);
  assert.equal((await call(e, CODE + '/other', {})).status, 404);
});

test('GET: says why when there is no song', async () => {
  assert.equal((await call(await env(null), CODE)).d.why, 'not connected');
  assert.equal((await call(await env(PLAY_SCOPES), CODE)).d.why, 'connect again');
});

test('play: today’s song alone, on the kind of device that asked', async () => {
  const e = await env();
  const s = (await call(e, CODE)).d.song;
  const r = await call(e, CODE + '/play', { kind: 'computer', uri: 'spotify:track:' + id(99) });
  assert.equal(r.d.ok, true);
  assert.deepEqual(sp.calls.find((c) => c.method === 'PUT').body, { uris: [s.uri] });
  for (const kind of ['tv', 'toString', undefined]) assert.equal((await call(e, CODE + '/play', { kind })).status, 400);
});

test('pause, now and end leave other music alone', async () => {
  const e = await env();
  const s = (await call(e, CODE)).d.song;
  const paused = () => sp.calls.some((c) => c.u === '/me/player/pause');
  sp.player = { is_playing: true, progress_ms: 1000, item: { uri: 'spotify:track:' + id(77), duration_ms: 200000 } };
  assert.deepEqual((await call(e, CODE + '/now', {})).d, { playing: false, left: 0 });
  await call(e, CODE + '/pause', {}); assert.equal(paused(), false);
  assert.equal((await call(e, CODE + '/end', {})).d.ended, true); assert.equal(paused(), false);
  sp.player = { is_playing: true, progress_ms: 150000, item: { uri: s.uri, duration_ms: 200000 } };
  assert.deepEqual((await call(e, CODE + '/end', {})).d, { ended: false, left: 50000 }); assert.equal(paused(), false);
  sp.player.progress_ms = 198500;
  assert.equal((await call(e, CODE + '/end', {})).d.ended, true); assert.equal(paused(), true);
  sp.player = { is_playing: true, progress_ms: 0, item: { uri: 'spotify:track:' + id(88), linked_from: { uri: s.uri }, duration_ms: 200000 } };
  await call(e, CODE + '/pause', {}); assert.equal(paused(), true);
});

test('sort: what is not sorted yet, then only the hype songs come', async () => {
  const e = await env();
  const before = (await call(e, CODE)).d.song; // picked before the sort
  let r = await call(e, CODE + '/sort');
  assert.equal(r.status, 200);
  assert.deepEqual(r.d.new.map((s) => s.title).sort(), ['Song 1', 'Song 2', 'Song 4']);
  assert.deepEqual(Object.keys(r.d.new[0]), ['id', 'title', 'artist']);
  assert.equal(r.d.next, null);
  // One is hype; an id the hub never read is left out.
  const yes = [4, 2, 1].map(id).find((i) => !before.uri.endsWith(i));
  const no = [1, 2, 4].map(id).filter((i) => i !== yes);
  r = await call(e, CODE + '/sort', { yes: [yes, id(77)], no: [...no, id(78)] });
  assert.deepEqual(r.d, { ok: true, hype: 1, rest: 2 });
  assert.deepEqual(JSON.parse(e.HUB_KV.m.get(NEW_KEY)).songs, []);
  // Today's own song was not hype, so it makes way; the days after keep to the list.
  assert.equal((await call(e, CODE)).d.song.uri, 'spotify:track:' + yes);
  assert.equal(sp.calls.length, 0, 'the sorted list is enough, Spotify is not asked');
  assert.equal((await call(e, CODE)).d.song.uri, 'spotify:track:' + yes);
  assert.equal(JSON.parse(e.HUB_KV.m.get(DAYS_KEY)).days.length, 1);
  assert.equal((await call(e, CODE, null, NOW + 864e5)).d.song.uri, 'spotify:track:' + yes);
  assert.deepEqual((await call(e, CODE + '/sort')).d.new, [], 'sorted once, never again');
  // Changing sides.
  assert.deepEqual((await call(e, CODE + '/sort', { no: [yes] })).d, { ok: true, hype: 0, rest: 3 });
});

test('sort: his whole library, a part at a time; a page Spotify does not give is not taken for the end', async () => {
  const e = await env();
  const real = globalThis.fetch;
  let broken = false;
  globalThis.fetch = async (url) => {
    const u = new URL(url), at = Number(u.searchParams.get('offset') || 0);
    if (u.pathname.endsWith('/top/tracks')) return new Response('', { status: 429 });
    if (broken && at === 450) return new Response('', { status: 429 });
    return Response.json({ total: 520, items: Array.from({ length: Math.max(0, Math.min(50, 520 - at)) }, (_, i) => ({ track: track(1000 + at + i) })) });
  };
  try {
    let r = await call(e, CODE + '/sort?from=0');
    assert.equal(r.d.new.length, 400); assert.equal(r.d.next, 400);
    broken = true;
    assert.equal((await call(e, CODE + '/sort?from=400')).status, 502);
    broken = false;
    r = await call(e, CODE + '/sort?from=400');
    assert.equal(r.d.new.length, 120); assert.equal(r.d.next, null);
    assert.equal(JSON.parse(e.HUB_KV.m.get(NEW_KEY)).songs.length, 520);
  } finally { globalThis.fetch = real; }
});

test('sort: the code, the method and the body are checked', async () => {
  const e = await env();
  assert.equal((await call(e, 'zzzzzzzz12345678/sort')).status, 404);
  assert.equal((await call(e, CODE + '/sort?from=7')).status, 400);
  assert.equal((await call(e, CODE + '/sort', { maybe: [] })).status, 400);
  assert.equal((await call(e, CODE + '/sort', undefined, NOW, 'DELETE')).status, 405);
  assert.equal(e.HUB_KV.m.has(HYPE_KEY), false);
});

test('pickHype: a new song every third day, once each; his own on the other days', () => {
  const own = Array.from({ length: 30 }, (_, i) => song(i)), fresh = [song(90), song(91)].map((s) => ({ ...s, fresh: true }));
  let days = [], date = '2027-01-01';
  for (let i = 0; i < 12; i++) { days = [{ date, song: pickHype([...own, ...fresh], days, date) }, ...days]; date = addDays(date, 1); }
  const at = days.filter((d) => d.song.fresh).map((d) => Date.parse(d.date) / 864e5);
  assert.equal(at.length, 2);
  assert.equal(at[0] - at[1], NEW_EVERY);
  assert.equal(pickHype([], [], date), null);
});

test('find: a new song is looked up, never one he has or one Spotify does not know; a like makes it his', async () => {
  const e = await env();
  await e.HUB_KV.put(HYPE_KEY, JSON.stringify({ songs: [{ ...song(1) }], no: [id(2)] }));
  const real = globalThis.fetch;
  let liked = [];
  globalThis.fetch = async (url) => {
    const u = new URL(url), q = u.searchParams.get('q') || '';
    if (u.pathname.endsWith('/search')) { const n = (q.match(/track:Song (\d+)/) || [])[1]; return Response.json({ tracks: { items: n ? [track(700, { name: 'Another', artists: [{ name: 'Cover Band' }] }), track(+n)] : [] } }); }
    if (u.pathname.endsWith('/me/tracks')) return Response.json({ total: liked.length, items: u.searchParams.get('offset') === '0' ? liked : [] });
    return Response.json({ items: [] });
  };
  try {
    const ask = (n) => ({ title: 'Song ' + n, artist: 'Artist ' + n });
    let r = await call(e, CODE + '/find', { songs: [ask(1), ask(2), ask(5), { title: 'Made up', artist: 'Nobody' }] });
    assert.deepEqual(r.d, { added: [{ id: id(5), title: 'Song 5', artist: 'Artist 5' }], fresh: 1 });
    assert.equal((await call(e, CODE + '/find', { songs: [ask(5)] })).d.added.length, 0);
    assert.equal(JSON.parse(e.HUB_KV.m.get(HYPE_KEY)).songs[1].fresh, true);
    liked = [{ track: track(5) }];
    await call(e, CODE + '/sort');
    assert.equal(JSON.parse(e.HUB_KV.m.get(HYPE_KEY)).songs[1].fresh, undefined);
    for (const bad of [{}, { songs: [] }, { songs: [{ title: 'x' }] }, { songs: Array(21).fill(ask(6)) }]) assert.equal((await call(e, CODE + '/find', bad)).status, 400);
  } finally { globalThis.fetch = real; }
});
