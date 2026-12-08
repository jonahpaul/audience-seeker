// Criterion 8 of docs/decisions/0022 (rules 9 and 11, C24): the order of the events, of the
// evidence and of each record's lists never changes a byte of the dashboard or the digest; the
// event sections leave the sections of 0005 as they were. Seed and run count come from
// tests/support/pbt.ts. Values are drawn from small pools so that ties are common. Every name,
// place and host is invented.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import type {
  AccessClass,
  AttendanceStatus,
  ChangedField,
  EventChange,
  EventRecord,
  RegistrationState,
} from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import { dashboard, digest, healthOf, makeRecord } from '../support/dashboard-data.js';
import {
  dashboardWith,
  digestWith,
  eventIdOf,
  makeEvent,
  withoutEventSections,
} from '../support/event-render-checks.js';
import { pbtParams } from '../support/pbt.js';

const TODAY = '2026-03-14';

const STATUSES: ReadonlyArray<AttendanceStatus> = [
  'confirmed',
  'probable',
  'lead_only',
  'cancelled',
  'postponed',
  'past',
];
const ACCESS: ReadonlyArray<AccessClass> = [
  'open_in_person',
  'ticketed',
  'registration_required',
  'livestream_only',
  'press_only',
  'unknown',
];
const REGISTRATION: ReadonlyArray<RegistrationState> = [
  'open',
  'sold_out',
  'closed',
  'not_applicable',
  'unknown',
];
const FIELDS: ReadonlyArray<ChangedField> = ['title', 'date', 'start_time', 'city', 'status'];

/** Event ids: ten, so that possible duplicates often name a given event. */
const EVENT_IDS: ReadonlyArray<string> = Array.from({ length: 10 }, (_, i) =>
  eventIdOf((i * 37 + 16).toString(16)),
);

/** Evidence ids: eight, and one more that is never given. */
const EVIDENCE_HEADS: ReadonlyArray<string> = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2', 'd1', 'd2'];
const evidenceIdOf = (head: string): string => `ev-${head.padEnd(24, '0')}`;
const MISSING_EVIDENCE = evidenceIdOf('ff');

// Dates on and around every limit of rules 6 and 7, months, and unknown.
const DATES: ReadonlyArray<string | null> = [
  null,
  '2026-02-27',
  '2026-02-28',
  '2026-03-07',
  '2026-03-08',
  '2026-03-13',
  TODAY,
  '2026-03-20',
  '2026-03-31',
  '2026-02',
  '2026-03',
  '2026-04',
];
const DAYS: ReadonlyArray<string> = ['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-12', TODAY];

const URLS: ReadonlyArray<string | null> = [
  null,
  'https://events.harborvale.example/a',
  'https://events.harborvale.example/b?x=1&y=2',
  'javascript:alert(1)',
];

const evidenceBody = fc.record({
  firstSeen: fc.constantFrom('2026-03-01', '2026-03-12', TODAY),
  publishedAt: fc.constantFrom(null, '2026-03-11T10:00:00.000Z', '2026-03-12T08:00:00.000Z'),
  url: fc.constantFrom(...URLS),
  authority: fc.constantFrom<Evidence['authority']>('permit', 'major_news', 'wire'),
});

const evidenceList: fc.Arbitrary<ReadonlyArray<Evidence>> = fc
  .uniqueArray(fc.tuple(fc.constantFrom(...EVIDENCE_HEADS), evidenceBody), {
    selector: ([head]) => head,
    maxLength: EVIDENCE_HEADS.length,
  })
  .map((list) =>
    list.map(([head, { firstSeen, ...fields }]) => makeRecord(head, firstSeen, fields)),
  );

const history: fc.Arbitrary<ReadonlyArray<EventChange>> = fc.array(
  fc.record({
    on: fc.constantFrom(...DAYS),
    field: fc.constantFrom(...FIELDS),
    from: fc.constantFrom(null, 'Quay walk', 'Lantern walk'),
    to: fc.constantFrom(null, 'Quay walk', 'Harbor talk'),
  }),
  { maxLength: 4 },
);

