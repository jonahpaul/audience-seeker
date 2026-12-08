// Seeded properties for docs/decisions/0019, criterion 9 (C04, C05, C06), with the symmetry of
// likeness from criterion 1. Seed and run count come from tests/support/pbt.ts. The hand-worked
// scenarios these pair with are in tests/unit/event-match.*.test.ts. Every value is invented;
// hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import {
  comparableUrl,
  likeness,
  titleWords,
  type Sighting,
} from '../../src/domain/event-match.js';
import {
  attachEvidence,
  createEvent,
  encodeEventsFile,
  eventId,
  mergeEvents,
  type AccessClass,
  type EventClass,
  type EventFacts,
  type EventRecord,
  type RegistrationState,
} from '../../src/domain/events.js';
import { asSourceId } from '../support/config-checks.js';
import { decodeEventsSuccess, strictlyAscending } from '../support/event-checks.js';
import {
  addressByNote,
  evidence,
  expectedResult,
  FUNCTION_WORDS,
  likenessByNote,
  run,
  sortedUnique,
  unchanged,
  wordsByNote,
} from '../support/match-checks.js';
import { pbtParams, pbtRuns, pbtSeed } from '../support/pbt.js';
import { asUnknown, deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-12-07';
const LATER = '2026-12-21';

// ---------------------------------------------------------------------------------------
// Pools. Small, so that shared addresses, alike titles, equal days and ties are common.

const TITLES = [
  'Harbor festival talk',
  'The harbor festival talk',
  'Harbor festival talk evening',
  'Festival talk',
  'Quay lantern walk',
  'Lantern walk on the quay',
  'Reading circle night',
];
const DATES = [null, '2026-12', '2027-01', '2026-12-14', '2026-12-15', '2027-01-09'];
const TIMES = ['19:00', '18:30'];
const ZONES = ['Etc/UTC', 'Etc/GMT-10'];
const CITIES = ['Harborvale', 'HARBORVALE', 'Old Quay'];
const VENUES = ['Lantern Hall', 'Boathouse Gallery'];
// Addresses equal after rule 1's cleaning, and some that are not.
const ADDRESSES = [
  'https://tickets.harborvale.example/a',
  'HTTPS://Tickets.Harborvale.example/a/',
  'https://tickets.harborvale.example/a#seats',
  'https://tickets.harborvale.example/b',
  'http://stream.oldquay.example/c?day=1',
  // Two that never compare: user information, and a scheme other than http and https.
  'https://guest@tickets.harborvale.example/a',
  'ftp://tickets.harborvale.example/a',
];
const PUBLISHED = [
  null,
  '2026-12-01T06:00:00.000Z',
  '2026-12-01T09:00:00.000Z',
  '2026-12-01T18:30:00.000Z',
];
const ENTRY_URLS = [null, 'https://news.harborvale.example/a', 'https://news.oldquay.example/b'];
const FIRST_SEEN = ['2026-11-01', '2026-11-02', '2026-11-03'];

const EVENT_CLASSES: ReadonlyArray<EventClass> = ['nonprofit_civic', 'conference', 'unknown'];
const ACCESS_CLASSES: ReadonlyArray<AccessClass> = [
  'open_in_person',
  'ticketed',
  'registration_required',
  'unknown',
];
const STATES: ReadonlyArray<RegistrationState> = ['open', 'sold_out', 'not_applicable', 'unknown'];

const SIGHTING_SLOTS = 7;
const STORED_SLOTS = 4;

// Evidence ids: 'ev-' and 24 hex characters, of three disjoint kinds.
const ZEROS = '0'.repeat(22);
const sightingEvidenceId = (i: number): string => `ev-a${String(i)}${ZEROS}`;
const storedEvidenceId = (k: number): string => `ev-c${String(k)}${ZEROS}`;
const hiddenEvidenceId = (k: number): string => `ev-d${String(k)}${ZEROS}`;

const isDay = (date: string | null): date is string => date !== null && date.length === 10;
const takesRegistration = (access: AccessClass): boolean =>
  access === 'ticketed' || access === 'registration_required';

/** Makes facts obey 0017's rule 4 and the registration rule, as a stored record does. */
const valid = (facts: EventFacts): EventFacts => {
  const startTime = isDay(facts.date) ? facts.startTime : null;
  const timeZone = startTime === null ? null : facts.timeZone;
  const state = facts.registrationState;
  const keep = takesRegistration(facts.accessClass) || state === 'not_applicable';
  const registrationState = keep ? state : 'unknown';
  return { ...facts, startTime, timeZone, registrationState };
};

const maybe = <T>(values: ReadonlyArray<T>): fc.Arbitrary<T | null> =>
  fc.option(fc.constantFrom(...values), { nil: null, freq: 3 });

const rawFacts = fc.record({
  title: fc.constantFrom(...TITLES),
  date: fc.constantFrom(...DATES),
  startTime: maybe(TIMES),
  timeZone: maybe(ZONES),
  city: maybe(CITIES),
  venue: maybe(VENUES),
  organizer: fc.constant(null),
  eventUrl: maybe(ADDRESSES),
  registrationUrl: maybe(ADDRESSES),
  livestreamUrl: maybe(ADDRESSES),
  eventClass: fc.constantFrom(...EVENT_CLASSES),
  accessClass: fc.constantFrom(...ACCESS_CLASSES),
  registrationState: fc.constantFrom(...STATES),
});

const factsArb: fc.Arbitrary<EventFacts> = rawFacts.map(valid);

// ---------------------------------------------------------------------------------------
// Any scenario: stored events (some merged before, some holding a sighting's evidence id,
// some listing another as a possible duplicate) and a run's sightings.

interface SightingPart {
  readonly slot: number;
  readonly facts: EventFacts;
  readonly publishedAt: string | null;
  readonly url: string | null;
  readonly owner: number | null;
  readonly changed: boolean;
}

interface HiddenPart {
  readonly facts: EventFacts;
  readonly firstSeen: string;
}

interface StoredPart {
  readonly slot: number;
  readonly facts: EventFacts;
  readonly firstSeen: string;
  readonly hidden: HiddenPart | null;
  readonly lists: number | null;
}

interface Scenario {
  readonly events: ReadonlyArray<EventRecord>;
  readonly sightings: ReadonlyArray<Sighting>;
}

const storedSlot = fc.nat({ max: STORED_SLOTS - 1 });
const hiddenPart: fc.Arbitrary<HiddenPart> = fc.record({
  facts: factsArb,
  firstSeen: fc.constantFrom(...FIRST_SEEN),
});

const sightingPart = (slot: number): fc.Arbitrary<SightingPart> =>
  fc.record({
    slot: fc.constant(slot),
    facts: factsArb,
    publishedAt: fc.constantFrom(...PUBLISHED),
    url: fc.constantFrom(...ENTRY_URLS),
    owner: fc.option(storedSlot, { nil: null, freq: 2 }),
    changed: fc.boolean(),
  });

const storedPart = (slot: number): fc.Arbitrary<StoredPart> =>
  fc.record({
    slot: fc.constant(slot),
    facts: factsArb,
    firstSeen: fc.constantFrom(...FIRST_SEEN),
    hidden: fc.option(hiddenPart, { nil: null, freq: 3 }),
    lists: fc.option(storedSlot, { nil: null, freq: 2 }),
  });

const slots = (max: number, maxLength: number): fc.Arbitrary<number[]> =>
  fc.uniqueArray(fc.nat({ max: max - 1 }), { maxLength });

const storedParts = (indices: number[]): fc.Arbitrary<StoredPart[]> =>
  fc.tuple(...indices.map(storedPart));

const sightingParts = (indices: number[]): fc.Arbitrary<SightingPart[]> =>
  fc.tuple(...indices.map(sightingPart));

const toSighting = (part: SightingPart): Sighting => {
  const spec = {
    id: sightingEvidenceId(part.slot),
    source: `src-s${String(part.slot)}`,
    itemKey: `item-${String(part.slot)}`,
    url: part.url,
    publishedAt: part.publishedAt,
  };
  return deepFreeze({ evidence: evidence(spec), facts: part.facts, changed: part.changed });
};

const storedEvent = (part: StoredPart, owned: ReadonlyArray<SightingPart>): EventRecord => {
  const own = evidence({
    id: storedEvidenceId(part.slot),
    source: `src-e${String(part.slot)}`,
    itemKey: `stored-${String(part.slot)}`,
  });
  let event = createEvent({ evidence: own, facts: part.facts, today: part.firstSeen });
  if (part.hidden !== null) {
    const hidden = evidence({
      id: hiddenEvidenceId(part.slot),
      source: `src-h${String(part.slot)}`,
      itemKey: `hidden-${String(part.slot)}`,
    });
    const facts = part.hidden.facts;
    const other = createEvent({ evidence: hidden, facts, today: part.hidden.firstSeen });
    event = mergeEvents(event, other);
  }
  for (const one of owned) event = attachEvidence(event, sightingEvidenceId(one.slot));
  return event;
};

type ScenarioParts = [StoredPart[], SightingPart[]];

const buildScenario = ([stored, seen]: ScenarioParts): Scenario => {
  const sightings = seen.map(toSighting);
  const built = stored.map((part) => {
    const owned = seen.filter((one) => one.owner === part.slot);
    return { part, event: storedEvent(part, owned) };
  });
  const idAt = new Map(built.map(({ part, event }) => [part.slot, event.id]));
  const events = built.map(({ part, event }) => {
    const listed = part.lists === null ? undefined : idAt.get(part.lists);
    if (listed === undefined || listed === event.id) return event;
    const possibleDuplicateOf = sortedUnique([...event.possibleDuplicateOf, listed]);
    return { ...event, possibleDuplicateOf };
  });
  return deepFreeze({ events, sightings });
};

const anyStored = slots(STORED_SLOTS, STORED_SLOTS).chain(storedParts);
const anySightings = slots(SIGHTING_SLOTS, 6).chain(sightingParts);
const scenarioArb: fc.Arbitrary<Scenario> = fc.tuple(anyStored, anySightings).map(buildScenario);

/** The scenario together with both of its lists in another order. */
const withShuffles = (scenario: Scenario): fc.Arbitrary<[Scenario, Scenario]> => {
  const events = fc.shuffledSubarray([...scenario.events], { minLength: scenario.events.length });
  const sightings = fc.shuffledSubarray([...scenario.sightings], {
    minLength: scenario.sightings.length,
  });
  const shuffled = fc.record({ events, sightings });
  return fc.tuple(fc.constant(scenario), shuffled);
};

const text = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('the encoder did not return a string');
  return value;
};

