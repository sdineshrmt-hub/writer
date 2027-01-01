import { Router } from 'express';
import { z } from 'zod';
import type { RouteContext } from './ctx.js';
import { dbAll, dbGet, dbRun, newId, nowIso } from '../db.js';
import { ApiError, badRequest, notFound } from '../errors.js';
import { getOwnedProject, mapBanned, mapRule, type BannedRow, type RuleRow } from '../models.js';
import { RULE_CATEGORIES } from '../../shared/types.js';
import { isValidRegex } from '../../shared/banned.js';
import { parseWith } from '../validation.js';

/* ------------------------------ writing rules ------------------------------ */

const ruleCategorySchema = z.enum(RULE_CATEGORIES);

const ruleCreateSchema = z.object({
  title: z.string().trim().min(1, 'Title is required.').max(160),
  instruction: z.string().trim().min(1, 'Instruction is required.').max(2000),
  category: ruleCategorySchema.optional().default('Style'),
  enabled: z.boolean().optional().default(true),
});

const ruleUpdateSchema = z.object({
  title: z.string().trim().min(1, 'Title is required.').max(160).optional(),
  instruction: z.string().trim().min(1, 'Instruction is required.').max(2000).optional(),
  category: ruleCategorySchema.optional(),
  enabled: z.boolean().optional(),
});

function getOwnedRule(db: RouteContext['db'], userId: string, id: string): RuleRow {
  const row = dbGet<RuleRow>(
    db,
    `SELECT r.* FROM writing_rules r JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND p.user_id = ?`,
    id,
    userId,
  );
  if (!row) throw notFound('Writing rule not found.');
  return row;
}

/* ------------------------------- banned words ------------------------------ */

const bannedCreateSchema = z.object({
  term: z.string().trim().min(1, 'Term or pattern is required.').max(160),
  suggestion: z
    .string()
    .trim()
    .max(200)
    .optional()
    .nullable()
    .transform((value) => (value ? value : null)),
  severity: z.enum(['warn', 'error']).optional().default('warn'),
  is_regex: z.boolean().optional().default(false),
  enabled: z.boolean().optional().default(true),
});

