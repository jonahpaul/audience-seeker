// Criterion 5 of docs/decisions/0017: mergeEvents and mergeAll, rule 7 and the merge items of
// "Settled while the tests were written" (C06). Each expected record is written out by hand.
// The seeded properties are in tests/property/events.property.test.ts.
import { describe, expect, it } from '@effect/vitest';

import {
  mergeAll,
  mergeEvents,
  type EventChange,
  type EventRecord,
} from '../../src/domain/events.js';
import { deepFreeze } from '../support/state-checks.js';

// Event ids: ID_Y < ID_X < M1 < M2 < P1 < P2 by code unit.
const ID_Y = 'evt-1111111111111111111111a1';
const ID_X = 'evt-2222222222222222222222b2';
const M1 = 'evt-3333333333333333333333c3';
const M2 = 'evt-4444444444444444444444d4';
const P1 = 'evt-5555555555555555555555e5';
const P2 = 'evt-6666666666666666666666f6';

// Evidence ids: EV1 < EV2 < EV3.
const EV1 = 'ev-000000000000000000000a01';
const EV2 = 'ev-000000000000000000000b02';
const EV3 = 'ev-000000000000000000000c03';

const H1: EventChange = { on: '2026-11-03', field: 'city', from: null, to: 'Harborvale' };
const H2: EventChange = { on: '2026-11-06', field: 'date', from: null, to: '2026-12-14' };

/** Seen first, but its id sorts after Y's: it survives by firstSeen alone. */
const X: EventRecord = deepFreeze({
  id: ID_X,
  createdFrom: EV1,
  firstSeen: '2026-11-02',
  evidence: [EV1, EV3],
  status: 'probable',
  score: 40,
  mergedIds: [M1],
  possibleDuplicateOf: [ID_Y, P1],
  changeHistory: [H1],
  title: 'Harbor festival talk',
  date: '2026-12-14',
  startTime: null,
  timeZone: null,
  city: 'Harborvale',
  venue: null,
  organizer: 'Harborvale Rowing Club',
  eventUrl: null,
  registrationUrl: 'https://tickets.harborvale.example/festival-talk',
  livestreamUrl: null,
  eventClass: 'unknown',
  accessClass: 'registration_required',
  registrationState: 'open',
});

const Y: EventRecord = deepFreeze({
  id: ID_Y,
  createdFrom: EV2,
  firstSeen: '2026-11-05',
  evidence: [EV2, EV3],
  status: 'confirmed',
  score: 80,
  mergedIds: [M2],
  possibleDuplicateOf: [ID_X, M1, P2],
  changeHistory: [H1, H2],
  title: 'Festival talk at the hall',
  date: '2026-12-14',
  startTime: '19:00',
  timeZone: 'Etc/GMT-10',
  city: 'Old Quay',
  venue: 'Lantern Hall',
  organizer: null,
  eventUrl: 'https://rowing.harborvale.example/events/festival-talk',
  registrationUrl: 'https://tickets.harborvale.example/other-talk',
  livestreamUrl: 'https://stream.harborvale.example/live',
  eventClass: 'nonprofit_civic',
  accessClass: 'ticketed',
  registrationState: 'sold_out',
});

/** X and Y merged, worked out by hand from rule 7. */
const X_AND_Y: EventRecord = {
  // The survivor's identity, status and score.
  id: ID_X,
  createdFrom: EV1,
  firstSeen: '2026-11-02',
  status: 'probable',
  score: 40,
  // Lists joined, sorted and stripped of repeats.
  evidence: [EV1, EV2, EV3],
  mergedIds: [ID_Y, M1, M2],
  // {Y, P1} + {X, M1, P2}, less the survivor X and the merged Y, M1 and M2.
  possibleDuplicateOf: [P1, P2],
  // Joined without repeats; nothing is written for the filled values.
  changeHistory: [H1, H2],
  // The survivor's known values kept...
  title: 'Harbor festival talk',
  date: '2026-12-14',
  city: 'Harborvale',
  organizer: 'Harborvale Rowing Club',
  registrationUrl: 'https://tickets.harborvale.example/festival-talk',
  accessClass: 'registration_required',
  registrationState: 'open',
  // ...and its unknown values filled from the other record.
  startTime: '19:00',
  timeZone: 'Etc/GMT-10',
  venue: 'Lantern Hall',
  eventUrl: 'https://rowing.harborvale.example/events/festival-talk',
  livestreamUrl: 'https://stream.harborvale.example/live',
  eventClass: 'nonprofit_civic',
};

