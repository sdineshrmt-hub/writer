import { Router } from 'express';
import { z } from 'zod';
import type { RouteContext } from './ctx.js';
import { dbAll, dbGet, dbRun, newId, nowIso, transaction } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import { last4 } from '../crypto.js';
import { getOwnedProvider, mapProvider, type ProviderRow } from '../models.js';
import { normalizeBaseUrl, parseWith } from '../validation.js';
import { listModels, testProvider } from '../services/ai/index.js';
import { configFromProviderRow, isLoopbackUrl } from '../services/generation.js';

const kindSchema = z.enum(['openai', 'anthropic', 'gemini']);

const createSchema = z.object({
  name: z.string().trim().min(1, 'Provider name is required.').max(80),
  kind: kindSchema,
  base_url: z.string().trim().min(1, 'Base URL is required.').max(500),
  api_key: z.string().max(600).optional().nullable(),
  model: z.string().trim().min(1, 'Model is required.').max(200),
  temperature: z.number().min(0).max(2).optional().default(0.7),
  max_tokens: z.number().int().min(256).max(32768).optional().default(4096),
  is_default: z.boolean().optional(),
});

const updateSchema = z.object({
  name: z.string().trim().min(1, 'Provider name is required.').max(80).optional(),
  kind: kindSchema.optional(),
  base_url: z.string().trim().min(1, 'Base URL is required.').max(500).optional(),
  api_key: z.string().max(600).optional().nullable(),
  clear_api_key: z.boolean().optional(),
  model: z.string().trim().min(1, 'Model is required.').max(200).optional(),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().min(256).max(32768).optional(),
  is_default: z.boolean().optional(),
});

function listProviders(db: RouteContext['db'], userId: string): ProviderRow[] {
  return dbAll<ProviderRow>(
    db,
    'SELECT * FROM ai_providers WHERE user_id = ? ORDER BY is_default DESC, created_at ASC',
    userId,
  );
}

function promoteDefaultIfNeeded(db: RouteContext['db'], userId: string, now: string): void {
  const current = dbGet<{ id: string }>(db, 'SELECT id FROM ai_providers WHERE user_id = ? AND is_default = 1 LIMIT 1', userId);
  if (current) return;
  const next = dbGet<{ id: string }>(
    db,
    'SELECT id FROM ai_providers WHERE user_id = ? ORDER BY created_at ASC LIMIT 1',
    userId,
  );
  if (next) dbRun(db, 'UPDATE ai_providers SET is_default = 1, updated_at = ? WHERE id = ?', now, next.id);
}

