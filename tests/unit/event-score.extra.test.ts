// Gaps in the event-score tests of docs/decisions/0020, filled by the implementer: entries
// that are not the event's, a status with no entries, odd but type-valid inputs, and months at
// year ends and in leap years. Every value is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';

import {
  eventScore,
  independent,
  itemScore,
  rescore,
  statusFor,
  type ScoreContext,
  type ScoredItem,
} from '../../src/domain/event-score.js';
import type { AttendanceStatus } from '../../src/domain/events.js';
import {
  CONTEXT,
  distinctItem,
  eventFor,
  evId,
  LATER_DAY,
  report,
  statusChange,
  TODAY,
} from '../support/score-checks.js';
import { deepFreeze } from '../support/state-checks.js';

const status = (
  score: number,
  items: ReadonlyArray<ScoredItem>,
  date: string | null = LATER_DAY,
  today: string = TODAY,
): AttendanceStatus => statusFor(deepFreeze({ score, items: [...items], date, today }));

const firstParty = (n: number, overrides: Partial<ScoredItem> = {}): ScoredItem =>
  distinctItem(n, { authority: 'subject_first_party', ...overrides });

const office = distinctItem(1, { authority: 'official_office' });

const officeScore = (date: string | null, officeEnds: string | null): number =>
  itemScore(office, date, deepFreeze({ today: TODAY, officeEnds }));

describe('rescore counts only the event’s own entries', () => {
  it('ignores an entry whose id is not in the evidence', () => {
    const own = report(1);
    const event = eventFor([own], { date: LATER_DAY });
    const stranger = firstParty(2, { id: evId(0x777) });
    const result = rescore(event, deepFreeze([own, stranger]), CONTEXT);
    expect([result.status, result.score]).toEqual(['lead_only', 55]);
    expect(result).toEqual(rescore(event, deepFreeze([own]), CONTEXT));
  });

  it('ignores a stranger’s notice and a stranger’s corroboration', () => {
    const own = firstParty(1);
    const event = eventFor([own], { date: LATER_DAY });
    const notice = firstParty(2, { id: evId(0x778), notice: 'cancelled', firstSeen: '2026-12-06' });
    expect(rescore(event, deepFreeze([own, notice]), CONTEXT).status).toBe('confirmed');
    const lone = eventFor([report(3)], { date: LATER_DAY });
    const other = report(4, { id: evId(0x779) });
    expect(rescore(lone, deepFreeze([report(3), other]), CONTEXT).score).toBe(55);
  });

  it('a today that is not a real date leaves the record as it was', () => {
    const items = [firstParty(1)];
    const event = eventFor(items, { date: LATER_DAY });
    const context: ScoreContext = { today: '2026-13-01', officeEnds: null };
    expect(rescore(event, deepFreeze(items), deepFreeze(context))).toBe(event);
  });
});

describe('statusFor with no entries', () => {
  it('is lead_only whatever the score: evidence is required (C03)', () => {
    for (const score of [0, 60, 85, 100]) expect(status(score, [])).toBe('lead_only');
    expect(status(100, [], null)).toBe('lead_only');
  });

  it('is past when the date has passed', () => {
    expect(status(100, [], '2026-12-06')).toBe('past');
  });
});

describe('odd but type-valid entries', () => {
  it('an empty or blank host is unknown, so independent of nothing', () => {
    for (const host of ['', ' ']) {
      const a = report(1, { host });
      const b = report(2);
      expect(independent(a, b)).toBe(false);
      expect(independent(b, a)).toBe(false);
      expect(eventScore([a, b], LATER_DAY, CONTEXT)).toBe(55);
    }
  });

  it('one host in two letter cases is one host', () => {
    const a = report(1, { host: 'News.Harborvale.example' });
    const b = report(2, { host: 'news.harborvale.example' });
    expect(independent(a, b)).toBe(false);
    expect(eventScore([a, b], LATER_DAY, CONTEXT)).toBe(55);
  });

  // A publishedAt that is not a UTC instant as evidence stores it is unknown: the entry's
  // first-seen day counts instead. The platform would read the zoneless form in local time.
  for (const publishedAt of ['not a time', '2026-12-09T09:00', '2026-12-09', '']) {
    it(`a publishedAt of ${JSON.stringify(publishedAt)} is unknown`, () => {
      const notice = firstParty(1, { notice: 'cancelled', publishedAt, firstSeen: '2026-12-01' });
      const reopen = firstParty(2, { publishedAt: '2026-12-03T09:00:00.000Z' });
      expect(status(95, [notice, reopen])).toBe('confirmed');
      expect(status(95, [reopen, notice])).toBe('confirmed');
      const late = { ...notice, firstSeen: '2026-12-05' };
      expect(status(95, [late, reopen])).toBe('cancelled');
    });
  }

  it('two entries with one id and one time give one answer in either order', () => {
    const day = { id: evId(5), publishedAt: '2026-12-02T09:00:00.000Z' };
    const plain = firstParty(1, day);
    const cancelled = firstParty(2, { ...day, notice: 'cancelled' });
    expect(status(95, [plain, cancelled])).toBe(status(95, [cancelled, plain]));
  });

  it('a date that is neither a day nor a month is unknown: never past, no office word', () => {
    for (const date of ['1999', '2026-12-32', '2026-13', 'soon']) {
      expect(status(95, [firstParty(1)], date, '2099-12-31')).toBe('confirmed');
      expect(officeScore(date, '2099-01-01')).toBe(55);
    }
  });

  it('an office end that is not a real date lets the office’s word count for nothing', () => {
    expect(officeScore('2026-12-14', '2027-02-30')).toBe(55);
    expect(officeScore('2026-12-14', 'later')).toBe(55);
  });
});

describe('months at year ends and in leap years, rules 2 and 9', () => {
  // [date, office end, score]
  const OFFICE: ReadonlyArray<readonly [string, string, number]> = [
    ['2027-12', '2028-01-01', 100],
    ['2027-12', '2027-12-31', 55],
    ['2028-01', '2027-12-31', 55],
    ['2028-02', '2028-02-29', 55],
    ['2028-02', '2028-03-01', 100],
    ['2028-02-29', '2028-03-01', 100],
    ['2028-02-29', '2028-02-29', 55],
  ];
  for (const [date, ends, expected] of OFFICE) {
    it(`office word for ${date} with an end on ${ends}: ${String(expected)}`, () => {
      expect(officeScore(date, ends)).toBe(expected);
    });
  }

  // [date, today, past]
  const PAST: ReadonlyArray<readonly [string, string, boolean]> = [
    ['2027-12', '2028-01-01', true],
    ['2027-12', '2027-12-31', false],
    ['2028-01', '2027-12-31', false],
    ['2028-02', '2028-02-29', false],
    ['2028-02', '2028-03-01', true],
    ['2028-02-29', '2028-03-01', true],
    ['2028-02-29', '2028-02-29', false],
  ];
  for (const [date, today, past] of PAST) {
    it(`${date} on ${today}: ${past ? 'past' : 'not past'}`, () => {
      expect(status(95, [firstParty(1)], date, today)).toBe(past ? 'past' : 'confirmed');
    });
  }

  it('rescore makes a leap-year month past on the first of March, recorded once', () => {
    const items = [firstParty(1)];
    const event = eventFor(items, { date: '2028-02' }, { status: 'confirmed', score: 95 });
    const context: ScoreContext = { today: '2028-03-01', officeEnds: null };
    const result = rescore(event, deepFreeze(items), deepFreeze(context));
    expect(result.changeHistory).toEqual([statusChange('2028-03-01', 'confirmed', 'past')]);
  });
});
