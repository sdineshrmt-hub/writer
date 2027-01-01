import express, { Router, type Express } from 'express';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDatabase, type Db } from './db.js';
import { loadSecretBox, type SecretBox } from './crypto.js';
import { createAuthRouter, csrfGuard, requireAuth } from './auth.js';
import { errorHandler, notFoundHandler } from './errors.js';
import type { RouteContext } from './routes/ctx.js';
import { createProjectsRouter } from './routes/projects.js';
import { createKnowledgeRouter } from './routes/knowledge.js';
import { createRulesRouter } from './routes/rules.js';
import { createAiRouter } from './routes/ai.js';
import { createDocumentsRouter } from './routes/documents.js';
import { createOutlineRouter } from './routes/outline.js';
import { createExportRouter } from './routes/export.js';

export interface AppOptions {
  dbPath: string;
  dataDir: string;
  encryptionKey?: string;
  aiTimeoutMs?: number;
  cookieSecure?: boolean;
  /** Directory containing the built SPA. Defaults to ./dist/client; pass null to disable. */
  clientDistDir?: string | null;
}

export interface AppInstance {
  app: Express;
  db: Db;
  box: SecretBox;
  close: () => void;
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

export function createApp(options: AppOptions): AppInstance {
  const db = openDatabase(options.dbPath);
  const box = loadSecretBox(options.dataDir, options.encryptionKey);
  const ctx: RouteContext = {
    db,
    box,
    aiTimeoutMs: options.aiTimeoutMs ?? 120_000,
  };

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '4mb' }));
  app.use(cookieParser());

  /* --------------------------------- /api --------------------------------- */

  const api = Router();
  api.use(csrfGuard);
  api.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'rankmetop-writer', time: new Date().toISOString() });
  });
  api.use('/auth', createAuthRouter(db, { cookieSecure: options.cookieSecure ?? false }));

  const protectedApi = Router();
  protectedApi.use(requireAuth(db));
  protectedApi.use(createProjectsRouter(ctx));
  protectedApi.use(createKnowledgeRouter(ctx));
  protectedApi.use(createRulesRouter(ctx));
  protectedApi.use(createAiRouter(ctx));
  protectedApi.use(createDocumentsRouter(ctx));
  protectedApi.use(createOutlineRouter(ctx));
  protectedApi.use(createExportRouter(ctx));
  api.use(protectedApi);

  api.use(notFoundHandler);
  app.use('/api', api);

  /* ------------------------------ built client ----------------------------- */

  const clientDir =
    options.clientDistDir === undefined ? resolve(process.cwd(), 'dist', 'client') : options.clientDistDir;
  if (clientDir && existsSync(join(clientDir, 'index.html'))) {
    app.use(
      express.static(clientDir, {
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
          else res.setHeader('Cache-Control', 'public, max-age=3600');
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(join(clientDir, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  let closed = false;
  return {
    app,
    db,
    box,
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
