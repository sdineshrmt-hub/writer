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

const PROVIDER_NAME = 'Google Gemini';

function modelPath(model: string): string {
  const trimmed = model.trim();
  return trimmed.startsWith('models/') ? trimmed.slice('models/'.length) : trimmed;
}

export async function geminiChat(config: AiConfig, request: ChatRequest): Promise<ChatResult> {
  const flags = { sendJsonMime: Boolean(request.json), sendNoThinking: true };
  const maxOutputTokens = request.maxTokens ?? config.maxTokens;
  const temperature = clamp(request.temperature ?? config.temperature, 0, 2);
  const url = joinUrl(config.baseUrl, `models/${encodeURIComponent(modelPath(config.model))}:generateContent`);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const generationConfig: Record<string, unknown> = { temperature, maxOutputTokens };
    if (flags.sendJsonMime) generationConfig.responseMimeType = 'application/json';
    if (flags.sendNoThinking) generationConfig.thinkingConfig = { thinkingBudget: 0 };
    const body = {
      systemInstruction: { parts: [{ text: request.system }] },
      contents: [
        { role: 'user', parts: [{ text: request.user }] },
        ...(request.previousAssistant && request.followUpUser
          ? [
              { role: 'model', parts: [{ text: request.previousAssistant }] },
              { role: 'user', parts: [{ text: request.followUpUser }] },
            ]
          : []),
      ],
      generationConfig,
    };
    const response = await fetchJson(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': config.apiKey },
        body: JSON.stringify(body),
      },
      request.timeoutMs,
    );

    if (!response.ok) {
      const providerMessage = extractProviderMessage(response.body, response.rawText, config.apiKey);
      const lower = providerMessage.toLowerCase();
      if (response.status === 400) {
        if (flags.sendJsonMime && (lower.includes('responsemimetype') || lower.includes('response mime'))) {
          flags.sendJsonMime = false;
          continue;
        }
        if (flags.sendNoThinking && (lower.includes('thinking') || lower.includes('thought'))) {
          flags.sendNoThinking = false;
          continue;
        }
      }
      throw mapHttpFailure(PROVIDER_NAME, response.status, providerMessage);
    }

    const data = (response.body ?? {}) as Record<string, unknown>;
    const feedback = (data.promptFeedback ?? null) as Record<string, unknown> | null;
    if (feedback && typeof feedback.blockReason === 'string' && feedback.blockReason) {
      throw new AiError(
        502,
        'AI_CONTENT_BLOCKED',
        `Gemini blocked the prompt (reason: ${feedback.blockReason}). Adjust the request and try again.`,
      );
    }
    const candidates = Array.isArray(data.candidates) ? data.candidates : [];
    const candidate = (candidates[0] ?? {}) as Record<string, unknown>;
    const content = (candidate.content ?? {}) as Record<string, unknown>;
    const parts = Array.isArray(content.parts) ? content.parts : [];
    const text = parts
      .filter((part): part is Record<string, unknown> => Boolean(part) && typeof part === 'object')
      .filter((part) => part.thought !== true && typeof part.text === 'string')
      .map((part) => part.text as string)
      .join('')
      .trim();

    if (!text) {
      const finishReason = typeof candidate.finishReason === 'string' ? candidate.finishReason : '';
      if (finishReason && finishReason !== 'STOP' && finishReason !== 'MAX_TOKENS') {
        throw new AiError(502, 'AI_CONTENT_BLOCKED', `Gemini stopped generating (finish reason: ${finishReason}).`);
      }
      throw new AiError(502, 'AI_EMPTY_RESPONSE', 'Gemini returned an empty response. Try again.');
    }

    const usageRaw = (data.usageMetadata ?? null) as Record<string, unknown> | null;
    return {
      text,
      model: typeof data.modelVersion === 'string' && data.modelVersion ? data.modelVersion : config.model,
      usage: usageRaw
        ? {
            prompt_tokens: typeof usageRaw.promptTokenCount === 'number' ? usageRaw.promptTokenCount : undefined,
            completion_tokens:
              typeof usageRaw.candidatesTokenCount === 'number' ? usageRaw.candidatesTokenCount : undefined,
            total_tokens: typeof usageRaw.totalTokenCount === 'number' ? usageRaw.totalTokenCount : undefined,
          }
        : undefined,
    };
  }
  throw new AiError(502, 'AI_PROVIDER_ERROR', 'Gemini request failed after compatibility retries.');
}

export async function geminiListModels(config: AiConfig, timeoutMs: number): Promise<ModelInfo[]> {
  const ids = new Set<string>();
  let pageToken: string | null = null;
  for (let page = 0; page < 4; page += 1) {
    const query = new URLSearchParams({ pageSize: '200' });
    if (pageToken) query.set('pageToken', pageToken);
    const response = await fetchJson(
      `${joinUrl(config.baseUrl, 'models')}?${query.toString()}`,
      { method: 'GET', headers: { 'x-goog-api-key': config.apiKey } },
      timeoutMs,
    );
    if (!response.ok) {
      throw mapHttpFailure(PROVIDER_NAME, response.status, extractProviderMessage(response.body, response.rawText, config.apiKey));
    }
    const data = (response.body ?? {}) as Record<string, unknown>;
    const list = Array.isArray(data.models) ? data.models : [];
    for (const item of list) {
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>;
        const name = typeof record.name === 'string' ? record.name : '';
        const methods = Array.isArray(record.supportedGenerationMethods)
          ? (record.supportedGenerationMethods as unknown[])
          : [];
        if (name && (methods.length === 0 || methods.includes('generateContent'))) {
          ids.add(modelPath(name));
        }
      }
    }
    const next = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
    if (next && next !== pageToken) pageToken = next;
    else break;
  }
  return [...ids].sort((a, b) => a.localeCompare(b)).map((id) => ({ id }));
}
