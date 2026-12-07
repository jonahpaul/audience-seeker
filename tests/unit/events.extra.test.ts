// Points of docs/decisions/0017 that the first test pass leaves open: decoder input that is not
// plain JSON or is very large, prototype key names, the id recipe against the evidence id's,
// the edges of the IANA zone check, a negative zero score, and that createEvent never makes a
// record the decoder refuses. Every value is invented; hosts are under .example.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import {
  attachEvidence,
  createEvent,
  encodeEventsFile,
  eventId,
  mergeEvents,
  updateEvent,
  type EventFacts,
  type EventRecord,
} from '../../src/domain/events.js';
import { evidenceId, type Evidence } from '../../src/domain/records.js';
import { asSourceId, isRecord } from '../support/config-checks.js';
import { plainIssues } from '../support/state-checks.js';
import {
  decodeEventsFailure,
  decodeEventsSuccess,
  expectEventsRejected,
  UNKNOWN_FACTS,
} from '../support/event-checks.js';

const FIXTURE = new URL('../fixtures/events/events.two.canonical.txt', import.meta.url);
const FILE_TEXT = readFileSync(FIXTURE, 'utf8');

/** Fresh parsed copies of the fixture's two events: [lantern walk, festival talk]. */
const fixtureEvents = (): readonly [
  Readonly<Record<string, unknown>>,
  Readonly<Record<string, unknown>>,
] => {
  const parsed: unknown = JSON.parse(FILE_TEXT);
  const events: unknown = isRecord(parsed) ? parsed['events'] : undefined;
  if (!Array.isArray(events)) throw new Error('bad fixture');
  const list: ReadonlyArray<unknown> = events;
  const [first, second] = list;
  if (!isRecord(first) || !isRecord(second)) throw new Error('bad fixture');
  return [first, second];
};

/** The fixture's festival talk (events[1]) with a patch, beside the untouched lantern walk. */
const fileWith = (patch: Readonly<Record<string, unknown>>): Record<string, unknown> => {
  const [first, second] = fixtureEvents();
  return { events: [first, { ...second, ...patch }], version: 1 };
};

const hexOf = (id: string): string => id.slice(id.indexOf('-') + 1);

describe('decoder input that is not plain JSON', () => {
  it('reports a throwing getter as wrong_type at the root, and does not throw', () => {
    const input = {
      version: 1,
      get events(): unknown {
        throw new Error('plantedGetterText');
      },
    };
    // The shared helper walks the input itself, so the error is read directly here.
    expect(plainIssues(decodeEventsFailure(input))).toEqual([{ path: '', code: 'wrong_type' }]);
  });

  it('reports a revoked proxy as wrong_type at the root', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(plainIssues(decodeEventsFailure(proxy))).toEqual([{ path: '', code: 'wrong_type' }]);
  });

  it('reports a hole in the events list as wrong_type at its index', () => {
    const holed: unknown[] = [...fixtureEvents()];
    holed.length = 3;
    expectEventsRejected({ events: holed, version: 1 }, [
      { path: 'events[2]', code: 'wrong_type' },
    ]);
  });

  it('decodes an event with 200 000 merged ids without running out of stack', () => {
    const merged = Array.from(
      { length: 200_000 },
      (_, index) => `evt-2${index.toString(16).padStart(23, '0')}`,
    );
    const decoded = decodeEventsSuccess(fileWith({ merged_ids: merged }));
    expect(decoded[1]?.mergedIds).toHaveLength(200_000);
  });
});

describe('prototype key names are unknown keys', () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    it(`refuses ${key} in an event`, () => {
      const input: unknown = JSON.parse(
        FILE_TEXT.replace(
          '"access_class": "registration_required"',
          `"${key}": {"title": "x"}, "access_class": "registration_required"`,
        ),
      );
      expectEventsRejected(input, [{ path: 'events[1].<unknown>', code: 'unknown_key' }]);
    });

    it(`refuses ${key} in a history entry`, () => {
      const input: unknown = JSON.parse(
        FILE_TEXT.replace('"field": "date"', `"${key}": 1, "field": "date"`),
      );
      expectEventsRejected(input, [
        { path: 'events[1].change_history[0].<unknown>', code: 'unknown_key' },
      ]);
    });
  }

  it('refuses __proto__ at the top level', () => {
    const input: unknown = JSON.parse('{"__proto__": {"version": 1}, "events": [], "version": 1}');
    expectEventsRejected(input, [{ path: '<unknown>', code: 'unknown_key' }]);
  });
});

