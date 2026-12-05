// Points of docs/decisions/0005 settled after the test author's files were written: an IPv6
// host gives no link, the singular older-records line, a section with only older records, a
// record whose firstSeen is not a real date, and the order of the lines after a list. Every
// name and host is invented; IPv6 addresses are from the documentation range.
import { describe, expect, it } from '@effect/vitest';

import type { Evidence } from '../../src/domain/records.js';
import { linkDestination } from '../../src/notify/markdown.js';
import {
  dashboard,
  entryCount,
  makeRecord,
  sectionLines,
  type DashboardInputShape,
} from '../support/dashboard-data.js';

const TODAY = '2026-03-14';
const EARLIER = 'Earlier leads';

const inputOf = (evidence: ReadonlyArray<Evidence>): DashboardInputShape => ({
  today: TODAY,
  evidence,
  health: [],
  latestDigest: null,
});

describe('linkDestination and IPv6 hosts', () => {
  const rejected: ReadonlyArray<string> = [
    'https://[2001:db8::1]/notes',
    'http://[2001:db8::7]:8080/a?b=c',
    'https://[::1]/',
    'https://[::ffff:192.0.2.1]/x',
  ];
  for (const url of rejected) {
    it(`gives null for ${url}`, () => {
      expect(linkDestination(url)).toBeNull();
    });
  }

  it('still accepts an IPv4 host, which needs no brackets', () => {
    expect(linkDestination('http://192.0.2.10:8080/a')).toBe('http://192.0.2.10:8080/a');
  });

  it('writes no link for a record whose address has an IPv6 host', () => {
    const record = makeRecord('a1', TODAY, { url: 'https://[2001:db8::1]/notes' });
    const out = dashboard(inputOf([record]));
    expect(out).toContain(' · ` src-001 ` · no link\n');
    expect(out).not.toContain('[source]');
  });
});

describe('the older-records line', () => {
  it('is singular for one older record', () => {
    const records = [
      makeRecord('a1', '2026-03-01', { title: 'Earlier one' }),
      makeRecord('a2', '2025-12-14', { title: 'Older one' }),
    ];
    const lines = sectionLines(dashboard(inputOf(records)), EARLIER);
    expect(entryCount(lines)).toBe(1);
    expect(lines.at(-1)).toBe('1 older record is in state/evidence.json.');
  });

  it('follows None. when the section has only older records', () => {
    const out = dashboard(inputOf([makeRecord('a2', '2025-12-14')]));
    expect(out).toContain(
      [
        `## ${EARLIER}`,
        '',
        'None.',
        '',
        '1 older record is in state/evidence.json.',
        '',
        '## Source health',
      ].join('\n'),
    );
  });

  it('comes after And N more., each a paragraph of its own', () => {
    const earlier = Array.from({ length: 102 }, (_, i) =>
      makeRecord(`b${String(i).padStart(3, '0')}`, '2026-03-01'),
    );
    const older = [makeRecord('c1', '2025-01-01'), makeRecord('c2', '2024-01-01')];
    const out = dashboard(inputOf([...older, ...earlier]));
    expect(out).toContain(
      [
        '',
        'And 2 more.',
        '',
        '2 older records are in state/evidence.json.',
        '',
        '## Source health',
      ].join('\n'),
    );
  });
});

describe('a firstSeen that is not a real date', () => {
  const malformed: ReadonlyArray<readonly [string, unknown]> = [
    ['an impossible day', '2026-02-30'],
    ['a date with a time', '2026-03-14T18:30'],
    ['empty', ''],
    ['a date in the future, badly written', '2027-3-1'],
    ['not a string', 20260314],
    ['null', null],
  ];
  for (const [description, firstSeen] of malformed) {
    it(`is listed under Earlier leads with the date unknown: ${description}`, () => {
      const record = { ...makeRecord('d1', TODAY, { title: 'Undated lead' }), firstSeen };
      const out = dashboard(inputOf([record as unknown as Evidence]));
      const lines = sectionLines(out, EARLIER);
      expect(lines).toContain('  - Title: ` Undated lead `');
      expect(lines.some((line) => line.startsWith('- **First seen unknown** · '))).toBe(true);
      expect(sectionLines(out, 'New in the last seven days')).toEqual(['None.']);
      expect(out).not.toContain('older record');
    });
  }

  it('comes after the records with a real date in the section', () => {
    const undated = {
      ...makeRecord('00', TODAY, { title: 'Undated lead' }),
      firstSeen: '2026-03-xx',
    } as unknown as Evidence;
    const dated = makeRecord('ff', '2025-12-15', { title: 'Dated lead' });
    const lines = sectionLines(dashboard(inputOf([undated, dated])), EARLIER);
    expect(lines.indexOf('  - Title: ` Dated lead `')).toBeLessThan(
      lines.indexOf('  - Title: ` Undated lead `'),
    );
  });
});
