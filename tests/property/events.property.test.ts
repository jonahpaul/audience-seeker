// Seeded properties for docs/decisions/0017: eventId (criterion 1), updateEvent (criterion 3),
// attachEvidence (criterion 4), mergeEvents (criterion 5) and the events file (criterion 6).
// Seed and run count come from tests/support/pbt.ts. The hand-worked tables these pair with
// are in tests/unit/events.*.test.ts. Every value is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import {
  attachEvidence,
  createEvent,
  encodeEventsFile,
  eventId,
  mergeAll,
  mergeEvents,
  updateEvent,
  type AccessClass,
  type AttendanceStatus,
  type ChangedField,
  type EventChange,
  type EventClass,
  type EventFacts,
  type EventRecord,
  type RegistrationState,
} from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import { asSourceId } from '../support/config-checks.js';
import {
  decodeEventsSuccess,
  EVENT_ID,
  factsOf,
  historySet,
  strictlyAscending,
} from '../support/event-checks.js';
import { pbtParams } from '../support/pbt.js';
import { asUnknown, deepFreeze } from '../support/state-checks.js';

// ---------------------------------------------------------------------------------------
// Pools. Small, so that equal values, ties and overlaps are common.

const SOURCE_POOL = ['src-1', 'src-10', 'src-001', 'src-a', 'src-ab'];
const KEY_POOL = ['0abc', 'abc', 'b', 'c', 'item-77', 'Item-77', 'tag:news.harborvale.example,1'];

/** Item keys as a feed gives them: no surrounding white space. */
const itemKey: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(...KEY_POOL),
  fc.stringMatching(/^[a-zA-Z0-9:/.,-]{1,8}$/),
);
const sourceId: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(...SOURCE_POOL),
  fc.stringMatching(/^src-[a-z0-9]{1,4}$/),
);

// Event ids, ascending. Each owns two merged ids, so merged ids never collide.
const EVENT_ID_POOL = [
  'evt-00000000000000000000000a',
  'evt-00000000000000000000001b',
  'evt-00000000000000000000002c',
  'evt-00000000000000000000003d',
  'evt-00000000000000000000004e',
];
const mergedPoolFor = (index: number): ReadonlyArray<string> => [
  `evt-1000000000000000000000${String(index)}a`,
  `evt-1000000000000000000000${String(index)}b`,
];
const ALL_MERGED = EVENT_ID_POOL.flatMap((_, index) => mergedPoolFor(index));
const OTHER_IDS = ['evt-ffffffffffffffffffffff01', 'evt-ffffffffffffffffffffff02'];
const ALL_IDS = [...EVENT_ID_POOL, ...ALL_MERGED, ...OTHER_IDS];

const EV_POOL = [
  'ev-000000000000000000000a01',
  'ev-000000000000000000000b02',
  'ev-000000000000000000000c03',
  'ev-000000000000000000000d04',
];
const EXTRA_EV = 'ev-ffffffffffffffffffffff99';

const FIRST_SEEN_POOL = ['2026-11-01', '2026-11-02', '2026-11-03'];
const TODAY = fc.constantFrom('2026-12-07', '2026-12-20');

// History entries, in an order that sorting by date, by field or by both all agree with.
const HISTORY_POOL: ReadonlyArray<EventChange> = [
  { on: '2026-11-03', field: 'city', from: null, to: 'Harborvale' },
  { on: '2026-11-06', field: 'date', from: '2026-12', to: '2026-12-14' },
  { on: '2026-11-09', field: 'venue', from: 'Lantern Hall', to: 'Boathouse Gallery' },
];

const DATE_POOL = [
  null,
  '2026-12',
  '2027-01',
  '2026-12-14',
  '2026-12-15',
  '2027-01-09',
  '2028-02-29',
];
const TIME_POOL = ['19:00', '18:30', '00:00'];
const ZONE_POOL = ['Etc/UTC', 'Etc/GMT-10', 'Etc/GMT+5'];
const TITLE_POOL = ['Harbor festival talk', 'Quay lantern walk — winter', 'Reading circle night'];
const CITY_POOL = ['Harborvale', 'Old Quay'];
const VENUE_POOL = ['Lantern Hall', 'Boathouse Gallery'];
const ORGANIZER_POOL = ['Harborvale Rowing Club', 'Old Quay Reading Circle'];
const URL_POOL = ['https://rowing.harborvale.example/a', 'http://readers.oldquay.example/b'];

