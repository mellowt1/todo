/* The Morning Screen module: everything the page shows, in one answer.
 *
 *   GET  /api/morning/:code        -> { now, todos, calendar, fixed, weather, arsenal, bins, birthdays, rotas, news, kitchen, projects, german, repos, intake, events, status, dinner, links, week }
 *                                     kitchen: { tonight, mixToday, pizzaOn, planWeek? }, see kitchenBlock
 *   POST /api/morning/:code/parked <- { id, action: "today" | "done" | "drop" | "undo" } -> { ok, projects }
 *   POST /api/morning/:code/week   <- { id, action }  the Week view's buttons (src/week.js)
 *
 * Blocks and routes that live in other files (week) come in through `more` from worker.js,
 * so this file never imports them and no import goes round in a circle.
 *   POST /api/morning/calendar     Authorization: Bearer <CALENDAR_PUSH_TOKEN>
 *                                  <- { sent, events: [{ title, start, end, allDay, location }] }
 *                                  -> { ok: true, count }
 *
 * Every block is loaded on its own. A block that fails answers { error: "..." } in its
 * slot and the others still arrive. Times are Europe/Amsterdam unless they carry an offset.
 *
 * HUB_KV keys:
 *   morning:calendar     the last push from Odysseus, { sent, received, events }
 *   morning:projects     projects and parked items, { updated, projects, parked }, set
 *                        with POST /api/admin/morning/projects (ADMIN_TOKEN); parked things carry { id, since }
 *   morning:parked-done  what the page's Parked buttons took off, newest first, so pushes never bring it back
 *   cache:weather        Open-Meteo, 15 minutes
 *   cache:arsenal        ESPN, 1 hour
 *   cache:bins:<hash>    Den Haag huisvuilkalender, 12 hours
 *   cache:news           NOS headlines, 30 minutes
 * Cached entries are { at, data }. If a source fails, the last good copy is used for a
 * while (see STALE), so one bad minute at ESPN does not blank the block.
 *
 * Secrets (never in this repo): TODO_CODE, CALENDAR_PUSH_TOKEN, FIXED_EVENTS, BIN_ADDRESS, BIRTHDAYS, ROTAS.
 * The kitchen block is read inside the Worker with KITCHEN_CODE; that code never leaves it.
 */

import { CODE, safeEqual, bearer, TASK_SKILLS } from './todo.js';
import { kitchen } from './kitchen-store.js';
import { tonightView, isoWeek, WEEKDAYS as KITCHEN_DAYS } from './kitchen.js';
import { germanBlock } from './german.js';
import { eventsBlock } from './events.js';
import { dinnerBlock } from './dinner.js';
import { maskSecrets } from './mask.js';

export const TZ = 'Europe/Amsterdam';
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// The direction of the ride to work, in degrees (0 north, 90 east). Unset means the
// page never says headwind or tailwind, only the wind's strength and direction.
// Set it, for example to 60 for a ride heading north east, and redeploy.
export const WORK_BEARING = null;

export const RIDES = [
  { time: '08:00', label: 'to work', leg: 'in' },
  { time: '17:30', label: 'home', leg: 'home' },
];

const TTL = { weather: 15 * MIN, arsenal: HOUR, bins: 12 * HOUR, news: 30 * MIN };
const STALE = { weather: 3 * HOUR, arsenal: DAY, bins: 7 * DAY, news: 6 * HOUR };
const KEEP_SECONDS = 8 * 24 * 3600; // KV expiry for cache entries
const FETCH_MS = 6000;

export const CAL_KEY = 'morning:calendar';
export const MAX_EVENTS = 500;
export const MAX_TITLE = 200;
export const MAX_PLACE = 200;
export const MAX_CAL_BODY = 200 * 1024;

/* ---------- Time in Amsterdam ---------- */

const fmts = new Map();
function fmt(tz) {
  if (!fmts.has(tz)) {
    fmts.set(tz, new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }));
  }
  return fmts.get(tz);
}

/* { date: 'YYYY-MM-DD', time: 'HH:MM', minutes, weekday (0 Sunday), offset (ms) } */
export function local(ms, tz = TZ) {
  const p = {};
  for (const { type, value } of fmt(tz).formatToParts(new Date(ms))) p[type] = value;
  const hour = p.hour === '24' ? '00' : p.hour;
  const date = `${p.year}-${p.month}-${p.day}`;
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +hour, +p.minute, +p.second);
  return {
    date,
    time: `${hour}:${p.minute}`,
    minutes: +hour * 60 + +p.minute,
    weekday: new Date(date + 'T12:00:00Z').getUTCDay(),
    offset: asUtc - Math.floor(ms / 1000) * 1000,
  };
}

/* A wall clock time in Amsterdam to ms since epoch, correct across the DST switch. */
export function zoned(date, time = '00:00', tz = TZ) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let ms = guess - local(guess, tz).offset;
  const off = local(ms, tz).offset;
  if (guess - off !== ms) ms = guess - off;
  return ms;
}

