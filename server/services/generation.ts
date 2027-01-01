import type { z } from 'zod';
import type { Db } from '../db.js';
import { dbRun, nowIso, transaction } from '../db.js';
import { ApiError } from '../errors.js';
import {
  getDefaultProvider,
  listSections,
  mapDocument,
  mapSection,
  parseBrief,
  type DocumentRow,
  type ProjectRow,
  type ProviderRow,
  type SectionRow,
} from '../models.js';
import type { SecretBox } from '../crypto.js';
import type {
  Brief,
  GenerationIssue,
  KnowledgeEntry,
  OutlineGenerationResult,
  Project,
  SectionGenerationResult,
} from '../../shared/types.js';
import { loadProjectContext, type ProjectContext } from './context.js';
import {
  buildBannedCorrection,
  buildBriefPrompts,
  buildJsonRepairInstruction,
  buildOutlinePrompts,
  buildSectionPrompts,
  sectionExcerpt,
  type PromptPair,
} from './prompts.js';
import { briefSchema, finalizeBrief, finalizeOutlineItems, outlineSchema } from './schemas.js';
import { extractJsonObject } from './ai/json.js';
import { AiError, AiResponseError, chat, type AiConfig, type ChatResult } from './ai/index.js';
import {
  htmlToText,
  normalizeGeneratedHtml,
  sanitizeEditorHtml,
  stripDisallowedLinks,
} from './html.js';
import { findBannedMatches, summarizeBannedMatches } from '../../shared/banned.js';
import { countWords } from '../../shared/words.js';
import { insertOutlineSections, insertSection, touchDocument } from './documents.js';

/* ------------------------------ provider setup ------------------------------ */

export function isLoopbackUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

export function configFromProviderRow(box: SecretBox, row: ProviderRow): AiConfig {
  let apiKey = '';
  if (row.api_key_enc) {
    try {
      apiKey = box.decrypt(row.api_key_enc);
    } catch {
      throw new ApiError(
        500,
        'AI_KEY_UNREADABLE',
        'The saved API key could not be decrypted. Re-enter the key in AI settings.',
      );
    }
  }
  return {
    kind: row.kind,
    baseUrl: row.base_url,
    apiKey,
    model: row.model.trim(),
    temperature: row.temperature,
    maxTokens: row.max_tokens,
  };
}

/**
 * Resolve the default provider for generation. Throws 412 AI_NOT_CONFIGURED when the user
 * has not configured a usable provider — there is no simulated fallback.
 */
export function resolveGenerationProvider(db: Db, box: SecretBox, userId: string): { row: ProviderRow; config: AiConfig } {
  const row = getDefaultProvider(db, userId);
  if (!row) {
    throw new ApiError(
      412,
      'AI_NOT_CONFIGURED',
      'No AI provider is configured yet. Open AI settings, add a provider with your API key, and make it the default before generating content.',
    );
  }
  const config = configFromProviderRow(box, row);
  if (!config.apiKey && !isLoopbackUrl(row.base_url)) {
    throw new ApiError(
      412,
      'AI_NOT_CONFIGURED',
      `The default provider "${row.name}" has no API key. Open AI settings to add one.`,
    );
  }
  if (!config.model) {
    throw new ApiError(
      412,
      'AI_NOT_CONFIGURED',
      `The default provider "${row.name}" has no model selected. Open AI settings to choose one.`,
    );
  }
  return { row, config };
}

/* ------------------------------ link allowlist ------------------------------ */

export function collectAllowedLinks(project: Project, knowledge: KnowledgeEntry[]): { urls: string[]; hosts: string[] } {
  const urls = new Set<string>();
  for (const entry of knowledge) {
    if (!entry.source_url) continue;
    try {
      urls.add(new URL(entry.source_url).href);
    } catch {
      // ignore malformed stored URLs
    }
  }
  const hosts = new Set<string>();
  if (project.domain) {
    const raw = project.domain.trim();
    if (raw) {
      try {
        const url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
        const host = url.hostname.toLowerCase();
        const bare = host.replace(/^www\./, '');
        hosts.add(host);
        hosts.add(bare);
        hosts.add(`www.${bare}`);
      } catch {
        // ignore invalid domain text
      }
    }
  }
  return { urls: [...urls], hosts: [...hosts] };
}

