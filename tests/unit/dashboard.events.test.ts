// Criteria 1 to 7, 10 and 12 of docs/decisions/0022, with rule 11 (C24, and the rendering parts
// of C02 and C12): the event sections of the dashboard. Every expected line is written out by
// hand from rules 2 to 9. Records are built in tests/support/event-render-checks.ts from 0017's
// createEvent; malformed ones spread a valid record and overwrite a field with a cast. Every
// name, place and host is invented.
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from '@effect/vitest';

import type {
  AccessClass,
  AttendanceStatus,
  ChangedField,
  EventRecord,
  RegistrationState,
} from '../../src/domain/events.js';
import type { Evidence } from '../../src/domain/records.js';
import {
  addDays,
  dashboard,
  digest,
  FIXTURE_INPUT,
  healthOf,
  makeRecord,
  RECORD_A,
  RECORD_B,
  RECORD_C,
  RECORD_D,
  RECORD_E,
  RECORD_F,
  RECORD_X,
  RECORD_Y,
  sectionLines,
  type DashboardInputShape,
  type DigestInputShape,
} from '../support/dashboard-data.js';
import {
  ACT,
  blockFor,
  CHANGED,
  change,
  dashboardWith,
  digestWith,
  EVENT_HEADINGS,
  eventIdOf,
  headingsOf,
  headParts,
  HEADINGS_WITH_EVENTS,
  idsIn,
  idSpan,
  LEADS,
  linked,
  makeEvent,
  PAST,
  sectionBlocks,
  sourceLink,
  UPCOMING,
  WAITING,
  withoutEventSections,
  withRaw,
  type EventDashboardInput,
} from '../support/event-render-checks.js';
import { deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-03-14';

type Lines = ReadonlyArray<string>;

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/dashboard/${name}`, import.meta.url), 'utf8');

const inputOf = (fields: Partial<EventDashboardInput>): EventDashboardInput => ({
  today: TODAY,
  evidence: [],
  health: [],
  latestDigest: null,
  ...fields,
});

/** The dashboard for these events and evidence records, today. */
const render = (
  events: ReadonlyArray<EventRecord>,
  evidence: ReadonlyArray<Evidence> = [],
  today: string = TODAY,
): string => dashboardWith(inputOf({ today, evidence, events }));

/** The block of the only event in Upcoming appearances (the event must be listed there). */
const upcomingBlock = (
  event: EventRecord,
  evidence: ReadonlyArray<Evidence> = [],
): ReadonlyArray<string> => {
  const block = blockFor(render([event], evidence), UPCOMING, event.id);
  if (block === null) throw new Error('the event is not listed in Upcoming appearances');
  return block;
};

const headOf = (
  event: EventRecord,
  evidence: ReadonlyArray<Evidence> = [],
): ReadonlyArray<string> => headParts(upcomingBlock(event, evidence)[0] ?? '');

const lineOf = (block: ReadonlyArray<string>, label: string): string | undefined =>
  block.find((line) => line.startsWith(`  - ${label}: `));

/** Two evidence ids that are not among any given evidence. */
const NOT_GIVEN: ReadonlyArray<string> = [
  'ev-010000000000000000000000',
  'ev-020000000000000000000000',
];

// ---------------------------------------------------------------------------------------

/** A keyword record of 0014, typed so the file reads the same before and after it. */
const KEYWORD_RECORD = makeRecord('k1', TODAY, {
  source: 'src-007',
  authority: 'permit',
  match: 'keyword' as string as Evidence['match'],
  url: 'https://permits.brackenmoor.example/board/p-0312',
  title: 'Road closure for the lantern parade',
});

/** The inputs of 0005's and 0014's dashboard tests, and a few more. */
const BEFORE_INPUTS: ReadonlyArray<readonly [string, DashboardInputShape]> = [
  ['the criterion 5 input of 0005', FIXTURE_INPUT],
  ['an empty state', inputOf({})],
  [
    'records and health with a digest link',
    inputOf({
      evidence: [RECORD_F, RECORD_A, RECORD_X],
      health: [healthOf('src-001', 'failing', TODAY), healthOf('src-004', 'ok', TODAY)],
      latestDigest: '2026-03-13',
    }),
  ],
  ['a keyword record of 0014', inputOf({ evidence: [KEYWORD_RECORD] })],
  [
    'only older records',
    inputOf({ evidence: [makeRecord('a2', '2025-12-14'), makeRecord('a3', '2024-01-01')] }),
  ],
];

describe('without events nothing changes (criterion 1, rule 1)', () => {
  it('the criterion 5 input of 0005 still equals its file, with events absent and null', () => {
    const expected = fixture('dashboard.md.txt');
    expect(dashboardWith(deepFreeze({ ...FIXTURE_INPUT }))).toBe(expected);
    expect(dashboardWith(deepFreeze({ ...FIXTURE_INPUT, events: null }))).toBe(expected);
  });

  for (const [description, input] of BEFORE_INPUTS) {
    it(`events null gives the bytes of no events: ${description}`, () => {
      expect(dashboardWith({ ...input, events: null })).toBe(dashboard(input));
    });

    it(`an empty list adds the six event sections, each None.: ${description}`, () => {
      const before = dashboard(input);
      const out = dashboardWith(deepFreeze({ ...input, events: [] }));
      expect(headingsOf(out)).toEqual(HEADINGS_WITH_EVENTS);
      for (const heading of EVENT_HEADINGS) expect(sectionLines(out, heading)).toEqual(['None.']);
      expect(withoutEventSections(out)).toBe(before);
      expect(out.endsWith('\n')).toBe(true);
      expect(out.endsWith('\n\n')).toBe(false);
    });
  }

  it('writes the whole file for an empty state with an empty list of events', () => {
    const none = (heading: string): ReadonlyArray<string> => [`## ${heading}`, '', 'None.', ''];
    expect(dashboardWith(inputOf({ events: [] }))).toBe(
      [
        '> Generated file. Hand edits are overwritten. Notes go in `docs/`.',
        '',
        '# Dashboard',
        '',
        'As of 2026-03-14. No digest yet.',
        '',
        ...none(ACT),
        ...none(UPCOMING),
        ...none(LEADS),
        ...none(WAITING),
        ...none(CHANGED),
        ...none('New in the last seven days'),
        ...none('Earlier leads'),
        '## Source health',
        '',
        'No source has run yet.',
        '',
        ...none(PAST),
      ].join('\n'),
    );
  });

  // The digest's inputs of 0005's tests: events absent and null give today's bytes.
  const DIGEST_INPUTS: ReadonlyArray<readonly [string, DigestInputShape]> = [
    [
      'the criterion 11 input of 0005',
      {
        today: TODAY,
        evidence: [RECORD_C, RECORD_B, RECORD_A, makeRecord('99', '2026-03-15')],
        health: [healthOf('src-002', 'failing', TODAY), healthOf('src-001', 'ok', TODAY)],
      },
    ],
    ['an empty state', { today: TODAY, evidence: [], health: [] }],
    ['records from other days', { today: TODAY, evidence: [RECORD_C, RECORD_F], health: [] }],
    ['a keyword record of 0014', { today: TODAY, evidence: [KEYWORD_RECORD], health: [] }],
  ];

  it('the criterion 11 input of 0005 still equals its digest file, events absent or null', () => {
    const expected = fixture('digest.md.txt');
    const input = DIGEST_INPUTS[0]?.[1];
    if (input === undefined) throw new Error('missing input');
    expect(digestWith({ ...input })).toBe(expected);
    expect(digestWith(deepFreeze({ ...input, events: null }))).toBe(expected);
  });

  for (const [description, input] of DIGEST_INPUTS) {
    it(`the digest with events null equals the digest without them: ${description}`, () => {
      expect(digestWith({ ...input, events: null })).toBe(digest(input));
    });
  }
});