export function isoLocal(ms, tz = TZ) {
  const l = local(ms, tz);
  const o = l.offset / MIN;
  const sign = o < 0 ? '-' : '+';
  const a = Math.abs(o);
  return `${l.date}T${l.time}:00${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export function validDay(s) {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

function validIso(s) {
  return typeof s === 'string' && ISO_RE.test(s) && Number.isFinite(Date.parse(s)) && validDay(s.slice(0, 10));
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/* ---------- Small helpers ---------- */

const clean = (v) => String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

async function getJson(url) {
  const r = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'paul-hub morning screen' },
    signal: AbortSignal.timeout(FETCH_MS),
  });
  if (!r.ok) throw new Error('status ' + r.status);
  return r.json();
}

/* Read through the HUB_KV cache. Returns the fresh or cached data, or throws. */
export async function cached(env, key, ttl, stale, now, load) {
  let hit = null;
  try { hit = await env.HUB_KV.get(key, 'json'); } catch (e) { hit = null; }
  if (hit && typeof hit.at === 'number' && now - hit.at < ttl) return hit.data;
  let data;
  try {
    data = await load();
  } catch (e) {
    if (hit && typeof hit.at === 'number' && now - hit.at < stale) return hit.data;
    throw e;
  }
  try { await env.HUB_KV.put(key, JSON.stringify({ at: now, data }), { expirationTtl: KEEP_SECONDS }); } catch (e) { /* cache is optional */ }
  return data;
}

/* ---------- To-dos: open items in Today, and yesterday's wins ---------- */

export const WINS_SHOWN = 5;

export async function todosBlock(env, now = Date.now()) {
  const stub = env.TODO_LIST.get(env.TODO_LIST.idFromName('todo:' + env.TODO_CODE));
  const r = await stub.fetch('https://list/read');
  const d = await r.json();
  if (!Array.isArray(d.items)) throw new Error('no items');
  const items = d.items
    .filter((i) => !i.done && i.section === 'today')
    .sort((a, b) => b.pos - a.pos)
    // The skill a task trains (Tidy's pick, 2026-11-04) rides along: Morning shows its icon as the bullet.
    .map((i) => ({ text: maskSecrets(i.text), ...(TASK_SKILLS.includes(i.skill) ? { skill: i.skill } : {}) }));
  // Everything ticked off yesterday (Amsterdam), in any section, newest first. Read only.
  const yesterday = addDays(local(now).date, -1);
  const won = d.items
    .filter((i) => i.done && Number.isFinite(i.doneAt) && local(i.doneAt).date === yesterday)
    .sort((a, b) => b.doneAt - a.doneAt);
  // Ticked off today, for the progress bar and the struck-through rows on Morning.
  const today = local(now).date;
  const doneToday = d.items
    .filter((i) => i.done && Number.isFinite(i.doneAt) && local(i.doneAt).date === today)
    .sort((a, b) => b.doneAt - a.doneAt);
  return {
    items,
    updated: d.updated || null,
    doneToday: { count: doneToday.length, items: doneToday.slice(0, WINS_SHOWN).map((i) => maskSecrets(i.text)) },
    // "This week" (2026-10-21): how many flagged tasks are still open, for one line under Today.
    week: { left: d.items.filter((i) => !i.done && i.week === true).length },
    yesterday: { count: won.length, items: won.slice(0, WINS_SHOWN).map((i) => maskSecrets(i.text)) },
  };
}

/* ---------- Calendar: pushed by Odysseus ---------- */

/* Validate a push. Returns { doc } or { error }. Nothing outside the contract is kept. */
export function cleanCalendar(body, now = Date.now()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'body must be an object' };
  if (!validIso(body.sent)) return { error: 'sent must be an ISO time with offset' };
  if (!Array.isArray(body.events)) return { error: 'events must be a list' };
  if (body.events.length > MAX_EVENTS) return { error: `at most ${MAX_EVENTS} events` };
  const events = [];
  for (let i = 0; i < body.events.length; i++) {
    const e = body.events[i];
    const bad = (why) => ({ error: `event ${i}: ${why}` });
    if (!e || typeof e !== 'object') return bad('not an object');
    if (typeof e.title !== 'string') return bad('title must be text');
    const title = clean(e.title);
    if (title.length > MAX_TITLE) return bad(`title over ${MAX_TITLE} characters`);
    if (typeof e.allDay !== 'boolean') return bad('allDay must be true or false');
    let s, en;
    if (e.allDay) {
      if (!validDay(e.start) || !validDay(e.end)) return bad('all day start and end must be YYYY-MM-DD');
      if (e.end < e.start) return bad('end before start');
    } else {
      if (!validIso(e.start) || !validIso(e.end)) return bad('start and end must be ISO times with offset');
      s = Date.parse(e.start);
      en = Date.parse(e.end);
      if (en < s) return bad('end before start');
    }
    if (e.location !== undefined && e.location !== null && typeof e.location !== 'string') return bad('location must be text');
    const location = e.location ? clean(e.location).slice(0, MAX_PLACE) : '';
    events.push({ title, start: e.start, end: e.end, allDay: e.allDay, location });
  }
  return { doc: { sent: body.sent, received: new Date(now).toISOString(), events } };
}

/* Start and end of an event in ms. All day ends are exclusive (the day after), as in
 * iCalendar; an all day event whose end equals its start is taken as one day. */
export function eventSpan(e) {
  if (e.allDay) {
    const end = e.end > e.start ? e.end : addDays(e.start, 1);
    return [zoned(e.start), zoned(end)];
  }
  return [Date.parse(e.start), Date.parse(e.end)];
}

/* Today and the next six days: from now until midnight at the start of day eight. */
export function windowEnd(now) {
  return zoned(addDays(local(now).date, 7));
}

export function inWindow(events, now) {
  const to = windowEnd(now);
  return events
    .map((e) => [e, eventSpan(e)])
    .filter(([, [s, en]]) => (en > now || (en === s && s >= now)) && s < to)
    .sort((a, b) => a[1][0] - b[1][0])
    .map(([e]) => e);
}

export async function calendarBlock(env, now) {
  const doc = await env.HUB_KV.get(CAL_KEY, 'json');
  if (!doc) return { events: [], sent: null, stale: true };
  const received = Date.parse(doc.received);
  return {
    events: inWindow(doc.events || [], now),
    sent: doc.sent,
    stale: !Number.isFinite(received) || now - received > HOUR,
  };
}

async function pushCalendar(request, env, json) {
  if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
  if (!env.CALENDAR_PUSH_TOKEN || !safeEqual(bearer(request), env.CALENDAR_PUSH_TOKEN)) {
    return json({ error: 'token required' }, request, 401);
  }
  const len = Number(request.headers.get('Content-Length') || 0);
  if (len > MAX_CAL_BODY) return json({ error: 'too large' }, request, 413);
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_CAL_BODY) return json({ error: 'too large' }, request, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch (e) {
    return json({ error: 'bad json' }, request, 400);
  }
  const out = cleanCalendar(body);
  if (out.error) return json({ error: out.error }, request, 400);
  await env.HUB_KV.put(CAL_KEY, JSON.stringify(out.doc));
  return json({ ok: true, count: out.doc.events.length }, request);
}

/* ---------- Fixed events and countdowns, from the FIXED_EVENTS secret ---------- */

/* Tolerant: a missing or broken secret, or a broken entry, is skipped, never an error. */
export function parseFixed(raw) {
  let cfg = raw;
  if (typeof raw === 'string') {
    try { cfg = JSON.parse(raw); } catch (e) { cfg = null; }
  }
  const out = { events: [], countdowns: [] };
  if (!cfg || typeof cfg !== 'object') return out;
  for (const e of Array.isArray(cfg.events) ? cfg.events : []) {
    if (!e || typeof e.title !== 'string' || !clean(e.title) || !validDay(e.date)) continue;
    if (e.start !== undefined && !TIME_RE.test(e.start)) continue;
    if (e.end !== undefined && (!TIME_RE.test(e.end) || e.start === undefined)) continue;
    if (e.until !== undefined && !validDay(e.until)) continue;
    out.events.push({
      title: clean(e.title).slice(0, MAX_TITLE),
      date: e.date,
      start: e.start,
      end: e.end,
      weekly: e.repeat === 'weekly',
      until: e.until,
      location: typeof e.location === 'string' ? clean(e.location).slice(0, MAX_PLACE) : '',
    });
  }
  for (const c of Array.isArray(cfg.countdowns) ? cfg.countdowns : []) {
    if (!c || typeof c.what !== 'string' || !clean(c.what) || !validDay(c.date)) continue;
    out.countdowns.push({ what: clean(c.what).slice(0, MAX_TITLE), date: c.date });
  }
  return out;
}

export function fixedBlock(raw, now) {
  const cfg = parseFixed(raw);
  const today = local(now).date;
  const last = addDays(today, 6);
  const events = [];
  for (const e of cfg.events) {
    const dates = [];
    if (e.weekly) {
      const stop = e.until && e.until < last ? e.until : last;
      let d = e.date;
      if (d < today) d = addDays(d, Math.ceil(daysBetween(d, today) / 7) * 7);
      for (; d <= stop; d = addDays(d, 7)) dates.push(d);
    } else if (e.date >= today && e.date <= last) {
      dates.push(e.date);
    }
    for (const d of dates) {
      let ev;
      if (!e.start) {
        ev = { title: e.title, start: d, end: addDays(d, 1), allDay: true, location: e.location };
      } else {
        const s = zoned(d, e.start);
        let en = e.end ? zoned(d, e.end) : s + HOUR;
        if (en <= s) en = zoned(addDays(d, 1), e.end);
        ev = { title: e.title, start: isoLocal(s), end: isoLocal(en), allDay: false, location: e.location };
      }
      events.push(ev);
    }
  }
  const countdowns = cfg.countdowns
    .map((c) => ({ what: c.what, date: c.date, days: daysBetween(today, c.date) }))
    .filter((c) => c.days >= 0)
    .sort((a, b) => a.days - b.days);
  return { events: inWindow(events, now), countdowns };
}

/* ---------- Bike weather: Open-Meteo ---------- */

export const WEATHER_URL = 'https://api.open-meteo.com/v1/forecast?latitude=52.08&longitude=4.30'
  + '&timezone=Europe%2FAmsterdam'
  + '&hourly=temperature_2m,precipitation_probability,precipitation,wind_speed_10m,wind_gusts_10m,wind_direction_10m'
  + '&minutely_15=precipitation&forecast_minutely_15=24'
  + '&daily=sunrise,sunset&forecast_days=5';

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const compass = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

const angle = (a, b) => {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
};

/* Wind comes FROM windDeg. Heading into it is a headwind. */
export function relativeWind(windDeg, bearing, speed) {
  if (bearing === null || bearing === undefined || speed < 10) return null;
  if (angle(windDeg, bearing) <= 45) return 'headwind';
  if (angle(windDeg, bearing + 180) <= 45) return 'tailwind';
  return null;
}

/* The ride day: today on a weekday until 17:30, otherwise the next weekday. */
export function rideDay(now) {
  const l = local(now);
  let d = l.date;
  let wd = l.weekday;
  if (wd >= 1 && wd <= 5 && l.minutes <= 17 * 60 + 30) return d;
  do {
    d = addDays(d, 1);
    wd = (wd + 1) % 7;
  } while (wd === 0 || wd === 6);
  return d;
}

/* Keep only what the block needs, so the cache stays small. */
export function trimWeather(raw) {
  const h = raw && raw.hourly;
  const m = raw && raw.minutely_15;
  const d = raw && raw.daily;
  if (!h || !Array.isArray(h.time) || !m || !Array.isArray(m.time) || !d || !Array.isArray(d.time)) throw new Error('bad weather');
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, o[k]]));
  return {
    hourly: pick(h, ['time', 'temperature_2m', 'precipitation_probability', 'precipitation', 'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m']),
    minutely_15: pick(m, ['time', 'precipitation']),
    daily: pick(d, ['time', 'sunrise', 'sunset']),
  };
}

const pad = (n) => String(n).padStart(2, '0');

/* One ride from the hourly forecast. Temperature and wind are read at the ride's time
 * (between two hours, halfway); rain is the hour the ride falls in, which Open-Meteo
 * files under the hour it ends. */
export function rideForecast(w, day, ride, now, bearing) {
  const h = w.hourly;
  const idx = (t) => h.time.indexOf(t);
  const [hh, mm] = ride.time.split(':').map(Number);
  const i0 = idx(`${day}T${pad(hh)}:00`);
  if (i0 < 0) throw new Error('no forecast for ' + day);
  const i1 = Math.min(i0 + 1, h.time.length - 1);
  const f = mm / 60;
  const lerp = (k) => {
    const a = h[k][i0];
    const b = h[k][i1];
    if (typeof a !== 'number') throw new Error('missing ' + k);
    return typeof b === 'number' ? a + (b - a) * f : a;
  };
  const rad = (x) => (x * Math.PI) / 180;
  const d0 = h.wind_direction_10m[i0];
  const d1 = typeof h.wind_direction_10m[i1] === 'number' ? h.wind_direction_10m[i1] : d0;
  const x = Math.cos(rad(d0)) * (1 - f) + Math.cos(rad(d1)) * f;
  const y = Math.sin(rad(d0)) * (1 - f) + Math.sin(rad(d1)) * f;
  const dir = Math.round(((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
  const legBearing = bearing === null || bearing === undefined ? null : ride.leg === 'in' ? bearing : (bearing + 180) % 360;
  const wind = Math.round(lerp('wind_speed_10m'));
  const startMs = zoned(day, ride.time);
  return {
    time: ride.time,
    label: ride.label,
    leg: ride.leg,
    temp: Math.round(lerp('temperature_2m')),
    rainProb: Math.round(h.precipitation_probability[i1] ?? h.precipitation_probability[i0] ?? 0),
    rainMm: Math.round((h.precipitation[i1] ?? h.precipitation[i0] ?? 0) * 10) / 10,
    wind,
    gusts: Math.round(lerp('wind_gusts_10m')),
    dir,
    compass: compass(dir),
    relative: relativeWind(dir, legBearing, wind),
    past: now > startMs + 30 * MIN,
    startMs,
  };
}

const WET = 0.1; // mm in 15 minutes

/* The next two hours as eight 15 minute slots. Open-Meteo files each slot under the
 * time it ends; here each slot is labelled with the time it starts. */
export function rainSlots(w, now) {
  const m = w.minutely_15;
  const out = [];
  for (let i = 0; i < m.time.length && out.length < 8; i++) {
    const [date, time] = m.time[i].split('T');
    const endMs = zoned(date, time);
    if (endMs <= now) continue;
    const startMs = endMs - 15 * MIN;
    out.push({ time: local(startMs).time, mm: Math.round((m.precipitation[i] || 0) * 10) / 10, startMs, endMs });
  }
  return out;
}

export function rainLine(slots) {
  if (!slots.length) return '';
  const wet = slots.map((s) => s.mm >= WET);
  const first = wet.indexOf(true);
  if (first < 0) return 'Dry for the next 2 hours';
  let end = first;
  while (end + 1 < slots.length && wet[end + 1]) end++;
  const closes = end + 1 < slots.length;
  const until = local(slots[end].endMs).time;
  if (first === 0) return closes ? `Rain until ${until}` : 'Rain for the next 2 hours';
  return closes ? `Rain from ${slots[first].time} to ${until}` : `Dry until ${slots[first].time}`;
}

const rainClass = (r) => (r.rainProb >= 50 || r.rainMm >= 0.5 ? 'rain' : r.rainProb >= 25 || r.rainMm >= 0.1 ? 'showers' : 'dry');
const RAIN_WORD = { dry: 'dry', showers: 'showers possible', rain: 'rain' };
const isWindy = (r) => r.gusts >= 45 || r.wind >= 28;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/* One plain line for the rides still to come on the ride day. */
export function verdict(rides, slots, now, dayName) {
  const left = rides.filter((r) => !r.past);
  if (!left.length) return '';
  const cls = left.map(rainClass);
  const later = dayName !== 'today';
  const suffix = dayName === 'tomorrow' ? ' tomorrow' : later ? ' on ' + dayName : '';
  const prefix = dayName === 'tomorrow' ? 'Tomorrow: ' : later ? dayName + ': ' : '';

  // The next ride falls inside the 15 minute forecast: trust it over the hourly one.
  const next = left[0];
  if (!later && slots.length && next.startMs - now <= 2 * HOUR) {
    const rideEnd = next.startMs + 30 * MIN;
    const i = slots.findIndex((s) => s.mm >= WET && s.endMs > next.startMs && s.startMs < rideEnd);
    if (i < 0) {
      cls[0] = 'dry';
    } else {
      let j = i;
      while (j > 0 && slots[j - 1].mm >= WET) j--;
      let k = i;
      while (k + 1 < slots.length && slots[k + 1].mm >= WET) k++;
      const stops = k + 1 < slots.length;
      if (stops && slots[k].endMs - next.startMs <= 75 * MIN) {
        const leave = local(slots[k].endMs).time;
        const head = slots[j].startMs <= now ? 'Raining now.' : `Rain around ${local(slots[j].startMs).time}.`;
        const tail = left.length > 1 && cls[1] === 'rain' ? ' Rain home too.' : '';
        return `${head} Leave at ${leave} and stay dry.${tail}`;
      }
      cls[0] = 'rain';
    }
  }

  const legName = (r) => (r.leg === 'in' ? 'going in' : 'home');
  let text;
  if (left.length === 1) {
    text = prefix ? prefix + RAIN_WORD[cls[0]] + ' ' + legName(left[0]) : cap(RAIN_WORD[cls[0]]) + ' ' + legName(left[0]);
  } else if (cls[0] === cls[1]) {
    text = cap(RAIN_WORD[cls[0]]) + ' both ways' + suffix;
  } else {
    const body = `${RAIN_WORD[cls[0]]} going in, ${RAIN_WORD[cls[1]]} home`;
    text = prefix ? prefix + body : cap(body);
  }

  const windWord = (r) => {
    const head = r.relative === 'headwind' && r.wind >= 15;
    if (isWindy(r)) return head ? 'strong headwind' : 'windy';
    return head ? 'headwind' : null;
  };
  const ww = left.map(windWord);
  if (left.length === 1) {
    if (ww[0]) text += ', ' + ww[0];
  } else if (ww[0] && ww[0] === ww[1]) {
    text += `, ${ww[0]} both ways`;
  } else {
    left.forEach((r, n) => { if (ww[n]) text += `, ${ww[n]} ${legName(r)}`; });
  }
  text += '.';
  if (Math.min(...left.map((r) => r.temp)) <= 3) text += ' Cold, gloves on.';
  return text;
}

/* The weather block from a (trimmed) Open-Meteo answer, for the moment `now`. */
export function weatherBlock(w, now, bearing = WORK_BEARING) {
  const day = rideDay(now);
  const today = local(now).date;
  const dayName = day === today ? 'today' : day === addDays(today, 1) ? 'tomorrow' : WEEKDAYS[new Date(day + 'T12:00:00Z').getUTCDay()];
  const rides = RIDES.map((r) => rideForecast(w, day, r, now, bearing));
  const slots = rainSlots(w, now);
  const sun = w.daily.time.map((date, i) => ({ date, sunrise: w.daily.sunrise[i], sunset: w.daily.sunset[i] }));
  return {
    day,
    rides: rides.map(({ startMs, leg, ...r }) => r),
    verdict: verdict(rides, slots, now, dayName),
    rain: { line: rainLine(slots), slots: slots.map(({ time, mm }) => ({ time, mm })) },
    sun,
  };
}

async function weather(env, now) {
  const w = await cached(env, 'cache:weather', TTL.weather, STALE.weather, now, async () => trimWeather(await getJson(WEATHER_URL)));
  return weatherBlock(w, now);
}

/* ---------- Arsenal: ESPN's open JSON ---------- */

export const ARSENAL = '359';
// Two hosts serve the same feed. site.api.espn.com sits behind a bot filter that refuses
// some callers (403), so site.web.api.espn.com is asked first and the other is the fallback.
const ESPN_PATH = '/apis/site/v2/sports/soccer/all/teams/359/schedule';
export const ESPN_HOSTS = ['https://site.web.api.espn.com', 'https://site.api.espn.com'];
export const ESPN_RESULTS = ESPN_HOSTS[0] + ESPN_PATH;
export const ESPN_FIXTURES = ESPN_RESULTS + '?fixture=true';

async function espn(query) {
  let err;
  for (const host of ESPN_HOSTS) {
    try { return await getJson(host + ESPN_PATH + query); } catch (e) { err = e; }
  }
  throw err;
}

const competitionName = (e) => {
  const n = (e.league && (e.league.shortName || e.league.abbreviation || e.league.name)) || '';
  return n.replace(/^(UEFA|English|FIFA)\s+/, '');
};

/* One ESPN event from Arsenal's side, or null if it does not parse. */
export function espnMatch(e) {
  const c = e && Array.isArray(e.competitions) && e.competitions[0];
  if (!c || !Array.isArray(c.competitors) || c.competitors.length !== 2) return null;
  const us = c.competitors.find((x) => x.team && String(x.team.id) === ARSENAL);
  const them = c.competitors.find((x) => x !== us);
  if (!us || !them || !them.team) return null;
  const kickoff = Date.parse(e.date);
  if (!Number.isFinite(kickoff)) return null;
  const score = (x) => {
    const v = x.score && typeof x.score === 'object' ? x.score.value : x.score;
    const n = Number(v);
    return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : n;
  };
  const shoot = (x) => (x.score && typeof x.score === 'object' && Number.isFinite(Number(x.score.shootoutScore)) ? Number(x.score.shootoutScore) : null);
  const type = (c.status && c.status.type) || {};
  return {
    opponent: them.team.shortDisplayName || them.team.displayName || 'Opponent',
    home: us.homeAway === 'home',
    competition: competitionName(e),
    kickoff: new Date(kickoff).toISOString(),
    state: type.state || (type.completed ? 'post' : 'pre'),
    completed: type.completed === true,
    us: score(us),
    them: score(them),
    usPens: shoot(us),
    themPens: shoot(them),
    won: us.winner === true,
    lost: them.winner === true,
  };
}

/* Last result and the next few fixtures. Kept in the cache; `next` is picked per request. */
export function parseArsenal(results, fixtures) {
  const done = (results && Array.isArray(results.events) ? results.events : [])
    .map(espnMatch)
    .filter((m) => m && m.completed && m.us !== null && m.them !== null)
    .sort((a, b) => Date.parse(b.kickoff) - Date.parse(a.kickoff));
  const upcoming = (fixtures && Array.isArray(fixtures.events) ? fixtures.events : [])
    .map(espnMatch)
    .filter((m) => m && !m.completed && m.state !== 'post')
    .sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff))
    .slice(0, 6);
  if (!done.length && !upcoming.length) throw new Error('no matches');
  let last = null;
  if (done[0]) {
    const m = done[0];
    let result = m.us > m.them ? 'Won' : m.us < m.them ? 'Lost' : 'Drew';
    let pens = null;
    if (result === 'Drew' && m.usPens !== null && m.themPens !== null && m.usPens !== m.themPens) {
      result = m.usPens > m.themPens ? 'Won' : 'Lost';
      pens = m.usPens + ' to ' + m.themPens;
    } else if (result === 'Drew' && (m.won || m.lost)) {
      result = m.won ? 'Won' : 'Lost';
      pens = '';
    }
    last = { opponent: m.opponent, home: m.home, competition: m.competition, kickoff: m.kickoff, us: m.us, them: m.them, result, pens };
  }
  return {
    last,
    upcoming: upcoming.map((m) => ({ opponent: m.opponent, home: m.home, competition: m.competition, kickoff: m.kickoff })),
  };
}

export function arsenalBlock(data, now) {
  // A match that kicked off less than two and a half hours ago is still "next": it is on now.
  const m = data.upcoming.find((x) => Date.parse(x.kickoff) > now - 150 * MIN);
  const next = m ? { ...m, live: Date.parse(m.kickoff) <= now } : null;
  return { next, last: data.last };
}

async function arsenal(env, now) {
  const data = await cached(env, 'cache:arsenal', TTL.arsenal, STALE.arsenal, now, async () => {
    const [r, f] = await Promise.allSettled([espn(''), espn('?fixture=true')]);
    if (r.status === 'rejected' && f.status === 'rejected') throw new Error('espn down');
    return parseArsenal(r.value, f.value);
  });
  return arsenalBlock(data, now);
}

/* ---------- Bin day: Den Haag's huisvuilkalender ---------- */

export const BINS_BASE = 'https://huisvuilkalender.denhaag.nl/rest/adressen/';
const WASTE = { GFT: 'GFT', PMD: 'PMD', Papier: 'Papier', Rest: 'Restafval', Restafval: 'Restafval', Kerstbomen: 'Kerstbomen', Grofvuil: 'Grofvuil' };

/* "1234AB 5", "1234 ab 5a", "1234AB 5 bis" -> { postcode, number, extra } */
export function parseAddress(s) {
  const m = typeof s === 'string' && s.trim().match(/^(\d{4})\s*([A-Za-z]{2})\s+(\d{1,5})\s*(.*)$/);
  if (!m) return null;
  return { postcode: m[1] + m[2].toUpperCase(), number: m[3], extra: m[4].replace(/[\s-]+/g, '').toLowerCase() };
}

function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

// The city's waste stream ids, used when the list of streams itself cannot be read.
const STREAM_IDS = { 1: 'GFT', 2: 'PMD', 3: 'Papier', 4: 'Restafval', 5: 'Kerstbomen' };

/* Stream id -> plain Dutch name, from /afvalstromen ([{ id, title, ... }]). */
export function streamNames(streams) {
  const names = { ...STREAM_IDS };
  for (const s of Array.isArray(streams) ? streams : []) {
    if (s && Number.isInteger(s.id) && typeof s.title === 'string' && clean(s.title)) names[s.id] = WASTE[s.title.trim()] || clean(s.title).slice(0, 40);
  }
  return names;
}

/* /kalender/<year> ([{ afvalstroom_id, ophaaldatum }]) -> [{ date, type }] */
export function parseBins(calendars, names) {
  const out = [];
  for (const list of calendars) {
    if (!Array.isArray(list)) throw new Error('bad bins');
    for (const c of list) {
      if (!c || !validDay(c.ophaaldatum) || !names[c.afvalstroom_id]) continue;
      out.push({ date: c.ophaaldatum, type: names[c.afvalstroom_id] });
    }
  }
  return out;
}

export function binsBlock(list, now) {
  const today = local(now).date;
  const byDate = new Map();
  for (const c of list) {
    if (c.date < today) continue;
    if (!byDate.has(c.date)) byDate.set(c.date, []);
    if (!byDate.get(c.date).includes(c.type)) byDate.get(c.date).push(c.type);
  }
  const collections = [...byDate.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .slice(0, 4)
    .map(([date, types]) => ({ date, types }));
  return { collections };
}

export async function bins(env, now) {
  const a = parseAddress(env.BIN_ADDRESS);
  if (!a) return null;
  const list = await cached(env, 'cache:bins:' + hash(a.postcode + a.number + a.extra), TTL.bins, STALE.bins, now, async () => {
    const found = await getJson(BINS_BASE + encodeURIComponent(`${a.postcode}-${a.number}`));
    if (!Array.isArray(found) || !found.length) throw new Error('address not found');
    const pick = found.find((x) => ((x.huisletter || '') + (x.huisnummerToevoeging || '')).toLowerCase() === a.extra) || found[0];
    if (!pick.bagId || !/^\d{1,20}$/.test(String(pick.bagId))) throw new Error('no bag id');
    const base = BINS_BASE + pick.bagId;
    // This year's calendar, and next year's too in December.
    const year = Number(local(now).date.slice(0, 4));
    const years = local(now).date.slice(5, 7) === '12' ? [year, year + 1] : [year];
    const [streams, ...cals] = await Promise.allSettled([getJson(base + '/afvalstromen'), ...years.map((y) => getJson(`${base}/kalender/${y}`))]);
    if (cals[0].status === 'rejected') throw new Error('no calendar');
    const names = streamNames(streams.status === 'fulfilled' ? streams.value : null);
    return parseBins(cals.filter((c) => c.status === 'fulfilled').map((c) => c.value), names);
  });
  return binsBlock(list, now);
}

/* ---------- Birthdays, from the BIRTHDAYS secret ---------- */

export const BIRTHDAY_DAYS = 14;

/* [{ name, date: "MM-DD" | "YYYY-MM-DD" }]. Tolerant: a missing or broken secret, or a
 * broken entry, is skipped, never an error. */
export function parseBirthdays(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw); } catch (e) { list = null; }
  }
  const out = [];
  for (const b of Array.isArray(list) ? list : []) {
    if (!b || typeof b.name !== 'string' || !clean(b.name) || typeof b.date !== 'string') continue;
    const m = b.date.match(/^(?:(\d{4})-)?(\d{2})-(\d{2})$/);
    if (!m) continue;
    const year = m[1] ? Number(m[1]) : null;
    // Any real date, 29 February included; with a year, it must exist in that year.
    if (!validDay(`${m[1] || '2000'}-${m[2]}-${m[3]}`)) continue;
    out.push({ name: clean(b.name).slice(0, 60), year, month: m[2], day: m[3] });
  }
  return out;
}

/* Birthdays today and in the next 14 days, with the age they turn when the year is known.
 * 29 February counts on 28 February in other years. */
export function birthdaysBlock(raw, now) {
  const today = local(now).date;
  const thisYear = Number(today.slice(0, 4));
  const on = (y, b) => (validDay(`${y}-${b.month}-${b.day}`) ? `${y}-${b.month}-${b.day}` : `${y}-02-28`);
  const birthdays = [];
  for (const b of parseBirthdays(raw)) {
    let date = on(thisYear, b);
    if (date < today) date = on(thisYear + 1, b);
    const days = daysBetween(today, date);
    if (days > BIRTHDAY_DAYS) continue;
    const age = b.year ? Number(date.slice(0, 4)) - b.year : null;
    birthdays.push({ name: b.name, date, days, age: age !== null && age > 0 && age < 130 ? age : null });
  }
  birthdays.sort((a, b) => a.days - b.days || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { birthdays };
}

/* ---------- Rotas (whose turn it is), from the ROTAS secret ---------- */

/* [{ what, from: "YYYY-MM-DD", every: days, days: length of a turn, turns: [who, ...] }].
 * The first turn starts on from, the next one every days later, and the turns go round.
 * Tolerant: a missing or broken secret, or a broken entry, is skipped, never an error. */
export function parseRotas(raw) {
  let list = raw;
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw); } catch (e) { list = null; }
  }
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r.what !== 'string' || !clean(r.what) || !validDay(r.from)) continue;
    const every = Number.isInteger(r.every) && r.every > 0 && r.every <= 366 ? r.every : 7;
    const length = Number.isInteger(r.days) && r.days > 0 && r.days <= every ? r.days : 1;
    const turns = (Array.isArray(r.turns) ? r.turns : []).filter((t) => typeof t === 'string' && clean(t)).map((t) => clean(t).slice(0, 60));
    if (!turns.length) continue;
    out.push({ what: clean(r.what).slice(0, MAX_TITLE), from: r.from, every, length, turns });
  }
  return out;
}

/* The turn on now, or the next one: { what, date, end, days, who, then }. days is 0 or less
 * while the turn is on (its first day is date, its last is end). */
export function rotasBlock(raw, now) {
  const today = local(now).date;
  const rotas = [];
  for (const r of parseRotas(raw)) {
    let n = Math.max(0, Math.floor(daysBetween(r.from, today) / r.every));
    if (daysBetween(addDays(r.from, n * r.every + r.length - 1), today) > 0) n++;
    const date = addDays(r.from, n * r.every);
    rotas.push({
      what: r.what,
      date,
      end: addDays(date, r.length - 1),
      days: daysBetween(today, date),
      who: r.turns[n % r.turns.length],
      then: r.turns[(n + 1) % r.turns.length],
    });
  }
  return { rotas };
}

/* ---------- News: NOS headlines ---------- */

export const NEWS_URL = 'https://feeds.nos.nl/nosnieuwsalgemeen';
export const NEWS_SHOWN = 3;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

function tag(xml, name) {
  const re = new RegExp('<' + name + '\\b[^>]*>\\s*(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))\\s*</' + name + '>', 'i');
  const m = xml.match(re);
  if (!m) return '';
  return m[1] !== undefined ? m[1] : decode(m[2] || '');
}

/* The first items of an RSS feed as [{ title, link }]. Only https links on nos.nl are kept.
 * A spaced dash in a title becomes a colon, to match the page's no dash style. */
export function parseNews(xml) {
  if (typeof xml !== 'string' || !/<rss\b|<channel\b/i.test(xml)) throw new Error('not rss');
  const items = [];
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const title = clean(tag(m[1], 'title').replace(/<[^>]*>/g, ' '))
      .replace(/\s+[–—-]\s+/g, ': ')
      .replace(/[–—]/g, ', ')
      .slice(0, 200);
    let url;
    try { url = new URL(clean(tag(m[1], 'link'))); } catch (e) { continue; }
    if (!title || url.protocol !== 'https:' || !/(^|\.)nos\.nl$/.test(url.hostname)) continue;
    items.push({ title, link: url.href });
    if (items.length === NEWS_SHOWN) break;
  }
  if (!items.length) throw new Error('no items');
  return { items };
}

async function news(env, now) {
  return cached(env, 'cache:news', TTL.news, STALE.news, now, async () => {
    const r = await fetch(NEWS_URL, {
      headers: { Accept: 'application/rss+xml, application/xml, text/xml', 'User-Agent': 'paul-hub morning screen' },
      signal: AbortSignal.timeout(FETCH_MS),
    });
    if (!r.ok) throw new Error('status ' + r.status);
    return parseNews(await r.text());
  });
}

/* ---------- Projects: what is pending, set by Claude Code through the admin route ---------- */

export const PROJECTS_KEY = 'morning:projects';
export const PROJECT_STATUS = ['active', 'waiting', 'live', 'next', 'parked'];
export const MAX_PROJECTS = 20;
export const MAX_PARKED = 30;
const MAX_LINE = 240;

export const PARKED_DONE_KEY = 'morning:parked-done';
export const PARKED_ACTIONS = ['today', 'done', 'drop'];
const MAX_RESOLVED = 100;
const PID = /^[a-z0-9]{6,32}$/;

/* Validate a projects push. Returns { doc } or { error }.
 *   { projects: [{ name, status, next, id?, since? }], parked: [{ text, from, id?, since? }] }
 * status is one of PROJECT_STATUS; next and from may be left out. id and since are kept
 * when they are well formed; mergeProjects fills them in for everything parked. */
export function cleanProjects(body, now = Date.now()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'body must be an object' };
  if (!Array.isArray(body.projects)) return { error: 'projects must be a list' };
  const parkedIn = body.parked === undefined ? [] : body.parked;
  if (!Array.isArray(parkedIn)) return { error: 'parked must be a list' };
  if (body.projects.length > MAX_PROJECTS) return { error: `at most ${MAX_PROJECTS} projects` };
  if (parkedIn.length > MAX_PARKED) return { error: `at most ${MAX_PARKED} parked items` };
  const text = (v, max) => (typeof v === 'string' ? clean(v).slice(0, max) : '');
  const projects = [];
  for (let i = 0; i < body.projects.length; i++) {
    const p = body.projects[i];
    if (!p || typeof p !== 'object') return { error: `project ${i}: not an object` };
    const name = text(p.name, 80);
    if (!name) return { error: `project ${i}: name is required` };
    if (!PROJECT_STATUS.includes(p.status)) return { error: `project ${i}: status must be one of ${PROJECT_STATUS.join(', ')}` };
    if (p.next !== undefined && typeof p.next !== 'string') return { error: `project ${i}: next must be text` };
    projects.push(withKeys({ name, status: p.status, next: text(p.next, MAX_LINE) }, p));
  }
  const parked = [];
  for (let i = 0; i < parkedIn.length; i++) {
    const p = typeof parkedIn[i] === 'string' ? { text: parkedIn[i] } : parkedIn[i];
    if (!p || typeof p !== 'object') return { error: `parked ${i}: not an object` };
    const t = text(p.text, MAX_LINE);
    if (!t) return { error: `parked ${i}: text is required` };
    if (p.from !== undefined && typeof p.from !== 'string') return { error: `parked ${i}: from must be text` };
    parked.push(withKeys({ text: t, from: text(p.from, 80) }, p));
  }
  return { doc: { updated: new Date(now).toISOString(), projects, parked } };
}

function withKeys(out, p) {
  if (typeof p.id === 'string' && PID.test(p.id)) out.id = p.id;
  if (validDay(p.since)) out.since = p.since;
  return out;
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
export const newParkedId = () => [...crypto.getRandomValues(new Uint8Array(10))].map((b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');

/* Something parked is an item in `parked` or a project with status parked. Both carry
 * { id, since } so the page can age them and act on them. */
const isParkedProject = (p) => p.status === 'parked';

/* Give a clean push its ids and parked-since days, keeping both from the stored doc for
 * whatever is still parked (matched by id, else by text or project name), and leave out
 * anything already handled from the page (done, dropped or sent to the to-do list), so a
 * later push from memory never brings it back. Pure: returns { doc, skipped }. */
export function mergeProjects(doc, prev, resolved, now = Date.now(), makeId = newParkedId) {
  const today = local(now).date;
  const was = [...((prev && prev.parked) || []), ...((prev && prev.projects) || []).filter(isParkedProject)];
  const byId = new Map(was.filter((x) => x.id).map((x) => [x.id, x]));
  const byKey = new Map(was.map((x) => [norm(x.name || x.text), x]));
  const goneIds = new Set((resolved || []).map((r) => r.id));
  const goneKeys = new Set((resolved || []).map((r) => norm(r.key)));
  let skipped = 0;
  const keep = (x, key) => {
    if ((x.id && goneIds.has(x.id)) || goneKeys.has(norm(key))) { skipped++; return null; }
    const old = (x.id && byId.get(x.id)) || byKey.get(norm(key));
    const since = x.since && x.since <= today ? x.since : old && old.since ? old.since : today;
    return { ...x, id: x.id || (old && old.id) || makeId(), since };
  };
  const projects = [];
  for (const p of doc.projects) {
    if (!isParkedProject(p)) { const { id, since, ...rest } = p; projects.push(rest); continue; }
    const k = keep(p, p.name);
    if (k) projects.push(k);
  }
  const parked = doc.parked.map((p) => keep(p, p.text)).filter(Boolean);
  return { doc: { ...doc, projects, parked }, skipped };
}

/* Null until the first push, so the page can hide the block. */
export async function projectsBlock(env) {
  const doc = await env.HUB_KV.get(PROJECTS_KEY, 'json');
  return doc || null;
}

export async function putProjects(env, body, now = Date.now()) {
  const out = cleanProjects(body, now);
  if (out.error) return out;
  const [prev, resolved] = await Promise.all([env.HUB_KV.get(PROJECTS_KEY, 'json'), env.HUB_KV.get(PARKED_DONE_KEY, 'json')]);
  const merged = mergeProjects(out.doc, prev, resolved, now);
  await env.HUB_KV.put(PROJECTS_KEY, JSON.stringify(merged.doc));
  return merged;
}

/* ---------- Acting on something parked, from the page ----------
 *   POST /api/morning/:code/parked  <- { id, action: "today" | "done" | "drop" | "undo" }
 * today adds it to the to-do list's Today section; all three take it off Parked and remember
 * it in morning:parked-done. undo puts the last one back (and takes the to-do away again).
 * Answers { ok, projects } with the block as it now stands. */
export async function actOnParked(env, body, now = Date.now()) {
  if (!body || typeof body !== 'object' || typeof body.id !== 'string' || !PID.test(body.id)) return { status: 400, error: 'id required' };
  const action = body.action;
  if (action !== 'undo' && !PARKED_ACTIONS.includes(action)) return { status: 400, error: 'action must be today, done, drop or undo' };
  const [doc, resolvedIn] = await Promise.all([env.HUB_KV.get(PROJECTS_KEY, 'json'), env.HUB_KV.get(PARKED_DONE_KEY, 'json')]);
  if (!doc) return { status: 404, error: 'nothing parked' };
  const resolved = Array.isArray(resolvedIn) ? resolvedIn : [];
  const todo = (op, item) => env.TODO_LIST.get(env.TODO_LIST.idFromName('todo:' + env.TODO_CODE))
    .fetch('https://list/apply', { method: 'POST', body: JSON.stringify({ ops: [{ op, item }] }), headers: { 'Content-Type': 'application/json' } });

  if (action === 'undo') {
    const i = resolved.findIndex((r) => r.id === body.id);
    if (i < 0) return { status: 404, error: 'nothing to undo' };
    const [r] = resolved.splice(i, 1);
    if (r.kind === 'project') doc.projects.push(r.item); else doc.parked.push(r.item);
    if (r.todoId) await todo('delete', { id: r.todoId, updatedAt: now });
    await Promise.all([env.HUB_KV.put(PROJECTS_KEY, JSON.stringify(doc)), env.HUB_KV.put(PARKED_DONE_KEY, JSON.stringify(resolved))]);
    return { projects: doc };
  }

  let kind = 'parked';
  let i = doc.parked.findIndex((x) => x.id === body.id);
  if (i < 0) { kind = 'project'; i = doc.projects.findIndex((x) => x.id === body.id && isParkedProject(x)); }
  if (i < 0) return { status: 404, error: 'not parked' };
  const [item] = kind === 'project' ? doc.projects.splice(i, 1) : doc.parked.splice(i, 1);
  const entry = { id: item.id, key: kind === 'project' ? item.name : item.text, kind, action, at: new Date(now).toISOString(), item };
  if (action === 'today') {
    const words = kind === 'project' ? (item.next ? `${item.name}: ${item.next}` : item.name) : item.text;
    entry.todoId = newParkedId() + 'pk';
    const r = await todo('upsert', { id: entry.todoId, text: words.slice(0, 500), section: 'today', done: false, doneAt: null, updatedAt: now, pos: now });
    if (!r.ok) return { status: 502, error: "the to-do list can't take it right now" };
  }
  resolved.unshift(entry);
  await Promise.all([env.HUB_KV.put(PROJECTS_KEY, JSON.stringify(doc)), env.HUB_KV.put(PARKED_DONE_KEY, JSON.stringify(resolved.slice(0, MAX_RESOLVED)))]);
  return { projects: doc };
}

/* ---------- Not pushed: repos with work that only lives on the PC ----------
 * The PC's daily run scans its git repos and writes morning:repos through wrangler:
 *   { updated, repos: [{ name, why }] }  only the ones that need something. Null until the first scan. */
export const REPOS_KEY = 'morning:repos';

export function cleanRepos(doc) {
  if (!doc || !Array.isArray(doc.repos)) return null;
  const text = (v, max) => (typeof v === 'string' ? clean(v).slice(0, max) : '');
  const repos = doc.repos.slice(0, 20).map((r) => ({ name: text(r && r.name, 60), why: text(r && r.why, 120) })).filter((r) => r.name);
  return { updated: validIso(doc.updated) ? doc.updated : null, repos };
}

export async function reposBlock(env) {
  return cleanRepos(await env.HUB_KV.get(REPOS_KEY, 'json'));
}

/* ---------- Status: the hub's one line about everything (src/status.js writes hub:status) ----------
 * Read straight from KV here: status.js imports this file, so this file must not import it. */
export async function statusBlock(env) {
  const s = await env.HUB_KV.get('hub:status', 'json');
  if (!s || typeof s.line !== 'string') return null;
  return { line: s.line, summary: typeof s.summary === 'string' && s.summary ? s.summary : null, summaryAt: s.summaryAt || null, at: s.at };
}

/* ---------- Read for you: what Intake read lately (src/intake.js) ----------
 * Records live in HUB_KV as intake:r:<ms, 14 digits>:<id>, so the newest sort last. Null until
 * the first one, so the card stays hidden. Only summaries travel; never the file, never the quotes. */
const INTAKE_PREFIX = 'intake:r:';
async function openTodoIds(env) {
  const stub = env.TODO_LIST.get(env.TODO_LIST.idFromName('todo:' + env.TODO_CODE));
  const d = await (await stub.fetch('https://list/read')).json();
  if (!Array.isArray(d.items)) throw new Error('no items');
  return new Set(d.items.filter((i) => !i.done).map((i) => i.id));
}
export async function intakeBlock(env, now) {
  const listed = await env.HUB_KV.list({ prefix: INTAKE_PREFIX, limit: 200 });
  const names = listed.keys.map((k) => k.name).sort().reverse();
  if (!names.length) return null;
  const weekAgo = now - 7 * DAY;
  const msOf = (k) => Number(k.slice(INTAKE_PREFIX.length, INTAKE_PREFIX.length + 14)) || 0;
  const recent = (await Promise.all(names.slice(0, 8).map((k) => env.HUB_KV.get(k, 'json')))).filter((r) => r && r.record && r.record.readable !== false);
  // A letter needs Paul only while one of its tasks is still open in To-do (ticked or deleted = handled).
  // Null when the list can't be read: then the flag alone decides, as before.
  const open = await openTodoIds(env).catch(() => null);
  const stillOpen = (r) => !open || !Array.isArray(r.tasks) || !r.tasks.length || r.tasks.some((t) => t && open.has(t.id));
  const items = recent.map((r) => ({
    id: String(r.id || ''),
    at: validIso(r.at) ? r.at : null,
    who: typeof r.record.who === 'string' ? r.record.who.slice(0, 12) : 'other',
    kind: typeof r.record.kind === 'string' ? r.record.kind.slice(0, 16) : 'other',
    summary: typeof r.record.summary === 'string' ? maskSecrets(clean(r.record.summary)).slice(0, 160) : '',
    tasks: Array.isArray(r.tasks) ? r.tasks.length : 0,
    needs: r.record.needs_paul === true && stillOpen(r),
  }));
  const usage = await env.HUB_KV.get('intake:usage:' + new Date(now).toISOString().slice(0, 7), 'json');
  return {
    week: names.filter((k) => msOf(k) >= weekAgo).length,
    needs: items.filter((x) => x.needs && x.at && Date.parse(x.at) >= weekAgo).slice(0, 3),
    recent: items.slice(0, 4),
    month: usage && typeof usage === 'object' ? { calls: Number(usage.calls) || 0, input: Number(usage.input) || 0, output: Number(usage.output) || 0 } : null,
  };
}

/* ---------- Apps: one-tap links, from the LINKS secret (they carry codes, so never in the repo) ----------
 *   LINKS = [{ "name": "Kitchen", "url": "https://..." }, ...]  https only, at most 12. */
export function linksBlock(raw) {
  let list;
  try { list = JSON.parse(raw || '[]'); } catch (e) { return { links: [] }; }
  if (!Array.isArray(list)) return { links: [] };
  const links = [];
  for (const l of list.slice(0, 12)) {
    if (!l || typeof l.name !== 'string' || typeof l.url !== 'string') continue;
    let u;
    try { u = new URL(l.url); } catch (e) { continue; }
    if (u.protocol !== 'https:') continue;
    const name = clean(l.name).slice(0, 30);
    if (name) links.push({ name, url: u.href });
  }
  return { links };
}

/* ---------- The route ---------- */

/* ---------- Kitchen: tonight's dinner, the pizza dough's mix day, next week's plan ---------- */

/* Sundays: next week's dinners, while fewer than PLAN_WEEK_MIN of the seven are on Paul's plan.
 * Kitchen ids a dinner '<YYYY-Www>:<mon..sun>:paul:dinner' (an old shared '<YYYY-Www>:<day>'
 * counts too, as it does for tonight); a recipe, a written dinner or a pizza night is planned.
 * A fact for Morning's facts row, which links it to Kitchen's Week view of that week
 * (#week=<week>&p=<who>); null on any other day, and once PLAN_WEEK_MIN are planned. */
export const PLAN_WEEK_MIN = 4;
export function planWeekView(items, today) {
  if (new Date(today + 'T12:00:00Z').getUTCDay() !== 0) return null;
  const week = isoWeek(addDays(today, 1)).week;
  const ids = new Set(items.filter((r) => r && r.type === 'day').map((r) => r.id));
  const planned = KITCHEN_DAYS.filter((d) => ids.has(`${week}:${d}:paul:dinner`) || ids.has(`${week}:${d}`)).length;
  if (planned >= PLAN_WEEK_MIN) return null;
  return { k: 'plan-week', label: 'Next week', value: 'Plan dinners', sub: `${planned} of 7 planned`, week, who: 'paul', planned, days: 7 };
}

/* { tonight: { kind, title, veg } | null, mixToday, pizzaOn, planWeek? } from the kitchen's Durable
 * Object, or null when KITCHEN_CODE is not set or there is nothing to say today. planWeek is there
 * only on a Sunday with next week still to plan (planWeekView). */
export async function kitchenBlock(env, now = Date.now()) {
  if (!env.KITCHEN_CODE || !env.KITCHEN_STORE) return null;
  const d = (await kitchen(env, env.KITCHEN_CODE, '/read')).data;
  if (!d || !Array.isArray(d.items)) throw new Error('no items');
  const today = local(now).date;
  const view = tonightView(d.items, today);
  const planWeek = planWeekView(d.items, today);
  if (!planWeek) return view;
  return { ...(view || { tonight: null, mixToday: false, pizzaOn: null }), planWeek };
}

const block = (fn, message) => Promise.resolve().then(fn).catch(() => ({ error: message }));

export async function handleMorning(request, env, rest, json, now = Date.now(), more = {}) {
  if (rest.length === 1 && rest[0] === 'calendar') return pushCalendar(request, env, json);
  const parkedRoute = rest.length === 2 && rest[1] === 'parked';
  const otherRoute = rest.length === 2 && more.routes && Object.hasOwn(more.routes, rest[1]) ? more.routes[rest[1]] : null;
  if (rest.length !== 1 && !parkedRoute && !otherRoute) return json({ error: 'not found' }, request, 404);
  const code = rest[0];
  if (!CODE.test(code)) return json({ error: 'bad code' }, request, 400);
  if (!env.TODO_CODE || !safeEqual(code, env.TODO_CODE)) return json({ error: 'unknown code' }, request, 404);
  if (otherRoute) return otherRoute(request, env, json, now);
  if (parkedRoute) {
    if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
    const text = await request.text();
    if (text.length > 2000) return json({ error: 'too large' }, request, 413);
    let body;
    try { body = JSON.parse(text); } catch (e) { return json({ error: 'bad json' }, request, 400); }
    const out = await actOnParked(env, body, now);
    if (out.error) return json({ error: out.error }, request, out.status);
    return json({ ok: true, projects: out.projects }, request);
  }
  if (request.method !== 'GET') return json({ error: 'method' }, request, 405);

  const extra = Object.entries(more.blocks || {});
  const extras = Promise.all(extra.map(([k, fn]) => block(() => fn(env, now, request), `The ${k} block can't load right now`)));
  const [todos, calendar, weatherB, arsenalB, binsB, fixed, birthdays, rotas, newsB, kitchenB, projects, german, repos, intake, events, status, dinner] = await Promise.all([
    block(() => todosBlock(env, now), "To-dos can't load right now"),
    block(() => calendarBlock(env, now), "Calendar can't load right now"),
    block(() => weather(env, now), "Weather can't load right now"),
    block(() => arsenal(env, now), "Arsenal can't load right now"),
    block(() => bins(env, now), "Bin days can't load right now"),
    block(() => fixedBlock(env.FIXED_EVENTS, now), 'Fixed events could not be read'),
    block(() => birthdaysBlock(env.BIRTHDAYS, now), 'Birthdays could not be read'),
    block(() => rotasBlock(env.ROTAS, now), 'Rotas could not be read'),
    block(() => news(env, now), "News can't load right now"),
    block(() => kitchenBlock(env, now), "Kitchen can't load right now"),
    block(() => projectsBlock(env), "Projects can't load right now"),
    block(() => germanBlock(env, now), "German calls can't load right now"),
    block(() => reposBlock(env), "Repos can't load right now"),
    block(() => intakeBlock(env, now), "Read items can't load right now"),
    block(() => eventsBlock(env, now), "The feed can't load right now"),
    block(() => statusBlock(env), "The status can't load right now"),
    block(() => dinnerBlock(env, now), "Out for dinner can't load right now"),
  ]);
  const extraOut = Object.fromEntries((await extras).map((v, i) => [extra[i][0], v]));
  return json({
    now: new Date(now).toISOString(),
    todos,
    calendar,
    fixed: fixed.error ? { events: [], countdowns: [] } : fixed,
    weather: weatherB,
    arsenal: arsenalB,
    bins: binsB,
    birthdays: birthdays.error ? { birthdays: [] } : birthdays,
    rotas: rotas.error ? { rotas: [] } : rotas,
    news: newsB,
    kitchen: kitchenB,
    projects,
    german,
    repos,
    intake,
    events,
    status,
    dinner,
    links: linksBlock(env.LINKS),
    ...extraOut,
  }, request);
}