const STATUSES: ReadonlyArray<AttendanceStatus> = [
  'confirmed',
  'probable',
  'lead_only',
  'cancelled',
  'postponed',
  'past',
];
const EVENT_CLASSES: ReadonlyArray<EventClass> = [
  'official_government',
  'political',
  'book_media',
  'nonprofit_civic',
  'conference',
  'media_interview',
  'virtual',
  'unknown',
];
const ACCESS_CLASSES: ReadonlyArray<AccessClass> = [
  'open_in_person',
  'ticketed',
  'registration_required',
  'livestream_only',
  'press_only',
  'unknown',
];
const REGISTRATION_STATES: ReadonlyArray<RegistrationState> = [
  'open',
  'sold_out',
  'closed',
  'not_applicable',
  'unknown',
];

// ---------------------------------------------------------------------------------------
// Generators.

const isDay = (date: string | null): date is string => date !== null && date.length === 10;

const takesRegistration = (access: string | null): boolean =>
  access === 'ticketed' || access === 'registration_required';

/** Makes facts obey rule 4 and the registration rule of rule 9. */
const valid = (facts: EventFacts): EventFacts => {
  const startTime = isDay(facts.date) ? facts.startTime : null;
  const timeZone = startTime === null ? null : facts.timeZone;
  let registrationState = facts.registrationState;
  if (!takesRegistration(facts.accessClass) && registrationState !== 'not_applicable') {
    registrationState = 'unknown';
  }
  return { ...facts, startTime, timeZone, registrationState };
};

const maybe = <T>(values: ReadonlyArray<T>): fc.Arbitrary<T | null> =>
  fc.option(fc.constantFrom(...values), { nil: null, freq: 3 });

const rawFacts = fc.record({
  title: fc.constantFrom(...TITLE_POOL),
  date: fc.constantFrom(...DATE_POOL),
  startTime: maybe(TIME_POOL),
  timeZone: maybe(ZONE_POOL),
  city: maybe(CITY_POOL),
  venue: maybe(VENUE_POOL),
  organizer: maybe(ORGANIZER_POOL),
  eventUrl: maybe(URL_POOL),
  registrationUrl: maybe(URL_POOL),
  livestreamUrl: maybe(URL_POOL),
  eventClass: fc.constantFrom(...EVENT_CLASSES),
  accessClass: fc.constantFrom(...ACCESS_CLASSES),
  registrationState: fc.constantFrom(...REGISTRATION_STATES),
});

const factsArb: fc.Arbitrary<EventFacts> = rawFacts.map(valid);

const sortedUnique = (values: ReadonlyArray<string>): string[] => [...new Set(values)].sort();

/**
 * A valid record with the id at EVENT_ID_POOL[index]: created_from is one of its evidence
 * ids, and no possible duplicate is its own id or one of the merged ids it owns.
 */
const recordAt = (index: number): fc.Arbitrary<EventRecord> => {
  const id = EVENT_ID_POOL[index] ?? 'evt-000000000000000000000000';
  const own = [id, ...mergedPoolFor(index)];
  const possible = ALL_IDS.filter((other) => !own.includes(other));
  const parts = fc.record({
    facts: factsArb,
    creator: fc.nat({ max: 2 }),
    firstSeen: fc.constantFrom(...FIRST_SEEN_POOL),
    evidence: fc.uniqueArray(fc.constantFrom(...EV_POOL), { minLength: 1, maxLength: 3 }),
    status: fc.constantFrom(...STATUSES),
    score: fc.integer({ min: 0, max: 100 }),
    mergedIds: fc.subarray([...mergedPoolFor(index)]),
    possibleDuplicateOf: fc.uniqueArray(fc.constantFrom(...possible), { maxLength: 3 }),
    changeHistory: fc.subarray([...HISTORY_POOL]),
  });
  return parts.map((part) => ({
    id,
    createdFrom: part.evidence[part.creator % part.evidence.length] ?? EXTRA_EV,
    firstSeen: part.firstSeen,
    evidence: sortedUnique(part.evidence),
    status: part.status,
    score: part.score,
    mergedIds: part.mergedIds,
    possibleDuplicateOf: sortedUnique(part.possibleDuplicateOf),
    changeHistory: part.changeHistory,
    ...part.facts,
  }));
};

const INDEX = fc.integer({ min: 0, max: EVENT_ID_POOL.length - 1 });

