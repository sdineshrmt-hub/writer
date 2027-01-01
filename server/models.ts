import type { Db } from './db.js';
import { dbGet, dbAll } from './db.js';
import { notFound } from './errors.js';
import { parseStringArray } from './validation.js';
import type {
  AiProvider,
  AiProviderKind,
  BannedSeverity,
  BannedWord,
  Brief,
  ContentDocument,
  ContentType,
  DocumentStage,
  KnowledgeEntry,
  Project,
  SearchIntent,
  Section,
  SectionStatus,
  User,
  WritingRule,
} from '../shared/types.js';

/* ---------------------------------- rows ---------------------------------- */

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  created_at: string;
}

export interface ProjectRow {
  id: string;
  user_id: string;
  name: string;
  domain: string | null;
  industry: string | null;
  description: string | null;
  audience: string | null;
  tone: string | null;
  language: string;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeRow {
  id: string;
  project_id: string;
  category: string;
  title: string;
  content: string;
  source_url: string | null;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export interface RuleRow {
  id: string;
  project_id: string;
  title: string;
  instruction: string;
  category: string;
  enabled: number;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface BannedRow {
  id: string;
  project_id: string;
  term: string;
  suggestion: string | null;
  severity: BannedSeverity;
  is_regex: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

export interface ProviderRow {
  id: string;
  user_id: string;
  name: string;
  kind: AiProviderKind;
  base_url: string;
  api_key_enc: string | null;
  api_key_last4: string | null;
  model: string;
  temperature: number;
  max_tokens: number;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export interface DocumentRow {
  id: string;
  project_id: string;
  user_id: string;
  title: string;
  content_type: ContentType;
  primary_keyword: string;
  secondary_keywords: string;
  search_intent: SearchIntent;
  audience: string;
  tone: string;
  language: string;
  target_words: number;
  cta: string;
  notes: string;
  brief_json: string | null;
  brief_generated_at: string | null;
  brief_provider: string | null;
  brief_model: string | null;
  created_at: string;
  updated_at: string;
}

export interface SectionRow {
  id: string;
  document_id: string;
  position: number;
  level: number;
  heading: string;
  summary: string;
  key_points: string;
  keywords: string;
  target_words: number;
  content_html: string;
  content_json: string | null;
  word_count: number;
  status: SectionStatus;
  generation_mode: string | null;
  generated_at: string | null;
  generated_model: string | null;
  created_at: string;
  updated_at: string;
}

/* -------------------------------- mappers --------------------------------- */

export function mapUser(row: UserRow): User {
  return { id: row.id, name: row.name, email: row.email, created_at: row.created_at };
}

export function mapProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    domain: row.domain,
    industry: row.industry,
    description: row.description,
    audience: row.audience,
    tone: row.tone,
    language: row.language,
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function mapKnowledge(row: KnowledgeRow): KnowledgeEntry {
  return {
    id: row.id,
    project_id: row.project_id,
    category: row.category,
    title: row.title,
    content: row.content,
    source_url: row.source_url,
    enabled: row.enabled === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function mapRule(row: RuleRow): WritingRule {
  return {
    id: row.id,
    project_id: row.project_id,
    title: row.title,
    instruction: row.instruction,
    category: row.category,
    enabled: row.enabled === 1,
    position: row.position,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function mapBanned(row: BannedRow): BannedWord {
  return {
    id: row.id,
    project_id: row.project_id,
    term: row.term,
    suggestion: row.suggestion,
    severity: row.severity,
    is_regex: row.is_regex === 1,
    enabled: row.enabled === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function mapProvider(row: ProviderRow): AiProvider {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    base_url: row.base_url,
    api_key_masked: row.api_key_last4 ? `••••••••${row.api_key_last4}` : null,
    has_key: Boolean(row.api_key_enc),
    model: row.model,
    temperature: row.temperature,
    max_tokens: row.max_tokens,
    is_default: row.is_default === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function parseBrief(row: DocumentRow): Brief | null {
  if (!row.brief_json) return null;
  try {
    return JSON.parse(row.brief_json) as Brief;
  } catch {
    return null;
  }
}

export function mapDocument(row: DocumentRow): ContentDocument {
  return {
    id: row.id,
    project_id: row.project_id,
    title: row.title,
    content_type: row.content_type,
    primary_keyword: row.primary_keyword,
    secondary_keywords: parseStringArray(row.secondary_keywords),
    search_intent: row.search_intent,
    audience: row.audience,
    tone: row.tone,
    language: row.language,
    target_words: row.target_words,
    cta: row.cta,
    notes: row.notes,
    brief: parseBrief(row),
    brief_generated_at: row.brief_generated_at,
    brief_provider: row.brief_provider,
    brief_model: row.brief_model,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function mapSection(row: SectionRow): Section {
  let contentJson: unknown | null = null;
  if (row.content_json) {
    try {
      contentJson = JSON.parse(row.content_json);
    } catch {
      contentJson = null;
    }
  }
  return {
    id: row.id,
    document_id: row.document_id,
    position: row.position,
    level: row.level === 3 ? 3 : 2,
    heading: row.heading,
    summary: row.summary,
    key_points: parseStringArray(row.key_points),
    keywords: parseStringArray(row.keywords),
    target_words: row.target_words,
    content_html: row.content_html,
    content_json: contentJson,
    word_count: row.word_count,
    status: row.status,
    generation_mode: row.generation_mode === 'rewrite' ? 'rewrite' : row.generation_mode === 'generate' ? 'generate' : null,
    generated_at: row.generated_at,
    generated_model: row.generated_model,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/* ------------------------------ stage helpers ------------------------------ */

export function computeStage(brief: Brief | null, sections: { content_html: string }[]): DocumentStage {
  if (!brief) return 'setup';
  if (sections.length === 0) return 'brief';
  const written = sections.filter((section) => section.content_html.trim().length > 0).length;
  if (written === 0) return 'outline';
  if (written === sections.length) return 'complete';
  return 'writing';
}

export function listSections(db: Db, documentId: string): SectionRow[] {
  return dbAll<SectionRow>(
    db,
    'SELECT * FROM sections WHERE document_id = ? ORDER BY position ASC, created_at ASC',
    documentId,
  );
}

/* ------------------------------ access control ----------------------------- */

/** Load a project only if it belongs to the user; otherwise 404 (never leak existence). */
export function getOwnedProject(db: Db, userId: string, projectId: string): ProjectRow {
  const row = dbGet<ProjectRow>(db, 'SELECT * FROM projects WHERE id = ? AND user_id = ?', projectId, userId);
  if (!row) throw notFound('Project not found.');
  return row;
}

/** Load a document only if its project belongs to the user. */
export function getOwnedDocument(
  db: Db,
  userId: string,
  documentId: string,
): { document: DocumentRow; project: ProjectRow } {
  const document = dbGet<DocumentRow>(db, 'SELECT * FROM documents WHERE id = ?', documentId);
  if (!document) throw notFound('Document not found.');
  const project = dbGet<ProjectRow>(
    db,
    'SELECT * FROM projects WHERE id = ? AND user_id = ?',
    document.project_id,
    userId,
  );
  if (!project) throw notFound('Document not found.');
  return { document, project };
}

/** Load a section through document → project ownership. */
export function getOwnedSection(
  db: Db,
  userId: string,
  sectionId: string,
): { section: SectionRow; document: DocumentRow; project: ProjectRow } {
  const section = dbGet<SectionRow>(db, 'SELECT * FROM sections WHERE id = ?', sectionId);
  if (!section) throw notFound('Section not found.');
  const document = dbGet<DocumentRow>(db, 'SELECT * FROM documents WHERE id = ?', section.document_id);
  if (!document) throw notFound('Section not found.');
  const project = dbGet<ProjectRow>(
    db,
    'SELECT * FROM projects WHERE id = ? AND user_id = ?',
    document.project_id,
    userId,
  );
  if (!project) throw notFound('Section not found.');
  return { section, document, project };
}

export function getOwnedProvider(db: Db, userId: string, providerId: string): ProviderRow {
  const row = dbGet<ProviderRow>(db, 'SELECT * FROM ai_providers WHERE id = ? AND user_id = ?', providerId, userId);
  if (!row) throw notFound('AI provider not found.');
  return row;
}

export function getDefaultProvider(db: Db, userId: string): ProviderRow | null {
  return (
    dbGet<ProviderRow>(
      db,
      'SELECT * FROM ai_providers WHERE user_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1',
      userId,
    ) ?? null
  );
}
