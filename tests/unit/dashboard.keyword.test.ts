// Criterion 5 and rule 4 of docs/decisions/0014: the dashboard and the digest of
// docs/decisions/0005 label a record with `match: "keyword"` as `keyword`, in the place where
// they write `name` or `role title`, and every other value of that record is written as for any
// record: in code spans, inert. A match value outside the three stays `unknown`. The records are
// built with tests/support/dashboard-data.ts; every name, term, place and host is invented.
import { describe, expect, it } from '@effect/vitest';

import type { Evidence } from '../../src/domain/records.js';
import {
  dashboard,
  digest,
  makeRecord,
  sectionLines,
  type DashboardInputShape,
  type DigestInputShape,
} from '../support/dashboard-data.js';
import { inertProblems } from '../support/markdown-scan.js';
import { deepFreeze } from '../support/state-checks.js';

const TODAY = '2026-03-14';
const NEW = 'New in the last seven days';
const EARLIER = 'Earlier leads';

/** The match value this note adds, typed so the file reads the same before and after it. */
const KEYWORD_MATCH = 'keyword' as string as Evidence['match'];

/** New today, with a link: kept for a term only. */
const ROAD = makeRecord('k1', TODAY, {
  source: 'src-007',
  authority: 'permit',
  match: KEYWORD_MATCH,
  url: 'https://permits.brackenmoor.example/board/p-0312',
  title: 'Road closure for the lantern parade',
  excerpt: 'Road closure for the lantern parade P-0312 Applicant: Tidewell Lantern Guild.',
});

/** Earlier, without a link: kept for a term only. */
const MARQUEE = makeRecord('k2', '2026-03-01', {
  source: 'src-007',
  authority: 'permit',
  match: KEYWORD_MATCH,
  url: null,
  title: 'Marquee for the HARBOUR F\u{CA}TE',
  excerpt: 'Marquee for the HARBOUR F\u{CA}TE Two tents on the green.',
});

const dashboardOf = (fields: Partial<DashboardInputShape>): string =>
  dashboard({ today: TODAY, evidence: [], health: [], latestDigest: null, ...fields });

const digestOf = (fields: Partial<DigestInputShape>): string | null =>
  digest({ today: TODAY, evidence: [], health: [], ...fields });

describe('the dashboard labels a keyword record keyword (criterion 5)', () => {
  it('equals the hand-written file for one new and one earlier keyword record', () => {
    const expected = [
      '> Generated file. Hand edits are overwritten. Notes go in `docs/`.',
      '',
      '# Dashboard',
      '',
      'As of 2026-03-14. No digest yet.',
      '',
      `## ${NEW}`,
      '',
      '- **First seen 2026-03-14** · published unknown · permit · keyword · ` src-007 ` · [source](https://permits.brackenmoor.example/board/p-0312)',
      '  - Title: ` Road closure for the lantern parade `',
      '  - Excerpt: ` Road closure for the lantern parade P-0312 Applicant: Tidewell Lantern Guild. `',
      '',
      `## ${EARLIER}`,
      '',
      '- **First seen 2026-03-01** · published unknown · permit · keyword · ` src-007 ` · no link',
      '  - Title: ` Marquee for the HARBOUR F\u{CA}TE `',
      '  - Excerpt: ` Marquee for the HARBOUR F\u{CA}TE Two tents on the green. `',
      '',
      '## Source health',
      '',
      'No source has run yet.',
      '',
    ].join('\n');
    expect(dashboardOf({ evidence: deepFreeze([MARQUEE, ROAD]) })).toBe(expected);
  });

  it('labels name, role title and keyword records side by side, each with its own label', () => {
    const name = makeRecord('n1', TODAY, { authority: 'permit', title: 'Quay market stalls' });
    const title = makeRecord('t1', TODAY, {
      authority: 'permit',
      match: 'role_title',
      title: 'Harbormaster opens the slipway',
    });
    const out = dashboardOf({ evidence: [ROAD, name, title] });
    const heads = sectionLines(out, NEW).filter((line) => line.startsWith('- **First seen '));
    expect(heads.map((line) => line.split(' · ')[3] ?? '').sort()).toEqual([
      'keyword',
      'name',
      'role title',
    ]);
  });

  const notKeyword: ReadonlyArray<string> = ['keywords', 'Keyword', 'term', 'also_match', ''];
  for (const value of notKeyword) {
    it(`a match of ${JSON.stringify(value)} is shown as unknown, not keyword`, () => {
      const record = { ...ROAD, match: value } as unknown as Evidence;
      const out = dashboardOf({ evidence: [record] });
      expect(out).toContain('· permit · unknown · ` src-007 `');
      expect(out).not.toContain(' · keyword · ');
    });
  }
});