const anyRecord: fc.Arbitrary<EventRecord> = INDEX.chain(recordAt);

const recordsAt = (indices: ReadonlyArray<number>): fc.Arbitrary<EventRecord[]> =>
  fc.tuple(...indices.map(recordAt));

/** Two or three records with distinct ids. */
const distinctRecords = (count: number): fc.Arbitrary<EventRecord[]> =>
  fc.uniqueArray(INDEX, { minLength: count, maxLength: count }).chain(recordsAt);

/** A list of records as a valid file holds them: distinct ids. */
const listIndices = fc.uniqueArray(INDEX, { maxLength: 5 });
const recordList: fc.Arbitrary<EventRecord[]> = listIndices.chain(recordsAt);

/** The list together with the same list in another order. */
const withShuffle = (events: EventRecord[]): fc.Arbitrary<[EventRecord[], EventRecord[]]> => {
  const shuffled = fc.shuffledSubarray(events, { minLength: events.length });
  return fc.tuple(fc.constant(events), shuffled);
};

/** Keeps the given values of a shared set of facts and leaves the rest unknown. */
const masked = (record: EventRecord, truth: EventFacts, mask: ReadonlyArray<boolean>) => {
  const keep = (position: number): boolean => mask[position] ?? false;
  const date = keep(1) ? truth.date : null;
  const startTime = isDay(date) && keep(2) ? truth.startTime : null;
  const timeZone = startTime !== null && keep(3) ? truth.timeZone : null;
  const result: EventRecord = {
    ...record,
    date,
    startTime,
    timeZone,
    city: keep(4) ? truth.city : null,
    venue: keep(5) ? truth.venue : null,
    organizer: keep(6) ? truth.organizer : null,
    eventUrl: keep(7) ? truth.eventUrl : null,
    registrationUrl: keep(8) ? truth.registrationUrl : null,
    livestreamUrl: keep(9) ? truth.livestreamUrl : null,
    eventClass: keep(10) ? truth.eventClass : 'unknown',
    accessClass: keep(11) ? truth.accessClass : 'unknown',
    // A record that knows the registration state knows the access class as well.
    registrationState: keep(11) && keep(12) ? truth.registrationState : 'unknown',
  };
  return result;
};

type ConsistentParts = [EventRecord[], EventFacts, boolean[][]];

const toConsistent = ([records, truth, masks]: ConsistentParts): EventRecord[] =>
  records.map((record, index) => masked(record, truth, masks[index] ?? []));

const MASK = fc.array(fc.boolean(), { minLength: 13, maxLength: 13 });
const MASKS = fc.array(MASK, { minLength: 3, maxLength: 3 });

/**
 * Three records that each know some of one shared set of facts: no known values conflict.
 * A record that knew the registration state without the access class could make the grouping
 * matter with no conflict at all: the state is taken only when the access class merged so far
 * takes registration, and the grouping decides which record has supplied it. So none does.
 */
const consistentRecords = fc.tuple(distinctRecords(3), factsArb, MASKS).map(toConsistent);

// ---------------------------------------------------------------------------------------
// Helpers.

const idOf = (source: string, key: string): string =>
  String(asUnknown(eventId(asSourceId(source), key)));

const evidenceFor = (source: string, key: string, id: string): Evidence => ({
  id,
  source: asSourceId(source),
  authority: 'major_news',
  itemKey: key,
  url: null,
  title: 'Harbor notice',
  publishedAt: null,
  firstSeen: '2026-12-01',
  match: 'name',
  excerpt: 'Mara Quill will speak.',
  contentHash: 'a'.repeat(64),
});

const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('the encoder did not return a string');
  return value;
};

/** True when x survives a merge with y under rule 7. */
const comesFirst = (x: EventRecord, y: EventRecord): boolean => {
  if (x.firstSeen !== y.firstSeen) return x.firstSeen < y.firstSeen;
  return x.id < y.id;
};

const isKnown = (value: string | null): value is string => value !== null && value !== 'unknown';

/** A value as a history entry writes it: null for unknown. */
const asText = (value: string | null): string | null => (isKnown(value) ? value : null);

const FIELD_OF: ReadonlyArray<readonly [keyof EventFacts, ChangedField]> = [
  ['title', 'title'],
  ['city', 'city'],
  ['venue', 'venue'],
  ['organizer', 'organizer'],
  ['eventUrl', 'event_url'],
  ['registrationUrl', 'registration_url'],
  ['livestreamUrl', 'livestream_url'],
  ['eventClass', 'event_class'],
  ['accessClass', 'access_class'],
  ['registrationState', 'registration_state'],
];

