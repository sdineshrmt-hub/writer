import {
  AiError,
  clamp,
  joinUrl,
  truncate,
  type AiConfig,
  type ChatRequest,
  type ChatResult,
  type ModelInfo,
} from './types.js';
import { extractProviderMessage, fetchJson, mapHttpFailure } from './http.js';

const PROVIDER_NAME = 'The AI provider';

function isNvidia(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname.toLowerCase().includes('integrate.api.nvidia.com');
  } catch {
    return false;
  }
}

function isOpenAiHost(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname.toLowerCase() === 'api.openai.com';
  } catch {
    return false;
  }
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const p = part as Record<string, unknown>;
          if (typeof p.text === 'string') return p.text;
          if (typeof p.content === 'string') return p.content;
        }
        return '';
      })
      .join('');
  }
  return '';
}

/**
 * OpenAI-compatible chat completions adapter. Handles OpenAI, OpenRouter, NVIDIA NIM,
 * Ollama/LM Studio/vLLM and other compatible gateways, including a few compatibility
 * retries for newer OpenAI reasoning models and NVIDIA "thinking" parameters.
 */
export async function openaiChat(
  config: AiConfig,
  request: ChatRequest,
  options: { maxAttempts?: number } = {},
): Promise<ChatResult> {
  const nvidia = isNvidia(config.baseUrl);
  const openaiReasoning =
    isOpenAiHost(config.baseUrl) && /^(o\d|gpt-5)/i.test(config.model.trim());

  // Feature flags that may be adjusted after a 400 from stricter providers.
  const flags = {
    useCompletionTokens: openaiReasoning,
    sendTemperature: !openaiReasoning,
    sendResponseFormat: Boolean(request.json),
    sendNvidiaThinking: nvidia,
  };

  const maxAttempts = options.maxAttempts ?? 4;
  let lastError: AiError | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const body: Record<string, unknown> = {
      model: config.model,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
        ...(request.previousAssistant && request.followUpUser
          ? [
              { role: 'assistant', content: request.previousAssistant },
              { role: 'user', content: request.followUpUser },
            ]
          : []),
      ],
      stream: false,
    };
    const maxTokens = request.maxTokens ?? config.maxTokens;
    if (flags.useCompletionTokens) body.max_completion_tokens = maxTokens;
    else body.max_tokens = maxTokens;
    if (flags.sendTemperature) body.temperature = clamp(request.temperature ?? config.temperature, 0, 2);
    if (flags.sendResponseFormat) body.response_format = { type: 'json_object' };
    if (flags.sendNvidiaThinking) body.chat_template_kwargs = { enable_thinking: false };

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;

    const response = await fetchJson(
      joinUrl(config.baseUrl, 'chat/completions'),
      { method: 'POST', headers, body: JSON.stringify(body) },
      request.timeoutMs,
    );

    if (!response.ok) {
      const providerMessage = extractProviderMessage(response.body, response.rawText, config.apiKey);
      const lower = providerMessage.toLowerCase();
      // Compatibility retries for parameters rejected by stricter models/providers.
      if (response.status === 400) {
        if (lower.includes('max_completion_tokens') && !flags.useCompletionTokens) {
          flags.useCompletionTokens = true;
          continue;
        }
        if (lower.includes('max_tokens') && flags.useCompletionTokens) {
          flags.useCompletionTokens = false;
          continue;
        }
        if (lower.includes('temperature') && flags.sendTemperature) {
          flags.sendTemperature = false;
          continue;
        }
        if (lower.includes('response_format') && flags.sendResponseFormat) {
          flags.sendResponseFormat = false;
          continue;
        }
        if (lower.includes('chat_template') && flags.sendNvidiaThinking) {
          flags.sendNvidiaThinking = false;
          continue;
        }
      }
      lastError = mapHttpFailure(PROVIDER_NAME, response.status, providerMessage);
      break;
    }

    const data = (response.body ?? {}) as Record<string, unknown>;
    const choices = Array.isArray(data.choices) ? data.choices : [];
    const choice = (choices[0] ?? {}) as Record<string, unknown>;
    const message = (choice.message ?? {}) as Record<string, unknown>;
    const text = contentToText(message.content).trim();
    const finishReason = typeof choice.finish_reason === 'string' ? choice.finish_reason : '';

    if (!text) {
      const reasoning = contentToText(message.reasoning_content) || contentToText(message.reasoning);
      if (reasoning) {
        throw new AiError(
          502,
          'AI_EMPTY_RESPONSE',
          'The model returned only internal reasoning and no answer. Try a non-reasoning model or lower its reasoning effort.',
        );
      }
      if (finishReason === 'length') {
        throw new AiError(
          502,
          'AI_EMPTY_RESPONSE',
          'The model ran out of output tokens before producing any content. Increase max tokens for this provider.',
        );
      }
      throw new AiError(502, 'AI_EMPTY_RESPONSE', 'The AI provider returned an empty response. Try again.');
    }

    const usageRaw = (data.usage ?? null) as Record<string, unknown> | null;
    const usage = usageRaw
      ? {
          prompt_tokens: typeof usageRaw.prompt_tokens === 'number' ? usageRaw.prompt_tokens : undefined,
          completion_tokens: typeof usageRaw.completion_tokens === 'number' ? usageRaw.completion_tokens : undefined,
          total_tokens: typeof usageRaw.total_tokens === 'number' ? usageRaw.total_tokens : undefined,
        }
      : undefined;

    return {
      text,
      model: typeof data.model === 'string' && data.model ? data.model : config.model,
      usage,
    };
  }

  throw lastError ?? new AiError(502, 'AI_PROVIDER_ERROR', 'The AI provider request failed.');
}

export async function openaiListModels(config: AiConfig, timeoutMs: number): Promise<ModelInfo[]> {
  const headers: Record<string, string> = {};
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;
  const response = await fetchJson(joinUrl(config.baseUrl, 'models'), { method: 'GET', headers }, timeoutMs);
  if (!response.ok) {
    throw mapHttpFailure(PROVIDER_NAME, response.status, extractProviderMessage(response.body, response.rawText, config.apiKey));
  }
  const data = (response.body ?? {}) as Record<string, unknown>;
  const list = Array.isArray(data.data) ? data.data : Array.isArray(response.body) ? response.body : [];
  const ids = new Set<string>();
  for (const item of list) {
    if (typeof item === 'string') ids.add(item);
    else if (item && typeof item === 'object') {
      const id = (item as Record<string, unknown>).id;
      if (typeof id === 'string' && id) ids.add(id);
    }
  }
  return [...ids].sort((a, b) => a.localeCompare(b)).map((id) => ({ id: truncate(id, 160) }));
}
