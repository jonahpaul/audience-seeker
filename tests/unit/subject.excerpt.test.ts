// Criterion 5 of docs/decisions/0003 (the pure part of C18): the excerpt around a mention.
//
// The note's arithmetic, on the cleaned text T as code points, with max = excerptChars and
// a mention of L code points starting at index m:
//   if |T| <= max, the excerpt is T; otherwise
//   start = max(0, m - floor((max - L) / 2)); end = min(|T|, start + max);
//   start = max(0, end - max); take code points start..end-1; if start > 0 the first is
//   replaced by '…', and if end < |T| the last is replaced by '…'.
//
// Long texts are built from blocks '[🌊 bNN 🐚]' (tests/support/subject-checks.ts): 9 code
// points each, joined by one space, so block k of a run starting at index s begins at
// s + 10k. Inside a block: 0 '[', 1 '🌊', 2 ' ', 3 'b', 4-5 digits, 6 ' ', 7 '🐚', 8 ']'.
// Each emoji is two UTF-16 units, so counting UTF-16 units instead of code points gives a
// different cut. Every expected excerpt below is written out by hand from the numbers in
// the comment next to it.
import { describe, expect, it } from '@effect/vitest';

import {
  cleanText,
  findSubject,
  type MatchContext,
  type RoleTitle,
  type SubjectConfig,
} from '../../src/domain/subject.js';
import { blocks, codePointLength } from '../support/subject-checks.js';

const subjectOf = (
  names: ReadonlyArray<string>,
  roleTitles: ReadonlyArray<RoleTitle> = [],
  excerptChars = 120,
): SubjectConfig => ({ names, roleTitles, excerptChars });

const ANY_SOURCE: MatchContext = { roleTitlesApply: false, referenceDate: null };
const TITLES_ALLOWED: MatchContext = { roleTitlesApply: true, referenceDate: '2025-06-15' };

const HARBORMASTER: RoleTitle = {
  title: 'the Harbormaster',
  from: '2025-01-01',
  until: '2026-06-30',
};

/** The hit as plain data, so that a mismatch prints both sides. */
const plain = (hit: ReturnType<typeof findSubject>): { kind: string; excerpt: string } | null =>
  hit === null ? null : { kind: hit.kind, excerpt: hit.excerpt };

