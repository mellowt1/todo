/* Today's song (Paul, 2026-12-22): Morning opens as a record cover with one of his own songs on it.
 * One song a day, the same one all day on every screen, picked from what he already likes and plays:
 * no Claude here. A song stays away for KEEP_DAYS, an artist for ARTIST_DAYS
 * where the choice allows it. When every song has had its turn, the one from longest ago comes back.
 *
 * Since 2026-12-28 only the hype ones: upbeat, hype, hard rap (Paul: "upbeat, hype, aggresive rap that kind
 * of stuff"). Spotify gives no energy score, so his songs are sorted once on the PC (the PC's daily job, songs.mjs,
 * the Claude subscription, no API) and the new ones every day. Until the first sort any of his songs can come.
 *
 * Every third day (NEW_EVERY) brings a song he does not have yet, while there are any: the PC thinks of them
 * and the hub looks each one up on Spotify. A new song comes once; when he likes it in Spotify it becomes
 * one of his own, otherwise it stays away.
 *
 *   GET  /api/song/:code        -> { date, song: { title, artist, cover, url, uri, ms, fresh? } | null, why? }
 *   POST /api/song/:code/play   <- { kind: "phone" | "computer" }  -> { ok, device? } | { ok: false, why, waiting? }
 *   POST /api/song/:code/pause  -> { ok }            only when today's song is what is playing
 *   POST /api/song/:code/now    -> { playing, left } today's song on right now, and the ms left of it
 *   POST /api/song/:code/end    -> { ended } | { ended: false, left }
 *        Spotify goes on with songs of its own after a single one. The page asks this just before
 *        the end; the song is paused in its last seconds, so the music stops there.
 *   GET  /api/song/:code/sort?from=0  -> { new: [{ id, title, artist }], next: 400 | null, hype, rest, fresh }  not sorted yet
 *   POST /api/song/:code/sort   <- { yes: [ids], no: [ids] }  -> { ok, hype, rest }  only ids the hub read itself
 *   POST /api/song/:code/find   <- { songs: [{ title, artist }] }  -> { added: [{ id, title, artist }], fresh }  new ones, at most FIND
 *
 * The song to play is always the hub's own, never one a request names. Music Paul put on himself is
 * never paused: pause and end look at what is playing first.
 * KV: song:days { days: [{ date, song }] }, newest first; song:hype { songs: [song], no: [ids] }, the sort;
 * song:new { songs: [song] }, read and waiting for the sort. The login and scopes are src/spotify.js. */

import { CODE, safeEqual } from './todo.js';
import { local, addDays } from './morning.js';
import { key, matchTrack } from './mixtape.js';
import { accessToken, canMake, configured, play, API, KINDS } from './spotify.js';

export const DAYS_KEY = 'song:days';
export const HYPE_KEY = 'song:hype';
export const NEW_KEY = 'song:new';
export const KEEP_DAYS = 60;
export const ARTIST_DAYS = 7;
export const NEW_EVERY = 3; // days
export const FIND = 20;    // songs looked up in one go
export const LAST = 2500; // the song's last ms, in which it may be paused
const MIN_MS = 60 * 1000;
const MAX_MS = 9 * 60 * 1000;
const TID = /^[A-Za-z0-9]{22}$/;
const COVER = /^https:\/\/i\.scdn\.co\/image\/[A-Za-z0-9]+$/;

/* Pure: Spotify's answers -> his songs, each once, that can be today's. */
export function songsFrom(pages) {
  const out = new Map();
  for (const d of pages) {
    for (const it of (d && Array.isArray(d.items) ? d.items : [])) {
      const t = it && (it.track || it.item || it);
      if (!t || (t.type && t.type !== 'track') || t.is_local || t.is_playable === false || !TID.test(t.id || '') || !t.name) continue;
      if (!(t.duration_ms >= MIN_MS && t.duration_ms <= MAX_MS) || out.has(t.id)) continue;
      const images = ((t.album && t.album.images) || []).filter((i) => i && COVER.test(i.url || ''));
      images.sort((a, b) => (b.width || 0) - (a.width || 0));
      out.set(t.id, {
        uri: 'spotify:track:' + t.id,
        title: String(t.name).slice(0, 150),
        artist: (t.artists || []).map((a) => a && a.name).filter(Boolean).slice(0, 2).join(', ').slice(0, 100) || 'Unknown',
        cover: images[0] ? images[0].url : null,
        url: 'https://open.spotify.com/track/' + t.id,
        ms: t.duration_ms,
      });
    }
  }
  return [...out.values()];
}

