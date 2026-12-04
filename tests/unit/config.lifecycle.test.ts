// Criteria 6 and 7 of docs/decisions/0001: which sources may be fetched, and on which tick
// (C17). Every instant is fixed with Date.UTC, and the comment next to each case gives the
// local calendar time by hand so a reader can check the expectation without running code.
import { describe, expect, it } from '@effect/vitest';

import {
  isDue,
  isFetchable,
  selectSources,
  type Source,
  type SourcesConfig,
} from '../../src/domain/config.js';
import { asSourceId } from '../support/config-checks.js';

const UTC = 'Etc/UTC';
// IANA Etc/ names invert the sign: Etc/GMT-10 is UTC+10:00 and Etc/GMT+10 is UTC-10:00,
// all year, with no daylight saving time.
const AHEAD = 'Etc/GMT-10';
const BEHIND = 'Etc/GMT+10';

const configFor = (timeZone: string, tickMinutes = 30): SourcesConfig => ({
  tickMinutes,
  timeZone,
  sources: [],
});

const source = (overrides: Partial<Source> = {}): Source => ({
  id: asSourceId('src-lc1'),
  status: 'active',
  adapter: 'feed',
  url: 'https://bulletin.lakemoor.example/feed.xml',
  cadenceMinutes: 30,
  authority: 'secondary',
  roleTitlesApply: false,
  ...overrides,
});

const WINDOW = { activeFrom: '2026-03-10', activeUntil: '2026-03-20' } as const;

interface FetchCase {
  readonly name: string;
  readonly source: Source;
  readonly timeZone: string;
  readonly at: number;
  readonly expected: boolean;
}

const runFetchCases = (cases: ReadonlyArray<FetchCase>): void => {
  for (const c of cases) {
    it(`${c.name}: ${c.expected ? 'fetchable' : 'not fetchable'}`, () => {
      expect(isFetchable(c.source, configFor(c.timeZone), c.at)).toBe(c.expected);
    });
  }
};

describe('isFetchable: status (criterion 6)', () => {
  // 2026-03-15T12:00Z, well inside 2026-03-10..2026-03-20 in every zone used here.
  const inside = Date.UTC(2026, 2, 15, 12, 0, 0, 0);
  const cases: FetchCase[] = [];
  for (const status of ['candidate', 'retired'] as const) {
    for (const timeZone of [UTC, AHEAD, BEHIND]) {
      cases.push(
        {
          name: `${status} without dates in ${timeZone}`,
          source: source({ status }),
          timeZone,
          at: inside,
          expected: false,
        },
        {
          name: `${status} with dates around the instant in ${timeZone}`,
          source: source({ status, ...WINDOW }),
          timeZone,
          at: inside,
          expected: false,
        },
      );
    }
  }
  const anyInstants: ReadonlyArray<readonly [string, number]> = [
    ['1970-01-01T00:00Z', 0],
    ['2026-03-15T12:00Z', inside],
    ['2099-12-31T23:59:59.999Z', Date.UTC(2099, 11, 31, 23, 59, 59, 999)],
  ];
  for (const [when, at] of anyInstants) {
    for (const timeZone of [UTC, AHEAD, BEHIND]) {
      cases.push({
        name: `active without dates at ${when} in ${timeZone}`,
        source: source(),
        timeZone,
        at,
        expected: true,
      });
    }
  }
  runFetchCases(cases);
});

