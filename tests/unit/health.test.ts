// Criteria 12 and 13 of docs/decisions/0004: source health (the stored-state part of C09).
// Each row is worked out by hand from the rules: ok -> ok, failed -> failing,
// malformed -> format_changed; same state keeps `since`, a new state starts today; no
// outcome keeps the entry; sources outside activeSources are dropped or ignored; the last
// outcome for a source wins; the result is sorted by source id. The seeded property of
// criterion 12 is in tests/property/state.property.test.ts.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import type { SourceId } from '../../src/domain/config.js';
import {
  encodeHealthFile,
  updateHealth,
  type HealthState,
  type RunOutcome,
  type SourceHealth,
} from '../../src/domain/health.js';
import { asSourceId } from '../support/config-checks.js';
import {
  asUnknown,
  decodeHealthFailure,
  decodeHealthSuccess,
  deepFreeze,
  expectWellFormedStateError,
  HEALTH_KEYS,
  HEALTH_PATH,
  plainIssues,
  stateEchoedFragments,
} from '../support/state-checks.js';

const TODAY = '2026-03-14';
const S1 = asSourceId('src-001');
const S2 = asSourceId('src-002');
const S3 = asSourceId('src-003');
const RETIRED = asSourceId('src-old');
// 'src-10' sorts before 'src-9' by code unit.
const S9 = asSourceId('src-9');
const S10 = asSourceId('src-10');

const entry = (source: SourceId, state: HealthState, since: string): SourceHealth => ({
  source,
  state,
  since,
});

interface Outcome {
  readonly source: SourceId;
  readonly outcome: RunOutcome;
}

const outcome = (source: SourceId, result: RunOutcome): Outcome => ({ source, outcome: result });

interface Row {
  readonly name: string;
  readonly stored: ReadonlyArray<SourceHealth>;
  readonly outcomes: ReadonlyArray<Outcome>;
  readonly active?: ReadonlyArray<SourceId>;
  readonly expected: ReadonlyArray<SourceHealth>;
}

const ROWS: ReadonlyArray<Row> = [
  {
    name: 'first run: every outcome starts today',
    stored: [],
    outcomes: [outcome(S3, 'malformed'), outcome(S1, 'ok'), outcome(S2, 'failed')],
    expected: [
      entry(S1, 'ok', TODAY),
      entry(S2, 'failing', TODAY),
      entry(S3, 'format_changed', TODAY),
    ],
  },
  {
    name: 'ok stays ok and keeps since',
    stored: [entry(S1, 'ok', '2026-03-01')],
    outcomes: [outcome(S1, 'ok')],
    expected: [entry(S1, 'ok', '2026-03-01')],
  },
  {
    name: 'ok to failing starts today',
    stored: [entry(S1, 'ok', '2026-03-01')],
    outcomes: [outcome(S1, 'failed')],
    expected: [entry(S1, 'failing', TODAY)],
  },
  {
    name: 'failing stays failing and keeps since',
    stored: [entry(S1, 'failing', '2026-03-10')],
    outcomes: [outcome(S1, 'failed')],
    expected: [entry(S1, 'failing', '2026-03-10')],
  },
  {
    name: 'failing to format changed starts today',
    stored: [entry(S1, 'failing', '2026-03-10')],
    outcomes: [outcome(S1, 'malformed')],
    expected: [entry(S1, 'format_changed', TODAY)],
  },
  {
    name: 'format changed stays and keeps since',
    stored: [entry(S1, 'format_changed', '2026-03-11')],
    outcomes: [outcome(S1, 'malformed')],
    expected: [entry(S1, 'format_changed', '2026-03-11')],
  },
  {
    name: 'back to ok starts today',
    stored: [entry(S1, 'format_changed', '2026-03-11')],
    outcomes: [outcome(S1, 'ok')],
    expected: [entry(S1, 'ok', TODAY)],
  },
  {
    name: 'a source that was not due keeps its entry unchanged',
    stored: [entry(S1, 'failing', '2026-03-10'), entry(S2, 'ok', '2026-03-01')],
    outcomes: [outcome(S2, 'failed')],
    expected: [entry(S1, 'failing', '2026-03-10'), entry(S2, 'failing', TODAY)],
  },
  {
    name: 'an active source with no entry and no outcome gets no entry',
    stored: [entry(S1, 'ok', '2026-03-01')],
    outcomes: [],
    expected: [entry(S1, 'ok', '2026-03-01')],
  },
  {
    name: 'a retired source is dropped, with or without an outcome',
    stored: [entry(S1, 'ok', '2026-03-01'), entry(RETIRED, 'failing', '2026-02-01')],
    outcomes: [outcome(RETIRED, 'ok')],
    active: [S1, S2, S3],
    expected: [entry(S1, 'ok', '2026-03-01')],
  },
  {
    name: 'an outcome for an inactive source is ignored',
    stored: [],
    outcomes: [outcome(RETIRED, 'failed'), outcome(S2, 'ok')],
    active: [S1, S2, S3],
    expected: [entry(S2, 'ok', TODAY)],
  },
  {
    name: 'two outcomes for one source: the last wins, then it is compared',
    stored: [entry(S1, 'ok', '2026-03-01')],
    outcomes: [outcome(S1, 'failed'), outcome(S1, 'ok')],
    expected: [entry(S1, 'ok', '2026-03-01')],
  },
  {
    name: 'two outcomes for a new source: the last wins',
    stored: [],
    outcomes: [outcome(S2, 'ok'), outcome(S2, 'malformed')],
    expected: [entry(S2, 'format_changed', TODAY)],
  },
  {
    name: 'sorted by source id in plain string order',
    stored: [entry(S9, 'ok', '2026-03-01')],
    outcomes: [outcome(S10, 'ok')],
    active: [S9, S10],
    expected: [entry(S10, 'ok', TODAY), entry(S9, 'ok', '2026-03-01')],
  },
];

