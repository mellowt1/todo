/* paul-hub
 *
 * One small Worker for Paul's own apps. Routes are namespaced by module
 * (/api/<module>/...), so each app has its own corner and never touches another's.
 *
 * To-do (the code in the link is the key; there are no accounts):
 *   GET  /api/todo/:code             -> { items, rev, updated }
 *   GET  /api/todo/:code?since=<rev> -> { unchanged: true, rev } when nothing moved
 *   POST /api/todo/:code/ops         <- { ops: [{ op: "upsert" | "delete", item }] }
 *                                    -> { rev, updated, items, rejected: [index, ...], lost?: [index, ...] }
 *                                    lost: ops a newer change kept from landing (src/todo.js, "Per field")
 *   GET  /api/todo/open             Authorization: Bearer <TODO_READ_TOKEN>
 *                                    -> { items: [{ text, section }], updated }  open tasks only
 *
 * Morning Screen (src/morning.js; the to-do's code, read only):
 *   GET  /api/morning/:code          -> { now, todos, calendar, fixed, weather, arsenal, bins, ..., projects }
 *                                    every block loads on its own; a failed one is { error }
 *   POST /api/morning/:code/parked   <- { id, action: "today" | "done" | "drop" | "undo" }  the Parked buttons
 *   POST /api/morning/:code/week     <- { id, action: "soon" | "later1" | "later2" | "later4" | "delete" | "undo" }
 *                                    the Week view's buttons; the answer carries the new week block
 *   On Sundays the answer also has `week` (src/week.js): done this week, gone quiet, new vacancies,
 *   next week. Other days it is null (?week=1 asks for it anyway).
 *   POST /api/morning/calendar       Authorization: Bearer <CALENDAR_PUSH_TOKEN>
 *                                    <- { sent, events: [{ title, start, end, allDay, location }] }
 *                                    -> { ok: true, count }   (Odysseus, every 15 minutes)
 *
 * Kitchen (src/kitchen.js; its own code, KITCHEN_CODE, never the to-do's):
 *   GET  /api/kitchen/:code             -> { items, rev, updated }
 *   GET  /api/kitchen/:code?since=<rev> -> { unchanged: true, rev } when nothing moved
 *   POST /api/kitchen/:code/ops         <- { ops: [{ op: "upsert" | "delete", type, item }] }
 *                                       -> { rev, updated, items, rejected: [index, ...] }
 *   POST /api/kitchen/:code/photo/:id   <- a JPEG up to 1.5 MB, for a photo record that is there (409 when not)
 *   GET  /api/kitchen/:code/photo/:id   -> the JPEG
 *
 * German tutor calls (src/german.js; the PC pushes, Odysseus reads):
 *   POST /api/german/week     Bearer <GERMAN_PUSH_TOKEN>  <- { calls: [...] }  -> { ok: true, count }
 *   POST /api/german/outcome  Bearer <GERMAN_PUSH_TOKEN>  <- { id, status, minutes?, outcomeAt, fixes? }
 *   POST /api/german/ring     Bearer <GERMAN_PUSH_TOKEN>  <- { persona, url }  -> ntfy push "Ingrid ruft an"
 *   GET  /api/german/busy     Bearer <GERMAN_PUSH_TOKEN>  -> { away: [{ date, start }] }  (Day's out evenings)
 *   GET  /api/german/calls    Bearer <GERMAN_READ_TOKEN>  ?from=YYYY-MM-DD  -> { calls, updated }
 *
 * Intake (src/intake.js; the to-do's code): a PDF, a photo or pasted text goes to Claude, the
 * dates and actions come back as [intake] tasks in the list. The file is never stored.
 *   POST /api/intake/:code    <- { files: [{ name, media_type, data }], text? }
 *                             -> { id, record, tasks, usage }  or  { duplicate: true, ... }
 *   GET  /api/intake/:code    ?limit=20  -> { items: [{ id, at, record, tasks }] }  newest first
 *   GET  /api/intake/:code/cards           -> { tasks }  the tasks that open as a letter action card
 *   GET  /api/intake/:code/card/:taskId    -> { card }   amount, IBAN, reference, case number, options, portal
 *   POST /api/intake/:code/card/:taskId    <- { pick } | { done: { date, how } }   (src/letters.js)
 *   Only the card carries IBANs and references in full; everything else is masked (src/mask.js).
 *
 * Events (src/events.js; Bearer <EVENT_TOKEN>): the hub's inbox. Other apps and jobs post one line
 * when something happens; Morning shows the last three days as a feed (30 days in KV):
 *   POST /api/event   <- { source, text, kind?, who?, at? }  -> { ok: true, id, at }
 *   GET  /api/event   ?days=3  -> { events: [{ id, source, kind, who, text, at }] }  newest first
 *
 * Hub (src/hub.js; D1 HUB_DB + queue HUB_QUEUE): a typed event goes to the same POST /api/event,
 * with its source's own Bearer <HUB_SECRET_<SOURCE>>. It is stored once (the sender's id), and each
 * enabled rule for its source and type queues one reaction (defence-digest vacancy.found -> a task):
 *   POST /api/event   <- { id, source, type, summary, payload, caused_by?, hops? }  -> { ok, id, queued }
 *
 * Heartbeats (src/health.js; Bearer <BEAT_TOKEN>): jobs that run on their own report in, and an
 * hourly cron sends one ntfy alert (NTFY_TOPIC) when one goes quiet:
 *   POST /api/health/beat   <- { job, note? }  -> { ok: true }
 *   GET  /api/health        -> { jobs: [{ job, name, at, late }] }
 *
 * Backups: once a day the cron also copies the to-do list and the kitchen into KV
 * (backup:todo, backup:kitchen, backup:at) for the PC's weekly backup.
 *
 * Desk (src/desk.js; the to-do's code): a question or message typed in To-do's add box (Tidy says which), Claude prepares up to three
 * tasks or drafts and a short answer; nothing reaches the list until he approves, drafts are never sent.
 *   GET  /api/desk/:code        -> { items }  the last 10 lines
 *   POST /api/desk/:code        <- { text }   -> { item }
 *   POST /api/desk/:code/act    <- { id, idx, action: "approve" | "undo" | "copied" | "skip", edit? }  -> { item }
 *
 * Apply (src/apply.js): an "Apply: ..." task is queued from To-do (the to-do's code) and prepared on
 * Paul's PC (Bearer <APPLY_PC_TOKEN>): the PC reads the vacancy, this Worker writes the draft from his
 * CV versions (KV apply:cvs), the PC builds the folder and reports it ready.
 *   GET  /api/apply/:code/:taskId   -> { state, queuedAt?, folder?, draft? }
 *   POST /api/apply/:code/:taskId   -> { state: "queued" }
 *   GET  /api/apply/pc/queue        POST /api/apply/pc/:taskId/draft   POST /api/apply/pc/:taskId/ready
 *
 * Tidy (src/tidy.js; the to-do's code): a task as typed comes back clean, its day or date as the
 * " · YYYY-MM-DD" ending, with where it belongs and whether it is an appointment (2026-11-04).
 * Writes nothing; the app writes it and offers Undo.
 *   POST /api/tidy/:code   <- { text }  -> { text, changed, kind, energy, place, appt }
 *
 * Talk points (src/talk.js; the to-do's code): Feeling sends the entries since the last session when
 * Paul taps "Write with Claude"; short sections to read at the psychologist come back. Stores no text.
 *   POST /api/talk/:code   <- { range, entries: [{ day, time, mood, text, bring }] }  -> { sections }
 *   GET  /api/talk/:code/next  -> { next: { title, kind, date, time } | null, past }  the next psychologist
 *        or psychiatrist visit in the list (names from the SESSION_NAMES secret), for Feeling's Today card
 *
 * Dates (src/due.js): every cron run moves open tasks whose date (" · YYYY-MM-DD" in the text) has
 * come from Soon or Someday into Today, once per date.
 *
 * Repeats (src/repeat.js): every cron run, before the dates, makes the next one of a ticked repeating
 * task the app did not make, keeps one open bins task from the bin calendar, and once merged the Thema
 * avond tasks into one.
 *
 * Sunday reset (src/week.js): every cron run moves tasks given a new date into Today on their day,
 * and on Sunday one ntfy push says the week is ready, at sunday_reset_time outside quiet_hours.
 *
 * Door (src/door.js; the to-do's code): "Did I Lock It?" logs each lock here (never the photo), and
 * on every cron run a timed Day event coming up within 45 minutes sends one ntfy push "Lock the
 * door" that opens Door, unless a lock was logged in the last hour.
 *   POST /api/door/:code/lock    <- { id, at, word?, photo? }     POST /api/door/:code/remove <- { id }
 *   GET  /api/door/:code         -> { locks, next: { title, start, remindAt } | null }
 *
 * Energy dial (src/energy.js; the to-do's code, Day with Bearer <HUB_SECRET_DAY>): wired, normal or
 * drained, held by the hub as energy.set events for 4 hours; Give me one picks a task that fits.
 *   GET  /api/energy/:code ?pick=1      POST /api/energy/:code <- { level, source }
 *   POST /api/energy/:code/pick <- { mode, skip, current?, skipped?, source }   POST /api/energy/:code/suggest
 *   GET/POST /api/hub/energy/day[/pick]
 *
 * Waiting on (src/waiting.js; the to-do's code, Day with Bearer <HUB_SECRET_DAY>): things Paul sent,
 * in D1 `waiting`; the cron puts a chase task in To-do when one is due and closes it both ways.
 *   GET/POST /api/waiting/:code     POST /api/waiting/:code/:id <- { action: resolve | snooze | still }
 *   GET/POST /api/hub/waiting/day
 *
 * Dread meter (src/dread.js; the to-do's code, Day with Bearer <HUB_SECRET_DAY>): one timer on a task
 * with a dread of 1 to 5, as dread.* events; the cron settles a ticked or forgotten one (4 hours).
 *   GET /api/dread/:code     POST /api/dread/:code/(start | rate | stop | undo | skip)
 *   GET/POST /api/hub/dread/day[/start | /rate | /stop]
 *
 * Energy soundtrack (src/soundtrack.js; the to-do's code, Day with Bearer <HUB_SECRET_DAY>): up to 3 Spotify
 * playlists per level, in KV; the energy answers carry `play`, the Dread meter's `offer` ("Music for this?").
 *   GET /api/soundtrack/:code     POST /api/soundtrack/:code/(peek | add | remove | played | notnow)
 *   POST /api/hub/soundtrack/day/(played | notnow)
 *
 * Spotify (src/spotify.js; the to-do's code, Day with Bearer <HUB_SECRET_DAY>): Paul's own developer app;
 * Play also asks here, and the hub starts the playlist on the Spotify of the device he tapped on.
 *   GET /api/spotify/:code[/login | /playlists]   GET /api/spotify/callback   POST /api/spotify/:code/(play | disconnect)
 *   POST /api/hub/spotify/day/play
 * Today's song on Morning's cover (src/song.js; the to-do's code): GET /api/song/:code, POST /api/song/:code/(play | pause | now | end)
 *   POST /api/spotify/:code/make   a new playlist for a level, songs picked by Claude (src/mixtape.js)
 *
 * Restless list (src/restless.js; the to-do's code, Day with Bearer <HUB_SECRET_DAY>): things to do with
 * spare energy, in D1 restless_items; when the dial says wired, Morning and Day pick one that fits.
 *   GET /api/restless/:code     POST /api/restless/:code/(add | pick | done | notforme | item/:id[/delete])
 *   GET/POST /api/hub/restless/day[/pick | /done | /notforme | /add]
 *
 * Archive (src/archive.js; the to-do's code): a task passed on 5 times gets a decision line in To-do and
 * Morning (Do it now, Hand off, Archive, Later); archived tasks sit in D1 `archive` until restored.
 *   GET /api/archive/:code[/list]     POST /api/archive/:code/(later | archive | restore)
 *
 * Oracle (src/oracle.js; the to-do's code): on Sundays from 06:00 one question about the week from Claude
 * Opus 5.5, in D1 `oracle`, on the Sunday reset and in Morning until answered or put aside.
 *   GET /api/oracle/:code[/list]     POST /api/oracle/:code/(answer | aside)
 *
 * Spend (src/spend.js; the to-do's code): what Claude cost this month and last, per feature, priced
 * per model from the usage counters; also data.spend on Morning.
 *   GET /api/spend/:code
 *
 * Constellation (src/sky.js; the to-do's code): the apps as stars, the events between them as lines and
 * pulses, from the log the hub already keeps (types, sources, times and reactions only), drawn by Morning.
 *   GET /api/sky/:code
 *
 * Network map (src/network.js; the to-do's code): the people Paul knows, by sector, with who introduced
 * whom; Reach out makes a To-do task, Sent a message a Waiting on item; LinkedIn's Connections.csv imports.
 *   GET /api/network/:code     POST /api/network/:code/(person[/:id[/delete|talked|reach|sent]] | tie | import)
 *
 * Skills gap (src/skills.js; the to-do's code): roles Paul tracks (from an Apply task or pasted), read by
 * Claude Opus 5.5 on the hub's queue and checked against his own side (his CV Studio blocks only).
 *   GET /api/skills/:code[/side | /track/:taskId]     POST /api/skills/:code/(side | track | role[/:id/...] | gap/:key/...)
 *
 * Email in (src/mail.js; the `email` handler, EMAIL_ALLOW): mail forwarded to hub@ becomes a task
 * (todo:), a read-later line (later:), a Waiting on item (wait:) or waits in Day (no prefix).
 *   GET /api/mail/:code   POST /api/mail/:code/:id <- { action: done | drop }   GET/POST /api/hub/mail/day[/:id]
 *
 * Digest (src/digest.js; Bearer <BEAT_TOKEN>): GET /api/hub/digest, the last week in the hub, masked.
 * The PC writes it into Claude Code's memory every morning and feeds it to the Sunday weekly fix.
 *
 * Lessons (src/lessons.js): Paul's corrections of Desk, Tidy, Intake and Lift's Ask go into D1
 * feedback; on Sundays Claude proposes short rules from them, Paul keeps or drops each on Morning's
 * Week view, and the kept ones go into those four prompts.
 *   POST /api/lessons/:code/feedback   <- { app, kind, before, after?, note? }  (REPORTS in lessons.js)
 *   POST /api/morning/:code/lesson     <- { id, action: "keep" | "drop" | "undo" }  -> { lessons }
 *
 * Status (src/status.js): every hour the cron reads what the hub holds and writes one line
 * (hub:status); once a day after 06:00 Claude adds a two-sentence summary. Morning shows it.
 *
 * Admin (Authorization: Bearer <ADMIN_TOKEN>):
 *   GET  /api/admin/todo/export         -> the whole list, tombstones included
 *   POST /api/admin/kitchen/recipes     <- { recipes: [recipe, ...] }  (no id: a new recipe)
 *                                       -> { ok: true, ids, rev }  all or nothing; errors name the recipe
 *   GET  /api/admin/kitchen/export      -> every kitchen record, tombstones included
 *   GET  /api/admin/rules               -> { rules: [{ id, source, type, target, fields, enabled }] }
 *   POST /api/admin/rules/:id           <- { enabled: true | false }  -> { ok: true, rule }
 *   GET  /api/admin/config              -> { config: { dinner_window, sunday_reset_time, quiet_hours } }
 *   POST /api/admin/config/:key         <- { value: "18:00-21:00" | "18:00" | null }  (src/dinner.js)
 *   POST /api/admin/morning/projects    <-{ projects: [{ name, status, next }], parked: [{ text, from }] }
 *                                       -> { ok: true, projects, parked }  replaces the whole block
 *
 * The list itself lives in a Durable Object (src/list.js), one per code, so writes
 * are serialised. Only the one list code the Worker knows as TODO_CODE is served.
 * Any other code gets a 404, so nobody can use this as free storage. The kitchen works
 * the same way with its own Durable Object (src/kitchen-store.js) and KITCHEN_CODE.
 * HUB_KV (KV) holds the Morning Screen's calendar push and its weather, Arsenal and bin cache,
 * and the German calls (german:calls).
 */

