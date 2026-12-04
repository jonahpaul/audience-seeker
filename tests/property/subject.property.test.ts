// Criteria 6 and 8 of docs/decisions/0003, a C19 property for criterion 3, and the
// never-throws and no-echo properties that 0001 sets for decoding. Seed and run count come
// from tests/support/pbt.ts. Generated names use only the letters a to d and titles only
// e to h; filler that must not match uses none of them, in any case or compatibility form.
import { describe, expect, it } from '@effect/vitest';
import { Result } from 'effect';
import fc from 'fast-check';

import {
  cleanText,
  decodeSubjectConfig,
  findSubject,
  type MatchContext,
  type RoleTitle,
  type SubjectConfig,
} from '../../src/domain/subject.js';
import { pbtParams } from '../support/pbt.js';
import { codePoints, subjectEchoedFragments } from '../support/subject-checks.js';

const joinWith =
  (separator: string) =>
  (parts: ReadonlyArray<string>): string =>
    parts.join(separator);

/** A word of 2 to 8 letters drawn from the given letters. */
const wordOf = (letters: string): fc.Arbitrary<string> => {
  const letter = fc.constantFrom(...Array.from(letters));
  return fc.array(letter, { minLength: 2, maxLength: 8 }).map(joinWith(''));
};

/** One to three words joined by single spaces: a valid name or title once cleaned. */
const phraseOf = (letters: string): fc.Arbitrary<string> =>
  fc.array(wordOf(letters), { minLength: 1, maxLength: 3 }).map(joinWith(' '));

const NAME_LETTERS = 'abcd';
const TITLE_LETTERS = 'efgh';

/** Characters with no letter a to h in any case or compatibility form. */
const SAFE_CHARS = [
  ...Array.from('nopqrstuvwxyzNOPQRSTUVWXYZ0123456789'),
  ...Array.from('.,;:!?()[]{}<>"\'-_/…'),
  '🐚',
  '🌊',
  '\u{104A0}',
  'α',
  'Ω',
  'ß',
  '\n',
  '\t',
  '  ',
  '\u{200B}',
  '\u{202E}',
  '\u{3000}',
];

/** Any code point, including lone surrogates (fromCodePoint gives one for D800 to DFFF). */
const anyCodePoint = fc.integer({ min: 0, max: 0x10ffff }).map((cp) => String.fromCodePoint(cp));

/** Any UTF-16 unit, so that halves of pairs and unpaired surrogates come up often. */
const utf16Unit = fc.integer({ min: 0, max: 0xffff }).map((unit) => String.fromCharCode(unit));

/**
 * Characters each cleaning step acts on: unpaired surrogates and halves of a pair, Cc and
 * Cf characters (one outside the BMP), White_Space that is and is not matched by \s,
 * combining marks, compatibility characters that NFKC expands (some into a space and a
 * mark), Hangul jamo that compose, and case-changing letters.
 */
const cleaningChar = fc.constantFrom(
  '\u{D800}',
  '\u{DC00}',
  '\u{D83C}',
  '\u{DF0A}',
  '\u{0}',
  '\u{7F}',
  '\u{9F}',
  '\u{200B}',
  '\u{200D}',
  '\u{FEFF}',
  '\u{AD}',
  '\u{202E}',
  '\u{E0001}',
  '\u{E0041}',
  '\u{34F}',
  '\u{FE00}',
  '\u{FE0F}',
  '\u{E0100}',
  '\u{E01EF}',
  '\u{180B}',
  '\u{180D}',
  '\u{180E}',
  '\u{17B4}',
  '\u{61C}',
  '\u{1D173}',
  '\u{FFF0}',
  '\u{115F}',
  '\u{1160}',
  '\u{2800}',
  '\u{3164}',
  '\u{FFA0}',
  '\u{85}',
  '\u{1680}',
  '\u{2028}',
  '\u{3000}',
  '\u{A0}',
  '\t',
  '\n',
  ' ',
  '\u{301}',
  '\u{308}',
  '\u{332}',
  '\u{345}',
  '\u{20DD}',
  '\u{B4}',
  '\u{A8}',
  '\u{FB01}',
  '\u{FF2D}',
  '\u{2460}',
  '\u{216B}',
  '\u{1D400}',
  '\u{1100}',
  '\u{1161}',
  '\u{11A8}',
  '\u{130}',
  '\u{3C2}',
  '\u{DF}',
  'e',
  'E',
  'a',
);

