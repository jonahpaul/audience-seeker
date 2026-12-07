// Criterion 1 and rule 1 of docs/decisions/0016: `max_age_days` on a source (extends 0001; C18).
// The key is optional and allowed on a source of any adapter and any authority. Its value is a
// whole number from 1 to 3650: a value that is not a number is `wrong_type`, a number outside the
// range or with a fraction is `invalid_value`, both at `sources[i].max_age_days` (as for
// `cadence_minutes`). The decoded `maxAgeDays` holds the number; a source without the key decodes
// exactly as before. The example configuration gains `"max_age_days": 30` on its first source.
//
// Not settled by the note: the code for a number that is not finite (NaN, Infinity). JSON cannot
// hold one, so the path is pinned and the code may be either of the two the rule names.
//
// Every host is under .example; every name is invented.
import { readFileSync } from 'node:fs';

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
  id: 'src-wren',
  status: 'active',
  adapter: 'feed',
  url: 'https://notes.wrenhollow.example/feed.atom',
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

const JSON_MAPPING: Raw = {
  items: 'entries',
  key: 'id',
  title: 'title',
  published_at: 'published',
};

const JSON_API: Raw = {
  id: 'src-wren-json',
  status: 'active',
  adapter: 'json-api',
  url: 'https://notes.wrenhollow.example/api/entries',
  cadence_minutes: 60,
  authority: 'official_office',
  role_titles_apply: true,
  json: JSON_MAPPING,
};

const PAGE: Raw = {
  id: 'src-wren-page',
  status: 'active',
  adapter: 'page',
  url: 'https://club.wrenhollow.example/events/',
  cadence_minutes: 120,
  authority: 'organizer_first_party',
  role_titles_apply: false,
  page: { container: 'main .event-list', item: 'article.event', title: 'h3', link: 'a.more' },
};

const RENDERED: Raw = {
  id: 'src-wren-board',
  status: 'active',
  adapter: 'rendered-page',
  url: 'https://permits.wrenhollow.example/list',
  cadence_minutes: 360,
  authority: 'permit',
  role_titles_apply: true,
  page: { container: 'table.list', item: 'tr.entry', title: 'td.title', link: 'a' },
  render: { wait_for: 'table.list tr.entry' },
};

const ADAPTER_SOURCES: ReadonlyArray<readonly [string, Raw]> = [
  ['feed', FEED],
  ['json-api', JSON_API],
  ['page', PAGE],
  ['rendered-page', RENDERED],
];

const AUTHORITIES: ReadonlyArray<string> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
  'permit',
];

/** A first source that never carries the key, so the source under test is sources[1]. */
const FIRST: Raw = {
  id: 'src-first',
  status: 'active',
  adapter: 'feed',
  url: 'https://gazette.wrenhollow.example/rss.xml',
  cadence_minutes: 30,
  authority: 'wire',
  role_titles_apply: false,
};

const fileWith = (source: Raw, first: Raw = FIRST): Raw => ({
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [first, source],
});

/** `source` with `max_age_days` set to `value`. */
const withLimit = (value: unknown, source: Raw = FEED): Raw => ({
  ...source,
  max_age_days: value,
});

/** The decoded maxAgeDays of a source, read without relying on the Source type. */
const maxAgeOf = (source: unknown): unknown =>
  isRecord(source) ? source['maxAgeDays'] : undefined;

/** The decoded maxAgeDays of sources[1] of a file that must decode. */
const decodedLimit = (value: unknown, source: Raw = FEED): unknown =>
  maxAgeOf(decodeSuccess(fileWith(withLimit(value, source))).sources[1]);

const issue = (path: string, code: ConfigIssueCode): ConfigIssue => ({ path, code });

const PATH = 'sources[1].max_age_days';

const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
  expect(echoedFragments(input, error)).toEqual([]);
};

const show = (value: unknown): string => {
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
  return JSON.stringify(value) ?? typeof value;
};

// ---------------------------------------------------------------------------------------
// Accepted.
// ---------------------------------------------------------------------------------------