interface UpdateResult {
  readonly facts: Readonly<Record<string, string | null>>;
  readonly added: ReadonlyArray<EventChange>;
}

/**
 * Rule 5 worked out independently: the facts after the update and the entries it adds. The
 * incoming facts are valid, so none of them is unstorable. When the access class changes to
 * one that takes no registration, the state becomes not_applicable with its own entry. With
 * `broad` false, that happens only when the stored class took registration; the note does not
 * say which applies to a move between two classes that both take none.
 */
const updateOracle = (
  stored: EventRecord,
  incoming: EventFacts,
  today: string,
  broad: boolean,
): UpdateResult => {
  const facts: Record<string, string | null> = { ...factsOf(stored) };
  const added: EventChange[] = [];
  const set = (key: keyof EventFacts, field: ChangedField, value: string | null): void => {
    const old = facts[key] ?? null;
    if (old === value) return;
    added.push({ on: today, field, from: asText(old), to: asText(value) });
    facts[key] = value;
  };
  for (const [key, field] of FIELD_OF) {
    const value = incoming[key];
    if (isKnown(value)) set(key, field, value);
  }
  const access = facts['accessClass'] ?? null;
  const moved = access !== stored.accessClass && !takesRegistration(access);
  if (moved && (broad || takesRegistration(stored.accessClass))) {
    set('registrationState', 'registration_state', 'not_applicable');
  }
  const newDate = incoming.date;
  const oldDate = stored.date;
  if (newDate !== null) {
    const agrees = newDate.length === 7 && isDay(oldDate) && oldDate.startsWith(`${newDate}-`);
    if (!agrees && newDate !== oldDate) {
      set('date', 'date', newDate);
      if (!isDay(newDate)) {
        set('startTime', 'start_time', null);
        set('timeZone', 'time_zone', null);
      }
    }
  }
  if (incoming.startTime !== null) set('startTime', 'start_time', incoming.startTime);
  if (incoming.timeZone !== null) set('timeZone', 'time_zone', incoming.timeZone);
  return { facts, added };
};

/** What updateEvent never changes. */
const keptByUpdate = (event: EventRecord): unknown => ({
  id: event.id,
  createdFrom: event.createdFrom,
  firstSeen: event.firstSeen,
  evidence: event.evidence,
  mergedIds: event.mergedIds,
});

const identity = (event: EventRecord): unknown => [event.id, event.createdFrom, event.firstSeen];

const fill = <T extends string | null>(own: T, other: T): T => (isKnown(own) ? own : other);

/**
 * The facts of merging the survivor s with o, as rule 7 and both "Settled" sections of the
 * note say: known values kept and unknown ones filled; a day in the survivor's month taken,
 * otherwise the survivor's date; a time only from the same day; a zone only with the other's
 * own time; the registration state only where the merged access class takes registration.
 */
const mergeFactsOracle = (s: EventFacts, o: EventFacts): EventFacts => {
  let date = s.date ?? o.date;
  const month = s.date !== null && s.date.length === 7 ? s.date : null;
  if (month !== null && isDay(o.date) && o.date.startsWith(`${month}-`)) date = o.date;
  const sameDay = isDay(o.date) && o.date === date;
  const startTime = s.startTime ?? (sameDay ? o.startTime : null);
  const zoneTravels = sameDay && o.startTime !== null && o.startTime === startTime;
  const accessClass = fill(s.accessClass, o.accessClass);
  const stateTravels = !isKnown(s.registrationState) && takesRegistration(accessClass);
  return {
    title: s.title,
    date,
    startTime,
    timeZone: s.timeZone ?? (zoneTravels ? o.timeZone : null),
    city: fill(s.city, o.city),
    venue: fill(s.venue, o.venue),
    organizer: fill(s.organizer, o.organizer),
    eventUrl: fill(s.eventUrl, o.eventUrl),
    registrationUrl: fill(s.registrationUrl, o.registrationUrl),
    livestreamUrl: fill(s.livestreamUrl, o.livestreamUrl),
    eventClass: fill(s.eventClass, o.eventClass),
    accessClass,
    registrationState: stateTravels ? o.registrationState : s.registrationState,
  };
};

const entryKey = (entry: EventChange): string => JSON.stringify(entry);

