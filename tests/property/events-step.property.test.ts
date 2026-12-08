// Criterion 16 of docs/decisions/0021: seeded properties of eventsStep. Any order of its input
// lists gives the same bytes; applying it to its own result with nothing read changes nothing;
// every stored signal's id is in the evidence; every event survives the events file's encoder
// and decoder (and every signal the signals file's). Seed and run count come from
// tests/support/pbt.ts. The scenario-by-scenario tests are in tests/unit/events-step.test.ts.
//
// Also, after the review: a second step over the result with the same reads changes nothing.
//
// A scenario respects the step's preconditions as the run gives them: evidence ids are unique;
// an evidence id is in at most one stored event; read and unread are disjoint and name records of
// the evidence. Stored events and signals may name ids that are no longer in the evidence, and a
// stored signal's content hash may or may not be its record's (the step has no `added` or
// `changed` input since the review; changed is derived from the hashes).
//
// Every value is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import type { SourceAuthority } from '../../src/domain/config.js';
import type { EventSignal } from '../../src/domain/event-signal.js';
import type { EventsConfig } from '../../src/domain/events-config.js';
import {
  attachEvidence,
  createEvent,
  encodeEventsFile,
  type AccessClass,
  type EventFacts,
  type EventRecord,
  type RegistrationState,
} from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import {
  decodeSignalsFile,
  encodeSignalsFile,
  type StoredSignal,
} from '../../src/domain/signals.js';
import { eventsStep, type ReadSignal } from '../../src/pipeline/events-step.js';
import { asSourceId, successOf } from '../support/config-checks.js';
import { decodeEventsSuccess } from '../support/event-checks.js';
import { pbtParams, pbtRuns, pbtSeed } from '../support/pbt.js';
import { ALL_AUTHORITIES, evId, hashOf } from '../support/score-checks.js';
import { deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-12-07';
const SLOTS = 7;
const STORED_EVENTS = 3;

// ---------------------------------------------------------------------------------------
// Pools: small, so that shared hosts, hashes, alike titles and equal days are common.

const SOURCES = ['src-a', 'src-b', 'src-c'];
const URLS = [
  null,
  'https://News.Harborvale.example/a',
  'https://news.harborvale.example/b',
  'https://wire.oldquay.example/c',
  'https://hall.harborvale.example/events/talk',
];
const PUBLISHED = [null, '2026-12-01T09:00:00.000Z', '2026-12-03T18:30:00.000Z'];
const FIRST_SEEN = ['2026-11-30', '2026-12-01', '2026-12-07'];
const TITLES = ['Harbor festival talk', 'The harbor festival talk', 'Quay lantern walk'];
const DATES = [null, '2026-12', '2026-12-06', '2026-12-14', '2026-12-15', '2027-01-09'];
const CITIES = ['Harborvale', 'Old Quay'];
const ADDRESSES = [
  'https://tickets.harborvale.example/a',
  'https://tickets.harborvale.example/b',
  'https://streamhall.example/live/talk',
];
const ACCESS: ReadonlyArray<AccessClass> = ['open_in_person', 'ticketed', 'unknown'];
const STATES: ReadonlyArray<RegistrationState> = ['open', 'not_applicable', 'unknown'];

const maybe = <T>(values: ReadonlyArray<T>): fc.Arbitrary<T | null> =>
  fc.option(fc.constantFrom(...values), { nil: null, freq: 3 });

const isDay = (date: string | null): boolean => date !== null && date.length === 10;
const takesRegistration = (access: AccessClass): boolean =>
  access === 'ticketed' || access === 'registration_required';

/** Facts that obey 0017's rules, as the reader gives them. */
const valid = (facts: EventFacts): EventFacts => {
  const startTime = isDay(facts.date) ? facts.startTime : null;
  const timeZone = startTime === null ? null : facts.timeZone;
  const state = facts.registrationState;
  const keep = takesRegistration(facts.accessClass) || state === 'not_applicable';
  return { ...facts, startTime, timeZone, registrationState: keep ? state : 'unknown' };
};

const factsArb: fc.Arbitrary<EventFacts> = fc
  .record({
    title: fc.constantFrom(...TITLES),
    date: fc.constantFrom(...DATES),
    startTime: maybe(['19:00', '18:30']),
    timeZone: maybe(['Etc/UTC', 'Etc/GMT-10']),
    city: maybe(CITIES),
    venue: maybe(['Lantern Hall']),
    organizer: fc.constant(null),
    eventUrl: maybe(ADDRESSES),
    registrationUrl: maybe(ADDRESSES),
    livestreamUrl: maybe(ADDRESSES),
    eventClass: fc.constant('unknown' as const),
    accessClass: fc.constantFrom(...ACCESS),
    registrationState: fc.constantFrom(...STATES),
  })
  .map(valid);

const wordingArb = fc.constantFrom('plain' as const, 'hedged' as const, 'hypothetical' as const);
const noticeArb = fc.constantFrom(null, 'cancelled' as const, 'postponed' as const);

const signalArb: fc.Arbitrary<EventSignal> = fc.record({
  facts: factsArb,
  wording: wordingArb,
  attributed: fc.boolean(),
  notice: noticeArb,
});

interface RecordPart {
  readonly source: string;
  readonly authority: SourceAuthority;
  readonly url: string | null;
  readonly publishedAt: string | null;
  readonly firstSeen: string;
  readonly hash: number;
}

const recordPart: fc.Arbitrary<RecordPart> = fc.record({
  source: fc.constantFrom(...SOURCES),
  authority: fc.constantFrom(...ALL_AUTHORITIES),
  url: fc.constantFrom(...URLS),
  publishedAt: fc.constantFrom(...PUBLISHED),
  firstSeen: fc.constantFrom(...FIRST_SEEN),
  hash: fc.integer({ min: 1, max: 3 }),
});

const toRecord = (slot: number, part: RecordPart): Evidence => ({
  id: evId(slot + 1),
  source: asSourceId(part.source),
  authority: part.authority,
  itemKey: `item-${String(slot)}`,
  url: part.url,
  title: 'Harbor notice',
  publishedAt: part.publishedAt,
  firstSeen: part.firstSeen,
  match: 'name',
  excerpt: 'Mara Quill will speak at the harbor.',
  contentHash: hashOf(part.hash),
});

/** What happens to one slot of the scenario. */
interface SlotPart {
  readonly record: RecordPart;
  readonly present: boolean; // in the evidence file
  readonly owner: number | null; // the stored event that holds it
  readonly ownerFacts: EventFacts; // facts of that event when this slot creates it
  readonly storedSignal: StoredSignal | null;
  readonly kind: 'read' | 'unread' | 'none';
  readonly signal: EventSignal;
}

// The record's hash is drawn from hashOf(1..3): a stored hash from the same pool is often equal.
const storedSignalArb = (slot: number): fc.Arbitrary<StoredSignal> =>
  fc.record({
    id: fc.constant(evId(slot + 1)),
    contentHash: fc.integer({ min: 1, max: 3 }).map(hashOf),
    wording: wordingArb,
    attributed: fc.boolean(),
    livestream: fc.boolean(),
    notice: noticeArb,
  });

const slotArb = (slot: number): fc.Arbitrary<SlotPart> =>
  fc.record({
    record: recordPart,
    present: fc.boolean().map((b) => b || slot % 3 !== 2),
    owner: fc.option(fc.nat({ max: STORED_EVENTS - 1 }), { nil: null, freq: 2 }),
    ownerFacts: factsArb,
    storedSignal: fc.option(storedSignalArb(slot), { nil: null, freq: 2 }),
    kind: fc.constantFrom('read' as const, 'unread' as const, 'none' as const),
    signal: signalArb,
  });

const CONFIG_ARB: fc.Arbitrary<EventsConfig> = fc.record({
  windowDays: fc.constant(120),
  officeEnds: fc.constantFrom(null, '2026-12-10', '2027-01-01'),
  places: fc.constant([]),
  ticketHosts: fc.constant([]),
  videoHosts: fc.constant([]),
  listingSources: fc.constant([]),
});

interface Scenario {
  readonly config: EventsConfig;
  readonly today: string;
  readonly events: ReadonlyArray<EventRecord>;
  readonly signals: ReadonlyArray<StoredSignal>;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly read: ReadonlyArray<ReadSignal>;
  readonly unread: ReadonlyArray<string>;
}

const build = ([config, slots]: [EventsConfig, SlotPart[]]): Scenario => {
  const records = slots.map((part, slot) => toRecord(slot, part.record));
  const evidence = records.filter((_, slot) => slots[slot]?.present === true);
  const events: EventRecord[] = [];
  for (let owner = 0; owner < STORED_EVENTS; owner++) {
    const owned = slots.flatMap((part, slot) => (part.owner === owner ? [slot] : []));
    const [first, ...rest] = owned;
    if (first === undefined) continue;
    const creator = records[first];
    const part = slots[first];
    if (creator === undefined || part === undefined) continue;
    let event = createEvent({ evidence: creator, facts: part.ownerFacts, today: '2026-11-30' });
    for (const slot of rest) event = attachEvidence(event, evId(slot + 1));
    events.push(event);
  }
  const signals: StoredSignal[] = [];
  const read: ReadSignal[] = [];
  const unread: string[] = [];
  slots.forEach((part, slot) => {
    const id = evId(slot + 1);
    const matched = part.present && part.kind !== 'none';
    if (part.storedSignal !== null) signals.push(part.storedSignal);
    if (!matched) return;
    if (part.kind === 'read') read.push({ evidenceId: id, signal: part.signal });
    else unread.push(id);
  });
  return deepFreeze({ config, today: TODAY, events, signals, evidence, read, unread });
};

const hashOfRecord = (scenario: Scenario, id: string): string | undefined =>
  scenario.evidence.find((record) => record.id === id)?.contentHash;

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .tuple(CONFIG_ARB, fc.tuple(...Array.from({ length: SLOTS }, (_, slot) => slotArb(slot))))
  .map(build);

const shuffled = <T>(list: ReadonlyArray<T>): fc.Arbitrary<T[]> =>
  fc.shuffledSubarray([...list], { minLength: list.length });

const withShuffles = (scenario: Scenario): fc.Arbitrary<[Scenario, Scenario]> =>
  fc.tuple(
    fc.constant(scenario),
    fc
      .record({
        events: shuffled(scenario.events),
        signals: shuffled(scenario.signals),
        evidence: shuffled(scenario.evidence),
        read: shuffled(scenario.read),
        unread: shuffled(scenario.unread),
      })
      .map((lists) => deepFreeze({ ...scenario, ...lists })),
  );

const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('an encoder did not return text');
  return value;
};

