// Criteria 5, 6, 7 and 10 of docs/decisions/0005 (C24, and the rendering parts of C02 and
// C12): the dashboard against a hand-written file, the section boundaries, the limits and
// empty states, and the absence of any time of day. The records are in
// tests/support/dashboard-data.ts; every name, place and host is invented.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import type { Evidence } from '../../src/domain/records.js';
import {
  addDays,
  dashboard,
  entryCount,
  FIXTURE_INPUT,
  healthOf,
  makeRecord,
  sectionLines,
  type DashboardInputShape,
} from '../support/dashboard-data.js';
import { inertRemainder } from '../support/markdown-scan.js';
import { deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-03-14';
const NEW = 'New in the last seven days';
const EARLIER = 'Earlier leads';
const HEALTH = 'Source health';

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/dashboard/${name}`, import.meta.url), 'utf8');

const inputOf = (fields: Partial<DashboardInputShape>): DashboardInputShape => ({
  today: TODAY,
  evidence: [],
  health: [],
  latestDigest: null,
  ...fields,
});

describe('the hand-built dashboard (criterion 5)', () => {
  const expected = fixture('dashboard.md.txt');

  it('the expected file ends with one line feed and has no trailing spaces', () => {
    expect(expected.endsWith('\n')).toBe(true);
    expect(expected.endsWith('\n\n')).toBe(false);
    expect(expected).not.toMatch(/[ \t]$/m);
    expect(expected.includes('\r')).toBe(false);
  });

  it('equals the expected file byte for byte, without changing its input', () => {
    expect(dashboard(deepFreeze(FIXTURE_INPUT))).toBe(expected);
  });

  it('starts with the generated-file notice', () => {
    expect(dashboard(FIXTURE_INPUT).split('\n')[0]).toBe(
      '> Generated file. Hand edits are overwritten. Notes go in `docs/`.',
    );
  });
});

describe('section boundaries (criterion 6)', () => {
  // Every row also holds two records far in the past, so the older-records line is always
  // there and always plural: 2, or 3 when the row's record is older too.
  const pastA = makeRecord('01', '2020-01-01', { title: 'Far past one' });
  const pastB = makeRecord('02', '2020-01-02', { title: 'Far past two' });

  // [description, today, firstSeen, section]. Dates worked out by hand: 2026-03-14 minus 6
  // is 03-08, minus 7 is 03-07, minus 89 is 2025-12-15, minus 90 is 2025-12-14. 2028 is a
  // leap year: 2028-03-01 minus 6 is 02-24 and minus 7 is 02-23.
  const rows: ReadonlyArray<readonly [string, string, string, 'new' | 'earlier' | 'older']> = [
    ['today', TODAY, '2026-03-14', 'new'],
    ['six days before', TODAY, '2026-03-08', 'new'],
    ['seven days before', TODAY, '2026-03-07', 'earlier'],
    ['89 days before', TODAY, '2025-12-15', 'earlier'],
    ['90 days before', TODAY, '2025-12-14', 'older'],
    ['the day after today', TODAY, '2026-03-15', 'new'],
    ['a year after today', TODAY, '2027-03-14', 'new'],
    ['six days before, across 29 February', '2028-03-01', '2028-02-24', 'new'],
    ['seven days before, across 29 February', '2028-03-01', '2028-02-23', 'earlier'],
  ];

  it('checks the hand-worked dates', () => {
    expect(addDays(TODAY, -6)).toBe('2026-03-08');
    expect(addDays(TODAY, -89)).toBe('2025-12-15');
    expect(addDays('2028-03-01', -7)).toBe('2028-02-23');
  });

  for (const [description, today, firstSeen, section] of rows) {
    it(`${description} (${firstSeen}, today ${today}) is ${section}`, () => {
      const record = makeRecord('b0', firstSeen, { title: 'Boundary record' });
      const out = dashboard(inputOf({ today, evidence: [pastA, record, pastB] }));
      const marker = '  - Title: ` Boundary record `';
      expect(sectionLines(out, NEW).includes(marker)).toBe(section === 'new');
      expect(sectionLines(out, EARLIER).includes(marker)).toBe(section === 'earlier');
      const older = section === 'older' ? 3 : 2;
      expect(sectionLines(out, EARLIER).at(-1)).toBe(
        `${String(older)} older records are in state/evidence.json.`,
      );
      expect(out).not.toContain('Far past');
    });
  }
});

describe('limits and empty states (criterion 7)', () => {
  /** n records, all first seen on `firstSeen`, with unknown publishedAt, so ordered by id. */
  const many = (n: number, firstSeen: string, prefix: string): ReadonlyArray<Evidence> =>
    Array.from({ length: n }, (_, i) => {
      const index = String(i).padStart(3, '0');
      return makeRecord(`${prefix}${index}`, firstSeen, { title: `Record ${prefix}${index}` });
    });

  it('lists at most 100 records in a section and then says how many more there are', () => {
    // 101 new records: ids ev-a000… to ev-a100…, so the one with the highest id is left out.
    // 100 earlier records: exactly the limit, so no line follows.
    const evidence = [...many(101, TODAY, 'a'), ...many(100, '2026-03-01', 'b')];
    const out = dashboard(inputOf({ evidence: [...evidence].reverse() }));
    const fresh = sectionLines(out, NEW);
    expect(entryCount(fresh)).toBe(100);
    expect(fresh).toContain('  - Title: ` Record a099 `');
    expect(fresh).not.toContain('  - Title: ` Record a100 `');
    expect(fresh.at(-1)).toBe('And 1 more.');
    const earlier = sectionLines(out, EARLIER);
    expect(entryCount(earlier)).toBe(100);
    expect(earlier.some((line) => line.startsWith('And '))).toBe(false);
  });

  it('counts the records past the limit', () => {
    const out = dashboard(inputOf({ evidence: many(137, '2026-03-02', 'c') }));
    expect(sectionLines(out, EARLIER).at(-1)).toBe('And 37 more.');
  });

  it('writes the older-records line when all records are older, none when none is', () => {
    const old = dashboard(inputOf({ evidence: many(3, '2025-01-01', 'd') }));
    expect(entryCount(sectionLines(old, EARLIER))).toBe(0);
    expect(sectionLines(old, EARLIER).at(-1)).toBe('3 older records are in state/evidence.json.');
    const recent = dashboard(inputOf({ evidence: many(3, '2026-03-01', 'e') }));
    expect(recent).not.toContain('older record');
  });

  it('writes the whole file for an empty state, with no digest yet', () => {
    expect(dashboard(inputOf({}))).toBe(
      [
        '> Generated file. Hand edits are overwritten. Notes go in `docs/`.',
        '',
        '# Dashboard',
        '',
        'As of 2026-03-14. No digest yet.',
        '',
        `## ${NEW}`,
        '',
        'None.',
        '',
        `## ${EARLIER}`,
        '',
        'None.',
        '',
        `## ${HEALTH}`,
        '',
        'No source has run yet.',
        '',
      ].join('\n'),
    );
  });

  it('counts sources that are ok and lists none when all are', () => {
    const health = [healthOf('src-002', 'ok', '2026-03-01'), healthOf('src-001', 'ok', TODAY)];
    expect(sectionLines(dashboard(inputOf({ health })), HEALTH)).toEqual(['2 sources ok.']);
  });

  it('says 0 sources ok, then lists every source by id, when none is ok', () => {
    const health = [
      healthOf('src-9', 'failing', '2026-03-02'),
      healthOf('src-10', 'format_changed', '2026-03-03'),
    ];
    // 'src-10' sorts before 'src-9' by code unit.
    expect(sectionLines(dashboard(inputOf({ health })), HEALTH)).toEqual([
      '0 sources ok.',
      '- ` src-10 `: format changed since 2026-03-03',
      '- ` src-9 `: failing since 2026-03-02',
    ]);
  });

  describe('the latest digest', () => {
    const asOf = (latestDigest: string | null): string | undefined => {
      const lines = dashboard(inputOf({ latestDigest })).split('\n');
      return lines.find((line) => line.startsWith('As of '));
    };

    it('links to a real date', () => {
      expect(asOf('2026-03-13')).toBe('As of 2026-03-14. [Latest digest](digest/2026-03-13.md)');
    });

    const malformed: ReadonlyArray<string | null> = [
      null,
      '',
      '2026-02-30',
      '2026-3-14',
      '20260314',
      '2026-03-14 ',
      '2026-03-14.md',
      '../2026-03-14',
      '2026-03-14)[x](https://lure.example/',
    ];
    for (const value of malformed) {
      it(`says no digest yet for ${JSON.stringify(value)}`, () => {
        expect(asOf(value)).toBe('As of 2026-03-14. No digest yet.');
      });
    }
  });
});