describe('mergeEvents (criterion 5, rule 7)', () => {
  it('merges X and Y into the hand-worked record', () => {
    expect(mergeEvents(X, Y)).toEqual(X_AND_Y);
  });

  it('gives the same record with the arguments swapped', () => {
    expect(mergeEvents(Y, X)).toEqual(X_AND_Y);
  });

  it('the earlier firstSeen survives even when the other id sorts first', () => {
    const result = mergeEvents(Y, X);
    expect([result.id, result.createdFrom, result.firstSeen]).toEqual([ID_X, EV1, '2026-11-02']);
  });

  it('on equal firstSeen, the record whose id sorts first survives, in either order', () => {
    const later: EventRecord = deepFreeze({ ...Y, firstSeen: X.firstSeen });
    for (const result of [mergeEvents(X, later), mergeEvents(later, X)]) {
      expect(result.id).toBe(ID_Y);
      expect(result.createdFrom).toBe(EV2);
      expect(result.mergedIds).toEqual([ID_X, M1, M2]);
      // Y's known values kept, X's filled in where Y knows nothing.
      expect(result.title).toBe('Festival talk at the hall');
      expect(result.city).toBe('Old Quay');
      expect(result.organizer).toBe('Harborvale Rowing Club');
      expect(result.status).toBe('confirmed');
      expect(result.score).toBe(80);
      // {Y, P1} + {X, M1, P2}, less the survivor Y and the merged X, M1 and M2.
      expect(result.possibleDuplicateOf).toEqual([P1, P2]);
    }
  });

  it('a record merged with itself, or with an equal copy, is unchanged', () => {
    expect(mergeEvents(X, X)).toEqual(X);
    expect(mergeEvents(X, deepFreeze(structuredClone(X)))).toEqual(X);
    expect(mergeEvents(Y, Y)).toEqual(Y);
  });

  it('fills an unknown date with the other record’s date, time and zone', () => {
    const undated: EventRecord = deepFreeze({ ...X, date: null, startTime: null, timeZone: null });
    const result = mergeEvents(undated, Y);
    expect([result.date, result.startTime, result.timeZone]).toEqual([
      '2026-12-14',
      '19:00',
      'Etc/GMT-10',
    ]);
    expect(result.changeHistory).toEqual([H1, H2]);
  });

  it('fills an unknown date with the other record’s month', () => {
    const undated: EventRecord = deepFreeze({ ...X, date: null, startTime: null, timeZone: null });
    const monthOnly: EventRecord = deepFreeze({
      ...Y,
      date: '2027-01',
      startTime: null,
      timeZone: null,
    });
    expect(mergeEvents(monthOnly, undated).date).toBe('2027-01');
  });

  it('keeps unknown what both records leave unknown', () => {
    const a: EventRecord = deepFreeze({ ...X, venue: null, livestreamUrl: null });
    const b: EventRecord = deepFreeze({
      ...Y,
      venue: null,
      livestreamUrl: null,
      eventClass: 'unknown',
    });
    const result = mergeEvents(a, b);
    expect([result.venue, result.livestreamUrl, result.eventClass]).toEqual([
      null,
      null,
      'unknown',
    ]);
  });

  // Rule 7 promises one record in any grouping only when no two records disagree. Here every
  // disputed value is known to Z, the earliest, and the only value filled is the venue, which
  // only Y knows, so the grouping cannot matter.
  it('merges three records to the same record in either grouping and any order', () => {
    const P3 = 'evt-7777777777777777777777a7';
    const Z: EventRecord = deepFreeze({
      ...Y,
      id: P2,
      createdFrom: EV3,
      firstSeen: '2026-10-30',
      evidence: [EV3],
      mergedIds: [],
      possibleDuplicateOf: [P1, P3],
      changeHistory: [],
      title: 'Lantern walk and talk',
      city: 'Harborvale',
      venue: null,
      organizer: 'Old Quay Reading Circle',
      status: 'lead_only',
      score: 5,
    });
    const left = mergeEvents(deepFreeze(mergeEvents(X, Y)), Z);
    const right = mergeEvents(X, deepFreeze(mergeEvents(Y, Z)));
    const other = mergeEvents(deepFreeze(mergeEvents(Z, X)), Y);
    expect(right).toEqual(left);
    expect(other).toEqual(left);
    // Z was seen first: its identity survives, and X, Y, M1 and M2 are merged into it.
    expect(left).toEqual({
      ...X_AND_Y,
      id: P2,
      createdFrom: EV3,
      firstSeen: '2026-10-30',
      status: 'lead_only',
      score: 5,
      title: 'Lantern walk and talk',
      organizer: 'Old Quay Reading Circle',
      city: 'Harborvale',
      // Z knows no venue; only Y does.
      venue: 'Lantern Hall',
      // Z's own values, copied from Y when Z was written.
      date: '2026-12-14',
      startTime: '19:00',
      timeZone: 'Etc/GMT-10',
      eventUrl: 'https://rowing.harborvale.example/events/festival-talk',
      registrationUrl: 'https://tickets.harborvale.example/other-talk',
      livestreamUrl: 'https://stream.harborvale.example/live',
      eventClass: 'nonprofit_civic',
      accessClass: 'ticketed',
      registrationState: 'sold_out',
      mergedIds: [ID_Y, ID_X, M1, M2],
      // P2 is Z's own id; P1 stays, P3 joins.
      possibleDuplicateOf: [P1, P3],
    });
  });
});

