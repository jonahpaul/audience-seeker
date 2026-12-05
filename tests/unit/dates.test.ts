// Criterion 2 of docs/decisions/0004: localDate and isRealDate, called directly. The tables in
// tests/unit/config.lifecycle.test.ts keep covering the same logic through config.ts.
// Every instant is fixed with Date.UTC; the comment gives the local time worked out by hand.
import { describe, expect, it } from '@effect/vitest';

import { isRealDate, localDate } from '../../src/domain/dates.js';

const local = (millis: number, timeZone: string): unknown => localDate(millis, timeZone);
const real = (value: string): unknown => isRealDate(value);

// IANA Etc/ names invert the sign: Etc/GMT-10 is UTC+10:00 and Etc/GMT+10 is UTC-10:00.
const AHEAD = 'Etc/GMT-10';
const BEHIND = 'Etc/GMT+10';
// Pacific/Auckland: +13 until 2026-04-04T14:00Z, then +12 until 2026-09-26T14:00Z, then +13.
const DST_ZONE = 'Pacific/Auckland';

interface LocalCase {
  readonly name: string;
  readonly at: number;
  readonly zone: string;
  readonly expected: string;
}

/** A case at the given UTC wall time; `month` counts from 1 here, unlike Date.UTC. */
const at = (
  name: string,
  zone: string,
  [year, month, day, hour, minute, second, ms]: readonly number[],
  expected: string,
): LocalCase => ({
  name,
  zone,
  at: Date.UTC(year ?? 0, (month ?? 1) - 1, day, hour, minute, second, ms),
  expected,
});

const LOCAL_CASES: ReadonlyArray<LocalCase> = [
  at('UTC, the epoch', 'Etc/UTC', [1970, 1, 1, 0, 0, 0, 0], '1970-01-01'),
  at('UTC, last millisecond of a day', 'Etc/UTC', [2026, 3, 9, 23, 59, 59, 999], '2026-03-09'),
  // 2026-03-09T13:59:59.999Z is 23:59:59.999 on 2026-03-09 at UTC+10.
  at('ahead, before local midnight', AHEAD, [2026, 3, 9, 13, 59, 59, 999], '2026-03-09'),
  // 2026-03-09T14:00Z is 00:00 on 2026-03-10 at UTC+10, while UTC still reads 2026-03-09.
  at('ahead, local midnight', AHEAD, [2026, 3, 9, 14, 0, 0, 0], '2026-03-10'),
  // 2026-03-10T09:59:59.999Z is 23:59:59.999 on 2026-03-09 at UTC-10.
  at('behind, before local midnight', BEHIND, [2026, 3, 10, 9, 59, 59, 999], '2026-03-09'),
  // 2026-03-10T10:00Z is 00:00 on 2026-03-10 at UTC-10.
  at('behind, local midnight', BEHIND, [2026, 3, 10, 10, 0, 0, 0], '2026-03-10'),
  // 2026-03-10T05:00Z is 2026-03-10 15:00 at UTC+10 and 2026-03-09 19:00 at UTC-10.
  at('behind, mid-morning UTC', BEHIND, [2026, 3, 10, 5, 0, 0, 0], '2026-03-09'),
  at('ahead, the same instant', AHEAD, [2026, 3, 10, 5, 0, 0, 0], '2026-03-10'),
  // April: 2026-04-05 runs from 2026-04-04T11:00Z (+13) to 2026-04-05T12:00Z (+12).
  at('Auckland April, before the day', DST_ZONE, [2026, 4, 4, 10, 59, 59, 999], '2026-04-04'),
  at('Auckland April, its first ms', DST_ZONE, [2026, 4, 4, 11, 0, 0, 0], '2026-04-05'),
  at('Auckland April, its last ms', DST_ZONE, [2026, 4, 5, 11, 59, 59, 999], '2026-04-05'),
  at('Auckland April, the next day', DST_ZONE, [2026, 4, 5, 12, 0, 0, 0], '2026-04-06'),
  // September: 2026-09-27 runs from 2026-09-26T12:00Z (+12) to 2026-09-27T11:00Z (+13).
  at('Auckland Sept, before the day', DST_ZONE, [2026, 9, 26, 11, 59, 59, 999], '2026-09-26'),
  at('Auckland Sept, its first ms', DST_ZONE, [2026, 9, 26, 12, 0, 0, 0], '2026-09-27'),
  at('Auckland Sept, its last ms', DST_ZONE, [2026, 9, 27, 10, 59, 59, 999], '2026-09-27'),
  at('Auckland Sept, the next day', DST_ZONE, [2026, 9, 27, 11, 0, 0, 0], '2026-09-28'),
];

describe('localDate (criterion 2)', () => {
  for (const c of LOCAL_CASES) {
    it(`${c.name}: ${c.expected}`, () => {
      expect(local(c.at, c.zone)).toBe(c.expected);
    });
  }

  it('the table instants are the ones the comments name', () => {
    expect(LOCAL_CASES[3]?.at).toBe(Date.parse('2026-03-09T14:00:00.000Z'));
    expect(LOCAL_CASES[9]?.at).toBe(Date.parse('2026-04-04T11:00:00.000Z'));
    expect(LOCAL_CASES[13]?.at).toBe(Date.parse('2026-09-26T12:00:00.000Z'));
  });

  const UNUSABLE_ZONES: ReadonlyArray<string> = ['Mars/Olympus_Mons', 'Not a zone', ''];
  for (const zone of UNUSABLE_ZONES) {
    it(`gives null for the unusable zone ${JSON.stringify(zone)}`, () => {
      expect(local(Date.UTC(2026, 2, 10, 12, 0, 0, 0), zone)).toBeNull();
    });
  }

  const NON_FINITE: ReadonlyArray<readonly [string, number]> = [
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['an instant past the end of the Date range', 8.64e15 + 1],
  ];
  for (const [name, millis] of NON_FINITE) {
    it(`gives null for ${name}`, () => {
      expect(local(millis, 'Etc/UTC')).toBeNull();
      expect(local(millis, DST_ZONE)).toBeNull();
    });
  }
});

describe('isRealDate (criterion 2)', () => {
  const CASES: ReadonlyArray<readonly [string, boolean]> = [
    ['2026-03-14', true],
    ['2026-01-01', true],
    ['2026-12-31', true],
    ['2026-04-30', true],
    ['2026-04-31', false],
    // 2028 is a leap year; 2026 is not; 2000 is (divisible by 400); 1900 is not (by 100).
    ['2028-02-29', true],
    ['2026-02-29', false],
    ['2026-02-28', true],
    ['2000-02-29', true],
    ['1900-02-29', false],
    ['2026-02-30', false],
    ['2026-13-01', false],
    ['2026-00-10', false],
    ['2026-01-00', false],
    ['2026-01-32', false],
    ['2026-1-05', false],
    ['26-01-05', false],
    ['2026/01/05', false],
    ['2026-01-05T00:00', false],
    ['2026-01-05T00:00:00.000Z', false],
    [' 2026-01-05', false],
    ['2026-01-05\n', false],
    ['+02026-01-05', false],
    ['２０２６-01-05', false],
    ['', false],
    ['not a date', false],
  ];
  for (const [value, expected] of CASES) {
    it(`${JSON.stringify(value)} is ${expected ? 'a real date' : 'not a real date'}`, () => {
      expect(real(value)).toBe(expected);
    });
  }
});
