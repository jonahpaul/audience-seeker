// Criterion 1 of docs/decisions/0003: decoding the subject file. Errors follow
// docs/decisions/0001: a path and a code, never an input value. Every name, title and
// place here is invented.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import type { ConfigIssue, ConfigIssueCode } from '../../src/domain/config.js';
import type { RoleTitle, SubjectConfig } from '../../src/domain/subject.js';
import { expectNoEcho, inventToken } from '../support/config-checks.js';
import {
  decodeSubjectFailure,
  decodeSubjectSuccess,
  expectWellFormedSubjectError,
  subjectEchoedFragments,
} from '../support/subject-checks.js';

const OMIT = Symbol('omit');
type Patch = Readonly<Record<string, unknown>>;

/** A copy of `base` with the patch applied; a patch value of OMIT removes the key. */
const applyPatch = (base: Patch, patch: Patch): Record<string, unknown> =>
  Object.fromEntries([
    ...Object.entries(base).filter(([key]) => !Object.hasOwn(patch, key)),
    ...Object.entries(patch).filter(([, value]) => value !== OMIT),
  ]);

const describeValue = (value: unknown): string => {
  if (value === OMIT) return 'absent';
  const text: string | undefined = JSON.stringify(value);
  if (text === undefined) return typeof value;
  return text.length > 60 ? `${text.slice(0, 40)}… (${String(text.length)} characters)` : text;
};

const TITLE_0: Patch = { title: 'the Harbormaster', from: '2025-01-01', until: '2026-06-30' };
const TITLE_1: Patch = { title: 'the Quay Warden', from: '2025-01-01', until: '2026-06-30' };

/**
 * A valid file with two role titles. The title patch applies to the second, so the paths
 * read role_titles[1].
 */
const subjectWith = (topPatch: Patch = {}, titlePatch: Patch = {}): Record<string, unknown> =>
  applyPatch(
    {
      names: ['Mara Quill', 'Quill, Mara'],
      role_titles: [TITLE_0, applyPatch(TITLE_1, titlePatch)],
      excerpt_chars: 280,
    },
    topPatch,
  );

/** Rejected with exactly these issues, in a well-formed error that repeats no input value. */
const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeSubjectFailure(input);
  expectWellFormedSubjectError(error);
  expect(error.issues).toEqual(issues);
  expect(subjectEchoedFragments(input, error)).toEqual([]);
};

const fixtureUrl = (name: string): URL => new URL(`../fixtures/subject/${name}`, import.meta.url);
const readJson = (url: URL): unknown => JSON.parse(readFileSync(url, 'utf8'));

/** n distinct invented names. */
const inventedNames = (n: number): ReadonlyArray<string> =>
  Array.from({ length: n }, (_, index) => `Mara Quill ${String(index)}`);

/** n role titles that are each invalid twice over: a one-letter title and a bad date. */
const badTitles = (n: number): ReadonlyArray<Patch> =>
  Array.from({ length: n }, () => ({ title: 'W', until: '2025-02-30' }));

/** The values with a hole (a missing element, not undefined) inserted at the index. */
const withHoleAt = (values: ReadonlyArray<unknown>, index: number): unknown[] => {
  const out: unknown[] = [];
  values.forEach((value, i) => {
    out[i < index ? i : i + 1] = value;
  });
  out.length = values.length + 1;
  return out;
};

/** n distinct invented role titles without dates. */
const inventedTitles = (n: number): ReadonlyArray<Patch> =>
  Array.from({ length: n }, (_, index) => ({ title: `the Quay Warden ${String(index)}` }));

