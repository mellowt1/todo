/* The to-do module: validation and the per task merge.
 *
 * Pure functions only, so they can be tested in Node without a Worker runtime.
 *
 * Stored document, one KV key per list (todo:<code>):
 *   { items: { [id]: Item }, tombs: { [id]: deletedAt }, rev, updated }
 *
 * Item: { id, text, section, done, doneAt, updatedAt, pos, link?, energy?, energyGuess? }
 *   section  "today" | "soon" | "someday", or a lane (LANES, 2026-10-21: "build", "fun", "others"); a done task keeps it
 *   doneAt   ms since epoch, or null while open
 *   pos      ms since epoch, sort key inside a section (newest on top)
 *   link     optional http(s) URL (a vacancy's page, set by the hub). An upsert without
 *            `link` keeps the stored one, so an app that does not know links never drops it;
 *            `link: null` removes it.
 *   energy   optional "wired" | "normal" | "drained": the energy the task takes, confirmed by
 *            Paul (Energy dial, src/energy.js, 2026-10-21). Only a confirmed level is ever picked.
 *   energyGuess  optional, the same three: a suggestion (Tidy, or the one-off pass over old tasks)
 *            that Paul has not confirmed yet. The app shows it outlined.
 *            Both behave like `link`: an upsert without the field keeps the stored one, `null`
 *            removes it, so an app or hub job that does not know them never drops them.
 *   repeat   optional { every: "week" | "2weeks" | "month" | "bins", until: "YYYY-MM-DD" | null }
 *            (2026-10-21, src/repeat.js): ticking the task off makes the next one on the schedule,
 *            from the date in its text. "bins" is the hub's bin-calendar task; the hub makes the next.
 *   series   optional, the id of the first task of a repeat, so every next one gets a fixed id.
 *   week     optional true: "this week" (2026-10-21), on top of Soon until the Sunday reset asks
 *            to keep it or take it off (src/week.js). Behaves like `link`.
 *            Both behave like `link` too.
 *   waiting  optional, the id of the Waiting on item a chase task belongs to (src/waiting.js); the
 *            app asks "did they answer?" when it is ticked. Behaves like `link` too.
 *   appt     optional true: an appointment, as Tidy read the line (2026-11-04). With no date it
 *            sits on top of Today as "No date yet" and Day lists it (src/dayplan.js). Behaves like `link`.
 *   cal      optional "YYYY-MM-DD": the date Day confirmed it has this dated task on the calendar
 *            (2026-11-04, src/dayplan.js ack). While it matches the date in the text and that day
 *            is more than two days off, the app keeps the task out of Soon behind "N on the calendar". Only the
 *            hub sets it. Behaves like `link`.
 *   skill    optional, one of TASK_SKILLS: the skill the task trains besides Woodcutting, as Tidy
 *            read it or Paul set it (2026-11-04, src/hiscores.js). Behaves like `link`.
 *   created  ms, set by the hub when the task first arrives (2026-10-22, for the Archive ledger);
 *            older tasks have none. cleanOp never takes it from an app.
 *   dread    optional 1 to 5: how much Paul dreaded it the last time he rated it (Dread meter,
 *            src/dread.js, 2026-10-22). Behaves like `link` too.
 *
 * Every op carries its own updatedAt. For each task the newest updatedAt wins, so an
 * offline phone and a desktop never overwrite each other's work on other tasks.
 * A delete leaves a tombstone so an older device cannot bring the task back.
 *
 * Per field (2026-11-25). Whole task, newest wins lost work: a hub job (the date move, a repeat,
 * the calendar ack, a skill) rewrites a task with a fresh updatedAt, so a tick or an edit made
 * offline before it and sent after it was older than the task and dropped without a word.
 * An upsert from the app may now carry `ch`, beside `item`: { field: ms } for the fields of
 * TRACK that Paul changed, with the time of each change. Such an op changes those fields only,
 * and each one only where it is newer than the last change to that same field: the tick lands on
 * top of the hub's move, and an older edit still never beats a newer one to the same field.
 * The time each field last changed is kept beside the task (doc.ats[id], { field: ms }); a task
 * without one has every field as old as its updatedAt, which is how the merge always read it.
 * An upsert without `ch` (an older app, every hub job, a new task) is taken whole as before.
 * A delete is still stopped by a newer change to a field of TRACK, but no longer by one the hub
 * made to its own fields (cal, dread, link). applyOps reports the ops that lost in `lost`.
 */