// ---------------------------------------------------------------------------------------

/** Actionable: confirmed, open in person, no registration. */
const PINNED_ACT = makeEvent('a1', {
  title: 'Harbor festival talk',
  date: '2026-03-20',
  startTime: '18:30',
  timeZone: 'Etc/UTC',
  venue: 'Lantern Hall',
  city: 'Harborvale',
  organizer: 'Harborvale Arts Trust',
  eventUrl: 'https://events.harborvale.example/festival-talk',
  eventClass: 'nonprofit_civic',
  accessClass: 'open_in_person',
  registrationState: 'not_applicable',
  status: 'confirmed',
  score: 95,
  firstSeen: '2026-03-10',
  createdFrom: RECORD_D.id,
  evidence: [RECORD_A.id, RECORD_D.id],
});

/** Cancelled, known to the month, sold out; neither of its records has a usable address. */
const PINNED_CANCELLED = makeEvent('b2', {
  title: 'Quay market opening',
  date: '2026-04',
  city: 'Saltmarsh',
  registrationUrl: 'https://tickets.saltmarsh.example/quay-market?seat=a&tier=2',
  livestreamUrl: 'https://stream.saltmarsh.example/live',
  accessClass: 'ticketed',
  registrationState: 'sold_out',
  status: 'cancelled',
  score: 95,
  createdFrom: RECORD_B.id,
  evidence: [RECORD_X.id, RECORD_B.id],
  changeHistory: [change('2026-03-12', 'status', 'confirmed', 'cancelled')],
});

/** A lead from a permit, which names the cancelled event as a possible duplicate. */
const PINNED_LEAD = makeEvent('c3', {
  title: 'Stage on Quay Street',
  date: null,
  status: 'lead_only',
  score: 20,
  createdFrom: RECORD_F.id,
  evidence: [RECORD_F.id],
  possibleDuplicateOf: [eventIdOf('b2')],
  changeHistory: [change('2026-03-06', 'title', 'Stage on Quay St', 'Stage on Quay Street')],
});

/** Past nine days ago, with five records of which four have an address. */
const PINNED_PAST = makeEvent('d4', {
  title: 'Spring social',
  date: '2026-03-05',
  startTime: '19:00',
  venue: 'Lantern Hall',
  city: 'Harborvale',
  eventUrl: 'http://club.harborvale.example/events/spring',
  registrationUrl: 'https://club.harborvale.example/events/spring/rsvp',
  livestreamUrl: 'https://club.harborvale.example/live',
  accessClass: 'registration_required',
  registrationState: 'closed',
  status: 'past',
  score: 90,
  createdFrom: RECORD_A.id,
  evidence: [RECORD_A.id, RECORD_B.id, RECORD_C.id, RECORD_Y.id, RECORD_E.id],
});

const PINNED_INPUT: EventDashboardInput = {
  ...FIXTURE_INPUT,
  events: [PINNED_PAST, PINNED_LEAD, PINNED_ACT, PINNED_CANCELLED],
};

describe('the pinned dashboard with events (criterion 2)', () => {
  const expected = fixture('dashboard-events.md.txt');

  it('the expected file ends with one line feed and has no trailing spaces', () => {
    expect(expected.endsWith('\n')).toBe(true);
    expect(expected.endsWith('\n\n')).toBe(false);
    expect(expected).not.toMatch(/[ \t]$/m);
    expect(expected.includes('\r')).toBe(false);
  });

  it('the expected file is the file of 0005 with the event sections added', () => {
    expect(withoutEventSections(expected)).toBe(fixture('dashboard.md.txt'));
    expect(headingsOf(expected)).toEqual(HEADINGS_WITH_EVENTS);
  });

  it('equals the expected file byte for byte, without changing its input', () => {
    expect(dashboardWith(deepFreeze({ ...PINNED_INPUT }))).toBe(expected);
  });

  it('gives the same bytes with the events and the evidence in reverse order', () => {
    const reversed: EventDashboardInput = {
      ...PINNED_INPUT,
      evidence: [...FIXTURE_INPUT.evidence].reverse(),
      events: [...(PINNED_INPUT.events ?? [])].reverse(),
    };
    expect(dashboardWith(reversed)).toBe(expected);
  });
});

// ---------------------------------------------------------------------------------------