describe('the example file (criterion 1)', () => {
  const expected: SubjectConfig = {
    names: ['Mara Quill', 'Mara J. Quill', 'Quill, Mara'],
    roleTitles: [{ title: 'the Harbormaster', from: '2025-01-01', until: '2026-06-30' }],
    excerptChars: 280,
  };

  it('decodes to the hand-written value, field by field', () => {
    const decoded = decodeSubjectSuccess(readJson(fixtureUrl('subject.example.json')));
    expect(decoded).toEqual(expected);
    expect(Object.keys(decoded).sort()).toEqual(['excerptChars', 'names', 'roleTitles']);
    const titleKeys = decoded.roleTitles.map((title: RoleTitle) => Object.keys(title).sort());
    expect(titleKeys).toEqual([['from', 'title', 'until']]);
  });

  it('does not change its input and gives the same value twice', () => {
    const input = readJson(fixtureUrl('subject.example.json'));
    const copy = structuredClone(input);
    const first = decodeSubjectSuccess(input);
    const second = decodeSubjectSuccess(input);
    expect(input).toEqual(copy);
    expect(second).toEqual(first);
  });

  it('holds the cleaned form of names and titles that need cleaning', () => {
    // Repeated spaces, zero-width characters, full-width forms, a line break, a no-break
    // space and a soft hyphen, each worked out by hand through the five cleaning steps.
    const input = {
      names: ['  Mara\u{200B}   Quill ', 'Ｍａｒａ\u{3000}Ｊ. Ｑｕｉｌｌ', 'Quill,\n\tMara'],
      role_titles: [{ title: 'the\u{A0}Harbor\u{AD}master', from: '2025-01-01' }],
      excerpt_chars: 280,
    };
    expect(decodeSubjectSuccess(input)).toEqual({
      names: ['Mara Quill', 'Mara J. Quill', 'Quill, Mara'],
      roleTitles: [{ title: 'the Harbormaster', from: '2025-01-01' }],
      excerptChars: 280,
    });
  });

  it('accepts the neighbouring base file used by the rule tables below', () => {
    expect(decodeSubjectSuccess(subjectWith())).toEqual({
      names: ['Mara Quill', 'Quill, Mara'],
      roleTitles: [
        { title: 'the Harbormaster', from: '2025-01-01', until: '2026-06-30' },
        { title: 'the Quay Warden', from: '2025-01-01', until: '2026-06-30' },
      ],
      excerptChars: 280,
    });
  });
});

describe('input that is not an object', () => {
  const notObjects: ReadonlyArray<readonly [string, unknown]> = [
    ['null', null],
    ['undefined', undefined],
    ['an empty array', []],
    ['an array holding a valid file', [subjectWith()]],
    ['a string', 'Mara Quill'],
    ['a number', 280],
    ['a boolean', true],
  ];
  for (const [name, input] of notObjects) {
    it(`rejects ${name} with one issue at the root`, () => {
      expectRejected(input, [{ path: '', code: 'wrong_type' }]);
    });
  }
});

interface Rule {
  readonly rejected: ReadonlyArray<readonly [value: unknown, path: string, code: ConfigIssueCode]>;
  readonly accepted: ReadonlyArray<unknown>;
}

describe('names (criterion 1)', () => {
  // 1 to 50 strings; each has 2 to 100 code points after cleaning and at least one letter.
  const rule: Rule = {
    rejected: [
      [OMIT, 'names', 'missing'],
      ['Mara Quill', 'names', 'wrong_type'],
      [null, 'names', 'wrong_type'],
      [{ 0: 'Mara Quill' }, 'names', 'wrong_type'],
      [[], 'names', 'invalid_value'],
      [inventedNames(51), 'names', 'invalid_value'],
      // An out-of-range count is the only issue reported for names, even with bad entries.
      [[...inventedNames(50), 7], 'names', 'invalid_value'],
      [Array.from({ length: 51 }, () => 'Q'), 'names', 'invalid_value'],
      // Code points, not UTF-16 units: U+10400 is one letter and two units.
      [['Mara Quill', '\u{10400}'], 'names[1]', 'invalid_value'],
      [['Mara Quill', '\u{10400}'.repeat(101)], 'names[1]', 'invalid_value'],
      [['Mara Quill', 7], 'names[1]', 'wrong_type'],
      [['Mara Quill', null], 'names[1]', 'wrong_type'],
      [['Mara Quill', ['Mara Quill']], 'names[1]', 'wrong_type'],
      [['Mara Quill', ''], 'names[1]', 'invalid_value'],
      [['Mara Quill', 'Q'], 'names[1]', 'invalid_value'],
      // Cleaning first: these are 1 or 0 characters long once cleaned.
      [['Mara Quill', '   '], 'names[1]', 'invalid_value'],
      [['Mara Quill', ' Q \n'], 'names[1]', 'invalid_value'],
      [['Mara Quill', 'Q\u{200B}'], 'names[1]', 'invalid_value'],
      [['Mara Quill', '\u{200B}\u{200D}'], 'names[1]', 'invalid_value'],
      [['Mara Quill', 'x'.repeat(101)], 'names[1]', 'invalid_value'],
      // No letter.
      [['Mara Quill', '42'], 'names[1]', 'invalid_value'],
      [['Mara Quill', '-- 17 --'], 'names[1]', 'invalid_value'],
      [['Mara Quill', '🌊🐚'], 'names[1]', 'invalid_value'],
      // The index in the path is the position of the bad entry.
      [['Mara Quill', 'Quill, Mara', 'Mara J. Quill', 'Q'], 'names[3]', 'invalid_value'],
    ],
    accepted: [
      ['Mara Quill'],
      inventedNames(50),
      ['Qu'],
      ['Q7'],
      ['x'.repeat(100)],
      ['Mara Quill', 'Mara J. Quill', 'Quill, Mara'],
      // A letter outside ASCII is a letter.
      ['Øy'],
      // 2 and 100 code points (4 and 200 UTF-16 units).
      ['\u{10400}\u{10400}'],
      ['\u{10400}'.repeat(100)],
    ],
  };

  for (const [value, path, code] of rule.rejected) {
    it(`rejects ${describeValue(value)} with ${code} at ${path}`, () => {
      expectRejected(subjectWith({ names: value }), [{ path, code }]);
    });
  }
  for (const value of rule.accepted) {
    it(`accepts ${describeValue(value)}`, () => {
      expect(decodeSubjectSuccess(subjectWith({ names: value })).names).toEqual(value);
    });
  }

  // Lengths are measured after cleaning, and the decoded value holds the cleaned form.
  const acceptedAfterCleaning: ReadonlyArray<readonly [string, string, string]> = [
    ['100 letters with surrounding whitespace', `  ${'x'.repeat(100)} \n`, 'x'.repeat(100)],
    ['two letters with a zero-width character between them', 'Q\u{200B}u', 'Qu'],
    ['a name broken over two lines', 'Mara\nQuill', 'Mara Quill'],
  ];
  for (const [name, value, cleaned] of acceptedAfterCleaning) {
    it(`accepts ${name}, keeping the cleaned form`, () => {
      expect(decodeSubjectSuccess(subjectWith({ names: [value] })).names).toEqual([cleaned]);
    });
  }
});