describe('the digest labels a keyword record keyword (criterion 5)', () => {
  it('equals the hand-written digest for a day with one keyword record', () => {
    const expected = [
      '> Generated file. Hand edits are overwritten.',
      '',
      '# Digest for 2026-03-14',
      '',
      '## New records',
      '',
      '- **First seen 2026-03-14** · published unknown · permit · keyword · ` src-007 ` · [source](https://permits.brackenmoor.example/board/p-0312)',
      '  - Title: ` Road closure for the lantern parade `',
      '  - Excerpt: ` Road closure for the lantern parade P-0312 Applicant: Tidewell Lantern Guild. `',
      '',
      '## Source changes',
      '',
      'None.',
      '',
    ].join('\n');
    expect(digestOf({ evidence: deepFreeze([MARQUEE, ROAD]) })).toBe(expected);
  });

  it('is null on a day whose only keyword record is from another day', () => {
    expect(digestOf({ evidence: [MARQUEE] })).toBeNull();
  });
});

describe('a keyword record is escaped like every other record (criterion 5, C24)', () => {
  // Hostile text in every free-text field of a keyword record, as fetched text could hold.
  const PLANTED: ReadonlyArray<string> = [
    '@lantern-crew',
    '#42',
    '<img src=x>',
    '![pic](https://lure.brackenmoor.example/p.png)',
    '[click](https://lure.brackenmoor.example/)',
    'https://lure.brackenmoor.example/x',
    '&#64;guild',
    '```',
  ];
  const HOSTILE = makeRecord('k3', TODAY, {
    source: 'src-007',
    authority: 'permit',
    match: KEYWORD_MATCH,
    url: 'https://permits.brackenmoor.example/board/p-0316',
    title: `Lantern parade ${PLANTED.slice(0, 4).join(' ')}`,
    excerpt: `Ask ${PLANTED.join(' and ')} about the\nlantern | parade`,
  });

  it('leaves nothing live outside code spans and the fixed link in the dashboard', () => {
    const out = dashboardOf({ evidence: [HOSTILE] });
    expect(out).toContain(' · permit · keyword · ` src-007 ` · ');
    expect(inertProblems(out, PLANTED)).toEqual([]);
  });

  it('leaves nothing live outside code spans and the fixed link in the digest', () => {
    const out = digestOf({ evidence: [HOSTILE] }) ?? '';
    expect(out).toContain(' · permit · keyword · ` src-007 ` · ');
    expect(inertProblems(out, PLANTED)).toEqual([]);
  });

  it('writes the keyword record exactly as the same record matched by name, but for the label', () => {
    const asName = { ...HOSTILE, match: 'name' } as Evidence;
    const keywordOut = dashboardOf({ evidence: [HOSTILE] });
    const nameOut = dashboardOf({ evidence: [asName] });
    expect(keywordOut).toBe(nameOut.replace(' · permit · name · ', ' · permit · keyword · '));
    const keywordDay = digestOf({ evidence: [HOSTILE] }) ?? '';
    const nameDay = digestOf({ evidence: [asName] }) ?? '';
    expect(keywordDay).toBe(nameDay.replace(' · permit · name · ', ' · permit · keyword · '));
  });
});