describe('the event block (criterion 3, rule 3)', () => {
  it('writes the whole block of an event with nothing known but its title and day', () => {
    const event = makeEvent('e1', { evidence: [...NOT_GIVEN] });
    expect(upcomingBlock(event)).toEqual([
      `- **2026-03-20** · time unknown · confirmed · score 90 · access unknown · registration unknown · ${idSpan(event.id)}`,
      '  - Title: ` Event e1 `',
      '  - Venue: unknown',
      '  - City: unknown',
      '  - Links: no link',
      '  - Evidence: 2 records',
    ]);
  });

  it('writes the whole block of an event with everything known', () => {
    const record = linked('00', '2026-03-12');
    const event = makeEvent('e2', {
      title: 'Lantern walk  along\nthe quay',
      date: '2026-03-21',
      startTime: '07:05',
      timeZone: 'Etc/GMT-3',
      venue: 'North `Pier` shelter',
      city: 'Brackenmoor',
      eventUrl: 'https://walks.brackenmoor.example/lantern',
      registrationUrl: 'https://walks.brackenmoor.example/lantern/register?a=1&b=2',
      livestreamUrl: 'https://walks.brackenmoor.example/lantern/live',
      accessClass: 'registration_required',
      registrationState: 'open',
      status: 'probable',
      score: 72,
      evidence: [record.id],
    });
    expect(upcomingBlock(event, [record])).toEqual([
      `- **2026-03-21** · 07:05 Etc/GMT-3 · probable · score 72 · registration required · registration open · ${idSpan(event.id)}`,
      '  - Title: ` Lantern walk along the quay `',
      '  - Venue: `` North `Pier` shelter ``',
      '  - City: ` Brackenmoor `',
      '  - Links: [event](https://walks.brackenmoor.example/lantern) · [registration](https://walks.brackenmoor.example/lantern/register?a=1&amp;b=2) · [livestream](https://walks.brackenmoor.example/lantern/live)',
      `  - Evidence: ${sourceLink('00')}`,
    ]);
  });

  describe('DATE', () => {
    const rows: ReadonlyArray<readonly [string, string | null, string]> = [
      ['a full day', '2026-03-20', '2026-03-20'],
      ['a month', '2026-04', '2026-04, day unknown'],
      ['no date', null, 'date unknown'],
    ];
    for (const [description, date, expected] of rows) {
      it(`${description} is written ${expected}, in bold`, () => {
        const event = makeEvent('e3', { date });
        const head = upcomingBlock(event)[0] ?? '';
        expect(head.startsWith(`- **${expected}** · `)).toBe(true);
        expect(headParts(head)[0]).toBe(expected);
      });
    }
  });

  describe('TIME', () => {
    const rows: ReadonlyArray<readonly [string, string | null, string | null, string]> = [
      ['a time and a zone', '18:30', 'Etc/UTC', '18:30 Etc/UTC'],
      ['another time and zone', '07:05', 'Etc/GMT+5', '07:05 Etc/GMT+5'],
      ['midnight', '00:00', 'Etc/UTC', '00:00 Etc/UTC'],
      ['a time without a zone', '18:30', null, '18:30, zone unknown'],
      ['no time', null, null, 'time unknown'],
    ];
    for (const [description, startTime, timeZone, expected] of rows) {
      it(`${description} is written ${expected}`, () => {
        const event = makeEvent('e4', { startTime, timeZone });
        expect(headOf(event)[1]).toBe(expected);
      });
    }
  });

  describe('STATUS and score', () => {
    const rows: ReadonlyArray<readonly [AttendanceStatus, string]> = [
      ['confirmed', 'confirmed'],
      ['probable', 'probable'],
      ['cancelled', 'cancelled'],
      ['postponed', 'postponed'],
    ];
    for (const [status, expected] of rows) {
      it(`${status} is written ${expected}`, () => {
        expect(headOf(makeEvent('e5', { status }))[2]).toBe(expected);
      });
    }

    it('lead_only is written lead only, in Leads', () => {
      const event = makeEvent('e5', { status: 'lead_only' });
      const head = blockFor(render([event]), LEADS, event.id)?.[0] ?? '';
      expect(headParts(head)[2]).toBe('lead only');
    });

    it('past is written past, in Recently past', () => {
      const event = makeEvent('e5', { status: 'past', date: '2026-03-10' });
      const head = blockFor(render([event]), PAST, event.id)?.[0] ?? '';
      expect(headParts(head)[2]).toBe('past');
    });

    for (const score of [0, 7, 100]) {
      it(`a score of ${String(score)} is written score ${String(score)}`, () => {
        expect(headOf(makeEvent('e6', { score }))[3]).toBe(`score ${String(score)}`);
      });
    }
  });

  describe('ACCESS', () => {
    const rows: ReadonlyArray<readonly [AccessClass, string]> = [
      ['open_in_person', 'open in person'],
      ['ticketed', 'ticketed'],
      ['registration_required', 'registration required'],
      ['livestream_only', 'livestream only'],
      ['press_only', 'press only'],
      ['unknown', 'access unknown'],
    ];
    for (const [accessClass, expected] of rows) {
      it(`${accessClass} is written ${expected}`, () => {
        const event = makeEvent('e7', { accessClass, registrationState: 'unknown' });
        const parts = headOf(event);
        expect(parts[4]).toBe(expected);
        expect(parts[5]).toBe('registration unknown');
      });
    }
  });

  describe('REGISTRATION', () => {
    const rows: ReadonlyArray<readonly [RegistrationState, string]> = [
      ['open', 'registration open'],
      ['sold_out', 'registration sold out'],
      ['closed', 'registration closed'],
      ['unknown', 'registration unknown'],
    ];
    for (const [registrationState, expected] of rows) {
      it(`${registrationState} is written ${expected}`, () => {
        const event = makeEvent('e8', { accessClass: 'ticketed', registrationState });
        expect(upcomingBlock(event)[0]).toBe(
          `- **2026-03-20** · time unknown · confirmed · score 90 · ticketed · ${expected} · ${idSpan(event.id)}`,
        );
      });
    }

    it('not_applicable is left out with its separator', () => {
      const event = makeEvent('e8', {
        accessClass: 'open_in_person',
        registrationState: 'not_applicable',
      });
      expect(upcomingBlock(event)[0]).toBe(
        `- **2026-03-20** · time unknown · confirmed · score 90 · open in person · ${idSpan(event.id)}`,
      );
    });

    it('not_applicable with access unknown leaves only the access part', () => {
      const event = makeEvent('e8', { registrationState: 'not_applicable' });
      expect(headOf(event).slice(4)).toEqual(['access unknown', idSpan(event.id)]);
    });
  });

  describe('venue and city (C02)', () => {
    it('are unknown when not known, and nothing is filled in', () => {
      const event = makeEvent('e9', { venue: null, city: null, organizer: 'Quay Trust' });
      const block = upcomingBlock(event);
      expect(lineOf(block, 'Venue')).toBe('  - Venue: unknown');
      expect(lineOf(block, 'City')).toBe('  - City: unknown');
    });

    it('a known venue with an unknown city, and the other way round', () => {
      const one = upcomingBlock(makeEvent('e9', { venue: 'Lantern Hall', city: null }));
      expect(lineOf(one, 'Venue')).toBe('  - Venue: ` Lantern Hall `');
      expect(lineOf(one, 'City')).toBe('  - City: unknown');
      const two = upcomingBlock(makeEvent('e9', { venue: null, city: 'Saltmarsh' }));
      expect(lineOf(two, 'Venue')).toBe('  - Venue: unknown');
      expect(lineOf(two, 'City')).toBe('  - City: ` Saltmarsh `');
    });
  });

  describe('Links', () => {
    const EVENT = 'https://events.harborvale.example/e10';
    const REGISTER = 'https://tickets.harborvale.example/e10';
    const STREAM = 'https://stream.harborvale.example/e10';
    const rows: ReadonlyArray<readonly [string, Partial<EventRecord>, string]> = [
      ['no link', {}, 'no link'],
      ['one: the livestream', { livestreamUrl: STREAM }, `[livestream](${STREAM})`],
      ['one: the registration', { registrationUrl: REGISTER }, `[registration](${REGISTER})`],
      [
        'two: the event and the livestream',
        { livestreamUrl: STREAM, eventUrl: EVENT },
        `[event](${EVENT}) · [livestream](${STREAM})`,
      ],
      [
        'three, in the order event, registration, livestream',
        { livestreamUrl: STREAM, registrationUrl: REGISTER, eventUrl: EVENT },
        `[event](${EVENT}) · [registration](${REGISTER}) · [livestream](${STREAM})`,
      ],
      [
        'addresses the link function refuses are left out',
        {
          eventUrl: 'javascript:alert(1)',
          registrationUrl: 'https://[2001:db8::1]/register',
          livestreamUrl: STREAM,
        },
        `[livestream](${STREAM})`,
      ],
      [
        'only refused addresses: no link',
        {
          eventUrl: 'https://reader@events.harborvale.example/e10',
          registrationUrl: 'ftp://tickets.harborvale.example/e10',
          livestreamUrl: 'not an address',
        },
        'no link',
      ],
    ];
    for (const [description, fields, expected] of rows) {
      it(description, () => {
        const event = makeEvent('e10', { accessClass: 'ticketed', ...fields });
        expect(lineOf(upcomingBlock(event), 'Links')).toBe(`  - Links: ${expected}`);
      });
    }
  });

  describe('Evidence', () => {
    const ev = (head: string): string => `ev-${head.padEnd(24, '0')}`;
    const evidenceLine = (
      ids: ReadonlyArray<string>,
      given: ReadonlyArray<Evidence>,
    ): string | undefined => {
      const event = makeEvent('e11', { evidence: [...ids].sort() });
      return lineOf(upcomingBlock(event, given), 'Evidence');
    };

    it('none of its records is given: the count alone', () => {
      expect(evidenceLine(NOT_GIVEN, [])).toBe('  - Evidence: 2 records');
    });

    it('three given records with an address: three links, nothing more', () => {
      const given = [
        linked('a1', '2026-03-12'),
        linked('a2', '2026-03-11'),
        linked('a3', '2026-03-10'),
      ];
      expect(evidenceLine([ev('a1'), ev('a2'), ev('a3')], given)).toBe(
        `  - Evidence: ${sourceLink('a1')} · ${sourceLink('a2')} · ${sourceLink('a3')}`,
      );
    });

    it('five records: the first three in the order of evidence entries, then and 2 more', () => {
      // Newest firstSeen first, then newest publishedAt with unknown last, then id.
      const given = [
        linked('aa', '2026-03-01'),
        linked('bb', '2026-03-12', { publishedAt: null }),
        linked('cc', '2026-03-12', { publishedAt: '2026-03-11T10:00:00.000Z' }),
        linked('dd', '2026-03-12', { publishedAt: '2026-03-11T10:00:00.000Z' }),
        linked('ee', '2026-03-13', { publishedAt: null }),
      ];
      const ids = given.map((record) => record.id);
      expect(evidenceLine(ids, [...given].reverse())).toBe(
        `  - Evidence: ${sourceLink('ee')} · ${sourceLink('cc')} · ${sourceLink('dd')} and 2 more`,
      );
    });

    it('a record without an address is not linked but is counted', () => {
      const given = [
        linked('a1', '2026-03-12'),
        makeRecord('a2', '2026-03-13', { url: null }),
        linked('a3', '2026-03-10'),
      ];
      expect(evidenceLine([ev('a1'), ev('a2'), ev('a3')], given)).toBe(
        `  - Evidence: ${sourceLink('a1')} · ${sourceLink('a3')} and 1 more`,
      );
    });

    it('a record whose address the link function refuses is not linked but is counted', () => {
      const given = [
        linked('a1', '2026-03-12'),
        linked('a2', '2026-03-13', { url: 'javascript:alert(1)' }),
      ];
      expect(evidenceLine([ev('a1'), ev('a2')], given)).toBe(
        `  - Evidence: ${sourceLink('a1')} and 1 more`,
      );
    });

    it('an evidence id that is not among the given evidence is counted in and N more', () => {
      const given = [
        linked('a1', '2026-03-12'),
        linked('a2', '2026-03-11'),
        linked('a3', '2026-03-10'),
      ];
      const ids = [ev('a1'), ev('a2'), ev('a3'), ...NOT_GIVEN];
      expect(evidenceLine(ids, given)).toBe(
        `  - Evidence: ${sourceLink('a1')} · ${sourceLink('a2')} · ${sourceLink('a3')} and 2 more`,
      );
    });

    it('given records none of which has a usable address: the count alone', () => {
      const given = [
        makeRecord('a1', '2026-03-12', { url: null }),
        makeRecord('a2', '2026-03-12', { url: null }),
        linked('a3', '2026-03-12', { url: 'mailto:desk@harborvale.example' }),
      ];
      expect(evidenceLine([ev('a1'), ev('a2'), ev('a3')], given)).toBe('  - Evidence: 3 records');
    });

    it('given records that are not the event’s are not linked or counted', () => {
      const given = [
        linked('a1', '2026-03-12'),
        linked('ff', '2026-03-13'),
        linked('fe', '2026-03-13'),
      ];
      expect(evidenceLine([ev('a1'), NOT_GIVEN[0] ?? ''], given)).toBe(
        `  - Evidence: ${sourceLink('a1')} and 1 more`,
      );
    });
  });
});

