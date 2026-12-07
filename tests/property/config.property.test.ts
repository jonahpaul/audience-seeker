// Criteria 5 and 8 of docs/decisions/0001 and criterion 2 of docs/decisions/0009 as seeded
// properties (C01, C17, C23). Since 0009 a source is due by its stored check time, so the
// generated scenarios carry one per source (or none), and some for sources not configured.
// Seed and run count come from PBT_SEED and PBT_RUNS through pbtParams().
import { describe, expect, it } from '@effect/vitest';
import { Result } from 'effect';
import fc from 'fast-check';

import {
  decodeSourcesConfig,
  isDue,
  isFetchable,
  selectSources,
  type Source,
  type SourceAuthority,
  type SourceId,
  type SourceStatus,
  type SourcesConfig,
} from '../../src/domain/config.js';
import {
  asSourceId,
  echoedFragments,
  expectWellFormedConfigError,
  isRecord,
  SOURCE_KEYS,
  TOP_LEVEL_KEYS,
} from '../support/config-checks.js';
import { pbtParams } from '../support/pbt.js';

const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------------------
// Criterion 5: generated invalid input never throws and is never echoed.
// ---------------------------------------------------------------------------------------

/** Decodes and checks the failure, if any. A throw fails the property. */
const checkDecodeOf = (input: unknown): void => {
  const result = decodeSourcesConfig(input);
  if (Result.isSuccess(result)) return;
  expectWellFormedConfigError(result.failure);
  expect(echoedFragments(input, result.failure)).toEqual([]);
};

const word = fc.stringMatching(/^[a-z0-9]{8,16}$/);
const pad = (n: number, width: number): string => String(n).padStart(width, '0');
const datePart = (max: number): fc.Arbitrary<number> => fc.integer({ min: 0, max });

/** Strings shaped to reach the deeper checks: addresses, dates, variable names, zones. */
const pointedText: fc.Arbitrary<string> = fc.oneof(
  fc.string({ minLength: 8, maxLength: 40 }),
  fc
    .tuple(fc.constantFrom('http', 'https', 'ftp', 'HTTPS'), word, word, word)
    .map(([scheme, user, pass, host]) => `${scheme}://${user}:${pass}@${host}.example/feed`),
  fc
    .tuple(word, fc.constantFrom('api_key', 'Token', 'sig', 'q', 'page'), word)
    .map(([host, name, value]) => `https://${host}.example/feed?${name}=${value}`),
  fc.tuple(word, word).map(([host, path]) => `https://${host}.invalid/${path}`),
  fc.tuple(word, word).map(([host, fragment]) => `https://${host}.example/feed#${fragment}`),
  fc
    .tuple(datePart(9999), datePart(19), datePart(39))
    .map(([y, m, d]) => `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`),
  fc.stringMatching(/^[A-Za-z0-9_-]{8,40}$/),
  fc.stringMatching(/^[A-Za-z]+\/[A-Za-z_]{6,20}$/),
);

const anyValue: fc.Arbitrary<unknown> = fc.oneof(
  pointedText,
  fc.jsonValue({ maxDepth: 2 }),
  fc.constantFrom<unknown>(null, true, 0, -1, 30, 45, 1441, 2.5, [], {}),
);

const unknownKey = fc
  .string({ minLength: 8, maxLength: 24 })
  .filter((key) => !TOP_LEVEL_KEYS.includes(key) && !SOURCE_KEYS.includes(key));

const OMIT = Symbol('omit');

interface TopMutation {
  readonly at: 'top';
  readonly key: string;
  readonly value: unknown;
}

interface SourceMutation {
  readonly at: 'source';
  readonly index: number;
  readonly key: string;
  readonly value: unknown;
}

type Mutation = TopMutation | SourceMutation;

const mutation: fc.Arbitrary<Mutation> = fc.oneof(
  fc.record({
    at: fc.constant('top' as const),
    key: fc.oneof(fc.constantFrom(...TOP_LEVEL_KEYS), unknownKey),
    value: fc.oneof(anyValue, fc.constant<unknown>(OMIT)),
  }),
  fc.record({
    at: fc.constant('source' as const),
    index: fc.integer({ min: 0, max: 2 }),
    key: fc.oneof(fc.constantFrom(...SOURCE_KEYS), unknownKey),
    value: fc.oneof(anyValue, fc.constant<unknown>(OMIT)),
  }),
);