/** Rule 7 worked out independently for two records with distinct ids. */
const mergeOracle = (a: EventRecord, b: EventRecord): void => {
  const result = mergeEvents(deepFreeze(a), deepFreeze(b));
  const [s, o] = comesFirst(a, b) ? [a, b] : [b, a];

  expect(identity(result)).toEqual(identity(s));
  expect([result.status, result.score]).toEqual([s.status, s.score]);

  const merged = sortedUnique([...a.mergedIds, ...b.mergedIds, o.id]);
  expect(result.mergedIds).toEqual(merged);
  expect(result.evidence).toEqual(sortedUnique([...a.evidence, ...b.evidence]));
  const removed = new Set([s.id, ...merged]);
  const possible = sortedUnique([...a.possibleDuplicateOf, ...b.possibleDuplicateOf]);
  expect(result.possibleDuplicateOf).toEqual(possible.filter((id) => !removed.has(id)));

  const joined = new Set([...a.changeHistory, ...b.changeHistory].map(entryKey));
  const unique = HISTORY_POOL.filter((entry) => joined.has(entryKey(entry)));
  expect(historySet(result.changeHistory)).toEqual(historySet(unique));
  expect(result.changeHistory).toHaveLength(unique.length);

  expect(factsOf(result)).toEqual(mergeFactsOracle(s, o));
};

const byMergeOrder = (x: EventRecord, y: EventRecord): number =>
  Number(comesFirst(y, x)) - Number(comesFirst(x, y));

const kept = (event: EventRecord): unknown => [event.status, event.score, event.title];

/** mergeAll worked out independently: sorted, each value from the earliest knower. */
const mergeAllOracle = (events: ReadonlyArray<EventRecord>): void => {
  const sorted = [...events].sort(byMergeOrder);
  const [head, ...rest] = sorted;
  if (head === undefined) throw new Error('a list of at least one record expected');
  const result = mergeAll(deepFreeze([...events]));
  if (result === null) throw new Error('mergeAll gave null for a non-empty list');
  expect(identity(result)).toEqual(identity(head));
  expect(kept(result)).toEqual(kept(head));
  const others = rest.map((event) => event.id);
  const merged = sortedUnique([...events.flatMap((event) => event.mergedIds), ...others]);
  expect(result.mergedIds).toEqual(merged);
  expect(result.evidence).toEqual(sortedUnique(events.flatMap((event) => event.evidence)));
  // Merged from the first to the last, the earliest record always the survivor.
  expect(factsOf(result)).toEqual(rest.reduce(mergeFactsOracle, factsOf(head)));
  // So a plain value comes from its earliest knower.
  for (const [key] of FIELD_OF) {
    if (key === 'registrationState') continue;
    const knower = sorted.find((event) => isKnown(event[key]));
    expect(result[key], key).toBe(knower === undefined ? head[key] : knower[key]);
  }
};

// ---------------------------------------------------------------------------------------

describe('eventId properties (criterion 1, C04)', () => {
  it('equal pairs give equal ids, different pairs different ids, of the stated form', () => {
    fc.assert(
      fc.property(sourceId, itemKey, sourceId, itemKey, (s1, k1, s2, k2) => {
        const first = idOf(s1, k1);
        const second = idOf(s2, k2);
        expect(first).toMatch(EVENT_ID);
        expect(second).toMatch(EVENT_ID);
        expect(first === second).toBe(s1 === s2 && k1 === k2);
        expect(idOf(s1, k1)).toBe(first);
      }),
      pbtParams(),
    );
  });

  it('createEvent takes that id, and no update or merge changes it', () => {
    const scenario = fc.record({
      source: sourceId,
      key: itemKey,
      facts: factsArb,
      steps: fc.array(fc.tuple(factsArb, TODAY), { maxLength: 4 }),
      other: anyRecord,
    });
    fc.assert(
      fc.property(scenario, ({ source, key, facts, steps, other }) => {
        const id = idOf(source, key);
        const evidence = evidenceFor(source, key, EXTRA_EV);
        const input = deepFreeze({ evidence, facts, today: '2026-11-01' });
        let event = deepFreeze(createEvent(input));
        expect(event.id).toBe(id);
        for (const [next, today] of steps) {
          event = deepFreeze(updateEvent(event, deepFreeze(next), today));
          expect(event.id).toBe(id);
        }
        const merged = mergeEvents(event, deepFreeze(other));
        expect(merged.id).toBe(comesFirst(other, event) ? other.id : id);
      }),
      pbtParams(),
    );
  });
});

