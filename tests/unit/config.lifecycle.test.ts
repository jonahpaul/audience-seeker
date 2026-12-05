// Criterion 6 of docs/decisions/0001: which sources may be fetched (C17), and a worked example
// of selectSources with the stored check times of docs/decisions/0009. 0001's criterion 7 (the
// cadence table) is replaced by 0009; its cases are in tests/unit/config.due.test.ts. Every
// instant is fixed with Date.UTC, and the comment next to each case gives the local calendar
// time by hand so a reader can check the expectation without running code.
import { describe, expect, it } from '@effect/vitest';

import {
  isFetchable,
  selectSources,
  type Source,
  type SourceId,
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

// 0001's cadence table (criterion 7) is replaced by docs/decisions/0009: the cases for isDue
// and tickStart are in tests/unit/config.due.test.ts.
const TICK_MS = 30 * 60_000;
const DAY_START = Date.UTC(2026, 2, 10, 0, 0, 0, 0);

const NEVER_CHECKED: ReadonlyMap<SourceId, number> = new Map();

/** Every source of the configuration checked at `at`. */
const allCheckedAt = (config: SourcesConfig, at: number): ReadonlyMap<SourceId, number> =>
  new Map(config.sources.map((s: Source) => [s.id, at] as const));

describe('selectSources, worked example (0001 criterion 8; 0009 criterion 2)', () => {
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
  const selectedIds = (
    cfg: SourcesConfig,
    at: number,
    checked: ReadonlyMap<SourceId, number>,
  ): ReadonlyArray<string> => selectSources(cfg, at, checked).map((s: Source) => s.id);
  const checkedAtDayStart = allCheckedAt(config, DAY_START);

  it('never checked, at 2026-03-10T00:00Z: every active, in-date source in file order', () => {
    // c candidate, d retired, e ended on 2026-03-09; the rest were never checked.
    expect(selectSources(config, DAY_START, NEVER_CHECKED)).toEqual([a, b, f, g]);
  });

  it('never checked, at 2026-03-10T00:30Z: still every active, in-date source', () => {
    // 0001 would have skipped b and f here; with no stored check they are due on any tick.
    expect(selectSources(config, DAY_START + TICK_MS, NEVER_CHECKED)).toEqual([a, b, f, g]);
  });

  it('all checked at 00:00Z, at 00:30Z: only the 30-minute sources still in date', () => {
    expect(selectedIds(config, DAY_START + TICK_MS, checkedAtDayStart)).toEqual(['src-a', 'src-g']);
  });

  it('all checked at 00:00Z, at 00:59:59.999Z: still only the 30-minute sources', () => {
    const at = DAY_START + 2 * TICK_MS - 1;
    expect(selectedIds(config, at, checkedAtDayStart)).toEqual(['src-a', 'src-g']);
  });

  it('all checked at 00:00Z, at 01:00Z: the hourly source is due again', () => {
    const at = DAY_START + 2 * TICK_MS;
    expect(selectedIds(config, at, checkedAtDayStart)).toEqual(['src-a', 'src-b', 'src-g']);
  });

  it('all checked at 00:00Z, at 2026-03-11T00:00Z: the one-day source is out of its dates', () => {
    const at = DAY_START + 48 * TICK_MS;
    expect(selectedIds(config, at, checkedAtDayStart)).toEqual(['src-a', 'src-b', 'src-f']);
  });

  it('all checked at 00:00Z, at 00:00Z: nothing is due again in the same slot', () => {
    expect(selectSources(config, DAY_START, checkedAtDayStart)).toEqual([]);
  });

  it('a check stored later than now is not trusted: that source is selected', () => {
    const checked = new Map(checkedAtDayStart);
    checked.set(b.id, DAY_START + 3 * TICK_MS);
    expect(selectedIds(config, DAY_START + TICK_MS, checked)).toEqual(['src-a', 'src-b', 'src-g']);
  });

  it('a stored check of a candidate, retired or ended source does not select it', () => {
    // Long ago, so each would be due; status and dates still keep them out.
    const longAgo = allCheckedAt(config, DAY_START - 30 * 48 * TICK_MS);
    expect(selectedIds(config, DAY_START, longAgo)).toEqual(['src-a', 'src-b', 'src-f', 'src-g']);
  });

  it('an entry for a source that is not configured changes nothing', () => {
    const checked = new Map(checkedAtDayStart);
    checked.set(asSourceId('src-gone'), DAY_START - 48 * TICK_MS);
    expect(selectedIds(config, DAY_START + TICK_MS, checked)).toEqual(['src-a', 'src-g']);
  });

  it('keeps the order of the file, not a sorted order', () => {
    const reversed: SourcesConfig = { ...config, sources: [...config.sources].reverse() };
    expect(selectedIds(reversed, DAY_START, NEVER_CHECKED)).toEqual([
      'src-g',
      'src-f',
      'src-b',
      'src-a',
    ]);
  });

  it('selects nothing when every source is candidate or retired', () => {
    const inactive: SourcesConfig = { ...config, sources: [c, d] };
    expect(selectSources(inactive, DAY_START, NEVER_CHECKED)).toEqual([]);
  });

  it('selects nothing from an empty file', () => {
    expect(selectSources({ ...config, sources: [] }, DAY_START, NEVER_CHECKED)).toEqual([]);
  });
});