/** A copy of `base` with `key` set to `value`, or removed when `value` is OMIT. */
const withKey = (
  base: Readonly<Record<string, unknown>>,
  key: string,
  value: unknown,
): Record<string, unknown> => {
  const kept = Object.entries(base).filter(([existing]) => existing !== key);
  return Object.fromEntries(value === OMIT ? kept : [...kept, [key, value]]);
};

const applyMutation = (
  config: Readonly<Record<string, unknown>>,
  m: Mutation,
): Record<string, unknown> => {
  if (m.at === 'top') return withKey(config, m.key, m.value);
  const sources = config['sources'];
  if (!Array.isArray(sources)) return { ...config };
  const list: ReadonlyArray<unknown> = sources;
  const patched = list.map((entry, index) =>
    index === m.index && isRecord(entry) ? withKey(entry, m.key, m.value) : entry,
  );
  return { ...config, sources: patched };
};

const VALID_BASE: Readonly<Record<string, unknown>> = {
  tick_minutes: 30,
  time_zone: 'Etc/UTC',
  sources: [
    {
      id: 'src-p1',
      status: 'active',
      adapter: 'feed',
      url: 'https://notices.fernbridge.example/feed.xml',
      cadence_minutes: 30,
      authority: 'major_news',
      role_titles_apply: false,
    },
    {
      id: 'src-p2',
      status: 'candidate',
      adapter: 'json-api',
      url: 'https://desk.fernbridge.example/api/items',
      cadence_minutes: 120,
      authority: 'organizer_first_party',
      role_titles_apply: true,
      active_from: '2026-01-01',
      active_until: '2026-06-30',
      credential_env: 'FERNBRIDGE_DESK_VARIABLE',
      // docs/decisions/0015, rule 2: credential_env only together with credential_param.
      credential_param: 'apikey',
      json: { items: 'data.items', key: 'id', url: 'link', title: 'title.rendered' },
    },
    {
      id: 'src-p3',
      status: 'retired',
      adapter: 'feed',
      url: 'https://hall.fernbridge.example/events.atom',
      cadence_minutes: 1440,
      authority: 'permit',
      role_titles_apply: false,
    },
  ],
};

describe('decoding generated invalid input (criterion 5)', () => {
  it('never throws on arbitrary JSON and never echoes its strings', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (input) => {
        checkDecodeOf(input);
      }),
      pbtParams(),
    );
  });

  it('never throws on arbitrary objects and never echoes their keys or strings', () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), anyValue, { maxKeys: 6 }), (input) => {
        checkDecodeOf(input);
      }),
      pbtParams(),
    );
  });

  it('never throws on mutated valid files and never echoes their strings', () => {
    fc.assert(
      fc.property(fc.array(mutation, { minLength: 1, maxLength: 5 }), (mutations) => {
        checkDecodeOf(mutations.reduce(applyMutation, VALID_BASE));
      }),
      pbtParams(),
    );
  });
});

// ---------------------------------------------------------------------------------------
// Criterion 8: selectSources against an independent oracle.
// ---------------------------------------------------------------------------------------

// Fixed-offset zones, so the oracle can compute the local date without Intl. Etc/ names
// invert the sign: Etc/GMT-14 is UTC+14:00 and Etc/GMT+12 is UTC-12:00.
const ZONE_OFFSET_MINUTES: Readonly<Record<string, number>> = {
  'Etc/UTC': 0,
  'Etc/GMT-10': 600,
  'Etc/GMT+10': -600,
  'Etc/GMT-14': 840,
  'Etc/GMT+12': -720,
};
const ZONES = Object.keys(ZONE_OFFSET_MINUTES);

const isoDate = (millis: number): string => new Date(millis).toISOString().slice(0, 10);

const oracleLocalDate = (nowMillis: number, timeZone: string): string =>
  isoDate(nowMillis + (ZONE_OFFSET_MINUTES[timeZone] ?? Number.NaN) * 60_000);

const oracleFetchable = (s: Source, config: SourcesConfig, nowMillis: number): boolean => {
  if (s.status !== 'active') return false;
  const today = oracleLocalDate(nowMillis, config.timeZone);
  if (s.activeFrom !== undefined && today < s.activeFrom) return false;
  if (s.activeUntil !== undefined && today > s.activeUntil) return false;
  return true;
};

