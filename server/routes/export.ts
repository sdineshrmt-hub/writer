import { Router } from 'express';
import type { RouteContext } from './ctx.js';
import { ApiError } from '../errors.js';
import { getOwnedDocument, listSections, parseBrief } from '../models.js';
import { buildHtmlExport, buildMarkdownExport } from '../services/export.js';
import { slugify } from '../validation.js';

export function createExportRouter(ctx: RouteContext): Router {
  const { db } = ctx;
  const router = Router();

  router.get('/documents/:id/export', (req, res) => {
    const userId = (req.user as { id: string }).id;
    const { document } = getOwnedDocument(db, userId, req.params.id);
    const format = String(req.query.format ?? 'md').toLowerCase();
    if (format !== 'md' && format !== 'html') {
      throw new ApiError(400, 'INVALID_FORMAT', 'Choose an export format of "md" or "html".');
    }
    const sections = listSections(db, document.id);
    const hasContent = sections.some((section) => section.content_html.trim().length > 0);
    if (!hasContent) {
      throw new ApiError(
        409,
        'NOTHING_TO_EXPORT',
        'There is no written content to export yet. Generate or write at least one section first.',
      );
    }
    const brief = parseBrief(document);
    const filename = `${slugify(brief?.slug || document.primary_keyword || document.title || 'document')}.${format}`;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    if (format === 'md') {
      const markdown = buildMarkdownExport(document, sections);
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.send(markdown);
    } else {
      const html = buildHtmlExport(document, sections);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    }
  });

  return router;
}
