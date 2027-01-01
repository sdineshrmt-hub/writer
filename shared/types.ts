// Shared domain types. JSON payloads use snake_case to mirror the database and AI schemas.

export type AiProviderKind = 'openai' | 'anthropic' | 'gemini';

export type SearchIntent =
  | 'informational'
  | 'commercial'
  | 'transactional'
  | 'navigational'
  | 'comparison';

export type ContentType =
  | 'blog_post'
  | 'listicle'
  | 'how_to_guide'
  | 'comparison'
  | 'pillar_guide'
  | 'landing_page'
  | 'product_page'
  | 'faq'
  | 'other';

export interface User {
  id: string;
  name: string;
  email: string;
  created_at: string;
}

export interface Project {
  id: string;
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

export interface ProjectSummary extends Project {
  document_count: number;
  knowledge_count: number;
  rule_count: number;
  banned_count: number;
  words_written: number;
}

export interface KnowledgeEntry {
  id: string;
  project_id: string;
  category: string;
  title: string;
  content: string;
  source_url: string | null;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface WritingRule {
  id: string;
  project_id: string;
  title: string;
  instruction: string;
  category: string;
  enabled: boolean;
  position: number;
  created_at: string;
  updated_at: string;
}

export type BannedSeverity = 'warn' | 'error';

export interface BannedWord {
  id: string;
  project_id: string;
  term: string;
  suggestion: string | null;
  severity: BannedSeverity;
  is_regex: boolean;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface AiProvider {
  id: string;
  name: string;
  kind: AiProviderKind;
  base_url: string;
  api_key_masked: string | null;
  has_key: boolean;
  model: string;
  temperature: number;
  max_tokens: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface BriefOutlineItem {
  heading: string;
  level: 2 | 3;
  summary: string;
  key_points: string[];
  keywords: string[];
  target_words: number;
}

export interface Brief {
  recommended_title: string;
  meta_title: string;
  meta_description: string;
  slug: string;
  search_intent_summary: string;
  audience_summary: string;
  angle: string;
  hook: string;
  tone_guidance: string;
  primary_keyword: string;
  secondary_keywords: string[];
  entities_or_terms: string[];
  key_points: string[];
  questions_to_answer: string[];
  cta_suggestion: string;
  research_notes: string[];
  outline: BriefOutlineItem[];
}

export interface DocumentSetup {
  title: string;
  content_type: ContentType;
  primary_keyword: string;
  secondary_keywords: string[];
  search_intent: SearchIntent;
  audience: string;
  tone: string;
  language: string;
  target_words: number;
  cta: string;
  notes: string;
}

export type DocumentStage = 'setup' | 'brief' | 'outline' | 'writing' | 'complete';

export interface ContentDocument extends DocumentSetup {
  id: string;
  project_id: string;
  brief: Brief | null;
  brief_generated_at: string | null;
  brief_provider: string | null;
  brief_model: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentListItem {
  id: string;
  project_id: string;
  title: string;
  content_type: ContentType;
  primary_keyword: string;
  target_words: number;
  has_brief: boolean;
  section_count: number;
  sections_with_content: number;
  total_words: number;
  stage: DocumentStage;
  created_at: string;
  updated_at: string;
}

export interface ContentDocumentDetail extends ContentDocument {
  sections: Section[];
  section_count: number;
  sections_with_content: number;
  total_words: number;
  target_words_total: number;
  stage: DocumentStage;
  has_provider: boolean;
}

export type SectionStatus = 'empty' | 'generated' | 'edited';

export interface Section {
  id: string;
  document_id: string;
  position: number;
  level: 2 | 3;
  heading: string;
  summary: string;
  key_points: string[];
  keywords: string[];
  target_words: number;
  content_html: string;
  content_json: unknown | null;
  word_count: number;
  status: SectionStatus;
  generation_mode: 'generate' | 'rewrite' | null;
  generated_at: string | null;
  generated_model: string | null;
  created_at: string;
  updated_at: string;
}

export interface GenerationIssue {
  type: 'banned_word' | 'word_count';
  term?: string;
  suggestion?: string | null;
  severity?: BannedSeverity;
  message: string;
}

export interface SectionGenerationResult {
  section: Section;
  issues: GenerationIssue[];
  provider: string;
  model: string;
  duration_ms: number;
}

export interface BriefGenerationResult {
  document: ContentDocumentDetail;
  provider: string;
  model: string;
  duration_ms: number;
}

export interface OutlineGenerationResult {
  sections: Section[];
  provider: string;
  model: string;
  duration_ms: number;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export const CONTENT_TYPE_LABELS: Record<ContentType, string> = {
  blog_post: 'Blog post',
  listicle: 'Listicle',
  how_to_guide: 'How-to guide',
  comparison: 'Comparison',
  pillar_guide: 'Pillar guide',
  landing_page: 'Landing page',
  product_page: 'Product / service page',
  faq: 'FAQ',
  other: 'Other',
};

export const SEARCH_INTENT_LABELS: Record<SearchIntent, string> = {
  informational: 'Informational',
  commercial: 'Commercial',
  transactional: 'Transactional',
  navigational: 'Navigational',
  comparison: 'Comparison',
};

export const KNOWLEDGE_CATEGORIES = [
  'Brand',
  'Audience',
  'Product / Service',
  'Offer / Pricing',
  'Differentiator',
  'Proof / Trust',
  'Process',
  'FAQ',
  'Tone & Style',
  'Restriction',
  'Other',
] as const;
export type KnowledgeCategory = (typeof KNOWLEDGE_CATEGORIES)[number];

export const RULE_CATEGORIES = ['Style', 'Structure', 'SEO', 'Tone', 'Compliance', 'Other'] as const;
export type RuleCategory = (typeof RULE_CATEGORIES)[number];

export const PROVIDER_PRESETS: Record<
  string,
  { label: string; kind: AiProviderKind; base_url: string; model: string; hint: string }
> = {
  openai: {
    label: 'OpenAI',
    kind: 'openai',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-5-mini',
    hint: 'OpenAI Chat Completions API.',
  },
  openrouter: {
    label: 'OpenRouter',
    kind: 'openai',
    base_url: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-5-mini',
    hint: 'One key for many models. Use the full vendor/model id.',
  },
  nvidia: {
    label: 'NVIDIA NIM',
    kind: 'openai',
    base_url: 'https://integrate.api.nvidia.com/v1',
    model: 'nvidia/llama-3.3-nemotron-super-49b-v1.5',
    hint: 'NVIDIA hosted endpoints. Reasoning models are called with thinking disabled.',
  },
  anthropic: {
    label: 'Anthropic',
    kind: 'anthropic',
    base_url: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-5',
    hint: 'Anthropic Messages API.',
  },
  gemini: {
    label: 'Google Gemini',
    kind: 'gemini',
    base_url: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
    hint: 'Gemini generateContent API.',
  },
  custom: {
    label: 'Custom OpenAI-compatible',
    kind: 'openai',
    base_url: 'http://localhost:11434/v1',
    model: '',
    hint: 'Ollama, LM Studio, vLLM or any OpenAI-compatible /chat/completions endpoint. Plain http is allowed for localhost only.',
  },
};

export const DEFAULT_TARGET_WORDS = 1500;
