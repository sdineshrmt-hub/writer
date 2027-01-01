import { describe, expect, it } from 'vitest';
import {
  buildBannedPattern,
  findBannedMatches,
  isValidRegex,
  summarizeBannedMatches,
  type BannedRuleLike,
} from '../shared/banned.js';
import { countWords, decodeEntities, htmlToPlainText } from '../shared/words.js';

const rule = (overrides: Partial<BannedRuleLike>): BannedRuleLike => ({
  id: Math.random().toString(36).slice(2),
  term: 'unlock',
  suggestion: 'enable',
  severity: 'warn',
  is_regex: false,
  enabled: true,
  ...overrides,
});

describe('banned word matching', () => {
  it('matches common inflections of single words, case-insensitively', () => {
    const matches = findBannedMatches('Unlock growth; unlocking value; it unlocked and unlocks things.', [rule({})]);
    expect(matches.map((m) => m.matchedText.toLowerCase())).toEqual(['unlock', 'unlocking', 'unlocked', 'unlocks']);
  });

  it('matches stem-changing -e words such as elevate → elevating', () => {
    const matches = findBannedMatches('We elevate teams, elevated results, elevating the craft, elevates.', [rule({ term: 'elevate' })]);
    expect(matches).toHaveLength(4);
  });

  it('does not match inside other words', () => {
    expect(findBannedMatches('delvedore and unlockable and delver', [rule({ term: 'delve' }), rule({ term: 'unlock' })])).toHaveLength(0);
  });

  it('matches multi-word phrases with flexible whitespace and hyphens', () => {
    const matches = findBannedMatches('A game-changer. Another game changer. In today’s fast-paced world? No: in  today\'s  fast-paced world.', [
      rule({ term: 'game-changer' }),
      rule({ term: "in today's fast-paced world" }),
    ]);
    expect(matches.filter((m) => m.term === 'game-changer')).toHaveLength(2);
    expect(matches.filter((m) => m.term === "in today's fast-paced world")).toHaveLength(2);
  });

  it('supports regular expressions and ignores invalid ones safely', () => {
    const matches = findBannedMatches('This is very good. Very nice. Not verywise.', [rule({ term: '\\bvery\\b', is_regex: true, severity: 'error' })]);
    expect(matches).toHaveLength(2);
    expect(matches[0].severity).toBe('error');
    expect(isValidRegex('([a-z')).toBe(false);
    expect(buildBannedPattern('([a-z', true)).toBeNull();
    expect(findBannedMatches('anything', [rule({ term: '([a-z', is_regex: true })])).toEqual([]);
  });

  it('ignores disabled rules', () => {
    expect(findBannedMatches('unlock', [rule({ enabled: false })])).toHaveLength(0);
  });

  it('sorts matches by position and summarizes unique terms', () => {
    const matches = findBannedMatches('We leverage tools to unlock value and leverage more.', [
      rule({ term: 'unlock' }),
      rule({ term: 'leverage' }),
    ]);
    expect(matches.map((m) => m.term)).toEqual(['leverage', 'unlock', 'leverage']);
    expect(summarizeBannedMatches(matches)).toEqual(['leverage', 'unlock']);
  });
});

describe('word counting and HTML text extraction', () => {
  it('counts words across punctuation, hyphens and apostrophes', () => {
    expect(countWords('Hello, world!')).toBe(2);
    expect(countWords('A state-of-the-art don\'t-miss guide')).toBe(4);
    expect(countWords('')).toBe(0);
    expect(countWords('   ...   ')).toBe(0);
  });

  it('counts CJK characters individually and Latin runs normally', () => {
    expect(countWords('内容写作 guide')).toBe(5);
  });

  it('converts HTML fragments into spaced plain text with entities decoded', () => {
    const text = htmlToPlainText('<p>One&nbsp;two &amp; three</p><ul><li>First</li><li>Second</li></ul><p>Last&#39;s here</p>');
    expect(text).toContain('One two & three');
    expect(text).toContain('First\nSecond');
    // "&" is a symbol, not a word.
    expect(countWords(text)).toBe(7);
  });

  it('strips scripts and styles and decodes entities', () => {
    expect(htmlToPlainText('<p>Safe</p><script>alert(1)</script><style>p{}</style><p>Text</p>')).toBe('Safe\nText');
    expect(decodeEntities('&lt;tag&gt; &#x41; &unknown;')).toBe('<tag> A &unknown;');
  });
});
