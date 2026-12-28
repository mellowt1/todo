/* The morning notification (Paul, 2026-12-28: "send me a notification every morning at 7:30, to start the
 * day off"). It comes from Morning itself: Web Push (src/push.js), not ntfy, so it has Morning's own icon
 * and a tap opens the cover, with Start the day on it. One a day on each device that asked for it with
 * the bell on the cover. His own time, so the hub's quiet hours do not hold it.
 *
 *   GET  /api/wake/:code      -> { at, key }              the time, and the public key a device asks with
 *   POST /api/wake/:code      <- { sub, hello? }          -> { ok, sent? }  hello: today's one at once, to see that it works
 *   POST /api/wake/:code/off  <- { endpoint }             -> { ok }
 *
 * The push itself is only { date, song: { title, artist } | null }, encrypted for that device; the words
 * are made there (Morning's sw.js), with the day's quote.
 * The cron runs every 15 minutes: the first run at or after AT sends it. A device that could not be
 * reached is tried again until LATE, and one that is gone for good is forgotten.
 * KV: wake:subs { subs: [{ endpoint, keys }] }; wake:last { date, done: [endpoint] }.
 * Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY. Without them nothing is sent. */

import { CODE, safeEqual } from './todo.js';
import { local } from './morning.js';
import { todaysSong } from './song.js';
import { sendPush } from './push.js';

export const AT = '07:30';
export const LATE = '09:00';
export const SUBS_KEY = 'wake:subs';
export const LAST_KEY = 'wake:last';
const MAX_SUBS = 6; // his phone, his PC and a few old ones
const MAX_BODY = 4000;
// Only the push services of the browsers: the hub never posts to another address.
const SERVICE = /^https:\/\/(?:[a-z0-9-]+\.)*(?:push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)\//;
const B64U = /^[A-Za-z0-9_-]+={0,2}$/;

/* Pure: what a browser hands over -> { endpoint, keys }, or null. */
export function cleanSub(s) {
  const k = s && s.keys;
  if (!k || typeof s.endpoint !== 'string' || s.endpoint.length > 1000 || !SERVICE.test(s.endpoint)) return null;
  if (typeof k.p256dh !== 'string' || typeof k.auth !== 'string' || !B64U.test(k.p256dh) || !B64U.test(k.auth) || k.p256dh.length > 120 || k.auth.length > 40) return null;
  return { endpoint: s.endpoint, keys: { p256dh: k.p256dh, auth: k.auth } };
}

const ready = (env) => !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);

async function readSubs(env) {
  const d = await env.HUB_KV.get(SUBS_KEY, 'json');
  return d && Array.isArray(d.subs) ? d.subs : [];
}
const writeSubs = (env, subs) => env.HUB_KV.put(SUBS_KEY, JSON.stringify({ subs }));

/* The day's push. Without a song (Spotify away) it still goes, with the quote alone. */
async function words(env, now) {
  const { song } = await todaysSong(env, now).catch(() => ({ song: null }));
  return JSON.stringify({ date: local(now).date, song: song ? { title: song.title, artist: song.artist } : null });
}

/* -> 'sent', 'gone' (never again) or 'later'. */
async function send(env, sub, payload) {
  try {
    const status = await sendPush(sub, payload, env, { ttl: 4 * 3600, urgency: 'high' });
    if (status !== 404 && status !== 410 && !(status >= 200 && status < 300)) console.log('wake push', status);
    return status === 404 || status === 410 ? 'gone' : status >= 200 && status < 300 ? 'sent' : 'later';
  } catch (e) {
    console.log('wake push', String(e && e.name));
    return 'later';
  }
}

export async function wakeCron(env, now = Date.now()) {
  const { date, time } = local(now);
  if (time < AT || time >= LATE) return { skip: 'time' };
  if (!ready(env)) return { skip: 'not set up' };
  const [subs, last] = await Promise.all([readSubs(env), env.HUB_KV.get(LAST_KEY, 'json')]);
  const done = last && last.date === date && Array.isArray(last.done) ? last.done : [];
  const todo = subs.filter((s) => !done.includes(s.endpoint));
  if (!todo.length) return { skip: subs.length ? 'done' : 'nobody' };
  const payload = await words(env, now);
  const got = await Promise.all(todo.map((s) => send(env, s, payload)));
  const sent = todo.filter((s, i) => got[i] === 'sent').map((s) => s.endpoint);
  const gone = todo.filter((s, i) => got[i] === 'gone').map((s) => s.endpoint);
  if (sent.length) await env.HUB_KV.put(LAST_KEY, JSON.stringify({ date, done: [...done, ...sent] }));
  if (gone.length) await writeSubs(env, (await readSubs(env)).filter((s) => !gone.includes(s.endpoint)));
  return { sent: sent.length, gone: gone.length, later: got.filter((g) => g === 'later').length };
}

export async function handleWake(request, env, rest, json, ctx, now = Date.now()) {
  const [code = '', act] = rest;
  if (!CODE.test(code)) return json({ error: 'bad code' }, request, 400);
  if (!env.TODO_CODE || !safeEqual(code, env.TODO_CODE)) return json({ error: 'unknown code' }, request, 404);
  if (rest.length > 2 || (act !== undefined && act !== 'off')) return json({ error: 'not found' }, request, 404);
  if (!ready(env)) return json({ error: 'not set up' }, request, 503);
  if (request.method === 'GET' && !act) return json({ at: AT, key: env.VAPID_PUBLIC_KEY }, request);
  if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
  const text = await request.text();
  let body = null;
  try { body = text.length < MAX_BODY ? JSON.parse(text) : null; } catch (e) { /* answered below */ }
  if (act === 'off') {
    if (!body || typeof body.endpoint !== 'string') return json({ error: 'endpoint' }, request, 400);
    const subs = await readSubs(env), left = subs.filter((s) => s.endpoint !== body.endpoint);
    if (left.length !== subs.length) await writeSubs(env, left);
    return json({ ok: true }, request);
  }
  const sub = cleanSub(body && body.sub);
  if (!sub) return json({ error: 'sub' }, request, 400);
  const subs = await readSubs(env);
  if (!subs.some((s) => JSON.stringify(s) === JSON.stringify(sub))) await writeSubs(env, [sub, ...subs.filter((s) => s.endpoint !== sub.endpoint)].slice(0, MAX_SUBS));
  if (!body.hello) return json({ ok: true }, request);
  return json({ ok: true, sent: (await send(env, sub, await words(env, now))) === 'sent' }, request);
}
