// The local database: chat threads, tool audits, usage, memory and the
// document index. Node's built-in SQLite (node:sqlite, Node 22+) replaces
// rusqlite, so there is no native module to compile or ship.

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { dbPath } from "./paths.mjs";

let db = null;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  folder TEXT,
  messages TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS threads_updated ON threads(updated_at DESC);

CREATE TABLE IF NOT EXISTS tool_audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  tool_name TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT '',
  path TEXT,
  approved INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',
  details TEXT
);
CREATE INDEX IF NOT EXISTS audits_time ON tool_audits(timestamp DESC);

CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  thread_id TEXT
);
CREATE INDEX IF NOT EXISTS usage_time ON usage(timestamp DESC);

CREATE TABLE IF NOT EXISTS cloud_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  host TEXT NOT NULL,
  base_url TEXT NOT NULL,
  provider_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  bytes INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 0,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS cloud_audit_time ON cloud_audit(timestamp DESC);

CREATE TABLE IF NOT EXISTS index_docs (
  path TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  indexed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS index_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_path TEXT NOT NULL,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL DEFAULT '',
  embedding BLOB,
  FOREIGN KEY (doc_path) REFERENCES index_docs(path) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS index_chunks_doc ON index_chunks(doc_path);
CREATE INDEX IF NOT EXISTS index_chunks_missing ON index_chunks(doc_path) WHERE embedding IS NULL;
CREATE VIRTUAL TABLE IF NOT EXISTS index_fts USING fts5(
  path UNINDEXED, title, body, tokenize = 'porter unicode61'
);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL DEFAULT '',
  objective TEXT NOT NULL DEFAULT '',
  budget INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS goal_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  progress TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS goal_steps_goal ON goal_steps(goal_id, seq);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  size INTEGER NOT NULL DEFAULT 0,
  modified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS notes_modified ON notes(modified DESC);

CREATE TABLE IF NOT EXISTS library_folders (
  path TEXT PRIMARY KEY,
  added_at INTEGER NOT NULL,
  last_scan_at INTEGER NOT NULL DEFAULT 0,
  indexed INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  limited INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS automations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'daily',
  hour INTEGER,
  minute INTEGER,
  interval_minutes INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_run_at INTEGER
);

CREATE TABLE IF NOT EXISTS automation_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  automation_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL,
  ok INTEGER NOT NULL DEFAULT 1,
  answer TEXT NOT NULL DEFAULT '',
  ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS automation_runs_time ON automation_runs(at DESC);

CREATE TABLE IF NOT EXISTS usage_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  thread_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS usage_ledger_time ON usage_ledger(at DESC);

-- Slice 6: bots (standing conversations), bot tasks, webhook triggers +
-- deliveries, note↔thread links, memory-sync revert copies.
CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  model TEXT,
  color TEXT NOT NULL DEFAULT '#f59e0b',
  tools TEXT NOT NULL DEFAULT '[]',
  hidden INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  template_id TEXT,
  first_message TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bot_tasks (
  id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  thread_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  pinned INTEGER NOT NULL DEFAULT 0,
  snoozed_until INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  last_answer TEXT
);
CREATE INDEX IF NOT EXISTS bot_tasks_bot ON bot_tasks(bot_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS webhook_triggers (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL DEFAULT '',
  filters TEXT NOT NULL DEFAULT '[]',
  dedupe_key TEXT,
  secret_hash TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trigger_id TEXT NOT NULL DEFAULT '',
  at INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT,
  summary TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS webhook_deliveries_trigger ON webhook_deliveries(trigger_id, at DESC);
CREATE TABLE IF NOT EXISTS note_threads (
  note_path TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  PRIMARY KEY (note_path, thread_id)
);
CREATE TABLE IF NOT EXISTS memory_reverts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_path TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  at INTEGER NOT NULL DEFAULT 0
);
`;

export function openDb() {
  if (db) return db;
  const file = dbPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Columns and tables added after the first schema shipped; additive only. */
function migrate(database) {
  const columns = (table) =>
    database.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  const docs = columns("index_docs");
  if (!docs.includes("content_hash")) {
    database.exec("ALTER TABLE index_docs ADD COLUMN content_hash TEXT NOT NULL DEFAULT ''");
  }
  if (!docs.includes("kind")) {
    database.exec("ALTER TABLE index_docs ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'");
  }
  // index_chunks arrived after index_docs/index_fts; create it if missing.
  database.exec(`CREATE TABLE IF NOT EXISTS index_chunks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_path TEXT NOT NULL,
    chunk_index INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL DEFAULT '',
    embedding BLOB,
    FOREIGN KEY (doc_path) REFERENCES index_docs(path) ON DELETE CASCADE
  )`);
  database.exec("CREATE INDEX IF NOT EXISTS index_chunks_doc ON index_chunks(doc_path)");
  // Slice 6: per-thread automations, bot threads. Additive only.
  const autoCols = columns("automations");
  if (!autoCols.includes("thread_id")) {
    database.exec("ALTER TABLE automations ADD COLUMN thread_id TEXT NOT NULL DEFAULT ''");
  }
  const threadCols = columns("threads");
  if (!threadCols.includes("bot_id")) {
    database.exec("ALTER TABLE threads ADD COLUMN bot_id TEXT NOT NULL DEFAULT ''");
  }
  // cloud_audit shipped (Rust era) without some columns; CREATE IF NOT EXISTS
  // never adds them to an existing table, so add each missing one here.
  const auditCols = columns("cloud_audit");
  const auditAdds = {
    base_url: "TEXT NOT NULL DEFAULT ''",
    provider_id: "TEXT NOT NULL DEFAULT ''",
    kind: "TEXT NOT NULL DEFAULT ''",
    summary: "TEXT NOT NULL DEFAULT ''",
    bytes: "INTEGER NOT NULL DEFAULT 0",
    ok: "INTEGER NOT NULL DEFAULT 0",
    detail: "TEXT",
  };
  for (const [col, def] of Object.entries(auditAdds)) {
    if (!auditCols.includes(col)) database.exec(`ALTER TABLE cloud_audit ADD COLUMN ${col} ${def}`);
  }
  database.exec(`CREATE TABLE IF NOT EXISTS bots (
    id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '',
    model TEXT, color TEXT NOT NULL DEFAULT '#f59e0b', tools TEXT NOT NULL DEFAULT '[]',
    hidden INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
    template_id TEXT, first_message TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL DEFAULT 0
  )`);
  database.exec(`CREATE TABLE IF NOT EXISTS bot_tasks (
    id TEXT PRIMARY KEY, bot_id TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '', thread_id TEXT, status TEXT NOT NULL DEFAULT 'open',
    pinned INTEGER NOT NULL DEFAULT 0, snoozed_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0, last_answer TEXT
  )`);
  database.exec("CREATE INDEX IF NOT EXISTS bot_tasks_bot ON bot_tasks(bot_id, updated_at DESC)");
  database.exec(`CREATE TABLE IF NOT EXISTS webhook_triggers (
    id TEXT PRIMARY KEY, automation_id TEXT NOT NULL DEFAULT '', filters TEXT NOT NULL DEFAULT '[]',
    dedupe_key TEXT, secret_hash TEXT, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL DEFAULT 0
  )`);
  database.exec(`CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT, trigger_id TEXT NOT NULL DEFAULT '',
    at INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '', dedupe_key TEXT, summary TEXT NOT NULL DEFAULT ''
  )`);
  database.exec("CREATE INDEX IF NOT EXISTS webhook_deliveries_trigger ON webhook_deliveries(trigger_id, at DESC)");
  database.exec(`CREATE TABLE IF NOT EXISTS note_threads (
    note_path TEXT NOT NULL, thread_id TEXT NOT NULL, PRIMARY KEY (note_path, thread_id)
  )`);
  database.exec(`CREATE TABLE IF NOT EXISTS memory_reverts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, note_path TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
    at INTEGER NOT NULL DEFAULT 0
  )`);
  // Slice 8: decision inbox — stored questions, durable decisions and
  // handoffs. Live tool approvals are not stored; they live in chat.mjs.
  database.exec(`CREATE TABLE IF NOT EXISTS decision_items (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'decision', title TEXT NOT NULL DEFAULT '',
    detail TEXT NOT NULL DEFAULT '', options TEXT NOT NULL DEFAULT '[]',
    thread_id TEXT, parent_thread_id TEXT, source TEXT, routed_to TEXT,
    status TEXT NOT NULL DEFAULT 'pending', answer TEXT,
    deadline_at INTEGER, created_at INTEGER NOT NULL DEFAULT 0, answered_at INTEGER
  )`);
  database.exec("CREATE INDEX IF NOT EXISTS decision_items_status ON decision_items(status, created_at DESC)");
}

export const closeDb = () => {
  if (db) {
    db.close();
    db = null;
  }
};

/** Runs a statement and returns every row. */
export const all = (sql, ...params) => openDb().prepare(sql).all(...params);

/** Runs a statement and returns the first row, or undefined. */
export const get = (sql, ...params) => openDb().prepare(sql).get(...params);

/** Runs a statement; returns { changes, lastInsertRowid }. */
export const run = (sql, ...params) => openDb().prepare(sql).run(...params);

/** Runs several statements in one transaction. */
export function tx(fn) {
  const database = openDb();
  database.exec("BEGIN");
  try {
    const result = fn(database);
    database.exec("COMMIT");
    return result;
  } catch (e) {
    database.exec("ROLLBACK");
    throw e;
  }
}

