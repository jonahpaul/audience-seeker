// Criterion 4 of docs/decisions/0009: the markers file, version 2 (C11, C13).
//
// Version 2 is `{ "latest_digest", "sources": [{ "checked", "etag", "last_modified", "source" }],
// "version": 2 }`, canonical and sorted by source. `checked` is null or a UTC instant written
// exactly as YYYY-MM-DDTHH:MM:SS.sssZ that exists. Version 1 files (no `checked`) are still
// read, each entry with `checked: null`; the encoder always writes version 2.
//
// The test reads only the public interface: decodeMarkersFile(input: unknown) gives a Result
// of the in-memory markers or a StateError, encodeMarkersFile gives the file text, and
// EMPTY_MARKERS is the empty value. How the in-memory value holds its entries is not part of
// the note, so entries are found by their SourceMarkers shape and compared as that shape.
//
// Fixtures: tests/fixtures/state/markers.three.json (version 2, written by hand) and
// tests/fixtures/state/markers.v1.json (version 1 as the encoder wrote it before 0009, kept on
// purpose). Every value is invented.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';

import {
  decodeMarkersFile,
  EMPTY_MARKERS,
  encodeMarkersFile,
  type SourceMarkers,
} from '../../src/domain/markers.js';
import {
  asSourceId,
  expectNoEcho,
  failureOf,
  isRecord,
  successOf,
} from '../support/config-checks.js';
import { expectWellFormedStateError, plainIssues } from '../support/state-checks.js';

type MarkersValue = Parameters<typeof encodeMarkersFile>[0];

const fixtureText = (name: string): string =>
  readFileSync(new URL(`../fixtures/state/${name}`, import.meta.url), 'utf8');

const THREE_TEXT = fixtureText('markers.three.json');
const V1_TEXT = fixtureText('markers.v1.json');

const canonicalText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const BIRCH_MODIFIED = 'Sat, 14 Mar 2026 12:00:00 GMT';

const THREE_ENTRIES: ReadonlyArray<SourceMarkers> = [
  {
    source: asSourceId('src-alder'),
    etag: null,
    lastModified: null,
    checked: '2026-03-14T20:00:00.000Z',
  },
  {
    source: asSourceId('src-birch'),
    etag: '"birch-12"',
    lastModified: BIRCH_MODIFIED,
    checked: null,
  },
  {
    source: asSourceId('src-cedar'),
    etag: 'W/"cedar-3"',
    lastModified: null,
    checked: '2026-03-13T00:00:00.000Z',
  },
];

/** Paths of the markers file: '', a top-level key, `sources[i]` or `sources[i].key`. */
const INDEX = '(?:0|[1-9][0-9]*)';
const ENTRY_KEYS = '(?:checked|etag|last_modified|source|<unknown>)';
const MARKERS_PATH = new RegExp(
  `^(?:|latest_digest|sources|version|<unknown>|sources\\[${INDEX}\\](?:\\.${ENTRY_KEYS})?)$`,
);

const decodeOk = (input: unknown): MarkersValue => successOf(decodeMarkersFile(input));

const encode = (markers: MarkersValue): unknown => encodeMarkersFile(markers);

/** Every object inside the decoded value that has the SourceMarkers keys, sorted by source. */
const entriesOf = (value: unknown): ReadonlyArray<Record<string, unknown>> => {
  const found: Array<Record<string, unknown>> = [];
  const walk = (node: unknown): void => {
    if (node instanceof Map) {
      for (const child of node.values()) walk(child);
    } else if (Array.isArray(node)) {
      const items: ReadonlyArray<unknown> = node;
      for (const child of items) walk(child);
    } else if (isRecord(node)) {
      if (Object.hasOwn(node, 'source') && Object.hasOwn(node, 'etag')) {
        found.push(node);
        return;
      }
      for (const child of Object.values(node)) walk(child);
    }
  };
  walk(value);
  const sourceOf = (entry: Record<string, unknown>): string => String(entry['source']);
  return [...found].sort((a, b) => (sourceOf(a) < sourceOf(b) ? -1 : 1));
};

/** The same markers with every list or map of entries in reverse order. */
const withEntriesReversed = (markers: MarkersValue): MarkersValue => {
  const reversed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(markers)) {
    if (Array.isArray(value)) {
      const items: ReadonlyArray<unknown> = value;
      reversed[key] = [...items].reverse();
    } else if (value instanceof Map) {
      reversed[key] = new Map([...value.entries()].reverse());
    } else {
      reversed[key] = value;
    }
  }
  return reversed as unknown as MarkersValue;
};

const OMIT = Symbol('omit');
type Patch = Readonly<Record<string, unknown>>;

const applyPatch = (base: Patch, patch: Patch): Record<string, unknown> =>
  Object.fromEntries([
    ...Object.entries(base).filter(([key]) => !Object.hasOwn(patch, key)),
    ...Object.entries(patch).filter(([, value]) => value !== OMIT),
  ]);

