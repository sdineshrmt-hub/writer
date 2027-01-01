import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Db } from './db.js';
import { dbGet, dbRun, newId, nowIso } from './db.js';
import { ApiError } from './errors.js';
import { mapUser, type UserRow } from './models.js';
import { parseWith } from './validation.js';

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const KEY_LENGTH = 64;
export const SESSION_COOKIE = 'writer_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UserRow;
    }
  }
}

/* ------------------------------- passwords -------------------------------- */

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LENGTH, SCRYPT_PARAMS);
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  const salt = Buffer.from(parts[4], 'hex');
  const expected = Buffer.from(parts[5], 'hex');
  try {
    const derived = await scrypt(password, salt, expected.length, { N, r, p });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/* -------------------------------- sessions -------------------------------- */

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createSession(db: Db, res: Response, userId: string, cookieSecure: boolean): void {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  dbRun(db, 'DELETE FROM sessions WHERE expires_at <= ?', new Date(now).toISOString());
  dbRun(
    db,
    'INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
    hashToken(token),
    userId,
    new Date(now + SESSION_TTL_MS).toISOString(),
    new Date(now).toISOString(),
  );
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure,
    path: '/',
    maxAge: SESSION_TTL_MS,
  });
}

export function clearSessionCookie(res: Response, cookieSecure: boolean): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: cookieSecure, path: '/' });
}

export function requireAuth(db: Db) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token) throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
    const session = dbGet<{ user_id: string; expires_at: string }>(
      db,
      'SELECT user_id, expires_at FROM sessions WHERE id = ?',
      hashToken(token),
    );
    if (!session) throw new ApiError(401, 'UNAUTHENTICATED', 'Your session is invalid. Please sign in again.');
    if (Date.parse(session.expires_at) <= Date.now()) {
      dbRun(db, 'DELETE FROM sessions WHERE id = ?', hashToken(token));
      throw new ApiError(401, 'UNAUTHENTICATED', 'Your session has expired. Please sign in again.');
    }
    const user = dbGet<UserRow>(db, 'SELECT * FROM users WHERE id = ?', session.user_id);
    if (!user) throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
    req.user = user;
    next();
  };
}

/** Require the custom header on every state-changing request (CSRF defence alongside SameSite). */
export function csrfGuard(req: Request, _res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  if (req.get('x-requested-with') !== 'writer') {
    throw new ApiError(403, 'CSRF_GUARD', 'Request blocked: missing X-Requested-With header.');
  }
  next();
}

/* ------------------------------ rate limiting ------------------------------ */

interface RateBucket {
  count: number;
  resetAt: number;
}

const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = 20;

/** Small in-memory limiter for credential endpoints (per IP + email + action). */
export class AuthRateLimiter {
  private buckets = new Map<string, RateBucket>();

  check(key: string): void {
    const now = Date.now();
    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
      if (this.buckets.size > 5000) this.prune(now);
      return;
    }
    bucket.count += 1;
    if (bucket.count > RATE_MAX) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      throw new ApiError(429, 'TOO_MANY_ATTEMPTS', `Too many attempts. Please try again in ${retryAfter} seconds.`);
    }
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}

/* --------------------------------- routes --------------------------------- */

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email address.');

const registerSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.').max(80, 'Name is too long.'),
  email: emailSchema,
  password: z.string().min(8, 'Password must be at least 8 characters.').max(200, 'Password is too long.'),
});

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required.').max(200),
});

export interface AuthRouteOptions {
  cookieSecure: boolean;
}

export function createAuthRouter(db: Db, options: AuthRouteOptions): Router {
  const router = Router();
  const limiter = new AuthRateLimiter();
  const auth = requireAuth(db);

  router.post('/register', async (req, res) => {
    const body = parseWith(registerSchema, req.body, 'Please check the registration form.');
    limiter.check(`${req.ip}|register|${body.email}`);
    const existing = dbGet<{ id: string }>(db, 'SELECT id FROM users WHERE email = ?', body.email);
    if (existing) {
      throw new ApiError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Try signing in instead.');
    }
    const id = newId();
    const now = nowIso();
    const passwordHash = await hashPassword(body.password);
    // Re-check after the async hash to close the race window.
    const raced = dbGet<{ id: string }>(db, 'SELECT id FROM users WHERE email = ?', body.email);
    if (raced) {
      throw new ApiError(409, 'EMAIL_TAKEN', 'An account with this email already exists. Try signing in instead.');
    }
    dbRun(
      db,
      'INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)',
      id,
      body.email,
      body.name,
      passwordHash,
      now,
    );
    limiter.reset(`${req.ip}|register|${body.email}`);
    createSession(db, res, id, options.cookieSecure);
    res.status(201).json({ user: mapUser({ id, email: body.email, name: body.name, password_hash: passwordHash, created_at: now }) });
  });

  router.post('/login', async (req, res) => {
    const body = parseWith(loginSchema, req.body, 'Please check the sign-in form.');
    limiter.check(`${req.ip}|login|${body.email}`);
    const user = dbGet<UserRow>(db, 'SELECT * FROM users WHERE email = ?', body.email);
    const ok = user ? await verifyPassword(body.password, user.password_hash) : false;
    if (!user || !ok) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
    }
    limiter.reset(`${req.ip}|login|${body.email}`);
    createSession(db, res, user.id, options.cookieSecure);
    res.json({ user: mapUser(user) });
  });

  router.post('/logout', (req, res) => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (token) {
      dbRun(db, 'DELETE FROM sessions WHERE id = ?', hashToken(token));
    }
    clearSessionCookie(res, options.cookieSecure);
    res.json({ ok: true });
  });

  router.get('/me', auth, (req, res) => {
    res.json({ user: mapUser(req.user as UserRow) });
  });

  return router;
}
