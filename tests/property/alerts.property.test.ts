// Criterion 11 of docs/decisions/0025 (rules 1, 6, 9 and 11, C13): the order of the events, of
// the evidence and of each record's lists never changes a byte of the result; every key is
// unique; every day is in the span. The alerts are also checked against an independent oracle
// of rules 1 to 6 (tests/support/alert-checks.ts) and each body against the dashboard's own
// block and change lines. Seed and run count come from tests/support/pbt.ts. Values are drawn
// from small pools so that ties and coincidences are common. Every name, place and host is
// invented.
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
import {
  ALERT_KEY,
  alertsWith,
  dueAlerts,
  EARLIER,
  expectedBodyFor,
  inAlertOrder,
  keyFor,
  TITLE_DATE,
  TITLE_WORDS,
  TODAY,
  TOMORROW,
  tripleOf,
  TWO_BEFORE,
  YESTERDAY,
} from '../support/alert-checks.js';
import { makeRecord } from '../support/dashboard-data.js';
import { eventIdOf, makeEvent } from '../support/event-render-checks.js';
import { pbtParams } from '../support/pbt.js';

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
const FIELDS: ReadonlyArray<ChangedField> = [
  'title',
  'date',
  'start_time',
  'time_zone',
  'city',
  'venue',
  'organizer',
  'event_url',
  'registration_url',
  'livestream_url',
  'event_class',
  'access_class',
  'registration_state',
  'status',
];

/** Days around the span: before it, its two days, and after today. */
const DAYS: ReadonlyArray<string> = [EARLIER, TWO_BEFORE, YESTERDAY, TODAY, TOMORROW];

/** History values: every status word, so that rule 3 is often met, and plain text. */
const VALUES: ReadonlyArray<string | null> = [
  null,
  'confirmed',
  'probable',
  'lead_only',
  'cancelled',
  'postponed',
  'Lantern Hall',
];

const EVENT_IDS: ReadonlyArray<string> = Array.from({ length: 10 }, (_, i) =>
  eventIdOf((i * 37 + 16).toString(16)),
);

const EVIDENCE_HEADS: ReadonlyArray<string> = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2'];
const evidenceIdOf = (head: string): string => `ev-${head.padEnd(24, '0')}`;
const MISSING_EVIDENCE = evidenceIdOf('ff');

const URLS: ReadonlyArray<string | null> = [
  null,
  'https://events.harborvale.example/a',
  'https://events.harborvale.example/b?x=1&y=2',
  'javascript:alert(1)',
];

const evidenceList: fc.Arbitrary<ReadonlyArray<Evidence>> = fc
  .uniqueArray(
    fc.tuple(
      fc.constantFrom(...EVIDENCE_HEADS),
      fc.constantFrom(EARLIER, YESTERDAY, TODAY),
      fc.constantFrom(...URLS),
      fc.constantFrom(null, '2026-03-11T10:00:00.000Z', '2026-03-12T08:00:00.000Z'),
    ),
    { selector: ([head]) => head, maxLength: EVIDENCE_HEADS.length },
  )
  .map((list) =>
    list.map(([head, firstSeen, url, publishedAt]) =>
      makeRecord(head, firstSeen, { url, publishedAt }),
    ),
  );

// Exact repeats are allowed: they count in a key. Several status entries may share a day: rule
// 3's look-back reads a day's entries together, never in their order.
const history: fc.Arbitrary<ReadonlyArray<EventChange>> = fc.array(
  fc.record({
    on: fc.constantFrom(...DAYS),
    field: fc.constantFrom(...FIELDS),
    from: fc.constantFrom(...VALUES),
    to: fc.constantFrom(...VALUES),
  }),
  { maxLength: 6 },
);