/** A parsed fixture with a patch on its second entry (so paths read sources[1]) and the top. */
const fileWith = (text: string, entryPatch: Patch = {}, topPatch: Patch = {}): Patch => {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed) || !Array.isArray(parsed['sources'])) throw new Error('bad fixture');
  const list: ReadonlyArray<unknown> = parsed['sources'];
  const sources = list.map((entry, index) =>
    index === 1 && isRecord(entry) ? applyPatch(entry, entryPatch) : entry,
  );
  return applyPatch({ ...parsed, sources }, topPatch);
};

const expectRejected = (input: unknown, issues: ReadonlyArray<unknown>): void => {
  const error = failureOf(decodeMarkersFile(input));
  expectWellFormedStateError(error, MARKERS_PATH);
  expect(plainIssues(error)).toEqual(issues);
};

const label = (value: unknown): string => JSON.stringify(value);

describe('version 2 round-trips (criterion 4)', () => {
  it('the hand-written file decodes to its three entries', () => {
    const entries = entriesOf(decodeOk(JSON.parse(THREE_TEXT)));
    expect(entries).toEqual(THREE_ENTRIES);
    for (const entry of entries) {
      expect(Object.keys(entry).sort()).toEqual(['checked', 'etag', 'lastModified', 'source']);
    }
  });

  it('decoding and encoding the hand-written file gives the same text', () => {
    expect(encode(decodeOk(JSON.parse(THREE_TEXT)))).toBe(THREE_TEXT);
  });

  it('encoding, decoding and encoding again gives identical text', () => {
    const first = encode(decodeOk(JSON.parse(THREE_TEXT)));
    expect(typeof first).toBe('string');
    const second = encode(decodeOk(JSON.parse(String(first))));
    expect(second).toBe(first);
  });

  it('the run fixture of 0006, now version 2, round-trips too', () => {
    const text = readFileSync(
      new URL('../fixtures/run/expected/markers.json.txt', import.meta.url),
      'utf8',
    );
    expect(encode(decodeOk(JSON.parse(text)))).toBe(text);
  });
});

describe('the encoder writes version 2, sorted by source (criterion 4)', () => {
  it('writes the empty markers as an empty version 2 file', () => {
    expect(encode(EMPTY_MARKERS)).toBe(
      '{\n  "latest_digest": null,\n  "sources": [],\n  "version": 2\n}\n',
    );
  });

  it('writes entries given in reverse order sorted by source', () => {
    const decoded = decodeOk(JSON.parse(THREE_TEXT));
    const reversed = withEntriesReversed(decoded);
    expect(entriesOf(reversed)).toEqual(THREE_ENTRIES);
    expect(encode(reversed)).toBe(THREE_TEXT);
  });
});

describe('version 1 is still read (criterion 4)', () => {
  it('the version 1 file decodes, with checked null in every entry', () => {
    const entries = entriesOf(decodeOk(JSON.parse(V1_TEXT)));
    expect(entries).toEqual([
      {
        source: asSourceId('src-bulletin'),
        etag: null,
        lastModified: 'Sat, 14 Mar 2026 12:00:00 GMT',
        checked: null,
      },
      { source: asSourceId('src-news'), etag: '"ledger-5102"', lastModified: null, checked: null },
    ]);
  });

  it('and is written back as version 2, with "checked": null', () => {
    expect(encode(decodeOk(JSON.parse(V1_TEXT)))).toBe(
      canonicalText({
        latest_digest: '2026-03-15',
        sources: [
          {
            checked: null,
            etag: null,
            last_modified: 'Sat, 14 Mar 2026 12:00:00 GMT',
            source: 'src-bulletin',
          },
          { checked: null, etag: '"ledger-5102"', last_modified: null, source: 'src-news' },
        ],
        version: 2,
      }),
    );
  });

  it('an entry with both validators and an empty version 1 file decode too', () => {
    const both = {
      latest_digest: null,
      sources: [{ etag: '"rowan-8"', last_modified: BIRCH_MODIFIED, source: 'src-rowan' }],
      version: 1,
    };
    expect(entriesOf(decodeOk(both))).toEqual([
      {
        source: asSourceId('src-rowan'),
        etag: '"rowan-8"',
        lastModified: BIRCH_MODIFIED,
        checked: null,
      },
    ]);
    const empty = { latest_digest: null, sources: [], version: 1 };
    expect(encode(decodeOk(empty))).toBe(
      '{\n  "latest_digest": null,\n  "sources": [],\n  "version": 2\n}\n',
    );
  });
});

