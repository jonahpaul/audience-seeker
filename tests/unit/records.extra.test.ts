// Points of docs/decisions/0004 settled after the first test pass: the RFC 822 form of
// publishedAt and its strict reading, the incoming authority on a changed record, that no
// function changes its inputs in place, keys that are not well-formed or carry user info, and
// the decoder's url rule. Every value is invented; hosts are under .example.
// Each expected UTC string is worked out by hand from the written time and its offset.
import { describe, expect, it } from '@effect/vitest';
import { Result } from 'effect';

import { encodeCanonical } from '../../src/domain/canonical.js';
import type { Source } from '../../src/domain/config.js';
import {
  decodeHealthFile,
  encodeHealthFile,
  updateHealth,
  type SourceHealth,
} from '../../src/domain/health.js';
import {
  decodeEvidenceFile,
  encodeEvidenceFile,
  evidenceId,
  makeEvidence,
  mergeEvidence,
  type Evidence,
  type FeedItem,
} from '../../src/domain/records.js';
import type { SubjectConfig } from '../../src/domain/subject.js';
import { asSourceId, inventToken, isRecord } from '../support/config-checks.js';
import {
  decodeEvidenceFailure,
  decodeEvidenceSuccess,
  deepFreeze,
  EVIDENCE_PATH,
  expectWellFormedStateError,
  plainIssues,
  stateEchoedFragments,
} from '../support/state-checks.js';

const NEWS: Source = {
  id: asSourceId('src-001'),
  status: 'active',
  adapter: 'feed',
  url: 'https://news.harborvale.example/feed.xml',
  cadenceMinutes: 30,
  authority: 'major_news',
  roleTitlesApply: false,
};

const OFFICE: Source = {
  id: asSourceId('src-002'),
  status: 'active',
  adapter: 'feed',
  url: 'https://office.harborvale.example/feed.xml',
  cadenceMinutes: 60,
  authority: 'official_office',
  roleTitlesApply: true,
};

const SUBJECT: SubjectConfig = {
  names: ['Mara Quill'],
  roleTitles: [{ title: 'the Harbormaster', from: '2025-01-01', until: '2026-06-30' }],
  excerptChars: 280,
};

const ITEM: FeedItem = {
  key: 'tag:news.harborvale.example,2026:5120',
  url: 'https://news.harborvale.example/2026/03/quay-market',
  title: 'Quay market opens',
  text: 'Mara Quill opened the quay market at dawn.',
  publishedAt: null,
};

const publishedAtOf = (written: string, source: Source = NEWS): string | null => {
  const record = makeEvidence({
    item: { ...ITEM, publishedAt: written },
    source,
    subject: SUBJECT,
    timeZone: 'Etc/UTC',
    today: '2026-03-14',
  });
  if (record === null) throw new Error('expected a record, got null');
  return record.publishedAt;
};