import { CODE, cleanBatch, safeEqual, bearer } from './todo.js';
import { handleMorning, putProjects } from './morning.js';
import { cleanBatch as cleanKitchenBatch, cleanRecipe, ID as KITCHEN_ID, LIMITS as KITCHEN_LIMITS, isJpeg } from './kitchen.js';
import { kitchen, kitchenPhoto } from './kitchen-store.js';
import { handleGerman } from './german.js';
import { handleHealth, checkHealth } from './health.js';
import { handleIntake } from './intake.js';
import { handleEvent } from './events.js';
import { refreshStatus } from './status.js';
import { adminRules, consume } from './hub.js';
import { adminConfig, handleHub } from './dinner.js';
import { weekForMorning, handleWeek, weekCron } from './week.js';
import { mirrorCron } from './mirror.js';
import { hiscoresCron, hiscoresForMorning, handleHiscores } from './hiscores.js';
import { intakeCatchUp } from './intake.js';
import { handleDesk } from './desk.js';
import { handleApply } from './apply.js';
import { retireOthers } from './retire.js';
import { laneMoves } from './lanes.js';
import { taskSkillsOnce } from './taskskills.js';
import { dueCron } from './due.js';
import { repeatCron } from './repeat.js';
import { gymCron } from './gym.js';
import { cleaningCron } from './cleaning.js';
import { handleTidy } from './tidy.js';
import { handleTodoDay, handleTodoDayAck, handleTodoDayTick } from './dayplan.js';
import { handleTalk } from './talk.js';
import { handleLee, leePage } from './lee.js';
import { handleLessons, handleLesson, weekLessons } from './lessons.js';
import { handleLift, handleLiftDay, liftForMorning } from './lift.js';
import { handleDoor, doorCron, REMINDERS_ON } from './door.js';
import { handleDigest } from './digest.js';
import { handleViews } from './views.js';
import { handleEnergy, handleEnergyDay } from './energy.js';
import { handleDread, handleDreadDay, dreadCron } from './dread.js';
import { handleSoundtrack, handleSoundtrackDay } from './soundtrack.js';
import { handleSpotify, handleSpotifyDay } from './spotify.js';
import { handleSong } from './song.js';
import { handleWake, wakeCron } from './wake.js';
import { handleMake } from './mixtape.js';
import { handleRestless, handleRestlessDay } from './restless.js';
import { handleArchive, archiveCron } from './archive.js';
import { handleOracle, oracleCron } from './oracle.js';
import { handleSpend, spendForMorning } from './spend.js';
import { handleSky, markLife } from './sky.js';
import { handleNetwork, networkCron } from './network.js';
import { handleSkills, skillsCron } from './skills.js';
import { handleWaiting, handleWaitingDay, waitingCron, waitingForMorning } from './waiting.js';
import { receiveMail, handleMail, handleMailDay, mailForMorning } from './mail.js';

