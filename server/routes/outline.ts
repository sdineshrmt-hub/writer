import { Router } from 'express';
import { z } from 'zod';
import type { RouteContext } from './ctx.js';
import { dbGet, dbRun, nowIso, transaction } from '../db.js';
import { ApiError, badRequest } from '../errors.js';
import {
  getOwnedDocument,
  getOwnedSection,
  listSections,
  mapSection,
  parseBrief,
} from '../models.js';
import { cleanList, parseWith } from '../validation.js';
import {
  buildDocumentDetail,
  compactPositions,
  insertOutlineSections,
  insertSection,
  touchDocument,
} from '../services/documents.js';
import { generateOutline, generateSection } from '../services/generation.js';
import {
  htmlToText,
  sanitizeEditorHtml,
} from '../services/html.js';
import { countWords } from '../../shared/words.js';
import type { Section } from '../../shared/types.js';

const optionalList = (maxItems: number, maxLen: number) =>
  z
    .array(z.union([z.string(), z.number()]).transform((value) => String(value).slice(0, maxLen)))
    .max(40)
    .optional()
    .transform((value) => (value === undefined ? undefined : cleanList(value, maxItems)));

const createSectionSchema = z.object({
  heading: z.string().trim().min(1, 'Heading is required.').max(220),
  level: z.union([z.literal(2), z.literal(3)]).optional().default(2),
  summary: z.string().trim().max(3000).optional().default(''),
  key_points: optionalList(12, 500),
  keywords: optionalList(12, 120),
  target_words: z.number().int().min(20).max(3000).optional().default(300),
  position: z.number().int().min(0).max(500).optional(),
});

const updateSectionSchema = z.object({
  heading: z.string().trim().min(1, 'Heading is required.').max(220).optional(),
  level: z.union([z.literal(2), z.literal(3)]).optional(),
  summary: z.string().trim().max(3000).optional(),
  key_points: optionalList(12, 500),
  keywords: optionalList(12, 120),
  target_words: z.number().int().min(20).max(3000).optional(),
  content_html: z.string().max(700_000, 'Section content is too large.').optional(),
  content_json: z.unknown().optional(),
});

const generateSectionSchema = z.object({
  mode: z.enum(['generate', 'rewrite']).optional().default('generate'),
  instructions: z.string().trim().max(3000).optional(),
  current_html: z.string().max(700_000).optional(),
});

const reorderSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
});

function mapSections(db: RouteContext['db'], documentId: string): Section[] {
  return listSections(db, documentId).map(mapSection);
}