describe('publishedAt in the RFC 822 / RFC 1123 form', () => {
  const ROWS: ReadonlyArray<readonly [string, string, string]> = [
    ['GMT with a day name', 'Fri, 13 Mar 2026 18:30:00 GMT', '2026-03-13T18:30:00.000Z'],
    [
      'a negative offset, no day name, no seconds',
      '13 Mar 2026 10:30 -0800',
      '2026-03-13T18:30:00.000Z',
    ],
    [
      'a positive offset with minutes',
      'Sat, 14 Mar 2026 00:15:00 +0545',
      '2026-03-13T18:30:00.000Z',
    ],
    ['+0000', '13 Mar 2026 18:30:00 +0000', '2026-03-13T18:30:00.000Z'],
    ['-0000', '13 Mar 2026 18:30:00 -0000', '2026-03-13T18:30:00.000Z'],
    ['UT', '13 Mar 2026 18:30:00 UT', '2026-03-13T18:30:00.000Z'],
    ['Z', '13 Mar 2026 18:30:00 Z', '2026-03-13T18:30:00.000Z'],
    // RFC 822's fixed offsets: EST -5, EDT -4, CST -6, CDT -5, MST -7, MDT -6, PST -8, PDT -7.
    ['EST', 'Fri, 13 Mar 2026 13:30:00 EST', '2026-03-13T18:30:00.000Z'],
    ['EDT', 'Fri, 13 Mar 2026 14:30:00 EDT', '2026-03-13T18:30:00.000Z'],
    ['CST', 'Fri, 13 Mar 2026 12:30:00 CST', '2026-03-13T18:30:00.000Z'],
    ['CDT', 'Fri, 13 Mar 2026 13:30:00 CDT', '2026-03-13T18:30:00.000Z'],
    ['MST', 'Fri, 13 Mar 2026 11:30:00 MST', '2026-03-13T18:30:00.000Z'],
    ['MDT', 'Fri, 13 Mar 2026 12:30:00 MDT', '2026-03-13T18:30:00.000Z'],
    ['PST', 'Fri, 13 Mar 2026 10:30:00 PST', '2026-03-13T18:30:00.000Z'],
    ['PDT', 'Fri, 13 Mar 2026 11:30:00 PDT', '2026-03-13T18:30:00.000Z'],
    // 13 March 2026 is a Friday; the day name is not checked against the date.
    [
      'a day name that does not fit the date',
      'Mon, 13 Mar 2026 18:30:00 GMT',
      '2026-03-13T18:30:00.000Z',
    ],
    ['a one-digit day', 'Wed, 4 Mar 2026 09:05:07 GMT', '2026-03-04T09:05:07.000Z'],
    ['no space after the comma', 'Wed,4 Mar 2026 09:05:07 GMT', '2026-03-04T09:05:07.000Z'],
    [
      'an offset that crosses into the next year',
      'Thu, 31 Dec 2026 20:00:00 -0500',
      '2027-01-01T01:00:00.000Z',
    ],
    [
      'an offset that crosses into the previous year',
      '1 Jan 2026 05:00:00 +1000',
      '2025-12-31T19:00:00.000Z',
    ],
    ['29 February of a leap year', '29 Feb 2028 12:00 +0000', '2028-02-29T12:00:00.000Z'],
    ['the last second of a day', '13 Mar 2026 23:59:59 GMT', '2026-03-13T23:59:59.000Z'],
    // A year below 100 is not shifted into the 1900s, as Date.UTC would shift it.
    ['a year below 100', '01 Jan 0099 00:00:00 GMT', '0099-01-01T00:00:00.000Z'],
    // ABNF string literals ignore case (RFC 5234), so names are read without regard to case.
    ['names in lower case', 'fri, 13 mar 2026 18:30:00 gmt', '2026-03-13T18:30:00.000Z'],
  ];
  for (const [name, written, expected] of ROWS) {
    it(`${name}: ${written} is ${expected}`, () => {
      expect(publishedAtOf(written)).toBe(expected);
    });
  }

  const REJECTED: ReadonlyArray<readonly [string, string]> = [
    ['an unknown zone name', 'Fri, 13 Mar 2026 18:30:00 CET'],
    ['another unknown zone name', 'Fri, 13 Mar 2026 18:30:00 BST'],
    ['a military zone other than Z', 'Fri, 13 Mar 2026 18:30:00 A'],
    ['no zone', 'Fri, 13 Mar 2026 18:30:00'],
    ['30 February', 'Mon, 30 Feb 2026 10:00:00 GMT'],
    ['29 February of a non-leap year', '29 Feb 2026 10:00:00 GMT'],
    ['day 0', '0 Mar 2026 10:00:00 GMT'],
    ['hour 24', 'Fri, 13 Mar 2026 24:00:00 GMT'],
    ['minute 60', 'Fri, 13 Mar 2026 18:60:00 GMT'],
    ['second 60', 'Fri, 13 Mar 2026 18:30:60 GMT'],
    ['a two-digit year', 'Fri, 13 Mar 26 18:30:00 GMT'],
    ['a five-digit year', 'Fri, 13 Mar 02026 18:30:00 GMT'],
    ['a three-digit day', '013 Mar 2026 18:30:00 GMT'],
    ['a one-digit hour', '13 Mar 2026 8:30:00 GMT'],
    ['an unknown month', '13 Mrz 2026 18:30:00 GMT'],
    ['an unknown day name', 'Fry, 13 Mar 2026 18:30:00 GMT'],
    ['a day name without a comma', 'Fri 13 Mar 2026 18:30:00 GMT'],
    ['an offset without a sign', '13 Mar 2026 10:30 0800'],
    ['an offset of three digits', '13 Mar 2026 10:30 -800'],
    ['an offset with a colon', '13 Mar 2026 10:30 -08:00'],
    ['an offset of 24 hours', '13 Mar 2026 10:30 +2400'],
    ['offset minutes of 60', '13 Mar 2026 10:30 +0160'],
    ['a zone followed by a comment', 'Fri, 13 Mar 2026 18:30:00 GMT (harbor time)'],
    ['surrounding spaces', ' Fri, 13 Mar 2026 18:30:00 GMT '],
    // Forms that the platform's lenient Date.parse reads, and this parser must not.
    ['a month-first English date', 'March 13, 2026 18:30 GMT'],
    ['the Date.prototype.toString form', 'Fri Mar 13 2026 18:30:00 GMT+0000'],
    ['a bare number', '1773426600000'],
  ];
  for (const [name, written] of REJECTED) {
    it(`${name}: ${JSON.stringify(written)} is unknown`, () => {
      expect(publishedAtOf(written)).toBeNull();
    });
  }

  it('a role title counts on the local date of an RFC 822 instant', () => {
    const titleItem = { ...ITEM, title: 'Notice', text: 'the Harbormaster will open the quay.' };
    const run = (publishedAt: string): string | null =>
      makeEvidence({
        item: { ...titleItem, publishedAt },
        source: OFFICE,
        subject: SUBJECT,
        timeZone: 'Etc/UTC',
        today: '2026-07-02',
      })?.match ?? null;
    // 30 Jun 2026 20:00 -0500 is 2026-07-01T01:00Z: after the range in UTC.
    expect(run('Tue, 30 Jun 2026 20:00:00 -0500')).toBeNull();
    // 1 Jul 2026 05:00 +1000 is 2026-06-30T19:00Z: the last day of the range in UTC.
    expect(run('Wed, 1 Jul 2026 05:00:00 +1000')).toBe('role_title');
  });
});

