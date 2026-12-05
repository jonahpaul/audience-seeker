// Criteria 3 to 7 of docs/decisions/0004: from a feed item to an evidence record (C01, C02,
// the pure part of C18, C19). Every value is invented; hosts are under .example.
import { createHash } from 'node:crypto';

import { describe, expect, it } from '@effect/vitest';

import type { Source } from '../../src/domain/config.js';
import { evidenceId, makeEvidence, type FeedItem } from '../../src/domain/records.js';
import { cleanText, type SubjectConfig } from '../../src/domain/subject.js';
import { asSourceId, inventToken } from '../support/config-checks.js';
import { asUnknown, EVIDENCE_MEMORY_KEYS } from '../support/state-checks.js';

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const NEWS: Source = {
  id: asSourceId('src-001'),
  status: 'active',
  adapter: 'feed',
  url: 'https://news.harborvale.example/feed.xml',
  cadenceMinutes: 30,
  authority: 'major_news',
  roleTitlesApply: false,
};

/** A source whose items may match the subject by role title. */
const OFFICE: Source = {
  id: asSourceId('src-002'),
  status: 'active',
  adapter: 'json-api',
  url: 'https://office.harborvale.example/api/posts',
  cadenceMinutes: 60,
  authority: 'official_office',
  roleTitlesApply: true,
};

const SUBJECT: SubjectConfig = {
  names: ['Mara Quill'],
  roleTitles: [{ title: 'the Harbormaster', from: '2025-01-01', until: '2026-06-30' }],
  excerptChars: 280,
};

const TODAY = '2026-03-14';

const ITEM: FeedItem = {
  key: 'tag:news.harborvale.example,2026:4471',
  url: 'https://news.harborvale.example/2026/03/harbor-festival',
  title: '  Council sets date for  harbor festival ',
  text: 'The council said  Mara Quill\nwill speak at the Lantern Hall on Friday.',
  publishedAt: '2026-03-13T18:30:00Z',
};

interface Run {
  readonly item?: Partial<FeedItem>;
  readonly source?: Source;
  readonly subject?: SubjectConfig;
  readonly timeZone?: string;
  readonly today?: string;
}

/** makeEvidence on ITEM with the given changes, as a plain value. */
const run = (options: Run = {}): Record<string, unknown> | null => {
  const result = asUnknown(
    makeEvidence({
      item: { ...ITEM, ...options.item },
      source: options.source ?? NEWS,
      subject: options.subject ?? SUBJECT,
      timeZone: options.timeZone ?? 'Etc/UTC',
      today: options.today ?? TODAY,
    }),
  );
  if (result === null) return null;
  if (typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('makeEvidence returned neither a record nor null');
  }
  return { ...result };
};

/** The record, or a test failure when makeEvidence returned null. */
const record = (options: Run = {}): Record<string, unknown> => {
  const result = run(options);
  if (result === null) throw new Error('expected a record, got null');
  return result;
};

// The searched text is title + '\n' + text. Cleaned (0003), it is exactly these ASCII bytes:
// the line feeds and the double spaces became single spaces, and the ends are trimmed.
const CLEANED =
  'Council sets date for harbor festival The council said Mara Quill will speak at the Lantern Hall on Friday.';
// sha256 of the UTF-8 bytes of CLEANED, worked out with node:crypto outside the module.
const CLEANED_SHA256 = 'aae180934d02be63a3aa1d2fc889eca2f0c34f7c9c8641eecbbe4a87aefdfe8c';
// sha256 of the bytes 'src-001' 0x0A 'tag:news.harborvale.example,2026:4471' is
// a93d8aa1cb410e780d47dfc74dd9f054bcc9276445e077065918464921f9749e; the id keeps 24 digits.
const ITEM_ID = 'ev-a93d8aa1cb410e780d47dfc7';