export function createAiRouter(ctx: RouteContext): Router {
  const { db, box, aiTimeoutMs } = ctx;
  const router = Router();

  router.get('/ai/providers', (req, res) => {
    const userId = (req.user as { id: string }).id;
    res.json({ providers: listProviders(db, userId).map(mapProvider) });
  });

  router.post('/ai/providers', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const body = parseWith(createSchema, req.body, 'Please check the provider settings.');
    const baseUrl = normalizeBaseUrl(body.base_url);
    const apiKey = body.api_key?.trim() ? body.api_key.trim() : null;
    if (!apiKey && !isLoopbackUrl(baseUrl)) {
      throw badRequest('API key is required for hosted providers. (Only localhost endpoints may omit a key.)');
    }
    const existingCount = dbAll<{ id: string }>(db, 'SELECT id FROM ai_providers WHERE user_id = ?', userId).length;
    const makeDefault = body.is_default === true || existingCount === 0;
    const id = newId();
    const now = nowIso();
    const encrypted = apiKey ? box.encrypt(apiKey) : null;
    transaction(db, () => {
      if (makeDefault) dbRun(db, 'UPDATE ai_providers SET is_default = 0 WHERE user_id = ?', userId);
      dbRun(
        db,
        `INSERT INTO ai_providers (id, user_id, name, kind, base_url, api_key_enc, api_key_last4, model, temperature, max_tokens, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        userId,
        body.name,
        body.kind,
        baseUrl,
        encrypted,
        apiKey ? last4(apiKey) : null,
        body.model,
        body.temperature,
        body.max_tokens,
        makeDefault ? 1 : 0,
        now,
        now,
      );
    });
    res.status(201).json({ provider: mapProvider(getOwnedProvider(db, userId, id)) });
  });

  router.patch('/ai/providers/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedProvider(db, userId, req.params.id);
    const body = parseWith(updateSchema, req.body, 'Please check the provider settings.');
    if (Object.keys(req.body ?? {}).length === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'No changes were provided.');

    const baseUrl = body.base_url !== undefined ? normalizeBaseUrl(body.base_url) : existing.base_url;
    let encrypted = existing.api_key_enc;
    let keyLast4 = existing.api_key_last4;
    if (body.clear_api_key) {
      encrypted = null;
      keyLast4 = null;
    }
    if (body.api_key && body.api_key.trim()) {
      const key = body.api_key.trim();
      encrypted = box.encrypt(key);
      keyLast4 = last4(key);
    }
    if (!encrypted && !isLoopbackUrl(baseUrl)) {
      throw badRequest('API key is required for hosted providers. Enter a key before saving.');
    }

    const now = nowIso();
    const makeDefault = body.is_default === true;
    transaction(db, () => {
      if (makeDefault) dbRun(db, 'UPDATE ai_providers SET is_default = 0 WHERE user_id = ?', userId);
      dbRun(
        db,
        `UPDATE ai_providers
            SET name = ?, kind = ?, base_url = ?, api_key_enc = ?, api_key_last4 = ?, model = ?,
                temperature = ?, max_tokens = ?, is_default = ?, updated_at = ?
          WHERE id = ? AND user_id = ?`,
        body.name ?? existing.name,
        body.kind ?? existing.kind,
        baseUrl,
        encrypted,
        keyLast4,
        body.model ?? existing.model,
        body.temperature ?? existing.temperature,
        body.max_tokens ?? existing.max_tokens,
        makeDefault ? 1 : existing.is_default,
        now,
        existing.id,
        userId,
      );
    });
    res.json({ provider: mapProvider(getOwnedProvider(db, userId, existing.id)) });
  });

  router.delete('/ai/providers/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedProvider(db, userId, req.params.id);
    const now = nowIso();
    transaction(db, () => {
      dbRun(db, 'DELETE FROM ai_providers WHERE id = ? AND user_id = ?', existing.id, userId);
      promoteDefaultIfNeeded(db, userId, now);
    });
    res.json({ ok: true });
  });

  router.post('/ai/providers/:id/default', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedProvider(db, userId, req.params.id);
    const now = nowIso();
    transaction(db, () => {
      dbRun(db, 'UPDATE ai_providers SET is_default = 0 WHERE user_id = ?', userId);
      dbRun(db, 'UPDATE ai_providers SET is_default = 1, updated_at = ? WHERE id = ?', now, existing.id);
    });
    res.json({ provider: mapProvider(getOwnedProvider(db, userId, existing.id)) });
  });

  router.post('/ai/providers/:id/test', async (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedProvider(db, userId, req.params.id);
    const config = configFromProviderRow(box, existing);
    if (!config.apiKey && !isLoopbackUrl(existing.base_url)) {
      res.json({
        ok: false,
        latency_ms: 0,
        error: { code: 'AI_NOT_CONFIGURED', message: 'This provider has no API key saved. Add a key first.' },
      });
      return;
    }
    const result = await testProvider(config, Math.min(aiTimeoutMs, 30000));
    res.json(result);
  });

  router.get('/ai/providers/:id/models', async (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedProvider(db, userId, req.params.id);
    const config = configFromProviderRow(box, existing);
    if (!config.apiKey && !isLoopbackUrl(existing.base_url)) {
      throw new ApiError(412, 'AI_NOT_CONFIGURED', 'Save an API key for this provider before fetching its models.');
    }
    const models = await listModels(config, Math.min(aiTimeoutMs, 20000));
    res.json({ models });
  });

  return router;
}
