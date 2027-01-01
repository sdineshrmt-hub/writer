import { z } from 'zod';
import type { Brief, BriefOutlineItem } from '../../shared/types.js';
import { slugify } from '../validation.js';

function str(min: number, max: number) {
  return z.string().trim().min(min).max(max);
}

function dedupe(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const value = item.trim().replace(/\s+/g, ' ');
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/** Array of strings that tolerates a missing field or non-string entries. */
function stringList(maxItems: number, maxLen: number) {
  return z
    .array(z.union([z.string(), z.number()]).transform((v) => String(v).trim().slice(0, maxLen)))
    .optional()
    .transform((value) => dedupe(value ?? []).filter(Boolean).slice(0, maxItems));
}

const levelSchema = z.coerce
  .number()
  .int()
  .min(2)
  .max(3)
  .catch(2)
  .transform((value) => (value === 3 ? (3 as const) : (2 as const)));

const targetWordsSchema = z.coerce
  .number()
  .int()
  .min(60)
  .max(1200)
  .catch(250);

export const briefOutlineItemSchema = z.object({
  heading: str(2, 220),
  level: levelSchema,
  summary: z.string().trim().max(2000).optional().default(''),
  key_points: stringList(6, 400),
  keywords: stringList(6, 120),
  target_words: targetWordsSchema,
});

export type BriefOutlineItemInput = z.infer<typeof briefOutlineItemSchema>;

export const briefSchema = z.object({
  recommended_title: str(3, 240),
  meta_title: str(3, 240),
  meta_description: str(10, 500),
  slug: str(1, 160),
  search_intent_summary: str(5, 3000),
  audience_summary: str(5, 3000),
  angle: str(5, 3000),
  hook: str(3, 2500),
  tone_guidance: str(3, 2000),
  primary_keyword: str(1, 160),
  secondary_keywords: stringList(20, 120),
  entities_or_terms: stringList(30, 120),
  key_points: z.array(z.union([z.string(), z.number()]).transform((v) => String(v).trim())).min(3).max(14),
  questions_to_answer: stringList(12, 400),
  cta_suggestion: z.string().trim().max(1200).optional().default(''),
  research_notes: stringList(12, 600),
  outline: z.array(briefOutlineItemSchema).min(3).max(14),
});

export type BriefInput = z.infer<typeof briefSchema>;

export const outlineSchema = z.object({
  sections: z.array(briefOutlineItemSchema).min(2).max(16),
});

export type OutlineInput = z.infer<typeof outlineSchema>;

export function truncateAtWord(text: string, max: number): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const base = lastSpace >= cut.length * 0.6 ? cut.slice(0, lastSpace) : cut;
  return `${base.replace(/[\s,;:.-]+$/g, '')}…`;
}

/** Scale section target words so they add up to the document target. */
export function scaleTargetWords(items: { target_words: number }[], total: number): void {
  if (items.length === 0) return;
  const safeTotal = Math.max(200, total);
  const sum = items.reduce((acc, item) => acc + (item.target_words || 0), 0);
  if (sum <= 0) {
    const each = Math.max(60, Math.round(safeTotal / items.length));
    items.forEach((item) => (item.target_words = each));
    return;
  }
  let running = 0;
  items.forEach((item, index) => {
    if (index === items.length - 1) {
      item.target_words = Math.max(60, safeTotal - running);
    } else {
      const scaled = Math.max(60, Math.round(((item.target_words || 0) / sum) * safeTotal));
      item.target_words = scaled;
      running += scaled;
    }
  });
}

const URL_RE = /https?:\/\/[^\s)"'<>]+/gi;

function stripUrlsFromText(text: string, allowedUrls: Set<string>, allowedHosts: Set<string>): string {
  return text.replace(URL_RE, (raw) => {
    const trimmed = raw.replace(/[.,;:]+$/, '');
    const trailing = raw.slice(trimmed.length);
    try {
      const url = new URL(trimmed);
      if (allowedUrls.has(url.href) || allowedHosts.has(url.hostname.toLowerCase())) return raw;
    } catch {
      // fall through
    }
    return `[unverified link removed]${trailing}`;
  });
}

