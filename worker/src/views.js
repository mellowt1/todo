/* Views: which screens and sheets get opened, counted per day, so the next review of the apps is
 * one query instead of guesswork. Names only ("today", "sheet:edit"), never what is on them.
 *
 *   POST /api/views/:code  <- { app, who?, days: { "YYYY-MM-DD": { <view>: n } } }  -> { ok, stored, dropped }
 *   GET  /api/views/:code?days=28                                                    -> usage(), below
 *
 * The phone counts on its own and sends one small batch when the app is hidden (navigator.sendBeacon,
 * a text/plain body, so no preflight). The code is the to-do's (TODO_CODE), as for Lift, Door and
 * Morning; Kitchen's own code (KITCHEN_CODE) may send for app "kitchen" only. Only a phone that
 * knows a code sends anything, so circle members on Feeling and the brother on Runway are never counted.
 *
 * Caps, so a stuck loop on a phone cannot fill the table: a day is at most 8 days back (or 1 ahead,
 * for time zones), at most MAX_VIEWS different names per app and person a day, a count at most
 * MAX_N per row. What is over a cap is dropped and counted in `dropped`.
 *
 * D1: views (day, app, view, who, n), one row per day, app, name and person (migrations/0017_views.sql). */

import { safeEqual, CODE } from './todo.js';
import { local, addDays } from './morning.js';

export const APPS = ['todo', 'morning', 'lift', 'kitchen', 'feeling', 'door', 'day', 'runway'];
export const MAX_VIEWS = 60;     // different names per app, person and day
export const MAX_N = 2000;       // one row's count
export const BACK_DAYS = 8;
const VIEW = /^[a-z0-9][a-z0-9:._-]{0,39}$/;
const WHO = /^[a-z]{0,12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROWS_PER_INSERT = 20;      // 5 parameters a row, D1 binds at most 100

/* Pure: a body in, { app, who, rows: [[day, view, n]], dropped } or { error }. `today` is Amsterdam's. */
export function cleanViews(body, today) {
  if (!body || typeof body !== 'object') return { error: 'send { app, days }' };
  const app = typeof body.app === 'string' ? body.app : '';
  if (!APPS.includes(app)) return { error: 'app: one of ' + APPS.join(', ') };
  const who = typeof body.who === 'string' ? body.who.trim().toLowerCase() : '';
  if (!WHO.test(who)) return { error: 'who: up to 12 letters' };
  if (!body.days || typeof body.days !== 'object' || Array.isArray(body.days)) return { error: 'days: { "YYYY-MM-DD": { view: n } }' };
  const first = addDays(today, -BACK_DAYS), last = addDays(today, 1);
  const rows = [];
  let dropped = 0;
  for (const [day, views] of Object.entries(body.days).slice(0, BACK_DAYS + 2)) {
    const named = views && typeof views === 'object' && !Array.isArray(views) ? Object.entries(views) : [];
    if (!DATE.test(day) || day < first || day > last) { dropped += named.length; continue; }
    let kept = 0;
    for (const [view, raw] of named) {
      const n = Math.min(Math.floor(Number(raw)), MAX_N);
      if (!VIEW.test(view) || !(n >= 1) || kept >= MAX_VIEWS) { dropped++; continue; }
      rows.push([day, view, n]);
      kept++;
    }
  }
  return { app, who, rows, dropped };
}

/* Pure: D1 rows { app, day, view, n } in, the usage per app: on how many days it was opened, its
 * total, and its views most used first. */
export function usage(rows, days) {
  const apps = {};
  for (const r of rows) {
    const a = apps[r.app] || (apps[r.app] = { days: new Set(), total: 0, views: {} });
    const n = Number(r.n) || 0;
    a.days.add(r.day);
    a.total += n;
    a.views[r.view] = (a.views[r.view] || 0) + n;
  }
  const out = {};
  for (const app of Object.keys(apps).sort()) {
    const a = apps[app];
    out[app] = { days: a.days.size, total: a.total, views: Object.entries(a.views).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])) };
  }
  return { days, apps: out };
}

export async function readUsage(env, days, now = Date.now()) {
  if (!env.HUB_DB) throw new Error('not configured');
  const from = addDays(local(now).date, -(days - 1));
  const { results } = await env.HUB_DB.prepare('SELECT app, day, view, SUM(n) AS n FROM views WHERE day >= ? GROUP BY app, day, view').bind(from).all();
  return usage(results || [], days);
}

async function store(env, { app, who, rows }) {
  if (!rows.length) return { stored: 0, dropped: 0 };
  const days = [...new Set(rows.map((r) => r[0]))];
  const { results } = await env.HUB_DB.prepare(`SELECT day, view FROM views WHERE app = ? AND who = ? AND day IN (${days.map(() => '?').join(', ')})`).bind(app, who, ...days).all();
  const have = {};
  for (const r of results || []) (have[r.day] || (have[r.day] = new Set())).add(r.view);
  const keep = [];
  let dropped = 0;
  for (const [day, view, n] of rows) {
    const set = have[day] || (have[day] = new Set());
    if (!set.has(view) && set.size >= MAX_VIEWS) { dropped++; continue; }
    set.add(view);
    keep.push([day, view, n]);
  }
  for (let i = 0; i < keep.length; i += ROWS_PER_INSERT) {
    const part = keep.slice(i, i + ROWS_PER_INSERT);
    await env.HUB_DB.prepare(`INSERT INTO views (day, app, view, who, n) VALUES ${part.map(() => '(?, ?, ?, ?, ?)').join(', ')}
      ON CONFLICT (day, app, view, who) DO UPDATE SET n = MIN(views.n + excluded.n, ${MAX_N})`)
      .bind(...part.flatMap(([day, view, n]) => [day, app, view, who, n])).run();
  }
  return { stored: keep.length, dropped };
}

export async function handleViews(request, env, rest, json, now = Date.now()) {
  const code = rest[0] || '';
  if (rest.length !== 1 || !CODE.test(code)) return json({ error: 'not found' }, request, 404);
  const isTodo = !!env.TODO_CODE && safeEqual(code, env.TODO_CODE);
  const isKitchen = !isTodo && !!env.KITCHEN_CODE && safeEqual(code, env.KITCHEN_CODE);
  if (!isTodo && !isKitchen) return json({ error: 'unknown code' }, request, 404);
  if (!env.HUB_DB) return json({ error: 'not configured' }, request, 503);
  if (request.method === 'GET') {
    if (!isTodo) return json({ error: 'unknown code' }, request, 404);
    const days = Math.min(Math.max(Math.floor(Number(new URL(request.url).searchParams.get('days'))) || 7, 1), 90);
    return json(await readUsage(env, days, now), request);
  }
  if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
  const text = await request.text();
  if (text.length > 16384) return json({ error: 'too big' }, request, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'not JSON' }, request, 400); }
  const c = cleanViews(body, local(now).date);
  if (c.error) return json({ error: c.error }, request, 400);
  if (isKitchen && c.app !== 'kitchen') return json({ error: 'unknown code' }, request, 404);
  const r = await store(env, c);
  return json({ ok: true, stored: r.stored, dropped: c.dropped + r.dropped }, request);
}
