import { Router } from 'express';
import { z } from 'zod';
import type { RouteContext } from './ctx.js';
import { dbAll, dbGet, dbRun, newId, nowIso, transaction } from '../db.js';
import { ApiError } from '../errors.js';
import { getOwnedProject, mapProject, type ProjectRow } from '../models.js';
import { parseWith } from '../validation.js';
import { DEFAULT_BANNED, DEFAULT_RULES } from '../services/defaults.js';
import type { ProjectSummary } from '../../shared/types.js';

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be ${max} characters or fewer.`)
    .optional()
    .nullable()
    .transform((value) => (value ? value : null));

const projectCreateSchema = z.object({
  name: z.string().trim().min(1, 'Project name is required.').max(120),
  domain: optionalText(200),
  industry: optionalText(120),
  description: optionalText(2000),
  audience: optionalText(500),
  tone: optionalText(160),
  language: z.string().trim().min(1).max(60).optional().default('English'),
  notes: optionalText(4000),
});

const projectUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Project name is required.').max(120).optional(),
  domain: optionalText(200),
  industry: optionalText(120),
  description: optionalText(2000),
  audience: optionalText(500),
  tone: optionalText(160),
  language: z.string().trim().min(1).max(60).optional(),
  notes: optionalText(4000),
});

export function seedProjectDefaults(db: RouteContext['db'], projectId: string, now: string): void {
  DEFAULT_RULES.forEach((rule, index) => {
    dbRun(
      db,
      `INSERT INTO writing_rules (id, project_id, title, instruction, category, enabled, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      newId(),
      projectId,
      rule.title,
      rule.instruction,
      rule.category,
      index,
      now,
      now,
    );
  });
  DEFAULT_BANNED.forEach((word) => {
    dbRun(
      db,
      `INSERT INTO banned_words (id, project_id, term, suggestion, severity, is_regex, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?)`,
      newId(),
      projectId,
      word.term,
      word.suggestion,
      word.severity,
      now,
      now,
    );
  });
}

export function loadProjectSummary(db: RouteContext['db'], projectId: string, userId: string): ProjectSummary {
  const row = getOwnedProject(db, userId, projectId);
  const counts = dbGet<{
    document_count: number;
    knowledge_count: number;
    rule_count: number;
    banned_count: number;
    words_written: number;
  }>(
    db,
    `SELECT
       (SELECT COUNT(*) FROM documents d WHERE d.project_id = p.id) AS document_count,
       (SELECT COUNT(*) FROM knowledge_entries k WHERE k.project_id = p.id) AS knowledge_count,
       (SELECT COUNT(*) FROM writing_rules r WHERE r.project_id = p.id) AS rule_count,
       (SELECT COUNT(*) FROM banned_words b WHERE b.project_id = p.id) AS banned_count,
       (SELECT COALESCE(SUM(s.word_count), 0) FROM sections s JOIN documents d2 ON d2.id = s.document_id WHERE d2.project_id = p.id) AS words_written
     FROM projects p WHERE p.id = ?`,
    projectId,
  );
  return {
    ...mapProject(row),
    document_count: counts?.document_count ?? 0,
    knowledge_count: counts?.knowledge_count ?? 0,
    rule_count: counts?.rule_count ?? 0,
    banned_count: counts?.banned_count ?? 0,
    words_written: counts?.words_written ?? 0,
  };
}

export function createProjectsRouter(ctx: RouteContext): Router {
  const { db } = ctx;
  const router = Router();

  router.get('/projects', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const ids = dbAll<{ id: string }>(db, 'SELECT id FROM projects WHERE user_id = ? ORDER BY updated_at DESC, created_at DESC', userId);
    res.json({ projects: ids.map((row) => loadProjectSummary(db, row.id, userId)) });
  });

  router.post('/projects', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const body = parseWith(projectCreateSchema, req.body, 'Please check the project form.');
    const id = newId();
    const now = nowIso();
    transaction(db, () => {
      dbRun(
        db,
        `INSERT INTO projects (id, user_id, name, domain, industry, description, audience, tone, language, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        userId,
        body.name,
        body.domain,
        body.industry,
        body.description,
        body.audience,
        body.tone,
        body.language,
        body.notes,
        now,
        now,
      );
      seedProjectDefaults(db, id, now);
    });
    res.status(201).json({ project: loadProjectSummary(db, id, userId) });
  });

  router.get('/projects/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    res.json({ project: loadProjectSummary(db, req.params.id, userId) });
  });

  router.patch('/projects/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedProject(db, userId, req.params.id);
    const body = parseWith(projectUpdateSchema, req.body, 'Please check the project form.');
    const keys = Object.keys(req.body ?? {});
    if (keys.length === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'No changes were provided.');
    const now = nowIso();
    const merged = {
      name: body.name ?? existing.name,
      domain: 'domain' in body ? body.domain : existing.domain,
      industry: 'industry' in body ? body.industry : existing.industry,
      description: 'description' in body ? body.description : existing.description,
      audience: 'audience' in body ? body.audience : existing.audience,
      tone: 'tone' in body ? body.tone : existing.tone,
      language: body.language ?? existing.language,
      notes: 'notes' in body ? body.notes : existing.notes,
    };
    dbRun(
      db,
      `UPDATE projects SET name = ?, domain = ?, industry = ?, description = ?, audience = ?, tone = ?, language = ?, notes = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
      merged.name,
      merged.domain,
      merged.industry,
      merged.description,
      merged.audience,
      merged.tone,
      merged.language,
      merged.notes,
      now,
      existing.id,
      userId,
    );
    res.json({ project: loadProjectSummary(db, existing.id, userId) });
  });

  router.delete('/projects/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing: ProjectRow = getOwnedProject(db, userId, req.params.id);
    dbRun(db, 'DELETE FROM projects WHERE id = ? AND user_id = ?', existing.id, userId);
    res.json({ ok: true });
  });

  return router;
}