const apply = (scenario: Scenario, today = TODAY): ReadonlyArray<EventRecord> =>
  run(scenario.events, scenario.sightings, today);

const idOf = (source: string, itemKey: string): string =>
  String(asUnknown(eventId(asSourceId(source), itemKey)));

// ---------------------------------------------------------------------------------------

const anyTitle = fc.oneof(fc.constantFrom(...TITLES), fc.string({ maxLength: 40 }));
const oddAddress = fc.constantFrom(null, 'not an address', 'https://x.example/');

type WildParts = [EventFacts, string, string | null];

const withTitleAndAddress = ([facts, title, eventUrl]: WildParts): EventFacts => {
  return { ...facts, title, eventUrl: eventUrl ?? facts.eventUrl };
};

const wildParts = fc.tuple(factsArb, anyTitle, oddAddress);
const wildFacts: fc.Arbitrary<EventFacts> = wildParts.map(withTitleAndAddress);

describe('likeness is symmetric (criterion 1)', () => {
  it('gives the same answer both ways round, for pool facts and for any title', () => {
    const anyFacts = fc.oneof(factsArb, wildFacts);
    fc.assert(
      fc.property(anyFacts, anyFacts, (a, b) => {
        const forward = likeness(deepFreeze(a), deepFreeze(b));
        expect(['same', 'possible', 'different']).toContain(forward);
        expect(likeness(b, a)).toBe(forward);
      }),
      pbtParams(),
    );
  });
});