/** Characters step 3 removes: Cc, Cf and default-ignorable, none of them White_Space. */
const REMOVED = [
  '\u{200B}',
  '\u{FEFF}',
  '\u{AD}',
  '\u{2060}',
  '\u{E0041}',
  '\u{0}',
  '\u{34F}',
  '\u{FE0F}',
  '\u{E0100}',
  '\u{180B}',
];

/**
 * A starter, one or more removed characters, then a mark or jamo that would compose with
 * the starter: the case where removing after NFKC, instead of before, leaves text that a
 * second cleaning changes.
 */
const heldApart = fc
  .tuple(
    fc.constantFrom('e', 'E', 'a', 'o', 'u', '\u{391}', '\u{1100}'),
    fc.array(fc.constantFrom(...REMOVED), { minLength: 1, maxLength: 2 }),
    fc.constantFrom('\u{301}', '\u{308}', '\u{300}', '\u{345}', '\u{1161}'),
  )
  .map(([starter, removed, mark]) => `${starter}${removed.join('')}${mark}`);

const cleaningText = fc
  .array(fc.oneof(cleaningChar, heldApart, anyCodePoint, utf16Unit), { maxLength: 60 })
  .map(joinWith(''));

/** What the note's six steps leave: well-formed text with single inner spaces only. */
const expectCleanShape = (cleaned: string): void => {
  expect(/\p{Cs}/u.test(cleaned), 'no unpaired surrogate').toBe(false);
  expect(/[\u{115F}\u{1160}\u{2800}\u{3164}\u{FFA0}]/u.test(cleaned), 'no blank').toBe(false);
  expect(/[\p{Cc}\p{Cf}]/u.test(cleaned), 'no Cc or Cf character').toBe(false);
  expect(/\p{Default_Ignorable_Code_Point}/u.test(cleaned), 'no ignorable').toBe(false);
  expect(/(?! )\p{White_Space}/u.test(cleaned), 'no White_Space but the space').toBe(false);
  expect(cleaned.includes('  '), 'no run of spaces').toBe(false);
  expect(cleaned.startsWith(' ') || cleaned.endsWith(' '), 'trimmed').toBe(false);
};

/** Characters chosen to break naive implementations: astral, invisible, case-changing. */
const trickyChar = fc.constantFrom(
  '🌊',
  '𐐀',
  '\u{200B}',
  '\u{202E}',
  '\u{FEFF}',
  '\u{85}',
  'İ',
  'ß',
  'Ｍ',
  'e\u{301}',
  '\uD800',
  '\uDC00',
  '…',
  '<b>',
  '{{',
  '\n',
);

const fillerChar = fc.oneof(fc.constantFrom(...SAFE_CHARS), trickyChar, anyCodePoint);
const fillerWord = fc.array(fillerChar, { minLength: 1, maxLength: 10 }).map(joinWith(''));
const filler = fc.array(fillerWord, { maxLength: 250 }).map(joinWith(' '));

const safeWord = fc.array(fc.constantFrom(...SAFE_CHARS), { minLength: 1, maxLength: 10 });
const safeFiller = fc.array(safeWord.map(joinWith('')), { maxLength: 250 }).map(joinWith(' '));

/** Days counted from 2025-02-10 (UTC), so that boundaries and month ends come up often. */
const isoDay = (offset: number): string =>
  new Date(Date.UTC(2025, 1, 10 + offset)).toISOString().slice(0, 10);
const realDate = fc.integer({ min: 0, max: 40 }).map(isoDay);
const optionalDate = fc.option(realDate, { nil: null });