describe('a short text: the excerpt is the cleaned text (criterion 5)', () => {
  it('returns the cleaned text when it is shorter than the limit', () => {
    const text = '  Notice:\n\tMara   Quill  will speak at the\u{200B} quay.  ';
    const hit = findSubject(text, subjectOf(['Mara Quill'], [], 280), ANY_SOURCE);
    expect(plain(hit)).toEqual({
      kind: 'name',
      excerpt: 'Notice: Mara Quill will speak at the quay.',
    });
  });

  it('measures the length after cleaning, not before', () => {
    // 300 spaces and 200 zero-width spaces: 516 UTF-16 units raw, 17 code points cleaned.
    const text = `Mara${' '.repeat(300)}Quill${'\u{200B}'.repeat(200)} spoke.`;
    const hit = findSubject(text, subjectOf(['Mara Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: 'Mara Quill spoke.' });
  });

  it('keeps a text of exactly the limit in code points whole, with no ellipsis', () => {
    // T = 'Mara Quill ' (11) + blocks 00..10 (109) = 120 code points, 142 UTF-16 units.
    const text = `Mara Quill ${blocks(0, 10)}`;
    const expected =
      'Mara Quill [🌊 b00 🐚] [🌊 b01 🐚] [🌊 b02 🐚] [🌊 b03 🐚] [🌊 b04 🐚] [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚] [🌊 b09 🐚] [🌊 b10 🐚]';
    expect(codePointLength(text)).toBe(120);
    expect(text.length).toBe(142);
    expect(expected).toBe(text);
    const hit = findSubject(text, subjectOf(['Mara Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
  });

  it('keeps a 1000-code-point text whole at the largest limit', () => {
    // T = 'Mara Quill ' (11) + blocks 00..98 (989) = 1000 code points.
    const text = `Mara Quill ${blocks(0, 98)}`;
    expect(codePointLength(text)).toBe(1000);
    const hit = findSubject(text, subjectOf(['Mara Quill'], [], 1000), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: text });
  });
});

describe('a long text: the window around the mention (criterion 5)', () => {
  it('cuts one code point over the limit, with an ellipsis at the end only', () => {
    // T = 'Mara Quill ' (11) + blocks 00..10 (109) + '!' = 121; m = 0, L = 10.
    // start = max(0, 0 - 55) = 0; end = min(121, 120) = 120; start = max(0, 0) = 0.
    // Code point 119 is the ']' of block 10 (111..119) and becomes '…'.
    const text = `Mara Quill ${blocks(0, 10)}!`;
    const expected =
      'Mara Quill [🌊 b00 🐚] [🌊 b01 🐚] [🌊 b02 🐚] [🌊 b03 🐚] [🌊 b04 🐚] [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚] [🌊 b09 🐚] [🌊 b10 🐚…';
    expect(codePointLength(text)).toBe(121);
    expect(codePointLength(expected)).toBe(120);
    const hit = findSubject(text, subjectOf(['Mara Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
  });

  it('puts the window at the start when the mention is at the start', () => {
    // T = 'Mara Quill opened the session.' (30) + ' ' + blocks 00..14 (149) = 180.
    // m = 0, L = 10: start = max(0, 0 - 55) = 0; end = min(180, 120) = 120; start = 0.
    // Blocks begin at 31; code point 119 is the ']' of block 08 (111..119) and becomes '…'.
    const text = `Mara Quill opened the session. ${blocks(0, 14)}`;
    const expected =
      'Mara Quill opened the session. [🌊 b00 🐚] [🌊 b01 🐚] [🌊 b02 🐚] [🌊 b03 🐚] [🌊 b04 🐚] [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚…';
    expect(codePointLength(text)).toBe(180);
    expect(codePointLength(expected)).toBe(120);
    const hit = findSubject(text, subjectOf(['Mara Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
  });

  it('clamps to the start when the mention is near the start', () => {
    // T = blocks 00..03 (39) + ' Mara Quill ' (12) + blocks 04..17 (139) = 190.
    // m = 40, L = 10: start = max(0, 40 - 55) = 0; end = min(190, 120) = 120; start = 0.
    // Blocks 04.. begin at 51; code point 119 is the ']' of block 10 (111..119): '…'.
    const text = `${blocks(0, 3)} Mara Quill ${blocks(4, 17)}`;
    const expected =
      '[🌊 b00 🐚] [🌊 b01 🐚] [🌊 b02 🐚] [🌊 b03 🐚] Mara Quill [🌊 b04 🐚] [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚] [🌊 b09 🐚] [🌊 b10 🐚…';
    expect(codePointLength(text)).toBe(190);
    expect(codePointLength(expected)).toBe(120);
    const hit = findSubject(text, subjectOf(['Mara Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
  });

  it('centres the window when the mention is in the middle, measured after cleaning', () => {
    // Raw: line breaks, extra spaces and a zero-width space around and inside the name.
    // T = blocks 00..09 (99) + ' Mara Quill ' (12) + blocks 10..19 (99) = 210.
    // m = 100, L = 10: start = max(0, 100 - 55) = 45; end = min(210, 165) = 165; start = 45.
    // Code point 45 is the second digit of block 04 (40..48) and becomes '…'.
    // Blocks 10.. begin at 111; code point 164 is the 'b' of block 15 (161..169): '…'.
    const text = `${blocks(0, 9)}\n\n  Mara\u{200B}   Quill \t${blocks(10, 19)}`;
    const cleaned = `${blocks(0, 9)} Mara Quill ${blocks(10, 19)}`;
    const expected =
      '… 🐚] [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚] [🌊 b09 🐚] Mara Quill [🌊 b10 🐚] [🌊 b11 🐚] [🌊 b12 🐚] [🌊 b13 🐚] [🌊 b14 🐚] [🌊 …';
    expect(codePointLength(cleaned)).toBe(210);
    expect(codePointLength(expected)).toBe(120);
    expect(cleanText(text)).toBe(cleaned);
    const hit = findSubject(text, subjectOf(['Mara Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
  });

  it('puts the window at the end when the mention is at the end, cutting no surrogate pair', () => {
    // Raw: the name in full-width form, which cleans to ASCII.
    // T = blocks 00..14 (149) + ' Mara Quill.' (12) = 161.
    // m = 150, L = 10: start = max(0, 150 - 55) = 95; end = min(161, 215) = 161;
    // start = max(0, 161 - 120) = 41. Code point 41 is the 🌊 of block 04 (40..48), a
    // surrogate pair, and becomes '…'; end = |T|, so the last code point is kept.
    const text = `${blocks(0, 14)} Ｍａｒａ Ｑｕｉｌｌ.`;
    const expected =
      '… b04 🐚] [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚] [🌊 b09 🐚] [🌊 b10 🐚] [🌊 b11 🐚] [🌊 b12 🐚] [🌊 b13 🐚] [🌊 b14 🐚] Mara Quill.';
    expect(codePointLength(expected)).toBe(120);
    expect(cleanText(text)).toBe(`${blocks(0, 14)} Mara Quill.`);
    const hit = findSubject(text, subjectOf(['Mara Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
  });

  it('cuts around an allowed role title the same way', () => {
    // T = blocks 00..09 (99) + ' the Harbormaster ' (18) + blocks 10..19 (99) = 216.
    // m = 100, L = 16: start = max(0, 100 - floor(104 / 2)) = 48; end = min(216, 168) = 168;
    // start = 48. Code point 48 is the ']' of block 04 (40..48) and becomes '…'.
    // Blocks 10.. begin at 117; code point 167 is the '[' of block 15 (167..175): '…'.
    const text = `${blocks(0, 9)} the Harbormaster ${blocks(10, 19)}`;
    const expected =
      '… [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚] [🌊 b09 🐚] the Harbormaster [🌊 b10 🐚] [🌊 b11 🐚] [🌊 b12 🐚] [🌊 b13 🐚] [🌊 b14 🐚] …';
    expect(codePointLength(text)).toBe(216);
    expect(codePointLength(expected)).toBe(120);
    const hit = findSubject(text, subjectOf(['Mara Quill'], [HARBORMASTER]), TITLES_ALLOWED);
    expect(plain(hit)).toEqual({ kind: 'role_title', excerpt: expected });
  });
});

describe('which occurrence the window is cut around (criterion 5, "which hit")', () => {
  it('uses the longest name when two start at the same place', () => {
    // Names 'Quill' (L = 5) and 'Quill, Mara' (L = 11) both start at m = 100; the longer
    // wins. T = blocks 00..09 (99) + ' Quill, Mara ' (13) + blocks 10..19 (99) = 211.
    // start = max(0, 100 - floor(109 / 2)) = 100 - 54 = 46; end = min(211, 166) = 166;
    // start = 46. Code point 46 is the space after the digits of block 04 and becomes '…'.
    // Blocks 10.. begin at 112; code point 165 is the 'b' of block 15 (162..170): '…'.
    // (With 'Quill', L = 5, start would be 100 - floor(115 / 2) = 43: a different cut.)
    const text = `${blocks(0, 9)} Quill, Mara ${blocks(10, 19)}`;
    const expected =
      '…🐚] [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚] [🌊 b09 🐚] Quill, Mara [🌊 b10 🐚] [🌊 b11 🐚] [🌊 b12 🐚] [🌊 b13 🐚] [🌊 b14 🐚] [🌊 …';
    expect(codePointLength(text)).toBe(211);
    expect(codePointLength(expected)).toBe(120);
    const hit = findSubject(text, subjectOf(['Quill', 'Quill, Mara']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
    // The same with the longer name listed first.
    const reversed = findSubject(text, subjectOf(['Quill, Mara', 'Quill']), ANY_SOURCE);
    expect(plain(reversed)).toEqual({ kind: 'name', excerpt: expected });
  });

  it('cuts differently with only the shorter name, so the test above can tell them apart', () => {
    // Same T (211); 'Quill' alone: m = 100, L = 5: start = max(0, 100 - floor(115 / 2)) = 43;
    // end = min(211, 163) = 163; start = 43. Code point 43 is the 'b' of block 04 (40..48)
    // and becomes '…'. Code point 162 is the '[' of block 15 (162..170): '…'.
    const text = `${blocks(0, 9)} Quill, Mara ${blocks(10, 19)}`;
    const expected =
      '…04 🐚] [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚] [🌊 b09 🐚] Quill, Mara [🌊 b10 🐚] [🌊 b11 🐚] [🌊 b12 🐚] [🌊 b13 🐚] [🌊 b14 🐚] …';
    expect(codePointLength(expected)).toBe(120);
    const hit = findSubject(text, subjectOf(['Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
  });

  describe('uses the longest role title when two start at the same place', () => {
    // Titles 'the Harbormaster' (L = 16) and 'the Harbormaster General' (L = 24) both start
    // at m = 200. T = blocks 00..19 (199) + ' the Harbormaster General ' (26) + blocks
    // 20..39 (199) = 424; blocks 20.. begin at 225, so block 20 + j begins at 225 + 10j.
    const text = `${blocks(0, 19)} the Harbormaster General ${blocks(20, 39)}`;
    const SHORT: RoleTitle = { title: 'the Harbormaster' };
    const LONG: RoleTitle = { title: 'the Harbormaster General' };
    // L = 24: start = max(0, 200 - floor(96 / 2)) = 152; end = min(424, 272) = 272;
    // start = 152. Code point 152 is the space after the 🌊 of block 15 (150..158): '…'.
    // Code point 271 is the space after the digits of block 24 (265..273): '…'.
    const longCut =
      '…b15 🐚] [🌊 b16 🐚] [🌊 b17 🐚] [🌊 b18 🐚] [🌊 b19 🐚] the Harbormaster General [🌊 b20 🐚] [🌊 b21 🐚] [🌊 b22 🐚] [🌊 b23 🐚] [🌊 b24…';
    // L = 16: start = max(0, 200 - floor(104 / 2)) = 148; end = min(424, 268) = 268;
    // start = 148. Code point 148 is the ']' of block 14 (140..148): '…'. Code point 267 is
    // the space after the 🌊 of block 24 (265..273): '…'.
    const shortCut =
      '… [🌊 b15 🐚] [🌊 b16 🐚] [🌊 b17 🐚] [🌊 b18 🐚] [🌊 b19 🐚] the Harbormaster General [🌊 b20 🐚] [🌊 b21 🐚] [🌊 b22 🐚] [🌊 b23 🐚] [🌊…';

    it('checks the hand-written numbers', () => {
      expect(codePointLength(text)).toBe(424);
      expect(codePointLength(longCut)).toBe(120);
      expect(codePointLength(shortCut)).toBe(120);
    });

    const orders: ReadonlyArray<readonly [string, ReadonlyArray<RoleTitle>, string]> = [
      ['shorter listed first', [SHORT, LONG], longCut],
      ['longer listed first', [LONG, SHORT], longCut],
      ['only the shorter', [SHORT], shortCut],
    ];
    for (const [description, titles, expected] of orders) {
      it(description, () => {
        const hit = findSubject(text, subjectOf(['Mara Quill'], titles), TITLES_ALLOWED);
        expect(plain(hit)).toEqual({ kind: 'role_title', excerpt: expected });
      });
    }
  });

  it('uses the earliest occurrence of any name, not the first name in the list', () => {
    // 'M. Quill' (L = 8) at m = 0, 'Mara Quill' at the end; 'Mara Quill' is listed first.
    // T = 'M. Quill ' (9) + blocks 00..19 (199) + ' Mara Quill' (11) = 219.
    // start = max(0, 0 - 56) = 0; end = min(219, 120) = 120; start = 0.
    // Blocks begin at 9; code point 119 is the '[' of block 11 (119..127) and becomes '…'.
    const text = `M. Quill ${blocks(0, 19)} Mara Quill`;
    const expected =
      'M. Quill [🌊 b00 🐚] [🌊 b01 🐚] [🌊 b02 🐚] [🌊 b03 🐚] [🌊 b04 🐚] [🌊 b05 🐚] [🌊 b06 🐚] [🌊 b07 🐚] [🌊 b08 🐚] [🌊 b09 🐚] [🌊 b10 🐚] …';
    expect(codePointLength(text)).toBe(219);
    expect(codePointLength(expected)).toBe(120);
    const hit = findSubject(text, subjectOf(['Mara Quill', 'M. Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
  });

  it('skips a near miss and cuts around the real mention after it', () => {
    // 'Mara Quillfeather' is not a mention; the real one is at the end.
    // T = 'Mara Quillfeather ' (18) + blocks 00..19 (199) + ' Mara Quill.' (12) = 229.
    // m = 218, L = 10: start = max(0, 218 - 55) = 163; end = min(229, 283) = 229;
    // start = max(0, 229 - 120) = 109. Blocks begin at 18; code point 109 is the 🌊 of
    // block 09 (108..116) and becomes '…'; end = |T|, so the last code point is kept.
    const text = `Mara Quillfeather ${blocks(0, 19)} Mara Quill.`;
    const expected =
      '… b09 🐚] [🌊 b10 🐚] [🌊 b11 🐚] [🌊 b12 🐚] [🌊 b13 🐚] [🌊 b14 🐚] [🌊 b15 🐚] [🌊 b16 🐚] [🌊 b17 🐚] [🌊 b18 🐚] [🌊 b19 🐚] Mara Quill.';
    expect(codePointLength(text)).toBe(229);
    expect(codePointLength(expected)).toBe(120);
    const hit = findSubject(text, subjectOf(['Mara Quill']), ANY_SOURCE);
    expect(plain(hit)).toEqual({ kind: 'name', excerpt: expected });
  });
});

describe('a hand-built excerptChars is rounded down and held to 120..1000', () => {
  // T = 'x ' * 1000 (2000) + 'Mara Quill' (10) + ' y' * 1000 (2000) = 4010 code points;
  // the name is at m = 2000, L = 10. Even indices below 2000 are 'x', odd ones are spaces;
  // from 2010 on, even indices are spaces and odd ones are 'y'.
  const text = `${'x '.repeat(1000)}Mara Quill${' y'.repeat(1000)}`;
  // max = 120: start = 2000 - 55 = 1945, end = 2065. 1945 (a space) and 2064 (a space)
  // become '…'; 1946..1999 is 'x ' * 27, 2010..2063 is ' y' * 27.
  const cut120 = `…${'x '.repeat(27)}Mara Quill${' y'.repeat(27)}…`;
  // max = 150: start = 2000 - 70 = 1930, end = 2080. 1931..1999 is ' x' * 34 + ' ',
  // 2010..2078 is ' y' * 34 + ' '.
  const cut150 = `…${' x'.repeat(34)} Mara Quill${' y'.repeat(34)} …`;
  // max = 1000: start = 2000 - 495 = 1505, end = 2505. 1506..1999 is 'x ' * 247,
  // 2010..2503 is ' y' * 247.
  const cut1000 = `…${'x '.repeat(247)}Mara Quill${' y'.repeat(247)}…`;

  it('checks the hand-written numbers', () => {
    expect(codePointLength(text)).toBe(4010);
    expect(codePointLength(cut120)).toBe(120);
    expect(codePointLength(cut150)).toBe(150);
    expect(codePointLength(cut1000)).toBe(1000);
  });

  // [description, excerptChars, expected excerpt]. NaN is not a number, so it gives 120;
  // Infinity is a number above the range, so it gives 1000.
  const cases: ReadonlyArray<readonly [string, number, string]> = [
    ['150.5 rounds down to 150', 150.5, cut150],
    ['NaN gives 120', Number.NaN, cut120],
    ['5 is raised to 120', 5, cut120],
    ['-1 is raised to 120', -1, cut120],
    ['1e9 is lowered to 1000', 1e9, cut1000],
    ['Infinity is lowered to 1000', Number.POSITIVE_INFINITY, cut1000],
  ];
  for (const [description, excerptChars, expected] of cases) {
    it(description, () => {
      const hit = findSubject(text, subjectOf(['Mara Quill'], [], excerptChars), ANY_SOURCE);
      expect(hit?.kind).toBe('name');
      const excerpt = hit?.excerpt ?? '';
      expect(codePointLength(excerpt)).toBeLessThanOrEqual(1000);
      expect(excerpt).toContain('Mara Quill');
      expect(excerpt).not.toContain('\u{0}');
      expect(excerpt).toBe(expected);
    });
  }
});