// Pieces of titles: words, function words, digits, accents, combining marks with and without
// a composed form, compatibility characters, punctuation and white space.
const TITLE_PIECES = [
  'harbor',
  'Festival',
  'TALK',
  'quay',
  'into',
  ...FUNCTION_WORDS,
  'The',
  '2026',
  'café',
  'café',
  'barq̃a',
  'x̃̃',
  '̃',
  'ﬁreside',
  'Ｈａｒｂｏｒ',
  '²',
  ' ',
  '-',
  ': ',
  '\t',
  '!',
  '_',
];
const titleArb = fc
  .array(fc.constantFrom(...TITLE_PIECES), { maxLength: 10 })
  .map((pieces) => pieces.join(''));

const URL_POOL = [
  ...ADDRESSES,
  null,
  '',
  'not an address',
  'https://rowing.harborvale.example/events/festival-talk/?day=2#map',
  'https://ROWING.harborvale.example/events/festival-talk?day=2',
  'https://guest:lantern@rowing.harborvale.example/events/festival-talk',
  'mailto:desk@harborvale.example',
  `https://rowing.harborvale.example/${'p'.repeat(1966)}`,
  `https://rowing.harborvale.example/${'p'.repeat(1967)}`,
];

describe('the module compares as the note says (criteria 1 and 2)', () => {
  it('titleWords gives the words of rule 4', () => {
    fc.assert(
      fc.property(titleArb, (title) => {
        expect([...titleWords(title)].sort(), title).toEqual([...wordsByNote(title)].sort());
      }),
      pbtParams(),
    );
  });

  it('comparableUrl compares addresses as rule 1 does', () => {
    const address = fc.constantFrom(...URL_POOL);
    fc.assert(
      fc.property(address, address, (x, y) => {
        expect(comparableUrl(x) === null, String(x)).toBe(addressByNote(x) === null);
        const equal = comparableUrl(x) !== null && comparableUrl(x) === comparableUrl(y);
        const byNote = addressByNote(x) !== null && addressByNote(x) === addressByNote(y);
        expect(equal, `${String(x)} and ${String(y)}`).toBe(byNote);
      }),
      pbtParams(),
    );
  });

  it('likeness gives what rules 1 to 4 give', () => {
    const withTitle = ([facts, title]: [EventFacts, string]): EventFacts => ({ ...facts, title });
    const anyFacts = fc.oneof(factsArb, wildFacts, fc.tuple(factsArb, titleArb).map(withTitle));
    fc.assert(
      fc.property(anyFacts, anyFacts, (a, b) => {
        expect(likeness(deepFreeze(a), deepFreeze(b))).toBe(likenessByNote(a, b));
      }),
      pbtParams(),
    );
  });
});