describe('publishedAt in the ISO 8601 form: interpretation at the edges', () => {
  const ROWS: ReadonlyArray<readonly [string, string, string]> = [
    ['a time without seconds', '2026-03-13T18:30Z', '2026-03-13T18:30:00.000Z'],
    ['one fraction digit', '2026-03-13T18:30:00.1Z', '2026-03-13T18:30:00.100Z'],
    [
      'digits past the millisecond are cut, not rounded',
      '2026-03-13T18:30:59.99999Z',
      '2026-03-13T18:30:59.999Z',
    ],
    ['year 0000', '0000-01-01T00:00:00Z', '0000-01-01T00:00:00.000Z'],
    ['the last instant of year 9999', '9999-12-31T23:59:59.999Z', '9999-12-31T23:59:59.999Z'],
  ];
  for (const [name, written, expected] of ROWS) {
    it(`${name}: ${written} is ${expected}`, () => {
      expect(publishedAtOf(written)).toBe(expected);
    });
  }

  const REJECTED: ReadonlyArray<readonly [string, string]> = [
    ['a lower-case z', '2026-03-13T18:30:00z'],
    ['a lower-case t', '2026-03-13t18:30:00Z'],
    ['a space for the T', '2026-03-13 18:30:00Z'],
    ['an offset without a colon', '2026-03-13T18:30:00+0100'],
    ['an offset of hours only', '2026-03-13T18:30:00+01'],
    ['a fraction without seconds', '2026-03-13T18:30.5Z'],
    ['an offset of 24 hours', '2026-03-13T18:30:00+24:00'],
    ['minute 60', '2026-03-13T18:60:00Z'],
    ['second 60', '2026-03-13T18:30:60Z'],
    ['hour 24', '2026-03-13T24:00:00Z'],
    ['a year pushed past 9999 by its offset', '9999-12-31T23:00:00-05:00'],
    ['a year pushed below 0000 by its offset', '0000-01-01T00:30:00+01:00'],
    ['an expanded year', '+002026-03-13T18:30:00Z'],
    ['full-width digits', '２０２６-03-13T18:30:00Z'],
  ];
  for (const [name, written] of REJECTED) {
    it(`${name}: ${JSON.stringify(written)} is unknown`, () => {
      expect(publishedAtOf(written)).toBeNull();
    });
  }

  it('every instant makeEvidence writes is one the evidence file accepts', () => {
    const written = ['0000-01-01T00:00:00Z', '9999-12-31T23:59:59.999Z', '29 Feb 2028 12:00 +0000'];
    const records = written.map((publishedAt, index) => {
      const record = makeEvidence({
        item: { ...ITEM, key: `key-${String(index)}`, publishedAt },
        source: NEWS,
        subject: SUBJECT,
        timeZone: 'Etc/UTC',
        today: '2026-03-14',
      });
      if (record === null) throw new Error('expected a record, got null');
      return record;
    });
    const decoded = decodeEvidenceSuccess(JSON.parse(encodeEvidenceFile(records)));
    const byKey = Object.fromEntries(decoded.map((record) => [record.itemKey, record.publishedAt]));
    expect(byKey).toEqual({
      'key-0': '0000-01-01T00:00:00.000Z',
      'key-1': '9999-12-31T23:59:59.999Z',
      'key-2': '2028-02-29T12:00:00.000Z',
    });
  });
});

