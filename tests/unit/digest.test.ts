// Criterion 11 of docs/decisions/0005: the day's digest against a hand-written file, records
// and health entries from other days left out, and null when nothing changed that day. The
// hostile-text part of the criterion is in tests/property/dashboard.property.test.ts.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import {
  digest,
  entryCount,
  healthOf,
  makeRecord,
  RECORD_A,
  RECORD_B,
  RECORD_C,
  sectionLines,
  type DigestInputShape,
} from '../support/dashboard-data.js';
import { deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-03-14';

const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/dashboard/${name}`, import.meta.url), 'utf8');

const inputOf = (fields: Partial<DigestInputShape>): DigestInputShape => ({
  today: TODAY,
  evidence: [],
  health: [],
  ...fields,
});

/** Records and health entries that are all from other days, or ok. */
const OTHER_DAYS: DigestInputShape = inputOf({
  evidence: [RECORD_C, makeRecord('99', '2026-03-15'), makeRecord('98', '2026-03-13')],
  health: [
    healthOf('src-001', 'ok', TODAY),
    healthOf('src-003', 'format_changed', '2026-03-10'),
    healthOf('src-004', 'failing', '2026-03-13'),
  ],
});

describe('the hand-built digest (criterion 11)', () => {
  const expected = fixture('digest.md.txt');

  it('the expected file ends with one line feed and has no trailing spaces', () => {
    expect(expected.endsWith('\n')).toBe(true);
    expect(expected.endsWith('\n\n')).toBe(false);
    expect(expected).not.toMatch(/[ \t]$/m);
  });

  it('equals the expected file, leaving out records and changes from other days', () => {
    const input = inputOf({
      // B before A in the input; A is first in the output (known publishedAt first).
      evidence: [RECORD_C, RECORD_B, ...OTHER_DAYS.evidence, RECORD_A],
      health: [...OTHER_DAYS.health, healthOf('src-002', 'failing', TODAY)],
    });
    expect(digest(deepFreeze(input))).toBe(expected);
  });

  it('gives the same bytes when rendered again on the same day', () => {
    const input = inputOf({
      evidence: [RECORD_B, RECORD_A],
      health: [healthOf('src-002', 'failing', TODAY)],
    });
    expect(digest(input)).toBe(digest(input));
    expect(digest(input)).toBe(expected);
  });
});

describe('days with little or nothing (criterion 11)', () => {
  it('is null for an empty state', () => {
    expect(digest(inputOf({}))).toBeNull();
  });

  it('is null when every record and health entry is from another day, or ok today', () => {
    expect(digest(OTHER_DAYS)).toBeNull();
  });

  it('says None. for new records when only a source changed', () => {
    const input = inputOf({
      evidence: OTHER_DAYS.evidence,
      health: [healthOf('src-010', 'format_changed', TODAY), healthOf('src-009', 'failing', TODAY)],
    });
    expect(digest(input)).toBe(
      [
        '> Generated file. Hand edits are overwritten.',
        '',
        '# Digest for 2026-03-14',
        '',
        '## New records',
        '',
        'None.',
        '',
        '## Source changes',
        '',
        '- ` src-009 `: failing since 2026-03-14',
        '- ` src-010 `: format changed since 2026-03-14',
        '',
      ].join('\n'),
    );
  });

  it('says None. for source changes when only records are new', () => {
    const out = digest(inputOf({ evidence: [RECORD_A], health: OTHER_DAYS.health }));
    expect(out).not.toBeNull();
    const text = out ?? '';
    expect(entryCount(sectionLines(text, 'New records'))).toBe(1);
    expect(sectionLines(text, 'Source changes')).toEqual(['None.']);
  });

  it('lists every new record of the day, with no limit', () => {
    const evidence = Array.from({ length: 120 }, (_, i) =>
      makeRecord(`a${String(i).padStart(3, '0')}`, TODAY),
    );
    const out = digest(inputOf({ evidence })) ?? '';
    const lines = sectionLines(out, 'New records');
    expect(entryCount(lines)).toBe(120);
    expect(lines.some((line) => line.startsWith('And '))).toBe(false);
  });
});
