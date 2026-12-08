// A seeded property for docs/decisions/0021, "Added after the reviewer confirmed these fixes": a
// stale signal freezes its event. For any stored events, evidence and stored signals, a step with
// nothing read never changes the score or status of an event that holds a stale signal (a stored
// signal whose content hash differs from its record's), except to `past`.
//
// Breakage it catches: stale events are rescored like any other (the run of the "not empty" check
// below shows that rescoring would change such an event in some scenarios). Seed and run count
// come from tests/support/pbt.ts.
//
// Every value is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import { rescore } from '../../src/domain/event-score.js';
import {
  attachEvidence,
  createEvent,
  type AttendanceStatus,
  type EventRecord,
} from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import type { StoredSignal } from '../../src/domain/signals.js';
import { eventsStep } from '../../src/pipeline/events-step.js';
import { asSourceId } from '../support/config-checks.js';
import { scoredItemOf } from '../support/events-run.js';
import { facts } from '../support/match-checks.js';
import { pbtParams, pbtRuns, pbtSeed } from '../support/pbt.js';
import { ALL_AUTHORITIES, evId, hashOf } from '../support/score-checks.js';
import { deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-12-07';
const SLOTS = 5;
const EVENTS = 2;
const DATES = [null, '2026-11', '2026-12-06', '2026-12-14', '2027-01-09'];
const TITLES = ['Harbor festival talk', 'Quay lantern walk'];
const STATUSES: ReadonlyArray<AttendanceStatus> = [
  'confirmed',
  'probable',
  'lead_only',
  'cancelled',
  'postponed',
  'past',
];

interface Slot {
  readonly authority: (typeof ALL_AUTHORITIES)[number];
  readonly hash: number;
  readonly owner: number | null;
  readonly signal: 'none' | 'fresh' | 'stale';
  readonly wording: StoredSignal['wording'];
  readonly notice: StoredSignal['notice'];
}

const slotArb: fc.Arbitrary<Slot> = fc.record({
  authority: fc.constantFrom(...ALL_AUTHORITIES),
  hash: fc.integer({ min: 1, max: 3 }),
  owner: fc.option(fc.nat({ max: EVENTS - 1 }), { nil: null, freq: 4 }),
  signal: fc.constantFrom('none' as const, 'fresh' as const, 'stale' as const),
  wording: fc.constantFrom('plain' as const, 'hedged' as const, 'hypothetical' as const),
  notice: fc.constantFrom(null, 'cancelled' as const, 'postponed' as const),
});

interface EventPart {
  readonly title: string;
  readonly date: string | null;
  readonly score: number;
  readonly status: AttendanceStatus;
}

const eventPartArb: fc.Arbitrary<EventPart> = fc.record({
  title: fc.constantFrom(...TITLES),
  date: fc.constantFrom(...DATES),
  score: fc.integer({ min: 0, max: 100 }),
  status: fc.constantFrom(...STATUSES),
});

interface Scenario {
  readonly events: ReadonlyArray<EventRecord>;
  readonly signals: ReadonlyArray<StoredSignal>;
  readonly evidence: ReadonlyArray<Evidence>;
}

const recordOf = (slot: number, part: Slot): Evidence => ({
  id: evId(slot + 1),
  source: asSourceId(`src-${String(slot + 1)}`),
  authority: part.authority,
  itemKey: `item-${String(slot)}`,
  url: `https://feed${String(slot)}.harborvale.example/a`,
  title: 'Harbor notice',
  publishedAt: '2026-12-01T09:00:00.000Z',
  firstSeen: '2026-12-01',
  match: 'name',
  excerpt: 'Mara Quill will speak at the harbor.',
  contentHash: hashOf(part.hash),
});

const build = (
  slots: ReadonlyArray<Slot>,
  parts: ReadonlyArray<EventPart>,
  absent: ReadonlyArray<boolean>,
): Scenario => {
  const records = slots.map((part, slot) => recordOf(slot, part));
  const evidence = records.filter((_, slot) => absent[slot] !== true);
  const events: EventRecord[] = [];
  parts.forEach((part, owner) => {
    const owned = records.filter((_, slot) => slots[slot]?.owner === owner);
    const [first, ...rest] = owned;
    if (first === undefined) return;
    let event = createEvent({
      evidence: first,
      facts: facts({ title: part.title, date: part.date, city: 'Harborvale' }),
      today: '2026-11-30',
    });
    for (const other of rest) event = attachEvidence(event, other.id);
    events.push({ ...event, score: part.score, status: part.status });
  });
  const signals: StoredSignal[] = [];
  slots.forEach((part, slot) => {
    if (part.signal === 'none') return;
    const hash = part.signal === 'fresh' ? part.hash : part.hash + 10;
    signals.push({
      id: evId(slot + 1),
      contentHash: hashOf(hash),
      wording: part.wording,
      attributed: false,
      livestream: false,
      notice: part.notice,
    });
  });
  return deepFreeze({ events, signals, evidence });
};

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .tuple(
    fc.array(slotArb, { minLength: SLOTS, maxLength: SLOTS }),
    fc.array(eventPartArb, { minLength: EVENTS, maxLength: EVENTS }),
    fc.array(fc.boolean(), { minLength: SLOTS, maxLength: SLOTS }),
  )
  .map(([slots, parts, absent]) => build(slots, parts, absent));

/** True when one of the event's records in the evidence has a stored signal of another hash. */
const isStale = (event: EventRecord, scenario: Scenario): boolean =>
  event.evidence.some((id) => {
    const record = scenario.evidence.find((one) => one.id === id);
    const signal = scenario.signals.find((one) => one.id === id);
    return (
      record !== undefined && signal !== undefined && signal.contentHash !== record.contentHash
    );
  });

const step = (scenario: Scenario) =>
  eventsStep({
    config: {
      windowDays: 120,
      officeEnds: null,
      places: [],
      ticketHosts: [],
      videoHosts: [],
      listingSources: [],
    },
    today: TODAY,
    events: scenario.events,
    signals: scenario.signals,
    evidence: scenario.evidence,
    read: [],
    unread: [],
  });

describe('a stale signal freezes its event (0021, after the reviewer confirmed the fixes)', () => {
  it('nothing read: a stale event keeps its score, and its status unless it becomes past', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = step(scenario);
        for (const before of scenario.events) {
          if (!isStale(before, scenario)) continue;
          const after = result.events.find((event) => event.id === before.id);
          expect(after, before.id).toBeDefined();
          expect(after?.score).toBe(before.score);
          if (after?.status !== before.status) expect(after?.status).toBe('past');
        }
      }),
      pbtParams(),
    );
  });

  it('the scenarios are not empty: rescoring would change some stale event', () => {
    let wouldChange = 0;
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        for (const event of scenario.events) {
          if (!isStale(event, scenario)) continue;
          const items = event.evidence.flatMap((id) => {
            const record = scenario.evidence.find((one) => one.id === id);
            const signal = scenario.signals.find((one) => one.id === id);
            return record === undefined || signal === undefined
              ? []
              : [scoredItemOf(record, signal)];
          });
          const rescored = rescore(event, items, { today: TODAY, officeEnds: null });
          if (rescored.score !== event.score || rescored.status !== event.status) wouldChange++;
        }
      }),
      { seed: pbtSeed(), numRuns: Math.max(pbtRuns(), 200) },
    );
    expect(wouldChange).toBeGreaterThan(0);
  });
});