// ---------------------------------------------------------------------------------------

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

describe('section membership (criterion 4, rule 4)', () => {
  // Written from 0020's rule 11 and 0022's rule 4, without calling the module.
  const actionable = (s: AttendanceStatus, a: AccessClass, r: RegistrationState): boolean =>
    (s === 'confirmed' || s === 'probable') &&
    (a === 'open_in_person' || a === 'ticketed' || a === 'registration_required') &&
    r !== 'sold_out' &&
    r !== 'closed';
  const upcoming = (s: AttendanceStatus): boolean =>
    s === 'confirmed' || s === 'probable' || s === 'cancelled' || s === 'postponed';

  for (const status of STATUSES) {
    for (const accessClass of ACCESS) {
      it(`${status}, ${accessClass}, every registration state`, () => {
        for (const registrationState of REGISTRATION) {
          // No date, so a past event is in no section at all.
          const event = makeEvent('f1', { status, accessClass, registrationState, date: null });
          const out = render([event]);
          const where = `${status} ${accessClass} ${registrationState}`;
          expect(idsIn(out, ACT), where).toEqual(
            actionable(status, accessClass, registrationState) ? [event.id] : [],
          );
          expect(idsIn(out, UPCOMING), where).toEqual(upcoming(status) ? [event.id] : []);
          expect(idsIn(out, LEADS), where).toEqual(status === 'lead_only' ? [event.id] : []);
          expect(idsIn(out, PAST), where).toEqual([]);
        }
      });
    }
  }

  it('an actionable event is in Act now and in Upcoming, with the same block', () => {
    const event = makeEvent('f2', { accessClass: 'ticketed', registrationState: 'open' });
    const out = render([event]);
    expect(blockFor(out, ACT, event.id)).not.toBeNull();
    expect(blockFor(out, ACT, event.id)).toEqual(blockFor(out, UPCOMING, event.id));
  });

  for (const status of ['cancelled', 'postponed'] as const) {
    it(`a ${status} event is in Upcoming and not in Act now, even when open in person`, () => {
      const event = makeEvent('f3', { status, accessClass: 'open_in_person' });
      const out = render([event]);
      expect(idsIn(out, UPCOMING)).toEqual([event.id]);
      expect(idsIn(out, ACT)).toEqual([]);
      expect(headParts(blockFor(out, UPCOMING, event.id)?.[0] ?? '')[2]).toBe(status);
    });
  }

  describe('the To confirm line of a lead', () => {
    const PERMIT_LINE = '  - To confirm: any announcement besides the permit';
    const OTHER = 'a first-party announcement, or a second independent report';
    const OTHER_LINE = `  - To confirm: ${OTHER}`;
    /** The block of a lead whose evidence is the given records and the extra ids. */
    const leadBlock = (
      given: ReadonlyArray<Evidence>,
      extra: ReadonlyArray<string> = [],
    ): ReadonlyArray<string> => {
      const evidence = [...given.map((record) => record.id), ...extra].sort();
      const event = makeEvent('f4', { status: 'lead_only', score: 20, evidence });
      const block = blockFor(render([event], given), LEADS, event.id);
      if (block === null) throw new Error('the lead is not listed');
      return block;
    };
    const DAY = '2026-03-12';
    const permitRecord = (head: string): Evidence => linked(head, DAY, { authority: 'permit' });
    const reportRecord = (head: string): Evidence => linked(head, DAY, { authority: 'wire' });

    it('only permits given: any announcement besides the permit, as the last line', () => {
      const block = leadBlock([permitRecord('a1'), permitRecord('a2')]);
      expect(block.at(-1)).toBe(PERMIT_LINE);
      expect(block.at(-2)?.startsWith('  - Evidence: ')).toBe(true);
    });

    it('a permit and a report: the first-party or second-report line', () => {
      const block = leadBlock([permitRecord('a1'), reportRecord('a2')]);
      expect(block.at(-1)).toBe(OTHER_LINE);
    });

    it('only a report: the second line', () => {
      const block = leadBlock([reportRecord('a1')]);
      expect(block.at(-1)).toBe(OTHER_LINE);
    });

    it('a permit with an evidence id that is not given: only the given records count', () => {
      const block = leadBlock([permitRecord('a1')], NOT_GIVEN);
      expect(block.at(-1)).toBe(PERMIT_LINE);
    });

    it('no block outside Leads has a To confirm line', () => {
      const permits = [permitRecord('a1')];
      const event = makeEvent('f5', { evidence: [permits[0]?.id ?? ''] });
      const out = render([event], permits);
      expect(out).not.toContain('To confirm');
    });
  });
});

