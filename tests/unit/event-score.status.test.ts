// Criteria 5 to 7 of docs/decisions/0020: statusFor (rules 6 to 9), rescore (rule 10) and
// isActionable (rule 11), with rule 12 (C02) and rule 13 (C13). Every expected status is
// worked out by hand. The seeded properties are in tests/property/event-score.property.test.ts.
// Every value is invented; hosts are under .example.
import { afterEach, describe, expect, it, vi } from '@effect/vitest';

import {
  isActionable,
  rescore,
  statusFor,
  type ScoreContext,
  type ScoredItem,
} from '../../src/domain/event-score.js';
import {
  encodeEventsFile,
  type AccessClass,
  type AttendanceStatus,
  type EventChange,
  type EventRecord,
  type RegistrationState,
} from '../../src/domain/events.js';
import { decodeEventsSuccess, historySet } from '../support/event-checks.js';
import {
  CONTEXT,
  distinctItem,
  eventFor,
  evId,
  FIRST_PARTY,
  LATER_DAY,
  permit,
  report,
  statusChange,
  TODAY,
} from '../support/score-checks.js';
import { asUnknown, deepFreeze } from '../support/state-checks.js';

const status = (
  score: number,
  items: ReadonlyArray<ScoredItem>,
  date: string | null = LATER_DAY,
  today: string = TODAY,
): AttendanceStatus => statusFor(deepFreeze({ score, items: [...items], date, today }));

/** An instant on a day of December 2026, at 09:00 UTC unless a time is given. */
const at = (day: string, time = '09:00'): string => `2026-12-${day}T${time}:00.000Z`;

const wire = (n: number, overrides: Partial<ScoredItem> = {}): ScoredItem =>
  distinctItem(n, { authority: 'wire', ...overrides });

const firstParty = (n: number, overrides: Partial<ScoredItem> = {}): ScoredItem =>
  distinctItem(n, { authority: 'subject_first_party', ...overrides });

// ---------------------------------------------------------------------------------------

describe('statusFor: the thresholds of rule 7 (criterion 5)', () => {
  const ROWS: ReadonlyArray<readonly [number, AttendanceStatus]> = [
    [0, 'lead_only'],
    [59, 'lead_only'],
    [60, 'probable'],
    [84, 'probable'],
    [85, 'confirmed'],
    [100, 'confirmed'],
  ];
  for (const [score, expected] of ROWS) {
    it(`${String(score)} is ${expected}`, () => {
      expect(status(score, [wire(1)])).toBe(expected);
      expect(status(score, [wire(1), report(2), firstParty(3)])).toBe(expected);
    });
  }

  it('an unknown date changes no threshold', () => {
    for (const [score, expected] of ROWS) {
      expect(status(score, [wire(1)], null)).toBe(expected);
    }
  });
});