describe('the event id recipe cannot meet the evidence id recipe (rule 1)', () => {
  const PAIRS: ReadonlyArray<readonly [string, string]> = [
    ['src-001', 'item-77'],
    ['src-1', 'event'],
    ['event', 'src-1'],
    ['src-x9', 'tag:news.harborvale.example,2026:1'],
  ];

  for (const [source, key] of PAIRS) {
    it(`gives other hex digits than an evidence id for ${source} and ${key}`, () => {
      const event = hexOf(eventId(asSourceId(source), key));
      expect(event).not.toBe(hexOf(evidenceId(asSourceId(source), key)));
      // 'event' is itself a well-formed source id: an evidence id of that source, for a key that
      // carries the event's source and key, must not share the event id's input.
      expect(event).not.toBe(hexOf(evidenceId(asSourceId('event'), `${source}\n${key}`)));
      expect(event).not.toBe(hexOf(evidenceId(asSourceId('evt'), `${source}\n${key}`)));
    });
  }
});

describe('time zones are real IANA names, written as the database writes them', () => {
  const ACCEPTED = [
    'Etc/UTC',
    'UTC',
    'Etc/GMT-14',
    'Etc/GMT+12',
    'America/New_York',
    'America/Port-au-Prince',
    'Asia/Kolkata',
    'Asia/Calcutta',
    'US/Pacific',
  ];
  const REFUSED = [
    '+05:00',
    '-05:00',
    'etc/gmt-10',
    'Etc/Gmt-10',
    'ETC/GMT-10',
    'america/new_york',
    'America/NEW_YORK',
    'Asia/KOLKATA',
    'Etc/GMT-15',
    'Etc/GMT-01',
    'UTC+5',
    'Z',
    'Etc/GMT-10 ',
    ' Etc/GMT-10',
    `Etc/${'A'.repeat(80)}`,
  ];

  for (const zone of ACCEPTED) {
    it(`accepts ${zone}`, () => {
      expect(decodeEventsSuccess(fileWith({ time_zone: zone }))).toHaveLength(2);
    });
  }
  for (const zone of REFUSED) {
    it(`refuses ${JSON.stringify(zone)} with invalid_value at time_zone`, () => {
      expectEventsRejected(fileWith({ time_zone: zone }), [
        { path: 'events[1].time_zone', code: 'invalid_value' },
      ]);
    });
  }
});

describe('a score of negative zero', () => {
  it('is decoded as zero, so the record equals what the encoder writes back', () => {
    const decoded = decodeEventsSuccess(fileWith({ score: -0 }));
    expect(Object.is(decoded[1]?.score, 0)).toBe(true);
  });
});

describe('createEvent never makes a record the decoder refuses', () => {
  const EVIDENCE: Evidence = {
    id: 'ev-a93d8aa1cb410e780d47dfc7',
    source: asSourceId('src-001'),
    authority: 'major_news',
    itemKey: 'item-77',
    url: null,
    title: 'Rowing club notice',
    publishedAt: null,
    firstSeen: '2026-12-07',
    match: 'name',
    excerpt: 'Mara Quill will speak.',
    contentHash: 'a'.repeat(64),
  };

  const ROWS: ReadonlyArray<readonly [string, Partial<EventFacts>, Partial<EventFacts>]> = [
    [
      'a time with a month only',
      { date: '2026-12', startTime: '19:00' },
      { date: '2026-12', startTime: null },
    ],
    ['a time with no date', { startTime: '19:00' }, { startTime: null }],
    [
      'a zone with no time',
      { date: '2026-12-14', timeZone: 'Etc/GMT-10' },
      { date: '2026-12-14', timeZone: null },
    ],
    [
      'a zone that is not an IANA name',
      { date: '2026-12-14', startTime: '19:00', timeZone: '+10:00' },
      { date: '2026-12-14', startTime: '19:00', timeZone: null },
    ],
    [
      'a time that is not a time',
      { date: '2026-12-14', startTime: '24:00' },
      { date: '2026-12-14', startTime: null },
    ],
    ['a date that is not real', { date: '2026-02-30' }, { date: null }],
    [
      'an address with user information',
      { eventUrl: 'https://reader:plantedpass@rowing.harborvale.example/a' },
      { eventUrl: null },
    ],
    [
      'an address that is not http',
      { livestreamUrl: 'javascript:alert(1)' },
      { livestreamUrl: null },
    ],
    ['a blank city', { city: ' \t ' }, { city: null }],
    [
      'a registration state on an event open to all',
      { accessClass: 'open_in_person', registrationState: 'open' },
      { accessClass: 'open_in_person', registrationState: 'unknown' },
    ],
  ];

  for (const [name, facts, expected] of ROWS) {
    it(`stores ${name} as unknown, and the record decodes`, () => {
      const event = createEvent({
        evidence: EVIDENCE,
        facts: { ...UNKNOWN_FACTS, ...facts },
        today: '2026-12-07',
      });
      expect(event).toMatchObject({ ...UNKNOWN_FACTS, ...expected });
      expect(decodeEventsSuccess(JSON.parse(encodeEventsFile([event])))).toEqual([event]);
    });
  }
});

