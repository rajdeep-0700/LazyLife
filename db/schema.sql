-- LazyLife D1 schema. Run with:
--   npm run db:local      (local dev)
--   npm run db:remote     (deployed)

CREATE TABLE IF NOT EXISTS emails (
  id TEXT PRIMARY KEY,
  gmail_id TEXT NOT NULL UNIQUE,
  thread_id TEXT,
  from_addr TEXT NOT NULL,
  from_name TEXT,
  subject TEXT,
  snippet TEXT,
  received_at INTEGER NOT NULL,
  labels TEXT,
  category TEXT,
  is_urgent INTEGER NOT NULL DEFAULT 0,
  raw TEXT,
  fetched_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_emails_received ON emails (received_at DESC);
CREATE INDEX IF NOT EXISTS idx_emails_category ON emails (category, received_at DESC);

CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  section TEXT,
  room TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY,
  external_id TEXT NOT NULL UNIQUE,
  course_id TEXT,
  course_name TEXT,
  title TEXT NOT NULL,
  description TEXT,
  due_at INTEGER,
  state TEXT,
  link TEXT,
  source TEXT NOT NULL CHECK (source IN ('api', 'gmail')),
  fetched_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assignments_due ON assignments (due_at);

CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY,
  subject_code TEXT NOT NULL,
  subject_name TEXT,
  component TEXT NOT NULL,
  attended INTEGER,
  held INTEGER,
  pct REAL,
  captured_at INTEGER NOT NULL,
  semester TEXT
);

CREATE INDEX IF NOT EXISTS idx_attendance_subject ON attendance (subject_code, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_semester ON attendance (semester, captured_at DESC);

CREATE TABLE IF NOT EXISTS exams (
  id TEXT PRIMARY KEY,
  external_id TEXT NOT NULL UNIQUE,
  course TEXT,
  exam_type TEXT,
  starts_at INTEGER,
  room TEXT,
  source TEXT NOT NULL,
  captured_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_exams_starts ON exams (starts_at);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  dedupe_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  priority INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  read_at INTEGER,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts (created_at DESC);

CREATE TABLE IF NOT EXISTS sync_state (
  job TEXT PRIMARY KEY,
  last_run_at INTEGER,
  last_success_at INTEGER,
  status TEXT,
  error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS oauth (
  provider TEXT PRIMARY KEY,
  email TEXT,
  refresh_token TEXT,
  scope TEXT,
  updated_at INTEGER NOT NULL,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rules (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  pattern TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 4,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('attendance_threshold', '0.75'),
  ('quiet_hours_start', '22:00'),
  ('quiet_hours_end', '07:00'),
  ('timezone', 'Asia/Kolkata'),
  ('alert_daily_cap', '20');
