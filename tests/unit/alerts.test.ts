// Criteria 1 to 8, 10 and 12 of docs/decisions/0025 (C12, C13, C24): which changes become alerts,
// their keys, titles and bodies. Expected alerts are written out by hand from rules 1 to 12; the
// block and the change lines of a body are read from the dashboard's own output (0022), so the
// tests prove "exactly as the dashboard writes it", and five whole bodies are pinned in
// tests/fixtures/alerts/. Records are built with 0017's and 0020's functions where the history
// matters, and by spreading a valid record (tests/support/event-render-checks.ts) where a table
// needs a shape of its own. Every name, place and host is invented.
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from '@effect/vitest';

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
  actionableOracle,
  ALERT_KEY,
  alertsWith,
  amend,
  begin,
  bodyOf,
  changesFor,
  changeText,
  dashboardBlock,
  dashboardChangeLines,
  EARLIER,
  expectedBodyFor,
  expectedKey,
  FIRST_LINE,
  FIRST_SEEN_CHANGE,
  keyFor,
  keyLine,
  keyOf,
  KINDS,
  OPEN_FACTS,
  report,
  TITLE_DATE,
  TITLE_WORDS,
  TODAY,
  TOMORROW,
  triples,
  TWO_BEFORE,
  YESTERDAY,
  type AlertShape,
  type Kind,
} from '../support/alert-checks.js';
import { addDays, makeRecord } from '../support/dashboard-data.js';
import { change, eventIdOf, linked, makeEvent, withRaw } from '../support/event-render-checks.js';
import { deepFreeze } from '../support/state-checks.js';

type Triple = readonly [Kind, string, string];

