// Criterion 3 of docs/decisions/0017: updateEvent, rule 5 row by row (C05, with C02 for
// unknown values). Each expected record is written out by hand. The order of entries inside
// one update is not specified, so history is compared as a set; every other field exactly.
// The seeded properties are in tests/property/events.property.test.ts.
import { describe, expect, it } from '@effect/vitest';

import {
  updateEvent,
  type ChangedField,
  type EventChange,
  type EventFacts,
  type EventRecord,
} from '../../src/domain/events.js';
import { factsOf, historySet } from '../support/event-checks.js';
import { deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-12-07';

const EARLIER: EventChange = {
  on: '2026-11-20',
  field: 'date',
  from: '2026-12',
  to: '2026-12-14',
};

const STORED_FACTS: EventFacts = {
  title: 'Harbor festival talk',
  date: '2026-12-14',
  startTime: '19:00',
  timeZone: 'Etc/GMT-10',
  city: 'Harborvale',
  venue: 'Lantern Hall',
  organizer: 'Harborvale Rowing Club',
  eventUrl: 'https://rowing.harborvale.example/events/festival-talk',
  registrationUrl: 'https://tickets.harborvale.example/festival-talk',
  livestreamUrl: null,
  eventClass: 'nonprofit_civic',
  accessClass: 'registration_required',
  registrationState: 'open',
};

const STORED: EventRecord = deepFreeze({
  id: 'evt-1a2b3c4d5e6f708192a3b4c5',
  createdFrom: 'ev-0d110f91059f347f9c54c102',
  firstSeen: '2026-11-02',
  evidence: ['ev-0d110f91059f347f9c54c102', 'ev-a93d8aa1cb410e780d47dfc7'],
  status: 'probable',
  score: 55,
  mergedIds: ['evt-5c6d7e8f9a0b1c2d3e4f5a6b'],
  possibleDuplicateOf: ['evt-9e8d7c6b5a4f3e2d1c0b9a87'],
  changeHistory: [EARLIER],
  ...STORED_FACTS,
});

type Change = readonly [ChangedField, string | null, string | null];

interface Row {
  readonly name: string;
  /** Changes to the stored record's facts before the update. */
  readonly stored?: Partial<EventFacts>;
  /** The incoming facts, as changes to the stored record's facts. */
  readonly facts: Partial<EventFacts>;
  /** Every fact that differs after the update from the stored record (after `stored`). */
  readonly result: Partial<EventFacts>;
  /** The entries the update adds, each dated TODAY. */
  readonly changes: ReadonlyArray<Change>;
}

const NO_TIME = { startTime: null, timeZone: null } as const;

const ONE_FIELD: ReadonlyArray<Row> = [
  {
    name: 'a new title',
    facts: { title: 'Harbor festival talk, moved' },
    result: { title: 'Harbor festival talk, moved' },
    changes: [['title', 'Harbor festival talk', 'Harbor festival talk, moved']],
  },
  {
    name: 'another day: the date only, time and zone kept',
    facts: { date: '2026-12-15' },
    result: { date: '2026-12-15' },
    changes: [['date', '2026-12-14', '2026-12-15']],
  },
  {
    name: 'another day with no time given: the stored time and zone stay',
    facts: { date: '2026-12-15', ...NO_TIME },
    result: { date: '2026-12-15' },
    changes: [['date', '2026-12-14', '2026-12-15']],
  },
  {
    name: 'a new start time',
    facts: { startTime: '18:30' },
    result: { startTime: '18:30' },
    changes: [['start_time', '19:00', '18:30']],
  },
  {
    name: 'a new time zone',
    facts: { timeZone: 'Etc/GMT-11' },
    result: { timeZone: 'Etc/GMT-11' },
    changes: [['time_zone', 'Etc/GMT-10', 'Etc/GMT-11']],
  },
  {
    name: 'a new city',
    facts: { city: 'Old Quay' },
    result: { city: 'Old Quay' },
    changes: [['city', 'Harborvale', 'Old Quay']],
  },
  {
    name: 'a new venue',
    facts: { venue: 'Boathouse Gallery' },
    result: { venue: 'Boathouse Gallery' },
    changes: [['venue', 'Lantern Hall', 'Boathouse Gallery']],
  },
  {
    name: 'a new organizer',
    facts: { organizer: 'Old Quay Reading Circle' },
    result: { organizer: 'Old Quay Reading Circle' },
    changes: [['organizer', 'Harborvale Rowing Club', 'Old Quay Reading Circle']],
  },
  {
    name: 'a new event address',
    facts: { eventUrl: 'https://readers.oldquay.example/talk' },
    result: { eventUrl: 'https://readers.oldquay.example/talk' },
    changes: [
      [
        'event_url',
        'https://rowing.harborvale.example/events/festival-talk',
        'https://readers.oldquay.example/talk',
      ],
    ],
  },
  {
    name: 'a new registration address',
    facts: { registrationUrl: 'http://tickets.harborvale.example/festival-talk-2' },
    result: { registrationUrl: 'http://tickets.harborvale.example/festival-talk-2' },
    changes: [
      [
        'registration_url',
        'https://tickets.harborvale.example/festival-talk',
        'http://tickets.harborvale.example/festival-talk-2',
      ],
    ],
  },
  {
    name: 'a livestream address where none was known',
    facts: { livestreamUrl: 'https://stream.harborvale.example/live/festival-talk' },
    result: { livestreamUrl: 'https://stream.harborvale.example/live/festival-talk' },
    changes: [['livestream_url', null, 'https://stream.harborvale.example/live/festival-talk']],
  },
  {
    name: 'a new event class',
    facts: { eventClass: 'political' },
    result: { eventClass: 'political' },
    changes: [['event_class', 'nonprofit_civic', 'political']],
  },
  {
    name: 'a new access class',
    facts: { accessClass: 'ticketed' },
    result: { accessClass: 'ticketed' },
    changes: [['access_class', 'registration_required', 'ticketed']],
  },
  {
    name: 'a new registration state',
    facts: { registrationState: 'sold_out' },
    result: { registrationState: 'sold_out' },
    changes: [['registration_state', 'open', 'sold_out']],
  },
];

/** A row whose unknown values leave the record as it is. */
const unchanged = (name: string, facts: Partial<EventFacts>): Row => ({
  name,
  facts,
  result: {},
  changes: [],
});

const UNKNOWN_NEW: ReadonlyArray<Row> = [
  unchanged('date, time and zone unknown', { date: null, ...NO_TIME }),
  unchanged('time and zone unknown', NO_TIME),
  unchanged('zone unknown', { timeZone: null }),
  unchanged('city unknown', { city: null }),
  unchanged('venue unknown', { venue: null }),
  unchanged('organizer unknown', { organizer: null }),
  unchanged('event address unknown', { eventUrl: null }),
  unchanged('registration address unknown', { registrationUrl: null }),
  unchanged('event class unknown', { eventClass: 'unknown' }),
  unchanged('access class unknown', { accessClass: 'unknown' }),
  unchanged('registration state unknown', { registrationState: 'unknown' }),
  unchanged('everything but the title unknown', {
    date: null,
    ...NO_TIME,
    city: null,
    venue: null,
    organizer: null,
    eventUrl: null,
    registrationUrl: null,
    livestreamUrl: null,
    eventClass: 'unknown',
    accessClass: 'unknown',
    registrationState: 'unknown',
  }),
];

const KNOWN_OVER_UNKNOWN: ReadonlyArray<Row> = [
  {
    name: 'a city where none was known',
    stored: { city: null },
    facts: {},
    result: { city: 'Harborvale' },
    changes: [['city', null, 'Harborvale']],
  },
  {
    name: 'a venue and an organizer where none were known',
    stored: { venue: null, organizer: null },
    facts: {},
    result: { venue: 'Lantern Hall', organizer: 'Harborvale Rowing Club' },
    changes: [
      ['venue', null, 'Lantern Hall'],
      ['organizer', null, 'Harborvale Rowing Club'],
    ],
  },
  {
    name: 'an event class where it was unknown: from is null',
    stored: { eventClass: 'unknown' },
    facts: {},
    result: { eventClass: 'nonprofit_civic' },
    changes: [['event_class', null, 'nonprofit_civic']],
  },
  {
    name: 'an access class and a registration state where both were unknown',
    stored: { accessClass: 'unknown', registrationState: 'unknown' },
    facts: {},
    result: { accessClass: 'registration_required', registrationState: 'open' },
    changes: [
      ['access_class', null, 'registration_required'],
      ['registration_state', null, 'open'],
    ],
  },
  {
    name: 'a time and a zone where neither was known',
    stored: NO_TIME,
    facts: {},
    result: { startTime: '19:00', timeZone: 'Etc/GMT-10' },
    changes: [
      ['start_time', null, '19:00'],
      ['time_zone', null, 'Etc/GMT-10'],
    ],
  },
  {
    name: 'a zone where only the time was known',
    stored: { timeZone: null },
    facts: {},
    result: { timeZone: 'Etc/GMT-10' },
    changes: [['time_zone', null, 'Etc/GMT-10']],
  },
];

const MONTHS_AND_DAYS: ReadonlyArray<Row> = [
  {
    name: 'a month that agrees with the known day: nothing changes',
    facts: { date: '2026-12', ...NO_TIME },
    result: {},
    changes: [],
  },
  {
    name: 'a month that agrees with the known day, which has no time: nothing changes',
    stored: NO_TIME,
    facts: { date: '2026-12', ...NO_TIME },
    result: {},
    changes: [],
  },
  {
    name: 'a different month over a day with time and zone: all three recorded',
    facts: { date: '2027-01', ...NO_TIME },
    result: { date: '2027-01', ...NO_TIME },
    changes: [
      ['date', '2026-12-14', '2027-01'],
      ['start_time', '19:00', null],
      ['time_zone', 'Etc/GMT-10', null],
    ],
  },
  {
    name: 'the same month of another year: replaced, time and zone cleared',
    facts: { date: '2025-12', ...NO_TIME },
    result: { date: '2025-12', ...NO_TIME },
    changes: [
      ['date', '2026-12-14', '2025-12'],
      ['start_time', '19:00', null],
      ['time_zone', 'Etc/GMT-10', null],
    ],
  },
  {
    name: 'a different month over a day with a time but no zone',
    stored: { timeZone: null },
    facts: { date: '2027-01', ...NO_TIME },
    result: { date: '2027-01', ...NO_TIME },
    changes: [
      ['date', '2026-12-14', '2027-01'],
      ['start_time', '19:00', null],
    ],
  },
  {
    name: 'a different month over a day without a time: the date only',
    stored: NO_TIME,
    facts: { date: '2027-01', ...NO_TIME },
    result: { date: '2027-01' },
    changes: [['date', '2026-12-14', '2027-01']],
  },
  {
    name: 'a day over a month in the same month: new knowledge, recorded',
    stored: { date: '2026-12', ...NO_TIME },
    facts: { date: '2026-12-14', ...NO_TIME },
    result: { date: '2026-12-14' },
    changes: [['date', '2026-12', '2026-12-14']],
  },
  {
    name: 'a day with time and zone over a month',
    stored: { date: '2026-12', ...NO_TIME },
    facts: {},
    result: { date: '2026-12-14', startTime: '19:00', timeZone: 'Etc/GMT-10' },
    changes: [
      ['date', '2026-12', '2026-12-14'],
      ['start_time', null, '19:00'],
      ['time_zone', null, 'Etc/GMT-10'],
    ],
  },
  {
    name: 'a day over a month in another month',
    stored: { date: '2026-12', ...NO_TIME },
    facts: { date: '2027-01-09', ...NO_TIME },
    result: { date: '2027-01-09' },
    changes: [['date', '2026-12', '2027-01-09']],
  },
  {
    name: 'a month over another month',
    stored: { date: '2026-12', ...NO_TIME },
    facts: { date: '2027-01', ...NO_TIME },
    result: { date: '2027-01' },
    changes: [['date', '2026-12', '2027-01']],
  },
  {
    name: 'the same month over a month: nothing changes',
    stored: { date: '2026-12', ...NO_TIME },
    facts: { date: '2026-12', ...NO_TIME },
    result: {},
    changes: [],
  },
  {
    name: 'a month where no date was known',
    stored: { date: null, ...NO_TIME },
    facts: { date: '2026-12', ...NO_TIME },
    result: { date: '2026-12' },
    changes: [['date', null, '2026-12']],
  },
  {
    name: 'a day where no date was known',
    stored: { date: null, ...NO_TIME },
    facts: { date: '2026-12-14', ...NO_TIME },
    result: { date: '2026-12-14' },
    changes: [['date', null, '2026-12-14']],
  },
  {
    name: 'another day and another time',
    facts: { date: '2026-12-15', startTime: '18:30' },
    result: { date: '2026-12-15', startTime: '18:30' },
    changes: [
      ['date', '2026-12-14', '2026-12-15'],
      ['start_time', '19:00', '18:30'],
    ],
  },
];

const SEVERAL: ReadonlyArray<Row> = [
  {
    name: 'several known, several unknown, and a new month',
    facts: {
      title: 'Harbor festival talk, moved',
      date: '2027-01',
      ...NO_TIME,
      city: 'Old Quay',
      venue: 'Boathouse Gallery',
      organizer: null,
      eventUrl: null,
      eventClass: 'unknown',
      registrationState: 'closed',
    },
    result: {
      title: 'Harbor festival talk, moved',
      date: '2027-01',
      ...NO_TIME,
      city: 'Old Quay',
      venue: 'Boathouse Gallery',
      registrationState: 'closed',
    },
    changes: [
      ['title', 'Harbor festival talk', 'Harbor festival talk, moved'],
      ['date', '2026-12-14', '2027-01'],
      ['start_time', '19:00', null],
      ['time_zone', 'Etc/GMT-10', null],
      ['city', 'Harborvale', 'Old Quay'],
      ['venue', 'Lantern Hall', 'Boathouse Gallery'],
      ['registration_state', 'open', 'closed'],
    ],
  },
  {
    name: 'every fact changed at once',
    facts: {
      title: 'Reading circle evening',
      date: '2027-01-09',
      startTime: '11:30',
      timeZone: 'Etc/GMT-11',
      city: 'Old Quay',
      venue: 'Boathouse Gallery',
      organizer: 'Old Quay Reading Circle',
      eventUrl: 'https://readers.oldquay.example/evening',
      registrationUrl: 'https://readers.oldquay.example/evening/seats',
      livestreamUrl: 'https://stream.oldquay.example/evening',
      eventClass: 'book_media',
      accessClass: 'ticketed',
      registrationState: 'sold_out',
    },
    result: {
      title: 'Reading circle evening',
      date: '2027-01-09',
      startTime: '11:30',
      timeZone: 'Etc/GMT-11',
      city: 'Old Quay',
      venue: 'Boathouse Gallery',
      organizer: 'Old Quay Reading Circle',
      eventUrl: 'https://readers.oldquay.example/evening',
      registrationUrl: 'https://readers.oldquay.example/evening/seats',
      livestreamUrl: 'https://stream.oldquay.example/evening',
      eventClass: 'book_media',
      accessClass: 'ticketed',
      registrationState: 'sold_out',
    },
    changes: [
      ['title', 'Harbor festival talk', 'Reading circle evening'],
      ['date', '2026-12-14', '2027-01-09'],
      ['start_time', '19:00', '11:30'],
      ['time_zone', 'Etc/GMT-10', 'Etc/GMT-11'],
      ['city', 'Harborvale', 'Old Quay'],
      ['venue', 'Lantern Hall', 'Boathouse Gallery'],
      ['organizer', 'Harborvale Rowing Club', 'Old Quay Reading Circle'],
      [
        'event_url',
        'https://rowing.harborvale.example/events/festival-talk',
        'https://readers.oldquay.example/evening',
      ],
      [
        'registration_url',
        'https://tickets.harborvale.example/festival-talk',
        'https://readers.oldquay.example/evening/seats',
      ],
      ['livestream_url', null, 'https://stream.oldquay.example/evening'],
      ['event_class', 'nonprofit_civic', 'book_media'],
      ['access_class', 'registration_required', 'ticketed'],
      ['registration_state', 'open', 'sold_out'],
    ],
  },
];

// Registration follows access (settled while the code was written). Only access classes that
// move from one that takes registration to one that takes none are used here; a move between
// two classes that both take none, with the state unknown, is left open by the note.
const REGISTRATION: ReadonlyArray<Row> = [
  {
    name: 'ticketed and open, now open to all: the state becomes not applicable, recorded',
    stored: { accessClass: 'ticketed' },
    facts: { accessClass: 'open_in_person', registrationState: 'unknown' },
    result: { accessClass: 'open_in_person', registrationState: 'not_applicable' },
    changes: [
      ['access_class', 'ticketed', 'open_in_person'],
      ['registration_state', 'open', 'not_applicable'],
    ],
  },
  {
    name: 'registration required and sold out, now a livestream',
    stored: { registrationState: 'sold_out' },
    facts: { accessClass: 'livestream_only', registrationState: 'unknown' },
    result: { accessClass: 'livestream_only', registrationState: 'not_applicable' },
    changes: [
      ['access_class', 'registration_required', 'livestream_only'],
      ['registration_state', 'sold_out', 'not_applicable'],
    ],
  },
  {
    name: 'registration required with the state unknown, now press only: from is null',
    stored: { registrationState: 'unknown' },
    facts: { accessClass: 'press_only', registrationState: 'unknown' },
    result: { accessClass: 'press_only', registrationState: 'not_applicable' },
    changes: [
      ['access_class', 'registration_required', 'press_only'],
      ['registration_state', null, 'not_applicable'],
    ],
  },
  {
    name: 'closed, now open to all with not applicable given: one entry for the state',
    stored: { registrationState: 'closed' },
    facts: { accessClass: 'open_in_person', registrationState: 'not_applicable' },
    result: { accessClass: 'open_in_person', registrationState: 'not_applicable' },
    changes: [
      ['access_class', 'registration_required', 'open_in_person'],
      ['registration_state', 'closed', 'not_applicable'],
    ],
  },
  {
    name: 'now open to all, the facts still saying sold out: read as unknown',
    stored: { accessClass: 'ticketed' },
    facts: { accessClass: 'open_in_person', registrationState: 'sold_out' },
    result: { accessClass: 'open_in_person', registrationState: 'not_applicable' },
    changes: [
      ['access_class', 'ticketed', 'open_in_person'],
      ['registration_state', 'open', 'not_applicable'],
    ],
  },
  {
    name: 'open to all, facts open to all and open: the state is read as unknown',
    stored: { accessClass: 'open_in_person', registrationState: 'not_applicable' },
    facts: { accessClass: 'open_in_person', registrationState: 'open' },
    result: {},
    changes: [],
  },
  {
    name: 'a livestream, facts a livestream and closed: the state is read as unknown',
    stored: { accessClass: 'livestream_only', registrationState: 'unknown' },
    facts: { accessClass: 'livestream_only', registrationState: 'closed' },
    result: {},
    changes: [],
  },
  {
    name: 'from one class that takes registration to another: the state stays',
    facts: { accessClass: 'ticketed', registrationState: 'unknown' },
    result: { accessClass: 'ticketed' },
    changes: [['access_class', 'registration_required', 'ticketed']],
  },
];

const OVER_2000 = `https://rowing.harborvale.example/${'a'.repeat(2000)}`;

// A fact that cannot be stored is unknown, and replaces nothing (settled while the code was
// written). The facts are the stored facts with one value changed.
const UNSTORABLE: ReadonlyArray<Row> = [
  unchanged('a day that is not real', { date: '2026-02-30' }),
  unchanged('a month that is not real', { date: '2026-13' }),
  unchanged('a date in another layout', { date: '12/15/2026' }),
  unchanged('a time that is not a time', { startTime: '25:00' }),
  unchanged('a time in another layout', { startTime: '7pm' }),
  unchanged('a zone that is not an IANA name', { timeZone: 'Planted/Nowhere' }),
  unchanged('an offset given as a zone', { timeZone: '+05:00' }),
  unchanged('a zone without a time', { startTime: null, timeZone: 'Etc/GMT-11' }),
  unchanged('an ftp address', { eventUrl: 'ftp://files.harborvale.example/talk' }),
  unchanged('a script address', { registrationUrl: 'javascript:alert(1)' }),
  unchanged('an address with a user name', {
    eventUrl: 'https://reader@rowing.harborvale.example/events/festival-talk',
  }),
  unchanged('an address over 2000 characters', { eventUrl: OVER_2000 }),
  unchanged('a livestream address that is not an address', { livestreamUrl: 'not an address' }),
  unchanged('a blank title', { title: '   ' }),
  unchanged('an empty title', { title: '' }),
  unchanged('a title of invisible characters', { title: '​⁠' }),
  unchanged('a blank city', { city: '  \t ' }),
  unchanged('an empty venue', { venue: '' }),
  unchanged('a blank organizer', { organizer: '\n' }),
  {
    name: 'a different month with a time: the time is unknown, and the month clears both',
    facts: { date: '2027-01', startTime: '11:30', timeZone: 'Etc/GMT-11' },
    result: { date: '2027-01', ...NO_TIME },
    changes: [
      ['date', '2026-12-14', '2027-01'],
      ['start_time', '19:00', null],
      ['time_zone', 'Etc/GMT-10', null],
    ],
  },
  {
    name: 'a new day with a bad time: the day taken, the stored time and zone kept',
    facts: { date: '2026-12-15', startTime: '19:75', timeZone: 'Etc/GMT-11' },
    result: { date: '2026-12-15' },
    changes: [['date', '2026-12-14', '2026-12-15']],
  },
  {
    name: 'a new time with a bad zone: the time taken, the stored zone kept',
    facts: { startTime: '18:30', timeZone: 'Planted/Nowhere' },
    result: { startTime: '18:30' },
    changes: [['start_time', '19:00', '18:30']],
  },
];

const ALL_ROWS: ReadonlyArray<Row> = [
  ...ONE_FIELD,
  ...UNKNOWN_NEW,
  ...KNOWN_OVER_UNKNOWN,
  ...MONTHS_AND_DAYS,
  ...SEVERAL,
  ...REGISTRATION,
  ...UNSTORABLE,
];

const storedFor = (row: Row): EventRecord => deepFreeze({ ...STORED, ...row.stored });

const factsFor = (row: Row): EventFacts => deepFreeze({ ...STORED_FACTS, ...row.facts });

/** The stored record with the row's result facts and the row's entries added. */
const expectedFor = (row: Row): EventRecord => {
  const stored = storedFor(row);
  const added = row.changes.map(([field, from, to]) => ({ on: TODAY, field, from, to }));
  return { ...stored, ...row.result, changeHistory: [...stored.changeHistory, ...added] };
};

const comparable = (event: EventRecord): Record<string, unknown> => ({
  ...event,
  changeHistory: historySet(event.changeHistory),
});

describe('updateEvent, rule 5 row by row (criterion 3)', () => {
  const groups: ReadonlyArray<readonly [string, ReadonlyArray<Row>]> = [
    ['one known value that differs', ONE_FIELD],
    ['an unknown value never replaces a known one', UNKNOWN_NEW],
    ['a known value where the stored one is unknown', KNOWN_OVER_UNKNOWN],
    ['months and days', MONTHS_AND_DAYS],
    ['several fields at once', SEVERAL],
    ['registration follows access', REGISTRATION],
    ['a fact that cannot be stored is unknown', UNSTORABLE],
  ];
  for (const [title, rows] of groups) {
    describe(title, () => {
      for (const row of rows) {
        it(row.name, () => {
          const result = updateEvent(storedFor(row), factsFor(row), TODAY);
          expect(comparable(result)).toEqual(comparable(expectedFor(row)));
          expect(result.changeHistory).toHaveLength(
            storedFor(row).changeHistory.length + row.changes.length,
          );
        });
      }
    });
  }

  it('keeps the stored history entries', () => {
    for (const row of ALL_ROWS) {
      const result = updateEvent(storedFor(row), factsFor(row), TODAY);
      expect(result.changeHistory).toContainEqual(EARLIER);
    }
  });
});

describe('equal facts change nothing (criterion 3, C05)', () => {
  it('facts equal to what is stored return an equal record with no new history', () => {
    expect(updateEvent(STORED, deepFreeze({ ...STORED_FACTS }), TODAY)).toEqual(STORED);
  });

  it('a record with nothing known but its title stays as it is under its own facts', () => {
    const bare: EventRecord = deepFreeze({
      ...STORED,
      date: null,
      ...NO_TIME,
      city: null,
      venue: null,
      organizer: null,
      eventUrl: null,
      registrationUrl: null,
      eventClass: 'unknown',
      accessClass: 'unknown',
      registrationState: 'unknown',
    });
    expect(updateEvent(bare, deepFreeze(factsOf(bare)), TODAY)).toEqual(bare);
  });

  it('text that differs only before cleaning is not a change (rule 10)', () => {
    const facts: EventFacts = deepFreeze({
      ...STORED_FACTS,
      title: '  Harbor  festival\ntalk ',
      venue: 'Lantern\t Hall',
    });
    expect(updateEvent(STORED, facts, TODAY)).toEqual(STORED);
  });

  it('a changed title is stored cleaned, and recorded cleaned', () => {
    const facts: EventFacts = deepFreeze({
      ...STORED_FACTS,
      title: ' Harbor  festival  talk, moved ',
    });
    const result = updateEvent(STORED, facts, TODAY);
    expect(result.title).toBe('Harbor festival talk, moved');
    expect(historySet(result.changeHistory)).toContainEqual({
      on: TODAY,
      field: 'title',
      from: 'Harbor festival talk',
      to: 'Harbor festival talk, moved',
    });
  });
});

describe('text over its limit is cut before it is compared (settled with rule 10)', () => {
  it('stores and records a long title cut to 300 characters with an ellipsis', () => {
    const facts: EventFacts = deepFreeze({ ...STORED_FACTS, title: 't'.repeat(400) });
    const result = updateEvent(STORED, facts, TODAY);
    expect(result.title).toBe(`${'t'.repeat(299)}…`);
    expect(historySet(result.changeHistory)).toContainEqual({
      on: TODAY,
      field: 'title',
      from: 'Harbor festival talk',
      to: `${'t'.repeat(299)}…`,
    });
    expect(updateEvent(deepFreeze(result), facts, '2026-12-20')).toEqual(result);
  });

  it('stores and records a long venue cut to 200 characters with an ellipsis', () => {
    const facts: EventFacts = deepFreeze({ ...STORED_FACTS, venue: 'v'.repeat(201) });
    const result = updateEvent(STORED, facts, TODAY);
    expect(result.venue).toBe(`${'v'.repeat(199)}…`);
    expect(historySet(result.changeHistory)).toContainEqual({
      on: TODAY,
      field: 'venue',
      from: 'Lantern Hall',
      to: `${'v'.repeat(199)}…`,
    });
  });

  it('a long text whose cut form is stored is not a change', () => {
    const stored: EventRecord = deepFreeze({ ...STORED, organizer: `${'o'.repeat(199)}…` });
    const facts: EventFacts = deepFreeze({ ...STORED_FACTS, organizer: 'o'.repeat(260) });
    expect(updateEvent(stored, facts, TODAY)).toEqual(stored);
  });
});

describe('applying the same facts twice (criterion 3)', () => {
  for (const row of ALL_ROWS) {
    it(`equals applying them once: ${row.name}`, () => {
      const once = deepFreeze(updateEvent(storedFor(row), factsFor(row), TODAY));
      expect(updateEvent(once, factsFor(row), TODAY)).toEqual(once);
      // On a later day the same facts still add nothing.
      expect(updateEvent(once, factsFor(row), '2026-12-20')).toEqual(once);
    });
  }
});

describe('what an update never changes (criterion 3)', () => {
  for (const row of ALL_ROWS) {
    it(`id, createdFrom, firstSeen, evidence and mergedIds: ${row.name}`, () => {
      const stored = storedFor(row);
      const result = updateEvent(stored, factsFor(row), TODAY);
      expect({
        id: result.id,
        createdFrom: result.createdFrom,
        firstSeen: result.firstSeen,
        evidence: result.evidence,
        mergedIds: result.mergedIds,
      }).toEqual({
        id: stored.id,
        createdFrom: stored.createdFrom,
        firstSeen: stored.firstSeen,
        evidence: stored.evidence,
        mergedIds: stored.mergedIds,
      });
    });
  }

  it('status, score and possible duplicates are left for later items', () => {
    for (const row of ALL_ROWS) {
      const result = updateEvent(storedFor(row), factsFor(row), TODAY);
      expect([result.status, result.score, result.possibleDuplicateOf]).toEqual([
        'probable',
        55,
        ['evt-9e8d7c6b5a4f3e2d1c0b9a87'],
      ]);
    }
  });
});
