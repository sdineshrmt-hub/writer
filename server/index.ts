import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from './app.js';

// Load .env from the working directory when present (Node's built-in loader).
const envFile = resolve(process.cwd(), '.env');
if (existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    console.warn(`[writer] Could not load .env: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '127.0.0.1';
const dataDir = resolve(process.cwd(), process.env.WRITER_DATA_DIR || 'data');
const dbPath = process.env.WRITER_DB_PATH
  ? resolve(process.cwd(), process.env.WRITER_DB_PATH)
  : resolve(dataDir, 'writer.db');
const aiTimeoutMs = Number(process.env.WRITER_AI_TIMEOUT_MS || 120_000);
const cookieSecure = process.env.WRITER_COOKIE_SECURE === 'true';

if (!Number.isFinite(port) || port <= 0) {
  console.error('[writer] PORT must be a positive number.');
  process.exit(1);
}

const instance = createApp({
  dbPath,
  dataDir,
  aiTimeoutMs: Number.isFinite(aiTimeoutMs) ? aiTimeoutMs : 120_000,
  cookieSecure,
});

const server = instance.app.listen(port, host, () => {
  console.log(`[writer] RankMeTop Writer API + app listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  console.log(`[writer] Database: ${dbPath}`);
});

function shutdown(signal: string): void {
  console.log(`[writer] ${signal} received, shutting down…`);
  server.close(() => {
    instance.close();
    process.exit(0);
  });
  // Force exit if connections linger.
  setTimeout(() => {
    instance.close();
    process.exit(0);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
