import type {
  ContentDocumentDetail,
  ContentType,
  DocumentListItem,
  DocumentStage,
  SearchIntent,
  Section,
  SectionStatus,
} from '../../shared/types';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatNumber(value: number): string {
  return Number(value || 0).toLocaleString('en-US');
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const suffix = hours >= 12 ? 'pm' : 'am';
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} · ${hour12}:${minutes} ${suffix}`;
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const diff = Date.now() - date.getTime();
  if (diff < 0) return formatDate(iso);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  return formatDate(iso);
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/** Split a comma/newline separated list field into trimmed, de-duplicated entries. */
export function splitList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[,\n]/)) {
    const value = raw.trim().replace(/\s+/g, ' ');
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/** Split a one-per-line textarea into trimmed, non-empty lines (order kept, duplicates dropped). */
export function splitLines(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

export function truncate(text: string, max: number): string {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export const CONTENT_TYPE_OPTIONS: ContentType[] = [
  'blog_post',
  'listicle',
  'how_to_guide',
  'comparison',
  'pillar_guide',
  'landing_page',
  'product_page',
  'faq',
  'other',
];

export const SEARCH_INTENT_OPTIONS: SearchIntent[] = [
  'informational',
  'commercial',
  'transactional',
  'navigational',
  'comparison',
];

export const STAGE_LABELS: Record<DocumentStage, string> = {
  setup: 'Setup',
  brief: 'Brief',
  outline: 'Outline',
  writing: 'Writing',
  complete: 'Complete',
};

export const STAGE_ROUTES: Record<DocumentStage, 'setup' | 'brief' | 'outline' | 'write'> = {
  setup: 'setup',
  brief: 'brief',
  outline: 'outline',
  writing: 'write',
  complete: 'write',
};

export const SECTION_STATUS_LABELS: Record<SectionStatus, string> = {
  empty: 'Not written',
  generated: 'Generated',
  edited: 'Edited',
};

export const SECTION_STATUS_HINTS: Record<SectionStatus, string> = {
  empty: 'Nothing written in this section yet.',
  generated: 'Written by AI in the last generation.',
  edited: 'Written or edited by hand.',
};

export const STAGE_ORDER: DocumentStage[] = ['setup', 'brief', 'outline', 'writing'];

export interface DocumentMeta {
  sections: Section[];
  section_count: number;
  sections_with_content: number;
  total_words: number;
  target_words_total: number;
  stage: DocumentStage;
}

/** Client-side mirror of the server's progress/stage computation for a set of sections. */
export function computeDocumentMeta(
  sections: Section[],
  brief: ContentDocumentDetail['brief'],
): DocumentMeta {
  const written = sections.filter((section) => section.content_html.trim().length > 0);
  let stage: DocumentStage;
  if (!brief) stage = 'setup';
  else if (sections.length === 0) stage = 'brief';
  else if (written.length === 0) stage = 'outline';
  else if (written.length === sections.length) stage = 'complete';
  else stage = 'writing';
  return {
    sections,
    section_count: sections.length,
    sections_with_content: written.length,
    total_words: sections.reduce((sum, section) => sum + section.word_count, 0),
    target_words_total: sections.reduce((sum, section) => sum + section.target_words, 0),
    stage,
  };
}

/** Route to open a document at its furthest sensible workflow step. */
export function documentEntryRoute(doc: Pick<DocumentListItem, 'id' | 'stage'>): string {
  return `/documents/${doc.id}/${STAGE_ROUTES[doc.stage]}`;
}

/** Format a word target as a ±10% range. */
export function targetRange(target: number): { min: number; max: number } {
  return { min: Math.round(target * 0.9), max: Math.round(target * 1.1) };
}

export const KIND_LABELS: Record<string, string> = {
  openai: 'OpenAI-compatible',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
};
