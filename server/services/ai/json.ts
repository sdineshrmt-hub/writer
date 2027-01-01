import { AiResponseError } from './types.js';

/** Find balanced top-level JSON objects inside arbitrary text (string-aware). */
export function findBalancedJsonObjects(text: string, maxCandidates = 5): string[] {
  const results: string[] = [];
  let start = -1;
  let depth = 0;
  let bracketDepth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length && results.length < maxCandidates; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      if (depth > 0) inString = true;
      continue;
    }
    // Track top-level arrays so objects nested inside an array are not treated as the root.
    if (ch === '[') {
      if (depth === 0) bracketDepth += 1;
      continue;
    }
    if (ch === ']') {
      if (depth === 0 && bracketDepth > 0) bracketDepth -= 1;
      continue;
    }
    if (bracketDepth > 0) continue;
    if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        results.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return results;
}

/**
 * Extract the first JSON object from a model response. Handles raw JSON, fenced JSON and
 * surrounding prose. Throws AiResponseError when nothing parses.
 */
export function extractJsonObject(text: string): unknown {
  if (!text || !text.trim()) {
    throw new AiResponseError('The model returned an empty response instead of JSON.');
  }
  const trimmed = text.trim();
  const candidates: string[] = [trimmed];
  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i.exec(trimmed);
  if (fence) candidates.push(fence[1].trim());
  candidates.push(...findBalancedJsonObjects(trimmed));

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // try next candidate
    }
  }
  throw new AiResponseError('The model response did not contain a valid JSON object.');
}
