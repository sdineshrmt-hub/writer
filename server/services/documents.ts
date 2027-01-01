import type { Db } from '../db.js';
import { dbAll, dbGet, dbRun, newId, nowIso } from '../db.js';
import {
  computeStage,
  getDefaultProvider,
  listSections,
  mapDocument,
  mapSection,
  parseBrief,
  type DocumentRow,
  type SectionRow,
} from '../models.js';
import type {
  BriefOutlineItem,
  ContentDocumentDetail,
  DocumentListItem,
  Section,
} from '../../shared/types.js';

/** Build the full document payload returned to the editor (document + sections + progress). */
export function buildDocumentDetail(db: Db, row: DocumentRow): ContentDocumentDetail {
  const base = mapDocument(row);
  const sectionRows = listSections(db, row.id);
  const sections = sectionRows.map(mapSection);
  const written = sections.filter((section) => section.content_html.trim().length > 0);
  const provider = getDefaultProvider(db, row.user_id);
  return {
    ...base,
    sections,
    section_count: sections.length,
    sections_with_content: written.length,
    total_words: sections.reduce((sum, section) => sum + section.word_count, 0),
    target_words_total: sections.reduce((sum, section) => sum + section.target_words, 0),
    stage: computeStage(parseBrief(row), sections),
    has_provider: Boolean(provider && provider.model.trim() && (provider.api_key_enc || isLocal(provider.base_url))),
  };
}

function isLocal(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/** Summaries for the project's document list, ordered by most recently updated. */
export function listDocumentSummaries(db: Db, projectId: string): DocumentListItem[] {
  const rows = dbAll<DocumentRow>(
    db,
    'SELECT * FROM documents WHERE project_id = ? ORDER BY updated_at DESC, created_at DESC',
    projectId,
  );
  return rows.map((row) => {
    const sections = listSections(db, row.id);
    const withContent = sections.filter((section) => section.content_html.trim().length > 0);
    return {
      id: row.id,
      project_id: row.project_id,
      title: row.title,
      content_type: row.content_type,
      primary_keyword: row.primary_keyword,
      target_words: row.target_words,
      has_brief: Boolean(row.brief_json),
      section_count: sections.length,
      sections_with_content: withContent.length,
      total_words: sections.reduce((sum, section) => sum + section.word_count, 0),
      stage: computeStage(parseBrief(row), sections),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  });
}

export type SectionInsert = Pick<
  BriefOutlineItem,
  'heading' | 'level' | 'summary' | 'key_points' | 'keywords' | 'target_words'
>;

/** Insert a new empty section at the end of the document outline. */
export function insertSection(
  db: Db,
  documentId: string,
  item: SectionInsert,
  position?: number,
  timestamp?: string,
): string {
  const id = newId();
  const now = timestamp ?? nowIso();
  let pos = position;
  if (pos === undefined) {
    const row = dbGet<{ max_pos: number | null }>(
      db,
      'SELECT MAX(position) AS max_pos FROM sections WHERE document_id = ?',
      documentId,
    );
    pos = row?.max_pos === null || row?.max_pos === undefined ? 0 : row.max_pos + 1;
  }
  dbRun(
    db,
    `INSERT INTO sections (
       id, document_id, position, level, heading, summary, key_points, keywords, target_words,
       content_html, content_json, word_count, status, generation_mode, generated_at, generated_model,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, 0, 'empty', NULL, NULL, NULL, ?, ?)`,
    id,
    documentId,
    pos,
    item.level === 3 ? 3 : 2,
    item.heading.trim(),
    item.summary ?? '',
    JSON.stringify(item.key_points ?? []),
    JSON.stringify(item.keywords ?? []),
    Math.max(20, Math.round(item.target_words || 250)),
    now,
    now,
  );
  return id;
}

/** Insert all sections for a fresh outline inside an existing transaction. */
export function insertOutlineSections(db: Db, documentId: string, items: SectionInsert[], timestamp?: string): void {
  const now = timestamp ?? nowIso();
  items.forEach((item, index) => {
    insertSection(db, documentId, item, index, now);
  });
}

/** Re-number sections sequentially by their current order. */
export function compactPositions(db: Db, documentId: string): void {
  const rows = dbAll<{ id: string }>(
    db,
    'SELECT id FROM sections WHERE document_id = ? ORDER BY position ASC, created_at ASC',
    documentId,
  );
  rows.forEach((row, index) => {
    dbRun(db, 'UPDATE sections SET position = ? WHERE id = ?', index, row.id);
  });
}

export function touchDocument(db: Db, documentId: string, timestamp?: string): void {
  dbRun(db, 'UPDATE documents SET updated_at = ? WHERE id = ?', timestamp ?? nowIso(), documentId);
}

export function reloadSection(db: Db, sectionId: string): Section {
  const row = dbGet<SectionRow>(db, 'SELECT * FROM sections WHERE id = ?', sectionId);
  if (!row) throw new Error(`Section ${sectionId} disappeared`);
  return mapSection(row);
}

export function reloadDocument(db: Db, documentId: string): DocumentRow {
  const row = dbGet<DocumentRow>(db, 'SELECT * FROM documents WHERE id = ?', documentId);
  if (!row) throw new Error(`Document ${documentId} disappeared`);
  return row;
}
