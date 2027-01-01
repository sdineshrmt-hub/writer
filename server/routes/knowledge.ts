import { Router } from 'express';
import { z } from 'zod';
import type { RouteContext } from './ctx.js';
import { dbAll, dbGet, dbRun, newId, nowIso } from '../db.js';
import { ApiError, notFound } from '../errors.js';
import { getOwnedProject, mapKnowledge, type KnowledgeRow } from '../models.js';
import { KNOWLEDGE_CATEGORIES } from '../../shared/types.js';
import { normalizeOptionalUrl, parseWith } from '../validation.js';

const categorySchema = z.enum(KNOWLEDGE_CATEGORIES);

const createSchema = z.object({
  category: categorySchema.optional().default('Brand'),
  title: z.string().trim().min(1, 'Title is required.').max(200),
  content: z.string().trim().min(1, 'Content is required.').max(8000),
  source_url: z.string().trim().max(500).optional().nullable(),
  enabled: z.boolean().optional().default(true),
});

const updateSchema = z.object({
  category: categorySchema.optional(),
  title: z.string().trim().min(1, 'Title is required.').max(200).optional(),
  content: z.string().trim().min(1, 'Content is required.').max(8000).optional(),
  source_url: z.string().trim().max(500).optional().nullable(),
  enabled: z.boolean().optional(),
});

function getOwnedKnowledge(db: RouteContext['db'], userId: string, id: string): KnowledgeRow {
  const row = dbGet<KnowledgeRow>(
    db,
    `SELECT k.* FROM knowledge_entries k JOIN projects p ON p.id = k.project_id
     WHERE k.id = ? AND p.user_id = ?`,
    id,
    userId,
  );
  if (!row) throw notFound('Knowledge entry not found.');
  return row;
}

export function createKnowledgeRouter(ctx: RouteContext): Router {
  const { db } = ctx;
  const router = Router();

  router.get('/projects/:projectId/knowledge', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const project = getOwnedProject(db, userId, req.params.projectId);
    const rows = dbAll<KnowledgeRow>(
      db,
      'SELECT * FROM knowledge_entries WHERE project_id = ? ORDER BY category ASC, created_at ASC',
      project.id,
    );
    res.json({ entries: rows.map(mapKnowledge) });
  });

  router.post('/projects/:projectId/knowledge', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const project = getOwnedProject(db, userId, req.params.projectId);
    const body = parseWith(createSchema, req.body, 'Please check the knowledge entry.');
    const sourceUrl = normalizeOptionalUrl(body.source_url);
    const id = newId();
    const now = nowIso();
    dbRun(
      db,
      `INSERT INTO knowledge_entries (id, project_id, category, title, content, source_url, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      project.id,
      body.category,
      body.title,
      body.content,
      sourceUrl,
      body.enabled ? 1 : 0,
      now,
      now,
    );
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now, project.id);
    const row = getOwnedKnowledge(db, userId, id);
    res.status(201).json({ entry: mapKnowledge(row) });
  });

  router.patch('/knowledge/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedKnowledge(db, userId, req.params.id);
    const body = parseWith(updateSchema, req.body, 'Please check the knowledge entry.');
    if (Object.keys(req.body ?? {}).length === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'No changes were provided.');
    const hasSource = 'source_url' in body;
    const sourceUrl = hasSource ? normalizeOptionalUrl(body.source_url) : existing.source_url;
    const now = nowIso();
    dbRun(
      db,
      `UPDATE knowledge_entries SET category = ?, title = ?, content = ?, source_url = ?, enabled = ?, updated_at = ?
       WHERE id = ?`,
      body.category ?? existing.category,
      body.title ?? existing.title,
      body.content ?? existing.content,
      sourceUrl,
      body.enabled === undefined ? existing.enabled : body.enabled ? 1 : 0,
      now,
      existing.id,
    );
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now, existing.project_id);
    res.json({ entry: mapKnowledge(getOwnedKnowledge(db, userId, existing.id)) });
  });

  router.delete('/knowledge/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedKnowledge(db, userId, req.params.id);
    dbRun(db, 'DELETE FROM knowledge_entries WHERE id = ?', existing.id);
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', nowIso(), existing.project_id);
    res.json({ ok: true });
  });

  return router;
}