const update = (row: Row, stored: ReadonlyArray<SourceHealth>): unknown =>
  updateHealth(
    deepFreeze({
      stored: [...stored],
      outcomes: [...row.outcomes],
      activeSources: [...(row.active ?? [S1, S2, S3])],
      today: TODAY,
    }),
  );

describe('updateHealth table (criterion 12)', () => {
  for (const row of ROWS) {
    it(row.name, () => {
      expect(update(row, row.stored)).toEqual(row.expected);
    });
  }

  it('running again with the same outcomes and date changes nothing', () => {
    for (const row of ROWS) {
      const once = update(row, row.stored);
      if (!Array.isArray(once)) throw new Error('updateHealth did not return an array');
      expect(update(row, once)).toEqual(row.expected);
    }
  });
});

const FIXTURE = new URL('../fixtures/state/health.three.json', import.meta.url);
const FILE_TEXT = readFileSync(FIXTURE, 'utf8');

const HEALTH: ReadonlyArray<SourceHealth> = [
  entry(S1, 'ok', '2026-03-01'),
  entry(S2, 'failing', '2026-03-12'),
  entry(asSourceId('src-010'), 'format_changed', '2026-03-14'),
];

const OMIT = Symbol('omit');
type Patch = Readonly<Record<string, unknown>>;

const applyPatch = (base: Patch, patch: Patch): Record<string, unknown> =>
  Object.fromEntries([
    ...Object.entries(base).filter(([key]) => !Object.hasOwn(patch, key)),
    ...Object.entries(patch).filter(([, value]) => value !== OMIT),
  ]);

/** A valid file of two entries, with a patch on the second (paths read sources[1]). */
const fileWith = (entryPatch: Patch = {}, topPatch: Patch = {}): Record<string, unknown> =>
  applyPatch(
    {
      sources: [
        { since: '2026-03-01', source: 'src-001', state: 'ok' },
        applyPatch({ since: '2026-03-12', source: 'src-002', state: 'failing' }, entryPatch),
      ],
      version: 1,
    },
    topPatch,
  );

const expectRejected = (input: unknown, issues: ReadonlyArray<unknown>): void => {
  const error = decodeHealthFailure(input);
  expectWellFormedStateError(error, HEALTH_PATH);
  expect(plainIssues(error)).toEqual(issues);
  expect(stateEchoedFragments(input, error), 'the error repeats input text').toEqual([]);
};

