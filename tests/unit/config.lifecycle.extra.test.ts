// Decisions on edge cases in docs/decisions/0001 for the lifecycle (C17), settled after the
// first tests: a local date that cannot be computed, and a hand-built source whose date is
// not a real YYYY-MM-DD date. In both cases the source is not fetchable.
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
const UNUSABLE_ZONE = 'Nowhere/Invented_Zone';
// 2026-03-15T12:00Z: inside 2026-03-10..2026-03-20.
const INSIDE = Date.UTC(2026, 2, 15, 12, 0, 0, 0);
// No source below was ever checked, so each is due on any tick (docs/decisions/0009); only
// whether it is fetchable decides.
const NEVER_CHECKED: ReadonlyMap<SourceId, number> = new Map();

const source = (overrides: Partial<Source> = {}): Source => ({
  id: asSourceId('src-lx1'),
  status: 'active',
  adapter: 'feed',
  url: 'https://bulletin.lakemoor.example/feed.xml',
  cadenceMinutes: 30,
  authority: 'secondary',
  roleTitlesApply: false,
  ...overrides,
});

const configWith = (timeZone: string, sources: ReadonlyArray<Source>): SourcesConfig => ({
  tickMinutes: 30,
  timeZone,
  sources,
});

const WITHOUT_DATES = source();
const WITH_DATES = source({
  id: asSourceId('src-lx2'),
  activeFrom: '2026-03-10',
  activeUntil: '2026-03-20',
});

describe('the local date cannot be computed: not fetchable, with or without dates', () => {
  const unknowable: ReadonlyArray<readonly [string, string, number]> = [
    ['an unusable zone', UNUSABLE_ZONE, INSIDE],
    ['NaN', UTC, Number.NaN],
    ['Infinity', UTC, Number.POSITIVE_INFINITY],
    ['-Infinity', UTC, Number.NEGATIVE_INFINITY],
  ];

  for (const [name, timeZone, at] of unknowable) {
    for (const [label, s] of [
      ['without dates', WITHOUT_DATES],
      ['with dates', WITH_DATES],
    ] as const) {
      it(`${name}, ${label}: not fetchable`, () => {
        expect(isFetchable(s, configWith(timeZone, [s]), at)).toBe(false);
      });
    }

    it(`${name}: selectSources returns nothing`, () => {
      const config = configWith(timeZone, [WITHOUT_DATES, WITH_DATES]);
      expect(selectSources(config, at, NEVER_CHECKED)).toEqual([]);
    });
  }

  it('the same sources are fetchable and selected with a usable zone and a finite instant', () => {
    const config = configWith(UTC, [WITHOUT_DATES, WITH_DATES]);
    expect(isFetchable(WITHOUT_DATES, config, INSIDE)).toBe(true);
    expect(isFetchable(WITH_DATES, config, INSIDE)).toBe(true);
    expect(selectSources(config, INSIDE, NEVER_CHECKED)).toEqual([WITHOUT_DATES, WITH_DATES]);
  });
});

describe('a hand-built source whose date is not a real YYYY-MM-DD date is not fetchable', () => {
  // 2026-03-25T12:00Z: after 2026-03-20, so a correctly written active_until would end it,
  // and after any start date below, so a correctly written active_from would allow it.
  const AFTER = Date.UTC(2026, 2, 25, 12, 0, 0, 0);

  const cases: ReadonlyArray<readonly [string, Partial<Source>]> = [
    ['active_until 2026-3-20 (no zero padding)', { activeUntil: '2026-3-20' }],
    ['active_from as an empty string', { activeFrom: '' }],
    ['active_from 2026-02-30 (no such day)', { activeFrom: '2026-02-30' }],
    ['active_until with a time part', { activeUntil: '2026-12-31T00:00:00Z' }],
    ['active_from 2026/03/01', { activeFrom: '2026/03/01' }],
  ];

  for (const [name, dates] of cases) {
    it(`${name}: not fetchable, and not selected`, () => {
      const s = source(dates);
      const config = configWith(UTC, [s]);
      expect(isFetchable(s, config, AFTER)).toBe(false);
      expect(selectSources(config, AFTER, NEVER_CHECKED)).toEqual([]);
    });
  }

  it('the neighbouring well-formed dates give the expected answers', () => {
    const config = configWith(UTC, []);
    expect(isFetchable(source({ activeUntil: '2026-03-20' }), config, AFTER)).toBe(false);
    expect(isFetchable(source({ activeUntil: '2026-03-25' }), config, AFTER)).toBe(true);
    expect(isFetchable(source({ activeFrom: '2026-03-01' }), config, AFTER)).toBe(true);
  });
});
