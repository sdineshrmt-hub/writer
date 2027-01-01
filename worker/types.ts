/**
 * Minimal structural types for the Cloudflare Workers runtime surface we use.
 * Kept local so the repository does not need @cloudflare/workers-types just to typecheck.
 */

export interface SqlCursorLike extends Iterable<Record<string, unknown>> {
  toArray?: () => Record<string, unknown>[];
  rowsWritten?: number;
  rowsRead?: number;
}

export interface SqlStorageLike {
  exec(query: string, ...bindings: unknown[]): SqlCursorLike;
}

export interface DurableObjectStorageLike {
  sql: SqlStorageLike;
  transactionSync<T>(callback: () => T): T;
}

export interface DurableObjectStateLike {
  storage: DurableObjectStorageLike;
}

export interface DurableObjectStubLike {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

export interface AssetsBindingLike {
  fetch(request: Request): Promise<Response>;
}

export interface WriterEnv {
  WRITER_DO: DurableObjectNamespaceLike;
  ASSETS: AssetsBindingLike;
  WRITER_ENCRYPTION_KEY?: string;
  WRITER_AI_TIMEOUT_MS?: string;
}