describe('statusFor: a first-party notice wins, rule 8 (criterion 5)', () => {
  for (const authority of FIRST_PARTY) {
    for (const notice of ['cancelled', 'postponed'] as const) {
      it(`a ${notice} notice from ${authority} gives ${notice}`, () => {
        const items = [wire(1), distinctItem(2, { authority, notice })];
        expect(status(95, items)).toBe(notice);
        expect(status(30, items)).toBe(notice);
      });
    }
  }

  for (const authority of ['wire', 'major_news', 'secondary'] as const) {
    it(`a notice from ${authority}, not first party, is ignored`, () => {
      const items = [
        firstParty(1, { publishedAt: at('01') }),
        distinctItem(2, { authority, notice: 'cancelled', publishedAt: at('05') }),
        distinctItem(3, { authority, notice: 'postponed', publishedAt: at('05') }),
      ];
      expect(status(95, items)).toBe('confirmed');
      expect(status(70, items)).toBe('probable');
      expect(status(70, items.slice(1))).toBe('probable');
    });
  }

  it('a notice on a permit is ignored, and permits alone stay lead_only', () => {
    expect(status(75, [wire(1), permit(2, { notice: 'cancelled' })])).toBe('probable');
    expect(status(20, [permit(1, { notice: 'postponed' })])).toBe('lead_only');
  });

  it('a later first-party entry without a notice reopens the event', () => {
    const items = [
      firstParty(1, { notice: 'cancelled', publishedAt: at('01') }),
      distinctItem(2, { authority: 'organizer_first_party', publishedAt: at('03') }),
    ];
    expect(status(95, items)).toBe('confirmed');
    expect(status(65, items)).toBe('probable');
  });

  it('an earlier first-party entry without a notice does not reopen it', () => {
    const office = { authority: 'official_office', notice: 'postponed' } as const;
    const items = [
      firstParty(1, { publishedAt: at('01') }),
      distinctItem(2, { ...office, publishedAt: at('03') }),
    ];
    expect(status(100, items)).toBe('postponed');
  });

  it('the latest notice decides between two notices', () => {
    const items = [
      firstParty(1, { notice: 'cancelled', publishedAt: at('01') }),
      firstParty(2, { notice: 'postponed', publishedAt: at('02') }),
    ];
    expect(status(95, items)).toBe('postponed');
  });

  it('a later entry that is not first party does not reopen it', () => {
    const items = [
      firstParty(1, { notice: 'cancelled', publishedAt: at('01') }),
      wire(2, { publishedAt: at('04') }),
      report(3, { publishedAt: at('05') }),
    ];
    expect(status(95, items)).toBe('cancelled');
  });

  it('latest by publication instant, not by first-seen day', () => {
    // 1 was seen later but published earlier than 2.
    const items = [
      firstParty(1, { notice: 'cancelled', publishedAt: at('01'), firstSeen: '2026-12-05' }),
      firstParty(2, { publishedAt: at('02'), firstSeen: '2026-12-02' }),
    ];
    expect(status(95, items)).toBe('confirmed');
  });

  it('latest by instant within one day', () => {
    const items = [
      firstParty(1, { publishedAt: at('02', '08:00') }),
      firstParty(2, { notice: 'postponed', publishedAt: at('02', '17:30') }),
    ];
    expect(status(95, items)).toBe('postponed');
    const swapped = [
      firstParty(1, { notice: 'postponed', publishedAt: at('02', '08:00') }),
      firstParty(2, { publishedAt: at('02', '17:30') }),
    ];
    expect(status(95, swapped)).toBe('confirmed');
  });

  // The margins below are more than 14 hours, so the result is the same in every zone.
  it('without an instant, the first-seen day counts: after an earlier instant', () => {
    const items = [
      firstParty(1, { publishedAt: at('02', '06:00') }),
      firstParty(2, { notice: 'cancelled', publishedAt: null, firstSeen: '2026-12-03' }),
    ];
    expect(status(95, items)).toBe('cancelled');
  });

  it('without an instant, the first-seen day counts: before a later instant', () => {
    const items = [
      firstParty(1, { publishedAt: at('03', '18:00') }),
      firstParty(2, { notice: 'cancelled', publishedAt: null, firstSeen: '2026-12-03' }),
    ];
    expect(status(95, items)).toBe('confirmed');
  });

  it('two entries without an instant: the later first-seen day', () => {
    const items = [
      firstParty(1, { notice: 'postponed', publishedAt: null, firstSeen: '2026-12-04' }),
      firstParty(2, { publishedAt: null, firstSeen: '2026-12-02' }),
    ];
    expect(status(95, items)).toBe('postponed');
  });

  it('on a tie of instants, the entry whose evidence id sorts last is the latest', () => {
    const low = firstParty(1, { id: evId(0x10), publishedAt: at('02') });
    const high = firstParty(2, { id: evId(0x20), publishedAt: at('02'), notice: 'cancelled' });
    expect(status(95, [low, high])).toBe('cancelled');
    expect(status(95, [high, low])).toBe('cancelled');
    const reopened: ScoredItem[] = [
      { ...low, notice: 'cancelled' },
      { ...high, notice: null },
    ];
    expect(status(95, reopened)).toBe('confirmed');
  });

  it('on a tie of first-seen days, the later evidence id is the latest', () => {
    const day = { publishedAt: null, firstSeen: '2026-12-02' };
    const days = [
      firstParty(1, { id: evId(0x10), ...day }),
      firstParty(2, { id: evId(0x20), ...day, notice: 'postponed' }),
    ];
    expect(status(95, days)).toBe('postponed');
    expect(status(95, [...days].reverse())).toBe('postponed');
  });

  it('does not depend on the order of the entries', () => {
    const items = [
      firstParty(1, { notice: 'cancelled', publishedAt: at('01') }),
      firstParty(2, { publishedAt: null, firstSeen: '2026-12-03' }),
      wire(3, { publishedAt: at('06') }),
      firstParty(4, { notice: 'postponed', publishedAt: at('02') }),
    ];
    const expected = status(95, items);
    expect(expected).toBe('confirmed');
    expect(status(95, [...items].reverse())).toBe(expected);
    const rotated = [...items.slice(2), ...items.slice(0, 2)];
    expect(status(95, rotated)).toBe(expected);
  });
});