export function createOutlineRouter(ctx: RouteContext): Router {
  const { db, box, aiTimeoutMs } = ctx;
  const router = Router();

  /* ------------------------------ add section ------------------------------ */

  router.post('/documents/:id/sections', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document } = getOwnedDocument(db, userId, req.params.id);
    const body = parseWith(createSectionSchema, req.body, 'Please check the section.');
    const now = nowIso();
    let sectionId = '';
    transaction(db, () => {
      sectionId = insertSection(
        db,
        document.id,
        {
          heading: body.heading,
          level: body.level,
          summary: body.summary,
          key_points: body.key_points ?? [],
          keywords: body.keywords ?? [],
          target_words: body.target_words,
        },
        undefined,
        now,
      );
      if (body.position !== undefined) {
        const ids = listSections(db, document.id)
          .map((row) => row.id)
          .filter((id) => id !== sectionId);
        const index = Math.max(0, Math.min(body.position, ids.length));
        ids.splice(index, 0, sectionId);
        ids.forEach((id, position) => {
          dbRun(db, 'UPDATE sections SET position = ? WHERE id = ?', position, id);
        });
      }
      touchDocument(db, document.id, now);
    });
    const row = dbGet<Parameters<typeof mapSection>[0]>(db, 'SELECT * FROM sections WHERE id = ?', sectionId);
    if (!row) throw new ApiError(500, 'INTERNAL_ERROR', 'Section could not be created.');
    res.status(201).json({ section: mapSection(row), sections: mapSections(db, document.id) });
  });

  /* -------------------------------- reorder -------------------------------- */

  router.post('/documents/:id/sections/reorder', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document } = getOwnedDocument(db, userId, req.params.id);
    const body = parseWith(reorderSchema, req.body, 'Please check the section order.');
    const existing = listSections(db, document.id);
    const existingIds = existing.map((row) => row.id);
    const unique = new Set(body.ids);
    if (unique.size !== body.ids.length || body.ids.length !== existingIds.length || body.ids.some((id) => !existingIds.includes(id))) {
      throw badRequest('The section list is out of date. Reload the document and try again.');
    }
    const now = nowIso();
    transaction(db, () => {
      body.ids.forEach((id, position) => {
        dbRun(db, 'UPDATE sections SET position = ?, updated_at = ? WHERE id = ?', position, now, id);
      });
      touchDocument(db, document.id, now);
    });
    res.json({ sections: mapSections(db, document.id) });
  });

  /* --------------------------- generate outline ---------------------------- */

  router.post('/documents/:id/sections/generate', async (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document, project } = getOwnedDocument(db, userId, req.params.id);
    const force = (req.body ?? {}).force === true;
    const outcome = await generateOutline(db, box, aiTimeoutMs, userId, document, project, { force });
    res.json({
      sections: outcome.sections,
      provider: outcome.provider,
      model: outcome.model,
      duration_ms: outcome.duration_ms,
      replaced: outcome.replaced,
    });
  });

  /* ------------------------ restore outline from brief ---------------------- */

  router.post('/documents/:id/sections/from-brief', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document } = getOwnedDocument(db, userId, req.params.id);
    const brief = parseBrief(document);
    if (!brief) throw new ApiError(409, 'BRIEF_REQUIRED', 'Generate or save a content brief first.');
    const force = (req.body ?? {}).force === true;
    const existing = listSections(db, document.id);
    if (existing.some((row) => row.content_html.trim().length > 0) && !force) {
      throw new ApiError(
        409,
        'OUTLINE_HAS_CONTENT',
        'Some sections already contain content. Confirm that you want to replace the outline — existing section text will be permanently removed.',
      );
    }
    if (!brief.outline || brief.outline.length === 0) {
      throw new ApiError(409, 'BRIEF_HAS_NO_OUTLINE', 'This brief has no proposed outline. Generate an outline with AI or add sections manually.');
    }
    const now = nowIso();
    transaction(db, () => {
      dbRun(db, 'DELETE FROM sections WHERE document_id = ?', document.id);
      insertOutlineSections(db, document.id, brief.outline, now);
      touchDocument(db, document.id, now);
    });
    const fresh = getOwnedDocument(db, userId, document.id).document;
    res.json({ document: buildDocumentDetail(db, fresh) });
  });

  /* ------------------------------ update section --------------------------- */

  router.patch('/sections/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { section, document } = getOwnedSection(db, userId, req.params.id);
    const raw = (req.body ?? {}) as Record<string, unknown>;
    if (Object.keys(raw).length === 0) throw new ApiError(400, 'VALIDATION_ERROR', 'No changes were provided.');
    const body = parseWith(updateSectionSchema, req.body, 'Please check the section.');

    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    const now = nowIso();

    if (body.heading !== undefined) {
      sets.push('heading = ?');
      params.push(body.heading);
    }
    if (body.level !== undefined) {
      sets.push('level = ?');
      params.push(body.level);
    }
    if (body.summary !== undefined) {
      sets.push('summary = ?');
      params.push(body.summary);
    }
    if (body.key_points !== undefined) {
      sets.push('key_points = ?');
      params.push(JSON.stringify(body.key_points));
    }
    if (body.keywords !== undefined) {
      sets.push('keywords = ?');
      params.push(JSON.stringify(body.keywords));
    }
    if (body.target_words !== undefined) {
      sets.push('target_words = ?');
      params.push(body.target_words);
    }

    if (typeof body.content_html === 'string') {
      const cleanHtml = sanitizeEditorHtml(body.content_html);
      const text = htmlToText(cleanHtml);
      const wordCount = countWords(text);
      const status = text.trim().length === 0 ? 'empty' : 'edited';
      sets.push('content_html = ?', 'content_json = ?', 'word_count = ?', 'status = ?');
      params.push(cleanHtml, body.content_json === undefined || body.content_json === null ? null : JSON.stringify(body.content_json), wordCount, status);
      if (status === 'empty') {
        // Clearing a section resets its generated provenance so the UI shows it as unwritten.
        sets.push('generated_at = ?', 'generated_model = ?', 'generation_mode = ?');
        params.push(null, null, null);
      }
    }

    sets.push('updated_at = ?');
    params.push(now, section.id);
    dbRun(db, `UPDATE sections SET ${sets.join(', ')} WHERE id = ?`, ...params);
    touchDocument(db, document.id, now);

    const fresh = dbGet<Parameters<typeof mapSection>[0]>(db, 'SELECT * FROM sections WHERE id = ?', section.id);
    if (!fresh) throw new ApiError(500, 'INTERNAL_ERROR', 'Section could not be saved.');
    res.json({ section: mapSection(fresh) });
  });

  /* ------------------------------ delete section --------------------------- */

  router.delete('/sections/:id', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { section, document } = getOwnedSection(db, userId, req.params.id);
    const now = nowIso();
    transaction(db, () => {
      dbRun(db, 'DELETE FROM sections WHERE id = ?', section.id);
      compactPositions(db, document.id);
      touchDocument(db, document.id, now);
    });
    res.json({ ok: true, sections: mapSections(db, document.id) });
  });

  /* ------------------------------ generate section ------------------------- */

  router.post('/sections/:id/generate', async (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { section, document, project } = getOwnedSection(db, userId, req.params.id);
    const body = parseWith(generateSectionSchema, req.body ?? {}, 'Please check the generation request.');
    const outcome = await generateSection(db, box, aiTimeoutMs, userId, section, document, project, {
      mode: body.mode,
      instructions: body.instructions || undefined,
      current_html: body.current_html,
    });
    res.json(outcome);
  });

  return router;
}
