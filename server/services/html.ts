import sanitizeHtmlLib from 'sanitize-html';
import { marked } from 'marked';
import { htmlToPlainText } from '../../shared/words.js';

/**
 * Allowlist for rich text stored in sections. Applied to both AI-generated HTML and
 * editor autosaves, so the client never renders unsanitized HTML from the API.
 */
const SANITIZE_OPTIONS: sanitizeHtmlLib.IOptions = {
  allowedTags: [
    'p',
    'br',
    'h3',
    'h4',
    'ul',
    'ol',
    'li',
    'strong',
    'em',
    'u',
    's',
    'blockquote',
    'a',
    'code',
    'pre',
    'hr',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
  ],
  allowedAttributes: {
    a: ['href', 'target', 'rel'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesAppliedToAttributes: ['href'],
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'object', 'embed', 'svg', 'math', 'template'],
  transformTags: {
    h1: 'h3',
    h2: 'h3',
    b: 'strong',
    i: 'em',
    strike: 's',
    del: 's',
    a: (tagName, attribs) => ({
      tagName,
      attribs: {
        ...(attribs.href ? { href: attribs.href } : {}),
        rel: 'noopener noreferrer nofollow',
        target: '_blank',
      },
    }),
  },
};

/** Sanitize a rich-text HTML fragment using the section allowlist. */
export function sanitizeEditorHtml(html: string): string {
  if (!html) return '';
  const clean = sanitizeHtmlLib(html, SANITIZE_OPTIONS).trim();
  // Empty markup such as "<p></p>" or "<p><br></p>" is stored as no content at all.
  return htmlToPlainText(clean).trim() ? clean : '';
}

export function htmlToText(html: string): string {
  return htmlToPlainText(html);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BLOCK_HTML_RE = /<(p|ul|ol|h[1-6]|blockquote|table|pre|div|section|article|figure)\b/i;
/** Any opening or closing HTML tag at all (inline tags, script, unknown tags, …). */
const ANY_TAG_RE = /<\/?[a-z][a-z0-9]*(?:\s[^<>]*)?>/i;

/** Wrap blocks of inline-HTML text in paragraphs without escaping the existing inline tags. */
function inlineHtmlToParagraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${block.replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

function escapeHtmlPreservingBreaks(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function plainTextToHtml(text: string): string {
  const blocks = text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  return blocks
    .map((block) => `<p>${escapeHtmlPreservingBreaks(block).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

function markdownToHtml(text: string): string {
  marked.setOptions({ gfm: true, breaks: false });
  const rendered = marked.parse(text, { async: false, gfm: true });
  return typeof rendered === 'string' ? rendered : '';
}

function stripOuterFence(raw: string): string {
  const trimmed = raw.trim();
  const fence = /^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```\s*$/.exec(trimmed);
  if (fence) return fence[1].trim();
  return trimmed;
}

function normalizeForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Normalize raw model output into a safe HTML body fragment:
 * strip fences → convert Markdown/plain text when needed → sanitize → drop a leading
 * heading that just repeats the section heading.
 */
export function normalizeGeneratedHtml(raw: string, options: { sectionHeading?: string } = {}): string {
  let text = stripOuterFence(raw ?? '');
  if (!text) return '';

  const hasBlockHtml = BLOCK_HTML_RE.test(text);
  const hasAnyHtml = hasBlockHtml || ANY_TAG_RE.test(text);

  if (!hasBlockHtml) {
    if (hasAnyHtml) {
      // Inline-HTML only (e.g. "<strong>Intro</strong> text…"): keep the markup and wrap
      // each block in a paragraph. The sanitizer then strips anything not allowed
      // (scripts, inline event handlers, unknown tags, …).
      text = inlineHtmlToParagraphs(text);
    } else if (/^\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|>\s)/m.test(text) || /\*\*[^*]+\*\*/.test(text) || /\[[^\]]+\]\([^)]+\)/.test(text)) {
      text = markdownToHtml(text);
    } else {
      text = plainTextToHtml(text);
    }
  }

  let html = sanitizeEditorHtml(text);
  if (!html) return '';

  const heading = options.sectionHeading;
  if (heading) {
    const lead = /^\s*<(h[34])[^>]*>([\s\S]*?)<\/\1>\s*/i.exec(html);
    if (lead && normalizeForCompare(htmlToPlainText(lead[2])) === normalizeForCompare(heading)) {
      html = html.slice(lead[0].length);
    }
  }
  return html.trim();
}

/** True when an HTML fragment has no visible content. */
export function isEmptyHtml(html: string): boolean {
  return htmlToPlainText(html).trim().length === 0;
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * Remove links and naked URLs the model was never given. Only URLs present in the
 * knowledge base, mailto/tel links, and hosts belonging to the project website are kept.
 * This is a deterministic guard against fabricated citations.
 */
export function stripDisallowedLinks(
  html: string,
  options: { allowedUrls: Iterable<string>; allowedHosts: Iterable<string> },
): string {
  const urls = new Set(options.allowedUrls);
  const hosts = new Set([...options.allowedHosts].map((host) => host.toLowerCase()));
  const isAllowed = (rawHref: string): boolean => {
    try {
      const url = new URL(rawHref.trim());
      if (url.protocol === 'mailto:' || url.protocol === 'tel:') return true;
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      if (urls.has(url.href) || urls.has(`${url.origin}${url.pathname}`)) return true;
      return hosts.has(url.hostname.toLowerCase());
    } catch {
      return false;
    }
  };

  const placeholders: string[] = [];
  const ANCHOR_RE = /<a\b[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;

  // 1. Protect allowed anchors behind placeholders.
  let working = html.replace(ANCHOR_RE, (whole, rawHref: string, inner: string) => {
    if (!isAllowed(decodeBasicEntities(rawHref))) return inner;
    const token = `\u0000LINK${placeholders.length}\u0000`;
    placeholders.push(whole);
    return token;
  });
  // 2. Anchors without href or that were not matched lose their tag but keep their text.
  working = working.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1');
  // 3. Replace naked URLs that are not allowed.
  working = working.replace(/https?:\/\/[^\s<>"']+/gi, (raw) => {
    const trailingMatch = /[.,;:!?)]+$/.exec(raw);
    const trailing = trailingMatch ? trailingMatch[0] : '';
    const candidate = trailing ? raw.slice(0, -trailing.length) : raw;
    if (isAllowed(candidate)) return raw;
    return `[unverified link removed]${trailing}`;
  });
  // 4. Restore allowed anchors (they contain plain URLs only inside href, which is fine).
  placeholders.forEach((anchor, index) => {
    working = working.replace(`\u0000LINK${index}\u0000`, anchor);
  });
  return sanitizeEditorHtml(working);
}
