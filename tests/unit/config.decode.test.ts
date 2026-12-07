// Criteria 1 to 4 of docs/decisions/0001: decoding the sources file (C01, C23).
// Every host is under .example; every name is invented. Credential-shaped values are
// assembled at run time by inventToken, so this file holds none.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import type {
  ConfigIssue,
  ConfigIssueCode,
  Source,
  SourceId,
  SourcesConfig,
} from '../../src/domain/config.js';
import {
  asSourceId,
  decodeFailure,
  decodeSuccess,
  expectNoEcho,
  expectWellFormedConfigError,
  inventToken,
} from '../support/config-checks.js';

const OMIT = Symbol('omit');
type Patch = Readonly<Record<string, unknown>>;

/** A copy of `base` with the patch applied; a patch value of OMIT removes the key. */
const applyPatch = (base: Patch, patch: Patch): Record<string, unknown> =>
  Object.fromEntries([
    ...Object.entries(base).filter(([key]) => !Object.hasOwn(patch, key)),
    ...Object.entries(patch).filter(([, value]) => value !== OMIT),
  ]);

const label = (value: unknown): string =>
  value === OMIT ? 'absent' : typeof value === 'number' ? String(value) : JSON.stringify(value);

const SOURCE_0: Patch = {
  id: 'src-a1',
  status: 'active',
  adapter: 'feed',
  url: 'https://bulletin.lakemoor.example/feed.xml',
  cadence_minutes: 30,
  authority: 'major_news',
  role_titles_apply: false,
};

// A json-api source carries a json object (docs/decisions/0008); this is the smallest valid one.
const SOURCE_1: Patch = {
  id: 'src-b2',
  status: 'candidate',
  adapter: 'json-api',
  url: 'https://desk.lakemoor.example/api/items',
  cadence_minutes: 60,
  authority: 'organizer_first_party',
  role_titles_apply: true,
  json: { items: '', key: 'id', title: 'title' },
};

/** A valid file with two sources; the patch applies to the second, so paths read sources[1]. */
const configWith = (sourcePatch: Patch = {}, topPatch: Patch = {}): Record<string, unknown> =>
  applyPatch(
    {
      tick_minutes: 30,
      time_zone: 'Etc/UTC',
      sources: [SOURCE_0, applyPatch(SOURCE_1, sourcePatch)],
    },
    topPatch,
  );

const expectRejected = (input: unknown, issues: ReadonlyArray<ConfigIssue>): void => {
  const error = decodeFailure(input);
  expectWellFormedConfigError(error);
  expect(error.issues).toEqual(issues);
};

const exampleUrl = new URL('../../config/sources.example.json', import.meta.url);
const severalDefectsUrl = new URL('../fixtures/config/several-defects.json', import.meta.url);
const readJson = (url: URL): unknown => JSON.parse(readFileSync(url, 'utf8'));

// The decoded json object of the example's json-api source (docs/decisions/0008). It is spread
// into the expected source so this file compiles before Source gains its json field.
const EXAMPLE_JSON = {
  json: {
    items: '',
    key: 'id',
    url: 'link',
    title: 'title.rendered',
    text: 'content.rendered',
    publishedAt: 'date_gmt',
    publishedAtIsUtc: true,
  },
};

// The decoded json object of the example's paged json-api source (docs/decisions/0010), spread
// in the same way so this file compiles before JsonMapping gains next and maxPages.
const EXAMPLE_PAGED_JSON = {
  json: {
    items: 'data',
    key: 'id',
    url: 'page_url',
    title: 'title',
    text: 'description',
    next: 'next',
    maxPages: 60,
    publishedAtIsUtc: false,
  },
};

// The decoded page object of the example's page source (docs/decisions/0011), spread in the
// same way so this file compiles before Source gains its page field.
const EXAMPLE_PAGE = {
  page: {
    container: 'main .event-list',
    item: 'article.event',
    title: 'h3',
    link: 'a.more',
  },
};

// docs/decisions/0015, rule 2: credential_env comes only together with credential_param, so the
// example's src-002 names the parameter too. Spread so this file compiles before Source gains
// credentialParam.
const EXAMPLE_CREDENTIAL = { credentialEnv: 'OFFICE_API_TOKEN', credentialParam: 'apikey' };

// The decoded page and render objects of the example's rendered-page source (docs/decisions/0013),
// spread in the same way so this file compiles before Source gains its render field.
const EXAMPLE_RENDERED = {
  page: { container: 'table.list', item: 'tr.entry', title: 'td.title', link: 'a' },
  render: { waitFor: 'table.list tr.entry' },
};

