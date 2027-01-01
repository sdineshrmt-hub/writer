import { describe, expect, it } from 'vitest';
import { SecretBox } from '../server/crypto.js';
import { extractJsonObject, findBalancedJsonObjects } from '../server/services/ai/json.js';
import { AiResponseError } from '../server/services/ai/types.js';
import {
  normalizeGeneratedHtml,
  sanitizeEditorHtml,
  stripDisallowedLinks,
} from '../server/services/html.js';
import {
  briefSchema,
  finalizeBrief,
  scaleTargetWords,
  truncateAtWord,
} from '../server/services/schemas.js';
import { buildHtmlExport, buildMarkdownExport } from '../server/services/export.js';
import type { DocumentRow, SectionRow } from '../server/models.js';
import { buildBannedPattern } from '../shared/banned.js';
import { redactSecrets } from '../server/services/ai/http.js';

describe('SecretBox', () => {
  const box = new SecretBox(Buffer.alloc(32, 7));

  it('encrypts and decrypts round-trip without exposing plaintext', () => {
    const encrypted = box.encrypt('sk-super-secret-key');
    expect(encrypted).not.toContain('sk-super-secret-key');
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(box.decrypt(encrypted)).toBe('sk-super-secret-key');
  });

  it('produces a different ciphertext for the same plaintext (random IV)', () => {
    expect(box.encrypt('same')).not.toBe(box.encrypt('same'));
  });

  it('fails to decrypt with another key or tampered payload', () => {
    const other = new SecretBox(Buffer.alloc(32, 9));
    const encrypted = box.encrypt('secret');
    expect(() => other.decrypt(encrypted)).toThrow();
    expect(() => box.decrypt(`${encrypted.slice(0, -2)}00`)).toThrow();
    expect(() => box.decrypt('garbage')).toThrow();
  });
});

describe('JSON extraction', () => {
  it('parses raw JSON, fenced JSON and JSON wrapped in prose', () => {
    expect(extractJsonObject('{"a":1}')).toEqual({ a: 1 });
    expect(extractJsonObject('```json\n{"a": {"b": [1,2]}}\n```')).toEqual({ a: { b: [1, 2] } });
    expect(extractJsonObject('Here is your brief:\n{"a":"x { y } z","n":2}\nHope that helps!')).toEqual({ a: 'x { y } z', n: 2 });
  });

  it('finds multiple balanced objects and ignores arrays at top level', () => {
    expect(findBalancedJsonObjects('xx {"a":1} yy {"b":{"c":2}}')).toEqual(['{"a":1}', '{"b":{"c":2}}']);
  });

  it('throws AiResponseError for non-JSON, arrays or empty output', () => {
    expect(() => extractJsonObject('')).toThrow(AiResponseError);
    expect(() => extractJsonObject('no json here')).toThrow(AiResponseError);
    expect(() => extractJsonObject('[{"a":1}]')).toThrow(AiResponseError);
    expect(() => extractJsonObject('{"a": 1')).toThrow(AiResponseError);
  });
});