export { TodoList } from './list.js';
export { KitchenStore } from './kitchen-store.js';

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
const PAGES = 'https://mellowt1.github.io';
const MAX_BODY = 200000;

export function cors(request) {
  const o = request.headers.get('Origin') || '';
  const h = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
  if (o === PAGES || LOCAL.test(o)) h['Access-Control-Allow-Origin'] = o;
  return h;
}

const json = (data, request, status = 200) => Response.json(data, { status, headers: cors(request) });

// Talk to the list's Durable Object. The host name is never resolved; it only has to parse.
async function list(env, code, path, body) {
  const stub = env.TODO_LIST.get(env.TODO_LIST.idFromName('todo:' + code));
  const init = body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } };
  const r = await stub.fetch('https://list' + path, init);
  return { status: r.status, data: await r.json() };
}

async function readBody(request, max) {
  const text = await request.text();
  if (text.length > max) return { status: 413, error: 'too large' };
  try {
    return { body: JSON.parse(text) };
  } catch (e) {
    return { status: 400, error: 'bad json' };
  }
}

async function todoOps(request, env, code) {
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error: 'too large' }, request, 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch (e) {
    return json({ error: 'bad json' }, request, 400);
  }
  const batch = cleanBatch(body, Date.now());
  if (batch.error) return json({ error: batch.error }, request, 400);
  const out = batch.ops.length
    ? await list(env, code, '/apply', { ops: batch.ops })
    : await list(env, code, '/read');
  if (out.data.error) return json(out.data, request, out.status);
  const res = { rev: out.data.rev, updated: out.data.updated, items: out.data.items, rejected: batch.rejected };
  if (Array.isArray(out.data.lost) && out.data.lost.length) {
    // The list counts in the clean ops; the app gets the indexes of the ops it sent.
    const sent = Array.from({ length: batch.ops.length + batch.rejected.length }, (_, i) => i).filter((i) => !batch.rejected.includes(i));
    res.lost = out.data.lost.map((i) => sent[i]);
  }
  return json(res, request);
}

