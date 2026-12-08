// Seeded properties for docs/decisions/0020, criterion 8, with rules 1 to 10 checked against
// oracles written here from the note alone. Seed and run count come from tests/support/pbt.ts.
// The hand-worked tables these pair with are in tests/unit/event-score.*.test.ts. Every value
// is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import type { SourceAuthority } from '../../src/domain/config.js';
import {
  eventScore,
  independent,
  itemScore,
  rescore,
  statusFor,
  type ScoreContext,
  type ScoredItem,
} from '../../src/domain/event-score.js';
import {
  encodeEventsFile,
  type AttendanceStatus,
  type EventChange,
  type EventRecord,
} from '../../src/domain/events.js';
import { asSourceId } from '../support/config-checks.js';
import { decodeEventsSuccess, historySet } from '../support/event-checks.js';
import { pbtParams } from '../support/pbt.js';
import {
  ALL_AUTHORITIES,
  eventFor,
  evId,
  FIRST_PARTY,
  hashOf,
  statusChange,
} from '../support/score-checks.js';
import { deepFreeze } from '../support/state-checks.js';

// ---------------------------------------------------------------------------------------
// Pools. Small, so that shared sources, hosts and hashes, and ties, are common.

const ID_POOL = Array.from({ length: 8 }, (_, index) => evId(index + 1));
const SOURCE_POOL = ['src-1', 'src-2', 'src-3'].map(asSourceId);
// Spellings of one host differ in letter case and a final dot; a blank host is unknown.
const HOST_POOL = [
  'a.harborvale.example',
  'A.Harborvale.example',
  'a.harborvale.example.',
  'b.harborvale.example',
  'c.oldquay.example',
  '',
  null,
];
const HASH_POOL = [hashOf(1), hashOf(2), hashOf(3)];

// Instants and first-seen days lie 24 hours apart, so ordering an instant against the start
// of a first-seen day gives one answer in every time zone. Equal instants and equal days
// still occur, and are settled by evidence id.
const INSTANT_POOL = [
  '2026-12-02T00:00:00.000Z',
  '2026-12-04T00:00:00.000Z',
  '2026-12-06T00:00:00.000Z',
];
const FIRST_SEEN_POOL = ['2026-12-01', '2026-12-03', '2026-12-05'];

const DATE_POOL = [
  null,
  '2026-11',
  '2026-12',
  '2027-01',
  '2027-02',
  '2026-12-06',
  '2026-12-07',
  '2026-12-31',
  '2027-01-04',
  '2027-01-05',
  '2027-01-31',
];
const TODAY_POOL = ['2026-12-07', '2026-12-31', '2027-01-01', '2027-02-01'];
// '2027-02-30' is not a real date: the office's word then does not count.
const OFFICE_END_POOL = [
  null,
  '2027-01-05',
  '2027-01-01',
  '2026-12-31',
  '2027-02-01',
  '2027-02-30',
];

const STATUSES: ReadonlyArray<AttendanceStatus> = [
  'confirmed',
  'probable',
  'lead_only',
  'cancelled',
  'postponed',
  'past',
];

const EARLIER: EventChange = { on: '2026-11-20', field: 'venue', from: null, to: 'Quay Hall' };

// ---------------------------------------------------------------------------------------
// Generators.

const anyItem: fc.Arbitrary<ScoredItem> = fc.record({
  id: fc.constantFrom(...ID_POOL),
  source: fc.constantFrom(...SOURCE_POOL),
  authority: fc.constantFrom(...ALL_AUTHORITIES),
  host: fc.constantFrom(...HOST_POOL),
  contentHash: fc.constantFrom(...HASH_POOL),
  publishedAt: fc.option(fc.constantFrom(...INSTANT_POOL), { nil: null, freq: 3 }),
  firstSeen: fc.constantFrom(...FIRST_SEEN_POOL),
  wording: fc.constantFrom('plain', 'plain', 'hedged', 'hypothetical'),
  attributed: fc.boolean(),
  livestream: fc.boolean(),
  notice: fc.option(fc.constantFrom('cancelled', 'postponed'), { nil: null, freq: 2 }),
});

/** Entries of one event: each its own evidence id. */
const itemsArb = (minLength: number): fc.Arbitrary<ScoredItem[]> =>
  fc.uniqueArray(anyItem, { minLength, maxLength: 6, selector: (item) => item.id });

