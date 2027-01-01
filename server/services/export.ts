import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import type { Brief } from '../../shared/types.js';
import type { DocumentRow, SectionRow } from '../models.js';
import { parseBrief } from '../models.js';
import { parseStringArray, slugify } from '../validation.js';
import { escapeHtml, htmlToText } from './html.js';

function createTurndown(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '_',
    strongDelimiter: '**',
    hr: '---',
    linkStyle: 'inlined',
  });
  service.use(gfm);
  // Keep underline/strikethrough readable in Markdown.
  service.addRule('strikethrough', {
    filter: ['s', 'del'],
    replacement: (content) => (content.trim() ? `~~${content}~~` : ''),
  });
  service.addRule('underline', {
    filter: ['u'],
    replacement: (content) => (content.trim() ? content : ''),
  });
  return service;
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

function exportSlug(document: DocumentRow, brief: Brief | null): string {
  const candidate = brief?.slug?.trim() || document.primary_keyword?.trim() || document.title;
  return slugify(candidate || 'document');
}

function mergeSecondaryKeywords(document: DocumentRow, brief: Brief | null): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of [...parseStringArray(document.secondary_keywords), ...(brief?.secondary_keywords ?? [])]) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/** Build the Markdown export (front matter + H1 + sections with their body converted). */
export function buildMarkdownExport(document: DocumentRow, sections: SectionRow[]): string {
  const brief = parseBrief(document);
  const turndown = createTurndown();
  const description = brief?.meta_description?.trim() ?? '';
  const slug = exportSlug(document, brief);
  const secondary = mergeSecondaryKeywords(document, brief);

  const headline = brief?.recommended_title?.trim() || document.title;
  const lines: string[] = ['---'];
  lines.push(`title: ${yamlString(headline)}`);
  if (description) lines.push(`description: ${yamlString(description)}`);
  lines.push(`slug: ${yamlString(slug)}`);
  if (document.primary_keyword.trim()) lines.push(`primary_keyword: ${yamlString(document.primary_keyword.trim())}`);
  if (secondary.length > 0) {
    lines.push('secondary_keywords:');
    for (const keyword of secondary) lines.push(`  - ${yamlString(keyword)}`);
  }
  if (document.language.trim()) lines.push(`language: ${yamlString(document.language.trim())}`);
  lines.push(`generated_at: ${yamlString(document.brief_generated_at ?? document.updated_at)}`);
  lines.push('---', '');
  lines.push(`# ${headline}`, '');

  for (const section of sections) {
    if (!section.content_html.trim()) continue;
    lines.push(`${section.level === 3 ? '###' : '##'} ${section.heading}`, '');
    const markdown = turndown.turndown(section.content_html).trim();
    if (markdown) lines.push(markdown, '');
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/** Build a standalone, print-friendly HTML5 document from saved content only. */
export function buildHtmlExport(document: DocumentRow, sections: SectionRow[]): string {
  const brief = parseBrief(document);
  const headline = brief?.recommended_title?.trim() || document.title;
  const title = brief?.meta_title?.trim() || headline;
  const description = brief?.meta_description?.trim() ?? '';
  const slug = exportSlug(document, brief);
  const language = document.language?.trim() || 'en';

  const bodySections = sections
    .filter((section) => section.content_html.trim())
    .map((section) => {
      const tag = section.level === 3 ? 'h3' : 'h2';
      return `      <section class="section level-${section.level}">\n        <${tag}>${escapeHtml(section.heading)}</${tag}>\n        ${section.content_html.trim()}\n      </section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="${escapeHtml(language)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="slug" content="${escapeHtml(slug)}">
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body { margin: 0; background: #f6f4ef; color: #1c1b19; font-family: Georgia, "Iowan Old Style", "Times New Roman", serif; line-height: 1.7; font-size: 18px; }
    article { max-width: 760px; margin: 0 auto; padding: 56px 28px 80px; background: #fffdf8; min-height: 100vh; }
    h1 { font-size: 2.4rem; line-height: 1.15; letter-spacing: -0.02em; margin: 0 0 0.6em; }
    h2 { font-size: 1.6rem; line-height: 1.25; margin: 2em 0 0.5em; }
    h3 { font-size: 1.25rem; line-height: 1.3; margin: 1.6em 0 0.4em; }
    p { margin: 0 0 1.1em; }
    ul, ol { padding-left: 1.4em; margin: 0 0 1.1em; }
    li { margin-bottom: 0.35em; }
    a { color: #1f5b4f; text-decoration-thickness: 1px; text-underline-offset: 2px; }
    blockquote { margin: 1.4em 0; padding: 0.2em 1.2em; border-left: 3px solid #c9a227; color: #3f3a33; font-style: italic; }
    table { border-collapse: collapse; width: 100%; margin: 1.2em 0; font-family: system-ui, sans-serif; font-size: 0.95em; }
    th, td { border: 1px solid #d9d4c7; padding: 8px 10px; text-align: left; vertical-align: top; }
    th { background: #f3efe4; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; background: #f1ede3; padding: 0.1em 0.3em; border-radius: 3px; }
    pre { background: #23211d; color: #f3efe4; padding: 14px 16px; border-radius: 6px; overflow-x: auto; font-size: 0.85em; line-height: 1.5; }
    pre code { background: none; padding: 0; color: inherit; }
    hr { border: 0; border-top: 1px solid #d9d4c7; margin: 2em 0; }
    section.level-3 { margin-left: 1.2rem; padding-left: 1rem; border-left: 2px solid #ece7da; }
    section.level-3 h3 { font-size: 1.2rem; }
    @media print { body { background: #fff; } article { padding: 0; max-width: none; } }
  </style>
</head>
<body>
  <article>
    <h1>${escapeHtml(headline)}</h1>
${bodySections}
  </article>
</body>
</html>
`;
}

/** Human-readable plain text preview used in tests and diagnostics. */
export function documentPlainText(sections: SectionRow[]): string {
  return sections
    .map((section) => `${section.heading}\n${htmlToText(section.content_html)}`)
    .join('\n\n');
}