describe('role_titles (criterion 1)', () => {
  // 0 to 20 objects.
  const listRule: Rule = {
    rejected: [
      [OMIT, 'role_titles', 'missing'],
      [{}, 'role_titles', 'wrong_type'],
      ['the Harbormaster', 'role_titles', 'wrong_type'],
      [null, 'role_titles', 'wrong_type'],
      [inventedTitles(21), 'role_titles', 'invalid_value'],
      // An out-of-range count is the only issue reported for role_titles.
      [[...inventedTitles(20), 'the Quay Warden'], 'role_titles', 'invalid_value'],
      [badTitles(21), 'role_titles', 'invalid_value'],
      [[TITLE_0, 'the Quay Warden'], 'role_titles[1]', 'wrong_type'],
      [[TITLE_0, null], 'role_titles[1]', 'wrong_type'],
      [[TITLE_0, [TITLE_1]], 'role_titles[1]', 'wrong_type'],
    ],
    accepted: [[], inventedTitles(20), [{ title: 'the Harbormaster' }]],
  };

  for (const [value, path, code] of listRule.rejected) {
    it(`rejects ${describeValue(value)} with ${code} at ${path}`, () => {
      expectRejected(subjectWith({ role_titles: value }), [{ path, code }]);
    });
  }
  for (const value of listRule.accepted) {
    it(`accepts ${describeValue(value)}`, () => {
      expect(decodeSubjectSuccess(subjectWith({ role_titles: value })).roleTitles).toEqual(value);
    });
  }

  // `title` follows the same rule as a name.
  const titleRule: Rule = {
    rejected: [
      [OMIT, 'role_titles[1].title', 'missing'],
      [7, 'role_titles[1].title', 'wrong_type'],
      [null, 'role_titles[1].title', 'wrong_type'],
      [['the Quay Warden'], 'role_titles[1].title', 'wrong_type'],
      ['', 'role_titles[1].title', 'invalid_value'],
      ['W', 'role_titles[1].title', 'invalid_value'],
      [' W\t', 'role_titles[1].title', 'invalid_value'],
      ['W\u{200B}', 'role_titles[1].title', 'invalid_value'],
      ['x'.repeat(101), 'role_titles[1].title', 'invalid_value'],
      ['12', 'role_titles[1].title', 'invalid_value'],
      ['— 3 —', 'role_titles[1].title', 'invalid_value'],
      ['\u{10400}', 'role_titles[1].title', 'invalid_value'],
      ['\u{10400}'.repeat(101), 'role_titles[1].title', 'invalid_value'],
    ],
    accepted: ['Wa', 'x'.repeat(100), 'the Quay Warden', 'W2', '\u{10400}'.repeat(100)],
  };

  for (const [value, path, code] of titleRule.rejected) {
    it(`rejects the title ${describeValue(value)} with ${code} at ${path}`, () => {
      expectRejected(subjectWith({}, { title: value }), [{ path, code }]);
    });
  }
  for (const value of titleRule.accepted) {
    it(`accepts the title ${describeValue(value)}`, () => {
      const decoded = decodeSubjectSuccess(subjectWith({}, { title: value }));
      expect(decoded.roleTitles[1]?.title).toEqual(value);
    });
  }

  // `from` and `until`: optional real YYYY-MM-DD dates. The other end of TITLE_1's range is
  // 2025-01-01 to 2026-06-30, so the accepted values below keep the range in order.
  const malformedDates: ReadonlyArray<readonly [unknown, ConfigIssueCode]> = [
    [20250105, 'wrong_type'],
    [null, 'wrong_type'],
    [{ year: 2025 }, 'wrong_type'],
    ['', 'invalid_date'],
    ['2025-02-30', 'invalid_date'],
    ['2025-02-29', 'invalid_date'],
    ['2025-04-31', 'invalid_date'],
    ['2025-13-01', 'invalid_date'],
    ['2025-00-10', 'invalid_date'],
    ['2025-01-00', 'invalid_date'],
    ['2025-1-5', 'invalid_date'],
    ['25-01-05', 'invalid_date'],
    ['2025/01/05', 'invalid_date'],
    ['2025-01-05T00:00:00Z', 'invalid_date'],
    [' 2025-01-05', 'invalid_date'],
  ];
  type DateField = readonly [key: 'from' | 'until', accepted: ReadonlyArray<string>];
  const dateFields: ReadonlyArray<DateField> = [
    ['from', ['2024-02-29', '2025-01-01', '2026-06-30']],
    ['until', ['2025-01-01', '2026-12-31', '2028-02-29']],
  ];
  for (const [key, accepted] of dateFields) {
    describe(key, () => {
      for (const [value, code] of malformedDates) {
        it(`rejects ${describeValue(value)} as ${code}`, () => {
          expectRejected(subjectWith({}, { [key]: value }), [
            { path: `role_titles[1].${key}`, code },
          ]);
        });
      }
      for (const value of accepted) {
        it(`accepts ${value}`, () => {
          const decoded = decodeSubjectSuccess(subjectWith({}, { [key]: value }));
          expect(decoded.roleTitles[1]?.[key]).toBe(value);
        });
      }
      it(`treats an absent ${key} as absent in the decoded title`, () => {
        const decoded = decodeSubjectSuccess(subjectWith({}, { [key]: OMIT }));
        expect(decoded.roleTitles[1]).toBeDefined();
        expect(decoded.roleTitles[1]).not.toHaveProperty(key);
      });
    });
  }

  it('decodes a title with neither date to an object holding only the title', () => {
    const decoded = decodeSubjectSuccess(subjectWith({}, { from: OMIT, until: OMIT }));
    expect(decoded.roleTitles[1]).toEqual({ title: 'the Quay Warden' });
    expect(Object.keys(decoded.roleTitles[1] ?? {})).toEqual(['title']);
  });

  describe('date range', () => {
    it('reports from after until on from', () => {
      expectRejected(subjectWith({}, { from: '2026-07-01', until: '2026-06-30' }), [
        { path: 'role_titles[1].from', code: 'date_range_reversed' },
      ]);
    });

    it('compares across a year boundary', () => {
      expectRejected(subjectWith({}, { from: '2026-01-01', until: '2025-12-31' }), [
        { path: 'role_titles[1].from', code: 'date_range_reversed' },
      ]);
    });

    it('accepts a one-day range', () => {
      const decoded = decodeSubjectSuccess(
        subjectWith({}, { from: '2026-06-30', until: '2026-06-30' }),
      );
      expect(decoded.roleTitles[1]).toEqual({
        title: 'the Quay Warden',
        from: '2026-06-30',
        until: '2026-06-30',
      });
    });

    it('accepts consecutive days', () => {
      const decoded = decodeSubjectSuccess(
        subjectWith({}, { from: '2026-06-30', until: '2026-07-01' }),
      );
      expect(decoded.roleTitles[1]?.until).toBe('2026-07-01');
    });
  });

  describe('unknown keys in a role title', () => {
    it('rejects a misspelled until instead of reading it as no end date', () => {
      expectRejected(subjectWith({}, { until: OMIT, untill: '2026-06-30' }), [
        { path: 'role_titles[1].<unknown>', code: 'unknown_key' },
      ]);
    });

    it('reports two unknown keys in one title as one issue', () => {
      expectRejected(subjectWith({}, { remark: 'invented', valid_to: '2026-06-30' }), [
        { path: 'role_titles[1].<unknown>', code: 'unknown_key' },
      ]);
    });

    it('accepts the same title with the key spelled correctly', () => {
      const decoded = decodeSubjectSuccess(subjectWith({}, { until: '2026-06-30' }));
      expect(decoded.roleTitles[1]?.until).toBe('2026-06-30');
    });
  });
});