const STORED: Evidence = {
  id: 'ev-000000000000000000000a01',
  source: asSourceId('src-001'),
  authority: 'secondary',
  itemKey: 'item-a',
  url: 'https://news.harborvale.example/a',
  title: 'Harbor notice A',
  publishedAt: '2026-03-01T09:00:00.000Z',
  firstSeen: '2026-03-01',
  match: 'name',
  excerpt: 'Mara Quill opened the quay.',
  contentHash: '1'.repeat(64),
};

describe('a changed record takes the incoming authority', () => {
  it('a different contentHash: the incoming authority, the stored id, source, key and firstSeen', () => {
    const incoming: Evidence = {
      ...STORED,
      authority: 'wire',
      title: 'Harbor notice A, corrected',
      firstSeen: '2026-03-14',
      contentHash: '2'.repeat(64),
    };
    const result = mergeEvidence(deepFreeze([STORED]), deepFreeze([incoming]));
    expect(result).toEqual({
      evidence: [
        {
          id: 'ev-000000000000000000000a01',
          source: 'src-001',
          authority: 'wire',
          itemKey: 'item-a',
          url: 'https://news.harborvale.example/a',
          title: 'Harbor notice A, corrected',
          publishedAt: '2026-03-01T09:00:00.000Z',
          firstSeen: '2026-03-01',
          match: 'name',
          excerpt: 'Mara Quill opened the quay.',
          contentHash: '2'.repeat(64),
        },
      ],
      added: [],
      changed: ['ev-000000000000000000000a01'],
    });
  });

  it('the same contentHash: the stored authority stays, nothing changes', () => {
    const incoming: Evidence = { ...STORED, authority: 'wire', firstSeen: '2026-03-14' };
    const result = mergeEvidence(deepFreeze([STORED]), deepFreeze([incoming]));
    expect(result).toEqual({ evidence: [STORED], added: [], changed: [] });
  });
});

describe('no function changes its inputs in place', () => {
  const OTHER: Evidence = {
    ...STORED,
    id: 'ev-000000000000000000000b02',
    itemKey: 'item-b',
    url: null,
    publishedAt: null,
  };

  it('makeEvidence leaves a deep-frozen input as it was', () => {
    const input = {
      item: { ...ITEM, key: `  ${ITEM.key}  `, publishedAt: 'Fri, 13 Mar 2026 18:30:00 GMT' },
      source: NEWS,
      subject: SUBJECT,
      timeZone: 'Etc/UTC',
      today: '2026-03-14',
    };
    const before = structuredClone(input);
    const record = makeEvidence(deepFreeze(input));
    expect(record?.itemKey).toBe(ITEM.key);
    expect(input).toEqual(before);
  });

  it('encodeEvidenceFile sorts a copy: a frozen list out of order is encoded and kept', () => {
    const list = deepFreeze([OTHER, STORED]);
    const text = encodeEvidenceFile(list);
    expect(list.map((record) => record.id)).toEqual([OTHER.id, STORED.id]);
    expect(decodeEvidenceSuccess(JSON.parse(text)).map((record) => record.id)).toEqual([
      STORED.id,
      OTHER.id,
    ]);
  });

  it('encodeHealthFile sorts a copy: a frozen list out of order is encoded and kept', () => {
    const list: ReadonlyArray<SourceHealth> = deepFreeze([
      { source: asSourceId('src-9'), state: 'ok', since: '2026-03-01' },
      { source: asSourceId('src-10'), state: 'failing', since: '2026-03-12' },
    ]);
    const text = encodeHealthFile(list);
    expect(list.map((entry) => entry.source)).toEqual(['src-9', 'src-10']);
    expect(text.indexOf('"src-10"')).toBeLessThan(text.indexOf('"src-9"'));
  });

  it('encodeCanonical leaves a deep-frozen nested value as it was', () => {
    const value = { b: [3, { y: 1, x: 2 }], a: { d: 'text', c: null } };
    const before = structuredClone(value);
    const text = encodeCanonical(deepFreeze(value));
    expect(value).toEqual(before);
    expect(Object.keys(value)).toEqual(['b', 'a']);
    expect(JSON.parse(text)).toEqual(before);
  });

  it('the decoders and updateHealth accept deep-frozen inputs', () => {
    const evidenceFile: unknown = deepFreeze(JSON.parse(encodeEvidenceFile([OTHER, STORED])));
    expect(Result.isSuccess(decodeEvidenceFile(evidenceFile))).toBe(true);
    const healthFile: unknown = deepFreeze({
      sources: [{ since: '2026-03-01', source: 'src-001', state: 'ok' }],
      version: 1,
    });
    expect(Result.isSuccess(decodeHealthFile(healthFile))).toBe(true);
    const stored: ReadonlyArray<SourceHealth> = [
      { source: asSourceId('src-002'), state: 'ok', since: '2026-03-01' },
      { source: asSourceId('src-001'), state: 'failing', since: '2026-03-02' },
    ];
    const input = deepFreeze({
      stored,
      outcomes: [{ source: asSourceId('src-001'), outcome: 'ok' as const }],
      activeSources: [asSourceId('src-002'), asSourceId('src-001')],
      today: '2026-03-14',
    });
    expect(updateHealth(input)).toEqual([
      { source: 'src-001', state: 'ok', since: '2026-03-14' },
      { source: 'src-002', state: 'ok', since: '2026-03-01' },
    ]);
    expect(input.stored.map((entry) => entry.source)).toEqual(['src-002', 'src-001']);
  });
});