const eventBody = fc.record({
  status: fc.constantFrom(...STATUSES),
  date: fc.constantFrom<string | null>(null, '2026-03-20', '2026-04', '2026-03-31'),
  accessClass: fc.constantFrom(...ACCESS),
  registrationState: fc.constantFrom(...REGISTRATION),
  score: fc.integer({ min: 0, max: 100 }),
  title: fc.constantFrom('Harbor talk', 'Quay walk', 'Quill`s visit'),
  venue: fc.constantFrom(null, 'Lantern Hall'),
  city: fc.constantFrom(null, 'Saltmarsh'),
  eventUrl: fc.constantFrom(...URLS),
  registrationUrl: fc.constantFrom(...URLS),
  firstSeen: fc.constantFrom(...DAYS),
  evidence: fc.subarray([...EVIDENCE_HEADS.map(evidenceIdOf), MISSING_EVIDENCE], { minLength: 1 }),
  possibleDuplicateOf: fc.subarray([...EVENT_IDS], { maxLength: 3 }),
  mergedIds: fc.subarray([eventIdOf('e0'), eventIdOf('e1'), eventIdOf('e2')]),
  changeHistory: history,
});

const eventList: fc.Arbitrary<ReadonlyArray<EventRecord>> = fc
  .uniqueArray(fc.tuple(fc.constantFrom(...EVENT_IDS), eventBody), {
    selector: ([id]) => id,
    maxLength: 8,
  })
  .map((list) =>
    list.map(([id, body]) =>
      makeEvent('00', {
        ...body,
        id,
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

const seeds = fc.integer({ min: 0, max: 0x7fffffff });

describe('alerts over any state (criterion 11)', () => {
  it('any order of the events, the evidence and each record’s lists gives the same bytes', () => {
    fc.assert(
      fc.property(eventList, evidenceList, seeds, seeds, (events, evidence, s1, s2) => {
        const input = { today: TODAY, events, evidence };
        const out = JSON.stringify(alertsWith(input));
        expect(JSON.stringify(alertsWith(input))).toBe(out);
        const shuffled = {
          today: TODAY,
          evidence: shuffle(evidence, s1),
          events: shuffleEvents(events, s2),
        };
        expect(JSON.stringify(alertsWith(shuffled))).toBe(out);
      }),
      pbtParams(),
    );
  });

  it('every key is unique and follows rule 7; every day is in the span; rule 11’s order', () => {
    fc.assert(
      fc.property(eventList, evidenceList, (events, evidence) => {
        const alerts = alertsWith({ today: TODAY, events, evidence });
        const keys = alerts.map((alert) => alert.key);
        expect(new Set(keys).size).toBe(keys.length);
        for (const alert of alerts) {
          expect(alert.key).toMatch(ALERT_KEY);
          const event = events.find((candidate) => candidate.id === alert.eventId);
          if (event === undefined) throw new Error('an alert for an event that was not given');
          expect(alert.key).toBe(keyFor(alert.kind, event, alert.day));
          expect([YESTERDAY, TODAY]).toContain(alert.day);
        }
        expect(inAlertOrder(alerts)).toBe(true);
      }),
      pbtParams(),
    );
  });

  it('the alerts are those rules 1 to 6 make due, and no others', () => {
    fc.assert(
      fc.property(eventList, (events) => {
        const alerts = alertsWith({ today: TODAY, events, evidence: [] });
        const given = alerts.map((a) => tripleOf(a.kind, a.eventId, a.day));
        expect([...given].sort()).toEqual([...dueAlerts(TODAY, events)].sort());
      }),
      pbtParams(),
    );
  });

  it('every title and body is written as rules 8 and 9 say', () => {
    fc.assert(
      fc.property(eventList, evidenceList, (events, evidence) => {
        const alerts = alertsWith({ today: TODAY, events, evidence });
        for (const alert of alerts) {
          const event = events.find((candidate) => candidate.id === alert.eventId);
          if (event === undefined) throw new Error('an alert for an event that was not given');
          const prefix = `${TITLE_WORDS[alert.kind]}: `;
          expect(alert.title.startsWith(prefix)).toBe(true);
          expect(alert.title.slice(prefix.length)).toMatch(TITLE_DATE);
          expect(alert.body).toBe(expectedBodyFor(alert.kind, event, alert.day, evidence));
        }
      }),
      pbtParams(),
    );
  });
});