const dateArb = fc.constantFrom(...DATE_POOL);
const todayArb = fc.constantFrom(...TODAY_POOL);
const contextArb: fc.Arbitrary<ScoreContext> = fc.record({
  today: todayArb,
  officeEnds: fc.constantFrom(...OFFICE_END_POOL),
});

// The thresholds of rule 7 and their neighbours are drawn often.
const THRESHOLDS = fc.constantFrom(0, 59, 60, 84, 85, 100);
const scoreArb = fc.oneof(THRESHOLDS, fc.integer({ min: 0, max: 100 }));

/** The list together with the same list in another order. */
const withShuffle = <T>(values: T[]): fc.Arbitrary<[T[], T[]]> =>
  fc.tuple(fc.constant(values), fc.shuffledSubarray(values, { minLength: values.length }));

const shuffledItems = itemsArb(0).chain(withShuffle);

const asPermits = (items: ReadonlyArray<ScoredItem>): ScoredItem[] =>
  items.map((item) => ({ ...item, authority: 'permit' }));

const permitItems = itemsArb(1).map(asPermits);

interface RecordParts {
  readonly date: string | null;
  readonly status: AttendanceStatus;
  readonly score: number;
  readonly history: boolean;
}

const recordParts: fc.Arbitrary<RecordParts> = fc.record({
  date: dateArb,
  status: fc.constantFrom(...STATUSES),
  score: fc.integer({ min: 0, max: 100 }),
  history: fc.boolean(),
});

/** A record for the items, with a stored date, status, score and history of its own. */
const recordFor = (items: ReadonlyArray<ScoredItem>, parts: RecordParts): EventRecord => {
  const changeHistory = parts.history ? [EARLIER] : [];
  const stored = { status: parts.status, score: parts.score, changeHistory };
  return eventFor(items, { date: parts.date }, stored);
};

const recordArb = (items: ReadonlyArray<ScoredItem>): fc.Arbitrary<EventRecord> =>
  recordParts.map((parts) => recordFor(items, parts));

type Scenario = [ScoredItem[], EventRecord, ScoreContext];

const withRecord = (items: ScoredItem[]): fc.Arbitrary<Scenario> =>
  fc.tuple(fc.constant(items), recordArb(items), contextArb);

const scenario = itemsArb(0).chain(withRecord);
const permitScenario = permitItems.chain(withRecord);

type Pair = [ScoredItem[], ScoredItem[]];
type ShuffledScenario = [ScoredItem[], ScoredItem[], EventRecord, ScoreContext];

const withShuffledRecord = ([items, other]: Pair): fc.Arbitrary<ShuffledScenario> =>
  fc.tuple(fc.constant(items), fc.constant(other), recordArb(items), contextArb);

const shuffledScenario = shuffledItems.chain(withShuffledRecord);

// ---------------------------------------------------------------------------------------
// Oracles, from the note's rules alone.

const isDay = (date: string): boolean => date.length === 10;

/** The first day of the month after a 'YYYY-MM' month. */
const nextMonthStart = (month: string): string => {
  const year = Number(month.slice(0, 4));
  const number = Number(month.slice(5, 7));
  const [y, m] = number === 12 ? [year + 1, 1] : [year, number + 1];
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
};

/** Rule 2. */
const officeCounts = (date: string | null, context: ScoreContext): boolean => {
  if (context.officeEnds === null) return true;
  if (context.officeEnds === '2027-02-30') return false;
  if (date === null) return false;
  return isDay(date) ? date < context.officeEnds : nextMonthStart(date) <= context.officeEnds;
};

/** Rules 1 to 3. */
const itemOracle = (item: ScoredItem, date: string | null, context: ScoreContext): number => {
  const firstParty = item.livestream ? 90 : 95;
  const base: Record<SourceAuthority, number> = {
    official_office: officeCounts(date, context) ? 100 : 55,
    subject_first_party: firstParty,
    organizer_first_party: firstParty,
    wire: 75,
    major_news: item.attributed ? 75 : 55,
    permit: 20,
    secondary: 15,
  };
  const cut = item.wording === 'hedged' ? 30 : item.wording === 'hypothetical' ? 50 : 0;
  return Math.max(0, base[item.authority] - cut);
};

/** A host as compared: lower case, no final dot; null when unknown or blank. */
const hostKey = (host: string | null): string | null => {
  if (host === null || host.trim() === '') return null;
  return host.toLowerCase().replace(/\.$/, '');
};

