PRAGMA foreign_keys = ON;

CREATE TABLE menu_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  source_hash TEXT NOT NULL,
  row_count INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('LOADING', 'READY', 'FAILED')),
  created_at INTEGER NOT NULL
);

CREATE TABLE dishes (
  snapshot_id TEXT NOT NULL,
  dish_id TEXT NOT NULL,
  dish_name TEXT NOT NULL,
  location TEXT NOT NULL,
  price TEXT NOT NULL,
  price_max_vnd INTEGER NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('CHEAP', 'EXPENSIVE')),
  active INTEGER NOT NULL CHECK (active IN (0, 1)),
  PRIMARY KEY (snapshot_id, dish_id),
  FOREIGN KEY (snapshot_id) REFERENCES menu_snapshots(snapshot_id)
);

CREATE INDEX dishes_snapshot_tier_active_idx
  ON dishes (snapshot_id, tier, active, dish_id);

CREATE TABLE sync_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  current_snapshot_id TEXT,
  last_attempt_at INTEGER,
  last_success_at INTEGER,
  last_error TEXT,
  FOREIGN KEY (current_snapshot_id) REFERENCES menu_snapshots(snapshot_id)
);

INSERT INTO sync_state (singleton) VALUES (1);

CREATE TABLE telegram_updates (
  update_id INTEGER PRIMARY KEY,
  user_id TEXT,
  claim_token TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PROCESSING', 'DONE', 'FAILED')),
  lease_until INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  completed_at INTEGER,
  error TEXT
);

CREATE TABLE user_leases (
  user_id TEXT PRIMARY KEY,
  lease_token TEXT NOT NULL,
  lease_until INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE daily_broadcasts (
  local_date TEXT PRIMARY KEY,
  broadcast_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('PROCESSING', 'SENT', 'FAILED')),
  lease_token TEXT NOT NULL,
  lease_until INTEGER NOT NULL,
  message_id INTEGER,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  last_error TEXT
);

CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('COMMAND', 'BROADCAST')),
  state TEXT NOT NULL CHECK (state IN ('PRICE_MENU', 'RENDER_PENDING', 'OFFERED', 'ACCEPTED', 'SUPERSEDED')),
  tier TEXT CHECK (tier IN ('CHEAP', 'EXPENSIVE')),
  chat_id TEXT NOT NULL,
  thread_id INTEGER NOT NULL,
  message_id INTEGER,
  current_offer_id TEXT,
  previous_accepted_offer_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX sessions_user_state_idx ON sessions (user_id, state, updated_at DESC);

CREATE TABLE offers (
  offer_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  week_start TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('CHEAP', 'EXPENSIVE')),
  dish_id TEXT NOT NULL,
  dish_name TEXT NOT NULL,
  location TEXT NOT NULL,
  price TEXT NOT NULL,
  price_max_vnd INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OFFERED', 'ACCEPTED', 'REPLACED')),
  offered_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  FOREIGN KEY (session_id) REFERENCES sessions(session_id)
);

CREATE INDEX offers_user_status_idx ON offers (user_id, status, confirmed_at DESC);
CREATE INDEX offers_session_idx ON offers (session_id, offered_at DESC);

CREATE TABLE rotation_cursors (
  user_id TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('CHEAP', 'EXPENSIVE')),
  week_start TEXT NOT NULL,
  last_dish_id TEXT NOT NULL,
  turns INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, tier, week_start)
);