// docs/decisions/0016: the example's feed source src-001 carries "max_age_days": 30. Spread in
// the same way so this file compiles before Source gains maxAgeDays.
const EXAMPLE_MAX_AGE = { maxAgeDays: 30 };

describe('the example file (criterion 1)', () => {
  const expected: SourcesConfig = {
    tickMinutes: 30,
    timeZone: 'Etc/UTC',
    sources: [
      {
        id: asSourceId('src-001'),
        status: 'active',
        adapter: 'feed',
        url: 'https://news.harborvale.example/feed.xml',
        cadenceMinutes: 30,
        authority: 'major_news',
        roleTitlesApply: false,
        ...EXAMPLE_MAX_AGE,
      },
      {
        id: asSourceId('src-002'),
        status: 'active',
        adapter: 'json-api',
        url: 'https://office.harborvale.example/api/posts',
        cadenceMinutes: 60,
        authority: 'official_office',
        roleTitlesApply: true,
        activeFrom: '2026-01-01',
        activeUntil: '2026-06-30',
        ...EXAMPLE_CREDENTIAL,
        ...EXAMPLE_JSON,
      },
      {
        id: asSourceId('src-003'),
        status: 'candidate',
        adapter: 'feed',
        url: 'https://club.harborvale.example/events.atom',
        cadenceMinutes: 1440,
        authority: 'organizer_first_party',
        roleTitlesApply: false,
      },
      {
        id: asSourceId('src-004'),
        status: 'active',
        adapter: 'json-api',
        url: 'https://listings.harborvale.example/api/events?per_page=100',
        cadenceMinutes: 1440,
        authority: 'organizer_first_party',
        roleTitlesApply: false,
        ...EXAMPLE_PAGED_JSON,
      },
      {
        id: asSourceId('src-005'),
        status: 'active',
        adapter: 'page',
        url: 'https://club.harborvale.example/events/',
        cadenceMinutes: 120,
        authority: 'organizer_first_party',
        roleTitlesApply: false,
        ...EXAMPLE_PAGE,
      },
      // The note's example source, added to the example file by docs/decisions/0013.
      {
        id: asSourceId('src-006'),
        status: 'active',
        adapter: 'rendered-page',
        url: 'https://permits.harborvale.example/list',
        cadenceMinutes: 360,
        authority: 'permit',
        roleTitlesApply: true,
        ...EXAMPLE_RENDERED,
        alsoMatch: ['Lantern Parade', 'Harbour Regatta'], // also_match since docs/decisions/0014.
      },
    ],
  };

  it('decodes to the hand-written value, field by field', () => {
    const decoded = decodeSuccess(readJson(exampleUrl));
    expect(decoded).toEqual(expected);
  });

  it('leaves optional fields absent rather than present and undefined', () => {
    const decoded = decodeSuccess(readJson(exampleUrl));
    expect(Object.keys(decoded).sort()).toEqual(['sources', 'tickMinutes', 'timeZone']);
    const keysOf = (source: Source): string[] => Object.keys(source).sort();
    expect(decoded.sources.map(keysOf)).toEqual(expected.sources.map(keysOf));
  });

  it('names also_match on the permit source src-006, in the file itself (0014)', () => {
    const file = readJson(exampleUrl) as { readonly sources: ReadonlyArray<Patch> };
    const permit = file.sources.find((source) => source['id'] === 'src-006');
    expect(permit?.['also_match']).toEqual(['Lantern Parade', 'Harbour Regatta']);
  });

  it('types a decoded id as SourceId, and a plain string is not one', () => {
    // Compile-time checks: the decoder's ids are SourceIds, and assigning a plain string
    // to Source['id'] must fail the type check. The runtime value is still a string.
    const decoded = decodeSuccess(readJson(exampleUrl));
    const decodedIds: ReadonlyArray<SourceId> = decoded.sources.map((s: Source) => s.id);
    // src-006 since docs/decisions/0013.
    expect(decodedIds).toEqual(['src-001', 'src-002', 'src-003', 'src-004', 'src-005', 'src-006']);
    const plain = ['src', '001'].join('-');
    // @ts-expect-error A plain string is not a SourceId; only the decoder makes one.
    const notBranded: Source['id'] = plain;
    expect(notBranded).toBe(plain);
  });

  it('does not change its input and gives the same value twice', () => {
    const input = readJson(exampleUrl);
    const copy = structuredClone(input);
    const first = decodeSuccess(input);
    const second = decodeSuccess(input);
    expect(input).toEqual(copy);
    expect(second).toEqual(first);
  });
});

