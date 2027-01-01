import type { SecretBox } from '../server/crypto.js';
import type { Db } from '../server/db.js';
import { createAuthRouter, csrfGuard, requireAuth } from '../server/auth.js';
import { errorHandler, notFoundHandler } from '../server/errors.js';
import type { RouteContext } from '../server/routes/ctx.js';
import { createProjectsRouter } from '../server/routes/projects.js';
import { createKnowledgeRouter } from '../server/routes/knowledge.js';
import { createRulesRouter } from '../server/routes/rules.js';
import { createAiRouter } from '../server/routes/ai.js';
import { createDocumentsRouter } from '../server/routes/documents.js';
import { createOutlineRouter } from '../server/routes/outline.js';
import { createExportRouter } from '../server/routes/export.js';
import { dispatchApi, Router, type RequestLike, type ResponseLike } from './express-lite.js';

export interface WorkerApiOptions {
  db: Db;
  box: SecretBox;
  aiTimeoutMs: number;
  cookieSecure: boolean;
}

const API_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

/**
 * Build the exact same /api stack as server/app.ts, but on the Worker-compatible mini router.
 * Everything below /api is handled by the Durable Object that owns the SQLite storage.
 */
export function createWorkerApi(options: WorkerApiOptions): (request: Request) => Promise<Response> {
  const ctx: RouteContext = {
    db: options.db,
    box: options.box,
    aiTimeoutMs: options.aiTimeoutMs,
  };

  const app = Router();
  app.use((_req: RequestLike, res: ResponseLike, next: () => void) => {
    for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) {
      res.setHeader(name, value);
    }
    next();
  });

  const api = Router();
  api.use(csrfGuard);
  api.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'rankmetop-writer', time: new Date().toISOString() });
  });
  api.use('/auth', createAuthRouter(options.db, { cookieSecure: options.cookieSecure }) as never);

  const protectedApi = Router();
  protectedApi.use(requireAuth(options.db) as never);
  protectedApi.use(createProjectsRouter(ctx) as never);
  protectedApi.use(createKnowledgeRouter(ctx) as never);
  protectedApi.use(createRulesRouter(ctx) as never);
  protectedApi.use(createAiRouter(ctx) as never);
  protectedApi.use(createDocumentsRouter(ctx) as never);
  protectedApi.use(createOutlineRouter(ctx) as never);
  protectedApi.use(createExportRouter(ctx) as never);
  api.use(protectedApi as never);

  api.use(notFoundHandler as never);
  app.use('/api', api as never);
  app.use(notFoundHandler as never);
  app.use(errorHandler as never);

  return (request: Request) =>
    dispatchApi(app, request, {
      cookieSecure: options.cookieSecure,
      bodyLimitBytes: 4 * 1024 * 1024,
    });
}
