# To-do

Paul's to-do list. Three sections, Today, Soon and Someday, and a Done history kept forever. Capture in one tap, swipe right for done, swipe left to move. Installable on iPhone, works offline, syncs when the signal comes back.

**No tasks live in this repo.** The app ships empty and loads the list from the `paul-hub` Worker using the code in the link, so the repo can be public without showing anyone's list.

## The link

```
https://mellowt1.github.io/todo/?c=<code>
```

`c` is the list code: exactly 16 lowercase letters and digits. It is remembered after the first visit and put back into the address, so Add to Home Screen keeps it. Without a code the app says so and shows nothing else.

The code, the Odysseus read token and the admin token live in `secrets.local.txt` next to this README. That file is gitignored. Keep a copy somewhere safe outside the repo.

## Setting it up (once)

Run these from the `worker` folder. Deploy first, so the Worker exists, then upload the three secrets in one go from a temporary JSON file that is deleted straight after, so nothing is typed or shown. Do not pipe values into `npx wrangler secret put` on Windows: the npx shim does not pass stdin through and the secret ends up empty.

```bash
cd worker
npx wrangler deploy
node -e 'const fs=require("fs");const o={};for(const l of fs.readFileSync("../secrets.local.txt","utf8").split(/\r?\n/)){const m=l.match(/^([A-Z_]+)=(.*)$/);if(m)o[m[1]]=m[2];}fs.writeFileSync("../.secrets.tmp.json",JSON.stringify(o))'
npx wrangler secret bulk ../.secrets.tmp.json
rm ../.secrets.tmp.json
```

Then switch on GitHub Pages with GitHub Actions as the source and publish:

```powershell
gh api -X POST repos/mellowt1/todo/pages -f build_type=workflow
gh workflow run pages.yml -R mellowt1/todo
```

1. **Worker**: `paul-hub`, from `worker/src/worker.js`. Three secrets for the to-do: `TODO_CODE` (the only list code it serves), `TODO_READ_TOKEN` (Odysseus), `ADMIN_TOKEN` (backups). Four more for the Morning Screen, `KITCHEN_CODE` for the Kitchen and two for the German calls, see below.
2. **Storage**: the list lives in a SQLite-backed Durable Object (`TodoList`, `worker/src/list.js`), one per code, created by the first deploy. It handles one write at a time, so two devices can never overwrite each other's batch. SQLite Durable Objects are on the Workers Free plan. The KV namespace `paul-hub` (`HUB_KV`) belongs to the Morning Screen and is not used by the to-do.
3. **Site**: `.github/workflows/pages.yml` publishes the `app/` folder on every push to `main` that touches it. Until Pages is on, the workflow skips.

If the Worker lives somewhere other than `paul-hub.paul-o-a04.workers.dev`, add `&api=https://...` to the link once, or change the default near the top of `app/app.js`.

## Updating

* **App**: edit files in `app/`, commit, push. The Pages workflow names the offline cache after the commit, so phones pick up the new version on the next launch. Nothing to bump by hand.
* **Worker**: `cd worker; npx wrangler deploy`.
* **New code**: generate one (16 characters, `a-z0-9`), put it in `secrets.local.txt`, run the `TODO_CODE` line above, open the new link. The old list stays in its own Durable Object under the old code; copy it over with the admin export if needed.

## Morning Screen (`worker/src/morning.js`)

The Morning Screen (repo `mellowt1/morning`) reads everything from one route, with the same code as the to-do. The to-do itself is only read, never changed.

| Route | Auth | What |
|---|---|---|
| `GET /api/morning/:code` | the code | `{ now, todos, calendar, fixed, weather, arsenal, bins, birthdays, news }`. Each block loads on its own; one that fails is `{ error: "..." }` and the rest still arrive. |
| `POST /api/morning/:code/parked` | the code | The Morning Screen's Parked buttons: `{ id, action }`, action `today` (adds it to the to-do list's Today), `done`, `drop` or `undo` (the last one back, and its to-do taken away). Takes it off Parked and remembers it in KV `morning:parked-done`, so a later projects push never brings it back. Answers `{ ok, projects }`. The one Morning route that changes anything. |
| `POST /api/morning/calendar` | `Bearer CALENDAR_PUSH_TOKEN` | Odysseus sends `{ sent, events: [{ title, start, end, allDay, location }] }` every 15 minutes. Timed events carry an offset, all day events are `YYYY-MM-DD` with the day after as end. At most 500 events, titles up to 200 characters, body up to 200 KB. Answers `{ ok: true, count }`. |

