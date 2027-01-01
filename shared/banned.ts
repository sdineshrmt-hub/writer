// Deterministic banned word / phrase / regex matching shared by client and server.

export interface BannedRuleLike {
  id: string;
  term: string;
  suggestion: string | null;
  severity: 'warn' | 'error';
  is_regex: boolean;
  enabled?: boolean;
}

export interface BannedMatch {
  bannedWordId: string;
  term: string;
  matchedText: string;
  index: number;
  suggestion: string | null;
  severity: 'warn' | 'error';
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build a case-insensitive matcher for a banned entry.
 *
 * - Regex entries are compiled as-is (case-insensitive). Invalid regexes return null.
 * - Single alphabetic words of 3+ letters match common inflections by stemming a trailing
 *   "e" ("elevate" also matches elevating/elevated/elevates; "unlock" also matches
 *   unlocks/unlocked/unlocking).
 * - Multi-word phrases allow flexible whitespace/hyphen separators between words.
 * - All entries are bounded so "delve" does not match inside "delvedore".
 */
export function buildBannedPattern(term: string, isRegex: boolean): RegExp | null {
  const trimmed = term.trim();
  if (!trimmed) return null;
  if (isRegex) {
    try {
      return new RegExp(trimmed, 'gi');
    } catch {
      return null;
    }
  }
  // Hyphens and whitespace are interchangeable separators inside a phrase.
  const words = trimmed.split(/[\s-]+/).filter(Boolean);
  const body = words
    .map((word) => {
      // Treat straight and curly apostrophes as equivalent (today's vs today’s).
      const escaped = escapeRegExp(word).replace(/['’]/g, "['’]");
      if (/^[A-Za-z]+$/.test(word) && word.length >= 3) {
        if (/e$/i.test(word)) {
          const stem = escaped.slice(0, -1);
          return `${stem}(?:e|es|ed|ing|d)?`;
        }
        return `${escaped}(?:s|es|ed|ing)?`;
      }
      return escaped;
    })
    .join('[\\s-]+');
  try {
    return new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, 'giu');
  } catch {
    return null;
  }
}

/** Return every match for a single entry in `text`. */
export function findMatchesForRule(
  text: string,
  rule: BannedRuleLike,
  maxMatches = 100,
): BannedMatch[] {
  const pattern = buildBannedPattern(rule.term, rule.is_regex);
  if (!pattern) return [];
  const matches: BannedMatch[] = [];
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = pattern.exec(text)) !== null) {
    if (m[0].length === 0) {
      pattern.lastIndex += 1;
      if (++guard > maxMatches) break;
      continue;
    }
    matches.push({
      bannedWordId: rule.id,
      term: rule.term,
      matchedText: m[0],
      index: m.index,
      suggestion: rule.suggestion,
      severity: rule.severity,
    });
    if (matches.length >= maxMatches) break;
  }
  return matches;
}

/** Find all matches from the enabled entries, sorted by position in the text. */
export function findBannedMatches(text: string, rules: BannedRuleLike[]): BannedMatch[] {
  if (!text) return [];
  const all: BannedMatch[] = [];
  for (const rule of rules) {
    if (rule.enabled === false) continue;
    all.push(...findMatchesForRule(text, rule));
  }
  all.sort((a, b) => a.index - b.index || a.term.localeCompare(b.term));
  return all;
}

/** Unique matched terms with counts, for corrective retry prompts and summaries. */
export function summarizeBannedMatches(matches: BannedMatch[]): string[] {
  const seen = new Map<string, string>();
  for (const match of matches) {
    const key = match.term.toLowerCase();
    if (!seen.has(key)) {
      const label = match.matchedText.toLowerCase() === match.term.toLowerCase()
        ? match.term
        : `${match.term} (found "${match.matchedText}")`;
      seen.set(key, label);
    }
  }
  return [...seen.values()];
}

export function isValidRegex(term: string): boolean {
  try {
    // eslint-disable-next-line no-new
    new RegExp(term);
    return true;
  } catch {
    return false;
  }
}
