// Criteria 10 and 11 of docs/decisions/0004: the evidence file (C01 for stored records, the
// stored-state part of C09). The expected text is tests/fixtures/state/evidence.two.json,
// written by hand: records sorted by id, keys sorted, two-space indentation, final line feed.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import { encodeEvidenceFile, type Evidence } from '../../src/domain/records.js';
import { asSourceId, isRecord } from '../support/config-checks.js';
import {
  asUnknown,
  decodeEvidenceFailure,
  decodeEvidenceSuccess,
  EVIDENCE_KEYS,
  EVIDENCE_MEMORY_KEYS,
  EVIDENCE_PATH,
  expectWellFormedStateError,
  plainIssues,
  stateEchoedFragments,
} from '../support/state-checks.js';

const FIXTURE = new URL('../fixtures/state/evidence.two.json', import.meta.url);
const FILE_TEXT = readFileSync(FIXTURE, 'utf8');

const OFFICE_RECORD: Evidence = {
  id: 'ev-0d110f91059f347f9c54c102',
  source: asSourceId('src-002'),
  authority: 'official_office',
  itemKey: 'item-77',
  url: null,
  title: 'Notice from the harbor office',
  publishedAt: null,
  firstSeen: '2026-03-15',
  match: 'role_title',
  excerpt: '… the Harbormaster will open the quay "market" on Saturday …',
  contentHash: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
};

const NEWS_RECORD: Evidence = {
  id: 'ev-a93d8aa1cb410e780d47dfc7',
  source: asSourceId('src-001'),
  authority: 'major_news',
  itemKey: 'tag:news.harborvale.example,2026:4471',
  url: 'https://news.harborvale.example/2026/03/harbor-festival',
  title: 'Council sets date for harbor festival',
  publishedAt: '2026-03-13T18:30:00.000Z',
  firstSeen: '2026-03-14',
  match: 'name',
  excerpt:
    'Council sets date for harbor festival The council said Mara Quill will speak at the Lantern Hall on Friday.',
  contentHash: 'aae180934d02be63a3aa1d2fc889eca2f0c34f7c9c8641eecbbe4a87aefdfe8c',
};

const encode = (evidence: ReadonlyArray<Evidence>): unknown => encodeEvidenceFile(evidence);

const OMIT = Symbol('omit');
type Patch = Readonly<Record<string, unknown>>;

const applyPatch = (base: Patch, patch: Patch): Record<string, unknown> =>
  Object.fromEntries([
    ...Object.entries(base).filter(([key]) => !Object.hasOwn(patch, key)),
    ...Object.entries(patch).filter(([, value]) => value !== OMIT),
  ]);

/** Fresh parsed copies of the fixture's two records: [office, news]. */
const fixtureRecords = (): readonly [Patch, Patch] => {
  const parsed: unknown = JSON.parse(FILE_TEXT);
  const records: unknown = isRecord(parsed) ? parsed['evidence'] : undefined;
  if (!Array.isArray(records)) throw new Error('bad fixture');
  const list: ReadonlyArray<unknown> = records;
  const [first, second] = list;
  if (!isRecord(first) || !isRecord(second)) throw new Error('bad fixture');
  return [first, second];
};

/** The fixture with a patch on the second record (so paths read evidence[1]) and the top. */
const fileWith = (recordPatch: Patch = {}, topPatch: Patch = {}): Record<string, unknown> => {
  const [first, second] = fixtureRecords();
  return applyPatch({ evidence: [first, applyPatch(second, recordPatch)], version: 1 }, topPatch);
};

const expectRejected = (input: unknown, issues: ReadonlyArray<unknown>): void => {
  const error = decodeEvidenceFailure(input);
  expectWellFormedStateError(error, EVIDENCE_PATH);
  expect(plainIssues(error)).toEqual(issues);
  expect(stateEchoedFragments(input, error), 'the error repeats input text').toEqual([]);
};

const label = (value: unknown): string => {
  if (typeof value === 'string' && value.length > 40) {
    return `${JSON.stringify(value.slice(0, 3))}... (${String(value.length)} characters)`;
  }
  return JSON.stringify(value);
};