const bannedUpdateSchema = z.object({
  term: z.string().trim().min(1, 'Term or pattern is required.').max(160).optional(),
  suggestion: z
    .string()
    .trim()
    .max(200)
    .optional()
    .nullable()
    .transform((value) => (value ? value : null)),
  severity: z.enum(['warn', 'error']).optional(),
  is_regex: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

function getOwnedBanned(db: RouteContext['db'], userId: string, id: string): BannedRow {
  const row = dbGet<BannedRow>(
    db,
    `SELECT b.* FROM banned_words b JOIN projects p ON p.id = b.project_id WHERE b.id = ? AND p.user_id = ?`,
    id,
    userId,
  );
  if (!row) throw notFound('Banned word not found.');
  return row;
}

function assertValidPattern(term: string, isRegex: boolean): void {
  if (isRegex && !isValidRegex(term)) {
    throw badRequest('That regular expression is not valid. Fix the pattern or turn off regex mode.');
  }
}

function duplicateCheck(db: RouteContext['db'], projectId: string, term: string, excludeId?: string): void {
  const existing = dbGet<{ id: string }>(
    db,
    'SELECT id FROM banned_words WHERE project_id = ? AND lower(term) = lower(?)',
    projectId,
    term,
  );
  if (existing && existing.id !== excludeId) {
    throw new ApiError(409, 'DUPLICATE_TERM', `"${term}" is already on this project's banned list.`);
  }
}

export function createRulesRouter(ctx: RouteContext): Router {
  const { db } = ctx;
  const router = Router();

  /* ------------------------------- rules ------------------------------- */

  router.get('/projects/:projectId/rules', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const project = getOwnedProject(db, userId, req.params.projectId);
    const rows = dbAll<RuleRow>(
      db,
      'SELECT * FROM writing_rules WHERE project_id = ? ORDER BY position ASC, created_at ASC',
      project.id,
    );
    res.json({ rules: rows.map(mapRule) });
  });

  router.post('/projects/:projectId/rules', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const project = getOwnedProject(db, userId, req.params.projectId);
    const body = parseWith(ruleCreateSchema, req.body, 'Please check the writing rule.');
    const maxRow = dbGet<{ max_pos: number | null }>(
      db,
      'SELECT MAX(position) AS max_pos FROM writing_rules WHERE project_id = ?',
      project.id,
    );
    const id = newId();
    const now = nowIso();
    dbRun(
      db,
      `INSERT INTO writing_rules (id, project_id, title, instruction, category, enabled, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      project.id,
      body.title,
      body.instruction,
      body.category,
      body.enabled ? 1 : 0,
      (maxRow?.max_pos ?? -1) + 1,
      now,
      now,
    );
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now, project.id);
    res.status(201).json({ rule: mapRule(getOwnedRule(db, userId, id)) });
  });

  router.patch('/rules/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedRule(db, userId, req.params.id);
    const body = parseWith(ruleUpdateSchema, req.body, 'Please check the writing rule.');
    if (Object.keys(req.body ?? {}).length === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'No changes were provided.');
    const now = nowIso();
    dbRun(
      db,
      `UPDATE writing_rules SET title = ?, instruction = ?, category = ?, enabled = ?, updated_at = ? WHERE id = ?`,
      body.title ?? existing.title,
      body.instruction ?? existing.instruction,
      body.category ?? existing.category,
      body.enabled === undefined ? existing.enabled : body.enabled ? 1 : 0,
      now,
      existing.id,
    );
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now, existing.project_id);
    res.json({ rule: mapRule(getOwnedRule(db, userId, existing.id)) });
  });

  router.delete('/rules/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedRule(db, userId, req.params.id);
    dbRun(db, 'DELETE FROM writing_rules WHERE id = ?', existing.id);
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', nowIso(), existing.project_id);
    res.json({ ok: true });
  });

  /* ---------------------------- banned words ---------------------------- */

  router.get('/projects/:projectId/banned-words', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const project = getOwnedProject(db, userId, req.params.projectId);
    const rows = dbAll<BannedRow>(
      db,
      'SELECT * FROM banned_words WHERE project_id = ? ORDER BY created_at ASC',
      project.id,
    );
    res.json({ banned_words: rows.map(mapBanned) });
  });

  router.post('/projects/:projectId/banned-words', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const project = getOwnedProject(db, userId, req.params.projectId);
    const body = parseWith(bannedCreateSchema, req.body, 'Please check the banned word.');
    assertValidPattern(body.term, body.is_regex);
    duplicateCheck(db, project.id, body.term);
    const id = newId();
    const now = nowIso();
    dbRun(
      db,
      `INSERT INTO banned_words (id, project_id, term, suggestion, severity, is_regex, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      project.id,
      body.term,
      body.suggestion,
      body.severity,
      body.is_regex ? 1 : 0,
      body.enabled ? 1 : 0,
      now,
      now,
    );
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now, project.id);
    res.status(201).json({ banned_word: mapBanned(getOwnedBanned(db, userId, id)) });
  });

  router.patch('/banned-words/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedBanned(db, userId, req.params.id);
    const body = parseWith(bannedUpdateSchema, req.body, 'Please check the banned word.');
    if (Object.keys(req.body ?? {}).length === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'No changes were provided.');
    const term = body.term ?? existing.term;
    const isRegex = body.is_regex === undefined ? existing.is_regex === 1 : body.is_regex;
    assertValidPattern(term, isRegex);
    duplicateCheck(db, existing.project_id, term, existing.id);
    const suggestion = 'suggestion' in body ? body.suggestion : existing.suggestion;
    const now = nowIso();
    dbRun(
      db,
      `UPDATE banned_words SET term = ?, suggestion = ?, severity = ?, is_regex = ?, enabled = ?, updated_at = ? WHERE id = ?`,
      term,
      suggestion,
      body.severity ?? existing.severity,
      isRegex ? 1 : 0,
      body.enabled === undefined ? existing.enabled : body.enabled ? 1 : 0,
      now,
      existing.id,
    );
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now, existing.project_id);
    res.json({ banned_word: mapBanned(getOwnedBanned(db, userId, existing.id)) });
  });

  router.delete('/banned-words/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const existing = getOwnedBanned(db, userId, req.params.id);
    dbRun(db, 'DELETE FROM banned_words WHERE id = ?', existing.id);
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', nowIso(), existing.project_id);
    res.json({ ok: true });
  });

  return router;
}