Where each block comes from:

* **todos**: open items in Today, from the list's Durable Object, plus `yesterday`: how many items were finished yesterday (Amsterdam time, any section) and up to five of their names. Read only.
* **calendar**: the last Odysseus push (KV `morning:calendar`), today plus six days. `stale` is true when the last push is over an hour old.
* **fixed**: the `FIXED_EVENTS` secret, turned into real dates for the same seven days, plus countdowns. Missing or broken: empty lists, no error.
* **weather**: Open-Meteo, no key, The Hague. The 08:00 and 17:30 rides on the next ride day (weekdays; after 17:30 and at weekends, the next weekday), the next two hours in 15 minute steps, sunrise and sunset, and one verdict line. Cached 15 minutes.
* **arsenal**: ESPN's open JSON, all competitions (`site.web.api.espn.com/apis/site/v2/sports/soccer/all/teams/359/schedule`, plus `?fixture=true` for what is coming; `site.api.espn.com` is the fallback, as its bot filter refuses some callers). Next fixture and last result. Cached one hour. Unofficial: if ESPN changes it, the block says it can't load.
* **bins**: Den Haag's huisvuilkalender (`huisvuilkalender.denhaag.nl/rest/adressen/...`, no key) for `BIN_ADDRESS`. The next collection days with GFT, Restafval, Papier, PMD. Cached 12 hours. No address set: `null`.
* **birthdays**: the `BIRTHDAYS` secret, birthdays today and in the next 14 days, with the age turned when the year is known. Missing or broken: an empty list, no error.
* **news**: the top three headlines from the NOS feed (`feeds.nos.nl/nosnieuwsalgemeen`, no key), title and link. Cached 30 minutes; a failure is `{ error }` in this block only. NOS sends no CORS header, so the page cannot fetch it itself if Cloudflare is ever refused.

If a source fails, the last good copy is served for a while (weather 3 hours, Arsenal a day, bins a week), then the block shows its error. Everything is fetched only when the page asks, so a day costs a few dozen KV writes, far inside the free plan.

**Headwind and tailwind.** The Worker does not know which way the ride to work goes, so by default it only says the wind's strength and direction. To get "headwind home", set `WORK_BEARING` near the top of `worker/src/morning.js` to the direction of the ride to work in degrees (0 north, 90 east, 45 north east) and deploy.

**The four secrets.** Add them to `secrets.local.txt` and upload them with the same `wrangler secret bulk` lines as above (it only adds or replaces the names in the file):

```
CALENDAR_PUSH_TOKEN=<long random string, also in Odysseus's .env.production>
FIXED_EVENTS={"events":[{"title":"Evening class","date":"2026-09-07","start":"20:00","end":"22:00","repeat":"weekly","until":"2026-10-26"}],"countdowns":[{"what":"the trip","date":"2026-12-01"}]}
BIN_ADDRESS=1234AB 5
BIRTHDAYS=[{"name":"Nick","date":"1986-10-12"},{"name":"Ada","date":"03-21"}]
```

`FIXED_EVENTS` is one line of JSON. An event without `start` is all day; `repeat` can only be `weekly`; `until` is the last date it may fall on. `BIN_ADDRESS` is postcode, space, house number (a letter or addition may follow). `BIRTHDAYS` is one line of JSON: a name and either `MM-DD`, or `YYYY-MM-DD` to show the age they turn. The values above are examples; the real ones live only in the secrets file and in Cloudflare. Piping a value into `npx wrangler secret put` stores an empty secret on Windows, so always use the temp JSON file.

## Kitchen (`worker/src/kitchen.js`)