describe('input that is not an object', () => {
  const notObjects: ReadonlyArray<readonly [string, unknown]> = [
    ['null', null],
    ['undefined', undefined],
    ['an empty array', []],
    ['an array holding a valid file', [configWith()]],
    ['a string', 'tick_minutes'],
    ['a number', 30],
    ['a boolean', true],
  ];
  for (const [name, input] of notObjects) {
    it(`rejects ${name} with one issue at the root`, () => {
      expectRejected(input, [{ path: '', code: 'wrong_type' }]);
    });
  }
});

interface Rule {
  readonly key: string;
  readonly rejected: ReadonlyArray<readonly [value: unknown, code: ConfigIssueCode]>;
  readonly accepted: ReadonlyArray<unknown>;
  /** Other keys the source needs beside this value, so that only the key under test can fail. */
  readonly companion?: (value: unknown) => Patch;
}

type SourceRule = Rule & { readonly field: keyof Source };

describe('top-level rules (criterion 2)', () => {
  // The source list is empty here so that only the top-level key under test can fail.
  const topRules: ReadonlyArray<Rule & { readonly field: keyof SourcesConfig }> = [
    {
      key: 'tick_minutes',
      field: 'tickMinutes',
      rejected: [
        [OMIT, 'missing'],
        ['30', 'wrong_type'],
        [null, 'wrong_type'],
        [0, 'invalid_value'],
        [-30, 'invalid_value'],
        [1441, 'invalid_value'],
        [2.5, 'invalid_value'],
      ],
      accepted: [1, 30, 1440],
    },
    {
      key: 'time_zone',
      field: 'timeZone',
      rejected: [
        [OMIT, 'missing'],
        [7, 'wrong_type'],
        [null, 'wrong_type'],
        ['Nowhere/Invented_Zone', 'invalid_time_zone'],
        ['', 'invalid_time_zone'],
      ],
      // Etc/GMT-10 is ten hours ahead of UTC and Etc/GMT+10 ten hours behind.
      accepted: ['Etc/UTC', 'Etc/GMT-10', 'Etc/GMT+10'],
    },
  ];

  for (const rule of topRules) {
    describe(rule.key, () => {
      for (const [value, code] of rule.rejected) {
        it(`rejects ${label(value)} as ${code}`, () => {
          expectRejected(configWith({}, { sources: [], [rule.key]: value }), [
            { path: rule.key, code },
          ]);
        });
      }
      for (const value of rule.accepted) {
        it(`accepts ${label(value)}`, () => {
          const decoded = decodeSuccess(configWith({}, { sources: [], [rule.key]: value }));
          expect(decoded[rule.field]).toEqual(value);
        });
      }
    });
  }

  describe('sources', () => {
    const rejected: ReadonlyArray<readonly [unknown, ConfigIssueCode]> = [
      [OMIT, 'missing'],
      [{}, 'wrong_type'],
      ['src-a1', 'wrong_type'],
      [null, 'wrong_type'],
    ];
    for (const [value, code] of rejected) {
      it(`rejects ${label(value)} as ${code}`, () => {
        expectRejected(configWith({}, { sources: value }), [{ path: 'sources', code }]);
      });
    }

    it('accepts an empty list', () => {
      expect(decodeSuccess(configWith({}, { sources: [] }))).toEqual({
        tickMinutes: 30,
        timeZone: 'Etc/UTC',
        sources: [],
      });
    });

    const notSources: ReadonlyArray<unknown> = ['src-b2', null, [], 5, true];
    for (const value of notSources) {
      it(`rejects a source that is ${label(value)}`, () => {
        expectRejected(configWith({}, { sources: [SOURCE_0, value] }), [
          { path: 'sources[1]', code: 'wrong_type' },
        ]);
      });
    }

    it('accepts two valid sources and keeps their order', () => {
      const decoded = decodeSuccess(configWith());
      expect(decoded.sources.map((source: Source) => source.id)).toEqual(['src-a1', 'src-b2']);
    });
  });

  describe('unknown top-level keys', () => {
    it('rejects an extra key, reporting its name as <unknown>', () => {
      expectRejected(configWith({}, { extra_setting: true }), [
        { path: '<unknown>', code: 'unknown_key' },
      ]);
    });

    it('reports two extra keys as one issue', () => {
      expectRejected(configWith({}, { extra_setting: true, other_setting: 'invented' }), [
        { path: '<unknown>', code: 'unknown_key' },
      ]);
    });

    it('rejects a misspelled required key and reports the real one as missing', () => {
      expectRejected(configWith({}, { time_zone: OMIT, time_zon: 'Etc/UTC' }), [
        { path: '<unknown>', code: 'unknown_key' },
        { path: 'time_zone', code: 'missing' },
      ]);
    });

    it('accepts the same file with the key spelled correctly', () => {
      expect(decodeSuccess(configWith()).timeZone).toBe('Etc/UTC');
    });
  });
});

