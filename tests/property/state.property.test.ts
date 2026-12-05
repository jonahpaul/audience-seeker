// Seeded properties for docs/decisions/0004: canonical JSON (criterion 1), mergeEvidence
// (criterion 9), stable evidence-file bytes (criterion 11) and updateHealth (criterion 12).
// Seed and run count come from tests/support/pbt.ts. The hand-worked tables these pair with
// are in tests/unit/canonical.test.ts, records.merge.test.ts, records.file.test.ts and
// health.test.ts.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import { encodeCanonical } from '../../src/domain/canonical.js';
import type { SourceAuthority, SourceId } from '../../src/domain/config.js';
import {
  updateHealth,
  type HealthState,
  type RunOutcome,
  type SourceHealth,
} from '../../src/domain/health.js';
import { encodeEvidenceFile, mergeEvidence, type Evidence } from '../../src/domain/records.js';
import { asSourceId } from '../support/config-checks.js';
import { pbtParams } from '../support/pbt.js';
import { asUnknown, decodeEvidenceSuccess, deepFreeze } from '../support/state-checks.js';

const viaJson = (value: unknown): unknown => {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  return parsed;
};

/** An arbitrary JSON value, normalized through JSON so it equals its own parse. */
const jsonValue: fc.Arbitrary<unknown> = fc.jsonValue().map(viaJson);

/** The same value with every object's keys inserted in reverse order. */
const reverseKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    return items.map(reverseKeys);
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).reverse();
    return Object.fromEntries(entries.map(([key, child]) => [key, reverseKeys(child)]));
  }
  return value;
};

const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('the encoder did not return a string');
  return value;
};

describe('encodeCanonical properties (criterion 1)', () => {
  it('parsing the output gives the value back, and re-encoding gives the same text', () => {
    fc.assert(
      fc.property(jsonValue, (value) => {
        const out = text(encodeCanonical(value));
        const parsed: unknown = JSON.parse(out);
        expect(parsed).toEqual(value);
        expect(text(encodeCanonical(parsed))).toBe(out);
      }),
      pbtParams(),
    );
  });

  it('ignores key insertion order and keeps the layout rules', () => {
    fc.assert(
      fc.property(jsonValue, (value) => {
        const out = text(encodeCanonical(value));
        expect(text(encodeCanonical(reverseKeys(value)))).toBe(out);
        expect(out.endsWith('\n')).toBe(true);
        expect(out.endsWith('\n\n')).toBe(false);
        expect(out.includes('\r')).toBe(false);
        for (const line of out.split('\n')) expect(line).not.toMatch(/[ \t]$/);
      }),
      pbtParams(),
    );
  });
});

// Small pools of ids, hashes and dates, so that stored and incoming records collide often.
const ID_POOL = [
  'ev-00000000000000000000000a',
  'ev-00000000000000000000001b',
  'ev-00000000000000000000002c',
  'ev-00000000000000000000003d',
  'ev-00000000000000000000004e',
  'ev-00000000000000000000005f',
  'ev-00000000000000000000006a',
  'ev-00000000000000000000007b',
];
const HASH_POOL = ['a', 'b', 'c'].map((digit) => digit.repeat(64));
const DATE_POOL = ['2026-03-01', '2026-03-07', '2026-03-14'];
const URL_POOL = ['https://news.harborvale.example/a', 'http://desk.harborvale.example/b'];
const INSTANT_POOL = ['2026-03-02T10:30:00.000Z', '2026-03-05T00:00:00.000Z'];

const evidenceFor = (id: string): fc.Arbitrary<Evidence> =>
  fc.record({
    id: fc.constant(id),
    source: fc.constantFrom(asSourceId('src-001'), asSourceId('src-002')),
    authority: fc.constantFrom<SourceAuthority>('major_news', 'official_office', 'secondary'),
    itemKey: fc.constant(`key-${id.slice(-2)}`),
    url: fc.option(fc.constantFrom(...URL_POOL), { nil: null }),
    title: fc.string({ maxLength: 12 }),
    publishedAt: fc.option(fc.constantFrom(...INSTANT_POOL), { nil: null }),
    firstSeen: fc.constantFrom(...DATE_POOL),
    match: fc.constantFrom<'name' | 'role_title'>('name', 'role_title'),
    excerpt: fc.string({ maxLength: 20 }),
    contentHash: fc.constantFrom(...HASH_POOL),
  });