The Kitchen app (repo `mellowt1/kitchen`) keeps the week's dinners, recipes, the shopping list and the pizza dough settings in its own SQLite Durable Object (`KitchenStore`, `worker/src/kitchen-store.js`), one per kitchen code. It has its **own** code, `KITCHEN_CODE`: the to-do code never opens the kitchen and the kitchen code never opens the to-do or the Morning Screen.

| Route | Auth | What |
|---|---|---|
| `GET /api/kitchen/:code` | the kitchen code | `{ items, rev, updated }`, or `{ unchanged: true }` with `?since=<rev>` |
| `POST /api/kitchen/:code/ops` | the kitchen code | `{ ops: [{ op: "upsert" \| "delete", type, item }] }`, returns `{ rev, updated, items, rejected }` |
| `POST /api/admin/morning/projects` | `Bearer ADMIN_TOKEN` | `{ projects: [{ name, status, next }], parked: [{ text, from }] }`. `status` is `active`, `waiting`, `live`, `next` or `parked`. Replaces the Morning Screen's whole Projects block (KV `morning:projects`). Everything parked (items and `parked` projects) gets an `id` and a `since` day (YYYY-MM-DD, kept from the stored block when the id, text or name matches); anything in `morning:parked-done` is left out. Returns `{ ok, projects, parked }`. |
| `POST /api/admin/kitchen/recipes` | `Bearer ADMIN_TOKEN` | `{ recipes: [recipe, ...] }`, at most 25. No `id`: a new recipe. An existing `id`: replaced, always, even over a newer edit from a phone whose clock runs ahead. All or nothing: a bad recipe refuses the call and `errors` says which one and why. Returns `{ ok, ids, rev }`. |
| `GET /api/admin/kitchen/export` | `Bearer ADMIN_TOKEN` | every kitchen record, tombstones included, for backups |

Records, each merged on its own like the to-do's tasks (newest `updatedAt` wins, a delete leaves a tombstone for 90 days):

* `recipe`: `{ id, title, servings, time, veg, ingredients: [{ qty, unit, item, aisle }], steps: [text], notes }`. `qty` is a number or `null` ("salt to taste"). `aisle` is one of `produce, bread, dairy, meat, vegetarian, pasta, tins, baking, spices, frozen, drinks, household, other`, in the shop's order.
* `photo`: `{ id, recipeId, day, shown, credit? }`, a picture of a dish. The JPEG itself goes to `POST /api/kitchen/:code/photo/:id` (up to 1.5 MB) once the record is there, and comes back with a `GET`. With `credit: { by, lic, page }` it is a free photo found for the recipe, else one Paul took. Not in the export or the backup.
* `day`: id `2026-W39:sat` (ISO week, Monday first). `kind` is `recipe` (with `recipeId`), `text` (with `text`) or `pizza`; `servings` optional.
* `extra`: a free item on one week's shopping list, `{ id, week, text, qty, aisle }`.
* `tick`: a ticked line, id `2026-W39|<item key>`, `{ on }`.
* `dough`: the one settings record, id `dough`: `{ size, count, thickness, gf, night, tweaks }`.