describe('source rules (criterion 2)', () => {
  const sourceRules: ReadonlyArray<SourceRule> = [
    {
      key: 'id',
      field: 'id',
      rejected: [
        [OMIT, 'missing'],
        [12, 'wrong_type'],
        [null, 'wrong_type'],
        ['', 'invalid_value'],
        ['b', 'invalid_value'],
        ['x'.repeat(33), 'invalid_value'],
        ['Src-b2', 'invalid_value'],
        ['src--b2', 'invalid_value'],
        ['-src-b2', 'invalid_value'],
        ['src-b2-', 'invalid_value'],
        ['src_b2', 'invalid_value'],
        ['src b2', 'invalid_value'],
      ],
      accepted: ['b2', '42', 'x'.repeat(32), '7-a-9'],
    },
    {
      key: 'status',
      field: 'status',
      rejected: [
        [OMIT, 'missing'],
        [true, 'wrong_type'],
        ['', 'invalid_value'],
        ['paused', 'invalid_value'],
        ['Active', 'invalid_value'],
      ],
      accepted: ['candidate', 'active', 'retired'],
    },
    {
      key: 'adapter',
      field: 'adapter',
      rejected: [
        [OMIT, 'missing'],
        [3, 'wrong_type'],
        ['rss', 'invalid_value'],
        ['JSON-API', 'invalid_value'],
        ['json_api', 'invalid_value'],
      ],
      accepted: ['json-api', 'feed', 'page'],
      // Only a json-api source carries the json object (docs/decisions/0008), and only a page
      // source the page object (docs/decisions/0011).
      companion: (value) => {
        if (value === 'json-api') return {};
        if (value === 'page') return { json: OMIT, page: { container: 'ul', item: 'li' } };
        return { json: OMIT };
      },
    },
    {
      key: 'authority',
      field: 'authority',
      rejected: [
        [OMIT, 'missing'],
        [['wire'], 'wrong_type'],
        ['blog', 'invalid_value'],
        ['Major_News', 'invalid_value'],
      ],
      accepted: [
        'official_office',
        'subject_first_party',
        'organizer_first_party',
        'wire',
        'major_news',
        'secondary',
        'permit',
      ],
    },
    {
      key: 'url',
      field: 'url',
      rejected: [
        [OMIT, 'missing'],
        [42, 'wrong_type'],
        [{}, 'wrong_type'],
        ['', 'not_http_url'],
        ['/feed.xml', 'not_http_url'],
        ['desk.lakemoor.example/feed.xml', 'not_http_url'],
        ['ftp://desk.lakemoor.example/feed.xml', 'not_http_url'],
        ['file:///srv/feed.xml', 'not_http_url'],
        ['javascript:void(0)', 'not_http_url'],
        // url_has_credentials is covered under criterion 4 below, with test names that do
        // not print the planted values into the test output.
      ],
      // Addresses are kept exactly as written: the last four would change under URL
      // normalization (a trailing slash added, the host lowercased, the default port or
      // the dot segment removed).
      accepted: [
        'http://desk.lakemoor.example/feed.xml',
        'https://desk.lakemoor.example:8443/feed.xml',
        'https://desk.lakemoor.example/feed.xml?page=2&sort=asc',
        'https://desk.lakemoor.example/feed.xml?topic=tokens',
        'https://desk.lakemoor.example/people/@desk/feed.xml',
        'https://desk.lakemoor.example',
        'https://Desk.Lakemoor.example/Feed.xml',
        'https://desk.lakemoor.example:443/feed.xml',
        'https://desk.lakemoor.example/a/../feed.xml',
      ],
    },
    {
      key: 'cadence_minutes',
      field: 'cadenceMinutes',
      rejected: [
        [OMIT, 'missing'],
        ['60', 'wrong_type'],
        [null, 'wrong_type'],
        [0, 'invalid_value'],
        [-30, 'invalid_value'],
        // 10110 = 337 x 30: a multiple of the tick, but above 10080.
        [10110, 'invalid_value'],
        [45, 'cadence_not_multiple_of_tick'],
        [10, 'cadence_not_multiple_of_tick'],
      ],
      // 10080 = 336 x 30.
      accepted: [30, 90, 10080],
    },
    {
      key: 'role_titles_apply',
      field: 'roleTitlesApply',
      rejected: [
        [OMIT, 'missing'],
        ['true', 'wrong_type'],
        [1, 'wrong_type'],
        [null, 'wrong_type'],
      ],
      accepted: [true, false],
    },
    {
      key: 'credential_env',
      field: 'credentialEnv',
      rejected: [
        [7, 'wrong_type'],
        [null, 'wrong_type'],
        ['', 'not_env_var_name'],
        ['A', 'not_env_var_name'],
        [`A${'B'.repeat(64)}`, 'not_env_var_name'],
        ['lower_case_name', 'not_env_var_name'],
        ['Mixed_Case', 'not_env_var_name'],
        ['1ST_NAME', 'not_env_var_name'],
        ['_LEADING', 'not_env_var_name'],
        ['HAS-DASH', 'not_env_var_name'],
        ['HAS SPACE', 'not_env_var_name'],
      ],
      accepted: ['AB', `A${'B'.repeat(63)}`, 'OFFICE_API_TOKEN', 'X1_2'],
      // docs/decisions/0015, rule 2: credential_env only together with credential_param.
      companion: () => ({ credential_param: 'apikey' }),
    },
  ];

  const dateRule = (key: string, field: keyof Source): SourceRule => ({
    key,
    field,
    rejected: [
      [20260105, 'wrong_type'],
      [null, 'wrong_type'],
      ['', 'invalid_date'],
      ['2026-02-30', 'invalid_date'],
      ['2027-02-29', 'invalid_date'],
      ['2026-04-31', 'invalid_date'],
      ['2026-13-01', 'invalid_date'],
      ['2026-00-10', 'invalid_date'],
      ['2026-01-00', 'invalid_date'],
      ['2026-1-5', 'invalid_date'],
      ['26-01-05', 'invalid_date'],
      ['2026/01/05', 'invalid_date'],
      ['2026-01-05T00:00:00Z', 'invalid_date'],
    ],
    accepted: ['2028-02-29', '2026-12-31', '2026-01-01'],
  });

  const allRules = [
    ...sourceRules,
    dateRule('active_from', 'activeFrom'),
    dateRule('active_until', 'activeUntil'),
  ];

  for (const rule of allRules) {
    const patchFor = (value: unknown): Patch => ({
      ...rule.companion?.(value),
      [rule.key]: value,
    });
    describe(rule.key, () => {
      for (const [value, code] of rule.rejected) {
        it(`rejects ${label(value)} as ${code}`, () => {
          expectRejected(configWith(patchFor(value)), [{ path: `sources[1].${rule.key}`, code }]);
        });
      }
      for (const value of rule.accepted) {
        it(`accepts ${label(value)}`, () => {
          const decoded = decodeSuccess(configWith(patchFor(value)));
          expect(decoded.sources[1]?.[rule.field]).toEqual(value);
        });
      }
    });
  }

  type OptionalField = 'activeFrom' | 'activeUntil' | 'credentialEnv';
  const optionalFields: ReadonlyArray<readonly [string, OptionalField]> = [
    ['active_from', 'activeFrom'],
    ['active_until', 'activeUntil'],
    ['credential_env', 'credentialEnv'],
  ];
  for (const [key, field] of optionalFields) {
    it(`treats an absent ${key} as absent in the decoded source`, () => {
      const decoded = decodeSuccess(configWith({ [key]: OMIT }));
      expect(decoded.sources[1]).toBeDefined();
      expect(decoded.sources[1]).not.toHaveProperty(field);
    });
  }

  describe('a cadence with a different tick', () => {
    const single = (tick: number, cadence: number): Record<string, unknown> => ({
      tick_minutes: tick,
      time_zone: 'Etc/UTC',
      sources: [applyPatch(SOURCE_1, { cadence_minutes: cadence })],
    });

    it('accepts 2880 with a 1440-minute tick', () => {
      expect(decodeSuccess(single(1440, 2880)).sources[0]?.cadenceMinutes).toBe(2880);
    });

    it('rejects 2000 with a 1440-minute tick', () => {
      expectRejected(single(1440, 2000), [
        { path: 'sources[0].cadence_minutes', code: 'cadence_not_multiple_of_tick' },
      ]);
    });

    it('accepts 10080 with a 7-minute tick (1440 x 7)', () => {
      expect(decodeSuccess(single(7, 10080)).sources[0]?.cadenceMinutes).toBe(10080);
    });

    it('rejects 10087 with a 7-minute tick (1441 x 7, above 10080)', () => {
      expectRejected(single(7, 10087), [
        { path: 'sources[0].cadence_minutes', code: 'invalid_value' },
      ]);
    });

    // One defect, one code: a cadence that is not a positive integer is invalid_value only,
    // never also cadence_not_multiple_of_tick.
    for (const cadence of [60.5, 45.5, 0.5]) {
      it(`rejects the fractional cadence ${cadence} with invalid_value only`, () => {
        expectRejected(configWith({ cadence_minutes: cadence }), [
          { path: 'sources[1].cadence_minutes', code: 'invalid_value' },
        ]);
      });
    }

    // cadence_not_multiple_of_tick is reported only against a valid tick.
    const badTicks: ReadonlyArray<readonly [unknown, ConfigIssueCode]> = [
      [0, 'invalid_value'],
      [2.5, 'invalid_value'],
      ['30', 'wrong_type'],
    ];
    for (const [tick, code] of badTicks) {
      it(`reports only the tick when it is ${label(tick)}, with a cadence of 45`, () => {
        expectRejected({ ...single(1, 45), tick_minutes: tick }, [{ path: 'tick_minutes', code }]);
      });
    }
  });

  describe('duplicate ids', () => {
    it('reports duplicate_id on the later source', () => {
      expectRejected(configWith({ id: 'src-a1' }), [
        { path: 'sources[1].id', code: 'duplicate_id' },
      ]);
    });

    it('reports every later repeat', () => {
      const repeat = applyPatch(SOURCE_1, { id: 'src-a1' });
      const input = configWith({}, { sources: [SOURCE_0, repeat, repeat] });
      expectRejected(input, [
        { path: 'sources[1].id', code: 'duplicate_id' },
        { path: 'sources[2].id', code: 'duplicate_id' },
      ]);
    });

    it('accepts ids that differ by one character', () => {
      const decoded = decodeSuccess(configWith({ id: 'src-a2' }));
      expect(decoded.sources.map((source: Source) => source.id)).toEqual(['src-a1', 'src-a2']);
    });
  });

  describe('date range', () => {
    it('reports active_from after active_until on active_from', () => {
      expectRejected(configWith({ active_from: '2026-07-01', active_until: '2026-06-30' }), [
        { path: 'sources[1].active_from', code: 'date_range_reversed' },
      ]);
    });

    it('compares across a year boundary', () => {
      expectRejected(configWith({ active_from: '2027-01-01', active_until: '2026-12-31' }), [
        { path: 'sources[1].active_from', code: 'date_range_reversed' },
      ]);
    });

    it('accepts a one-day range', () => {
      const decoded = decodeSuccess(
        configWith({ active_from: '2026-06-30', active_until: '2026-06-30' }),
      );
      expect(decoded.sources[1]?.activeFrom).toBe('2026-06-30');
      expect(decoded.sources[1]?.activeUntil).toBe('2026-06-30');
    });

    it('accepts consecutive days', () => {
      const decoded = decodeSuccess(
        configWith({ active_from: '2026-06-30', active_until: '2026-07-01' }),
      );
      expect(decoded.sources[1]?.activeUntil).toBe('2026-07-01');
    });
  });

  describe('unknown source keys', () => {
    it('rejects a misspelled active_until instead of reading it as no end date', () => {
      expectRejected(configWith({ active_untill: '2026-06-30' }), [
        { path: 'sources[1].<unknown>', code: 'unknown_key' },
      ]);
    });

    it('rejects a camelCase key', () => {
      expectRejected(configWith({ activeUntil: '2026-06-30' }), [
        { path: 'sources[1].<unknown>', code: 'unknown_key' },
      ]);
    });

    it('accepts the correctly spelled key', () => {
      const decoded = decodeSuccess(configWith({ active_until: '2026-06-30' }));
      expect(decoded.sources[1]?.activeUntil).toBe('2026-06-30');
    });

    it('reports two unknown keys in one source as one issue', () => {
      expectRejected(configWith({ active_untill: '2026-06-30', notes_field: 'invented' }), [
        { path: 'sources[1].<unknown>', code: 'unknown_key' },
      ]);
    });

    it('reports unknown keys in two sources once per source', () => {
      const extra = { notes_field: 'invented', second_extra: 1 };
      const sources = [applyPatch(SOURCE_0, extra), applyPatch(SOURCE_1, extra)];
      expectRejected(configWith({}, { sources }), [
        { path: 'sources[0].<unknown>', code: 'unknown_key' },
        { path: 'sources[1].<unknown>', code: 'unknown_key' },
      ]);
    });
  });
});

