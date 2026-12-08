// Criteria 1 to 4 of docs/decisions/0020: itemScore (rules 1 to 3), independent (rule 5,
// rule 12), eventScore (rules 4 and 5) and the permit rule (rule 6, C03). Every expected
// number is worked out by hand from the note's table. The seeded properties are in
// tests/property/event-score.property.test.ts. Every value is invented; hosts are under
// .example.
import { describe, expect, it } from '@effect/vitest';

import type { SourceAuthority } from '../../src/domain/config.js';
import {
  eventScore,
  independent,
  itemScore,
  statusFor,
  type ScoreContext,
  type ScoredItem,
} from '../../src/domain/event-score.js';
import type { AttendanceStatus } from '../../src/domain/events.js';
import { asSourceId } from '../support/config-checks.js';
import {
  ALL_AUTHORITIES,
  CONTEXT,
  distinctItem,
  hashOf,
  LATER_DAY,
  permit,
  report,
  scored,
  TODAY,
} from '../support/score-checks.js';
import { deepFreeze } from '../support/state-checks.js';

const score = (item: ScoredItem, date: string | null = LATER_DAY, context = CONTEXT): number =>
  itemScore(deepFreeze(item), date, deepFreeze(context));

const total = (
  items: ReadonlyArray<ScoredItem>,
  date: string | null = LATER_DAY,
  context: ScoreContext = CONTEXT,
): number => eventScore(deepFreeze([...items]), date, deepFreeze(context));

/** The status of an event dated after today, with the given score and entries. */
const futureStatus = (value: number, items: ReadonlyArray<ScoredItem>): AttendanceStatus =>
  statusFor(deepFreeze({ score: value, items: [...items], date: LATER_DAY, today: TODAY }));

const officeEnds = (day: string): ScoreContext => ({ today: TODAY, officeEnds: day });

const entry = (authority: SourceAuthority, rest: Partial<ScoredItem> = {}): ScoredItem =>
  scored({ authority, ...rest });

const wire = (n: number, rest: Partial<ScoredItem> = {}): ScoredItem =>
  distinctItem(n, { authority: 'wire', ...rest });

const firstParty = (n: number, rest: Partial<ScoredItem> = {}): ScoredItem =>
  distinctItem(n, { authority: 'subject_first_party', ...rest });

type Row = readonly [string, ScoredItem, number];

// ---------------------------------------------------------------------------------------

describe('itemScore: the base score of rule 1 (criterion 1)', () => {
  const ROWS: ReadonlyArray<Row> = [
    ['official_office, while the office’s word counts', entry('official_office'), 100],
    ['subject_first_party', entry('subject_first_party'), 95],
    ['subject_first_party, a stream', entry('subject_first_party', { livestream: true }), 90],
    ['organizer_first_party', entry('organizer_first_party'), 95],
    ['organizer_first_party, a stream', entry('organizer_first_party', { livestream: true }), 90],
    ['wire', entry('wire'), 75],
    ['major_news, the organizer announced it', entry('major_news', { attributed: true }), 75],
    ['major_news, otherwise', entry('major_news', { attributed: false }), 55],
    ['permit', entry('permit'), 20],
    ['secondary', entry('secondary'), 15],
  ];
  for (const [name, item, expected] of ROWS) {
    it(`${name} scores ${String(expected)}`, () => {
      expect(score(item)).toBe(expected);
    });
  }

  // The table gives the stream discount to the two first-party rows and the attribution
  // raise to major_news only; on every other row those flags change nothing.
  const FLAGS: ReadonlyArray<readonly [SourceAuthority, number]> = [
    ['official_office', 100],
    ['wire', 75],
    ['permit', 20],
    ['secondary', 15],
  ];
  for (const [authority, expected] of FLAGS) {
    it(`${authority}: a stream or an attribution does not change it`, () => {
      for (const livestream of [false, true]) {
        for (const attributed of [false, true]) {
          expect(score(entry(authority, { livestream, attributed }))).toBe(expected);
        }
      }
    });
  }

  it('first party: an attribution changes nothing', () => {
    for (const authority of ['subject_first_party', 'organizer_first_party'] as const) {
      expect(score(entry(authority, { attributed: true }))).toBe(95);
      expect(score(entry(authority, { attributed: true, livestream: true }))).toBe(90);
    }
  });

  it('major_news: a stream changes nothing', () => {
    expect(score(entry('major_news', { livestream: true }))).toBe(55);
    expect(score(entry('major_news', { livestream: true, attributed: true }))).toBe(75);
  });

  it('depends on nothing but authority, wording, flags, date and office end', () => {
    const later: ScoreContext = { today: '2027-06-30', officeEnds: null };
    for (const authority of ALL_AUTHORITIES) {
      const plain = score(entry(authority));
      const other = entry(authority, {
        id: 'ev-ffffffffffffffffffffff01',
        source: asSourceId('src-elsewhere'),
        host: null,
        contentHash: hashOf(0xabc),
        publishedAt: null,
        firstSeen: '2027-03-01',
        notice: 'cancelled',
      });
      expect(score(other), authority).toBe(plain);
      expect(score(entry(authority), LATER_DAY, later), authority).toBe(plain);
    }
  });
});

