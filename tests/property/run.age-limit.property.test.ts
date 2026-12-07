// Rules 2, 4 and 8 of docs/decisions/0016 as a seeded property over the real run: for any limit
// from 1 to 3650 days and any set of dated entries in a JSON listing, an entry is stored exactly
// when it mentions the subject and its instant is no more than limit x 24 h before the run's
// start; every entry older than that is counted in `tooOld` whether it mentions the subject or
// not; `items` counts every entry; `tooOld` and the line's `too_old` are absent when nothing was
// dropped. Many instants sit within a few milliseconds of the edge.
//
// The scenarios are drawn with fc.sample from the seed and run count of tests/support/pbt.ts and
// run one after another inside one Effect test, each over a fresh store; a failure names the
// scenario. Every name and host is invented; hosts are under .example.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import { Effect, Layer } from 'effect';
import { TestClock } from 'effect/testing';
import fc from 'fast-check';

import { run } from '../../src/pipeline/run.js';
import { isRecord } from '../support/config-checks.js';
import { pbtRuns, pbtSeed } from '../support/pbt.js';
import {
  allowListViolation,
  collectingSink,
  fetched,
  linesOf,
  memoryStore,
  testFetcher,
  type FetchAnswer,
} from '../support/run-layers.js';

interface RunSummaryShape {
  readonly sources: number;
  readonly failed: number;
  readonly items: number;
  readonly matched: number;
  readonly stored: number;
  readonly tooOld?: number;
}

const DAY = 86_400_000;
/** 2026-03-14T20:00:00Z, as in the other run tests. */
const START = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
const URL_ = 'https://listing.thornwick.example/api/notes';

const SUBJECT_TEXT = readFileSync(
  new URL('../fixtures/run/config/subject.json', import.meta.url),
  'utf8',
);

interface Scenario {
  readonly limit: number;
  /** Each entry: its distance from the edge in milliseconds (negative is older), and a match. */
  readonly entries: ReadonlyArray<{ readonly delta: number; readonly mentions: boolean }>;
}

const delta: fc.Arbitrary<number> = fc.oneof(
  // At the edge, to the millisecond.
  fc.integer({ min: -3, max: 3 }),
  // Within a second of it.
  fc.integer({ min: -1000, max: 1000 }),
  // Anywhere from twice the limit's reach to a day after the start; scaled below.
  fc.double({ min: -1, max: 1, noNaN: true }),
);

const scenario: fc.Arbitrary<Scenario> = fc.record({
  limit: fc.oneof(fc.constantFrom(1, 30, 3650), fc.integer({ min: 1, max: 3650 })),
  entries: fc.array(fc.record({ delta, mentions: fc.boolean() }), { minLength: 1, maxLength: 8 }),
});

/** The entry's instant: an integer delta is milliseconds from the edge; a fraction is scaled. */
const instantOf = (limit: number, d: number): number => {
  const edge = START - limit * DAY;
  if (Number.isInteger(d)) return edge + d;
  return Math.round(d < 0 ? edge + d * limit * DAY : edge + d * (limit * DAY + DAY));
};

const bodyOf = (s: Scenario): string =>
  JSON.stringify({
    notes: s.entries.map((e, index) => ({
      id: `n-${String(index)}`,
      link: `https://listing.thornwick.example/n/${String(index)}`,
      title: e.mentions ? `Mara Quill notice ${String(index)}` : `Tide notice ${String(index)}`,
      published: new Date(instantOf(s.limit, e.delta)).toISOString(),
    })),
  });

const configOf = (limit: number): string =>
  `${JSON.stringify(
    {
      tick_minutes: 30,
      time_zone: 'Etc/GMT-10',
      sources: [
        {
          id: 'src-notes',
          status: 'active',
          adapter: 'json-api',
          url: URL_,
          cadence_minutes: 30,
          authority: 'secondary',
          role_titles_apply: false,
          max_age_days: limit,
          json: {
            items: 'notes',
            key: 'id',
            url: 'link',
            title: 'title',
            published_at: 'published',
            published_at_is_utc: false,
          },
        },
      ],
    },
    null,
    2,
  )}\n`;

const storedKeys = (text: string | undefined): ReadonlyArray<string> => {
  if (text === undefined) return [];
  const parsed: unknown = JSON.parse(text);
  const list: unknown = isRecord(parsed) ? parsed['evidence'] : [];
  if (!Array.isArray(list)) return [];
  const records: ReadonlyArray<unknown> = list;
  return records
    .filter(isRecord)
    .map((record) => String(record['item_key']))
    .sort();
};

describe('rules 2, 4 and 8: the age test over generated listings', () => {
  it.effect(
    'stores exactly the matching entries no older than the limit, and counts the rest',
    () =>
      Effect.gen(function* () {
        const samples = fc.sample(scenario, { seed: pbtSeed(), numRuns: pbtRuns() });
        expect(samples.length).toBe(pbtRuns());
        for (const s of samples) {
          const label = `scenario ${JSON.stringify(s)} (PBT_SEED=${String(pbtSeed())})`;
          const fetcher = testFetcher(new Map<string, FetchAnswer>([[URL_, fetched(bodyOf(s))]]));
          const store = memoryStore([
            ['config/sources.json', configOf(s.limit)],
            ['config/subject.json', SUBJECT_TEXT],
          ]);
          const sink = collectingSink();
          yield* TestClock.setTime(START);
          const summary: RunSummaryShape = yield* Effect.provide(
            run,
            Layer.mergeAll(fetcher.layer, store.layer, sink.layer),
          );

          const edge = START - s.limit * DAY;
          const kept = s.entries.map((e) => instantOf(s.limit, e.delta) >= edge);
          const tooOld = kept.filter((k) => !k).length;
          const expectedKeys = s.entries
            .map((e, index) => (kept[index] === true && e.mentions ? `n-${String(index)}` : null))
            .filter((key): key is string => key !== null)
            .sort();

          expect(storedKeys(store.files.get('state/evidence.json')), label).toEqual(expectedKeys);
          const base = {
            sources: 1,
            failed: 0,
            items: s.entries.length,
            matched: expectedKeys.length,
            stored: expectedKeys.length,
          };
          const expected = tooOld === 0 ? base : { ...base, tooOld };
          expect(Object.keys(summary).sort(), label).toEqual(Object.keys(expected).sort());
          expect(summary, label).toEqual(expected);
          const finished = linesOf(sink.lines, 'run_finished');
          expect(finished, label).toHaveLength(1);
          if (tooOld === 0) expect(Object.keys(finished[0] ?? {}), label).not.toContain('too_old');
          else expect(finished[0]?.['too_old'], label).toBe(tooOld);
          for (const line of sink.lines) expect(allowListViolation(line), label).toBeNull();
        }
      }),
    60_000,
  );
});