async function handleTodo(request, env, rest, url) {
  if (rest.length === 1 && rest[0] === 'open') {
    if (request.method !== 'GET') return json({ error: 'method' }, request, 405);
    // The read token is checked here and nowhere else, so it opens this route only.
    if (!env.TODO_READ_TOKEN || !safeEqual(bearer(request), env.TODO_READ_TOKEN)) {
      return json({ error: 'token required' }, request, 401);
    }
    if (!env.TODO_CODE) return json({ error: 'not configured' }, request, 503);
    return json((await list(env, env.TODO_CODE, '/open')).data, request);
  }
  const code = rest[0] || '';
  if (!CODE.test(code)) return json({ error: 'bad code' }, request, 400);
  if (!env.TODO_CODE || !safeEqual(code, env.TODO_CODE)) return json({ error: 'unknown code' }, request, 404);

  if (rest.length === 1) {
    if (request.method !== 'GET') return json({ error: 'method' }, request, 405);
    const since = url.searchParams.get('since');
    const q = since !== null && /^\d{1,12}$/.test(since) ? '?since=' + since : '';
    return json((await list(env, code, '/read' + q)).data, request);
  }
  if (rest.length === 2 && rest[1] === 'ops') {
    if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
    return todoOps(request, env, code);
  }
  return json({ error: 'not found' }, request, 404);
}