describe('itemScore: while the office’s word counts, rule 2 (criterion 1)', () => {
  const office = entry('official_office');
  // [name, event date, office end, score]
  const ROWS: ReadonlyArray<readonly [string, string | null, string | null, number]> = [
    ['the day before the office ends', '2027-01-04', '2027-01-05', 100],
    ['the day the office ends', '2027-01-05', '2027-01-05', 55],
    ['a day after the office ends', '2027-01-06', '2027-01-05', 55],
    ['a day long before the office ends', '2026-12-14', '2027-01-05', 100],
    ['a month that ends before the office ends', '2026-12', '2027-01-05', 100],
    ['a month that ends the day before the office ends', '2026-12', '2027-01-01', 100],
    ['a month that contains the office’s end', '2027-01', '2027-01-05', 55],
    ['a month whose first day is the office’s end', '2027-01', '2027-01-01', 55],
    ['a month whose last day is the office’s end', '2027-01', '2027-01-31', 55],
    ['a February that ends before the office ends', '2027-02', '2027-03-01', 100],
    ['a February whose last day is the office’s end', '2027-02', '2027-02-28', 55],
    ['a month after the office ends', '2027-02', '2027-01-05', 55],
    ['an unknown date with an office end', null, '2027-01-05', 55],
    ['an unknown date with no office end', null, null, 100],
    ['a day with no office end', '2031-06-01', null, 100],
    ['a month with no office end', '2031-06', null, 100],
  ];
  for (const [name, date, ends, expected] of ROWS) {
    it(`${name}: ${String(expected)}`, () => {
      expect(score(office, date, { today: TODAY, officeEnds: ends })).toBe(expected);
    });
  }

  it('an office end that is not a real date means the office’s word does not count', () => {
    for (const ends of ['2027-02-30', '2027-13-01', '2027-01', 'later', '']) {
      const context: ScoreContext = { today: TODAY, officeEnds: ends };
      expect(score(office, '2026-12-14', context), ends).toBe(55);
      expect(score(office, '2026-12', context), ends).toBe(55);
      expect(score(office, null, context), ends).toBe(55);
    }
  });

  it('applies only to official_office: the others keep their score after the end', () => {
    const after = officeEnds('2026-12-01');
    for (const authority of ALL_AUTHORITIES) {
      if (authority === 'official_office') continue;
      const plain = score(entry(authority));
      expect(score(entry(authority), LATER_DAY, after), authority).toBe(plain);
      expect(score(entry(authority), null, after), authority).toBe(plain);
    }
  });
});

describe('itemScore: wording, rule 3 (criterion 1)', () => {
  const ending = officeEnds('2026-12-01');
  const stream = entry('organizer_first_party', { livestream: true });
  const attributed = entry('major_news', { attributed: true });
  // [name, item, context, plain, hedged, hypothetical]
  type WordingRow = readonly [string, ScoredItem, ScoreContext, number, number, number];
  const ROWS: ReadonlyArray<WordingRow> = [
    ['official_office, counting', entry('official_office'), CONTEXT, 100, 70, 50],
    ['official_office, after the end', entry('official_office'), ending, 55, 25, 5],
    ['subject_first_party', entry('subject_first_party'), CONTEXT, 95, 65, 45],
    ['organizer_first_party, a stream', stream, CONTEXT, 90, 60, 40],
    ['wire', entry('wire'), CONTEXT, 75, 45, 25],
    ['major_news, attributed', attributed, CONTEXT, 75, 45, 25],
    ['major_news', entry('major_news'), CONTEXT, 55, 25, 5],
    ['permit, floored at 0', entry('permit'), CONTEXT, 20, 0, 0],
    ['secondary, floored at 0', entry('secondary'), CONTEXT, 15, 0, 0],
  ];
  for (const [name, item, context, plain, hedged, hypothetical] of ROWS) {
    it(`${name}: ${String(plain)}, ${String(hedged)}, ${String(hypothetical)}`, () => {
      const worded = (wording: ScoredItem['wording']): number =>
        score({ ...item, wording }, LATER_DAY, context);
      expect(worded('plain')).toBe(plain);
      expect(worded('hedged')).toBe(hedged);
      expect(worded('hypothetical')).toBe(hypothetical);
    });
  }
});

