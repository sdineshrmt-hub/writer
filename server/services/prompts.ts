import type {
  BannedWord,
  Brief,
  ContentDocument,
  KnowledgeEntry,
  Project,
  Section,
  WritingRule,
} from '../../shared/types.js';
import { htmlToPlainText as htmlToText } from '../../shared/words.js';

export interface PromptPair {
  system: string;
  user: string;
}

const KNOWLEDGE_CHAR_BUDGET = 7000;

export function formatProjectProfile(project: Project): string {
  const lines: string[] = [`Business / website name: ${project.name}`];
  if (project.domain) lines.push(`Website domain: ${project.domain}`);
  if (project.industry) lines.push(`Industry / niche: ${project.industry}`);
  if (project.description) lines.push(`What the business does: ${project.description}`);
  if (project.audience) lines.push(`Default target audience: ${project.audience}`);
  if (project.tone) lines.push(`Default tone of voice: ${project.tone}`);
  if (project.language) lines.push(`Default language: ${project.language}`);
  if (project.notes) lines.push(`Extra project notes: ${project.notes}`);
  return lines.join('\n');
}

/** Group knowledge entries by category under a character budget. Returns text + truncation flag. */
export function formatKnowledge(knowledge: KnowledgeEntry[]): { text: string; included: number; truncated: boolean } {
  if (knowledge.length === 0) {
    return { text: '(The knowledge base is empty. Do not invent business specifics.)', included: 0, truncated: false };
  }
  const groups = new Map<string, string[]>();
  let used = 0;
  let truncated = false;
  let included = 0;
  for (const entry of knowledge) {
    const source = entry.source_url ? ` (source: ${entry.source_url})` : '';
    const line = `- ${entry.title}: ${entry.content}${source}`;
    if (used + line.length > KNOWLEDGE_CHAR_BUDGET) {
      truncated = true;
      continue;
    }
    used += line.length;
    included += 1;
    const list = groups.get(entry.category) ?? [];
    list.push(line);
    groups.set(entry.category, list);
  }
  const sections: string[] = [];
  for (const [category, lines] of groups) {
    sections.push(`### ${category}\n${lines.join('\n')}`);
  }
  let text = sections.join('\n\n');
  if (truncated) {
    text += `\n\n(Knowledge base truncated to fit the context budget: ${included} of ${knowledge.length} entries included.)`;
  }
  return { text, included, truncated };
}

export function formatRules(rules: WritingRule[]): string {
  if (rules.length === 0) return '(No custom writing rules are enabled.)';
  return rules
    .map((rule, index) => `${index + 1}. [${rule.category}] ${rule.title}: ${rule.instruction}`)
    .join('\n');
}

export function formatBanned(banned: BannedWord[]): string {
  if (banned.length === 0) return '(No banned words are configured.)';
  return banned
    .map((word) => {
      const label = word.is_regex ? `/${word.term}/ (regex, case-insensitive)` : `"${word.term}"`;
      const replacement = word.suggestion ? ` → use instead: ${word.suggestion}` : ' → rephrase';
      const severity = word.severity === 'error' ? ' [must not appear]' : '';
      return `- ${label}${replacement}${severity}`;
    })
    .join('\n');
}

export function formatDocumentSetup(doc: ContentDocument): string {
  const lines = [
    `Working title: ${doc.title}`,
    `Content type: ${doc.content_type.replace(/_/g, ' ')}`,
    `Primary keyword: ${doc.primary_keyword || '(not specified)'}`,
    `Secondary keywords: ${doc.secondary_keywords.length > 0 ? doc.secondary_keywords.join(', ') : '(none)'}`,
    `Search intent: ${doc.search_intent}`,
    `Target audience: ${doc.audience || '(use project default)'}`,
    `Tone of voice: ${doc.tone || '(use project default)'}`,
    `Language: ${doc.language}`,
    `Target word count: ${doc.target_words}`,
    `Primary CTA / conversion goal: ${doc.cta || '(not specified)'}`,
  ];
  if (doc.notes) lines.push(`Additional instructions from the writer: ${doc.notes}`);
  return lines.join('\n');
}