const anyEvidence: fc.Arbitrary<Evidence> = fc.constantFrom(...ID_POOL).chain(evidenceFor);

const idOf = (record: Evidence): string => String(asUnknown(Reflect.get(record, 'id')));

/** A stored list as a decoded file holds it: ids are unique. */
const storedList = fc.uniqueArray(anyEvidence, { selector: idOf, maxLength: 6 });
/** An incoming list in which an id may repeat. */
const incomingList = fc.array(anyEvidence, { maxLength: 8 });
/** An incoming list with distinct ids. */
const distinctList = fc.uniqueArray(anyEvidence, { selector: idOf, maxLength: 8 });

/** The list together with the same list in another order. */
const withShuffle = (incoming: Evidence[]): fc.Arbitrary<[Evidence[], Evidence[]]> => {
  const shuffled = fc.shuffledSubarray(incoming, { minLength: incoming.length });
  return fc.tuple(fc.constant(incoming), shuffled);
};

const reordered = distinctList.chain(withShuffle);

interface Merged {
  readonly evidence: ReadonlyArray<Evidence>;
  readonly added: ReadonlyArray<string>;
  readonly changed: ReadonlyArray<string>;
}

const merge = (stored: ReadonlyArray<Evidence>, incoming: ReadonlyArray<Evidence>): Merged => {
  const result = asUnknown(mergeEvidence(deepFreeze([...stored]), deepFreeze([...incoming])));
  if (typeof result !== 'object' || result === null) throw new Error('no merge result');
  const evidence: unknown = Reflect.get(result, 'evidence');
  const added: unknown = Reflect.get(result, 'added');
  const changed: unknown = Reflect.get(result, 'changed');
  if (!Array.isArray(evidence) || !Array.isArray(added) || !Array.isArray(changed)) {
    throw new Error('merge result fields are not arrays');
  }
  return {
    evidence: evidence as ReadonlyArray<Evidence>,
    added: added.map((id: unknown) => String(id)),
    changed: changed.map((id: unknown) => String(id)),
  };
};

const strictlyAscending = (values: ReadonlyArray<string>): boolean =>
  values.every((value, index) => index === 0 || (values[index - 1] ?? '') < value);

describe('mergeEvidence properties (criterion 9)', () => {
  it('keeps every stored id, and the result is sorted by id with no repeats', () => {
    fc.assert(
      fc.property(storedList, incomingList, (stored, incoming) => {
        const ids = merge(stored, incoming).evidence.map(idOf);
        for (const record of stored) expect(ids).toContain(idOf(record));
        expect(strictlyAscending(ids)).toBe(true);
      }),
      pbtParams(),
    );
  });

  it('holds the stored ids plus the new incoming ids, and lists the new ones as added', () => {
    fc.assert(
      fc.property(storedList, incomingList, (stored, incoming) => {
        const result = merge(stored, incoming);
        const storedIds = new Set(stored.map(idOf));
        const incomingIds = new Set(incoming.map(idOf));
        const newIds = [...incomingIds].filter((id) => !storedIds.has(id)).sort();
        const allIds = [...new Set([...storedIds, ...newIds])].sort();
        expect(result.evidence.map(idOf)).toEqual(allIds);
        expect(result.added).toEqual(newIds);
        expect(strictlyAscending(result.changed)).toBe(true);
        for (const id of result.changed) expect(storedIds.has(id)).toBe(true);
      }),
      pbtParams(),
    );
  });

  it('does not depend on the order of an incoming list with distinct ids', () => {
    fc.assert(
      fc.property(storedList, reordered, (stored, [incoming, shuffled]) => {
        expect(merge(stored, shuffled)).toEqual(merge(stored, incoming));
      }),
      pbtParams(),
    );
  });

  it('merging the same incoming list twice equals merging it once', () => {
    fc.assert(
      fc.property(storedList, incomingList, (stored, incoming) => {
        const once = merge(stored, incoming);
        const twice = merge(once.evidence, incoming);
        expect(twice.evidence).toEqual(once.evidence);
        expect(twice.added).toEqual([]);
        expect(twice.changed).toEqual([]);
      }),
      pbtParams(),
    );
  });
});