/* --------------------------- structured AI calls --------------------------- */

interface StructuredResult<T> {
  data: T;
  model: string;
}

/**
 * Call the model expecting JSON, validate with zod, and allow a single repair round-trip
 * with the validation problems. Throws AiResponseError when the second attempt is unusable.
 */
export async function callStructured<T>(
  config: AiConfig,
  prompts: PromptPair,
  schema: z.ZodType<T>,
  timeoutMs: number,
  label: string,
): Promise<StructuredResult<T>> {
  let previous: string | undefined;
  let followUp: string | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result: ChatResult = await chat(config, {
      system: prompts.system,
      user: prompts.user,
      json: true,
      timeoutMs,
      ...(previous && followUp ? { previousAssistant: previous, followUpUser: followUp } : {}),
    });
    try {
      const json = extractJsonObject(result.text);
      const parsed = schema.safeParse(json);
      if (parsed.success) return { data: parsed.data, model: result.model };
      const problems = parsed.error.issues
        .slice(0, 8)
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ');
      previous = result.text;
      followUp = buildJsonRepairInstruction(`it did not match the required JSON structure (${problems})`);
    } catch (error) {
      if (!(error instanceof AiResponseError)) throw error;
      previous = result.text;
      followUp = buildJsonRepairInstruction('it was not valid JSON');
    }
  }
  throw new AiResponseError(
    `${label} failed: the AI provider returned an unusable JSON response twice. Nothing was changed — try again or switch models in AI settings.`,
  );
}

/* -------------------------------- brief ----------------------------------- */

export interface BriefGenerationOutcome {
  provider: string;
  model: string;
  duration_ms: number;
  brief: Brief;
  sections_created: number;
}

export async function generateBrief(
  db: Db,
  box: SecretBox,
  aiTimeoutMs: number,
  userId: string,
  docRow: DocumentRow,
  projectRow: ProjectRow,
): Promise<BriefGenerationOutcome> {
  const { row: providerRow, config } = resolveGenerationProvider(db, box, userId);
  const context = loadProjectContext(db, projectRow);
  const started = Date.now();

  const prompts = buildBriefPrompts({
    project: context.project,
    document: mapDocument(docRow),
    knowledge: context.knowledge,
    rules: context.rules,
    banned: context.banned,
  });

  const { data, model } = await callStructured(config, prompts, briefSchema, aiTimeoutMs, 'Brief generation');
  const links = collectAllowedLinks(context.project, context.knowledge);
  const brief = finalizeBrief(data, docRow.target_words, links.urls, links.hosts);

  const now = nowIso();
  let sectionsCreated = 0;
  transaction(db, () => {
    const existing = listSections(db, docRow.id);
    if (existing.length === 0) {
      insertOutlineSections(db, docRow.id, brief.outline, now);
      sectionsCreated = brief.outline.length;
    }
    dbRun(
      db,
      `UPDATE documents
         SET brief_json = ?, brief_generated_at = ?, brief_provider = ?, brief_model = ?, updated_at = ?
       WHERE id = ?`,
      JSON.stringify(brief),
      now,
      providerRow.name,
      model,
      now,
      docRow.id,
    );
  });

  return {
    provider: providerRow.name,
    model,
    duration_ms: Date.now() - started,
    brief,
    sections_created: sectionsCreated,
  };
}

/* -------------------------------- outline ---------------------------------- */

export interface OutlineGenerationOutcome extends OutlineGenerationResult {
  replaced: number;
}