async function handleKitchen(request, env, rest, url) {
  const code = rest[0] || '';
  if (!CODE.test(code)) return json({ error: 'bad code' }, request, 400);
  if (!env.KITCHEN_CODE || !safeEqual(code, env.KITCHEN_CODE)) return json({ error: 'unknown code' }, request, 404);

  if (rest.length === 1) {
    if (request.method !== 'GET') return json({ error: 'method' }, request, 405);
    const since = url.searchParams.get('since');
    const q = since !== null && /^\d{1,12}$/.test(since) ? '?since=' + since : '';
    return json((await kitchen(env, code, '/read' + q)).data, request);
  }
  if (rest.length === 2 && rest[1] === 'ops') {
    if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
    const got = await readBody(request, MAX_BODY);
    if (got.error) return json({ error: got.error }, request, got.status);
    const batch = cleanKitchenBatch(got.body, Date.now());
    if (batch.error) return json({ error: batch.error }, request, 400);
    const out = batch.ops.length ? await kitchen(env, code, '/apply', { ops: batch.ops }) : await kitchen(env, code, '/read');
    if (out.data.error) return json(out.data, request, out.status);
    return json({ rev: out.data.rev, updated: out.data.updated, items: out.data.items, away: out.data.away, rejected: batch.rejected }, request);
  }
  if (rest.length === 3 && rest[1] === 'photo') {
    const id = rest[2];
    if (!KITCHEN_ID.test(id)) return json({ error: 'bad id' }, request, 400);
    if (request.method === 'GET') {
      const r = await kitchenPhoto(env, code, id);
      if (r.status !== 200) return json({ error: 'no photo' }, request, 410); // not 404: that means "wrong code" to the app
      return new Response(r.body, { headers: { ...cors(request), 'Content-Type': 'image/jpeg', 'X-Content-Type-Options': 'nosniff' } });
    }
    if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
    if (Number(request.headers.get('Content-Length')) > KITCHEN_LIMITS.photoBytes) return json({ error: 'too large' }, request, 413);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length > KITCHEN_LIMITS.photoBytes) return json({ error: 'too large' }, request, 413);
    if (!isJpeg(bytes)) return json({ error: 'not a jpeg' }, request, 400);
    const r = await kitchenPhoto(env, code, id, bytes);
    return json(await r.json(), request, r.status);
  }
  return json({ error: 'not found' }, request, 404);
}