describe('arrays with a hole (criterion 1)', () => {
  // A hole can only come from input that is not parsed JSON. [description, key, the values
  // around the hole, index of the hole]. The neighbours without the hole are accepted below.
  const holes: ReadonlyArray<readonly [string, string, ReadonlyArray<unknown>, number]> = [
    ['between two names', 'names', ['Mara Quill', 'Quill, Mara'], 1],
    ['as the only name', 'names', [], 0],
    ['after the last name', 'names', ['Mara Quill'], 1],
    ['between two titles', 'role_titles', [TITLE_0, TITLE_1], 1],
    ['as the only title', 'role_titles', [], 0],
  ];
  for (const [description, key, values, index] of holes) {
    const path = `${key}[${String(index)}]`;
    it(`reports a hole ${description} as wrong_type at ${path}`, () => {
      const value = withHoleAt(values, index);
      expect(value).toHaveLength(values.length + 1);
      expect(Object.hasOwn(value, index)).toBe(false);
      expectRejected(subjectWith({ [key]: value }), [{ path, code: 'wrong_type' }]);
    });
  }

  it('accepts the same names and titles without the holes', () => {
    const decoded = decodeSubjectSuccess(
      subjectWith({ names: ['Mara Quill', 'Quill, Mara'], role_titles: [TITLE_0, TITLE_1] }),
    );
    expect(decoded.names).toEqual(['Mara Quill', 'Quill, Mara']);
    expect(decoded.roleTitles).toHaveLength(2);
  });
});

