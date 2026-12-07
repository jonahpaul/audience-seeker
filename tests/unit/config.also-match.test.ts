// Criterion 1 and rules 1 and 2 of docs/decisions/0014: `also_match` on a source (extends 0001).
// It is accepted only on a source whose authority is `permit`, of any adapter, and refused with
// `invalid_value` at `sources[i].also_match` on every other authority. It holds 1 to 20 terms;
// each term is cleaned and limited exactly as a subject name is (docs/decisions/0003: 2 to 100
// code points after cleaning, at least one letter), and a term that is empty after cleaning or
// repeated is refused. The decoded `alsoMatch` holds the cleaned terms in file order. Errors are
// a path and a code, never a term. Every term, host and name is invented; hosts are under .example.
//
// Not settled by the note: the path of an issue about one term. 0003 reports a bad name at
// `names[i]`, so a bad term may be reported at `sources[i].also_match[j]` or at the list itself;
// both are accepted here. Likewise the code of a repeated term may be `invalid_value` or
// `duplicate_id`. Everything else is pinned.
import { describe, expect, it } from '@effect/vitest';

import type { ConfigIssue, ConfigIssueCode } from '../../src/domain/config.js';
import {
  decodeFailure,
  decodeSuccess,
  echoedFragments,
  expectNoEcho,
  expectWellFormedConfigError,
  isRecord,
} from '../support/config-checks.js';

type Raw = Readonly<Record<string, unknown>>;

const FEED: Raw = {
  id: 'src-001',
  status: 'active',
  adapter: 'feed',
  url: 'https://news.brackenmoor.example/feed.xml',
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

/** One permit source of each adapter. */
const PERMIT_FEED: Raw = {
  id: 'src-201',
  status: 'active',
  adapter: 'feed',
  url: 'https://permits.brackenmoor.example/feed.xml',
  cadence_minutes: 60,
  authority: 'permit',
  role_titles_apply: false,
};

const PERMIT_JSON: Raw = {
  id: 'src-202',
  status: 'active',
  adapter: 'json-api',
  url: 'https://permits.brackenmoor.example/api/applications',
  cadence_minutes: 60,
  authority: 'permit',
  role_titles_apply: false,
  json: { items: 'data', key: 'id', title: 'title' },
};

const PERMIT_PAGE: Raw = {
  id: 'src-203',
  status: 'active',
  adapter: 'page',
  url: 'https://permits.brackenmoor.example/board/',
  cadence_minutes: 120,
  authority: 'permit',
  role_titles_apply: false,
  page: { container: 'table.board', item: 'tr.entry', title: 'td.title', link: 'a' },
};

const PERMIT_RENDERED: Raw = {
  id: 'src-204',
  status: 'active',
  adapter: 'rendered-page',
  url: 'https://permits.brackenmoor.example/list',
  cadence_minutes: 360,
  authority: 'permit',
  role_titles_apply: true,
  page: { container: 'table.list', item: 'tr.entry', title: 'td.title', link: 'a' },
  render: { wait_for: 'table.list tr.entry' },
};

const PERMIT_SOURCES: ReadonlyArray<readonly [string, Raw]> = [
  ['feed', PERMIT_FEED],
  ['json-api', PERMIT_JSON],
  ['page', PERMIT_PAGE],
  ['rendered-page', PERMIT_RENDERED],
];

const OTHER_AUTHORITIES: ReadonlyArray<string> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
];

const TERMS: ReadonlyArray<string> = ['lantern parade', 'Harbour Fête'];

/** A file with the feed source first and `source` second, so paths read sources[1]. */
const fileWith = (source: Raw, first: Raw = FEED): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [first, source],
});

/** The page permit source (or another) with `also_match` set to `value`. */
const withTerms = (value: unknown, source: Raw = PERMIT_PAGE): Raw => ({
  ...source,
  also_match: value,
});

/** The decoded `alsoMatch` of a source, read without relying on the Source type. */
const alsoMatchOf = (source: unknown): unknown =>
  isRecord(source) ? source['alsoMatch'] : undefined;

/** The decoded `alsoMatch` of sources[1] of a file that must decode. */
const decodedTerms = (value: unknown, source: Raw = PERMIT_PAGE): unknown =>
  alsoMatchOf(decodeSuccess(fileWith(withTerms(value, source))).sources[1]);

const issue = (path: string, code: ConfigIssueCode): ConfigIssue => ({ path, code });

