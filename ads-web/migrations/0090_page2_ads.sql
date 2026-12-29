-- Page two's test ads made from main-page posts that a person passed and that sold (worker/page2Grow.ts).
CREATE TABLE page2_ads (
  set_id INTEGER PRIMARY KEY,      -- creative_sets.id of the main page's post
  code TEXT NOT NULL,
  status TEXT NOT NULL,            -- working | running | failed
  campaign_id TEXT, adset_id TEXT, ad_id TEXT,
  name TEXT, error TEXT,
  at TEXT NOT NULL
);