describe('the record for a matching item (criterion 3)', () => {
  it('pins the hash and the id against node:crypto', () => {
    expect(sha256(CLEANED)).toBe(CLEANED_SHA256);
    const idHash = sha256('src-001\ntag:news.harborvale.example,2026:4471');
    expect(`ev-${idHash.slice(0, 24)}`).toBe(ITEM_ID);
    expect(asUnknown(evidenceId(asSourceId('src-001'), ITEM.key))).toBe(ITEM_ID);
  });

  it('equals the hand-written record, field by field', () => {
    expect(record()).toEqual({
      id: ITEM_ID,
      source: 'src-001',
      authority: 'major_news',
      itemKey: 'tag:news.harborvale.example,2026:4471',
      url: 'https://news.harborvale.example/2026/03/harbor-festival',
      title: 'Council sets date for harbor festival',
      publishedAt: '2026-03-13T18:30:00.000Z',
      firstSeen: '2026-03-14',
      match: 'name',
      excerpt: CLEANED,
      contentHash: CLEANED_SHA256,
    });
  });

  it('keeps exactly the eleven documented fields and nothing else from the item', () => {
    expect(Object.keys(record()).sort()).toEqual(EVIDENCE_MEMORY_KEYS);
  });

  it('gives a role-title record from a source that applies titles, inside the dates', () => {
    const result = record({
      source: OFFICE,
      item: { title: 'Notice', text: 'the Harbormaster will open the quay.' },
    });
    expect(result['match']).toBe('role_title');
    expect(result['source']).toBe('src-002');
    expect(result['authority']).toBe('official_office');
    expect(result['excerpt']).toBe('Notice the Harbormaster will open the quay.');
  });

  it('cuts a long title to 200 code points ending in an ellipsis', () => {
    // Each wave emoji is one code point and two UTF-16 units.
    const long = record({ item: { title: '\u{1F30A}'.repeat(250) } });
    expect(long['title']).toBe(`${'\u{1F30A}'.repeat(199)}…`);
    const exact = record({ item: { title: '\u{1F30A}'.repeat(200) } });
    expect(exact['title']).toBe('\u{1F30A}'.repeat(200));
    const short = record({ item: { title: '\u{1F30A}'.repeat(150) } });
    expect(short['title']).toBe('\u{1F30A}'.repeat(150));
  });
});

describe('only the excerpt and a hash of the text are stored (criterion 3, C18)', () => {
  const filler = 'Tide tables were read aloud by the clerk. '.repeat(20);
  const opening = 'Mara Quill opened the quay market at dawn. ';
  const subject: SubjectConfig = { ...SUBJECT, excerptChars: 120 };

  it('stores neither the text nor a sentence outside the excerpt window', () => {
    const text = `${opening}${filler}Closing remark kept out of storage.`;
    const result = record({ subject, item: { title: 'Market day', text } });
    const stored = JSON.stringify(result);
    expect(stored).not.toContain('Closing remark kept out of storage');
    expect(stored).not.toContain(filler.trim());
    // The text is ASCII apart from the one-unit '…', so code points equal UTF-16 units.
    expect(String(result['excerpt']).length).toBeLessThanOrEqual(120);
    expect(String(result['excerpt'])).toContain('Mara Quill');
    expect(result['contentHash']).toBe(sha256(cleanText(`Market day\n${text}`)));
  });

  it('gives a different hash when only text outside the excerpt changes', () => {
    const endingWith = (end: string): Run => ({
      subject,
      item: { title: 'Market day', text: `${opening}${filler}${end}` },
    });
    const a = record(endingWith('End A.'));
    const b = record(endingWith('End B.'));
    expect(a['excerpt']).toBe(b['excerpt']);
    expect(a['id']).toBe(b['id']);
    expect(a['contentHash']).not.toBe(b['contentHash']);
  });
});

