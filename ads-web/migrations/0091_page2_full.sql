-- Page two's full loop (Benz 2026-12-29): its own answer bank, and posts a person picked for it on /studio/sets.
ALTER TABLE bot_kb ADD COLUMN page TEXT NOT NULL DEFAULT 'main';   -- main | second: whose bot the answer is for
CREATE TABLE page2_picks (
  set_id INTEGER PRIMARY KEY,      -- creative_sets.id
  picked_by TEXT NOT NULL,
  at TEXT NOT NULL
);
