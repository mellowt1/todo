/* To-do. One list, three sections, done history. Vanilla, no build step.
 *
 * Data flow
 *   The list lives in localStorage and is shown at once. Every change is an op on one
 *   task, kept in a queue (one op per task, the latest wins) and sent in a debounced
 *   batch. The screen always shows the last server copy with the queue laid on top,
 *   so offline changes show immediately and survive a reload. While the page is
 *   visible it polls with ?since=<rev>, which costs nothing when nothing moved.
 */
(() => {
  'use strict';

  /* Switched off (Paul, 2026-12-06: "hide from UI, keep data"). Nothing is deleted: the code, the hub
   * routes and the data all stay. To bring a feature back, take its name out of this list.
   * app.css hides the entry points ([data-off~="name"]); the guards marked OFF stop it opening itself. */
  const OFF = new Set(['desk', 'dread', 'restless', 'archive', 'letters', 'energyDial', 'slayer', 'weekFlag',
    // The look of 2026-12-28 (Things 3 + Tiimo, his pick A): no energy in the edit sheet, no folds in
    // Soon (every date shows), and the RuneScape skills and XP on the Done page only.
    'energy', 'folds', 'skillsOut']);
  document.documentElement.dataset.off = [...OFF].join(' ');

  const SECTIONS = ['today', 'soon', 'someday'];
  // Lanes (2026-10-21): tasks kept apart from the three sections, all on one Lanes tab on the
  // phone (grouped), a line each in the PC sidebar. A lane is a task's section like any other.
  // Two since 2026-12-28, from two months of use: People (the hub's 'others': what Paul owes someone,
  // who he wants to see) and Build. Fun is gone; a task the hub still files there shows in Someday
  // (computeView). And Soon is for tasks with a date: one without is asked for its day (askReturn).
  const LANES = ['others', 'build'];
  // People (Others until 2026-12-28, first 2026-10-22): tasks done for other people. The person is the name in front of the
  // text ("Nick: taxes overview"); the lane shows it small under the task.
  // The same rule as the Energy section's PERSON (worker/src/energy.js), with the name captured.
  const FOR_WHOM = /^(\p{Lu}[\p{L}'-]{1,23}): /u;
  const personOf = (it) => { const m = it.text.match(FOR_WHOM); return m && !NOT_A_PERSON.has(m[1]) ? m[1] : ''; };
  const PLACES = SECTIONS.concat(LANES); // everywhere a task can be
  const LABEL = { today: 'Today', soon: 'Soon', someday: 'Someday', done: 'Done', lanes: 'Someday', build: 'Build', others: 'People' };
  // The phone's third tab, Someday, holds the lanes under their heads and then Someday itself
  // (2026-12-28). Its key is still 'lanes'. The PC sidebar keeps a line for each.
  const LATER = LANES.concat('someday');
  // Where a new task lands: the section on screen; Someday from the phone's Someday tab.
  const addTo = () => (ui.section === 'lanes' ? 'someday' : ui.section);
  // Someday, when OFF: gone from the tabs, the sidebar and every place picker while they
  // hold no open task. One with a task in it (Tidy may still put one there) shows, so a task is
  // never out of sight; so does the one on screen.
  // Worked out on every draw (renderChrome), which follows every change to the list.
  const HIDE_EMPTY = { someday: 'laneSomeday' };
  let gonePlaces = new Set();
  const placeShown = (s) => !gonePlaces.has(s);
  function paintGone() {
    const keep = new Set(Object.values(items).filter((i) => !i.done).map((i) => i.section));
    gonePlaces = new Set(Object.keys(HIDE_EMPTY).filter((s) => OFF.has(HIDE_EMPTY[s]) && !keep.has(s) && s !== ui.section));
    document.documentElement.dataset.gone = [...gonePlaces].join(' ');
  }
  const EMPTY = { today: 'Nothing for today.', soon: 'Nothing coming up.', someday: 'Nothing for someday.', lanes: 'Nothing for someday.', build: 'No app ideas waiting.', others: 'Nothing for anyone right now.' };
  const LEVELS = ['wired', 'normal', 'drained'];
  const LNAME = { wired: 'Wired', normal: 'Normal', drained: 'Drained' };
  const FILL = { wired: 12.75, normal: 7.45, drained: 2.65 }; // of the 12.75 inside the kit battery
  // A battery whose fill is the level. label: an image with a name; without, decoration.
  // Kit v2: the kit's battery outline, its 24 grid cropped to the battery so the box stays 20 x 12,
  // and the level as a data mark (data-art) inside it.
  const battSvg = (level, label) => '<svg class="ic batt" width="20" height="12" viewBox="1.58 5.75 20.84 12.5"' + (label ? ' role="img" aria-label="' + label + '"' : ' aria-hidden="true"') + '>' +
    '<use href="#i-battery" width="24" height="24"/>' +
    '<g data-art><rect x="4.375" y="9.375" width="' + FILL[level] + '" height="5.25" rx="1" fill="currentColor" stroke="none"/></g></svg>';
  const MAX_TEXT = 500;
  const MAX_BATCH = 200;
  const MAX_BODY = 150000;
  const DEBOUNCE = 1200;
  const POLL = 10000;
  const TOAST_MS = 4000;

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const isLocal = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  const apiParam = params.get('api') || '';
  // The checks run on piles of made-up tasks without a level; on localhost ?noforce keeps Sort and Waiting on from opening by themselves.
  const noForce = isLocal && params.has('noforce');
  const API = (/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)/.test(apiParam)
    ? apiParam
    : isLocal ? 'http://localhost:8787' : 'https://paul-hub.paul-o-a04.workers.dev').replace(/\/+$/, '');
  const desk = matchMedia('(min-width: 900px)');

  /* Every request to the hub goes through hub() and is given up after a set wait (2026-11-26; the
   * list sync had this since 2026-11-25). A request the network never answers (a dead connection,
   * iOS freezing the page mid-send) used to wait for good, with its sheet on "Loading" or its
   * button off. Now it ends as a failed request does: it rejects with a TypeError, as fetch does
   * when the connection drops, so each caller's own failure path runs. The wait covers reading
   * the answer too, so what comes back has its body in hand: ok, status and json() only.
   * An AbortController, not AbortSignal.timeout(), which older iPhones do not have.
   *   HUB_WAIT     the hub answers from its own storage.
   *   TIDY_WAIT    Tidy: after this the task stays as typed, however late Claude answers.
   *   OUT_WAIT     the hub asks Spotify first; its own limits there (8 or 10 s a call) add up to
   *                about 43 s at worst (Play), 26 s (his playlists), 16 s (reading a link).
   *   CLAUDE_WAIT  the hub waits for Claude (Desk, Intake, a letter's choice, the energy guesses,
   *                a new playlist): one full try on its side is 120 s (worker/src/intake.js). */
  const HUB_WAIT = 15000;
  const TIDY_WAIT = 20000;
  const OUT_WAIT = 45000;
  const CLAUDE_WAIT = 130000;
  async function hub(url, init, wait = HUB_WAIT) {
    const stop = new AbortController();
    let late = false;
    const timer = setTimeout(() => { late = true; stop.abort(); }, wait);
    try {
      const r = await fetch(url, Object.assign({}, init, { signal: stop.signal }));
      const body = await r.text();
      return { ok: r.ok, status: r.status, json: async () => JSON.parse(body) };
    } catch (e) {
      // Shown as it is where a caller shows the hub's own words (Restless, Music, Waiting on).
      throw late ? new TypeError('No answer from the hub. Try again.') : e;
    } finally {
      clearTimeout(timer);
    }
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- Motion (the shared kit; the tokens live in app.css) ----------
   * One curve (--ease, no overshoot anywhere), four timings: press 120, exit 200, move 300, sheet
   * 450. --ease-out is only for the check stroke draw. Reduced motion: every timing is 150ms and
   * nothing moves (M.dist 0), so slides become fades. */
  const M = {};
  function readMotion() {
    const cs = getComputedStyle(document.documentElement);
    const num = (name, d) => { const v = parseFloat(cs.getPropertyValue(name)); return isNaN(v) ? d : v; };
    M.press = num('--t-press', 120);
    M.exit = num('--t-exit', 200);
    M.move = num('--t-move', 300);
    M.sheet = num('--t-sheet', 450);
    M.dist = num('--dist', 1); // 0 under reduced motion, so slides become fades
    M.ease = cs.getPropertyValue('--ease').trim() || 'cubic-bezier(.32, .72, 0, 1)';
    M.easeOut = cs.getPropertyValue('--ease-out').trim() || 'cubic-bezier(.23, 1, .32, 1)';
    M.reduced = reduced.matches;
  }
  readMotion();
  reduced.addEventListener('change', readMotion);

  // Resolves true when the animation ran to its end and false when it was cut short,
  // so a cancelled animation never throws and never leaves a lock behind.
  function play(el, frames, o) {
    const a = el.animate(frames, Object.assign({ duration: M.move, easing: M.ease }, o));
    const p = a.finished.then(() => true, () => false);
    p.anim = a;
    return p;
  }
  // An exit keeps its last frame until the caller hides the element and calls rest().
  const exits = new WeakMap();
  function leave(el, frames, o) {
    rest(el);
    const p = play(el, frames, Object.assign({ duration: M.exit, fill: 'forwards' }, o));
    exits.set(el, p.anim);
    return p.then((ok) => ok && exits.get(el) === p.anim);
  }
  function rest(el) {
    const a = exits.get(el);
    if (!a) return;
    exits.delete(el);
    a.cancel();
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Speed over the last 100ms of samples ({ t, v }), in px per ms. A finger held still reads 0.
  function speed(pts) {
    const t = performance.now();
    const p = pts.filter((s) => t - s.t <= 100);
    if (p.length < 2) return 0;
    const a = p[0], b = p[p.length - 1];
    return (b.v - a.v) / Math.max(1, b.t - a.t);
  }
  function sample(pts, v) {
    const t = performance.now();
    pts.push({ t, v });
    while (pts.length && t - pts[0].t > 100) pts.shift();
  }

  /* A small tap under the finger (Paul, 2026-11-04). iPhone Safari has no vibrate, but toggling a
   * hidden switch control ticks the Taptic Engine (Safari 17.4 and on); elsewhere a short vibrate.
   * Quietly nothing where neither works, and the focus stays where it was. */
  const tap = (() => {
    let label = null;
    try {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('switch', '');
      input.id = 'tapSwitch';
      input.tabIndex = -1;
      label = document.createElement('label');
      label.htmlFor = 'tapSwitch';
      for (const el of [input, label]) { el.className = 'tap-switch'; el.setAttribute('aria-hidden', 'true'); }
      document.body.append(input, label);
    } catch (e) { label = null; }
    return () => {
      try {
        if (navigator.vibrate) { navigator.vibrate(8); return; }
        if (!label) return;
        const was = document.activeElement;
        label.click();
        if (was && document.activeElement !== was) was.focus({ preventScroll: true });
      } catch (e) { /* no tap */ }
    };
  })();

  // A number that turns over: the old one leaves upward as the new one comes in from below.
  function rollTo(el, text) {
    if (el.dataset.v === text) return;
    const first = el.dataset.v === undefined;
    el.dataset.v = text;
    const old = el.lastElementChild;
    const next = document.createElement('span');
    next.textContent = text;
    if (first || !old || M.reduced || !el.offsetParent) { el.replaceChildren(next); return; }
    old.setAttribute('aria-hidden', 'true');
    old.classList.add('roll-out'); // out of the text a reader or a check takes
    el.append(next);
    play(old, [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-100%)', opacity: 0 }]).then(() => old.remove());
    play(next, [{ transform: 'translateY(100%)', opacity: 0 }, { transform: 'none', opacity: 1 }]);
  }

  /* ---------- One quiet live region ---------- */
  // #say is the only thing a screen reader hears by itself. Emptied first and filled a frame
  // later, so the same words twice are read twice.
  let sayFrame = 0;
  function say(text) {
    const el = $('say');
    cancelAnimationFrame(sayFrame);
    el.textContent = '';
    sayFrame = requestAnimationFrame(() => { el.textContent = text; });
  }

  /* ---------- Storage (every access guarded; private mode can throw) ---------- */
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } },
  };

  /* ---------- The code in the link ---------- */
  let code = (params.get('c') || '').trim().toLowerCase();
  if (/^[a-z0-9]{16}$/.test(code)) {
    store.set('todo.code', code);
  } else {
    code = store.get('todo.code') || '';
    if (/^[a-z0-9]{16}$/.test(code)) {
      // Put it back in the address, so Add to Home Screen keeps it.
      params.set('c', code);
      history.replaceState(null, '', location.pathname + '?' + params.toString());
    }
  }
  if (!/^[a-z0-9]{16}$/.test(code)) {
    $('nocode').hidden = false;
    return;
  }

  /* Views: which screens and sheets get opened, counted on this phone per day and sent to paul-hub
   * in one small beacon when the app is hidden (POST /api/views/:code, text/plain, no preflight).
   * Names only, never content. Nothing is sent without a code, so other people's phones send nothing.
   * Counts wait in localStorage until a beacon is queued; at most 60 names a day, 8 days kept.
   *
   *   Views.view('sheet:edit')   count one opening
   *   Views.flush()              send what is waiting now (called on hide)
   *
   * ADAPT per app: APP, the storage KEY's prefix, hub() (the hub base URL the app already uses),
   * code() (the code the app already has, or '' when it has none), who() ('' except Kitchen).
   * Here: below the code check, so a phone without a code counts nothing. Counted: a tab (setSection),
   * a sheet or the confirm Paul opened (modal), the move menu, the desktop add field, Soon's folds. */
  const Views = (() => {
    const APP = 'todo';                        // todo | morning | lift | kitchen | feeling | door
    const KEY = APP + '.views';                // apps on one origin share localStorage: keep the app in the key
    const hub = () => API;
    const code = () => { const c = store.get('todo.code'); return /^[a-z0-9]{16}$/.test(c || '') ? c : ''; }; // the app's own code; '' = send nothing
    const who = () => '';
    const MAX_NAMES = 60, KEEP_DAYS = 8;
    const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const load = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); return v && typeof v === 'object' ? v : {}; } catch { return {}; } };
    const save = (v) => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch {} };
    function view(name) {
      if (!/^[a-z0-9][a-z0-9:._-]{0,39}$/.test(name)) return;
      const all = load(), d = today(), day = all[d] || (all[d] = {});
      if (!(name in day) && Object.keys(day).length >= MAX_NAMES) return;
      day[name] = Math.min((day[name] || 0) + 1, 2000);
      const keep = Object.keys(all).sort().slice(-KEEP_DAYS);
      save(Object.fromEntries(keep.map((k) => [k, all[k]])));
    }
    function flush() {
      const c = code(), days = load();
      if (!c || !Object.keys(days).length || !navigator.sendBeacon) return;
      const body = JSON.stringify(who() ? { app: APP, who: who(), days } : { app: APP, days });
      try { if (navigator.sendBeacon(`${hub()}/api/views/${encodeURIComponent(c)}`, new Blob([body], { type: 'text/plain' }))) save({}); } catch {}
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush(); else view('open');
    });
    view('open');
    return { view, flush };
  })();

  const KEY = 'todo.v1.' + code;
  const ui = Object.assign({ section: 'today', nudged: false, installOff: false }, store.get('todo.ui') || {});
  const saveUi = () => store.set('todo.ui', ui);
  // Waiting on (the Waiting section below): the hub's list, read here early because Today's chase
  // rows draw from it (Phase 3).
  let waiting = Object.assign({ items: [], open: 0, due: 0, names: [] }, store.get('todo.waiting') || {});
  const SNOOZE_DAYS = 3;
  const saved = store.get(KEY);
  const st = saved && typeof saved === 'object'
    ? { server: saved.server || {}, rev: saved.rev || 0, queue: Array.isArray(saved.queue) ? saved.queue : [] }
    : { server: {}, rev: 0, queue: [] };
  let loaded = !!saved; // false only on a cold start with no local copy
  const save = () => store.set(KEY, st);

  let view = 'list'; // 'list' | 'done'
  let items = {};
  // The Dread meter's timer (see Dread): { task, name, startedAt, dread, source } or null. Up here
  // because a row draws it.
  // OFF dread: no timer here (the stored one stays stored), so a tick never says how long it took.
  let run = OFF.has('dread') ? null : store.get('todo.dread') || null;
  // Archive's decision line (see Archive): { due: [{ task, name, section, skips }], archived }.
  let fate = Object.assign({ due: [], archived: 0 }, store.get('todo.fate') || {});
  const justAdded = new Set();

  /* ---------- Model ---------- */
  function computeView() {
    const m = Object.assign({}, st.server);
    for (const o of st.queue) {
      if (o.op === 'delete') delete m[o.item.id];
      else m[o.item.id] = o.item;
    }
    for (const id in m) if (m[id].section === 'fun') m[id] = Object.assign({}, m[id], { section: 'someday' });
    items = m;
  }

  let lastStamp = 0;
  // The Worker refuses times before 2020, so a phone with a wrong clock still gets a usable stamp.
  const MIN_TIME = Date.UTC(2020, 0, 1) + 1;
  const now = () => Math.max(Date.now(), MIN_TIME);
  function stamp() {
    lastStamp = Math.max(now(), lastStamp + 1);
    return lastStamp;
  }

  function newId() {
    const a = 'abcdefghijklmnopqrstuvwxyz0123456789';
    const b = crypto.getRandomValues(new Uint8Array(16));
    let s = '';
    for (const x of b) s += a[x % 36];
    return s;
  }

  // Same as cleanText in worker/src/todo.js, so the Worker never refuses what the app sends.
  function cleanText(v) {
    const t = String(v || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT).trim() : t;
  }

  /* What an upsert changes (2026-11-25, worker/src/todo.js "Per field"): { field: ms } for the
   * fields that differ from the task as it stood on screen, with the time of each change, kept
   * across the ops this one replaces in the queue. The Worker then changes those fields only, so
   * a tick made offline still lands when the hub rewrote the task in between. null: a new task, one
   * still waiting whole in the queue, or a change to a field the hub owns; it goes whole, as before.
   * CHANGES is TRACK in worker/src/todo.js; keep the two the same. */
  const CHANGES = ['text', 'section', 'done', 'pos', 'energy', 'energyGuess', 'repeat', 'week', 'appt', 'skill'];
  function changesOf(item, prev) {
    const base = items[item.id];
    if (!base || (prev && !prev.ch)) return null;
    const plain = (v) => (v === undefined || v === null || v === false ? null : typeof v === 'object' ? JSON.stringify([v.every, v.until || null]) : v);
    const ch = Object.assign({}, prev && prev.ch);
    for (const k of Object.keys(item)) {
      if (k === 'id' || k === 'updatedAt' || plain(item[k]) === plain(base[k])) continue;
      const f = k === 'doneAt' ? 'done' : k;
      if (!CHANGES.includes(f)) return null;
      ch[f] = item.updatedAt;
    }
    return ch;
  }

  function enqueue(op) {
    const ch = op.op === 'upsert' ? changesOf(op.item, st.queue.find((o) => o.item.id === op.item.id)) : null;
    if (ch) op.ch = ch;
    st.queue = st.queue.filter((o) => o.item.id !== op.item.id);
    st.queue.push(op);
    save();
    computeView();
    render();
    scheduleFlush();
  }

  function upsert(it) {
    enqueue({ op: 'upsert', item: {
      id: it.id, text: it.text, section: it.section, done: !!it.done,
      doneAt: it.done ? it.doneAt : null, pos: it.pos, updatedAt: stamp(),
      ...(it.link ? { link: it.link } : {}), // set by the hub (a vacancy's page); the app only keeps it
      // The Energy dial: a confirmed level and a guess. Left out, the hub keeps them; null clears.
      ...(it.energy !== undefined ? { energy: it.energy } : {}),
      ...(it.energyGuess !== undefined ? { energyGuess: it.energyGuess } : {}),
      ...(it.repeat !== undefined ? { repeat: it.repeat } : {}), // null takes a repeat off
      ...(it.week !== undefined ? { week: it.week === true ? true : null } : {}), // "this week"
      ...(it.series ? { series: it.series } : {}),
      ...(it.waiting ? { waiting: it.waiting } : {}), // a chase task's Waiting on item, set by the hub
      ...(it.appt !== undefined ? { appt: it.appt === true ? true : null } : {}), // Tidy read it as an appointment
      ...(it.skill !== undefined ? { skill: TASK_SKILLS.includes(it.skill) ? it.skill : null } : {}), // the skill it trains
    } });
  }

  function remove(id) {
    enqueue({ op: 'delete', item: { id, updatedAt: stamp() } });
  }

  // Dates drive placement (2026-10-21). Soon: dated tasks first, by date and time, then the rest,
  // newest first. Today: what is due today or earlier first, then the rest. Someday: newest first.
  // The hub moves a task into Today on its day (worker/src/due.js).
  function dueKey(it) {
    const p = nameParts(it);
    return p.due ? p.due + ' ' + (p.time || '') : null;
  }
  // Soon: a repeating task folds away under one quiet "3 repeats" line at the bottom (2026-11-04).
  // It is not waiting on Paul, so it is not counted either; the hub still brings each one into
  // Today on its day. A This week flag keeps it in the list.
  const folds = (it) => !OFF.has('folds') && it.section === 'soon' && !!(it.repeat && it.repeat.every) && it.week !== true;
  let repsOpen = false; // the fold, open or shut; shut again on each launch
  // On the calendar (Paul, 2026-11-04): a dated task Day has confirmed (cal, set by the hub,
  // worker/src/dayplan.js) waits behind one quiet "2 on the calendar" line until CAL_NEAR_DAYS
  // before its date, when it shows in Soon again; on its day the hub brings it into Today.
  // Appointments only at first; every dated task since "disappear until the day is nearby".
  // Its date changed in To-do: it shows again until Day confirms the new one. A This week flag
  // keeps it in the list.
  const CAL_NEAR_DAYS = 2;
  function onCal(it) {
    if (OFF.has('folds') || it.section !== 'soon' || !it.cal || it.week === true || folds(it)) return false;
    const d = new Date(now());
    d.setDate(d.getDate() + CAL_NEAR_DAYS);
    const near = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    return it.cal > near && nameParts(it).due === it.cal;
  }
  /* This evening (2026-12-28): a part of Today that Paul puts tasks in himself. It belongs to the day,
   * so it is empty again tomorrow, and it lives on this device: the hub knows only Today. */
  let eves = store.get('todo.eve') || {};
  const eveIds = () => (eves.day === ymd(new Date(now())) && Array.isArray(eves.ids) ? eves.ids : []);
  const isEve = (it) => !it.done && it.section === 'today' && eveIds().includes(it.id);
  function markEve(id, on) {
    eves = { day: ymd(new Date(now())), ids: eveIds().filter((x) => x !== id).concat(on ? [id] : []) };
    store.set('todo.eve', eves);
  }
  function setEve(id, on, withToast = true) {
    const it = items[id];
    if (!it || it.done) return;
    const was = isEve(it);
    const prev = Object.assign({}, it);
    markEve(id, on);
    if (it.section !== 'today') moveTo(id, 'today', false); else render();
    if (!withToast || was === on) return;
    if (prev.section !== 'today') teachMove(id);
    toast(on ? 'Moved to This evening.' : 'Moved to Today.', () => { markEve(id, was); if (prev.section !== 'today') upsert(prev); else render(); }, id);
  }
  let calOpen = false; // like repsOpen
  const tail = (it) => (folds(it) ? 2 : onCal(it) ? 1 : 0); // Soon's folds, last: calendar, then repeats
  const countIn = (section) => openIn(section).filter((it) => !tail(it)).length;
  function openIn(section) {
    if (section === 'lanes') return LATER.flatMap((l) => openIn(l)); // grouped, lane by lane
    const rows = Object.values(items).filter((i) => !i.done && i.section === section);
    if (section === 'someday') return rows.sort((a, b) => b.pos - a.pos);
    const d = new Date(now());
    const end = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + '~';
    const key = new Map(rows.map((it) => {
      const k = dueKey(it);
      return [it.id, k && (section !== 'today' || k < end) ? k : null]; // Soon and the lanes: every date
    }));
    // Soon: the dates first; of the tasks without one, those flagged "this week" lead.
    const wk = (it) => (section === 'soon' && it.week === true && !key.get(it.id) ? 0 : 1);
    // Today: a task whose day has passed is pinned on top (Phase 3), oldest first, until it is done or
    // moved; then an appointment with no date yet (2026-11-04), so it is seen until it has one.
    // A chase that is due comes next (Phase 3), as on the kit's Today.
    const day = end.slice(0, 10);
    const pin = (it) => (section !== 'today' ? 3 : (key.get(it.id) || '~').slice(0, 10) < day ? 0 : chaseOf(it) ? 1 : undatedAppt(it) ? 2 : 3);
    // People: person by person (A to Z, no name last), each person's tasks sorted as usual.
    const who = (it) => (section === 'others' ? personOf(it).toLowerCase() || '￿' : '');
    const eve = (it) => (section === 'today' && isEve(it) ? 1 : 0); // This evening comes after the day
    return rows.sort((a, b) => {
      if (eve(a) !== eve(b)) return eve(a) - eve(b);
      if (who(a) !== who(b)) return who(a) < who(b) ? -1 : 1;
      if (pin(a) !== pin(b)) return pin(a) - pin(b);
      if (tail(a) !== tail(b)) return tail(a) - tail(b); // the folded ones last, under their lines
      const ka = key.get(a.id), kb = key.get(b.id);
      if (ka && kb) return ka < kb ? -1 : ka > kb ? 1 : b.pos - a.pos;
      if (ka || kb) return ka ? -1 : 1;
      return wk(a) - wk(b) || b.pos - a.pos;
    });
  }

  /* ---------- Actions ---------- */
  function addTask(text) {
    text = cleanText(text);
    if (!text) return;
    if (isRestless(text)) return addRestless(text);
    const id = newId();
    justAdded.add(id);
    upsert({ id, text, section: addTo(), done: false, doneAt: null, pos: now() });
    tidyLater(id, text, false, ui.section).finally(() => { wantsReturnDate(id); wantsDay(id); });
    return id;
  }

  /* The Restless list (Paul, 2026-10-24; worker/src/restless.js): "restless: kayak 2h outside €" in
   * New task is not a task. It goes to the hub's list of things for spare energy, which Morning and
   * Day offer when the dial says wired; the hub reads the time, place and money from the words. */
  const RESTLESS = /^restless\s*:/i;
  const isRestless = (t) => !OFF.has('restless') && RESTLESS.test(t); // OFF: such a line is a task like any other
  const MINS_WORDS = { 15: '15 min', 30: '30 min', 60: '1 h', 120: '2 h+' };
  function addRestless(text) {
    if (!navigator.onLine) { toast('Not added: the Restless list needs a connection.'); return null; }
    hub(API + '/api/restless/' + code + '/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, source: 'todo' }) })
      .then(async (r) => {
        const d = await r.json().catch(() => null);
        if (!r.ok || !d || !d.item) throw new Error((d && d.error) || 'status ' + r.status);
        const it = d.item;
        const bits = [it.text, MINS_WORDS[it.mins], it.place, it.costs === true ? 'costs money' : it.costs === false ? 'free' : null].filter(Boolean);
        toast('On the Restless list: ' + bits.join(' · ') + '.');
      })
      .catch((e) => toast(e.message && !/^status/.test(e.message) ? e.message : 'Could not add it to the Restless list. Try again.'));
    return 'restless-' + Date.now();
  }

  /* Return (Paul, 2026-10-21): a new task that starts with "Return" and still has no date once
   * Tidy is done (it may have found one: "return the lamp friday") asks for one, in a small sheet,
   * after the add sheet has closed. "No date" leaves it as it is. */
  const RETURN = /^(return|retour|terugbrengen|devolver)\b/i;
  const returnAsks = [];
  /* A day for Soon (2026-12-28): a task that Paul puts in Soon without a date gets the same sheet, with
   * three days one tap away and Someday. Closed without a pick, it waits under "Needs a date". */
  const needsDay = (it) => !!it && !it.done && it.section === 'soon' && !nameParts(it).due;
  function wantsDay(id) {
    if (!needsDay(items[id]) || returnAsks.includes(id)) return;
    returnAsks.push(id);
    askReturn();
  }
  function wantsReturnDate(id) {
    const it = items[id];
    if (!it || it.done || !RETURN.test(it.text) || nameParts(it).due || returnAsks.includes(id)) return;
    returnAsks.push(id);
    askReturn();
  }
  function askReturn() {
    if (!$('ret').hidden || document.querySelector('.sheet-wrap:not([hidden])')) return; // after the open sheet
    let it = null;
    while (returnAsks.length && !it) {
      const c = items[returnAsks.shift()];
      if (c && !c.done && !nameParts(c).due && (RETURN.test(c.text) || needsDay(c))) it = c;
    }
    if (!it) return;
    retId = it.id;
    const back = RETURN.test(it.text);
    $('retHead').textContent = back ? 'When does it need to go back?' : 'Which day?';
    $('retLabel').textContent = back ? 'Return by' : 'Date';
    $('retQuick').hidden = $('retSomeday').hidden = back;
    $('retName').textContent = nameParts(it).name;
    $('retDate').min = ymd(new Date());
    $('retDate').value = plusDays(ymd(new Date()), 7);
    openSheet($('ret'), false, undefined, true);
    (back ? $('retDate') : $('retQuick').firstElementChild).focus({ preventScroll: true });
  }
  let retId = null;
  function closeReturn(date) {
    const it = retId && items[retId];
    if (it && date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      // Today or earlier: it belongs in Today now, the hub only brings a later one in on its day.
      const today = it.section === 'soon' && date <= ymd(new Date());
      upsert(Object.assign({}, it, { text: withDate(it.text, date) }, today ? { section: 'today', pos: now() } : null));
      say((RETURN.test(it.text) ? 'Return by ' : 'On ') + shortDay(date) + '.');
    } else if (it && !RETURN.test(it.text)) returnAsks.length = 0; // closed: the others wait under "Needs a date" too
    retId = null;
    closeSheet($('ret'), () => setTimeout(askReturn, 0));
  }
  $('retSave').addEventListener('click', () => closeReturn($('retDate').value));
  // Tomorrow, the coming Saturday (a week on when that is today), next Monday.
  $('retQuick').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = ymd(new Date()), wd = new Date().getDay();
    const sat = (6 - wd + 7) % 7, mon = ((1 - wd + 7) % 7) || 7;
    closeReturn(plusDays(t, { tomorrow: 1, weekend: sat || 7, week: mon }[b.dataset.day]));
  });
  $('retSomeday').addEventListener('click', () => { const id = retId; retId = null; closeSheet($('ret'), () => setTimeout(askReturn, 0)); if (id) moveTo(id, 'someday'); });
  $('retSkip').addEventListener('click', () => closeReturn(null));
  $('ret').querySelector('.scrim').addEventListener('click', () => closeReturn(null));
  $('retDate').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); closeReturn($('retDate').value); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeReturn(null); }
  });

  /* Tidy (Paul, 2026-10-17): the task goes in as typed, then Claude cleans it up a second later
   * (typos, a short task, its day or date as the date label; POST /api/tidy/:code). The tidy
   * text replaces it only when nobody has touched the task since, with Undo in the toast.
   * The toast sits under the capture sheet, so while the sheet is open the Undo goes on the
   * sheet's own line instead (capTidied). Offline, it stays as typed. */
  /* A question for Claude or a message to write (Tidy's kind "ask" or "write", 2026-10-19) leaves
   * the list again and goes to Desk; its answer opens in the Claude sheet (Ask, below). An edited
   * task (edit true) is only tidied, never sent. */
  /* Where it goes (2026-11-04): Tidy also says where a new task belongs and whether it is an
   * appointment. Typed on Today it may go anywhere; typed on the Lanes tab only to another lane;
   * typed anywhere else, or moved before Tidy answered, it stays where Paul put it. An edit is
   * never moved, except an undated appointment on Today that the edit gives a later date: Soon
   * (weekly fix 2026-11-22). The toast says where it went, and Undo puts back the text, the place
   * and the flag. */
  async function tidyLater(id, typed, edit, on) {
    if (!navigator.onLine) return;
    const from = items[id] ? items[id].section : null;
    try {
      const r = await hub(API + '/api/tidy/' + code, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: typed }) }, TIDY_WAIT);
      const d = r.ok ? await r.json() : null;
      const it = items[id];
      // OFF desk: a question or a message stays on the list as a task, as typed.
      if (!edit && !OFF.has('desk') && d && (d.kind === 'ask' || d.kind === 'write') && it && !it.done && it.text === typed) return toDesk(id, typed, d.kind);
      if (!d || !it || it.done || it.text !== typed) return;
      // Tidy also guesses the energy the task takes; it shows outlined until Paul confirms it.
      const guess = LEVELS.includes(d.energy) && !it.energy && !it.energyGuess ? { energyGuess: d.energy } : null;
      const may = on === 'today' ? PLACES : on === 'lanes' ? LATER : [];
      const was = it.appt === true;
      const appt = typeof d.appt === 'boolean' ? d.appt : was;
      const text = d.changed && d.text ? d.text : it.text;
      // An undated appointment that gets a later date in an edit (weekly fix 2026-11-22, after Paul
      // moved "Peronik call" and a coffee with Monica from Today to Soon himself): it sat in Today
      // only for want of a date, so it goes to Soon like a new one; the hub brings it back on its day.
      const due = nameParts({ text }).due;
      const dated = edit && from === 'today' && it.section === 'today' && undatedAppt(it) && due && due > ymd(new Date());
      const place = placeFor(d.place, text, appt);
      const to = dated ? 'soon' : !edit && it.section === from && may.includes(place) && place !== it.section ? place : null;
      const section = to || it.section;
      // The skill: Tidy's pick for a task that has none yet; one Paul picked is never replaced.
      const skill = it.skill ? it.skill : TASK_SKILLS.includes(d.skill) ? d.skill : null;
      // "every week" in the words (2026-11-08): a repeat, unless it already has one.
      const rep = !it.repeat && ['week', '2weeks', 'month'].includes(d.repeat) ? { repeat: { every: d.repeat, until: null } } : null;
      // What Tidy gave, for the lessons: its text only when it changed the words (an edit after
      // that corrects Tidy), its place and flag always (a move after that corrects them too).
      if (!edit || memo[id] || text !== it.text) rememberTidy(id, Object.assign({}, edit ? memo[id] : null, { typed: (edit && memo[id] && memo[id].typed) || typed, text: text !== it.text ? text : null, section, appt, skill }));
      const changes = Object.assign({}, guess, rep, text !== it.text ? { text } : null, to ? { section: to, pos: now() } : null, appt !== was ? { appt: appt || null } : null, skill !== (it.skill || null) ? { skill } : null);
      if (!Object.keys(changes).length) return;
      upsert(Object.assign({}, it, changes));
      if (text === it.text && !to) return; // a guess or a flag only: nothing to say
      const undo = () => {
        const cur = items[id];
        if (cur) {
          upsert(Object.assign({}, cur, { text: typed, appt: was || null, skill: it.skill || null }, rep ? { repeat: null } : null, to ? { section: from, pos: it.pos } : null));
          if (to || appt !== was) teach('undone', placed(text, section, appt, skill), placed(typed, from, was, it.skill), typed);
          else teach('undone', text, typed);
        }
        rememberTidy(id, null);
      };
      const words = text === it.text ? 'Moved to ' + LABEL[to] + '.' : to ? 'Tidied · in ' + LABEL[to] + '.' : 'Tidied.';
      if (!$('capture').hidden && !capClosing) return capTidied(id, typed, text, undo, to, words);
      toast(words, undo, id);
    } catch (e) { /* stays as typed */ }
  }
  // Tidy's place in Paul's lanes: seeing someone, with no day yet, is People; no date is not Soon.
  const MEET = /(?<!\p{L})(coffee|koffie|lunch|dinner|borrel|drinks|play)(?!\p{L}).*(?<!\p{L})(with|met) \p{Lu}|^(ask|email|call|text|message) \p{Lu}.*(?<!\p{L})(coffee|koffie|lunch|dinner|borrel|drinks)(?!\p{L})/iu;
  function placeFor(place, text, appt) {
    if (place === 'fun') place = 'someday';
    if ((place !== 'soon' && place !== 'someday') || appt || nameParts({ text }).due) return place;
    return MEET.test(text) ? 'others' : 'someday';
  }
  function undatedAppt(it) { return it.appt === true && !it.done && !nameParts(it).due; }

  /* Lessons (worker/src/lessons.js): an Undo of a tidy, an edit of a tidied task, or a move of a
   * task Tidy placed tells the hub what Paul wanted instead. Tidy reads the latest of these back on
   * every call (2026-11-04), and on Sundays Claude turns them into rules he keeps or drops on Morning.
   * What Tidy gave is kept MEMO_DAYS in local storage, so a correction days later still counts. */
  const MEMO_DAYS = 14;
  const memo = (() => {
    const m = store.get('todo.tidyMemo') || {};
    const cut = Date.now() - MEMO_DAYS * 864e5;
    for (const k of Object.keys(m)) if (!m[k] || !(m[k].at > cut)) delete m[k];
    return m;
  })();
  function rememberTidy(id, rec) {
    if (rec) memo[id] = Object.assign({}, rec, { at: (memo[id] && memo[id].at) || Date.now() });
    else delete memo[id];
    store.set('todo.tidyMemo', memo);
  }
  // A task as the lessons read it: "Peronik · 2026-11-09 12:45 [soon, appointment]".
  const placed = (text, section, appt, skill) => text + ' [' + section + (appt ? ', appointment' : '') + (skill ? ', skill ' + skill : '') + ']';
  function teach(kind, before, after, note) {
    if (!before || !after || before === after) return;
    report('tidy', kind, before, after, note);
  }
  // Paul moved a task Tidy placed, moved an undated appointment out of Today (which takes the flag
  // off), or picked another skill for it.
  function teachMove(id) {
    const m = memo[id];
    const it = items[id];
    if (!m || !it || it.done) return;
    const appt = it.appt === true;
    const skill = it.skill || null;
    if (m.section === it.section && m.appt === appt && (m.skill || null) === skill) return;
    report('tidy', 'moved', placed(it.text, m.section, m.appt, m.skill), placed(it.text, it.section, appt, skill), m.typed);
    rememberTidy(id, Object.assign({}, m, { section: it.section, appt, skill }));
  }
  // Also Intake (an edit or a delete of a task read from a letter) and "Keep as a task" (2026-10-19).
  function report(app, kind, before, after, note) {
    if (!navigator.onLine || !before) return;
    hub(API + '/api/lessons/' + code + '/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app, kind, before, after, ...(note ? { note } : {}) }) }).catch(() => {});
  }

  function markDone(id) {
    const it = items[id];
    if (!it || it.done) return;
    const prev = Object.assign({}, it);
    const at = now();
    const row = byId(id);
    if (row && view === 'list' && !OFF.has('skillsOut')) xpDrop(row, pays(it, at));
    tap();
    upsert(Object.assign({}, it, { done: true, doneAt: at }, it.week ? { week: null } : {})); // done takes the flag off; Undo puts it back
    // The task with the timer: the hub hears it is done, and Undo lets the timer run on.
    const timed = runDone(id, at);
    const said = timed ? doneWords(timed) : 'Done.';
    // A repeating task: the next one on the schedule comes in now; Undo takes both back.
    const next = nextOf(it, ymd(new Date(at)), at);
    if (next && !items[next.id]) upsert(next);
    else if (next) { toast(said, () => { upsert(prev); runUndo(timed); }, id); return; }
    toast(next ? said + ' Next: ' + longDay(nameParts(next).due) + '.' : said, () => { upsert(prev); if (next) remove(next.id); runUndo(timed); }, id);
    if (it.waiting) askAnswered(it); // a chase task: did they answer?
  }

  function moveTo(id, section, withToast = true) {
    const it = items[id];
    if (!it || it.section === section) return;
    const prev = Object.assign({}, it);
    // An appointment with no date moved out of Today: Paul says it is not one, or not now (2026-11-04).
    const off = undatedAppt(it) && section !== 'today' ? { appt: null } : null;
    upsert(Object.assign({}, it, { section, pos: now() }, off));
    if (withToast) toast('Moved to ' + LABEL[section] + '.', () => upsert(prev), id);
    if (withToast && prev.section === 'today' && !prev.done) tellMoved(id); // the edit sheet tells it on close
    if (withToast) teachMove(id); // the edit sheet teaches on close
    if (section === 'soon') wantsDay(id); // asked once the edit sheet is closed
  }

  // "This week" on or off (2026-10-21). In Soon the task joins or leaves the group on top.
  function setWeek(id, on, withToast = true) {
    const it = items[id];
    if (!it || it.done || (it.week === true) === on) return;
    const prev = Object.assign({}, it);
    upsert(Object.assign({}, it, { week: on ? true : null }));
    if (withToast) toast(on ? 'Flagged for this week.' : 'Off this week.', () => upsert(Object.assign({}, prev, { week: prev.week === true ? true : null })), id);
  }

  function reopen(id) {
    const it = items[id];
    if (!it || !it.done) return;
    const prev = Object.assign({}, it);
    upsert(Object.assign({}, it, { done: false, doneAt: null, pos: now() }));
    // A repeating task's next one goes again while it is still open, so there are never two.
    const next = nextOf(it, ymd(new Date(it.doneAt)), now());
    const made = next && items[next.id] && !items[next.id].done ? Object.assign({}, items[next.id]) : null;
    if (made) remove(made.id);
    toast('Reopened in ' + LABEL[it.section] + '.', () => { upsert(prev); if (made) upsert(made); }, id);
  }

  /* ---------- Sync ---------- */
  let flushTimer = 0;
  let inflight = false;
  let polling = false;
  let net = 'idle'; // idle | offline | syncing | synced | error
  let trouble = false; // true after offline or an error, so the recovery gets a "Synced"
  let slowTimer = 0;
  let rejectNote = false; // the Worker refused an op: the banner stays until Retry or a clean batch

  function scheduleFlush(ms = DEBOUNCE) {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flush, ms);
    if (!navigator.onLine) setNet('offline');
  }

  /* One list request, given up after HUB_WAIT (2026-11-25; hub() above). A request the network
   * never answers used to leave flush or poll waiting for good: the pill stayed on "Syncing" and
   * nothing was sent again. Now it ends as any failed request does: the changes stay in the queue
   * and the next poll sends them again, which is safe because the Worker takes the same op twice
   * as once. */
  async function askHub(url, init) {
    const r = await hub(url, init);
    const d = await r.json().catch(() => null);
    return { r, d };
  }

  function refused(status, body) {
    return status === 404 || (status === 400 && body && body.error === 'bad code');
  }

  async function flush(keepalive = false) {
    clearTimeout(flushTimer);
    if (inflight || !st.queue.length) return;
    if (!navigator.onLine) { setNet('offline'); return; }
    inflight = true;
    // A keepalive request (sent as the app goes to the background) may carry at most 64 kB.
    const sent = nextBatch(keepalive ? 60000 : MAX_BODY);
    if (trouble) setNet('syncing');
    else slowTimer = setTimeout(() => setNet('syncing'), 800);
    let again = false;
    try {
      const { r, d } = await askHub(API + '/api/todo/' + code + '/ops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops: sent }),
        keepalive,
      });
      if (refused(r.status, d)) return showNoCode();
      if (!r.ok || !d) throw new Error('status ' + r.status); // kept in the queue, tried again later
      // Ops the Worker refused one by one (named by index) will never be taken. They go with
      // the rest of the batch, and the banner says something did not sync.
      const rejected = Array.isArray(d.rejected) ? d.rejected.filter((i) => sent[i]) : [];
      // One draw for both: drawn between them, the old server copy would bring back rows the
      // batch just changed, and the next draw would collapse them a second time.
      dropSent(sent);
      if (!applyServer(d)) { computeView(); render(); }
      // Ops a newer change kept from landing (another device, or the hub, changed the same thing later).
      const lost = Array.isArray(d.lost) ? d.lost.filter((i) => sent[i]).length : 0;
      if (lost) tellLost(lost);
      rejectNote = rejected.length > 0;
      if (rejectNote) setNet('error');
      else if (st.queue.length) again = true;
      else settle();
    } catch (e) {
      setNet(navigator.onLine ? 'error' : 'offline');
    } finally {
      inflight = false;
      clearTimeout(slowTimer);
    }
    if (again) flush();
  }

  // Said in the toast, once an Undo that is up has had its time.
  function tellLost(n) {
    if (toastOn && undoFn) { setTimeout(() => tellLost(n), 1000); return; }
    toast(n === 1 ? 'Kept the newer change.' : 'Kept ' + n + ' newer changes.');
  }

  function dropSent(sent) {
    st.queue = st.queue.filter((o) => !sent.some((s) => s.item.id === o.item.id && s.item.updatedAt === o.item.updatedAt));
    save();
  }

  // Up to MAX_BATCH ops, and well under the Worker's 200 kB body limit.
  function nextBatch(limit) {
    const out = [];
    let size = 20;
    for (const o of st.queue) {
      const n = JSON.stringify(o).length + 1;
      if (out.length && (out.length >= MAX_BATCH || size + n > limit)) break;
      out.push(o);
      size += n;
    }
    return out;
  }

  // Returns true when it took the answer (and drew it).
  function applyServer(d) {
    if (!d || !Array.isArray(d.items)) return false;
    if (typeof d.rev === 'number' && d.rev < st.rev) return false; // an older answer arriving late
    const m = {};
    for (const i of d.items) m[i.id] = i;
    st.server = m;
    st.rev = d.rev || 0;
    save();
    computeView();
    render();
    return true;
  }

  /* Paul's open tasks into the new lanes, once (2026-12-28, his yes): by id, and only while a task is still
   * where it was and nobody has touched it since, so a later move of his own is never undone. */
  let toMove = ['4jphbo4jpif9xg4t', 'f7exppf2d1iv3y8i', 'x6b1nvft80mtd0oa', 'xwxuuz9ty5n6tj0y', 'km5d4vewxjl5ougn', 'oqp5oxxky8xk3cwo'];
  function moveOnce() {
    const ids = toMove;
    toMove = null;
    for (const id of ids) {
      const it = items[id];
      if (it && !it.done && (it.section === 'soon' || it.section === 'someday') && it.updatedAt < MOVE_BEFORE) upsert(Object.assign({}, it, { section: 'others', pos: it.pos }));
    }
  }
  const MOVE_BEFORE = Date.UTC(2026, 11, 28, 11, 30);
  async function poll() {
    if (document.hidden || polling) return;
    if (st.queue.length && !inflight) flush();
    polling = true;
    try {
      const { r, d } = await askHub(API + '/api/todo/' + code + '?since=' + st.rev, { cache: 'no-store' });
      if (refused(r.status, d)) return showNoCode();
      if (!r.ok || !d) throw new Error('status ' + r.status);
      if (!d.unchanged) applyServer(d);
      if (toMove) moveOnce();
      if (!loaded) { loaded = true; render(); }
      loadEnergy(); // the dial may have been set in Morning or Day
      if (++pollCount % 6 === 1) loadWaiting(); // Waiting on, about once a minute
      if (pollCount % 3 === 1 && !OFF.has('dread')) loadDread(); // the timer, about every half minute: a start in Morning or Day
      if (pollCount % 6 === 1 && !OFF.has('archive')) loadFate(); // Archive's line, about once a minute
      maybeForce();
      if (!st.queue.length) settle();
    } catch (e) {
      if (!loaded) { loaded = true; render(); }
      setNet(navigator.onLine ? 'error' : 'offline');
    } finally {
      polling = false;
    }
  }

  function settle() {
    if (rejectNote) return;
    if (trouble || net === 'syncing') setNet('synced');
    else if (net !== 'synced') setNet('idle');
  }

  let pillTimer = 0;
  function setNet(s) {
    const was = net;
    net = s;
    const pill = $('pill');
    const span = pill.querySelector('span');
    const use = pill.querySelector('use');
    clearTimeout(pillTimer);
    if (s === 'error') slotIn($('banner')); else slotOut($('banner'));
    if (s === 'error' && was !== 'error') say($('banner').querySelector('span').textContent);
    if (s === 'offline' || s === 'error') trouble = true;
    if (s === 'offline') {
      const n = st.queue.length;
      span.textContent = n ? 'Offline. ' + n + (n === 1 ? ' change' : ' changes') + ' waiting' : 'Offline';
      use.setAttribute('href', '#i-offline');
      slotIn(pill);
      if (was !== 'offline') say(span.textContent); // routine sync is never announced, only trouble
    } else if (s === 'syncing') {
      span.textContent = 'Syncing';
      use.setAttribute('href', '#i-sync');
      slotIn(pill);
    } else if (s === 'synced') {
      trouble = false;
      span.textContent = 'Synced';
      use.setAttribute('href', '#i-check');
      slotIn(pill);
      pillTimer = setTimeout(() => {
        slotOut(pill, 400).then((ok) => { if (ok) net = 'idle'; });
      }, 1600);
    } else {
      slotOut(pill);
    }
  }

  // The pill and the banner open in grid slots under the title (0fr to 1fr), so the list makes
  // room with a glide and never jumps. They leave the other way round: the words fade, then the
  // room closes. Reduced motion, or before the first paint: the room opens and closes at once.
  const slotOf = (el) => el.closest('.slot');
  function slotIn(el) {
    const slot = slotOf(el);
    const shut = el.hidden || exits.has(slot);
    const op = exits.has(el) ? getComputedStyle(el).opacity : null; // caught fading out
    rest(el);
    rest(slot);
    el.hidden = false;
    if (shut) {
      if (!document.body.classList.contains('ready')) return;
      if (!M.reduced) play(slot, [{ gridTemplateRows: '0fr' }, { gridTemplateRows: '1fr' }]);
      play(el, [{ opacity: 0 }, { opacity: 1 }], {});
    } else if (op !== null) {
      play(el, [{ opacity: op }, { opacity: 1 }], { duration: M.press });
    }
  }
  // Resolves true once it is gone, false when it was already going or came back.
  function slotOut(el, fade = M.exit) {
    const slot = slotOf(el);
    if (el.hidden || exits.has(el) || exits.has(slot)) return Promise.resolve(false);
    return leave(el, [{ opacity: 1 }, { opacity: 0 }], { duration: fade })
      .then((ok) => ok && (M.reduced || leave(slot, [{ gridTemplateRows: '1fr' }, { gridTemplateRows: '0fr' }])))
      .then((ok) => {
        if (!ok) return false;
        el.hidden = true;
        rest(el);
        rest(slot);
        return true;
      });
  }

  function showNoCode() {
    $('nocode').hidden = false;
  }

  /* ---------- Rendering ---------- */
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];
  const DAYNAME = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHNAME = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const pad = (n) => String(n).padStart(2, '0');
  // A task Intake wrote ends in "[intake]". It shows as a small clip, not as the mark.
  const INTAKE_MARK = /\s*\[intake\]$/;
  const isIntake = (it) => INTAKE_MARK.test(it.text);
  // The name stays clean (Paul, 2026-10-17): a date at the end (" · 2026-11-01") shows as a small
  // label at the right: grey while it is later, the shared red with a filled dot on its day and once
  // it has passed (the kit's colour meanings, 2026-12-06). "Apply:" stays in the name: the Slayer
  // icon says the rest (2026-10-19). The text itself is unchanged, so the edit sheet shows both.
  // A time may follow the date (" · 2026-11-01 14:00", 2026-10-19): Day plans the task at that hour.
  const DUE = /\s*·\s*(\d{4}-\d{2}-\d{2})(?: ([01]\d|2[0-3]):([0-5]\d))?$/;
  function nameParts(it) {
    let name = it.text.replace(INTAKE_MARK, '');
    const m = name.match(DUE);
    if (m) name = name.slice(0, m.index);
    return { name: name || it.text, due: m ? m[1] : null, time: m && m[2] ? m[2] + ':' + m[3] : null };
  }

  /* ---------- Repeats ----------
   * The same rules as worker/src/repeat.js (nextDate, successor): change both together. The next
   * one is on the schedule from the task's date, missed ones skipped, and stops after `until`. Its
   * id is fixed by the series and the date, so the hub's back-up never makes a second one. Bins
   * ("every: bins") come from the hub's bin calendar, never from here. */
  const REPEAT_STEP = { week: 7, '2weeks': 14 };
  const REPEAT_WORDS = { week: 'Every week', '2weeks': 'Every 2 weeks', month: 'Every month' };
  const REPEAT_LABEL = { week: 'Weekly', '2weeks': '2 weeks', month: 'Monthly' };
  const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const plusDays = (date, n) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + n)).toISOString().slice(0, 10);
  function plusMonths(date, n) {
    const [y, m, d] = date.split('-').map(Number);
    const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
  }
  function nextDate(due, every, today, until) {
    let k = 1;
    let next;
    do { next = every === 'month' ? plusMonths(due, k) : plusDays(due, REPEAT_STEP[every] * k); k++; } while (next < today && k < 1000);
    return until && next > until ? null : next;
  }
  function nextOf(it, today, at) {
    if (!it.repeat || !(REPEAT_STEP[it.repeat.every] || it.repeat.every === 'month')) return null;
    const mark = it.text.match(INTAKE_MARK);
    const body = mark ? it.text.slice(0, mark.index) : it.text;
    const m = body.match(DUE);
    if (!m) return null;
    const date = nextDate(m[1], it.repeat.every, today, it.repeat.until);
    if (!date) return null;
    const text = (body.slice(0, m.index) + ' · ' + date + (m[2] ? ' ' + m[2] + ':' + m[3] : '') + (mark ? mark[0] : '')).slice(0, MAX_TEXT);
    const series = it.series || it.id;
    return { id: series.slice(0, 20) + date.replace(/-/g, ''), text, section: date <= today ? 'today' : 'soon', done: false, doneAt: null, pos: at, repeat: it.repeat, series };
  }
  const longDay = (d) => { const t = new Date(d + 'T12:00:00'); return DAYS[t.getDay()] + ' ' + t.getDate() + ' ' + MONTHS[t.getMonth()]; };
  const WEEK_ICON = '<svg class="ic tweek" width="13" height="13" role="img" aria-label="This week"><use href="#i-flag"/></svg>';
  const CAL_ICON = '<svg class="ic trep" width="13" height="13" aria-hidden="true"><use href="#i-calendar"/></svg>';
  const REPEAT_ICON = '<svg class="ic trep" width="13" height="13" role="img" aria-label="Repeats"><use href="#i-repeat"/></svg>';

  /* ---------- Hiscores ----------
   * The hub pays XP into Paul's real-life Hiscores for every task ticked off; the list shows what
   * a task pays and what the day earned. These rules are worker/src/hiscores.js taskRows(),
   * copied: change both together. The list never writes XP, the hub's scan does. */
  const XP_RULES = { task: 100, taskSkill: 300, apply: 4000, oldTask: 1500, letterTask: 1200 };
  const OLD_MS = 14 * 86400000;
  // The skill a task trains besides Woodcutting (2026-11-04): Tidy picks it, the edit sheet changes
  // it. The same list as TASK_SKILLS in worker/src/todo.js; change both together.
  const TASK_SKILLS = ['slayer', 'defence', 'thieving', 'herblore', 'construction', 'smithing', 'crafting', 'cooking', 'farming', 'sailing', 'magic', 'runecraft', 'firemaking'];
  const SKILL = { woodcutting: 'Woodcutting', slayer: 'Slayer', attack: 'Attack', defence: 'Defence', thieving: 'Thieving', herblore: 'Herblore', construction: 'Construction', smithing: 'Smithing', crafting: 'Crafting', cooking: 'Cooking', farming: 'Farming', sailing: 'Sailing', magic: 'Magic', runecraft: 'Runecraft', firemaking: 'Firemaking' };
  // What a task pays when ticked at `at` (an open task: now), biggest first.
  function pays(it, at) {
    const apply = /^(apply|sollicit\w*)\b/i.test(it.text);
    const out = [apply ? { skill: 'slayer', xp: XP_RULES.apply } : { skill: 'woodcutting', xp: XP_RULES.task }];
    if (!apply && TASK_SKILLS.includes(it.skill)) out.push({ skill: it.skill, xp: XP_RULES.taskSkill });
    if (Number.isFinite(it.pos) && at - it.pos >= OLD_MS) out.push({ skill: 'attack', xp: XP_RULES.oldTask });
    if (INTAKE_MARK.test(it.text)) out.push({ skill: 'defence', xp: XP_RULES.letterTask });
    return out.sort((a, b) => b.xp - a.xp);
  }
  const paysAt = (it) => pays(it, it.done ? it.doneAt : now());
  const xpSum = (ps) => ps.reduce((n, p) => n + p.xp, 0);
  const fmt = (n) => n.toLocaleString('en-GB');
  const skillImg = (s) => '<img class="skill" src="icons/skills/' + s + '.png" alt="" width="18" height="18">';
  const paysTitle = (ps) => ps.map((p) => SKILL[p.skill] + ' ' + fmt(p.xp) + ' XP').join(', ');
  const midnight = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // XP by skill over a set of done tasks, biggest first.
  function bySkill(done) {
    const m = {};
    for (const it of done) for (const p of paysAt(it)) m[p.skill] = (m[p.skill] || 0) + p.xp;
    return Object.keys(m).map((skill) => ({ skill, xp: m[skill] })).sort((a, b) => b.xp - a.xp);
  }
  // Levels come from the hub's board (GET /api/hiscores/:code), read once a session when a
  // screen shows them. Without it the screens show XP only.
  let levels = null;
  let levelsAsked = false;
  function loadLevels() {
    if (levelsAsked || !navigator.onLine) return;
    levelsAsked = true;
    hub(API + '/api/hiscores/' + code).then((r) => (r.ok ? r.json() : null)).then((d) => {
      if (!d || !Array.isArray(d.skills)) return;
      levels = {};
      for (const s of d.skills) if (s && s.id) levels[s.id] = s.level;
      render();
    }).catch(() => {});
  }
  // The XP drop (OSRS): what a tick paid rises from the right of the row and fades. Decoration
  // only; the toast already says "Done.". Reduced motion: it fades in place.
  function xpDrop(row, ps) {
    // Kit v2: one drop for the whole tick, every skill it paid side by side, so two drops never
    // land on top of each other. It sits on a chip of the page colour, over the row's own icon.
    const r = row.getBoundingClientRect();
    const d = document.createElement('div');
    d.className = 'xpdrop';
    d.setAttribute('aria-hidden', 'true');
    d.innerHTML = '<span class="xpd">' + ps.map((p) => skillImg(p.skill)).join('') + '</span><span>+' + fmt(xpSum(ps)) + ' XP</span>';
    d.style.top = Math.round(r.top + r.height / 2 - 12) + 'px';
    d.style.right = Math.round(innerWidth - r.right + 14) + 'px';
    document.body.append(d);
    const up = 'translateY(' + -12 * M.dist + 'px)';
    // It is there at once (its page-colour fade covers the row's end), holds, then rises and fades.
    play(d, [{ opacity: 1, transform: 'none' }, { opacity: 1, transform: 'none', offset: 0.7 }, { opacity: 0, transform: up }],
      { duration: 1300, fill: 'both' }).then(() => d.remove());
  }
  function dueLabel(d) {
    const t = new Date(d + 'T12:00:00');
    const today = new Date();
    const diff = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
    // A passed day in the last week by its name ("Yesterday", "Thu"), older by its date.
    const words = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : diff < 0 && diff > -7 ? DAYS[t.getDay()] : t.getDate() + ' ' + MONTHS[t.getMonth()];
    return { words, state: diff < 0 ? ' late' : diff === 0 ? ' now' : '' }; // due now red with a dot, later grey
  }
  // A chase in Today (Phase 3): the task the hub made when a Waiting on item came due
  // (worker/src/waiting.js), with its item; null for any other task. Today only, so the Others
  // lane's chases for someone else stay as they are.
  function chaseOf(it) {
    if (!it || it.done || it.section !== 'today' || !it.waiting) return null;
    return waiting.items.find((w) => w.id === it.waiting) || null;
  }
  function waitedWords(w) {
    const n = Math.round((Date.parse(ymd(new Date(now()))) - Date.parse(w.since)) / 864e5);
    return isNaN(n) ? 'Waiting' : n < 1 ? 'Waiting since today' : 'Waiting ' + n + (n === 1 ? ' day' : ' days');
  }
  const skillSlot = (it) => { const ps = paysAt(it); return '<span class="tskill" title="' + paysTitle(ps) + '">' + skillImg(ps[0].skill) + '</span>'; };
  // withSkill false: the caller puts the skill in a column of its own (Done rows).
  function textHtml(it, withSkill = true) {
    if (OFF.has('skillsOut')) withSkill = false;
    const p = nameParts(it);
    const w = chaseOf(it);
    let meta = '';
    if (it.week === true && !it.done && (it.section !== 'soon' || dueKey(it))) meta += WEEK_ICON; // Soon's undated ones have their group
    // An open row's line under the name says what the page does not: in Soon the day stands at the left (a day that has passed does not).
    if (p.due && !it.done) {
      const d = dueLabel(p.due);
      const said = it.section === 'soon' && d.state !== ' late' ? '<span class="sr-only">' + d.words + ' </span>' + (p.time || '') : d.state === ' now' ? p.time || '' : d.words + (p.time ? ' ' + p.time : '');
      if (said) meta += '<span class="tdue' + (d.state === ' now' ? '' : d.state) + '" title="' + p.due + (p.time ? ' ' + p.time : '') + '">' + said + '</span>';
    } else if (p.due) { const d = dueLabel(p.due); meta += '<span class="tdue' + (it.done ? '' : d.state) + '" title="' + p.due + (p.time ? ' ' + p.time : '') + '">' + d.words + (p.time ? ' ' + p.time : '') + '</span>'; }
    else if (undatedAppt(it)) meta += '<span class="tdue nodate" title="An appointment: write its day in the task">No date yet</span>';
    if (it.repeat && !it.done && REPEAT_WORDS[it.repeat.every]) meta += '<span class="trep">' + REPEAT_WORDS[it.repeat.every] + '</span>';
    // The confirmed energy level, a small battery (a guess shows only in the edit sheet).
    if (withSkill && !it.done && !w && LEVELS.includes(it.energy)) meta += '<span class="tbatt" title="' + LNAME[it.energy] + ' energy">' + battSvg(it.energy, LNAME[it.energy] + ' energy') + '</span>';
    // One slot at the right: the skill the task pays most into (a letter's Defence, an Apply's Slayer).
    // A chase leaves the slot to its Snooze (the tick still pays the same).
    if (withSkill && !w) meta += skillSlot(it);
    // In People the name stands small under the task, unless the task says it anyway (the text keeps it).
    const shown = it.section === 'others' && !it.done && !w && personOf(it) ? p.name.replace(FOR_WHOM, '') : p.name;
    if (shown !== p.name && !shown.toLowerCase().includes(personOf(it).toLowerCase())) meta = '<span class="twho">' + esc(personOf(it)) + '</span>' + meta;
    // A chase: who to chase, and how long it has waited under it (the full text stays in the task).
    const name = w ? '<span class="tname tchase"><span>' + esc('Chase ' + w.who) + '</span><span class="tsub">' + waitedWords(w) + '</span></span>'
      : '<span class="tname">' + esc(shown) + '</span>';
    return name + (meta ? '<span class="tmeta">' + meta + '</span>' : '');
  }

  function dayLabel(t) {
    const d = new Date(t);
    const today = new Date();
    const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((start(today) - start(d)) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    let s = DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
    if (d.getFullYear() !== today.getFullYear()) s += ' ' + d.getFullYear();
    return s;
  }

  // A task the hub made can carry a link (a vacancy's page): a small icon that opens it.
  const SAFE_LINK = /^https?:\/\//i;
  // A link into Morning (the Network map's "Reach out to ..." card) gets the code on the way out,
  // never in the stored task: the home-screen app and Safari do not share storage on the iPhone.
  const MORNING = 'https://mellowt1.github.io/morning/';
  function hrefOf(link) {
    if (!link.startsWith(MORNING)) return link;
    try { const u = new URL(link); u.searchParams.set('c', code); return u.href; } catch (e) { return link; }
  }
  function linkHtml(it) {
    if (typeof it.link !== 'string' || !SAFE_LINK.test(it.link)) return '';
    let host = '';
    try { host = new URL(it.link).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
    return '<a class="link" href="' + esc(hrefOf(it.link)) + '" target="_blank" rel="noopener noreferrer" aria-label="Open link, ' + esc(host) + '" title="' + esc(host) + '">' +
      '<svg class="ic" width="20" height="20"><use href="#i-link"/></svg></a>';
  }

  /* Pictures (2026-12-28): a thin line icon, no circle behind it, in the muted colour of its kind (TASK_KINDS),
   * read from the task's words, then from the skill Tidy gave it. A plain one says less but is never
   * wrong, so each rule asks for a whole word. Dutch, Spanish and English. First match wins. */
  const PICS = [
    [/^(apply|sollicit\w*)\b/i, 'work'],
    [/\b(gym|stretch\w*|workout|swim|sauna|run|hardlopen|sporten|yoga)\b/i, 'barbell'],
    [/\b(wi-?fi|internet\w*|router|modem)\b/i, 'wifi'],
    [/\b(coffee|koffie|caf[eé])(?!\w)/i, 'coffee'],
    [/\b(lunch|dinner|diner|breakfast|brunch|ontbijt|uit eten|borrel|drinks|restaurant|cena|cook|koken)\b/i, 'fork'],
    [/\b(dentist|tandarts|huisarts|doctor|dokter|hospital|ziekenhuis|psycholog\w*|psychiat\w*|therap\w*|fysio\w*|physio\w*|vaccin\w*|pharmacy|apotheek|m[eé]dico)\b/i, 'aid'],
    [/\b(haircut|kapper|barber|hairdresser)\b/i, 'scissors'],
    [/\b(flight|vlucht|airport|schiphol|vuelo)\b/i, 'fly'],
    [/\b(train|trein|intercity|eurostar)\b/i, 'train'],
    [/\b(bins?|vuilnis|afval|container|gft|trash|rubbish)\b/i, 'trash'],
    [/\b(clean\w*|hoover|vacuum|mop|schoonma\w*|stofzuig\w*|dweil\w*|laundry|dishes|toilet|bathroom)\b/i, 'broom'],
    [/\b(vet|dierenarts|cats?|kittens?|litter|dog|hond|kat|katten)\b/i, 'paw'],
    [/\b(bike|bicycle|fiets\w*|vanmoof)\b/i, 'bike'],
    [/\b(birthday|verjaardag|cumplea\S*)(?!\w)/i, 'cake'],
    [/\b(invest\w*|stocks|beleggen|savings|sparen)\b/i, 'chart'],
    [/\b(tax|taxes|belasting\w*)\b/i, 'calc'],
    [/\b(house|home|rent|huur|landlord|verhuurder|verhuiz\w*|viewing|bezichtiging)\b/i, 'house'],
    [/\b(groceries|boodschappen|supermarket|shopping|buy|kopen|order|bestellen|aldi|jumbo|lidl)\b/i, 'cart'],
    [/\b(pay|betaal|betalen|claim|declaratie|invoice|factuur|bill|rekening|refund)\b/i, 'receipt'],
    [/\b(credit|bank|console|subscription)\b/i, 'card'],
    [/\b(phone|call|bel|bellen|llamar)\b/i, 'phone'],
    [/\b(send|sturen|stuur|submit|indienen|post|email|e-mail|mail|reply|chase)\b/i, 'plane'],
    [/\b(meeting|overleg|interview|presentation|workshop|1:1|stand-?up|teams)\b/i, 'users'],
    [/\b(play|game|games|minecraft|runescape)\b/i, 'game'],
    [/\b(website|site|app|code|laptop|computer)\b/i, 'laptop'],
    [/\b(art|draw|paint|sketch|design)\b/i, 'brush'],
    [/\b(read|book|study|lezen|boek)\b/i, 'book'],
  ];
  const SKILL_PIC = { slayer: 'work', defence: 'receipt', thieving: 'card', herblore: 'aid', construction: 'wrench', smithing: 'laptop', crafting: 'brush', cooking: 'fork', farming: 'plant', sailing: 'fly', magic: 'book', runecraft: 'book', firemaking: 'users' };
  // The colour says what kind of task it is: home, money and post, work, people and pets and fun, body.
  // The row carries it, for the icon and the ring.
  const TASK_KINDS = {
    home: 'house broom trash cart fork plant wrench wifi', admin: 'receipt card calc chart plane phone list', work: 'work laptop users brush book',
    fun: 'coffee paw game cake fly train bike', body: 'barbell aid scissors',
  };
  const KIND_OF = Object.fromEntries(Object.entries(TASK_KINDS).flatMap(([k, v]) => v.split(' ').map((p) => [p, k])));
  function picOf(it) {
    const words = nameParts(it).name.replace(FOR_WHOM, (m, who) => (NOT_A_PERSON.has(who) ? m : ''));
    const hit = PICS.find(([re]) => re.test(words));
    const pic = hit ? hit[1] : SKILL_PIC[it.skill] || (it.appt === true || it.section === 'others' ? 'users' : 'list');
    return { kind: !hit && it.section === 'others' ? 'fun' : KIND_OF[pic] || 'admin', html: '<span class="pic" aria-hidden="true"><svg width="23" height="23"><use href="#p-' + pic + '"/></svg></span>' };
  }

  // day: in Soon, the date column at the left, on the first task of each day.
  // lead: the first task of Today, on a larger card (2026-12-28).
  function rowHtml(it, enter, day, lead) {
    // A task in Today can go to the evening and back; elsewhere the first button is Today.
    const eve = it.section === 'today' ? '<button data-eve>' + (isEve(it) ? 'Daytime' : 'Evening') + '</button>' : '';
    const moves = eve + SECTIONS.filter(placeShown).filter((s) => !(eve && s === 'today')).map((s) =>
      '<button data-move="' + s + '"' + (s === it.section ? ' aria-current="true" tabindex="-1"' : '') + '>' + LABEL[s] + '</button>').join('');
    const w = chaseOf(it);
    const pic = picOf(it);
    return '<li class="row k-' + pic.kind + (enter ? ' enter' : '') + (w ? ' chase' : '') + (lead ? ' lead' : '') + (day !== undefined ? ' dated' : '') + '" data-id="' + it.id + '" tabindex="-1"' + (desk.matches ? ' draggable="true"' : '') + '>' +
      (day || '') +
      '<div class="swipe-done" aria-hidden="true"><svg class="ic ic-2" width="24" height="24"><use href="#i-check"/></svg></div>' +
      '<div class="swipe-move"><span class="move-group">' + moves + '</span></div>' +
      '<div class="row-inner">' +
      '<button class="circle" aria-label="Mark done" aria-describedby="t-' + it.id + '"><svg class="ic ic-2" width="16" height="16"><use href="#i-check"/></svg></button>' +
      pic.html +
      '<div class="text" id="t-' + it.id + '" role="button">' + textHtml(it) + '</div>' +
      linkHtml(it) +
      (needsDay(it) ? '<button class="link pickday" aria-label="Pick a day" aria-describedby="t-' + it.id + '"><svg class="ic" width="20" height="20"><use href="#i-calendar"/></svg></button>' : '') +
      (w ? '<button class="wsnooze" data-snooze="' + esc(w.id) + '" aria-label="Snooze ' + SNOOZE_DAYS + ' days" aria-describedby="t-' + it.id + '">Snooze ' + SNOOZE_DAYS + ' d</button>' : '') +
      '<button class="move-btn" aria-label="Move task" aria-describedby="t-' + it.id + '" aria-haspopup="menu" aria-expanded="false"><svg class="ic" width="20" height="20"><use href="#i-move"/></svg></button>' +
      '</div></li>';
  }

  const DONE_PAGE = 300;
  let doneShown = DONE_PAGE;
  const MORE = '<li class="dmore" aria-hidden="true" style="height:1px"></li>';
  const doneList = () => Object.values(items).filter((i) => i.done).sort((a, b) => b.doneAt - a.doneAt);
  // Done rows from..to, with a day header wherever the day changes from last. Each row is a
  // real button, described by its section and time as they show.
  // A day header carries that day's XP in data-xp (drawn by app.css), so its text stays the label.
  let dayXp = new Map();
  function doneRows(done, from, to, last) {
    let html = '';
    for (const it of done.slice(from, to)) {
      const label = dayLabel(it.doneAt);
      if (label !== last) {
        const xp = dayXp.get(midnight(new Date(it.doneAt)));
        html += '<li class="dhead"' + (xp ? ' data-xp="' + fmt(xp) + ' XP"' : '') + '>' + label + '</li>';
        last = label;
      }
      const t = new Date(it.doneAt);
      html += '<li class="drow" data-id="' + it.id + '">' +
        '<button class="dbtn" aria-label="Reopen ' + esc(it.text) + '" aria-describedby="ds-' + it.id + ' dt-' + it.id + '">' +
        '<span class="dcheck" aria-hidden="true"><svg class="ic ic-2" width="16" height="16"><use href="#i-check"/></svg></span>' +
        '<span class="dbody"><span class="dtext">' + textHtml(it, false) + '</span><span class="meta" id="ds-' + it.id + '">' + LABEL[it.section] + '</span></span>' +
        skillSlot(it) +
        '<span class="meta dtime" id="dt-' + it.id + '">' + pad(t.getHours()) + ':' + pad(t.getMinutes()) + '</span></button></li>';
    }
    return html;
  }
  // I7: a task from Today finished since local midnight.
  const ALL_DONE = 'All done for today.';
  function doneToday(all) {
    const m = midnight();
    return all.some((i) => i.done && i.section === 'today' && i.doneAt >= m);
  }
  const doneSince = (t) => Object.values(items).filter((i) => i.done && i.doneAt >= t);

  // Today's progress under the title: done of Today's tasks, and the XP the whole day earned.
  function renderProgress() {
    const el = $('progress');
    const on = view === 'list' && ui.section === 'today' && loaded;
    const m = midnight();
    const ticked = on ? doneSince(m).filter((i) => i.section === 'today').length : 0;
    const total = on ? ticked + openIn('today').length : 0;
    el.hidden = !total;
    if (!total) return;
    const xp = xpSum(doneSince(m).flatMap(paysAt));
    if (!$('progressN')) $('progressText').innerHTML = '<span id="progressN" class="roll"></span><span id="progressRest"></span>';
    rollTo($('progressN'), String(ticked));
    $('progressRest').textContent = ' of ' + total + ' done' + (xp && !OFF.has('skillsOut') ? ' · ' + fmt(xp) + ' XP today' : '');
    $('progressFill').style.transform = 'scaleX(' + (ticked / total).toFixed(3) + ')';
  }

  // Today cleared: what the day paid, skill by skill, with the level when the board has it.
  function rewardsHtml() {
    const done = doneSince(midnight());
    const rows = bySkill(done);
    if (!rows.length) return '';
    loadLevels();
    return '<p class="rsum">' + done.length + (done.length === 1 ? ' task, ' : ' tasks, ') + fmt(xpSum(rows)) + ' XP earned</p>' +
      '<ul class="rlist">' + rows.map((r) => '<li>' + skillImg(r.skill) + '<span class="rname">' + SKILL[r.skill] + '</span><b>+' + fmt(r.xp) + '</b>' +
        '<span class="rlevel">' + (levels && levels[r.skill] ? 'Level ' + levels[r.skill] : '') + '</span></li>').join('') + '</ul>';
  }

  // Done opens on the week: tasks per day for the last seven days, the week's XP and its skills.
  const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
  function renderWeek(done) {
    const el = $('week');
    const today = midnight();
    const start = midnight(new Date(today - 6 * 86400000 + 43200000)); // six days back, safe across a clock change
    const week = done.filter((i) => i.doneAt >= start);
    el.hidden = view !== 'done' || !done.length;
    if (el.hidden) return;
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const t = midnight(new Date(today - i * 86400000 + 43200000));
      days.push({ t, n: week.filter((x) => midnight(new Date(x.doneAt)) === t).length, label: WEEKDAYS[new Date(t).getDay()] });
    }
    const max = Math.max(1, ...days.map((d) => d.n));
    const skills = bySkill(week);
    el.innerHTML = '<div class="wk-head"><span>This week</span><span class="meta">' + week.length + (week.length === 1 ? ' task' : ' tasks') + ' · ' + fmt(xpSum(skills)) + ' XP</span></div>' +
      '<div class="wk-bars" aria-hidden="true">' + days.map((d, i) => '<div class="wk-day' + (i === 6 ? ' now' : '') + '"><span class="wk-n">' + (d.n || '') + '</span><span class="wk-bar" data-h="' + (d.n / max).toFixed(3) + '"></span><span class="wk-l">' + d.label + '</span></div>').join('') + '</div>' +
      (skills.length ? '<div class="wk-skills">' + skills.map((s) => '<span>' + skillImg(s.skill) + SKILL[s.skill] + ' ' + fmt(s.xp) + '</span>').join('') + '</div>' : '');
    el.setAttribute('aria-label', 'This week: ' + week.length + ' tasks done, ' + fmt(xpSum(skills)) + ' XP');
    // Heights through the CSSOM: a bar never shorter than a sliver, so an empty day still reads as a day.
    for (const b of el.querySelectorAll('.wk-bar')) b.style.height = Math.max(3, Math.round(Number(b.dataset.h) * 44)) + 'px';
    loadLevels();
  }

  // The chrome (title, counts, controls) always updates at once. The list waits while a
  // row animates out, a finger is on a row, the move menu is open or a row shows its
  // move buttons, so nothing is rebuilt under a gesture.
  let renderQueued = false;
  function render() {
    // A reveal on a task that is gone, done or moved elsewhere lets go, so it can not hold the list.
    if (revealed) {
      const it = items[revealed.dataset.id];
      if (!it || it.done || view !== 'list' || it.section !== ui.section) closeReveal();
    }
    renderChrome();
    if (leaving.size || pressed || menuRow || revealed) { renderQueued = true; return; }
    renderQueued = false;
    renderList();
  }

  function renderChrome() {
    document.body.classList.toggle('view-done', view === 'done');
    document.body.classList.toggle('view-list', view === 'list');
    $('title').textContent = view === 'done' ? 'Done' : LABEL[ui.section];
    document.title = view === 'done' ? 'Done' : 'To-do';
    // One line under the title: Today's date and what is left, Soon's count, nothing pressing in Someday.
    const dl = $('dateLine');
    dl.hidden = view !== 'list' || !loaded;
    if (!dl.hidden) {
      const n = openIn(ui.section).length;
      const left = n ? n + ' to do' : '';
      const d = new Date(now());
      dl.textContent = ui.section === 'today' ? DAYNAME[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHNAME[d.getMonth()] + (left ? ', ' + left : doneToday(Object.values(items)) ? ', all done' : '')
        : ui.section === 'lanes' || ui.section === 'someday' ? 'No hurry' : left;
      if (!dl.textContent) dl.hidden = true;
    }
    paintGone();

    for (const b of document.querySelectorAll('#switcher button')) {
      if (b.dataset.section === ui.section) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    }
    for (const b of document.querySelectorAll('.nav-item')) {
      const on = view === 'done' ? b.dataset.section === 'done' : b.dataset.section === ui.section;
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
      const c = b.querySelector('.count');
      if (c) { const n = countIn(b.dataset.section); c.textContent = n ? String(n) : ''; }
    }
    // The phone switcher shows how much waits in Soon and Someday, as the sidebar does.
    for (const c of document.querySelectorAll('#switcher .scount')) {
      const n = countIn(c.parentElement.dataset.section);
      c.textContent = n ? String(n) : '';
    }
    renderProgress();
    renderEnergy();
    renderRun();
    renderFate();
    renderWaitLine();
    if ($('capture').hidden) $('capLabel').textContent = 'Adds to ' + LABEL[addTo()];
    $('install').hidden = !(view === 'list' && showInstall());
  }

  let lastHtml = null;     // the list as last written, without the entrance class; null after a row got inline styles
  let shownKey = '';       // what the list shows: 'skeleton', 'done' or a section
  let pendingFocus = null; // a row id that takes focus in the next write (Undo pressed from the keyboard)
  const byId = (id) => $('list').querySelector('[data-id="' + CSS.escape(id) + '"]');
  const focusRow = (el) => (el.querySelector('.dbtn') || el).focus({ preventScroll: true });
  // The next row that stays, else the one above: where focus goes when a row leaves.
  function neighbour(el) {
    const stays = (n) => n.dataset.id && !gone(n);
    let n = el.nextElementSibling;
    while (n && !stays(n)) n = n.nextElementSibling;
    if (!n) {
      n = el.previousElementSibling;
      while (n && !stays(n)) n = n.previousElementSibling;
    }
    return n ? n.dataset.id : null;
  }

  function renderList() {
    const list = $('list');
    const all = Object.values(items);
    const empty = $('empty');
    let html = '';
    let emptyText = '';
    let key = view === 'done' ? 'done' : ui.section;
    let ids = null; // the open rows about to show (list view only)

    if (!loaded && !all.length) {
      key = 'skeleton';
      html = [1, 2, 3].map(() => '<li class="row skeleton" aria-hidden="true"><div class="row-inner"><span class="circle-static"></span><div class="bar"></div></div></li>').join('');
    } else if (view === 'list') {
      const open = openIn(ui.section);
      const cals = open.filter((it) => tail(it) === 1); // Soon's confirmed appointments, then
      const reps = open.filter((it) => tail(it) === 2); // its repeats, last in the order
      const rows = open.filter((it) => !tail(it));
      ids = new Set([...rows, ...(calOpen ? cals : []), ...(repsOpen ? reps : [])].map((it) => it.id));
      // Soon: the dates, then "This week" (undated and flagged), then "Needs a date".
      const soon = ui.section === 'soon';
      const loose = soon ? rows.filter((it) => !dueKey(it)) : [];
      const flagged = loose.filter((it) => it.week === true);
      const label = (it, i) => (it === flagged[0] ? '<li class="sublabel sublabel-week">This week<span>' + flagged.length + ' left</span></li>'
        : it === loose[flagged.length] ? '<li class="sublabel">Needs a date</li>' : '');
      // Today: the evening's own head. Soon: the day at the left of its first task, a head when the
      // month changes.
      const eveHead = (it, i) => (ui.section === 'today' && isEve(it) && (i === 0 || !isEve(rows[i - 1])) ? '<li class="sublabel sublabel-eve">This evening</li>' : '');
      // A day that has passed keeps its red date on the row instead.
      const from = ymd(new Date(now()));
      const dueOf = (it) => { const d = soon && it ? nameParts(it).due : null; return d && d >= from ? d : null; };
      const monthHead = (it, i) => {
        const d = dueOf(it);
        const was = (i && dueOf(rows[i - 1])) || from;
        return d && d.slice(0, 7) > was.slice(0, 7) ? '<li class="sublabel sublabel-month">' + MONTHNAME[Number(d.slice(5, 7)) - 1] + '</li>' : '';
      };
      const dayMark = (it, i) => {
        const d = dueOf(it);
        if (!d) return undefined;
        if (i && dueOf(rows[i - 1]) === d) return '';
        return '<span class="day" aria-hidden="true"><b>' + Number(d.slice(8)) + '</b>' + DAYS[new Date(d + 'T12:00:00').getDay()] + '</span>';
      };
      // The Lanes tab: a head for each lane that has tasks, with its count.
      const lanesTab = ui.section === 'lanes';
      const laneHead = (it, i) => ((i === 0 ? it.section !== 'someday' : rows[i - 1].section !== it.section)
        ? '<li class="sublabel sublabel-lane">' + (it.section === 'someday' ? 'The rest' : LABEL[it.section]) + '<span>' + rows.filter((r) => r.section === it.section).length + '</span></li>' : '');
      html = rows.map((it, i) => (lanesTab ? laneHead(it, i) : eveHead(it, i) + label(it, i) + monthHead(it, i)) + rowHtml(it, justAdded.has(it.id), dayMark(it, i), i === 0 && ui.section === 'today' && !isEve(it))).join('');
      if (cals.length) {
        html += '<li class="sublabel sublabel-fold"><button type="button" class="rep-fold cal-fold" aria-expanded="' + calOpen + '">' +
          CAL_ICON + cals.length + ' on the calendar</button></li>';
        if (calOpen) html += cals.map((it) => rowHtml(it, justAdded.has(it.id))).join('');
      }
      if (reps.length) {
        html += '<li class="sublabel sublabel-fold"><button type="button" class="rep-fold" aria-expanded="' + repsOpen + '">' +
          REPEAT_ICON.replace('role="img" aria-label="Repeats"', 'aria-hidden="true"') + reps.length + (reps.length === 1 ? ' repeat' : ' repeats') + '</button></li>';
        if (repsOpen) html += reps.map((it) => rowHtml(it, justAdded.has(it.id))).join('');
      }
      if (!rows.length && !reps.length && !cals.length) {
        emptyText = !all.length ? (desk.matches ? 'Nothing here yet. Press N or click plus to add a task.' : 'Nothing here yet. Tap plus to add a task.')
          : ui.section === 'today' && doneToday(all) ? ALL_DONE : EMPTY[ui.section];
      }
    } else {
      const done = doneList();
      dayXp = new Map();
      for (const it of done) { const d = midnight(new Date(it.doneAt)); dayXp.set(d, (dayXp.get(d) || 0) + xpSum(paysAt(it))); }
      html = doneRows(done, 0, doneShown, '');
      if (done.length > doneShown) html += MORE;
      if (!done.length) emptyText = 'Done tasks will show up here.';
    }

    const same = key === shownKey; // no section switch, skeleton or first paint: changes animate
    // A row that left without an exit of its own (a poll, an Undo, a delete) collapses first.
    // The list is written once it is gone, like every other row that leaves.
    if (same && ids) {
      const out = Array.from(list.querySelectorAll('.row[data-id]')).filter((r) => !ids.has(r.dataset.id) && !r.classList.contains('collapsing'));
      if (out.length) {
        for (const r of out) {
          const unlock = lock(r.dataset.id);
          collapse(r).finally(unlock);
        }
        renderQueued = true;
        return;
      }
    }

    const emptyWas = !empty.hidden;
    empty.hidden = !emptyText;
    empty.querySelector('p').textContent = emptyText;
    empty.classList.toggle('all-done', emptyText === ALL_DONE);
    const rewards = emptyText === ALL_DONE && !OFF.has('skillsOut') ? rewardsHtml() : '';
    const rw = $('rewards');
    if (rw.innerHTML !== rewards) rw.innerHTML = rewards;
    rw.hidden = !rewards;
    renderWeek(view === 'done' && loaded ? doneList() : []);
    // The empty state arrives a moment after the last row has gone, rising 4px.
    if (same && emptyText && !emptyWas) {
      play(empty, [{ opacity: 0, transform: 'translateY(' + 4 * M.dist + 'px)' }, { opacity: 1, transform: 'none' }], { delay: 60, fill: 'backwards' });
    }
    const cmp = html.replace(/ class="row enter"/g, ' class="row"');
    if (same && cmp === lastHtml) { justAdded.clear(); return; } // nothing changed: a running entrance plays on

    const a = document.activeElement;
    const focused = a && a.closest ? a.closest('#list > [data-id]') : null;
    const free = !a || a === document.body || menu.contains(a) || toastEl.contains(a);
    const order = Array.from(list.children, (el) => el.dataset.id).filter(Boolean);
    // First: where each row stands now. A collapsed row counts as gone, so an Undo fades it back in.
    const tops = new Map();
    if (same && ids) {
      for (const r of list.querySelectorAll('.row[data-id]')) {
        if (!r.classList.contains('collapsing')) tops.set(r.dataset.id, r.getBoundingClientRect().top);
      }
    }

    const from = shownKey;
    list.innerHTML = html;
    lastHtml = cmp;
    shownKey = key;
    justAdded.clear();
    if (from && !same) handOff(from, key);

    // Last, invert, play: rows that stay glide from where they stood, new rows fade in.
    // Rows with .enter already have their entrance.
    if (same && ids) {
      for (const r of list.querySelectorAll('.row[data-id]')) {
        if (r.classList.contains('enter')) continue;
        const top = tops.get(r.dataset.id);
        if (top === undefined) {
          play(r, [{ opacity: 0, transform: 'translateY(' + -8 * M.dist + 'px)' }, { opacity: 1, transform: 'none' }]);
        } else if (!M.reduced) {
          const dy = top - r.getBoundingClientRect().top;
          if (Math.abs(dy) >= 1) play(r, [{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }]);
        }
      }
    }

    // Focus stays on its row, or moves to the row next to the one that left.
    let target = pendingFocus && free ? byId(pendingFocus) : null;
    if (!target && focused) {
      target = byId(focused.dataset.id);
      const i = order.indexOf(focused.dataset.id);
      for (let j = i + 1; !target && j < order.length; j++) target = byId(order[j]);
      for (let j = i - 1; !target && j >= 0; j--) target = byId(order[j]);
    }
    if (target) focusRow(target);
    pendingFocus = null;

    const more = list.querySelector('.dmore');
    moreObserver.disconnect();
    if (more) moreObserver.observe(more);
    // B6: the first list with rows after load.
    if (!nudgeSeen && ids && ids.size) { nudgeSeen = true; maybeNudge(); }
  }

  // The list's content changed wholesale. A section switch fades it in with no slide and no
  // outgoing phase; the skeleton gives way to all rows at once. The first paint and the Done
  // layer (setSection) do not come through here.
  function handOff(from, key) {
    if (from === 'done' || key === 'done' || key === 'skeleton') return;
    const duration = from === 'skeleton' ? M.exit : M.move;
    for (const el of [$('list'), $('empty')]) {
      if (!el.hidden) play(el, [{ opacity: 0 }, { opacity: 1 }], { duration });
    }
  }

  const moreObserver = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) moreDone();
  });
  // The next page of Done goes in at the sentinel, and the rows already there stay as they are.
  // A day split across the pages keeps its one header. When the list is behind the model
  // (a change waits to be drawn), the whole list is drawn instead.
  function moreDone() {
    const list = $('list');
    const more = list.querySelector('.dmore');
    if (!more || view !== 'done' || shownKey !== 'done') return;
    const done = doneList();
    const next = doneShown + DONE_PAGE;
    if (lastHtml !== doneRows(done, 0, doneShown, '') + MORE) { doneShown = next; render(); return; }
    const heads = list.querySelectorAll('.dhead');
    moreObserver.disconnect();
    more.insertAdjacentHTML('beforebegin', doneRows(done, doneShown, next, heads.length ? heads[heads.length - 1].textContent : ''));
    doneShown = next;
    const again = done.length > doneShown;
    if (again) moreObserver.observe(more); else more.remove();
    lastHtml = doneRows(done, 0, doneShown, '') + (again ? MORE : '');
  }

  // First use: the top row slides a little way right over the soft done fill, once. Only with
  // both sheets down, so it is seen; it counts as shown once it has played to the end.
  let nudgeSeen = false;
  function maybeNudge() {
    if (ui.nudged || M.reduced || view !== 'list' || desk.matches || matchMedia('(hover: hover)').matches) return;
    if (!$('capture').hidden || !$('edit').hidden) return;
    const first = $('list').querySelector('.row:not(.skeleton)');
    if (!first || first.classList.contains('nudge')) return;
    first.classList.add('nudge');
    first.addEventListener('animationend', (e) => {
      if (e.animationName !== 'nudge') return;
      first.classList.remove('nudge');
      ui.nudged = true;
      saveUi();
    });
  }

  /* ---------- Install card (Safari on iPhone only, before install) ---------- */
  function isStandalone() {
    return navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  }
  function showInstall() {
    if (ui.installOff) return false;
    if (isStandalone()) { ui.installOff = true; saveUi(); return false; }
    const ua = navigator.userAgent;
    return navigator.standalone === false && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  }
  $('installClose').addEventListener('click', () => { ui.installOff = true; saveUi(); render(); });

  /* ---------- Navigation ---------- */
  function setSection(s) {
    if (s === 'someday' && !desk.matches) s = 'lanes'; // one Someday tab on the phone
    closeMenu();
    closeReveal();
    dropGesture();
    // Rows still leaving are cut short: their ops are already written.
    for (const t of leaving.values()) clearTimeout(t);
    leaving.clear();
    const was = view;
    if (s !== (was === 'done' ? 'done' : ui.section)) Views.view(s); // a tab Paul went to; the one on screen again is not counted
    // Leaving Done: a still copy of it stays on top and sinks away over the list.
    const ghost = was === 'done' && s !== 'done' && shownKey === 'done' ? liftCol() : null;
    if (s === 'done') { view = 'done'; doneShown = DONE_PAGE; }
    else { view = 'list'; ui.section = s; saveUi(); }
    hideInline(true);
    render();
    window.scrollTo(0, 0);
    if (was !== view) layer(view === 'done', ghost);
  }

  // Done is a layer above the list. It rises 12px and fades in while the add button and the
  // switcher fade out; closing it plays the reverse. Reduced motion: opacity only (--dist).
  let colGhost = null;
  function liftCol() {
    const col = document.querySelector('.col');
    const r = col.getBoundingClientRect();
    const lc = getComputedStyle($('list'));
    const gh = col.cloneNode(true);
    // What shows in Done stays shown once the body says list, and no id is left twice.
    for (const el of gh.querySelectorAll('.list-only, [hidden]')) el.remove();
    for (const el of gh.querySelectorAll('.done-only')) el.classList.remove('done-only');
    for (const el of gh.querySelectorAll('[id]')) el.removeAttribute('id');
    const gl = gh.querySelector('.list');
    if (gl) { gl.style.display = lc.display; gl.style.padding = lc.padding; }
    gh.classList.add('col-ghost');
    gh.setAttribute('aria-hidden', 'true');
    gh.inert = true;
    Object.assign(gh.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: Math.max(0, innerHeight - r.top) + 'px' });
    return gh;
  }
  function layer(open, ghost) {
    const col = document.querySelector('.col');
    const bar = desk.matches ? [] : [$('fab'), $('switcher')];
    const y = 'translateY(' + 12 * M.dist + 'px)';
    if (colGhost) { colGhost.remove(); colGhost = null; }
    if (open) {
      play(col, [{ opacity: 0, transform: y }, { opacity: 1, transform: 'none' }]);
      for (const el of bar) {
        el.classList.add('layer-out'); // shown while it fades, though the body says Done
        leave(el, [{ opacity: 1 }, { opacity: 0 }], {}).then((ok) => {
          if (!ok) return;
          el.classList.remove('layer-out');
          rest(el);
        });
      }
      return;
    }
    for (const el of bar) {
      rest(el);
      el.classList.remove('layer-out');
      play(el, [{ opacity: 0 }, { opacity: 1 }], {});
    }
    if (!ghost) return;
    colGhost = ghost;
    document.body.append(ghost);
    play(ghost, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: y }], { duration: M.exit, fill: 'forwards' }).then(() => {
      ghost.remove();
      if (colGhost === ghost) colGhost = null;
    });
  }
  for (const b of document.querySelectorAll('#switcher button, .nav-item')) {
    b.addEventListener('click', () => setSection(b.dataset.section));
  }
  $('historyBtn').addEventListener('click', () => setSection('done'));

  /* ---------- More: Done, Music and Give me one behind one button at the top right (2026-12-28) ---------- */
  const moreMenu = $('moreMenu');
  let moreOn = false;
  function showMore(on, refocus = true) {
    if (on === moreOn) return;
    moreOn = on;
    $('moreBtn').setAttribute('aria-expanded', String(on));
    if (!on) {
      if (refocus && moreMenu.contains(document.activeElement)) $('moreBtn').focus({ preventScroll: true });
      leave(moreMenu, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: menuScale() }]).then((ok) => { if (ok) { moreMenu.hidden = true; rest(moreMenu); } });
      return;
    }
    closeMenu();
    closeReveal();
    Views.view('panel:more');
    rest(moreMenu);
    moreMenu.hidden = false;
    const r = $('moreBtn').getBoundingClientRect();
    moreMenu.style.top = Math.round(r.bottom + 4) + 'px';
    moreMenu.style.left = Math.round(r.right - moreMenu.offsetWidth) + 'px';
    moreMenu.style.transformOrigin = 'top right';
    play(moreMenu, [{ opacity: 0, transform: menuScale() }, { opacity: 1, transform: 'none' }], { duration: M.exit });
    if (keyed) moreMenu.querySelector('button').focus({ preventScroll: true });
  }
  $('moreBtn').addEventListener('click', () => showMore(!moreOn));
  moreMenu.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    showMore(false);
    if (b.dataset.act === 'done') setSection('done');
    else if (b.dataset.act === 'music') openSound();
    else openPick();
  });
  document.addEventListener('pointerdown', (e) => {
    if (moreOn && !moreMenu.contains(e.target) && !$('moreBtn').contains(e.target)) { showMore(false, false); swallow(400); }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!moreOn) return;
    const bs = Array.from(moreMenu.querySelectorAll('button')).filter((b) => b.offsetParent);
    const i = bs.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') showMore(false);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus();
    else if (e.key !== 'Enter' && e.key !== ' ') return;
    else { e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
  }, true);
  $('closeDone').addEventListener('click', () => setSection(ui.section));

  /* ---------- Toast ---------- */
  const toastEl = $('toast');
  let toastTimer = 0;
  let toastOn = false;
  let undoFn = null;
  let undoId = null;
  const toastHeld = { pointer: false, focus: false }; // the timer waits while either is true
  function toast(text, undo, id) {
    const tx = $('toastText');
    say(text);
    undoFn = undo;
    undoId = id || null;
    if (toastOn && !toastEl.hidden) {
      // Already up: only the words change.
      tx.textContent = text;
      play(tx, [{ opacity: 0 }, { opacity: 1 }], { duration: M.press });
    } else if (!toastEl.hidden) {
      // Caught on its way out: it comes back from where it is.
      const cs = getComputedStyle(toastEl);
      const from = { opacity: cs.opacity, translate: cs.translate };
      rest(toastEl);
      tx.textContent = text;
      play(toastEl, [from, { opacity: 1, translate: '0 0' }], { duration: M.press });
    } else {
      tx.textContent = text;
      toastEl.hidden = false; // the entrance is toast-in in app.css
    }
    toastOn = true;
    toastEl.classList.remove('leaving');
    armToast(TOAST_MS);
  }
  function armToast(ms) {
    clearTimeout(toastTimer);
    if (!toastHeld.pointer && !toastHeld.focus) toastTimer = setTimeout(hideToast, ms);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    undoFn = null;
    undoId = null;
    toastHeld.pointer = toastHeld.focus = false;
    if (!toastOn) return;
    toastOn = false;
    if (toastEl.hidden) return;
    toastEl.classList.add('leaving');
    leave(toastEl, [{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 ' + 8 * M.dist + 'px' }]).then((ok) => {
      if (!ok) return;
      toastEl.hidden = true;
      toastEl.classList.remove('leaving');
      rest(toastEl);
    });
  }
  // A finger, the pointer or focus on the toast holds it; letting go leaves 2 seconds.
  function holdToast(k, on) {
    const was = toastHeld.pointer || toastHeld.focus;
    toastHeld[k] = on;
    if (!toastOn) return;
    if (on) clearTimeout(toastTimer);
    else if (was && !toastHeld.pointer && !toastHeld.focus) armToast(2000);
  }
  toastEl.addEventListener('pointerenter', () => holdToast('pointer', true));
  toastEl.addEventListener('pointerdown', () => holdToast('pointer', true));
  toastEl.addEventListener('pointerleave', () => holdToast('pointer', false));
  toastEl.addEventListener('focusin', () => holdToast('focus', true));
  toastEl.addEventListener('focusout', (e) => { if (!toastEl.contains(e.relatedTarget)) holdToast('focus', false); });
  // The toast's Undo, from its button or Ctrl/Cmd+Z. Only while the toast is up.
  function undo() {
    const f = undoFn;
    const id = undoId;
    if (!f) return;
    // Focus in the toast goes to the task the Undo brings back, or next to the one it takes away.
    if (id && toastEl.contains(document.activeElement)) {
      const el = byId(id);
      pendingFocus = !el || gone(el) ? id : neighbour(el);
    }
    hideToast();
    f();
    say('Undone.');
  }
  $('toastUndo').addEventListener('click', undo);

  /* ---------- Row animations ---------- */
  // The op is written at the tap. A leaving lock then keeps the old row on screen while
  // it plays its exit, and the list is redrawn once no row is leaving.
  const leaving = new Map(); // id -> failsafe timer
  let pressed = null;        // id of the row under a finger
  function lock(id) {
    clearTimeout(leaving.get(id));
    // Failsafe: a lost animation or a page frozen by iOS never blocks the list for good. Longer than
    // the longest exit (a tick: draw 180, hold 500, close 300).
    const t = setTimeout(() => unlock(id, t), 1600);
    leaving.set(id, t);
    return () => unlock(id, t);
  }
  function unlock(id, t) {
    if (leaving.get(id) !== t) return; // already dropped, or taken again since
    clearTimeout(t);
    leaving.delete(id);
    if (renderQueued) render();
  }
  // A row on its way out takes no more taps.
  function gone(row) {
    return !row.isConnected || leaving.has(row.dataset.id) || row.classList.contains('collapsing') || !!row.querySelector('.circle.checked');
  }
  // A finger or the menu let go of the list. Draw what waited a moment later, so the
  // click that follows a pointerup still finds its row.
  let wakeTimer = 0;
  function wake() {
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => { if (renderQueued) render(); }, 100);
  }
  function release() {
    if (!pressed) return;
    pressed = null;
    wake();
  }

  // The row closes to nothing (reduced motion: it fades). The end state is written inline
  // and the animation plays from the old one, so a cut animation still leaves it closed.
  function collapse(row) {
    if (!row.isConnected) return Promise.resolve(false);
    lastHtml = null;
    row.classList.add('collapsing');
    if (M.reduced) {
      row.style.opacity = '0';
      return play(row, [{ opacity: 1 }, { opacity: 0 }], { duration: M.exit });
    }
    const cs = getComputedStyle(row);
    const from = { height: row.offsetHeight + 'px', opacity: 1 };
    const to = { height: '0px', opacity: 0 };
    // Done rows and day headers carry padding, and desktop rows their 8px margin, which a height
    // of 0 can not close.
    for (const k of ['paddingTop', 'paddingBottom', 'borderTopWidth', 'marginBottom']) {
      if (parseFloat(cs[k])) { from[k] = cs[k]; to[k] = '0px'; }
    }
    Object.assign(row.style, to);
    return play(row, [from, to]);
  }

  // Reopen mirrors the check: the tick drains to an empty ring and the text comes back, then
  // the row closes, with its day header if nothing is left under it. Written at the tap.
  function reopenRow(d) {
    const id = d.dataset.id;
    if (!d.isConnected || leaving.has(id) || d.classList.contains('reopening') || d.classList.contains('collapsing')) return;
    const unlock = lock(id);
    lastHtml = null;
    d.classList.add('reopening');
    reopen(id);
    // The drain (--dur-press), a short rest so the open ring registers, then the collapse.
    sleep(M.press + 80).then(() => {
      const it = items[id];
      if (it && it.done) { d.classList.remove('reopening'); return; } // Undo came during the drain
      const head = orphanHead(d);
      return Promise.all([collapse(d), head ? collapse(head) : null]);
    }).finally(unlock);
  }
  // The day header above a done row, when every other row under it is leaving too.
  function orphanHead(d) {
    const stays = (n) => n.classList.contains('drow') && !gone(n) && !n.classList.contains('reopening');
    let h = d.previousElementSibling;
    while (h && !h.classList.contains('dhead')) { if (stays(h)) return null; h = h.previousElementSibling; }
    let n = d.nextElementSibling;
    while (n && n.classList.contains('drow')) { if (stays(n)) return null; n = n.nextElementSibling; }
    return h && !h.classList.contains('collapsing') ? h : null;
  }

  // The tick (the kit, 2026-12-06): the circle fills done green (--t-press) while the check stroke
  // draws (DRAW, --ease-out), both in app.css from .checked; the text greys; the row holds HOLD so
  // the tick is seen; then the list closes the gap (collapse, --t-move on the kit curve). No pop.
  // Reduced motion: the check fades in and the row fades out. The op is written at the tap.
  const DRAW = 180;
  const HOLD = 500;
  function completeRow(row) {
    if (gone(row)) return false; // a double tap or Space twice runs once
    const id = row.dataset.id;
    const unlock = lock(id);
    lastHtml = null;
    row.classList.add('ticked');
    row.querySelector('.circle').classList.add('checked');
    markDone(id);
    sleep((M.reduced ? M.press : DRAW) + HOLD).then(() => {
      const it = items[id];
      if (it && !it.done) {
        // Undo came during the hold: the row stays.
        row.classList.remove('ticked');
        row.querySelector('.circle').classList.remove('checked');
        return;
      }
      return collapse(row);
    }).finally(unlock);
    return true;
  }

  // Menu, reveal and sidebar moves: the row slides out to the left, then collapses.
  function slideOut(row, dir) {
    if (gone(row)) return false;
    const unlock = lock(row.dataset.id);
    lastHtml = null;
    const inner = row.querySelector('.row-inner');
    const from = getComputedStyle(inner).transform;
    stopSlide(inner);
    row.classList.add('sliding');
    let slid;
    if (M.reduced) {
      inner.style.opacity = '0';
      slid = play(inner, [{ opacity: 1 }, { opacity: 0 }], { duration: M.exit });
    } else {
      const to = 'translateX(' + (dir > 0 ? '100%' : '-100%') + ')';
      inner.style.transform = to;
      slid = play(inner, [{ transform: from }, { transform: to }]);
    }
    slid.then(() => collapse(row)).finally(unlock);
    return true;
  }

  /* ---------- Swipe, long press, taps ---------- */
  const list = $('list');
  let g = null;             // the gesture in progress
  let revealed = null;      // the row showing its move buttons
  let swallowUntil = 0;     // taps right after a swipe, long press or menu close are not taps
  const swallow = (ms = 450) => { swallowUntil = Date.now() + ms; };

  function revealWidth(row) {
    return row.querySelector('.move-group').offsetWidth + 12;
  }
  // Puts the row's content at x. Animated, it glides from where it is now and resolves
  // true when it lands (false when a newer move took over).
  const slides = new WeakMap(); // .row-inner -> its running glide
  function stopSlide(inner) {
    const a = slides.get(inner);
    if (!a) return;
    slides.delete(inner);
    a.cancel();
  }
  // A settle takes longer the further the row still has to go: 140 to 240ms.
  const settleMs = (d, w) => Math.round(M.press + (240 - M.press) * Math.min(1, Math.abs(d) / Math.max(1, w)));
  function setX(row, x, animate, duration) {
    lastHtml = null;
    const inner = row.querySelector('.row-inner');
    const from = animate ? getComputedStyle(inner).transform : 'none';
    stopSlide(inner);
    const to = x ? 'translateX(' + x + 'px)' : '';
    inner.style.transform = to;
    // Gliding home, the swipe background stays under the row until it lands.
    const home = animate && !x;
    if (!home) {
      row.classList.toggle('swipe-r', x > 0);
      row.classList.toggle('swipe-l', x < 0);
    }
    if (!animate || M.reduced || from === (to || 'none')) {
      row.classList.remove('sliding');
      if (home) row.classList.remove('swipe-r', 'swipe-l');
      return Promise.resolve(true);
    }
    row.classList.add('sliding');
    const p = play(inner, [{ transform: from }, { transform: to || 'none' }], duration ? { duration } : undefined);
    slides.set(inner, p.anim);
    return p.then((ok) => {
      if (!ok || slides.get(inner) !== p.anim) return false;
      slides.delete(inner);
      row.classList.remove('sliding');
      if (home && !inner.style.transform) row.classList.remove('swipe-r', 'swipe-l');
      return true;
    });
  }
  let revealY = 0; // the scroll position when the row opened its move buttons
  function closeReveal() {
    if (!revealed) return;
    const r = revealed;
    revealed = null;
    setX(r, 0, true).then(() => { if (renderQueued) render(); });
  }
  // A still finger lights the row up like an iOS cell; moving or letting go clears it.
  function unpress(gs) {
    if (!gs) return;
    clearTimeout(gs.lit);
    gs.row.classList.remove('pressing');
  }
  // The gesture ends without a swipe or a tap (a scroll, a view change, a lost row).
  function dropGesture() {
    if (g) { clearTimeout(g.long); unpress(g); }
    g = null;
    release();
  }

  // Paul moves on: a scroll, a touch anywhere else or the app going away closes an open reveal.
  let scrolledAt = -Infinity;
  window.addEventListener('scroll', () => {
    scrolledAt = performance.now();
    if (revealed && Math.abs(scrollY - revealY) > 8) closeReveal();
  }, { passive: true });
  let revealTap = null; // the pointerdown that only closed a reveal
  document.addEventListener('pointerdown', (e) => {
    if (!revealed || revealed.contains(e.target)) return;
    revealTap = e;
    closeReveal();
    swallow();
  }, true);
  // WebKit applies :active on touch only when a touchstart listener is there.
  document.addEventListener('touchstart', () => {}, { passive: true });

  list.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.row');
    if (!row || row.classList.contains('skeleton') || e.button !== 0 || e === revealTap) return;
    if (e.target.closest('.swipe-move button') || gone(row)) return;
    if (g) { clearTimeout(g.long); unpress(g); }
    const touch = e.pointerType !== 'mouse';
    const rw = revealed === row ? revealWidth(row) : 0;
    g = { row, id: row.dataset.id, x0: e.clientX, y0: e.clientY, x: 0, mode: null, pid: e.pointerId, touch,
      base: -rw, rw, w: 0, pts: [], long: 0, lit: 0 };
    sample(g.pts, g.base); // a flick that arrives as one move still has a speed
    pressed = g.id; // the list waits until this finger lifts
    if (!touch) return;
    const gs = g;
    gs.lit = setTimeout(() => { if (g === gs && !gs.mode) row.classList.add('pressing'); }, 90);
    // A finger that stops a fling is not a long press.
    if (performance.now() - scrolledAt < 150) return;
    gs.long = setTimeout(() => {
      if (g !== gs || gs.mode) return;
      if (!gs.row.isConnected) return dropGesture();
      gs.mode = 'long';
      unpress(gs);
      swallow(1500);
      openMenu(gs.row);
    }, 500);
  });

  list.addEventListener('pointermove', (e) => {
    if (!g || e.pointerId !== g.pid) return;
    if (!g.row.isConnected) return dropGesture();
    const dx = e.clientX - g.x0;
    const dy = e.clientY - g.y0;
    if (!g.mode) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      clearTimeout(g.long);
      unpress(g);
      if (g.touch && Math.abs(dx) > Math.abs(dy)) {
        g.mode = 'h';
        // Measured once here, so the moves that follow never force a layout. The buttons
        // only have a size while they show.
        g.w = g.row.offsetWidth;
        if (!g.rw) {
          g.row.classList.add('swipe-l');
          g.rw = revealWidth(g.row);
          g.row.classList.remove('swipe-l'); // setX puts it back when the row goes left
        }
        try { g.row.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      } else {
        return dropGesture(); // a scroll
      }
    }
    if (g.mode !== 'h') return;
    e.preventDefault();
    const w = g.w;
    const rw = g.rw;
    let x = g.base + dx;
    if (x < -rw) x = -rw - (-rw - x) * 0.25; // resist past the buttons
    if (x > w) x = w;
    g.x = x;
    sample(g.pts, x);
    setX(g.row, x, false);
    const armed = x > w * 0.4;
    if (armed !== g.row.classList.contains('armed')) {
      g.row.classList.toggle('armed', armed);
      g.row.querySelector('.circle').classList.toggle('checked', armed);
    }
  });

  function endGesture(e, cancelled) {
    if (!g || (e && e.pointerId !== g.pid)) return;
    const cur = g;
    g = null;
    clearTimeout(cur.long);
    unpress(cur);
    if (cur.mode !== 'h') {
      if (cur.mode === 'long') swallow(400);
      return release();
    }
    swallow(300);
    const row = cur.row;
    const { w, rw, x } = cur;
    // A flick counts as well as distance: past 20% moving right fast, or 24px moving left fast.
    const v = speed(cur.pts);
    if (!cancelled && (x > w * 0.4 || (x > w * 0.2 && v > 0.6))) {
      revealed = null;
      const unlock = lock(cur.id);
      row.classList.add('armed');
      row.querySelector('.circle').classList.add('checked');
      markDone(cur.id); // written at release, before the exit plays
      // The collapse waits for the slide to land (it used to start 40ms before).
      setX(row, w, true, settleMs(w - x, w)).then(() => collapse(row)).finally(unlock);
      return release();
    }
    row.classList.remove('armed');
    row.querySelector('.circle').classList.remove('checked');
    if (!cancelled && (x < -rw / 2 || (x < -24 && v < -0.4))) {
      setX(row, -rw, true, settleMs(rw + x, w));
      revealed = row;
      revealY = scrollY;
    } else {
      if (revealed === row) revealed = null;
      setX(row, 0, true, settleMs(x, w)); // the swipe classes go when it lands
    }
    release();
  }
  // On the document, so a mouse let go just off the list still ends the press.
  document.addEventListener('pointerup', (e) => endGesture(e, false));
  document.addEventListener('pointercancel', (e) => endGesture(e, true));

  list.addEventListener('click', (e) => {
    if (Date.now() < swallowUntil) return;
    if (view === 'done') {
      const d = e.target.closest('.drow');
      if (d) reopenRow(d);
      return;
    }
    // Soon's folds: Views counts the opening, not the closing.
    if (e.target.closest('.cal-fold')) { calOpen = !calOpen; if (calOpen) Views.view('panel:calendar'); render(); return; }
    if (e.target.closest('.rep-fold')) { repsOpen = !repsOpen; if (repsOpen) Views.view('panel:repeats'); render(); return; }
    const row = e.target.closest('.row');
    if (!row || row.classList.contains('skeleton')) return;
    const mv = e.target.closest('.swipe-move button');
    if (mv) {
      if (mv.hasAttribute('aria-current')) { closeReveal(); return; }
      if (gone(row)) return;
      if (mv.hasAttribute('data-eve')) { const id = row.dataset.id; const on = !isEve(items[id]); closeReveal(); setEve(id, on); return; } // stays on the page: it glides over
      revealed = null;
      if (slideOut(row, -1)) moveTo(row.dataset.id, mv.dataset.move);
      return;
    }
    if (e.target.closest('.pickday') && revealed !== row) { wantsDay(row.dataset.id); return; }
    if (e.target.closest('.link')) {
      if (revealed === row) { e.preventDefault(); closeReveal(); }
      return; // the browser opens it
    }
    if (revealed === row) { closeReveal(); return; }
    const sn = e.target.closest('.wsnooze');
    if (sn) { if (!sn.disabled) snoozeChase(sn); return; }
    if (e.target.closest('.circle')) { completeRow(row); return; }
    if (e.target.closest('.move-btn')) { openMenu(row, e.target.closest('.move-btn')); return; }
    openTask(row.dataset.id);
  });

  list.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.row');
    if (!row || row.classList.contains('skeleton') || view !== 'list') return;
    e.preventDefault();
    if (g && g.touch) return; // long press already handled it
    openMenu(row, null, e.clientX, e.clientY);
  });

  /* ---------- Drag a row onto a sidebar section (desktop) ---------- */
  list.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.row');
    if (!row) return;
    dropGesture(); // Safari sends no pointerup after a drag, so the press ends here
    row.classList.add('dragging');
    e.dataTransfer.setData('application/x-todo-id', row.dataset.id);
    e.dataTransfer.effectAllowed = 'move';
  });
  // On the document: a render during the drag can take the row out of the list.
  document.addEventListener('dragend', () => {
    for (const r of list.querySelectorAll('.row.dragging')) r.classList.remove('dragging');
  });
  for (const nav of document.querySelectorAll('.nav-item')) {
    const s = nav.dataset.section;
    if (!PLACES.includes(s)) continue;
    nav.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('application/x-todo-id')) { e.preventDefault(); nav.classList.add('drop'); }
    });
    nav.addEventListener('dragleave', () => nav.classList.remove('drop'));
    nav.addEventListener('drop', (e) => {
      nav.classList.remove('drop');
      const id = e.dataTransfer.getData('application/x-todo-id');
      if (!id) return;
      e.preventDefault();
      const it = items[id];
      if (!it || it.done || it.section === s) return; // its own section: nothing moves, nothing slides
      // Leaves like a menu move: the lock goes on, then the op is written at the drop.
      const row = byId(id);
      if (!row || slideOut(row, -1)) moveTo(id, s);
    });
  }

  /* ---------- Move menu (long press, right click, move icon) ---------- */
  const menu = $('menu');
  let menuRow = null;
  let menuOn = false;     // false as soon as it starts to leave
  let menuOpener = null;  // takes focus back when the menu closes
  const menuScale = () => 'scale(' + (1 - 0.04 * M.dist) + ')';
  function openMenu(row, anchor, x, y) {
    if (gone(row)) return; // a detached row would put the menu in the corner
    closeReveal();
    const it = items[row.dataset.id];
    if (!it) return;
    if (menuRow && menuRow !== row) expand(menuRow, false);
    if (!menuOn || menuRow !== row) Views.view('panel:move'); // the move menu (long press, right click, move icon, M)
    menuRow = row;
    menuOn = true;
    menuOpener = anchor || row;
    expand(row, true);
    // OFF weekFlag: only a task already flagged keeps "Not this week". OFF dread: no "Start this one".
    const extra = (!OFF.has('weekFlag') || it.week === true ? '<button class="sec sec-week" role="menuitemcheckbox" data-week aria-checked="' + (it.week === true) + '">' +
      WEEK_ICON.replace('role="img" aria-label="This week"', 'aria-hidden="true"') + (it.week === true ? 'Not this week' : 'This week') + '</button>' : '') +
      (!OFF.has('dread') ? '<button class="sec sec-start" role="menuitem" data-start>' + (run && run.task === it.id ? 'Stop the timer' : 'Start this one') + '</button>' : '');
    menu.innerHTML = '<div class="meta menu-title">Move to</div>' + PLACES.filter(placeShown).map((s) =>
      '<button class="sec" role="menuitem" data-move="' + s + '"' + (s === it.section && !isEve(it) ? ' aria-current="true" aria-disabled="true"' : '') + '>' + LABEL[s] + '</button>' +
      (s === 'today' ? '<button class="sec" role="menuitem" data-eve' + (isEve(it) ? ' aria-current="true" aria-disabled="true"' : '') + '>This evening</button>' : '')).join('') +
      (extra ? '<div class="menu-sep"></div>' + extra : '');
    rest(menu); // a menu still leaving comes back
    menu.classList.remove('leaving');
    menu.hidden = false;
    const r = (anchor || row).getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    let left = x !== undefined ? x : anchor ? r.right - mw : Math.min(r.left + 56, innerWidth - mw - 16);
    let top = y !== undefined ? y : r.bottom + 4;
    const above = top + mh > innerHeight - 16;
    if (above) top = (y !== undefined ? y : r.top) - mh - 4;
    menu.style.left = Math.max(12, Math.min(left, innerWidth - mw - 12)) + 'px';
    menu.style.top = Math.max(12, top) + 'px';
    // It grows from the corner next to what opened it.
    menu.style.transformOrigin = (above ? 'bottom ' : 'top ') + (anchor ? 'right' : 'left');
    play(menu, [{ opacity: 0, transform: menuScale() }, { opacity: 1, transform: 'none' }], { duration: M.exit });
    const first = menu.querySelector('button.sec:not([aria-current])');
    if (first && !(g && g.touch)) first.focus({ preventScroll: true });
  }
  // The row lights up and its move button says the menu is open.
  function expand(row, on) {
    row.classList.toggle('menu-open', on);
    const b = row.querySelector('.move-btn');
    if (b) b.setAttribute('aria-expanded', String(on));
  }
  // refocus false: focus has already gone somewhere else and stays there.
  function closeMenu(refocus = true) {
    if (!menuOn) return;
    menuOn = false;
    const back = refocus && menu.contains(document.activeElement) ? menuOpener : null;
    const row = menuRow;
    menuOpener = null;
    if (menuRow) expand(menuRow, false);
    menuRow = null;
    menu.classList.add('leaving');
    leave(menu, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: menuScale() }]).then((ok) => {
      if (!ok) return;
      menu.hidden = true;
      menu.classList.remove('leaving');
      rest(menu);
    });
    // Focus goes back to what opened the menu. The move button hides with the menu, so then the row.
    // A row that is leaving takes it itself: its move button hides once the row slides from under
    // the pointer, and the write that removes the row passes focus on to the next one.
    if (back && back.isConnected) {
      if (row && row.isConnected && gone(row)) row.focus({ preventScroll: true });
      else back.focus({ preventScroll: true });
      if (document.activeElement !== back && row && row.isConnected) row.focus({ preventScroll: true });
    }
    wake();
  }
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('button.sec');
    if (!b || !menuOn) return;
    const row = menuRow;
    if (b.hasAttribute('data-week')) { if (row) setWeek(row.dataset.id, !(items[row.dataset.id] && items[row.dataset.id].week === true)); closeMenu(); return; }
    if (b.hasAttribute('data-start')) {
      const id = row && row.dataset.id;
      closeMenu(false);
      if (id && run && run.task === id) stopRun(); else if (id) startFor(id, row);
      return;
    }
    // The leaving lock goes on before closeMenu lets go, so the slide plays on the row on screen.
    if (row && !b.hasAttribute('aria-current')) {
      const id = row.dataset.id;
      const eve = b.hasAttribute('data-eve');
      if (items[id] && items[id].section === 'today' && (eve || b.dataset.move === 'today')) { closeMenu(); setEve(id, eve); return; } // the day and the evening share a page
      if (slideOut(row, -1)) { if (eve) setEve(id, true); else moveTo(id, b.dataset.move); }
    }
    closeMenu();
  });
  document.addEventListener('pointerdown', (e) => {
    if (menuOn && !menu.contains(e.target)) {
      closeMenu();
      swallow(400);
    }
  }, true);
  // Focus moving out of the menu closes it (Tab is handled with the keys).
  menu.addEventListener('focusout', (e) => {
    if (menuOn && e.relatedTarget && !menu.contains(e.relatedTarget)) closeMenu(false);
  });

  /* ---------- Sheets ---------- */
  // The sheets and the confirm are modal: what is behind them goes inert, and focus goes
  // back to the opener when they close (pass opener false on close to skip that).
  const modals = new Map(); // open wrap -> { el, id, key } of its opener
  // Whether the last thing Paul did was a key press, so a sheet knows how it was opened.
  let keyed = false;
  document.addEventListener('keydown', () => { keyed = true; }, true);
  document.addEventListener('pointerdown', () => { keyed = false; }, true);
  // self: the app opened it by itself (a forced list, a prompt after an add or a tick), so Views does not count it.
  function modal(open, wrap, opener, self) {
    const box = wrap.querySelector('.sheet, .dialog');
    const back = open ? null : modals.get(wrap);
    if (open) {
      if (!self && !modals.has(wrap)) Views.view('sheet:' + wrap.id.toLowerCase()); // one already open is not counted again
      box.setAttribute('aria-modal', 'true');
      const el = opener || document.activeElement;
      const row = el && el.closest ? el.closest('#list > [data-id]') : null;
      modals.set(wrap, { el, id: row ? row.dataset.id : null, key: keyed || desk.matches });
    } else {
      box.removeAttribute('aria-modal');
      modals.delete(wrap);
    }
    const on = modals.size > 0;
    for (const el of [document.querySelector('.sidebar'), document.querySelector('main'), $('fab'), $('switcher'), toastEl]) el.inert = on;
    $('edit').inert = modals.has($('confirm'));
    if (!back || opener === false) return;
    const a = document.activeElement;
    // A sheet a finger opened on the phone gives no focus back, or the add button or the row would
    // light up with a focus ring. Focus only goes back when it came from the keyboard.
    if (!back.key && wrap.classList.contains('sheet-wrap')) { if (a && wrap.contains(a)) a.blur(); return; }
    if (a && a !== document.body && !a.closest('.sheet-wrap, .dialog-wrap')) return; // focus already went somewhere
    // A row moved away from the edit sheet hands focus to the row that was next to it.
    const el = back.el && back.el !== document.body && back.el.isConnected ? back.el
      : (back.id && byId(back.id)) || (back.next && byId(back.next));
    if (el) el.focus({ preventScroll: true });
  }

  const closingSheets = new Set();
  function openSheet(wrap, kb, opener, self) {
    const sheet = wrap.querySelector('.sheet');
    rest(sheet); // a sheet caught leaving comes back
    rest(wrap.querySelector('.scrim'));
    sheet.style.transform = '';
    wrap.querySelector('.scrim').style.opacity = '';
    closingSheets.delete(sheet);
    setKb(sheet, kb === undefined ? keyboard() : kb);
    wrap.hidden = false;
    modal(true, wrap, opener, self);
  }
  // after always runs once, also when the sheet is opened again before it has left.
  function closeSheet(wrap, after, refocus = true) {
    const sheet = wrap.querySelector('.sheet');
    if (wrap.hidden || closingSheets.has(sheet)) return;
    const scrim = wrap.querySelector('.scrim');
    closingSheets.add(sheet); // the keyboard dropping now does not move it
    modal(false, wrap, refocus);
    let frames;
    if (M.reduced) frames = [{ opacity: 1 }, { opacity: 0 }];
    // Desktop sheets are centred with transform, so the scale rides on its own property.
    else if (desk.matches) frames = [{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.98 }];
    else {
      // From where it is (a drag may have moved it) to its height plus the keyboard offset
      // (--kb is negative), so it ends below the screen.
      const kb = parseFloat(sheet.style.getPropertyValue('--kb')) || 0;
      frames = [{ transform: sheet.style.transform || 'none' }, { transform: 'translateY(' + (sheet.offsetHeight - kb) + 'px)' }];
    }
    // The scrim goes on from where a drag left it.
    leave(scrim, [{ opacity: getComputedStyle(scrim).opacity }, { opacity: 0 }]);
    leave(sheet, frames).then(() => {
      if (closingSheets.delete(sheet)) {
        wrap.hidden = true;
        sheet.style.transform = '';
        scrim.style.opacity = '';
        rest(sheet);
        rest(scrim);
      }
      if (after) after();
      maybeNudge();
    });
  }

  // Keep the open sheet above the iPhone keyboard. The offset rides on the CSS translate
  // property (--kb), so the sheet glides with the keyboard. Desktop never offsets.
  function keyboard() {
    const vv = window.visualViewport;
    return vv && !desk.matches ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0;
  }
  function setKb(sheet, off) {
    const vv = window.visualViewport;
    sheet.style.setProperty('--kb', -off + 'px');
    sheet.style.setProperty('--vvh', (vv ? vv.height : innerHeight) + 'px');
    sheet.classList.toggle('kb', off > 0);
  }
  // snap: the page panned under the keyboard, so the sheet follows at once, with no glide.
  function placeSheet(snap) {
    const off = keyboard();
    const typing = document.activeElement === capInput || document.activeElement === editText;
    if (off && typing && off !== ui.kb) { ui.kb = off; saveUi(); } // the next capture sheet starts there
    for (const s of document.querySelectorAll('.sheet')) {
      if (s.closest('.sheet-wrap').hidden || closingSheets.has(s)) continue;
      if (!snap) { setKb(s, off); continue; }
      s.classList.add('kb-snap');
      setKb(s, off);
      void s.offsetHeight;
      s.classList.remove('kb-snap');
    }
  }
  if (window.visualViewport) {
    visualViewport.addEventListener('resize', () => placeSheet(false));
    visualViewport.addEventListener('scroll', () => placeSheet(true));
  }

  // A sheet's body scrolls inside it once its content is taller than the room (the kit); then a
  // finger in it scrolls (pan-y) and the head still drags the sheet. A body that fits leaves every
  // drag to the sheet.
  const fits = new ResizeObserver((entries) => {
    for (const b of new Set(entries.map((e) => e.target.closest('.sheet-body')))) if (b) b.classList.toggle('scrolls', b.scrollHeight > b.clientHeight + 1);
  });
  for (const b of document.querySelectorAll('.sheet-body')) { fits.observe(b); for (const c of b.children) fits.observe(c); }

  // Swipe any sheet down to close it. The scrim lightens with the drag, and a flick closes it the
  // sheet's own way (its scrim tap); a sheet that may not close now (forced Sort or Waiting on)
  // glides back.
  for (const wrap of document.querySelectorAll('.sheet-wrap')) {
    const sheet = wrap.querySelector('.sheet');
    const scrim = wrap.querySelector('.scrim');
    let s = null;
    let back = [];   // the snap-back glides
    sheet.addEventListener('pointerdown', (e) => {
      if (desk.matches || closingSheets.has(sheet) || e.target.closest('textarea, input, button, select, a, label, summary, .stage, .chip-opts, .sheet-body.scrolls')) return;
      s = { x0: e.clientX, y0: e.clientY, dy: 0, pid: e.pointerId, h: 0, pts: [], on: false };
    });
    sheet.addEventListener('pointermove', (e) => {
      if (!s || e.pointerId !== s.pid) return;
      const dy = e.clientY - s.y0;
      if (!s.on) {
        // A tap stays a tap (a summary, a line of text): the drag starts once the finger has gone
        // 6 px down, and a sideways move is not a drag at all.
        if (Math.abs(e.clientX - s.x0) > Math.max(6, dy)) { s = null; return; }
        if (dy < 6) return;
        s.on = true;
        s.h = sheet.offsetHeight;
        for (const a of back) a.cancel();
        back = [];
        // The entry is over; ended here it can not replay when the drag lets go.
        for (const a of sheet.getAnimations()) if (a.animationName) a.finish();
        try { sheet.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        sheet.classList.add('dragging');
      }
      s.dy = Math.max(0, dy);
      sample(s.pts, s.dy);
      sheet.style.transform = 'translateY(' + s.dy + 'px)';
      scrim.style.opacity = String(Math.max(0, 1 - s.dy / Math.max(1, s.h)));
    });
    const end = () => {
      const was = s;
      s = null;
      if (!was || !was.on) return; // a tap
      sheet.classList.remove('dragging');
      const close = was.dy > 70 || (was.dy > 16 && speed(was.pts) > 0.5);
      // Closing goes on from where the finger left it (closeSheet starts from the current transform).
      if (close) { scrim.click(); if (closingSheets.has(sheet) || wrap.hidden) return; }
      const from = sheet.style.transform;
      const op = scrim.style.opacity;
      sheet.style.transform = '';
      scrim.style.opacity = '';
      // Glides on their own, so no transition is left behind for the next drag.
      if (from && !M.reduced) back.push(play(sheet, [{ transform: from }, { transform: 'none' }]).anim);
      if (op) back.push(play(scrim, [{ opacity: op }, { opacity: 1 }], {}).anim);
    };
    sheet.addEventListener('pointerup', end);
    sheet.addEventListener('pointercancel', end);
  }
  $('capture').querySelector('.scrim').addEventListener('click', () => closeCapture());
  $('edit').querySelector('.scrim').addEventListener('click', () => closeEdit());

  /* ---------- Capture ---------- */
  const capInput = $('capInput');
  function openAdd() {
    if (view !== 'list') setSection(ui.section);
    closeReveal();
    if (desk.matches) return showInline();
    capInput.value = '';
    paintCapAdd();
    capAdded = [];
    capUndo = null;
    $('capAdded').textContent = '';
    capLabel();
    // Start where the keyboard will be, so the sheet does not land and then jump.
    const kb = Number(ui.kb) || 0;
    openSheet($('capture'), kb > 0 && kb < innerHeight ? kb : 0);
    capInput.focus(); // inside the tap, so iOS brings the keyboard up
    clearTimeout(kbTimer);
    kbTimer = setTimeout(() => { if (!keyboard()) placeSheet(); }, 600); // no keyboard came
  }
  let kbTimer = 0;
  // What Return just saved stays in the sheet, ticked, so a cleared field reads as saved.
  let capAdded = [];
  // Only the new line is added, growing from nothing. Past three lines the first closes at the
  // same pace, so the sheet keeps its height. Reduced motion: the line fades in, the first goes at once.
  function addCapLine(t, id) {
    const ul = $('capAdded');
    const first = !ul.firstElementChild;
    const li = document.createElement('li');
    li.dataset.id = id;
    li.innerHTML = '<span class="ok"><svg class="ic ic-2" width="16" height="16"><use href="#i-check"/></svg></span><span class="t"></span>';
    li.querySelector('.t').textContent = t;
    ul.append(li);
    const lines = ul.querySelectorAll('li:not(.leaving)');
    const old = lines.length > 3 ? lines[0] : null;
    if (M.reduced) {
      if (old) old.remove();
      play(li, [{ opacity: 0 }, { opacity: 1 }], {});
    } else {
      const h = li.offsetHeight + 'px';
      const shut = { height: '0px', minHeight: '0px', opacity: 0 };
      const open = { height: h, minHeight: h, opacity: 1 };
      play(li, [shut, open]);
      if (first) play(ul, [{ marginTop: '-10px' }, { marginTop: '0px' }]); // the sheet's 10px gap comes with the first line
      if (old) {
        old.classList.add('leaving');
        play(old, [open, shut], { fill: 'forwards' }).then(() => old.remove());
      }
    }
    capLabel();
  }
  // The label crossfades only when its words change.
  function capLabel() {
    const l = $('capLabel');
    const t = isRestless(capInput.value.trim()) ? 'Adds to the Restless list' : (capAdded.length ? 'Added to ' : 'Adds to ') + LABEL[addTo()];
    if (l.textContent === t) return;
    l.textContent = t;
    if (!$('capture').hidden) play(l, [{ opacity: 0 }, { opacity: 1 }], { duration: M.press });
  }
  // A tidy that lands while the sheet is open: the ticked line crossfades to the tidied words and
  // carries its own Undo, so what the sheet shows matches the list. A line already gone (past three)
  // keeps its Undo for the toast when the sheet closes; so does the newest line still showing one.
  let capUndo = null;
  function swapCapText(el, text) {
    el.textContent = text;
    play(el, [{ opacity: 0 }, { opacity: 1 }], { duration: M.press });
  }
  function capTidied(id, typed, clean, undo, to, words) {
    capUndo = { id, undo, words };
    const li = $('capAdded').querySelector('li[data-id="' + id + '"]:not(.leaving)');
    const p = nameParts({ text: clean });
    const shown = p.name + (p.due ? ' · ' + dueLabel(p.due).words + (p.time ? ' ' + p.time : '') : '') + (to ? ' · ' + LABEL[to] : ''); // as the list row reads it, and where it went
    if (!li) return say('Tidied: ' + shown + '.');
    swapCapText(li.querySelector('.t'), shown);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cap-undo';
    b.textContent = 'Undo';
    b.setAttribute('aria-label', 'Undo tidy, back to ' + typed);
    b.addEventListener('click', () => {
      undo();
      if (capUndo && capUndo.id === id) capUndo = null;
      swapCapText(li.querySelector('.t'), typed);
      b.remove();
      say('Undone.');
      capInput.focus();
    });
    li.append(b);
    play(b, [{ opacity: 0 }, { opacity: 1 }], { duration: M.press });
    say('Tidied: ' + shown + '.');
  }
  let capClosing = false;
  function closeCapture() {
    if (capClosing || $('capture').hidden) return; // Escape, a tap outside and a swipe can all arrive
    capClosing = true;
    const v = cleanText(capInput.value);
    capInput.value = '';
    capInput.blur();
    if (v) addTask(v); // written at the tap: the page can hide before the sheet has left
    const held = capUndo;
    capUndo = null;
    closeSheet($('capture'), () => {
      capClosing = false;
      if (held && memo[held.id]) toast(held.words, held.undo, held.id);
      setTimeout(askReturn, 0); // a Return task waiting for its date asks now
    });
  }
  // Return or the Add button: the line goes in and the field is free for the next one.
  function capAddNow() {
    const v = cleanText(capInput.value);
    if (!v) return closeCapture(); // Return on an empty field means finished
    const rest = isRestless(v);
    const id = addTask(v);
    capInput.value = '';
    paintCapAdd();
    if (rest) { capLabel(); if (id) say('Sent to the Restless list.'); return; } // the toast says what the hub made of it
    capAdded.push(v);
    addCapLine(v, id);
    say('Added to ' + LABEL[addTo()] + '.');
  }
  function paintCapAdd() { $('capAdd').disabled = !capInput.value.trim(); }
  capInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      capAddNow();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      closeCapture();
    }
  });
  capInput.addEventListener('input', () => { capLabel(); paintCapAdd(); }); // "restless:" says where it goes
  // The field keeps the keyboard: a press on Add does not take the focus.
  $('capAdd').addEventListener('pointerdown', (e) => e.preventDefault());
  $('capAdd').addEventListener('click', () => { if (capInput.value.trim()) capAddNow(); capInput.focus({ preventScroll: true }); });
  $('fab').addEventListener('click', openAdd);
  $('capDone').addEventListener('click', closeCapture);
  $('addDesk').addEventListener('click', () => (inlineOn ? hideInline() : showInline()));

  // The desktop add field opens in a grid slot (0fr to 1fr), so the rows below make room
  // smoothly, and closes the same way. Reduced motion: it fades.
  const inlineInput = $('inlineInput');
  const inlineSlot = $('inlineSlot');
  let inlineOn = false;
  function showInline() {
    const shut = $('inlineAdd').hidden;
    if (!inlineOn) Views.view('panel:add'); // the desktop add field, as sheet:capture is on the phone
    rest(inlineSlot); // one on its way out comes back
    $('inlineAdd').hidden = false;
    inlineOn = true;
    if (shut) play(inlineSlot, M.reduced ? [{ opacity: 0 }, { opacity: 1 }] : [{ gridTemplateRows: '0fr' }, { gridTemplateRows: '1fr' }]);
    inlineInput.focus({ preventScroll: true }); // no scroll, or the closed slot would scroll its field into view
  }
  // now: gone at once, as on a section switch.
  function hideInline(now) {
    if (document.activeElement === inlineInput) inlineInput.blur();
    inlineInput.value = '';
    if (!inlineOn) return;
    inlineOn = false;
    if (now) { rest(inlineSlot); $('inlineAdd').hidden = true; return; }
    leave(inlineSlot, M.reduced ? [{ opacity: 1 }, { opacity: 0 }] : [{ gridTemplateRows: '1fr' }, { gridTemplateRows: '0fr' }]).then((ok) => {
      if (!ok) return;
      $('inlineAdd').hidden = true;
      rest(inlineSlot);
    });
  }
  inlineInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      if (cleanText(inlineInput.value)) say('Added to ' + LABEL[addTo()] + '.');
      addTask(inlineInput.value);
      inlineInput.value = '';
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      hideInline();
    }
  });
  inlineInput.addEventListener('blur', () => { if (!inlineInput.value.trim()) setTimeout(() => { if (document.activeElement !== inlineInput) hideInline(); }, 150); });

  /* ---------- Edit ---------- */
  const editText = $('editText');
  let editId = null;
  let editFrom = null; // { id, section, pos } when the sheet opened
  let editTimer = 0;
  function openEdit(id) {
    const it = items[id];
    const row = list.querySelector('.row[data-id="' + id + '"]');
    if (!it || leaving.has(id) || (row && gone(row))) return; // a task about to leave does not open
    editId = id;
    editFrom = { id, section: it.section, pos: it.pos, text: it.text, week: it.week === true };
    editText.value = it.text.replace(INTAKE_MARK, ''); // the mark stays on the task, not in the box
    showFrom(it);
    $('editApply').hidden = !isApply(it);
    chipOpen = null;
    for (const o of $('editChips').querySelectorAll('.chip-opts')) o.hidden = true;
    $('chipRow').hidden = false;
    paintEditEnergy(it);
    $('editWait').hidden = !!it.waiting; // a chase task is already part of one
    paintEditStart(it);
    const seg = $('editSeg');
    seg.classList.add('instant');
    paintEditSeg(it.section);
    repStarted = false;
    $('editRepeat').classList.add('instant');
    paintRepeat(it);
    $('editWeek').checked = it.week === true;
    paintSkill(it, false);
    requestAnimationFrame(() => $('editRepeat').classList.remove('instant'));
    const a = document.activeElement;
    openSheet($('edit'), undefined, list.contains(a) ? a : desk.matches ? row : null);
    fitEdit();
    // The thumb takes its place in this frame; it glides again from the next one.
    void seg.offsetWidth;
    requestAnimationFrame(() => seg.classList.remove('instant'));
    if (desk.matches) { editText.focus(); editText.setSelectionRange(editText.value.length, editText.value.length); }
    else $('editClose').focus({ preventScroll: true }); // on the phone the keyboard waits for a tap in the text
  }
  /* The skill a task trains (2026-11-04). The icon next to "Task" shows it; a tap unfolds a grid of
   * skill icons, Woodcutting first (an ordinary task), and a pick folds it away. A pick that differs
   * from Tidy's goes to the lessons, so the next task like it gets the right one. */
  const skillGrid = $('skillGrid');
  for (const s of ['woodcutting'].concat(TASK_SKILLS)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.dataset.skill = s;
    b.setAttribute('aria-label', SKILL[s]);
    b.title = SKILL[s];
    b.innerHTML = skillImg(s);
    skillGrid.append(b);
  }
  function paintSkill(it, keepOpen) {
    const s = TASK_SKILLS.includes(it.skill) ? it.skill : 'woodcutting';
    const img = $('editSkill').querySelector('img');
    img.src = 'icons/skills/' + s + '.png';
    $('editSkill').setAttribute('aria-label', 'Trains ' + SKILL[s] + '. Change');
    for (const b of skillGrid.children) b.setAttribute('aria-checked', String(b.dataset.skill === s));
    if (!keepOpen) { skillGrid.hidden = true; $('editSkill').setAttribute('aria-expanded', 'false'); }
  }
  $('editSkill').addEventListener('click', () => {
    const open = skillGrid.hidden;
    skillGrid.hidden = !open;
    $('editSkill').setAttribute('aria-expanded', String(open));
    if (!open) return;
    const kids = Array.from(skillGrid.children);
    kids.forEach((b, i) => play(b, [{ opacity: 0, transform: 'translateY(' + 4 * M.dist + 'px)' }, { opacity: 1, transform: 'none' }], { duration: M.move, delay: Math.min(i, 10) * 12, fill: 'backwards' }));
    (skillGrid.querySelector('[aria-checked="true"]') || kids[0]).focus({ preventScroll: true });
  });
  skillGrid.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-skill]');
    const it = items[editId];
    if (!b || !it) return;
    const skill = b.dataset.skill === 'woodcutting' ? null : b.dataset.skill;
    const had = TASK_SKILLS.includes(it.skill) ? it.skill : null;
    if (skill !== had) {
      upsert(Object.assign({}, it, { skill }));
      // A pick against Tidy's (or the one-off pass over old tasks) is a lesson.
      if (memo[it.id]) teachMove(it.id);
      else if (had) report('tidy', 'moved', placed(it.text, it.section, false, had), placed(it.text, it.section, false, skill), it.text);
      say(SKILL[skill || 'woodcutting'] + '.');
    }
    paintSkill(items[editId] || it, false);
    $('editSkill').focus({ preventScroll: true });
  });

  function paintEditSeg(section) {
    for (const seg of [$('editSeg'), $('editLane')]) {
      const bs = Array.from(seg.querySelectorAll('button'));
      for (const b of bs) {
        const on = b.dataset.section === section;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1; // one tab stop; the arrows move inside
      }
      if (!bs.some((b) => b.dataset.section === section)) bs[0].tabIndex = 0; // the other group still takes a tab
    }
    paintChips();
  }
  $('editSeg').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const bs = Array.from($('editSeg').querySelectorAll('button'));
    const i = Math.max(0, bs.indexOf(document.activeElement));
    const b = bs[(i + step + bs.length) % bs.length];
    b.focus();
    b.click(); // a radio group: the arrow picks as it moves
  });
  /* Repeat in the edit sheet (2026-10-21). The date lives in the text, as Tidy writes it: the date
   * field rewrites that ending, and a repeat on a task with no date starts today (the field shows
   * it, to change). Bins come from the bin calendar, so their sheet only says so. */
  const repDate = $('repDate');
  const repUntil = $('repUntil');
  let repStarted = false; // this sheet gave the task its first date
  function withDate(text, date) {
    const mark = text.match(INTAKE_MARK);
    const body = mark ? text.slice(0, mark.index) : text;
    const m = body.match(DUE);
    const head = m ? body.slice(0, m.index) : body;
    return cleanText(head + ' · ' + date + (m && m[2] ? ' ' + m[2] + ':' + m[3] : '') + (mark ? mark[0] : ''));
  }
  function paintRepeat(it) {
    const r = it.repeat || null;
    const bins = !!r && r.every === 'bins';
    $('editRepeat').hidden = bins;
    paintChips();
    for (const b of document.querySelectorAll('#editRepeat button')) {
      const on = (r && !bins ? r.every : '') === b.dataset.every;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    const more = !!r && !bins;
    $('editRepeatMore').hidden = !more;
    const note = $('repNote');
    note.hidden = !bins && !more;
    if (bins) { note.textContent = 'From the bin calendar. Tick it off and the next collection’s comes in.'; return; }
    if (!more) return;
    const due = nameParts(it).due;
    $('repDateLabel').textContent = repStarted ? 'First date' : 'Next';
    repDate.value = due || '';
    repUntil.value = r.until || '';
    repUntil.closest('.rep-end').classList.toggle('set', !!r.until);
    $('repUntilClear').textContent = r.until ? 'Clear' : 'Never';
    // The dates that follow, so the schedule can be checked at a glance.
    const after = [];
    for (let d = due, i = 0; d && i < 3; i++) { d = nextDate(d, r.every, d, r.until); if (d) after.push(shortDay(d)); }
    note.textContent = !due ? '' : !after.length ? 'This is the last one.'
      : 'Then ' + after.join(', ') + (r.until && after.length < 3 ? ', and it stops.' : ' and so on.');
  }
  // Writes a change made in the sheet; text the sheet wrote itself is not "edited" (no Tidy).
  function repWrite(next) {
    if (editFrom && items[editId] && editFrom.text === items[editId].text) editFrom.text = next.text;
    upsert(next);
    editText.value = next.text.replace(INTAKE_MARK, '');
    fitEdit();
    paintRepeat(items[editId]);
  }
  function setRepeat(every) {
    saveEditText();
    const it = items[editId];
    if (!it || ((it.repeat && it.repeat.every) || '') === every) return;
    const next = Object.assign({}, it, { repeat: every ? { every, until: (it.repeat && it.repeat.until) || null } : null });
    if (every && !nameParts(it).due) { next.text = withDate(it.text, ymd(new Date())); repStarted = true; }
    repWrite(next);
  }
  for (const b of document.querySelectorAll('#editRepeat button')) b.addEventListener('click', () => setRepeat(b.dataset.every));
  $('editWeek').addEventListener('change', () => { saveEditText(); if (editId) setWeek(editId, $('editWeek').checked, false); paintChips(); });

  /* ---------- Edit chips ----------
   * Edit in one line (Paul, 2026-11-04: "3 bars of stuff ... would still drown the screen"). The
   * settings show as one line of chips: where it is, its energy, its repeat, This week. A tap opens
   * only that chip's choices in the same line (the bars above, restyled, so every handler stays);
   * a pick folds it back and the chip flashes once. A sideways swipe on a chip steps it to the next
   * or previous choice without opening it. Off settings (no energy, Once, not this week) are faint. */
  const PLACE_ORDER = PLACES;
  const REP_ORDER = ['', 'week', '2weeks', 'month'];
  const REP_NAME = { '': 'Once', week: 'Weekly', '2weeks': '2 weeks', month: 'Monthly', bins: 'Bins' };
  let chipOpen = null;
  let chipSwiped = false;
  function chipVal(k, it) {
    if (k === 'place') return { html: esc(LABEL[it.section] || 'Today'), off: false };
    if (k === 'energy') {
      const lvl = LEVELS.includes(it.energy) ? it.energy : null;
      const g = !lvl && LEVELS.includes(it.energyGuess) ? it.energyGuess : null;
      if (lvl) return { html: battSvg(lvl) + LNAME[lvl], off: false, say: LNAME[lvl] };
      if (g) return { html: battSvg(g) + LNAME[g] + '?', off: false, guess: true, say: 'a guess, ' + LNAME[g] };
      return { html: 'Energy', off: true, say: 'not set' };
    }
    const every = it.repeat ? it.repeat.every : '';
    return { html: REP_NAME[every] || 'Once', off: !every, fixed: every === 'bins' };
  }
  function paintChips(pulse) {
    const it = editId && items[editId];
    if (!it) return;
    const head = { place: 'Place', energy: 'Energy', repeat: 'Repeat' };
    const eve = (it.section === 'today' && !it.done ? '<button type="button" class="chip' + (isEve(it) ? ' week-on' : ' off') + '" data-k="eve" aria-pressed="' + isEve(it) + '">This evening</button>' : '');
    $('chipRow').innerHTML = ['place', 'energy', 'repeat'].filter((k) => !OFF.has(k)).map((k, n) => {
      const v = chipVal(k, it);
      return '<button type="button" class="chip' + (v.off ? ' off' : '') + (v.guess ? ' guess' : '') + (v.fixed ? ' fixed' : '') + '" data-k="' + k + '"' +
        ' aria-label="' + head[k] + ': ' + (v.say || v.html.replace(/<[^>]+>/g, '')) + (v.fixed ? '' : '. Tap to change, or swipe sideways') + '"' + (v.fixed ? ' aria-disabled="true"' : '') + '>' +
        '<span class="val"><span>' + v.html + '</span></span></button>' + (n ? '' : eve); // This evening stands next to the place
    }).join('') +
      // OFF weekFlag: the chip shows only for a task that came in flagged, so the flag can still come off.
      (!OFF.has('weekFlag') || it.week === true || (editFrom && editFrom.week)
        ? '<button type="button" class="chip' + (it.week === true ? ' week-on' : ' off') + '" data-k="week" aria-pressed="' + (it.week === true) + '">This week</button>' : '');
  }
  function chipBox(k) { return $('editChips').querySelector('.chip-opts[data-k="' + k + '"]'); }
  function openChip(k) {
    const it = items[editId];
    if (!it || (k === 'repeat' && it.repeat && it.repeat.every === 'bins')) return;
    chipOpen = k;
    $('chipRow').hidden = true;
    for (const o of $('editChips').querySelectorAll('.chip-opts')) o.hidden = o.dataset.k !== k;
    const box = chipBox(k);
    const btns = Array.from(box.querySelectorAll('button'));
    if (!M.reduced) btns.forEach((b, i) => play(b, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { delay: i * 22, fill: 'backwards' }));
    const on = box.querySelector('.seg [aria-checked="true"]');
    if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    (on || box.querySelector('.seg button')).focus({ preventScroll: true });
  }
  function closeChip(pulse) {
    const k = chipOpen;
    chipOpen = null;
    for (const o of $('editChips').querySelectorAll('.chip-opts')) o.hidden = true;
    $('chipRow').hidden = false;
    paintChips(pulse);
    if (!M.reduced) Array.from($('chipRow').children).forEach((c, i) => play(c, [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { delay: i * 22, fill: 'backwards' }));
    const c = $('chipRow').querySelector('[data-k="' + (pulse || k || 'place') + '"]');
    if (c) c.focus({ preventScroll: true });
  }
  // A pick inside an open chip: the bar's own handler has run (it is on the button); then fold back.
  $('editChips').addEventListener('click', (e) => {
    if (e.target.closest('.opt-back')) { closeChip(); return; }
    const b = e.target.closest('.chip-opts .seg button');
    if (b && chipOpen) { const k = chipOpen; tap(); setTimeout(() => { if (chipOpen === k) closeChip(k); }, M.reduced ? 0 : 140); }
  });
  $('editChips').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && chipOpen) { e.preventDefault(); e.stopPropagation(); closeChip(); }
  });
  // Steps a chip without opening it: the next button of its bar is clicked, so the same code runs.
  function stepChip(k, d) {
    const it = items[editId];
    if (!it) return;
    const before = chipVal(k, it).html;
    let target = null;
    if (k === 'place') {
      const order = PLACE_ORDER.filter(placeShown);
      const i = Math.max(0, order.indexOf(it.section));
      const next = order[(i + d + order.length) % order.length];
      target = $('editChips').querySelector('[data-k="place"] .seg button[data-section="' + next + '"]');
    } else if (k === 'energy') {
      const i = LEVELS.indexOf(it.energy);
      const next = i < 0 ? (d > 0 ? LEVELS[0] : LEVELS[LEVELS.length - 1]) : LEVELS[(i + d + LEVELS.length) % LEVELS.length];
      target = $('editEnergy').querySelector('button[data-level="' + next + '"]');
    } else if (k === 'repeat') {
      const every = it.repeat ? it.repeat.every : '';
      if (every === 'bins') return;
      const i = Math.max(0, REP_ORDER.indexOf(every));
      target = $('editRepeat').querySelector('button[data-every="' + REP_ORDER[(i + d + REP_ORDER.length) % REP_ORDER.length] + '"]');
    }
    if (!target) return;
    target.click();
    tap();
    paintChips();
    const c = $('chipRow').querySelector('[data-k="' + k + '"]');
    const val = c && c.querySelector('.val');
    if (val && !M.reduced) {
      const old = document.createElement('span');
      old.innerHTML = before;
      old.setAttribute('aria-hidden', 'true');
      val.prepend(old);
      play(old, [{ transform: 'none', opacity: 1 }, { transform: 'translateX(' + -d * 100 + '%)', opacity: 0 }], { fill: 'forwards' }).then(() => old.remove());
      play(val.lastElementChild, [{ transform: 'translateX(' + d * 100 + '%)', opacity: 0 }, { transform: 'none', opacity: 1 }]);
    }
    if (c) c.focus({ preventScroll: true });
  }
  let chipDrag = null;
  $('chipRow').addEventListener('pointerdown', (e) => {
    const c = e.target.closest('.chip');
    chipSwiped = false;
    if (c && c.dataset.k !== 'week' && c.dataset.k !== 'eve' && !c.classList.contains('fixed')) chipDrag = { c, k: c.dataset.k, x0: e.clientX, y0: e.clientY, moved: false };
  });
  $('chipRow').addEventListener('pointermove', (e) => {
    if (!chipDrag) return;
    const dx = e.clientX - chipDrag.x0;
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - chipDrag.y0)) {
      chipDrag.moved = true;
      chipDrag.c.style.transform = 'translateX(' + Math.max(-14, Math.min(14, dx / 3)) + 'px)';
    }
  });
  const chipUp = (e) => {
    if (!chipDrag) return;
    const g = chipDrag;
    chipDrag = null;
    g.c.style.transform = '';
    const dx = e.clientX - g.x0;
    if (g.moved) { chipSwiped = true; if (Math.abs(dx) > 30) stepChip(g.k, dx < 0 ? 1 : -1); }
  };
  $('chipRow').addEventListener('pointerup', chipUp);
  $('chipRow').addEventListener('pointercancel', () => { if (chipDrag) chipDrag.c.style.transform = ''; chipDrag = null; });
  $('chipRow').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (!c || chipSwiped) { chipSwiped = false; return; }
    if (c.dataset.k === 'eve') { setEve(editId, !isEve(items[editId]), false); tap(); paintChips(); $('chipRow').querySelector('[data-k="eve"]').focus({ preventScroll: true }); return; }
    if (c.dataset.k === 'week') { $('editWeek').click(); tap(); paintChips('week'); $('chipRow').querySelector('[data-k="week"]').focus({ preventScroll: true }); return; }
    openChip(c.dataset.k);
  });
  $('chipRow').addEventListener('keydown', (e) => {
    const c = e.target.closest('.chip');
    if (!c || c.dataset.k === 'week' || c.dataset.k === 'eve' || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return;
    e.preventDefault();
    stepChip(c.dataset.k, e.key === 'ArrowRight' ? 1 : -1);
  });
  repDate.addEventListener('change', () => {
    const it = items[editId];
    if (!it) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(repDate.value)) { paintRepeat(it); return; } // cleared: the date stays
    saveEditText();
    repWrite(Object.assign({}, items[editId], { text: withDate(items[editId].text, repDate.value) }));
  });
  repUntil.addEventListener('change', () => {
    const it = items[editId];
    if (!it || !it.repeat) return;
    const until = /^\d{4}-\d{2}-\d{2}$/.test(repUntil.value) ? repUntil.value : null;
    repWrite(Object.assign({}, it, { repeat: { every: it.repeat.every, until } }));
  });
  $('repUntilClear').addEventListener('click', () => {
    const it = items[editId];
    if (!it || !it.repeat) return;
    if (it.repeat.until) { repWrite(Object.assign({}, it, { repeat: { every: it.repeat.every, until: null } })); return; }
    try { repUntil.showPicker(); } catch (e) { repUntil.focus(); }
  });
  $('editRepeat').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const bs = Array.from($('editRepeat').querySelectorAll('button'));
    const i = Math.max(0, bs.indexOf(document.activeElement));
    const b = bs[(i + step + bs.length) % bs.length];
    b.focus();
    b.click();
  });
  function saveEditText() {
    clearTimeout(editTimer);
    const it = items[editId];
    let t = cleanText(editText.value);
    if (it && t && isIntake(it) && !INTAKE_MARK.test(t)) t = cleanText(t + ' [intake]') || t;
    if (it && t && t !== it.text) upsert(Object.assign({}, it, { text: t }));
  }
  function closeEdit(after) {
    if (editId === null) return; // already closing
    saveEditText();
    editText.blur();
    editId = null;
    const from = editFrom;
    editFrom = null;
    // A changed text is tidied like a new task (Paul, 2026-10-17), once the sheet is closed.
    const edited = from && items[from.id];
    if (edited && !edited.done && edited.text !== from.text) {
      if (memo[edited.id] && memo[edited.id].text === from.text) teach('edited', from.text, edited.text, memo[edited.id].typed);
      if (INTAKE_MARK.test(from.text)) report('intake', 'edited', from.text, edited.text);
      tidyLater(edited.id, edited.text, true);
    }
    if (edited && edited.section !== from.section) teachMove(edited.id);
    // Focus goes back to the row it opened from. A task that ended up in another section says
    // where it went, once, however many times the section was changed.
    closeSheet($('edit'), () => {
      setTimeout(askReturn, 0); // put in Soon without a date: asked now
      if (typeof after === 'function') { after(); return; }
      const it = from && items[from.id];
      if (!it || it.done || it.section === from.section) return;
      if (from.section === 'today') tellMoved(it.id);
      toast('Moved to ' + LABEL[it.section] + '.', () => {
        const cur = items[from.id];
        if (cur) upsert(Object.assign({}, cur, { section: from.section, pos: from.pos }));
      }, from.id);
    });
  }
  // The box is as tall as its text (two lines at least, CSS caps it), so a short task leaves no gap.
  function fitEdit() {
    editText.style.height = 'auto';
    editText.style.height = editText.scrollHeight + 'px';
  }
  editText.addEventListener('input', () => {
    fitEdit();
    clearTimeout(editTimer);
    editTimer = setTimeout(saveEditText, 400);
  });
  editText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); closeEdit(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEdit(); }
  });
  $('editClose').addEventListener('click', closeEdit);
  $('editSave').addEventListener('click', () => closeEdit()); // the text saves as it is typed; Save closes
  for (const b of document.querySelectorAll('#editSeg button, #editLane button')) {
    b.addEventListener('click', () => {
      const it = items[editId];
      if (!it || it.section === b.dataset.section) return;
      saveEditText();
      // Where focus goes on close if the row has left by then (only when it came from the row).
      const back = modals.get($('edit'));
      const row = byId(editId);
      if (back && back.id === editId && row) back.next = neighbour(row);
      moveTo(editId, b.dataset.section, false);
      paintEditSeg(b.dataset.section);
    });
  }
  // The confirm fades in (app.css) and out.
  const confirmWrap = $('confirm');
  let confirmClosing = false;
  function openConfirm() {
    if (editId === null) return; // the edit sheet is already leaving
    rest(confirmWrap.querySelector('.dialog'));
    rest(confirmWrap.querySelector('.scrim'));
    confirmClosing = false;
    confirmWrap.hidden = false;
    modal(true, confirmWrap, $('editDelete'));
    $('confirmCancel').focus();
  }
  function closeConfirm(refocus = true) {
    if (confirmWrap.hidden || confirmClosing) return;
    confirmClosing = true;
    modal(false, confirmWrap, refocus);
    const dialog = confirmWrap.querySelector('.dialog');
    const scrim = confirmWrap.querySelector('.scrim');
    const fade = [{ opacity: 1 }, { opacity: 0 }];
    leave(scrim, fade);
    leave(dialog, fade).then((ok) => {
      if (!ok) return;
      confirmWrap.hidden = true;
      confirmClosing = false;
      rest(dialog);
      rest(scrim);
    });
  }
  $('editDelete').addEventListener('click', openConfirm);
  $('confirmCancel').addEventListener('click', () => closeConfirm());
  $('confirmDelete').addEventListener('click', () => {
    if (confirmClosing || editId === null) return;
    closeConfirm(false); // focus goes with the edit sheet to the row, then next to it once the row leaves
    const id = editId;
    clearTimeout(editTimer);
    editId = null;
    editFrom = null;
    const gone = items[id];
    if (gone && !gone.done && isIntake(gone)) report('intake', 'skipped', gone.text); // Claude made a task he didn't want
    remove(id); // written at the tap; the row collapses behind the leaving sheet
    closeSheet($('edit'));
  });

  /* ---------- Letter cards ----------
   * A task Intake made from an official letter opens as a card instead of the edit sheet
   * (worker/src/letters.js): what they want, the deadline and days left, copy buttons for the
   * amount, IBAN, reference and case number ("not on file" when the letter has none), the
   * letter's own choices, a link to the sender's portal, and Done. The card is fetched each time
   * it opens and never kept on the device, since it holds the IBAN and references in full; only
   * which tasks have a card is kept. It prepares and nothing more: nothing here pays, submits or
   * sends. Done asks the date and how, and the Worker ticks the task. */
  const CARDS_KEY = 'todo.cards.' + code;
  let cardIds = new Set(store.get(CARDS_KEY) || []);
  let cardId = null;
  let card = null; // the open card, or { error } / null while it loads
  let cardDone = null; // { date, how } while Done is asking
  let cardChanging = false; // the next step's card shows the options again (Change)
  const HOWS = [['paid', 'Paid'], ['form sent', 'Form sent'], ['called', 'Called']];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const localDay = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD on this device
  const dayText = (d) => { const t = new Date(d + 'T12:00:00Z'); return WD[t.getUTCDay()] + ' ' + t.getUTCDate() + ' ' + MON[t.getUTCMonth()]; };
  const shortDay = (d) => +d.slice(8, 10) + ' ' + MON[+d.slice(5, 7) - 1];

  async function loadCards() {
    try {
      const r = await hub(API + '/api/intake/' + code + '/cards', { cache: 'no-store' });
      const d = r.ok ? await r.json() : null;
      if (!d || !Array.isArray(d.tasks)) return;
      cardIds = new Set(d.tasks);
      store.set(CARDS_KEY, d.tasks);
    } catch (e) { /* a letter opens in the edit sheet until the list arrives */ }
  }
  function openTask(id) {
    if (cardIds.has(id) && !OFF.has('letters')) openCard(id); // OFF: a letter's task opens in the edit sheet
    else openEdit(id);
  }
  async function openCard(id) {
    const it = items[id];
    const row = list.querySelector('.row[data-id="' + id + '"]');
    if (!it || leaving.has(id) || (row && gone(row))) return;
    cardId = id;
    card = null;
    cardDone = null;
    cardChanging = false;
    renderCard();
    const a = document.activeElement;
    openSheet($('card'), 0, list.contains(a) ? a : desk.matches ? row : null);
    $('cardClose').focus({ preventScroll: true });
    try {
      const r = await hub(API + '/api/intake/' + code + '/card/' + id, { cache: 'no-store' });
      const d = await r.json().catch(() => null);
      if (cardId !== id) return;
      if (r.status === 404) { closeCard(() => openEdit(id)); return; } // no card after all
      card = r.ok && d && d.card ? d.card : { error: true };
    } catch (e) {
      if (cardId !== id) return;
      card = { error: true };
    }
    renderCard();
  }
  function closeCard(after) {
    if (cardId === null) return;
    cardId = null;
    closeSheet($('card'), typeof after === 'function' ? after : undefined);
  }

  function money(a) {
    try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: a.currency || 'EUR' }).format(a.value); } catch (e) { return a.value.toFixed(2) + ' ' + a.currency; }
  }
  // What goes on the clipboard: the way Dutch bank apps take it.
  function copyValue(k) {
    if (k === 'amount') return card.amount.value.toFixed(2).replace('.', ',');
    if (k === 'iban') return card.iban.replace(/\s+/g, '');
    if (k === 'reference') return card.reference.replace(/\s+/g, '');
    return card.caseNumber;
  }

  function renderCard() {
    const body = $('cardBody');
    if (!card || card.error) {
      $('cardFrom').textContent = 'Letter';
      body.innerHTML = card && card.error
        ? '<p class="card-note">Can’t load the card right now.</p><button class="card-edit" data-act="edit">Edit task</button>'
        : '<p class="card-note">Loading…</p>';
      return;
    }
    $('cardFrom').textContent = (card.sender || 'Letter') + (card.letterDate ? ' · letter of ' + shortDay(card.letterDate) : '');
    let due = '';
    if (card.due) {
      const n = Math.round((Date.parse(card.due) - Date.parse(localDay())) / 864e5);
      const left = n < 0 ? (n === -1 ? '1 day late' : -n + ' days late') : n === 0 ? 'Due today' : n === 1 ? '1 day left' : n + ' days left';
      due = '<div class="card-due"><span>Due <b>' + esc(dayText(card.due)) + '</b></span><span class="card-left' + (n < 0 ? ' late' : '') + '">' + esc(left) + '</span></div>';
    }
    const facts = [
      ['amount', 'Amount', '', card.amount ? money(card.amount) : null],
      ['iban', 'IBAN', '', card.iban],
      ['reference', 'Reference', card.referenceLabel, card.reference],
      ['case', 'Case number', card.caseLabel, card.caseNumber],
    ].map(([k, label, sub, v]) => '<div class="card-fact"><span class="card-k">' + esc(label) + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span>' +
      (v ? '<span class="card-v">' + esc(v) + '</span><button class="card-copy" data-copy="' + k + '" aria-label="Copy ' + esc(label.toLowerCase()) + '">Copy</button>'
         : '<span class="card-v none">not on file</span><span></span>') + '</div>').join('');
    // A choice closes the letter (2026-10-21): the options are Choose buttons; the pick ticks this
    // task and brings in the next step on the deadline, which opens this card with the choice
    // stamped and a Change. A done letter keeps the old read-only list.
    const ch = card.chosen;
    const onNext = !!(ch && ch.isNext);
    let opts = '';
    if (card.options.length && card.done) {
      opts = '<div class="meta">The letter offers</div><div class="card-opts" role="radiogroup" aria-label="Options">' +
        card.options.map((o, i) => '<button class="card-opt" role="radio" aria-checked="' + (card.pick === i) + '" disabled>' +
          '<span class="card-dot" aria-hidden="true"></span><span><b>' + esc(o.title) + '</b>' + (o.detail ? '<span>' + esc(o.detail) + '</span>' : '') + '</span></button>').join('') + '</div>';
    } else if (card.options.length && onNext && !cardChanging) {
      opts = '<div class="card-chosen"><span>You chose <b>' + esc(ch.title) + '</b>' + (ch.on ? ' on ' + esc(shortDay(ch.on)) : '') + '</span>' +
        '<button class="card-change" data-act="change">Change</button></div>';
    } else if (card.options.length) {
      opts = '<div class="meta">' + (onNext ? 'Choose again. The next step changes with it.' : 'Choose one. It closes this letter and adds the next step on the deadline.') + '</div>' +
        '<div class="card-opts" role="group" aria-label="The letter offers">' +
        card.options.map((o, i) => '<button class="card-opt card-choose" data-choose="' + i + '" aria-pressed="' + (card.pick === i) + '">' +
          '<span><b>' + esc(o.title) + '</b>' + (o.detail ? '<span>' + esc(o.detail) + '</span>' : '') + '</span><span class="card-choose-go">' + (onNext && card.pick === i ? 'Chosen' : 'Choose') + '</span></button>').join('') + '</div>' +
        (cardChanging ? '<button class="card-edit" data-act="keep">Keep ' + esc(ch.title.toLowerCase()) + '</button>' : '');
    }
    const portal = card.portal ? '<a class="card-portal" href="' + esc(card.portal.url) + '" target="_blank" rel="noopener noreferrer"><span>' + esc(card.portal.name) +
      '<small>' + esc(card.portal.host) + '</small></span><span class="card-open">Open<svg class="ic" width="16" height="16" aria-hidden="true"><use href="#i-chev-right"/></svg></span></a>' : '';
    let foot;
    if (card.done) {
      const pick = card.pick !== null && card.options[card.pick] ? ' · ' + card.options[card.pick].title.toLowerCase() : '';
      foot = '<div class="card-stamp">✓ Done ' + esc(shortDay(card.done.date)) + ' · ' + esc(card.done.how) + esc(pick) + '</div>';
    } else if (cardDone) {
      foot = '<div class="card-ask"><label class="meta" for="cardDate">When</label><input id="cardDate" type="date" max="' + localDay() + '" value="' + esc(cardDone.date) + '">' +
        '<div class="meta">How</div><div class="card-hows" role="group" aria-label="How">' +
        HOWS.map(([v, l]) => '<button data-how="' + v + '" aria-pressed="' + (cardDone.how === v) + '">' + l + '</button>').join('') + '</div>' +
        '<div class="card-ask-row"><button class="card-cancel" data-act="cancel">Cancel</button><button class="card-save" data-act="save"' + (cardDone.how ? '' : ' disabled') + '>Save</button></div></div>';
    } else if (card.options.length && !onNext) {
      foot = '<p class="card-note">This card only prepares. Paying or sending happens elsewhere.</p>'; // choosing closes it
    } else {
      foot = '<button class="card-done" data-act="done">Done</button><p class="card-note">This card only prepares. Paying or sending happens elsewhere.</p>';
    }
    // The next step's card leads with the step itself; the letter's own card with what it wants.
    const want = onNext && items[cardId] ? nameParts(items[cardId]).name : card.want;
    body.innerHTML = '<p class="card-want">' + esc(want) + '</p>' + due + '<div class="card-facts">' + facts + '</div>' + opts + portal + foot +
      '<button class="card-edit" data-act="edit">Edit task</button>';
  }

  async function cardPost(payload) {
    const id = cardId;
    // A choice has Claude word the next step; the rest only writes.
    const r = await hub(API + '/api/intake/' + code + '/card/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, 'choose' in payload ? CLAUDE_WAIT : HUB_WAIT);
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || !d.card) throw new Error((d && d.error) || 'status ' + r.status);
    if (cardId === id) { card = d.card; renderCard(); }
    return d;
  }
  // Undo of a choice: the letter's task opens again and the next step goes (any of the two ids works).
  async function unchoose(id) {
    try {
      const r = await hub(API + '/api/intake/' + code + '/card/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ unchoose: true }) });
      if (!r.ok) throw new Error('status ' + r.status);
      poll();
      say('Undone.');
    } catch (e) { toast(navigator.onLine ? 'Couldn’t undo that. Try again.' : 'Needs a connection.'); }
  }
  async function chooseOption(i, b) {
    const onNext = !!(card.chosen && card.chosen.isNext);
    if (onNext && card.pick === i) { cardChanging = false; renderCard(); return; }
    const title = card.options[i].title;
    const due = card.due;
    for (const x of $('cardBody').querySelectorAll('[data-choose]')) x.disabled = true;
    b.querySelector('.card-choose-go').textContent = 'Choosing…';
    try {
      const d = await cardPost({ choose: i });
      cardChanging = false;
      poll(); // the Worker ticked the letter and added the next step; draw them
      loadCards(); // the next step opens as this card too
      if (onNext) { renderCard(); say('Changed to ' + title + '.'); return; }
      const next = d.next && d.next.id;
      closeCard(() => toast('Chose ' + title.toLowerCase() + '. Next step added' + (due ? ' for ' + shortDay(due) : '') + '.', next ? () => unchoose(next) : null, next));
    } catch (err) {
      renderCard();
      toast(navigator.onLine ? 'Couldn’t save that. Try again.' : 'Needs a connection.');
    }
  }

  $('cardBody').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !card) return;
    if (card.error && b.dataset.act !== 'edit') return;
    if (b.dataset.copy) {
      const v = copyValue(b.dataset.copy);
      const done = (ok) => {
        b.textContent = ok ? 'Copied' : 'Select';
        b.classList.toggle('ok', ok);
        say(ok ? 'Copied' : 'Could not copy');
        setTimeout(() => { b.textContent = 'Copy'; b.classList.remove('ok'); }, 1400);
        if (!ok) { const s = getSelection(); const r = document.createRange(); r.selectNodeContents(b.previousElementSibling); s.removeAllRanges(); s.addRange(r); }
      };
      (navigator.clipboard ? navigator.clipboard.writeText(v) : Promise.reject()).then(() => done(true), () => done(false));
      return;
    }
    if (b.dataset.pick !== undefined) {
      const i = +b.dataset.pick;
      if (card.pick === i) return;
      const was = card.pick;
      card.pick = i;
      renderCard();
      try { await cardPost({ pick: i }); say('Saved'); } catch (err) { card.pick = was; renderCard(); toast('Couldn’t save that. Try again.'); }
      return;
    }
    if (b.dataset.choose !== undefined) { chooseOption(+b.dataset.choose, b); return; }
    if (b.dataset.how) { cardDone.how = b.dataset.how; cardDone.date = $('cardDate').value || cardDone.date; renderCard(); return; }
    const act = b.dataset.act;
    if (act === 'change') { cardChanging = true; renderCard(); return; }
    if (act === 'keep') { cardChanging = false; renderCard(); return; }
    if (act === 'edit') { const id = cardId; closeCard(() => openEdit(id)); return; }
    if (act === 'done') { cardDone = { date: localDay(), how: null }; renderCard(); $('cardDate').focus({ preventScroll: true }); return; }
    if (act === 'cancel') { cardDone = null; renderCard(); return; }
    if (act === 'save') {
      const date = $('cardDate').value;
      if (!date || date > localDay() || !cardDone.how) return;
      b.disabled = true;
      try {
        await cardPost({ done: { date, how: cardDone.how } });
        cardDone = null;
        renderCard();
        poll(); // the Worker ticked the task; draw it
        say('Done. Ticked off.');
      } catch (err) {
        b.disabled = false;
        toast(navigator.onLine ? 'Couldn’t save that. Try again.' : 'Needs a connection.');
      }
    }
  });
  $('cardClose').addEventListener('click', () => closeCard());
  $('card').querySelector('.scrim').addEventListener('click', () => closeCard());

  /* ---------- Applications: an "Apply: ..." task, prepared on Paul's PC ----------
   * The edit sheet of an Apply task (from the defence digest, with its vacancy link) offers
   * Prepare on the PC. That queues it (POST /api/apply/:code/:taskId); the PC builds a folder with
   * the right CV, the letter in Word, the vacancy text and a checklist (PAUL AGENTS/applications,
   * every morning at 07:30 or from the Desktop), then reports it. The sheet shows where it stands,
   * and once ready the fit, the gaps and the letter. Nothing is sent to an employer. */
  let apId = null;
  let ap = null; // { loading } | { state: 'none' | 'queued' | 'ready', ... } | { error }
  const isApply = (it) => !!it && !it.done && /^Apply:/i.test(it.text);
  const FIT = (n) => (n >= 7 ? 'good' : n >= 5 ? 'fair' : 'weak');
  const WHEN = 'every morning at 07:30, or now with Prepare applications on the PC’s Desktop';

  function openApply(id) {
    const it = items[id];
    if (!isApply(it)) return;
    apId = id;
    ap = { loading: true };
    sk = { loading: true };
    renderApply();
    openSheet($('apply'), 0, null);
    $('apClose').focus({ preventScroll: true });
    loadApply(id);
    if (!OFF.has('slayer')) loadSkills(id);
  }

  /* Skills gap (paul-hub src/skills.js): "Track this role" has Claude read the vacancy and check it
   * against Paul's own side; the Skills page in Morning shows the rest. */
  let sk = null; // { loading } | { role } | { error }
  let skTimer = 0;
  const SKILLS = 'https://mellowt1.github.io/morning/skills/?r=';
  async function skFetch(id, post) {
    const r = await hub(API + '/api/skills/' + code + '/track' + (post ? '' : '/' + id), post ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskId: id }) } : { cache: 'no-store' });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || !('role' in d)) throw new Error((d && d.error) || 'status ' + r.status);
    return d;
  }
  async function loadSkills(id, post, polls = 0) {
    clearTimeout(skTimer);
    try {
      const d = await skFetch(id, post);
      if (apId !== id) return;
      sk = d;
      if (post) say('Claude is reading the vacancy');
      // While it is being read, look again every 5 seconds, for at most 3 minutes.
      if (d.role && d.role.state === 'reading' && polls < 36) skTimer = setTimeout(() => { if (apId === id) loadSkills(id, false, polls + 1); }, 5000);
    } catch (e) {
      if (apId === id) sk = { error: navigator.onLine ? 'Couldn’t reach the hub.' : 'Needs a connection.' };
    }
    if (apId === id) renderApply();
  }
  function skillsHtml() {
    if (OFF.has('slayer')) return ''; // OFF: the Apply sheet without its Skills gap block
    const top = '<div class="ap-skills"><span class="meta">Skills gap</span>';
    if (!sk || sk.loading) return top + '<p class="ap-wait sk-wait">Loading…</p></div>';
    if (sk.error) return top + '<p class="ap-say">' + esc(sk.error) + '</p><button class="card-done" data-act="skreload">Try again</button></div>';
    const r = sk.role;
    if (!r) return top + '<button class="card-done" data-act="track">Track this role</button><p class="card-note">Claude reads the vacancy once and lists what it asks for, then checks it against your side. About 3 cents.</p></div>';
    const open = '<a class="card-portal sk-open" href="' + esc(hrefOf(SKILLS + r.id)) + '" target="_blank" rel="noopener"><span>Open in Skills</span><span class="card-open"><svg class="ic" width="16" height="16" aria-hidden="true"><use href="#i-chev-right"/></svg></span></a>';
    if (r.state === 'reading') return top + '<p class="sk-wait">Claude is reading the vacancy…</p></div>';
    if (r.state === 'needs_text') return top + '<p class="ap-say">The vacancy page could not be read. Paste its text in Skills.</p>' + open + '</div>';
    if (r.state === 'failed') return top + '<p class="ap-say">' + esc(r.error || 'Claude could not read this one.') + '</p>' + open + '</div>';
    const c = r.counts, n = c.have + c.partly + c.missing + c.unknown;
    const bar = n ? '<div class="sk-bar" aria-hidden="true"><i class="sk-have" style="width:' + (100 * c.have / n) + '%"></i><i class="sk-partly" style="width:' + (100 * c.partly / n) + '%"></i><i class="sk-missing" style="width:' + (100 * c.missing / n) + '%"></i></div>' : '';
    const line = c.unknown === n && n ? 'Add your side in Skills to check them' : c.have + ' have · ' + c.partly + ' partly · ' + c.missing + ' missing';
    return top + '<div class="sk-sum"><b>Tracked · ' + n + ' requirement' + (n === 1 ? '' : 's') + '</b>' + bar + '<small>' + esc(line) + '</small></div>' + open + '</div>';
  }
  async function apFetch(id, post) {
    const r = await hub(API + '/api/apply/' + code + '/' + id, post ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' } : { cache: 'no-store' });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || !d.state) throw new Error((d && d.error) || 'status ' + r.status);
    return d;
  }
  async function loadApply(id) {
    try {
      const d = await apFetch(id);
      if (apId === id) ap = d;
    } catch (e) {
      if (apId === id) ap = { error: navigator.onLine ? 'Couldn’t reach the hub. Try again.' : 'Needs a connection.' };
    }
    if (apId === id) renderApply();
  }
  async function queueApply(id) {
    ap = { loading: true };
    renderApply();
    try {
      const d = await apFetch(id, true);
      if (apId === id) { ap = d; say('Queued for your PC'); }
    } catch (e) {
      if (apId === id) ap = { error: navigator.onLine ? 'Couldn’t queue it. Try again.' : 'Needs a connection.' };
    }
    if (apId === id) renderApply();
  }
  const clock = (iso) => { const d = new Date(iso); return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); };
  function renderApply() {
    const body = $('apBody');
    const it = items[apId];
    const task = it ? it.text.replace(/^Apply:\s*/i, '').replace(INTAKE_MARK, '') : '';
    const head = '<p class="card-want">' + esc(task) + '</p>';
    const link = it && it.link ? '<a class="card-portal" href="' + esc(it.link) + '" target="_blank" rel="noopener noreferrer"><span>Vacancy<small>' + esc(hostOf(it.link)) + '</small></span><span class="card-open">Open<svg class="ic" width="16" height="16" aria-hidden="true"><use href="#i-chev-right"/></svg></span></a>' : '';
    if (!ap || ap.loading) { body.innerHTML = head + '<p class="ap-wait">Loading…</p>'; return; }
    if (ap.error) { body.innerHTML = head + '<p class="ap-say">' + esc(ap.error) + '</p><button class="card-done" data-act="reload">Try again</button>'; return; }
    if (ap.state === 'none') {
      body.innerHTML = head + '<p class="ap-say">Your PC builds a folder for this vacancy: the CV version that fits, the letter in Word in your own voice, the vacancy text and a checklist with the fit and the gaps.</p>' +
        '<button class="card-done" data-act="queue">Prepare on the PC</button>' + link +
        '<p class="card-note">It runs ' + WHEN + '. Nothing is sent.</p>' + skillsHtml();
      return;
    }
    if (ap.state === 'queued') {
      body.innerHTML = head + '<div class="ap-fit fit-queued"><b>Queued for your PC</b><span>Since ' + esc(clock(ap.queuedAt)) + '. The folder appears in Documents › Applications after the next run.</span><small>Runs ' + esc(WHEN) + '.</small></div>' + link + skillsHtml();
      return;
    }
    const d = ap.draft;
    const folder = String(ap.folder || '').split(/[\\/]/).pop();
    const gaps = d.gaps.length ? '<div class="meta">Gaps to cover</div><ul class="ap-gaps">' + d.gaps.map((g) => '<li>' + esc(g) + '</li>').join('') + '</ul>' : '';
    body.innerHTML = head +
      '<div class="ap-fit fit-' + FIT(d.fit) + '"><b>Fit ' + d.fit + '/10</b><span>' + esc(d.fitLine) + '</span><small>Uses your ' + esc(d.cvLabel) + ' CV' + (d.deadline ? ' · closes ' + esc(d.deadline) : '') + '</small></div>' +
      '<div class="ap-folder"><span class="meta">Folder ready on your PC</span><b>' + esc(folder) + '</b><small>Documents › Paul - Job Search &amp; Career › Applications</small></div>' +
      gaps +
      '<details class="ap-more"><summary>Letter · ' + (d.lang === 'nl' ? 'Dutch' : 'English') + '<svg class="ic ap-chev" width="16" height="16" aria-hidden="true"><use href="#i-chev-right"/></svg></summary><p class="hb-draft ap-letter">' + esc(d.letter) + '</p>' +
      '<div class="hb-btns"><button class="hb-copy" data-act="copy">Copy letter</button></div></details>' +
      link +
      '<p class="hb-note">Nothing is sent. Check the folder, then apply on the site yourself. <button class="hb-again" data-act="queue">Prepare again</button></p>' + skillsHtml();
  }
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
  function closeApply() {
    if (apId === null) return;
    apId = null;
    clearTimeout(skTimer);
    closeSheet($('apply'));
  }
  $('apBody').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || apId === null) return;
    const act = b.dataset.act;
    if (act === 'queue') queueApply(apId);
    else if (act === 'track') { sk = { loading: true }; renderApply(); loadSkills(apId, true); }
    else if (act === 'skreload') { sk = { loading: true }; renderApply(); loadSkills(apId); }
    else if (act === 'reload') { ap = { loading: true }; renderApply(); loadApply(apId); }
    else if (act === 'copy' && ap && ap.draft) {
      const done = (ok) => { b.textContent = ok ? 'Copied' : 'Select it and copy'; say(ok ? 'Copied' : 'Could not copy'); setTimeout(() => { b.textContent = 'Copy letter'; }, 1400); };
      (navigator.clipboard ? navigator.clipboard.writeText(ap.draft.letter) : Promise.reject()).then(() => done(true), () => done(false));
    }
  });
  $('apClose').addEventListener('click', closeApply);
  $('apply').querySelector('.scrim').addEventListener('click', closeApply);
  $('editApply').addEventListener('click', () => { const id = editId; closeEdit(() => openApply(id)); });

  /* ---------- Ask: Claude answers in a sheet (Desk folded into To-do, 2026-10-19) ----------
   * Paul types everything into the same box ("I don't really know when to use Desk"). When Tidy
   * says a line is a question ("ask") or a message for Claude to write ("write"), it leaves the
   * list and goes to Desk (worker/src/desk.js, POST /api/desk/:code). The sheet shows the answer,
   * each draft with Copy and Share, and any task Claude suggests with Add. "Keep it as a task"
   * puts the line back as typed and tells the lessons loop Tidy got it wrong. Nothing is sent
   * from here; a draft only leaves through Paul's own Share or paste. */
  let askItem = null;
  let askWait = null; // an answer that came while another sheet was open
  let askTimer = 0;
  const LANG = { nl: 'Dutch', en: 'English', es: 'Spanish' };
  async function toDesk(id, typed, kind) {
    const section = items[id] ? items[id].section : ui.section;
    remove(id);
    rememberTidy(id, null);
    const li = $('capAdded').querySelector('li[data-id="' + id + '"]:not(.leaving)');
    if (li) swapCapText(li.querySelector('.t'), 'For Claude: ' + typed);
    readingN++;
    readPill.querySelector('span').textContent = kind === 'write' ? 'Claude is writing' : 'Asking Claude';
    slotIn(readPill);
    say(kind === 'write' ? 'Claude is writing it.' : 'Asking Claude.');
    let why = 'Claude could not answer. Kept it as a task.';
    try {
      const r = await hub(API + '/api/desk/' + code, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: typed }) }, CLAUDE_WAIT);
      const d = await r.json().catch(() => null);
      if (refused(r.status, d)) return showNoCode();
      if (r.status === 429) why = 'Claude is busy. Kept it as a task.';
      if (!r.ok || !d || !d.item) throw new Error((d && d.error) || 'status ' + r.status);
      showAsk(Object.assign({}, d.item, { typed, kind, section }));
    } catch (e) {
      keepAsTask(typed, section);
      toast(why);
    } finally {
      if (--readingN === 0) slotOut(readPill);
    }
  }
  function keepAsTask(typed, section) {
    const id = newId();
    justAdded.add(id);
    upsert({ id, text: typed, section: PLACES.includes(section) ? section : addTo(), done: false, doneAt: null, pos: now() });
    tidyLater(id, typed, true); // tidied like any task, never sent to Claude again
  }
  // The answer waits for the capture sheet (or any other) to close, then opens.
  function showAsk(item) {
    if (!modals.size) return openAsk(item);
    askWait = item;
    say('Claude answered. It opens when you close this.');
    clearInterval(askTimer);
    askTimer = setInterval(() => {
      if (modals.size || !askWait) return;
      clearInterval(askTimer);
      const x = askWait;
      askWait = null;
      openAsk(x);
    }, 300);
  }
  function openAsk(item) {
    if (OFF.has('desk')) return;
    askItem = item;
    renderAsk();
    openSheet($('ask'), 0, null);
    $('askClose').focus({ preventScroll: true });
  }
  function renderAsk() {
    const it = askItem;
    if (!it) return;
    let html = '<p class="ask-line">' + esc(it.typed || it.text) + '</p>';
    if (it.answer) html += '<p class="ask-answer">' + esc(it.answer) + '</p>';
    it.actions.forEach((a, i) => {
      if (a.kind === 'draft') {
        const head = [a.to ? 'To ' + a.to : 'Message', LANG[a.lang] || ''].filter(Boolean).join(' · ');
        const copied = a.state === 'copied';
        html += '<div class="ask-draft"><div class="meta">' + esc(head) + '</div><p>' + esc(a.text) + '</p><div class="ask-btns">' +
          '<button class="card-copy' + (copied ? ' ok' : '') + '" data-act="copy" data-i="' + i + '">' + (copied ? 'Copied' : 'Copy') + '</button>' +
          (navigator.share ? '<button class="ask-share" data-act="share" data-i="' + i + '">Share</button>' : '') + '</div></div>';
      } else if (a.kind === 'todo') {
        const on = a.state === 'approved';
        const p = nameParts({ text: a.text });
        const shown = p.name + (p.due ? ' · ' + dueLabel(p.due).words + (p.time ? ' ' + p.time : '') : '');
        html += '<div class="ask-task"><span class="ask-t">' + esc(shown) + '<small>' + (on ? 'In ' : 'For ') + LABEL[a.section] + '</small></span>' +
          '<button class="card-copy' + (on ? ' ok' : '') + '" data-act="' + (on ? 'undo' : 'add') + '" data-i="' + i + '" aria-label="' + (on ? 'Added. Tap to take it out again' : 'Add to ' + LABEL[a.section]) + '">' + (on ? 'Added' : 'Add') + '</button></div>';
      }
    });
    if (!it.answer && !it.actions.length) html += '<p class="ap-say">Claude had nothing to add.</p>';
    html += '<button class="ask-keep" data-act="keep">Keep it as a task instead</button>';
    $('askBody').innerHTML = html;
  }
  async function askAct(i, action) {
    const it = askItem;
    try {
      const r = await hub(API + '/api/desk/' + code + '/act', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: it.id, idx: i, action }) });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d || !d.item) throw new Error((d && d.error) || 'status ' + r.status);
      if (askItem && askItem.id === it.id) { askItem = Object.assign({}, d.item, { typed: it.typed, kind: it.kind, section: it.section }); renderAsk(); }
      if (action === 'approve' || action === 'undo') poll(); // Desk wrote the task; draw it now
      return true;
    } catch (e) {
      toast(navigator.onLine ? 'Could not do that. Try again.' : 'Needs a connection.');
      return false;
    }
  }
  function closeAsk() {
    if (!askItem) return;
    askItem = null;
    closeSheet($('ask'));
  }
  $('askBody').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const it = askItem;
    if (!b || !it) return;
    const i = Number(b.dataset.i);
    const a = it.actions[i];
    const act = b.dataset.act;
    if (act === 'keep') {
      keepAsTask(it.typed, it.section);
      report('tidy', 'undone', it.kind + ': ' + it.typed, 'task'); // Tidy sent a task to Claude
      closeAsk();
      toast('Kept as a task.');
    } else if (act === 'add') askAct(i, 'approve').then((ok) => ok && say('Added to ' + LABEL[a.section]));
    else if (act === 'undo') askAct(i, 'undo').then((ok) => ok && say('Taken out again'));
    else if (act === 'copy' && a) {
      const done = (ok) => { if (ok) { askAct(i, 'copied'); say('Copied'); } else { b.textContent = 'Select it and copy'; say('Could not copy'); } };
      (navigator.clipboard ? navigator.clipboard.writeText(a.text) : Promise.reject()).then(() => done(true), () => done(false));
    } else if (act === 'share' && a) {
      navigator.share({ text: a.text }).then(() => askAct(i, 'copied'), () => {});
    }
  });
  $('askClose').addEventListener('click', closeAsk);
  $('ask').querySelector('.scrim').addEventListener('click', closeAsk);

  /* ---------- Energy ----------
   * The dial (Paul, 2026-10-21): wired, normal or drained. The hub holds the level for every app
   * (worker/src/energy.js) for 4 hours; tapping the level that is on clears it. Here it sits on
   * Today, with Give me one: one open task whose confirmed level matches. The pick is made on the
   * phone, so it works offline, with the hub's order copied from pickPool: Today then Soon, dated
   * by date, then the rest newest first, tasks for someone else last. Change both together.
   * "Not this one" is told to the hub, which counts it as a skip on that task. */
  const HOURS = 4;
  let energy = Object.assign({ level: null, until: null, source: null }, store.get('todo.energy') || {});
  let energyPending = null; // a tap not yet stored by the hub: { level }
  const levelOn = () => (energy.level && Date.parse(energy.until) > now() ? energy.level : null);
  const hm = (iso) => { const d = new Date(iso); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const SOURCE_NAME = { morning: 'Morning', day: 'Day' };
  for (const seg of [$('energySeg'), $('editEnergy')]) {
    for (const b of seg.querySelectorAll('button')) b.innerHTML = battSvg(b.dataset.level) + '<span>' + LNAME[b.dataset.level] + '</span>';
  }
  const unsorted = () => Object.values(items).filter((i) => !i.done && !LEVELS.includes(i.energy));

  function renderEnergy() {
    const on = view === 'list' && ui.section === 'today' && loaded && !OFF.has('energyDial');
    $('energy').hidden = !on;
    // The note keeps its colour with the dial switched off: the level can still come from elsewhere.
    if (!on) { if (loaded && OFF.has('energyDial') && !OFF.has('music')) renderMusicBtn(levelOn()); return; }
    const level = levelOn();
    for (const b of $('energySeg').querySelectorAll('button')) {
      const sel = b.dataset.level === level;
      b.setAttribute('aria-checked', String(sel));
      b.tabIndex = sel || (!level && b.dataset.level === 'wired') ? 0 : -1;
    }
    $('energyText').textContent = level
      ? LNAME[level] + ' until ' + hm(energy.until) + (SOURCE_NAME[energy.source] ? ', set in ' + SOURCE_NAME[energy.source] : '')
      : 'How much energy have you got?';
    $('giveOne').hidden = !level;
    const n = unsorted().length;
    $('energySort').hidden = !n;
    $('energySort').textContent = n + ' unsorted';
    $('energySort').setAttribute('aria-label', n === 1 ? '1 task has no level yet. Sort it' : n + ' tasks have no level yet. Sort them');
    $('energyLine').hidden = !level && !n;
    renderMusicBtn(level);
  }

  function takeEnergy(d) {
    if (!d || !('level' in d)) return;
    const was = levelOn();
    energy = { level: d.level, until: d.until, source: d.source };
    store.set('todo.energy', energy);
    if (was !== levelOn()) { pickSkip = []; renderChrome(); if (!$('pick').hidden) closePick(); }
    checkPlay(d);
  }
  async function loadEnergy() {
    if (energyPending) return sendEnergy();
    try {
      const r = await hub(API + '/api/energy/' + code, { cache: 'no-store' });
      if (r.ok) takeEnergy(await r.json());
    } catch (e) { /* the last known level stays */ }
    if (energy.level && !levelOn()) renderChrome(); // four hours ran out
  }
  async function sendEnergy() {
    const p = energyPending;
    if (!p || !navigator.onLine) return;
    try {
      const r = await hub(API + '/api/energy/' + code, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ level: p.level, source: 'todo' }) });
      if (!r.ok) return;
      const d = await r.json();
      if (energyPending === p) { energyPending = null; takeEnergy(d); }
    } catch (e) { /* tried again on the next poll */ }
  }
  function setLevel(level) {
    const next = levelOn() === level ? null : level; // the level that is on: off again
    energy = next ? { level: next, until: new Date(now() + HOURS * 3600000).toISOString(), source: 'todo' } : { level: null, until: null, source: null };
    store.set('todo.energy', energy);
    energyPending = { level: next };
    pickSkip = [];
    renderChrome();
    say(next ? 'Energy ' + LNAME[next] : 'Energy cleared');
    sendEnergy();
  }
  for (const b of $('energySeg').querySelectorAll('button')) b.addEventListener('click', () => setLevel(b.dataset.level));
  $('energySeg').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; // Up and Down still walk the list
    if (!step) return;
    e.preventDefault();
    const bs = Array.from($('energySeg').querySelectorAll('button'));
    const i = Math.max(0, bs.indexOf(document.activeElement));
    bs[(i + step + bs.length) % bs.length].focus(); // moving does not set a level; Space or Enter does
  });

  // Copied from worker/src/energy.js (forSomeoneElse, pickPool). On a drained day a task last rated
  // a dread of 4 or 5 goes last (the Dread meter, 2026-10-22).
  const PERSON = /^\p{Lu}[\p{L}'-]{1,23}: /u;
  const NOT_A_PERSON = new Set(['Apply', 'Choose', 'Pay', 'Note', 'Read', 'Call', 'Sollicitatie']);
  function forSomeoneElse(it) {
    if (it.section === 'others') return true;
    const m = it.text.match(PERSON);
    return !!m && !NOT_A_PERSON.has(m[0].slice(0, -2));
  }
  function pickPool(level) {
    const rows = Object.values(items).filter((it) => !it.done && (level === null ? !(it.section === 'soon' && dueKey(it)) : it.energy === level) && (it.section === 'today' || it.section === 'soon'))
      .map((it) => ({ it, heavy: level === 'drained' && it.dread >= 4 ? 1 : 0, others: forSomeoneElse(it) ? 1 : 0, sec: it.section === 'today' ? 0 : 1, key: dueKey(it) }));
    rows.sort((a, b) => a.heavy - b.heavy || a.others - b.others || a.sec - b.sec || (a.key ? 0 : 1) - (b.key ? 0 : 1)
      || (a.key && b.key ? a.key.localeCompare(b.key) : 0) || b.it.pos - a.it.pos);
    return rows.map((r) => r.it);
  }

  let pickSkip = [];  // turned down this round, for this level
  let pickCur = null; // the task on screen
  function pickNext(mode) {
    const level = OFF.has('energyDial') ? null : levelOn(); // OFF energyDial: Today first, then Soon's undated ones
    const pool = level || OFF.has('energyDial') ? pickPool(level) : [];
    const left = pool.filter((it) => !pickSkip.includes(it.id));
    let it = left[0] || null;
    if (mode === 'surprise' && left.length > 1) {
      const others = left.filter((x) => x.id !== pickCur);
      it = others[Math.floor(Math.random() * others.length)];
    }
    pickCur = it ? it.id : null;
    return { it, count: pool.length, position: pool.length - left.length + 1, level };
  }
  let pickShown = null;
  let pickStep = 'pick'; // pick | ask | started: the Dread meter's start runs in this sheet too
  let pickErr = null;
  function renderPick(p) {
    pickShown = p;
    const L = p.level ? LNAME[p.level] : '';
    $('pickHead').innerHTML = p.only ? (p.rate ? 'Rate the dread' : 'Start a timer')
      : p.level ? battSvg(p.level) + ' ' + esc(L) + (p.it ? ' · ' + p.position + ' of ' + p.count + ' that fit' : '') : 'Give me one';
    let html;
    if (p.it && pickStep !== 'pick') html = dreadHtml(p);
    else if (p.it) {
      const n = nameParts(p.it);
      const due = n.due ? 'due ' + dueLabel(n.due).words.toLowerCase().replace(/^(\d+ )(\w)/, (m, a, b) => a + b.toUpperCase()) + (n.time ? ' ' + n.time : '') : '';
      html = '<p class="pick-name">' + esc(n.name) + '</p>' +
        '<div class="pick-meta">' + (OFF.has('skillsOut') ? '' : skillSlot(p.it)) + '<span>' + LABEL[p.it.section] + '</span>' + (due ? '<span>' + esc(due) + '</span>' : '') + '</div>' +
        '<button class="pick-do" data-act="start">' + (OFF.has('dread') ? (p.it.section === 'today' ? 'Do this one' : 'Do this one today') : p.it.section === 'today' ? 'Start this one' : 'Start this one (moves it to Today)') + '</button>' +
        '<div class="pick-two"><button data-act="skip">Not this one</button><button data-act="surprise">Surprise me</button></div>';
    } else if (p.count) {
      html = '<p class="pick-name">That was every task' + (L ? ' that fits ' + L.toLowerCase() : '') + '.</p>' +
        '<p class="meta">Each one you turned down counts once. Start again to see them in the same order.</p>' +
        '<button class="pick-again" data-act="again">Start again</button>';
    } else if (!L) {
      html = '<p class="pick-name">Nothing to do right now.</p>';
    } else {
      html = '<p class="pick-name">No task fits ' + L.toLowerCase() + ' yet.</p>' +
        '<p class="meta">Only tasks with a confirmed level can be picked. Give tasks a level in their edit sheet, or sort them all at once.</p>' +
        '<button class="pick-again" data-act="sort">Sort energy</button>';
    }
    $('pickBody').innerHTML = html;
  }
  function openPick() {
    if (!levelOn() && !OFF.has('energyDial')) return;
    pickSkip = [];
    pickStep = 'pick';
    pickErr = null;
    renderPick(pickNext('next'));
    openSheet($('pick'), 0, OFF.has('energyDial') ? $('moreBtn') : $('giveOne'));
    $('pickClose').focus({ preventScroll: true });
  }
  function closePick(after) { pickShown = null; closeSheet($('pick'), after); }
  function tellSkip(id) {
    if (!navigator.onLine) return;
    hub(API + '/api/energy/' + code + '/pick', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'next', skip: [id], current: id, skipped: id, source: 'todo' }) }).catch(() => {});
  }
  $('giveOne').addEventListener('click', openPick);
  $('pickClose').addEventListener('click', () => closePick());
  $('pick').querySelector('.scrim').addEventListener('click', () => closePick());
  $('pickBody').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !pickShown) return;
    const act = b.dataset.act;
    const it = pickShown.it;
    if (b.dataset.dread && it) { if (pickShown.rate) rateRun(Number(b.dataset.dread)); else beginRun(it.id, Number(b.dataset.dread)); return; }
    // OFF dread: no rating and no timer, so it goes into Today and stands in the list.
    if (act === 'start' && it && OFF.has('dread')) {
      const id = it.id;
      if (it.section !== 'today') moveTo(id, 'today');
      if (ui.section !== 'today') setSection('today');
      closePick(() => { const row = byId(id); if (row) { row.scrollIntoView({ block: 'nearest', behavior: M.reduced ? 'auto' : 'smooth' }); if (keyed) focusRow(row); } });
      return;
    }
    if (act === 'start' && it) { pickStep = 'ask'; pickErr = null; renderPick(pickShown); focusChips(); return; }
    if (act === 'nodread' && it) { if (pickShown.rate) closePick(); else beginRun(it.id, null); return; }
    if (act === 'skip' && it) { tellSkip(it.id); pickSkip.push(it.id); renderPick(pickNext('next')); }
    else if (act === 'surprise' && it) renderPick(pickNext('surprise'));
    else if (act === 'again') { pickSkip = []; renderPick(pickNext('next')); }
    else if (act === 'sort') closePick(openSort);
    else if (act === 'close' && it) {
      const id = it.id;
      closePick(() => {
        const row = byId(id);
        if (row) { row.scrollIntoView({ block: 'nearest', behavior: M.reduced ? 'auto' : 'smooth' }); if (keyed) focusRow(row); }
      });
    }
  });

  // The edit sheet: tap a level to confirm it (a guess goes), tap the one that is on to clear it.
  function paintEditEnergy(it) {
    const guess = !LEVELS.includes(it.energy) && LEVELS.includes(it.energyGuess) ? it.energyGuess : null;
    for (const b of $('editEnergy').querySelectorAll('button')) {
      const on = b.dataset.level === it.energy;
      b.setAttribute('aria-checked', String(on));
      b.classList.toggle('guess', b.dataset.level === guess);
      b.tabIndex = on || (!it.energy && b.dataset.level === (guess || 'wired')) ? 0 : -1;
    }
    $('editEnergyNote').hidden = true; // the energy chip says a guess with a question mark
    paintChips();
  }
  for (const b of $('editEnergy').querySelectorAll('button')) {
    b.addEventListener('click', () => {
      const it = items[editId];
      if (!it) return;
      saveEditText();
      const cur = items[editId];
      const level = cur.energy === b.dataset.level ? null : b.dataset.level;
      upsert(Object.assign({}, cur, { energy: level, energyGuess: level ? null : cur.energyGuess }));
      paintEditEnergy(items[editId]);
    });
  }
  $('editEnergy').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const bs = Array.from($('editEnergy').querySelectorAll('button'));
    const i = Math.max(0, bs.indexOf(document.activeElement));
    bs[(i + step + bs.length) % bs.length].focus();
  });

  /* ---------- Swipe stack ----------
   * One card at a time (Paul, 2026-11-04, from the Motion Lab). Drag the top card: it follows the
   * finger at once, tilts, and takes the colour of where it is going. Past 96px, or a flick faster
   * than 0.45 px/ms, it leaves at the speed it was thrown; short of that it settles back. A small
   * tap when it would commit and when it goes. The buttons and the arrow keys do the same, and
   * Undo brings the last one back from its side. Sort and Waiting on use it. */
  function swipeStack(o) {
    const stage = o.stage;
    const hints = {};
    for (const h of stage.querySelectorAll('.hint')) hints[h.dataset.dir] = h;
    let queue = [], cards = [], history = [], busy = false, drag = null;
    const COMMIT = 96, FLICK = 0.45;
    function make(item) {
      const c = document.createElement('div');
      c.className = 'scard';
      c.innerHTML = o.card(item);
      return c;
    }
    function layout() {
      cards.forEach((c, i) => {
        c.style.zIndex = String(10 - i);
        c.style.transform = i ? 'translateY(' + i * 10 + 'px) scale(' + (1 - i * 0.05) + ')' : '';
        c.style.opacity = i > 2 ? '0' : '';
        c.setAttribute('aria-hidden', String(i > 0));
      });
      const g = queue[0] && o.guess ? o.guess(queue[0]) : null;
      for (const k in hints) { hints[k].classList.toggle('guess', k === g); hints[k].hidden = !queue.length; }
      o.onChange(queue.length, history.length);
    }
    function load(list) {
      for (const c of cards) c.remove();
      queue = list.slice(); history = []; busy = false; drag = null;
      cards = queue.map(make);
      for (const c of cards.slice().reverse()) stage.append(c);
      layout();
    }
    function hintOn(d) { for (const k in hints) hints[k].classList.toggle('on', k === d); }
    function wash(c, d, p) {
      c.style.setProperty('--wash', d ? 'var(--wash-' + o.dirs[d] + ')' : 'transparent');
      c.style.setProperty('--p', String(Math.min(1, p)));
    }
    function fly(d, speed, from) {
      const c = cards[0];
      if (!c || busy || !o.dirs[d]) return;
      busy = true;
      const s = from || { x: 0, y: 0, r: 0 };
      const far = stage.clientWidth + 120;
      const to = d === 'up' ? { x: s.x * 1.4, y: -far, r: s.r } : { x: (d === 'right' ? 1 : -1) * far, y: s.y * 1.6, r: (d === 'right' ? 1 : -1) * 18 };
      wash(c, d, 1);
      hintOn(d);
      tap();
      c.classList.add('dragging');
      const done = () => {
        c.remove();
        const item = queue.shift();
        cards.shift();
        const undo = o.commit(item, d);
        history.push({ item, d, undo });
        hintOn(null);
        busy = false;
        layout();
        if (!queue.length && o.onEmpty) o.onEmpty();
      };
      if (M.reduced) { done(); return; }
      const ms = Math.max(M.exit, Math.min(M.move, M.move - (speed || 0) * 120)); // a flick leaves quicker
      play(c, [
        { transform: 'translate(' + s.x + 'px,' + s.y + 'px) rotate(' + s.r + 'deg)', opacity: 1 },
        { transform: 'translate(' + to.x + 'px,' + to.y + 'px) rotate(' + to.r + 'deg)', opacity: 0.2 },
      ], { duration: ms, fill: 'forwards' }).then(done);
    }
    function undo() {
      const h = history.pop();
      if (!h || busy) return;
      if (h.undo) h.undo();
      const c = make(h.item);
      queue.unshift(h.item);
      cards.unshift(c);
      stage.append(c);
      layout();
      if (!M.reduced) {
        const from = h.d === 'up' ? 'translateY(-' + stage.clientWidth + 'px)' : 'translateX(' + (h.d === 'right' ? 1 : -1) * stage.clientWidth + 'px) rotate(' + (h.d === 'right' ? 12 : -12) + 'deg)';
        c.classList.add('dragging');
        play(c, [{ transform: from, opacity: 0.2 }, { transform: 'none', opacity: 1 }]).then(() => c.classList.remove('dragging'));
      }
    }
    stage.addEventListener('pointerdown', (e) => {
      const c = cards[0];
      if (!c || busy || !c.contains(e.target)) return;
      drag = { c, x0: e.clientX, y0: e.clientY, pts: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }], dx: 0, dy: 0, armed: null };
      c.classList.add('dragging');
      try { stage.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) return;
      let dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
      if (!o.dirs.up && dy < 0) dy *= 0.25; // no up here: it gives a little
      if (dy > 0) dy *= 0.35;               // and never down
      drag.dx = dx; drag.dy = dy;
      drag.pts.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
      if (drag.pts.length > 6) drag.pts.shift();
      drag.c.style.transform = 'translate(' + dx + 'px,' + dy + 'px) rotate(' + dx / 16 + 'deg)';
      const up = !!o.dirs.up && -dy > Math.abs(dx);
      const d = up ? 'up' : dx > 0 ? 'right' : dx < 0 ? 'left' : null;
      const p = (up ? -dy : Math.abs(dx)) / COMMIT;
      const live = d && o.dirs[d] && p > 0.12 ? d : null;
      wash(drag.c, live, live ? p * 0.9 : 0);
      const armed = live && p >= 1 ? live : null;
      hintOn(armed);
      if (armed && armed !== drag.armed) tap();
      drag.armed = armed;
    });
    function end() {
      if (!drag) return;
      const g = drag;
      drag = null;
      const a = g.pts[0], b = g.pts[g.pts.length - 1], dt = Math.max(1, b.t - a.t);
      const vx = (b.x - a.x) / dt, vy = (b.y - a.y) / dt;
      const up = !!o.dirs.up && -g.dy > Math.abs(g.dx);
      const d = up ? 'up' : g.dx > 0 ? 'right' : 'left';
      const dist = up ? -g.dy : Math.abs(g.dx);
      const v = up ? -vy : Math.abs(vx);
      const flick = v > FLICK && dist > 28 && (up ? vy < 0 : Math.sign(vx) === Math.sign(g.dx));
      if (o.dirs[d] && (dist > COMMIT || flick)) { fly(d, v, { x: g.dx, y: g.dy, r: g.dx / 16 }); return; }
      g.c.classList.remove('dragging');
      g.c.style.transform = '';
      wash(g.c, null, 0);
      hintOn(null);
    }
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    stage.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up' }[e.key];
      if (d && o.dirs[d]) { e.preventDefault(); e.stopPropagation(); fly(d, 0.6); }
      else if ((e.key === 'z' || e.key === 'Z') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); undo(); }
    });
    return {
      load, fly, undo,
      size: () => queue.length,
      forget() { history = []; layout(); },
      refresh() { cards.forEach((c, i) => { c.innerHTML = o.card(queue[i]); }); layout(); },
    };
  }

  /* Sort (Paul, 2026-11-04): the open tasks without a level, one card at a time; swipe left for
   * Wired, up for Normal, right for Drained, or tap the buttons. A guess (Claude Haiku, asked once
   * on open, POST /api/energy/:code/suggest) shows on the card and lights its side. With
   * FORCE_SORT or more without a level, Sort opens by itself and only lets go when they are done
   * (Paul: "if I leave it too much pending it has to be done"). */
  const FORCE_SORT = 5;
  const DIR_LEVEL = { left: 'wired', up: 'normal', right: 'drained' };
  const LEVEL_DIR = { wired: 'left', normal: 'up', drained: 'right' };
  let sortOpen = false;
  let sortForced = false;
  let sortAsked = false;
  const guessOf = (it) => (it && !LEVELS.includes(it.energy) && LEVELS.includes(it.energyGuess) ? it.energyGuess : null);
  const unsortedOpen = () => PLACES.flatMap((s) => openIn(s)).filter((i) => !LEVELS.includes(i.energy));
  const sortStack = swipeStack({
    stage: $('sortStage'),
    dirs: { left: 'wired', up: 'normal', right: 'drained' },
    card(q) {
      const it = items[q.id] || q;
      const g = guessOf(it);
      return '<span class="sc-name">' + esc(nameParts(it).name) + '</span><span class="sc-meta">' + (LABEL[it.section] || '') + (g ? ' · guess ' + LNAME[g] : '') + '</span>';
    },
    guess: (q) => LEVEL_DIR[guessOf(items[q.id] || q)] || null,
    commit(q, d) {
      const cur = items[q.id];
      if (!cur || cur.done) return null;
      const before = { energy: cur.energy || null, energyGuess: cur.energyGuess === undefined ? null : cur.energyGuess };
      upsert(Object.assign({}, cur, { energy: DIR_LEVEL[d], energyGuess: null }));
      say(nameParts(cur).name + ': ' + LNAME[DIR_LEVEL[d]]);
      return () => { const now = items[q.id]; if (now) upsert(Object.assign({}, now, before)); };
    },
    onChange(left, undoable) {
      rollTo($('sortLeft'), String(left));
      $('sortUndo').disabled = !undoable;
      $('sortDone').hidden = !!left;
      $('sortBtns').hidden = !left;
    },
    onEmpty() {
      sortForced = false;
      paintSortHead();
      setTimeout(() => { if (sortOpen && !sortStack.size()) closeSort(); }, 900);
    },
  });
  $('sortStage').querySelector('.hint.left').innerHTML = '← ' + battSvg('wired') + 'Wired';
  $('sortStage').querySelector('.hint.up').innerHTML = '↑ ' + battSvg('normal') + 'Normal';
  $('sortStage').querySelector('.hint.right').innerHTML = battSvg('drained') + 'Drained →';
  for (const b of $('sortBtns').querySelectorAll('button')) b.insertAdjacentHTML('afterbegin', battSvg(DIR_LEVEL[b.dataset.dir]));
  function paintSortHead() {
    $('sortClose').hidden = sortForced;
    $('sortHead').textContent = sortForced ? 'Sort these first' : 'Energy';
  }
  async function askGuesses() {
    if (sortAsked || !navigator.onLine) return;
    if (!Object.values(items).some((i) => !i.done && !i.energy && !i.energyGuess)) return;
    sortAsked = true;
    try {
      const r = await hub(API + '/api/energy/' + code + '/suggest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, CLAUDE_WAIT);
      if (r.ok) { await poll(); if (sortOpen) sortStack.refresh(); } // the guesses are on the tasks now
    } catch (e) { /* they stay blank; Paul can still pick */ }
  }
  function openSort(forced) {
    if (OFF.has('energyDial')) return;
    const list = unsortedOpen();
    if (!list.length) return;
    sortForced = forced === true;
    sortOpen = true;
    sortStack.load(list);
    paintSortHead();
    openSheet($('sort'), 0, sortForced ? null : $('energySort'), sortForced);
    $('sortStage').focus({ preventScroll: true });
    askGuesses();
  }
  function closeSort() { if (!sortOpen || sortForced) return; sortOpen = false; closeSheet($('sort')); }
  $('energySort').addEventListener('click', () => openSort(false));
  $('sortClose').addEventListener('click', closeSort);
  $('sort').querySelector('.scrim').addEventListener('click', closeSort);
  $('sortUndo').addEventListener('click', () => sortStack.undo());
  $('sortBtns').addEventListener('click', (e) => { const b = e.target.closest('button[data-dir]'); if (b) sortStack.fly(b.dataset.dir, 0.6); });

  // Too much left pending: the stack opens by itself (Sort first, then Waiting on) and stays until done.
  function maybeForce() {
    if (noForce || !loaded || view !== 'list' || modals.size || document.hidden) return;
    if (!OFF.has('energyDial') && unsortedOpen().length >= FORCE_SORT) { openSort(true); return; }
    if (waiting.items.filter((w) => w.chaseDue).length >= FORCE_WAIT) openWaitList(true);
  }

  /* ---------- Dread ----------
   * The Dread meter (Paul, 2026-10-22): start a task, say how much you dread it (1 to 5) or skip
   * that, and the hub times it (worker/src/dread.js). One timer for every app, so a start in
   * Morning or Day shows here too, as the pill on Today. Start from Give me one, the edit sheet or
   * the move menu. Ticking the task off tells the hub it is done (the toast says how long it took;
   * Undo lets the timer run on); the hub also settles a tick from elsewhere and stops counting
   * after 4 hours. A task moved out of Today is told to the hub as a skip; stopping is not one.
   * Starting, rating and stopping need a connection. */
  const RUN_FROM = { morning: 'Morning', day: 'Day' };
  const runMins = () => (run ? Math.max(0, Math.floor((now() - Date.parse(run.startedAt)) / 60000)) : 0);
  const minWords = (n) => n + (n === 1 ? ' minute' : ' minutes');
  function doneWords(t) { return 'Done. ' + (t.dread ? 'Dreaded ' + t.dread + ', took ' : 'Took ') + minWords(t.mins) + '.'; }

  async function dreadPost(sub, body) {
    const r = await hub(API + '/api/dread/' + code + '/' + sub, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ source: 'todo' }, body)) });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) throw new Error('status ' + r.status);
    return d;
  }
  function takeRun(r) {
    const next = r && r.task ? { task: r.task, name: r.name || '', startedAt: r.startedAt, dread: r.dread || null, source: r.source || null } : null;
    const was = JSON.stringify(run);
    run = next;
    store.set('todo.dread', run);
    if (JSON.stringify(run) !== was) { computeView(); render(); } // the row's minutes come or go
    renderRun();
    renderFate(); // a line whose task is running steps aside
  }
  async function loadDread() {
    if (!navigator.onLine) return;
    try {
      const r = await hub(API + '/api/dread/' + code, { cache: 'no-store' });
      if (r.ok) { const d = await r.json(); takeRun(d.running); takeOffer(d.offer); }
    } catch (e) { /* the last known timer stays */ }
  }

  function renderRun() {
    renderOffer();
    const on = !!run && view === 'list' && ui.section === 'today' && loaded && !OFF.has('dread');
    $('running').hidden = !on;
    if (!on) return;
    const it = items[run.task];
    const name = it ? nameParts(it).name : run.name;
    $('runName').textContent = name;
    $('runMeta').textContent = runMins() + ' min';
    $('running').setAttribute('aria-label', 'Running ' + runMins() + ' min' + (run.dread ? ', dread ' + run.dread : '') + (RUN_FROM[run.source] ? ', started in ' + RUN_FROM[run.source] : ''));
    $('runRate').hidden = !!run.dread;
    $('runRate').setAttribute('aria-label', 'Rate the dread of ' + name);
    $('runStop').setAttribute('aria-label', 'Stop the timer on ' + name);
  }
  // The minutes move on their own; only the words change, the list is not drawn again.
  setInterval(() => {
    if (!run || document.hidden) return;
    renderRun();
  }, 20000);

  // The chips, in the pick sheet: ask, then "started".
  function dreadHtml(p) {
    const n = nameParts(p.it).name;
    if (pickStep === 'started') {
      return '<p class="pick-name">' + esc(n) + '</p>' +
        '<p class="dread-said">Started at ' + hm(run ? run.startedAt : new Date(now()).toISOString()) + (run && run.dread ? ', dread ' + run.dread : '') + '. The timer runs on Today.</p>' +
        '<button class="pick-again" data-act="close">Back to the list</button>';
    }
    const cur = p.rate && run ? run.dread : null;
    return '<p class="pick-name">' + esc(n) + '</p>' +
      '<p class="dread-q" id="dreadQ">How much do you dread it?</p>' +
      '<div class="dread-chips" role="radiogroup" aria-labelledby="dreadQ" aria-describedby="dreadEnds">' +
      [1, 2, 3, 4, 5].map((d) => '<button role="radio" aria-checked="' + (d === cur) + '" data-dread="' + d + '"' +
        ' aria-label="' + d + (d === 1 ? ', not at all' : d === 5 ? ', a lot' : '') + '"' + (d === (cur || 1) ? '' : ' tabindex="-1"') + '>' + d + '</button>').join('') +
      '</div><div class="dread-ends" id="dreadEnds"><span>Not at all</span><span>A lot</span></div>' +
      '<button class="dread-skip" data-act="nodread">' + (p.rate ? 'Not now' : 'Skip, just start') + '</button>' +
      (pickErr ? '<p class="dread-err" role="alert">' + esc(pickErr) + '</p>' : '');
  }
  function focusChips() {
    const b = $('pickBody').querySelector('.dread-chips [tabindex]:not([tabindex="-1"])') || $('pickBody').querySelector('.dread-chips button');
    if (b) b.focus({ preventScroll: true });
  }
  $('pickBody').addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const bs = Array.from($('pickBody').querySelectorAll('.dread-chips button'));
    if (!step || !bs.includes(document.activeElement)) return;
    e.preventDefault();
    const b = bs[(bs.indexOf(document.activeElement) + step + bs.length) % bs.length];
    for (const x of bs) x.tabIndex = x === b ? 0 : -1;
    b.focus(); // moving does not rate; Space or Enter does
  });

  // Start a timer on one task, from the edit sheet or the move menu: the same sheet, at the question.
  function startFor(id, opener) {
    const it = items[id];
    if (!it || it.done || OFF.has('dread')) return;
    pickStep = 'ask';
    pickErr = null;
    renderPick({ it, level: null, only: true });
    openSheet($('pick'), 0, opener || null);
    focusChips();
  }
  async function beginRun(id, dread) {
    if (!navigator.onLine) { pickErr = 'Starting needs a connection.'; renderPick(pickShown); focusChips(); return; }
    if (items[id] && items[id].section !== 'today') moveTo(id, 'today', false);
    try {
      await flush(); // a task made offline reaches the hub first
      const d = await dreadPost('start', { task: id, dread });
      takeRun(d.running);
      takeOffer(d.offer);
      pickStep = 'started';
      pickErr = null;
      say('Timer started');
    } catch (e) {
      pickErr = 'Could not start. Try again.';
    }
    if (pickShown) { renderPick(pickShown); if (pickStep === 'started') $('pickBody').querySelector('[data-act="close"]').focus({ preventScroll: true }); else focusChips(); }
  }
  function rateFor() {
    if (!run || OFF.has('dread')) return;
    pickStep = 'ask';
    pickErr = null;
    renderPick({ it: items[run.task] || { id: run.task, text: run.name, section: 'today' }, level: null, only: true, rate: true });
    openSheet($('pick'), 0, $('runRate'));
    focusChips();
  }
  async function rateRun(dread) {
    if (!run) return closePick();
    try {
      const d = await dreadPost('rate', { task: run.task, dread });
      takeRun(d.running);
      takeOffer(d.offer);
      closePick();
      say('Dread ' + dread);
    } catch (e) {
      pickErr = navigator.onLine ? 'Could not save it. Try again.' : 'Rating needs a connection.';
      if (pickShown) { renderPick(pickShown); focusChips(); }
    }
  }
  async function stopRun() {
    if (!run) return;
    if (!navigator.onLine) { toast('Stopping needs a connection.'); return; }
    try {
      const d = await dreadPost('stop', {});
      takeRun(null);
      takeOffer(null);
      toast(d.stopped ? 'Stopped after ' + minWords(d.stopped.mins) + '.' : 'Stopped.');
    } catch (e) {
      toast('Could not stop the timer. Try again.');
    }
  }
  // Ticked off: the hub hears it now (it would also find the tick itself). Returns what the toast says.
  function runDone(id, at) {
    if (!run || run.task !== id) return null;
    const t = { task: id, dread: run.dread, mins: Math.max(1, Math.round((at - Date.parse(run.startedAt)) / 60000)), was: run };
    takeRun(null);
    if (navigator.onLine) flush().then(() => dreadPost('stop', { done: true })).catch(() => {});
    return t;
  }
  // Undo after a timed Done: the task is open again first, then the timer runs on from its start.
  function runUndo(t) {
    if (!t) return;
    takeRun(t.was);
    flush().then(() => dreadPost('undo', { task: t.task })).then((d) => { takeRun(d.running); takeOffer(d.offer); }).catch(() => loadDread());
  }
  function tellMoved(id) {
    if (!navigator.onLine) return;
    dreadPost('skip', { task: id, why: 'moved' }).catch(() => {});
  }
  function paintEditStart(it) {
    const on = !!run && run.task === it.id;
    $('editStart').textContent = on ? 'Stop timer' : 'Start timer';
    $('editStart').classList.toggle('on', on);
    $('editStart').setAttribute('aria-label', on ? 'Stop the timer, running ' + runMins() + ' minutes' : 'Start a timer on this task');
  }
  $('editStart').addEventListener('click', () => {
    const id = editId;
    if (!id || !items[id]) return;
    if (run && run.task === id) { closeEdit(stopRun); return; }
    closeEdit(() => startFor(id, byId(id)));
  });
  $('runStop').addEventListener('click', stopRun);
  $('runRate').addEventListener('click', rateFor);

  /* ---------- Music ----------
   * The Energy soundtrack (Paul, 2026-10-24): up to 3 Spotify playlists for each level; the hub holds
   * them (worker/src/soundtrack.js) and the copy here is for offline. The Music sheet (Paul, 2026-11-04:
   * "too much text") opens from the note at the top: the three levels with their playlists (tap one
   * to play it), Add link, and Make new playlist (Claude picks the songs, worker/src/mixtape.js). The
   * note turns green when the level that is on has music. When a timer starts, the hub's `offer` puts
   * "Music for this?" under the pill. Play and Not now are told to the hub without holding up the
   * link; with Spotify connected the same tap asks the hub to start it on this device. Editing needs a
   * connection. Morning and Day play the first playlist of the level. */
  const SOUND_MAX = 3;
  let sound = Object.assign({ wired: [], normal: [], drained: [] }, store.get('todo.sound') || {});
  let offer = null;     // the hub's "Music for this?" for the timer that runs
  let soundAdd = null;  // the link form: { level, url, title, needName, err, busy }
  let soundMake = null; // the make form: { level, words, busy, err }
  let soundBusy = false;
  let peekFor = '';     // the link last sent to be read
  let soundFx = {};     // what the next draw animates: { stagger, form, fresh }

  async function soundPost(sub, body) {
    const quiet = sub === 'played' || sub === 'notnow';
    // The quiet ones go as plain text, so the page may leave at once (no preflight); the hub reads JSON.
    const r = await hub(API + '/api/soundtrack/' + code + '/' + sub, { method: 'POST', headers: { 'Content-Type': quiet ? 'text/plain' : 'application/json' }, body: JSON.stringify(body), keepalive: quiet }, sub === 'peek' || sub === 'add' ? OUT_WAIT : HUB_WAIT);
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) throw new Error((d && d.error) || 'status ' + r.status);
    return d;
  }
  function takeLists(lists) {
    if (!lists) return;
    sound = { wired: lists.wired || [], normal: lists.normal || [], drained: lists.drained || [] };
    store.set('todo.sound', sound);
    renderEnergy();
    if (!$('sound').hidden) renderSoundKeep();
  }
  async function loadSound() {
    if (!navigator.onLine || OFF.has('music')) return;
    try {
      const r = await hub(API + '/api/soundtrack/' + code, { cache: 'no-store' });
      if (r.ok) takeLists((await r.json()).lists);
    } catch (e) { /* the copy here stays */ }
  }
  // An energy answer names the level's first playlist: when the copy here says otherwise, fetch it.
  function checkPlay(d) {
    if (!d || !('play' in d) || !LEVELS.includes(d.level)) return;
    const mine = sound[d.level][0];
    if ((d.play && d.play.uri) !== (mine && mine.uri) || (d.play && mine && d.play.title !== mine.title)) loadSound();
  }

  // The note at the top: green when the level that is on has music.
  function renderMusicBtn(level) {
    const on = !!(level && sound[level] && sound[level][0]);
    $('musicBtn').classList.toggle('on', on);
    $('musicBtn').setAttribute('aria-label', on ? 'Music, ' + LNAME[level] + ': ' + sound[level][0].title : 'Music');
  }
  function renderOffer() {
    const on = !!offer && !!run && offer.startedAt === run.startedAt && view === 'list' && ui.section === 'today' && loaded && !OFF.has('music') && !OFF.has('dread');
    $('runOffer').hidden = !on;
    $('running').classList.toggle('has-offer', on);
    if (!on) return;
    $('offerLink').href = offer.uri;
    $('offerLink').setAttribute('aria-label', 'Music for this: play ' + offer.title + ' in Spotify');
    $('offerTitle').textContent = offer.title;
  }
  function takeOffer(o) {
    offer = o && o.uri && o.startedAt ? o : null;
    renderOffer();
  }

  // Which Spotify to play on: the phone's on a phone (iPads say Macintosh but have touch), else the PC's.
  const KIND = /iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 'phone' : 'computer';
  let spotify = Object.assign({ configured: false, connected: false }, store.get('todo.spotify') || {});
  let mine = null; // his own Spotify playlists, read when the link form opens
  function startSpotify(uri) {
    if (spotify.configured === false && spotify.known) return;
    hub(API + '/api/spotify/' + code + '/play', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ uri, kind: KIND }), keepalive: true }, OUT_WAIT).catch(() => {});
  }
  async function loadSpotify() {
    if (!navigator.onLine || OFF.has('music')) return;
    try {
      const r = await hub(API + '/api/spotify/' + code, { cache: 'no-store' });
      if (!r.ok) return;
      const d = await r.json();
      const was = spotify.connected;
      spotify = { configured: !!d.configured, connected: !!d.connected, canMake: !!d.canMake, known: true };
      store.set('todo.spotify', spotify);
      if (!spotify.connected) mine = null;
      renderEnergy();
      if (!$('sound').hidden) { renderSoundKeep(); if (spotify.connected && !was && soundAdd) loadMine(); }
    } catch (e) { /* as it was */ }
  }
  async function loadMine() {
    if (!spotify.connected || !navigator.onLine) return;
    try {
      const r = await hub(API + '/api/spotify/' + code + '/playlists', { cache: 'no-store' }, OUT_WAIT);
      if (r.status === 409) return loadSpotify(); // the login is gone
      if (!r.ok) return;
      mine = (await r.json()).playlists || [];
      if (!$('sound').hidden) renderSoundKeep();
    } catch (e) { /* the link field still works */ }
  }
  $('offerLink').addEventListener('click', () => {
    const o = offer;
    if (!o) return;
    startSpotify(o.uri);
    soundPost('played', { level: o.level, startedAt: o.startedAt, from: 'offer', source: 'todo' }).catch(() => {});
    setTimeout(() => takeOffer(null), 0);
  });
  $('offerNot').addEventListener('click', () => {
    const o = offer;
    if (!o) return;
    takeOffer(null);
    say('Not now');
    soundPost('notnow', { startedAt: o.startedAt, source: 'todo' }).catch(() => {});
    $('runStop').focus({ preventScroll: true });
  });

  /* The sheet: per level its playlists (tap to play; the first is what Morning and Day play), a
   * small x to remove, and two chips. Only what needs doing is written out. */
  // Kit v2: the kit's glyphs from the sprite in index.html.
  const kitSvg = (id, px) => '<svg class="ic" width="' + px + '" height="' + px + '" aria-hidden="true"><use href="#i-' + id + '"/></svg>';
  const plusSvg = kitSvg('plus', 18); // the kit's plus at 18 is the old one's size
  const sparkSvg = kitSvg('music', 16); // made for you: the kit's music
  const playSvg = kitSvg('play', 14);
  const xSvg = kitSvg('close', 16);
  const canMakeNow = () => spotify.connected && spotify.canMake;

  function renderSound() {
    const fx = soundFx;
    soundFx = {};
    const now = levelOn();
    let h = '';
    if (spotify.configured && (!spotify.connected || !spotify.canMake)) {
      h += '<div class="mu-connect"><span>' + (spotify.connected ? 'Connect Spotify again to make playlists' : 'Connect Spotify to play here') + '</span>' +
        '<a class="sp-connect" href="' + esc(API + '/api/spotify/' + code + '/login') + '">Connect</a></div>';
    }
    for (const level of LEVELS) {
      const list = sound[level] || [];
      h += '<section class="mu-level' + (level === now ? ' now' : '') + '" aria-label="' + LNAME[level] + '">' +
        '<h3 class="mu-head">' + battSvg(level) + '<span>' + LNAME[level] + '</span>' + (level === now ? '<span class="mu-now">Now</span>' : '') + '</h3>';
      if (list.length) {
        h += '<ul class="mu-list">' + list.map((p) => '<li class="mu-row' + (fx.fresh === p.id ? ' fresh' : '') + '" data-id="' + esc(p.id) + '">' +
          '<a class="mu-play" href="' + esc(p.uri) + '" data-level="' + level + '" aria-label="Play ' + esc(p.title) + '"><span class="mu-disc">' + playSvg + '</span>' +
          '<span class="mu-name">' + esc(p.title) + '</span>' + (p.made ? '<span class="mu-made" title="Made for you">' + sparkSvg + '</span>' : '') + '</a>' +
          '<button class="mu-x" data-act="remove" data-level="' + level + '" data-id="' + esc(p.id) + '" aria-label="Remove ' + esc(p.title) + '">' + xSvg + '</button></li>').join('') + '</ul>';
      }
      if (soundAdd && soundAdd.level === level) h += addHtml(level, fx.form === 'add:' + level);
      else if (soundMake && soundMake.level === level) h += makeHtml(level, list, fx.form === 'make:' + level);
      else {
        const chips = (list.length < SOUND_MAX ? '<button class="mu-chip" data-act="add" data-level="' + level + '">' + plusSvg + 'Add link</button>' : '') +
          (canMakeNow() ? '<button class="mu-chip" data-act="make" data-level="' + level + '">' + sparkSvg + 'Make new playlist</button>' : '');
        if (chips) h += '<div class="mu-acts">' + chips + '</div>';
      }
      h += '</section>';
    }
    if (spotify.connected) h += '<button class="mu-foot" data-act="disconnect">Disconnect Spotify</button>';
    $('soundBody').innerHTML = h;
    $('soundBody').classList.toggle('stagger', !!fx.stagger && !M.reduced);
  }
  function addHtml(level, enter) {
    const a = soundAdd;
    return '<div class="mu-form' + (enter ? ' enter' : '') + '">' +
      '<input id="soundUrl" class="sound-link" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Spotify playlist link" placeholder="Paste a Spotify playlist link" value="' + esc(a.url) + '">' +
      (a.needName ? '<input id="soundName" type="text" maxlength="60" autocomplete="off" aria-label="Name" placeholder="Name it" value="' + esc(a.title) + '">' : '') +
      (a.err ? '<p class="mu-err" role="alert">' + esc(a.err) + '</p>' : a.title && !a.needName ? '<p class="mu-found" aria-live="polite">' + playSvg + esc(a.title) + '</p>' : '') +
      mineHtml(level) +
      '<div class="mu-btns"><button class="mu-cancel" data-act="cancel">Cancel</button><button class="mu-go" data-act="save"' + (a.busy ? ' disabled' : '') + '>Add</button></div></div>';
  }
  // With Spotify connected: his own playlists to pick from, the ones already on this level left out.
  function mineHtml(level) {
    if (!spotify.connected || !mine) return '';
    const have = new Set((sound[level] || []).map((p) => p.uri));
    const rows = mine.filter((p) => !have.has(p.uri));
    if (!rows.length) return '';
    return '<ul class="sp-list" aria-label="Your playlists">' +
      rows.map((p) => '<li><button data-act="pick" data-url="' + esc(p.url) + '" data-title="' + esc(p.title) + '"><span class="sp-t">' + esc(p.title) + '</span>' +
        (p.count != null ? '<small>' + p.count + '</small>' : '') + '</button></li>').join('') + '</ul>';
  }
  /* The make form: a few words, optional. A full level names the one that makes room (as the hub
   * does: the last one made for him, else the last); it stays in his Spotify. */
  function makeHtml(level, list, enter) {
    const m = soundMake;
    if (m.busy) {
      return '<div class="mu-form mu-making' + (enter ? ' enter' : '') + '" role="status"><span class="mu-eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>' +
        '<span>Making your ' + LNAME[level] + ' playlist</span></div>';
    }
    let goes = null;
    if (list.length >= SOUND_MAX) {
      for (let i = list.length - 1; i >= 0 && !goes; i--) if (list[i].made) goes = list[i];
      goes = goes || list[list.length - 1];
    }
    return '<div class="mu-form' + (enter ? ' enter' : '') + '">' +
      '<input id="soundWords" type="text" maxlength="80" autocomplete="off" enterkeyhint="go" aria-label="Your mood, in a few words (optional)" placeholder="Your mood, in a few words" value="' + esc(m.words) + '">' +
      (m.err ? '<p class="mu-err" role="alert">' + esc(m.err) + '</p>' : goes ? '<p class="mu-hint">Replaces ' + esc(goes.title) + '</p>' : '') +
      '<div class="mu-btns"><button class="mu-cancel" data-act="make-cancel">Cancel</button><button class="mu-go" data-act="make-go">' + sparkSvg + 'Make</button></div></div>';
  }
  // Drawn again with the focus and caret where they were.
  function renderSoundKeep() {
    const id = document.activeElement && document.activeElement.id;
    const el = id && $(id);
    const pos = el && el.selectionStart;
    renderSound();
    const back = id && $(id);
    if (back && $('soundBody').contains(back)) { back.focus({ preventScroll: true }); try { back.setSelectionRange(pos, pos); } catch (e) { /* url inputs have none */ } }
  }
  function newAdd(level) { peekFor = ''; return { level, url: '', title: '', needName: false, err: '', busy: false }; }
  function openSound() {
    if (OFF.has('music')) return;
    soundAdd = null;
    if (!soundMake || !soundMake.busy) soundMake = null;
    soundFx = { stagger: true };
    renderSound();
    openSheet($('sound'), undefined, document.activeElement);
    loadSound();
    loadSpotify();
  }
  function closeSound() { if ($('sound').hidden) return; soundAdd = null; if (soundMake && !soundMake.busy) soundMake = null; closeSheet($('sound')); }
  // A chip opens its form in place: the chip row gives way to the form, which settles in.
  function openForm(kind, level) {
    if (kind === 'add') { soundAdd = newAdd(level); if (!soundMake || !soundMake.busy) soundMake = null; }
    else { soundAdd = null; soundMake = { level, words: '', busy: false, err: '' }; }
    soundFx = { form: kind + ':' + level };
    renderSound();
    $(kind === 'add' ? 'soundUrl' : 'soundWords').focus({ preventScroll: true });
    if (kind === 'add' && !mine) loadMine();
  }
  function closeForm(focusSel) {
    soundAdd = null;
    if (soundMake && !soundMake.busy) soundMake = null;
    renderSound();
    ($('soundBody').querySelector(focusSel) || $('soundClose')).focus({ preventScroll: true });
  }

  // A link is read as soon as it is pasted or typed in full: the name comes back from Spotify.
  async function peekLink() {
    const a = soundAdd;
    if (!a || !a.url.trim() || a.url === peekFor) return;
    peekFor = a.url;
    if (!navigator.onLine) { a.err = 'Needs a connection.'; return renderSoundKeep(); }
    try {
      const d = await soundPost('peek', { url: a.url });
      if (soundAdd !== a || a.url !== peekFor) return;
      a.err = '';
      a.title = d.title || '';
      a.needName = !d.title;
    } catch (e) {
      if (soundAdd !== a || a.url !== peekFor) return;
      a.err = e.message && !/^status/.test(e.message) ? e.message : 'Could not read that link.';
    }
    renderSoundKeep();
  }
  async function saveSound() {
    const a = soundAdd;
    if (!a || a.busy) return;
    if (!a.url.trim()) { a.err = 'Paste a Spotify playlist link.'; return renderSoundKeep(); }
    if (!navigator.onLine) { a.err = 'Needs a connection.'; return renderSoundKeep(); }
    a.busy = true;
    a.err = '';
    renderSoundKeep();
    try {
      const d = await soundPost('add', { level: a.level, url: a.url, title: a.title });
      soundAdd = null;
      soundFx = { fresh: d.added.id };
      takeLists(d.lists);
      say('Added ' + d.added.title + ' to ' + LNAME[a.level]);
      ($('soundBody').querySelector('[data-act="add"][data-level="' + a.level + '"]') || $('soundClose')).focus({ preventScroll: true });
    } catch (e) {
      a.busy = false;
      a.err = e.message && !/^status/.test(e.message) ? e.message : 'Could not add it. Try again.';
      renderSoundKeep();
    }
  }
  async function makeMix() {
    const m = soundMake;
    if (!m || m.busy) return;
    if (!navigator.onLine) { m.err = 'Needs a connection.'; return renderSoundKeep(); }
    m.busy = true;
    m.err = '';
    renderSound();
    $('soundClose').focus({ preventScroll: true }); // the form has gone; the sheet may be closed meanwhile
    try {
      const r = await hub(API + '/api/spotify/' + code + '/make', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ level: m.level, words: m.words }) }, CLAUDE_WAIT);
      const d = await r.json().catch(() => null);
      if (!r.ok || !d || d.error) {
        if (d && d.reconnect) loadSpotify();
        throw new Error((d && d.error) || 'Could not make it. Try again.');
      }
      if (soundMake === m) soundMake = null;
      const fresh = (d.lists[m.level] || []).find((p) => p.uri === d.uri);
      soundFx = { fresh: fresh && fresh.id };
      takeLists(d.lists);
      say('Made ' + d.title + ': ' + d.songs + (d.fresh === d.songs ? ' new songs' : ' songs' + (d.fresh ? ', ' + d.fresh + ' new to you' : '')));
      if (!$('sound').hidden) ($('soundBody').querySelector('.mu-row.fresh .mu-play') || $('soundClose')).focus({ preventScroll: true });
    } catch (e) {
      m.busy = false;
      // A dropped connection: the hub carries on, so the new one may turn up in the lists.
      const lost = e instanceof TypeError;
      m.err = lost ? 'Lost the connection. If it was made, it shows up here in a minute.' : e.message;
      if (lost) setTimeout(loadSound, 45000);
      if (soundMake === m && !$('sound').hidden) renderSoundKeep();
    }
  }
  // A removed row folds away first, then the list is drawn without it.
  function fold(row) {
    if (!row || M.reduced) return Promise.resolve();
    row.style.height = row.offsetHeight + 'px';
    return row.animate([{ height: row.offsetHeight + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: M.exit, easing: M.ease, fill: 'forwards' }).finished.catch(() => {});
  }

  const FULL_LINK = /spotify(\.link\/\S+|\.com\/\S*playlist\/[A-Za-z0-9]{22}|:playlist:[A-Za-z0-9]{22})/;
  $('soundBody').addEventListener('input', (e) => {
    if (e.target.id === 'soundWords' && soundMake) soundMake.words = e.target.value;
    if (!soundAdd) return;
    if (e.target.id === 'soundUrl') {
      soundAdd.url = e.target.value;
      if (FULL_LINK.test(soundAdd.url)) peekLink();
    }
    if (e.target.id === 'soundName') soundAdd.title = e.target.value;
  });
  $('soundBody').addEventListener('change', (e) => { if (e.target.id === 'soundUrl') peekLink(); });
  $('soundBody').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.target.id === 'soundUrl' || e.target.id === 'soundName')) { e.preventDefault(); saveSound(); }
    if (e.key === 'Enter' && e.target.id === 'soundWords') { e.preventDefault(); makeMix(); }
  });
  $('soundBody').addEventListener('click', async (e) => {
    // A playlist row plays it: the link opens Spotify, the hub hears of it, the sheet steps aside.
    const play = e.target.closest('a.mu-play');
    if (play) {
      startSpotify(play.getAttribute('href'));
      soundPost('played', { level: play.dataset.level, from: 'dial', source: 'todo' }).catch(() => {});
      setTimeout(() => takeOffer(null), 0);
      play.closest('.mu-row').classList.add('playing');
      setTimeout(closeSound, M.reduced ? 0 : 260);
      return;
    }
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'make') {
      if (soundMake && soundMake.busy) { toast('One is being made. Give it half a minute.'); return; }
      openForm('make', b.dataset.level);
    } else if (act === 'add') {
      openForm('add', b.dataset.level);
    } else if (act === 'make-go') {
      makeMix();
    } else if (act === 'make-cancel') {
      const level = soundMake && soundMake.level;
      closeForm('[data-act="make"][data-level="' + level + '"]');
    } else if (act === 'cancel') {
      const level = soundAdd && soundAdd.level;
      closeForm('[data-act="add"][data-level="' + level + '"]');
    } else if (act === 'pick' && soundAdd) {
      soundAdd.url = b.dataset.url;
      soundAdd.title = b.dataset.title;
      soundAdd.needName = false;
      soundAdd.err = '';
      peekFor = soundAdd.url; // nothing to read: Spotify gave the name
      renderSound();
      $('soundBody').querySelector('[data-act="save"]').focus({ preventScroll: true });
    } else if (act === 'save') {
      saveSound();
    } else if (act === 'disconnect') {
      if (!navigator.onLine) { toast('Disconnecting needs a connection.'); return; }
      try {
        const r = await hub(API + '/api/spotify/' + code + '/disconnect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (!r.ok) throw new Error('status ' + r.status);
        spotify = { configured: true, connected: false, canMake: false, known: true };
        store.set('todo.spotify', spotify);
        mine = null;
        soundAdd = null;
        renderSound();
        renderEnergy();
        say('Spotify disconnected');
        $('soundClose').focus({ preventScroll: true });
      } catch (err) {
        toast('Could not disconnect. Try again.');
      }
    } else if (act === 'remove' && !soundBusy) {
      if (!navigator.onLine) { toast('Removing needs a connection.'); return; }
      soundBusy = true;
      try {
        const name = (sound[b.dataset.level].find((p) => p.id === b.dataset.id) || {}).title || '';
        const d = await soundPost('remove', { level: b.dataset.level, id: b.dataset.id });
        await fold(b.closest('.mu-row'));
        takeLists(d.lists);
        say('Removed ' + name);
        $('soundClose').focus({ preventScroll: true });
      } catch (err) {
        toast('Could not remove it. Try again.');
      }
      soundBusy = false;
    }
  });
  $('musicBtn').addEventListener('click', openSound);
  $('soundClose').addEventListener('click', closeSound);
  $('sound').querySelector('.scrim').addEventListener('click', closeSound);

  /* ---------- Archive ----------
   * Archive (Paul, 2026-10-22; Phase 5, plain on purpose): a task passed on 5 times (Not this one, or
   * moved out of Today) gets a line at the top of Today: Do it now (the Dread meter's start), Hand off
   * (the Waiting sheet, handoff), Archive (in place, with an optional note) or Later (back after the
   * next skip). The hub counts and keeps the archive (worker/src/archive.js); the ledger opens from
   * Done, with Restore (back in Soon). Every write needs a connection. */
  let fateBusy = false;
  async function fatePost(sub, body) {
    const r = await hub(API + '/api/archive/' + code + '/' + sub, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ source: 'todo' }, body)) });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d) throw new Error((d && d.error) || 'status ' + r.status);
    return d;
  }
  async function loadFate() {
    if (!navigator.onLine || OFF.has('archive')) return;
    try {
      const r = await hub(API + '/api/archive/' + code, { cache: 'no-store' });
      if (!r.ok) return;
      const d = await r.json();
      fate = { due: Array.isArray(d.due) ? d.due : [], archived: d.archived || 0 };
      store.set('todo.fate', fate);
      renderFate();
    } catch (e) { /* the last known line stays */ }
  }
  // The first due task that is still open here and not running on the Dread meter.
  const fateNow = () => fate.due.find((f) => items[f.task] && !items[f.task].done && !(run && run.task === f.task)) || null;
  function renderFate() {
    const f = fateNow();
    const on = !!f && view === 'list' && ui.section === 'today' && loaded && !OFF.has('archive');
    $('fate').hidden = !on;
    $('archivedBtn').hidden = !fate.archived || OFF.has('archive');
    $('archivedBtn').textContent = 'Archived (' + fate.archived + ')';
    if (!on) { $('fateNote').hidden = true; $('fateAsk').hidden = false; return; }
    const name = nameParts(items[f.task]).name;
    if ($('fate').dataset.task !== f.task) { $('fateNote').hidden = true; $('fateAsk').hidden = false; $('fateNoteIn').value = ''; }
    $('fate').dataset.task = f.task;
    $('fateWhy').textContent = f.skips + '×';
    $('fateWhy').setAttribute('title', 'Passed on ' + f.skips + ' times');
    $('fateWhy').setAttribute('aria-label', 'passed on ' + f.skips + ' times');
    $('fateName').textContent = name;
    $('fateNoteHead').textContent = 'Archive “' + name + '”';
  }
  const fateTask = () => $('fate').dataset.task;
  $('fateDo').addEventListener('click', () => { const id = fateTask(); if (items[id]) startFor(id, $('fateDo')); });
  $('fateHand').addEventListener('click', () => { const id = fateTask(); if (items[id]) openWait(id, true); });
  $('fateArch').addEventListener('click', () => {
    $('fateAsk').hidden = true;
    $('fateNote').hidden = false;
    $('fateErr').hidden = true;
    $('fateNoteIn').focus();
  });
  $('fateArchNo').addEventListener('click', () => { $('fateNote').hidden = true; $('fateAsk').hidden = false; $('fateArch').focus(); });
  $('fateNoteIn').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('fateArchGo').click(); }
    if (e.key === 'Escape') { e.preventDefault(); $('fateArchNo').click(); }
  });
  $('fateLater').addEventListener('click', async () => {
    const id = fateTask();
    if (!navigator.onLine) { toast('Needs a connection.'); return; }
    fate.due = fate.due.filter((f) => f.task !== id);
    renderFate();
    try { await fatePost('later', { task: id }); say('Later'); } catch (e) { loadFate(); }
  });
  $('fateArchGo').addEventListener('click', async () => {
    const id = fateTask();
    if (fateBusy || !items[id]) return;
    const err = (t) => { $('fateErr').textContent = t; $('fateErr').hidden = false; };
    if (!navigator.onLine) return err('Needs a connection. Nothing was lost.');
    fateBusy = true;
    try {
      await flush(); // the latest edit of it reaches the hub first
      await fatePost('archive', { task: id, note: cleanText($('fateNoteIn').value || '') || '' });
      fate.due = fate.due.filter((f) => f.task !== id);
      fate.archived++;
      $('fateNoteIn').value = '';
      await poll();
      renderFate();
      toast('Archived. It is under Done, Archived.', () => restoreTask(id), id);
    } catch (e) {
      err('Could not archive it. Try again.');
    } finally {
      fateBusy = false;
    }
  });

  // The ledger, newest first.
  const dayOfMs = (ms) => { const d = new Date(ms); return d.getDate() + ' ' + MONTHS[d.getMonth()]; };
  async function renderArchived() {
    $('archivedRows').innerHTML = '<li class="ledger-empty">Loading…</li>';
    try {
      const r = await hub(API + '/api/archive/' + code + '/list', { cache: 'no-store' });
      const d = await r.json();
      const rows = Array.isArray(d.items) ? d.items : [];
      if (!rows.length) { $('archivedRows').innerHTML = '<li class="ledger-empty">Nothing archived.</li>'; return; }
      $('archivedRows').innerHTML = rows.map((a) =>
        '<li data-task="' + esc(a.task) + '"><div class="ledger-top"><span>' + esc(a.name) + '</span><span>' + (a.added ? dayOfMs(a.added) : '–') + '</span>' +
        '<span>' + dayOfMs(Date.parse(a.archived)) + '</span><span>' + a.skips + '</span></div>' +
        '<div class="ledger-foot"><span>' + esc(a.note || '') + '</span><button data-act="restore" aria-label="Restore ' + esc(a.name) + '">Restore</button></div></li>').join('');
    } catch (e) {
      $('archivedRows').innerHTML = '<li class="ledger-empty">Needs a connection.</li>';
    }
  }
  async function restoreTask(id) {
    if (!navigator.onLine) { toast('Needs a connection.'); return false; }
    try {
      await fatePost('restore', { task: id });
      await poll();
      loadFate();
      toast('Back in Soon.');
      return true;
    } catch (e) {
      toast('Could not restore it. Try again.');
      return false;
    }
  }
  function openArchived() {
    if (OFF.has('archive')) return;
    renderArchived();
    openSheet($('archived'), 0, $('archivedBtn'));
    $('archivedClose').focus({ preventScroll: true });
  }
  $('archivedBtn').addEventListener('click', openArchived);
  $('archivedClose').addEventListener('click', () => closeSheet($('archived')));
  $('archived').querySelector('.scrim').addEventListener('click', () => closeSheet($('archived')));
  $('archivedRows').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act="restore"]');
    const li = b && b.closest('[data-task]');
    if (!li) return;
    b.disabled = true;
    if (await restoreTask(li.dataset.task)) renderArchived(); else b.disabled = false;
  });

  /* ---------- Waiting ----------
   * Waiting on (Paul, 2026-10-21): something sent, waiting to hear back. The hub holds the list
   * (worker/src/waiting.js) and puts a "Chase ..." task in Today on its day. Here: "Sent, now waiting"
   * in the edit sheet (ticks the task off), a line on Soon that opens the list (They answered,
   * Snooze), and "did they answer?" when a chase task is ticked. Every write needs a connection. */
  let pollCount = 0;
  const CHANNEL = { email: 'Email', phone: 'Phone', letter: 'Letter', 'in-person': 'In person' };
  async function loadWaiting() {
    if (!navigator.onLine) return;
    try {
      const r = await hub(API + '/api/waiting/' + code, { cache: 'no-store' });
      if (!r.ok) return;
      const d = await r.json();
      if (!Array.isArray(d.items)) return;
      waiting = { items: d.items, open: d.open, due: d.due, names: d.names || [] };
      store.set('todo.waiting', waiting);
      render(); // Today's chase rows read it
      maybeForce();
    } catch (e) { /* the last copy stays */ }
  }
  async function waitPost(path, body) {
    const r = await hub(API + '/api/waiting/' + code + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ source: 'todo' }, body)) });
    const d = await r.json().catch(() => null);
    if (!r.ok) throw new Error((d && d.error) || 'status ' + r.status);
    return d;
  }
  // Snooze 3 d on a chase in Today: the Waiting on list's snooze. The hub takes the chase task off
  // and chases again in 3 days; the row leaves with the next read.
  async function snoozeChase(b) {
    if (!navigator.onLine) { toast('Needs a connection.'); return; }
    b.disabled = true;
    try {
      await waitPost('/' + b.dataset.snooze, { action: 'snooze', days: SNOOZE_DAYS });
      toast('Snoozed ' + SNOOZE_DAYS + ' days.');
      poll();
    } catch (e) {
      toast('Could not save that. Try again.');
      b.disabled = false;
    }
    loadWaiting();
  }
  function renderWaitLine() {
    const on = view === 'list' && ui.section === 'soon' && loaded && waiting.open > 0;
    $('waitLine').hidden = !on;
    if (on) $('waitLine').textContent = 'Waiting on ' + waiting.open + (waiting.due ? ' · ' + waiting.due + (waiting.due === 1 ? ' chase due' : ' chases due') : '');
  }

  // The form: from a task (edit sheet) or on its own (the list's Add).
  let waitTask = null; // the task it came from, or null
  let waitHandoff = false; // opened from the Archive line: the task goes to someone else
  let waitBusy = false;
  function pickIn(group, v) {
    for (const b of $(group).querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.v === v));
  }
  const picked = (group) => { const b = $(group).querySelector('[aria-checked="true"]'); return b ? b.dataset.v : null; };
  function openWait(taskId, handoff = false) {
    const it = taskId ? items[taskId] : null;
    waitTask = it ? it.id : null;
    waitHandoff = !!(it && handoff);
    $('waitHead').textContent = waitHandoff ? 'Hand it off' : 'Sent, now waiting';
    $('waitHowHead').textContent = waitHandoff ? 'How I told them' : 'How I sent it';
    $('waitFrom').hidden = !it;
    if (it) $('waitFrom').textContent = 'From the task: ' + nameParts(it).name;
    $('waitWho').value = '';
    $('waitWhat').value = it ? nameParts(it).name : '';
    pickIn('waitHow', 'email');
    pickIn('waitAfter', '7');
    pickIn('waitFor', 'me');
    $('waitForName').hidden = true;
    $('waitForName').value = '';
    $('waitErr').hidden = true;
    $('waitNames').innerHTML = waiting.names.map((n) => '<button type="button" data-name="' + esc(n) + '">' + esc(n) + '</button>').join('');
    $('waitSave').textContent = waitHandoff ? 'Hand it off' : it ? 'Done, now waiting' : 'Add';
    openSheet($('wait'), undefined, null);
    if (desk.matches) $('waitWho').focus();
    else $('waitCancel').focus({ preventScroll: true });
  }
  function closeWait(after) { waitTask = null; closeSheet($('wait'), after); }
  for (const g of ['waitHow', 'waitAfter', 'waitFor']) {
    $(g).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      pickIn(g, b.dataset.v);
      if (g === 'waitFor') { $('waitForName').hidden = b.dataset.v !== 'else'; if (b.dataset.v === 'else') $('waitForName').focus(); }
    });
  }
  $('waitNames').addEventListener('click', (e) => { const b = e.target.closest('button[data-name]'); if (b) { $('waitWho').value = b.dataset.name; $('waitErr').hidden = true; $('waitWhat').focus(); } });
  $('wait').addEventListener('input', () => { $('waitErr').hidden = true; }); // a fix clears the note
  $('waitCancel').addEventListener('click', () => closeWait());
  $('wait').querySelector('.scrim').addEventListener('click', () => closeWait());
  $('waitSave').addEventListener('click', async () => {
    if (waitBusy) return;
    const who = cleanText($('waitWho').value).slice(0, 60);
    const what = cleanText($('waitWhat').value).slice(0, 160);
    const err = (t) => { $('waitErr').textContent = t; $('waitErr').hidden = false; };
    if (!who) return err('Who are you waiting on?');
    if (!what) return err('What is it about?');
    const forElse = picked('waitFor') === 'else';
    const forWhom = forElse ? cleanText($('waitForName').value).slice(0, 40) : '';
    if (forElse && !forWhom) return err('Who is it for?');
    if (!navigator.onLine) return err('Needs a connection. Nothing was lost; try again when you are back online.');
    waitBusy = true;
    $('waitSave').disabled = true;
    const task = waitTask;
    try {
      await waitPost('', { who, what, channel: picked('waitHow'), chaseDays: Number(picked('waitAfter')), ...(forWhom ? { forWhom } : {}), ...(task ? { sourceItem: task } : {}), ...(waitHandoff ? { handoff: true } : {}) });
      closeWait(() => { if (task && items[task] && !items[task].done) markDone(task); else toast('Waiting on ' + who + '.'); });
      loadWaiting();
      if (waitHandoff) loadFate();
    } catch (e) {
      err(String(e.message) === 'that task already has one' ? 'This task is already waiting.' : 'Could not save: ' + e.message);
    } finally {
      waitBusy = false;
      $('waitSave').disabled = false;
    }
  });
  $('editWait').addEventListener('click', () => {
    const id = editId;
    if (id) closeEdit(() => openWait(id));
  });

  /* The list as a stack (Paul, 2026-11-04): chases due first, then the oldest; swipe right when
   * they answered, left to snooze 3 days. The hub hears a swipe 5 seconds later, or at the next
   * swipe or on close, so Undo can take the last one back. With FORCE_WAIT or more chases due,
   * it opens by itself with those and only lets go when each has been swiped. */
  const FORCE_WAIT = 3;
  let waitForced = false;
  let waitPending = null; // { id, body, timer }: the last swipe, not yet told to the hub
  const waitMeta = (w) => [w.forWhom ? 'For ' + esc(w.forWhom) : '', CHANNEL[w.channel], 'since ' + shortDay(w.since), w.chases ? (w.chases === 1 ? 'chased once' : 'chased ' + w.chases + ' times') : '', w.chaseDue ? '<b class="wr-due">Chase due</b>' : 'chase on ' + shortDay(w.nextChase)].filter(Boolean).join(' · ');
  const waitStack = swipeStack({
    stage: $('waitStage'),
    dirs: { left: 'normal', right: 'drained' },
    card: (w) => '<span class="sc-name"><b>' + esc(w.who) + '</b> about ' + esc(w.what) + '</span><span class="sc-meta">' + waitMeta(w) + '</span>',
    commit(w, d) {
      flushWait();
      const body = d === 'right' ? { action: 'resolve' } : { action: 'snooze', days: SNOOZE_DAYS };
      waitPending = { id: w.id, body, timer: setTimeout(flushWait, 5000) };
      say(d === 'right' ? 'Done waiting on ' + w.who : 'Snoozed ' + w.who + ' for ' + SNOOZE_DAYS + ' days');
      return () => { if (waitPending && waitPending.id === w.id) { clearTimeout(waitPending.timer); waitPending = null; } };
    },
    onChange(left, undoable) {
      rollTo($('waitLeft'), String(left));
      $('waitUndo').disabled = !undoable || !waitPending;
      $('waitDone').hidden = !!left;
      $('waitDoneText').textContent = undoable ? 'Nothing to chase' : 'Nothing you are waiting on';
      $('waitBtns').hidden = !left;
    },
    onEmpty() {
      waitForced = false;
      paintWaitHead();
      if (waitStackForcedClose) setTimeout(() => { if (!$('waitList').hidden && !waitStack.size()) closeWaitList(); }, 900);
    },
  });
  let waitStackForcedClose = false;
  async function flushWait() {
    const p = waitPending;
    if (!p) return;
    waitPending = null;
    clearTimeout(p.timer);
    waitStack.forget();
    try {
      await waitPost('/' + p.id, p.body);
      poll();
    } catch (e) {
      toast('Could not save that. Try again.');
    }
    loadWaiting();
  }
  function paintWaitHead() {
    $('waitListClose').hidden = waitForced;
    $('waitAdd').hidden = waitForced;
    $('waitListHead').textContent = waitForced ? 'Chase these first' : 'Waiting on';
  }
  function openWaitList(forced) {
    const list = waiting.items.filter((w) => forced !== true || w.chaseDue)
      .sort((a, b) => (Number(!!b.chaseDue) - Number(!!a.chaseDue)) || (a.since < b.since ? -1 : a.since > b.since ? 1 : 0));
    waitForced = forced === true && list.length > 0;
    waitStackForcedClose = waitForced;
    waitStack.load(list);
    paintWaitHead();
    openSheet($('waitList'), 0, waitForced ? null : $('waitLine'), waitForced);
    $('waitStage').focus({ preventScroll: true });
  }
  function closeWaitList(after) {
    if (waitForced) return;
    flushWait();
    closeSheet($('waitList'), after);
  }
  $('waitLine').addEventListener('click', () => openWaitList(false));
  $('waitListClose').addEventListener('click', () => closeWaitList());
  $('waitList').querySelector('.scrim').addEventListener('click', () => closeWaitList());
  $('waitAdd').addEventListener('click', () => closeWaitList(() => openWait(null)));
  $('waitUndo').addEventListener('click', () => waitStack.undo());
  $('waitBtns').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-dir]');
    if (!b) return;
    if (!navigator.onLine) { toast('Needs a connection.'); return; }
    waitStack.fly(b.dataset.dir, 0.6);
  });

  // A chase task ticked: did they answer? Yes resolves the item, Still waiting chases again a gap later.
  let ansItem = null;
  async function askAnswered(task) {
    if (!waiting.items.some((x) => x.id === task.waiting)) await loadWaiting(); // made since the last read
    const w = waiting.items.find((x) => x.id === task.waiting);
    const name = w ? w.who : '';
    ansItem = { id: task.waiting, gap: w ? w.chaseDays : null };
    $('ansMeta').textContent = w ? 'Chased. Waiting since ' + shortDay(w.since) + ', ' + (CHANNEL[w.channel] || '').toLowerCase() : 'Chased';
    $('ansQ').textContent = w ? 'Did ' + name + ' answer about ' + w.what + '?' : 'Did they answer?';
    $('ansStill').textContent = 'Still waiting, chase again' + (ansItem.gap ? ' in ' + ansItem.gap + ' days' : '');
    const open = () => { openSheet($('answered'), 0, null, true); $('ansYes').focus({ preventScroll: true }); };
    if (modals.size) setTimeout(open, 400); else open();
  }
  function closeAnswered() { ansItem = null; closeSheet($('answered')); }
  async function answer(action) {
    const a = ansItem;
    if (!a) return;
    closeAnswered();
    try {
      await waitPost('/' + a.id, { action });
      toast(action === 'resolve' ? 'Done waiting.' : 'Chase again later.');
      loadWaiting();
    } catch (e) {
      toast(navigator.onLine ? 'Could not save that. Use the Waiting on list on Soon.' : 'Needs a connection. Use the Waiting on list on Soon later.');
    }
  }
  $('ansYes').addEventListener('click', () => answer('resolve'));
  $('ansStill').addEventListener('click', () => answer('still'));
  $('ansLater').addEventListener('click', closeAnswered);
  $('answered').querySelector('.scrim').addEventListener('click', closeAnswered);

  /* ---------- Keyboard (desktop) ---------- */
  function rows() { return Array.from(list.querySelectorAll(view === 'done' ? '.drow' : '.row:not(.skeleton)')); }
  const isField = (el) => !!el && (/^(input|textarea|select)$/i.test(el.tagName || '') || el.isContentEditable);
  // A sheet or the confirm on its way out takes no more keys, so N works right after Escape.
  const shown = (wrap) => !wrap.hidden && !closingSheets.has(wrap.querySelector('.sheet'));
  document.addEventListener('keydown', (e) => {
    // Ctrl/Cmd+Z is the toast's Undo, only while the toast shows and never in a field.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key || '').toLowerCase() === 'z') {
      if (!isField(e.target) && toastOn && undoFn && !modals.size) { e.preventDefault(); undo(); }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Escape') {
      if (!confirmWrap.hidden) { closeConfirm(); return; }
      if (menuOn) { closeMenu(); return; }
      if (!$('edit').hidden) { closeEdit(); return; }
      if (!$('card').hidden) { closeCard(); return; }
      if (!$('apply').hidden) { closeApply(); return; }
      if (!$('ask').hidden) { closeAsk(); return; }
      if (!$('pick').hidden) { closePick(); return; }
      if (!$('sort').hidden) { closeSort(); return; }
      if (!$('sound').hidden) { closeSound(); return; }
      if (!$('answered').hidden) { closeAnswered(); return; }
      if (!$('wait').hidden) { closeWait(); return; }
      if (!$('waitList').hidden) { closeWaitList(); return; }
      if (!$('capture').hidden) { closeCapture(); return; }
      closeReveal();
      return;
    }
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || shown($('edit')) || shown($('card')) || shown($('apply')) || shown($('ask')) || shown($('pick')) || shown($('sort')) || shown($('sound')) || shown($('wait')) || shown($('waitList')) || shown($('answered')) || shown($('capture')) || (!confirmWrap.hidden && !confirmClosing)) return;
    if (menuOn) {
      const bs = Array.from(menu.querySelectorAll('button.sec'));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const i = bs.indexOf(document.activeElement);
        bs[(i + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length].focus();
        e.preventDefault();
      } else if (e.key === 'Home' || e.key === 'End') {
        bs[e.key === 'Home' ? 0 : bs.length - 1].focus();
        e.preventDefault();
      } else if (e.key === '1' || e.key === '2' || e.key === '3') {
        e.preventDefault();
        const b = bs[Number(e.key) - 1];
        if (b && !b.hasAttribute('aria-current')) b.click();
      } else if (e.key === 'Tab') {
        closeMenu(); // focus goes back to the opener, and Tab moves on from there
      }
      return;
    }
    const k = e.key;
    if (k === 'n' || k === 'N') { e.preventDefault(); openAdd(); return; }
    if (k === '1' || k === '2' || k === '3') {
      const s = SECTIONS[Number(k) - 1];
      if (placeShown(s)) { setSection(s); say(LABEL[s]); }
      return;
    }
    if (k === '4') { setSection(desk.matches ? LANES[0] : 'lanes'); say(LABEL[ui.section]); return; }
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      const rs = rows();
      if (!rs.length) return;
      e.preventDefault();
      const cur = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.row, .drow') : null;
      let i = rs.indexOf(cur);
      i = i < 0 ? (k === 'ArrowDown' ? 0 : rs.length - 1) : Math.max(0, Math.min(rs.length - 1, i + (k === 'ArrowDown' ? 1 : -1)));
      focusRow(rs[i]);
      rs[i].scrollIntoView({ block: 'nearest' });
      return;
    }
    const focused = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.row, .drow') : null;
    if (!focused) return;
    if (view === 'done' && (k === 'Enter' || k === ' ')) { e.preventDefault(); reopenRow(focused); return; }
    if ((k === 'm' || k === 'M') && view === 'list') {
      e.preventDefault();
      openMenu(focused, desk.matches ? focused.querySelector('.move-btn') : null);
      if (menuOn) menuOpener = e.target; // Escape goes back to where M was pressed
      return;
    }
    if (k === 'Enter' && e.target === focused) { e.preventDefault(); openTask(focused.dataset.id); return; }
    if (k === ' ' && e.target === focused) {
      e.preventDefault();
      completeRow(focused); // the render that removes it focuses the next row that stays
    }
  });

  /* ---------- Intake: a letter, a PDF or a photo becomes tasks ---------- */
  // The paper-clip (capture sheet on the phone, add row on the desktop) and a file dropped on the
  // list go to POST /api/intake. The Worker asks Claude for one record and writes the tasks into
  // the list itself; the next poll draws them. The pill under the title shows the wait, a toast
  // says what came of it. The last records stay on this device, so the edit sheet can show what the
  // letter said; on load the Worker's recent records are merged in once, for tasks read elsewhere.
  const INTAKE_KEY = 'todo.intake.' + code;
  const MAX_FILES = 10;
  const MAX_PDF = 15 * 1024 * 1024;
  const MAX_SIDE = 1600; // photos are shrunk on the phone before they go
  const KINDS = { letter: 'a letter', bill: 'a bill', contract: 'a contract', 'credit-report': 'a credit report', job: 'a job posting', note: 'your note', other: 'a document' };
  let recs = Array.isArray(store.get(INTAKE_KEY)) ? store.get(INTAKE_KEY) : [];
  const fileIn = $('fileIn');
  const readPill = $('reading');
  let readingN = 0;

  function pickFiles() { if (OFF.has('letters')) return; fileIn.value = ''; fileIn.click(); }
  fileIn.addEventListener('change', () => { if (fileIn.files.length) readFiles(Array.from(fileIn.files)); });
  $('capClip').addEventListener('click', pickFiles);
  $('inlineClip').addEventListener('click', pickFiles);

  const asBase64 = (file) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
  // A photo becomes a JPEG no wider than MAX_SIDE. Browsers draw it the right way up from its EXIF.
  function shrink(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * s));
        c.height = Math.max(1, Math.round(img.naturalHeight * s));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.85).split(',')[1] || null);
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
      img.src = url;
    });
  }

  async function readFiles(files) {
    if (view !== 'list') setSection(ui.section);
    if (!$('capture').hidden) closeCapture(); // what was typed is added; the pill tells the rest
    hideInline();
    if (!navigator.onLine) return toast('Needs a connection to read it.');
    if (files.length > MAX_FILES) return toast('At most ' + MAX_FILES + ' files at a time.');
    const out = [];
    for (const f of files) {
      const type = f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : '');
      if (type === 'application/pdf') {
        if (f.size > MAX_PDF) return toast(f.name + ' is too big. 15 MB at most.');
        out.push({ name: f.name, media_type: type, data: await asBase64(f) });
      } else if (/^image\//.test(type)) {
        const data = await shrink(f);
        if (!data) return toast('Could not open ' + f.name + '.');
        out.push({ name: f.name, media_type: 'image/jpeg', data });
      } else {
        return toast('Only photos and PDFs can be read.');
      }
    }
    if (out.length) sendIntake(out, files.length === 1 ? files[0].name : files.length + ' files');
  }

  const READ_ERRORS = {
    'api key refused': 'Reading is not set up on the server.',
    refused: 'Claude declined to read this one.',
    'too large': 'Too big. Try fewer pages.',
    'cut off': 'Too long to read in one go. Try fewer pages.',
  };
  async function sendIntake(files, label) {
    readingN++;
    readPill.querySelector('span').textContent = 'Reading ' + label;
    slotIn(readPill);
    say('Reading ' + label);
    try {
      const r = await hub(API + '/api/intake/' + code, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files }),
      }, CLAUDE_WAIT);
      const d = await r.json().catch(() => null);
      if (refused(r.status, d)) return showNoCode();
      if (r.status === 429) return toast('Busy. Try again in a minute.');
      if (!r.ok || !d) return toast((d && READ_ERRORS[d.error]) || 'Could not read it. Try again.');
      if (d.record) remember(d);
      if (d.duplicate) return toast('Already read' + (d.at ? ' ' + dayLabel(Date.parse(d.at)).toLowerCase() : '') + '.');
      if (d.refilled !== undefined) { await loadCards(); return toast(d.refilled ? 'Letter card filled in.' : 'Read again. Nothing new for the card.'); }
      if (d.card) loadCards();
      const rec = d.record || {};
      if (rec.readable === false) return toast('Could not read it. Try a sharper photo.');
      const tasks = Array.isArray(d.tasks) ? d.tasks : [];
      if (!tasks.length) return toast('Read. Nothing to do.');
      await poll(); // the Worker already wrote the tasks; draw them now rather than in ten seconds
      if (!tasks.every((t) => items[t.id])) setTimeout(poll, 1200); // a poll was already running
      const by = {};
      for (const t of tasks) by[t.section] = (by[t.section] || 0) + 1;
      const where = SECTIONS.filter((s) => by[s]).map((s) => LABEL[s] + ' ' + by[s]).join(', ');
      toast((tasks.length === 1 ? '1 task' : tasks.length + ' tasks') + ' from ' + (KINDS[rec.kind] || 'the document') + ': ' + where + '.');
    } catch (e) {
      toast(navigator.onLine ? 'Could not read it. Try again.' : 'Needs a connection to read it.');
    } finally {
      if (--readingN === 0) slotOut(readPill);
    }
  }

  // Keep what the edit sheet needs: the summary, a few quotes, which tasks it made.
  function remember(d) {
    const rec = d.record || {};
    const ids = Array.isArray(d.tasks) ? d.tasks.map((t) => t.id) : [];
    const entry = { id: d.id, at: d.at, kind: rec.kind, who: rec.who, summary: rec.summary || '', note: rec.note || null, quotes: (rec.quotes || []).slice(0, 4), tasks: ids };
    recs = [entry].concat(recs.filter((x) => x.id !== d.id)).slice(0, 40);
    store.set(INTAKE_KEY, recs);
  }
  const recOf = (taskId) => recs.find((x) => x.tasks.includes(taskId)) || null;
  function showFrom(it) {
    const box = $('editFrom');
    const rec = isIntake(it) ? recOf(it.id) : null;
    box.hidden = !rec;
    if (!rec) return;
    $('editFromKind').textContent = KINDS[rec.kind] || 'a document';
    $('editFromSummary').textContent = rec.summary + (rec.note ? ' ' + rec.note : '');
    $('editFromQuotes').innerHTML = rec.quotes.slice(0, 3).map((q) => '<li>' + esc(q) + '</li>').join('');
  }
  // Once per load: records made on another device.
  async function loadRecs() {
    try {
      const r = await hub(API + '/api/intake/' + code + '?limit=30', { cache: 'no-store' });
      const d = r.ok ? await r.json() : null;
      if (!d || !Array.isArray(d.items)) return;
      const have = new Set(recs.map((x) => x.id));
      for (const x of d.items) if (!have.has(x.id)) remember(x);
    } catch (e) { /* the edit sheet just shows less */ }
  }

  // Desktop: a file dragged over the list can be dropped on it. Rows dragged between sections
  // carry their own type and are not files.
  const mainEl = document.querySelector('main');
  const hasFiles = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
  // OFF letters: a dropped file is taken (so the tab does not open it) and nothing is read.
  mainEl.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); if (!OFF.has('letters')) mainEl.classList.add('drop-files'); } });
  mainEl.addEventListener('dragleave', (e) => { if (!mainEl.contains(e.relatedTarget)) mainEl.classList.remove('drop-files'); });
  mainEl.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    mainEl.classList.remove('drop-files');
    if (OFF.has('letters')) return;
    readFiles(Array.from(e.dataTransfer.files));
  });

  /* ---------- Life cycle ---------- */
  let pollTimer = 0;
  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => { newDay(); poll(); }, POLL);
  }
  // Past midnight the day labels and the Today empty state are drawn again. No task moves.
  let lastDay = new Date().toDateString();
  function newDay() {
    const d = new Date().toDateString();
    if (d === lastDay) return;
    lastDay = d;
    render();
  }
  document.addEventListener('visibilitychange', () => {
    closeReveal();
    if (document.hidden) {
      // A finger or the menu can not hold the list while the app is away.
      endGesture(null, true);
      closeMenu();
      clearInterval(pollTimer);
      if (st.queue.length) flush(true); // send before iOS freezes the page
    } else {
      newDay();
      poll();
      loadWaiting();
      loadSpotify(); // back from connecting Spotify, maybe
      startPolling();
    }
  });
  window.addEventListener('online', () => { flush(); poll(); });
  window.addEventListener('offline', () => setNet('offline'));
  $('retry').addEventListener('click', () => { rejectNote = false; flush(); poll(); });
  desk.addEventListener('change', () => { hideInline(true); render(); });

  computeView();
  render();
  // The seg thumb glides only after the first paint, so it never slides in on open.
  requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));
  if (!navigator.onLine) setNet('offline');
  poll();
  if (st.queue.length) scheduleFlush(300);
  startPolling();
  setTimeout(loadRecs, 1500); // after the list, never before it
  setTimeout(loadCards, 1600);
  setTimeout(loadWaiting, 1700);
  setTimeout(loadSound, 1800);
  setTimeout(loadSpotify, 1900);

  if ('serviceWorker' in navigator && (!isLocal || params.has('sw'))) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