describe('no match gives null (criterion 4, C18, C19)', () => {
  const TITLE_ONLY = { title: 'Notice', text: 'the Harbormaster will open the quay.' };
  const NULL_ROWS: ReadonlyArray<readonly [string, Run]> = [
    ['no mention at all', { item: { title: 'Notice', text: 'The festival opens on Friday.' } }],
    [
      'the name inside a longer word',
      { item: { title: 'Notice', text: 'Mara Quillfeather spoke.' } },
    ],
    [
      'a role title from a source that does not apply titles',
      { source: NEWS, item: { ...TITLE_ONLY, publishedAt: '2026-03-13T18:30:00Z' } },
    ],
    [
      'a role title with an unknown date, even though today is inside the range',
      { source: OFFICE, item: { ...TITLE_ONLY, publishedAt: null } },
    ],
    [
      'a role title with a date-only publishedAt (unknown)',
      { source: OFFICE, item: { ...TITLE_ONLY, publishedAt: '2026-03-13' } },
    ],
    [
      'a role title with a publishedAt without offset (unknown)',
      { source: OFFICE, item: { ...TITLE_ONLY, publishedAt: '2026-03-13T18:30:00' } },
    ],
    [
      'a role title dated before the range',
      { source: OFFICE, item: { ...TITLE_ONLY, publishedAt: '2024-12-31T12:00:00Z' } },
    ],
    [
      'a role title dated after the range',
      { source: OFFICE, item: { ...TITLE_ONLY, publishedAt: '2026-07-01T12:00:00Z' } },
    ],
    [
      // 2026-06-30T20:00Z is 2026-07-01 06:00 at UTC+10: after 'until' in that zone.
      'a role title whose local date in the configured zone is after the range',
      {
        source: OFFICE,
        timeZone: 'Etc/GMT-10',
        item: { ...TITLE_ONLY, publishedAt: '2026-06-30T20:00:00Z' },
      },
    ],
  ];
  for (const [name, options] of NULL_ROWS) {
    it(`${name}: null`, () => {
      expect(run(options)).toBeNull();
    });
  }

  const MATCH_ROWS: ReadonlyArray<readonly [string, Run, string]> = [
    [
      'a role title inside the range',
      { source: OFFICE, item: { ...TITLE_ONLY, publishedAt: '2026-03-13T18:30:00Z' } },
      'role_title',
    ],
    [
      // 2026-06-30T20:00Z is still 2026-06-30 in UTC: the last day of the range.
      'a role title on the last day of the range in UTC',
      { source: OFFICE, item: { ...TITLE_ONLY, publishedAt: '2026-06-30T20:00:00Z' } },
      'role_title',
    ],
    [
      // Written as 2026-07-01 at +10:00, this instant is 2026-06-30T19:00Z: inside in UTC.
      'a role title whose written date is outside but whose UTC date is inside',
      { source: OFFICE, item: { ...TITLE_ONLY, publishedAt: '2026-07-01T05:00:00+10:00' } },
      'role_title',
    ],
    [
      'the name in the title only',
      { item: { title: 'Mara Quill visits', text: 'No more.' } },
      'name',
    ],
    [
      // Title and text are joined by a line feed, which cleaning turns into a space.
      'the name split across the end of the title and the start of the text',
      { item: { title: 'Remarks by Mara', text: 'Quill on the quay.' } },
      'name',
    ],
  ];
  for (const [name, options, match] of MATCH_ROWS) {
    it(`${name}: a ${match} record`, () => {
      expect(record(options)['match']).toBe(match);
    });
  }
});

describe('unknowns stay unknown (criterion 5, C02)', () => {
  const DATE_ROWS: ReadonlyArray<readonly [string, string | null]> = [
    ['absent', null],
    ['empty', ''],
    ['date only', '2026-03-13'],
    ['date only, the same as today', TODAY],
    ['a time without an offset', '2026-03-13T18:30:00'],
    ['a time without an offset, with milliseconds', '2026-03-13T18:30:00.000'],
    ['garbage', 'sometime next week'],
    ['an unreal day', '2026-02-30T10:00:00Z'],
    ['an unreal hour', '2026-03-13T25:00:00Z'],
  ];
  for (const [name, publishedAt] of DATE_ROWS) {
    it(`publishedAt ${name}: stored as null, and firstSeen does not leak into it`, () => {
      const result = record({ item: { publishedAt } });
      expect(result['publishedAt']).toBeNull();
      expect(result['firstSeen']).toBe(TODAY);
    });
  }

  const user = ['re', 'ader'].join('');
  const password = inventToken(4471, 14);
  const host = 'https://news.harborvale.example/';
  const URL_ROWS: ReadonlyArray<readonly [string, string | null]> = [
    ['absent', null],
    ['empty', ''],
    ['relative to the site', '/2026/03/harbor-festival'],
    ['relative to the page', 'harbor-festival.html'],
    ['protocol-relative', '//news.harborvale.example/2026/03/harbor-festival'],
    ['ftp', 'ftp://files.harborvale.example/notice.txt'],
    ['javascript', 'javascript:alert(1)'],
    ['mailto', 'mailto:desk@harborvale.example'],
    ['with a user name and password', `https://${user}:${password}@news.harborvale.example/a`],
    ['with a user name only', `https://${user}@news.harborvale.example/a`],
    ['over 2000 characters', `${host}${'a'.repeat(2001 - host.length)}`],
  ];
  for (const [name, url] of URL_ROWS) {
    it(`url ${name}: stored as null`, () => {
      const result = record({ item: { url } });
      expect(result['url']).toBeNull();
      expect(JSON.stringify(result)).not.toContain(password);
    });
  }

  const KEPT_URLS: ReadonlyArray<readonly [string, string]> = [
    ['http', 'http://news.harborvale.example/a'],
    ['https, exactly 2000 characters', `${host}${'a'.repeat(2000 - host.length)}`],
    ['as written, not normalized', 'https://News.Harborvale.example/A/../B?q=1&r=2#top'],
  ];
  for (const [name, url] of KEPT_URLS) {
    it(`url ${name}: kept as written`, () => {
      expect(record({ item: { url } })['url']).toBe(url);
    });
  }

  it('the length rows sit on either side of the limit', () => {
    expect(`${host}${'a'.repeat(2000 - host.length)}`).toHaveLength(2000);
    expect(`${host}${'a'.repeat(2001 - host.length)}`).toHaveLength(2001);
  });
});