/** docs/decisions/0009: due when never checked, checked later than now, or in a later slot. */
const oracleDue = (s: Source, nowMillis: number, checkedMillis: number | null): boolean => {
  const len = s.cadenceMinutes * 60_000;
  if (!Number.isFinite(len) || len <= 0) return false;
  if (checkedMillis === null) return true;
  if (checkedMillis > nowMillis) return true;
  return Math.floor(nowMillis / len) > Math.floor(checkedMillis / len);
};

const STATUSES: ReadonlyArray<SourceStatus> = ['candidate', 'active', 'retired'];
const AUTHORITIES: ReadonlyArray<SourceAuthority> = [
  'official_office',
  'subject_first_party',
  'organizer_first_party',
  'wire',
  'major_news',
  'secondary',
  'permit',
];

/**
 * When a source was last checked, relative to the run's instant (docs/decisions/0009):
 * never; a number of slots of its own cadence before now's slot (negative is a later slot)
 * at a position inside that slot; or a raw distance before now (negative is later than now).
 */
type CheckedSpec =
  | { readonly kind: 'never' }
  | { readonly kind: 'slots'; readonly slotsBack: number; readonly position: number }
  | { readonly kind: 'raw'; readonly before: number };

const checkedSpec: fc.Arbitrary<CheckedSpec> = fc.oneof(
  fc.constant<CheckedSpec>({ kind: 'never' }),
  fc.record({
    kind: fc.constant('slots' as const),
    slotsBack: fc.integer({ min: -2, max: 5 }),
    position: fc.oneof(fc.constantFrom(0, 1, -1), fc.nat()),
  }),
  fc.record({
    kind: fc.constant('raw' as const),
    before: fc.oneof(fc.constantFrom(-1, 0, 1), fc.integer({ min: -DAY_MS, max: 30 * DAY_MS })),
  }),
);

/** The checked instant a spec stands for, for a source of this cadence at this instant. */
const checkedFor = (
  spec: CheckedSpec,
  cadenceMinutes: number,
  nowMillis: number,
): number | null => {
  if (spec.kind === 'never') return null;
  if (spec.kind === 'raw') return nowMillis - spec.before;
  const len = cadenceMinutes * 60_000;
  const slotStart = (Math.floor(nowMillis / len) - spec.slotsBack) * len;
  // -1 means the last millisecond of the slot; other positions wrap into the slot.
  const offset = spec.position === -1 ? len - 1 : spec.position % len;
  return slotStart + offset;
};

interface SourceSpec {
  readonly status: SourceStatus;
  readonly multiplier: number;
  readonly fromOffset: number | undefined;
  readonly untilOffset: number | undefined;
  readonly authority: SourceAuthority;
  readonly feed: boolean;
  readonly checked: CheckedSpec;
}

const sourceSpec = (statuses: ReadonlyArray<SourceStatus>): fc.Arbitrary<SourceSpec> =>
  fc.record({
    status: fc.constantFrom(...statuses),
    multiplier: fc.oneof(
      fc.constant(1),
      fc.integer({ min: 1, max: 4 }),
      fc.integer({ min: 1, max: 10080 }),
    ),
    fromOffset: fc.option(fc.integer({ min: -3, max: 3 }), { nil: undefined }),
    untilOffset: fc.option(fc.integer({ min: -3, max: 3 }), { nil: undefined }),
    authority: fc.constantFrom(...AUTHORITIES),
    feed: fc.boolean(),
    checked: checkedSpec,
  });

const START = Date.UTC(2025, 0, 1);
const END = Date.UTC(2028, 0, 1);
const BOUNDARY_OFFSETS = [0, 1, 1_799_999, 1_800_000, 36_000_000, 50_400_000, DAY_MS - 1];
const dayNumber = fc.integer({ min: START / DAY_MS, max: END / DAY_MS });

/** Instants spread over three years, with extra weight on day and tick boundaries. */
const instant: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: START, max: END }),
  fc
    .tuple(dayNumber, fc.constantFrom(...BOUNDARY_OFFSETS))
    .map(([day, offset]) => day * DAY_MS + offset),
);

interface Scenario {
  readonly config: SourcesConfig;
  readonly nowMillis: number;
  /** Stored check times: of configured sources that have one, and of some not configured. */
  readonly checked: ReadonlyMap<SourceId, number>;
}