/** Remove any URL the model was not given (anti-hallucinated citations). */
export function stripUnknownUrlsFromBrief(brief: Brief, allowedUrls: string[], allowedHosts: string[]): Brief {
  const urls = new Set(allowedUrls);
  const hosts = new Set(allowedHosts.map((host) => host.toLowerCase()));
  const clean = (value: string) => stripUrlsFromText(value, urls, hosts);
  const cleanList = (list: string[]) => list.map(clean).filter((item) => item.replace(/\[unverified link removed\]/g, '').trim().length > 0);
  return {
    ...brief,
    recommended_title: clean(brief.recommended_title),
    meta_title: clean(brief.meta_title),
    meta_description: clean(brief.meta_description),
    slug: brief.slug,
    search_intent_summary: clean(brief.search_intent_summary),
    audience_summary: clean(brief.audience_summary),
    angle: clean(brief.angle),
    hook: clean(brief.hook),
    tone_guidance: clean(brief.tone_guidance),
    primary_keyword: clean(brief.primary_keyword),
    secondary_keywords: cleanList(brief.secondary_keywords),
    entities_or_terms: cleanList(brief.entities_or_terms),
    key_points: cleanList(brief.key_points),
    questions_to_answer: cleanList(brief.questions_to_answer),
    cta_suggestion: clean(brief.cta_suggestion),
    research_notes: cleanList(brief.research_notes),
    outline: brief.outline.map((item) => ({
      ...item,
      heading: clean(item.heading),
      summary: clean(item.summary),
      key_points: cleanList(item.key_points),
      keywords: cleanList(item.keywords),
    })),
  };
}

/** Convert validated model output into the canonical persisted Brief. */
export function finalizeBrief(input: BriefInput, documentTargetWords: number, allowedUrls: string[], allowedHosts: string[]): Brief {
  const outline: BriefOutlineItem[] = input.outline.map((item) => ({
    heading: item.heading.trim(),
    level: item.level,
    summary: item.summary.trim(),
    key_points: dedupe(item.key_points),
    keywords: dedupe(item.keywords),
    target_words: item.target_words,
  }));
  scaleTargetWords(outline, documentTargetWords);

  // A level-3 item cannot open the document; promote a leading H3 to H2.
  if (outline.length > 0 && outline[0].level === 3) outline[0].level = 2;

  const brief: Brief = {
    recommended_title: input.recommended_title.trim(),
    meta_title: truncateAtWord(input.meta_title, 70),
    meta_description: truncateAtWord(input.meta_description, 170),
    slug: slugify(input.slug || input.recommended_title),
    search_intent_summary: input.search_intent_summary.trim(),
    audience_summary: input.audience_summary.trim(),
    angle: input.angle.trim(),
    hook: input.hook.trim(),
    tone_guidance: input.tone_guidance.trim(),
    primary_keyword: input.primary_keyword.trim(),
    secondary_keywords: dedupe(input.secondary_keywords),
    entities_or_terms: dedupe(input.entities_or_terms),
    key_points: dedupe(input.key_points),
    questions_to_answer: dedupe(input.questions_to_answer),
    cta_suggestion: input.cta_suggestion.trim(),
    research_notes: dedupe(input.research_notes),
    outline,
  };
  return stripUnknownUrlsFromBrief(brief, allowedUrls, allowedHosts);
}

/** Convert validated outline output into normalized outline items scaled to the target. */
export function finalizeOutlineItems(items: BriefOutlineItemInput[], documentTargetWords: number): BriefOutlineItem[] {
  const outline: BriefOutlineItem[] = items.map((item) => ({
    heading: item.heading.trim(),
    level: item.level,
    summary: item.summary.trim(),
    key_points: dedupe(item.key_points),
    keywords: dedupe(item.keywords),
    target_words: item.target_words,
  }));
  scaleTargetWords(outline, documentTargetWords);
  if (outline.length > 0 && outline[0].level === 3) outline[0].level = 2;
  return outline;
}

/** Schema for the editable brief payload sent by the client. */
export const briefUpdateSchema = z.object({
  recommended_title: str(3, 240),
  meta_title: str(3, 240),
  meta_description: str(10, 500),
  slug: z.string().trim().max(160).optional().default(''),
  search_intent_summary: z.string().trim().max(3000).optional().default(''),
  audience_summary: z.string().trim().max(3000).optional().default(''),
  angle: str(5, 3000),
  hook: z.string().trim().max(2500).optional().default(''),
  tone_guidance: z.string().trim().max(2000).optional().default(''),
  primary_keyword: z.string().trim().max(160).optional().default(''),
  secondary_keywords: stringList(20, 120),
  entities_or_terms: stringList(30, 120),
  key_points: stringList(14, 500),
  questions_to_answer: stringList(12, 400),
  cta_suggestion: z.string().trim().max(1200).optional().default(''),
  research_notes: stringList(12, 600),
  outline: z.array(briefOutlineItemSchema).max(20).optional().default([]),
});
