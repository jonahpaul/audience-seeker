// Criteria 6 and 7 of docs/decisions/0017: the events file (C07, C13) and every refusal of
// rule 9. The expected text is tests/fixtures/events/events.two.canonical.txt, written by
// hand: events sorted by id, keys sorted, two-space indentation, every non-empty array one
// element per line, final line feed. It is a .txt file because the formatter would fold the
// short id lists of a .json file onto one line, which canonical JSON does not do. The seeded
// round-trip property is in tests/property/events.property.test.ts.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import { encodeEventsFile, type EventRecord } from '../../src/domain/events.js';
import { inventToken, isRecord } from '../support/config-checks.js';
import {
  decodeEventsSuccess,
  EVENT_KEYS,
  EVENT_MEMORY_KEYS,
  expectEventsRejected,
  expectEventsRejectedAmong,
} from '../support/event-checks.js';
import { asUnknown } from '../support/state-checks.js';

const FIXTURE = new URL('../fixtures/events/events.two.canonical.txt', import.meta.url);
const FILE_TEXT = readFileSync(FIXTURE, 'utf8');
const EMPTY_FILE = '{\n  "events": [],\n  "version": 1\n}\n';

const ID_B = 'evt-0f4e2d6c8a1b3957e0c2a4b6';
const ID_A = 'evt-1a2b3c4d5e6f708192a3b4c5';

/** events[0] of the fixture: an occasion with only the month known. */
const LANTERN_WALK: EventRecord = {
  id: ID_B,
  createdFrom: 'ev-3c5e7a9b1d2f4a6c8e0b2d4f',
  firstSeen: '2026-12-01',
  evidence: ['ev-3c5e7a9b1d2f4a6c8e0b2d4f'],
  status: 'lead_only',
  score: 0,
  mergedIds: [],
  possibleDuplicateOf: [],
  changeHistory: [],
  title: 'Quay lantern walk — winter',
  date: '2027-01',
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
};