describe('the health file (criterion 13)', () => {
  it('encodes entries given out of order as the hand-written text', () => {
    const shuffled = [HEALTH[2], HEALTH[0], HEALTH[1]].filter((h) => h !== undefined);
    expect(asUnknown(encodeHealthFile(shuffled))).toBe(FILE_TEXT);
  });

  it('decodes the text back to the entries', () => {
    const decoded = decodeHealthSuccess(JSON.parse(FILE_TEXT));
    expect(decoded).toEqual(HEALTH);
    for (const item of decoded) {
      expect(Object.keys(asUnknown(item) ?? {}).sort()).toEqual(['since', 'source', 'state']);
    }
  });

  it('encoding, decoding and encoding again gives identical text', () => {
    const text = asUnknown(encodeHealthFile(decodeHealthSuccess(JSON.parse(FILE_TEXT))));
    expect(text).toBe(FILE_TEXT);
    expect(asUnknown(encodeHealthFile([]))).toBe('{\n  "sources": [],\n  "version": 1\n}\n');
  });

  it('accepts an empty list and the unpatched neighbour', () => {
    expect(decodeHealthSuccess({ sources: [], version: 1 })).toEqual([]);
    expect(decodeHealthSuccess(fileWith())).toHaveLength(2);
  });

  for (const input of [null, [], 'plantedTopLevelText', 3]) {
    it(`rejects ${JSON.stringify(input)} at the root`, () => {
      expectRejected(input, [{ path: '', code: 'wrong_type' }]);
    });
  }

  const TOP_ROWS: ReadonlyArray<readonly [string, Patch, string, string]> = [
    ['an unknown key', { plantedTopKey: 'plantedTopValue' }, '<unknown>', 'unknown_key'],
    ['no version', { version: OMIT }, 'version', 'missing'],
    ['version 2', { version: 2 }, 'version', 'invalid_value'],
    ['version as text', { version: '1' }, 'version', 'wrong_type'],
    ['no sources', { sources: OMIT }, 'sources', 'missing'],
    ['sources as an object', { sources: {} }, 'sources', 'wrong_type'],
  ];
  for (const [name, patch, path, code] of TOP_ROWS) {
    it(`rejects ${name}: ${path} ${code}`, () => {
      expectRejected(fileWith({}, patch), [{ path, code }]);
    });
  }

  it('rejects an entry that is not an object', () => {
    const first = { since: '2026-03-01', source: 'src-001', state: 'ok' };
    for (const bad of ['plantedEntryText', null, 5, []]) {
      const input = { sources: [first, bad], version: 1 };
      expectRejected(input, [{ path: 'sources[1]', code: 'wrong_type' }]);
    }
  });

  it('rejects an unknown key in an entry', () => {
    expectRejected(fileWith({ plantedEntryKey: 'plantedEntryValue' }), [
      { path: 'sources[1].<unknown>', code: 'unknown_key' },
    ]);
  });

  for (const key of HEALTH_KEYS) {
    it(`rejects an entry without ${key}`, () => {
      expectRejected(fileWith({ [key]: OMIT }), [{ path: `sources[1].${key}`, code: 'missing' }]);
    });
  }

  const REJECTED: ReadonlyArray<readonly [string, unknown, string]> = [
    ['since', '2026-02-29', 'invalid_value'],
    ['since', '2026-03-14T00:00:00.000Z', 'invalid_value'],
    ['since', 20260314, 'wrong_type'],
    ['source', 'Planted Source', 'invalid_value'],
    ['source', 7, 'wrong_type'],
    ['state', 'planted_broken', 'invalid_value'],
    ['state', 'failed', 'invalid_value'],
    ['state', null, 'wrong_type'],
  ];
  for (const [key, value, code] of REJECTED) {
    it(`rejects ${key} ${JSON.stringify(value)}: ${code}`, () => {
      expectRejected(fileWith({ [key]: value }), [{ path: `sources[1].${key}`, code }]);
    });
  }

  const ACCEPTED: ReadonlyArray<readonly [string, unknown]> = [
    ['since', '2028-02-29'],
    ['source', 'src-x9'],
    ['state', 'ok'],
    ['state', 'format_changed'],
  ];
  for (const [key, value] of ACCEPTED) {
    it(`accepts ${key} ${JSON.stringify(value)}`, () => {
      expect(decodeHealthSuccess(fileWith({ [key]: value }))).toHaveLength(2);
    });
  }

  it('reports a repeated source as duplicate_id on the later entry', () => {
    expectRejected(fileWith({ source: 'src-001' }), [
      { path: 'sources[1].source', code: 'duplicate_id' },
    ]);
  });

  it('reports every issue, sorted by path then code', () => {
    const input = {
      sources: [
        { since: '2026-02-30', source: 'src-001', state: 'planted_state' },
        { source: 'src-002', state: 'ok', plantedEntryKey: true },
      ],
      version: 9,
    };
    expectRejected(input, [
      { path: 'sources[0].since', code: 'invalid_value' },
      { path: 'sources[0].state', code: 'invalid_value' },
      { path: 'sources[1].<unknown>', code: 'unknown_key' },
      { path: 'sources[1].since', code: 'missing' },
      { path: 'version', code: 'invalid_value' },
    ]);
  });
});