// ---------------------------------------------------------------------------------------

describe('independent, rules 5 and 12 (criterion 2)', () => {
  const a = distinctItem(1);
  const b = distinctItem(2);
  const both = (x: ScoredItem, y: ScoredItem): readonly [boolean, boolean] => [
    independent(deepFreeze(x), deepFreeze(y)),
    independent(deepFreeze(y), deepFreeze(x)),
  ];

  it('two entries of different source, host and content are independent', () => {
    expect(both(a, b)).toEqual([true, true]);
  });

  const DEPENDENT: ReadonlyArray<readonly [string, Partial<ScoredItem>]> = [
    ['the same source alone', { source: a.source }],
    ['the same host alone', { host: a.host }],
    ['the same content hash alone', { contentHash: a.contentHash }],
    ['an unknown host on one side', { host: null }],
  ];
  for (const [name, change] of DEPENDENT) {
    it(`${name} makes them dependent, both ways`, () => {
      expect(both(a, { ...b, ...change })).toEqual([false, false]);
    });
  }

  it('an unknown host on both sides makes them dependent', () => {
    expect(both({ ...a, host: null }, { ...b, host: null })).toEqual([false, false]);
  });

  // Added after the review: hosts compared in lower case and without a final dot.
  const SAME_HOST: ReadonlyArray<readonly [string, string]> = [
    ['feed1.harborvale.example', 'FEED1.Harborvale.example'],
    ['feed1.harborvale.example.', 'feed1.harborvale.example'],
    ['feed1.harborvale.example.', 'Feed1.Harborvale.Example'],
  ];
  for (const [left, right] of SAME_HOST) {
    it(`${JSON.stringify(left)} and ${JSON.stringify(right)} are one host`, () => {
      expect(both({ ...a, host: left }, { ...b, host: right })).toEqual([false, false]);
      expect(total([report(1, { host: left }), report(2, { host: right })])).toBe(55);
    });
  }

  it('a blank host is unknown, so independent of nothing', () => {
    for (const host of ['', '   ']) {
      expect(both({ ...a, host }, b)).toEqual([false, false]);
      expect(total([report(1, { host }), report(2)])).toBe(55);
    }
  });

  it('an entry is not independent of itself', () => {
    expect(both(a, a)).toEqual([false, false]);
  });

  it('authority, wording and the other fields do not matter', () => {
    const other: ScoredItem = {
      ...b,
      authority: 'permit',
      wording: 'hypothetical',
      attributed: true,
      livestream: true,
      notice: 'postponed',
      publishedAt: a.publishedAt,
      firstSeen: a.firstSeen,
    };
    expect(both(a, other)).toEqual([true, true]);
  });
});

// ---------------------------------------------------------------------------------------

