// Criterion 2 of docs/decisions/0014 as seeded properties: no `keywords`, or an empty list, gives
// exactly the result findSubject gave before; adding terms never changes a `name` or `role_title`
// result, and turns a miss into a miss or a `keyword` hit only; a planted term in text with no
// name and no allowed title is always found, with an excerpt that fits, holds the term and is a
// run of the cleaned text. Seed and run count come from tests/support/pbt.ts.
//
// Generated names use only the letters a to d, titles e to h and terms i to m, as in
// tests/property/subject.property.test.ts; filler that must not match uses none of them. For the
// "never changes" properties the terms are drawn from every one of those letters, so a term often
// equals, contains or overlaps a name or a title.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import {
  cleanText,
  findSubject,
  type MatchContext,
  type RoleTitle,
  type SubjectConfig,
} from '../../src/domain/subject.js';
import { pbtParams } from '../support/pbt.js';
import { codePoints } from '../support/subject-checks.js';

/** MatchContext with the field this note adds. */
type KeywordContext = MatchContext & { readonly keywords?: ReadonlyArray<string> };

const joinWith =
  (separator: string) =>
  (parts: ReadonlyArray<string>): string =>
    parts.join(separator);

const wordOf = (letters: string): fc.Arbitrary<string> => {
  const letter = fc.constantFrom(...Array.from(letters));
  return fc.array(letter, { minLength: 2, maxLength: 8 }).map(joinWith(''));
};

const phraseOf = (letters: string): fc.Arbitrary<string> =>
  fc.array(wordOf(letters), { minLength: 1, maxLength: 3 }).map(joinWith(' '));

const NAME_LETTERS = 'abcd';
const TITLE_LETTERS = 'efgh';
const TERM_LETTERS = 'ijklm';

/** Characters with no letter a to m in any case or compatibility form. */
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

const anyCodePoint = fc.integer({ min: 0, max: 0x10ffff }).map((cp) => String.fromCodePoint(cp));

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
  '\n',
);

/** Words of the configured letters too, so names, titles and terms come up in generated text. */
const configuredWord = fc.oneof(
  wordOf(NAME_LETTERS),
  wordOf(TITLE_LETTERS),
  wordOf(TERM_LETTERS),
  wordOf(`${NAME_LETTERS}${TITLE_LETTERS}${TERM_LETTERS}`),
);

const fillerChar = fc.oneof(fc.constantFrom(...SAFE_CHARS), trickyChar, anyCodePoint);
const fillerWord = fc.oneof(
  fc.array(fillerChar, { minLength: 1, maxLength: 10 }).map(joinWith('')),
  configuredWord,
);
const anyText = fc.array(fillerWord, { maxLength: 120 }).map(joinWith(' '));

const safeWord = fc.array(fc.constantFrom(...SAFE_CHARS), { minLength: 1, maxLength: 10 });
const safeFiller = fc.array(safeWord.map(joinWith('')), { maxLength: 250 }).map(joinWith(' '));

const isoDay = (offset: number): string =>
  new Date(Date.UTC(2025, 1, 10 + offset)).toISOString().slice(0, 10);
const realDate = fc.integer({ min: 0, max: 40 }).map(isoDay);
const optionalDate = fc.option(realDate, { nil: null });

const anyContext: fc.Arbitrary<MatchContext> = fc.record({
  roleTitlesApply: fc.boolean(),
  referenceDate: fc.oneof(
    fc.constant(null),
    realDate,
    fc.constantFrom('2025-02-30', '2025-6-15', '', '2025-03-01T00:00:00Z'),
  ),
});

type TitleParts = readonly [title: string, a: string | null, b: string | null];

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

/** Terms that are often a name, a title, part of one, or overlap one. */
const mixedTerms = fc.array(
  fc.oneof(
    phraseOf(TERM_LETTERS),
    phraseOf(NAME_LETTERS),
    phraseOf(TITLE_LETTERS),
    phraseOf(`${NAME_LETTERS}${TITLE_LETTERS}${TERM_LETTERS}`),
  ),
  { minLength: 1, maxLength: 5 },
);

const termsOnly = fc.array(phraseOf(TERM_LETTERS), { minLength: 1, maxLength: 5 });

const withKeywords = (ctx: MatchContext, keywords: ReadonlyArray<string>): KeywordContext => ({
  ...ctx,
  keywords,
});

/** The hit as plain data, so that a mismatch prints both sides. */
const plain = (hit: ReturnType<typeof findSubject>): { kind: string; excerpt: string } | null =>
  hit === null ? null : { kind: hit.kind, excerpt: hit.excerpt };

const withCase = (phrase: string, mask: ReadonlyArray<boolean>): string =>
  Array.from(phrase, (c, i) => (mask[i] === true ? c.toUpperCase() : c)).join('');

const caseMask = fc.array(fc.boolean(), { minLength: 30, maxLength: 30 });

/** As in tests/property/subject.property.test.ts: the excerpt is a run of the cleaned text. */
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

