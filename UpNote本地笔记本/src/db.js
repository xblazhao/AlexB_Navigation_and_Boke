import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);

export function hasSqlite() {
  try {
    require('node:sqlite');
    return true;
  } catch {
    return false;
  }
}

export function loadDatabaseSync() {
  try {
    return require('node:sqlite').DatabaseSync;
  } catch (error) {
    const err = new Error('当前 Node.js 不支持内置 node:sqlite，请使用 Node.js 22.12+ 并附加 --experimental-sqlite 参数。');
    err.code = 'NO_SQLITE';
    err.cause = error;
    throw err;
  }
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS spaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT DEFAULT '',
  sort_order INTEGER DEFAULT 0,
  created_at TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS notebooks (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  slug TEXT DEFAULT '',
  color TEXT DEFAULT '',
  icon TEXT DEFAULT '',
  sort_order INTEGER DEFAULT 0,
  collapsed INTEGER DEFAULT 0,
  hidden INTEGER DEFAULT 0,
  source TEXT DEFAULT 'local',
  remote_category_id TEXT,
  category_record_id TEXT,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notebooks_space ON notebooks(space_id);
CREATE INDEX IF NOT EXISTS idx_notebooks_parent ON notebooks(parent_id);
CREATE INDEX IF NOT EXISTS idx_notebooks_remote_cat ON notebooks(remote_category_id);
CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  remote_id TEXT UNIQUE,
  name TEXT NOT NULL,
  slug TEXT DEFAULT '',
  remote_version INTEGER DEFAULT 0,
  data_json TEXT DEFAULT '{}',
  base_json TEXT DEFAULT '{}',
  dirty INTEGER DEFAULT 0,
  deleted INTEGER DEFAULT 0,
  local_rev INTEGER DEFAULT 1,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tags_name ON tags(name);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  remote_type TEXT,
  remote_id TEXT,
  remote_version INTEGER DEFAULT 0,
  base_json TEXT DEFAULT '{}',
  data_json TEXT NOT NULL DEFAULT '{}',
  note_type TEXT DEFAULT 'local',
  kind TEXT DEFAULT 'note',
  title TEXT DEFAULT '',
  body TEXT DEFAULT '',
  excerpt TEXT DEFAULT '',
  preview TEXT DEFAULT '',
  slug TEXT DEFAULT '',
  status TEXT DEFAULT 'draft',
  publish_at TEXT,
  category_id TEXT,
  library_book_id TEXT,
  allow_comments INTEGER DEFAULT 1,
  pinned INTEGER DEFAULT 0,
  bookmarked INTEGER DEFAULT 0,
  favorite INTEGER DEFAULT 0,
  archived INTEGER DEFAULT 0,
  trashed INTEGER DEFAULT 0,
  trashed_at TEXT,
  locked INTEGER DEFAULT 0,
  lock_hash TEXT,
  sync_enabled INTEGER DEFAULT 0,
  pending_delete INTEGER DEFAULT 0,
  has_todo INTEGER DEFAULT 0,
  word_count INTEGER DEFAULT 0,
  local_rev INTEGER DEFAULT 1,
  dirty INTEGER DEFAULT 0,
  conflict INTEGER DEFAULT 0,
  created_at TEXT,
  updated_at TEXT,
  UNIQUE(remote_type, remote_id)
);
CREATE INDEX IF NOT EXISTS idx_notes_category ON notes(category_id);
CREATE INDEX IF NOT EXISTS idx_notes_status ON notes(status);
CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at);
CREATE INDEX IF NOT EXISTS idx_notes_pinned ON notes(pinned);
CREATE INDEX IF NOT EXISTS idx_notes_bookmarked ON notes(bookmarked);
CREATE TABLE IF NOT EXISTS note_notebooks (
  note_id TEXT NOT NULL,
  notebook_id TEXT NOT NULL,
  is_primary INTEGER DEFAULT 0,
  manual INTEGER DEFAULT 1,
  PRIMARY KEY(note_id, notebook_id)
);
CREATE INDEX IF NOT EXISTS idx_note_notebooks_nb ON note_notebooks(notebook_id);
CREATE TABLE IF NOT EXISTS note_tags (
  note_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY(note_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_note_tags_tag ON note_tags(tag_id);
CREATE TABLE IF NOT EXISTS note_links (
  source_note_id TEXT NOT NULL,
  target_text TEXT NOT NULL,
  target_note_id TEXT,
  target_slug TEXT,
  target_kind TEXT,
  target_remote_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_note_links_src ON note_links(source_note_id);
CREATE INDEX IF NOT EXISTS idx_note_links_target ON note_links(target_note_id);
CREATE INDEX IF NOT EXISTS idx_note_links_remote ON note_links(target_remote_id);
CREATE TABLE IF NOT EXISTS conflict_log (
  id TEXT PRIMARY KEY,
  subject_key TEXT,
  remote_id TEXT,
  title TEXT,
  strategy TEXT NOT NULL,
  preserved_note_id TEXT,
  base_json TEXT DEFAULT '{}',
  local_json TEXT DEFAULT '{}',
  remote_json TEXT DEFAULT '{}',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS remote_records (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  remote_id TEXT,
  remote_version INTEGER DEFAULT 0,
  data_json TEXT NOT NULL DEFAULT '{}',
  base_json TEXT NOT NULL DEFAULT '{}',
  dirty INTEGER DEFAULT 0,
  deleted INTEGER DEFAULT 0,
  local_rev INTEGER DEFAULT 1,
  pending_delete INTEGER DEFAULT 0,
  updated_at TEXT,
  created_at TEXT,
  UNIQUE(type, remote_id)
);
CREATE INDEX IF NOT EXISTS idx_remote_records_type ON remote_records(type);
CREATE TABLE IF NOT EXISTS note_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id TEXT NOT NULL,
  title TEXT DEFAULT '',
  body TEXT DEFAULT '',
  snapshot_json TEXT DEFAULT '{}',
  source TEXT DEFAULT 'local',
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_note_history_note ON note_history(note_id, id);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mime TEXT DEFAULT 'application/octet-stream',
  size INTEGER DEFAULT 0,
  sha256 TEXT DEFAULT '',
  path TEXT NOT NULL,
  note_id TEXT,
  remote_drive_id TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  title TEXT DEFAULT '',
  body TEXT DEFAULT '',
  kind TEXT DEFAULT 'note',
  sync_to_blog INTEGER DEFAULT 0,
  builtin INTEGER DEFAULT 0,
  created_at TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS sync_outbox (
  subject_key TEXT PRIMARY KEY,
  subject_kind TEXT NOT NULL,
  type TEXT NOT NULL,
  remote_id TEXT,
  base_version INTEGER DEFAULT 0,
  op TEXT DEFAULT 'upsert',
  payload_json TEXT NOT NULL DEFAULT '{}',
  local_rev INTEGER DEFAULT 1,
  client_key TEXT NOT NULL,
  mutation_id TEXT NOT NULL,
  attempts INTEGER DEFAULT 0,
  next_retry_at INTEGER DEFAULT 0,
  blocked INTEGER DEFAULT 0,
  review_required INTEGER NOT NULL DEFAULT 0,
  last_error TEXT DEFAULT '',
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_retry ON sync_outbox(next_retry_at);
CREATE TABLE IF NOT EXISTS sync_tombstones (
  type TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  PRIMARY KEY (type, remote_id)
);
CREATE TABLE IF NOT EXISTS conflicts (
  id TEXT PRIMARY KEY,
  subject_key TEXT UNIQUE NOT NULL,
  subject_kind TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT DEFAULT '',
  base_json TEXT DEFAULT '{}',
  local_json TEXT DEFAULT '{}',
  remote_json TEXT DEFAULT '{}',
  remote_version INTEGER DEFAULT 0,
  remote_item_json TEXT,
  code TEXT DEFAULT 'VERSION_CONFLICT',
  message TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS action_queue (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  attempts INTEGER DEFAULT 0,
  next_retry_at INTEGER DEFAULT 0,
  last_error TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS action_results (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  result_json TEXT DEFAULT 'null',
  ok INTEGER DEFAULT 1,
  message TEXT DEFAULT '',
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS deleted_backups (
  id TEXT PRIMARY KEY,
  origin_type TEXT,
  origin_remote_id TEXT,
  title TEXT,
  snapshot_json TEXT,
  created_at TEXT
);
`;

export function openDatabase(dbPath) {
  const DatabaseSync = loadDatabaseSync();
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL;');
  db.exec('PRAGMA foreign_keys=ON;');
  db.exec('PRAGMA busy_timeout=5000;');
  db.exec(SCHEMA_SQL);
  const ensureColumn = (table, column, ddl) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (cols.some((c) => c.name === column)) return;
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`); } catch { /* concurrent/existing column */ }
  };
  ensureColumn('note_links', 'target_remote_id', 'TEXT');
  ensureColumn('sync_outbox', 'review_required', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('tags', 'local_only', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('conflicts', 'code', "TEXT DEFAULT 'VERSION_CONFLICT'");
  ensureColumn('conflicts', 'message', "TEXT DEFAULT ''");

  let depth = 0;
  function transaction(fn) {
    const level = depth;
    if (level === 0) db.exec('BEGIN IMMEDIATE');
    else db.exec(`SAVEPOINT nb_sp_${level}`);
    depth++;
    let result;
    try {
      result = fn();
      if (level === 0) db.exec('COMMIT');
      else db.exec(`RELEASE nb_sp_${level}`);
    } catch (error) {
      try {
        if (level === 0) db.exec('ROLLBACK');
        else {
          db.exec(`ROLLBACK TO nb_sp_${level}`);
          db.exec(`RELEASE nb_sp_${level}`);
        }
      } catch {
        // keep original error
      }
      throw error;
    } finally {
      depth--;
    }
    if (!depth) api.afterCommit?.();
    return result;
  }

  const cache = new Map();
  function stmt(sql) {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  }

  const api = {
    raw: db,
    transaction,
    run(sql, ...params) {
      const result = stmt(sql).run(...params);
      if (!depth && /\bnotes\b/i.test(sql)) api.afterCommit?.();
      return result;
    },
    get(sql, ...params) {
      return stmt(sql).get(...params);
    },
    all(sql, ...params) {
      return stmt(sql).all(...params);
    },
    exec(sql) {
      db.exec(sql);
    },
    getSetting(key, fallback = null) {
      const row = stmt('SELECT value FROM settings WHERE key=?').get(key);
      if (!row) return fallback;
      try {
        return JSON.parse(row.value);
      } catch {
        return fallback;
      }
    },
    setSetting(key, value) {
      stmt('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run(key, JSON.stringify(value));
      if (!depth && key === "app_lock") api.afterCommit?.();
    },
    getState(key, fallback = null) {
      const row = stmt('SELECT value FROM sync_state WHERE key=?').get(key);
      return row ? row.value : fallback;
    },
    setState(key, value) {
      stmt('INSERT INTO sync_state(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run(key, String(value));
    },
    close() {
      cache.clear();
      try {
        db.close();
      } catch {
        // already closed
      }
    },
  };
  return api;
}