describe('applySightings properties (criterion 9)', () => {
  it('any order of events and sightings gives the same encoded file (rule 10, C06)', () => {
    fc.assert(
      fc.property(scenarioArb.chain(withShuffles), ([scenario, shuffled]) => {
        const bytes = text(encodeEventsFile(apply(scenario)));
        expect(text(encodeEventsFile(apply(shuffled)))).toBe(bytes);
      }),
      pbtParams(),
    );
  });

  it('every resulting record survives encodeEventsFile and decodeEventsFile', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        const bytes = text(encodeEventsFile(result));
        expect(decodeEventsSuccess(JSON.parse(bytes))).toEqual(result);
      }),
      pbtParams(),
    );
  });

  it('the result is sorted by id, with no id twice', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        expect(strictlyAscending(result.map((event) => event.id))).toBe(true);
      }),
      pbtParams(),
    );
  });

  it('every evidence id of every sighting is in exactly one event', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        for (const one of scenario.sightings) {
          const holders = result.filter((event) => event.evidence.includes(one.evidence.id));
          expect(holders, one.evidence.id).toHaveLength(1);
        }
      }),
      pbtParams(),
    );
  });

  it('every stored evidence id is still in exactly one event', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        for (const id of sortedUnique(scenario.events.flatMap((event) => event.evidence))) {
          const holders = result.filter((event) => event.evidence.includes(id));
          expect(holders, id).toHaveLength(1);
        }
      }),
      pbtParams(),
    );
  });

  it('no stored event id is lost: each is one event’s id or one of its merged ids', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        const known = result.flatMap((event) => [event.id, ...event.mergedIds]);
        const storedIds = scenario.events.flatMap((event) => [event.id, ...event.mergedIds]);
        for (const id of storedIds) {
          const hits = known.filter((one) => one === id);
          expect(hits, id).toHaveLength(1);
        }
      }),
      pbtParams(),
    );
  });

  it('keeps identity: a stored id keeps its creator and day, a new id is its creator’s', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        const storedById = new Map(scenario.events.map((event) => [event.id, event]));
        const bySighting = new Map(scenario.sightings.map((one) => [one.evidence.id, one]));
        for (const event of result) {
          const before = storedById.get(event.id);
          if (before !== undefined) {
            expect(event.createdFrom).toBe(before.createdFrom);
            expect(event.firstSeen).toBe(before.firstSeen);
            continue;
          }
          const creator = bySighting.get(event.createdFrom);
          if (creator === undefined) throw new Error(`no creator for ${event.id}`);
          expect(event.id).toBe(idOf(creator.evidence.source, creator.evidence.itemKey));
          expect(event.firstSeen).toBe(TODAY);
        }
      }),
      pbtParams(),
    );
  });

  it('lists every possible or same pair on both events, and keeps every listing there', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        for (const a of result) {
          for (const b of result) {
            if (a.id === b.id || likenessByNote(a, b) === 'different') continue;
            expect(a.possibleDuplicateOf, `${a.id} lists ${b.id}`).toContain(b.id);
          }
        }
        /** The resulting event that holds this id, as its own or as a merged one. */
        const holderOf = (id: string): EventRecord | undefined =>
          result.find((event) => event.id === id || event.mergedIds.includes(id));
        for (const before of scenario.events) {
          const after = holderOf(before.id);
          if (after === undefined) throw new Error(`stored event ${before.id} was lost`);
          for (const listed of before.possibleDuplicateOf) {
            // A listing of a merged-away event names its survivor instead (rule 6).
            const now = holderOf(listed)?.id ?? listed;
            if (now === after.id) continue;
            expect(after.possibleDuplicateOf, `${after.id} keeps ${now}`).toContain(now);
          }
        }
      }),
      pbtParams(),
    );
  });

  it('no event lists itself or an event merged away', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        const ids = result.map((event) => event.id);
        for (const event of result) {
          expect(event.possibleDuplicateOf, event.id).not.toContain(event.id);
          // Every stored listing names a stored event, so every listing names a result.
          for (const listed of event.possibleDuplicateOf) expect(ids).toContain(listed);
        }
      }),
      pbtParams(),
    );
  });

  it('gives what rules 5 to 7 give, worked out independently', () => {
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const expected = expectedResult(scenario.events, scenario.sightings, TODAY);
        expect(apply(scenario)).toEqual(expected);
      }),
      pbtParams(),
    );
  });
});