/** events[1] of the fixture: an occasion with most values known. */
const FESTIVAL_TALK: EventRecord = {
  id: ID_A,
  createdFrom: 'ev-0d110f91059f347f9c54c102',
  firstSeen: '2026-11-02',
  evidence: ['ev-0d110f91059f347f9c54c102', 'ev-a93d8aa1cb410e780d47dfc7'],
  status: 'probable',
  score: 55,
  mergedIds: ['evt-5c6d7e8f9a0b1c2d3e4f5a6b'],
  possibleDuplicateOf: ['evt-9e8d7c6b5a4f3e2d1c0b9a87'],
  changeHistory: [{ on: '2026-11-20', field: 'date', from: '2026-12', to: '2026-12-14' }],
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

const encode = (events: ReadonlyArray<EventRecord>): unknown => encodeEventsFile(events);

const OMIT = Symbol('omit');
type Patch = Readonly<Record<string, unknown>>;

const applyPatch = (base: Patch, patch: Patch): Record<string, unknown> =>
  Object.fromEntries([
    ...Object.entries(base).filter(([key]) => !Object.hasOwn(patch, key)),
    ...Object.entries(patch).filter(([, value]) => value !== OMIT),
  ]);

/** Fresh parsed copies of the fixture's two events: [lantern walk, festival talk]. */
const fixtureEvents = (): readonly [Patch, Patch] => {
  const parsed: unknown = JSON.parse(FILE_TEXT);
  const events: unknown = isRecord(parsed) ? parsed['events'] : undefined;
  if (!Array.isArray(events)) throw new Error('bad fixture');
  const list: ReadonlyArray<unknown> = events;
  const [first, second] = list;
  if (!isRecord(first) || !isRecord(second)) throw new Error('bad fixture');
  return [first, second];
};

/** The fixture with a patch on events[1] (the festival talk), and on the top level. */
const fileWith = (patch: Patch = {}, topPatch: Patch = {}): Record<string, unknown> => {
  const [first, second] = fixtureEvents();
  return applyPatch({ events: [first, applyPatch(second, patch)], version: 1 }, topPatch);
};

/** The fixture with a patch on events[0] (the lantern walk, month only). */
const fileWithFirst = (patch: Patch): Record<string, unknown> => {
  const [first, second] = fixtureEvents();
  return { events: [applyPatch(first, patch), second], version: 1 };
};

/** The fixture with a patch on the first change_history entry of events[1]. */
const fileWithChange = (patch: Patch): Record<string, unknown> => {
  const [, second] = fixtureEvents();
  const history: unknown = second['change_history'];
  const entry: unknown = Array.isArray(history) ? history[0] : undefined;
  if (!isRecord(entry)) throw new Error('bad fixture');
  return fileWith({ change_history: [applyPatch(entry, patch)] });
};

const label = (value: unknown): string => {
  if (typeof value === 'string' && value.length > 40) {
    return `${JSON.stringify(value.slice(0, 3))}... (${String(value.length)} characters)`;
  }
  return JSON.stringify(value);
};

const user = ['re', 'ader'].join('');
const password = inventToken(1702, 14);

const HOST = 'https://rowing.harborvale.example/';
const URL_2000 = `${HOST}${'a'.repeat(2000 - HOST.length)}`;
const URL_2001 = `${HOST}${'a'.repeat(2001 - HOST.length)}`;

describe('encodeEventsFile (criterion 6, rule 8)', () => {
  it('writes the two events given out of order as the hand-written text', () => {
    expect(encode([FESTIVAL_TALK, LANTERN_WALK])).toBe(FILE_TEXT);
  });

  it('gives the same text whatever the input order', () => {
    expect(encode([LANTERN_WALK, FESTIVAL_TALK])).toBe(FILE_TEXT);
  });

  it('writes an empty list as an empty file of version 1', () => {
    expect(encode([])).toBe(EMPTY_FILE);
  });
});

describe('decodeEventsFile (criteria 6 and 7, rule 9)', () => {
  it('gives the events back from the parsed text, sorted by id', () => {
    const decoded = decodeEventsSuccess(JSON.parse(FILE_TEXT));
    expect(decoded).toEqual([LANTERN_WALK, FESTIVAL_TALK]);
    for (const event of decoded) {
      expect(Object.keys(asUnknown(event) ?? {}).sort()).toEqual(EVENT_MEMORY_KEYS);
    }
  });

  it('accepts an empty events list', () => {
    expect(decodeEventsSuccess({ events: [], version: 1 })).toEqual([]);
  });

  it('accepts the events in any order, and encoding sorts them', () => {
    const [first, second] = fixtureEvents();
    const decoded = decodeEventsSuccess({ events: [second, first], version: 1 });
    expect(new Set(decoded.map((event) => event.id))).toEqual(new Set([ID_A, ID_B]));
    expect(encodeEventsFile(decoded)).toBe(FILE_TEXT);
  });

  it('the address rows sit on either side of the limit', () => {
    expect(URL_2000).toHaveLength(2000);
    expect(URL_2001).toHaveLength(2001);
  });

  describe('input that is not an object', () => {
    for (const input of [null, [], 'plantedTopLevelText', 1]) {
      it(`rejects ${JSON.stringify(input)} at the root`, () => {
        expectEventsRejected(input, [{ path: '', code: 'wrong_type' }]);
      });
    }
  });

  describe('top level: an unknown key or version, a wrong type', () => {
    const ROWS: ReadonlyArray<readonly [string, Patch, string, string]> = [
      ['an unknown key', { plantedTopKey: 'plantedTopValue' }, '<unknown>', 'unknown_key'],
      ['no version', { version: OMIT }, 'version', 'missing'],
      ['version 2', { version: 2 }, 'version', 'invalid_value'],
      ['version 0', { version: 0 }, 'version', 'invalid_value'],
      ['version as text', { version: '1' }, 'version', 'wrong_type'],
      ['no events', { events: OMIT }, 'events', 'missing'],
      ['events as an object', { events: {} }, 'events', 'wrong_type'],
      ['events as text', { events: 'plantedEventsText' }, 'events', 'wrong_type'],
    ];
    for (const [name, patch, path, code] of ROWS) {
      it(`rejects ${name}: ${path} ${code}`, () => {
        expectEventsRejected(fileWith({}, patch), [{ path, code }]);
      });
    }
    it('accepts the unpatched neighbour', () => {
      expect(decodeEventsSuccess(fileWith())).toHaveLength(2);
    });
  });

  describe('one event: shape', () => {
    it('rejects an event that is not an object', () => {
      const [first] = fixtureEvents();
      for (const bad of ['plantedEventText', null, 7, []]) {
        expectEventsRejected({ events: [first, bad], version: 1 }, [
          { path: 'events[1]', code: 'wrong_type' },
        ]);
      }
    });

    it('rejects an unknown key in an event', () => {
      expectEventsRejected(fileWith({ plantedEventKey: 'plantedEventValue' }), [
        { path: 'events[1].<unknown>', code: 'unknown_key' },
      ]);
    });

    for (const key of EVENT_KEYS) {
      it(`rejects an event without ${key}`, () => {
        expectEventsRejected(fileWithFirst({ [key]: OMIT }), [
          { path: `events[0].${key}`, code: 'missing' },
        ]);
      });
    }
  });

  // Rows on events[1], the festival talk, unless the name says otherwise.
  const REJECTED: ReadonlyArray<readonly [string, string, Patch, string]> = [
    // An id of the wrong form.
    ['id', 'too short', { id: 'evt-0123456789' }, 'invalid_value'],
    ['id', 'upper case', { id: 'evt-1A2B3C4D5E6F708192A3B4C5' }, 'invalid_value'],
    ['id', 'the evidence form', { id: 'ev-1a2b3c4d5e6f708192a3b4c5' }, 'invalid_value'],
    ['id', 'too long', { id: 'evt-1a2b3c4d5e6f708192a3b4c50' }, 'invalid_value'],
    ['id', 'not hex', { id: 'evt-1a2b3c4d5e6f708192a3b4cg' }, 'invalid_value'],
    ['id', 'a number', { id: 42 }, 'wrong_type'],
    ['id', 'null', { id: null }, 'wrong_type'],
    ['created_from', 'an event id', { created_from: ID_A }, 'invalid_value'],
    ['created_from', 'too short', { created_from: 'ev-0d110f91' }, 'invalid_value'],
    ['created_from', 'a number', { created_from: 7 }, 'wrong_type'],
    // Dates of the record itself.
    ['first_seen', 'not a real day', { first_seen: '2026-02-29' }, 'invalid_value'],
    ['first_seen', 'a month only', { first_seen: '2026-11' }, 'invalid_value'],
    ['first_seen', 'null', { first_seen: null }, 'wrong_type'],
    // Value sets.
    ['status', 'not a status', { status: 'planted_status' }, 'invalid_value'],
    ['status', 'unknown, which is not a status', { status: 'unknown' }, 'invalid_value'],
    ['status', 'null', { status: null }, 'wrong_type'],
    ['event_class', 'not a class', { event_class: 'planted_class' }, 'invalid_value'],
    ['event_class', 'null', { event_class: null }, 'wrong_type'],
    ['registration_state', 'not a state', { registration_state: 'planted' }, 'invalid_value'],
    ['registration_state', 'a boolean', { registration_state: false }, 'wrong_type'],
    // A score that is not a whole number from 0 to 100.
    ['score', '101', { score: 101 }, 'invalid_value'],
    ['score', '-1', { score: -1 }, 'invalid_value'],
    ['score', '55.5', { score: 55.5 }, 'invalid_value'],
    ['score', 'text', { score: '55' }, 'wrong_type'],
    ['score', 'null', { score: null }, 'wrong_type'],
    // Text that is empty or too long, or of the wrong type.
    ['title', 'empty', { title: '' }, 'invalid_value'],
    ['title', '301 characters', { title: 't'.repeat(301) }, 'invalid_value'],
    ['title', 'a number', { title: 17 }, 'wrong_type'],
    ['title', 'null', { title: null }, 'wrong_type'],
    ['city', 'empty', { city: '' }, 'invalid_value'],
    ['city', '201 characters', { city: 'c'.repeat(201) }, 'invalid_value'],
    ['city', 'a number', { city: 5 }, 'wrong_type'],
    ['venue', 'empty', { venue: '' }, 'invalid_value'],
    ['venue', 'a boolean', { venue: true }, 'wrong_type'],
    ['organizer', 'empty', { organizer: '' }, 'invalid_value'],
    ['organizer', 'an array', { organizer: [] }, 'wrong_type'],
    // An address that is not http or https, or that carries user information.
    ['event_url', 'ftp', { event_url: 'ftp://files.harborvale.example/talk' }, 'invalid_value'],
    ['event_url', 'javascript', { event_url: 'javascript:alert(1)' }, 'invalid_value'],
    ['event_url', 'relative', { event_url: '/events/festival-talk' }, 'invalid_value'],
    [
      'event_url',
      'protocol-relative',
      { event_url: '//rowing.harborvale.example/events/festival-talk' },
      'invalid_value',
    ],
    [
      'event_url',
      'a user name and password',
      { event_url: `https://${user}:${password}@rowing.harborvale.example/events/a` },
      'invalid_value',
    ],
    ['event_url', 'a number', { event_url: 5 }, 'wrong_type'],
    [
      'registration_url',
      'a user name only',
      { registration_url: `https://${user}@tickets.harborvale.example/festival-talk` },
      'invalid_value',
    ],
    [
      'registration_url',
      'mailto',
      { registration_url: 'mailto:desk@harborvale.example' },
      'invalid_value',
    ],
    ['livestream_url', 'data', { livestream_url: 'data:text/html,plantedpage' }, 'invalid_value'],
    ['livestream_url', 'not an address', { livestream_url: 'plantedNoAddress' }, 'invalid_value'],
    // An address over 2000 characters.
    ['event_url', 'over 2000 characters', { event_url: URL_2001 }, 'invalid_value'],
    ['registration_url', 'over 2000 characters', { registration_url: URL_2001 }, 'invalid_value'],
    ['livestream_url', 'over 2000 characters', { livestream_url: URL_2001 }, 'invalid_value'],
    // A time that is not a time, or not alone.
    ['start_time', '24:00', { start_time: '24:00', time_zone: null }, 'invalid_value'],
    ['start_time', '19:60', { start_time: '19:60', time_zone: null }, 'invalid_value'],
    ['start_time', 'one hour digit', { start_time: '7:00', time_zone: null }, 'invalid_value'],
    ['start_time', 'with seconds', { start_time: '19:00:00', time_zone: null }, 'invalid_value'],
    ['start_time', 'a number', { start_time: 1900, time_zone: null }, 'wrong_type'],
    ['time_zone', 'not a zone', { time_zone: 'Planted/Nowhere' }, 'invalid_value'],
    ['time_zone', 'an invented area', { time_zone: 'Harborvale/Quay' }, 'invalid_value'],
    ['time_zone', 'free text', { time_zone: 'harbor time' }, 'invalid_value'],
    ['time_zone', 'a number', { time_zone: 10 }, 'wrong_type'],
    // Lists of the wrong type.
    ['evidence', 'text', { evidence: 'ev-0d110f91059f347f9c54c102' }, 'wrong_type'],
    ['merged_ids', 'an object', { merged_ids: {} }, 'wrong_type'],
    ['possible_duplicate_of', 'text', { possible_duplicate_of: 'plantedListText' }, 'wrong_type'],
    ['change_history', 'an object', { change_history: {} }, 'wrong_type'],
    // A registration state on an event that takes no registration.
    [
      'registration_state',
      'open, on an event open to all',
      { access_class: 'open_in_person' },
      'invalid_value',
    ],
    [
      'registration_state',
      'sold out, on a livestream',
      { access_class: 'livestream_only', registration_state: 'sold_out' },
      'invalid_value',
    ],
    [
      'registration_state',
      'closed, on a press event',
      { access_class: 'press_only', registration_state: 'closed' },
      'invalid_value',
    ],
    [
      'registration_state',
      'open, on an event of unknown access',
      { access_class: 'unknown' },
      'invalid_value',
    ],
  ];

  describe('one event: a value that breaks a rule', () => {
    for (const [key, name, patch, code] of REJECTED) {
      it(`rejects ${key} ${name}: ${code}`, () => {
        expectEventsRejected(fileWith(patch), [{ path: `events[1].${key}`, code }]);
      });
    }
  });

  // Rows on events[0], the lantern walk, which knows only its month and has no time.
  const REJECTED_FIRST: ReadonlyArray<readonly [string, string, Patch, string]> = [
    ['date', 'not a real day', { date: '2026-02-30' }, 'invalid_value'],
    ['date', 'not a real month', { date: '2026-13' }, 'invalid_value'],
    ['date', 'month zero', { date: '2026-00' }, 'invalid_value'],
    ['date', 'one day digit', { date: '2026-12-1' }, 'invalid_value'],
    ['date', 'one month digit', { date: '2026-1' }, 'invalid_value'],
    ['date', 'a year only', { date: '2026' }, 'invalid_value'],
    ['date', 'a date and time', { date: '2026-12-14T19:00' }, 'invalid_value'],
    ['date', 'another layout', { date: '12/14/2026' }, 'invalid_value'],
    ['date', 'empty', { date: '' }, 'invalid_value'],
    ['date', 'a number', { date: 20261214 }, 'wrong_type'],
    ['start_time', 'with a month only', { start_time: '19:00' }, 'invalid_value'],
    ['start_time', 'with no date', { date: null, start_time: '19:00' }, 'invalid_value'],
    ['time_zone', 'without a time', { time_zone: 'Etc/GMT-10' }, 'invalid_value'],
    [
      'time_zone',
      'without a time or a date',
      { date: null, time_zone: 'Etc/GMT-10' },
      'invalid_value',
    ],
    ['access_class', 'not a class', { access_class: 'planted_access' }, 'invalid_value'],
    ['access_class', 'a number', { access_class: 3 }, 'wrong_type'],
  ];

  describe('one event: dates, times and zones (rule 4)', () => {
    for (const [key, name, patch, code] of REJECTED_FIRST) {
      it(`rejects ${key} ${name}: ${code}`, () => {
        expectEventsRejected(fileWithFirst(patch), [{ path: `events[0].${key}`, code }]);
      });
    }
  });

  const ACCEPTED: ReadonlyArray<readonly [string, Patch]> = [
    ['an id that sorts last', { id: 'evt-ffffffffffffffffffffffff' }],
    ['score 0', { score: 0 }],
    ['score 100', { score: 100 }],
    ['a title of 300 characters', { title: 't'.repeat(300) }],
    ['a city of 200 characters', { city: 'c'.repeat(200) }],
    ['a venue of 200 characters', { venue: 'v'.repeat(200) }],
    ['an organizer of 200 characters', { organizer: 'o'.repeat(200) }],
    ['unknown city, venue and organizer', { city: null, venue: null, organizer: null }],
    ['an http address', { event_url: 'http://rowing.harborvale.example/a' }],
    ['an address of exactly 2000 characters', { event_url: URL_2000 }],
    ['a livestream address', { livestream_url: 'https://stream.harborvale.example/live' }],
    ['unknown addresses', { event_url: null, registration_url: null }],
    ['a leap day', { date: '2028-02-29' }],
    ['a time without a zone', { time_zone: null }],
    ['neither time nor zone', { start_time: null, time_zone: null }],
    ['midnight', { start_time: '00:00' }],
    ['one minute to midnight', { start_time: '23:59' }],
    ['another zone', { time_zone: 'Etc/UTC' }],
    ['ticketed and closed', { access_class: 'ticketed', registration_state: 'closed' }],
    [
      'open to all and not applicable',
      { access_class: 'open_in_person', registration_state: 'not_applicable' },
    ],
    ['press only and unknown', { access_class: 'press_only', registration_state: 'unknown' }],
    ['unknown access and state', { access_class: 'unknown', registration_state: 'unknown' }],
    ['registration required and sold out', { registration_state: 'sold_out' }],
    ['status confirmed', { status: 'confirmed' }],
    ['status cancelled', { status: 'cancelled' }],
    ['status postponed', { status: 'postponed' }],
    ['status past', { status: 'past' }],
    ['status lead_only', { status: 'lead_only' }],
    ['event class virtual', { event_class: 'virtual' }],
    ['empty lists', { merged_ids: [], possible_duplicate_of: [], change_history: [] }],
    ['the other event as a possible duplicate', { possible_duplicate_of: [ID_B] }],
    [
      'two possible duplicates, sorted',
      { possible_duplicate_of: [ID_B, 'evt-9e8d7c6b5a4f3e2d1c0b9a87'] },
    ],
  ];

  describe('accepted neighbours', () => {
    for (const [name, patch] of ACCEPTED) {
      it(`accepts ${name}`, () => {
        expect(decodeEventsSuccess(fileWith(patch))).toHaveLength(2);
      });
    }
    for (const date of ['2026-12', '2026-02', null, '2027-01-31']) {
      it(`accepts a month-only event with date ${label(date)}`, () => {
        expect(decodeEventsSuccess(fileWithFirst({ date }))).toHaveLength(2);
      });
    }
  });

  describe('ids across events', () => {
    it('reports a repeated id as duplicate_id on the later event', () => {
      expectEventsRejected(fileWith({ id: ID_B }), [
        { path: 'events[1].id', code: 'duplicate_id' },
      ]);
    });

    // Rule 9 names the refusal but not where it is reported or under which code.
    it('rejects an id that also appears in a later event’s mergedIds', () => {
      expectEventsRejectedAmong(
        fileWith({ merged_ids: [ID_B] }),
        ['events[0].id', 'events[1].merged_ids', 'events[1].merged_ids[0]'],
        ['duplicate_id', 'invalid_value'],
      );
    });

    it('rejects an id that also appears in an earlier event’s mergedIds', () => {
      expectEventsRejectedAmong(
        fileWithFirst({ merged_ids: [ID_A] }),
        ['events[1].id', 'events[0].merged_ids', 'events[0].merged_ids[0]'],
        ['duplicate_id', 'invalid_value'],
      );
    });

    it('rejects an event that lists itself as merged', () => {
      expectEventsRejectedAmong(
        fileWith({ merged_ids: [ID_A] }),
        ['events[1].id', 'events[1].merged_ids', 'events[1].merged_ids[0]'],
        ['duplicate_id', 'invalid_value'],
      );
    });

    it('rejects an event that lists itself as a possible duplicate', () => {
      expectEventsRejectedAmong(
        fileWith({ possible_duplicate_of: [ID_A] }),
        ['events[1].possible_duplicate_of', 'events[1].possible_duplicate_of[0]'],
        ['invalid_value'],
      );
    });
  });

  // Settled while the code was written: "Each is invalid_value or duplicate_id at the field or
  // the element", so both codes and both forms of path are allowed.
  describe('three more refusals (settled while the code was written)', () => {
    const CODES = ['invalid_value', 'duplicate_id'];
    const MERGED = 'evt-5c6d7e8f9a0b1c2d3e4f5a6b';

    it('rejects created_from that is not one of the record’s evidence ids', () => {
      const input = fileWith({ created_from: 'ev-ffffffffffffffffffffff99' });
      const paths = [
        'events[1].created_from',
        'events[1].evidence',
        'events[1].evidence[0]',
        'events[1].evidence[1]',
      ];
      expectEventsRejectedAmong(input, paths, CODES);
    });

    it('rejects created_from left out of a one-id evidence list', () => {
      const input = fileWithFirst({ evidence: ['ev-000000000000000000000a01'] });
      const paths = ['events[0].created_from', 'events[0].evidence', 'events[0].evidence[0]'];
      expectEventsRejectedAmong(input, paths, CODES);
    });

    it('accepts created_from that is the record’s second evidence id', () => {
      const input = fileWith({ created_from: 'ev-a93d8aa1cb410e780d47dfc7' });
      expect(decodeEventsSuccess(input)).toHaveLength(2);
    });

    it('rejects an id in the merged_ids of two events', () => {
      const paths = [
        'events[0].merged_ids',
        'events[0].merged_ids[0]',
        'events[1].merged_ids',
        'events[1].merged_ids[0]',
      ];
      expectEventsRejectedAmong(fileWithFirst({ merged_ids: [MERGED] }), paths, CODES);
    });

    it('accepts two events that each have merged ids of their own', () => {
      const input = fileWithFirst({ merged_ids: ['evt-3333333333333333333333c3'] });
      expect(decodeEventsSuccess(input)).toHaveLength(2);
    });

    it('rejects a possible duplicate that is one of the record’s own merged ids', () => {
      const paths = [
        'events[1].possible_duplicate_of',
        'events[1].possible_duplicate_of[0]',
        'events[1].merged_ids',
        'events[1].merged_ids[0]',
      ];
      expectEventsRejectedAmong(fileWith({ possible_duplicate_of: [MERGED] }), paths, CODES);
    });

    it('rejects it among other possible duplicates too', () => {
      const possible = [MERGED, 'evt-9e8d7c6b5a4f3e2d1c0b9a87'];
      const paths = [
        'events[1].possible_duplicate_of',
        'events[1].possible_duplicate_of[0]',
        'events[1].merged_ids',
        'events[1].merged_ids[0]',
      ];
      expectEventsRejectedAmong(fileWith({ possible_duplicate_of: possible }), paths, CODES);
    });
  });

  describe('id lists (the element path is open)', () => {
    const at = (key: string, indices: ReadonlyArray<number>): ReadonlyArray<string> => [
      `events[1].${key}`,
      ...indices.map((index) => `events[1].${key}[${String(index)}]`),
    ];

    // Pairs in descending order. None of these ids is the id of an event in the file.
    const DESCENDING: ReadonlyArray<readonly [string, string, string]> = [
      ['evidence', 'ev-a93d8aa1cb410e780d47dfc7', 'ev-0d110f91059f347f9c54c102'],
      ['merged_ids', 'evt-5c6d7e8f9a0b1c2d3e4f5a6b', 'evt-3333333333333333333333c3'],
      ['possible_duplicate_of', 'evt-9e8d7c6b5a4f3e2d1c0b9a87', 'evt-2222222222222222222222b2'],
    ];
    for (const [key, high, low] of DESCENDING) {
      it(`rejects an unsorted ${key} list`, () => {
        const input = fileWith({ [key]: [high, low] });
        expectEventsRejectedAmong(input, at(key, [0, 1]), ['invalid_value']);
      });

      it(`rejects a ${key} list with a repeat`, () => {
        const input = fileWith({ [key]: [low, low] });
        expectEventsRejectedAmong(input, at(key, [0, 1]), ['invalid_value', 'duplicate_id']);
      });

      it(`accepts the same ${key} pair sorted`, () => {
        expect(decodeEventsSuccess(fileWith({ [key]: [low, high] }))).toHaveLength(2);
      });
    }

    it('rejects an empty evidence list (created_from is then in no list either)', () => {
      const paths = [...at('evidence', []), 'events[1].created_from'];
      expectEventsRejectedAmong(fileWith({ evidence: [] }), paths, ['invalid_value']);
    });

    // The evidence rows keep the record's created_from id in the list, so the bad element is
    // the only thing wrong.
    const CREATOR = 'ev-0d110f91059f347f9c54c102';
    const ELEMENTS: ReadonlyArray<readonly [string, unknown, ReadonlyArray<unknown>, string]> = [
      [
        'evidence',
        'evt-1a2b3c4d5e6f708192a3b4c5',
        [CREATOR, 'evt-1a2b3c4d5e6f708192a3b4c5'],
        'invalid_value',
      ],
      ['evidence', 'ev-0d110f91', ['ev-0d110f91', CREATOR], 'invalid_value'],
      ['evidence', 7, [7, CREATOR], 'wrong_type'],
      ['merged_ids', 'ev-0d110f91059f347f9c54c102', [CREATOR], 'invalid_value'],
      ['merged_ids', null, [null], 'wrong_type'],
      ['possible_duplicate_of', 'evt-PLANTED', ['evt-PLANTED'], 'invalid_value'],
      ['possible_duplicate_of', 3, [3], 'wrong_type'],
    ];
    for (const [key, element, list, code] of ELEMENTS) {
      it(`rejects ${key} holding ${label(element)}: ${code}`, () => {
        expectEventsRejectedAmong(fileWith({ [key]: list }), at(key, [0, 1]), [code]);
      });
    }
  });

  describe('change_history entries (the entry path is open)', () => {
    const at = (key: string | null): ReadonlyArray<string> => [
      'events[1].change_history',
      'events[1].change_history[0]',
      ...(key === null ? [] : [`events[1].change_history[0].${key}`]),
    ];

    const ROWS: ReadonlyArray<readonly [string, Patch, string | null, string]> = [
      ['a date that is not real', { on: '2026-02-30' }, 'on', 'invalid_value'],
      ['a month as its date', { on: '2026-11' }, 'on', 'invalid_value'],
      ['a field outside the list', { field: 'planted_field' }, 'field', 'invalid_value'],
      ['the evidence list as its field', { field: 'evidence' }, 'field', 'invalid_value'],
      ['a number as from', { from: 17 }, 'from', 'wrong_type'],
      ['a boolean as to', { to: true }, 'to', 'wrong_type'],
      ['no to', { to: OMIT }, 'to', 'missing'],
      ['no on', { on: OMIT }, 'on', 'missing'],
      ['an unknown key', { plantedChangeKey: 'plantedChangeValue' }, '<unknown>', 'unknown_key'],
    ];
    for (const [name, patch, key, code] of ROWS) {
      it(`rejects an entry with ${name}: ${code}`, () => {
        expectEventsRejectedAmong(fileWithChange(patch), at(key), [code]);
      });
    }

    it('rejects an entry that is not an object', () => {
      const input = fileWith({ change_history: ['plantedEntryText'] });
      expectEventsRejectedAmong(input, at(null), ['wrong_type']);
    });

    it('accepts an entry from a value to unknown', () => {
      const input = fileWithChange({ field: 'start_time', from: '19:00', to: null });
      expect(decodeEventsSuccess(input)).toHaveLength(2);
    });
  });

  it('reports every issue, sorted by path then code', () => {
    const [first, second] = fixtureEvents();
    const input = {
      events: [
        applyPatch(first, { date: '2026-02-30', score: 101 }),
        applyPatch(second, { title: OMIT, plantedEventKey: 1, city: '' }),
      ],
      version: 2,
    };
    expectEventsRejected(input, [
      { path: 'events[0].date', code: 'invalid_value' },
      { path: 'events[0].score', code: 'invalid_value' },
      { path: 'events[1].<unknown>', code: 'unknown_key' },
      { path: 'events[1].city', code: 'invalid_value' },
      { path: 'events[1].title', code: 'missing' },
      { path: 'version', code: 'invalid_value' },
    ]);
  });
});

describe('stable bytes (criterion 6, C13)', () => {
  const roundTrip = (text: string): unknown =>
    encodeEventsFile(decodeEventsSuccess(JSON.parse(text)));

  it('the hand-written file survives a decode and encode unchanged', () => {
    expect(roundTrip(FILE_TEXT)).toBe(FILE_TEXT);
  });

  it('decoding what was encoded gives equal records and the same bytes again', () => {
    const first = encode([FESTIVAL_TALK, LANTERN_WALK]);
    expect(typeof first).toBe('string');
    const decoded = decodeEventsSuccess(JSON.parse(String(first)));
    expect(decoded).toEqual([LANTERN_WALK, FESTIVAL_TALK]);
    expect(roundTrip(String(first))).toBe(first);
  });

  it('an empty file survives a decode and encode unchanged', () => {
    expect(roundTrip(EMPTY_FILE)).toBe(EMPTY_FILE);
  });
});