// ---------------------------------------------------------------------------------------

describe('Waiting for you (criterion 5, rule 5)', () => {
  const A = eventIdOf('a1');
  const B = eventIdOf('b2');
  const C = eventIdOf('c3');
  const pairLine = (x: string, y: string): string =>
    `- Possible duplicates: ${idSpan(x)} and ${idSpan(y)}`;

  it('a pair listed on one side only is written once, with an A and a B line', () => {
    const first = makeEvent('a1', { title: 'Quay market', date: '2026-04' });
    const second = makeEvent('b2', {
      title: 'Quay market day',
      possibleDuplicateOf: [A],
      date: null,
    });
    const blocks = sectionBlocks(render([second, first]), WAITING);
    expect(blocks).toHaveLength(1);
    const [head, lineA, lineB, ...rest] = blocks[0] ?? [];
    expect(head).toBe(pairLine(A, B));
    expect(lineA?.startsWith('  - A: ')).toBe(true);
    expect(lineA).toContain('2026-04, day unknown');
    expect(lineA).toContain('` Quay market `');
    expect(lineB?.startsWith('  - B: ')).toBe(true);
    expect(lineB).toContain('date unknown');
    expect(lineB).toContain('` Quay market day `');
    expect(rest).toEqual([]);
  });

  it('a pair listed on both sides is written once', () => {
    const first = makeEvent('a1', { possibleDuplicateOf: [B] });
    const second = makeEvent('b2', { possibleDuplicateOf: [A] });
    const blocks = sectionBlocks(render([first, second]), WAITING);
    expect(blocks.map((block) => block[0])).toEqual([pairLine(A, B)]);
  });

  it('a listed id that is not among the given events is skipped', () => {
    const lone = makeEvent('a1', { possibleDuplicateOf: [eventIdOf('ff')] });
    expect(sectionLines(render([lone]), WAITING)).toEqual(['None.']);
  });

  it('three events that list each other give three pairs, by first id then second', () => {
    const events = [
      makeEvent('c3', { possibleDuplicateOf: [A, B] }),
      makeEvent('a1', { possibleDuplicateOf: [B, C] }),
      makeEvent('b2', { possibleDuplicateOf: [A, C] }),
    ];
    const heads = sectionBlocks(render(events), WAITING).map((block) => block[0]);
    expect(heads).toEqual([pairLine(A, B), pairLine(A, C), pairLine(B, C)]);
  });

  it('orders pairs by the first id, then the second, whoever lists whom', () => {
    const D = eventIdOf('d4');
    const events = [
      makeEvent('b2', { possibleDuplicateOf: [C] }),
      makeEvent('c3'),
      makeEvent('d4', { possibleDuplicateOf: [A] }),
      makeEvent('a1'),
    ];
    const heads = sectionBlocks(render(events), WAITING).map((block) => block[0]);
    expect(heads).toEqual([pairLine(A, D), pairLine(B, C)]);
  });

  it('lists pairs of any status, past and leads included', () => {
    const events = [
      makeEvent('a1', { status: 'past', date: '2025-01-10' }),
      makeEvent('b2', { status: 'lead_only', possibleDuplicateOf: [A] }),
    ];
    const heads = sectionBlocks(render(events), WAITING).map((block) => block[0]);
    expect(heads).toEqual([pairLine(A, B)]);
  });
});

// ---------------------------------------------------------------------------------------

describe('two given events with one id (added after the review)', () => {
  it('two leads that differ only in their evidence: the same bytes in either input order', () => {
    // Neither record has an address, so the two Evidence lines read alike and only the
    // To confirm lines differ.
    const permit = makeRecord('e1', '2026-03-12', { url: null, authority: 'permit' });
    const report = makeRecord('e2', '2026-03-12', { url: null, authority: 'wire' });
    const fields = { status: 'lead_only', score: 20, firstSeen: TODAY } as const;
    const byPermit = makeEvent('a1', { ...fields, evidence: [permit.id] });
    const byReport = makeEvent('a1', { ...fields, evidence: [report.id] });
    const given = [permit, report];
    const out = render([byPermit, byReport], given);
    expect(render([byReport, byPermit], given)).toBe(out);
    expect(render([byReport, byPermit], [...given].reverse())).toBe(out);
    expect(idsIn(out, LEADS)).toEqual([byPermit.id, byPermit.id]);
    const day = (events: ReadonlyArray<EventRecord>): string | null =>
      digestWith({ today: TODAY, evidence: given, health: [], events });
    expect(day([byReport, byPermit])).toBe(day([byPermit, byReport]));
  });

  it('Waiting for you: the listing of either copy of an id counts, in any input order', () => {
    const A = eventIdOf('a1');
    const B = eventIdOf('b2');
    const silent = makeEvent('a1', { title: 'Quay market' });
    const listing = makeEvent('a1', { title: 'Quay market', possibleDuplicateOf: [B] });
    const other = makeEvent('b2', { title: 'Quay market day' });
    const pair = `- Possible duplicates: ${idSpan(A)} and ${idSpan(B)}`;
    const orders = [
      [silent, listing, other],
      [listing, silent, other],
      [other, silent, listing],
    ];
    const outs = orders.map((events) => render(events));
    for (const out of outs) {
      expect(sectionBlocks(out, WAITING).map((block) => block[0])).toEqual([pair]);
      expect(out).toBe(outs[0]);
    }
  });
});