/** Rules 5 and 12, with the host rule added after the review. */
const independentOracle = (a: ScoredItem, b: ScoredItem): boolean => {
  const ha = hostKey(a.host);
  const hb = hostKey(b.host);
  if (ha === null || hb === null) return false;
  return a.source !== b.source && ha !== hb && a.contentHash !== b.contentHash;
};

/** Rules 4 to 6. */
const eventOracle = (
  items: ReadonlyArray<ScoredItem>,
  date: string | null,
  context: ScoreContext,
): number => {
  const scores = items.map((item) => itemOracle(item, date, context));
  const highest = Math.max(0, ...scores);
  if (highest >= 70) return highest;
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      if (a === undefined || b === undefined) continue;
      if (a.authority === 'permit' || b.authority === 'permit') continue;
      if ((scores[i] ?? 0) < 55 || (scores[j] ?? 0) < 55) continue;
      if (independentOracle(a, b)) return 70;
    }
  }
  return highest;
};

const isPast = (date: string | null, today: string): boolean => {
  if (date === null) return false;
  return isDay(date) ? date < today : nextMonthStart(date) <= today;
};

const instantOf = (item: ScoredItem): number =>
  Date.parse(item.publishedAt ?? `${item.firstSeen}T00:00:00.000Z`);

/** True when x is later than y under rule 8: by instant, then by evidence id. */
const laterThan = (x: ScoredItem, y: ScoredItem): boolean => {
  const dx = instantOf(x);
  const dy = instantOf(y);
  return dx !== dy ? dx > dy : x.id > y.id;
};

/**
 * Rules 6 to 9. Rule 8 looks only at first-party entries that carry a notice or are plainly
 * worded (added after the review). With no entries at all the status is lead_only, or past.
 */
const statusOracle = (
  score: number,
  items: ReadonlyArray<ScoredItem>,
  date: string | null,
  today: string,
): AttendanceStatus => {
  if (isPast(date, today)) return 'past';
  let latest: ScoredItem | undefined;
  for (const item of items) {
    if (!FIRST_PARTY.includes(item.authority)) continue;
    if (item.notice === null && item.wording !== 'plain') continue;
    if (latest === undefined || laterThan(item, latest)) latest = item;
  }
  if (latest !== undefined && latest.notice !== null) return latest.notice;
  // Every entry a permit, which no entries at all also satisfy.
  if (items.every((item) => item.authority === 'permit')) return 'lead_only';
  if (score >= 85) return 'confirmed';
  if (score >= 60) return 'probable';
  return 'lead_only';
};

// ---------------------------------------------------------------------------------------
// Helpers.

const scoreOf = (
  items: ReadonlyArray<ScoredItem>,
  date: string | null,
  context: ScoreContext,
): number => eventScore(deepFreeze([...items]), date, deepFreeze({ ...context }));

const statusOf = (
  score: number,
  items: ReadonlyArray<ScoredItem>,
  date: string | null,
  today: string,
): AttendanceStatus => statusFor(deepFreeze({ score, items: [...items], date, today }));

const runRescore = (
  event: EventRecord,
  items: ReadonlyArray<ScoredItem>,
  context: ScoreContext,
): EventRecord => rescore(deepFreeze(event), deepFreeze([...items]), deepFreeze(context));

const isScore = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= 100;

/** The record with score, status and history set back to the given record's. */
const rest = (result: EventRecord, before: EventRecord): EventRecord => ({
  ...result,
  score: before.score,
  status: before.status,
  changeHistory: before.changeHistory,
});

// ---------------------------------------------------------------------------------------

describe('itemScore and independent against the rules (criteria 1, 2 and 8)', () => {
  it('itemScore is rules 1 to 3, a whole number from 0 to 100', () => {
    fc.assert(
      fc.property(anyItem, dateArb, contextArb, (item, date, context) => {
        const value = itemScore(deepFreeze(item), date, deepFreeze(context));
        expect(isScore(value)).toBe(true);
        expect(value).toBe(itemOracle(item, date, context));
      }),
      pbtParams(),
    );
  });

  it('independent is rule 5 with rule 12, and symmetric', () => {
    fc.assert(
      fc.property(anyItem, anyItem, (a, b) => {
        const forward = independent(deepFreeze(a), deepFreeze(b));
        expect(forward).toBe(independentOracle(a, b));
        expect(independent(deepFreeze(b), deepFreeze(a))).toBe(forward);
      }),
      pbtParams(),
    );
  });
});