Recipe titles are stored in Title Case, with capitals on the words that need them: "seco de pollo" becomes "Seco de Pollo", "BBQ" stays "BBQ" (the same rule as the page's `titleCase` in `app/logic.js`).

Limits: titles 200 characters, 80 ingredients, 40 steps of up to 1,000 characters, notes 4,000, 200 ops per batch, 20,000 records in all. Anything off contract is skipped and reported by index.

A recipe for the admin route, as Claude Code sends it:

```json
{ "recipes": [{
  "title": "Chickpea and spinach curry", "servings": 4, "time": "35 min", "veg": true,
  "ingredients": [
    { "qty": 2, "unit": "tins", "item": "chickpeas, drained", "aisle": "tins" },
    { "qty": 200, "unit": "g", "item": "spinach", "aisle": "produce" },
    { "qty": null, "unit": "", "item": "salt", "aisle": "spices" }
  ],
  "steps": ["Soften the onion in a little oil, 5 minutes.", "Serve with rice."],
  "notes": ""
}] }
```

```powershell
curl.exe -s -X POST -H "Authorization: Bearer $($s.ADMIN_TOKEN)" -H "Content-Type: application/json" --data-binary "@recipe.json" https://paul-hub.paul-o-a04.workers.dev/api/admin/kitchen/recipes
curl.exe -s -H "Authorization: Bearer $($s.ADMIN_TOKEN)" https://paul-hub.paul-o-a04.workers.dev/api/admin/kitchen/export > kitchen-backup.json
```

**The Morning Screen's Tonight line.** `GET /api/morning/:code` (still the to-do code) gains a `kitchen` block, read inside the Worker from the kitchen for `KITCHEN_CODE`: `{ tonight: { kind, title, veg } | null, mixToday, pizzaOn }`. `tonight` is today's dinner (a recipe's title, the typed text, or "Pizza night"). `mixToday` is true 3 days before a pizza night (1 day when the dough is gluten free), from a pizza day in the week or the dough's pizza night date. No `KITCHEN_CODE`, or nothing planned today: `null`.

**Setting it up.** The first deploy with this code runs the `v2` migration, which creates the `KitchenStore` class next to `TodoList` (the `v1` tag is never edited). Then add the kitchen code (16 characters, `a-z0-9`, not the to-do code) to `secrets.local.txt` as `KITCHEN_CODE=...` and upload it with the same temp JSON file and `wrangler secret bulk` lines as above. Never pipe it into `npx wrangler secret put` on Windows: the secret ends up empty.

## German calls (`worker/src/german.js`)

The German tutor app on Paul's Windows PC "calls" him on four random evenings a week. The PC pushes the week's plan and each call's outcome; Odysseus pulls them to show calendar events. Dates and windows are Europe/Amsterdam.

| Route | Auth | What |
|---|---|---|
| `POST /api/german/week` | `Bearer GERMAN_PUSH_TOKEN` | `{ calls: [{ id, date: "YYYY-MM-DD", windowStart: "18:00", windowEnd: "21:00", at: "<ISO with offset>", persona: "Ingrid" \| "Hartmut", topic }] }`. Upserts by `id` (`[a-z0-9-]{1,64}`), never touching a call's status, minutes, fixes or outcome. A call that is still `planned`, dated today or later and missing from the body is removed (the PC replanned); past calls stay. At most 20 calls, strings up to 80 characters; one bad item refuses the whole body with 400 and a reason. Returns `{ ok, count }`. |
| `POST /api/german/outcome` | `Bearer GERMAN_PUSH_TOKEN` | `{ id, status: "answered" \| "missed" \| "declined", minutes?: 0..180, outcomeAt: ISO, fixes?: 0..99 }`. Unknown id: 404. A later outcome replaces the earlier one whole (missed, then answered on a call back). Returns `{ ok }`. |
| `GET /api/german/calls` | `Bearer GERMAN_READ_TOKEN` | `?from=YYYY-MM-DD`, default 28 days ago. `{ calls: [{ id, date, windowStart, windowEnd, at, persona, topic, status, minutes, fixes, outcomeAt, updated }], updated }`, sorted by date, then ring time. `status` is `planned`, `answered`, `missed` or `declined`. |

Everything lives in one KV key, `german:calls` in `HUB_KV`, a JSON array. The PC is the only writer, so no Durable Object is needed. Calls older than 90 days are pruned on each write. With a secret unset, its routes answer 503 `{ error: "not configured" }`.

The Morning Screen answer gains a `german` field for later use (the page does not show it yet): `{ thisWeek: { planned, answered, missed, declined }, streak }`, where the week is Monday to Sunday and `streak` is the number of answered calls in a row counting back from the most recent call that is no longer planned. No calls stored: `null`.

**The two secrets.** Two long random strings, added to `secrets.local.txt` and uploaded with the same temp JSON file and `wrangler secret bulk` lines as above:

```
GERMAN_PUSH_TOKEN=<long random string, also on the Windows PC>
GERMAN_READ_TOKEN=<long random string, also in Odysseus's .env.production>
```

## How the sync works

Every change is an operation on one task: `{ id, text, section, done, doneAt, pos, updatedAt }`. The app keeps them in a queue in `localStorage`, one per task, shows them at once, and sends the queue in batches 1.2 seconds after the last change (or straight away when the app goes to the background). A batch holds at most 200 ops and stays well under the Worker's body limit. Offline, the queue just waits; the pill says how many changes are waiting. The app cleans text exactly as the Worker does; if the Worker still refuses an op, it names it, that op alone is dropped and the sync banner shows.

The Durable Object merges per task: the newest `updatedAt` wins for that task only, so an offline edit on the phone and another on the desktop never overwrite each other. Each task is its own row, and a batch is read, merged and written with no other request in between. A delete leaves a tombstone (`id` plus `deletedAt`), so an older device cannot bring the task back. Tombstones older than 90 days are pruned, at most once a day, on a write.

The app polls `GET /api/todo/:code?since=<rev>` every ten seconds, only while it is visible. When nothing moved the answer is `{ unchanged: true }` and costs one row read; a batch that changes nothing writes nothing. Debounced batches keep a single person far below the free plan's Durable Object limits (100,000 rows written and 5 million read a day).

## API

| Route | Auth | What |
|---|---|---|
| `GET /api/todo/:code` | the code | `{ items, rev, updated }`, or `{ unchanged: true }` with `?since=<rev>` |
| `POST /api/todo/:code/ops` | the code | `{ ops: [{ op: "upsert" \| "delete", item }] }`, returns `{ rev, updated, items, rejected }`; `rejected` lists the indexes of ops that failed validation, the rest still land |
| `GET /api/todo/open` | `Bearer TODO_READ_TOKEN` | open tasks only, `[{ text, section }]`. No done history, no writes. The token works here and nowhere else. |
| `GET /api/admin/todo/export` | `Bearer ADMIN_TOKEN` | the whole stored document, tombstones included, for backups |
| `GET /api/energy/:code` | the code | the Energy dial: `{ level, setAt, until, source }`, `?pick=1` adds `pick: { task, count, left, position }` |
| `POST /api/energy/:code` | the code | `{ level: "wired" \| "normal" \| "drained" \| null, source: "todo" \| "morning" }`, stored as a hub event, on for 4 hours |
| `POST /api/energy/:code/pick` | the code | `{ mode: "next" \| "surprise", skip, current?, skipped?, source }`; `skipped` is stored as `energy.skipped` |
| `POST /api/energy/:code/suggest` | the code | one Claude Haiku pass that writes `energyGuess` on open tasks with neither level nor guess, at most once a day |
| `GET/POST /api/hub/energy/day[/pick]` | `Bearer HUB_SECRET_DAY` | the same for Day, through the Odysseus backend |
| `GET /api/waiting/:code` | the code | Waiting on: `{ items, open, due, names }`, open items oldest first |
| `POST /api/waiting/:code` | the code | `{ who, what, channel, chaseDays?, forWhom?, source, sourceItem? }`, stored in D1 `waiting` |
| `POST /api/waiting/:code/:id` | the code | `{ action: "resolve" \| "snooze" \| "still", days? }`; resolve ticks the open chase task off |
| `GET/POST /api/hub/waiting/day` | `Bearer HUB_SECRET_DAY` | Day: `{ open, due, dueWho }` and quick add |
| `GET /api/dread/:code` | the code | Dread meter: `{ running, stopped }`, the one timer, settled against the list on every read |
| `POST /api/dread/:code/(start\|rate\|stop\|undo\|skip)` | the code | `{ task, dread?, source }`; stop takes `done: true` from To-do; skip only `why: "moved"` |
| `GET/POST /api/hub/dread/day[/start\|/rate\|/stop]` | `Bearer HUB_SECRET_DAY` | the same for Day |
| `GET /api/soundtrack/:code` | the code | the Energy soundtrack: `{ lists: { wired, normal, drained }, max: 3 }`, Spotify playlists `{ id, title, url, uri }`; the first of a level is what Play opens. Every energy answer carries `play` for the level, every Dread meter answer `offer` ("Music for this?") |
| `POST /api/soundtrack/:code/(peek\|add\|remove)` | the code | `{ url }` reads a pasted playlist link and its name (Spotify oEmbed, no login); `{ level, url, title? }` adds (3 a level at most); `{ level, id }` removes. Set up in To-do only |
| `POST /api/soundtrack/:code/(played\|notnow)` | the code | `{ level, startedAt?, from: dial \| offer, source }` / `{ startedAt, source }`: events `soundtrack.played` / `soundtrack.declined`, levels and times only; they end the offer |
| `POST /api/hub/soundtrack/day/(played\|notnow)` | `Bearer HUB_SECRET_DAY` | the same for Day |
| `GET /api/spotify/:code[/login\|/playlists]` | the code | Spotify, for real (Paul's own developer app; secrets `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_KEY`): `{ configured, connected, canMake }`; `login` goes to Spotify's consent page (scopes `playlist-read-private user-read-playback-state user-modify-playback-state`, and since 2026-11-04 `playlist-modify-private user-top-read user-library-read user-read-recently-played`; an older login has `canMake: false` until he connects again); his playlists for the sheet |
| `GET /api/spotify/callback` | Spotify (state) | keeps the login in KV `spotify:login`, sealed with AES-GCM under `SPOTIFY_KEY` |
| `GET/POST /api/wake/:code`, `POST /api/wake/:code/off` | the code | Morning's notification, every day at 7:30 (src/wake.js): `{ at, key }`; `{ sub, hello? }` turns it on for a device (hello: one at once); `{ endpoint }` off |
| `GET /api/restless/:code` | the code | the Restless list (D1 `restless_items`): `{ items: [{ id, text, kind, mins, place, costs, weight, done, skipped, hiddenUntil, source }], kinds, counts }` |
| `POST /api/restless/:code/(add\|pick\|done\|notforme)` | the code | `{ text, kind?, mins?, place?, costs?, source }` ("restless: ..." lines are read for time, place and money; a kind is guessed by fixed words, else To sort); `{ mins \| null, skip, another?, source }` picks by weight what fits the time, never outside in the dark; Done x1.25, Another x0.8, Not for me x0.5 and hidden until tomorrow |
| `POST /api/restless/:code/item/:id[/delete]` | the code | edit or remove an item |
| `GET/POST /api/hub/restless/day[/pick\|/done\|/notforme\|/add]` | `Bearer HUB_SECRET_DAY` | the same for Day (no editing) |
| `POST /api/spotify/:code/(play\|disconnect)` | the code | `{ uri, kind: phone \| computer }`: plays the playlist on that kind of Spotify device, retrying about 20 s in the background while the app the tap opened comes up |
| `POST /api/spotify/:code/make` | the code | `{ level, words? }`: Make a new one (src/mixtape.js). Reads his top tracks, liked songs and recent plays, Claude Opus 5.5 picks ~25 (about 17 his, 8 new, found by search), the hub makes a private playlist "Drained · words · 4 Nov" and puts it first for the level (a full level lets the last made one go). `{ title, songs, fresh, url, uri, lists, dropped }`; 409 `reconnect`, 429 one is being made, 422 too few found, 502 Claude or Spotify. Tokens counted in KV `mixtape:usage:YYYY-MM` |
| `POST /api/hub/spotify/day/play` | `Bearer HUB_SECRET_DAY` | the same for Day, always the phone |
| `GET /api/archive/:code[/list]` | the code | Archive: `{ due, archived }` (tasks passed on 5 times since launch), or the ledger |
| `POST /api/archive/:code/(later\|archive\|restore)` | the code | `{ task, note?, source }`; archive takes the task off the list into D1 `archive`, restore puts it in Soon |
| `GET /api/oracle/:code[/list]` | the code | the Oracle: `{ current }` (this week's open question) or every past week with its answer |
| `POST /api/oracle/:code/(answer\|aside)` | the code | `{ week, answer?, source }`; answers stay in D1 `oracle` |
| `GET /api/network/:code` | the code | the Network map: `{ today, fadeMonths, sectors, people, ties }`; a ticked "Reach out to ..." task moves Last contact on every read and every cron run |
| `POST /api/network/:code/person[/:id[/delete\|talked\|reach\|sent]]` | the code | add or change a person (null clears), Talked today, Reach out (a To-do task linking back to the card), Sent a message (a Waiting on item whose answer moves Last contact) |
| `POST /api/network/:code/(tie\|import)` | the code | `{ a, b, kind: introduced \| works_with, remove? }`; LinkedIn's Connections.csv `{ csv, dry: true }` to check, then `{ csv, sectors }` (emails are never kept) |
| `GET /api/skills/:code[/side \| /track/:taskId]` | the code | the Skills gap: roles with what each asks and how Paul's own side matches (have, partly, missing), gaps across roles; his side; the role an Apply task tracks |
| `POST /api/skills/:code/(side \| track \| role[/:id/(text\|recheck\|past\|delete)] \| gap/:key/(step[/:id/(task\|delete)]\|options\|close\|reopen))` | the code | his CV Studio blocks pasted; Track this role; a pasted job; a gap's steps (a step into To-do), options from Claude, closed in his words. Reading and checking run on the queue with Claude Opus 5.5 (about 3 cents a role) |
| `GET /api/sky/:code` | the code | the constellation Morning draws: ten stars (signs of life, quiet past a limit), lines between apps and the last 7 days of pulses, read from the hub's own log (types, sources, times and reactions only; nothing new is stored) |
| `GET /api/mail/:code` | the code | Email in: `{ later, triage }`, read-later mails for Morning and the count waiting in Day |
| `POST /api/mail/:code/:id` | the code | `{ action: "done" \| "drop" }` on a read-later mail |
| `GET/POST /api/hub/mail/day[/:id]` | `Bearer HUB_SECRET_DAY` | Day's Mail to sort; `{ as: task \| later \| wait \| drop }` goes through the queue |
| `email()` | `EMAIL_ALLOW` | Cloudflare Email Routing hands hub@ mail to the Worker; mail from any other address is dropped, nothing is ever sent back |
| `/api/morning/...` | | see Morning Screen above |
| `/api/kitchen/...`, `/api/admin/kitchen/...` | | see Kitchen above |
| `/api/german/...` | | see German calls above |

Input is whitelisted: text up to 500 characters, section one of `today`, `soon`, `someday`, ids 8 to 32 lowercase letters and digits, at most 200 ops per batch. An op that breaks these rules is skipped and reported; a malformed batch is refused. CORS allows `https://mellowt1.github.io` and localhost only. Routes are namespaced by module (`/api/todo/...`, `/api/morning/...`), so one app never touches another's.

Backup:

```powershell
curl.exe -s -H "Authorization: Bearer $($s.ADMIN_TOKEN)" https://paul-hub.paul-o-a04.workers.dev/api/admin/todo/export > todo-backup.json
```

## Local

```powershell
npm install
npm test                      # Worker unit tests: merge, tombstones, validation, tokens, CORS, morning blocks, kitchen
cd worker; npx wrangler dev --persist-to C:\wd   # Worker on :8787, dev values from worker/.dev.vars
npm run serve                 # app on :8080, in a second window
npm run check                 # drives the app in Chromium and saves screenshots/
```

On localhost the app talks to `http://localhost:8787` and skips the service worker (add `&sw=1` to test it). `worker/.dev.vars` holds throwaway dev values, never the real ones, and is gitignored. Use PowerShell for wrangler on this PC; Git Bash wrangler crashes. Keep `--persist-to` short: local storage under a long Windows path fails.

`npm run icons` redraws the icons in `app/icons/` from the design's check circle.

## Files

```
app/        the PWA: index.html, app.css, app.js, sw.js, manifest, icons
worker/     paul-hub: wrangler.toml, src/worker.js (routes), src/list.js (the list's Durable Object), src/todo.js (merge, validation), src/morning.js (Morning Screen), src/kitchen.js and src/kitchen-store.js (Kitchen), src/german.js (German calls), test/
scripts/    icons, local server, end to end check
design/     the Claude Design brief
SPEC.md     what was agreed
```