// ---------------------------------------------------------------------------------------

describe('Changed in the last seven days (criterion 6, rule 6)', () => {
  const changedLines = (events: ReadonlyArray<EventRecord>, today = TODAY): Lines =>
    sectionLines(render(events, [], today), CHANGED);

  const ID = eventIdOf('a1');
  const line = (day: string, rest: string): string => `- **${day}** · ${idSpan(ID)} · ${rest}`;

  it('writes one line per entry, with code spans for the values', () => {
    const event = makeEvent('a1', {
      changeHistory: [change('2026-03-14', 'start_time', '18:30', '19:00')],
    });
    expect(changedLines([event])).toEqual([
      line('2026-03-14', 'start time: ` 18:30 ` → ` 19:00 `'),
    ]);
  });

  describe('the day limits', () => {
    const rows: ReadonlyArray<readonly [string, string, boolean]> = [
      ['today', TODAY, true],
      ['one day before', '2026-03-13', true],
      ['six days before', '2026-03-08', true],
      ['seven days before', '2026-03-07', false],
      ['a year before', '2025-03-14', false],
      ['the day after today', '2026-03-15', false],
    ];

    it('checks the hand-worked dates', () => {
      expect(addDays(TODAY, -6)).toBe('2026-03-08');
      expect(addDays(TODAY, -7)).toBe('2026-03-07');
    });

    for (const [description, on, listed] of rows) {
      it(`an entry dated ${description} (${on}) is ${listed ? '' : 'not '}listed`, () => {
        const event = makeEvent('a1', {
          changeHistory: [change(on, 'city', 'Saltmarsh', 'Harborvale')],
        });
        expect(changedLines([event])).toEqual(
          listed ? [line(on, 'city: ` Saltmarsh ` → ` Harborvale `')] : ['None.'],
        );
      });
    }

    it('six days before across 29 February', () => {
      const event = makeEvent('a1', {
        changeHistory: [
          change('2028-02-24', 'title', 'Quay walk', 'Quay lantern walk'),
          change('2028-02-23', 'title', 'Walk', 'Quay walk'),
        ],
      });
      expect(changedLines([event], '2028-03-01')).toEqual([
        line('2028-02-24', 'title: ` Quay walk ` → ` Quay lantern walk `'),
      ]);
    });
  });

  describe('every field name, with spaces for underscores', () => {
    const rows: ReadonlyArray<readonly [ChangedField, string]> = [
      ['title', 'title'],
      ['date', 'date'],
      ['start_time', 'start time'],
      ['time_zone', 'time zone'],
      ['city', 'city'],
      ['venue', 'venue'],
      ['organizer', 'organizer'],
      ['event_url', 'event url'],
      ['registration_url', 'registration url'],
      ['livestream_url', 'livestream url'],
      ['event_class', 'event class'],
      ['access_class', 'access class'],
      ['registration_state', 'registration state'],
      ['status', 'status'],
    ];
    for (const [field, name] of rows) {
      it(`${field} is written ${name}`, () => {
        const event = makeEvent('a1', { changeHistory: [change(TODAY, field, 'one', 'two')] });
        expect(changedLines([event])).toEqual([line(TODAY, `${name}: \` one \` → \` two \``)]);
      });
    }
  });

  it('a null FROM or TO is written unknown', () => {
    const event = makeEvent('a1', {
      changeHistory: [
        change(TODAY, 'venue', 'Lantern Hall', null),
        change(TODAY, 'date', null, '2026-03-20'),
      ],
    });
    expect(changedLines([event])).toEqual([
      line(TODAY, 'date: unknown → ` 2026-03-20 `'),
      line(TODAY, 'venue: ` Lantern Hall ` → unknown'),
    ]);
  });

  it('an address in a history value is a code span, never a link', () => {
    const event = makeEvent('a1', {
      changeHistory: [change(TODAY, 'event_url', null, 'https://events.harborvale.example/x')],
    });
    expect(changedLines([event])).toEqual([
      line(TODAY, 'event url: unknown → ` https://events.harborvale.example/x `'),
    ]);
  });

  it('orders by latest day, then event id, then field, then FROM, then TO', () => {
    const second = eventIdOf('b2');
    const first = makeEvent('a1', {
      changeHistory: [
        change('2026-03-10', 'title', 'Quay walk', 'Lantern walk'),
        change(TODAY, 'venue', 'pier', 'quay'),
        change(TODAY, 'city', 'brackenmoor', 'saltmarsh'),
      ],
    });
    const other = makeEvent('b2', {
      changeHistory: [
        change(TODAY, 'city', 'mere', 'north'),
        change('2026-03-12', 'status', 'probable', 'confirmed'),
        change(TODAY, 'city', 'kell', 'port'),
        change(TODAY, 'city', 'kell', 'north'),
      ],
    });
    const of = (id: string, day: string, rest: string): string =>
      `- **${day}** · ${idSpan(id)} · ${rest}`;
    expect(changedLines([other, first])).toEqual([
      of(ID, TODAY, 'city: ` brackenmoor ` → ` saltmarsh `'),
      of(ID, TODAY, 'venue: ` pier ` → ` quay `'),
      of(second, TODAY, 'city: ` kell ` → ` north `'),
      of(second, TODAY, 'city: ` kell ` → ` port `'),
      of(second, TODAY, 'city: ` mere ` → ` north `'),
      of(second, '2026-03-12', 'status: ` probable ` → ` confirmed `'),
      of(ID, '2026-03-10', 'title: ` Quay walk ` → ` Lantern walk `'),
    ]);
  });

  it('lists the changes of events of any status', () => {
    const event = makeEvent('a1', {
      status: 'past',
      date: '2025-01-01',
      changeHistory: [change(TODAY, 'status', 'confirmed', 'past')],
    });
    expect(changedLines([event])).toEqual([line(TODAY, 'status: ` confirmed ` → ` past `')]);
  });
});

// ---------------------------------------------------------------------------------------