describe('eventScore properties (criteria 3, 4 and 8)', () => {
  it('is rules 4 to 6, a whole number from 0 to 100', () => {
    fc.assert(
      fc.property(itemsArb(0), dateArb, contextArb, (items, date, context) => {
        const value = scoreOf(items, date, context);
        expect(isScore(value)).toBe(true);
        expect(value).toBe(eventOracle(items, date, context));
      }),
      pbtParams(),
    );
  });

  it('does not depend on the order of the entries', () => {
    fc.assert(
      fc.property(shuffledItems, dateArb, contextArb, ([items, shuffled], date, context) => {
        expect(scoreOf(shuffled, date, context)).toBe(scoreOf(items, date, context));
      }),
      pbtParams(),
    );
  });

  it('adding an entry never lowers the score', () => {
    fc.assert(
      fc.property(itemsArb(1), dateArb, contextArb, (all, date, context) => {
        const [extra, ...items] = all;
        if (extra === undefined) throw new Error('one entry expected');
        const before = scoreOf(items, date, context);
        expect(scoreOf([...items, extra], date, context)).toBeGreaterThanOrEqual(before);
        expect(scoreOf([extra, ...items], date, context)).toBeGreaterThanOrEqual(before);
      }),
      pbtParams(),
    );
  });

  it('permits alone score at most 20 (C03)', () => {
    fc.assert(
      fc.property(permitItems, dateArb, contextArb, (items, date, context) => {
        expect(scoreOf(items, date, context)).toBeLessThanOrEqual(20);
      }),
      pbtParams(),
    );
  });
});

describe('statusFor properties (criteria 4, 5 and 8)', () => {
  it('is rules 6 to 9 for any score', () => {
    fc.assert(
      fc.property(itemsArb(0), scoreArb, dateArb, todayArb, (items, score, date, today) => {
        const expected = statusOracle(score, items, date, today);
        expect(statusOf(score, items, date, today)).toBe(expected);
      }),
      pbtParams(),
    );
  });

  it('does not depend on the order of the entries', () => {
    const cases = fc.tuple(shuffledItems, scoreArb, dateArb, todayArb);
    fc.assert(
      fc.property(cases, ([[items, shuffled], score, date, today]) => {
        const expected = statusOf(score, items, date, today);
        expect(statusOf(score, shuffled, date, today)).toBe(expected);
      }),
      pbtParams(),
    );
  });

  it('permits alone are never above lead_only, whatever the score (C03)', () => {
    fc.assert(
      fc.property(permitItems, scoreArb, dateArb, todayArb, (items, score, date, today) => {
        const result = statusOf(score, items, date, today);
        expect(result).toBe(isPast(date, today) ? 'past' : 'lead_only');
      }),
      pbtParams(),
    );
  });
});

describe('rescore properties (criteria 6 and 8)', () => {
  it('sets the score and status of the rules and records only a change of status', () => {
    fc.assert(
      fc.property(scenario, ([items, event, context]) => {
        const result = runRescore(event, items, context);
        const score = eventOracle(items, event.date, context);
        const status = statusOracle(score, items, event.date, context.today);
        expect([result.score, result.status]).toEqual([score, status]);
        const changed = status !== event.status;
        const added = changed ? [statusChange(context.today, event.status, status)] : [];
        const expected = [...event.changeHistory, ...added];
        expect(historySet(result.changeHistory)).toEqual(historySet(expected));
        expect(rest(result, event)).toEqual(event);
      }),
      pbtParams(),
    );
  });

  it('is idempotent, and its result survives the events file', () => {
    fc.assert(
      fc.property(scenario, ([items, event, context]) => {
        const once = deepFreeze(runRescore(event, items, context));
        expect(runRescore(once, items, context)).toEqual(once);
        const text = encodeEventsFile([once]);
        const decoded = decodeEventsSuccess(JSON.parse(text));
        expect(decoded).toEqual([once]);
        expect(encodeEventsFile(decoded)).toBe(text);
      }),
      pbtParams(),
    );
  });

  it('does not depend on the order of the entries', () => {
    fc.assert(
      fc.property(shuffledScenario, ([items, other, event, context]) => {
        expect(runRescore(event, other, context)).toEqual(runRescore(event, items, context));
      }),
      pbtParams(),
    );
  });

  it('gives permits alone no status above lead_only (C03)', () => {
    fc.assert(
      fc.property(permitScenario, ([items, event, context]) => {
        const result = runRescore(event, items, context);
        expect(result.status).toBe(isPast(event.date, context.today) ? 'past' : 'lead_only');
        expect(result.score).toBeLessThanOrEqual(20);
      }),
      pbtParams(),
    );
  });
});
