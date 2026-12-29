-- Page two works by itself (Benz 2026-12-29, worker/page2.ts).
-- Customers who chat with page two: a PSID belongs to one page, so this says which page any stored chat, note or bill is from.
CREATE TABLE second_psids (
  psid TEXT PRIMARY KEY,
  at TEXT NOT NULL
);
-- Meta's hourly purchases of page two's ad account: own tables, because the main ones are replaced a whole day at a time.
CREATE TABLE conversion_hours2 (
  date TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  hour TEXT NOT NULL,
  purchases REAL NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (date, campaign_id, hour)
);
CREATE TABLE conversion_days2 (
  date TEXT PRIMARY KEY,
  fetched_at TEXT NOT NULL
);
-- What the system would have done with a page-two order note while a switch is on "dry".
CREATE TABLE page2_dry (
  mid TEXT NOT NULL,
  kind TEXT NOT NULL,          -- fill | purchase
  psid TEXT NOT NULL,
  at TEXT NOT NULL,            -- when the note was typed
  ok INTEGER NOT NULL,         -- 1 = would have gone through
  value REAL,
  detail TEXT,
  PRIMARY KEY (mid, kind)
);
CREATE INDEX page2_dry_at ON page2_dry (at);
