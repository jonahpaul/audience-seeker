// docs/decisions/0016, rules 2 and 3, on the pure age test `isTooOld`: the edge to the millisecond,
// a date read exactly as the evidence record reads it (0004) and nothing else, and a hand-built
// limit or start that the decoder would never give, which drops nothing.
// Every name and host is invented; hosts are under .example.
import { describe, expect, it } from '@effect/vitest';

import type { Source } from '../../src/domain/config.js';
import { isTooOld, makeEvidence, type FeedItem } from '../../src/domain/records.js';
import type { SubjectConfig } from '../../src/domain/subject.js';
import { asSourceId } from '../support/config-checks.js';

const DAY = 86_400_000;
const START = Date.UTC(2026, 2, 14, 20, 0, 0, 0);
/** A start late enough that every date the record can read is far older than a 1-day limit. */
const LATE_START = Date.UTC(9999, 11, 31, 23, 59, 59, 999) + 30 * DAY;

describe('the edge (rule 2)', () => {
  it('exactly limit x 24 h before the start is kept; one millisecond older is too old', () => {
    expect(isTooOld('2026-02-12T20:00:00.000Z', 30, START)).toBe(false);
    expect(isTooOld('2026-02-12T19:59:59.999Z', 30, START)).toBe(true);
    expect(isTooOld('2026-03-13T20:00:00Z', 1, START)).toBe(false);
    expect(isTooOld('2026-03-13T19:59:59.999Z', 1, START)).toBe(true);
  });

  it('a date at or after the start is kept', () => {
    expect(isTooOld('2026-03-14T20:00:00Z', 1, START)).toBe(false);
    expect(isTooOld('2126-03-14T20:00:00Z', 1, START)).toBe(false);
  });

  it('an RFC 822 date with a named zone is read with its offset', () => {
    // 2026-02-12T19:30:00 EST is 2026-02-13T00:30:00Z: inside a 30-day limit.
    expect(isTooOld('Thu, 12 Feb 2026 19:30:00 EST', 30, START)).toBe(false);
    // 2026-02-12T14:59:59 EST is 2026-02-12T19:59:59Z: one second past the edge.
    expect(isTooOld('Thu, 12 Feb 2026 14:59:59 EST', 30, START)).toBe(true);
  });
});

describe('unknown stays unknown (rule 3)', () => {
  // Each would be read as long ago by the platform's lenient parser.
  const UNREADABLE: ReadonlyArray<string> = [
    '2019-06-01',
    '2019-06-01T10:00:00',
    '2025-02-30T10:00:00Z',
    '2001-01-01t00:00:00z',
    '2001-01-01 00:00:00Z',
    'Mon, 01 Jan 2001 00:00:00',
    'January 1, 2001',
    '978307200000',
    // A year pushed below 0000 by its offset has no stored form, so it is unknown.
    '0000-01-01T00:30:00+01:00',
    '',
  ];

  it('no date is never too old', () => {
    expect(isTooOld(null, 1, START)).toBe(false);
  });

  for (const text of UNREADABLE) {
    it(`${JSON.stringify(text)} is never too old`, () => {
      expect(isTooOld(text, 1, START)).toBe(false);
    });
  }
});

describe('"readable" means what the evidence record means (0004)', () => {
  const SUBJECT: SubjectConfig = { names: ['Mara Quill'], roleTitles: [], excerptChars: 280 };
  const SOURCE: Source = {
    id: asSourceId('src-402'),
    status: 'active',
    adapter: 'feed',
    url: 'https://notes.wrenhollow.example/feed.xml',
    cadenceMinutes: 60,
    authority: 'major_news',
    roleTitlesApply: false,
  };
  const storedDateOf = (publishedAt: string): string | null | undefined =>
    makeEvidence({
      item: {
        key: 'note-1',
        url: null,
        title: 'Mara Quill opens the boat shed',
        text: 'Tea after.',
        publishedAt,
      } satisfies FeedItem,
      source: SOURCE,
      subject: SUBJECT,
      timeZone: 'Etc/UTC',
      today: '2026-03-15',
    })?.publishedAt;

  const TEXTS: ReadonlyArray<string> = [
    '2001-01-01T00:00:00Z',
    '2001-01-01T00:00Z',
    '2001-01-01T00:00:00.123456789+05:30',
    '2001-01-01T00:00:00-23:59',
    '2001-01-01T00:00:00+24:00',
    '2001-01-01T24:00:00Z',
    '2001-02-29T00:00:00Z',
    '2000-02-29T00:00:00Z',
    'Mon, 01 Jan 2001 00:00:00 GMT',
    'mon, 01 jan 2001 00:00 pdt',
    '1 Jan 2001 00:00:00 +0100',
    'Mon, 01 Jan 2001 00:00:00 XYZ',
    '9999-12-31T23:59:59Z',
    '9999-12-31T23:00:00-02:00',
    '0000-01-01T00:00:00Z',
    '0000-01-01T00:30:00+01:00',
    '2019-06-01',
    'not long ago',
  ];

  for (const text of TEXTS) {
    it(`${JSON.stringify(text)}: too old under a 1-day limit exactly when the record keeps a date`, () => {
      const stored = storedDateOf(text);
      expect(stored, 'the item mentions the subject').not.toBeUndefined();
      expect(isTooOld(text, 1, LATE_START)).toBe(stored !== null);
    });
  }
});

describe('a hand-built limit or start the decoder never gives drops nothing', () => {
  const FAR = '1990-01-01T00:00:00Z'; // older than any limit at START

  it('control: the same date is too old under the largest decoded limit', () => {
    expect(isTooOld(FAR, 3650, START)).toBe(true);
    expect(isTooOld(FAR, 1, START)).toBe(true);
  });

  const LIMITS: ReadonlyArray<number> = [
    0,
    -0,
    -1,
    1.5,
    29.999,
    3651,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const limit of LIMITS) {
    it(`a limit of ${String(limit)} keeps even a far older entry`, () => {
      expect(isTooOld(FAR, limit, START)).toBe(false);
      expect(isTooOld('2126-01-01T00:00:00Z', limit, START)).toBe(false);
    });
  }

  for (const start of [Number.NaN, Number.POSITIVE_INFINITY, 1e300, START + 0.5]) {
    it(`a start of ${String(start)} keeps every entry`, () => {
      expect(isTooOld(FAR, 30, start)).toBe(false);
    });
  }
});