/* A steady number for a song on a day, so two screens opening at once get the same song. */
export function rank(date, uri) {
  let h = 2166136261;
  for (const c of date + uri) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13;
  return h >>> 0;
}

/* Pure: his songs and the days before -> today's song, or null without songs. */
export function pick(songs, days, date) {
  if (!songs.length) return null;
  const lastOn = new Map();
  for (const d of days) if (!lastOn.has(d.song.uri)) lastOn.set(d.song.uri, d.date);
  const rested = songs.filter((s) => !(lastOn.get(s.uri) > addDays(date, -KEEP_DAYS)));
  if (!rested.length) return [...songs].sort((a, b) => (lastOn.get(a.uri) < lastOn.get(b.uri) ? -1 : 1))[0];
  const lately = new Set(days.filter((d) => d.date > addDays(date, -ARTIST_DAYS)).map((d) => d.song.artist));
  const others = rested.filter((s) => !lately.has(s.artist));
  return (others.length ? others : rested).reduce((a, b) => (rank(date, b.uri) < rank(date, a.uri) ? b : a));
}

/* Pure: the hype list -> today's: his own, and on every third day a new one that has not been on yet. */
export function pickHype(songs, days, date) {
  const been = new Set(days.map((d) => d.song.uri));
  const own = songs.filter((s) => !s.fresh), fresh = songs.filter((s) => s.fresh && !been.has(s.uri));
  const turn = Math.floor(Date.parse(date + 'T00:00:00Z') / 864e5) % NEW_EVERY === 0;
  return pick(fresh.length && (turn || !own.length) ? fresh : own, days, date);
}

async function get(token, path) {
  try {
    const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(8000) });
    return r.status === 200 ? await r.json() : null;
  } catch (e) {
    return null;
  }
}

/* What he plays most (all years, half a year), the newest liked songs, and a page from somewhere in
 * the older ones, a different place each day. */
async function hisSongs(token, date) {
  const [years, months, liked] = await Promise.all([
    get(token, '/me/top/tracks?time_range=long_term&limit=50'),
    get(token, '/me/top/tracks?time_range=medium_term&limit=50'),
    get(token, '/me/tracks?limit=50'),
  ]);
  const total = (liked && liked.total) || 0;
  const older = total > 50 ? await get(token, '/me/tracks?limit=50&offset=' + (50 + (rank(date, 'older') % (total - 50)))) : null;
  return songsFrom([years, months, liked, older]);
}

const idOf = (song) => song.uri.slice(-22);

export async function readHype(env) {
  const d = await env.HUB_KV.get(HYPE_KEY, 'json');
  return { songs: d && Array.isArray(d.songs) ? d.songs : [], no: d && Array.isArray(d.no) ? d.no : [] };
}
async function readNew(env) {
  const d = await env.HUB_KV.get(NEW_KEY, 'json');
  return d && Array.isArray(d.songs) ? d.songs : [];
}

/* His songs that nobody sorted yet: the most played ones and the liked ones from `from` on, SCAN at a time. */
const SCAN = 400;
export async function unsorted(env, from, now = Date.now()) {
  const token = configured(env) ? await accessToken(env, now) : null;
  if (!token) return null;
  const offsets = Array.from({ length: SCAN / 50 }, (_, i) => from + i * 50);
  const [top, ...liked] = await Promise.all([
    from ? [] : Promise.all(['long_term', 'medium_term', 'short_term'].map((range) => get(token, '/me/top/tracks?time_range=' + range + '&limit=50'))),
    ...offsets.map((o) => get(token, '/me/tracks?limit=50&offset=' + o)),
  ]);
  if (liked.some((d) => !d)) return null; // a page Spotify did not give: asked again next time
  const total = Number(liked[0].total) || 0;
  const [hype, waiting, days] = await Promise.all([readHype(env), readNew(env), readDays(env)]);
  const known = new Set([...hype.songs.map(idOf), ...hype.no]), been = new Set(days.map((d) => d.song.uri));
  // A new song he liked since is one of his own now.
  const his = new Set(songsFrom(liked).map(idOf));
  if (hype.songs.some((s) => s.fresh && his.has(idOf(s)))) {
    hype.songs = hype.songs.map((s) => { if (!s.fresh || !his.has(idOf(s))) return s; const { fresh, ...own } = s; return own; });
    await env.HUB_KV.put(HYPE_KEY, JSON.stringify(hype));
  }
  const found = songsFrom([...top, ...liked]).filter((s) => !known.has(idOf(s)));
  const all = new Map([...waiting, ...found].map((s) => [idOf(s), s]));
  if (all.size !== waiting.length) await env.HUB_KV.put(NEW_KEY, JSON.stringify({ songs: [...all.values()] }));
  return { new: found.map((s) => ({ id: idOf(s), title: s.title, artist: s.artist })), next: from + SCAN < total ? from + SCAN : null, hype: hype.songs.length, rest: hype.no.length, fresh: hype.songs.filter((s) => s.fresh && !been.has(s.uri)).length };
}