/** makeEvidence on ITEM from NEWS under the given key. */
const withKey = (key: string): Evidence | null =>
  makeEvidence({
    item: { ...ITEM, key },
    source: NEWS,
    subject: SUBJECT,
    timeZone: 'Etc/UTC',
    today: '2026-03-14',
  });

const recordWithKey = (key: string): Evidence => {
  const record = withKey(key);
  if (record === null) throw new Error('expected a record, got null');
  return record;
};

describe('a key that is not well-formed gives null', () => {
  const HIGH = 'post-\u{D800}';
  const LOW = 'post-\u{DFFF}';

  it('the reason: hashing turns each unpaired surrogate into U+FFFD, so the ids would collide', () => {
    expect(evidenceId(NEWS.id, HIGH)).toBe(evidenceId(NEWS.id, LOW));
  });

  const NULL_KEYS: ReadonlyArray<readonly [string, string]> = [
    ['an unpaired high surrogate at the end', HIGH],
    ['an unpaired low surrogate at the end', LOW],
    ['an unpaired low surrogate at the start', '\u{DC00}post-7'],
    ['a pair written in the wrong order', 'post-\u{DC00}\u{D800}'],
    ['an unpaired surrogate inside a link', 'https://news.harborvale.example/\u{D800}/7'],
  ];
  for (const [name, key] of NULL_KEYS) {
    it(`${name}: null`, () => {
      expect(withKey(key)).toBeNull();
    });
  }

  it('a well-formed key next to them, with a pair outside the BMP, gives a record', () => {
    const key = 'post-\u{1F30A}';
    const record = recordWithKey(key);
    expect(record.itemKey).toBe(key);
    expect(record.id).toBe(evidenceId(NEWS.id, key));
    expect(record.id).not.toBe(evidenceId(NEWS.id, HIGH));
  });
});

