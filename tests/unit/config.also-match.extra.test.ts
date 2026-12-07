// Cases of docs/decisions/0014 (configuration) that tests/unit/config.also-match.test.ts leaves
// open, from "Settled while the tests were written":
// - two terms that differ only in letter case are a repeat: invalid_value at the later term;
// - an issue about one term is at `sources[i].also_match[j]`, and every faulty term is reported;
// - the folding is the one matching uses, code point by code point: `ß` is not `ss`, so two
//   terms that differ only there are not a repeat (they match different texts);
// - a hole in the list is wrong_type at its own index, as for a subject name (0003);
// - on a source whose authority is missing or not a known value, the list is still checked as on
//   a permit source, and the source fails on the authority issue (pinned after the review).
// Every term and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';

import type { ConfigIssue } from '../../src/domain/config.js';
import { findSubject } from '../../src/domain/subject.js';
import {
  decodeFailure,
  decodeSuccess,
  echoedFragments,
  expectWellFormedConfigError,
  isRecord,
} from '../support/config-checks.js';

type Raw = Readonly<Record<string, unknown>>;

const PERMIT: Raw = {
  id: 'src-301',
  status: 'active',
  adapter: 'feed',
  url: 'https://permits.wrenhollow.example/feed.xml',
  cadence_minutes: 60,
  authority: 'permit',
  role_titles_apply: false,
};

const fileWith = (terms: unknown): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [{ ...PERMIT, also_match: terms }],
});

const expectRejected = (terms: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const input = fileWith(terms);
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
  expect(echoedFragments(input, error)).toEqual([]);
};

const decodedTerms = (terms: unknown): unknown => {
  const source = decodeSuccess(fileWith(terms)).sources[0];
  return isRecord(source) ? source['alsoMatch'] : undefined;
};

describe('a repeat in letter case only (0014, settled)', () => {
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ['lantern parade', 'Lantern PARADE'],
    ['LANTERN PARADE', 'lantern parade'],
    ['Harbour F\u{EA}te', 'HARBOUR F\u{CA}TE'],
    ['Harbour F\u{EA}te', 'harbour fe\u{302}te'],
  ];
  for (const [first, later] of pairs) {
    it(`${JSON.stringify(first)} then ${JSON.stringify(later)}: invalid_value at the later term`, () => {
      expectRejected([first, later], [{ path: 'sources[0].also_match[1]', code: 'invalid_value' }]);
    });
  }

  it('a repeat after another term is reported at its own index', () => {
    expectRejected(
      ['lantern parade', 'quay fair', 'LANTERN parade'],
      [{ path: 'sources[0].also_match[2]', code: 'invalid_value' }],
    );
  });

  it('an accent is not folded: a term without it is no repeat', () => {
    expect(decodedTerms(['Harbour F\u{EA}te', 'Harbour Fete'])).toEqual([
      'Harbour F\u{EA}te',
      'Harbour Fete',
    ]);
  });
});

describe('the folding is code point by code point, as in matching (0014, settled)', () => {
  it('ß and ss are different terms, since they match different texts', () => {
    const terms = ['stra\u{DF}e fair', 'strasse fair'];
    // Matching keeps them apart: each finds only its own spelling.
    const subject = { names: ['Mara Quill'], roleTitles: [], excerptChars: 280 };
    const only = (term: string, text: string): string | null =>
      findSubject(text, subject, { roleTitlesApply: false, referenceDate: null, keywords: [term] })
        ?.kind ?? null;
    expect(only(terms[0] ?? '', 'the strasse fair')).toBeNull();
    expect(only(terms[1] ?? '', 'the stra\u{DF}e fair')).toBeNull();
    // So decoding keeps both.
    expect(decodedTerms(terms)).toEqual(terms);
  });
});

describe('an issue about one term is at its index, and every one is reported (0014, settled)', () => {
  it('three faulty terms give three issues, sorted by path', () => {
    expectRejected(
      ['', 'lantern parade', 7, 'Q', 'quay fair'],
      [
        { path: 'sources[0].also_match[0]', code: 'invalid_value' },
        { path: 'sources[0].also_match[2]', code: 'wrong_type' },
        { path: 'sources[0].also_match[3]', code: 'invalid_value' },
      ],
    );
  });

  it('a hole in the list is wrong_type at its own index', () => {
    // The hole is made by lengthening the list, so that index 2 holds no element at all.
    const terms: unknown[] = ['lantern parade', 'quay fair'];
    terms.length = 3;
    expect(1 in terms).toBe(true);
    expect(2 in terms).toBe(false);
    expectRejected(terms, [{ path: 'sources[0].also_match[2]', code: 'wrong_type' }]);
  });
});

describe('a source whose authority is missing or unknown (0014, pinned after the review)', () => {
  /** The permit source with `authority` replaced (undefined: removed) and `terms` as also_match. */
  const fileOf = (authority: unknown, terms: unknown): Raw => {
    const { authority: _dropped, ...rest } = PERMIT;
    return {
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [{ ...rest, ...(authority === undefined ? {} : { authority }), also_match: terms }],
    };
  };

  const expectIssues = (input: Raw, issues: ReadonlyArray<ConfigIssue>): void => {
    const error = decodeFailure(input);
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual(issues);
    expect(echoedFragments(input, error)).toEqual([]);
  };

  const AUTHORITY_FAULTS: ReadonlyArray<readonly [string, unknown, ConfigIssue]> = [
    ['missing', undefined, { path: 'sources[0].authority', code: 'missing' }],
    ['unknown', 'harbour_board', { path: 'sources[0].authority', code: 'invalid_value' }],
    ['not a string', 7, { path: 'sources[0].authority', code: 'wrong_type' }],
  ];

  for (const [label, authority, authorityIssue] of AUTHORITY_FAULTS) {
    it(`${label}: a good list adds no issue; the source fails on the authority alone`, () => {
      expectIssues(fileOf(authority, ['lantern parade', 'quay fair']), [authorityIssue]);
    });

    it(`${label}: a faulty term is still reported at its index`, () => {
      expectIssues(fileOf(authority, ['lantern parade', '', 'LANTERN PARADE']), [
        { path: 'sources[0].also_match[1]', code: 'invalid_value' },
        { path: 'sources[0].also_match[2]', code: 'invalid_value' },
        authorityIssue,
      ]);
    });

    it(`${label}: a list out of range is still reported at the list`, () => {
      expectIssues(fileOf(authority, []), [
        { path: 'sources[0].also_match', code: 'invalid_value' },
        authorityIssue,
      ]);
    });
  }
});
