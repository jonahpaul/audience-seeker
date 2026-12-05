// Criteria 1 and 3 of docs/decisions/0009 (C17): when a source is due, and where a tick starts.
//
// A source's slots are as long as its cadence and counted from the Unix epoch:
// slot(t) = floor(t / (cadence_minutes x 60 000)). A source is due when it was never checked,
// when its `checked` is later than now, or when now is in a later slot than `checked`. A
// cadence that is not a positive finite number is never due. Every instant is fixed with
// Date.UTC; the comment beside each one gives the UTC time by hand.
//
// Slot starts used below. 30 minutes: every :00 and :30 UTC. 60 minutes: every UTC hour.
// 120 minutes: every even UTC hour (a UTC day is 12 such slots, and days start on a multiple
// of two hours from the epoch). 1440 minutes: every UTC midnight.
import { describe, expect, it } from '@effect/vitest';
import fc from 'fast-check';

import { isDue, tickStart, type Source, type SourcesConfig } from '../../src/domain/config.js';
import { asSourceId } from '../support/config-checks.js';
import { pbtParams } from '../support/pbt.js';

const MINUTE = 60_000;

const source = (overrides: Partial<Source> = {}): Source => ({
  id: asSourceId('src-due1'),
  status: 'active',
  adapter: 'feed',
  url: 'https://notices.lakemoor.example/feed.xml',
  cadenceMinutes: 30,
  authority: 'secondary',
  roleTitlesApply: false,
  ...overrides,
});

const configFor = (tickMinutes: number, timeZone = 'Etc/UTC'): SourcesConfig => ({
  tickMinutes,
  timeZone,
  sources: [],
});

interface CadenceRow {
  readonly cadenceMinutes: number;
  /** The first millisecond of one slot of this cadence. */
  readonly slotStart: number;
  readonly label: string;
}

const ROWS: ReadonlyArray<CadenceRow> = [
  { cadenceMinutes: 30, slotStart: Date.UTC(2026, 2, 10, 10, 30, 0, 0), label: '10:30Z' },
  { cadenceMinutes: 60, slotStart: Date.UTC(2026, 2, 10, 10, 0, 0, 0), label: '10:00Z' },
  { cadenceMinutes: 120, slotStart: Date.UTC(2026, 2, 10, 10, 0, 0, 0), label: '10:00Z' },
  { cadenceMinutes: 1440, slotStart: Date.UTC(2026, 2, 10, 0, 0, 0, 0), label: '00:00Z' },
];

describe('isDue follows the slot rule for each cadence (criterion 1)', () => {
  for (const { cadenceMinutes, slotStart: start, label } of ROWS) {
    const len = cadenceMinutes * MINUTE;
    const last = start + len - 1;
    const s = source({ cadenceMinutes });

    describe(`cadence ${String(cadenceMinutes)} minutes, slot starting 2026-03-10 ${label}`, () => {
      it('never checked: due at the first and the last millisecond of the slot', () => {
        expect(isDue(s, start, null)).toBe(true);
        expect(isDue(s, last, null)).toBe(true);
      });

      it('checked at the first millisecond of this slot: not due at its first millisecond', () => {
        expect(isDue(s, start, start)).toBe(false);
      });

      it('checked at the first millisecond of this slot: not due at its last millisecond', () => {
        expect(isDue(s, last, start)).toBe(false);
      });

      it('checked in the middle of this slot: not due later in the slot', () => {
        const middle = start + Math.floor(len / 2);
        expect(isDue(s, middle, middle)).toBe(false);
        expect(isDue(s, last, middle)).toBe(false);
      });

      it('checked at the last millisecond of this slot: not due at that same millisecond', () => {
        expect(isDue(s, last, last)).toBe(false);
      });

      it('checked in the previous slot: due at the first millisecond of this one', () => {
        expect(isDue(s, start, start - len)).toBe(true);
        expect(isDue(s, start, start - 1)).toBe(true);
      });

      it('checked in the previous slot: one millisecond earlier it was still not due', () => {
        expect(isDue(s, start - 1, start - len)).toBe(false);
      });

      it('checked several slots ago: due, anywhere in this slot', () => {
        expect(isDue(s, start, start - 5 * len)).toBe(true);
        expect(isDue(s, start + 12, start - 3 * len + 7)).toBe(true);
        expect(isDue(s, last, start - 40 * len)).toBe(true);
      });

      it('checked later than now is not trusted: due', () => {
        // One millisecond later, inside the same slot.
        expect(isDue(s, start, start + 1)).toBe(true);
        // In the next slot, and far in the future.
        expect(isDue(s, start, start + len)).toBe(true);
        expect(isDue(s, last, start + 10 * len)).toBe(true);
      });
    });
  }
});