// Not exported: a Worker entry module may only export handlers and classes.
const MAX_ADMIN_RECIPES = 25;
const MAX_ADMIN_BODY = 1024 * 1024;

function newId() {
  const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (const x of crypto.getRandomValues(new Uint8Array(16))) s += a[x % 36];
  return s;
}

/* Claude Code adds cleaned up recipes here. All or nothing: one bad recipe refuses the
 * call, and the answer says which one and why, so it can be fixed and sent again.
 * A recipe with the id of one already stored replaces it. */
async function adminRecipes(request, env) {
  if (!env.KITCHEN_CODE) return json({ error: 'not configured' }, request, 503);
  const got = await readBody(request, MAX_ADMIN_BODY);
  if (got.error) return json({ error: got.error }, request, got.status);
  const b = got.body;
  const list = Array.isArray(b) ? b
    : b && Array.isArray(b.recipes) ? b.recipes
    : b && typeof b === 'object' && b.title !== undefined ? [b] : null;
  if (!list || !list.length) return json({ error: 'send { "recipes": [ ... ] }' }, request, 400);
  if (list.length > MAX_ADMIN_RECIPES) return json({ error: `at most ${MAX_ADMIN_RECIPES} recipes per call` }, request, 400);
  const now = Date.now();
  const errors = [];
  const ops = [];
  list.forEach((r, index) => {
    const id = r && typeof r === 'object' && r.id !== undefined ? r.id : newId();
    if (typeof id !== 'string' || !KITCHEN_ID.test(id)) {
      errors.push({ index, error: 'id must be 8 to 32 lowercase letters and digits, or left out' });
      return;
    }
    const c = cleanRecipe(r);
    if (c.error) {
      errors.push({ index, title: r && typeof r.title === 'string' ? r.title.slice(0, 80) : undefined, error: c.error });
      return;
    }
    ops.push({ op: 'upsert', type: 'recipe', item: { type: 'recipe', id, ...c.value, updatedAt: now } });
  });
  if (errors.length) return json({ error: 'invalid recipes', errors }, request, 400);
  // win: the Durable Object stamps each recipe just past the stored one, so the admin always wins.
  const out = await kitchen(env, env.KITCHEN_CODE, '/apply', { ops, win: true });
  if (out.data.error) return json(out.data, request, out.status);
  const skipped = Array.isArray(out.data.skipped) ? out.data.skipped : [];
  const ids = ops.map((o) => o.item.id);
  if (skipped.length) return json({ ok: false, error: 'some recipes were not saved', ids: ids.filter((i) => !skipped.includes(i)), skipped, rev: out.data.rev }, request, 409);
  return json({ ok: true, ids, rev: out.data.rev }, request);
}