describe('publishedAt is written in UTC (criterion 6)', () => {
  const ROWS: ReadonlyArray<readonly [string, string, string]> = [
    ['Z without milliseconds', '2026-03-13T18:30:00Z', '2026-03-13T18:30:00.000Z'],
    ['Z with milliseconds', '2026-03-13T18:30:00.250Z', '2026-03-13T18:30:00.250Z'],
    ['a positive offset', '2026-03-14T04:30:00+10:00', '2026-03-13T18:30:00.000Z'],
    ['a positive offset with minutes', '2026-03-14T00:15:00+05:45', '2026-03-13T18:30:00.000Z'],
    ['a negative offset', '2026-03-13T08:30:00-10:00', '2026-03-13T18:30:00.000Z'],
    ['a negative offset past midnight', '2026-03-13T20:00:00-05:00', '2026-03-14T01:00:00.000Z'],
    ['a zero offset', '2026-03-13T18:30:00+00:00', '2026-03-13T18:30:00.000Z'],
  ];
  for (const [name, written, expected] of ROWS) {
    it(`${name}: ${written} is ${expected}`, () => {
      expect(record({ item: { publishedAt: written } })['publishedAt']).toBe(expected);
    });
  }
});

describe('item keys (criterion 7)', () => {
  const NULL_KEYS: ReadonlyArray<readonly [string, string]> = [
    ['empty', ''],
    ['spaces only', '    '],
    ['tabs and line feeds only', '\t\n \n'],
    ['501 characters', 'k'.repeat(501)],
  ];
  for (const [name, key] of NULL_KEYS) {
    it(`a key that is ${name} gives null`, () => {
      expect(run({ item: { key } })).toBeNull();
    });
  }

  it('a key of 500 characters is kept', () => {
    const result = record({ item: { key: 'k'.repeat(500) } });
    expect(result['itemKey']).toBe('k'.repeat(500));
    expect(result['id']).toBe(`ev-${sha256(`src-001\n${'k'.repeat(500)}`).slice(0, 24)}`);
  });

  it('a key with surrounding spaces is trimmed and gives the id of the trimmed key', () => {
    const result = record({ item: { key: `  ${ITEM.key}\t ` } });
    expect(result['itemKey']).toBe(ITEM.key);
    expect(result['id']).toBe(ITEM_ID);
  });

  it('a key that is 500 characters once trimmed is kept', () => {
    const result = record({ item: { key: `  ${'k'.repeat(500)}  ` } });
    expect(result['itemKey']).toBe('k'.repeat(500));
  });

  it('the same key from two sources gives two ids', () => {
    const fromNews = asUnknown(evidenceId(asSourceId('src-001'), 'item-77'));
    const fromOffice = asUnknown(evidenceId(asSourceId('src-002'), 'item-77'));
    // sha256('src-002' 0x0A 'item-77') begins 0d110f91059f347f9c54c102.
    expect(fromOffice).toBe('ev-0d110f91059f347f9c54c102');
    expect(fromNews).toMatch(/^ev-[0-9a-f]{24}$/);
    expect(fromNews).not.toBe(fromOffice);
  });
});
