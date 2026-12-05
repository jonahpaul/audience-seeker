// Criterion 8 of docs/decisions/0004: mergeEvidence, row by row (the stored-state part of
// C09). Each expected result is written out by hand. The seeded properties of criterion 9 are
// in tests/property/state.property.test.ts; this table is what stops an implementation that
// returns the stored list unchanged from passing them.
import { describe, expect, it } from '@effect/vitest';

import { mergeEvidence, type Evidence } from '../../src/domain/records.js';
import { asSourceId } from '../support/config-checks.js';
import { asUnknown, deepFreeze } from '../support/state-checks.js';

// Ids sort A < B < C by code unit.
const ID_A = 'ev-000000000000000000000a01';
const ID_B = 'ev-000000000000000000000b02';
const ID_C = 'ev-000000000000000000000c03';

const HASH_1 = '1'.repeat(64);
const HASH_2 = '2'.repeat(64);
const HASH_3 = '3'.repeat(64);

const A: Evidence = {
  id: ID_A,
  source: asSourceId('src-001'),
  authority: 'major_news',
  itemKey: 'item-a',
  url: 'https://news.harborvale.example/a',
  title: 'Harbor notice A',
  publishedAt: '2026-03-01T09:00:00.000Z',
  firstSeen: '2026-03-01',
  match: 'name',
  excerpt: 'Mara Quill opened the quay.',
  contentHash: HASH_1,
};

const B: Evidence = {
  id: ID_B,
  source: asSourceId('src-002'),
  authority: 'official_office',
  itemKey: 'item-b',
  url: null,
  title: 'Office notice B',
  publishedAt: null,
  firstSeen: '2026-03-14',
  match: 'role_title',
  excerpt: 'the Harbormaster will speak.',
  contentHash: HASH_2,
};

const C: Evidence = {
  id: ID_C,
  source: asSourceId('src-001'),
  authority: 'major_news',
  itemKey: 'item-c',
  url: 'https://news.harborvale.example/c',
  title: 'Harbor notice C',
  publishedAt: '2026-03-05T12:00:00.000Z',
  firstSeen: '2026-03-05',
  match: 'name',
  excerpt: 'Mara Quill met the rowing club.',
  contentHash: HASH_1,
};

/** A's item as fetched again on 2026-03-14 after the source edited it. */
const A_EDITED: Evidence = {
  id: ID_A,
  source: asSourceId('src-001'),
  authority: 'major_news',
  itemKey: 'item-a',
  url: 'https://news.harborvale.example/a-updated',
  title: 'Harbor notice A, updated',
  publishedAt: '2026-03-02T10:30:00.000Z',
  firstSeen: '2026-03-14',
  match: 'role_title',
  excerpt: 'the Harbormaster, Mara Quill, opened the quay.',
  contentHash: HASH_2,
};

/** A as stored after the edit: the edited content under A's own firstSeen. */
const A_AFTER_EDIT: Evidence = {
  id: ID_A,
  source: asSourceId('src-001'),
  authority: 'major_news',
  itemKey: 'item-a',
  url: 'https://news.harborvale.example/a-updated',
  title: 'Harbor notice A, updated',
  publishedAt: '2026-03-02T10:30:00.000Z',
  firstSeen: '2026-03-01',
  match: 'role_title',
  excerpt: 'the Harbormaster, Mara Quill, opened the quay.',
  contentHash: HASH_2,
};

/** A's item fetched again with the same content hash but other incidental fields. */
const A_SAME_HASH: Evidence = {
  ...A,
  url: 'https://news.harborvale.example/a?ref=feed',
  firstSeen: '2026-03-14',
};

interface Row {
  readonly name: string;
  readonly stored: ReadonlyArray<Evidence>;
  readonly incoming: ReadonlyArray<Evidence>;
  readonly evidence: ReadonlyArray<Evidence>;
  readonly added: ReadonlyArray<string>;
  readonly changed: ReadonlyArray<string>;
}

