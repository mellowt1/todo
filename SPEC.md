# Simple to-do: SPEC

Status: approved by Paul on 23 Sept 2026. Built and live: the PWA at mellowt1.github.io/todo, synced through the paul-hub Worker (see README.md).

## Purpose
Replace the iOS Notes to-do page with the simplest possible list: capture in one tap, done with a swipe, three sections. It opens instantly, works offline and syncs when back online. Its Worker becomes shared infrastructure for the Morning Screen.

## User and devices
* Only Paul.
* iPhone: installed PWA from a home screen icon.
* Desktop: the same private link in a browser.

## Day one must dos
1. **Capture in one tap.** One always visible add button opens a text field with the keyboard up. The new task lands in the section on screen (Today by default).
2. **Swipe to done.** A swipe marks a task done and moves it to the done history. A tap on a done task reopens it.
3. **Move between sections.** Move a task to Today, Soon or Someday in one gesture or tap.

## Must nots
* No tags, no priorities. One exception (Paul, 2026-10-21, the Energy dial, `worker/src/energy.js`): a task may carry one energy level, wired, normal or drained, set in its edit sheet or on the Energy sorting screen. A guess (Tidy's, or the one-off Claude Haiku pass over old tasks) shows outlined and counts for nothing until Paul taps it. No minutes field (wait for the Dread meter). A second exception (Paul, 2026-10-21, in place of a numeric importance score): a task may be flagged "this week", from the edit sheet's switch or the row's move menu. Flagged tasks sit in a group on top of Soon (a small flag elsewhere); ticking one off takes the flag off; the Sunday reset on Morning lists the open ones to keep for next week or unflag, so nothing clears by itself. Morning shows "This week: N left" under Today.
* The dial on Today sets Paul's level for every app (the hub holds it for 4 hours; tapping it again clears it). Give me one picks one open task with that confirmed level: Today first, then Soon, never Someday; dated by date, then undated newest first; tasks for someone else last. Not this one goes to the next and is told to the hub as a skip; Surprise me picks at random within the level. Do this one moves a Soon pick into Today.
* Waiting on (Paul, 2026-10-21, `worker/src/waiting.js`): "Sent, now waiting" in the edit sheet ticks the task off and starts a wait (who, about, how it was sent, chase after 3, 7 or 14 days, for Paul or someone else). The hub holds the list; on the chase day it puts "Chase <who> about <what>" in Today (energy Drained), or "<Name>: Chase ..." in the Others lane for someone else, and a ticked "Apply..." task makes a wait with its first chase after 14 days. A line on Soon opens the list (They answered, Snooze 3 days / 1 week / 2 weeks, Add). Ticking a chase task asks whether they answered: yes closes the wait, still waiting chases again after the same gap. Answering a wait ticks its open chase task off. Nothing is ever sent to anyone.
* No accounts or login. Access is a private link with a code, like Runway.
* A task may carry one link, set only by the hub (`worker/src/hub.js`, 2026-10-12: a vacancy from the Defence digest becomes "Apply: ..." in Soon). The row shows a small icon that opens it; the app never edits links.
* No AI inside the list. The list itself stays dumb and fast. Intake (a Worker route, `worker/src/intake.js`, 2026-10-11) may feed it tasks read from a PDF, a photo or pasted text; in the app that is one paper-clip button and nothing more.
* Repeats (Paul, 2026-10-21; `worker/src/repeat.js`, app "Repeats"): the edit sheet's Repeat row sets Weekly, every 2 weeks or Monthly, with an optional end date. A repeating task needs a date (one with none starts today, shown as First date). Ticking it off brings in the next one on the schedule, missed ones skipped, with a fixed id so no device makes two; Undo takes both back; the series stops after its end date. The bins task comes from Den Haag's bin calendar instead: the hub keeps one open, the day before the next collection.
* Gym days (Paul, 2026-11-05; `worker/src/gym.js`): on a gym day Lift plans (its ticked weekdays), the hub puts "Gym: <routine due next> · <date>" in Today. A workout logged in Lift that day ticks it; a gym day missed drops it (Lift moves the plan on); a deleted one is not made again. Day leaves it out, since Day draws gym days from Lift itself.
* Cleaning weekends (Paul, 2026-11-07; `worker/src/cleaning.js`): when the Cleaning turn on now (the ROTAS secret, as on Morning) is Paul's own, the hub puts seven chores in Today once per turn: Clean kitchen, living room, office, bathroom, toilet, stairs, bedroom. Other turns (someone else's, shared) add nothing. No date in the text, so Day leaves them out; a deleted one is not made again; open ones from an earlier turn go when his next turn starts.
* No date field, no reminders or push (not now). A date lives in the task's text only (" · 2026-11-14", maybe a time after it), as Tidy and Intake write it. An intake task goes to Soon, or Today within 2 days, never Someday (Paul, 2026-10-12).
* Dates drive placement (Paul, 2026-10-21; `worker/src/due.js`): on its day the hub moves an open task from Soon or Someday into Today, overdue ones too, once per date (moved back out, it stays out). Soon shows dated tasks first by date and time, then a "No date" label and the rest, newest first. Today shows what is due today or earlier first. Someday stays newest first.
* A task Intake made from an official letter opens as a letter card, not the edit sheet (`worker/src/letters.js`, 2026-10-12): what they want, the deadline and days left, copy buttons for amount, IBAN, reference and case number ("not on file" when missing), the letter's options, a portal link from hub config `letter_portals`, and Done (date and how). The card only prepares: it never pays, submits or sends. When the letter offers options (Paul, 2026-10-21), they are Choose buttons instead of Done: a choice records the pick, ticks the letter's task and adds the next step as a task on the deadline, worded by Claude Haiku (the option's title and sender when that fails), never with an IBAN or reference in it. The next step opens the same card with the choice stamped, a Change, and Done (date and how). The toast's Undo takes it all back. Full IBANs and references show only on the card; it is fetched on open and never kept on the device.
* No sub-tasks in v1. Ask Paul again after a month of use.

## Sections and done history
* Three sections: **Today**, **Soon**, **Someday**. The list starts empty; nothing is migrated from Notes.
* Lanes (Paul, 2026-10-21): tasks kept apart from the three sections. **Build** holds app ideas and features so they stay out of Today. **Fun** holds leisure, apart from the obligations. **Others** holds tasks done for other people (Paul, 2026-10-22, the light version of the Others section retired on 2026-10-17): grouped by the name in front of the task ("Nick: taxes overview"), a head per person, the row without the name; no person field, no For chips, no Hand back. On the phone all lanes share a fourth tab, Lanes, grouped with a head and count each; on the PC each lane is a line in the sidebar (key 4). A lane is a task's section: the move menu and the edit sheet ("Or a lane") send a task there, a new task on the Lanes tab lands in the first lane, and a dated task in a lane still moves into Today on its day. Paul's picks moved in once (`worker/src/lanes.js`).
* Where a new task goes (Paul, 2026-11-04, after a psychologist visit typed with no date never reached Day): Tidy's one Claude call (Sonnet 5.5 since 2026-11-08, Haiku before) also says where the task belongs and whether it is an appointment. Typed on Today it may go to Soon (a later date), Someday (only when he says so), Build, Fun or Others (for someone else, the name put in front); typed on the Lanes tab only to another lane; typed anywhere else, or moved before Tidy answers, it stays. Due today is Today; an appointment never goes to Build or Fun. The toast says where it went ("Tidied · in Soon."), and Undo puts back the text, the place and the flag. Nothing asks.
* Appointments (same day): a task Tidy reads as one carries `appt`. With no date it sits on top of Today with an amber "No date yet" where the date would be, and Day lists it in orange until a date is written in the task; a later date sends it to Soon (weekly fix 2026-11-22). Moved out of Today, it is no appointment any more. No new button or field.
* On the calendar (Paul, 2026-11-04): once Day has a dated task as a calendar row (appointments at first, every dated task since the same evening), it tells the hub, and the task waits in Soon behind one quiet "N on the calendar" line (shut on each launch, not counted, a tap opens it) until two days before its date, when it shows in Soon again; on its day it comes into Today as every dated task does. It is not ticked: a ticked task would leave Day's calendar. A date changed in To-do shows it again until Day confirms the new one; a This week flag keeps it in the list.
* The skill a task trains (Paul, 2026-11-04: "not every task is woodcutting"): Tidy's same call picks the OSRS skill a task trains besides Woodcutting (Slayer job hunting, Defence official, Thieving money, Herblore health, Construction home, Smithing his apps, Crafting making things, Cooking food, Farming pets and plants, Sailing travel, Magic learning, Runecraft writing, Firemaking people) or none. The row's skill icon shows it; ticking pays Woodcutting 100 plus 300 in that skill (an Apply still pays Slayer 4,000). The icon beside "Task" in the edit sheet opens a grid of skill icons to change it, and that change is a lesson. The tasks already on the list got theirs once (`worker/src/taskskills.js`).
* Learning every time (same day): a move, an Undo or an edit of what Tidy gave (for 14 days, kept on the device) goes to the hub's lessons, and every Tidy call gets the corrections that share a word with the new line as examples; the Sunday rules still run on the same rows.
* Return (Paul, 2026-10-21): a new task that starts with Return (or Retour, Terugbrengen, Devolver) and has no date once Tidy is done asks "When does it need to go back?" in a small sheet after the add sheet closes, filled with a week from today. No date leaves it as it is.
* Done tasks are **kept forever** in a visible Done history, newest first, showing when each was done.
* Delete is possible (from the task's edit view) but is not the normal path; done is. It runs at the tap, with Undo in the toast for 8 seconds (2026-12-22); there is no bulk delete, and one would ask first.
* Text follows the phone's text size (rem, from the iPhone's body text). A task the hub made says where it came from under its name (`sourceOf` in `app/app.js`), and an undated task that has been on Today for two weeks says so.

## Switched off (Paul, 2026-12-06: "hide from UI, keep data")
Features he stopped using are hidden by one list at the top of `app/app.js` (`OFF`); nothing is deleted, the hub routes and data stay, and a name taken out of the list brings its feature back. Off: Desk (a question or message stays a task, as typed), the Dread meter (timer pill, Start timer, Start this one), Music (button, sheet, "Music for this?"), the Restless list ("restless:" is an ordinary task), Archive (the line on Today, the Archived ledger), letter cards and the paper clip (a letter's task opens the edit sheet), the Energy dial on Today with Give me one and Sort (a task's own level and Tidy's guess stay), the Skills gap in the Apply sheet, the This week action (flagged tasks still show; a flagged task can still be unflagged), and Someday and Fun while they hold no open task (one with a task always shows). Nothing switched off opens by itself. The checks of a switched-off feature say so and stop (`scripts/off.mjs`).

## Look and feel
Calm and minimal, Things 3 style. One accent colour (to choose). Follows system light and dark. All copy in English, with no em dashes or dashes used as punctuation. Visual design goes through Claude Design and Figma before build.

## Data and privacy
* Data lives in Cloudflare KV behind a Cloudflare Worker. The site is on GitHub Pages.
* The app ships empty and loads everything from the Worker using the code in the link (`?c=<code>`), as Runway does. Anyone with the link can read and write the list, so the code is 16 random characters and never committed. The Worker is named `paul-hub`.
* **Public repo holds:** app code, service worker, Worker code, `wrangler.toml` (KV id only), README.
* **Secrets (never in git):** the list code, `TODO_READ_TOKEN`, `ADMIN_TOKEN`. Kept as Cloudflare secrets or in gitignored local files.
* **Odysseus:** gets its own read only token. It sees **open tasks only, with their section**: no done history, and no write access. The token works on that one route and nowhere else. The Odysseus side (replacing the Shortcut mirror) is a later, separate change that needs Paul's OK.

## Offline and sync
* The service worker caches the app shell (Feeling App pattern, versioned cache), so the app opens with no signal.
* The list is kept in local storage and shown immediately; the server copy is fetched after.
* Every change is an operation on one task (id, text, section, done, doneAt, updatedAt). Offline changes wait in a local queue and are sent when the connection returns.
* The server merges **per task**: the newest `updatedAt` wins for that task, so offline edits on phone and desktop do not overwrite each other.
* Per field since 2026-11-25: the app also says which fields of the task changed and when, and the server then changes those fields only, each where it is newer than the last change to that same field. So a tick or an edit made offline still lands when the hub rewrote the task in between (the date move, a repeat, the calendar), and an older change still never beats a newer one to the same thing. When a newer change does win, the app says "Kept the newer change." An older app, and every hub job, is merged whole as before (`worker/src/todo.js`).
* Deleted tasks become **tombstones** (id plus deletedAt) so a delete is not undone by an older device. Tombstones are kept for 90 days.
* A `rev` counter makes "nothing changed" cheap. Polling runs only while the page is visible; writes are debounced, as in Runway.

## API sketch (draft)
* `GET /api/todo/:code` returns `{ items, rev, updated }`. `?since=<rev>` returns `{ unchanged: true }` when nothing moved.
* `POST /api/todo/:code/ops` accepts a batch `[{ op: "upsert" | "delete", item }]`, merges per task, returns `{ rev }`.
* `GET /api/todo/open` with `Authorization: Bearer <TODO_READ_TOKEN>` returns open tasks with section only. For Odysseus.
* Later, Morning Screen: `GET /api/morning` returns Today's open tasks plus cached blocks (weather, fixtures and so on) that a Cron Trigger refreshes into KV. Its own token or code, decided in that project.
* KV keys: `todo:<code>` (items, tombstones, rev, updated); later `cache:<block>` for Morning Screen data. Routes are namespaced by module (`/api/todo/...`, `/api/morning`) so more can be added without breaking the to-do.
* CORS limited to `https://mellowt1.github.io` and localhost, as in Runway.

## Hosting and cost
GitHub Pages plus one Cloudflare Worker and one KV namespace, free tier only. The KV free tier write budget (per Cloudflare's current published limit, 1,000 writes a day) is the constraint to design around: batched, debounced writes and one KV key per list keep a single user far below it. Reads are polled only while the app is visible.

## Decisions (23 Sept 2026)
* Sub-tasks: maybe later, not in v1.
* Worker name: `paul-hub`.
* Shortcut and Notes mirror: retired immediately once Odysseus reads the new list.
* Tombstones: 90 days. Private code: 16 characters.

* Look since 2026-12-22 (design F "Spines"): every list is on the screen, one open and the others closed to a spine with their next task and count; the PC stands them upright at the sides, the phone lays them above and below. Sea-grey and dark ink (deep teal in the dark), Familjen Grotesk, plain CSS in `app/app.css`, no React and no build step, so the app opens from its cache at once. A dash stands before each task: rust late, ochre today, broken when it has waited for weeks, a check when done. The open task is a full page on the phone and a panel beside the list on the PC.
* Design lives in the Claude Design canvas https://claude.ai/artifact/3zVN5pUVb5cmudBuPvD6sj. No Figma file for this project (Paul's call).
