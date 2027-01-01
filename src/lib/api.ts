import type { ApiErrorBody } from '../../shared/types';

export interface FieldError {
  path: string;
  message: string;
}

/** Error thrown for every failed API call. Carries the server's code and field details. */
export class ApiError extends Error {
  status: number;
  code: string;
  details?: FieldError[];

  constructor(status: number, code: string, message: string, details?: FieldError[]) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** Map field-level validation details to a `field → message` record. */
  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const detail of this.details ?? []) {
      if (detail && typeof detail.path === 'string' && typeof detail.message === 'string' && !out[detail.path]) {
        out[detail.path] = detail.message;
      }
    }
    return out;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
}

function parseError(status: number, text: string): ApiError {
  let payload: ApiErrorBody | null = null;
  if (text) {
    try {
      payload = JSON.parse(text) as ApiErrorBody;
    } catch {
      payload = null;
    }
  }
  const err = payload?.error;
  const details = Array.isArray(err?.details) ? (err.details as FieldError[]) : undefined;
  return new ApiError(status, err?.code ?? 'REQUEST_FAILED', err?.message ?? `The request failed (HTTP ${status}).`, details);
}

async function rawFetch(path: string, options: RequestOptions, extra: { keepalive?: boolean } = {}): Promise<Response> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method !== 'GET') headers['X-Requested-With'] = 'writer';
  let body: BodyInit | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  try {
    return await fetch(`/api${path}`, {
      method,
      headers,
      body,
      credentials: 'same-origin',
      signal: options.signal,
      keepalive: extra.keepalive,
    });
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not reach the server. Check that it is running and try again.');
  }
}

/** Typed JSON API helper. Adds credentials and the CSRF header automatically. */
export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const res = await rawFetch(path, options);
  const text = await res.text();
  if (!res.ok) {
    const error = parseError(res.status, text);
    if (res.status === 401 && !path.startsWith('/auth/')) {
      window.dispatchEvent(new Event('writer:unauthorized'));
    }
    throw error;
  }
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(502, 'INVALID_RESPONSE', 'The server returned a response that could not be read.');
  }
}

/** Fire-and-forget save used while the page is being unloaded (keepalive fetch). */
export function apiKeepalive(path: string, options: RequestOptions): void {
  void rawFetch(path, options, { keepalive: true }).catch(() => undefined);
}

function filenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      // fall through
    }
  }
  const quoted = /filename="([^"]+)"/i.exec(header) ?? /filename=([^;]+)/i.exec(header);
  return quoted?.[1]?.trim() || fallback;
}

/** Download an authenticated file (exports) and return the saved filename. */
export async function downloadFile(path: string, fallbackName: string): Promise<string> {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin' });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw parseError(res.status, text);
  }
  const blob = await res.blob();
  const filename = filenameFromDisposition(res.headers.get('Content-Disposition'), fallbackName);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2_000);
  return filename;
}

/** Human-friendly message from any thrown value. */
export function errorMessage(error: unknown, fallback = 'Something went wrong. Please try again.'): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
