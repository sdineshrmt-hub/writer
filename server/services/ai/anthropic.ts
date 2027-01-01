import {
  AiError,
  clamp,
  joinUrl,
  type AiConfig,
  type ChatRequest,
  type ChatResult,
  type ModelInfo,
} from './types.js';
import { extractProviderMessage, fetchJson, mapHttpFailure } from './http.js';

const PROVIDER_NAME = 'Anthropic';

const JSON_ONLY_INSTRUCTION =
  '\n\nIMPORTANT: Respond with a single valid JSON object only. No markdown code fences, no commentary before or after the JSON.';

export async function anthropicChat(config: AiConfig, request: ChatRequest): Promise<ChatResult> {
  const system = request.json ? `${request.system}${JSON_ONLY_INSTRUCTION}` : request.system;
  const body = {
    model: config.model,
    max_tokens: request.maxTokens ?? config.maxTokens,
    temperature: clamp(request.temperature ?? config.temperature, 0, 1),
    system,
    messages: [
      { role: 'user', content: request.user },
      ...(request.previousAssistant && request.followUpUser
        ? [
            { role: 'assistant', content: request.previousAssistant },
            { role: 'user', content: request.followUpUser },
          ]
        : []),
    ],
  };
  const response = await fetchJson(
    joinUrl(config.baseUrl, 'messages'),
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
    },
    request.timeoutMs,
  );

  if (!response.ok) {
    throw mapHttpFailure(PROVIDER_NAME, response.status, extractProviderMessage(response.body, response.rawText, config.apiKey));
  }

  const data = (response.body ?? {}) as Record<string, unknown>;
  const blocks = Array.isArray(data.content) ? data.content : [];
  const text = blocks
    .filter((block): block is Record<string, unknown> => Boolean(block) && typeof block === 'object')
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('')
    .trim();

  if (!text) {
    const stopReason = typeof data.stop_reason === 'string' ? data.stop_reason : '';
    if (stopReason === 'max_tokens') {
      throw new AiError(
        502,
        'AI_EMPTY_RESPONSE',
        'Anthropic ran out of output tokens before producing any text. Increase max tokens for this provider.',
      );
    }
    throw new AiError(502, 'AI_EMPTY_RESPONSE', 'Anthropic returned an empty response. Try again.');
  }

  const usageRaw = (data.usage ?? null) as Record<string, unknown> | null;
  return {
    text,
    model: typeof data.model === 'string' && data.model ? data.model : config.model,
    usage: usageRaw
      ? {
          prompt_tokens: typeof usageRaw.input_tokens === 'number' ? usageRaw.input_tokens : undefined,
          completion_tokens: typeof usageRaw.output_tokens === 'number' ? usageRaw.output_tokens : undefined,
        }
      : undefined,
  };
}

export async function anthropicListModels(config: AiConfig, timeoutMs: number): Promise<ModelInfo[]> {
  const ids = new Set<string>();
  let afterId: string | null = null;
  for (let page = 0; page < 4; page += 1) {
    const query = new URLSearchParams({ limit: '100' });
    if (afterId) query.set('after_id', afterId);
    const response = await fetchJson(
      `${joinUrl(config.baseUrl, 'models')}?${query.toString()}`,
      {
        method: 'GET',
        headers: {
          'x-api-key': config.apiKey,
          'anthropic-version': '2023-06-01',
        },
      },
      timeoutMs,
    );
    if (!response.ok) {
      throw mapHttpFailure(PROVIDER_NAME, response.status, extractProviderMessage(response.body, response.rawText, config.apiKey));
    }
    const data = (response.body ?? {}) as Record<string, unknown>;
    const list = Array.isArray(data.data) ? data.data : [];
    for (const item of list) {
      if (item && typeof item === 'object') {
        const id = (item as Record<string, unknown>).id;
        if (typeof id === 'string' && id) ids.add(id);
      }
    }
    const lastId = typeof data.last_id === 'string' ? data.last_id : null;
    if (data.has_more === true && lastId && lastId !== afterId) afterId = lastId;
    else break;
  }
  return [...ids].sort((a, b) => a.localeCompare(b)).map((id) => ({ id }));
}
