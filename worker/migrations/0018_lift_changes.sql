-- Changes to Lift's routines that Claude Desktop asked for (src/lift-changes.js). The phone takes
-- the waiting ones when Lift opens, and says what it did with each.
CREATE TABLE IF NOT EXISTS lift_changes (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  change TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting',
  note TEXT NOT NULL DEFAULT '',
  done_at TEXT
);
CREATE INDEX IF NOT EXISTS lift_changes_state ON lift_changes (state, at);