describe('statusFor: only a plain entry reopens an event (rule 8, added after the review)', () => {
  const plain = firstParty(1, { publishedAt: at('01') });
  const cancelled = firstParty(2, { notice: 'cancelled', publishedAt: at('02') });

  for (const wording of ['hypothetical', 'hedged'] as const) {
    it(`a later ${wording} entry without a notice does not reopen it`, () => {
      const third = firstParty(3, { wording, publishedAt: at('03') });
      expect(status(95, [plain, cancelled, third])).toBe('cancelled');
      expect(status(95, [third, cancelled, plain])).toBe('cancelled');
    });
  }

  it('a later plain entry without a notice still reopens it', () => {
    const third = firstParty(3, { wording: 'hypothetical', publishedAt: at('03') });
    const fourth = firstParty(4, { publishedAt: at('04') });
    expect(status(95, [plain, cancelled, third, fourth])).toBe('confirmed');
  });

  it('a later non-plain entry does not hide a notice, whatever its own day', () => {
    const items = [
      firstParty(1, { notice: 'postponed', publishedAt: null, firstSeen: '2026-12-02' }),
      distinctItem(2, { authority: 'official_office', wording: 'hedged', publishedAt: at('05') }),
    ];
    expect(status(100, items)).toBe('postponed');
  });

  for (const wording of ['hedged', 'hypothetical'] as const) {
    it(`a ${wording} entry that carries a notice still counts as a notice`, () => {
      const notice = firstParty(3, { wording, notice: 'postponed', publishedAt: at('03') });
      expect(status(95, [plain, notice])).toBe('postponed');
      expect(status(95, [plain, cancelled, notice])).toBe('postponed');
      const after = firstParty(4, { publishedAt: at('04') });
      expect(status(95, [plain, notice, after])).toBe('confirmed');
    });
  }
});

describe('statusFor with no entries (added after the review)', () => {
  it('is lead_only whatever the score', () => {
    for (const score of [0, 59, 60, 84, 85, 100]) {
      expect(status(score, [])).toBe('lead_only');
      expect(status(score, [], null)).toBe('lead_only');
    }
  });

  it('is past when the date has passed', () => {
    expect(status(100, [], '2026-12-06')).toBe('past');
    expect(status(0, [], '2026-11')).toBe('past');
  });
});