const malformedDate = fc.oneof(
  fc.constantFrom('2025-02-30', '2025-02-29', '2025-13-01', '2025-6-15', '', ' 2025-03-01'),
  fc.constantFrom('2025-03-01T00:00:00Z', '01/03/2025', '2025-00-10', '2025-03-00'),
  fc.string({ maxLength: 12 }),
);

/** The test's own oracle for "a real YYYY-MM-DD date". */
const isRealDate = (text: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.toISOString().slice(0, 10) === text;
};

const anyContext: fc.Arbitrary<MatchContext> = fc.record({
  roleTitlesApply: fc.boolean(),
  referenceDate: fc.oneof(fc.constant(null), realDate, malformedDate),
});

type TitleParts = readonly [title: string, a: string | null, b: string | null];

/** A role title with optional dates, from not after until. */
const toRoleTitle = ([title, a, b]: TitleParts): RoleTitle => {
  const [from, until] = a !== null && b !== null && a > b ? [b, a] : [a, b];
  return {
    title,
    ...(from === null ? {} : { from }),
    ...(until === null ? {} : { until }),
  };
};

const roleTitleOf = (title: fc.Arbitrary<string>): fc.Arbitrary<RoleTitle> =>
  fc.tuple(title, optionalDate, optionalDate).map(toRoleTitle);

const subjectArb: fc.Arbitrary<SubjectConfig> = fc.record({
  names: fc.array(phraseOf(NAME_LETTERS), { minLength: 1, maxLength: 4 }),
  roleTitles: fc.array(roleTitleOf(phraseOf(TITLE_LETTERS)), { maxLength: 3 }),
  excerptChars: fc.integer({ min: 120, max: 1000 }),
});

/** The phrase with each letter's case flipped where the mask says so. */
const withCase = (phrase: string, mask: ReadonlyArray<boolean>): string =>
  Array.from(phrase, (c, i) => (mask[i] === true ? c.toUpperCase() : c)).join('');

const caseMask = fc.array(fc.boolean(), { minLength: 30, maxLength: 30 });

/**
 * True when the excerpt is the cleaned text itself (when that fits), or exactly `max` code
 * points that equal a run of the cleaned text except for the ends, where a cut end is
 * '…' and an uncut end is the text's own first or last code point.
 */
const isRunOfCleaned = (excerpt: string, cleaned: string, max: number): boolean => {
  const e = codePoints(excerpt);
  const c = codePoints(cleaned);
  if (c.length <= max) return e.length === c.length && e.every((cp, i) => cp === c[i]);
  if (e.length !== max) return false;
  const matchesAt = (s: number): boolean => {
    for (let i = 1; i < max - 1; i++) {
      if (e[i] !== c[s + i]) return false;
    }
    const first = s > 0 ? '…' : c[0];
    const last = s + max < c.length ? '…' : c[c.length - 1];
    return e[0] === first && e[max - 1] === last;
  };
  for (let s = 0; s + max <= c.length; s++) {
    if (matchesAt(s)) return true;
  }
  return false;
};

const expectWellFormedHit = (hit: ReturnType<typeof findSubject>, max: number): void => {
  if (hit === null) return;
  expect(['name', 'role_title']).toContain(hit.kind);
  expect(typeof hit.excerpt).toBe('string');
  expect(codePoints(hit.excerpt).length).toBeLessThanOrEqual(max);
};

describe('cleaning is idempotent (criterion 2)', () => {
  it('cleaning twice equals cleaning once, and leaves the shape the steps promise', () => {
    fc.assert(
      fc.property(cleaningText, (text) => {
        const once = cleanText(text);
        expect(cleanText(once)).toBe(once);
        expectCleanShape(once);
      }),
      pbtParams(),
    );
  });

  it('checks its own shape oracle', () => {
    expectCleanShape('');
    expectCleanShape('Mara Quill 🌊');
    expect(() => expectCleanShape('a\u{D800}')).toThrow();
    expect(() => expectCleanShape('a\u{FEFF}b')).toThrow();
    expect(() => expectCleanShape('a\u{85}b')).toThrow();
    expect(() => expectCleanShape('a\u{3000}b')).toThrow();
    expect(() => expectCleanShape('a\u{AD}b')).toThrow();
    expect(() => expectCleanShape('a\u{2800}b')).toThrow();
    expect(() => expectCleanShape('a\u{3164}b')).toThrow();
    expect(() => expectCleanShape('a\u{FE0F}')).toThrow();
    expect(() => expectCleanShape('a\u{34F}b')).toThrow();
    expect(() => expectCleanShape('a\u{E0100}')).toThrow();
    expect(() => expectCleanShape('a  b')).toThrow();
    expect(() => expectCleanShape(' a')).toThrow();
  });
});