describe('HTML sanitization and normalization', () => {
  it('removes scripts, event handlers and unsafe URLs from editor HTML', () => {
    const dirty =
      '<p onclick="steal()">Hello <strong>world</strong></p><script>alert(1)</script><a href="javascript:alert(1)">bad</a><img src=x onerror=alert(1)>';
    const clean = sanitizeEditorHtml(dirty);
    expect(clean).not.toMatch(/script|onclick|javascript|onerror|<img/i);
    expect(clean).toContain('<strong>world</strong>');
    expect(clean).toContain('bad');
  });

  it('keeps safe links with rel/target hardening and demotes h1/h2 to h3', () => {
    const clean = sanitizeEditorHtml('<h2>Section</h2><p><a href="https://example.com/x" target="_self">link</a></p>');
    expect(clean).toContain('<h3>Section</h3>');
    expect(clean).toContain('href="https://example.com/x"');
    expect(clean).toContain('rel="noopener noreferrer nofollow"');
    expect(clean).toContain('target="_blank"');
  });

  it('normalizes markdown model output into sanitized HTML', () => {
    const html = normalizeGeneratedHtml('## Sub heading\n\nSome **bold** text.\n\n- one\n- two');
    expect(html).toContain('<h3>Sub heading</h3>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li>one</li>');
  });

  it('normalizes plain text and strips code fences', () => {
    const html = normalizeGeneratedHtml('```html\n<p>First paragraph.</p>\n<p>Second paragraph.</p>\n```');
    expect(html).toBe('<p>First paragraph.</p>\n<p>Second paragraph.</p>');
    const plain = normalizeGeneratedHtml('Line one.\n\nLine two.');
    expect(plain).toBe('<p>Line one.</p>\n<p>Line two.</p>');
    expect(normalizeGeneratedHtml('   ')).toBe('');
  });

  it('drops a leading heading that duplicates the section heading', () => {
    const html = normalizeGeneratedHtml('<h2>How to Choose</h2><p>Body text.</p>', { sectionHeading: 'How to Choose' });
    expect(html).toBe('<p>Body text.</p>');
    const kept = normalizeGeneratedHtml('<h2>Different heading</h2><p>Body text.</p>', { sectionHeading: 'How to Choose' });
    expect(kept).toContain('<h3>Different heading</h3>');
  });

  it('removes links and naked URLs the model was never given', () => {
    const html = stripDisallowedLinks(
      '<p>Read <a href="https://fake.example/study">the study</a> or visit https://evil.example/page. Also <a href="https://acme-dental.example/pricing">our pricing</a>.</p>',
      { allowedUrls: [], allowedHosts: ['acme-dental.example'] },
    );
    expect(html).not.toContain('fake.example');
    expect(html).not.toContain('evil.example');
    expect(html).toContain('the study');
    expect(html).toContain('[unverified link removed]');
    expect(html).toContain('href="https://acme-dental.example/pricing"');
  });

  it('keeps links whose exact URL is in the knowledge base', () => {
    const html = stripDisallowedLinks('<p><a href="https://cdc.example/oral-health">CDC guidance</a></p>', {
      allowedUrls: ['https://cdc.example/oral-health'],
      allowedHosts: [],
    });
    expect(html).toContain('href="https://cdc.example/oral-health"');
  });
});