describe('Recently past (criterion 7, rule 7)', () => {
  const pastIds = (events: ReadonlyArray<EventRecord>, today = TODAY): ReadonlyArray<string> =>
    idsIn(render(events, [], today), PAST);

  it('checks the hand-worked dates', () => {
    expect(addDays(TODAY, -14)).toBe('2026-02-28');
    expect(addDays('2028-03-14', -14)).toBe('2028-02-29');
  });

  // [description, today, date, listed]
  const rows: ReadonlyArray<readonly [string, string, string | null, boolean]> = [
    ['the day before today', TODAY, '2026-03-13', true],
    ['fourteen days before', TODAY, '2026-02-28', true],
    ['fifteen days before', TODAY, '2026-02-27', false],
    ['a month whose last day is fourteen days before', TODAY, '2026-02', true],
    ['a month whose last day is fifteen days before', '2026-03-15', '2026-02', false],
    ['a month that ended long before', TODAY, '2026-01', false],
    ['a month that has not ended', TODAY, '2026-03', false],
    ['February of a leap year, ending fourteen days before', '2028-03-14', '2028-02', true],
    ['February of a leap year, ending fifteen days before', '2028-03-15', '2028-02', false],
    ['an unknown date', TODAY, null, false],
  ];
  for (const [description, today, date, listed] of rows) {
    it(`${description} (${String(date)}, ${today}) is ${listed ? '' : 'not '}listed`, () => {
      const event = makeEvent('a1', { status: 'past', date });
      expect(pastIds([event], today)).toEqual(listed ? [event.id] : []);
    });
  }

  for (const status of STATUSES.filter((s) => s !== 'past')) {
    it(`a ${status} event dated in the span is not listed`, () => {
      expect(pastIds([makeEvent('a1', { status, date: '2026-03-10' })])).toEqual([]);
    });
  }

  it('orders the latest first, ties by event id', () => {
    const events = [
      makeEvent('c3', { status: 'past', date: '2026-03-01' }),
      makeEvent('b2', { status: 'past', date: '2026-03-13' }),
      makeEvent('d4', { status: 'past', date: '2026-02' }),
      makeEvent('a1', { status: 'past', date: '2026-03-13' }),
    ];
    expect(pastIds(events)).toEqual(['a1', 'b2', 'c3', 'd4'].map(eventIdOf));
  });
});

// ---------------------------------------------------------------------------------------

describe('order inside the event sections (rule 9)', () => {
  it('soonest first: a month after its days and before the next month, unknown last', () => {
    const events = [
      makeEvent('a0', { date: null }),
      makeEvent('a1', { date: '2026-05-01' }),
      makeEvent('a2', { date: '2026-04' }),
      makeEvent('a3', { date: '2026-04-30' }),
      makeEvent('a4', { date: '2026-04-01' }),
      makeEvent('a5', { date: '2026-03-31' }),
      makeEvent('a6', { date: '2026-04' }),
      makeEvent('a7', { date: '2026-04-01' }),
      makeEvent('a8', { date: null }),
    ];
    const expected = ['a5', 'a4', 'a7', 'a3', 'a2', 'a6', 'a1', 'a0', 'a8'].map(eventIdOf);
    const out = render([...events].reverse());
    expect(idsIn(out, UPCOMING)).toEqual(expected);
    const leads = events.map((event) => ({ ...event, status: 'lead_only' as const }));
    expect(idsIn(render(leads), LEADS)).toEqual(expected);
    const open = events.map((event) => ({ ...event, accessClass: 'open_in_person' as const }));
    expect(idsIn(render(open), ACT)).toEqual(expected);
  });
});

// ---------------------------------------------------------------------------------------

describe('records that are not well formed (criterion 10, rule 10)', () => {
  const quiet = (event: EventRecord, evidence: ReadonlyArray<Evidence> = []): string => {
    let out = '';
    expect(() => {
      out = render([event], evidence);
    }).not.toThrow();
    const day = { today: TODAY, evidence, health: [], events: [event] };
    expect(() => digestWith(day)).not.toThrow();
    return out;
  };
  const valid = makeEvent('a1', { startTime: '18:30', timeZone: 'Etc/UTC' });

  const badStatuses: ReadonlyArray<unknown> = ['Confirmed', 'confirmed ', 'rumour', '', 42, null];
  for (const status of badStatuses) {
    it(`a status of ${JSON.stringify(status)} puts the event in no status section`, () => {
      const out = quiet(withRaw(valid, { status }));
      for (const heading of [ACT, UPCOMING, LEADS, PAST]) {
        expect(sectionLines(out, heading), heading).toEqual(['None.']);
      }
    });

    it(`a status of ${JSON.stringify(status)} is written unknown in the digest`, () => {
      const event = withRaw(valid, { status, firstSeen: TODAY });
      const day = digestWith({ today: TODAY, evidence: [], health: [], events: [event] }) ?? '';
      const block = blockFor(day, 'Events', event.id);
      expect(headParts(block?.[0] ?? '')[2]).toBe('unknown');
    });
  }

  const badDates: ReadonlyArray<unknown> = [
    '2026-02-30',
    '2026-13',
    '2026-3-20',
    '2026-03-20T10:00',
    '20260320',
    'soon',
    '',
    20260320,
  ];
  for (const date of badDates) {
    it(`a date of ${JSON.stringify(date)} is written unknown and sorts last`, () => {
      const odd = withRaw(makeEvent('a0'), { date });
      const dated = makeEvent('ff', { date: '2026-12-31' });
      const out = render([odd, dated]);
      expect(idsIn(out, UPCOMING)).toEqual([dated.id, odd.id]);
      const head = blockFor(out, UPCOMING, odd.id)?.[0] ?? '';
      expect(headParts(head)[0]).toBe('date unknown');
    });
  }

  const badTimes: ReadonlyArray<unknown> = ['25:00', '9:30', '18:30:00', '18h30', '', 1830];
  for (const startTime of badTimes) {
    it(`a start time of ${JSON.stringify(startTime)} is written unknown`, () => {
      const head = blockFor(quiet(withRaw(valid, { startTime })), UPCOMING, valid.id)?.[0] ?? '';
      expect(headParts(head)[1]).toBe('time unknown');
    });
  }

  const badZones: ReadonlyArray<unknown> = ['+05:00', 'not a zone', '', 'Etc/UTC\n## Act now', 5];
  for (const timeZone of badZones) {
    it(`a zone of ${JSON.stringify(timeZone)} is written unknown, the time kept`, () => {
      const head = blockFor(quiet(withRaw(valid, { timeZone })), UPCOMING, valid.id)?.[0] ?? '';
      expect(headParts(head)[1]).toBe('18:30, zone unknown');
    });
  }

  const badAccess: ReadonlyArray<unknown> = ['vip', 'Open_in_person', 'in person', '', 7, null];
  for (const accessClass of badAccess) {
    it(`an access class of ${JSON.stringify(accessClass)} is unknown, not actionable`, () => {
      const out = quiet(withRaw(valid, { accessClass, registrationState: 'unknown' }));
      const head = blockFor(out, UPCOMING, valid.id)?.[0] ?? '';
      expect(headParts(head)[4]).toBe('access unknown');
      expect(idsIn(out, ACT)).toEqual([]);
    });
  }

  const badRegistration: ReadonlyArray<unknown> = ['maybe', 'sold out', 'Open', '', 3, null];
  for (const registrationState of badRegistration) {
    it(`a registration state of ${JSON.stringify(registrationState)} is written unknown`, () => {
      const event = withRaw(valid, { accessClass: 'ticketed', registrationState });
      const head = blockFor(quiet(event), UPCOMING, valid.id)?.[0] ?? '';
      expect(headParts(head)[5]).toBe('registration unknown');
    });
  }

  const badIds: ReadonlyArray<unknown> = [
    'evt-ABCDEF000000000000000000',
    'evt-123',
    'ev-a10000000000000000000000',
    'evt-a10000000000000000000000 ',
    '',
    12,
  ];
  for (const id of badIds) {
    it(`an id of ${JSON.stringify(id)} is written unknown`, () => {
      const out = quiet(withRaw(valid, { id }));
      const blocks = sectionBlocks(out, UPCOMING);
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.[0]?.endsWith(' · unknown')).toBe(true);
      if (typeof id === 'string' && id !== '') expect(out).not.toContain(id);
    });
  }

  it('a history entry with a malformed id, day or field does not throw', () => {
    const event = withRaw(valid, {
      changeHistory: [
        { on: '2026-03-14', field: 'colour', from: 'red', to: 'blue' },
        { on: '2026-3-14', field: 'city', from: null, to: 'Saltmarsh' },
        { on: TODAY, field: 'venue', from: 4, to: ['Lantern Hall'] },
      ],
    });
    quiet(event);
    quiet(withRaw(event, { id: 'evt-not-an-id' }));
  });
});

