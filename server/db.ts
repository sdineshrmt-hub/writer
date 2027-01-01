import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Database handle used by the server. In Node this is a `node:sqlite` DatabaseSync; on
 * Cloudflare Workers it is the Durable Object SQL adapter in `worker/db-do.ts`, which exposes
 * the same synchronous prepare()/exec() surface. Keep this a type-only reference so importing
 * helpers/migrations into the Worker bundle never loads `node:sqlite` at runtime.
 */
export type Db = import('node:sqlite').DatabaseSync;

/**
 * Append-only migrations. Each entry upgrades the schema by one version
 * (tracked through PRAGMA user_version). Never edit a shipped migration.
 */
export const MIGRATIONS: string[] = [
  // v1 — initial MVP schema
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_sessions_user ON sessions(user_id);

  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    domain TEXT,
    industry TEXT,
    description TEXT,
    audience TEXT,
    tone TEXT,
    language TEXT NOT NULL DEFAULT 'English',
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_projects_user ON projects(user_id);

  CREATE TABLE knowledge_entries (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    source_url TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_knowledge_project ON knowledge_entries(project_id);

  CREATE TABLE writing_rules (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    instruction TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Style',
    enabled INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_rules_project ON writing_rules(project_id);

  CREATE TABLE banned_words (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    term TEXT NOT NULL,
    suggestion TEXT,
    severity TEXT NOT NULL DEFAULT 'warn',
    is_regex INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_banned_project ON banned_words(project_id);

  CREATE TABLE ai_providers (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key_enc TEXT,
    api_key_last4 TEXT,
    model TEXT NOT NULL DEFAULT '',
    temperature REAL NOT NULL DEFAULT 0.7,
    max_tokens INTEGER NOT NULL DEFAULT 4096,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_providers_user ON ai_providers(user_id);

  CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'blog_post',
    primary_keyword TEXT NOT NULL DEFAULT '',
    secondary_keywords TEXT NOT NULL DEFAULT '[]',
    search_intent TEXT NOT NULL DEFAULT 'informational',
    audience TEXT NOT NULL DEFAULT '',
    tone TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT 'English',
    target_words INTEGER NOT NULL DEFAULT 1500,
    cta TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    brief_json TEXT,
    brief_generated_at TEXT,
    brief_provider TEXT,
    brief_model TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_documents_project ON documents(project_id);
  CREATE INDEX idx_documents_user ON documents(user_id);

  CREATE TABLE sections (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    level INTEGER NOT NULL DEFAULT 2,
    heading TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    key_points TEXT NOT NULL DEFAULT '[]',
    keywords TEXT NOT NULL DEFAULT '[]',
    target_words INTEGER NOT NULL DEFAULT 300,
    content_html TEXT NOT NULL DEFAULT '',
    content_json TEXT,
    word_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'empty',
    generation_mode TEXT,
    generated_at TEXT,
    generated_model TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_sections_document ON sections(document_id, position);
  `,
];

export function openDatabase(dbPath: string): Db {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  // Loaded through getBuiltinModule so the production bundler keeps the `node:` protocol intact
  // (tsup's external handling rewrites `node:sqlite` to the non-existent bare specifier `sqlite`).
  const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
  const db = new sqlite.DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  let version = row?.user_version ?? 0;
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version];
    db.exec('BEGIN');
    try {
      db.exec(sql);
      version += 1;
      db.exec(`PRAGMA user_version = ${version}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(): string {
  return crypto.randomUUID();
}

/**
 * Run a function inside a transaction, rolling back on any thrown error.
 * Node's SQLite driver uses explicit BEGIN/COMMIT; the Workers Durable Object adapter exposes
 * `transactionSync(fn)` instead (workerd's SQL storage rejects manual transaction statements).
 */
export function transaction<T>(db: Db, fn: () => T): T {
  const doTransaction = (db as unknown as { transactionSync?: <R>(callback: () => R) => R })
    .transactionSync;
  if (typeof doTransaction === 'function') {
    return doTransaction.call(db, fn) as T;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback failure, surface original error
    }
    throw error;
  }
}

type SqlParam = string | number | bigint | null | Uint8Array;

export function dbAll<T>(db: Db, sql: string, ...params: SqlParam[]): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}

export function dbGet<T>(db: Db, sql: string, ...params: SqlParam[]): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}

export function dbRun(db: Db, sql: string, ...params: SqlParam[]): { changes: number } {
  const result = db.prepare(sql).run(...params);
  return { changes: Number(result.changes) };
}

export function boolToInt(value: boolean): number {
  return value ? 1 : 0;
}