describe('excerpt_chars (criterion 1)', () => {
  const rejected: ReadonlyArray<readonly [unknown, ConfigIssueCode]> = [
    [OMIT, 'missing'],
    ['280', 'wrong_type'],
    [null, 'wrong_type'],
    [[280], 'wrong_type'],
    [true, 'wrong_type'],
    [119, 'invalid_value'],
    [1001, 'invalid_value'],
    [0, 'invalid_value'],
    [-280, 'invalid_value'],
    [280.5, 'invalid_value'],
    [119.9, 'invalid_value'],
  ];
  for (const [value, code] of rejected) {
    it(`rejects ${describeValue(value)} as ${code}`, () => {
      expectRejected(subjectWith({ excerpt_chars: value }), [{ path: 'excerpt_chars', code }]);
    });
  }
  for (const value of [120, 121, 280, 999, 1000]) {
    it(`accepts ${String(value)}`, () => {
      expect(decodeSubjectSuccess(subjectWith({ excerpt_chars: value })).excerptChars).toBe(value);
    });
  }
});

describe('unknown top-level keys (criterion 1)', () => {
  it('rejects an extra key, reporting its name as <unknown>', () => {
    expectRejected(subjectWith({ notes_field: 'invented' }), [
      { path: '<unknown>', code: 'unknown_key' },
    ]);
  });

  it('reports two extra keys as one issue', () => {
    expectRejected(subjectWith({ notes_field: 'invented', colour: 'teal' }), [
      { path: '<unknown>', code: 'unknown_key' },
    ]);
  });

  it('rejects a misspelled required key and reports the real one as missing', () => {
    expectRejected(subjectWith({ excerpt_chars: OMIT, excerpt_char: 280 }), [
      { path: '<unknown>', code: 'unknown_key' },
      { path: 'excerpt_chars', code: 'missing' },
    ]);
  });

  it('rejects the camelCase spelling of role_titles', () => {
    expectRejected(subjectWith({ role_titles: OMIT, roleTitles: [] }), [
      { path: '<unknown>', code: 'unknown_key' },
      { path: 'role_titles', code: 'missing' },
    ]);
  });

  it('accepts the same file with the keys spelled correctly', () => {
    expect(decodeSubjectSuccess(subjectWith()).excerptChars).toBe(280);
  });
});

