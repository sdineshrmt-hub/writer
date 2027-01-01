import { loadSecretBox } from '../server/crypto.js';
import { createWorkerApi } from './api.js';
import { asDb, DoDatabase, getOrCreateLocalKey, migrateDoDatabase } from './db-do.js';
import type { DurableObjectStateLike, WriterEnv } from './types.js';

/**
 * One Durable Object instance owns the whole SQLite database for this deployment. All API
 * requests are serialized through it, which keeps writes consistent and lets the synchronous
 * route/service code keep working unchanged.
 */
export class WriterDO {
  private api: ((request: Request) => Promise<Response>) | null = null;

  constructor(
    private readonly ctx: DurableObjectStateLike,
    private readonly env: WriterEnv,
  ) {}

  private ensureApi(): (request: Request) => Promise<Response> {
    if (this.api) return this.api;
    migrateDoDatabase(this.ctx.storage);
    const database = new DoDatabase(this.ctx.storage);

    const explicitKey = this.env.WRITER_ENCRYPTION_KEY?.trim();
    const key = explicitKey && explicitKey.length > 0 ? explicitKey : getOrCreateLocalKey(this.ctx.storage);
    const box = loadSecretBox('', key);

    const timeout = Number(this.env.WRITER_AI_TIMEOUT_MS);
    this.api = createWorkerApi({
      db: asDb(database),
      box,
      aiTimeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 120_000,
      // workers.dev and custom domains are served over HTTPS.
      cookieSecure: true,
    });
    return this.api;
  }

  async fetch(request: Request): Promise<Response> {
    const api = this.ensureApi();
    return api(request);
  }
}

export default {
  async fetch(request: Request, env: WriterEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const id = env.WRITER_DO.idFromName('global');
      const stub = env.WRITER_DO.get(id);
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