// Lanes (2026-10-21) are sections too: tasks kept apart from the three, on the app's Lanes tab.
// "others" is People in the app since 2026-12-28; "fun" is gone there and stays only so old tasks remain valid.
export const LANES = ['build', 'fun', 'others'];
export const SECTIONS = ['today', 'soon', 'someday', ...LANES];
export const ENERGY = ['wired', 'normal', 'drained'];
export const REPEATS = ['week', '2weeks', 'month', 'bins'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// The OSRS skill a task trains besides Woodcutting (Paul, 2026-11-04: "not every task is
// woodcutting"): Tidy picks one, Paul can change it; src/hiscores.js pays it on the tick.
export const TASK_SKILLS = ['slayer', 'defence', 'thieving', 'herblore', 'construction', 'smithing', 'crafting', 'cooking', 'farming', 'sailing', 'magic', 'runecraft', 'firemaking'];
// The fields the app changes, each with its own time of last change (see "Per field" above).
// `done` stands for done and doneAt together.
export const TRACK = ['text', 'section', 'done', 'pos', 'energy', 'energyGuess', 'repeat', 'week', 'appt', 'skill'];
const KEEP = ['link', 'energy', 'energyGuess', 'repeat', 'series', 'week', 'waiting', 'dread', 'appt', 'skill', 'cal']; // left out of an upsert: the stored value stays
export const ID = /^[a-z0-9]{8,32}$/;
export const CODE = /^[a-z0-9]{16}$/;
export const MAX_TEXT = 500;
export const MAX_LINK = 800;
export const MAX_OPS = 200;
export const MAX_ITEMS = 10000;
export const TOMB_DAYS = 90;
const DAY = 24 * 3600 * 1000;
const MIN_TIME = Date.UTC(2020, 0, 1);
const SKEW = 5 * 60 * 1000; // a clock more than five minutes ahead is clamped to now

export function emptyDoc() {
  return { items: {}, tombs: {}, rev: 0, updated: null };
}

function cleanTime(v, now, allowNull) {
  if (v === null && allowNull) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < MIN_TIME) return undefined;
  return Math.round(Math.min(n, now + SKEW));
}

// Collapse whitespace the way the app shows it. Control characters are dropped.
// app/app.js has the same function; keep the two identical.
export function cleanText(v) {
  if (typeof v !== 'string') return null;
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > MAX_TEXT) return null;
  return t;
}

/* An http(s) URL, at most MAX_LINK long, or null. */
export function cleanLink(v) {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || s.length > MAX_LINK || !/^https?:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch (e) {
    return null;
  }
}

