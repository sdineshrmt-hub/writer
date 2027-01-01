/**
 * Local development helper: create a demo account in the local database.
 *
 * It never fabricates AI output or "example research". It only creates a user and an empty
 * project (with the ordinary default writing rules and banned words every new project gets)
 * so you can sign in and walk through the workflow with your own AI provider configured.
 *
 * Usage:
 *   npm run seed:demo
 *   npm run seed:demo -- "Ada Lovelace" ada@example.com "a-longer-password"
 *
 * Environment: uses WRITER_DATA_DIR / WRITER_DB_PATH exactly like the server.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { dbGet, dbRun, newId, nowIso, openDatabase, transaction } from '../server/db.js';
import { hashPassword } from '../server/auth.js';
import { seedProjectDefaults } from '../server/routes/projects.js';

const envFile = resolve(process.cwd(), '.env');
if (existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // The server reports .env problems; the seed helper can ignore them.
  }
}

const name = process.argv[2]?.trim() || 'Demo Writer';
const email = (process.argv[3]?.trim() || 'demo@writer.local').toLowerCase();
const password = process.argv[4] || 'WriterDemo!2027';

if (!name) {
  console.error('Name is required.');
  process.exit(1);
}
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('Provide a valid email address.');
  process.exit(1);
}
if (password.length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}

const dataDir = resolve(process.cwd(), process.env.WRITER_DATA_DIR || 'data');
const dbPath = process.env.WRITER_DB_PATH
  ? resolve(process.cwd(), process.env.WRITER_DB_PATH)
  : resolve(dataDir, 'writer.db');

const db = openDatabase(dbPath);

try {
  const existing = dbGet<{ id: string }>(db, 'SELECT id FROM users WHERE email = ?', email);
  if (existing) {
    console.error(`An account with ${email} already exists. Nothing was changed.`);
    process.exitCode = 1;
  } else {
    const userId = newId();
    const projectId = newId();
    const now = nowIso();
    const passwordHash = await hashPassword(password);

    transaction(db, () => {
      dbRun(
        db,
        'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
        userId,
        email,
        name,
        passwordHash,
        now,
      );
      dbRun(
        db,
        `INSERT INTO projects (id, user_id, name, domain, industry, description, audience, tone, language, notes, created_at, updated_at)
         VALUES (?, ?, ?, NULL, NULL, NULL, NULL, NULL, 'English', NULL, ?, ?)`,
        projectId,
        userId,
        'Demo project',
        now,
        now,
      );
      seedProjectDefaults(db, projectId, now);
    });

    console.log('Demo account created (local development only).');
    console.log(`  Database: ${dbPath}`);
    console.log(`  Name:     ${name}`);
    console.log(`  Email:    ${email}`);
    console.log(`  Password: ${password}`);
    console.log('  Project:  Demo project (empty, with the default rules and banned words)');
    console.log('');
    console.log('Run the app, sign in with the details above, then configure your own AI provider in AI settings.');
  }
} finally {
  db.close();
}