describe('no time of day (criterion 10)', () => {
  const TIME = /\d{1,2}:\d{2}/;

  it('the criterion 5 output has a time only inside published … UTC fields', () => {
    const out = dashboard(FIXTURE_INPUT);
    const withoutPublished = out.replace(/published \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/g, '');
    expect(out).toMatch(/published 2026-03-13 18:30 UTC/);
    expect(withoutPublished).not.toMatch(TIME);
  });

  it('no field but publishedAt can add one outside a code span or link', () => {
    // Times planted in every other field, cast past the types where they are narrower. The
    // first record keeps a real firstSeen so that it is listed; the second plants one there.
    const record = {
      ...makeRecord('77', TODAY),
      id: 'ev-18:30',
      source: 'src-18:30',
      authority: '18:30',
      match: '07:05',
      itemKey: 'key 18:30',
      url: 'https://news.harborvale.example/at/18:30',
      title: 'Doors open at 18:30',
      excerpt: 'Mara Quill speaks from 07:05 to 9:15.',
      contentHash: '18:30',
    } as unknown as Evidence;
    const datedAtTime = makeRecord('78', '2026-03-14T18:30', { title: 'From 07:05' });
    const health = [{ ...healthOf('src-001', 'failing', TODAY), since: '2026-03-14 18:30' }];
    const out = dashboard(
      inputOf({ evidence: [record, datedAtTime], health, latestDigest: '2026-03-14T18:30' }),
    );
    expect(out).toContain('` Doors open at 18:30 `');
    expect(inertRemainder(out)).not.toMatch(TIME);
  });
});