/* One op in, one clean op out, or null. Anything not on the whitelist is dropped. */
export function cleanOp(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const it = raw.item;
  if (!it || typeof it !== 'object' || typeof it.id !== 'string' || !ID.test(it.id)) return null;
  const updatedAt = cleanTime(it.updatedAt, now, false);
  if (updatedAt === undefined) return null;

  if (raw.op === 'delete') return { op: 'delete', item: { id: it.id, updatedAt } };
  if (raw.op !== 'upsert') return null;

  const text = cleanText(it.text);
  if (text === null) return null;
  if (!SECTIONS.includes(it.section)) return null;
  const done = it.done === true;
  const doneAt = done ? cleanTime(it.doneAt, now, false) : null;
  if (doneAt === undefined) return null;
  const pos = cleanTime(it.pos, now, false);
  if (pos === undefined) return null;
  const item = { id: it.id, text, section: it.section, done, doneAt, updatedAt, pos };
  if (it.link === null) item.link = null;
  else if (it.link !== undefined) {
    item.link = cleanLink(it.link);
    if (item.link === null) return null;
  }
  for (const f of ['energy', 'energyGuess']) {
    if (it[f] === null) item[f] = null;
    else if (it[f] !== undefined) {
      if (!ENERGY.includes(it[f])) return null;
      item[f] = it[f];
    }
  }
  if (it.repeat === null) item.repeat = null;
  else if (it.repeat !== undefined) {
    const r = cleanRepeat(it.repeat);
    if (!r) return null;
    item.repeat = r;
  }
  if (it.week === null || it.week === false) item.week = null;
  else if (it.week !== undefined) {
    if (it.week !== true) return null;
    item.week = true;
  }
  if (it.series === null) item.series = null;
  else if (it.series !== undefined) {
    if (typeof it.series !== 'string' || !ID.test(it.series)) return null;
    item.series = it.series;
  }
  if (it.waiting === null) item.waiting = null;
  else if (it.waiting !== undefined) {
    if (typeof it.waiting !== 'string' || !ID.test(it.waiting)) return null;
    item.waiting = it.waiting;
  }
  // An appointment (Tidy, 2026-11-04): with no date it stays on top of Today and Day lists it.
  if (it.appt === null || it.appt === false) item.appt = null;
  else if (it.appt !== undefined) {
    if (it.appt !== true) return null;
    item.appt = true;
  }
  // On the calendar (2026-11-04): the date Day confirmed for an appointment.
  if (it.cal === null) item.cal = null;
  else if (it.cal !== undefined) {
    if (typeof it.cal !== 'string' || !DATE.test(it.cal) || Number.isNaN(Date.parse(it.cal))) return null;
    item.cal = it.cal;
  }
  if (it.skill === null) item.skill = null;
  else if (it.skill !== undefined) {
    if (!TASK_SKILLS.includes(it.skill)) return null;
    item.skill = it.skill;
  }
  if (it.dread === null) item.dread = null;
  else if (it.dread !== undefined) {
    if (![1, 2, 3, 4, 5].includes(it.dread)) return null;
    item.dread = it.dread;
  }
  const ch = cleanCh(raw.ch, updatedAt, now);
  return ch ? { op: 'upsert', item, ch } : { op: 'upsert', item };
}

/* `ch` of an upsert: { field: ms } for fields of TRACK, no time later than the op's own.
 * Anything else, or one bad time, and the op has none: it is then taken whole, as before. */
function cleanCh(v, updatedAt, now) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const f of TRACK) {
    if (v[f] === undefined) continue;
    const t = cleanTime(v[f], now, false);
    if (t === undefined) return null;
    out[f] = Math.min(t, updatedAt);
  }
  return out;
}

/* { every, until } with a known every and a real date or null, or null. */
export function cleanRepeat(v) {
  if (!v || typeof v !== 'object' || !REPEATS.includes(v.every)) return null;
  const until = v.until === undefined || v.until === null ? null : v.until;
  if (until !== null && (typeof until !== 'string' || !DATE.test(until) || Number.isNaN(Date.parse(until)))) return null;
  return { every: v.every, until };
}

/* Validate a batch. Returns { ops, rejected } or { error }.
 * A bad op is skipped on its own and reported back by index, so one broken task
 * never holds up the others. Only a malformed batch as a whole is an error. */
export function cleanBatch(body, now = Date.now()) {
  const list = body && Array.isArray(body.ops) ? body.ops : Array.isArray(body) ? body : null;
  if (!list) return { error: 'ops required' };
  if (list.length === 0) return { error: 'ops empty' };
  if (list.length > MAX_OPS) return { error: 'too many ops' };
  const ops = [];
  const rejected = [];
  list.forEach((raw, index) => {
    const op = cleanOp(raw, now);
    if (op) ops.push(op);
    else rejected.push(index);
  });
  return { ops, rejected };
}

// Two versions of a task hold the same value in a field of TRACK. Off and missing are the same.
function same(f, a, b) {
  if (f === 'done') return !!a.done === !!b.done;
  if (f === 'repeat') return JSON.stringify(a.repeat || null) === JSON.stringify(b.repeat || null);
  return (a[f] === undefined || a[f] === false ? null : a[f]) === (b[f] === undefined || b[f] === false ? null : b[f]);
}

/* Apply clean ops to a document. Mutates and returns { doc, changed, lost }.
 * Ties go to what is already stored, which makes a resent batch a no-op.
 * lost: the indexes (into ops) of the ops that a newer change kept from landing, in full or in
 * part. A resent op is never one of them: what it asks for is already there. */