async function handleAdmin(request, env, rest) {
  if (!env.ADMIN_TOKEN || !safeEqual(bearer(request), env.ADMIN_TOKEN)) {
    return json({ error: 'admin token required' }, request, 401);
  }
  if (request.method === 'GET' && rest.join('/') === 'todo/export') {
    if (!env.TODO_CODE) return json({ error: 'not configured' }, request, 503);
    return json((await list(env, env.TODO_CODE, '/export')).data, request);
  }
  if (rest[0] === 'rules') return adminRules(request, env, rest.slice(1), json, readBody);
  if (rest[0] === 'config') return adminConfig(request, env, rest.slice(1), json, readBody);
  if (rest.join('/') === 'kitchen/recipes') {
    if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
    return adminRecipes(request, env);
  }
  if (rest.join('/') === 'morning/projects') {
    if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
    const got = await readBody(request, MAX_BODY);
    if (got.error) return json({ error: got.error }, request, got.status);
    const out = await putProjects(env, got.body);
    if (out.error) return json({ error: out.error }, request, 400);
    return json({ ok: true, projects: out.doc.projects.length, parked: out.doc.parked.length }, request);
  }
  if (request.method === 'GET' && rest.join('/') === 'kitchen/export') {
    if (!env.KITCHEN_CODE) return json({ error: 'not configured' }, request, 503);
    return json((await kitchen(env, env.KITCHEN_CODE, '/export')).data, request);
  }
  return json({ error: 'not found' }, request, 404);
}

