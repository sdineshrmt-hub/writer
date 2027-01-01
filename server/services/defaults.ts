import type { BannedSeverity, RuleCategory } from '../../shared/types.js';

export interface RuleSeed {
  title: string;
  instruction: string;
  category: RuleCategory;
}

export interface BannedSeed {
  term: string;
  suggestion: string;
  severity: BannedSeverity;
}

/** Default writing rules seeded into every new project. They are ordinary editable records. */
export const DEFAULT_RULES: RuleSeed[] = [
  {
    title: 'Clear, direct sentences',
    instruction: 'Write clear, direct sentences. Prefer plain words over jargon and cut anything that does not help the reader.',
    category: 'Style',
  },
  {
    title: 'Active voice',
    instruction: 'Use active voice. Name who does what instead of hiding the actor.',
    category: 'Style',
  },
  {
    title: 'Front-load key information',
    instruction: 'Put the most important information first in every section and paragraph. Do not bury the answer under a long warm-up.',
    category: 'Structure',
  },
  {
    title: 'No filler introductions',
    instruction: 'Do not open with throat-clearing such as "In this article, we will explore". Start with a useful, specific statement.',
    category: 'Structure',
  },
  {
    title: 'Specific over vague',
    instruction: 'Use concrete details and examples from the provided business knowledge base instead of vague claims like "many businesses" or "significant results".',
    category: 'Style',
  },
  {
    title: 'Define jargon on first use',
    instruction: 'When a technical term or acronym is necessary, define it in plain language the first time it appears.',
    category: 'Tone',
  },
  {
    title: 'Vary sentence length',
    instruction: 'Mix short sentences with longer ones so the writing has a natural rhythm. Avoid repetitive sentence openings.',
    category: 'Style',
  },
  {
    title: 'Address the reader directly',
    instruction: 'Address the reader as "you" and use "we" only when referring to the business that owns the website.',
    category: 'Tone',
  },
  {
    title: 'Never invent facts or sources',
    instruction: 'Do not invent statistics, prices, certifications, client names, quotes, studies or URLs. Use only facts supplied in the knowledge base; if something is missing, write around it or keep it general instead of making up a number.',
    category: 'Compliance',
  },
  {
    title: 'Respect the target length',
    instruction: 'Stay within about 10% of the requested word count unless the section brief clearly calls for a different length.',
    category: 'Structure',
  },
];

/** Default banned words seeded into every new project. They are ordinary editable records. */
export const DEFAULT_BANNED: BannedSeed[] = [
  { term: 'delve', suggestion: 'explore, examine, look into', severity: 'warn' },
  { term: 'unlock', suggestion: 'enable, help you, make possible', severity: 'warn' },
  { term: 'game-changer', suggestion: 'describe the actual benefit', severity: 'error' },
  { term: 'in today\'s fast-paced world', suggestion: 'say something specific about the reader\'s situation', severity: 'warn' },
  { term: 'it goes without saying', suggestion: 'delete it and state the point', severity: 'warn' },
  { term: 'elevate', suggestion: 'improve, strengthen, raise', severity: 'warn' },
  { term: 'seamless', suggestion: 'describe what works smoothly and how', severity: 'warn' },
  { term: 'leverage', suggestion: 'use, apply, build on', severity: 'warn' },
  { term: 'cutting-edge', suggestion: 'current, modern, specific technology name', severity: 'warn' },
  { term: 'revolutionary', suggestion: 'describe the concrete difference', severity: 'error' },
  { term: 'world-class', suggestion: 'name the standard, award or measurable fact', severity: 'warn' },
  { term: 'look no further', suggestion: 'delete it and state the offer', severity: 'error' },
];