describe('updateEvent properties (criterion 3, C05)', () => {
  it('matches rule 5 worked out independently, field by field and entry by entry', () => {
    // historySet keeps repeats, so comparing it compares the number of entries too.
    const outcome = (facts: unknown, history: ReadonlyArray<EventChange>): unknown => ({
      facts,
      history: historySet(history),
    });
    fc.assert(
      fc.property(anyRecord, factsArb, TODAY, (stored, facts, today) => {
        const result = updateEvent(deepFreeze(stored), deepFreeze(facts), today);
        // Where the note leaves the reading open, either outcome is accepted.
        const readings = [true, false].map((broad) => {
          const expected = updateOracle(stored, facts, today, broad);
          return outcome(expected.facts, [...stored.changeHistory, ...expected.added]);
        });
        expect(readings).toContainEqual(outcome(factsOf(result), result.changeHistory));
      }),
      pbtParams(),
    );
  });

  it('applying the same facts twice equals applying them once, on any later day', () => {
    fc.assert(
      fc.property(anyRecord, factsArb, TODAY, TODAY, (stored, facts, first, second) => {
        const once = deepFreeze(updateEvent(deepFreeze(stored), deepFreeze(facts), first));
        expect(updateEvent(once, facts, second)).toEqual(once);
      }),
      pbtParams(),
    );
  });

  it('facts equal to what is stored give an equal record', () => {
    fc.assert(
      fc.property(anyRecord, TODAY, (stored, today) => {
        const frozen = deepFreeze(stored);
        expect(updateEvent(frozen, deepFreeze(factsOf(stored)), today)).toEqual(stored);
      }),
      pbtParams(),
    );
  });

  it('never changes id, createdFrom, firstSeen, evidence or mergedIds', () => {
    fc.assert(
      fc.property(anyRecord, factsArb, TODAY, (stored, facts, today) => {
        const result = updateEvent(deepFreeze(stored), deepFreeze(facts), today);
        expect(keptByUpdate(result)).toEqual(keptByUpdate(stored));
      }),
      pbtParams(),
    );
  });
});

describe('attachEvidence properties (criterion 4)', () => {
  it('gives the sorted union without repeats, in any order, and changes nothing else', () => {
    const ids = fc.array(fc.constantFrom(...EV_POOL, EXTRA_EV), { maxLength: 6 });
    fc.assert(
      fc.property(anyRecord, ids, (stored, added) => {
        const attachAll = (order: ReadonlyArray<string>): EventRecord => {
          let event = deepFreeze(stored);
          for (const id of order) event = deepFreeze(attachEvidence(event, id));
          return event;
        };
        const result = attachAll(added);
        expect(result.evidence).toEqual(sortedUnique([...stored.evidence, ...added]));
        expect(strictlyAscending(result.evidence)).toBe(true);
        expect(attachAll([...added].reverse())).toEqual(result);
        expect(attachAll([...added, ...added])).toEqual(result);
        expect({ ...result, evidence: stored.evidence }).toEqual(stored);
      }),
      pbtParams(),
    );
  });
});