// ---------------------------------------------------------------------------------------
// Rule 9 over every scenario: sightings that disagree, records that combine facts, sightings
// already attached, mixed marks. A repeated run gives each sighting marked not changed.

/** The scenario together with its sightings in another order. */
const withReordered = (scenario: Scenario): fc.Arbitrary<[Scenario, Sighting[]]> => {
  const reordered = fc.shuffledSubarray([...scenario.sightings], {
    minLength: scenario.sightings.length,
  });
  return fc.tuple(fc.constant(scenario), reordered);
};

describe('repeating a run changes nothing (criterion 9, rule 9, C05)', () => {
  it('applying the same sightings, marked not changed, to the result gives the same result', () => {
    fc.assert(
      fc.property(scenarioArb.chain(withReordered), ([scenario, again]) => {
        const once = apply(scenario);
        expect(run(once, unchanged(scenario.sightings), TODAY)).toEqual(once);
        expect(run(once, unchanged(again), LATER)).toEqual(once);
      }),
      pbtParams(),
    );
  });

  it('the scenarios merge, group and list (the properties are not empty)', () => {
    let merged = 0;
    let listed = 0;
    let grouped = 0;
    fc.assert(
      fc.property(scenarioArb, (scenario) => {
        const result = apply(scenario);
        const before = new Set(scenario.events.flatMap((event) => event.mergedIds));
        const fresh = result.flatMap((event) => event.mergedIds).filter((id) => !before.has(id));
        if (fresh.length > 0) merged++;
        if (result.some((event) => event.possibleDuplicateOf.length > 0)) listed++;
        if (result.some((event) => event.evidence.length > 1)) grouped++;
      }),
      // At least 300 runs whatever PBT_RUNS says, so a few runs alone cannot find none.
      { seed: pbtSeed(), numRuns: Math.max(pbtRuns(), 300) },
    );
    expect(merged).toBeGreaterThan(0);
    expect(listed).toBeGreaterThan(0);
    expect(grouped).toBeGreaterThan(0);
  });
});
