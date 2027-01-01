import type { Db } from '../db.js';
import { dbAll } from '../db.js';
import type { BannedRow, KnowledgeRow, ProjectRow, RuleRow } from '../models.js';
import { mapBanned, mapKnowledge, mapRule } from '../models.js';
import type { BannedWord, KnowledgeEntry, Project, WritingRule } from '../../shared/types.js';

export interface ProjectContext {
  project: Project;
  knowledge: KnowledgeEntry[];
  rules: WritingRule[];
  banned: BannedWord[];
}

/** Load the project profile plus enabled knowledge, rules and banned words for prompting. */
export function loadProjectContext(db: Db, projectRow: ProjectRow): ProjectContext {
  const knowledge = dbAll<KnowledgeRow>(
    db,
    'SELECT * FROM knowledge_entries WHERE project_id = ? AND enabled = 1 ORDER BY category ASC, created_at ASC',
    projectRow.id,
  ).map(mapKnowledge);
  const rules = dbAll<RuleRow>(
    db,
    'SELECT * FROM writing_rules WHERE project_id = ? AND enabled = 1 ORDER BY position ASC, created_at ASC',
    projectRow.id,
  ).map(mapRule);
  const banned = dbAll<BannedRow>(
    db,
    'SELECT * FROM banned_words WHERE project_id = ? AND enabled = 1 ORDER BY created_at ASC',
    projectRow.id,
  ).map(mapBanned);

  // Imported lazily to avoid a circular import with models.ts mappers.
  const project: Project = {
    id: projectRow.id,
    name: projectRow.name,
    domain: projectRow.domain,
    industry: projectRow.industry,
    description: projectRow.description,
    audience: projectRow.audience,
    tone: projectRow.tone,
    language: projectRow.language,
    notes: projectRow.notes,
    created_at: projectRow.created_at,
    updated_at: projectRow.updated_at,
  };

  return { project, knowledge, rules, banned };
}