/* The sort: yes is hype, no is not. A song can change sides later. Ids the hub never read are left out. */
export async function sortSongs(env, body) {
  const ids = (x) => (Array.isArray(x) ? x.filter((i) => TID.test(i)) : []);
  const yes = new Set(ids(body && body.yes)), no = new Set(ids(body && body.no).filter((i) => !yes.has(i)));
  const [hype, waiting] = await Promise.all([readHype(env), readNew(env)]);
  const songs = new Map([...waiting.filter((s) => yes.has(idOf(s))), ...hype.songs.filter((s) => !no.has(idOf(s)))].map((s) => [idOf(s), s]));
  const seen = new Set([...waiting, ...hype.songs].map(idOf));
  const rest = new Set([...hype.no, ...[...no].filter((i) => seen.has(i))].filter((i) => !songs.has(i)));
  await env.HUB_KV.put(HYPE_KEY, JSON.stringify({ songs: [...songs.values()], no: [...rest] }));
  await env.HUB_KV.put(NEW_KEY, JSON.stringify({ songs: waiting.filter((s) => !songs.has(idOf(s)) && !rest.has(idOf(s))) }));
  return { ok: true, hype: songs.size, rest: rest.size };
}

/* Songs he does not have yet, by name: each looked up on Spotify, kept when it is really that artist's song. */
export async function findNew(env, asked, now = Date.now()) {
  const token = configured(env) ? await accessToken(env, now) : null;
  if (!token) return null;
  const [hype, waiting] = await Promise.all([readHype(env), readNew(env)]);
  const ids = new Set([...hype.songs, ...waiting].map(idOf).concat(hype.no)), names = new Set([...hype.songs, ...waiting].map((s) => key(s.artist, s.title)));
  const added = [];
  for (let i = 0; i < asked.length; i += 5) {
    const hits = await Promise.all(asked.slice(i, i + 5).map(async (a) => {
      const d = await get(token, '/search?type=track&limit=5&q=' + encodeURIComponent(`track:${a.title} artist:${a.artist}`));
      const items = (d && d.tracks && d.tracks.items) || [], uri = matchTrack(items, a.artist, a.title);
      return uri ? songsFrom([{ items: items.filter((t) => t && uri.endsWith(t.id)) }])[0] : null;
    }));
    for (const s of hits) {
      if (!s || ids.has(idOf(s)) || names.has(key(s.artist, s.title))) continue;
      ids.add(idOf(s)); names.add(key(s.artist, s.title));
      added.push({ ...s, fresh: true });
    }
  }
  if (added.length) await env.HUB_KV.put(HYPE_KEY, JSON.stringify({ songs: [...hype.songs, ...added], no: hype.no }));
  const been = new Set((await readDays(env)).map((d) => d.song.uri));
  return { added: added.map((s) => ({ id: idOf(s), title: s.title, artist: s.artist })), fresh: [...hype.songs, ...added].filter((s) => s.fresh && !been.has(s.uri)).length };
}

async function readDays(env) {
  const d = await env.HUB_KV.get(DAYS_KEY, 'json');
  return d && Array.isArray(d.days) ? d.days.filter((x) => x && x.date && x.song && x.song.uri) : [];
}

export async function todaysSong(env, now = Date.now()) {
  const date = local(now).date;
  const [kept, hype] = await Promise.all([readDays(env), readHype(env)]);
  const today = kept.find((d) => d.date === date);
  // A song that is not a hype one (picked before the sort, or sorted out today) makes way for one that is.
  if (today && (!hype.songs.length || hype.songs.some((s) => s.uri === today.song.uri))) return { date, song: today.song };
  const days = kept.filter((d) => d !== today);
  if (!configured(env)) return { date, song: null, why: 'not set up' };
  const token = await accessToken(env, now);
  if (!token) return { date, song: null, why: 'not connected' };
  if (!(await canMake(env))) return { date, song: null, why: 'connect again' };
  const song = hype.songs.length ? pickHype(hype.songs, days, date) : pick(await hisSongs(token, date), days, date);
  if (!song) return { date, song: null, why: 'no songs' };
  // Longer than KEEP_DAYS, so "longest ago" is known once every song has had its turn.
  await env.HUB_KV.put(DAYS_KEY, JSON.stringify({ days: [{ date, song }, ...days].slice(0, 400) }));
  return { date, song };
}

