import { Router } from 'express';
import { z } from 'zod';
import type { RouteContext } from './ctx.js';
import { dbRun, newId, nowIso } from '../db.js';
import { ApiError } from '../errors.js';
import {
  getOwnedDocument,
  getOwnedProject,
  mapDocument,
  parseBrief,
  type DocumentRow,
} from '../models.js';
import { cleanList, parseWith, slugify, toListInput } from '../validation.js';
import { buildDocumentDetail, listDocumentSummaries } from '../services/documents.js';
import { generateBrief } from '../services/generation.js';
import { briefUpdateSchema, truncateAtWord } from '../services/schemas.js';
import type { Brief, ContentType, SearchIntent } from '../../shared/types.js';

export const CONTENT_TYPES = [
  'blog_post',
  'listicle',
  'how_to_guide',
  'comparison',
  'pillar_guide',
  'landing_page',
  'product_page',
  'faq',
  'other',
] as const;

export const SEARCH_INTENTS = [
  'informational',
  'commercial',
  'transactional',
  'navigational',
  'comparison',
] as const;

const contentTypeSchema = z.enum(CONTENT_TYPES);
const searchIntentSchema = z.enum(SEARCH_INTENTS);

const keywordList = z
  .union([z.array(z.string()), z.string()])
  .optional()
  .transform((value) => (value === undefined ? undefined : cleanList(toListInput(value), 20)));

const createDocumentSchema = z.object({
  title: z.string().trim().min(1, 'Working title is required.').max(200),
  content_type: contentTypeSchema.optional().default('blog_post'),
  primary_keyword: z.string().trim().min(1, 'Primary keyword is required.').max(160),
  secondary_keywords: keywordList,
  search_intent: searchIntentSchema.optional().default('informational'),
  audience: z.string().trim().max(300).optional().default(''),
  tone: z.string().trim().max(160).optional().default(''),
  language: z.string().trim().max(60).optional().default(''),
  target_words: z.number().int().min(300, 'Target length must be at least 300 words.').max(10000, 'Target length must be 10,000 words or fewer.').optional().default(1500),
  cta: z.string().trim().max(500).optional().default(''),
  notes: z.string().trim().max(4000).optional().default(''),
});

const updateDocumentSchema = z.object({
  title: z.string().trim().min(1, 'Working title is required.').max(200).optional(),
  content_type: contentTypeSchema.optional(),
  primary_keyword: z.string().trim().min(1, 'Primary keyword is required.').max(160).optional(),
  secondary_keywords: keywordList,
  search_intent: searchIntentSchema.optional(),
  audience: z.string().trim().max(300).optional(),
  tone: z.string().trim().max(160).optional(),
  language: z.string().trim().max(60).optional(),
  target_words: z.number().int().min(300, 'Target length must be at least 300 words.').max(10000, 'Target length must be 10,000 words or fewer.').optional(),
  cta: z.string().trim().max(500).optional(),
  notes: z.string().trim().max(4000).optional(),
});