type Timing = readonly [string | null, string | null, string | null];

const withTiming = (base: EventRecord, [date, startTime, timeZone]: Timing): EventRecord =>
  deepFreeze({ ...base, date, startTime, timeZone });

const timingOf = (event: EventRecord): Timing => [event.date, event.startTime, event.timeZone];

// Rows: [name, the survivor X's date, time and zone, the other record Y's, the merged ones].
const TIMING_ROWS: ReadonlyArray<readonly [string, Timing, Timing, Timing]> = [
  [
    'a day in the survivor’s month is taken, with its time and zone',
    ['2026-12', null, null],
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
  ],
  [
    'a day in the survivor’s month is taken when it has no time',
    ['2026-12', null, null],
    ['2026-12-14', null, null],
    ['2026-12-14', null, null],
  ],
  [
    'a day is never replaced by a month',
    ['2026-12-14', null, null],
    ['2026-12', null, null],
    ['2026-12-14', null, null],
  ],
  [
    'a day with time and zone is never replaced by a month',
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
    ['2026-12', null, null],
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
  ],
  [
    'different months: the survivor’s month is kept',
    ['2026-12', null, null],
    ['2027-01', null, null],
    ['2026-12', null, null],
  ],
  [
    'a day in another month: the survivor’s month, and no time or zone from the other',
    ['2026-12', null, null],
    ['2027-01-09', '11:30', 'Etc/GMT-11'],
    ['2026-12', null, null],
  ],
  [
    'different days: the survivor’s day, and no time or zone from the other',
    ['2026-12-14', null, null],
    ['2026-12-15', '19:00', 'Etc/GMT-10'],
    ['2026-12-14', null, null],
  ],
  [
    'the same day: time and zone taken from the other',
    ['2026-12-14', null, null],
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
  ],
  // Time and zone travel together (settled while the code was written).
  [
    'the same day, another time: the survivor’s time kept, and no zone from the other',
    ['2026-12-14', '18:30', null],
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
    ['2026-12-14', '18:30', null],
  ],
  [
    'the same day and the same time: the other’s zone taken',
    ['2026-12-14', '18:30', null],
    ['2026-12-14', '18:30', 'Etc/GMT-10'],
    ['2026-12-14', '18:30', 'Etc/GMT-10'],
  ],
  [
    'the same day and time, the other with no zone: no zone',
    ['2026-12-14', '18:30', null],
    ['2026-12-14', '18:30', null],
    ['2026-12-14', '18:30', null],
  ],
  [
    'the same day, the other with a time and no zone: the time alone',
    ['2026-12-14', null, null],
    ['2026-12-14', '19:00', null],
    ['2026-12-14', '19:00', null],
  ],
  [
    'the survivor’s own zone is kept over the other’s',
    ['2026-12-14', '19:00', 'Etc/GMT-11'],
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
    ['2026-12-14', '19:00', 'Etc/GMT-11'],
  ],
  [
    'no date known to the survivor: the other’s date, time and zone',
    [null, null, null],
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
    ['2026-12-14', '19:00', 'Etc/GMT-10'],
  ],
  [
    'no date known to the survivor: the other’s month',
    [null, null, null],
    ['2027-01', null, null],
    ['2027-01', null, null],
  ],
  [
    'no date known to either: all unknown',
    [null, null, null],
    [null, null, null],
    [null, null, null],
  ],
];

