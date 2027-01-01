import type { AiConfig, ChatRequest, ChatResult, ModelInfo } from './types.js';
import { AiError } from './types.js';
import { openaiChat, openaiListModels } from './openai.js';
import { anthropicChat, anthropicListModels } from './anthropic.js';
import { geminiChat, geminiListModels } from './gemini.js';

export { AiError, AiResponseError } from './types.js';
export type { AiConfig, ChatRequest, ChatResult, ModelInfo } from './types.js';

/** Send a chat request through the configured adapter. Always a real network call. */
export async function chat(config: AiConfig, request: ChatRequest): Promise<ChatResult> {
  switch (config.kind) {
    case 'openai':
      return openaiChat(config, request);
    case 'anthropic':
      return anthropicChat(config, request);
    case 'gemini':
      return geminiChat(config, request);
    default:
      throw new AiError(500, 'AI_UNSUPPORTED_PROVIDER', `Unsupported AI provider kind: ${String(config.kind)}`);
  }
}

export async function listModels(config: AiConfig, timeoutMs = 20000): Promise<ModelInfo[]> {
  switch (config.kind) {
    case 'openai':
      return openaiListModels(config, timeoutMs);
    case 'anthropic':
      return anthropicListModels(config, timeoutMs);
    case 'gemini':
      return geminiListModels(config, timeoutMs);
    default:
      throw new AiError(500, 'AI_UNSUPPORTED_PROVIDER', `Unsupported AI provider kind: ${String(config.kind)}`);
  }
}

export interface TestResult {
  ok: boolean;
  model?: string;
  reply?: string;
  latency_ms: number;
  error?: { code: string; message: string };
}

/** Verify credentials with a tiny real completion. Failures are reported, never thrown. */
export async function testProvider(config: AiConfig, timeoutMs = 30000): Promise<TestResult> {
  const started = Date.now();
  try {
    const result = await chat(config, {
      system: 'You are a connectivity test. Follow the instruction exactly.',
      user: 'Reply with the single word OK.',
      maxTokens: 32,
      temperature: 0,
      timeoutMs: Math.min(timeoutMs, 30000),
    });
    return {
      ok: true,
      model: result.model,
      reply: result.text.slice(0, 80),
      latency_ms: Date.now() - started,
    };
  } catch (error) {
    if (error instanceof AiError) {
      return {
        ok: false,
        latency_ms: Date.now() - started,
        error: { code: error.code, message: error.message },
      };
    }
    return {
      ok: false,
      latency_ms: Date.now() - started,
      error: { code: 'AI_PROVIDER_ERROR', message: 'The connection test failed unexpectedly.' },
    };
  }
}