describe('mergeEvents properties (criterion 5, C06)', () => {
  it('follows rule 7 worked out independently', () => {
    fc.assert(
      fc.property(distinctRecords(2), ([a, b]) => {
        if (a === undefined || b === undefined) throw new Error('two records expected');
        mergeOracle(a, b);
      }),
      pbtParams(),
    );
  });

  it('does not depend on argument order', () => {
    fc.assert(
      fc.property(distinctRecords(2), ([a, b]) => {
        if (a === undefined || b === undefined) throw new Error('two records expected');
        const forward = mergeEvents(deepFreeze(a), deepFreeze(b));
        const backward = mergeEvents(deepFreeze(b), deepFreeze(a));
        expect(backward).toEqual(forward);
      }),
      pbtParams(),
    );
  });

  it('gives one record in any grouping of three records that do not conflict', () => {
    fc.assert(
      fc.property(consistentRecords, ([a, b, c]) => {
        if (a === undefined || b === undefined || c === undefined) {
          throw new Error('three records expected');
        }
        const [x, y, z] = [deepFreeze(a), deepFreeze(b), deepFreeze(c)];
        const left = mergeEvents(deepFreeze(mergeEvents(x, y)), z);
        const right = mergeEvents(x, deepFreeze(mergeEvents(y, z)));
        const across = mergeEvents(deepFreeze(mergeEvents(x, z)), y);
        expect(right).toEqual(left);
        expect(across).toEqual(left);
      }),
      pbtParams(),
    );
  });

  it('gives one identity, title, status, score and lists in any grouping of three', () => {
    const skeleton = (event: EventRecord): unknown => ({
      id: event.id,
      createdFrom: event.createdFrom,
      firstSeen: event.firstSeen,
      status: event.status,
      score: event.score,
      title: event.title,
      evidence: event.evidence,
      mergedIds: event.mergedIds,
      possibleDuplicateOf: event.possibleDuplicateOf,
      changeHistory: event.changeHistory,
    });
    fc.assert(
      fc.property(distinctRecords(3), ([a, b, c]) => {
        if (a === undefined || b === undefined || c === undefined) {
          throw new Error('three records expected');
        }
        const [x, y, z] = [deepFreeze(a), deepFreeze(b), deepFreeze(c)];
        const left = mergeEvents(deepFreeze(mergeEvents(x, y)), z);
        const right = mergeEvents(x, deepFreeze(mergeEvents(y, z)));
        expect(skeleton(right)).toEqual(skeleton(left));
      }),
      pbtParams(),
    );
  });

  it('a record merged with itself is unchanged', () => {
    fc.assert(
      fc.property(anyRecord, (event) => {
        const frozen = deepFreeze(event);
        expect(mergeEvents(frozen, frozen)).toEqual(event);
        expect(mergeEvents(frozen, deepFreeze(structuredClone(event)))).toEqual(event);
      }),
      pbtParams(),
    );
  });
});

/** One to four records with distinct ids, together with the same records in another order. */
const groupSize = fc.integer({ min: 1, max: 4 });
const group = groupSize.chain(distinctRecords);
const groupAndShuffle = group.chain(withShuffle);

describe('mergeAll properties (rule 7, C06)', () => {
  it('gives the same record for any order of the list, even when the records disagree', () => {
    fc.assert(
      fc.property(groupAndShuffle, ([events, shuffled]) => {
        const once = mergeAll(deepFreeze(events));
        expect(once).not.toBeNull();
        expect(mergeAll(deepFreeze(shuffled))).toEqual(once);
      }),
      pbtParams(),
    );
  });

  it('keeps the earliest record’s identity and each value from its earliest knower', () => {
    fc.assert(
      fc.property(groupAndShuffle, ([events]) => {
        mergeAllOracle(events);
      }),
      pbtParams(),
    );
  });

  it('gives what mergeEvents gives for two records', () => {
    fc.assert(
      fc.property(distinctRecords(2), ([a, b]) => {
        if (a === undefined || b === undefined) throw new Error('two records expected');
        const pair = mergeEvents(deepFreeze(a), deepFreeze(b));
        expect(mergeAll(deepFreeze([a, b]))).toEqual(pair);
        expect(mergeAll(deepFreeze([b, a]))).toEqual(pair);
      }),
      pbtParams(),
    );
  });

  it('gives an equal record for one record, and null for none', () => {
    fc.assert(
      fc.property(anyRecord, (event) => {
        expect(mergeAll(deepFreeze([event]))).toEqual(event);
        expect(mergeAll([])).toBeNull();
      }),
      pbtParams(),
    );
  });
});

// Values a fetched entry may carry that no record may hold.
const BAD_DATES = ['2026-02-30', '2026-13', '2026-00', '12/14/2026', 'next week', ''];
const BAD_TIMES = ['25:00', '19:60', '7pm', '19:00:00'];
const BAD_ZONES = ['Planted/Nowhere', '+05:00', 'harbor time', ''];
const BAD_URLS = [
  'javascript:alert(1)',
  'ftp://files.harborvale.example/a',
  'https://reader@rowing.harborvale.example/a',
  `https://rowing.harborvale.example/${'a'.repeat(2000)}`,
  'not an address',
  '',
];
const BLANKS = ['', '   ', '​⁠', '\n\t'];

const wild = <T>(good: ReadonlyArray<T>, bad: ReadonlyArray<T>): fc.Arbitrary<T | null> =>
  fc.oneof(maybe(good), fc.constantFrom(...bad));