describe('a planted name is always found and cut correctly (criterion 6)', () => {
  it('returns a name hit whose excerpt fits, holds the name and is a run of the cleaned text', () => {
    fc.assert(
      fc.property(
        subjectArb,
        fc.nat(),
        caseMask,
        filler,
        filler,
        anyContext,
        (subject, pick, mask, before, after, ctx) => {
          const name = subject.names[pick % subject.names.length] ?? '';
          const text = `${before} ${withCase(name, mask)} ${after}`;
          const hit = findSubject(text, subject, ctx);
          expect(hit).not.toBeNull();
          if (hit === null) return;
          expect(hit.kind).toBe('name');
          expect(codePoints(hit.excerpt).length).toBeLessThanOrEqual(subject.excerptChars);
          expect(hit.excerpt.toLowerCase()).toContain(name);
          expect(isRunOfCleaned(hit.excerpt, cleanText(text), subject.excerptChars)).toBe(true);
        },
      ),
      pbtParams(),
    );
  });

  it('returns null for texts built only from words that are not in the configuration', () => {
    fc.assert(
      fc.property(subjectArb, safeFiller, anyContext, (subject, text, ctx) => {
        expect(findSubject(text, subject, ctx)).toBeNull();
      }),
      pbtParams(),
    );
  });

  it('checks its own oracle: isRunOfCleaned rejects excerpts that are not runs', () => {
    const cleaned = `start ${'x'.repeat(200)} end`;
    expect(isRunOfCleaned(cleaned, cleaned, 1000)).toBe(true);
    expect(isRunOfCleaned(`${cleaned}!`, cleaned, 1000)).toBe(false);
    expect(isRunOfCleaned(`…${'x'.repeat(118)}…`, cleaned, 120)).toBe(true);
    expect(isRunOfCleaned(`y${'x'.repeat(118)}…`, cleaned, 120)).toBe(false);
    expect(isRunOfCleaned(`start${'x'.repeat(114)}…`, cleaned, 120)).toBe(false);
    expect(isRunOfCleaned(`start ${'x'.repeat(113)}…`, cleaned, 120)).toBe(true);
    expect(isRunOfCleaned(`start ${'x'.repeat(114)}`, cleaned, 120)).toBe(false);
    expect(isRunOfCleaned('x'.repeat(119), cleaned, 120)).toBe(false);
  });
});

describe('a bare role title follows its conditions exactly (criterion 3, C19)', () => {
  it('matches a planted title only when the source applies and the date is real and in range', () => {
    fc.assert(
      fc.property(
        fc.array(phraseOf(NAME_LETTERS), { minLength: 1, maxLength: 3 }),
        roleTitleOf(phraseOf(TITLE_LETTERS)),
        caseMask,
        safeFiller,
        safeFiller,
        anyContext,
        (names, title, mask, before, after, ctx) => {
          const subject: SubjectConfig = { names, roleTitles: [title], excerptChars: 280 };
          const text = `${before} ${withCase(title.title, mask)} ${after}`;
          const date = ctx.referenceDate;
          const allowed =
            ctx.roleTitlesApply &&
            date !== null &&
            isRealDate(date) &&
            (title.from === undefined || title.from <= date) &&
            (title.until === undefined || date <= title.until);
          const hit = findSubject(text, subject, ctx);
          if (allowed) {
            expect(hit?.kind).toBe('role_title');
            expect(hit?.excerpt.toLowerCase()).toContain(title.title);
          } else {
            expect(hit).toBeNull();
          }
        },
      ),
      pbtParams(),
    );
  });

  it('checks its own date oracle', () => {
    for (const date of ['2024-02-29', '2025-03-01', '2025-12-31']) {
      expect(isRealDate(date)).toBe(true);
    }
    for (const date of ['2025-02-29', '2025-02-30', '2025-13-01', '2025-6-15', '', '2025-03-01T']) {
      expect(isRealDate(date)).toBe(false);
    }
  });
});

