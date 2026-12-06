CREATE TABLE IF NOT EXISTS timer_sessions (
  subscription_id TEXT PRIMARY KEY,
  phase TEXT NOT NULL CHECK (phase IN ('work', 'short_break', 'long_break')),
  work_count INTEGER NOT NULL,
  durations TEXT NOT NULL,
  ends_at INTEGER NOT NULL,
  notify_when_hidden INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS timer_sessions_ends_at
  ON timer_sessions (ends_at);