const ROWS: ReadonlyArray<Row> = [
  {
    name: 'add to empty, out of order',
    stored: [],
    incoming: [B, A],
    evidence: [A, B],
    added: [ID_A, ID_B],
    changed: [],
  },
  {
    name: 'add a new id',
    stored: [A],
    incoming: [B],
    evidence: [A, B],
    added: [ID_B],
    changed: [],
  },
  {
    name: 'same id and same hash: the stored record is kept as it is, firstSeen included',
    stored: [A],
    incoming: [A_SAME_HASH],
    evidence: [A],
    added: [],
    changed: [],
  },
  {
    name: 'same id and a different hash: new content, the stored firstSeen',
    stored: [A, B],
    incoming: [A_EDITED],
    evidence: [A_AFTER_EDIT, B],
    added: [],
    changed: [ID_A],
  },
  {
    name: 'stored records absent from incoming are kept (a failed or skipped source)',
    stored: [A, C],
    incoming: [],
    evidence: [A, C],
    added: [],
    changed: [],
  },
  {
    name: 'a stored record absent from incoming is kept beside a new one',
    stored: [C, A],
    incoming: [B],
    evidence: [A, B, C],
    added: [ID_B],
    changed: [],
  },
  {
    name: 'the same new id twice in incoming: the last one wins, added once',
    stored: [],
    incoming: [{ ...B, contentHash: HASH_3, title: 'Earlier copy' }, B],
    evidence: [B],
    added: [ID_B],
    changed: [],
  },
  {
    name: 'the same stored id twice in incoming: the last one wins, changed once',
    stored: [A],
    incoming: [{ ...A_EDITED, contentHash: HASH_3, title: 'Earlier copy' }, A_EDITED],
    evidence: [A_AFTER_EDIT],
    added: [],
    changed: [ID_A],
  },
  {
    name: 'the same stored id twice, the last copy unchanged: nothing changes',
    stored: [A],
    incoming: [A_EDITED, A_SAME_HASH],
    evidence: [A],
    added: [],
    changed: [],
  },
  {
    name: 'several at once: added and changed are sorted',
    stored: [C, A],
    incoming: [
      { ...C, contentHash: HASH_3, title: 'Harbor notice C, updated', firstSeen: '2026-03-14' },
      B,
      A_EDITED,
    ],
    evidence: [
      A_AFTER_EDIT,
      B,
      { ...C, contentHash: HASH_3, title: 'Harbor notice C, updated', firstSeen: '2026-03-05' },
    ],
    added: [ID_B],
    changed: [ID_A, ID_C],
  },
];

/** The merge result as plain data, so a mismatch prints both sides. */
const merged = (
  stored: ReadonlyArray<Evidence>,
  incoming: ReadonlyArray<Evidence>,
): { evidence: unknown; added: unknown; changed: unknown } => {
  const result = asUnknown(mergeEvidence(deepFreeze([...stored]), deepFreeze([...incoming])));
  if (typeof result !== 'object' || result === null) throw new Error('no merge result');
  return {
    evidence: Reflect.get(result, 'evidence'),
    added: Reflect.get(result, 'added'),
    changed: Reflect.get(result, 'changed'),
  };
};

describe('mergeEvidence table (criterion 8)', () => {
  // Freeze the shared records once, so no row can be affected by a merge that mutates input.
  for (const value of [A, B, C, A_EDITED, A_AFTER_EDIT, A_SAME_HASH]) deepFreeze(value);

  for (const row of ROWS) {
    it(row.name, () => {
      expect(merged(row.stored, row.incoming)).toEqual({
        evidence: row.evidence,
        added: row.added,
        changed: row.changed,
      });
    });
  }

  it('a second merge of the same incoming list adds and changes nothing', () => {
    for (const row of ROWS) {
      const first = merged(row.stored, row.incoming);
      const firstEvidence = first.evidence;
      if (!Array.isArray(firstEvidence)) throw new Error('evidence is not an array');
      const again = merged(firstEvidence, row.incoming);
      expect(again).toEqual({ evidence: row.evidence, added: [], changed: [] });
    }
  });
});