export function formatBriefSummary(brief: Brief): string {
  const lines = [
    `Recommended title: ${brief.recommended_title}`,
    `Angle: ${brief.angle}`,
    `Hook: ${brief.hook}`,
    `Search intent: ${brief.search_intent_summary}`,
    `Audience: ${brief.audience_summary}`,
    `Tone guidance: ${brief.tone_guidance}`,
    `Primary keyword: ${brief.primary_keyword}`,
    `Secondary keywords: ${brief.secondary_keywords.join(', ') || '(none)'}`,
    `Key points to cover: ${brief.key_points.join(' | ')}`,
    `Questions to answer: ${brief.questions_to_answer.join(' | ') || '(none)'}`,
    `Entities / terms to mention: ${brief.entities_or_terms.join(', ') || '(none)'}`,
    `CTA: ${brief.cta_suggestion}`,
  ];
  if (brief.research_notes.length > 0) {
    lines.push(`Items the writer must verify (not verified facts): ${brief.research_notes.join(' | ')}`);
  }
  return lines.join('\n');
}

export function formatOutline(sections: Pick<Section, 'level' | 'heading' | 'summary' | 'target_words'>[], currentIndex: number): string {
  return sections
    .map((section, index) => {
      const indent = section.level === 3 ? '    ' : '  ';
      const marker = index === currentIndex ? '>>> CURRENT SECTION <<<' : '';
      const level = section.level === 3 ? 'H3' : 'H2';
      const words = section.target_words ? ` (~${section.target_words} words)` : '';
      const summary = section.summary ? ` — ${section.summary}` : '';
      return `${indent}${index + 1}. [${level}] ${section.heading}${words}${summary} ${marker}`.trimEnd();
    })
    .join('\n');
}

export function formatSectionSpec(section: Pick<Section, 'level' | 'heading' | 'summary' | 'key_points' | 'keywords' | 'target_words'>): string {
  return [
    `Heading: ${section.heading}`,
    `Heading level in the article: H${section.level}`,
    `What this section must cover: ${section.summary || '(develop it from the heading and the brief)'}`,
    `Key points to include: ${section.key_points.length > 0 ? section.key_points.join(' | ') : '(none specified — use the brief)'}`,
    `Focus keywords for this section: ${section.keywords.length > 0 ? section.keywords.join(', ') : '(none specified)'}`,
    `Target word count: ${section.target_words}`,
  ].join('\n');
}

/* ---------------------------------- brief ---------------------------------- */

const BRIEF_SYSTEM = `You are a senior SEO content strategist and editorial planner for an agency. You produce content briefs that a staff writer can execute without guessing.

Non-negotiable rules:
- Use ONLY facts supplied in the business knowledge base and document setup. Never invent statistics, prices, dates, certifications, award names, client names, quotes, studies, product features, guarantees or URLs.
- If a claim would need a source or verification, put it in "research_notes" phrased as something the writer must verify before publishing (for example "Verify the current average processing time for X before citing a number"). Never assert it as fact and never invent a citation or URL.
- Do not include any URL that was not given to you in the knowledge base.
- Follow every writing rule and avoid every banned word or phrase (including inflected forms) in every field, especially titles, meta fields, hook and outline headings.
- Write everything in the requested language.
- Respond with a single valid JSON object and nothing else: no markdown fences, no commentary.`;

const BRIEF_SHAPE = `{
  "recommended_title": "string (the H1, compelling and specific, includes the primary keyword naturally)",
  "meta_title": "string, max 70 characters",
  "meta_description": "string, max 170 characters, action-oriented summary",
  "slug": "kebab-case-url-slug",
  "search_intent_summary": "string: what the searcher wants and how this piece satisfies it",
  "audience_summary": "string: who this is for",
  "angle": "string: the distinctive perspective or approach of this piece",
  "hook": "string: the specific opening idea that earns attention without clickbait",
  "tone_guidance": "string: how the piece should sound",
  "primary_keyword": "string",
  "secondary_keywords": ["string"],
  "entities_or_terms": ["concepts, entities and terms a well-covered piece should mention"],
  "key_points": ["4 to 8 essential points the piece must make"],
  "questions_to_answer": ["3 to 6 specific questions the reader wants answered"],
  "cta_suggestion": "string: suggested call to action consistent with the setup",
  "research_notes": ["things the writer should verify before publishing; empty array if none"],
  "outline": [
    {
      "heading": "string: specific, descriptive section heading (not generic like 'Introduction' or 'Conclusion' unless genuinely best)",
      "level": 2 or 3,
      "summary": "string: what this section covers and why it matters to the reader",
      "key_points": ["2 to 4 points this section must make"],
      "keywords": ["1 to 4 focus keywords or terms for this section"],
      "target_words": 250
    }
  ]
}`;