/** Facts with no rule applied: a time on a month, open on an event open to all, and so on. */
const wildFacts: fc.Arbitrary<EventFacts> = fc.record({
  title: fc.constantFrom(...TITLE_POOL, ...BLANKS, 't'.repeat(301)),
  date: fc.constantFrom(...DATE_POOL, ...BAD_DATES),
  startTime: wild(TIME_POOL, BAD_TIMES),
  timeZone: wild(ZONE_POOL, BAD_ZONES),
  city: wild(CITY_POOL, BLANKS),
  venue: wild(VENUE_POOL, BLANKS),
  organizer: wild(ORGANIZER_POOL, ['c'.repeat(201), ...BLANKS]),
  eventUrl: wild(URL_POOL, BAD_URLS),
  registrationUrl: wild(URL_POOL, BAD_URLS),
  livestreamUrl: wild(URL_POOL, BAD_URLS),
  eventClass: fc.constantFrom(...EVENT_CLASSES),
  accessClass: fc.constantFrom(...ACCESS_CLASSES),
  registrationState: fc.constantFrom(...REGISTRATION_STATES),
});

/** The record is one the decoder accepts, and it comes back unchanged. */
const expectStorable = (event: EventRecord): void => {
  const decoded = decodeEventsSuccess(JSON.parse(text(encodeEventsFile([event]))));
  expect(decoded).toEqual([event]);
};

describe('every record the module returns can be stored (settled while the code was written)', () => {
  it('createEvent, from valid facts and from facts that break the rules', () => {
    const evidenceTitle = fc.constantFrom('Harbor notice', '   ');
    fc.assert(
      fc.property(fc.oneof(factsArb, wildFacts), evidenceTitle, TODAY, (facts, title, today) => {
        const evidence = { ...evidenceFor('src-1', 'item-77', EXTRA_EV), title };
        expectStorable(createEvent(deepFreeze({ evidence, facts, today })));
      }),
      pbtParams(),
    );
  });

  it('updateEvent, from a valid record and valid or rule-breaking facts', () => {
    fc.assert(
      fc.property(anyRecord, fc.oneof(factsArb, wildFacts), TODAY, (stored, facts, today) => {
        expectStorable(updateEvent(deepFreeze(stored), deepFreeze(facts), today));
      }),
      pbtParams(),
    );
  });

  it('mergeEvents, from two valid records', () => {
    fc.assert(
      fc.property(distinctRecords(2), ([a, b]) => {
        if (a === undefined || b === undefined) throw new Error('two records expected');
        expectStorable(mergeEvents(deepFreeze(a), deepFreeze(b)));
      }),
      pbtParams(),
    );
  });

  it('mergeAll, from a group of valid records', () => {
    fc.assert(
      fc.property(group, (events) => {
        const result = mergeAll(deepFreeze(events));
        if (result === null) throw new Error('mergeAll gave null for a non-empty list');
        expectStorable(result);
      }),
      pbtParams(),
    );
  });

  it('a chain of updates and merges', () => {
    const steps = fc.array(fc.tuple(fc.oneof(factsArb, wildFacts), TODAY), { maxLength: 3 });
    fc.assert(
      fc.property(distinctRecords(2), steps, ([a, b], updates) => {
        if (a === undefined || b === undefined) throw new Error('two records expected');
        let event = deepFreeze(a);
        for (const [facts, today] of updates) {
          event = deepFreeze(updateEvent(event, deepFreeze(facts), today));
        }
        expectStorable(mergeEvents(event, deepFreeze(b)));
      }),
      pbtParams(),
    );
  });
});

describe('events file bytes are stable (criterion 6, C07, C13)', () => {
  it('decoding what was encoded gives equal records and the same bytes again', () => {
    fc.assert(
      fc.property(recordList, (events) => {
        const first = text(encodeEventsFile(deepFreeze(events)));
        const decoded = decodeEventsSuccess(JSON.parse(first));
        const byId = [...events].sort((x, y) => Number(x.id > y.id) - Number(x.id < y.id));
        expect(decoded).toEqual(byId);
        expect(text(encodeEventsFile(decoded))).toBe(first);
      }),
      pbtParams(),
    );
  });

  it('gives the same bytes whatever the order of the events', () => {
    fc.assert(
      fc.property(recordList.chain(withShuffle), ([events, shuffled]) => {
        expect(text(encodeEventsFile(shuffled))).toBe(text(encodeEventsFile(events)));
      }),
      pbtParams(),
    );
  });
});