describe('isFetchable: inclusive dates in UTC (criterion 6)', () => {
  runFetchCases([
    {
      // 2026-03-09 23:59:59.999, the day before active_from.
      name: 'last millisecond before the first day',
      source: source(WINDOW),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 9, 23, 59, 59, 999),
      expected: false,
    },
    {
      // 2026-03-10 00:00:00.000, the active_from day.
      name: 'first millisecond of the first day',
      source: source(WINDOW),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 10, 0, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-03-10 23:59:59.999, still the active_from day.
      name: 'last millisecond of the first day',
      source: source(WINDOW),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 10, 23, 59, 59, 999),
      expected: true,
    },
    {
      // 2026-03-20 00:00:00.000, the active_until day.
      name: 'first millisecond of the last day',
      source: source(WINDOW),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 20, 0, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-03-20 23:59:59.999, the active_until day.
      name: 'last millisecond of the last day',
      source: source(WINDOW),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 20, 23, 59, 59, 999),
      expected: true,
    },
    {
      // 2026-03-21 00:00:00.000, the day after active_until.
      name: 'first millisecond after the last day',
      source: source(WINDOW),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 21, 0, 0, 0, 0),
      expected: false,
    },
    {
      // 2026-03-09 23:59:59.999, before a start with no end.
      name: 'only active_from, the day before',
      source: source({ activeFrom: '2026-03-10' }),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 9, 23, 59, 59, 999),
      expected: false,
    },
    {
      // 2099-01-01, long after a start with no end.
      name: 'only active_from, far later',
      source: source({ activeFrom: '2026-03-10' }),
      timeZone: UTC,
      at: Date.UTC(2099, 0, 1, 0, 0, 0, 0),
      expected: true,
    },
    {
      // 2000-01-01, long before an end with no start.
      name: 'only active_until, far earlier',
      source: source({ activeUntil: '2026-03-20' }),
      timeZone: UTC,
      at: Date.UTC(2000, 0, 1, 0, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-03-21 00:00:00.000, the day after an end with no start.
      name: 'only active_until, the day after',
      source: source({ activeUntil: '2026-03-20' }),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 21, 0, 0, 0, 0),
      expected: false,
    },
    {
      // 2026-03-09 23:59:59.999, the day before a one-day range on 2026-03-10.
      name: 'one-day range, the day before',
      source: source({ activeFrom: '2026-03-10', activeUntil: '2026-03-10' }),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 9, 23, 59, 59, 999),
      expected: false,
    },
    {
      // 2026-03-10 00:00:00.000.
      name: 'one-day range, its first millisecond',
      source: source({ activeFrom: '2026-03-10', activeUntil: '2026-03-10' }),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 10, 0, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-03-10 23:59:59.999.
      name: 'one-day range, its last millisecond',
      source: source({ activeFrom: '2026-03-10', activeUntil: '2026-03-10' }),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 10, 23, 59, 59, 999),
      expected: true,
    },
    {
      // 2026-03-11 00:00:00.000.
      name: 'one-day range, the day after',
      source: source({ activeFrom: '2026-03-10', activeUntil: '2026-03-10' }),
      timeZone: UTC,
      at: Date.UTC(2026, 2, 11, 0, 0, 0, 0),
      expected: false,
    },
  ]);
});