describe('eventScore, rules 4 and 5 (criterion 3)', () => {
  it('no entries score 0', () => {
    expect(total([])).toBe(0);
    expect(total([], null, officeEnds('2026-12-01'))).toBe(0);
  });

  it('one entry scores its own score', () => {
    expect(total([entry('wire')])).toBe(75);
    expect(total([entry('secondary', { wording: 'hedged' })])).toBe(0);
  });

  it('several entries score the highest', () => {
    const items = [distinctItem(1, { authority: 'secondary' }), firstParty(2), wire(3)];
    expect(total(items)).toBe(95);
  });

  it('the highest after wording: a hypothetical first party below a plain wire', () => {
    const items = [firstParty(1, { wording: 'hypothetical' }), wire(2)];
    expect(total(items)).toBe(75);
  });

  it('two independent entries of 55 are raised to 70', () => {
    expect(total([report(1), report(2)])).toBe(70);
  });

  it('a 65 and an independent 55 are raised to exactly 70', () => {
    const hedged = firstParty(1, { wording: 'hedged' });
    expect(score(hedged)).toBe(65);
    expect(total([hedged, report(2)])).toBe(70);
  });

  it('a 60 and an independent 60 are raised to exactly 70', () => {
    const stream: Partial<ScoredItem> = {
      authority: 'organizer_first_party',
      livestream: true,
      wording: 'hedged',
    };
    expect(total([distinctItem(1, stream), distinctItem(2, stream)])).toBe(70);
  });

  it('no raise when the highest is already 75', () => {
    expect(total([report(1), report(2), wire(3)])).toBe(75);
    expect(total([report(1), wire(2)])).toBe(75);
  });

  it('no raise above a higher score: 95 stays 95', () => {
    expect(total([report(1), report(2), firstParty(3)])).toBe(95);
  });

  const BLOCKED: ReadonlyArray<readonly [string, Partial<ScoredItem>]> = [
    ['one source', { source: asSourceId('src-1') }],
    ['one host', { host: 'feed1.harborvale.example' }],
    ['one content hash', { contentHash: hashOf(1) }],
    ['an unknown host on one', { host: null }],
  ];
  for (const [name, change] of BLOCKED) {
    it(`no raise from two entries of ${name}`, () => {
      expect(total([report(1), report(2, change)])).toBe(55);
    });
  }

  it('no raise when both hosts are unknown', () => {
    expect(total([report(1, { host: null }), report(2, { host: null })])).toBe(55);
  });

  it('no raise from three entries no two of which are independent', () => {
    // 1 and 2 share a source, 1 and 3 a host, 2 and 3 a content hash.
    const one = report(1);
    const two = report(2, { source: one.source });
    const three = report(3, { host: one.host, contentHash: two.contentHash });
    expect(total([one, two, three])).toBe(55);
  });

  it('a raise when any one pair of three is independent', () => {
    const one = report(1);
    const two = report(2, { source: one.source });
    const three = report(3, { host: one.host });
    // two and three: different source, host and content.
    expect(total([one, two, three])).toBe(70);
  });

  it('each of the two must score at least 55 after wording', () => {
    const hedged = { wording: 'hedged' } as const;
    expect(total([report(1), wire(2, hedged)])).toBe(55);
    expect(total([report(1), report(2, { attributed: true, ...hedged })])).toBe(55);
    expect(total([report(1, hedged), report(2, hedged)])).toBe(25);
  });

  it('uses the event’s date for the office’s word', () => {
    const office = distinctItem(1, { authority: 'official_office' });
    const ends = officeEnds('2027-01-05');
    expect(total([office], '2027-01-04', ends)).toBe(100);
    expect(total([office], '2027-01-05', ends)).toBe(55);
    expect(total([office], '2026-12', ends)).toBe(100);
    expect(total([office], '2027-01', ends)).toBe(55);
    expect(total([office], null, ends)).toBe(55);
    expect(total([office], null, CONTEXT)).toBe(100);
  });

  it('an office entry after the end scores 55 and can be corroborated to 70', () => {
    const office = distinctItem(1, { authority: 'official_office' });
    const ends = officeEnds('2027-01-05');
    expect(total([office, report(2)], '2027-01-05', ends)).toBe(70);
    expect(total([office, report(2)], null, ends)).toBe(70);
  });

  it('does not depend on the order of the entries', () => {
    const secondary = distinctItem(4, { authority: 'secondary' });
    const items = [report(1), permit(2), report(3), secondary];
    expect(total([...items].reverse())).toBe(total(items));
    expect(total(items)).toBe(70);
  });
});

// ---------------------------------------------------------------------------------------

describe('a permit is never enough, rule 6, C03 (criterion 4)', () => {
  const permits = (count: number): ScoredItem[] =>
    Array.from({ length: count }, (_, index) => permit(index + 1));

  it('any number of independent permits alone score 20 and stay lead_only', () => {
    for (const count of [1, 2, 3, 5, 12]) {
      const items = permits(count);
      const value = total(items);
      expect(value, `${String(count)} permits`).toBe(20);
      expect(futureStatus(value, items)).toBe('lead_only');
    }
  });

  it('permits alone are lead_only whatever score they are given', () => {
    for (const count of [1, 2, 4]) {
      for (const value of [0, 60, 70, 84, 85, 100]) {
        const status = futureStatus(value, permits(count));
        expect(status, `${String(count)} permits at ${String(value)}`).toBe('lead_only');
      }
    }
  });

  it('permits alone with an unknown date are lead_only too', () => {
    const input = { score: 100, items: permits(3), date: null, today: TODAY };
    expect(statusFor(deepFreeze(input))).toBe('lead_only');
  });

  it('a permit beside one 55 entry does not corroborate it', () => {
    expect(total([report(1), permit(2)])).toBe(55);
    expect(total([report(1), permit(2), permit(3), permit(4)])).toBe(55);
    const items = [report(1), permit(2)];
    expect(futureStatus(total(items), items)).toBe('lead_only');
  });

  it('a permit beside another authority leaves the status to rule 7', () => {
    const items = [permit(1), wire(2)];
    expect(total(items)).toBe(75);
    expect(futureStatus(75, items)).toBe('probable');
    expect(futureStatus(90, items)).toBe('confirmed');
  });
});