/** Rejected with exactly these issues, in a well-formed error that repeats no input text. */
const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
  expect(echoedFragments(input, error)).toEqual([]);
};

/**
 * Rejected with exactly one issue about the term at `index`: at that term's path or at the list
 * (the note does not say which), with one of `codes`. The error repeats no input text.
 */
const expectTermRefused = (
  terms: ReadonlyArray<unknown>,
  index: number,
  codes: ReadonlyArray<ConfigIssueCode>,
): void => {
  const input = fileWith(withTerms(terms));
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toHaveLength(1);
  const [only] = error.issues;
  const paths = [`sources[1].also_match[${String(index)}]`, 'sources[1].also_match'];
  expect(paths).toContain(only?.path);
  expect(codes).toContain(only?.code);
  expect(echoedFragments(input, error)).toEqual([]);
};

/** n distinct invented terms. */
const inventedTerms = (n: number): ReadonlyArray<string> =>
  Array.from({ length: n }, (_, index) => `quay fair ${String(index)}`);

const INVISIBLE = /[^\p{L}\p{N}\p{P}\p{S} ]/gu;
const escapeChar = (c: string): string => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`;
const describeValue = (value: unknown): string => {
  const text: string | undefined = JSON.stringify(value);
  if (text === undefined) return typeof value;
  const shown = text.replace(INVISIBLE, escapeChar);
  return shown.length > 60 ? `${shown.slice(0, 40)}… (${String(text.length)} characters)` : shown;
};

describe('also_match is accepted on a permit source of any adapter (criterion 1, rule 1)', () => {
  for (const [adapter, source] of PERMIT_SOURCES) {
    it(`a ${adapter} permit source keeps its terms in file order`, () => {
      expect(decodedTerms(TERMS, source)).toEqual(['lantern parade', 'Harbour Fête']);
    });

    it(`a ${adapter} permit source without also_match has no alsoMatch field`, () => {
      const decoded = decodeSuccess(fileWith(source)).sources[1];
      expect(decoded).toBeDefined();
      expect(decoded).not.toHaveProperty('alsoMatch');
    });
  }

  it('leaves every other field of the source as it was', () => {
    const plain = decodeSuccess(fileWith(PERMIT_RENDERED)).sources[1];
    const withList = decodeSuccess(fileWith(withTerms(TERMS, PERMIT_RENDERED))).sources[1];
    expect(withList).toEqual({ ...plain, alsoMatch: ['lantern parade', 'Harbour Fête'] });
  });

  it('accepts also_match on a candidate and on a retired permit source', () => {
    for (const status of ['candidate', 'retired']) {
      expect(decodedTerms(TERMS, { ...PERMIT_PAGE, status }), status).toEqual([...TERMS]);
    }
  });

  it('keeps file order, not sorted order', () => {
    const terms = ['zinnia stall', 'Anchor run', 'market permit'];
    expect(decodedTerms(terms)).toEqual(terms);
  });

  it('gives each permit source its own terms', () => {
    const second = { ...PERMIT_FEED, id: 'src-205', also_match: ['slipway closure'] };
    const decoded = decodeSuccess({
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [FEED, withTerms(TERMS), second, PERMIT_JSON],
    });
    expect(decoded.sources[0]).not.toHaveProperty('alsoMatch');
    expect(alsoMatchOf(decoded.sources[1])).toEqual([...TERMS]);
    expect(alsoMatchOf(decoded.sources[2])).toEqual(['slipway closure']);
    expect(decoded.sources[3]).not.toHaveProperty('alsoMatch');
  });
});

describe('also_match is refused on every other authority (criterion 1, rule 1)', () => {
  for (const [adapter, source] of PERMIT_SOURCES) {
    for (const authority of OTHER_AUTHORITIES) {
      it(`a ${adapter} source of authority ${authority}: invalid_value at also_match`, () => {
        expectRejected(fileWith(withTerms(TERMS, { ...source, authority })), [
          issue('sources[1].also_match', 'invalid_value'),
        ]);
      });
    }
  }

  it('the same source with the permit authority is accepted', () => {
    expect(decodedTerms(TERMS, { ...PERMIT_PAGE, authority: 'permit' })).toEqual([...TERMS]);
  });

  it('reports the fault at sources[0] when that source comes first', () => {
    const news = { ...FEED, also_match: TERMS };
    expectRejected({ tick_minutes: 30, time_zone: 'Etc/UTC', sources: [news, PERMIT_PAGE] }, [
      issue('sources[0].also_match', 'invalid_value'),
    ]);
  });

  it('does not repeat the terms of a refused source', () => {
    const planted = ['PLANTEDtermwordone', 'Plantedtermwordtwo saltmarsh'];
    const wire = { ...PERMIT_PAGE, authority: 'wire' };
    const error = decodeFailure(fileWith(withTerms(planted, wire)));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue('sources[1].also_match', 'invalid_value')]);
    expectNoEcho(error, [...planted, 'PLANTEDterm', 'saltmarsh']);
  });
});

describe('the number of terms (criterion 1, rule 2)', () => {
  it('accepts one term', () => {
    expect(decodedTerms(['lantern parade'])).toEqual(['lantern parade']);
  });

  it('accepts twenty terms', () => {
    expect(decodedTerms(inventedTerms(20))).toEqual(inventedTerms(20));
  });

  it('refuses an empty list with invalid_value at also_match', () => {
    expectRejected(fileWith(withTerms([])), [issue('sources[1].also_match', 'invalid_value')]);
  });

  it('refuses twenty-one terms with invalid_value at also_match, the only issue', () => {
    expectRejected(fileWith(withTerms(inventedTerms(21))), [
      issue('sources[1].also_match', 'invalid_value'),
    ]);
  });

  for (const value of ['lantern parade', null, { 0: 'lantern parade' }, 7, true]) {
    it(`refuses ${describeValue(value)}, not a list, with wrong_type at also_match`, () => {
      expectRejected(fileWith(withTerms(value)), [issue('sources[1].also_match', 'wrong_type')]);
    });
  }
});

describe('each term is cleaned and limited as a subject name (criterion 1, rule 2)', () => {
  // The limits of 0003 for a name: 2 to 100 code points after cleaning, at least one letter.
  const accepted: ReadonlyArray<string> = [
    'Qu',
    'Q7',
    'x'.repeat(100),
    'Øy',
    // 2 and 100 code points outside the BMP (4 and 200 UTF-16 units).
    '\u{10400}\u{10400}',
    '\u{10400}'.repeat(100),
    'lantern parade',
    'Harbour Fête',
  ];
  for (const term of accepted) {
    it(`accepts ${describeValue(term)} as it is`, () => {
      expect(decodedTerms(['market permit', term])).toEqual(['market permit', term]);
    });
  }

  // [description, term as written, its cleaned form], each worked out by hand from 0003's steps.
  const cleaned: ReadonlyArray<readonly [string, string, string]> = [
    ['surrounding and repeated spaces', '  lantern   parade ', 'lantern parade'],
    ['a line break and a tab', 'lantern\n\tparade', 'lantern parade'],
    ['a zero-width space inside a word', 'lan\u{200B}tern parade', 'lantern parade'],
    ['a soft hyphen and a no-break space', 'lan\u{AD}tern\u{A0}parade', 'lantern parade'],
    ['full-width letters', 'Ｌａｎｔｅｒｎ\u{3000}Ｐａｒａｄｅ', 'Lantern Parade'],
    ['a letter and a combining accent', 'Harbour Fe\u{302}te', 'Harbour F\u{EA}te'],
    ['a direction override', '\u{202E}lantern\u{202C} parade', 'lantern parade'],
    ['100 letters with surrounding whitespace', `  ${'x'.repeat(100)} \n`, 'x'.repeat(100)],
    ['two letters with a zero-width character between them', 'Q\u{200B}u', 'Qu'],
  ];
  for (const [description, term, expected] of cleaned) {
    it(`keeps the cleaned form of a term with ${description}`, () => {
      expect(decodedTerms([term])).toEqual([expected]);
    });
  }

  it('keeps several cleaned terms in file order', () => {
    expect(decodedTerms([' slipway\nclosure ', 'Ｑｕａｙ fair', 'anchor run'])).toEqual([
      'slipway closure',
      'Quay fair',
      'anchor run',
    ]);
  });

  // Refused with invalid_value: empty, too short or too long after cleaning, or no letter.
  const invalid: ReadonlyArray<readonly [string, string]> = [
    ['empty', ''],
    ['only spaces', '   '],
    ['only white space of several kinds', ' \n\t\u{85}\u{3000} '],
    ['only zero-width characters', '\u{200B}\u{200D}'],
    ['one letter', 'Q'],
    ['one letter after cleaning', ' Q \n'],
    ['one letter and a zero-width space', 'Q\u{200B}'],
    ['one letter outside the BMP', '\u{10400}'],
    ['101 letters', 'x'.repeat(101)],
    ['101 letters outside the BMP', '\u{10400}'.repeat(101)],
    ['digits only', '42'],
    ['no letter', '-- 17 --'],
    ['emoji only', '🌊🐚'],
  ];
  for (const [description, term] of invalid) {
    it(`refuses a term that is ${description}: ${describeValue(term)}`, () => {
      expectTermRefused(['market permit', term], 1, ['invalid_value']);
    });
  }

  it('refuses a bad term in the first place too', () => {
    expectTermRefused(['', 'market permit'], 0, ['invalid_value']);
  });

  for (const value of [7, null, ['lantern parade'], { term: 'lantern parade' }, false]) {
    it(`refuses a term that is ${describeValue(value)}, not a string, with wrong_type`, () => {
      expectTermRefused(['market permit', value], 1, ['wrong_type']);
    });
  }
});

describe('a repeated term is refused (criterion 1, rule 2)', () => {
  // The note names no code for a repeat; it is reported on the later term or on the list.
  const REPEAT_CODES: ReadonlyArray<ConfigIssueCode> = ['invalid_value', 'duplicate_id'];

  it('the same term twice', () => {
    expectTermRefused(['lantern parade', 'lantern parade'], 1, REPEAT_CODES);
  });

  it('the same term twice, apart', () => {
    expectTermRefused(['lantern parade', 'market permit', 'lantern parade'], 2, REPEAT_CODES);
  });

  const afterCleaning: ReadonlyArray<readonly [string, string]> = [
    ['repeated spaces', 'lantern   parade'],
    ['surrounding white space', ' lantern parade\n'],
    ['a zero-width space', 'lantern\u{200B} parade'],
    ['a line break', 'lantern\nparade'],
    ['full-width letters', 'ｌａｎｔｅｒｎ ｐａｒａｄｅ'],
  ];
  for (const [description, repeat] of afterCleaning) {
    it(`a term repeated only after cleaning: ${description}`, () => {
      expectTermRefused(['lantern parade', repeat], 1, REPEAT_CODES);
    });
  }

  it('accepts two different terms where one contains the other', () => {
    expect(decodedTerms(['lantern parade', 'lantern'])).toEqual(['lantern parade', 'lantern']);
  });
});

describe('no issue repeats a term (criterion 1, rule 2)', () => {
  /** One issue, about the list or one of its terms. */
  const expectOneTermIssue = (
    terms: ReadonlyArray<unknown>,
    needles: ReadonlyArray<string>,
  ): void => {
    const error = decodeFailure(fileWith(withTerms(terms)));
    expectWellFormedConfigError(error);
    expect(error.issues).toHaveLength(1);
    expect(error.issues[0]?.path.startsWith('sources[1].also_match')).toBe(true);
    expectNoEcho(error, needles);
  };

  it('does not repeat a term that is too long', () => {
    const planted = `Plantedlongtermword ${'q'.repeat(100)}`;
    expectOneTermIssue(['Plantedgoodterm', planted], [planted, 'Plantedlongtermword']);
  });

  it('does not repeat a repeated term', () => {
    const planted = 'Plantedrepeatedterm';
    expectOneTermIssue([planted, `  ${planted} `], [planted]);
  });

  it('does not repeat the good terms beside a term that is not a string', () => {
    expectOneTermIssue(
      ['Plantedfirstterm', 9, 'Plantedthirdterm'],
      ['Plantedfirstterm', 'Plantedthirdterm'],
    );
  });

  it('reports a term fault beside other faults of the same source, sorted by path', () => {
    const source = { ...withTerms([]), cadence_minutes: 0, page: { container: '', item: 'tr' } };
    expectRejected(fileWith(source), [
      issue('sources[1].also_match', 'invalid_value'),
      issue('sources[1].cadence_minutes', 'invalid_value'),
      issue('sources[1].page.container', 'invalid_value'),
    ]);
  });

  it('refuses alsoMatch written in camelCase as an unknown key', () => {
    const source = { ...PERMIT_PAGE, alsoMatch: ['lantern parade'] };
    expectRejected(fileWith(source), [issue('sources[1].<unknown>', 'unknown_key')]);
  });
});