describe('encodeEvidenceFile (criterion 10)', () => {
  it('writes two records given in the wrong order as the hand-written text', () => {
    expect(encode([NEWS_RECORD, OFFICE_RECORD])).toBe(FILE_TEXT);
  });

  it('gives the same text whatever the input order', () => {
    expect(encode([OFFICE_RECORD, NEWS_RECORD])).toBe(FILE_TEXT);
  });

  it('writes an empty list as an empty file of version 1', () => {
    expect(encode([])).toBe('{\n  "evidence": [],\n  "version": 1\n}\n');
  });
});

describe('decodeEvidenceFile (criterion 10)', () => {
  it('gives the records back from the parsed text', () => {
    const decoded = decodeEvidenceSuccess(JSON.parse(FILE_TEXT));
    expect(decoded).toEqual([OFFICE_RECORD, NEWS_RECORD]);
    for (const record of decoded) {
      expect(Object.keys(asUnknown(record) ?? {}).sort()).toEqual(EVIDENCE_MEMORY_KEYS);
    }
  });

  it('accepts an empty evidence list', () => {
    expect(decodeEvidenceSuccess({ evidence: [], version: 1 })).toEqual([]);
  });

  describe('input that is not an object', () => {
    for (const input of [null, [], 'plantedTopLevelText', 1]) {
      it(`rejects ${JSON.stringify(input)} at the root`, () => {
        expectRejected(input, [{ path: '', code: 'wrong_type' }]);
      });
    }
  });

  describe('top level', () => {
    const ROWS: ReadonlyArray<readonly [string, Patch, string, string]> = [
      ['an unknown key', { plantedTopKey: 'plantedTopValue' }, '<unknown>', 'unknown_key'],
      ['no version', { version: OMIT }, 'version', 'missing'],
      ['version 2', { version: 2 }, 'version', 'invalid_value'],
      ['version as text', { version: '1' }, 'version', 'wrong_type'],
      ['no evidence', { evidence: OMIT }, 'evidence', 'missing'],
      ['evidence as an object', { evidence: {} }, 'evidence', 'wrong_type'],
      ['evidence as text', { evidence: 'plantedEvidenceText' }, 'evidence', 'wrong_type'],
    ];
    for (const [name, patch, path, code] of ROWS) {
      it(`rejects ${name}: ${path} ${code}`, () => {
        expectRejected(fileWith({}, patch), [{ path, code }]);
      });
    }
    it('accepts the unpatched neighbour', () => {
      expect(decodeEvidenceSuccess(fileWith())).toHaveLength(2);
    });
  });

  describe('one record', () => {
    it('rejects a record that is not an object', () => {
      const [first] = fixtureRecords();
      for (const bad of ['plantedRecordText', null, 7, []]) {
        expectRejected({ evidence: [first, bad], version: 1 }, [
          { path: 'evidence[1]', code: 'wrong_type' },
        ]);
      }
    });

    it('rejects an unknown key in a record', () => {
      expectRejected(fileWith({ plantedRecordKey: 'plantedRecordValue' }), [
        { path: 'evidence[1].<unknown>', code: 'unknown_key' },
      ]);
    });

    for (const key of EVIDENCE_KEYS) {
      it(`rejects a record without ${key}`, () => {
        expectRejected(fileWith({ [key]: OMIT }), [
          { path: `evidence[1].${key}`, code: 'missing' },
        ]);
      });
    }

    const REJECTED: ReadonlyArray<readonly [string, unknown, string]> = [
      ['id', 'ev-0123456789', 'invalid_value'],
      ['id', 'ev-A93D8AA1CB410E780D47DFC7', 'invalid_value'],
      ['id', 'xx-a93d8aa1cb410e780d47dfc7', 'invalid_value'],
      ['id', 'ev-a93d8aa1cb410e780d47dfc70', 'invalid_value'],
      ['id', 42, 'wrong_type'],
      ['source', 'Plantedsource_001', 'invalid_value'],
      ['source', 'src--plantedsrc', 'invalid_value'],
      ['source', 7, 'wrong_type'],
      ['authority', 'planted_authority', 'invalid_value'],
      ['authority', null, 'wrong_type'],
      ['match', 'planted_nickname', 'invalid_value'],
      ['item_key', '', 'invalid_value'],
      ['item_key', 'k'.repeat(501), 'invalid_value'],
      ['item_key', 4471, 'wrong_type'],
      ['url', 'ftp://files.harborvale.example/notice.txt', 'invalid_value'],
      ['url', '/plantedrelative/path', 'invalid_value'],
      ['url', 5, 'wrong_type'],
      ['title', 17, 'wrong_type'],
      ['title', null, 'wrong_type'],
      ['excerpt', null, 'wrong_type'],
      ['published_at', '2026-03-13T18:30:00Z', 'invalid_value'],
      ['published_at', '2026-03-13T18:30:00.000+00:00', 'invalid_value'],
      ['published_at', '2026-02-30T18:30:00.000Z', 'invalid_value'],
      ['published_at', '2026-03-13T24:00:00.000Z', 'invalid_value'],
      ['published_at', '2026-03-13', 'invalid_value'],
      ['published_at', 0, 'wrong_type'],
      ['first_seen', '2026-02-29', 'invalid_value'],
      ['first_seen', '2026-3-14', 'invalid_value'],
      ['first_seen', null, 'wrong_type'],
      ['content_hash', 'a'.repeat(63), 'invalid_value'],
      ['content_hash', 'A'.repeat(64), 'invalid_value'],
      ['content_hash', 'g'.repeat(64), 'invalid_value'],
    ];
    for (const [key, value, code] of REJECTED) {
      it(`rejects ${key} ${label(value)}: ${code}`, () => {
        expectRejected(fileWith({ [key]: value }), [{ path: `evidence[1].${key}`, code }]);
      });
    }

    const ACCEPTED: ReadonlyArray<readonly [string, unknown]> = [
      ['id', 'ev-000000000000000000000000'],
      ['source', 'src-x9'],
      ['authority', 'permit'],
      ['match', 'name'],
      ['item_key', 'k'.repeat(500)],
      ['url', null],
      ['url', 'http://news.harborvale.example/a'],
      ['title', ''],
      ['excerpt', ''],
      ['published_at', null],
      ['published_at', '2028-02-29T23:59:59.999Z'],
      ['first_seen', '2028-02-29'],
      ['content_hash', '0'.repeat(64)],
    ];
    for (const [key, value] of ACCEPTED) {
      it(`accepts ${key} ${label(value)}`, () => {
        expect(decodeEvidenceSuccess(fileWith({ [key]: value }))).toHaveLength(2);
      });
    }

    it('reports a repeated id as duplicate_id on the later record', () => {
      expectRejected(fileWith({ id: 'ev-0d110f91059f347f9c54c102' }), [
        { path: 'evidence[1].id', code: 'duplicate_id' },
      ]);
    });
  });

  it('reports every issue, sorted by path then code', () => {
    const [first, second] = fixtureRecords();
    const input = {
      evidence: [
        applyPatch(first, { first_seen: '2026-02-29', url: 'ftp://planted.harborvale.example/' }),
        applyPatch(second, { title: OMIT, plantedRecordKey: 1 }),
      ],
      version: 2,
    };
    expectRejected(input, [
      { path: 'evidence[0].first_seen', code: 'invalid_value' },
      { path: 'evidence[0].url', code: 'invalid_value' },
      { path: 'evidence[1].<unknown>', code: 'unknown_key' },
      { path: 'evidence[1].title', code: 'missing' },
      { path: 'version', code: 'invalid_value' },
    ]);
  });
});

describe('stable bytes (criterion 11)', () => {
  const roundTrip = (text: string): unknown =>
    encodeEvidenceFile(decodeEvidenceSuccess(JSON.parse(text)));

  it('encoding, decoding and encoding again gives identical text', () => {
    const first = encode([NEWS_RECORD, OFFICE_RECORD]);
    expect(typeof first).toBe('string');
    const second = roundTrip(String(first));
    expect(second).toBe(first);
    expect(roundTrip(String(second))).toBe(first);
  });

  it('the hand-written file survives a decode and encode unchanged', () => {
    expect(roundTrip(FILE_TEXT)).toBe(FILE_TEXT);
  });

  it('an empty file survives a decode and encode unchanged', () => {
    const empty = '{\n  "evidence": [],\n  "version": 1\n}\n';
    expect(roundTrip(empty)).toBe(empty);
  });
});