describe('statusFor: past, rule 9 (criterion 5)', () => {
  // [name, date, today, past]
  const ROWS: ReadonlyArray<readonly [string, string | null, string, boolean]> = [
    ['a day before today', '2026-12-06', '2026-12-07', true],
    ['a day long before today', '2025-03-14', '2026-12-07', true],
    ['today itself', '2026-12-07', '2026-12-07', false],
    ['a day after today', '2026-12-08', '2026-12-07', false],
    ['a month before today’s month', '2026-11', '2026-12-07', true],
    ['the month that holds today', '2026-12', '2026-12-07', false],
    ['the month whose last day is today', '2026-12', '2026-12-31', false],
    ['the month that ended yesterday', '2026-12', '2027-01-01', true],
    ['a February that ended yesterday', '2027-02', '2027-03-01', true],
    ['a February on its last day', '2027-02', '2027-02-28', false],
    ['a month after today', '2027-01', '2026-12-07', false],
    ['the last day of last year', '2026-12-31', '2027-01-01', true],
    ['an unknown date', null, '2026-12-07', false],
    ['an unknown date, far in the future', null, '2099-12-31', false],
  ];
  for (const [name, date, today, past] of ROWS) {
    it(`${name}: ${past ? 'past' : 'not past'}`, () => {
      const result = status(95, [wire(1)], date, today);
      expect(result).toBe(past ? 'past' : 'confirmed');
    });
  }

  it('past wins over cancelled and postponed', () => {
    for (const notice of ['cancelled', 'postponed'] as const) {
      const items = [firstParty(1, { notice })];
      expect(status(95, items, '2026-12-06')).toBe('past');
      expect(status(95, items, '2026-11')).toBe('past');
      expect(status(95, items, LATER_DAY)).toBe(notice);
    }
  });

  it('past wins over every status the score gives', () => {
    for (const score of [0, 59, 60, 84, 85, 100]) {
      expect(status(score, [wire(1)], '2026-12-06')).toBe('past');
    }
  });

  it('past wins over the permit rule', () => {
    // Rule 9 says past wins over every other status, lead_only of rule 6 included.
    expect(status(20, [permit(1)], '2026-12-06')).toBe('past');
  });

  it('an unknown date is never past, whatever the notice or score', () => {
    const cancelled = [firstParty(1, { notice: 'cancelled' })];
    expect(status(100, cancelled, null, '2099-12-31')).toBe('cancelled');
    expect(status(20, [permit(1)], null, '2099-12-31')).toBe('lead_only');
  });
});

// ---------------------------------------------------------------------------------------

const EARLIER: EventChange = { on: '2026-11-20', field: 'venue', from: null, to: 'Quay Hall' };

const RICH_FACTS = {
  title: 'Harbor festival talk',
  date: LATER_DAY,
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
} as const;

const run = (
  event: EventRecord,
  items: ReadonlyArray<ScoredItem>,
  context: ScoreContext = CONTEXT,
): EventRecord => rescore(deepFreeze(event), deepFreeze([...items]), deepFreeze(context));

/** The record with score, status and history set back to the given record's. */
const rest = (result: EventRecord, before: EventRecord): EventRecord => ({
  ...result,
  score: before.score,
  status: before.status,
  changeHistory: before.changeHistory,
});

const storable = (event: EventRecord): void => {
  const text = encodeEventsFile([event]);
  const decoded = decodeEventsSuccess(JSON.parse(text));
  expect(decoded).toEqual([event]);
  expect(encodeEventsFile(decoded)).toBe(text);
};

type Stored = Pick<EventRecord, 'status' | 'score'>;

const stored = (status: AttendanceStatus, score: number): Stored => ({ status, score });

