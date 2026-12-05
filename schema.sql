CREATE TABLE IF NOT EXISTS seen (
  reply_id TEXT PRIMARY KEY,
  persona TEXT,
  seen_at TEXT
);
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  persona TEXT,
  reply_id TEXT UNIQUE,
  parent_post_id TEXT,
  author TEXT,
  incoming TEXT,
  draft TEXT,
  category TEXT,
  confidence REAL,
  status TEXT,
  rd_id TEXT,
  why TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS oauth (
  persona TEXT PRIMARY KEY,
  access_token TEXT,
  refresh_token TEXT,
  expires_at TEXT,
  scope TEXT,
  x_user_id TEXT,
  x_username TEXT,
  connected INTEGER DEFAULT 0,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS oauth_pending (
  state TEXT PRIMARY KEY,
  persona TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT,
  source TEXT,
  fetched INTEGER,
  new INTEGER,
  drafted INTEGER,
  to_review INTEGER,
  skipped INTEGER,
  note TEXT
);

CREATE TABLE IF NOT EXISTS cursors (
  persona TEXT PRIMARY KEY,
  since_id TEXT,
  updated_at TEXT
);