describe('a move between two access classes that take no registration (left open by the note)', () => {
  it('makes the state not_applicable, as any move to such a class does', () => {
    const stored = createEvent({
      evidence: {
        id: 'ev-a93d8aa1cb410e780d47dfc7',
        source: asSourceId('src-001'),
        authority: 'major_news',
        itemKey: 'item-77',
        url: null,
        title: 'Rowing club notice',
        publishedAt: null,
        firstSeen: '2026-12-07',
        match: 'name',
        excerpt: 'Mara Quill will speak.',
        contentHash: 'a'.repeat(64),
      },
      facts: { ...UNKNOWN_FACTS, accessClass: 'open_in_person' },
      today: '2026-12-07',
    });
    const result = updateEvent(
      stored,
      { ...UNKNOWN_FACTS, accessClass: 'livestream_only' },
      '2026-12-08',
    );
    expect([result.accessClass, result.registrationState]).toEqual([
      'livestream_only',
      'not_applicable',
    ]);
    expect(result.changeHistory).toEqual([
      { on: '2026-12-08', field: 'access_class', from: 'open_in_person', to: 'livestream_only' },
      { on: '2026-12-08', field: 'registration_state', from: null, to: 'not_applicable' },
    ]);
  });
});

/** The fixture's festival talk as a decoded record. */
const festivalTalk = (): EventRecord => {
  const event = decodeEventsSuccess(JSON.parse(FILE_TEXT))[1];
  if (event === undefined) throw new Error('bad fixture');
  return event;
};

describe('attachEvidence takes only evidence ids', () => {
  for (const id of ['evt-1a2b3c4d5e6f708192a3b4c5', '', 'ev-A93D8AA1CB410E780D47DFC7']) {
    it(`leaves the record unchanged for ${JSON.stringify(id)}`, () => {
      const event = festivalTalk();
      expect(attachEvidence(event, id)).toEqual(event);
    });
  }
});

describe('history values in the file (from and to)', () => {
  const HOST = 'https://rowing.harborvale.example/';
  const url = (length: number): string => `${HOST}${'a'.repeat(length - HOST.length)}`;

  /** The fixture with its one history entry of events[1] replaced. */
  const withEntry = (entry: Readonly<Record<string, unknown>>): Record<string, unknown> =>
    fileWith({
      change_history: [{ on: '2026-11-20', field: 'title', from: null, to: 'x', ...entry }],
    });

  const REFUSED: ReadonlyArray<
    readonly [string, Readonly<Record<string, unknown>>, string, string]
  > = [
    ['empty text as from', { from: '' }, 'from', 'invalid_value'],
    ['empty text as to', { to: '' }, 'to', 'invalid_value'],
    ['301 characters on a text field', { to: 't'.repeat(301) }, 'to', 'invalid_value'],
    [
      '301 characters on the venue',
      { field: 'venue', from: 'v'.repeat(301) },
      'from',
      'invalid_value',
    ],
    [
      '2001 characters on an address field',
      { field: 'event_url', to: url(2001) },
      'to',
      'invalid_value',
    ],
    ['a number', { from: 17 }, 'from', 'wrong_type'],
  ];
  for (const [name, entry, key, code] of REFUSED) {
    it(`refuses ${name}: ${code} at ${key}`, () => {
      expectEventsRejected(withEntry(entry), [
        { path: `events[1].change_history[0].${key}`, code },
      ]);
    });
  }

  const ACCEPTED: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]> = [
    ['300 characters on a text field', { from: 't'.repeat(300) }],
    ['2000 characters on an address field', { field: 'livestream_url', to: url(2000) }],
    ['null on both sides', { to: null }],
  ];
  for (const [name, entry] of ACCEPTED) {
    it(`accepts ${name}`, () => {
      expect(decodeEventsSuccess(withEntry(entry))).toHaveLength(2);
    });
  }

  it('accepts every entry updateEvent writes, with the longest storable values', () => {
    const longest = (letter: string): EventFacts => ({
      title: letter.repeat(300),
      date: '2026-12-15',
      startTime: '18:30',
      timeZone: 'Etc/GMT-11',
      city: letter.repeat(200),
      venue: letter.repeat(200),
      organizer: letter.repeat(200),
      eventUrl: `${url(1999)}${letter}`,
      registrationUrl: `${url(1999)}${letter}`,
      livestreamUrl: `${url(1999)}${letter}`,
      eventClass: 'conference',
      accessClass: 'ticketed',
      registrationState: 'sold_out',
    });
    const first = updateEvent(festivalTalk(), longest('p'), '2026-12-07');
    const second = updateEvent(first, longest('q'), '2026-12-08');
    expect(second.changeHistory.length).toBeGreaterThan(20);
    expect(decodeEventsSuccess(JSON.parse(encodeEventsFile([second])))).toEqual([second]);
  });
});

describe('mergeEvents on two records with one id and one firstSeen', () => {
  it('gives the same record in both argument orders', () => {
    const one = festivalTalk();
    const other: EventRecord = {
      ...one,
      title: 'Festival talk, another reading',
      city: 'Old Quay',
      status: 'confirmed',
      score: 90,
    };
    expect(mergeEvents(other, one)).toEqual(mergeEvents(one, other));
  });
});