describe('rescore, rule 10 (criterion 6)', () => {
  it('sets score and status, and records the change of status dated today', () => {
    const items = [wire(1)];
    const event = eventFor(items, { date: LATER_DAY });
    expect([event.status, event.score]).toEqual(['lead_only', 0]);
    const result = run(event, items);
    expect([result.status, result.score]).toEqual(['probable', 75]);
    expect(result.changeHistory).toEqual([statusChange(TODAY, 'lead_only', 'probable')]);
    expect(rest(result, event)).toEqual(event);
  });

  it('a change of score alone adds no history', () => {
    const items = [report(1), report(2)];
    const event = eventFor(items, { date: LATER_DAY }, stored('probable', 75));
    const result = run(event, items);
    expect([result.status, result.score]).toEqual(['probable', 70]);
    expect(result.changeHistory).toEqual([]);
    expect(rest(result, event)).toEqual(event);
  });

  it('keeps the earlier history and adds exactly one entry with field status', () => {
    const items = [firstParty(1)];
    const event = eventFor(items, RICH_FACTS, { changeHistory: [EARLIER] });
    const result = run(event, items);
    expect([result.status, result.score]).toEqual(['confirmed', 95]);
    const expected = [EARLIER, statusChange(TODAY, 'lead_only', 'confirmed')];
    expect(historySet(result.changeHistory)).toEqual(historySet(expected));
    expect(result.changeHistory).toHaveLength(2);
  });

  it('an up-to-date record comes back equal', () => {
    const items = [wire(1)];
    const event = eventFor(items, RICH_FACTS, { ...stored('probable', 75), changeHistory: [] });
    expect(run(event, items)).toEqual(event);
    const withHistory = eventFor(items, RICH_FACTS, {
      ...stored('probable', 75),
      changeHistory: [EARLIER],
    });
    expect(run(withHistory, items)).toEqual(withHistory);
  });

  it('is idempotent: rescoring the result changes nothing', () => {
    const cases: ReadonlyArray<ReadonlyArray<ScoredItem>> = [
      [],
      [wire(1)],
      [report(1), report(2)],
      [permit(1), permit(2)],
      [firstParty(1, { notice: 'postponed' }), wire(2)],
    ];
    for (const items of cases) {
      const once = deepFreeze(run(eventFor(items, RICH_FACTS), items));
      expect(run(once, items)).toEqual(once);
    }
  });

  it('changes nothing but score, status and history on a rich record', () => {
    const items = [firstParty(1), wire(2)];
    const event = deepFreeze({
      ...eventFor(items, RICH_FACTS, { ...stored('past', 12), changeHistory: [EARLIER] }),
      mergedIds: ['evt-5c6d7e8f9a0b1c2d3e4f5a6b'],
      possibleDuplicateOf: ['evt-9e8d7c6b5a4f3e2d1c0b9a87'],
    });
    const result = run(event, items);
    expect([result.status, result.score]).toEqual(['confirmed', 95]);
    expect(rest(result, event)).toEqual(event);
    expect(result.changeHistory).toHaveLength(2);
    expect(result.changeHistory).toContainEqual(statusChange(TODAY, 'past', 'confirmed'));
  });

  it('records a notice and then the reopening, one entry each', () => {
    const notice = firstParty(1, { notice: 'cancelled', publishedAt: at('01') });
    const reopen = firstParty(2, { publishedAt: at('03') });
    const start = eventFor([notice, reopen], { date: LATER_DAY }, stored('confirmed', 95));
    const cancelled = deepFreeze(run(start, [notice]));
    expect([cancelled.status, cancelled.score]).toEqual(['cancelled', 95]);
    const first = statusChange(TODAY, 'confirmed', 'cancelled');
    expect(cancelled.changeHistory).toEqual([first]);
    const later: ScoreContext = { today: '2026-12-09', officeEnds: null };
    const reopened = run(cancelled, [notice, reopen], later);
    expect([reopened.status, reopened.score]).toEqual(['confirmed', 95]);
    const second = statusChange('2026-12-09', 'cancelled', 'confirmed');
    expect(historySet(reopened.changeHistory)).toEqual(historySet([first, second]));
  });

  it('permits alone give lead_only, even on a record stored as confirmed (C03)', () => {
    const items = [permit(1), permit(2), permit(3)];
    const event = eventFor(items, { date: LATER_DAY }, stored('confirmed', 90));
    const result = run(event, items);
    expect([result.status, result.score]).toEqual(['lead_only', 20]);
    expect(result.changeHistory).toEqual([statusChange(TODAY, 'confirmed', 'lead_only')]);
  });

  it('a past date gives past', () => {
    const items = [wire(1)];
    const event = eventFor(items, { date: '2026-12-06' }, stored('probable', 75));
    const result = run(event, items);
    expect([result.status, result.score]).toEqual(['past', 75]);
    expect(result.changeHistory).toEqual([statusChange(TODAY, 'probable', 'past')]);
  });

  it('no items score 0 and leave a stored status for lead_only', () => {
    const event = eventFor([], { date: LATER_DAY }, stored('probable', 75));
    const result = run(event, []);
    expect([result.status, result.score]).toEqual(['lead_only', 0]);
    expect(result.changeHistory).toEqual([statusChange(TODAY, 'probable', 'lead_only')]);
  });

  it('uses the record’s own date for the office’s word and fills in no date (C02)', () => {
    const items = [distinctItem(1, { authority: 'official_office' })];
    const ends: ScoreContext = { today: TODAY, officeEnds: '2027-01-05' };
    const before = run(eventFor(items, { date: '2027-01-04' }), items, ends);
    expect([before.status, before.score]).toEqual(['confirmed', 100]);
    const unknown = eventFor(items);
    const result = run(unknown, items, ends);
    expect([result.status, result.score]).toEqual(['lead_only', 55]);
    expect(result.date).toBeNull();
    expect(rest(result, unknown)).toEqual(unknown);
    const month = run(eventFor(items, { date: '2027-01' }), items, ends);
    expect([month.status, month.score, month.date]).toEqual(['lead_only', 55, '2027-01']);
  });

  it('does not depend on the order of the entries', () => {
    // The hedged entry 3 is later but no notice and not plain, so the notice of 1 stands.
    const items = [
      firstParty(1, { notice: 'cancelled', publishedAt: at('01'), wording: 'hypothetical' }),
      report(2),
      firstParty(3, { publishedAt: at('02'), wording: 'hedged' }),
      permit(4),
    ];
    const event = eventFor(items, RICH_FACTS);
    const forward = run(event, items);
    expect([forward.status, forward.score]).toEqual(['cancelled', 70]);
    expect(run(event, [...items].reverse())).toEqual(forward);
  });

  it('a hedged first-party entry without a notice still counts toward the score', () => {
    const items = [report(1, { publishedAt: at('01') }), firstParty(2, { wording: 'hedged' })];
    const result = run(eventFor(items, { date: LATER_DAY }), items);
    expect([result.status, result.score]).toEqual(['probable', 70]);
  });

  it('the review’s case: a later hypothetical entry leaves the event cancelled', () => {
    const items = [
      firstParty(1, { publishedAt: at('01') }),
      firstParty(2, { notice: 'cancelled', publishedAt: at('02') }),
      firstParty(3, { wording: 'hypothetical', publishedAt: at('03') }),
    ];
    const event = eventFor(items, { date: LATER_DAY }, stored('confirmed', 95));
    const result = run(event, items);
    expect([result.status, result.score]).toEqual(['cancelled', 95]);
    expect(result.changeHistory).toEqual([statusChange(TODAY, 'confirmed', 'cancelled')]);
  });

  it('a today that is not a real date returns the event unchanged', () => {
    const items = [firstParty(1)];
    const event = eventFor(items, { date: '2026-12-06' }, stored('probable', 75));
    for (const today of ['2026-13-01', '2026-02-30', '2026-12-7', '', 'today']) {
      expect(run(event, items, { today, officeEnds: null }), today).toEqual(event);
    }
  });

  it('every result survives encodeEventsFile and decodeEventsFile', () => {
    const items = [firstParty(1, { notice: 'postponed' }), report(2)];
    storable(run(eventFor(items, RICH_FACTS, { changeHistory: [EARLIER] }), items));
    storable(run(eventFor([wire(1)], { date: '2026-11' }), [wire(1)]));
    storable(run(eventFor([], {}), []));
  });
});