/** The stored check time of a source in a scenario, or null when it has none. */
const checkedOf = (scenario: Scenario, s: Source): number | null =>
  scenario.checked.get(s.id) ?? null;

// Every json-api source carries a json object (docs/decisions/0008): the file form and the
// decoded form of the same mapping. The optional text key is left out on purpose.
const RAW_MAPPING = {
  items: 'data.items',
  key: 'id',
  url: 'link',
  title: 'title.rendered',
  published_at: 'date_gmt',
  published_at_is_utc: true,
} as const;
const DECODED_MAPPING = {
  items: 'data.items',
  key: 'id',
  url: 'link',
  title: 'title.rendered',
  publishedAt: 'date_gmt',
  publishedAtIsUtc: true,
} as const;

const toSource = (
  spec: SourceSpec,
  index: number,
  tickMinutes: number,
  nowMillis: number,
): Source => {
  const maxMultiplier = Math.floor(10080 / tickMinutes);
  const cadenceMinutes = tickMinutes * (1 + ((spec.multiplier - 1) % maxMultiplier));
  const today = Math.floor(nowMillis / DAY_MS);
  const { fromOffset: from, untilOffset: until } = spec;
  const reversed = from !== undefined && until !== undefined && from > until;
  const first = reversed ? until : from;
  const last = reversed ? from : until;
  return {
    id: asSourceId(`src-${index}`),
    status: spec.status,
    adapter: spec.feed ? 'feed' : 'json-api',
    url: `https://feed${index}.fernbridge.example/items.xml`,
    cadenceMinutes,
    authority: spec.authority,
    roleTitlesApply: index % 2 === 0,
    ...(first === undefined ? {} : { activeFrom: isoDate((today + first) * DAY_MS) }),
    ...(last === undefined ? {} : { activeUntil: isoDate((today + last) * DAY_MS) }),
    ...(spec.feed ? {} : { json: DECODED_MAPPING }),
  };
};

/** Ids that are never configured: a stored entry for one must change nothing. */
const strayEntry = fc.tuple(
  fc.constantFrom('src-gone', 'src-old-1', 'src-moved'),
  fc.integer({ min: -30 * DAY_MS, max: 30 * DAY_MS }),
);

const scenario = (statuses: ReadonlyArray<SourceStatus>): fc.Arbitrary<Scenario> =>
  fc
    .record({
      tickMinutes: fc.oneof(
        fc.constantFrom(1, 5, 15, 30, 60, 1440),
        fc.integer({ min: 1, max: 1440 }),
      ),
      timeZone: fc.constantFrom(...ZONES),
      nowMillis: instant,
      specs: fc.array(sourceSpec(statuses), { maxLength: 8 }),
      strays: fc.array(strayEntry, { maxLength: 2 }),
    })
    .map(({ tickMinutes, timeZone, nowMillis, specs, strays }) => {
      const sources = specs.map((spec, index) => toSource(spec, index, tickMinutes, nowMillis));
      const checked = new Map<SourceId, number>();
      for (const [id, offset] of strays) checked.set(asSourceId(id), nowMillis - offset);
      specs.forEach((spec, index) => {
        const s = sources[index];
        if (s === undefined) return;
        const at = checkedFor(spec.checked, s.cadenceMinutes, nowMillis);
        if (at !== null) checked.set(s.id, at);
      });
      return { nowMillis, checked, config: { tickMinutes, timeZone, sources } };
    });

