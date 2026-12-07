// The cost of a source's extra terms (docs/decisions/0014), at the configured maximums: 20 terms
// of 100 code points each against a text of 1 MiB. As the megabyte tests of the subject suite
// (tests/unit/subject.example.test.ts and tests/property/subject.property.test.ts), each must
// finish inside the default 5-second test timeout.
//
// The terms share a 96-letter prefix with a text made of that letter, so every position of the
// text is a long partial match and no term is a repeat. A term pass that restarts its comparison
// at every position does about 2 * 10^9 steps here (10^6 positions, 20 terms, about 97 equal code
// points each) and runs far past the timeout.
// Every name and term is invented.
import { describe, expect, it } from '@effect/vitest';

import { findSubject, type MatchContext, type SubjectConfig } from '../../src/domain/subject.js';
import { codePoints } from '../support/subject-checks.js';

const ONE_MIB = 1024 * 1024;

/** 20 distinct terms of exactly 100 code points: 96 letters, a space, 'k' and two digits. */
const TERMS: ReadonlyArray<string> = Array.from(
  { length: 20 },
  (_, j) => `${'a'.repeat(96)} k${String(j).padStart(2, '0')}`,
);

const SUBJECT: SubjectConfig = { names: ['Mara Quill'], roleTitles: [], excerptChars: 280 };
const CONTEXT: MatchContext & { readonly keywords: ReadonlyArray<string> } = {
  roleTitlesApply: false,
  referenceDate: null,
  keywords: TERMS,
};

describe('20 terms of 100 code points against 1 MiB of text (0014)', () => {
  it('the terms are at the configured maximums', () => {
    expect(TERMS).toHaveLength(20);
    expect(new Set(TERMS).size).toBe(20);
    for (const term of TERMS) expect(codePoints(term)).toHaveLength(100);
  });

  it('returns null for 1 MiB of near misses', () => {
    expect(findSubject('a'.repeat(ONE_MIB), SUBJECT, CONTEXT)).toBeNull();
  });

  it('finds the last term near the end of 1 MiB of near misses', () => {
    const last = TERMS[19] ?? '';
    const text = `${'a'.repeat(ONE_MIB)} ${last} end`;
    const hit = findSubject(text, SUBJECT, CONTEXT);
    expect(hit?.kind).toBe('keyword');
    expect(hit?.excerpt.endsWith(` ${last} end`)).toBe(true);
    expect(hit?.excerpt.startsWith('…')).toBe(true);
    expect(codePoints(hit?.excerpt ?? '')).toHaveLength(280);
  });
});