describe('never throws, and stays linear (criterion 8)', () => {
  const anyUtf16 = fc.array(utf16Unit, { maxLength: 300 }).map(joinWith(''));
  const chunk = fc.array(fc.oneof(utf16Unit, anyCodePoint), { minLength: 1, maxLength: 50 });
  const repeatChunk = ([parts, times]: readonly [ReadonlyArray<string>, number]): string =>
    parts.join('').repeat(times + 1);
  /** Long input made cheaply: a short arbitrary chunk repeated up to 2001 times. */
  const longUtf16 = fc.tuple(chunk, fc.nat(2000)).map(repeatChunk);
  const arbitraryText = fc.oneof(anyUtf16, longUtf16, filler);

  const anyDateContext: fc.Arbitrary<MatchContext> = fc.record({
    roleTitlesApply: fc.boolean(),
    referenceDate: fc.oneof(fc.constant(null), realDate, fc.string(), anyUtf16),
  });

  it('cleanText returns well-formed, clean text for arbitrary strings', () => {
    fc.assert(
      fc.property(arbitraryText, (text) => {
        expectCleanShape(cleanText(text));
      }),
      pbtParams(),
    );
  });

  it('findSubject returns null or a well-formed hit for arbitrary strings and contexts', () => {
    fc.assert(
      fc.property(
        subjectArb,
        arbitraryText,
        arbitraryText,
        fc.boolean(),
        anyDateContext,
        (subject, before, after, plant, ctx) => {
          const name = subject.names[0] ?? '';
          const title = subject.roleTitles[0]?.title ?? '';
          const text = plant ? `${before}${name} ${title}${after}` : before;
          const hit = findSubject(text, subject, ctx);
          expectWellFormedHit(hit, subject.excerptChars);
          const date = ctx.referenceDate;
          if (hit?.kind === 'role_title') {
            expect(ctx.roleTitlesApply).toBe(true);
            expect(date !== null && isRealDate(date)).toBe(true);
          }
        },
      ),
      pbtParams(),
    );
  });

  // A 1 MiB text with no mention must finish inside the default 5-second test timeout. In
  // the near-miss text every candidate fails the boundary check, which is where an
  // implementation that rescans or recounts from the start of the text turns quadratic.
  const ONE_MIB = 1024 * 1024;
  /** Whole copies of the unit, padded with full stops to exactly 1 MiB of UTF-16 units. */
  const fill = (unit: string): string =>
    unit.repeat(Math.floor(ONE_MIB / unit.length)).padEnd(ONE_MIB, '.');
  const SUBJECT: SubjectConfig = {
    names: ['Mara Quill', 'Mara J. Quill', 'Quill, Mara'],
    roleTitles: [{ title: 'the Harbormaster', from: '2025-01-01', until: '2026-06-30' }],
    excerptChars: 280,
  };
  const ALLOWED: MatchContext = { roleTitlesApply: true, referenceDate: '2025-06-15' };

  it('handles 1 MiB of text with no mention', () => {
    const text = fill('the east quay opens at dawn; boats wait by the harbour wall. ');
    expect(text.length).toBe(ONE_MIB);
    expect(findSubject(text, SUBJECT, ALLOWED)).toBeNull();
  });

  it('handles 1 MiB of near misses', () => {
    // Every candidate has a letter beside it: digits no longer block, so none are used.
    const text = fill('Mara Quillfeather met the Harbormasters and xMara Quill. ');
    expect(text.length).toBe(ONE_MIB);
    expect(findSubject(text, SUBJECT, ALLOWED)).toBeNull();
  });

  it('handles 1 MiB of astral filler with one mention at the very end', () => {
    const text = `${fill('🌊 tide 🐚 ')} Mara Quill.`;
    const hit = findSubject(text, SUBJECT, ALLOWED);
    expect(hit?.kind).toBe('name');
    expect(hit?.excerpt.endsWith(' Mara Quill.')).toBe(true);
    expect(hit?.excerpt.startsWith('…')).toBe(true);
    expect(codePoints(hit?.excerpt ?? '')).toHaveLength(280);
  });

  it('handles 1 MiB of lone surrogates and control characters', () => {
    const text = fill('\u{D800}\u{200B}\u{0}\u{DC00} \u{202E}\u{FEFF}');
    expect(() => findSubject(text, SUBJECT, ALLOWED)).not.toThrow();
    // Each unpaired surrogate becomes U+FFFD before the characters between them are removed,
    // so no pair forms: each unit (D800, 200B, 0, DC00, space, 202E, FEFF) cleans to
    // U+FFFD, U+FFFD and a space, and the full stops of the padding stay.
    expectCleanShape(cleanText(text));
    expect(cleanText(text).startsWith('\u{FFFD}\u{FFFD} \u{FFFD}\u{FFFD} ')).toBe(true);
  });

  // Names or titles that repeat are searched once. 50 copies of the name 'aa' and 20 of the
  // title 'aa' against 1 MiB of 'a': every position is a candidate with a letter beside it.
  const REPEATED: SubjectConfig = {
    names: Array.from({ length: 50 }, () => 'aa'),
    roleTitles: Array.from({ length: 20 }, () => ({ title: 'aa' })),
    excerptChars: 280,
  };

  it('searches repeated names and titles once over 1 MiB of candidates', () => {
    expect(findSubject('a'.repeat(ONE_MIB), REPEATED, ALLOWED)).toBeNull();
  });

  it('searches 2000 copies of a hand-built name and title once over 1 MiB', () => {
    // A hand-built value is not held to the file's 50 names and 20 titles. Searched once
    // each, this is the test above; searched 4000 times, it cannot finish in the timeout.
    const many: SubjectConfig = {
      names: Array.from({ length: 2000 }, () => 'aa'),
      roleTitles: Array.from({ length: 2000 }, () => ({ title: 'aa' })),
      excerptChars: 280,
    };
    expect(findSubject('a'.repeat(ONE_MIB), many, ALLOWED)).toBeNull();
  });

  it('finds the one mention at the end of 1 MiB of candidates', () => {
    // T = 'a' * 1048576 + ' aa', length n = 1048579; m = 1048577, L = 2, max = 280:
    // start = m - 139 = 1048438; end = min(n, 1048718) = n; start = n - 280 = 1048299.
    // Code point 1048299 is an 'a' and becomes '…'; the next 276 are 'a', then ' aa'.
    const hit = findSubject(`${'a'.repeat(ONE_MIB)} aa`, REPEATED, ALLOWED);
    expect(hit?.kind).toBe('name');
    expect(hit?.excerpt).toBe(`…${'a'.repeat(276)} aa`);
  });
});

describe('decoding never throws and never echoes (0001 rules, reused by the note)', () => {
  const titleShaped = fc.record(
    { title: fc.string(), from: fc.string(), until: fc.string(), extra: fc.jsonValue() },
    { requiredKeys: [] },
  );
  const subjectShaped = fc.record(
    {
      names: fc.oneof(fc.array(fc.string(), { maxLength: 4 }), fc.jsonValue()),
      role_titles: fc.oneof(fc.array(titleShaped, { maxLength: 3 }), fc.jsonValue()),
      excerpt_chars: fc.oneof(fc.integer(), fc.double(), fc.jsonValue()),
      other: fc.jsonValue(),
    },
    { requiredKeys: [] },
  );

  it('returns a Result for arbitrary input, and a failure repeats no 8-character fragment', () => {
    fc.assert(
      fc.property(fc.oneof(fc.jsonValue(), subjectShaped), (input) => {
        const result = decodeSubjectConfig(input);
        if (Result.isFailure(result)) {
          expect(subjectEchoedFragments(input, result.failure)).toEqual([]);
        }
      }),
      pbtParams(),
    );
  });
});