describe('order of issues past ten sources', () => {
  it('sorts sources[10] before sources[2], by plain string comparison', () => {
    const broken = new Set([2, 10]);
    const sources = Array.from({ length: 11 }, (_, index) => ({
      ...SOURCE_1,
      id: `src-c${index}`,
      ...(broken.has(index) ? { status: 'paused' } : {}),
    }));
    expectRejected(configWith({}, { sources }), [
      { path: 'sources[10].status', code: 'invalid_value' },
      { path: 'sources[2].status', code: 'invalid_value' },
    ]);
  });
});

describe('several defects at once (criterion 3)', () => {
  // Each defect in the fixture is independent of the others; the list below is sorted by
  // path, then code, in plain string order ('<' sorts before 's', and 's' before 't').
  // Since docs/decisions/0015 the fixture's sources[1] names credential_param beside its bad
  // credential_env, so that the one defect there is still the variable name.
  const expected: ReadonlyArray<ConfigIssue> = [
    { path: '<unknown>', code: 'unknown_key' },
    { path: 'sources[0].cadence_minutes', code: 'cadence_not_multiple_of_tick' },
    { path: 'sources[0].id', code: 'invalid_value' },
    { path: 'sources[0].url', code: 'not_http_url' },
    { path: 'sources[1].active_from', code: 'date_range_reversed' },
    { path: 'sources[1].credential_env', code: 'not_env_var_name' },
    { path: 'sources[1].role_titles_apply', code: 'wrong_type' },
    { path: 'sources[1].status', code: 'missing' },
    { path: 'sources[2].active_until', code: 'invalid_date' },
    { path: 'sources[2].id', code: 'duplicate_id' },
    { path: 'time_zone', code: 'invalid_time_zone' },
  ];

  it('reports every defect in the fixture', () => {
    const error = decodeFailure(readJson(severalDefectsUrl));
    expect(error.issues).toHaveLength(expected.length);
    expect(error.issues).toEqual(expect.arrayContaining([...expected]));
  });

  it('reports them sorted by path, then code', () => {
    const error = decodeFailure(readJson(severalDefectsUrl));
    expectWellFormedConfigError(error);
    expect(error.issues).toEqual(expected);
  });

  it('reports three broken top-level keys together', () => {
    expectRejected({ tick_minutes: 0, time_zone: 7, sources: {} }, [
      { path: 'sources', code: 'wrong_type' },
      { path: 'tick_minutes', code: 'invalid_value' },
      { path: 'time_zone', code: 'wrong_type' },
    ]);
  });
});