describe('max_age_days is accepted on a source of any adapter (criterion 1, rule 1)', () => {
  for (const [adapter, source] of ADAPTER_SOURCES) {
    it(`a ${adapter} source keeps the number as maxAgeDays`, () => {
      expect(decodedLimit(30, source)).toBe(30);
    });

    it(`a ${adapter} source without the key has no maxAgeDays field`, () => {
      const decoded = decodeSuccess(fileWith(source)).sources[1];
      expect(decoded).toBeDefined();
      expect(decoded).not.toHaveProperty('maxAgeDays');
    });

    it(`a ${adapter} source with the key differs from one without only by maxAgeDays`, () => {
      const plain = decodeSuccess(fileWith(source)).sources[1];
      const limited = decodeSuccess(fileWith(withLimit(7, source))).sources[1];
      expect(limited).toEqual({ ...plain, maxAgeDays: 7 });
      expect(Object.keys(limited ?? {}).sort()).toEqual(
        [...Object.keys(plain ?? {}), 'maxAgeDays'].sort(),
      );
    });
  }

  for (const authority of AUTHORITIES) {
    it(`a source of authority ${authority} accepts it`, () => {
      expect(decodedLimit(14, { ...FEED, authority })).toBe(14);
    });
  }

  it('is accepted on a candidate and on a retired source', () => {
    for (const status of ['candidate', 'retired']) {
      expect(decodedLimit(30, { ...FEED, status }), status).toBe(30);
    }
  });

  it('gives each source its own limit, and none to a source without the key', () => {
    const decoded = decodeSuccess({
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [withLimit(1, FIRST), FEED, withLimit(3650, JSON_API), withLimit(30, PAGE)],
    });
    expect(decoded.sources.map(maxAgeOf)).toEqual([1, undefined, 3650, 30]);
    expect(decoded.sources[1]).not.toHaveProperty('maxAgeDays');
  });

  it('keeps the snake_case key out of the decoded source', () => {
    const source = decodeSuccess(fileWith(withLimit(30))).sources[1];
    expect(isRecord(source) ? Object.keys(source) : []).not.toContain('max_age_days');
  });

  for (const value of [1, 2, 30, 365, 3649, 3650]) {
    it(`accepts ${show(value)}`, () => {
      expect(decodedLimit(value)).toBe(value);
    });
  }

  it('accepts whole numbers however JSON writes them', () => {
    const parsed: unknown = JSON.parse('{"a": 30.0, "b": 3.65e3, "c": 1E0}');
    if (!isRecord(parsed)) throw new Error('bad literal');
    expect(decodedLimit(parsed['a'])).toBe(30);
    expect(decodedLimit(parsed['b'])).toBe(3650);
    expect(decodedLimit(parsed['c'])).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------
// Refused.
// ---------------------------------------------------------------------------------------

describe('max_age_days is refused with the fixed path and code (criterion 1, rule 1)', () => {
  const outOfRange: ReadonlyArray<number> = [
    0,
    -0,
    -1,
    -30,
    3651,
    10_000,
    1e21,
    Number.MAX_SAFE_INTEGER,
    -Number.MAX_SAFE_INTEGER,
  ];
  for (const value of outOfRange) {
    it(`${show(value)}, outside 1 to 3650, is invalid_value`, () => {
      expectRejected(fileWith(withLimit(value)), [issue(PATH, 'invalid_value')]);
    });
  }

  const fractions: ReadonlyArray<number> = [0.5, 1.5, 29.9, 30.000001, 3649.5, 3650.5, 0.0001];
  for (const value of fractions) {
    it(`${show(value)}, with a fraction, is invalid_value`, () => {
      expectRejected(fileWith(withLimit(value)), [issue(PATH, 'invalid_value')]);
    });
  }

  const notNumbers: ReadonlyArray<unknown> = [
    '30',
    '',
    '30 days',
    null,
    true,
    false,
    [30],
    [],
    { days: 30 },
    {},
  ];
  for (const value of notNumbers) {
    it(`${show(value)}, not a number, is wrong_type`, () => {
      expectRejected(fileWith(withLimit(value)), [issue(PATH, 'wrong_type')]);
    });
  }

  // Not JSON values; the decoder takes unknown input. Only the path is pinned (see the header).
  const notFinite: ReadonlyArray<number> = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const value of notFinite) {
    it(`${show(value)} is refused at max_age_days, one issue`, () => {
      const error = decodeFailure(fileWith(withLimit(value)));
      expectWellFormedConfigError(error);
      expect(error.issues).toHaveLength(1);
      expect(error.issues[0]?.path).toBe(PATH);
      expect(['invalid_value', 'wrong_type']).toContain(error.issues[0]?.code);
    });
  }

  for (const [adapter, source] of ADAPTER_SOURCES) {
    it(`on a ${adapter} source the same limits apply`, () => {
      expectRejected(fileWith(withLimit(0, source)), [issue(PATH, 'invalid_value')]);
      expectRejected(fileWith(withLimit(3651, source)), [issue(PATH, 'invalid_value')]);
      expectRejected(fileWith(withLimit(2.5, source)), [issue(PATH, 'invalid_value')]);
      expectRejected(fileWith(withLimit('30', source)), [issue(PATH, 'wrong_type')]);
    });
  }

  it('reports the fault at sources[0] when that source comes first', () => {
    expectRejected({ tick_minutes: 30, time_zone: 'Etc/UTC', sources: [withLimit(0), FIRST] }, [
      issue('sources[0].max_age_days', 'invalid_value'),
    ]);
  });

  it('reports it beside other faults of the same source, sorted by path', () => {
    const source = { ...withLimit(4000), cadence_minutes: 0, status: 'paused' };
    expectRejected(fileWith(source), [
      issue('sources[1].cadence_minutes', 'invalid_value'),
      issue(PATH, 'invalid_value'),
      issue('sources[1].status', 'invalid_value'),
    ]);
  });

  it('reports a fault in each of two sources', () => {
    expectRejected(
      { tick_minutes: 30, time_zone: 'Etc/UTC', sources: [withLimit(null, FIRST), withLimit(0)] },
      [issue('sources[0].max_age_days', 'wrong_type'), issue(PATH, 'invalid_value')],
    );
  });

  it('refuses maxAgeDays written in camelCase as an unknown key', () => {
    expectRejected(fileWith({ ...FEED, maxAgeDays: 30 }), [
      issue('sources[1].<unknown>', 'unknown_key'),
    ]);
  });

  it('refuses a misspelled key as an unknown key, not as no limit', () => {
    expectRejected(fileWith({ ...FEED, max_age: 30 }), [
      issue('sources[1].<unknown>', 'unknown_key'),
    ]);
    expectRejected(fileWith({ ...FEED, max_age_day: 30 }), [
      issue('sources[1].<unknown>', 'unknown_key'),
    ]);
  });

  it('is not a key of the json, page or render object', () => {
    const json = { ...JSON_MAPPING, max_age_days: 30 };
    expectRejected(fileWith({ ...JSON_API, json }), [
      issue('sources[1].json.<unknown>', 'unknown_key'),
    ]);
  });

  it('does not repeat a refused text value in the error', () => {
    const planted = 'PLANTEDagelimitwords thirty';
    const error = decodeFailure(fileWith(withLimit(planted)));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual([issue(PATH, 'wrong_type')]);
    expectNoEcho(error, [planted, 'PLANTEDagelimit']);
  });
});

// ---------------------------------------------------------------------------------------
// The example configuration.
// ---------------------------------------------------------------------------------------

describe('the example configuration (criterion 1)', () => {
  const exampleUrl = new URL('../../config/sources.example.json', import.meta.url);
  const exampleText = (): unknown => JSON.parse(readFileSync(exampleUrl, 'utf8'));

  it('names "max_age_days": 30 on its first source, src-001, in the file itself', () => {
    const file = exampleText();
    if (!isRecord(file) || !Array.isArray(file['sources'])) throw new Error('bad example');
    const sources: ReadonlyArray<unknown> = file['sources'];
    const first = sources[0];
    expect(isRecord(first) ? first['id'] : undefined).toBe('src-001');
    expect(isRecord(first) ? first['max_age_days'] : undefined).toBe(30);
  });

  it('decodes, with maxAgeDays 30 on src-001 and on no other source', () => {
    const decoded = decodeSuccess(exampleText());
    expect(decoded.sources[0]?.id).toBe('src-001');
    expect(maxAgeOf(decoded.sources[0])).toBe(30);
    for (const source of decoded.sources.slice(1)) {
      expect(source, source.id).not.toHaveProperty('maxAgeDays');
    }
  });
});