describe('no keywords behaves exactly as before (criterion 2)', () => {
  it('absent keywords and an empty list give the same result', () => {
    fc.assert(
      fc.property(subjectArb, anyText, anyContext, (subject, text, ctx) => {
        const before = plain(findSubject(text, subject, ctx));
        expect(plain(findSubject(text, subject, withKeywords(ctx, [])))).toEqual(before);
        expect(before === null || before.kind !== 'keyword').toBe(true);
      }),
      pbtParams(),
    );
  });

  it('a text holding a planted term is no keyword hit without keywords', () => {
    fc.assert(
      fc.property(
        subjectArb,
        termsOnly,
        fc.nat(),
        safeFiller,
        safeFiller,
        anyContext,
        (subject, terms, pick, before, after, ctx) => {
          const term = terms[pick % terms.length] ?? '';
          const text = `${before} ${term} ${after}`;
          expect(findSubject(text, subject, ctx)).toBeNull();
          expect(findSubject(text, subject, withKeywords(ctx, []))).toBeNull();
        },
      ),
      pbtParams(),
    );
  });
});

describe('adding terms never changes a name or role title result (criterion 2, rule 3)', () => {
  it('a name or role_title hit stays the same hit; a miss stays a miss or becomes a keyword hit', () => {
    fc.assert(
      fc.property(subjectArb, anyText, anyContext, mixedTerms, (subject, text, ctx, terms) => {
        const before = plain(findSubject(text, subject, ctx));
        const after = plain(findSubject(text, subject, withKeywords(ctx, terms)));
        if (before === null) {
          expect(after === null || after.kind === 'keyword').toBe(true);
        } else {
          expect(after).toEqual(before);
        }
      }),
      pbtParams(),
    );
  });

  it('with a name planted beside a planted term, the hit is the name', () => {
    fc.assert(
      fc.property(
        subjectArb,
        mixedTerms,
        fc.nat(),
        fc.boolean(),
        safeFiller,
        safeFiller,
        safeFiller,
        anyContext,
        (subject, terms, pick, nameFirst, a, b, c, ctx) => {
          const name = subject.names[pick % subject.names.length] ?? '';
          const term = terms[pick % terms.length] ?? '';
          const [first, second] = nameFirst ? [name, term] : [term, name];
          const text = `${a} ${first} ${b} ${second} ${c}`;
          const hit = findSubject(text, subject, withKeywords(ctx, terms));
          expect(hit?.kind).toBe('name');
          expect(plain(hit)).toEqual(plain(findSubject(text, subject, ctx)));
        },
      ),
      pbtParams(),
    );
  });
});

describe('a planted term is found when nothing else is (criterion 2)', () => {
  it('gives a keyword hit whose excerpt fits, holds the term and is a run of the cleaned text', () => {
    fc.assert(
      fc.property(
        subjectArb,
        termsOnly,
        fc.nat(),
        caseMask,
        safeFiller,
        safeFiller,
        anyContext,
        (subject, terms, pick, mask, before, after, ctx) => {
          const term = terms[pick % terms.length] ?? '';
          const text = `${before} ${withCase(term, mask)} ${after}`;
          const hit = findSubject(text, subject, withKeywords(ctx, terms));
          expect(plain(hit)?.kind).toBe('keyword');
          if (hit === null) return;
          expect(codePoints(hit.excerpt).length).toBeLessThanOrEqual(subject.excerptChars);
          expect(hit.excerpt.toLowerCase()).toContain(term);
          expect(isRunOfCleaned(hit.excerpt, cleanText(text), subject.excerptChars)).toBe(true);
        },
      ),
      pbtParams(),
    );
  });

  it('gives null for texts built only from words that are no name, title or term', () => {
    fc.assert(
      fc.property(subjectArb, termsOnly, safeFiller, anyContext, (subject, terms, text, ctx) => {
        expect(findSubject(text, subject, withKeywords(ctx, terms))).toBeNull();
      }),
      pbtParams(),
    );
  });

  it('a planted title that is allowed wins over a planted term; one that is not does not block it', () => {
    fc.assert(
      fc.property(
        fc.array(phraseOf(NAME_LETTERS), { minLength: 1, maxLength: 3 }),
        roleTitleOf(phraseOf(TITLE_LETTERS)),
        termsOnly,
        fc.nat(),
        fc.boolean(),
        safeFiller,
        safeFiller,
        anyContext,
        (names, title, terms, pick, titleFirst, a, b, ctx) => {
          const subject: SubjectConfig = { names, roleTitles: [title], excerptChars: 280 };
          const term = terms[pick % terms.length] ?? '';
          const [first, second] = titleFirst ? [title.title, term] : [term, title.title];
          const text = `${a} ${first} ${b} ${second}`;
          const bare = plain(findSubject(text, subject, ctx));
          const hit = plain(findSubject(text, subject, withKeywords(ctx, terms)));
          if (bare === null) {
            // The title is not allowed here: the term is found.
            expect(hit?.kind).toBe('keyword');
          } else {
            expect(bare.kind).toBe('role_title');
            expect(hit).toEqual(bare);
          }
        },
      ),
      pbtParams(),
    );
  });
});