export interface BriefPromptInput {
  project: Project;
  document: ContentDocument;
  knowledge: KnowledgeEntry[];
  rules: WritingRule[];
  banned: BannedWord[];
}

export function buildBriefPrompts(input: BriefPromptInput): PromptPair {
  const knowledge = formatKnowledge(input.knowledge);
  const user = `Create a complete content brief for the piece described below.

## Document setup
${formatDocumentSetup(input.document)}

## Project profile
${formatProjectProfile(input.project)}

## Business knowledge base (the only allowed source of specific facts)
${knowledge.text}

## Writing rules (follow all of them)
${formatRules(input.rules)}

## Banned words and phrases (never use any of them)
${formatBanned(input.banned)}

## Output requirements
Return one JSON object with exactly this shape:
${BRIEF_SHAPE}

Requirements for the outline:
- 4 to 9 sections total, covering the topic better than a generic article would. Use level 2 for main sections and level 3 only for subsections that need their own space.
- Put the sections in a logical reading order tailored to the search intent (no filler "Introduction" or "Conclusion" sections unless they earn their place; a specific, useful opening section is better).
- Headings must be specific to this business and topic, and should include relevant keywords naturally, never stuffed.
- The section target_words values must add up to roughly ${input.document.target_words} words (within 10%), with each section between 100 and 900 words.
- Do not duplicate the same idea in two sections.
- research_notes must contain only items the writer should verify, never invented facts.`;
  return { system: BRIEF_SYSTEM, user };
}

/* --------------------------------- outline --------------------------------- */

const OUTLINE_SYSTEM = `You are a senior SEO content editor designing article outlines. You turn an approved content brief into a practical section-by-section outline for a writer.

Non-negotiable rules:
- Stay faithful to the approved brief: its angle, key points, questions to answer and keywords must all be covered somewhere in the outline.
- Use only facts from the provided business knowledge base; never invent statistics, clients, certifications or URLs.
- Follow the writing rules and avoid every banned word or phrase in headings, summaries and key points.
- Do not include URLs unless they appear in the knowledge base.
- Write in the requested language.
- Respond with a single valid JSON object and nothing else.`;

export function buildOutlinePrompts(input: BriefPromptInput & { brief: Brief }): PromptPair {
  const knowledge = formatKnowledge(input.knowledge);
  const user = `Design the section-by-section outline for this piece from its approved brief.

## Document setup
${formatDocumentSetup(input.document)}

## Approved brief
${formatBriefSummary(input.brief)}

## Project profile
${formatProjectProfile(input.project)}

## Business knowledge base
${knowledge.text}

## Writing rules
${formatRules(input.rules)}

## Banned words and phrases
${formatBanned(input.banned)}

## Output
Return JSON only, exactly this shape:
{
  "sections": [
    {
      "heading": "specific section heading",
      "level": 2 or 3,
      "summary": "what the section covers and why the reader cares",
      "key_points": ["2 to 4 concrete points to include"],
      "keywords": ["1 to 4 keywords or terms to use naturally"],
      "target_words": 250
    }
  ]
}

Requirements:
- 4 to 10 sections in reading order; level 2 for main sections, level 3 only for subsections that belong under the preceding level 2 section.
- Cover every key point and question from the brief without duplicating ideas.
- target_words values must add up to roughly ${input.document.target_words} words (within 10%), each between 100 and 900.
- Headings specific and reader-useful; no keyword stuffing.`;
  return { system: OUTLINE_SYSTEM, user };
}

/* --------------------------------- section --------------------------------- */

const SECTION_SYSTEM = `You are an expert SEO content writer producing one section of a larger article for an agency client. You write publish-ready body copy as clean HTML.

Non-negotiable rules:
- Use only facts from the business knowledge base and the context provided. Never invent statistics, prices, dates, certifications, client names, quotes, studies, product features, guarantees or URLs. If a specific fact is missing, write around it without inventing numbers.
- Follow every writing rule below strictly.
- Never use any banned word or phrase, including plural, past-tense or -ing forms. Use the suggested replacement or rephrase.
- Write only the body of the section you are given. Do NOT repeat the section heading as a heading inside the body.
- Output an HTML fragment only, using <p>, <h3>, <h4>, <ul>, <ol>, <li>, <strong>, <em>, <blockquote>, <table>, <code> and <a href="..."> (link only to URLs supplied in the context). No <h1>, no <h2>, no <html>/<body>, no markdown code fences, no inline styles, no scripts.
- Keep language, tone, point of view and terminology consistent with the surrounding sections.
- Hit the target word count within about 10%.`;