// ---------------------------------------------------------------------------------------

describe('the 100 limit (criterion 12, rule 8)', () => {
  const heads = (n: number): ReadonlyArray<string> =>
    Array.from({ length: n }, (_, i) => i.toString(16).padStart(3, '0'));

  const many = (n: number, fields: Partial<EventRecord>): ReadonlyArray<EventRecord> =>
    heads(n).map((head) => makeEvent(head, fields));

  const SECTIONS: ReadonlyArray<readonly [string, Partial<EventRecord>]> = [
    [ACT, { accessClass: 'open_in_person' }],
    [UPCOMING, {}],
    [LEADS, { status: 'lead_only' }],
    [PAST, { status: 'past', date: '2026-03-10' }],
  ];

  for (const [heading, fields] of SECTIONS) {
    it(`${heading}: 101 events give 100 blocks and And 1 more.`, () => {
      const events = many(101, fields);
      const out = render([...events].reverse());
      const lines = sectionLines(out, heading);
      expect(idsIn(out, heading)).toEqual(events.slice(0, 100).map((event) => event.id));
      expect(lines.at(-1)).toBe('And 1 more.');
    });

    it(`${heading}: exactly 100 events give 100 blocks and no And line`, () => {
      const out = render(many(100, fields));
      expect(idsIn(out, heading)).toHaveLength(100);
      expect(sectionLines(out, heading).some((line) => line.startsWith('And '))).toBe(false);
    });
  }

  it('Leads: 137 events give And 37 more.', () => {
    const out = render(many(137, { status: 'lead_only' }));
    expect(idsIn(out, LEADS)).toHaveLength(100);
    expect(sectionLines(out, LEADS).at(-1)).toBe('And 37 more.');
  });

  it('Changed: 103 entries give the first 100 lines and And 3 more.', () => {
    const changes = heads(103).map((head) => change(TODAY, 'title', `from ${head}`, 'to'));
    const event = makeEvent('a1', { changeHistory: [...changes].reverse() });
    const lines = sectionLines(render([event]), CHANGED);
    const titled = (head: string): string =>
      `- **${TODAY}** · ${idSpan(event.id)} · title: \` from ${head} \` → \` to \``;
    expect(lines).toHaveLength(101);
    expect(lines[0]).toBe(titled('000'));
    expect(lines[99]).toBe(titled('063'));
    expect(lines.at(-1)).toBe('And 3 more.');
  });

  it('Waiting for you: 102 pairs give 100 and And 2 more.', () => {
    const others = many(102, {}).map((event) => event.id);
    const hub = makeEvent('fff', { possibleDuplicateOf: [...others] });
    const blocks = sectionBlocks(render([hub, ...many(102, {})]), WAITING);
    expect(blocks).toHaveLength(100);
    expect(sectionLines(render([hub, ...many(102, {})]), WAITING).at(-1)).toBe('And 2 more.');
  });

  it('And N more. is a paragraph of its own after the list', () => {
    const out = render(many(101, {}));
    expect(out).toContain('\n\nAnd 1 more.\n\n## Leads\n');
  });
});

// ---------------------------------------------------------------------------------------

describe('pure: no clock, no environment (rule 11)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the bytes do not change under a fake system clock and another time zone', () => {
    const expected = dashboardWith(PINNED_INPUT);
    const zone = process.env['TZ'];
    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2031-07-04T23:59:30.000Z'));
      process.env['TZ'] = 'Etc/GMT+11';
      expect(dashboardWith(PINNED_INPUT)).toBe(expected);
      process.env['TZ'] = 'Etc/GMT-14';
      vi.setSystemTime(new Date('2019-01-01T00:00:01.000Z'));
      expect(dashboardWith(PINNED_INPUT)).toBe(expected);
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });

  it('a day on which no date limit moved changes only the As of line', () => {
    const input: EventDashboardInput = {
      today: TODAY,
      evidence: [],
      health: [],
      latestDigest: '2026-03-13',
      events: [PINNED_ACT, PINNED_CANCELLED, PINNED_LEAD, PINNED_PAST],
    };
    const before = dashboardWith(input).split('\n');
    const after = dashboardWith({ ...input, today: '2026-03-15' }).split('\n');
    expect(after.length).toBe(before.length);
    const differing = before.flatMap((line, i) => (line === after[i] ? [] : [i]));
    const asOf = before.findIndex((line) => line.startsWith('As of '));
    expect(differing).toEqual([asOf]);
  });

  it('a day on which a limit moved changes only what crossed it', () => {
    // The change of 2026-03-12 is six days before 2026-03-18 and seven before 2026-03-19.
    const input: EventDashboardInput = {
      today: '2026-03-18',
      evidence: [],
      health: [],
      latestDigest: null,
      events: [PINNED_CANCELLED],
    };
    const before = dashboardWith(input);
    const after = dashboardWith({ ...input, today: '2026-03-19' });
    expect(sectionLines(before, CHANGED)).toHaveLength(1);
    expect(sectionLines(after, CHANGED)).toEqual(['None.']);
    const changed = /## Changed in the last seven days\n\n[^\n]*\n/;
    const strip = (text: string): string => text.replace(/^As of .*$/m, '').replace(changed, '');
    expect(strip(after)).toBe(strip(before));
  });
});