describe('several defects at once', () => {
  // Each defect in the fixture is independent; the list is sorted by path, then code, in
  // plain string order ('<' sorts before 'e', 'e' before 'n', 'n' before 'r', and in
  // role_titles[1] '<unknown>' before 'until').
  const expected: ReadonlyArray<ConfigIssue> = [
    { path: '<unknown>', code: 'unknown_key' },
    { path: 'excerpt_chars', code: 'invalid_value' },
    { path: 'names[0]', code: 'invalid_value' },
    { path: 'names[1]', code: 'wrong_type' },
    { path: 'role_titles[0].from', code: 'date_range_reversed' },
    { path: 'role_titles[1].<unknown>', code: 'unknown_key' },
    { path: 'role_titles[1].until', code: 'invalid_date' },
  ];

  it('reports every defect in the fixture, sorted by path then code', () => {
    const input = readJson(fixtureUrl('several-defects.json'));
    const error = decodeSubjectFailure(input);
    expectWellFormedSubjectError(error);
    expect(error.issues).toEqual(expected);
    expect(subjectEchoedFragments(input, error)).toEqual([]);
  });

  it('sorts names[10] before names[2], by plain string comparison', () => {
    const names = [...inventedNames(11)];
    names[2] = '17';
    names[10] = '17';
    expectRejected(subjectWith({ names }), [
      { path: 'names[10]', code: 'invalid_value' },
      { path: 'names[2]', code: 'invalid_value' },
    ]);
  });

  it('reports three broken top-level keys together', () => {
    expectRejected({ names: 'Mara Quill', role_titles: {}, excerpt_chars: 7 }, [
      { path: 'excerpt_chars', code: 'invalid_value' },
      { path: 'names', code: 'wrong_type' },
      { path: 'role_titles', code: 'wrong_type' },
    ]);
  });
});

describe('no failure repeats an input value (criterion 1)', () => {
  // Invented values, long enough that an echo would be found.
  it('does not repeat a rejected name', () => {
    const planted = `Quillfeather Ostrander ${'x'.repeat(90)}`;
    const error = decodeSubjectFailure(subjectWith({ names: ['Mara Quill', planted] }));
    expect(error.issues).toEqual([{ path: 'names[1]', code: 'invalid_value' }]);
    expectNoEcho(error, [planted, 'Quillfeather', 'Mara Quill']);
  });

  it('does not repeat the valid names next to a rejected one', () => {
    const error = decodeSubjectFailure(subjectWith({ names: ['Mara Quill', 'Quill, Mara', 9] }));
    expect(error.issues).toEqual([{ path: 'names[2]', code: 'wrong_type' }]);
    expectNoEcho(error, ['Mara Quill', 'Quill, Mara']);
  });

  it('does not repeat a rejected title or the dates around it', () => {
    const error = decodeSubjectFailure(
      subjectWith({}, { title: '1234567 — 890', from: '2026-07-01', until: '2026-06-30' }),
    );
    expect(error.issues).toEqual([
      { path: 'role_titles[1].from', code: 'date_range_reversed' },
      { path: 'role_titles[1].title', code: 'invalid_value' },
    ]);
    expectNoEcho(error, ['1234567 — 890', '2026-07-01', '2026-06-30', 'the Harbormaster']);
  });

  it('does not repeat a malformed date', () => {
    const error = decodeSubjectFailure(subjectWith({}, { until: '2025-02-30' }));
    expect(error.issues).toEqual([{ path: 'role_titles[1].until', code: 'invalid_date' }]);
    expectNoEcho(error, ['2025-02-30']);
  });

  it('does not repeat a value pasted into an unknown top-level key', () => {
    const value = inventToken(501);
    const error = decodeSubjectFailure(subjectWith({ pasted_value: value }));
    expect(error.issues).toEqual([{ path: '<unknown>', code: 'unknown_key' }]);
    expectNoEcho(error, [value, 'pasted_value']);
  });

  it('does not repeat an unknown key whose name is a pasted credential', () => {
    const name = inventToken(502);
    const error = decodeSubjectFailure(subjectWith({}, { [name]: true }));
    expect(error.issues).toEqual([{ path: 'role_titles[1].<unknown>', code: 'unknown_key' }]);
    expectNoEcho(error, [name]);
  });
});
