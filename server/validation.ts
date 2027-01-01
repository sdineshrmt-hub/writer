import { z } from 'zod';
import { ApiError, badRequest } from './errors.js';

/** Validate a value against a zod schema, throwing a 400 with field-level details. */
export function parseWith<T>(schema: z.ZodType<T>, value: unknown, message = 'Invalid request.'): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      path: issue.path.join('.') || '(root)',
      message: issue.message,
    }));
    const first = details[0];
    const summary = first ? `${first.path}: ${first.message}` : message;
    throw new ApiError(400, 'VALIDATION_ERROR', `${message} ${summary}`, details);
  }
  return result.data;
}

export const idParam = z.string().min(1).max(100);

export function parseId(value: unknown, label = 'id'): string {
  const result = idParam.safeParse(value);
  if (!result.success) throw badRequest(`Invalid ${label}.`);
  return result.data;
}

/** Coerce a JSON text column into an array of strings safely. */
export function parseStringArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

/** Normalize a list of user-entered keywords/terms. */
export function cleanList(values: string[] | undefined | null, max = 60): string[] {
  if (!values) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const value = String(raw).trim().replace(/\s+/g, ' ');
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value.slice(0, 200));
    if (out.length >= max) break;
  }
  return out;
}

/** Accept either an array of strings or a comma/newline separated string. */
export function toListInput(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (typeof value === 'string') {
    return value.split(/[,\n]/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

export function slugify(value: string, fallback = 'document'): string {
  const slug = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return slug || fallback;
}

/** Normalize an optional URL field: empty → null, otherwise must be http(s). */
export function normalizeOptionalUrl(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw badRequest('Enter a valid URL starting with http:// or https://');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw badRequest('Only http:// and https:// URLs are allowed.');
  }
  if (url.username || url.password) {
    throw badRequest('URLs must not contain embedded credentials.');
  }
  return url.toString();
}

/** Validate a provider base URL. https is required; http is allowed for loopback only. */
export function normalizeBaseUrl(value: unknown): string {
  const trimmed = String(value ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) throw badRequest('Base URL is required.');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw badRequest('Base URL must be a valid URL, for example https://api.openai.com/v1');
  }
  if (url.username || url.password) {
    throw badRequest('Base URL must not contain embedded credentials.');
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (url.protocol === 'http:' && !isLoopback) {
    throw badRequest('Base URL must use https:// (plain http:// is only allowed for localhost).');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw badRequest('Base URL must use https://.');
  }
  if (url.search || url.hash) {
    throw badRequest('Base URL must not contain a query string or fragment.');
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}