describe('a key that is a link with user info is stored without it', () => {
  // Built at run time, so that no file holds a credential-shaped literal.
  const user = ['re', 'ader'].join('');
  const token = inventToken(5120, 16);
  const host = 'news.harborvale.example';

  const ROWS: ReadonlyArray<readonly [string, string, string]> = [
    [
      'a user name and password',
      `https://${user}:${token}@${host}/2026/03/quay-market?id=7#c`,
      `https://${host}/2026/03/quay-market?id=7#c`,
    ],
    ['a user name only', `https://${token}@${host}/a`, `https://${host}/a`],
    ['a password only', `https://:${token}@${host}/a`, `https://${host}/a`],
    [
      'an at sign encoded in the user name',
      `https://${user}%40desk:${token}@${host}/a`,
      `https://${host}/a`,
    ],
    [
      'the rest of the key kept as written, not normalized',
      `https://${user}:${token}@News.Harborvale.example/A/../B`,
      'https://News.Harborvale.example/A/../B',
    ],
    [
      'another scheme',
      `ftp://${user}:${token}@files.harborvale.example/notice.txt`,
      'ftp://files.harborvale.example/notice.txt',
    ],
    [
      'surrounding spaces, trimmed first',
      `  https://${user}:${token}@${host}/a \t`,
      `https://${host}/a`,
    ],
    // The URL parser reads user info in these special-scheme forms too.
    ['no slashes after the scheme', `https:${user}:${token}@${host}/a`, `https:${host}/a`],
    ['backslashes after the scheme', `https:\\\\${user}:${token}@${host}/a`, `https:\\\\${host}/a`],
  ];
  for (const [name, key, expected] of ROWS) {
    it(`${name}: stored without the user info, under the id of the clean key`, () => {
      const record = recordWithKey(key);
      expect(record.itemKey).toBe(expected);
      expect(record.id).toBe(evidenceId(NEWS.id, expected));
      expect(record.id).toBe(recordWithKey(expected).id);
      const stored = JSON.stringify(record);
      expect(stored).not.toContain(token);
      expect(stored).not.toContain(`${user}:`);
      expect(encodeEvidenceFile([record])).not.toContain(token);
    });
  }

  const UNCHANGED: ReadonlyArray<readonly [string, string]> = [
    ['an at sign in the path', `https://${host}/people/@quill`],
    ['an at sign in the query', `https://${host}/a?by=desk@harborvale.example`],
    ['a mailto link', 'mailto:desk@harborvale.example'],
    ['a tag URI', 'tag:news.harborvale.example,2026:5120'],
    ['an address that is not a URL', 'desk@harborvale.example:5120'],
  ];
  for (const [name, key] of UNCHANGED) {
    it(`${name}: kept as written`, () => {
      expect(recordWithKey(key).itemKey).toBe(key);
    });
  }

  it('the 500-character limit applies to the key without the user info', () => {
    const clean = `https://${host}/${'k'.repeat(500 - `https://${host}/`.length)}`;
    expect(clean).toHaveLength(500);
    const key = clean.replace('https://', `https://${user}:${token}@`);
    expect(recordWithKey(key).itemKey).toBe(clean);
    expect(withKey(`${clean}k`.replace('https://', `https://${user}:${token}@`))).toBeNull();
  });
});

describe('the decoder rejects a url with user info or over 2000 characters', () => {
  const user = ['re', 'ader'].join('');
  const token = inventToken(2026, 14);
  const prefix = 'https://news.harborvale.example/';

  /** A valid file of two records, with `url` of the second (evidence[1]) set to the value. */
  const fileWithUrl = (url: unknown): unknown => {
    const parsed: unknown = JSON.parse(
      encodeEvidenceFile([
        STORED,
        { ...STORED, id: 'ev-000000000000000000000b02', itemKey: 'item-b' },
      ]),
    );
    if (!isRecord(parsed) || !Array.isArray(parsed['evidence'])) throw new Error('bad file');
    const records: ReadonlyArray<unknown> = parsed['evidence'];
    const [first, second] = records;
    if (!isRecord(second)) throw new Error('bad file');
    return { evidence: [first, { ...second, url }], version: 1 };
  };

  const REJECTED: ReadonlyArray<readonly [string, string]> = [
    ['a user name and password', `https://${user}:${token}@news.harborvale.example/a`],
    ['a user name only', `https://${user}${token}@news.harborvale.example/a`],
    ['over 2000 characters', `${prefix}${'a'.repeat(2001 - prefix.length)}`],
  ];
  for (const [name, url] of REJECTED) {
    it(`${name}: evidence[1].url invalid_value, repeating nothing`, () => {
      const input = fileWithUrl(url);
      const error = decodeEvidenceFailure(input);
      expectWellFormedStateError(error, EVIDENCE_PATH);
      expect(plainIssues(error)).toEqual([{ path: 'evidence[1].url', code: 'invalid_value' }]);
      expect(stateEchoedFragments(input, error)).toEqual([]);
    });
  }

  it('the accepted neighbour: exactly 2000 characters', () => {
    const url = `${prefix}${'a'.repeat(2000 - prefix.length)}`;
    expect(url).toHaveLength(2000);
    expect(decodeEvidenceSuccess(fileWithUrl(url))[1]?.url).toBe(url);
  });
});