describe('isFetchable: the boundary follows the configured time zone (criterion 6)', () => {
  runFetchCases([
    {
      // 2026-03-09T13:59:59.999Z is 2026-03-09 23:59:59.999 at UTC+10: the day before.
      name: 'ahead: last millisecond before the first day',
      source: source(WINDOW),
      timeZone: AHEAD,
      at: Date.UTC(2026, 2, 9, 13, 59, 59, 999),
      expected: false,
    },
    {
      // 2026-03-09T14:00Z is 2026-03-10 00:00 at UTC+10: the first day.
      name: 'ahead: first millisecond of the first day',
      source: source(WINDOW),
      timeZone: AHEAD,
      at: Date.UTC(2026, 2, 9, 14, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-03-20T13:59:59.999Z is 2026-03-20 23:59:59.999 at UTC+10: the last day.
      name: 'ahead: last millisecond of the last day',
      source: source(WINDOW),
      timeZone: AHEAD,
      at: Date.UTC(2026, 2, 20, 13, 59, 59, 999),
      expected: true,
    },
    {
      // 2026-03-20T14:00Z is 2026-03-21 00:00 at UTC+10: the day after.
      name: 'ahead: first millisecond after the last day',
      source: source(WINDOW),
      timeZone: AHEAD,
      at: Date.UTC(2026, 2, 20, 14, 0, 0, 0),
      expected: false,
    },
    {
      // 2026-03-10T09:59:59.999Z is 2026-03-09 23:59:59.999 at UTC-10: the day before.
      name: 'behind: last millisecond before the first day',
      source: source(WINDOW),
      timeZone: BEHIND,
      at: Date.UTC(2026, 2, 10, 9, 59, 59, 999),
      expected: false,
    },
    {
      // 2026-03-10T10:00Z is 2026-03-10 00:00 at UTC-10: the first day.
      name: 'behind: first millisecond of the first day',
      source: source(WINDOW),
      timeZone: BEHIND,
      at: Date.UTC(2026, 2, 10, 10, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-03-21T09:59:59.999Z is 2026-03-20 23:59:59.999 at UTC-10: the last day.
      name: 'behind: last millisecond of the last day',
      source: source(WINDOW),
      timeZone: BEHIND,
      at: Date.UTC(2026, 2, 21, 9, 59, 59, 999),
      expected: true,
    },
    {
      // 2026-03-21T10:00Z is 2026-03-21 00:00 at UTC-10: the day after.
      name: 'behind: first millisecond after the last day',
      source: source(WINDOW),
      timeZone: BEHIND,
      at: Date.UTC(2026, 2, 21, 10, 0, 0, 0),
      expected: false,
    },
  ]);

  it('puts one instant on opposite sides of active_from in the two zones', () => {
    // 2026-03-09T20:00Z is 2026-03-10 06:00 at UTC+10 (on the first day: fetchable),
    // 2026-03-09 10:00 at UTC-10 (the day before: not fetchable) and 2026-03-09 in UTC.
    const at = Date.UTC(2026, 2, 9, 20, 0, 0, 0);
    const s = source(WINDOW);
    expect(isFetchable(s, configFor(AHEAD), at)).toBe(true);
    expect(isFetchable(s, configFor(BEHIND), at)).toBe(false);
    expect(isFetchable(s, configFor(UTC), at)).toBe(false);
  });

  it('puts one instant on opposite sides of active_until in the two zones', () => {
    // 2026-03-21T04:00Z is 2026-03-21 14:00 at UTC+10 (the day after: not fetchable),
    // 2026-03-20 18:00 at UTC-10 (the last day: fetchable) and 2026-03-21 in UTC.
    const at = Date.UTC(2026, 2, 21, 4, 0, 0, 0);
    const s = source(WINDOW);
    expect(isFetchable(s, configFor(AHEAD), at)).toBe(false);
    expect(isFetchable(s, configFor(BEHIND), at)).toBe(true);
    expect(isFetchable(s, configFor(UTC), at)).toBe(false);
  });
});

// Pacific/Auckland is UTC+12:00 in standard time and UTC+13:00 in daylight saving time.
// In 2026 its clocks go back on Sunday 2026-04-05 at 03:00 (+13) to 02:00 (+12), which is
// 2026-04-04T14:00Z, and forward on Sunday 2026-09-27 at 02:00 (+12) to 03:00 (+13),
// which is 2026-09-26T14:00Z. So 2026-04-05 lasts 25 hours, from 2026-04-04T11:00Z to
// 2026-04-05T12:00Z, and 2026-09-27 lasts 23 hours, from 2026-09-26T12:00Z to
// 2026-09-27T11:00Z. A fixed offset of either +12 or +13 gets some rows below wrong.
const DST_ZONE = 'Pacific/Auckland';

describe('isFetchable across daylight-saving changes (criterion 6)', () => {
  runFetchCases([
    {
      // 2026-04-04T10:59:59.999Z is 2026-04-04 23:59:59.999 at +13, the last day.
      name: 'April, before the change: last millisecond of active_until 2026-04-04',
      source: source({ activeUntil: '2026-04-04' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 3, 4, 10, 59, 59, 999),
      expected: true,
    },
    {
      // 2026-04-04T11:00Z is 2026-04-05 00:00 at +13, the day after. (At +12 it would
      // still read 2026-04-04 23:00.)
      name: 'April, before the change: first millisecond after active_until 2026-04-04',
      source: source({ activeUntil: '2026-04-04' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 3, 4, 11, 0, 0, 0),
      expected: false,
    },
    {
      // 2026-04-04T10:59:59.999Z is 2026-04-04 23:59:59.999 at +13, the day before.
      name: 'April, the change day: last millisecond before it',
      source: source({ activeFrom: '2026-04-05', activeUntil: '2026-04-05' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 3, 4, 10, 59, 59, 999),
      expected: false,
    },
    {
      // 2026-04-04T11:00Z is 2026-04-05 00:00 at +13, the first millisecond of the day.
      name: 'April, the change day: its first millisecond, still at +13',
      source: source({ activeFrom: '2026-04-05', activeUntil: '2026-04-05' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 3, 4, 11, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-04-05T11:59:59.999Z is 2026-04-05 23:59:59.999 at +12, the last millisecond
      // of the day. (At +13 it would read 2026-04-06 00:59.)
      name: 'April, the change day: its last millisecond, now at +12',
      source: source({ activeFrom: '2026-04-05', activeUntil: '2026-04-05' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 3, 5, 11, 59, 59, 999),
      expected: true,
    },
    {
      // 2026-04-05T12:00Z is 2026-04-06 00:00 at +12, the day after.
      name: 'April, the change day: first millisecond after it',
      source: source({ activeFrom: '2026-04-05', activeUntil: '2026-04-05' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 3, 5, 12, 0, 0, 0),
      expected: false,
    },
    {
      // 2026-04-05T11:59:59.999Z is 2026-04-05 23:59:59.999 at +12, the day before.
      // (At +13 it would read 2026-04-06 00:59.)
      name: 'April, after the change: last millisecond before active_from 2026-04-06',
      source: source({ activeFrom: '2026-04-06' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 3, 5, 11, 59, 59, 999),
      expected: false,
    },
    {
      // 2026-04-05T12:00Z is 2026-04-06 00:00 at +12, the first day.
      name: 'April, after the change: first millisecond of active_from 2026-04-06',
      source: source({ activeFrom: '2026-04-06' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 3, 5, 12, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-09-25T11:59:59.999Z is 2026-09-25 23:59:59.999 at +12, the day before.
      name: 'September, before the change: last millisecond before active_from 2026-09-26',
      source: source({ activeFrom: '2026-09-26' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 8, 25, 11, 59, 59, 999),
      expected: false,
    },
    {
      // 2026-09-25T12:00Z is 2026-09-26 00:00 at +12, the first day. (At +13 the row
      // before would already read 2026-09-26 00:59.)
      name: 'September, before the change: first millisecond of active_from 2026-09-26',
      source: source({ activeFrom: '2026-09-26' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 8, 25, 12, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-09-26T11:59:59.999Z is 2026-09-26 23:59:59.999 at +12, the day before.
      name: 'September, the change day: last millisecond before it',
      source: source({ activeFrom: '2026-09-27', activeUntil: '2026-09-27' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 8, 26, 11, 59, 59, 999),
      expected: false,
    },
    {
      // 2026-09-26T12:00Z is 2026-09-27 00:00 at +12, the first millisecond of the day.
      name: 'September, the change day: its first millisecond, still at +12',
      source: source({ activeFrom: '2026-09-27', activeUntil: '2026-09-27' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 8, 26, 12, 0, 0, 0),
      expected: true,
    },
    {
      // 2026-09-27T10:59:59.999Z is 2026-09-27 23:59:59.999 at +13, the last millisecond
      // of the day.
      name: 'September, the change day: its last millisecond, now at +13',
      source: source({ activeFrom: '2026-09-27', activeUntil: '2026-09-27' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 8, 27, 10, 59, 59, 999),
      expected: true,
    },
    {
      // 2026-09-27T11:00Z is 2026-09-28 00:00 at +13, the day after. (At +12 it would
      // still read 2026-09-27 23:00.)
      name: 'September, the change day: first millisecond after it',
      source: source({ activeFrom: '2026-09-27', activeUntil: '2026-09-27' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 8, 27, 11, 0, 0, 0),
      expected: false,
    },
    {
      // 2026-09-28T10:59:59.999Z is 2026-09-28 23:59:59.999 at +13, the last day.
      name: 'September, after the change: last millisecond of active_until 2026-09-28',
      source: source({ activeUntil: '2026-09-28' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 8, 28, 10, 59, 59, 999),
      expected: true,
    },
    {
      // 2026-09-28T11:00Z is 2026-09-29 00:00 at +13, the day after.
      name: 'September, after the change: first millisecond after active_until 2026-09-28',
      source: source({ activeUntil: '2026-09-28' }),
      timeZone: DST_ZONE,
      at: Date.UTC(2026, 8, 28, 11, 0, 0, 0),
      expected: false,
    },
  ]);
});

// A 30-minute tick is 1 800 000 ms. 2026-03-10T00:00Z is day 20522 after 1970-01-01
// (2026-01-01 is day 20454, plus 31 + 28 + 9), so its tick number is 20522 x 48 = 985056:
// even, and a multiple of 48. Day boundaries in UTC are tick boundaries for this tick.
const TICK_MS = 30 * 60_000;
const DAY_START = Date.UTC(2026, 2, 10, 0, 0, 0, 0);

const dueTicks = (s: Source, config: SourcesConfig, from: number, count: number): number[] => {
  const due: number[] = [];
  for (let k = 0; k < count; k++) {
    if (isDue(s, config, from + k * TICK_MS)) due.push(k);
  }
  return due;
};

describe('isDue with a 30-minute tick (criterion 7)', () => {
  const config = configFor(UTC);
  const allTicks = Array.from({ length: 96 }, (_, k) => k);

  it('a 30-minute source is due on every tick', () => {
    expect(dueTicks(source({ cadenceMinutes: 30 }), config, DAY_START, 96)).toEqual(allTicks);
  });

  it('a 60-minute source is due on every second tick, starting at 00:00Z', () => {
    expect(dueTicks(source({ cadenceMinutes: 60 }), config, DAY_START, 96)).toEqual(
      allTicks.filter((k) => k % 2 === 0),
    );
  });

  it('a 1440-minute source is due on the 00:00Z tick of each day only', () => {
    expect(dueTicks(source({ cadenceMinutes: 1440 }), config, DAY_START, 96)).toEqual([0, 48]);
  });

  it('a 1440-minute source is due on exactly one tick in any 48 consecutive ticks', () => {
    // From 2026-03-10T07:30Z (tick 15 of the day) the only due tick is 2026-03-11T00:00Z,
    // which is 33 ticks later.
    const from = DAY_START + 15 * TICK_MS;
    expect(dueTicks(source({ cadenceMinutes: 1440 }), config, from, 48)).toEqual([33]);
  });

  it('gives the same answer for every instant inside one tick', () => {
    const insideFirstTick = [
      DAY_START, // 00:00:00.000Z
      DAY_START + 754_567, // 00:12:34.567Z
      DAY_START + TICK_MS - 1, // 00:29:59.999Z
    ];
    const insideSecondTick = [
      DAY_START + TICK_MS, // 00:30:00.000Z
      DAY_START + TICK_MS + 1, // 00:30:00.001Z
      DAY_START + 2 * TICK_MS - 1, // 00:59:59.999Z
    ];
    for (const cadenceMinutes of [30, 60, 1440]) {
      const s = source({ cadenceMinutes });
      const first = insideFirstTick.map((at) => isDue(s, config, at));
      const second = insideSecondTick.map((at) => isDue(s, config, at));
      expect(first).toEqual([true, true, true]);
      expect(second).toEqual(cadenceMinutes === 30 ? [true, true, true] : [false, false, false]);
    }
  });

  it('ignores status and dates: only the cadence decides', () => {
    // The dates below all exclude 2026-03-10 and 2026-03-11, the days the ticks fall on.
    const dated: ReadonlyArray<Partial<Source>> = [
      {},
      { activeUntil: '2026-03-01' },
      { activeFrom: '2026-04-01' },
      { activeFrom: '2026-01-01', activeUntil: '2026-01-31' },
    ];
    const expectedByCadence: ReadonlyArray<readonly [number, ReadonlyArray<number>]> = [
      [30, allTicks],
      [60, allTicks.filter((k) => k % 2 === 0)],
      [1440, [0, 48]],
    ];
    for (const [cadenceMinutes, expected] of expectedByCadence) {
      for (const status of ['candidate', 'active', 'retired'] as const) {
        for (const dates of dated) {
          const s = source({ cadenceMinutes, status, ...dates });
          expect(dueTicks(s, config, DAY_START, 96)).toEqual(expected);
        }
      }
    }
  });

  it('does not depend on the time zone', () => {
    // The tick number comes from the instant alone, so the daily source is due at 00:00Z
    // whatever the configured zone.
    const s = source({ cadenceMinutes: 1440 });
    for (const timeZone of [AHEAD, BEHIND]) {
      expect(dueTicks(s, configFor(timeZone), DAY_START, 96)).toEqual([0, 48]);
    }
  });
});

describe('isDue with a daily tick and a weekly cadence (criterion 7)', () => {
  // A 1440-minute tick numbers whole UTC days. 10080 / 1440 = 7, so the source is due on
  // days whose number is a multiple of 7. 2026-03-05 is day 20517 = 7 x 2931.
  const config = configFor(UTC, 1440);
  const weekly = source({ cadenceMinutes: 10080 });

  it('is due on day 20517 (2026-03-05), at any time of that day', () => {
    expect(isDue(weekly, config, Date.UTC(2026, 2, 5, 0, 0, 0, 0))).toBe(true);
    expect(isDue(weekly, config, Date.UTC(2026, 2, 5, 12, 0, 0, 0))).toBe(true);
    expect(isDue(weekly, config, Date.UTC(2026, 2, 5, 23, 59, 59, 999))).toBe(true);
  });

  it('is not due on the following six days', () => {
    for (let day = 6; day <= 11; day++) {
      expect(isDue(weekly, config, Date.UTC(2026, 2, day, 12, 0, 0, 0))).toBe(false);
    }
  });

  it('is due again on day 20524 (2026-03-12)', () => {
    expect(isDue(weekly, config, Date.UTC(2026, 2, 12, 0, 0, 0, 0))).toBe(true);
  });
});

describe('selectSources, worked example (supports criterion 8)', () => {
  const a = source({ id: asSourceId('src-a'), cadenceMinutes: 30 });
  const b = source({ id: asSourceId('src-b'), cadenceMinutes: 60 });
  const c = source({ id: asSourceId('src-c'), status: 'candidate', cadenceMinutes: 30 });
  const d = source({ id: asSourceId('src-d'), status: 'retired', cadenceMinutes: 30 });
  const e = source({ id: asSourceId('src-e'), cadenceMinutes: 30, activeUntil: '2026-03-09' });
  const f = source({ id: asSourceId('src-f'), cadenceMinutes: 1440 });
  const g = source({
    id: asSourceId('src-g'),
    cadenceMinutes: 30,
    activeFrom: '2026-03-10',
    activeUntil: '2026-03-10',
  });
  const config: SourcesConfig = {
    tickMinutes: 30,
    timeZone: UTC,
    sources: [a, b, c, d, e, f, g],
  };
  const selectedIds = (cfg: SourcesConfig, at: number): ReadonlyArray<string> =>
    selectSources(cfg, at).map((s: Source) => s.id);

  it('at 2026-03-10T00:00Z selects every active, in-date, due source in file order', () => {
    // a: every tick; b: even tick; f: first tick of the day; g: its one day.
    // c candidate, d retired, e ended on 2026-03-09.
    expect(selectSources(config, DAY_START)).toEqual([a, b, f, g]);
  });

  it('at 2026-03-10T00:30Z selects only the 30-minute sources still in date', () => {
    expect(selectedIds(config, DAY_START + TICK_MS)).toEqual(['src-a', 'src-g']);
  });

  it('at 2026-03-11T00:00Z no longer selects the one-day source', () => {
    expect(selectedIds(config, DAY_START + 48 * TICK_MS)).toEqual(['src-a', 'src-b', 'src-f']);
  });

  it('keeps the order of the file, not a sorted order', () => {
    const reversed: SourcesConfig = { ...config, sources: [...config.sources].reverse() };
    expect(selectedIds(reversed, DAY_START)).toEqual(['src-g', 'src-f', 'src-b', 'src-a']);
  });

  it('selects nothing when every source is candidate or retired', () => {
    const inactive: SourcesConfig = { ...config, sources: [c, d] };
    expect(selectSources(inactive, DAY_START)).toEqual([]);
  });

  it('selects nothing from an empty file', () => {
    expect(selectSources({ ...config, sources: [] }, DAY_START)).toEqual([]);
  });
});