describe('mergeEvents, months, days, times and zones (settled with rule 7)', () => {
  for (const [name, survivor, other, merged] of TIMING_ROWS) {
    it(name, () => {
      const x = withTiming(X, survivor);
      const y = withTiming(Y, other);
      for (const result of [mergeEvents(x, y), mergeEvents(y, x)]) {
        expect(result.id).toBe(ID_X);
        expect(timingOf(result)).toEqual(merged);
        // Filled values write no history: the two records' entries, nothing more.
        expect(result.changeHistory).toEqual([H1, H2]);
      }
    });
  }
});

type Access = readonly [EventRecord['accessClass'], EventRecord['registrationState']];

// Rows: [name, the survivor X's access class and registration state, the other record Y's,
// the merged ones]. The state is taken from the other record only when the merged access
// class takes registration (settled while the code was written).
const ACCESS_ROWS: ReadonlyArray<readonly [string, Access, Access, Access]> = [
  [
    'open to all with the state unknown, the other ticketed and open: nothing taken',
    ['open_in_person', 'unknown'],
    ['ticketed', 'open'],
    ['open_in_person', 'unknown'],
  ],
  [
    'a livestream, the other sold out: nothing taken',
    ['livestream_only', 'unknown'],
    ['registration_required', 'sold_out'],
    ['livestream_only', 'unknown'],
  ],
  [
    'a livestream with no registration, the other ticketed and open: the survivor’s pair',
    ['livestream_only', 'not_applicable'],
    ['ticketed', 'open'],
    ['livestream_only', 'not_applicable'],
  ],
  [
    'open to all, the other of unknown access and not applicable: nothing taken',
    ['open_in_person', 'unknown'],
    ['unknown', 'not_applicable'],
    ['open_in_person', 'unknown'],
  ],
  [
    'both unknown, the other ticketed and open: both taken',
    ['unknown', 'unknown'],
    ['ticketed', 'open'],
    ['ticketed', 'open'],
  ],
  [
    'registration required with the state unknown, the other ticketed and sold out: taken',
    ['registration_required', 'unknown'],
    ['ticketed', 'sold_out'],
    ['registration_required', 'sold_out'],
  ],
  [
    'ticketed with the state unknown, the other open to all: not applicable taken',
    ['ticketed', 'unknown'],
    ['open_in_person', 'not_applicable'],
    ['ticketed', 'not_applicable'],
  ],
  [
    'registration required and closed, the other ticketed and open: the survivor’s pair',
    ['registration_required', 'closed'],
    ['ticketed', 'open'],
    ['registration_required', 'closed'],
  ],
];