export function createDocumentsRouter(ctx: RouteContext): Router {
  const { db, box, aiTimeoutMs } = ctx;
  const router = Router();

  router.get('/projects/:projectId/documents', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const project = getOwnedProject(db, userId, req.params.projectId);
    res.json({ documents: listDocumentSummaries(db, project.id) });
  });

  router.post('/projects/:projectId/documents', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const project = getOwnedProject(db, userId, req.params.projectId);
    const body = parseWith(createDocumentSchema, req.body, 'Please check the content form.');
    const id = newId();
    const now = nowIso();
    const audience = body.audience || project.audience || '';
    const tone = body.tone || project.tone || '';
    const language = body.language || project.language || 'English';
    const secondary = body.secondary_keywords ?? [];
    dbRun(
      db,
      `INSERT INTO documents (
         id, project_id, user_id, title, content_type, primary_keyword, secondary_keywords, search_intent,
         audience, tone, language, target_words, cta, notes, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      project.id,
      userId,
      body.title,
      body.content_type,
      body.primary_keyword,
      JSON.stringify(secondary),
      body.search_intent,
      audience,
      tone,
      language,
      body.target_words,
      body.cta,
      body.notes,
      now,
      now,
    );
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now, project.id);
    const { document } = getOwnedDocument(db, userId, id);
    res.status(201).json({ document: buildDocumentDetail(db, document) });
  });

  router.get('/documents/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document } = getOwnedDocument(db, userId, req.params.id);
    res.json({ document: buildDocumentDetail(db, document) });
  });

  router.patch('/documents/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document } = getOwnedDocument(db, userId, req.params.id);
    const body = parseWith(updateDocumentSchema, req.body, 'Please check the content form.');
    if (Object.keys(req.body ?? {}).length === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'No changes were provided.');
    const secondary = body.secondary_keywords ?? (JSON.parse(document.secondary_keywords || '[]') as string[]);
    const now = nowIso();
    dbRun(
      db,
      `UPDATE documents
          SET title = ?, content_type = ?, primary_keyword = ?, secondary_keywords = ?, search_intent = ?,
              audience = ?, tone = ?, language = ?, target_words = ?, cta = ?, notes = ?, updated_at = ?
        WHERE id = ?`,
      body.title ?? document.title,
      body.content_type ?? document.content_type,
      body.primary_keyword ?? document.primary_keyword,
      JSON.stringify(secondary),
      body.search_intent ?? document.search_intent,
      body.audience ?? document.audience,
      body.tone ?? document.tone,
      (body.language ?? document.language) || 'English',
      body.target_words ?? document.target_words,
      body.cta ?? document.cta,
      body.notes ?? document.notes,
      now,
      document.id,
    );
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now, document.project_id);
    res.json({ document: buildDocumentDetail(db, getOwnedDocument(db, userId, document.id).document) });
  });

  router.delete('/documents/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document } = getOwnedDocument(db, userId, req.params.id);
    dbRun(db, 'DELETE FROM documents WHERE id = ?', document.id);
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', nowIso(), document.project_id);
    res.json({ ok: true });
  });

  /* --------------------------------- brief --------------------------------- */

  router.post('/documents/:id/brief/generate', async (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document, project } = getOwnedDocument(db, userId, req.params.id);
    const outcome = await generateBrief(db, box, aiTimeoutMs, userId, document, project);
    const fresh = getOwnedDocument(db, userId, document.id).document;
    res.json({
      document: buildDocumentDetail(db, fresh),
      provider: outcome.provider,
      model: outcome.model,
      duration_ms: outcome.duration_ms,
      sections_created: outcome.sections_created,
    });
  });

  router.put('/documents/:id/brief', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document } = getOwnedDocument(db, userId, req.params.id);
    const body = parseWith(briefUpdateSchema, req.body, 'Please check the brief.');
    const existing = parseBrief(document);
    const outlineSource = body.outline.length > 0 ? body.outline : existing?.outline ?? [];
    const outline = outlineSource.map((item, index) => ({
      ...item,
      level: (index === 0 && item.level === 3 ? 2 : item.level) as 2 | 3,
    }));
    const brief: Brief = {
      recommended_title: body.recommended_title,
      meta_title: truncateAtWord(body.meta_title, 70),
      meta_description: truncateAtWord(body.meta_description, 170),
      slug: slugify(body.slug || body.recommended_title),
      search_intent_summary: body.search_intent_summary,
      audience_summary: body.audience_summary,
      angle: body.angle,
      hook: body.hook,
      tone_guidance: body.tone_guidance,
      primary_keyword: body.primary_keyword || document.primary_keyword,
      secondary_keywords: body.secondary_keywords,
      entities_or_terms: body.entities_or_terms,
      key_points: body.key_points,
      questions_to_answer: body.questions_to_answer,
      cta_suggestion: body.cta_suggestion,
      research_notes: body.research_notes,
      outline,
    };
    const now = nowIso();
    dbRun(
      db,
      'UPDATE documents SET brief_json = ?, updated_at = ? WHERE id = ?',
      JSON.stringify(brief),
      now,
      document.id,
    );
    dbRun(db, 'UPDATE projects SET updated_at = ? WHERE id = ?', now, document.project_id);
    res.json({ document: buildDocumentDetail(db, getOwnedDocument(db, userId, document.id).document) });
  });

  return router;
}

export type { DocumentRow, ContentType, SearchIntent };

/** Exported for tests and other modules that need the raw mapped document. */
export function documentForPrompt(row: DocumentRow) {
  return mapDocument(row);
}