/** A case of rule 4's exception: what the event holds, and the alerts as (kind, day). */
type KindsOnDays = ReadonlyArray<readonly [Kind, string]>;
type ExceptionRow = readonly [string, Partial<EventRecord>, KindsOnDays];

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/alerts/${name}`, import.meta.url), 'utf8');

/** alertsFor over a frozen input, so a function that changes its input throws. */
const run = (
  events: ReadonlyArray<EventRecord>,
  evidence: ReadonlyArray<Evidence> = [],
  today: string = TODAY,
): ReadonlyArray<AlertShape> => alertsWith(deepFreeze({ today, events, evidence }));

const triplesOf = (
  events: ReadonlyArray<EventRecord>,
  evidence: ReadonlyArray<Evidence> = [],
  today: string = TODAY,
): ReadonlyArray<Triple> => triples(run(events, evidence, today));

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

/** A confirmed event a person can attend, first seen long before the span, with no history. */
const open = (head: string, fields: Partial<EventRecord> = {}): EventRecord =>
  makeEvent(head, {
    accessClass: 'open_in_person',
    registrationState: 'not_applicable',
    firstSeen: EARLIER,
    ...fields,
  });

/** A confirmed event nobody can attend in person (press only), first seen long before. */
const closed = (head: string, fields: Partial<EventRecord> = {}): EventRecord =>
  makeEvent(head, {
    accessClass: 'press_only',
    registrationState: 'not_applicable',
    firstSeen: EARLIER,
    ...fields,
  });

/** One realistic change of each of rule 4's five fields. */
const MOVES: ReadonlyArray<readonly [ChangedField, string | null, string]> = [
  ['date', '2026-03-20', '2026-03-21'],
  ['start_time', '18:30', '19:00'],
  ['time_zone', 'Etc/UTC', 'Etc/GMT-3'],
  ['city', null, 'Harborvale'],
  ['venue', 'Lantern Hall', 'North Pier shelter'],
];

const moveOn = (on: string, index = 4): EventChange => {
  const [field, from, to] = MOVES[index] ?? ['venue', 'Lantern Hall', 'North Pier shelter'];
  return change(on, field, from, to);
};

describe('the hand-worked dates', () => {
  it('the span is today and the day before', () => {
    expect(addDays(TODAY, -1)).toBe(YESTERDAY);
    expect(addDays(TODAY, -2)).toBe(TWO_BEFORE);
    expect(addDays(TODAY, 1)).toBe(TOMORROW);
  });
});

// ---------------------------------------------------------------------------------------

describe('actionable (criterion 1, rule 2)', () => {
  describe('status, access and registration, for an event first seen today', () => {
    for (const status of STATUSES) {
      for (const accessClass of ACCESS) {
        it(`${status}, ${accessClass}, every registration state`, () => {
          for (const registrationState of REGISTRATION) {
            const event = makeEvent('a1', {
              status,
              accessClass,
              registrationState,
              firstSeen: TODAY,
            });
            const where = `${status} ${accessClass} ${registrationState}`;
            const expected: ReadonlyArray<Triple> = actionableOracle(event)
              ? [['actionable', event.id, TODAY]]
              : [];
            expect(triplesOf([event]), where).toEqual(expected);
          }
        });
      }
    }
  });

  describe('first seen in the span, or a history entry in the span', () => {
    const rows: ReadonlyArray<readonly [string, Partial<EventRecord>]> = [
      ['first seen today, no history', { firstSeen: TODAY }],
      ['first seen yesterday, no history', { firstSeen: YESTERDAY }],
      [
        'a status entry today',
        { changeHistory: [change(TODAY, 'status', 'lead_only', 'confirmed')] },
      ],
      [
        'a status entry today from probable',
        { changeHistory: [change(TODAY, 'status', 'probable', 'confirmed')] },
      ],
      [
        'an access_class entry today',
        { changeHistory: [change(TODAY, 'access_class', 'livestream_only', 'open_in_person')] },
      ],
      [
        'an access_class entry today from unknown',
        { changeHistory: [change(TODAY, 'access_class', null, 'open_in_person')] },
      ],
      [
        'a registration_state entry today on a ticketed event',
        {
          accessClass: 'ticketed',
          registrationState: 'open',
          changeHistory: [change(TODAY, 'registration_state', 'sold_out', 'open')],
        },
      ],
    ];
    for (const [description, fields] of rows) {
      it(`${description} gives the alert`, () => {
        const event = open('a1', fields);
        const day = event.changeHistory[0]?.on ?? event.firstSeen;
        expect(triplesOf([event])).toEqual([['actionable', event.id, day]]);
      });
    }

    it('first seen long before, with no history in the span, gives none', () => {
      expect(triplesOf([open('a1')])).toEqual([]);
    });

    const QUIET_FIELDS: ReadonlyArray<ChangedField> = [
      'title',
      'organizer',
      'event_url',
      'registration_url',
      'livestream_url',
      'event_class',
    ];
    for (const field of QUIET_FIELDS) {
      it(`an entry for ${field} today gives none`, () => {
        const event = open('a1', { changeHistory: [change(TODAY, field, 'one', 'two')] });
        expect(triplesOf([event])).toEqual([]);
      });
    }

    MOVES.forEach(([field], index) => {
      it(`an entry for ${field} today gives moved, not actionable`, () => {
        const event = open('a1', { changeHistory: [moveOn(TODAY, index)] });
        expect(triplesOf([event])).toEqual([['moved', event.id, TODAY]]);
      });
    });

    it('a status entry today on an event nobody can attend gives none', () => {
      const event = closed('a1', {
        changeHistory: [change(TODAY, 'status', 'lead_only', 'confirmed')],
      });
      expect(triplesOf([event])).toEqual([]);
    });

    it('an event that is sold out now gives none, whatever changed today', () => {
      const event = open('a1', {
        accessClass: 'ticketed',
        registrationState: 'sold_out',
        firstSeen: TODAY,
        changeHistory: [change(TODAY, 'registration_state', 'open', 'sold_out')],
      });
      expect(triplesOf([event])).toEqual([]);
    });
  });

  describe('built with the real functions', () => {
    it('first seen today from a first-party record, so confirmed today: the alert today', () => {
      const story = begin('a1', OPEN_FACTS, TODAY, { authority: 'subject_first_party' });
      expect(story.event.status).toBe('confirmed');
      expect(triplesOf([story.event], story.evidence)).toEqual([
        ['actionable', story.event.id, TODAY],
      ]);
    });

    it('first seen today from a permit, a lead: none', () => {
      const story = begin('a1', OPEN_FACTS, TODAY, { authority: 'permit' });
      expect(story.event.status).toBe('lead_only');
      expect(triplesOf([story.event], story.evidence)).toEqual([]);
    });

    it('a lead since long before, confirmed today by a first-party record: the alert today', () => {
      const lead = begin('a1', OPEN_FACTS, EARLIER, { authority: 'secondary' });
      const story = report(lead, 'b1', TODAY, { authority: 'organizer_first_party' });
      expect(story.event.status).toBe('confirmed');
      expect(triplesOf([story.event], story.evidence)).toEqual([
        ['actionable', story.event.id, TODAY],
      ]);
    });

    it('probable since yesterday from a wire record: the alert dated yesterday', () => {
      const lead = begin('a1', OPEN_FACTS, EARLIER, { authority: 'secondary' });
      const story = report(lead, 'b1', YESTERDAY, { authority: 'wire' });
      expect(story.event.status).toBe('probable');
      expect(triplesOf([story.event], story.evidence)).toEqual([
        ['actionable', story.event.id, YESTERDAY],
      ]);
    });

    it('became actionable two days ago: none today', () => {
      const story = begin('a1', OPEN_FACTS, TWO_BEFORE, { authority: 'subject_first_party' });
      expect(triplesOf([story.event], story.evidence)).toEqual([]);
      const lead = begin('b2', OPEN_FACTS, EARLIER, { authority: 'secondary' });
      const later = report(lead, 'c1', TWO_BEFORE, { authority: 'subject_first_party' });
      expect(triplesOf([later.event], later.evidence)).toEqual([]);
    });

    it('opened to the public today (access class changed): the alert today', () => {
      const facts = { ...OPEN_FACTS, accessClass: 'livestream_only' as const };
      const story = begin('a1', facts, EARLIER, { authority: 'subject_first_party' });
      expect(triplesOf([story.event], story.evidence)).toEqual([]);
      const opened = amend(story, { accessClass: 'open_in_person' }, TODAY);
      expect(triplesOf([opened.event], opened.evidence)).toEqual([
        ['actionable', opened.event.id, TODAY],
      ]);
    });

    it('registration reopened today on a ticketed event: the alert today', () => {
      const facts = {
        ...OPEN_FACTS,
        accessClass: 'ticketed' as const,
        registrationState: 'sold_out' as const,
      };
      const story = begin('a1', facts, EARLIER, { authority: 'subject_first_party' });
      expect(triplesOf([story.event], story.evidence)).toEqual([]);
      const reopened = amend(story, { registrationState: 'open' }, TODAY);
      expect(triplesOf([reopened.event], reopened.evidence)).toEqual([
        ['actionable', reopened.event.id, TODAY],
      ]);
    });
  });
});

// ---------------------------------------------------------------------------------------

describe('cancelled and postponed (criterion 1, rule 3)', () => {
  const FROMS: ReadonlyArray<readonly [string | null, boolean]> = [
    ['confirmed', true],
    ['probable', true],
    ['lead_only', false],
    [null, false],
    ['past', false],
  ];
  for (const kind of ['cancelled', 'postponed'] as const) {
    const other = kind === 'cancelled' ? 'postponed' : 'cancelled';
    // From the other called-off status with no status entry before it: nothing to look back to.
    for (const [from, alerts] of [...FROMS, [other, false] as const]) {
      it(`${kind} now, a status entry today from ${String(from)}: ${alerts ? 'the alert' : 'none'}`, () => {
        const event = closed('b2', {
          status: kind,
          changeHistory: [change(TODAY, 'status', from, kind)],
        });
        const alertsOut = run([event]);
        expect(triples(alertsOut)).toEqual(alerts ? [[kind, event.id, TODAY]] : []);
        if (alerts) {
          const changes = [changeText('status', from, kind)];
          expect(alertsOut[0]?.key).toBe(expectedKey(kind, event.id, TODAY, changes));
        }
      });
    }

    it(`${kind} now, open in person: the ${kind} alert only, never actionable`, () => {
      const event = open('b2', {
        status: kind,
        firstSeen: TODAY,
        changeHistory: [change(TODAY, 'status', 'confirmed', kind)],
      });
      expect(triplesOf([event])).toEqual([[kind, event.id, TODAY]]);
    });

    it(`${kind} now with a venue change today: no moved alert`, () => {
      const event = closed('b2', {
        status: kind,
        changeHistory: [change(TODAY, 'status', 'probable', kind), moveOn(TODAY)],
      });
      expect(triplesOf([event])).toEqual([[kind, event.id, TODAY]]);
    });
  }

  it('cancelled yesterday, postponed today: postponed, its key naming today’s entry only', () => {
    const event = closed('b2', {
      status: 'postponed',
      changeHistory: [
        change(YESTERDAY, 'status', 'confirmed', 'cancelled'),
        change(TODAY, 'status', 'cancelled', 'postponed'),
      ],
    });
    const alerts = run([event]);
    expect(triples(alerts)).toEqual([['postponed', event.id, TODAY]]);
    const changes = ['["status","cancelled","postponed"]'];
    expect(alerts[0]?.key).toBe(expectedKey('postponed', event.id, TODAY, changes));
  });

  it('postponed yesterday, cancelled today: cancelled today', () => {
    const event = closed('b2', {
      status: 'cancelled',
      changeHistory: [
        change(YESTERDAY, 'status', 'confirmed', 'postponed'),
        change(TODAY, 'status', 'postponed', 'cancelled'),
      ],
    });
    expect(triplesOf([event])).toEqual([['cancelled', event.id, TODAY]]);
  });

  describe('rule 3 looks back to what the event was before it was called off', () => {
    const ROWS: ReadonlyArray<
      readonly [string, AttendanceStatus, ReadonlyArray<EventChange>, Kind | null]
    > = [
      [
        'a lead postponed days ago, cancelled today',
        'cancelled',
        [
          change(EARLIER, 'status', 'lead_only', 'postponed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        null,
      ],
      [
        'a lead cancelled days ago, postponed today',
        'postponed',
        [
          change(EARLIER, 'status', 'lead_only', 'cancelled'),
          change(TODAY, 'status', 'cancelled', 'postponed'),
        ],
        null,
      ],
      [
        'confirmed, postponed days ago, cancelled today',
        'cancelled',
        [
          change('2026-03-02', 'status', 'probable', 'confirmed'),
          change(EARLIER, 'status', 'confirmed', 'postponed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        'cancelled',
      ],
      [
        'confirmed, postponed, cancelled, postponed again today',
        'postponed',
        [
          change(EARLIER, 'status', 'confirmed', 'postponed'),
          change('2026-03-05', 'status', 'postponed', 'cancelled'),
          change(TODAY, 'status', 'cancelled', 'postponed'),
        ],
        'postponed',
      ],
      [
        'a lead confirmed long ago, then postponed and cancelled',
        'cancelled',
        [
          change('2026-02-20', 'status', 'lead_only', 'confirmed'),
          change(EARLIER, 'status', 'confirmed', 'postponed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        'cancelled',
      ],
      [
        'confirmed, then a lead, then postponed and cancelled',
        'cancelled',
        [
          change('2026-02-20', 'status', 'probable', 'lead_only'),
          change(EARLIER, 'status', 'lead_only', 'postponed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        null,
      ],
      [
        'no status entry before the chain: postponed to cancelled today only',
        'cancelled',
        [change(TODAY, 'status', 'postponed', 'cancelled')],
        null,
      ],
      [
        'an unknown status before the chain',
        'cancelled',
        [
          change(EARLIER, 'status', null, 'postponed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        null,
      ],
      [
        'confirmed to postponed and postponed to cancelled, both today',
        'cancelled',
        [
          change(TODAY, 'status', 'confirmed', 'postponed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        'cancelled',
      ],
      [
        'confirmed to cancelled and cancelled to postponed, both today',
        'postponed',
        [
          change(TODAY, 'status', 'cancelled', 'postponed'),
          change(TODAY, 'status', 'confirmed', 'cancelled'),
        ],
        'postponed',
      ],
      [
        'lead to postponed and postponed to cancelled, both today',
        'cancelled',
        [
          change(TODAY, 'status', 'lead_only', 'postponed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        null,
      ],
      [
        'cancelled today; lead to confirmed and confirmed to postponed yesterday',
        'cancelled',
        [
          change(YESTERDAY, 'status', 'confirmed', 'postponed'),
          change(YESTERDAY, 'status', 'lead_only', 'confirmed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        'cancelled',
      ],
      [
        'cancelled today; only lead to postponed yesterday',
        'cancelled',
        [
          change(YESTERDAY, 'status', 'lead_only', 'postponed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        null,
      ],
      [
        'a day with both a confirmed-from and a lead-from entry settles yes',
        'postponed',
        [
          change(YESTERDAY, 'status', 'lead_only', 'cancelled'),
          change(YESTERDAY, 'status', 'confirmed', 'cancelled'),
          change(TODAY, 'status', 'cancelled', 'postponed'),
        ],
        'postponed',
      ],
      [
        'a day of called-off froms only is passed over, back to a lead',
        'cancelled',
        [
          change(EARLIER, 'status', 'lead_only', 'postponed'),
          change(YESTERDAY, 'status', 'postponed', 'cancelled'),
          change(YESTERDAY, 'status', 'cancelled', 'postponed'),
          change(TODAY, 'status', 'postponed', 'cancelled'),
        ],
        null,
      ],
      [
        'a chain of three called-off entries from a lead',
        'postponed',
        [
          change(EARLIER, 'status', 'lead_only', 'cancelled'),
          change('2026-03-05', 'status', 'cancelled', 'postponed'),
          change(YESTERDAY, 'status', 'postponed', 'cancelled'),
          change(TODAY, 'status', 'cancelled', 'postponed'),
        ],
        null,
      ],
    ];
    for (const [label, status, history, kind] of ROWS) {
      it(`${label}: ${kind ?? 'none'}`, () => {
        const event = closed('b2', { status, changeHistory: history });
        const alerts = run([event]);
        expect(triples(alerts)).toEqual(kind === null ? [] : [[kind, event.id, TODAY]]);
        expect(run([closed('b2', { status, changeHistory: [...history].reverse() })])).toEqual(
          alerts,
        );
      });
    }

    it('built with the real functions: a lead postponed, then cancelled: none', () => {
      const lead = begin('b2', OPEN_FACTS, EARLIER, { authority: 'permit' });
      expect(lead.event.status).toBe('lead_only');
      const postponed = report(lead, 'c1', TWO_BEFORE, {
        authority: 'organizer_first_party',
        notice: 'postponed',
      });
      expect(postponed.event.status).toBe('postponed');
      const cancelled = report(postponed, 'c2', TODAY, {
        authority: 'organizer_first_party',
        notice: 'cancelled',
      });
      expect(cancelled.event.status).toBe('cancelled');
      expect(triplesOf([cancelled.event], cancelled.evidence)).toEqual([]);
    });

    it('built with the real functions: confirmed, postponed, then cancelled today', () => {
      const story = begin('b2', OPEN_FACTS, EARLIER, { authority: 'subject_first_party' });
      expect(story.event.status).toBe('confirmed');
      const postponed = report(story, 'c1', TWO_BEFORE, {
        authority: 'organizer_first_party',
        notice: 'postponed',
      });
      expect(postponed.event.status).toBe('postponed');
      const cancelled = report(postponed, 'c2', TODAY, {
        authority: 'organizer_first_party',
        notice: 'cancelled',
      });
      expect(cancelled.event.status).toBe('cancelled');
      expect(triplesOf([cancelled.event], cancelled.evidence)).toEqual([
        ['cancelled', cancelled.event.id, TODAY],
      ]);
    });
  });

  it('cancelled yesterday and back on today: no cancelled alert; moved, or actionable', () => {
    const history = [
      change(YESTERDAY, 'status', 'confirmed', 'cancelled'),
      change(TODAY, 'status', 'cancelled', 'confirmed'),
    ];
    const press = closed('b2', { changeHistory: history });
    expect(triplesOf([press])).toEqual([['moved', press.id, TODAY]]);
    const reopened = open('b2', { changeHistory: history });
    expect(triplesOf([reopened])).toEqual([['actionable', reopened.id, TODAY]]);
  });

  it('a cancelled event with no status entry in the span: none', () => {
    const event = closed('b2', {
      status: 'cancelled',
      changeHistory: [change(TWO_BEFORE, 'status', 'confirmed', 'cancelled')],
    });
    expect(triplesOf([event])).toEqual([]);
  });

  describe('built with the real functions', () => {
    it('confirmed long before, cancelled today by a first-party notice: the alert today', () => {
      const story = begin('b2', OPEN_FACTS, EARLIER, { authority: 'subject_first_party' });
      const cancelled = report(story, 'c1', TODAY, {
        authority: 'organizer_first_party',
        notice: 'cancelled',
        hour: '10',
      });
      expect(cancelled.event.status).toBe('cancelled');
      expect(triplesOf([cancelled.event], cancelled.evidence)).toEqual([
        ['cancelled', cancelled.event.id, TODAY],
      ]);
    });

    it('probable long before, postponed yesterday: the alert dated yesterday', () => {
      const story = begin('b2', OPEN_FACTS, EARLIER, { authority: 'wire' });
      expect(story.event.status).toBe('probable');
      const postponed = report(story, 'c1', YESTERDAY, {
        authority: 'subject_first_party',
        notice: 'postponed',
      });
      expect(postponed.event.status).toBe('postponed');
      expect(triplesOf([postponed.event], postponed.evidence)).toEqual([
        ['postponed', postponed.event.id, YESTERDAY],
      ]);
    });

    it('a lead cancelled today: none', () => {
      const lead = begin('b2', OPEN_FACTS, EARLIER, { authority: 'permit' });
      expect(lead.event.status).toBe('lead_only');
      const cancelled = report(lead, 'c1', TODAY, {
        authority: 'organizer_first_party',
        notice: 'cancelled',
      });
      expect(cancelled.event.status).toBe('cancelled');
      expect(triplesOf([cancelled.event], cancelled.evidence)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------

describe('moved (criterion 1, rule 4)', () => {
  for (const status of STATUSES) {
    MOVES.forEach(([field], index) => {
      const alerts = status === 'confirmed' || status === 'probable';
      it(`${status}, an entry for ${field} today: ${alerts ? 'moved' : 'none'}`, () => {
        const event = closed('d4', { status, changeHistory: [moveOn(TODAY, index)] });
        expect(triplesOf([event])).toEqual(alerts ? [['moved', event.id, TODAY]] : []);
      });
    });
  }

  const KNOWN: ReadonlyArray<readonly [ChangedField, string]> = [
    ['date', '2026-03-21'],
    ['start_time', '19:00'],
    ['time_zone', 'Etc/UTC'],
    ['city', 'Harborvale'],
    ['venue', 'Lantern Hall'],
  ];
  for (const [field, value] of KNOWN) {
    it(`unknown to known: ${field} from null today gives moved, its key naming the entry`, () => {
      const event = closed('d4', { changeHistory: [change(TODAY, field, null, value)] });
      const alerts = run([event]);
      expect(triples(alerts)).toEqual([['moved', event.id, TODAY]]);
      const changes = [JSON.stringify([field, null, value])];
      expect(alerts[0]?.key).toBe(expectedKey('moved', event.id, TODAY, changes));
    });
  }

  // Back on: a status entry from cancelled or postponed to confirmed or probable. A status entry
  // is always a trigger for actionable, so on an event actionable now it never gives moved: the
  // actionable alert carries it, and its key holds that entry.
  for (const from of ['cancelled', 'postponed'] as const) {
    for (const to of ['confirmed', 'probable'] as const) {
      it(`back on, ${from} to ${to}, nobody can attend: moved, its key naming the entry`, () => {
        const event = closed('d4', {
          status: to,
          changeHistory: [change(TODAY, 'status', from, to)],
        });
        const alerts = run([event]);
        expect(triples(alerts)).toEqual([['moved', event.id, TODAY]]);
        const changes = [changeText('status', from, to)];
        expect(alerts[0]?.key).toBe(expectedKey('moved', event.id, TODAY, changes));
        expect(alerts[0]?.title.startsWith('Changed: ')).toBe(true);
      });

      it(`back on, ${from} to ${to}, open in person: actionable only, its key naming it`, () => {
        const event = open('d4', {
          status: to,
          changeHistory: [change(TODAY, 'status', from, to)],
        });
        const alerts = run([event]);
        expect(triples(alerts)).toEqual([['actionable', event.id, TODAY]]);
        const changes = [changeText('status', from, to)];
        expect(alerts[0]?.key).toBe(expectedKey('actionable', event.id, TODAY, changes));
      });
    }
  }

  it('a status entry from a lead to confirmed, nobody can attend: none', () => {
    const event = closed('d4', {
      changeHistory: [change(TODAY, 'status', 'lead_only', 'confirmed')],
    });
    expect(triplesOf([event])).toEqual([]);
  });

  it('back on, built with the real functions: cancelled yesterday, confirmed again today', () => {
    const facts = { ...OPEN_FACTS, accessClass: 'livestream_only' as const };
    const story = begin('d4', facts, EARLIER, { authority: 'subject_first_party' });
    const cancelled = report(story, 'e1', YESTERDAY, {
      authority: 'organizer_first_party',
      notice: 'cancelled',
    });
    const back = report(cancelled, 'e2', TODAY, { authority: 'subject_first_party' });
    expect(back.event.status).toBe('confirmed');
    expect(triplesOf([back.event], back.evidence)).toEqual([['moved', back.event.id, TODAY]]);
  });

  it('an event that is not actionable, a livestream, still gives moved', () => {
    const event = closed('d4', {
      accessClass: 'livestream_only',
      status: 'probable',
      changeHistory: [moveOn(TODAY, 1)],
    });
    expect(triplesOf([event])).toEqual([['moved', event.id, TODAY]]);
  });

  describe('built with the real functions', () => {
    it('confirmed long before, a new venue today: moved today', () => {
      const story = begin('d4', OPEN_FACTS, EARLIER, { authority: 'subject_first_party' });
      const moved = amend(story, { venue: 'North Pier shelter' }, TODAY);
      expect(triplesOf([moved.event], moved.evidence)).toEqual([['moved', moved.event.id, TODAY]]);
    });

    it('confirmed long before, a new day yesterday: moved yesterday', () => {
      const story = begin('d4', OPEN_FACTS, EARLIER, { authority: 'subject_first_party' });
      const moved = amend(story, { date: '2026-03-22' }, YESTERDAY);
      expect(triplesOf([moved.event], moved.evidence)).toEqual([
        ['moved', moved.event.id, YESTERDAY],
      ]);
    });

    it('a livestream, a new start time today: moved today', () => {
      const facts = { ...OPEN_FACTS, accessClass: 'livestream_only' as const };
      const story = begin('d4', facts, EARLIER, { authority: 'subject_first_party' });
      const moved = amend(story, { startTime: '20:15' }, TODAY);
      expect(triplesOf([moved.event], moved.evidence)).toEqual([['moved', moved.event.id, TODAY]]);
    });

    it('a lead with a new city today: none', () => {
      const lead = begin('d4', OPEN_FACTS, EARLIER, { authority: 'secondary' });
      const moved = amend(lead, { city: 'Saltmarsh' }, TODAY);
      expect(triplesOf([moved.event], moved.evidence)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------------------

describe('the span (criterion 2, rule 1)', () => {
  const DAYS: ReadonlyArray<readonly [string, string, boolean]> = [
    ['today', TODAY, true],
    ['the day before', YESTERDAY, true],
    ['two days before', TWO_BEFORE, false],
    ['the day after today', TOMORROW, false],
  ];

  /** An event of each kind whose one change is dated `day`. */
  const eventsOn = (day: string, today: string = TODAY): ReadonlyArray<[Kind, EventRecord]> => {
    // Dated after today, first seen a month before it.
    const date = addDays(today, 10);
    const firstSeen = addDays(today, -30);
    return [
      ['actionable', open('a1', { date, firstSeen: day })],
      [
        'actionable',
        open('a2', {
          date,
          firstSeen,
          changeHistory: [change(day, 'status', 'lead_only', 'probable')],
        }),
      ],
      [
        'cancelled',
        closed('b2', {
          date,
          firstSeen,
          status: 'cancelled',
          changeHistory: [change(day, 'status', 'confirmed', 'cancelled')],
        }),
      ],
      [
        'postponed',
        closed('c3', {
          date,
          firstSeen,
          status: 'postponed',
          changeHistory: [change(day, 'status', 'probable', 'postponed')],
        }),
      ],
      ['moved', closed('d4', { date, firstSeen, changeHistory: [moveOn(day, 0)] })],
    ];
  };

  for (const [description, day, counted] of DAYS) {
    for (const [index, [kind]] of eventsOn(day).entries()) {
      it(`${kind} (${String(index)}), a change ${description}: ${counted ? 'the alert' : 'none'}`, () => {
        const event = eventsOn(day)[index]?.[1];
        if (event === undefined) throw new Error('missing event');
        expect(triplesOf([event])).toEqual(counted ? [[kind, event.id, day]] : []);
      });
    }
  }

  const BOUNDARIES: ReadonlyArray<readonly [string, string, string]> = [
    ['2026-03-01', '2026-02-28', '2026-02-27'],
    ['2028-03-01', '2028-02-29', '2028-02-28'],
    ['2027-01-01', '2026-12-31', '2026-12-30'],
  ];
  for (const [today, before, outside] of BOUNDARIES) {
    it(`today ${today}: the day before is ${before}, and ${outside} is outside`, () => {
      expect(addDays(today, -1)).toBe(before);
      expect(addDays(today, -2)).toBe(outside);
      for (const [kind, event] of eventsOn(before, today)) {
        expect(triplesOf([event], [], today), kind).toEqual([[kind, event.id, before]]);
      }
      for (const [kind, event] of eventsOn(outside, today)) {
        expect(triplesOf([event], [], today), kind).toEqual([]);
      }
    });
  }
});

// ---------------------------------------------------------------------------------------

describe('rule 4’s exception (criterion 3)', () => {
  const rows: ReadonlyArray<ExceptionRow> = [
    [
      'a status entry and a venue entry today: actionable only',
      { changeHistory: [change(TODAY, 'status', 'lead_only', 'confirmed'), moveOn(TODAY)] },
      [['actionable', TODAY]],
    ],
    [
      'first seen today with a new day today: actionable only',
      { firstSeen: TODAY, changeHistory: [moveOn(TODAY, 0)] },
      [['actionable', TODAY]],
    ],
    [
      'an access entry and every moved field today: actionable only',
      {
        changeHistory: [
          change(TODAY, 'access_class', 'press_only', 'open_in_person'),
          ...MOVES.map((_, index) => moveOn(TODAY, index)),
        ],
      },
      [['actionable', TODAY]],
    ],
    [
      'actionable yesterday, moved today: both',
      { changeHistory: [change(YESTERDAY, 'status', 'lead_only', 'confirmed'), moveOn(TODAY)] },
      [
        ['actionable', YESTERDAY],
        ['moved', TODAY],
      ],
    ],
    [
      'moved yesterday, actionable today: both',
      { changeHistory: [moveOn(YESTERDAY), change(TODAY, 'status', 'lead_only', 'confirmed')] },
      [
        ['moved', YESTERDAY],
        ['actionable', TODAY],
      ],
    ],
    [
      'status entries on both days and a venue entry today: actionable today only',
      {
        changeHistory: [
          change(YESTERDAY, 'status', 'lead_only', 'probable'),
          change(TODAY, 'status', 'probable', 'confirmed'),
          moveOn(TODAY),
        ],
      },
      [['actionable', TODAY]],
    ],
    [
      'status entries on both days and a venue entry yesterday: actionable today, no moved',
      {
        changeHistory: [
          change(YESTERDAY, 'status', 'lead_only', 'probable'),
          moveOn(YESTERDAY),
          change(TODAY, 'status', 'probable', 'confirmed'),
        ],
      },
      [['actionable', TODAY]],
    ],
    [
      'first seen yesterday with a new day yesterday, access changed today: actionable today only',
      {
        firstSeen: YESTERDAY,
        changeHistory: [
          moveOn(YESTERDAY, 0),
          change(TODAY, 'access_class', 'press_only', 'open_in_person'),
        ],
      },
      [['actionable', TODAY]],
    ],
    [
      'a trigger yesterday and moved fields on both days: actionable yesterday, moved today',
      {
        changeHistory: [
          change(YESTERDAY, 'registration_state', null, 'not_applicable'),
          moveOn(YESTERDAY, 1),
          moveOn(TODAY, 3),
        ],
      },
      [
        ['actionable', YESTERDAY],
        ['moved', TODAY],
      ],
    ],
  ];
  for (const [description, fields, expected] of rows) {
    it(description, () => {
      const event = open('d4', fields);
      expect(triplesOf([event])).toEqual(expected.map(([kind, day]) => [kind, event.id, day]));
    });
  }

  it('the same changes on an event nobody can attend: moved only', () => {
    const event = closed('d4', {
      changeHistory: [change(TODAY, 'status', 'lead_only', 'confirmed'), moveOn(TODAY)],
    });
    expect(triplesOf([event])).toEqual([['moved', event.id, TODAY]]);
  });

  it('built with the real functions: confirmed yesterday, a new venue today', () => {
    const lead = begin('d4', OPEN_FACTS, EARLIER, { authority: 'secondary' });
    const confirmed = report(lead, 'e1', YESTERDAY, { authority: 'subject_first_party' });
    const moved = amend(confirmed, { venue: 'North Pier shelter' }, TODAY);
    expect(triplesOf([moved.event], moved.evidence)).toEqual([
      ['actionable', moved.event.id, YESTERDAY],
      ['moved', moved.event.id, TODAY],
    ]);
  });

  it('built with the real functions: opened yesterday and today, a new venue yesterday', () => {
    const facts = { ...OPEN_FACTS, accessClass: 'livestream_only' as const };
    const story = begin('d4', facts, YESTERDAY, { authority: 'subject_first_party' });
    const moved = amend(story, { venue: 'North Pier shelter' }, YESTERDAY);
    const opened = amend(moved, { accessClass: 'open_in_person' }, TODAY);
    expect(triplesOf([opened.event], opened.evidence)).toEqual([
      ['actionable', opened.event.id, TODAY],
    ]);
  });

  it('built with the real functions: first seen and confirmed today, a new venue today', () => {
    const story = begin('d4', OPEN_FACTS, TODAY, { authority: 'subject_first_party' });
    const moved = amend(story, { venue: 'North Pier shelter' }, TODAY);
    expect(triplesOf([moved.event], moved.evidence)).toEqual([
      ['actionable', moved.event.id, TODAY],
    ]);
  });
});

// ---------------------------------------------------------------------------------------

describe('nothing else alerts (criterion 4, rule 5)', () => {
  it('a lead, first seen today, with entries for status, access and venue today', () => {
    const event = open('e1', {
      status: 'lead_only',
      score: 40,
      firstSeen: TODAY,
      changeHistory: [
        change(TODAY, 'status', 'probable', 'lead_only'),
        change(TODAY, 'access_class', null, 'open_in_person'),
        moveOn(TODAY),
      ],
    });
    expect(triplesOf([event])).toEqual([]);
  });

  it('a past event, first seen today, with entries for status, date and venue today', () => {
    const event = open('e1', {
      status: 'past',
      date: '2026-03-10',
      firstSeen: TODAY,
      changeHistory: [
        change(TODAY, 'status', 'confirmed', 'past'),
        moveOn(TODAY, 0),
        moveOn(TODAY),
      ],
    });
    expect(triplesOf([event])).toEqual([]);
  });

  it('a change of score alone (built with the real functions)', () => {
    // 55 and 55 from independent reports give 70, probable; a wire record today gives 75.
    const lead = begin('e1', OPEN_FACTS, EARLIER, { authority: 'major_news' });
    const probable = report(lead, 'f1', EARLIER, { authority: 'major_news' });
    expect(probable.event.status).toBe('probable');
    const raised = report(probable, 'f2', TODAY, { authority: 'wire' });
    expect(raised.event.status).toBe('probable');
    expect(raised.event.score).not.toBe(probable.event.score);
    expect(raised.event.changeHistory).toEqual(probable.event.changeHistory);
    expect(triplesOf([raised.event], raised.evidence)).toEqual([]);
  });

  it('a possible duplicate', () => {
    const first = open('e1');
    const second = open('e2', { possibleDuplicateOf: [first.id] });
    expect(triplesOf([first, second])).toEqual([]);
  });

  it('a change only to the title, the organizer or an address', () => {
    const event = open('e1', {
      changeHistory: [
        change(TODAY, 'title', 'Quay walk', 'Quay lantern walk'),
        change(TODAY, 'organizer', null, 'Quay Trust'),
        change(TODAY, 'event_url', null, 'https://events.harborvale.example/walk'),
      ],
    });
    expect(triplesOf([event])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------

describe('one alert per event, kind and day (criterion 5, rule 6)', () => {
  it('actionable: first seen today and three trigger entries today give one', () => {
    const event = open('a1', {
      accessClass: 'ticketed',
      registrationState: 'open',
      firstSeen: TODAY,
      changeHistory: [
        change(TODAY, 'status', 'lead_only', 'confirmed'),
        change(TODAY, 'access_class', null, 'ticketed'),
        change(TODAY, 'registration_state', null, 'open'),
      ],
    });
    expect(triplesOf([event])).toEqual([['actionable', event.id, TODAY]]);
  });

  it('moved: an entry for each of the five fields today gives one', () => {
    const event = closed('d4', { changeHistory: MOVES.map((_, index) => moveOn(TODAY, index)) });
    expect(triplesOf([event])).toEqual([['moved', event.id, TODAY]]);
  });

  it('cancelled: two status entries to cancelled today give one', () => {
    const event = closed('b2', {
      status: 'cancelled',
      changeHistory: [
        change(TODAY, 'status', 'probable', 'cancelled'),
        change(TODAY, 'status', 'confirmed', 'cancelled'),
      ],
    });
    expect(triplesOf([event])).toEqual([['cancelled', event.id, TODAY]]);
  });

  for (const kind of ['cancelled', 'postponed'] as const) {
    it(`${kind} from confirmed on both days, set back between: one alert, dated today`, () => {
      const event = closed('b2', {
        status: kind,
        changeHistory: [
          change(YESTERDAY, 'status', 'confirmed', kind),
          change(YESTERDAY, 'status', kind, 'confirmed'),
          change(TODAY, 'status', 'confirmed', kind),
        ],
      });
      expect(triplesOf([event])).toEqual([[kind, event.id, TODAY]]);
    });

    it(`${kind} from probable yesterday, and from a lead today: one alert, dated yesterday`, () => {
      const event = closed('b2', {
        status: kind,
        changeHistory: [
          change(YESTERDAY, 'status', 'probable', kind),
          change(YESTERDAY, 'status', kind, 'lead_only'),
          change(TODAY, 'status', 'lead_only', kind),
        ],
      });
      expect(triplesOf([event])).toEqual([[kind, event.id, YESTERDAY]]);
    });
  }

  it('cancelled on both days, built with the real functions: one alert, dated today', () => {
    const story = begin('b2', OPEN_FACTS, EARLIER, { authority: 'subject_first_party' });
    const once = report(story, 'c1', YESTERDAY, {
      authority: 'organizer_first_party',
      notice: 'cancelled',
    });
    const reopened = report(once, 'c2', YESTERDAY, {
      authority: 'subject_first_party',
      hour: '10',
    });
    const twice = report(reopened, 'c3', TODAY, {
      authority: 'organizer_first_party',
      notice: 'cancelled',
    });
    expect([once.event.status, reopened.event.status, twice.event.status]).toEqual([
      'cancelled',
      'confirmed',
      'cancelled',
    ]);
    expect(triplesOf([twice.event], twice.evidence)).toEqual([
      ['cancelled', twice.event.id, TODAY],
    ]);
  });

  it('moved on both days of the span gives two, with two keys', () => {
    const event = closed('d4', { changeHistory: [moveOn(TODAY), moveOn(YESTERDAY, 0)] });
    const alerts = run([event]);
    expect(triples(alerts)).toEqual([
      ['moved', event.id, YESTERDAY],
      ['moved', event.id, TODAY],
    ]);
    expect(alerts[0]?.key).not.toBe(alerts[1]?.key);
  });

  it('moved on both days, built with the real functions', () => {
    const story = begin('d4', OPEN_FACTS, EARLIER, { authority: 'subject_first_party' });
    const once = amend(story, { date: '2026-03-22' }, YESTERDAY);
    const twice = amend(once, { venue: 'North Pier shelter' }, TODAY);
    expect(triplesOf([twice.event], twice.evidence)).toEqual([
      ['moved', twice.event.id, YESTERDAY],
      ['moved', twice.event.id, TODAY],
    ]);
  });

  it('actionable triggers on both days give one, on the latest day (rule 2)', () => {
    const event = open('a1', {
      firstSeen: YESTERDAY,
      changeHistory: [change(TODAY, 'access_class', 'livestream_only', 'open_in_person')],
    });
    expect(triplesOf([event])).toEqual([['actionable', event.id, TODAY]]);
  });
});

// ---------------------------------------------------------------------------------------

describe('the key (criterion 6, rule 7)', () => {
  const EXPECTED_ID = 'alert-bfa2bbb8f23e8417525ce065';
  const ID_A = eventIdOf('a1');
  const ID_B = eventIdOf('b2');
  const ID_C = eventIdOf('c3');
  /** The changes of the pinned actionable alert: first seen, and a status entry, sorted. */
  const PINNED_CHANGES: ReadonlyArray<string> = [
    '"first_seen"',
    '["status","lead_only","confirmed"]',
  ];
  const CHANGE_LISTS: ReadonlyArray<ReadonlyArray<string>> = [
    [],
    ['"first_seen"'],
    ['["venue","Lantern Hall","North Pier shelter"]'],
    ['["date","2026-03-20","2026-03-21"]', '["venue","Lantern Hall","North Pier shelter"]'],
    ['["city",null,"Harborvale"]'],
  ];

  it('the pinned value for one input, written out', () => {
    expect(keyOf('actionable', ID_A, TODAY, PINNED_CHANGES)).toBe(EXPECTED_ID);
  });

  it('the pinned value is SHA-256 over the text of rule 7', () => {
    expect(expectedKey('actionable', ID_A, TODAY, PINNED_CHANGES)).toBe(EXPECTED_ID);
    expect(FIRST_SEEN_CHANGE).toBe('"first_seen"');
    expect(changeText('status', 'lead_only', 'confirmed')).toBe(PINNED_CHANGES[1]);
    expect(changeText('city', null, 'Harborvale')).toBe('["city",null,"Harborvale"]');
    expect(changeText('city', 4, ['x'])).toBe('["city",null,null]');
  });

  it('every kind, id, day and list of changes: of the stated form and equal to the recipe', () => {
    for (const kind of KINDS) {
      for (const id of [ID_A, ID_B, ID_C]) {
        for (const day of [TODAY, YESTERDAY, '2028-02-29']) {
          for (const changes of CHANGE_LISTS) {
            const key = keyOf(kind, id, day, changes);
            expect(key).toMatch(ALERT_KEY);
            expect(key).toHaveLength(30);
            expect(key, `${kind} ${id} ${day}`).toBe(expectedKey(kind, id, day, changes));
          }
        }
      }
    }
  });

  it('different for each of kind, id, day and list of changes', () => {
    const keys = new Set<string>();
    for (const kind of KINDS) {
      for (const id of [ID_A, ID_B, ID_C]) {
        for (const day of [TODAY, YESTERDAY, TWO_BEFORE]) {
          for (const changes of CHANGE_LISTS) keys.add(keyOf(kind, id, day, changes));
        }
      }
    }
    expect(keys.size).toBe(KINDS.length * 3 * 3 * CHANGE_LISTS.length);
  });

  it('the key of every alert is alertKey of its kind, event id, day and changes', () => {
    const events = [
      open('a1', { firstSeen: TODAY }),
      closed('b2', {
        status: 'cancelled',
        changeHistory: [change(YESTERDAY, 'status', 'confirmed', 'cancelled')],
      }),
      closed('d4', { changeHistory: [moveOn(TODAY)] }),
    ];
    const alerts = run(events);
    expect(triples(alerts)).toEqual([
      ['cancelled', ID_B, YESTERDAY],
      ['actionable', ID_A, TODAY],
      ['moved', eventIdOf('d4'), TODAY],
    ]);
    const written: ReadonlyArray<ReadonlyArray<string>> = [
      ['["status","confirmed","cancelled"]'],
      ['"first_seen"'],
      ['["venue","Lantern Hall","North Pier shelter"]'],
    ];
    alerts.forEach((alert, i) => {
      const changes = written[i] ?? [];
      expect(alert.key).toBe(keyOf(alert.kind, alert.eventId, alert.day, changes));
      expect(alert.key).toBe(expectedKey(alert.kind, alert.eventId, alert.day, changes));
    });
  });

  it('unchanged when the event’s title, venue, city or score changes', () => {
    const event = open('a1', {
      firstSeen: TODAY,
      title: 'Harbor festival talk',
      changeHistory: [change(TODAY, 'status', 'lead_only', 'confirmed')],
    });
    const other = {
      ...event,
      title: 'Harbor festival talk, moved indoors',
      venue: 'Lantern Hall',
      city: 'Saltmarsh',
      score: 61,
    };
    const [one] = run([event]);
    const [two] = run([other]);
    expect(one?.key).toBe(EXPECTED_ID);
    expect(two?.key).toBe(EXPECTED_ID);
    expect(one?.body).not.toBe(two?.body);
  });

  it('one moved entry and then two on the same day give two keys', () => {
    const once = closed('d4', { changeHistory: [moveOn(TODAY)] });
    const twice = closed('d4', { changeHistory: [moveOn(TODAY), moveOn(TODAY, 0)] });
    const [first] = run([once]);
    const [second] = run([twice]);
    expect(first?.key).toBe(
      expectedKey('moved', once.id, TODAY, ['["venue","Lantern Hall","North Pier shelter"]']),
    );
    expect(second?.key).toBe(
      expectedKey('moved', once.id, TODAY, [
        '["date","2026-03-20","2026-03-21"]',
        '["venue","Lantern Hall","North Pier shelter"]',
      ]),
    );
    expect(first?.key).not.toBe(second?.key);
  });

  it('a title, organizer or address entry that day, or another score, leaves the key', () => {
    const plain = closed('d4', { changeHistory: [moveOn(TODAY)] });
    const busy = closed('d4', {
      score: 33,
      changeHistory: [
        moveOn(TODAY),
        change(TODAY, 'title', 'Quay walk', 'Quay lantern walk'),
        change(TODAY, 'organizer', null, 'Quay Trust'),
        change(TODAY, 'event_url', null, 'https://events.harborvale.example/walk'),
        change(TODAY, 'event_class', null, 'nonprofit_civic'),
      ],
    });
    const [one] = run([plain]);
    const [two] = run([busy]);
    expect(two?.key).toBe(one?.key);
    expect(two?.body).not.toBe(one?.body);
  });

  it('actionable for a first-seen day and for a status entry give different keys', () => {
    const seen = open('a1', { firstSeen: TODAY });
    const confirmed = open('a1', {
      changeHistory: [change(TODAY, 'status', 'lead_only', 'confirmed')],
    });
    const [one] = run([seen]);
    const [two] = run([confirmed]);
    expect(one?.key).toBe(expectedKey('actionable', ID_A, TODAY, ['"first_seen"']));
    expect(two?.key).toBe(
      expectedKey('actionable', ID_A, TODAY, ['["status","lead_only","confirmed"]']),
    );
    expect(one?.key).not.toBe(two?.key);
  });

  it('an actionable key also names the day’s entries for date, time and place', () => {
    const event = open('a1', {
      changeHistory: [
        change(TODAY, 'status', 'probable', 'confirmed'),
        moveOn(TODAY),
        change(TODAY, 'title', 'Quay walk', 'Quay lantern walk'),
      ],
    });
    const [alert] = run([event]);
    const changes = [
      '["status","probable","confirmed"]',
      '["venue","Lantern Hall","North Pier shelter"]',
    ];
    expect(alert?.key).toBe(expectedKey('actionable', ID_A, TODAY, changes));
  });

  it('a cancelled key names the day’s status entries only', () => {
    const event = closed('b2', {
      status: 'cancelled',
      changeHistory: [change(TODAY, 'status', 'confirmed', 'cancelled'), moveOn(TODAY)],
    });
    const [alert] = run([event]);
    const changes = ['["status","confirmed","cancelled"]'];
    expect(alert?.key).toBe(expectedKey('cancelled', ID_B, TODAY, changes));
  });

  it('a value that is not text is null in the key', () => {
    const event = withRaw(closed('d4'), {
      changeHistory: [{ on: TODAY, field: 'venue', from: 4, to: 'North Pier shelter' }],
    });
    const [alert] = run([event]);
    const changes = ['["venue",null,"North Pier shelter"]'];
    expect(alert?.key).toBe(expectedKey('moved', eventIdOf('d4'), TODAY, changes));
  });

  it('the order of the entries does not change the key or the body', () => {
    const entries = [
      change(TODAY, 'status', 'probable', 'confirmed'),
      moveOn(TODAY),
      moveOn(TODAY, 0),
      change(TODAY, 'city', null, 'Saltmarsh'),
    ];
    const forward = run([open('a1', { changeHistory: entries })]);
    const backward = run([open('a1', { changeHistory: [...entries].reverse() })]);
    expect(backward).toEqual(forward);
    expect(forward).toHaveLength(1);
  });

  it('alertKey sorts the changes it is given and keeps repeats', () => {
    const venue = '["venue","Lantern Hall","North Pier shelter"]';
    const date = '["date","2026-03-20","2026-03-21"]';
    const once = keyOf('moved', ID_A, TODAY, [venue]);
    const twice = keyOf('moved', ID_A, TODAY, [venue, venue]);
    expect(twice).not.toBe(once);
    expect(twice).toBe(expectedKey('moved', ID_A, TODAY, [venue, venue]));
    expect(keyOf('moved', ID_A, TODAY, [venue, date])).toBe(
      keyOf('moved', ID_A, TODAY, [date, venue]),
    );
    expect(keyOf('moved', ID_A, TODAY, [venue, date, venue])).toBe(
      expectedKey('moved', ID_A, TODAY, [date, venue, venue]),
    );
    expect(keyOf('moved', ID_A, TODAY, [date, venue, venue])).not.toBe(
      keyOf('moved', ID_A, TODAY, [date, date, venue]),
    );
  });

  it('a repeated entry in the history counts again in the key', () => {
    const once = closed('d4', { changeHistory: [moveOn(TODAY)] });
    const twice = closed('d4', { changeHistory: [moveOn(TODAY), moveOn(TODAY)] });
    const [one] = run([once]);
    const [two] = run([twice]);
    const venue = '["venue","Lantern Hall","North Pier shelter"]';
    expect(one?.key).toBe(expectedKey('moved', once.id, TODAY, [venue]));
    expect(two?.key).toBe(expectedKey('moved', once.id, TODAY, [venue, venue]));
    expect(one?.key).not.toBe(two?.key);
  });

  it('venue A to B, back to A, to B again on one day (real functions): three keys', () => {
    const story = begin('d4', OPEN_FACTS, EARLIER, { authority: 'subject_first_party' });
    const first = amend(story, { venue: 'North Pier shelter' }, TODAY);
    const second = amend(first, { venue: 'Lantern Hall' }, TODAY);
    const third = amend(second, { venue: 'North Pier shelter' }, TODAY);
    const runs = [first, second, third].map((step) => run([step.event], step.evidence));
    for (const alerts of runs) expect(triples(alerts)).toEqual([['moved', story.event.id, TODAY]]);
    const keys = runs.map((alerts) => alerts[0]?.key);
    expect(new Set(keys).size).toBe(3);
    const there = '["venue","Lantern Hall","North Pier shelter"]';
    const back = '["venue","North Pier shelter","Lantern Hall"]';
    expect(keys[2]).toBe(expectedKey('moved', story.event.id, TODAY, [back, there, there]));
    const body = runs[2]?.[0]?.body ?? '';
    expect(body).toBe(expectedBodyFor('moved', third.event, TODAY, third.evidence));
    const head = `- **${TODAY}** · `;
    expect(body.split('\n').filter((line) => line.startsWith(head))).toHaveLength(3);
  });

  it('a moved key holds no status entry that is not back on', () => {
    const venue = '["venue","Lantern Hall","North Pier shelter"]';
    const alone = closed('d4', { changeHistory: [moveOn(TODAY)] });
    const withConfirmed = closed('d4', {
      changeHistory: [moveOn(TODAY), change(TODAY, 'status', 'probable', 'confirmed')],
    });
    const [one] = run([alone]);
    const alerts = run([withConfirmed]);
    expect(triples(alerts)).toEqual([['moved', alone.id, TODAY]]);
    expect(one?.key).toBe(expectedKey('moved', alone.id, TODAY, [venue]));
    expect(alerts[0]?.key).toBe(one?.key);
    expect(alerts[0]?.body).not.toBe(one?.body);
  });

  it('a moved key holds a back-on status entry', () => {
    const venue = '["venue","Lantern Hall","North Pier shelter"]';
    const alone = closed('d4', { changeHistory: [moveOn(TODAY)] });
    const backOn = closed('d4', {
      changeHistory: [moveOn(TODAY), change(TODAY, 'status', 'postponed', 'confirmed')],
    });
    const [one] = run([alone]);
    const alerts = run([backOn]);
    expect(triples(alerts)).toEqual([['moved', alone.id, TODAY]]);
    const changes = ['["status","postponed","confirmed"]', venue];
    expect(alerts[0]?.key).toBe(expectedKey('moved', alone.id, TODAY, changes));
    expect(alerts[0]?.key).not.toBe(one?.key);
  });

  it('two runs on one day (real functions): a second change gives a new key and both lines', () => {
    const story = begin('d4', OPEN_FACTS, EARLIER, { authority: 'subject_first_party' });
    const first = amend(story, { venue: 'North Pier shelter' }, TODAY);
    const second = amend(first, { date: '2026-03-22' }, TODAY);
    const ones = run([first.event], first.evidence);
    const twos = run([second.event], second.evidence);
    expect(triples(ones)).toEqual([['moved', first.event.id, TODAY]]);
    expect(triples(twos)).toEqual([['moved', first.event.id, TODAY]]);
    const [one] = ones;
    const [two] = twos;
    expect(one?.key).not.toBe(two?.key);
    expect(two?.body).toBe(expectedBodyFor('moved', second.event, TODAY, second.evidence));
    const lines = (two?.body ?? '').split('\n');
    expect(lines.filter((line) => line.startsWith(`- **${TODAY}** · `))).toHaveLength(2);
    expect(two?.body).toContain('venue: ');
    expect(two?.body).toContain('date: ');
    expect(one?.body).not.toContain('date: ');
  });
});

// ---------------------------------------------------------------------------------------

describe('the title (criterion 7, rule 8)', () => {
  const DATES: ReadonlyArray<readonly [string | null, string]> = [
    ['2026-03-20', '2026-03-20'],
    ['2026-04', '2026-04, day unknown'],
    [null, 'date unknown'],
  ];

  /** An event of each kind, with this date. */
  const eventOf = (kind: Kind, date: string | null): EventRecord => {
    switch (kind) {
      case 'actionable':
        return open('a1', { date, firstSeen: TODAY });
      case 'cancelled':
      case 'postponed':
        return closed('b2', {
          date,
          status: kind,
          changeHistory: [change(TODAY, 'status', 'confirmed', kind)],
        });
      case 'moved':
        return closed('d4', { date, changeHistory: [moveOn(TODAY)] });
    }
  };

  for (const kind of KINDS) {
    for (const [date, written] of DATES) {
      it(`${kind}, date ${String(date)}: ${TITLE_WORDS[kind]}: ${written}`, () => {
        const alerts = run([eventOf(kind, date)]);
        expect(alerts.map((alert) => alert.title)).toEqual([`${TITLE_WORDS[kind]}: ${written}`]);
        expect(alerts[0]?.title.split(': ')[1]).toMatch(TITLE_DATE);
      });
    }
  }

  it('holds no text from the record’s title, venue or city', () => {
    const fields = {
      title: 'Quayside orchard gala',
      venue: 'Brindle pavilion',
      city: 'Fernhollow',
      organizer: 'Fernhollow growers circle',
    };
    const events = [
      open('a1', { ...fields, firstSeen: TODAY }),
      closed('b2', {
        ...fields,
        status: 'cancelled',
        changeHistory: [change(TODAY, 'status', 'confirmed', 'cancelled')],
      }),
      closed('c3', {
        ...fields,
        status: 'postponed',
        changeHistory: [change(TODAY, 'status', 'probable', 'postponed')],
      }),
      closed('d4', {
        ...fields,
        changeHistory: [change(TODAY, 'venue', 'Old mill', fields.venue)],
      }),
    ];
    const alerts = run(events);
    expect(alerts.map((alert) => alert.kind)).toEqual([
      'actionable',
      'cancelled',
      'postponed',
      'moved',
    ]);
    const texts = [...Object.values(fields), 'Old mill', 'Quayside', 'Brindle', 'Fernhollow'];
    for (const alert of alerts) {
      for (const text of texts) expect(alert.title, alert.kind).not.toContain(text);
      expect(alert.title).toMatch(/^(?:Open to attend|Cancelled|Postponed|Changed): /);
    }
  });
});

// ---------------------------------------------------------------------------------------

/** Evidence of the pinned events. */
const RA = linked('a1', '2026-03-12');
const RB = linked('b1', TODAY);
const RC = makeRecord('c1', YESTERDAY, { url: null });
const RD = linked('d1', TODAY);
const RE = linked('e1', '2026-03-04');
const NOT_GIVEN = 'ev-ff0000000000000000000000';

const PIN_OPEN = makeEvent('a1', {
  title: 'Harbor festival talk',
  date: '2026-03-20',
  startTime: '18:30',
  timeZone: 'Etc/UTC',
  venue: 'Lantern Hall',
  city: 'Harborvale',
  organizer: 'Harborvale Arts Trust',
  eventUrl: 'https://events.harborvale.example/festival-talk',
  registrationUrl: 'https://events.harborvale.example/festival-talk/register',
  eventClass: 'nonprofit_civic',
  accessClass: 'registration_required',
  registrationState: 'open',
  status: 'confirmed',
  score: 95,
  firstSeen: TODAY,
  createdFrom: RA.id,
  evidence: [RA.id, RB.id],
  changeHistory: [change(TODAY, 'status', 'lead_only', 'confirmed')],
});

const PIN_CANCELLED = makeEvent('b2', {
  title: 'Quay market opening',
  date: '2026-04',
  city: 'Saltmarsh',
  registrationUrl: 'https://tickets.saltmarsh.example/quay-market?seat=a&tier=2',
  accessClass: 'ticketed',
  registrationState: 'sold_out',
  status: 'cancelled',
  score: 95,
  firstSeen: '2026-03-02',
  createdFrom: RC.id,
  evidence: [RC.id],
  changeHistory: [
    change('2026-03-05', 'status', 'probable', 'confirmed'),
    change(YESTERDAY, 'title', 'Quay market', 'Quay market opening'),
    change(YESTERDAY, 'status', 'confirmed', 'cancelled'),
  ],
});

const PIN_POSTPONED = makeEvent('c3', {
  title: 'Lantern walk along the quay',
  date: null,
  status: 'postponed',
  score: 90,
  accessClass: 'livestream_only',
  registrationState: 'not_applicable',
  livestreamUrl: 'https://stream.brackenmoor.example/lantern',
  firstSeen: '2026-03-03',
  createdFrom: RD.id,
  evidence: [RD.id, NOT_GIVEN],
  changeHistory: [change(TODAY, 'status', 'probable', 'postponed')],
});

const PIN_MOVED = makeEvent('d4', {
  title: 'Spring social',
  date: '2026-03-21',
  startTime: '19:00',
  timeZone: 'Etc/GMT-3',
  venue: 'North Pier shelter',
  city: 'Brackenmoor',
  eventUrl: 'https://club.brackenmoor.example/spring',
  status: 'probable',
  score: 72,
  accessClass: 'press_only',
  registrationState: 'not_applicable',
  firstSeen: '2026-03-04',
  createdFrom: RE.id,
  evidence: [RE.id],
  changeHistory: [
    change('2026-03-04', 'status', 'lead_only', 'probable'),
    change(TODAY, 'venue', 'Lantern Hall', 'North Pier shelter'),
    change(TODAY, 'date', '2026-03-20', '2026-03-21'),
    change(TODAY, 'city', null, 'Brackenmoor'),
  ],
});

/** First seen today with no history: an actionable body without change lines. */
const PIN_FRESH = makeEvent('a5', {
  title: 'Quay lantern walk',
  date: '2026-03-28',
  status: 'probable',
  score: 72,
  accessClass: 'open_in_person',
  registrationState: 'not_applicable',
  firstSeen: TODAY,
  createdFrom: RB.id,
  evidence: [RB.id],
});

const PIN_EVIDENCE: ReadonlyArray<Evidence> = [RE, RD, RC, RB, RA];

/** Kind, event, day, title, fixture, and the changes of rule 7, written out by hand. */
type PinnedRow = readonly [Kind, EventRecord, string, string, string, ReadonlyArray<string>];

const PINNED: ReadonlyArray<PinnedRow> = [
  [
    'actionable',
    PIN_OPEN,
    TODAY,
    'Open to attend: 2026-03-20',
    'actionable.txt',
    ['"first_seen"', '["status","lead_only","confirmed"]'],
  ],
  [
    'actionable',
    PIN_FRESH,
    TODAY,
    'Open to attend: 2026-03-28',
    'actionable-first-seen.txt',
    ['"first_seen"'],
  ],
  [
    'cancelled',
    PIN_CANCELLED,
    YESTERDAY,
    'Cancelled: 2026-04, day unknown',
    'cancelled.txt',
    ['["status","confirmed","cancelled"]'],
  ],
  [
    'postponed',
    PIN_POSTPONED,
    TODAY,
    'Postponed: date unknown',
    'postponed.txt',
    ['["status","probable","postponed"]'],
  ],
  [
    'moved',
    PIN_MOVED,
    TODAY,
    'Changed: 2026-03-21',
    'moved.txt',
    [
      '["city",null,"Brackenmoor"]',
      '["date","2026-03-20","2026-03-21"]',
      '["venue","Lantern Hall","North Pier shelter"]',
    ],
  ],
];

describe('the body (criterion 8, rule 9)', () => {
  for (const [kind, event, day, title, file, written] of PINNED) {
    describe(file, () => {
      const expected = fixture(file);
      const key = expectedKey(kind, event.id, day, written);

      it('the changes written out are those of rule 7', () => {
        expect(changesFor(kind, event, day)).toEqual(written);
        expect(keyFor(kind, event, day)).toBe(key);
      });

      it('the fixture ends with one line feed, has no trailing spaces and no carriage return', () => {
        expect(expected.endsWith('\n')).toBe(true);
        expect(expected.endsWith('\n\n')).toBe(false);
        expect(expected).not.toMatch(/[ \t]$/m);
        expect(expected.includes('\r')).toBe(false);
      });

      it('the fixture is the first line, the dashboard’s block and change lines, and the key', () => {
        const block = dashboardBlock(event, PIN_EVIDENCE);
        const changes = dashboardChangeLines(event, day);
        expect(changes.length > 0).toBe(event !== PIN_FRESH);
        expect(expected).toBe(bodyOf(kind, block, changes, key));
        expect(expected.split('\n')[0]).toBe(FIRST_LINE[kind]);
        expect(expected.trimEnd().split('\n').at(-1)).toBe(keyLine(key));
      });

      it('the alert equals the fixture byte for byte, with its title, day and key', () => {
        const alerts = run([event], PIN_EVIDENCE);
        expect(alerts).toEqual([
          {
            key,
            kind,
            eventId: event.id,
            day,
            title,
            body: expected,
          },
        ]);
      });
    });
  }

  it('the five together: the same alerts, in the order of rule 11, whatever the input order', () => {
    const events = PINNED.map(([, event]) => event);
    const alerts = run(events, PIN_EVIDENCE);
    expect(triples(alerts)).toEqual([
      ['cancelled', PIN_CANCELLED.id, YESTERDAY],
      ['actionable', PIN_OPEN.id, TODAY],
      ['actionable', PIN_FRESH.id, TODAY],
      ['postponed', PIN_POSTPONED.id, TODAY],
      ['moved', PIN_MOVED.id, TODAY],
    ]);
    const byId = new Map(PINNED.map(([, event, , , file]) => [event.id, fixture(file)]));
    for (const alert of alerts) expect(alert.body).toBe(byId.get(alert.eventId));
    expect(run([...events].reverse(), [...PIN_EVIDENCE].reverse())).toEqual(alerts);
  });

  it('a body for a day with no history entry has no change lines and no blank line for them', () => {
    const [alert] = run([PIN_FRESH], PIN_EVIDENCE);
    const parts = (alert?.body ?? '').split('\n\n');
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe(FIRST_LINE.actionable);
    expect(parts[2]).toBe(`${keyLine(keyFor('actionable', PIN_FRESH, TODAY))}\n`);
  });

  it('a body uses only the given evidence, as the dashboard does', () => {
    const [alert] = run([PIN_OPEN], [RB]);
    expect(alert?.body).toBe(expectedBodyFor('actionable', PIN_OPEN, TODAY, [RB]));
    expect(alert?.body).toContain(
      '  - Evidence: [source](https://notes.harborvale.example/b1) and 1 more',
    );
  });

  it('an actionable body has every change line of its day, title changes included', () => {
    const event = open('a1', {
      changeHistory: [
        change(TODAY, 'status', 'lead_only', 'confirmed'),
        moveOn(TODAY),
        change(TODAY, 'title', 'Quay walk', 'Quay lantern walk'),
        change(TWO_BEFORE, 'city', null, 'Kell'),
      ],
    });
    const alerts = run([event]);
    expect(triples(alerts)).toEqual([['actionable', event.id, TODAY]]);
    const [alert] = alerts;
    expect(alert?.body).toBe(expectedBodyFor('actionable', event, TODAY, []));
    const lines = dashboardChangeLines(event, TODAY);
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(alert?.body).toContain(`${line}\n`);
    expect(alert?.body).not.toContain('Kell');
  });

  it('an actionable body on a first-seen day with a title change only has that line', () => {
    const event = open('a1', {
      firstSeen: TODAY,
      changeHistory: [change(TODAY, 'title', 'Quay walk', 'Quay lantern walk')],
    });
    const [alert] = run([event]);
    expect(alert?.key).toBe(expectedKey('actionable', event.id, TODAY, ['"first_seen"']));
    expect(alert?.body).toBe(expectedBodyFor('actionable', event, TODAY, []));
    expect(alert?.body.split('\n\n')).toHaveLength(4);
  });

  it('a moved body holds the change lines of its own day only', () => {
    const event = closed('d4', {
      changeHistory: [
        moveOn(YESTERDAY, 0),
        moveOn(TODAY),
        change(TWO_BEFORE, 'city', null, 'Kell'),
      ],
    });
    const alerts = run([event]);
    expect(triples(alerts)).toEqual([
      ['moved', event.id, YESTERDAY],
      ['moved', event.id, TODAY],
    ]);
    const [first, second] = alerts;
    expect(first?.body).toBe(expectedBodyFor('moved', event, YESTERDAY, []));
    expect(second?.body).toBe(expectedBodyFor('moved', event, TODAY, []));
    expect(first?.body).toContain('date:');
    expect(first?.body).not.toContain('venue:');
    expect(second?.body).toContain('venue:');
    expect(second?.body).not.toContain('date:');
    for (const alert of alerts) expect(alert.body).not.toContain('Kell');
  });
});

// ---------------------------------------------------------------------------------------

describe('order (rule 11)', () => {
  it('by day, then kind, then event id, whatever the input order', () => {
    const events = [
      closed('f6', { changeHistory: [moveOn(YESTERDAY)] }),
      open('e5', { firstSeen: TODAY }),
      closed('d4', {
        status: 'postponed',
        changeHistory: [change(TODAY, 'status', 'confirmed', 'postponed')],
      }),
      closed('c3', { changeHistory: [moveOn(TODAY)] }),
      closed('b2', {
        status: 'cancelled',
        changeHistory: [change(TODAY, 'status', 'probable', 'cancelled')],
      }),
      open('a1', { firstSeen: TODAY }),
      open('a0', { firstSeen: YESTERDAY }),
    ];
    const expected: ReadonlyArray<Triple> = [
      ['actionable', eventIdOf('a0'), YESTERDAY],
      ['moved', eventIdOf('f6'), YESTERDAY],
      ['actionable', eventIdOf('a1'), TODAY],
      ['actionable', eventIdOf('e5'), TODAY],
      ['cancelled', eventIdOf('b2'), TODAY],
      ['postponed', eventIdOf('d4'), TODAY],
      ['moved', eventIdOf('c3'), TODAY],
    ];
    expect(triplesOf(events)).toEqual(expected);
    expect(triplesOf([...events].reverse())).toEqual(expected);
    expect(run([...events].reverse())).toEqual(run(events));
  });

  it('no events give no alerts', () => {
    expect(run([])).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------

describe('records that are not well formed (criterion 10, rules 10 and 12)', () => {
  /** alertsFor must not throw; its result is returned. */
  const quiet = (
    events: ReadonlyArray<EventRecord>,
    evidence: ReadonlyArray<Evidence> = [],
    today: string = TODAY,
  ): ReadonlyArray<AlertShape> => {
    let out: ReadonlyArray<AlertShape> = [];
    expect(() => {
      out = run(events, evidence, today);
    }).not.toThrow();
    for (const alert of out) {
      expect([TODAY, YESTERDAY]).toContain(alert.day);
      expect(alert.key).toMatch(ALERT_KEY);
    }
    return out;
  };

  const ALERTING = open('a1', { firstSeen: TODAY });
  const OTHER = closed('d4', { changeHistory: [moveOn(TODAY)] });

  const badIds: ReadonlyArray<unknown> = [
    'evt-ABCDEF000000000000000000',
    'evt-123',
    'ev-a10000000000000000000000',
    'evt-a10000000000000000000000 ',
    ' evt-a10000000000000000000000',
    'evt-a1000000000000000000000g',
    '',
    12,
    null,
  ];
  for (const id of badIds) {
    it(`an id of ${JSON.stringify(id)} gives no alert; the other event still does`, () => {
      const alerts = quiet([withRaw(ALERTING, { id }), OTHER]);
      expect(triples(alerts)).toEqual([['moved', OTHER.id, TODAY]]);
      if (typeof id === 'string' && id !== '') {
        for (const alert of alerts) expect(alert.body).not.toContain(id);
      }
    });
  }

  const badStatuses: ReadonlyArray<unknown> = ['Confirmed', 'confirmed ', 'rumour', '', 42, null];
  for (const status of badStatuses) {
    it(`a status of ${JSON.stringify(status)} gives no alert`, () => {
      const cancelled = closed('b2', {
        changeHistory: [change(TODAY, 'status', 'confirmed', 'cancelled')],
      });
      const events = [
        withRaw(ALERTING, { status }),
        withRaw(cancelled, { status }),
        withRaw(OTHER, { status, id: eventIdOf('d5') }),
      ];
      expect(quiet(events)).toEqual([]);
    });
  }

  const badAccess: ReadonlyArray<unknown> = ['vip', 'Open_in_person', '', 7, null];
  for (const accessClass of badAccess) {
    it(`an access class of ${JSON.stringify(accessClass)} is not actionable`, () => {
      expect(quiet([withRaw(ALERTING, { accessClass })])).toEqual([]);
    });
  }

  const badRegistration: ReadonlyArray<unknown> = ['maybe', 'Sold_out', '', 3, null];
  for (const registrationState of badRegistration) {
    it(`a registration state of ${JSON.stringify(registrationState)} does not throw`, () => {
      quiet([withRaw(ALERTING, { accessClass: 'ticketed', registrationState })]);
    });
  }

  const badFirstSeen: ReadonlyArray<unknown> = ['2026-3-14', '14/03/2026', '', 20260314, null];
  for (const firstSeen of badFirstSeen) {
    it(`a first-seen day of ${JSON.stringify(firstSeen)} does not count as today`, () => {
      expect(quiet([withRaw(ALERTING, { firstSeen })])).toEqual([]);
    });
  }

  const badDates: ReadonlyArray<unknown> = [
    '2026-02-30',
    '2026-13',
    '2026-3-20',
    'soon',
    '',
    20260320,
  ];
  for (const date of badDates) {
    it(`an event date of ${JSON.stringify(date)} is written date unknown in the title`, () => {
      const alerts = quiet([withRaw(ALERTING, { date })]);
      expect(alerts.map((alert) => alert.title)).toEqual(['Open to attend: date unknown']);
    });
  }

  it('history entries with a malformed day, field or value give no alert', () => {
    const entries = [
      { on: '2026-3-14', field: 'status', from: 'confirmed', to: 'cancelled' },
      { on: '14/03/2026', field: 'venue', from: 'a', to: 'b' },
      { on: TODAY, field: 'Status', from: 'confirmed', to: 'cancelled' },
      { on: TODAY, field: 'colour', from: 'red', to: 'blue' },
      { on: TODAY, field: 'status', from: 4, to: 'cancelled' },
      { on: TODAY, field: 'status', from: ['confirmed'], to: 'cancelled' },
      { on: 20260314, field: 'status', from: 'confirmed', to: 'cancelled' },
    ];
    for (const [index, entry] of entries.entries()) {
      const event = withRaw(closed('b2', { status: 'cancelled' }), { changeHistory: [entry] });
      expect(quiet([event]), `entry ${String(index)}`).toEqual([]);
    }
  });

  it('lists that are not lists, and entries that are not objects, do not throw', () => {
    const odd: ReadonlyArray<Readonly<Record<string, unknown>>> = [
      { changeHistory: 'status' },
      { changeHistory: null },
      { changeHistory: { 0: change(TODAY, 'venue', 'a', 'b') } },
      { changeHistory: [null, 7, 'venue', [TODAY]] },
      { evidence: 'ev-a10000000000000000000000' },
      { evidence: null },
      { evidence: [null, 4] },
      { possibleDuplicateOf: 'evt-b20000000000000000000000' },
      { mergedIds: null },
    ];
    for (const fields of odd) {
      quiet([withRaw(ALERTING, fields), withRaw(OTHER, fields)], [RA]);
    }
  });

  it('evidence records that are not well formed do not throw', () => {
    const odd = [
      { ...RA, url: 42 },
      { ...RB, firstSeen: null },
      { ...RD, id: 7 },
    ] as unknown as ReadonlyArray<Evidence>;
    const event = withRaw(ALERTING, { evidence: [RA.id, RB.id, RD.id] });
    quiet([event], odd);
  });

  const NOT_RECORDS: ReadonlyArray<unknown> = [
    null,
    undefined,
    'evt-a90000000000000000000000',
    7,
    [],
  ];

  it('a null or a non-record in the events list gives no alert for that entry', () => {
    const events = [...NOT_RECORDS, ALERTING, null] as unknown as ReadonlyArray<EventRecord>;
    expect(triples(quiet(events, [RA]))).toEqual([['actionable', ALERTING.id, TODAY]]);
  });

  it('a null or a non-record in the evidence list does not throw', () => {
    const event = withRaw(ALERTING, { evidence: [RA.id, RB.id] });
    const evidence = [...NOT_RECORDS, RA, null, RB] as unknown as ReadonlyArray<Evidence>;
    expect(triples(quiet([event, OTHER], evidence))).toEqual([
      ['actionable', ALERTING.id, TODAY],
      ['moved', OTHER.id, TODAY],
    ]);
  });

  it('a record with fields missing does not throw and gives no alert', () => {
    const bare = { id: eventIdOf('a9') } as unknown as EventRecord;
    expect(quiet([bare, {} as unknown as EventRecord])).toEqual([]);
  });

  const badToday: ReadonlyArray<unknown> = [
    '2026-02-30',
    '2026-3-14',
    '2026-03-14T00:00:00.000Z',
    ' 2026-03-14',
    '',
    20260314,
    null,
  ];
  for (const today of badToday) {
    it(`a today of ${JSON.stringify(today)} gives no alerts (rule 12)`, () => {
      const events = [ALERTING, OTHER, PIN_CANCELLED];
      expect(quiet(events, [], today as string)).toEqual([]);
    });
  }
});

// ---------------------------------------------------------------------------------------

describe('pure: no clock, no environment (criterion 12, rule 12)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('the same input under another system clock and TZ gives the same bytes', () => {
    const events = PINNED.map(([, event]) => event);
    const expected = JSON.stringify(run(events, PIN_EVIDENCE));
    const zone = process.env['TZ'];
    try {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2031-07-04T23:59:30.000Z'));
      process.env['TZ'] = 'Etc/GMT+11';
      expect(JSON.stringify(run(events, PIN_EVIDENCE))).toBe(expected);
      process.env['TZ'] = 'Etc/GMT-14';
      vi.setSystemTime(new Date('2019-01-01T00:00:01.000Z'));
      expect(JSON.stringify(run(events, PIN_EVIDENCE))).toBe(expected);
      vi.setSystemTime(new Date(`${TODAY}T23:59:59.999Z`));
      expect(JSON.stringify(run(events, PIN_EVIDENCE))).toBe(expected);
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });

  it('the same input twice gives the same bytes', () => {
    const events = PINNED.map(([, event]) => event);
    expect(JSON.stringify(run(events, PIN_EVIDENCE))).toBe(
      JSON.stringify(run(events, PIN_EVIDENCE)),
    );
  });
});