describe('brief validation and finalization', () => {
  const validBrief = {
    recommended_title: 'How to Choose a Family Dentist: A Practical Guide',
    meta_title: 'How to Choose a Family Dentist',
    meta_description: 'A practical checklist for choosing a family dentist, from preventive care to emergency visits.',
    slug: 'Choose a Family Dentist!',
    search_intent_summary: 'The reader wants a reliable way to compare family dentists.',
    audience_summary: 'Parents and adults choosing a new dentist.',
    angle: 'A practical checklist rather than a list of generic tips.',
    hook: 'The right dentist makes preventive care easy to keep up with.',
    tone_guidance: 'Warm and plain-spoken.',
    primary_keyword: 'family dentist',
    secondary_keywords: ['preventive dental care', 'Preventive dental care'],
    entities_or_terms: ['family dentist', 'dental cleaning'],
    key_points: ['Compare preventive care', 'Ask about emergency visits', 'Check insurance options'],
    questions_to_answer: ['What should I ask?', 'How often should I visit?'],
    cta_suggestion: 'Book a first appointment.',
    research_notes: ['Verify the clinic fee schedule at https://fake.example/fees before publishing.'],
    outline: [
      { heading: 'What a Family Dentist Does', level: 2, summary: 'Define the role.', key_points: ['a', 'b'], keywords: ['family dentist'], target_words: 500 },
      { heading: 'Questions to Ask Before You Book', level: 2, summary: 'Give questions.', key_points: ['c'], keywords: ['questions'], target_words: 500 },
      { heading: 'Insurance and Payment Options', level: 3, summary: 'Explain options.', key_points: ['d'], keywords: ['insurance'], target_words: 500 },
    ],
  };

  it('accepts a valid brief and tolerates missing optional fields', () => {
    const parsed = briefSchema.safeParse(validBrief);
    expect(parsed.success).toBe(true);
    const minimal = { ...validBrief, research_notes: undefined, cta_suggestion: undefined };
    const parsedMinimal = briefSchema.safeParse(minimal);
    expect(parsedMinimal.success).toBe(true);
    if (parsedMinimal.success) expect(parsedMinimal.data.research_notes).toEqual([]);
  });

  it('rejects a brief with too few outline sections or key points', () => {
    expect(briefSchema.safeParse({ ...validBrief, outline: validBrief.outline.slice(0, 2) }).success).toBe(false);
    expect(briefSchema.safeParse({ ...validBrief, key_points: ['only one'] }).success).toBe(false);
  });

  it('finalizes slug, meta limits, keyword dedupe, unknown URLs and word targets', () => {
    const data = briefSchema.parse(validBrief);
    const brief = finalizeBrief(data, 1200, [], ['acme-dental.example']);
    expect(brief.slug).toBe('choose-a-family-dentist');
    expect(brief.meta_title.length).toBeLessThanOrEqual(70);
    expect(brief.meta_description.length).toBeLessThanOrEqual(170);
    expect(brief.secondary_keywords).toEqual(['preventive dental care']);
    expect(brief.research_notes.join(' ')).not.toContain('fake.example');
    expect(brief.research_notes.join(' ')).toContain('Verify the clinic fee schedule');
    expect(brief.outline.reduce((sum, item) => sum + item.target_words, 0)).toBe(1200);
  });

  it('truncates at word boundaries and scales targets with a minimum', () => {
    expect(truncateAtWord('One two three four five', 12)).toBe('One two…');
    expect(truncateAtWord('Short', 12)).toBe('Short');
    const items = [{ target_words: 10 }, { target_words: 10 }, { target_words: 10 }];
    scaleTargetWords(items, 900);
    expect(items.map((i) => i.target_words)).toEqual([300, 300, 300]);
    expect(items.reduce((sum, i) => sum + i.target_words, 0)).toBe(900);
  });
});