describe('rescore reads no clock, network or environment (rule 13, C13)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const scenario = (): string => {
    const items = [firstParty(1, { publishedAt: null, firstSeen: '2026-12-03' }), report(2)];
    const event = eventFor(items, { date: '2026-12' });
    return JSON.stringify(asUnknown(run(event, items)));
  };

  it('gives the same record under a fake clock set far away and a changed environment', () => {
    vi.useFakeTimers({ now: new Date('2099-06-30T23:59:59.000Z') });
    const far = scenario();
    vi.setSystemTime(new Date('1971-01-01T00:00:00.000Z'));
    vi.stubEnv('TZ', 'Etc/GMT-14');
    vi.stubEnv('CIVIC_DRY_RUN', '1');
    vi.stubGlobal('fetch', () => {
      throw new Error('the scoring module must not use the network');
    });
    expect(scenario()).toBe(far);
    expect(far).toContain(`"on":"${TODAY}"`);
    expect(far).not.toContain('2099');
  });
});

// ---------------------------------------------------------------------------------------

type ActionableRow = readonly [AttendanceStatus, AccessClass, RegistrationState, boolean];

describe('isActionable, rule 11 (criterion 7)', () => {
  const base = eventFor([wire(1)], { date: LATER_DAY });
  const actionable = (
    status: AttendanceStatus,
    accessClass: AccessClass,
    registrationState: RegistrationState,
  ): boolean =>
    isActionable(deepFreeze({ ...base, status, score: 75, accessClass, registrationState }));

  // [status, access class, registration state, actionable]
  const ROWS: ReadonlyArray<ActionableRow> = [
    ['confirmed', 'open_in_person', 'not_applicable', true],
    ['confirmed', 'open_in_person', 'unknown', true],
    ['probable', 'ticketed', 'open', true],
    ['probable', 'ticketed', 'unknown', true],
    ['confirmed', 'registration_required', 'open', true],
    ['confirmed', 'registration_required', 'not_applicable', true],
    ['confirmed', 'ticketed', 'sold_out', false],
    ['probable', 'registration_required', 'closed', false],
    ['confirmed', 'livestream_only', 'not_applicable', false],
    ['confirmed', 'press_only', 'unknown', false],
    ['probable', 'unknown', 'unknown', false],
    ['lead_only', 'open_in_person', 'unknown', false],
    ['cancelled', 'ticketed', 'open', false],
    ['postponed', 'registration_required', 'open', false],
    ['past', 'open_in_person', 'not_applicable', false],
  ];
  for (const [status, access, state, expected] of ROWS) {
    it(`${status}, ${access}, ${state}: ${expected ? 'actionable' : 'not actionable'}`, () => {
      expect(actionable(status, access, state)).toBe(expected);
    });
  }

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
  const takesRegistration = (access: AccessClass): boolean =>
    access === 'ticketed' || access === 'registration_required';
  const statesFor = (access: AccessClass): ReadonlyArray<RegistrationState> =>
    takesRegistration(access)
      ? ['open', 'sold_out', 'closed', 'not_applicable', 'unknown']
      : ['not_applicable', 'unknown'];

  it('agrees with rule 11 on every storable combination', () => {
    let checked = 0;
    for (const status of STATUSES) {
      for (const access of ACCESS) {
        for (const state of statesFor(access)) {
          const expected =
            (status === 'confirmed' || status === 'probable') &&
            (access === 'open_in_person' || takesRegistration(access)) &&
            state !== 'sold_out' &&
            state !== 'closed';
          const label = `${status} ${access} ${state}`;
          expect(actionable(status, access, state), label).toBe(expected);
          checked++;
        }
      }
    }
    expect(checked).toBe(6 * (2 * 5 + 4 * 2));
  });

  it('reads only status, access and registration: score and other facts do not matter', () => {
    const other: EventRecord = deepFreeze({
      ...base,
      status: 'probable',
      score: 0,
      date: null,
      startTime: null,
      timeZone: null,
      city: null,
      accessClass: 'open_in_person',
      registrationState: 'unknown',
    });
    expect(isActionable(other)).toBe(true);
    expect(isActionable(deepFreeze({ ...other, status: 'past' }))).toBe(false);
  });
});