describe('mergeEvents, registration follows access (settled while the code was written)', () => {
  for (const [name, survivor, other, merged] of ACCESS_ROWS) {
    it(name, () => {
      const x = deepFreeze({ ...X, accessClass: survivor[0], registrationState: survivor[1] });
      const y = deepFreeze({ ...Y, accessClass: other[0], registrationState: other[1] });
      for (const result of [mergeEvents(x, y), mergeEvents(y, x)]) {
        expect(result.id).toBe(ID_X);
        expect([result.accessClass, result.registrationState]).toEqual(merged);
        expect(result.changeHistory).toEqual([H1, H2]);
      }
    });
  }
});

/** Seen first, knowing only a month and few other values. */
const EARLY: EventRecord = deepFreeze({
  id: P2,
  createdFrom: EV3,
  firstSeen: '2026-10-30',
  evidence: [EV3],
  status: 'lead_only',
  score: 5,
  mergedIds: [],
  possibleDuplicateOf: [P1, 'evt-7777777777777777777777a7'],
  changeHistory: [],
  title: 'Lantern walk and talk',
  date: '2026-12',
  startTime: null,
  timeZone: null,
  city: null,
  venue: null,
  organizer: null,
  eventUrl: null,
  registrationUrl: null,
  livestreamUrl: null,
  eventClass: 'unknown',
  accessClass: 'unknown',
  registrationState: 'unknown',
});

/** X, Y and EARLY merged with mergeAll, by hand: each value from its earliest knower. */
const ALL_THREE: EventRecord = {
  // EARLY is seen first (2026-10-30), then X (2026-11-02), then Y (2026-11-05).
  id: P2,
  createdFrom: EV3,
  firstSeen: '2026-10-30',
  status: 'lead_only',
  score: 5,
  evidence: [EV1, EV2, EV3],
  mergedIds: [ID_Y, ID_X, M1, M2],
  possibleDuplicateOf: [P1, 'evt-7777777777777777777777a7'],
  changeHistory: [H1, H2],
  title: 'Lantern walk and talk',
  // X's day falls in EARLY's month; Y's time and zone belong to that same day.
  date: '2026-12-14',
  startTime: '19:00',
  timeZone: 'Etc/GMT-10',
  // X and Y disagree on the city and the registration address: X knew them first.
  city: 'Harborvale',
  registrationUrl: 'https://tickets.harborvale.example/festival-talk',
  organizer: 'Harborvale Rowing Club',
  accessClass: 'registration_required',
  registrationState: 'open',
  // Known only to Y.
  venue: 'Lantern Hall',
  eventUrl: 'https://rowing.harborvale.example/events/festival-talk',
  livestreamUrl: 'https://stream.harborvale.example/live',
  eventClass: 'nonprofit_civic',
};

const ORDERS: ReadonlyArray<ReadonlyArray<EventRecord>> = [
  [X, Y, EARLY],
  [X, EARLY, Y],
  [Y, X, EARLY],
  [Y, EARLY, X],
  [EARLY, X, Y],
  [EARLY, Y, X],
];

describe('mergeAll (rule 7, C06)', () => {
  it('gives null for an empty list', () => {
    expect(mergeAll([])).toBeNull();
  });

  it('gives an equal record for a list of one', () => {
    expect(mergeAll([X])).toEqual(X);
    expect(mergeAll([EARLY])).toEqual(EARLY);
  });

  it('gives what mergeEvents gives for two records, in either order', () => {
    expect(mergeAll([X, Y])).toEqual(X_AND_Y);
    expect(mergeAll([Y, X])).toEqual(X_AND_Y);
  });

  it('merges three records that disagree into the hand-worked record, in every order', () => {
    for (const order of ORDERS) {
      expect(mergeAll(deepFreeze([...order]))).toEqual(ALL_THREE);
    }
  });

  it('keeps the earliest knower’s value where a pairwise grouping would not', () => {
    // Merging Y and EARLY first lets Y's city fill EARLY's gap before X is seen.
    const grouped = mergeEvents(X, deepFreeze(mergeEvents(Y, EARLY)));
    expect(grouped.city).toBe('Old Quay');
    expect(mergeAll([X, Y, EARLY])?.city).toBe('Harborvale');
  });
});
