/* Lift: changes to the routines, asked for in Claude Desktop (lift repo, connector/).
 *
 *   GET  /api/lift/:code/changes   -> { waiting: [{ id, at, ...change }], recent: [{ ..., state, note, doneAt }], latest }
 *        waiting oldest first; recent = what the phone answered in the last 30 days, oldest first;
 *        latest = the start of the newest workout paul-hub knows, so an old copy of Lift on another
 *        device can see it is behind and leaves the changes for the phone
 *   POST { changes: [change] }     -> { ok, ids }      at most 20 at a time, 100 waiting
 *   POST { answers: [{ id, state, note }] } -> { ok }  state: done | failed | undone | cancelled
 *
 * change = { op: 'add', routine, item, after?, make? }          after: an exId in the routine, or 'first'
 *        | { op: 'replace', routine, exId, item, make? }
 *        | { op: 'edit', routine, exId, sets?, lo? + hi?, target?, after? }
 *        | { op: 'remove', routine, exId }
 *        | { op: 'new', routine, name, items: [item], make? }    routine = the new routine's id
 * item = { exId, sets, lo? + hi?, target? }; make = [{ id: 'c-…', name, muscle, equip, kind }], exercises Lift lacks.
 * Only routines can change: nothing here reaches a logged workout. Lift does the work (applyChange in
 * its logic.js); the hub checks shapes and keeps the queue. D1: lift_changes (0018). */

const DAY = 86400000;
const MAX_WAITING = 100;
const ID = /^[A-Za-z0-9:_.,'()&/ -]{1,120}$/;
const ANSWERS = new Set(['done', 'failed', 'undone', 'cancelled']);
const KINDS = new Set(['wr', 'r', 't']);
const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const id = (v) => (typeof v === 'string' && ID.test(v) ? v : null);
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

function goal(it) {
  const out = {};
  if (it.lo != null || it.hi != null) {
    const lo = int(it.lo, 1, 100), hi = int(it.hi, 1, 100);
    if (!lo || !hi || lo > hi) return null;
    Object.assign(out, { lo, hi });
  }
  if (it.target != null) { const t = str(it.target, 20); if (!t) return null; out.target = t; }
  return out;
}
function item(it) {
  if (!it || typeof it !== 'object') return null;
  const exId = id(it.exId), sets = int(it.sets, 1, 10), g = goal(it);
  return exId && sets && g ? { exId, sets, ...g } : null;
}
function make(list) {
  const out = (Array.isArray(list) ? list : []).slice(0, 20).map((e) => ({ id: id(e && e.id), name: str(e && e.name, 80), muscle: str(e && e.muscle, 20), equip: str(e && e.equip, 20), kind: e && e.kind }));
  return out.every((e) => e.id && e.id.startsWith('c-') && e.name && e.muscle && e.equip && KINDS.has(e.kind)) ? out : null;
}

/* Pure: one change with a known shape, or null. */
export function cleanChange(c) {
  if (!c || typeof c !== 'object') return null;
  const routine = id(c.routine);
  if (!routine) return null;
  const made = make(c.make);
  if (!made) return null;
  const extra = made.length ? { make: made } : {};
  const after = c.after == null ? {} : id(c.after) ? { after: c.after } : null;
  if (!after) return null;
  if (c.op === 'add') { const it = item(c.item); return it && { op: 'add', routine, item: it, ...after, ...extra }; }
  if (c.op === 'new') {
    const name = str(c.name, 60), items = (Array.isArray(c.items) ? c.items : []).map(item);
    return name && items.length && items.length <= 30 && items.every(Boolean) ? { op: 'new', routine, name, items, ...extra } : null;
  }
  const exId = id(c.exId);
  if (!exId) return null;
  if (c.op === 'remove') return { op: 'remove', routine, exId };
  if (c.op === 'replace') { const it = item(c.item); return it && { op: 'replace', routine, exId, item: it, ...extra }; }
  if (c.op === 'edit') {
    const g = goal(c), sets = c.sets == null ? {} : int(c.sets, 1, 10) ? { sets: c.sets } : null;
    if (!g || !sets) return null;
    const what = { ...sets, ...g, ...after };
    return Object.keys(what).length ? { op: 'edit', routine, exId, ...what } : null;
  }
  return null;
}

const row = (r) => ({ ...JSON.parse(r.change), id: r.id, at: r.at, ...(r.state === 'waiting' ? {} : { state: r.state, note: r.note, doneAt: r.done_at }) });

/* Called by handleLift for /api/lift/:code/changes once the code checked out. */
export async function handleLiftChanges(request, env, json, latest, now = Date.now()) {
  const db = env.HUB_DB;
  if (request.method === 'GET') {
    const waiting = await db.prepare("SELECT * FROM lift_changes WHERE state = 'waiting' ORDER BY at, rowid").all();
    const recent = await db.prepare("SELECT * FROM lift_changes WHERE state != 'waiting' AND done_at > ? ORDER BY done_at DESC, rowid DESC LIMIT 50").bind(new Date(now - 30 * DAY).toISOString()).all();
    return json({ waiting: waiting.results.map(row), recent: recent.results.map(row).reverse(), latest }, request);
  }
  if (request.method !== 'POST') return json({ error: 'method' }, request, 405);
  const text = await request.text();
  if (text.length > 100000) return json({ error: 'too large' }, request, 413);
  let body;
  try { body = JSON.parse(text); } catch (e) { return json({ error: 'bad json' }, request, 400); }
  const at = new Date(now).toISOString();
  if (body && Array.isArray(body.changes)) {
    const list = body.changes.map(cleanChange);
    if (!list.length || list.length > 20 || !list.every(Boolean)) return json({ error: 'bad change' }, request, 400);
    const n = await db.prepare("SELECT COUNT(*) AS n FROM lift_changes WHERE state = 'waiting'").first();
    if (n.n + list.length > MAX_WAITING) return json({ error: 'too many waiting' }, request, 409);
    const ids = list.map(() => crypto.randomUUID());
    await db.batch(list.map((c, i) => db.prepare('INSERT INTO lift_changes (id, at, change) VALUES (?, ?, ?)').bind(ids[i], at, JSON.stringify(c))));
    return json({ ok: true, ids }, request);
  }
  if (body && Array.isArray(body.answers)) {
    const list = body.answers.slice(0, 200).filter((a) => a && id(a.id) && ANSWERS.has(a.state));
    // The first answer stands, but Undo on the phone may follow a done.
    if (list.length) await db.batch(list.map((a) => db.prepare("UPDATE lift_changes SET state = ?, note = ?, done_at = ? WHERE id = ? AND (state = 'waiting' OR (state = 'done' AND ? = 'undone'))").bind(a.state, str(a.note, 120), at, a.id, a.state)));
    return json({ ok: true }, request);
  }
  return json({ error: 'changes or answers required' }, request, 400);
}