// Add a module here. Each handler gets the path segments after /api/<module>/.
const MODULES = {
  todo: handleTodo,
  morning: async (request, env, rest) => {
    const res = await handleMorning(request, env, rest, json, Date.now(), { blocks: { week: weekForMorning, hiscores: hiscoresForMorning, lift: liftForMorning, waiting: waitingForMorning, mail: mailForMorning, spend: spendForMorning }, routes: { week: handleWeek, lesson: handleLesson } });
    // Morning was opened: a sign of life for its star in the constellation (src/sky.js).
    if (request.method === 'GET' && rest.length === 1 && res.status === 200) await markLife(env, 'morning').catch(() => {});
    return res;
  },
  hiscores: (request, env, rest) => handleHiscores(request, env, rest, json),
  lift: (request, env, rest) => handleLift(request, env, rest, json),
  door: (request, env, rest) => handleDoor(request, env, rest, json),
  kitchen: handleKitchen,
  german: (request, env, rest, url) => handleGerman(request, env, rest, url, json),
  health: (request, env, rest) => handleHealth(request, env, rest, json),
  intake: (request, env, rest, url) => handleIntake(request, env, rest, url, { json, list, code: CODE }),
  event: (request, env, rest, url) => handleEvent(request, env, rest, url, json),
  views: (request, env, rest) => handleViews(request, env, rest, json),
  hub: (request, env, rest, url, ctx) => {
    const path = rest.join('/');
    if (path === 'lift/day') return handleLiftDay(request, env, json);
    if (path === 'digest') return handleDigest(request, env, json);
    if (path === 'todo/day') return handleTodoDay(request, env, json);
    if (path === 'todo/day/ack') return handleTodoDayAck(request, env, json);
    if (path === 'todo/day/tick') return handleTodoDayTick(request, env, json);
    if (rest[0] === 'energy' && rest[1] === 'day') return handleEnergyDay(request, env, rest.slice(2), json);
    if (path === 'waiting/day') return handleWaitingDay(request, env, json);
    if (rest[0] === 'dread' && rest[1] === 'day') return handleDreadDay(request, env, rest.slice(2), json);
    if (rest[0] === 'soundtrack' && rest[1] === 'day') return handleSoundtrackDay(request, env, rest.slice(2), json);
    if (rest[0] === 'spotify' && rest[1] === 'day') return handleSpotifyDay(request, env, rest.slice(2), json, ctx);
    if (rest[0] === 'restless' && rest[1] === 'day') return handleRestlessDay(request, env, rest.slice(2), json);
    if (rest[0] === 'mail' && rest[1] === 'day') return handleMailDay(request, env, rest.slice(2), json);
    return handleHub(request, env, rest, url, json);
  },
  desk: (request, env, rest) => handleDesk(request, env, rest, json),
  apply: (request, env, rest) => handleApply(request, env, rest, json),
  tidy: (request, env, rest) => handleTidy(request, env, rest, json),
  talk: (request, env, rest) => handleTalk(request, env, rest, json),
  lee: (request, env, rest) => handleLee(request, env, rest, json),
  lessons: (request, env, rest) => handleLessons(request, env, rest, json),
  energy: (request, env, rest) => handleEnergy(request, env, rest, json),
  waiting: (request, env, rest) => handleWaiting(request, env, rest, json),
  dread: (request, env, rest) => handleDread(request, env, rest, json),
  soundtrack: (request, env, rest) => handleSoundtrack(request, env, rest, json),
  spotify: (request, env, rest, url, ctx) => (rest[1] === 'make' ? handleMake(request, env, rest, json, ctx) : handleSpotify(request, env, rest, url, json, ctx)),
  song: (request, env, rest, url, ctx) => handleSong(request, env, rest, json, ctx),
  wake: (request, env, rest, url, ctx) => handleWake(request, env, rest, json, ctx),
  restless: (request, env, rest) => handleRestless(request, env, rest, json),
  archive: (request, env, rest) => handleArchive(request, env, rest, json),
  oracle: (request, env, rest) => handleOracle(request, env, rest, json),
  spend: (request, env, rest) => handleSpend(request, env, rest, json),
  sky: (request, env, rest) => handleSky(request, env, rest, json),
  network: (request, env, rest) => handleNetwork(request, env, rest, json),
  skills: (request, env, rest) => handleSkills(request, env, rest, json),
  mail: (request, env, rest) => handleMail(request, env, rest, json),
  admin: handleAdmin,
};

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(request) });
    const url = new URL(request.url);
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts[0] === 'lee') return leePage(request, env, parts); // Leer, the reading helper page (src/lee.js)
    if (parts[0] !== 'api' || !MODULES[parts[1]]) return json({ error: 'not found' }, request, 404);
    try {
      return await MODULES[parts[1]](request, env, parts.slice(2), url, ctx);
    } catch (e) {
      console.error(parts[1], e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e)); // wrangler tail shows it
      return json({ error: 'server' }, request, 500);
    }
  },
  /* Two schedules (wrangler.toml): the hourly jobs on "23 * * * *", the Sunday reset and the
   * once-only jobs on every run of either, so the push lands within 15 minutes of its time.
   * Without a cron string (a test) the minute decides; without either, everything runs. */
  async scheduled(event, env, ctx) {
    const t = event && event.scheduledTime;
    const hourly = event && event.cron ? event.cron === '23 * * * *' : !t || new Date(t).getUTCMinutes() === 23;
    const jobs = [weekCron(env).then((w) => oracleCron(env).catch((e) => ({ error: String(e && e.name) })).then((o) => ({ ...w, oracle: o }))), waitingCron(env), dreadCron(env).then(() => archiveCron(env)), repeatCron(env).catch((e) => ({ error: String(e) })).then((r) => dueCron(env).then((d) => ({ ...r, due: d }))), REMINDERS_ON ? doorCron(env) : { skip: 'off' }, mirrorCron(env).then(() => hiscoresCron(env, Date.now(), hourly)), intakeCatchUp(env), retireOthers(env).then(() => laneMoves(env)).then(() => taskSkillsOnce(env)), weekLessons(env)]; // the last three run once, then skip (lanes: src/lanes.js, task skills: src/taskskills.js)
    jobs.push(networkCron(env), skillsCron(env), gymCron(env), cleaningCron(env), wakeCron(env, t || Date.now()));
    if (hourly) jobs.push(checkHealth(env), snapshot(env), refreshStatus(env));
    ctx.waitUntil(Promise.allSettled(jobs));
  },
  /* Email in (src/mail.js): Cloudflare Email Routing hands hub@ mail here. Nothing is ever sent
   * back: a failure is logged without content and the mail is let go, never bounced. */
  async email(message, env) {
    try {
      await receiveMail(message, env);
    } catch (e) {
      console.log('mail failed', String(e && e.name));
    }
  },
  async queue(batch, env) {
    await consume(batch, env);
  },
};

/* Once a day the cron copies the to-do list and the kitchen out of their Durable Objects into
 * KV (backup:todo, backup:kitchen), so the PC's weekly backup can take them with the rest of
 * HUB_KV through wrangler, without the admin token. */
export async function snapshot(env, now = Date.now()) {
  const last = Date.parse(await env.HUB_KV.get('backup:at'));
  if (last && now - last < 20 * 3600000) return false;
  if (env.TODO_CODE) await env.HUB_KV.put('backup:todo', JSON.stringify((await list(env, env.TODO_CODE, '/export')).data));
  if (env.KITCHEN_CODE && env.KITCHEN_STORE) await env.HUB_KV.put('backup:kitchen', JSON.stringify((await kitchen(env, env.KITCHEN_CODE, '/export')).data));
  await env.HUB_KV.put('backup:at', new Date(now).toISOString());
  return true;
}