describe('isDue with a cadence that is not a positive finite number (criterion 1)', () => {
  const now = Date.UTC(2026, 2, 10, 10, 0, 0, 0);
  const bad: ReadonlyArray<readonly [string, number]> = [
    ['0', 0],
    ['-30', -30],
    ['-1440', -1440],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
  ];
  const checkedTimes: ReadonlyArray<readonly [string, number | null]> = [
    ['never checked', null],
    ['checked a week ago', now - 7 * 86_400_000],
    ['checked an hour later than now', now + 60 * MINUTE],
  ];
  for (const [name, cadenceMinutes] of bad) {
    for (const [when, checked] of checkedTimes) {
      it(`cadence ${name}, ${when}: never due`, () => {
        expect(isDue(source({ cadenceMinutes }), now, checked)).toBe(false);
      });
    }
  }
});

describe('worked examples (criteria 1, 5 and 6 at the level of isDue)', () => {
  it('a 60-minute source checked at 19:00Z is due at 20:40Z, and not at 20:55Z after 20:30Z', () => {
    const hourly = source({ cadenceMinutes: 60 });
    expect(isDue(hourly, Date.UTC(2026, 2, 14, 20, 40), Date.UTC(2026, 2, 14, 19, 0))).toBe(true);
    expect(isDue(hourly, Date.UTC(2026, 2, 14, 20, 55), Date.UTC(2026, 2, 14, 20, 30))).toBe(false);
  });

  it('a 1440-minute source checked three days ago is due at any time of the day', () => {
    const daily = source({ cadenceMinutes: 1440 });
    const checked = Date.UTC(2026, 2, 11, 20, 0);
    for (const [hour, minute, second, ms] of [
      [0, 0, 0, 0],
      [6, 30, 0, 0],
      [13, 15, 0, 0],
      [23, 59, 59, 999],
    ] as const) {
      expect(isDue(daily, Date.UTC(2026, 2, 14, hour, minute, second, ms), checked)).toBe(true);
    }
  });

  it('a 1440-minute source checked at 00:00Z today is not due until 00:00Z tomorrow', () => {
    const daily = source({ cadenceMinutes: 1440 });
    const checked = Date.UTC(2026, 2, 14, 0, 0);
    expect(isDue(daily, Date.UTC(2026, 2, 14, 23, 59, 59, 999), checked)).toBe(false);
    expect(isDue(daily, Date.UTC(2026, 2, 15, 0, 0, 0, 0), checked)).toBe(true);
  });

  it('a changed cadence needs no migration: both sides use the new cadence', () => {
    // Checked at 10:30Z as a 30-minute source, then configured as a 60-minute source.
    const checked = Date.UTC(2026, 2, 10, 10, 30);
    const hourly = source({ cadenceMinutes: 60 });
    expect(isDue(hourly, Date.UTC(2026, 2, 10, 10, 45), checked)).toBe(false);
    expect(isDue(hourly, Date.UTC(2026, 2, 10, 11, 0), checked)).toBe(true);
    // The other way round: checked at 10:00Z as an hourly source, now every 30 minutes.
    const halfHourly = source({ cadenceMinutes: 30 });
    expect(isDue(halfHourly, Date.UTC(2026, 2, 10, 10, 29), Date.UTC(2026, 2, 10, 10, 0))).toBe(
      false,
    );
    expect(isDue(halfHourly, Date.UTC(2026, 2, 10, 10, 30), Date.UTC(2026, 2, 10, 10, 0))).toBe(
      true,
    );
  });

  it('ignores status and dates: a retired source out of its dates follows the same rule', () => {
    const now = Date.UTC(2026, 2, 10, 10, 0);
    for (const extra of [
      { status: 'retired' as const },
      { status: 'candidate' as const },
      { activeUntil: '2026-01-31' },
      { activeFrom: '2027-01-01' },
    ]) {
      const s = source({ cadenceMinutes: 60, ...extra });
      expect(isDue(s, now, null)).toBe(true);
      expect(isDue(s, now, now - 60 * MINUTE)).toBe(true);
      expect(isDue(s, now + 59 * MINUTE, now)).toBe(false);
    }
  });
});