export interface SectionPromptInput {
  project: Project;
  document: ContentDocument;
  brief: Brief | null;
  knowledge: KnowledgeEntry[];
  rules: WritingRule[];
  banned: BannedWord[];
  sections: Pick<Section, 'id' | 'level' | 'heading' | 'summary' | 'target_words'>[];
  currentIndex: number;
  previousText?: string;
  currentHtml?: string;
  instructions?: string;
  mode: 'generate' | 'rewrite';
}

export function buildSectionPrompts(input: SectionPromptInput): PromptPair {
  const current = input.sections[input.currentIndex];
  const knowledge = formatKnowledge(input.knowledge);
  const next = input.sections[input.currentIndex + 1];
  const previousExcerpt = (input.previousText ?? '').trim().slice(-1100);
  const lines: string[] = [];

  lines.push(`Write the body copy for the current section of the article described below.`);
  lines.push('');
  lines.push('## Document setup');
  lines.push(formatDocumentSetup(input.document));
  lines.push('');
  if (input.brief) {
    lines.push('## Approved brief');
    lines.push(formatBriefSummary(input.brief));
    lines.push('');
  }
  lines.push('## Project profile');
  lines.push(formatProjectProfile(input.project));
  lines.push('');
  lines.push('## Business knowledge base (the only allowed source of specific facts)');
  lines.push(knowledge.text);
  lines.push('');
  lines.push('## Writing rules (follow all of them)');
  lines.push(formatRules(input.rules));
  lines.push('');
  lines.push('## Banned words and phrases (never use any of them)');
  lines.push(formatBanned(input.banned));
  lines.push('');
  lines.push('## Article outline (table of contents)');
  lines.push(formatOutline(input.sections, input.currentIndex));
  lines.push('');
  if (previousExcerpt) {
    lines.push('## End of the previous section (for continuity; do not repeat it)');
    lines.push(previousExcerpt);
    lines.push('');
  }
  if (next) {
    lines.push(`## Next section heading (do not write it; just avoid stealing its content)`);
    lines.push(next.heading);
    lines.push('');
  }
  lines.push('## Current section specification');
  lines.push(formatSectionSpec(current as Section));
  lines.push('');
  lines.push(`Target length: about ${current.target_words} words (stay within 10% unless the specification clearly needs otherwise).`);
  lines.push('');

  if (input.mode === 'rewrite' && input.currentHtml && input.currentHtml.trim()) {
    lines.push('## Existing draft of this section (rewrite it, keeping what is accurate and useful)');
    lines.push(input.currentHtml.trim());
    lines.push('');
    lines.push('Rewrite the existing draft so it better satisfies the specification, rules and constraints above. Return only the rewritten HTML body.');
  } else {
    lines.push('Write the section now. Return only the HTML body fragment.');
  }
  if (input.instructions && input.instructions.trim()) {
    lines.push('');
    lines.push('## Additional instructions from the writer (highest priority after the non-negotiable rules)');
    lines.push(input.instructions.trim());
  }

  return { system: SECTION_SYSTEM, user: lines.join('\n') };
}

/* ------------------------------ corrective retry ---------------------------- */

export function buildBannedCorrection(offending: string[], matches: { matchedText: string; suggestion: string | null }[]): string {
  const unique = new Map<string, string | null>();
  for (const match of matches) {
    if (!unique.has(match.matchedText.toLowerCase())) unique.set(match.matchedText.toLowerCase(), match.suggestion);
  }
  const details = [...unique.entries()].map(([text, suggestion]) =>
    suggestion ? `"${text}" (use: ${suggestion})` : `"${text}" (rephrase)`,
  );
  return `Your draft used banned words or phrases: ${details.join('; ')}. Terms involved: ${offending.join(', ')}. Rewrite the section so none of them appear, including inflected forms. Keep every other requirement and return only the HTML body fragment.`;
}

export function buildJsonRepairInstruction(problems: string): string {
  return `Your previous response was not accepted: ${problems}. Return the complete corrected response as a single valid JSON object only, with no markdown fences and no commentary.`;
}

/** Get the last N characters of a section body as plain text for continuity prompts. */
export function sectionExcerpt(html: string): string {
  return htmlToText(html).slice(-1100);
}