const apply = (scenario: Scenario) => eventsStep(deepFreeze(scenario));

const bytesOf = (result: ReturnType<typeof apply>): readonly [string, string] => [
  text(encodeEventsFile(result.events)),
  text(encodeSignalsFile(result.signals)),
];

describe('eventsStep properties (criterion 16)', () => {
  it('any order of its input lists gives the same bytes', () => {
    fc.assert(
      fc.property(scenarioArb.chain(withShuffles), ([scenario, reordered]) => {
        expect(bytesOf(apply(reordered))).toEqual(bytesOf(apply(scenario)));
      }),
      pbtParams(),
    );
  });

  it('applying it to its own result with nothing read changes nothing', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const once = apply(scenario);
        const again = apply({
          ...scenario,
          events: once.events,
          signals: once.signals,
          read: [],
          unread: [],
        });
        expect(bytesOf(again)).toEqual(bytesOf(once));
      }),
      pbtParams(),
    );
  });

  it('applying it to its own result with the same reads changes nothing', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const once = apply(scenario);
        const again = apply({ ...scenario, events: once.events, signals: once.signals });
        expect(bytesOf(again)).toEqual(bytesOf(once));
      }),
      pbtParams(),
    );
  });

  it('a read entry’s signal ends with the record’s hash; a kept one is unchanged', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        const after = new Map(result.signals.map((one) => [one.id, one]));
        const before = new Map(scenario.signals.map((one) => [one.id, one]));
        for (const one of scenario.read) {
          expect(after.get(one.evidenceId)?.contentHash).toBe(
            hashOfRecord(scenario, one.evidenceId),
          );
        }
        for (const id of scenario.unread) {
          const old = before.get(id);
          const kept = old !== undefined && old.contentHash === hashOfRecord(scenario, id);
          expect(after.get(id)).toEqual(kept ? old : undefined);
        }
        const touched = new Set([
          ...scenario.read.map((one) => one.evidenceId),
          ...scenario.unread,
        ]);
        const present = new Set(scenario.evidence.map((record) => record.id));
        for (const old of scenario.signals) {
          if (touched.has(old.id)) continue;
          expect(after.get(old.id)).toEqual(present.has(old.id) ? old : undefined);
        }
      }),
      pbtParams(),
    );
  });

  it('every stored signal’s id is in the evidence, once', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const ids = new Set(scenario.evidence.map((record) => record.id));
        const result = apply(scenario);
        const signalIds = result.signals.map((one) => one.id);
        expect(new Set(signalIds).size).toBe(signalIds.length);
        for (const id of signalIds) expect(ids.has(id), id).toBe(true);
      }),
      pbtParams(),
    );
  });

  it('every read signal of the run is stored or kept for its entry', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        const signalIds = new Set(result.signals.map((one) => one.id));
        for (const one of scenario.read) expect(signalIds.has(one.evidenceId)).toBe(true);
        const held = new Set(result.events.flatMap((event) => event.evidence));
        for (const one of scenario.read) expect(held.has(one.evidenceId)).toBe(true);
      }),
      pbtParams(),
    );
  });

  it('every event survives the events file, every signal the signals file', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        const [events, signals] = bytesOf(result);
        const byId = [...result.events].sort((a, b) => (a.id < b.id ? -1 : 1));
        expect(decodeEventsSuccess(JSON.parse(events))).toEqual(byId);
        const sorted = [...result.signals].sort((a, b) => (a.id < b.id ? -1 : 1));
        expect(successOf(decodeSignalsFile(JSON.parse(signals)))).toEqual(sorted);
      }),
      pbtParams(),
    );
  });

  it('the scenarios are not empty: events, kept, replaced and dropped signals occur', () => {
    let withEvents = 0;
    let dropped = 0;
    let unreadChanged = 0;
    let readSame = 0;
    let readChanged = 0;
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        const stored = new Map(scenario.signals.map((one) => [one.id, one.contentHash]));
        const same = (id: string): boolean => stored.get(id) === hashOfRecord(scenario, id);
        if (result.events.length > 0) withEvents++;
        if (result.signals.length < scenario.signals.length) dropped++;
        if (scenario.unread.some((id) => stored.has(id) && !same(id))) unreadChanged++;
        if (scenario.read.some((one) => same(one.evidenceId))) readSame++;
        if (scenario.read.some((one) => stored.has(one.evidenceId) && !same(one.evidenceId))) {
          readChanged++;
        }
      }),
      { seed: pbtSeed(), numRuns: Math.max(pbtRuns(), 200) },
    );
    expect(withEvents).toBeGreaterThan(0);
    expect(dropped).toBeGreaterThan(0);
    expect(unreadChanged).toBeGreaterThan(0);
    expect(readSame).toBeGreaterThan(0);
    expect(readChanged).toBeGreaterThan(0);
  });
});