describe('evidence file bytes are stable (criterion 11)', () => {
  it('encoding, decoding and encoding again gives identical text', () => {
    fc.assert(
      fc.property(storedList, (records) => {
        const first = text(encodeEvidenceFile(records));
        const decoded = decodeEvidenceSuccess(JSON.parse(first));
        expect(decoded.map(idOf)).toEqual(records.map(idOf).sort());
        expect(text(encodeEvidenceFile(decoded))).toBe(first);
      }),
      pbtParams(),
    );
  });
});

// 'src-10' sorts before 'src-2' by code unit.
const SOURCE_NAMES = ['src-1', 'src-2', 'src-10', 'src-a', 'src-b'];
const SOURCE_POOL: ReadonlyArray<SourceId> = SOURCE_NAMES.map((name) => asSourceId(name));

const STATE_OF: Readonly<Record<RunOutcome, HealthState>> = {
  ok: 'ok',
  failed: 'failing',
  malformed: 'format_changed',
};

const healthEntry = fc.record({
  source: fc.constantFrom(...SOURCE_POOL),
  state: fc.constantFrom<HealthState>('ok', 'failing', 'format_changed'),
  since: fc.constantFrom(...DATE_POOL),
});

const outcomeEntry = fc.record({
  source: fc.constantFrom(...SOURCE_POOL),
  outcome: fc.constantFrom<RunOutcome>('ok', 'failed', 'malformed'),
});

interface HealthRun {
  readonly stored: ReadonlyArray<SourceHealth>;
  readonly outcomes: ReadonlyArray<{ readonly source: SourceId; readonly outcome: RunOutcome }>;
  readonly activeSources: ReadonlyArray<SourceId>;
  readonly today: string;
}

const healthRun: fc.Arbitrary<HealthRun> = fc.record({
  stored: fc.uniqueArray(healthEntry, { selector: (h) => h.source, maxLength: 5 }),
  outcomes: fc.array(outcomeEntry, { maxLength: 8 }),
  activeSources: fc.subarray([...SOURCE_POOL]),
  today: fc.constantFrom(...DATE_POOL),
});

/** updateHealth on the run's outcomes, starting from the given stored entries. */
const runHealth = (run: HealthRun, from: ReadonlyArray<SourceHealth>): SourceHealth[] => {
  const result = asUnknown(
    updateHealth(
      deepFreeze({
        stored: [...from],
        outcomes: [...run.outcomes],
        activeSources: [...run.activeSources],
        today: run.today,
      }),
    ),
  );
  if (!Array.isArray(result)) throw new Error('updateHealth did not return an array');
  return result as SourceHealth[];
};

const sourceOf = (h: SourceHealth): string => String(asUnknown(Reflect.get(h, 'source')));
const stateOf = (h: SourceHealth): string => String(asUnknown(Reflect.get(h, 'state')));

describe('updateHealth properties (criterion 12)', () => {
  it('applying the same outcomes and date twice equals applying them once', () => {
    fc.assert(
      fc.property(healthRun, (run) => {
        const once = runHealth(run, run.stored);
        expect(runHealth(run, once)).toEqual(once);
      }),
      pbtParams(),
    );
  });

  it('is sorted, one entry per active source at most, in the state of its last outcome', () => {
    fc.assert(
      fc.property(healthRun, (run) => {
        const result = runHealth(run, run.stored);
        const sources = result.map(sourceOf);
        expect(strictlyAscending(sources)).toBe(true);
        const active = new Set<string>(run.activeSources);
        for (const source of sources) expect(active.has(source)).toBe(true);
        for (const source of active) {
          const last = run.outcomes.filter((o) => o.source === source).at(-1);
          if (last === undefined) continue;
          const found = result.find((h) => sourceOf(h) === source);
          expect(found === undefined ? 'absent' : stateOf(found)).toBe(STATE_OF[last.outcome]);
        }
      }),
      pbtParams(),
    );
  });
});