export async function generateOutline(
  db: Db,
  box: SecretBox,
  aiTimeoutMs: number,
  userId: string,
  docRow: DocumentRow,
  projectRow: ProjectRow,
  options: { force?: boolean } = {},
): Promise<OutlineGenerationOutcome> {
  const brief = parseBrief(docRow);
  if (!brief) {
    throw new ApiError(409, 'BRIEF_REQUIRED', 'Generate or save a content brief before generating an outline.');
  }
  const existing = listSections(db, docRow.id);
  const writtenSections = existing.filter((section) => section.content_html.trim().length > 0);
  if (writtenSections.length > 0 && !options.force) {
    throw new ApiError(
      409,
      'OUTLINE_HAS_CONTENT',
      'Some sections already contain content. Confirm that you want to replace the outline — existing section text will be permanently removed.',
      { sections_with_content: writtenSections.length },
    );
  }

  const { row: providerRow, config } = resolveGenerationProvider(db, box, userId);
  const context = loadProjectContext(db, projectRow);
  const started = Date.now();
  const prompts = buildOutlinePrompts({
    project: context.project,
    document: mapDocument(docRow),
    knowledge: context.knowledge,
    rules: context.rules,
    banned: context.banned,
    brief,
  });
  const { data, model } = await callStructured(config, prompts, outlineSchema, aiTimeoutMs, 'Outline generation');
  const items = finalizeOutlineItems(data.sections, docRow.target_words);

  const now = nowIso();
  transaction(db, () => {
    dbRun(db, 'DELETE FROM sections WHERE document_id = ?', docRow.id);
    insertOutlineSections(db, docRow.id, items, now);
    touchDocument(db, docRow.id, now);
  });

  const fresh = listSections(db, docRow.id);
  return {
    sections: fresh.map(mapSection),
    provider: providerRow.name,
    model,
    duration_ms: Date.now() - started,
    replaced: existing.length,
  };
}

/* -------------------------------- sections --------------------------------- */

export interface SectionGenerationOutcome extends SectionGenerationResult {
  retried_for_banned_words: boolean;
}