describe('selectSources over generated configurations (0001 criterion 8, 0009 criterion 2)', () => {
  it('returns exactly the fetchable and due sources, in file order', () => {
    fc.assert(
      fc.property(scenario(STATUSES), (sc) => {
        const { config, nowMillis } = sc;
        const expected = config.sources.filter(
          (s: Source) =>
            oracleFetchable(s, config, nowMillis) && oracleDue(s, nowMillis, checkedOf(sc, s)),
        );
        expect(selectSources(config, nowMillis, sc.checked)).toEqual(expected);
      }),
      pbtParams(),
    );
  });

  it('returns nothing when every source is candidate or retired', () => {
    fc.assert(
      fc.property(scenario(['candidate', 'retired']), ({ config, nowMillis, checked }) => {
        expect(selectSources(config, nowMillis, checked)).toEqual([]);
      }),
      pbtParams(),
    );
  });

  it('with nothing ever checked, returns exactly the fetchable sources', () => {
    fc.assert(
      fc.property(scenario(STATUSES), ({ config, nowMillis }) => {
        const expected = config.sources.filter((s: Source) =>
          oracleFetchable(s, config, nowMillis),
        );
        expect(selectSources(config, nowMillis, new Map())).toEqual(expected);
      }),
      pbtParams(),
    );
  });

  it('agrees with the oracle source by source on isFetchable and isDue', () => {
    fc.assert(
      fc.property(scenario(STATUSES), (sc) => {
        const { config, nowMillis } = sc;
        for (const s of config.sources) {
          expect(isFetchable(s, config, nowMillis)).toBe(oracleFetchable(s, config, nowMillis));
          const checked = checkedOf(sc, s);
          expect(isDue(s, nowMillis, checked)).toBe(oracleDue(s, nowMillis, checked));
        }
      }),
      pbtParams(),
    );
  });

  it('isDue ignores status and dates', () => {
    const variants: ReadonlyArray<Partial<Source>> = [
      { status: 'active' },
      { status: 'candidate' },
      { status: 'retired' },
      { activeFrom: '2099-01-01' },
      { activeUntil: '2000-01-01' },
    ];
    fc.assert(
      fc.property(scenario(STATUSES), (sc) => {
        for (const s of sc.config.sources) {
          const checked = checkedOf(sc, s);
          const answer = isDue(s, sc.nowMillis, checked);
          for (const variant of variants) {
            expect(isDue({ ...s, ...variant }, sc.nowMillis, checked)).toBe(answer);
          }
        }
      }),
      pbtParams(),
    );
  });
});

// ---------------------------------------------------------------------------------------
// Supporting C01: generated valid files decode to the matching camelCase value.
// ---------------------------------------------------------------------------------------

// docs/decisions/0015, rule 2: a credential is named only on a json-api source (whose generated
// address is https and has no paging), and credential_env only together with credential_param.
const CREDENTIAL_PARAM = 'apikey';

/** The variable name a generated source carries, or undefined: only json-api sources carry one. */
const envNameFor = (s: Source, name: string | undefined): string | undefined =>
  s.adapter === 'json-api' ? name : undefined;

const toRaw = (config: SourcesConfig, envNames: ReadonlyArray<string | undefined>): unknown => ({
  tick_minutes: config.tickMinutes,
  time_zone: config.timeZone,
  sources: config.sources.map((s: Source, index: number) => {
    const envName = envNameFor(s, envNames[index]);
    return {
      id: s.id,
      status: s.status,
      adapter: s.adapter,
      url: s.url,
      cadence_minutes: s.cadenceMinutes,
      authority: s.authority,
      role_titles_apply: s.roleTitlesApply,
      ...(s.activeFrom === undefined ? {} : { active_from: s.activeFrom }),
      ...(s.activeUntil === undefined ? {} : { active_until: s.activeUntil }),
      ...(envName === undefined
        ? {}
        : { credential_env: envName, credential_param: CREDENTIAL_PARAM }),
      ...(s.adapter === 'json-api' ? { json: RAW_MAPPING } : {}),
    };
  }),
});

const envName = fc.option(fc.stringMatching(/^[A-Z][A-Z0-9_]{1,63}$/), { nil: undefined });

describe('decoding generated valid files (supports criteria 1 and 2)', () => {
  it('decodes every generated valid file to the expected value', () => {
    fc.assert(
      fc.property(
        scenario(STATUSES),
        fc.array(envName, { maxLength: 8 }),
        ({ config }, envNames) => {
          const expected: SourcesConfig = {
            ...config,
            sources: config.sources.map((s: Source, index: number) => {
              const name = envNameFor(s, envNames[index]);
              if (name === undefined) return s;
              // credentialParam since docs/decisions/0015, spread so this compiles before Source
              // gains the field.
              const named = { credentialEnv: name, credentialParam: CREDENTIAL_PARAM };
              return { ...s, ...named };
            }),
          };
          const result = decodeSourcesConfig(toRaw(config, envNames));
          expect(Result.isSuccess(result) ? result.success : result.failure).toEqual(expected);
        },
      ),
      pbtParams(),
    );
  });
});