/* Is today's song what is playing? { token, playing, left } */
async function nowOn(env, song, now) {
  const token = await accessToken(env, now);
  const p = token && song ? await get(token, '/me/player') : null;
  // Spotify may play the same recording under another id and names the asked one in linked_from.
  const uris = p && p.item ? [p.item.uri, p.item.linked_from && p.item.linked_from.uri] : [];
  const playing = !!(p && p.is_playing && uris.includes(song.uri));
  return { token, playing, left: playing ? Math.max(0, p.item.duration_ms - (p.progress_ms || 0)) : 0 };
}

async function pause(token) {
  try {
    const r = await fetch(API + '/me/player/pause', { method: 'PUT', headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(8000) });
    return r.ok;
  } catch (e) {
    return false;
  }
}

export async function handleSong(request, env, rest, json, ctx, now = Date.now()) {
  const [code = '', act] = rest;
  if (!CODE.test(code)) return json({ error: 'bad code' }, request, 400);
  if (!env.TODO_CODE || !safeEqual(code, env.TODO_CODE)) return json({ error: 'unknown code' }, request, 404);
  if (rest.length > 2 || (act !== undefined && !['play', 'pause', 'now', 'end', 'sort', 'find'].includes(act))) return json({ error: 'not found' }, request, 404);
  if (act === 'sort') {
    if (request.method === 'GET') {
      const from = Number(new URL(request.url).searchParams.get('from') || 0);
      if (!Number.isInteger(from) || from < 0 || from > 20000 || from % 50) return json({ error: 'from' }, request, 400);
      const out = await unsorted(env, from, now);
      return out ? json(out, request) : json({ error: 'spotify' }, request, 502);
    }
    if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
    const text = await request.text();
    let body = null;
    try { body = text.length < 100000 ? JSON.parse(text) : null; } catch (e) { /* answered below */ }
    if (!body || !(Array.isArray(body.yes) || Array.isArray(body.no))) return json({ error: 'yes or no: ids' }, request, 400);
    return json(await sortSongs(env, body), request);
  }
  if (request.method !== (act ? 'POST' : 'GET')) return json({ error: 'method' }, request, 405);
  if (act === 'find') {
    const text = await request.text();
    let body = null;
    try { body = text.length < 10000 ? JSON.parse(text) : null; } catch (e) { /* answered below */ }
    const word = (x) => typeof x === 'string' && x.trim() && x.length <= 150;
    if (!body || !Array.isArray(body.songs) || !body.songs.length || body.songs.length > FIND || !body.songs.every((s) => s && word(s.title) && word(s.artist))) return json({ error: 'songs: title and artist, at most ' + FIND }, request, 400);
    const out = await findNew(env, body.songs, now);
    return out ? json(out, request) : json({ error: 'spotify' }, request, 502);
  }

  const today = await todaysSong(env, now);
  if (!act) return json(today, request);
  if (!today.song) return json({ ok: false, playing: false, ended: false, left: 0, why: today.why }, request);

  if (act === 'play') {
    const text = await request.text();
    let kind = null;
    try { kind = text.length < 200 ? JSON.parse(text).kind : null; } catch (e) { /* answered below */ }
    if (!Object.hasOwn(KINDS, String(kind))) return json({ error: 'kind: phone or computer' }, request, 400);
    const { later, ...out } = await play(env, today.song.uri, kind, ctx && ctx.waitUntil ? (p) => ctx.waitUntil(p) : null, now);
    return json(out, request);
  }
  const on = await nowOn(env, today.song, now);
  if (act === 'now') return json({ playing: on.playing, left: on.left }, request);
  if (act === 'pause') return json({ ok: on.playing ? await pause(on.token) : true }, request);
  if (!on.playing) return json({ ended: true, left: 0 }, request);
  if (on.left > LAST) return json({ ended: false, left: on.left }, request);
  return json({ ended: await pause(on.token), left: 0 }, request);
}
