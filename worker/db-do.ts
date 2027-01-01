import { randomBytes } from 'node:crypto';
import { MIGRATIONS, type Db } from '../server/db.js';
import type { DurableObjectStorageLike, SqlCursorLike } from './types.js';

function normalizeParams(params: unknown[]): unknown[] {
  return params.map((value) => {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (typeof value === 'bigint') return Number(value);
    return value;
  });
}

function rowsOf(cursor: SqlCursorLike): Record<string, unknown>[] {
  if (typeof cursor.toArray === 'function') return cursor.toArray();
  return Array.from(cursor);
}

/**
 * A synchronous `DatabaseSync`-compatible facade over a Durable Object's SQLite storage.
 * Route and service code is written against the Node driver's prepare().get/all/run API and
 * works unchanged here; workerd's SQL storage is synchronous inside a Durable Object.
 */
export class DoDatabase {
  readonly storage: DurableObjectStorageLike;
  private txDepth = 0;

  constructor(storage: DurableObjectStorageLike) {
    this.storage = storage;
  }

  exec(sql: string): void {
    for (const statement of splitStatements(sql)) {
      this.storage.sql.exec(statement);
    }
  }

  prepare(query: string) {
    const storage = this.storage;
    const runCursor = (...params: unknown[]): SqlCursorLike =>
      storage.sql.exec(query, ...normalizeParams(params));
    return {
      get: (...params: unknown[]): unknown => {
        const rows = rowsOf(runCursor(...params));
        return rows[0];
      },
      all: (...params: unknown[]): unknown[] => rowsOf(runCursor(...params)),
      run: (...params: unknown[]): { changes: number } => {
        const cursor = runCursor(...params);
        if (typeof cursor.rowsWritten === 'number') {
          return { changes: cursor.rowsWritten };
        }
        rowsOf(cursor);
        return { changes: 1 };
      },
    };
  }

  /** Called by the shared `transaction()` helper in server/db.ts. */
  transactionSync<T>(callback: () => T): T {
    if (this.txDepth > 0) return callback();
    return this.storage.transactionSync(() => {
      this.txDepth += 1;
      try {
        return callback();
      } finally {
        this.txDepth -= 1;
      }
    });
  }

  close(): void {
    // Durable Object storage lifecycle is managed by the platform.
  }
}

function splitStatements(sql: string): string[] {
  return sql
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

/** Create/upgrade the schema using an internal metadata table (DO SQL rejects PRAGMA user_version). */
export function migrateDoDatabase(storage: DurableObjectStorageLike): void {
  storage.sql.exec('CREATE TABLE IF NOT EXISTS _writer_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const currentRows = rowsOf(
    storage.sql.exec("SELECT value FROM _writer_meta WHERE key = 'schema_version'"),
  );
  let version = Number(currentRows[0]?.value ?? 0);
  while (version < MIGRATIONS.length) {
    const migration = MIGRATIONS[version];
    storage.transactionSync(() => {
      for (const statement of splitStatements(migration)) {
        storage.sql.exec(statement);
      }
      storage.sql.exec(
        `INSERT INTO _writer_meta (key, value) VALUES ('schema_version', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        String(version + 1),
      );
    });
    version += 1;
  }
}

export function readMeta(storage: DurableObjectStorageLike, key: string): string | null {
  const rows = rowsOf(storage.sql.exec('SELECT value FROM _writer_meta WHERE key = ?', key));
  return rows.length > 0 ? String(rows[0].value) : null;
}

export function writeMeta(storage: DurableObjectStorageLike, key: string, value: string): void {
  storage.sql.exec(
    `INSERT INTO _writer_meta (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    key,
    value,
  );
}

/** Generate a 32-byte hex key once and keep it in the Durable Object when no secret is bound. */
export function getOrCreateLocalKey(storage: DurableObjectStorageLike): string {
  const existing = readMeta(storage, 'encryption_key');
  if (existing) return existing;
  const key = randomBytes(32).toString('hex');
  writeMeta(storage, 'encryption_key', key);
  return key;
}

export function asDb(database: DoDatabase): Db {
  return database as unknown as Db;
}