describe('export builders', () => {
  const baseDoc: DocumentRow = {
    id: 'doc-1',
    project_id: 'proj-1',
    user_id: 'user-1',
    title: 'How to Choose a Family Dentist',
    content_type: 'how_to_guide',
    primary_keyword: 'family dentist',
    secondary_keywords: '["preventive dental care"]',
    search_intent: 'informational',
    audience: '',
    tone: '',
    language: 'English',
    target_words: 1500,
    cta: '',
    notes: '',
    brief_json: JSON.stringify({
      recommended_title: 'How to Choose a Family Dentist',
      meta_title: 'Family Dentist Guide',
      meta_description: 'A practical checklist for choosing a family dentist.',
      slug: 'family-dentist-guide',
      search_intent_summary: '',
      audience_summary: '',
      angle: '',
      hook: '',
      tone_guidance: '',
      primary_keyword: 'family dentist',
      secondary_keywords: ['preventive dental care', 'dental checkup'],
      entities_or_terms: [],
      key_points: [],
      questions_to_answer: [],
      cta_suggestion: '',
      research_notes: [],
      outline: [],
    }),
    brief_generated_at: '2027-01-01T10:00:00.000Z',
    brief_provider: 'Stub',
    brief_model: 'stub-model',
    created_at: '2027-01-01T09:00:00.000Z',
    updated_at: '2027-01-01T10:30:00.000Z',
  };

  const section = (overrides: Partial<SectionRow>): SectionRow => ({
    id: Math.random().toString(36).slice(2),
    document_id: 'doc-1',
    position: 0,
    level: 2,
    heading: 'What a Family Dentist Does',
    summary: '',
    key_points: '[]',
    keywords: '[]',
    target_words: 300,
    content_html: '<p>First paragraph with <strong>bold</strong> text.</p>',
    content_json: null,
    word_count: 6,
    status: 'generated',
    generation_mode: 'generate',
    generated_at: null,
    generated_model: null,
    created_at: '2027-01-01T10:00:00.000Z',
    updated_at: '2027-01-01T10:00:00.000Z',
    ...overrides,
  });

  it('builds Markdown with front matter, headings and converted body, skipping empty sections', () => {
    const md = buildMarkdownExport(baseDoc, [
      section({}),
      section({ heading: 'Unwritten section', content_html: '' }),
      section({
        heading: 'Questions to Ask',
        level: 3,
        position: 2,
        content_html: '<h3>Sub point</h3><ul><li>One</li><li>Two</li></ul><p><a href="https://acme-dental.example/x">Link</a></p><blockquote><p>Quote</p></blockquote>',
      }),
    ]);
    expect(md.startsWith('---\n')).toBe(true);
    expect(md).toContain('title: "How to Choose a Family Dentist"');
    expect(md).toContain('description: "A practical checklist for choosing a family dentist."');
    expect(md).toContain('slug: "family-dentist-guide"');
    expect(md).toContain('  - "dental checkup"');
    expect(md).toContain('# How to Choose a Family Dentist');
    expect(md).toContain('## What a Family Dentist Does');
    expect(md).toContain('**bold**');
    expect(md).toContain('### Questions to Ask');
    expect(md).toMatch(/- +One/);
    expect(md).toContain('[Link](https://acme-dental.example/x)');
    expect(md).toContain('> Quote');
    expect(md).not.toContain('Unwritten section');
  });

  it('builds a standalone HTML export with escaped headings and only written sections', () => {
    const html = buildHtmlExport(baseDoc, [
      section({ heading: 'What a Family Dentist Does' }),
      section({ heading: 'Empty', content_html: '' }),
      section({ heading: 'A <script> heading', level: 3, content_html: '<p>More.</p>' }),
    ]);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<title>Family Dentist Guide</title>');
    expect(html).toContain('name="description" content="A practical checklist for choosing a family dentist."');
    expect(html).toContain('<h1>How to Choose a Family Dentist</h1>');
    expect(html).toContain('<h2>What a Family Dentist Does</h2>');
    expect(html).toContain('<h3>A &lt;script&gt; heading</h3>');
    expect(html).not.toContain('<h2>Empty</h2>');
    expect(html).not.toContain('<script>');
  });
});

describe('banned pattern builder sanity', () => {
  it('builds usable patterns for the seeded defaults', () => {
    for (const term of ['delve', 'unlock', 'game-changer', 'in today\'s fast-paced world', 'look no further', 'leverage']) {
      const pattern = buildBannedPattern(term, false);
      expect(pattern, term).not.toBeNull();
      expect(pattern?.test(term)).toBe(true);
    }
  });
});

describe('provider error redaction', () => {
  it('removes exact keys and partially masked echoes of them', () => {
    const key = 'sk-proj-abcdefghijklmnop1234';
    const exact = redactSecrets(`Rejected ${key} please rotate`, [key]);
    expect(exact).toBe('Rejected [redacted] please rotate');

    // OpenAI-style masked echo: first characters kept, middle replaced with asterisks.
    const masked = redactSecrets(
      'Incorrect API key provided: sk-proj-**************************1234. Check your account.',
      [key],
    );
    expect(masked).not.toContain('sk-proj-');
    expect(masked).toContain('[redacted]');
    expect(masked).toContain('Check your account.');

    // Unrelated text is untouched.
    expect(redactSecrets('Rate limit reached for model gpt-4o', [key])).toBe('Rate limit reached for model gpt-4o');
    // Very short values are only redacted on an exact match (prefix regex needs 8+ chars).
    expect(redactSecrets('short key sk-1 here', ['sk-1'])).toBe('short key [redacted] here');
  });
});