const eventBody = fc.record({
  status: fc.constantFrom(...STATUSES),
  date: fc.constantFrom(...DATES),
  time: fc.constantFrom<readonly [string | null, string | null]>(
    [null, null],
    ['18:30', null],
    ['18:30', 'Etc/UTC'],
  ),
  accessClass: fc.constantFrom(...ACCESS),
  registrationState: fc.constantFrom(...REGISTRATION),
  score: fc.integer({ min: 0, max: 100 }),
  title: fc.constantFrom('Harbor talk', 'Quay walk', 'Quill`s visit'),
  venue: fc.constantFrom(null, 'Lantern Hall'),
  city: fc.constantFrom(null, 'Saltmarsh'),
  eventUrl: fc.constantFrom(...URLS),
  registrationUrl: fc.constantFrom(...URLS),
  livestreamUrl: fc.constantFrom(...URLS),
  firstSeen: fc.constantFrom('2026-03-01', TODAY),
  evidence: fc.subarray([...EVIDENCE_HEADS.map(evidenceIdOf), MISSING_EVIDENCE], { minLength: 1 }),
  possibleDuplicateOf: fc.subarray([...EVENT_IDS, eventIdOf('ffff')], { maxLength: 4 }),
  mergedIds: fc.subarray([eventIdOf('e0'), eventIdOf('e1'), eventIdOf('e2')]),
  changeHistory: history,
});

const eventList: fc.Arbitrary<ReadonlyArray<EventRecord>> = fc
  .uniqueArray(fc.tuple(fc.constantFrom(...EVENT_IDS), eventBody), {
    selector: ([id]) => id,
    maxLength: 8,
  })
  .map((list) =>
    list.map(([id, { time, ...body }]) =>
      makeEvent('00', {
        ...body,
        id,
        startTime: time[0],
        timeZone: time[1],
        possibleDuplicateOf: body.possibleDuplicateOf.filter((other) => other !== id),
      }),
    ),
  );

/** A permutation driven by a seed: a small linear congruential generator, no Math.random. */
const shuffle = <T>(items: ReadonlyArray<T>, seed: number): T[] => {
  const out = [...items];
  let state = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    const j = state % (i + 1);
    const a = out[i];
    const b = out[j];
    if (a !== undefined && b !== undefined) {
      out[i] = b;
      out[j] = a;
    }
  }
  return out;
};

/** Every list of every record shuffled, then the records, from one seed. */
const shuffleEvents = (
  events: ReadonlyArray<EventRecord>,
  seed: number,
): ReadonlyArray<EventRecord> =>
  shuffle(
    events.map((event, i) => ({
      ...event,
      evidence: shuffle(event.evidence, seed + 11 * i + 1),
      mergedIds: shuffle(event.mergedIds, seed + 11 * i + 2),
      possibleDuplicateOf: shuffle(event.possibleDuplicateOf, seed + 11 * i + 3),
      changeHistory: shuffle(event.changeHistory, seed + 11 * i + 4),
    })),
    seed,
  );

const HEALTH = [healthOf('src-001', 'ok', TODAY), healthOf('src-002', 'failing', TODAY)];

const seeds = fc.integer({ min: 0, max: 0x7fffffff });

describe('order of the input (criterion 8)', () => {
  it('any order of the events, the evidence and each record’s lists gives the same bytes', () => {
    fc.assert(
      fc.property(eventList, evidenceList, seeds, seeds, (events, evidence, s1, s2) => {
        const input = { today: TODAY, evidence, health: HEALTH, latestDigest: TODAY, events };
        const out = dashboardWith(input);
        expect(dashboardWith(input)).toBe(out);
        const shuffled = {
          ...input,
          evidence: shuffle(evidence, s1),
          health: shuffle(HEALTH, s2),
          events: shuffleEvents(events, s2),
        };
        expect(dashboardWith(shuffled)).toBe(out);
        expect(digestWith(shuffled)).toBe(digestWith(input));
        expect(out.endsWith('\n')).toBe(true);
        expect(out.endsWith('\n\n')).toBe(false);
        expect(out).not.toMatch(/[ \t]$/m);
      }),
      pbtParams(),
    );
  });

  it('the event sections leave the sections of 0005 as they were', () => {
    fc.assert(
      fc.property(eventList, evidenceList, (events, evidence) => {
        const before = { today: TODAY, evidence, health: HEALTH, latestDigest: null };
        const out = dashboardWith({ ...before, events });
        expect(withoutEventSections(out)).toBe(dashboard(before));
        const day = digestWith({ ...before, events });
        const old = digest(before);
        if (old !== null) expect(day?.startsWith(old)).toBe(true);
      }),
      pbtParams(),
    );
  });
});
