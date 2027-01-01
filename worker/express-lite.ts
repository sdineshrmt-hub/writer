/**
 * A very small Express-compatible router used only by the Cloudflare Worker build.
 *
 * The API route modules were written against Express's Router/Request/Response surface and use
 * a narrow subset of it (route methods, use(), params/query/body/cookies, status/json/send/
 * setHeader/cookie/clearCookie). This module implements exactly that subset on the standard
 * Fetch API so the same route modules run unchanged inside a Durable Object. The Node build
 * continues to use the real Express 5 + cookie-parser.
 */

type NextFunction = (error?: unknown) => void;
type Handler = (req: RequestLike, res: ResponseLike, next: NextFunction) => unknown;

interface RouteLayer {
  kind: 'route';
  method: string;
  pattern: string;
  handlers: Handler[];
}

interface MiddlewareLayer {
  kind: 'middleware';
  prefix: string;
  fn: Handler;
}

interface MountLayer {
  kind: 'mount';
  prefix: string;
  router: RouterLike;
}

type Layer = RouteLayer | MiddlewareLayer | MountLayer;

interface RouterLike {
  stack: Layer[];
  use: (...args: unknown[]) => RouterLike;
  get: (path: string, ...handlers: Handler[]) => RouterLike;
  post: (path: string, ...handlers: Handler[]) => RouterLike;
  put: (path: string, ...handlers: Handler[]) => RouterLike;
  patch: (path: string, ...handlers: Handler[]) => RouterLike;
  delete: (path: string, ...handlers: Handler[]) => RouterLike;
}

export interface RequestLike {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string | undefined>;
  body: Record<string, unknown>;
  params: Record<string, string>;
  query: Record<string, string>;
  cookies: Record<string, string>;
  ip: string;
  user?: unknown;
  get(name: string): string | undefined;
}

interface CookieOptions {
  httpOnly?: boolean;
  sameSite?: string;
  secure?: boolean;
  path?: string;
  maxAge?: number;
}

export class ResponseLike {
  statusCode = 200;
  headersSent = false;
  finished = false;
  private headers = new Map<string, string[]>();
  private body: BodyInit | null = null;

  setHeader(name: string, value: number | string | readonly string[]): this {
    const key = name.toLowerCase();
    const values = Array.isArray(value) ? value.map(String) : [String(value)];
    this.headers.set(key, values);
    return this;
  }

  getHeader(name: string): string | undefined {
    const values = this.headers.get(name.toLowerCase());
    return values ? values[0] : undefined;
  }

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  json(payload: unknown): this {
    if (!this.headers.has('content-type')) {
      this.setHeader('content-type', 'application/json; charset=utf-8');
    }
    this.body = JSON.stringify(payload);
    this.finished = true;
    this.headersSent = true;
    return this;
  }

  send(payload: unknown): this {
    if (payload === undefined || payload === null) return this.end();
    if (typeof payload === 'string') {
      if (!this.headers.has('content-type')) {
        this.setHeader('content-type', 'text/html; charset=utf-8');
      }
      this.body = payload;
    } else if (payload instanceof Uint8Array) {
      this.body = payload as unknown as BodyInit;
    } else {
      return this.json(payload);
    }
    this.finished = true;
    this.headersSent = true;
    return this;
  }

  end(payload?: string): this {
    if (payload !== undefined) this.body = payload;
    this.finished = true;
    this.headersSent = true;
    return this;
  }

  type(value: string): this {
    const normalized = value.includes('/') ? value : `text/${value}`;
    this.setHeader('content-type', `${normalized}; charset=utf-8`);
    return this;
  }

  cookie(name: string, value: string, options: CookieOptions = {}): this {
    this.appendSetCookie(serializeCookie(name, value, options));
    return this;
  }

  clearCookie(name: string, options: CookieOptions = {}): this {
    this.appendSetCookie(serializeCookie(name, '', { ...options, maxAge: 0 }));
    return this;
  }

  private appendSetCookie(header: string): void {
    const existing = this.headers.get('set-cookie') ?? [];
    this.headers.set('set-cookie', [...existing, header]);
  }

  toResponse(extraHeaders?: Record<string, string>): Response {
    const headers = new Headers();
    for (const [name, values] of this.headers) {
      for (const value of values) headers.append(name, value);
    }
    if (extraHeaders) {
      for (const [name, value] of Object.entries(extraHeaders)) {
        if (!headers.has(name)) headers.set(name, value);
      }
    }
    const status = this.statusCode;
    const nullBody = status === 204 || status === 205 || status === 304;
    return new Response(nullBody ? null : this.body, { status, headers });
  }
}

function serializeCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge / 1000))}`);
  }
  parts.push(`Path=${options.path ?? '/'}`);
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.sameSite) {
    const sameSite = options.sameSite.toLowerCase();
    parts.push(`SameSite=${sameSite.charAt(0).toUpperCase()}${sameSite.slice(1)}`);
  }
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

function normalizePrefix(value: string): string {
  let out = value.trim();
  if (!out.startsWith('/')) out = `/${out}`;
  out = out.replace(/\/+/g, '/');
  if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
  return out;
}

function joinPaths(prefix: string, path: string): string {
  if (!prefix || prefix === '/') return normalizePrefix(path);
  if (!path || path === '/') return normalizePrefix(prefix);
  return normalizePrefix(`${prefix}/${path}`);
}

function isRouter(value: unknown): value is RouterLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { stack?: unknown }).stack) &&
    typeof (value as { use?: unknown }).use === 'function'
  );
}

export class MiniRouter implements RouterLike {
  stack: Layer[] = [];

  use(...args: unknown[]): this {
    let prefix = '/';
    let rest = args;
    if (typeof args[0] === 'string') {
      prefix = normalizePrefix(args[0]);
      rest = args.slice(1);
    }
    for (const item of rest.flat()) {
      if (typeof item === 'function') {
        this.stack.push({ kind: 'middleware', prefix, fn: item as Handler });
      } else if (isRouter(item)) {
        this.stack.push({ kind: 'mount', prefix, router: item });
      } else {
        throw new Error('Unsupported middleware registered on the worker router.');
      }
    }
    return this;
  }

  private addRoute(method: string, path: string, handlers: Handler[]): this {
    this.stack.push({
      kind: 'route',
      method: method.toUpperCase(),
      pattern: normalizePrefix(path),
      handlers: handlers.flat(),
    });
    return this;
  }

  get(path: string, ...handlers: Handler[]): this {
    return this.addRoute('GET', path, handlers);
  }

  post(path: string, ...handlers: Handler[]): this {
    return this.addRoute('POST', path, handlers);
  }

  put(path: string, ...handlers: Handler[]): this {
    return this.addRoute('PUT', path, handlers);
  }

  patch(path: string, ...handlers: Handler[]): this {
    return this.addRoute('PATCH', path, handlers);
  }

  delete(path: string, ...handlers: Handler[]): this {
    return this.addRoute('DELETE', path, handlers);
  }
}

export function Router(options?: { caseSensitive?: boolean }): MiniRouter {
  void options;
  return new MiniRouter();
}

type FlatLayer =
  | { kind: 'route'; method: string; pattern: string; handlers: Handler[] }
  | { kind: 'middleware'; prefix: string; fn: Handler };

function flatten(router: RouterLike, prefix: string, out: FlatLayer[]): void {
  for (const layer of router.stack) {
    if (layer.kind === 'route') {
      out.push({
        kind: 'route',
        method: layer.method,
        pattern: joinPaths(prefix, layer.pattern),
        handlers: layer.handlers,
      });
    } else if (layer.kind === 'middleware') {
      const mountPrefix = normalizePrefix(prefix);
      const combined =
        mountPrefix === '/' ? normalizePrefix(layer.prefix) : joinPaths(prefix, layer.prefix);
      out.push({ kind: 'middleware', prefix: combined, fn: layer.fn });
    } else {
      flatten(layer.router, joinPaths(prefix, layer.prefix), out);
    }
  }
}

function matchesPrefix(path: string, prefix: string): boolean {
  if (prefix === '/') return true;
  return path === prefix || path.startsWith(`${prefix}/`);
}

function matchRoute(path: string, pattern: string): Record<string, string> | null {
  const cleanPath = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  const cleanPattern = pattern.length > 1 && pattern.endsWith('/') ? pattern.slice(0, -1) : pattern;
  const pathParts = cleanPath.split('/').filter(Boolean);
  const patternParts = cleanPattern.split('/').filter(Boolean);
  if (pathParts.length !== patternParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patternParts.length; i += 1) {
    const expected = patternParts[i];
    const actual = pathParts[i];
    if (expected.startsWith(':')) {
      try {
        params[expected.slice(1)] = decodeURIComponent(actual);
      } catch {
        params[expected.slice(1)] = actual;
      }
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
}

function parseCookies(header: string | null): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      result[name] = decodeURIComponent(raw);
    } catch {
      result[name] = raw;
    }
  }
  return result;
}

export interface DispatchOptions {
  bodyLimitBytes?: number;
  cookieSecure?: boolean;
  extraHeaders?: Record<string, string>;
}

export async function dispatchApi(
  router: RouterLike,
  request: Request,
  options: DispatchOptions = {},
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const headersObj: Record<string, string | undefined> = {};
  for (const [name, value] of request.headers) headersObj[name.toLowerCase()] = value;

  const res = new ResponseLike();
  const req: RequestLike = {
    method: request.method.toUpperCase(),
    url: `${path}${url.search}`,
    path,
    headers: headersObj,
    body: {},
    params: {},
    query: Object.fromEntries(url.searchParams),
    cookies: parseCookies(request.headers.get('cookie')),
    ip:
      request.headers.get('cf-connecting-ip') ??
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
      '127.0.0.1',
    get(name: string): string | undefined {
      return request.headers.get(name) ?? undefined;
    },
  };

  const limit = options.bodyLimitBytes ?? 4 * 1024 * 1024;
  const method = req.method;
  let parseError: unknown = null;
  if (method !== 'GET' && method !== 'HEAD') {
    const contentLength = Number(request.headers.get('content-length') ?? NaN);
    if (Number.isFinite(contentLength) && contentLength > limit) {
      parseError = Object.assign(new Error('Payload too large'), { type: 'entity.too.large' });
    } else {
      const text = await request.text();
      if (text.length > limit) {
        parseError = Object.assign(new Error('Payload too large'), { type: 'entity.too.large' });
      } else if (text.trim().length > 0) {
        try {
          const parsed: unknown = JSON.parse(text);
          req.body = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
        } catch {
          parseError = Object.assign(new Error('Invalid JSON'), { type: 'entity.parse.failed' });
        }
      }
    }
  }

  const layers: FlatLayer[] = [];
  flatten(router, '/', layers);

  // The final Express error handler has arity 4; find it up front so parse/middleware/route
  // errors thrown before its position in the stack are still routed through it.
  let errorHandlerFn: Handler | null = null;
  for (const layer of layers) {
    if (layer.kind === 'middleware' && ((layer.fn as unknown as { length?: number }).length ?? 0) >= 4) {
      errorHandlerFn = layer.fn;
    }
  }
  try {
    if (parseError) throw parseError;
    for (const layer of layers) {
      if (res.finished) break;
      if (layer.kind === 'middleware') {
        if (((layer.fn as unknown as { length?: number }).length ?? 0) >= 4) {
          continue;
        }
        if (!matchesPrefix(path, layer.prefix)) continue;
        let nextCalled = false;
        const next: NextFunction = (error) => {
          nextCalled = true;
          if (error) throw error;
        };
        await layer.fn(req as never, res as never, next);
        if (res.finished) break;
        if (!nextCalled) break;
        continue;
      }

      if (layer.method !== method && !(method === 'HEAD' && layer.method === 'GET')) continue;
      const params = matchRoute(path, layer.pattern);
      if (!params) continue;
      (req as { params: Record<string, string> }).params = params;

      let stopped = false;
      for (const handler of layer.handlers) {
        let nextCalled = false;
        const next: NextFunction = (error) => {
          nextCalled = true;
          if (error) throw error;
        };
        await handler(req as never, res as never, next);
        if (res.finished) {
          stopped = true;
          break;
        }
        if (!nextCalled) {
          stopped = true;
          break;
        }
      }
      if (res.finished || stopped) break;
    }

    if (!res.finished) {
      // No route matched: let the router's own notFoundHandler have a chance if it was skipped.
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found.' } });
    }
  } catch (error) {
    if (res.headersSent) {
      res.end();
    } else if (errorHandlerFn) {
      try {
        await (errorHandlerFn as unknown as (e: unknown, r: unknown, s: unknown, n: NextFunction) => unknown)(
          error,
          req,
          res,
          () => {},
        );
      } catch {
        res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the server. Please try again.' } });
      }
    } else {
      res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the server. Please try again.' } });
    }
  }

  return res.toResponse(options.extraHeaders);
}
