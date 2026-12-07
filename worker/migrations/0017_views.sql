-- Views (src/views.js, 2026-12-07): which screens and sheets of the apps get opened, counted per day
-- on the phone and sent in small batches, so the next review of the apps is one query. Names only
-- ("today", "sheet:edit"), never what is on them. `who` is '' for the owner, a first name in lower
-- case where an app has two people (Kitchen). Capped in the Worker: 60 names an app a day, n <= 2000.
-- Apply with: npx wrangler d1 migrations apply hub --remote

CREATE TABLE views (
  day  TEXT NOT NULL,              -- YYYY-MM-DD, the phone's own day
  app  TEXT NOT NULL,              -- todo | morning | lift | kitchen | feeling | door | day | runway
  view TEXT NOT NULL,              -- a screen or sheet name: open, today, sheet:edit, ...
  who  TEXT NOT NULL DEFAULT '',
  n    INTEGER NOT NULL CHECK (n >= 1),
  PRIMARY KEY (day, app, view, who)
);
CREATE INDEX views_day ON views (day);
