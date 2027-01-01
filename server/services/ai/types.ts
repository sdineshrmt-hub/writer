import type { AiProviderKind } from '../../../shared/types.js';
import { ApiError } from '../../errors.js';

export interface AiConfig {
  kind: AiProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
}

export interface ChatRequest {
  system: string;
  user: string;
  /** Ask the provider for a JSON object response where the API supports it. */
  json?: boolean;
  maxTokens?: number;
  temperature?: number;
  timeoutMs: number;
  /** Optional prior assistant output, used for JSON repair and banned-word correction. */
  previousAssistant?: string;
  /** Optional follow-up user message paired with previousAssistant. */
  followUpUser?: string;
}

export interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface ChatResult {
  text: string;
  model: string;
  usage?: ChatUsage;
}

export interface ModelInfo {
  id: string;
}

/** Provider/network failure with an HTTP status and user-presentable message. */
export class AiError extends ApiError {
  /** Upstream HTTP status, when the failure came from the provider. */
  providerStatus?: number;
  /** Raw (truncated) provider message for prompts/tests — never includes our API key. */
  providerMessage?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    options: { providerStatus?: number; providerMessage?: string } = {},
  ) {
    super(status, code, message);
    this.name = 'AiError';
    this.providerStatus = options.providerStatus;
    this.providerMessage = options.providerMessage;
  }
}

/** Raised when the model replied, but the reply was not usable (invalid JSON/schema). */
export class AiResponseError extends AiError {
  constructor(message: string) {
    super(502, 'AI_INVALID_RESPONSE', message);
    this.name = 'AiResponseError';
  }
}

export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function truncate(value: string, max = 400): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}
