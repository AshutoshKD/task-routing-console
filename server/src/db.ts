import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

// SQLite is the single source of truth. Two partial unique indexes enforce the
// core invariants in the database itself, not only in code:
//   - at most one pending routing attempt per task
//   - at most one active (offered or accepted) assignment per task
const SCHEMA = `
CREATE TABLE IF NOT EXISTS contributors (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  expertise  TEXT NOT NULL -- JSON array
);

CREATE TABLE IF NOT EXISTS tasks (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  title              TEXT NOT NULL,
  expertise          TEXT NOT NULL,
  priority           TEXT NOT NULL CHECK (priority IN ('normal', 'high')),
  status             TEXT NOT NULL CHECK (status IN ('routing', 'offered', 'assigned', 'needs_attention', 'cancelled')),
  current_attempt_id INTEGER,
  assignee_id        TEXT REFERENCES contributors(id),
  attention_reason   TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS routing_attempts (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id         INTEGER NOT NULL REFERENCES tasks(id),
  number          INTEGER NOT NULL,
  scenario        TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('pending', 'matched', 'no_match', 'superseded', 'orphaned')),
  candidate_count INTEGER NOT NULL,
  speed           REAL NOT NULL DEFAULT 1, -- demo speed when sent; the overdue threshold uses it
  contributor_id  TEXT REFERENCES contributors(id),
  started_at      INTEGER NOT NULL,
  resolved_at     INTEGER,
  end_reason      TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_attempt_per_task
  ON routing_attempts(task_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS assignments (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id        INTEGER NOT NULL REFERENCES tasks(id),
  contributor_id TEXT NOT NULL REFERENCES contributors(id),
  source         TEXT NOT NULL CHECK (source IN ('engine', 'operator')),
  attempt_id     INTEGER REFERENCES routing_attempts(id),
  status         TEXT NOT NULL CHECK (status IN ('offered', 'accepted', 'declined', 'failed', 'withdrawn')),
  created_at     INTEGER NOT NULL,
  resolved_at    INTEGER,
  reason         TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_assignment_per_task
  ON assignments(task_id) WHERE status IN ('offered', 'accepted');

CREATE TABLE IF NOT EXISTS events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id  INTEGER REFERENCES tasks(id),
  at       INTEGER NOT NULL,
  actor    TEXT NOT NULL CHECK (actor IN ('system', 'engine', 'operator', 'contributor')),
  type     TEXT NOT NULL,
  message  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_by_task ON events(task_id, id);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openDb(file: string): DB {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}