export async function generateSection(
  db: Db,
  box: SecretBox,
  aiTimeoutMs: number,
  userId: string,
  sectionRow: SectionRow,
  docRow: DocumentRow,
  projectRow: ProjectRow,
  options: { mode: 'generate' | 'rewrite'; instructions?: string; current_html?: string },
): Promise<SectionGenerationOutcome> {
  const { row: providerRow, config } = resolveGenerationProvider(db, box, userId);
  const context = loadProjectContext(db, projectRow);
  const sectionRows = listSections(db, docRow.id);
  const currentIndex = sectionRows.findIndex((row) => row.id === sectionRow.id);
  if (currentIndex < 0) throw new ApiError(404, 'NOT_FOUND', 'Section not found.');
  const brief = parseBrief(docRow);
  const links = collectAllowedLinks(context.project, context.knowledge);

  const mode = options.mode === 'rewrite' ? 'rewrite' : 'generate';
  let currentHtml = '';
  if (mode === 'rewrite') {
    currentHtml = sanitizeEditorHtml(options.current_html ?? sectionRow.content_html);
    if (!htmlToText(currentHtml).trim()) {
      throw new ApiError(409, 'NOTHING_TO_REWRITE', 'This section has no content to rewrite yet. Generate it first.');
    }
  }

  const previousRow = currentIndex > 0 ? sectionRows[currentIndex - 1] : null;
  const previousText = previousRow ? sectionExcerpt(previousRow.content_html) : '';

  const prompts = buildSectionPrompts({
    project: context.project,
    document: mapDocument(docRow),
    brief,
    knowledge: context.knowledge,
    rules: context.rules,
    banned: context.banned,
    sections: sectionRows.map(mapSection),
    currentIndex,
    previousText,
    currentHtml,
    instructions: options.instructions,
    mode,
  });

  const started = Date.now();
  const cleanOutput = (raw: string): string => {
    const normalized = normalizeGeneratedHtml(raw, { sectionHeading: sectionRow.heading });
    if (!normalized) return '';
    return stripDisallowedLinks(normalized, { allowedUrls: links.urls, allowedHosts: links.hosts });
  };

  const first = await chat(config, {
    system: prompts.system,
    user: prompts.user,
    timeoutMs: aiTimeoutMs,
    maxTokens: Math.min(config.maxTokens, Math.max(1024, Math.round(sectionRow.target_words * 4))),
  });
  let finalHtml = cleanOutput(first.text);
  let finalModel = first.model;
  let retriedForBanned = false;

  if (finalHtml) {
    const firstText = htmlToText(finalHtml);
    const firstMatches = findBannedMatches(firstText, context.banned);
    if (firstMatches.length > 0) {
      retriedForBanned = true;
      const correction = buildBannedCorrection(summarizeBannedMatches(firstMatches).map(stripMatchDetail), firstMatches);
      try {
        const second = await chat(config, {
          system: prompts.system,
          user: prompts.user,
          previousAssistant: first.text,
          followUpUser: correction,
          timeoutMs: aiTimeoutMs,
          maxTokens: Math.min(config.maxTokens, Math.max(1024, Math.round(sectionRow.target_words * 4))),
        });
        const secondHtml = cleanOutput(second.text);
        if (secondHtml) {
          finalHtml = secondHtml;
          finalModel = second.model;
        }
      } catch {
        // A failed corrective retry keeps the first draft and still reports the issues.
      }
    }
  }

  const plainText = htmlToText(finalHtml);
  if (!finalHtml || !plainText.trim()) {
    throw new AiError(
      502,
      'AI_EMPTY_RESPONSE',
      'The AI provider returned no usable section content. Your existing content was not changed.',
    );
  }

  const wordCount = countWords(plainText);
  const matches = findBannedMatches(plainText, context.banned);
  const issues: GenerationIssue[] = [];
  const seenTerms = new Set<string>();
  for (const match of matches) {
    const key = match.term.toLowerCase();
    if (seenTerms.has(key)) continue;
    seenTerms.add(key);
    issues.push({
      type: 'banned_word',
      term: match.term,
      suggestion: match.suggestion,
      severity: match.severity,
      message: `Banned ${match.severity === 'error' ? 'phrase' : 'word'} “${match.matchedText}” found.${match.suggestion ? ` Try instead: ${match.suggestion}.` : ' Rephrase it.'}`,
    });
    if (issues.length >= 15) break;
  }
  const target = sectionRow.target_words;
  if (target > 0 && Math.abs(wordCount - target) / target > 0.25) {
    issues.push({
      type: 'word_count',
      severity: 'warn',
      message: `Section is ${wordCount} words against a ${target}-word target.${wordCount < target ? ' Consider asking the AI to expand it.' : ' Consider trimming it or regenerating with a tighter instruction.'}`,
    });
  }

  const now = nowIso();
  const finalModelName = finalModel || config.model;
  dbRun(
    db,
    `UPDATE sections
       SET content_html = ?, content_json = NULL, word_count = ?, status = 'generated',
           generation_mode = ?, generated_at = ?, generated_model = ?, updated_at = ?
     WHERE id = ?`,
    finalHtml,
    wordCount,
    mode,
    now,
    finalModelName,
    now,
    sectionRow.id,
  );
  touchDocument(db, docRow.id, now);

  return {
    section: mapSection({ ...sectionRow, content_html: finalHtml, content_json: null, word_count: wordCount, status: 'generated', generation_mode: mode, generated_at: now, generated_model: finalModelName, updated_at: now }),
    issues,
    provider: providerRow.name,
    model: finalModelName,
    duration_ms: Date.now() - started,
    retried_for_banned_words: retriedForBanned,
  };
}

/** summarizeBannedMatches returns either 'term' or 'term (found "x")'; keep only the term. */
function stripMatchDetail(label: string): string {
  return label.replace(/ \(found ".*"\)$/, '');
}

/** Create a single manual section (used by POST /documents/:id/sections). */
export function createManualSection(db: Db, documentId: string, input: Parameters<typeof insertSection>[2], position?: number): string {
  const id = insertSection(db, documentId, input, position);
  touchDocument(db, documentId);
  return id;
}

export type { ProjectContext };