export function applyOps(doc, ops) {
  let changed = false;
  const lost = [];
  const ats = doc.ats || (doc.ats = {});
  // When a field of the stored task last changed. With nothing kept: when the task did.
  const at = (cur, f) => (ats[cur.id] && ats[cur.id][f] !== undefined ? ats[cur.id][f] : cur.updatedAt);
  ops.forEach(({ op, item, ch }, index) => {
    const cur = doc.items[item.id];
    const tomb = doc.tombs[item.id];
    if (op === 'upsert' && ch && cur) {
      // The app's fields only, each where it is newer than that field's last change.
      const next = { ...cur };
      const stamps = {};
      let moved = false;
      let set = false;
      let miss = false;
      for (const f of TRACK) {
        stamps[f] = at(cur, f);
        if (ch[f] === undefined || item[f] === undefined) continue;
        if (stamps[f] < ch[f]) {
          stamps[f] = ch[f];
          moved = true;
          if (same(f, cur, item)) continue;
          if (f === 'done') { next.done = item.done; next.doneAt = item.doneAt; }
          else if (item[f] === null) delete next[f];
          else next[f] = item[f];
          set = true;
        } else if (!same(f, cur, item)) miss = true;
      }
      if (miss) lost.push(index);
      if (!moved) return;
      ats[item.id] = stamps;
      // A changed task is newer than what was stored, so every hub job and older app reads it as
      // the latest; and updatedAt is never older than the time of any of its fields.
      const updatedAt = Math.max(item.updatedAt, cur.updatedAt + (set ? 1 : 0));
      if (set || updatedAt !== cur.updatedAt) doc.items[item.id] = { ...next, updatedAt };
      changed = true;
    } else if (op === 'upsert') {
      if (tomb !== undefined && tomb >= item.updatedAt) { if (tomb > item.updatedAt) lost.push(index); return; }
      if (cur && cur.updatedAt >= item.updatedAt) {
        if (cur.updatedAt > item.updatedAt && TRACK.some((f) => item[f] !== undefined && !same(f, cur, item))) lost.push(index);
        return;
      }
      const next = { ...item };
      // `created`: stamped once, by the hub, when a task first arrives (never sent by an app).
      if (cur) { if (cur.created) next.created = cur.created; else delete next.created; }
      else if (!Number.isFinite(next.created)) next.created = item.updatedAt;
      for (const f of KEEP) {
        if (next[f] === undefined && cur && cur[f]) next[f] = cur[f];
        if (next[f] === null) delete next[f];
      }
      // Taken whole: the fields it changed are as new as the op, the others keep their time.
      if (cur) ats[item.id] = Object.fromEntries(TRACK.map((f) => [f, same(f, cur, next) ? at(cur, f) : item.updatedAt]));
      else delete ats[item.id];
      doc.items[item.id] = next;
      if (tomb !== undefined) delete doc.tombs[item.id];
      changed = true;
    } else {
      // A newer task stops an older delete, unless every change since was to a field the app
      // never edits (the hub's cal, dread, link): then it is still the task Paul deleted.
      if (cur && cur.updatedAt > item.updatedAt && TRACK.some((f) => at(cur, f) > item.updatedAt)) { lost.push(index); return; }
      if (tomb !== undefined && tomb >= item.updatedAt) return;
      delete doc.items[item.id];
      delete ats[item.id];
      doc.tombs[item.id] = item.updatedAt;
      changed = true;
    }
  });
  return { doc, changed, lost };
}

export function pruneTombs(doc, now = Date.now()) {
  const cutoff = now - TOMB_DAYS * DAY;
  let n = 0;
  for (const [id, at] of Object.entries(doc.tombs)) {
    if (at < cutoff) {
      delete doc.tombs[id];
      n++;
    }
  }
  return n;
}

/* Open tasks with their section and nothing else. What Odysseus gets. */
export function openView(doc) {
  return Object.values(doc.items)
    .filter((i) => !i.done)
    .sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section) || b.pos - a.pos)
    .map((i) => ({ text: i.text, section: i.section }));
}

export function itemList(doc) {
  return Object.values(doc.items);
}

/* Compare two secrets without leaking how many leading characters match. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  const len = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < len; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

export function bearer(request) {
  const h = request.headers.get('Authorization') || '';
  const m = h.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : '';
}