describe('credentials are named, never embedded (criterion 4, C23)', () => {
  const hostAndPath = 'desk.lakemoor.example/feed.xml';

  it('builds its planted values at run time, and they look like credentials', () => {
    const planted = inventToken(101);
    expect(planted).toHaveLength(32);
    expect(planted).toMatch(/[a-z]/);
    expect(planted).toMatch(/[A-Z]/);
    expect(inventToken(101)).toBe(planted);
    expect(inventToken(102)).not.toBe(planted);
  });

  it('rejects a URL with a user name and password and does not repeat it', () => {
    const user = `reader${inventToken(103, 6)}`;
    const pass = inventToken(104);
    const url = `https://${user}:${pass}@${hostAndPath}`;
    const error = decodeFailure(configWith({ url }));
    expect(error.issues).toEqual([{ path: 'sources[1].url', code: 'url_has_credentials' }]);
    expect(JSON.stringify(error).includes(pass)).toBe(false);
    expectNoEcho(error, [pass, user, url, `${user}:${pass}`]);
  });

  it('rejects a URL with only a user name', () => {
    const user = inventToken(105, 24);
    const error = decodeFailure(configWith({ url: `https://${user}@${hostAndPath}` }));
    expect(error.issues).toEqual([{ path: 'sources[1].url', code: 'url_has_credentials' }]);
    expectNoEcho(error, [user]);
  });

  // Credential-like parameter names: one of the words (split at _, - and . and at each
  // lowercase-to-uppercase change) is key, apikey, token, secret, password, passwd, pwd,
  // auth, authorization, sig, signature, credential or credentials, in any letter case.
  const credentialParams: ReadonlyArray<string> = [
    'api_key', // api | key
    'API_KEY', // API | KEY
    'apikey', // apikey
    'access_token', // access | token
    'Token', // Token
    'client_secret', // client | secret
    'password', // password
    'Passwd', // Passwd
    'auth', // auth
    'X-Auth', // X | Auth
    'sig', // sig
    'Signature', // Signature
    'apiKey', // api | Key
    'accessToken', // access | Token
    'X-Amz-Signature', // X | Amz | Signature
    'session.auth', // session | auth
    'Authorization', // Authorization
    'pwd', // pwd
    'credentials', // credentials
  ];
  credentialParams.forEach((name, index) => {
    it(`rejects a URL whose query has ${name}=… and does not repeat the value`, () => {
      const value = inventToken(200 + index);
      const url = `https://${hostAndPath}?page=1&${name}=${value}`;
      const error = decodeFailure(configWith({ url }));
      expect(error.issues).toEqual([{ path: 'sources[1].url', code: 'url_has_credentials' }]);
      expect(JSON.stringify(error).includes(value)).toBe(false);
      expectNoEcho(error, [value, url]);
    });
  });

  // Neighbours: a credential word inside a longer word is not a word of the name.
  const harmlessParams: ReadonlyArray<string> = [
    'author', // author
    'keyword', // keyword
    'design', // design
    'tokenizer', // tokenizer
    'authority_id', // authority | id
    'signed-up', // signed | up
  ];
  for (const name of harmlessParams) {
    it(`accepts a URL whose query has ${name}=…, keeping the URL as written`, () => {
      const url = `https://${hostAndPath}?page=1&${name}=lakemoor-notes`;
      expect(decodeSuccess(configWith({ url })).sources[1]?.url).toBe(url);
    });
  }

  it('rejects a URL with a fragment as invalid_value', () => {
    expectRejected(configWith({ url: `https://${hostAndPath}#latest` }), [
      { path: 'sources[1].url', code: 'invalid_value' },
    ]);
  });

  it('rejects a fragment holding a planted token and does not repeat it', () => {
    const value = inventToken(250);
    const url = `https://${hostAndPath}#access_token=${value}`;
    const error = decodeFailure(configWith({ url }));
    expect(error.issues).toEqual([{ path: 'sources[1].url', code: 'invalid_value' }]);
    expect(JSON.stringify(error).includes(value)).toBe(false);
    expectNoEcho(error, [value, url]);
  });

  it('reports a non-http URL with a user name and password as not_http_url only', () => {
    const user = `reader${inventToken(260, 6)}`;
    const pass = inventToken(261);
    const url = `ftp://${user}:${pass}@${hostAndPath}`;
    const error = decodeFailure(configWith({ url }));
    expect(error.issues).toEqual([{ path: 'sources[1].url', code: 'not_http_url' }]);
    expect(JSON.stringify(error).includes(pass)).toBe(false);
    expectNoEcho(error, [pass, user, url]);
  });

  const tokenLike: ReadonlyArray<readonly [string, string]> = [
    ['a bare 32-character token', inventToken(301)],
    ['a prefixed token', `tok-${inventToken(302)}`],
    ['a token with an underscore prefix', `pat_${inventToken(303, 40)}`],
  ];
  for (const [name, value] of tokenLike) {
    it(`rejects credential_env holding ${name} and does not repeat it`, () => {
      // credential_param since docs/decisions/0015, rule 2: the two keys come together.
      const error = decodeFailure(
        configWith({ credential_env: value, credential_param: 'apikey' }),
      );
      expect(error.issues).toEqual([
        { path: 'sources[1].credential_env', code: 'not_env_var_name' },
      ]);
      expect(JSON.stringify(error).includes(value)).toBe(false);
      expectNoEcho(error, [value]);
    });
  }

  it('does not repeat a value pasted into an unknown source key', () => {
    const value = inventToken(401);
    const pastedKey = ['bearer', 'value'].join('_');
    const error = decodeFailure(configWith({ [pastedKey]: value }));
    expect(error.issues).toEqual([{ path: 'sources[1].<unknown>', code: 'unknown_key' }]);
    expectNoEcho(error, [value, pastedKey]);
  });

  it('does not repeat an unknown source key whose name is a pasted credential', () => {
    const name = inventToken(402);
    const error = decodeFailure(configWith({ [name]: true }));
    expect(error.issues).toEqual([{ path: 'sources[1].<unknown>', code: 'unknown_key' }]);
    expectNoEcho(error, [name]);
  });

  it('does not repeat an unknown top-level key whose name is a pasted credential', () => {
    const name = inventToken(403);
    const error = decodeFailure(configWith({}, { [name]: inventToken(404) }));
    expect(error.issues).toEqual([{ path: '<unknown>', code: 'unknown_key' }]);
    expectNoEcho(error, [name, inventToken(404)]);
  });

  it('keeps only the name of the credential variable, even when that variable is set', () => {
    const name = 'LAKEMOOR_DESK_CREDENTIAL';
    const planted = inventToken(405);
    const previous = process.env[name];
    process.env[name] = planted;
    try {
      // credential_param since docs/decisions/0015, rule 2: the two keys come together.
      const decoded = decodeSuccess(
        configWith({ credential_env: name, credential_param: 'apikey' }),
      );
      expect(decoded.sources[1]?.credentialEnv).toBe(name);
      expect(JSON.stringify(decoded).includes(planted)).toBe(false);
    } finally {
      if (previous === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = previous;
    }
  });
});
