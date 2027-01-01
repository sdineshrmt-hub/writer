import { AiError, truncate } from './types.js';

export interface HttpJsonResponse {
  status: number;
  ok: boolean;
  body: unknown;
  rawText: string;
}

/** fetch with timeout and uniform network error mapping. Never includes request headers in errors. */
export async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<HttpJsonResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    const name = (error as { name?: string } | null)?.name;
    if (name === 'AbortError' || name === 'TimeoutError') {
      throw new AiError(
        504,
        'AI_TIMEOUT',
        `The AI provider did not respond within ${Math.round(timeoutMs / 1000)} seconds. The request timed out; no content was changed.`,
      );
    }
    const cause = (error as { cause?: { code?: string; message?: string } } | null)?.cause;
    const detail = cause?.code || cause?.message || (error instanceof Error ? error.message : 'network error');
    throw new AiError(
      502,
      'AI_PROVIDER_UNREACHABLE',
      `Could not reach the AI provider. Check the base URL and your network connection (${truncate(String(detail), 160)}).`,
    );
  } finally {
    clearTimeout(timer);
  }

  const rawText = await response.text();
  let body: unknown = null;
  if (rawText) {
    try {
      body = JSON.parse(rawText);
    } catch {
      body = null;
    }
  }
  return { status: response.status, ok: response.ok, body, rawText };
}

/**
 * Extract a readable message from common provider error shapes. Any occurrence of the
 * configured API key is redacted, because some providers echo the rejected key back.
 */
export function extractProviderMessage(body: unknown, rawText: string, apiKey?: string | null): string {
  return redactSecrets(extractRawProviderMessage(body, rawText), [apiKey]);
}

/** Replace any occurrence of the given secret values in a message. */
export function redactSecrets(message: string, secrets: (string | null | undefined)[]): string {
  let result = message;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) result = result.split(secret).join('[redacted]');
    // Some providers echo a partially masked key (e.g. "sk-proj-…****…1234"). Redact any
    // token that starts with the key's first 8 characters so the prefix never leaks either.
    if (secret && secret.length >= 8) {
      const prefix = secret.slice(0, 8).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      result = result.replace(new RegExp(`${prefix}[^\\s"',;)\\]]*`, 'g'), '[redacted]');
    }
  }
  return result;
}

function extractRawProviderMessage(body: unknown, rawText: string): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>;
    const err = record.error;
    if (typeof err === 'string') return truncate(err);
    if (err && typeof err === 'object') {
      const message = (err as Record<string, unknown>).message;
      if (typeof message === 'string') return truncate(message);
      if (Array.isArray((err as Record<string, unknown>).errors)) {
        return truncate(JSON.stringify((err as Record<string, unknown>).errors));
      }
    }
    if (typeof record.message === 'string') return truncate(record.message);
    if (typeof record.detail === 'string') return truncate(record.detail);
    if (Array.isArray(record) && record.length > 0 && typeof record[0] === 'object') {
      const first = record[0] as Record<string, unknown>;
      if (typeof first.message === 'string') return truncate(first.message);
    }
  }
  return truncate(rawText || 'No response body');
}

/** Map an upstream HTTP failure to a clear AiError. */
export function mapHttpFailure(providerName: string, status: number, providerMessage: string): AiError {
  const suffix = providerMessage ? ` Provider said: "${truncate(providerMessage, 300)}"` : '';
  switch (status) {
    case 401:
    case 403:
      return new AiError(
        502,
        'AI_AUTH_FAILED',
        `${providerName} rejected the API key (HTTP ${status}). Check the key in AI settings.${suffix}`,
        { providerStatus: status, providerMessage },
      );
    case 402:
      return new AiError(
        502,
        'AI_QUOTA_EXCEEDED',
        `${providerName} reports insufficient credits or quota (HTTP 402).${suffix}`,
        { providerStatus: status, providerMessage },
      );
    case 404:
      return new AiError(
        502,
        'AI_MODEL_NOT_FOUND',
        `${providerName} could not find the requested model or endpoint (HTTP 404). Check the model id and base URL.${suffix}`,
        { providerStatus: status, providerMessage },
      );
    case 429:
      return new AiError(
        502,
        'AI_RATE_LIMITED',
        `${providerName} rate-limited the request (HTTP 429). Wait a moment and try again.${suffix}`,
        { providerStatus: status, providerMessage },
      );
    case 400:
    case 422:
      return new AiError(
        502,
        'AI_BAD_REQUEST',
        `${providerName} rejected the request (HTTP ${status}).${suffix}`,
        { providerStatus: status, providerMessage },
      );
    default:
      if (status >= 500) {
        return new AiError(
          502,
          'AI_PROVIDER_ERROR',
          `${providerName} is having trouble (HTTP ${status}). Try again shortly.${suffix}`,
          { providerStatus: status, providerMessage },
        );
      }
      return new AiError(502, 'AI_PROVIDER_ERROR', `${providerName} returned HTTP ${status}.${suffix}`, {
        providerStatus: status,
        providerMessage,
      });
  }
}