describe('tickStart: the largest multiple of the tick length not after the instant (criterion 3)', () => {
  const cases: ReadonlyArray<readonly [string, number, number, number]> = [
    // [name, tick minutes, instant, expected]
    [
      '30-minute tick, 20:00:00.000Z is its own start',
      30,
      Date.UTC(2026, 2, 14, 20, 0, 0, 0),
      Date.UTC(2026, 2, 14, 20, 0, 0, 0),
    ],
    [
      '30-minute tick, 20:12:34.567Z',
      30,
      Date.UTC(2026, 2, 14, 20, 12, 34, 567),
      Date.UTC(2026, 2, 14, 20, 0, 0, 0),
    ],
    [
      '30-minute tick, 20:29:59.999Z',
      30,
      Date.UTC(2026, 2, 14, 20, 29, 59, 999),
      Date.UTC(2026, 2, 14, 20, 0, 0, 0),
    ],
    [
      '30-minute tick, 20:30:00.000Z',
      30,
      Date.UTC(2026, 2, 14, 20, 30, 0, 0),
      Date.UTC(2026, 2, 14, 20, 30, 0, 0),
    ],
    [
      '30-minute tick, 20:40:00.000Z',
      30,
      Date.UTC(2026, 2, 14, 20, 40, 0, 0),
      Date.UTC(2026, 2, 14, 20, 30, 0, 0),
    ],
    [
      '60-minute tick, 20:59:59.999Z',
      60,
      Date.UTC(2026, 2, 14, 20, 59, 59, 999),
      Date.UTC(2026, 2, 14, 20, 0, 0, 0),
    ],
    [
      '1-minute tick, 20:00:59.999Z',
      1,
      Date.UTC(2026, 2, 14, 20, 0, 59, 999),
      Date.UTC(2026, 2, 14, 20, 0, 0, 0),
    ],
    [
      '1440-minute tick, 23:59:59.999Z is in the day that started at 00:00Z',
      1440,
      Date.UTC(2026, 2, 14, 23, 59, 59, 999),
      Date.UTC(2026, 2, 14, 0, 0, 0, 0),
    ],
    // 7 minutes is 420 000 ms; 1 260 005 is 3 x 420 000 + 5.
    ['7-minute tick, 5 ms after its third multiple', 7, 1_260_005, 1_260_000],
    ['30-minute tick, the epoch itself', 30, 0, 0],
    // Before the epoch the start is still not after the instant (a floor, not a truncation).
    ['30-minute tick, one millisecond before the epoch', 30, -1, -1_800_000],
  ];
  for (const [name, tickMinutes, at, expected] of cases) {
    it(name, () => {
      expect(tickStart(configFor(tickMinutes), at)).toBe(expected);
    });
  }

  it('does not depend on the configured time zone', () => {
    const at = Date.UTC(2026, 2, 14, 23, 59, 59, 999);
    const midnight = Date.UTC(2026, 2, 14, 0, 0, 0, 0);
    for (const zone of ['Etc/GMT-10', 'Etc/GMT+10', 'Pacific/Auckland']) {
      expect(tickStart(configFor(1440, zone), at)).toBe(midnight);
      expect(tickStart(configFor(30, zone), at)).toBe(Date.UTC(2026, 2, 14, 23, 30, 0, 0));
    }
  });

  it('is a multiple of the tick, not after the instant, and less than one tick before it', () => {
    const START = Date.UTC(2025, 0, 1);
    const END = Date.UTC(2028, 0, 1);
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1440 }),
        fc.integer({ min: START, max: END }),
        (tickMinutes, at) => {
          const len = tickMinutes * MINUTE;
          const result = tickStart(configFor(tickMinutes), at);
          expect(Number.isSafeInteger(result)).toBe(true);
          expect(result % len).toBe(0);
          expect(result).toBeLessThanOrEqual(at);
          expect(at - result).toBeLessThan(len);
        },
      ),
      pbtParams(),
    );
  });
});