describe('refused files, with the fixed path and code (criterion 4)', () => {
  it('accepts the unpatched neighbours', () => {
    expect(entriesOf(decodeOk(fileWith(THREE_TEXT)))).toHaveLength(3);
    expect(entriesOf(decodeOk(fileWith(V1_TEXT)))).toHaveLength(2);
  });

  for (const value of ['2026-03-14T20:00:00.000Z', null]) {
    it(`version 1 with a checked key (${label(value)}): unknown_key`, () => {
      expectRejected(fileWith(V1_TEXT, { checked: value }), [
        { path: 'sources[1].<unknown>', code: 'unknown_key' },
      ]);
    });
  }

  it('version 2 without checked: missing', () => {
    expectRejected(fileWith(THREE_TEXT, { checked: OMIT }), [
      { path: 'sources[1].checked', code: 'missing' },
    ]);
  });

  for (const value of [0, Date.UTC(2026, 2, 14, 20), true, {}, [], ['2026-03-14T20:00:00.000Z']]) {
    it(`checked ${label(value)}: wrong_type`, () => {
      expectRejected(fileWith(THREE_TEXT, { checked: value }), [
        { path: 'sources[1].checked', code: 'wrong_type' },
      ]);
    });
  }

  const WRONG_FORMAT: ReadonlyArray<string> = [
    '',
    'plantedCheckedText',
    '2026-03-14',
    '2026-03-14T20:00Z',
    '2026-03-14T20:00:00Z',
    '2026-03-14T20:00:00.0Z',
    '2026-03-14T20:00:00.0000Z',
    '2026-03-14T20:00:00.000+00:00',
    '2026-03-14T20:00:00.000',
    '2026-03-14T20:00:00.000z',
    '2026-03-14t20:00:00.000Z',
    '2026-03-14 20:00:00.000Z',
    ' 2026-03-14T20:00:00.000Z',
    '2026-03-14T20:00:00.000Z ',
    '+002026-03-14T20:00:00.000Z',
    '2026-3-14T20:00:00.000Z',
    'Sat, 14 Mar 2026 20:00:00 GMT',
  ];
  for (const value of WRONG_FORMAT) {
    it(`checked in a wrong format ${label(value)}: invalid_value`, () => {
      const input = fileWith(THREE_TEXT, { checked: value });
      expectRejected(input, [{ path: 'sources[1].checked', code: 'invalid_value' }]);
      if (value.trim().length > 5) {
        expectNoEcho(failureOf(decodeMarkersFile(input)), [value.trim()]);
      }
    });
  }

  const NO_SUCH_INSTANT: ReadonlyArray<string> = [
    '2026-02-30T20:00:00.000Z',
    '2025-02-29T00:00:00.000Z',
    '2026-04-31T00:00:00.000Z',
    '2026-13-01T00:00:00.000Z',
    '2026-00-10T00:00:00.000Z',
    '2026-03-00T00:00:00.000Z',
    '2026-03-14T24:00:00.000Z',
    '2026-03-14T20:60:00.000Z',
    '2026-03-14T20:00:60.000Z',
  ];
  for (const value of NO_SUCH_INSTANT) {
    it(`checked naming an instant that does not exist ${label(value)}: invalid_value`, () => {
      const input = fileWith(THREE_TEXT, { checked: value });
      expectRejected(input, [{ path: 'sources[1].checked', code: 'invalid_value' }]);
      expectNoEcho(failureOf(decodeMarkersFile(input)), [value]);
    });
  }

  for (const value of [
    null,
    '2028-02-29T23:59:59.999Z',
    '1970-01-01T00:00:00.000Z',
    '2026-12-31T23:59:59.999Z',
  ]) {
    it(`accepts checked ${label(value)}`, () => {
      const entries = entriesOf(decodeOk(fileWith(THREE_TEXT, { checked: value })));
      expect(entries[1]).toEqual({ ...THREE_ENTRIES[1], checked: value });
    });
  }

  for (const version of [0, 3]) {
    it(`version ${String(version)}: invalid_value`, () => {
      const input = { latest_digest: null, sources: [], version };
      expectRejected(input, [{ path: 'version', code: 'invalid_value' }]);
    });
  }

  it('version as text: wrong_type', () => {
    expectRejected({ latest_digest: null, sources: [], version: '2' }, [
      { path: 'version', code: 'wrong_type' },
    ]);
  });

  it('several defects in one version 2 file are all reported, sorted', () => {
    const parsed: unknown = JSON.parse(THREE_TEXT);
    if (!isRecord(parsed) || !Array.isArray(parsed['sources'])) throw new Error('bad fixture');
    const [alder, birch, cedar]: ReadonlyArray<unknown> = parsed['sources'];
    if (!isRecord(alder) || !isRecord(birch) || !isRecord(cedar)) throw new Error('bad fixture');
    const input = {
      ...parsed,
      sources: [
        applyPatch(alder, { checked: OMIT }),
        applyPatch(birch, { checked: '2026-02-30T00:00:00.000Z' }),
        applyPatch(cedar, { checked: 7 }),
      ],
    };
    expectRejected(input, [
      { path: 'sources[0].checked', code: 'missing' },
      { path: 'sources[1].checked', code: 'invalid_value' },
      { path: 'sources[2].checked', code: 'wrong_type' },
    ]);
  });
});
